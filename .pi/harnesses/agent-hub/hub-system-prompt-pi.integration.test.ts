import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePiTestRuntime } from "../../../bin/test/helpers/pi-runtime.js";

// Real Pi CLI + production Hub, fake inference only. Pi 1.1.0 starts a
// `pi.sendMessage(..., {triggerTurn:true})` run without `prompt()`, so
// `before_agent_start` (where the Hub returns its operator prompt) never fires
// for that run. These scenarios record, per run, what `ctx.getSystemPrompt()`
// reports at `turn_start` and what the provider actually receives; the
// provider request is the authoritative evidence (lifecycle/run-prompt.ts).
const root = fileURLToPath(new URL("../../../", import.meta.url));
const runtimeInfo = resolvePiTestRuntime({ root });
const runtime = runtimeInfo.root;
// Pi 1.1.0 announces only the human prompt run; a later contract also announces custom-message runs.
const piSkipsCustomRunStart = runtimeInfo.version === "1.1.0";

// Two stable markers: one from the shared Hub template, one appended only by
// the Hub's own buildHubSystemPrompt() in index.ts.
const MARKERS = ["## Hard Rules", "Task-triage (experimental, uncertain):"];

const fixture = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
const MARKERS = ${JSON.stringify(MARKERS)};
const record = (x: any) => appendFileSync(process.env.HSP_EVENTS!, JSON.stringify(x) + "\n");
const hasHub = (text: string) => MARKERS.every(marker => text.includes(marker));
const scenario = process.env.HSP_SCENARIO;
let calls = 0, settles = 0, summarizing = false, run = 0, trigger = "none";
export default function(pi: any) {
  pi.on("before_agent_start", (event: any) => record({event:"before_agent_start", run:run+1, prompt:event.prompt}));
  pi.on("agent_start", () => { run++; record({event:"agent_start", run}); });
  pi.on("turn_start", (event: any, ctx: any) => record({event:"turn_start", run, turnIndex:event.turnIndex, hub:hasHub(ctx.getSystemPrompt())}));
  pi.on("session_before_compact", () => { summarizing = true; });
  pi.on("session_compact", () => { summarizing = false; record({event:"restored"}); });
  pi.on("agent_settled", (_event: any, ctx: any) => {
    settles++;
    record({event:"settled", run, settles, hubIdle:hasHub(ctx.getSystemPrompt())});
    // Same transport the coms inbound, handoff, compound and watchdog paths use while idle.
    if (scenario === "followup" && settles === 1) {
      record({event:"send_custom"});
      pi.sendMessage({customType:"hsp-inbound", content:"[from peer @ /fixture]\n\nReply HSP_SECOND.", display:true, details:{msg_id:"hsp-1"}}, {deliverAs:"followUp", triggerTurn:true});
    }
  });
  pi.registerProvider("hsp-fixture", {
    name:"hsp-fixture", baseUrl:"http://127.0.0.1", apiKey:"fixture", api:"hsp-api",
    models:[{id:"m",name:"m",reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:64000,maxTokens:2000}],
    streamSimple(model: any, ctx: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const call = ++calls;
        const summary = summarizing;
        const last = [...ctx.messages].reverse().find((m: any) => m.role === "user" || m.role === "custom");
        const text = JSON.stringify(last?.content ?? "");
        trigger = text.includes("Continue the same authorized task") ? "continuation" : text.includes("Reply HSP_SECOND") ? "custom" : "user";
        record({event:"provider", call, run, summary, trigger, hub:hasHub(getCurrentSystemPrompt(ctx.messages)), tools:getCurrentTools(ctx.messages).map((tool: any) => tool.name).sort()});
        const pressure = scenario === "continuation" && !summary;
        const input = pressure ? 45000 : 1000;
        const msg: any = {role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,usage:{input,output:20,cacheRead:0,cacheWrite:0,totalTokens:input+20,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:Date.now()};
        stream.push({type:"start",partial:msg});
        if (scenario === "continuation" && call === 1) {
          const tc = {type:"toolCall",id:"hsp-bash",name:"bash",arguments:{command:"printf '%05000d\\n' 0"}};
          msg.content.push(tc); msg.stopReason = "toolUse";
          stream.push({type:"toolcall_start",contentIndex:0,partial:msg});
          stream.push({type:"toolcall_end",contentIndex:0,toolCall:tc,partial:msg});
        } else {
          const out = summary ? "## Goal\nFixture task.\n## Progress\nShell output captured.\n## Next Steps\nReturn HSP_FINAL."
            : scenario === "continuation" ? (call === 2 ? "HSP_BOUNDARY " + "history ".repeat(4000) : "HSP_FINAL")
            : call === 1 ? "HSP_FIRST" : "HSP_SECOND";
          msg.content.push({type:"text",text:out});
          stream.push({type:"text_start",contentIndex:0,partial:msg});
          stream.push({type:"text_delta",contentIndex:0,delta:out,partial:msg});
          stream.push({type:"text_end",contentIndex:0,content:out,partial:msg});
        }
        stream.push({type:"done",reason:msg.stopReason,message:msg}); stream.end();
      });
      return stream;
    }
  });
}
`;

function runHub(t: { after(fn: () => void): void }, scenario: "followup" | "continuation") {
	assert.ok(existsSync(join(runtime, "dist/bundle/cli.js")), `Pi runtime missing: ${runtime}`);
	const dir = mkdtempSync(join(tmpdir(), "hub-system-prompt-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "agent"));
	writeFileSync(join(dir, "package.json"), '{"type":"module"}');
	writeFileSync(join(dir, "probe.ts"), fixture);
	writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 100, reserveTokens: 2000 } }));
	const launcher = join(dir, "pi");
	symlinkSync(join(runtime, "dist/bundle/cli.js"), launcher);
	const result = spawnSync(launcher, [
		"--mode", "json", "-p", "--no-extensions",
		"-e", join(root, ".pi/harnesses/agent-hub/index.ts"), "--solo",
		"--session-dir", join(dir, "sessions"),
		"-e", join(dir, "probe.ts"),
		"--model", "hsp-fixture/m",
		"Run the fixture task.",
	], {
		cwd: dir, timeout: 20000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
		env: {
			PATH: process.env.PATH!, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "agent"), PI_OFFLINE: "1",
			AGENT_SKILLS_NO_UPDATE_CHECK: "1", HSP_EVENTS: join(dir, "events.jsonl"), HSP_SCENARIO: scenario,
			NODE_OPTIONS: `--import=${join(root, "bin/test/helpers/system1-no-network.js")}`,
		},
	});
	const events = existsSync(join(dir, "events.jsonl"))
		? readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line))
		: [];
	const sessions = join(dir, "sessions");
	const entries = existsSync(sessions)
		? readdirSync(sessions).filter(name => name.endsWith(".jsonl")).flatMap(name => readFileSync(join(sessions, name), "utf8").trim().split("\n").map(line => JSON.parse(line)))
		: [];
	return { result, events, entries };
}

function byRun(events: any[], kind: string, run: number) {
	return events.filter(e => e.event === kind && e.run === run);
}

/**
 * Pi 1.1.0 has no extension API that sets its base prompt options, so for a run it did not
 * announce `ctx.getSystemPrompt()` keeps rendering Pi's base prompt while the provider receives
 * the Hub prompt. Nothing in the Hub reads it during a turn (/af-context uses the Hub ledger).
 * Pin that residual gap so a Pi upgrade that closes it is noticed rather than assumed.
 */
function assertUnannouncedRunView(events: any[], run: number, diag: string) {
	const announced = events.filter(e => e.event === "before_agent_start").map(e => e.run);
	const turnStarts = byRun(events, "turn_start", run);
	assert.ok(turnStarts.length > 0, diag);
	if (!piSkipsCustomRunStart) return;
	assert.deepEqual(announced, [1], `Pi ${runtimeInfo.version} announces only the human run: ${diag}`);
	assert.ok(turnStarts.every(e => !e.hub), `Pi ${runtimeInfo.version} ctx.getSystemPrompt() still reports the base prompt for an unannounced run: ${diag}`);
}

test("Hub operator prompt reaches a custom-message followUp turn (coms/handoff/compound/watchdog transport)", t => {
	const { result, events } = runHub(t, "followup");
	const diag = JSON.stringify({ events, stderr: result.stderr.slice(-2000) });
	assert.equal(result.error, undefined, diag);
	assert.equal(result.status, 0, diag);
	assert.equal(events.filter(e => e.event === "send_custom").length, 1, diag);
	// Run 1: the human prompt. Run 2: the custom message.
	assert.equal(events.filter(e => e.event === "agent_start").length, 2, diag);
	const human = byRun(events, "provider", 1), custom = byRun(events, "provider", 2);
	assert.deepEqual(human.map(e => e.trigger), ["user"], diag);
	assert.deepEqual(custom.map(e => e.trigger), ["custom"], diag);
	assert.ok(human.every(e => e.hub), `human run must carry the Hub prompt: ${diag}`);
	assert.ok(byRun(events, "turn_start", 1).every(e => e.hub), diag);
	assert.ok(custom.every(e => e.hub), `custom-message run must carry the Hub prompt to the provider: ${diag}`);
	// The projection keeps the run's tool declarations: same loadout as the human run.
	assert.ok(human[0].tools.length > 0, diag);
	assert.deepEqual(custom[0].tools, human[0].tools, diag);
	assertUnannouncedRunView(events, 2, diag);
	assert.match(result.stdout, /HSP_SECOND/);
});

test("Hub operator prompt reaches its own context-continuation turn", t => {
	const { result, events, entries } = runHub(t, "continuation");
	const diag = JSON.stringify({ events, stderr: result.stderr.slice(-2000) });
	assert.equal(result.error, undefined, diag);
	assert.equal(result.status, 0, diag);
	assert.equal(events.filter(e => e.event === "restored").length, 1, diag);
	const work = events.filter(e => e.event === "provider" && !e.summary);
	const continuation = work.filter(e => e.trigger === "continuation");
	assert.equal(continuation.length, 1, diag);
	assert.ok(work.filter(e => e.trigger === "user").every(e => e.hub), diag);
	assert.ok(continuation.every(e => e.hub), `continuation run must carry the Hub prompt to the provider: ${diag}`);
	const run = continuation[0].run;
	assert.deepEqual(continuation[0].tools, work.find(e => e.trigger === "user").tools, diag);
	assertUnannouncedRunView(events, run, diag);
	assert.ok(entries.some(e => e.customType === "agent-hub-compaction-monitor" && e.data?.phase === "continuation_requested"), diag);
	assert.match(result.stdout, /HSP_FINAL/);
});
