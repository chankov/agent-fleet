import test from "node:test";
import assert from "node:assert/strict";
import { createContextPressureLifecycle, createContextPressureRootState } from "./context-pressure.ts";

test("context pressure aborts before compaction, compacts after settle, and replays deferred input", async () => {
	const root = createContextPressureRootState(); const sent: any[] = []; const order: string[] = [];
	let compactOptions: any;
	const ctx: any = { hasUI: true, model: { contextWindow: 100 }, getContextUsage: () => ({ tokens: 89, contextWindow: 100, percent: 89 }), ui: { setStatus() {}, notify(message: string) { order.push(message); } }, abort() { order.push("abort"); }, compact(options: any) { compactOptions = options; order.push("compact"); }, isIdle: () => false };
	const lifecycle = createContextPressureLifecycle({ getState: () => root, setPressure: value => { root.pressure = value; }, getCurrentContext: () => ctx, appendEntry: () => {}, sendUserMessage: (content, options) => sent.push([content, options]), resolveCapabilities: () => order.push("resolve"), applyWorkMode: () => order.push("work"), modelWorkBlocked: () => false });
	lifecycle.messageEnd({ message: { role: "toolResult", content: ["large enough to cross the automatic threshold"] } }, ctx);
	assert.equal(root.automaticPending, true); assert.ok(order.includes("abort")); assert.equal(compactOptions, undefined);
	lifecycle.agentSettled(ctx); assert.equal(order.at(-1), "compact");
	root.deferredInputs.push({ text: "continue", streamingBehavior: "steer" }); compactOptions.onComplete();
	assert.equal(root.automaticRunning, false); assert.deepEqual(sent, [["continue", { deliverAs: "steer" }]]);
});
