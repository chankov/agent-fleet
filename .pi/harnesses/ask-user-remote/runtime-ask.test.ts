import assert from "node:assert/strict";
import test from "node:test";
import { createEventBus } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js";
import { installAskUserRemote } from "./index.ts";
import { requestRuntimeAsk, type RuntimeQuestion } from "./runtime-ask.ts";
import { QuestionChannel } from "./questions.ts";
import { confirmRecoverAction } from "../agent-hub/recovery-authorization.ts";

const params: RuntimeQuestion = { question: "Още един бюджет?", context: "Същата задача.", options: ["Да", "Не"], allowMultiple: false, allowFreeform: false, allowComment: false };

test("runtime request reaches the installed wrapper and its correlated remote channel", async () => {
	const events = createEventBus(); const owner = { project: "af", peer: "hub", sessionId: "one", startedAt: "now" };
	const channel = new QuestionChannel(() => owner);
	let localSignal: AbortSignal | undefined;
	installAskUserRemote({ events, registerTool() {} }, {
		questionChannel: channel, startRemote: () => null,
		stockFactory: pi => pi.registerTool({ name: "ask_user", execute: (_id, _params, signal) => {
			localSignal = signal; return new Promise(resolve => signal.addEventListener("abort", () => resolve({ details: { cancelled: true } })));
		} }),
	});
	const answer = requestRuntimeAsk(events, "budget-request-1", params, { hasUI: true, ui: { select: () => assert.fail("must use wrapper, not fallback") } } as any);
	await new Promise(r => setImmediate(r));
	const question = channel.list(owner).questions[0];
	assert.equal(question.toolCallId, "budget-request-1");
	assert.equal(channel.submit(owner, question.id, "yes-1", { kind: "selection", selections: ["Да"] }).status, "accepted");
	assert.equal((await answer as any).details.response.selections[0], "Да");
	assert.equal((await answer as any).details.runtimeAsk.requestId, "budget-request-1");
	assert.equal(localSignal?.aborted, true);
	assert.equal(channel.list(owner).questions.length, 0);
	assert.notEqual(channel.submit(owner, question.id, "yes-2", { kind: "selection", selections: ["Да"] }).status, "accepted");
});

test('permission runtime ask bypasses both remote transports but keeps local human UI', async () => {
 const events=createEventBus();const owner={project:'af',peer:'hub',sessionId:'permission',startedAt:'now'};
 const channel=new QuestionChannel(()=>owner);channel.enabled=true;
 let remote=0,stock=0,local=0;
 installAskUserRemote({events,registerTool(){}},{questionChannel:channel,
  startRemote:()=>{remote++;return null;},
  stockFactory:pi=>pi.registerTool({name:'ask_user',execute:()=>{stock++;throw Error('must not use question wrapper');}}),
 });
 const result:any=await requestRuntimeAsk(events,'d6-permission',params,{hasUI:true,ui:{select:async()=>{local++;return 'Да';}}} as any,undefined,undefined,'permission');
 assert.equal(result.details.response.selections[0],'Да');
 assert.equal(local,1);assert.equal(stock,0);assert.equal(remote,0);
 assert.deepEqual(channel.list(owner).questions,[]);
 await assert.rejects(requestRuntimeAsk(events,'d6-headless',params,{hasUI:false} as any,undefined,undefined,'permission'),/no ask-user transport or local UI/);
 assert.equal(remote,0);
});

test("missing wrapper uses local dialog; cancellation and absence of all UI fail closed", async () => {
	const events = createEventBus(); let calls = 0;
	const ctx: any = { hasUI: true, ui: { select: async (_title: string, options: string[]) => { calls++; return options[0]; } } };
	const local = await requestRuntimeAsk(events, "local", params, ctx) as any;
	assert.equal(local.details.response.selections[0], "Да");
	assert.equal(local.details.runtimeAsk.requestId, "local");
	ctx.ui.select = async () => undefined;
	assert.equal((await requestRuntimeAsk(events, "cancel", params, ctx) as any).details.cancelled, true);
	assert.equal(calls, 1);
	await assert.rejects(requestRuntimeAsk(events, "headless", params, { hasUI: false } as any), /no ask-user transport or local UI/);
});

test("aborted runtime question opens neither wrapper nor fallback", async () => {
	const events = createEventBus(); const controller = new AbortController(); controller.abort();
	const result = await requestRuntimeAsk(events, "aborted", params, { hasUI: true, ui: { select: () => assert.fail("cancelled") } } as any, controller.signal);
	assert.equal((result as any).details.cancelled, true);
	assert.equal((result as any).details.runtimeAsk.requestId, "aborted");
});

for (const [name, invalid] of [
	["serialized options", { ...params, options: JSON.stringify(params.options) }],
	["multiple decisions", { ...params, options: ["A", "B", "C"] }],
	["duplicate decisions", { ...params, options: ["Да", "Да"] }],
	["multiple selection", { ...params, allowMultiple: true }],
] as const) {
	test(`runtime single-decision adapter rejects ${name}`, async () => {
		await assert.rejects(requestRuntimeAsk(createEventBus(), "invalid", invalid as any, { hasUI: true, ui: { select: () => assert.fail("invalid schema") } } as any), /Invalid runtime ask question/);
	});
}

test("a recovery question over the remote channel consumes its nonce once, only for its own task and request", async () => {
	const events = createEventBus();
	const owner = { project: "af", peer: "hub", sessionId: "retry", startedAt: "now" };
	const channel = new QuestionChannel(() => owner);
	installAskUserRemote({ events, registerTool() {} }, {
		questionChannel: channel, startRemote: () => null,
		stockFactory: pi => pi.registerTool({ name: "ask_user", execute: (_id, _params, signal) => new Promise(resolve => signal.addEventListener("abort", () => resolve({ details: { cancelled: true } }))) }),
	});
	let taskId = "task-one";
	const consumed: string[] = [];
	const ctx: any = { hasUI: true, ui: { select: () => assert.fail("wrapper owns question"), notify() {} } };
	const ports = {
		taskId: () => taskId, language: () => "English",
		ask: (id: string, question: RuntimeQuestion, askCtx: any, signal: AbortSignal) => requestRuntimeAsk(events, id, question, askCtx, signal),
		startWait() {}, endWait() {}, valid: () => true,
		consume: (nonce: string) => { consumed.push(nonce); return true; },
	};
	const input = { taskId: "task-one", operationId: "cancelled-run", attemptId: "attempt-1", action: "retry" as const, category: "indeterminate" };
	const pending = confirmRecoverAction(input, ctx, ports);
	await new Promise(r => setImmediate(r));
	const question = channel.list(owner).questions[0];
	assert.match(question.context, /task-one/);
	assert.match(question.context, /retry/);
	assert.match(question.context, /cancelled-run/);
	assert.equal(channel.submit(owner, question.id, "retry-answer", { kind: "selection", selections: [question.options[0].title] }).status, "accepted");
	assert.equal(await pending, true);
	assert.deepEqual(consumed, [question.toolCallId], "the nonce is the request id of this one question");
	assert.equal(channel.submit(owner, question.id, "retry-answer", { kind: "selection", selections: [question.options[0].title] }).status, "accepted");
	assert.equal(consumed.length, 1);

	const stale = confirmRecoverAction(input, ctx, ports);
	await new Promise(r => setImmediate(r)); taskId = "task-two";
	const staleQuestion = channel.list(owner).questions[0];
	channel.submit(owner, staleQuestion.id, "stale-answer", { kind: "selection", selections: [staleQuestion.options[0].title] });
	assert.equal(await stale, false);
	assert.equal(consumed.length, 1);

	taskId = "task-one";
	const cancelled = confirmRecoverAction(input, ctx, ports);
	await new Promise(r => setImmediate(r));
	const cancelledQuestion = channel.list(owner).questions[0];
	channel.submit(owner, cancelledQuestion.id, "cancel-answer", null);
	assert.equal(await cancelled, false);
	assert.equal(consumed.length, 1);
});
