import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import contextContinuityChild from "./context-continuity-child.ts";

// The adapter only arms under a verified Pi runtime, which it detects from the launcher.
const piCli = fileURLToPath(new URL("../../../node_modules/@earendil-works/pi-coding-agent/dist/cli.js", import.meta.url));

function child() {
 const handlers = new Map<string, (...args: any[]) => any>(), entries: any[] = [];
 const sent: any[] = [];
 const pi: any = { on: (name: string, handler: any) => handlers.set(name, handler), appendEntry: (type: string, data: unknown) => entries.push({ type, data }), sendMessage: (message: any, options: any) => sent.push({ message, options }) };
 const launcher = process.argv[1]; process.argv[1] = piCli;
 try { contextContinuityChild(pi); } finally { process.argv[1] = launcher; }
 const state = { tokens: 0, aborts: 0, compacts: 0 };
 const ctx: any = { cwd: process.cwd(), model: { contextWindow: 1000 }, sessionManager: { getSessionId: () => "s", getBranch: () => [] },
  getContextUsage: () => ({ tokens: state.tokens, contextWindow: 1000, percent: state.tokens / 10 }), abort: () => { state.aborts++; },
  // Like Pi: the compaction is saved (session_compact) before its callback reports completion.
  compact(options: any) { state.compacts++; void Promise.resolve(handlers.get("session_compact")?.({}, ctx)).then(() => options?.onComplete?.()); } };
 const emit = (name: string, event: any = {}) => handlers.get(name)!(event, ctx);
 return { state, entries, emit, sent, phases: () => entries.filter(entry => entry.type === "agent-fleet-compaction-monitor").map(entry => entry.data.phase) };
}

test("native child: a compacted baseline between target and ceiling keeps working until growth re-arms compaction", async () => {
 const c = child();
 await c.emit("session_start"); await c.emit("session_compact");
 c.state.tokens = 750; await c.emit("turn_end");
 c.state.tokens = 820; c.emit("context"); c.emit("context");
 assert.equal(c.state.aborts, 0, "an unattended child is not cancelled while compaction re-arms by growth");
 assert.deepEqual(c.phases().filter(phase => phase.startsWith("ceiling")), ["ceiling_exceeded"]);
 c.state.tokens = 860; c.emit("context");
 assert.equal(c.state.aborts, 1, "one band of growth interrupts for compaction");
});

test("native child: a compacted baseline at or above the ceiling still stops work", async () => {
 const c = child();
 await c.emit("session_start"); await c.emit("session_compact");
 c.state.tokens = 850; await c.emit("turn_end"); c.emit("context");
 assert.equal(c.state.aborts, 1);
 assert.ok(c.phases().includes("ceiling_blocked"));
});

test("native child: Pi's own compaction after the adapter stopped the run still continues the run", async () => {
 // Observed with a real model: a tool result pushed usage past 70%, the adapter stopped the run, Pi
 // compacted on its own before the stop landed, and the run ended aborted with no continuation.
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 650;
 await c.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(400) }] } });
 assert.equal(c.state.aborts, 1, "the adapter stops the run at the target");
 await c.emit("session_compact");
 await c.emit("agent_settled", { aborted: true });
 assert.equal(c.state.compacts, 0, "the history is not compacted a second time");
 assert.equal(c.sent.length, 1, "one continuation is sent");
 assert.equal(c.sent[0].message.customType, "agent-fleet-context-continuation");
 assert.equal(c.sent[0].options.triggerTurn, true);
 assert.ok(c.phases().includes("native_compaction"));
 await c.emit("agent_settled", { aborted: false });
 assert.equal(c.sent.length, 1, "and only once");
});

test("native child: Pi's own threshold compaction waits for the adapter's compaction once the run is stopped for it", async () => {
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 650;
 await c.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(400) }] } });
 assert.deepEqual(await c.emit("session_before_compact", { reason: "threshold" }), { cancel: true });
 assert.equal(await c.emit("session_before_compact", { reason: "overflow" }), undefined, "an overflow recovery is never blocked");
 assert.ok(c.phases().includes("native_deferred"));
});

test("native child: a stopped run first writes its findings down in one checkpoint turn, then compacts and continues", async () => {
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 650;
 await c.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(400) }] } });
 assert.equal(c.state.aborts, 1);
 await c.emit("agent_settled", { aborted: true });
 assert.equal(c.state.compacts, 0, "no compaction before the checkpoint");
 assert.equal(c.sent.at(-1).message.customType, "agent-fleet-context-checkpoint");
 assert.equal(c.sent.at(-1).options.triggerTurn, true);
 // The checkpoint turn itself is not stopped, even though the run is still past the target.
 c.emit("context");
 await c.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "y".repeat(100) }] } });
 assert.equal(c.state.aborts, 1);
 await c.emit("agent_settled", { aborted: false });
 assert.equal(c.state.compacts, 1, "then the history is compacted once");
 assert.equal(c.sent.at(-1).message.customType, "agent-fleet-context-continuation");
 assert.deepEqual(c.phases().filter(p => ["checkpoint_requested", "started", "restored", "continuation_requested"].includes(p)), ["checkpoint_requested", "started", "restored", "continuation_requested"]);
});

test("native child: past the ceiling there is no room for a checkpoint turn, so the history is compacted at once", async () => {
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 650;
 await c.emit("message_end", { message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(400) }] } });
 c.state.tokens = 950; // parallel tool results of the same step landed meanwhile
 await c.emit("agent_settled", { aborted: true });
 assert.equal(c.state.compacts, 1);
 assert.equal(c.sent.at(-1).message.customType, "agent-fleet-context-continuation");
 assert.ok(c.phases().includes("checkpoint_skipped"));
});

test("native child: results of one step past 50% and past 60% each carry one checkpoint note", async () => {
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 300;
 await c.emit("message_end", { message: { role: "assistant", content: [] } });
 const result = (chars: number) => c.emit("tool_result", { toolName: "read", content: [{ type: "text", text: "x".repeat(chars) }] });
 assert.equal(await result(400), undefined, "40%: no note");
 const first = await result(600);
 assert.match(JSON.stringify(first), /Fleet context checkpoint/, "the step's results together pass 50%");
 assert.equal(await result(40), undefined, "once per level");
 assert.match(JSON.stringify(await result(400)), /Fleet context checkpoint/, "past 60% again");
 assert.equal(await result(400), undefined);
 await c.emit("session_compact");
 await c.emit("message_end", { message: { role: "assistant", content: [] } });
 assert.match(JSON.stringify(await result(1000)), /Fleet context checkpoint/, "a new episode after compaction");
});
