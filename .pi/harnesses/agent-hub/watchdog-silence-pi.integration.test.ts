// What a real Pi CLI in JSON mode, run the way the Hub runs a specialist, writes to stdout
// while it works (Pi 1.1.0 and 1.7.0, fake inference). This is the evidence for the
// watchdog's silence rule: "observed activity" is any line the specialist writes.
// Findings this file pins (the same on both versions):
//  - A model that writes sends a message_update per delta. A model that has not sent its
//    first token yet sends nothing: the wait for the provider is silent.
//  - A tool sends tool_execution_start, then bash sends one empty tool_execution_update
//    when the command starts and more only when output arrives. A silent command sends
//    nothing until tool_execution_end.
//  - tool_execution_start comes before the tool_call hooks run. A hook that waits for a
//    human decision (Damage-Control's escalation) is a silent gap after that start; the
//    stream cannot tell it from a silent command. The Hub knows of the wait only from its
//    own approval path (access-approval.ts, damage-guard-broker.ts), so that is where the
//    silence clock must pause.
//  - A tool's onUpdate reaches the Hub as tool_execution_update. The delegate tool calls
//    onUpdate only when it spawns, queues or falls back (delegate.ts); a working helper's
//    activity goes to delegations/events.jsonl, which the Hub already watches
//    (dispatch-observability.ts). The silence rule has to count one of the two.
//  - spawn.ts today handles only message_update text/thinking deltas, tool_execution_start,
//    tool_execution_end, message_end and agent_end; it drops tool_execution_update.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePiTestRuntime } from "../../../bin/test/helpers/pi-runtime.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const runtime = resolvePiTestRuntime({ root });
/** A pause the fixture makes on purpose. */
const QUIET_MS = 2500;
/** The spacing of deliberate activity. */
const STEP_MS = 250;

const fixture = String.raw`
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Type } from "typebox";
const scenario = process.env.SILENCE_SCENARIO!;
const QUIET = Number(process.env.SILENCE_QUIET_MS), STEP = Number(process.env.SILENCE_STEP_MS);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const call = (name: string, args: any) => ({ type: "toolCall", id: "t1", name, arguments: args });
const firstTool: Record<string, any> = {
  output: call("bash", { command: "for i in 1 2 3 4 5 6; do echo tick$i; sleep " + STEP / 1000 + "; done" }),
  silent: call("bash", { command: "sleep " + QUIET / 1000 }),
  approval: call("bash", { command: "echo approved" }),
  progress: call("probe_progress", {}),
};
let calls = 0;
export default function (pi: any) {
  // Stands in for Damage-Control's tool_call hook while it waits for a human decision.
  pi.on("tool_call", async (event: any) => { if (scenario === "approval" && event.toolName === "bash") await wait(QUIET); });
  // A long tool that reports its progress through onUpdate.
  pi.registerTool({ name: "probe_progress", label: "Probe progress", description: "Reports progress while it works.", parameters: Type.Object({}),
    async execute(_id: string, _params: any, _signal: any, onUpdate: any) {
      for (let i = 0; i < 6; i++) { await wait(STEP); onUpdate?.({ content: [{ type: "text", text: "step " + i }], details: undefined }); }
      return { content: [{ type: "text", text: "progress done" }], details: undefined };
    } });
  pi.registerProvider("silence-fixture", {
    name: "silence-fixture", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "silence-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any) {
      const stream = createAssistantMessageEventStream();
      const n = ++calls;
      (async () => {
        // The provider has not answered yet: a slow first token.
        if (scenario === "thinking" && n === 1) await wait(QUIET);
        const msg: any = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        const tool = n === 1 ? firstTool[scenario] : undefined;
        if (tool) {
          msg.content.push(tool); msg.stopReason = "toolUse";
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: tool, partial: msg });
        } else {
          msg.content.push({ type: "text", text: "" });
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          const pieces = scenario === "writing" && n === 1 ? 6 : 1;
          for (let i = 0; i < pieces; i++) {
            if (pieces > 1) await wait(STEP);
            const delta = "word" + i + " ";
            msg.content[0].text += delta;
            stream.push({ type: "text_delta", contentIndex: 0, delta, partial: msg });
          }
          stream.push({ type: "text_end", contentIndex: 0, content: msg.content[0].text, partial: msg });
        }
        stream.push({ type: "done", reason: msg.stopReason, message: msg });
        stream.end();
      })();
      return stream;
    },
  });
}
`;

type Scenario = "writing" | "thinking" | "output" | "silent" | "approval" | "progress";
/** One stdout line of the child, as the Hub would receive it. */
interface Seen { at: number; type: string; detail?: string }

async function run(t: TestContext, scenario: Scenario): Promise<Seen[]> {
	const dir = mkdtempSync(join(tmpdir(), "silence-pi-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "agent"));
	writeFileSync(join(dir, "package.json"), '{"type":"module"}');
	writeFileSync(join(dir, "probe.ts"), fixture);
	writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({ compaction: { enabled: false } }));
	const launcher = join(dir, "pi");
	symlinkSync(runtime.cli, launcher);
	const child = spawn(launcher, ["--mode", "json", "-p", "--no-extensions", "--no-skills", "--no-context-files", "--session-dir", join(dir, "sessions"),
		"-e", join(dir, "probe.ts"), "--model", "silence-fixture/m", "--tools", "bash,probe_progress", "Work."], {
		cwd: dir, stdio: ["ignore", "pipe", "pipe"],
		env: { PATH: process.env.PATH!, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "agent"), PI_OFFLINE: "1", AGENT_SKILLS_NO_UPDATE_CHECK: "1",
			SILENCE_SCENARIO: scenario, SILENCE_QUIET_MS: String(QUIET_MS), SILENCE_STEP_MS: String(STEP_MS) },
	});
	const start = Date.now(), seen: Seen[] = [];
	let buffer = "", stderr = "";
	child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
	child.stdout.setEncoding("utf8").on("data", chunk => {
		const at = Date.now() - start;
		buffer += chunk;
		for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
			const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
			if (!line.trim()) continue;
			const event = JSON.parse(line);
			const detail = event.type === "message_update" ? event.assistantMessageEvent?.type
				: event.type === "tool_execution_update" ? (JSON.stringify(event.partialResult?.content ?? []) === "[]" ? "empty" : "content")
				: event.type === "tool_execution_start" || event.type === "tool_execution_end" ? event.toolName : undefined;
			seen.push({ at, type: event.type, ...(detail ? { detail } : {}) });
		}
	});
	const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
	const code = await new Promise<number | null>(resolve => child.on("close", resolve));
	clearTimeout(timer);
	assert.equal(code, 0, stderr);
	t.diagnostic(`Pi ${runtime.version} ${scenario}: ${JSON.stringify(seen)}`);
	return seen;
}

const label = (e: Seen) => e.type + (e.detail ? `(${e.detail})` : "");
/** The longest pause between two lines, and the line that ended it. */
function longestGap(seen: Seen[], from = 0, to = seen.length - 1): { ms: number; after: Seen; before: Seen } {
	let best = { ms: -1, after: seen[from], before: seen[from] };
	for (let i = from + 1; i <= to; i++) if (seen[i].at - seen[i - 1].at > best.ms) best = { ms: seen[i].at - seen[i - 1].at, after: seen[i], before: seen[i - 1] };
	return best;
}
/** The lines a tool sends between its start and its end, both included. */
function toolSpan(seen: Seen[], tool: string): { start: number; end: number; inner: string[] } {
	const start = seen.findIndex(e => e.type === "tool_execution_start" && e.detail === tool);
	const end = seen.findIndex(e => e.type === "tool_execution_end" && e.detail === tool);
	assert.ok(start >= 0 && end > start, JSON.stringify(seen));
	return { start, end, inner: seen.slice(start + 1, end).map(label) };
}
/** Clearly longer than any pause in deliberate activity, clearly shorter than QUIET_MS. */
const ACTIVE_MAX_GAP = QUIET_MS / 2, SILENT_MIN_GAP = QUIET_MS * 0.6;

test("a model that writes sends a line per delta; the run has no long pause", async t => {
	const seen = await run(t, "writing"), trace = JSON.stringify(seen);
	assert.equal(seen.filter(e => e.detail === "text_delta").length, 6, trace);
	assert.ok(longestGap(seen).ms < ACTIVE_MAX_GAP, trace);
});

test("waiting for the model's first token is silent", async t => {
	const seen = await run(t, "thinking"), trace = JSON.stringify(seen);
	const gap = longestGap(seen);
	assert.ok(gap.ms >= SILENT_MIN_GAP, trace);
	// The pause ends when the provider starts the assistant message.
	assert.equal(gap.after.type, "message_start", trace);
	assert.equal(label(seen[seen.indexOf(gap.after) + 1]), "message_update(text_start)", trace);
});

test("bash sends an empty update when the command starts, then one per output", async t => {
	const seen = await run(t, "output"), trace = JSON.stringify(seen);
	const span = toolSpan(seen, "bash");
	assert.equal(span.inner[0], "tool_execution_update(empty)", trace);
	assert.ok(span.inner.slice(1).every(x => x === "tool_execution_update(content)"), trace);
	assert.ok(span.inner.length >= 4, trace);
	assert.ok(longestGap(seen, span.start, span.end).ms < ACTIVE_MAX_GAP, trace);
});

test("a silent command sends nothing after its first empty update until it ends", async t => {
	const seen = await run(t, "silent"), trace = JSON.stringify(seen);
	const span = toolSpan(seen, "bash");
	assert.deepEqual(span.inner, ["tool_execution_update(empty)"], trace);
	assert.ok(seen[span.end].at - seen[span.end - 1].at >= SILENT_MIN_GAP, trace);
});

test("a tool_call hook waiting for a decision is a silent gap right after tool_execution_start", async t => {
	const seen = await run(t, "approval"), trace = JSON.stringify(seen);
	const span = toolSpan(seen, "bash");
	// The start is already out; the next line comes only when the hook lets the command run.
	assert.equal(span.inner[0], "tool_execution_update(empty)", trace);
	assert.ok(seen[span.start + 1].at - seen[span.start].at >= SILENT_MIN_GAP, trace);
});

test("a tool's onUpdate reaches the stream as tool_execution_update", async t => {
	const seen = await run(t, "progress"), trace = JSON.stringify(seen);
	const span = toolSpan(seen, "probe_progress");
	assert.deepEqual(span.inner, Array(6).fill("tool_execution_update(content)"), trace);
	assert.ok(longestGap(seen, span.start, span.end).ms < ACTIVE_MAX_GAP, trace);
});
