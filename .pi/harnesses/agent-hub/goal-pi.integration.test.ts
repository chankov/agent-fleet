// Probe for PLAN-af-goal Task 1: how a real Pi CLI runs a follow-up turn that an
// extension requests from `agent_settled`. Real Pi, fake inference only.
// Findings this file pins (Pi 1.1.0):
//  - each request from agent_settled starts exactly one extra run;
//  - Pi defers that run until every settle handler returns, so isIdle() stays true
//    and hasPendingMessages() stays false: the queue API cannot see it;
//  - on Pi 1.1.0 a custom-message run skips before_agent_start, so the system prompt
//    a Hub returns there is absent for that run (a later Pi, 1.7.0 checked, announces
//    it); a sendUserMessage run keeps it on both;
//  - an aborted run settles with aborted: true;
//  - two requests in one settle both run, and a request from a later settle can run
//    before an earlier one. A shared "turn already requested" flag prevents both;
//  - a run shows its own prompt as message_start after agent_start, so the Hub can tell
//    the goal's follow-up run from another run (a queued peer turn) that starts first.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePiTestRuntime } from "../../../bin/test/helpers/pi-runtime.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const runtime = resolvePiTestRuntime({ root });
// Pi 1.1.0 announces only prompt() runs; a later contract also announces custom-message runs.
const piSkipsCustomRunStart = runtime.version === "1.1.0";

const fixture = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
const record = (x: any) => appendFileSync(process.env.GOAL_EVENTS!, JSON.stringify(x) + "\n");
const transport = process.env.GOAL_TRANSPORT!, scenario = process.env.GOAL_SCENARIO!;
const FORCED = "GOAL_PROBE_FORCED_PROMPT";
let runs = 0, sends = 0, peerSent = false, requested = false;
const text = (c: any) => typeof c === "string" ? c : Array.isArray(c) ? c.map((p: any) => p?.text ?? "").join("") : "";
export default function (pi: any) {
  pi.on("input", (e: any) => { record({ event: "input", source: e.source, text: e.text }); return { action: "continue" }; });
  pi.on("before_agent_start", () => { record({ event: "before_agent_start" }); return { systemPrompt: FORCED }; });
  pi.on("agent_start", () => { runs++; requested = false; record({ event: "agent_start", run: runs }); });
  pi.on("message_start", (e: any) => { if (e.message?.role === "user" || e.message?.role === "custom") record({ event: "message_start", run: runs, role: e.message.role, text: text(e.message.content) }); });
  pi.on("turn_start", (_e: any, ctx: any) => record({ event: "turn_start", run: runs, forcedPrompt: String(ctx.getSystemPrompt()).includes(FORCED) }));
  pi.on("turn_end", (_e: any, ctx: any) => { if (scenario === "abort" && runs === 2) { record({ event: "abort", run: runs }); ctx.abort(); } });
  // A component registered first that also starts a turn, like the Hub's queued peer dispatch.
  pi.on("agent_settled", (e: any) => {
    if (!scenario.startsWith("competing") || e.aborted || peerSent) return;
    peerSent = true; requested = true;
    record({ event: "peer_request" });
    pi.sendMessage({ customType: "probe-peer", content: "PEER_TURN", display: true }, { triggerTurn: true });
  });
  pi.on("agent_settled", (e: any, ctx: any) => {
    record({ event: "settled", run: runs, aborted: e.aborted, idle: ctx.isIdle(), pending: ctx.hasPendingMessages() });
    if (e.aborted) { record({ event: "skip", reason: "aborted" }); return; }
    if (sends >= 2) return;
    if (scenario === "competing-arbiter" && requested) { record({ event: "skip", reason: "turn_already_requested" }); return; }
    sends++; requested = true;
    record({ event: "goal_request", n: sends });
    const content = "GOAL_CONTINUE_" + sends;
    if (transport === "user") pi.sendUserMessage(content);
    else pi.sendMessage({ customType: "probe-goal", content, display: true }, { triggerTurn: true });
  });
  pi.registerProvider("goal-fixture", {
    name: "goal-fixture", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "goal-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any, ctx: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const last = ctx.messages[ctx.messages.length - 1];
        record({ event: "provider", run: runs, lastRole: last?.role, lastText: text(last?.content) });
        const reply = "PROBE_REPLY_" + runs;
        const msg: any = { role: "assistant", content: [{ type: "text", text: reply }], api: model.api, provider: model.provider, model: model.id, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "text_start", contentIndex: 0, partial: msg });
        stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: msg });
        stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: msg });
        stream.push({ type: "done", reason: "stop", message: msg }); stream.end();
      });
      return stream;
    },
  });
}
`;

type ProbeEvent = Record<string, any> & { event: string };
type Transport = "custom" | "user";
type Scenario = "plain" | "abort" | "competing-naive" | "competing-arbiter";

function run(t: TestContext, transport: Transport, scenario: Scenario): ProbeEvent[] {
	const dir = mkdtempSync(join(tmpdir(), "goal-probe-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	{
		mkdirSync(join(dir, "agent"));
		writeFileSync(join(dir, "package.json"), '{"type":"module"}');
		writeFileSync(join(dir, "probe.ts"), fixture);
		writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({ compaction: { enabled: false } }));
		// The npm-bin symlink to the bundled entry `pi` uses.
		const launcher = join(dir, "pi");
		symlinkSync(runtime.cli, launcher);
		const result = spawnSync(launcher, ["--mode", "json", "-p", "--no-extensions", "--session-dir", join(dir, "sessions"), "-e", join(dir, "probe.ts"), "--model", "goal-fixture/m", "Start the goal probe."], {
			cwd: dir, timeout: 30000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
			env: { PATH: process.env.PATH!, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "agent"), PI_OFFLINE: "1", AGENT_SKILLS_NO_UPDATE_CHECK: "1", GOAL_EVENTS: join(dir, "events.jsonl"), GOAL_TRANSPORT: transport, GOAL_SCENARIO: scenario },
		});
		assert.equal(result.error, undefined, String(result.error));
		assert.equal(result.status, 0, result.stderr);
		const file = join(dir, "events.jsonl");
		return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line) as ProbeEvent) : [];
	}
}

const pick = (events: ProbeEvent[], name: string) => events.filter(e => e.event === name);
const modelInputs = (events: ProbeEvent[]) => pick(events, "provider").map(e => e.lastText);

test("each request from agent_settled starts exactly one run, invisible to Pi's queue API", t => {
	for (const transport of ["custom", "user"] as const) {
		const events = run(t, transport, "plain"), trace = JSON.stringify(events);
		assert.equal(pick(events, "goal_request").length, 2, trace);
		assert.equal(pick(events, "agent_start").length, 3, trace);
		assert.deepEqual(modelInputs(events), ["Start the goal probe.", "GOAL_CONTINUE_1", "GOAL_CONTINUE_2"], trace);
		for (const settled of pick(events, "settled")) assert.deepEqual([settled.idle, settled.pending], [true, false], trace);
	}
});

test("a custom-message run skips before_agent_start on Pi 1.1.0; a later Pi announces it", t => {
	const events = run(t, "custom", "plain"), trace = JSON.stringify(events);
	assert.equal(pick(events, "before_agent_start").length, piSkipsCustomRunStart ? 1 : 3, `Pi ${runtime.version}: ${trace}`);
	assert.deepEqual(pick(events, "turn_start").map(e => e.forcedPrompt), piSkipsCustomRunStart ? [true, false, false] : [true, true, true], `Pi ${runtime.version}: ${trace}`);
	assert.deepEqual(pick(events, "input").map(e => e.source), ["interactive"], "a custom message is not input");
});

test("a sendUserMessage run is extension input, runs before_agent_start and keeps the forced prompt", t => {
	const events = run(t, "user", "plain"), trace = JSON.stringify(events);
	assert.equal(pick(events, "before_agent_start").length, 3, trace);
	assert.deepEqual(pick(events, "turn_start").map(e => e.forcedPrompt), [true, true, true], trace);
	assert.deepEqual(pick(events, "input").map(e => [e.source, e.text]), [["interactive", "Start the goal probe."], ["extension", "GOAL_CONTINUE_1"], ["extension", "GOAL_CONTINUE_2"]], trace);
	assert.deepEqual(pick(events, "provider").map(e => e.lastRole), ["user", "user", "user"], trace);
});

test("each run shows its own prompt as message_start after agent_start", t => {
	const events = run(t, "user", "competing-arbiter"), trace = JSON.stringify(events);
	const starts = events.filter(e => e.event === "agent_start" || e.event === "message_start");
	const firstPerRun = new Map<number, ProbeEvent>();
	for (const [i, e] of starts.entries()) if (e.event === "message_start" && !firstPerRun.has(e.run)) { assert.equal(starts[i - 1]?.event, "agent_start", trace); firstPerRun.set(e.run, e); }
	assert.deepEqual([...firstPerRun.values()].map(e => [e.role, e.text]), [["user", "Start the goal probe."], ["custom", "PEER_TURN"], ["user", "GOAL_CONTINUE_1"], ["user", "GOAL_CONTINUE_2"]], trace);
});

test("an aborted run settles with aborted: true and nothing more is requested", t => {
	const events = run(t, "user", "abort"), trace = JSON.stringify(events);
	assert.equal(pick(events, "abort").length, 1, trace);
	assert.deepEqual(pick(events, "settled").map(e => e.aborted), [false, true], trace);
	assert.equal(pick(events, "skip").filter(e => e.reason === "aborted").length, 1, trace);
	assert.equal(pick(events, "agent_start").length, 2, trace);
});

test("two requests in one settle both run, out of order; a shared requested flag keeps one", t => {
	const naive = run(t, "user", "competing-naive");
	assert.deepEqual(modelInputs(naive), ["Start the goal probe.", "PEER_TURN", "GOAL_CONTINUE_2", "GOAL_CONTINUE_1"], JSON.stringify(naive));
	const arbiter = run(t, "user", "competing-arbiter"), trace = JSON.stringify(arbiter);
	assert.equal(pick(arbiter, "skip").filter(e => e.reason === "turn_already_requested").length, 1, trace);
	assert.deepEqual(modelInputs(arbiter), ["Start the goal probe.", "PEER_TURN", "GOAL_CONTINUE_1", "GOAL_CONTINUE_2"], trace);
});
