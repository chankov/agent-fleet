// How a real Pi CLI runs /tree against the Hub's tree handlers (Pi 1.1.0 and 1.7.0, fake inference).
// Findings this file pins:
//  - inside session_before_tree ctx.isIdle() is false: Pi counts its own branch navigation
//    as compaction, so the Hub must not refuse a move on isIdle(). (In session_tree it is
//    still false on 1.1.0 and true on 1.7.0; the Hub reads it in neither.)
//  - with nothing in flight the Hub lets the move happen and restores from the new leaf;
//  - a refusal cancels the move and the leaf stays;
//  - a restore that throws comes after Pi moved the leaf, and is reported as failed.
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
const orchestration = fileURLToPath(new URL("./lifecycle/session-orchestration.ts", import.meta.url));
const sessionStart = fileURLToPath(new URL("./session-start.ts", import.meta.url));

const fixture = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { registerSessionOrchestration } from ${JSON.stringify(orchestration)};
import { SESSION_START_STEP_ORDER } from ${JSON.stringify(sessionStart)};
const record = (x: any) => appendFileSync(process.env.TREE_EVENTS!, JSON.stringify(x) + "\n");
const scenario = process.env.TREE_SCENARIO!;
const quiet = { settling: false, compaction: false, ownsAttempts: false, runningAgents: 0, runningResearch: 0, panels: 0, goalConfirmation: false, awaitingDecision: false, retainedInputs: 0, goalFollowUp: false };
export default function (pi: any) {
  const steps = Object.fromEntries(SESSION_START_STEP_ORDER.map((name: string) => [name, async () => {}]));
  registerSessionOrchestration(pi, steps as any, { finishEvidence() {}, shutdownComs: async () => {}, shutdownMonitor: async () => {}, removeExemptions() {}, terminateChildren() {}, clearPoolWidget() {} }, {
    state: (ctx: any) => { record({ event: "state", idle: ctx.isIdle() }); return scenario === "busy" ? { ...quiet, runningAgents: 1 } : quiet; },
    restore: async (ctx: any) => { record({ event: "restore", leaf: ctx.sessionManager.getLeafId(), idle: ctx.isIdle() }); if (scenario === "fail") throw new Error("restore broke"); },
    restored: () => record({ event: "restored" }),
    failed: (_ctx: any, error: any) => record({ event: "failed", message: error?.message }),
  });
  pi.registerCommand("probe-tree", { description: "move to the first answer", handler: async (_args: string, ctx: any) => {
    const target = ctx.sessionManager.getBranch().find((e: any) => e.type === "message" && e.message?.role === "assistant");
    const before = ctx.sessionManager.getLeafId();
    const result = await ctx.navigateTree(target.id, {});
    record({ event: "navigated", cancelled: result.cancelled === true, moved: ctx.sessionManager.getLeafId() !== before, atTarget: ctx.sessionManager.getLeafId() === target.id, target: target.id });
  } });
  pi.registerProvider("tree-fixture", {
    name: "tree-fixture", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "tree-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const msg: any = { role: "assistant", content: [{ type: "text", text: "ok" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: "stop", message: msg }); stream.end();
      });
      return stream;
    },
  });
}
`;

type Scenario = "free" | "busy" | "fail";
type Event = Record<string, any> & { event: string };

function run(t: TestContext, scenario: Scenario): Event[] {
	const dir = mkdtempSync(join(tmpdir(), "tree-pi-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "agent"));
	writeFileSync(join(dir, "package.json"), '{"type":"module"}');
	writeFileSync(join(dir, "probe.ts"), fixture);
	writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({ compaction: { enabled: false } }));
	const launcher = join(dir, "pi");
	symlinkSync(runtime.cli, launcher);
	const result = spawnSync(launcher, ["--mode", "json", "-p", "--no-extensions", "--session-dir", join(dir, "sessions"), "-e", join(dir, "probe.ts"), "--model", "tree-fixture/m", "First question.", "Second question.", "/probe-tree"], {
		cwd: dir, timeout: 30000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
		env: { PATH: process.env.PATH!, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "agent"), PI_OFFLINE: "1", AGENT_SKILLS_NO_UPDATE_CHECK: "1", TREE_EVENTS: join(dir, "events.jsonl"), TREE_SCENARIO: scenario },
	});
	assert.equal(result.error, undefined, String(result.error));
	assert.equal(result.status, 0, result.stderr);
	const file = join(dir, "events.jsonl");
	return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line) as Event) : [];
}

const pick = (events: Event[], name: string) => events.filter(e => e.event === name);

test("with nothing in flight the move happens, although Pi reports the session as not idle", t => {
	const events = run(t, "free"), trace = JSON.stringify(events);
	assert.deepEqual(pick(events, "state").map(e => e.idle), [false], trace);
	assert.deepEqual(pick(events, "navigated").map(e => [e.cancelled, e.moved, e.atTarget]), [[false, true, true]], trace);
	assert.deepEqual(pick(events, "restore").map(e => e.leaf === pick(events, "navigated")[0].target), [true], trace);
	assert.equal(pick(events, "restored").length, 1, trace);
});

test("a refusal cancels the move and the leaf stays", t => {
	const events = run(t, "busy"), trace = JSON.stringify(events);
	assert.deepEqual(pick(events, "navigated").map(e => [e.cancelled, e.moved]), [[true, false]], trace);
	assert.equal(pick(events, "restore").length, 0, trace);
});

test("a restore that throws after Pi moved the leaf is reported as failed", t => {
	const events = run(t, "fail"), trace = JSON.stringify(events);
	assert.deepEqual(pick(events, "navigated").map(e => [e.cancelled, e.moved]), [[false, true]], trace);
	assert.deepEqual(pick(events, "failed").map(e => e.message), ["restore broke"], trace);
	assert.equal(pick(events, "restored").length, 0, trace);
});
