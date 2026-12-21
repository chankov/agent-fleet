import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import contextContinuityChild from "./context-continuity-child.ts";

// The adapter only arms under a verified Pi runtime, which it detects from the launcher.
const piCli = fileURLToPath(new URL("../../../node_modules/@earendil-works/pi-coding-agent/dist/cli.js", import.meta.url));

function child(window = 1000, maxTokens?: number) {
 const handlers = new Map<string, (...args: any[]) => any>(), entries: any[] = [];
 const sent: any[] = [];
 let tools = ["read","grep"];
 const pi: any = { getActiveTools: () => [...tools], setActiveTools: (names:string[]) => { tools = [...names]; }, on: (name: string, handler: any) => handlers.set(name, handler), appendEntry: (type: string, data: unknown) => entries.push({ type, data }), sendMessage: (message: any, options: any) => sent.push({ message, options }) };
 const launcher = process.argv[1]; process.argv[1] = piCli;
 try { contextContinuityChild(pi); } finally { process.argv[1] = launcher; }
 const state = { tokens: 0, aborts: 0, compacts: 0, fail: false };
 const ctx: any = { cwd: process.cwd(), model: { contextWindow: window, maxTokens }, sessionManager: { getSessionId: () => "s", getBranch: () => [] },
  getContextUsage: () => ({ tokens: state.tokens, contextWindow: window, percent: state.tokens / window * 100 }), abort: () => { state.aborts++; },
  // Like Pi: the compaction is saved (session_compact) before its callback reports completion.
  compact(options: any) { state.compacts++; if(state.fail){ options.onError(new Error("summary failed")); return; } void Promise.resolve(handlers.get("session_compact")?.({}, ctx)).then(() => options?.onComplete?.()); } };
 const emit = (name: string, event: any = {}) => handlers.get(name)!(event, ctx);
 return { state, entries, emit, sent, tools:pi.getActiveTools, phases: () => entries.filter(entry => entry.type === "agent-fleet-compaction-monitor").map(entry => entry.data.phase) };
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

async function checkpoint() {
 const c = child();
 await c.emit("session_start");
 c.state.tokens = 720;
 await c.emit("context");
 await c.emit("turn_end");
 await c.emit("context");
 await c.emit("agent_settled", { aborted: true });
 return c;
}

test("checkpoint accepts one answer, blocks tool effects and restores the original catalog", async () => {
 const c = await checkpoint();
 assert.deepEqual(c.tools(), []);
 await c.emit("context");
 await c.emit("message_end", { message: { role:"assistant", content:[
  {type:"text",text:"findings"}, {type:"toolCall",name:"grep",arguments:{}}
 ] } });
 for (const toolName of ["grep","write"]) {
  const block = await c.emit("tool_call", { toolName });
  assert.ok(block.block && block.terminate);
 }
 assert.equal(c.state.aborts, 2);
 await c.emit("agent_settled", { aborted:true });
 assert.equal(c.state.compacts, 1);
 assert.deepEqual(c.tools(), ["read","grep"]);
 assert.equal(await c.emit("tool_call", { toolName:"read" }), undefined);
 assert.equal(c.sent.at(-1).message.customType, "agent-fleet-context-continuation");
});

test("only one threshold deferral per interruption, native recovery wins exactly once", async () => {
 const c = await checkpoint();
 const threshold = () => c.emit("session_before_compact", {reason:"threshold"});
 assert.deepEqual(await threshold(), {cancel:true});
 assert.equal(await threshold(), undefined);
 await c.emit("session_compact");
 await c.emit("agent_settled", {aborted:false});
 await c.emit("agent_settled", {aborted:false});
 assert.equal(c.state.compacts, 0);
 assert.equal(c.phases().filter(p => p === "native_deferred").length, 1);
 assert.equal(c.phases().filter(p => p === "continuation_requested").length, 1);
 assert.deepEqual(c.tools(), ["read","grep"]);
});

test("cancelled checkpoint releases native compaction and never resumes", async () => {
 const c = await checkpoint();
 await c.emit("agent_settled", {aborted:true});
 assert.equal(await c.emit("session_before_compact", {reason:"threshold"}), undefined);
 await c.emit("agent_settled", {aborted:false});
 assert.equal(c.state.compacts, 0);
 assert.equal(c.sent.length, 1);
 assert.deepEqual(c.tools(), ["read","grep"]);
});

test("output room can require direct compaction below the percentage target", async () => {
 const c = child(16000, 4096);
 await c.emit("session_start");
 c.state.tokens = 10880; // exactly 1,024 left beyond Pi's safety margin
 await c.emit("context");
 assert.equal(c.state.aborts, 0);
 c.state.tokens++;
 await c.emit("context");
 assert.equal(c.state.aborts, 1);
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1);
 assert.ok(c.phases().includes("checkpoint_skipped"));
 assert.ok(!c.phases().includes("checkpoint_requested"));
 c.state.tokens = 11000;
 await c.emit("context");
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1, "an oversized retained baseline cannot create a recovery loop");
 assert.equal(c.state.aborts, 2);
});

test("checkpoint rechecks headroom at the request boundary", async () => {
 const c = child(272000, 128000);
 await c.emit("session_start");
 c.state.tokens = 201728;
 await c.emit("turn_end");
 await c.emit("context");
 await c.emit("agent_settled", {aborted:true});
 c.state.tokens = 269491;
 await c.emit("context");
 assert.equal(c.state.aborts, 2);
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1);
 assert.deepEqual(c.tools(), ["read","grep"]);
});

test("failed compaction cannot retry the checkpoint or replay a tool", async () => {
 const c = await checkpoint();
 c.state.fail = true;
 await c.emit("context");
 await c.emit("agent_settled", {aborted:false});
 await c.emit("turn_end");
 await c.emit("context");
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1);
 assert.equal(c.sent.length, 1);
 assert.deepEqual(c.tools(), ["read","grep"]);
 assert.equal(c.phases().filter(p => p === "failed").length, 1);
 assert.equal(await c.emit("session_before_compact", {reason:"threshold"}), undefined);
});

test("checkpoint rejects a second model request even if malformed arguments bypass tool_call", async () => {
 const c = await checkpoint();
 await c.emit("context");
 await c.emit("context");
 assert.equal(c.state.aborts, 2);
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1);
 assert.equal(c.sent.length, 2);
});

test("a large tool result crossing 95 percent goes directly to compaction", async () => {
 const c = child(272000,128000);
 await c.emit("session_start");
 c.state.tokens = 188613;
 await c.emit("message_end",{message:{role:"toolResult",content:[{type:"text",text:"x".repeat(51000)}]}});
 c.state.tokens = 269491;
 await c.emit("agent_settled", {aborted:true});
 assert.equal(c.state.compacts, 1);
 assert.deepEqual(c.sent.map(m=>m.message.customType),["agent-fleet-context-continuation"]);
});

test("cancelling a checkpoint does not abort the next human input in a standalone session", async () => {
 const c = await checkpoint();
 await c.emit("agent_settled",{aborted:true});
 const before=c.state.aborts;
 c.state.tokens=100;
 await c.emit("input",{source:"interactive",text:"next request"});
 await c.emit("context");
 assert.equal(c.state.aborts,before);
 assert.equal(c.sent.length,1);
});
