import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createActionExecutors } from "./action-executors.ts";
import { applyProcessClassification, createProcessState, noteProcessStage } from "../process-obligations.ts";
import { adoptTaskTriageState, applyTaskTriageAdditions } from "../task-triage-obligations.ts";
import { createTaskTriageRuntime } from "../task-triage-runtime.ts";
import { PROFILE_ENV, setActiveProfile } from "../policy/profile-runtime.ts";

const allowProfile: any = {
	version: 2,
	defaults: { model: "omlx/laguna", thinking: "off" },
	fallback: "none",
	routing: "native",
	"allowed-models": ["omlx/laguna", "omlx/qwen"],
};

function withProfile(profile: any | undefined, name: string, run: () => Promise<void>) {
	const previous = process.env[PROFILE_ENV];
	setActiveProfile(profile ? { name, profile } : undefined);
	return run().finally(() => {
		if (previous === undefined) delete process.env[PROFILE_ENV];
		else process.env[PROFILE_ENV] = previous;
	});
}

function comsDeps(overrides: Record<string, unknown> = {}) {
	let sent = 0;
	return {
		sent: () => sent,
		budget: {},
		artifacts: {},
		hubState: { getPendingHandoff: () => null, setPendingHandoff() {} },
		provisionalCapabilityRefusal: () => null,
		getTaskTier: () => "feature",
		setTaskTier() {},
		getTaskTierAssumed: () => false,
		setTaskTierAssumed() {},
		getTaskDispatchCount: () => 0,
		getTaskResearchCount: () => 0,
		getTurnReport: () => ({}),
		getAssertions: () => [],
		setAssertions() {},
		currentTaskId: () => "task-1",
		currentRevision: () => "rev-1",
		getIdentity: () => ({}),
		getComs: () => ({
			send: async ({ target }: { target: string }) => {
				sent++;
				return { msg_id: "m1", target, target_session: "s1", hops: 0 };
			},
		}),
		resolveTarget: (target: string) => ({ name: target, model: "omlx/qwen" }),
		appendMachineHandoffSections: (brief: string) => brief,
		markPeerAddressed() {},
		...overrides,
	};
}

for (const restored of [false, true]) test(`native task scope classification ${restored ? "after reload permits editing" : "initially permits reading"} without manual recovery`, async () => {
 let state = restored ? applyProcessClassification(createProcessState(), { risk: "low", scope: "read-only", reason: "prior task" }).state : createProcessState();
 const runtime = createTaskTriageRuntime({ root: process.cwd(), persist() {} });
 if (restored) runtime.restore([]);
 // coms-inbound is delivered by sendMessage, not as interactive human input.
 runtime.input("Native task message", "extension");
 let blocked = false, writes = 0;
 const deps = comsDeps({
  getTaskTier: () => "small", getTaskTierAssumed: () => !restored,
  getProcessState: () => state, setProcessState: (value: typeof state) => { state = value; }, persistProcessState() {},
  processBlock: () => blocked ? { reason: "process_state_corrupt", message: "recovery required" } : null,
  budget: { currentBudget: () => ({ agentTurnMs: 600_000 }), updateModeStatus() {} },
  adoptTaskTriage: (taskId: string, newTask: boolean, expandedScope?: string) => adoptTaskTriageState({
   runtime, taskId, newTask, expandedScope, pendingTransition: false, state,
   persist() { writes++; }, onPostCommitFailure() { blocked = true; },
  }),
 });
 const result = await createActionExecutors(deps as any).executeSetTaskTier("native", {
  tier: "small", risk: "low", scope: restored ? "small" : "read-only", reason: "authorized native task",
 } as any, undefined, undefined, {} as any);
 assert.equal(blocked, false, "missing interactive input is not a persistence failure");
 assert.equal(result.details?.status, "ok");
 assert.equal(state.scope, restored ? "small" : "read-only");
 assert.ok(writes > 0);
 assert.equal(runtime.inputRevision, undefined, "native text must not acquire human-input authority");
 assert.equal(runtime.calls, 0);
});

test("classification reports a post-commit process block instead of success", async () => {
 let blocked = false;
 const deps = comsDeps({
  getTaskTier: () => "small", getProcessState: () => createProcessState(),
  processBlock: () => blocked ? { reason: "process_state_corrupt", message: "checked recovery required" } : null,
  adoptTaskTriage: async () => { blocked = true; return createProcessState(); },
  budget: { currentBudget: () => ({ agentTurnMs: 600_000 }), updateModeStatus() {} },
 });
 const result = await createActionExecutors(deps as any).executeSetTaskTier("blocked", {
  tier: "small", risk: "low", scope: "small", reason: "scope change",
 } as any, undefined, undefined, {} as any);
 assert.equal(result.details?.status, "refused");
 assert.equal(result.details?.reason, "process_state_corrupt");
});

test("coms_send refuses process transitions and unbound action confirmation before sending", async () => {
 await withProfile(allowProfile, "local-duo", async () => {
  const plan = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["wide_change"] }, { taskId: "task-1", evaluationId: "eval", inputRevision: "rev" });
  const action = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["irreversible_execution"] }, { taskId: "task-1", evaluationId: "eval", inputRevision: "rev" });
  for (const [depsOverride, reason] of [
   [{ processBlock: () => ({ reason: "task_transition_pending", message: "transition" }) }, "task_transition_pending"],
   [{ processBlock: () => ({ reason: "process_state_corrupt", message: "persistence failed" }) }, "process_state_corrupt"],
   [{ getProcessState: () => action }, "action_confirmation_unsupported"],
  ] as const) {
   const deps = comsDeps(depsOverride);
   const result = await createActionExecutors(deps as any).executeComsSend("1", { target: "test", prompt: "run migration" } as any, new AbortController().signal, () => {}, {} as any);
   assert.equal((result.details as any).reason, reason); assert.equal(deps.sent(), 0);
  }
  const direct = comsDeps({ getProcessState: () => plan });
  await createActionExecutors(direct as any).executeComsSend("wide", { target: "test", prompt: "execute the authorized plan" } as any, undefined, undefined, {} as any);
  assert.equal(direct.sent(), 1, "wide-change peer work needs no Planner admission");
 });
});

test("coms read operations remain available while effects are process-blocked", async () => {
 let reads = 0;
 const deps = comsDeps({
  processBlock: () => ({ reason: "task_transition_pending", message: "transition" }),
  getComs: () => ({
   scope: { includeExplicit: false },
   list: async () => { reads++; return { project: "test", agents: [], widenRequested: false }; },
   get: () => { reads++; return { status: "pending" }; },
   await: async () => { reads++; return { status: "complete", response: "ok" }; },
  }),
 });
 const tools = createActionExecutors(deps as any);
 assert.equal((await tools.executeComsList("list", {} as any, undefined, undefined, {} as any)).details?.project, "test");
 assert.match((await tools.executeComsGet("get", { msg_id: "m1" }, undefined, undefined, {} as any)).content[0].text, /pending/);
 assert.match((await tools.executeComsAwait("await", { msg_id: "m1" }, undefined, undefined, {} as any)).content[0].text, /ok/);
 assert.equal(reads, 3);
});

test("coms_send allows allowlisted peer model and refuses a foreign model without the blanket native text", async () => {
	await withProfile(allowProfile, "local-duo", async () => {
		const allowedDeps = comsDeps();
		const allowed = createActionExecutors(allowedDeps as any);
		const ok = await allowed.executeComsSend("1", { target: "test", prompt: "joke" } as any, new AbortController().signal, () => {}, {} as any);
		assert.match(ok.content[0].text, /coms_send → test/);
		assert.equal(allowedDeps.sent(), 1);

		const foreignDeps = comsDeps({ resolveTarget: () => ({ name: "claude", model: "anthropic/claude-opus-4-7" }) });
		const foreign = await createActionExecutors(foreignDeps as any).executeComsSend("1", { target: "claude", prompt: "joke" } as any, new AbortController().signal, () => {}, {} as any);
		assert.match(foreign.content[0].text, /refuses peer model "anthropic\/claude-opus-4-7"/);
		assert.doesNotMatch(foreign.content[0].text, /peer execution is disabled/);
		assert.equal(foreignDeps.sent(), 0);
		assert.equal((foreign as any).details.error, "model-profile-allowlist");
	});
});

test("coms_send without allowlist still uses the blanket native ban", async () => {
	const blanket: any = { version: 2, defaults: { model: "omlx/laguna", thinking: "off" }, fallback: "none", routing: "native" };
	await withProfile(blanket, "native-only", async () => {
		const deps = comsDeps();
		const result = await createActionExecutors(deps as any).executeComsSend("1", { target: "test", prompt: "joke" } as any, new AbortController().signal, () => {}, {} as any);
		assert.match(result.content[0].text, /peer execution is disabled/);
		assert.equal(deps.sent(), 0);
	});
});

test("coms_send with allowlist and missing target does not use the profile gate", async () => {
	await withProfile(allowProfile, "local-duo", async () => {
		let sendCalls = 0;
		const deps = comsDeps({
			resolveTarget: () => null,
			getComs: () => ({
				send: async () => {
					sendCalls++;
					throw new Error('Peer "ghost" not found in project "default". Live peers: (none)');
				},
			}),
		});
		await assert.rejects(
			() => createActionExecutors(deps as any).executeComsSend("1", { target: "ghost", prompt: "hi" } as any, new AbortController().signal, () => {}, {} as any),
			/not found/,
		);
		assert.equal(sendCalls, 1);
	});
});

test("assertion source, critical conditions, and current task revision bind through persistence", async () => {
 let assertions: any[] = [], persisted = 0;
 const deps = comsDeps({
  getAssertions: () => assertions, setAssertions: (value: any[]) => { assertions = value; },
  artifacts: { persistAssertions: () => { persisted++; }, updateAssertionStatus() {}, evidencePathExists: () => false, artifactsRoot: () => "/tmp/artifacts" },
  currentTaskId: () => "task-current", currentRevision: () => "revision-current",
  getProcessState: () => applyProcessClassification(createProcessState(), { risk: "low", scope: "small", reason: "fixture" }).state,
 });
 const actions = createActionExecutors(deps as any);
 await actions.executeSetAssertions("set", { assertions: [{ id: "A1", tag: "test", text: "UTC day", source: "user request", reference: "PLAN.md:42", critical_conditions: ["UTC calendar day"], test_command: "node --test utc.test.js" }] } as any, undefined, undefined, { ui: { notify() {} } } as any);
 await actions.executeUpdateAssertion("update", { id: "A1", status: "proven", evidence: "node --test acceptance.test.ts → 11/11 pass" }, undefined, undefined, {} as any);
 assert.equal(assertions[0].testCommand, "node --test utc.test.js"); assert.equal(assertions[0].source, "user request"); assert.equal(assertions[0].reference, "PLAN.md:42");
 assert.deepEqual(assertions[0].criticalConditions, ["UTC calendar day"]);
 assert.equal(assertions[0].evidenceTaskId, "task-current"); assert.equal(assertions[0].evidenceRevision, "revision-current");
 assert.equal(persisted, 2);
});

test("update_assertion cannot prove while risk or review obligations remain open", async () => {
 let assertions: any[] = [{ id: "A1", tag: "test", text: "gate", source: "user", status: "open" }];
 const deps = comsDeps({ getAssertions: () => assertions, setAssertions: (v: any[]) => { assertions = v; }, getProcessState: () => createProcessState(), artifacts: { persistAssertions() {}, updateAssertionStatus() {}, evidencePathExists: () => false, artifactsRoot: () => "/tmp/artifacts" } });
 const result = await createActionExecutors(deps as any).executeUpdateAssertion("u", { id: "A1", status: "proven", evidence: "test passed" } as any, undefined, undefined, {} as any);
 assert.equal((result.details as any).reason, "process_obligations_open"); assert.equal(assertions[0].status, "open");
});

// rankedin, 2026-11-12: the workspace root is a plain folder, so the root revision is
// unavailable; a review recorded over rin-docs must be checked over rin-docs.
test("update_assertion checks each stage over the repositories it was recorded with", async () => {
 let assertions: any[] = [{ id: "P0", tag: "test", text: "PRD valid", source: "plan", status: "open" }];
 let state = applyProcessClassification(createProcessState(), { risk: "high", scope: "wide", reason: "nested workspace" }).state;
 state = noteProcessStage(state, "acceptance", { evidenceRef: "operator:proof", revision: "docs-r1", revisionScopes: ["rin-docs"], changedFiles: ["rin-docs/prd.md"] });
 state = noteProcessStage(state, "review", { evidenceRef: "review:proof", revision: "docs-r1", revisionScopes: ["rin-docs"] });
 const asked: string[] = [];
 const deps = comsDeps({
  getAssertions: () => assertions, setAssertions: (v: any[]) => { assertions = v; }, getProcessState: () => state,
  artifacts: { persistAssertions() {}, updateAssertionStatus() {}, evidencePathExists: () => false, artifactsRoot: () => "/tmp/artifacts" },
  currentRevision: () => "unavailable",
  revisionOf: (_ctx: unknown, scopes: readonly string[]) => { asked.push(scopes.join(",")); return scopes.join(",") === "rin-docs" ? "docs-r1" : "unavailable"; },
 });
 const result = await createActionExecutors(deps as any).executeUpdateAssertion("u", { id: "P0", status: "proven", evidence: "node --test prd.test.js → 3/3 pass" } as any, undefined, undefined, {} as any);
 assert.notEqual((result.details as any)?.reason, "process_obligations_open", JSON.stringify(result.content));
 assert.equal(assertions[0].status, "proven");
 assert.ok(asked.length > 0 && asked.every(key => key === "rin-docs"), asked.join(" | "));
});

test("set_task_tier requires explicit reasoned risk changes and persists process state independently of tier", async () => {
 let process: any = null; const persisted: any[] = [];
 const deps = comsDeps({
  getProcessState: () => process, setProcessState: (value: any) => { process = value; },
  persistProcessState: (value: any) => { persisted.push(value); },
  budget: { currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
 });
 const execute = createActionExecutors(deps as any).executeSetTaskTier;
 const missing = await execute("tier", { tier: "small", risk: "low", scope: "small" } as any, undefined, undefined, {} as any);
 assert.equal((missing.details as any).status, "error"); assert.match(missing.content[0].text, /reason/i);
 const set = await execute("tier", { tier: "small", risk: "high", scope: "small", reason: "security-sensitive change" } as any, undefined, undefined, {} as any);
 assert.equal((set.details as any).risk, "high"); assert.equal(process.review.required, true); assert.equal(persisted.length, 1);
 const lowerTier = await execute("tier", { tier: "trivial" } as any, undefined, undefined, {} as any);
 assert.equal((lowerTier.details as any).tier, "trivial"); assert.equal(process.review.required, true, "budget lowering cannot erase review");
});

test("S1 confirmation addition survives tier downgrade and requires human supersession before new-task reset", async () => {
 let process: any = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["irreversible_execution"] }, { taskId: "task-old", evaluationId: "eval", inputRevision: "input" });
 let resets = 0, approvals = 0;
 const deps = comsDeps({
  getProcessState: () => process, setProcessState: (s: any) => { process = s; }, persistProcessState() {},
  confirmTaskSupersession: async () => { approvals++; return false; },
  budget: { taskResetSnapshot: () => ({}), resetTaskWindow: () => { resets++; }, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
 });
 const run = createActionExecutors(deps as any).executeSetTaskTier;
 const lower = await run("lower", { tier: "trivial" } as any, undefined, undefined, {} as any);
 assert.equal((lower.details as any).tier, "trivial"); assert.equal(process.additions.length, 1);
 const denied = await run("new", { tier: "small", reason: "different task", new_task: true } as any, undefined, undefined, {} as any);
 assert.equal((denied.details as any).reason, "task_supersession_not_authorized"); assert.equal(approvals, 1); assert.equal(resets, 0); assert.equal(process.additions.length, 1);
});

test("new-task reset clears prior acceptance assertions with the task window", async () => {
 let assertions: any[] = [{ id: "A1" }], reset = 0, persisted = 0;
 const deps = comsDeps({
  getAssertions: () => assertions, setAssertions: (value: any[]) => { assertions = value; },
  budget: { taskResetSnapshot: () => ({}), resetTaskWindow: () => { reset++; }, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
  artifacts: { persistAssertions: () => { persisted++; } },
  confirmTaskSupersession: async () => true,
 });
 const result = await createActionExecutors(deps as any).executeSetTaskTier("tier", { tier: "small", new_task: true, reason: "different user task" } as any, undefined, undefined, {} as any);
 assert.match(result.content[0].text, /prior assertion ledger cleared/); assert.deepEqual(assertions, []); assert.equal(reset, 1); assert.equal(persisted, 1); assert.equal((result.details as any).newTask, true);
 assert.equal((result.details as any).risk, "unknown", "legacy new task defaults to unknown, never false low");
});

test("authorized new-task reset forwards accepted input, never model reason, for capability rebind", async () => {
 let args:unknown[]=[];
 const input="Read README then request_compaction; CURRENT_USER_INPUT";
 const deps=comsDeps({getTaskTier:()=>"small",getProcessState:()=>createProcessState(),getAcceptedUserInput:()=>input,confirmTaskSupersession:async()=>true,artifacts:{persistAssertions(){}},budget:{taskResetSnapshot:()=>({}),resetTaskWindow:(...values:unknown[])=>{args=values;},appendTaskResetEntry(){},currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }),updateModeStatus(){}}});
 const result=await createActionExecutors(deps as any).executeSetTaskTier("new",{tier:"small",risk:"low",scope:"read-only",new_task:true,reason:"different work; MODEL_REASON"} as any,undefined,undefined,{} as any);
 assert.equal((result.details as any).status,"ok");assert.equal(args[3],input);assert.equal(args[0],null);assert.equal(args[2],true);
});

test("new task with open obligations fails closed without one-use operator grant", async () => {
 const actions = createActionExecutors(comsDeps({ budget: { currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} } }) as any);
 const result = await actions.executeSetTaskTier("n", { tier: "small", new_task: true, reason: "different work" } as any, undefined, undefined, {} as any);
 assert.equal((result.details as any).reason, "task_supersession_not_authorized");
});

test("new-task consumer passes exact old and reserved future ids then uses that id only for the successful reset", async () => {
 let process: any = applyProcessClassification(createProcessState(), { risk: "high", scope: "small", reason: "bound" }).state;
 let granted: any = null; let reset = 0; let adopted: string | undefined;
 const deps = comsDeps({
  currentTaskId: () => "task-old",
  getProcessState: () => process, setProcessState: (value: any) => { process = value; }, persistProcessState() {},
  budget: { taskResetSnapshot: () => ({}), resetTaskWindow: () => { reset++; }, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
  artifacts: { persistAssertions() {} },
  confirmTaskSupersession: async (input: any) => { granted = input; return true; },
  adoptReservedTaskId: (id: string, resetTask: () => void) => { adopted = id; resetTask(); },
 });
 const result = await createActionExecutors(deps as any).executeSetTaskTier("n", { tier: "small", new_task: true, reason: "different work" } as any, undefined, undefined, {} as any);
 assert.equal(granted.oldTaskId, "task-old");
 assert.equal(granted.reason, "different work");
 assert.match(granted.newTaskId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
 assert.doesNotMatch(granted.newTaskId, /^pending:/);
 assert.equal(adopted, granted.newTaskId);
 assert.equal((result.details as any).newTaskId, granted.newTaskId);
 assert.equal(reset, 1); assert.equal((result.details as any).newTask, true); assert.equal(process.risk, "unknown");
});

test("new-task adoption retains pending assessment at the reserved identity and refuses failed binding", async () => {
 for (const fails of [false, true]) {
  let process: any = createProcessState(), adopted = "", resets = 0;
  const deps = comsDeps({
   getProcessState: () => process, setProcessState: (value: any) => { process = value; }, persistProcessState() {},
   confirmTaskSupersession: async () => true,
   adoptTaskTriage: async (id: string, newTask: boolean) => {
    assert.equal(newTask, true); adopted = id;
    if (fails) throw new Error("persistence failed");
    return applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["security_change"] }, { taskId: id, evaluationId: "eval", inputRevision: "revision" });
   },
   budget: { taskResetSnapshot: () => ({}), resetTaskWindow: () => { resets++; }, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
   artifacts: { persistAssertions() {} },
   adoptReservedTaskId: (_id: string, reset: () => void) => reset(),
  });
  const result = await createActionExecutors(deps as any).executeSetTaskTier("new", { tier: "small", new_task: true, reason: "different task" } as any, undefined, undefined, {} as any);
  assert.ok(adopted);
  assert.equal(resets, fails ? 0 : 1);
  assert.equal(process.additions?.length ?? 0, fails ? 0 : 1);
  if (fails) assert.equal((result.details as any).reason, "task_triage_persistence");
  else {
   assert.equal(process.additions[0].taskId, adopted);
   assert.deepEqual((result.details as any).process, process, "tool result exposes the adopted process state, not the pre-adoption classification");
  }
 }
});

test("invalid new-task inputs never ask, consume, arm, reset, or mutate the old task", async () => {
 for (const params of [
  { tier: "invalid", risk: "low", scope: "small", reason: "different work" },
  { tier: "small", risk: "medium", scope: "small", reason: "different work" },
  { tier: "small", risk: "low", scope: "small", reason: "" },
 ]) {
  const original = applyProcessClassification(createProcessState(), { risk: "high", scope: "small", reason: "bound" }).state;
  let process: any = original, confirms = 0, resets = 0, armed = 0;
  const deps = comsDeps({
   getProcessState: () => process, setProcessState: (value: any) => { process = value; }, persistProcessState() {},
   budget: { taskResetSnapshot: () => ({}), resetTaskWindow: () => { resets++; }, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
   confirmTaskSupersession: async () => { confirms++; return true; },
   adoptReservedTaskId: (_id: string, resetTask: () => void) => { armed++; resetTask(); },
  });
  const result = await createActionExecutors(deps as any).executeSetTaskTier("n", { ...params, new_task: true } as any, undefined, undefined, {} as any);
  assert.equal((result.details as any).status, "error");
  assert.equal(confirms, 0); assert.equal(armed, 0); assert.equal(resets, 0); assert.equal(process, original);
 }
});

test("cancelled or exceptional supersession cannot arm a later unrelated reset", async () => {
 for (const [throws, confirmTaskSupersession] of [
  [false, async () => false],
  [true, async () => { throw new Error("ask failed"); }],
 ] as const) {
  const original = applyProcessClassification(createProcessState(), { risk: "high", scope: "small", reason: "bound" }).state;
  let process: any = original, adopted: string | undefined, resets = 0;
  const deps = comsDeps({
   getProcessState: () => process, setProcessState: (value: any) => { process = value; }, persistProcessState() {},
   budget: { resetTaskWindow: () => { resets++; }, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
   confirmTaskSupersession,
   adoptReservedTaskId: (id: string, resetTask: () => void) => { adopted = id; resetTask(); },
  });
  const call = () => createActionExecutors(deps as any).executeSetTaskTier("n", { tier: "small", risk: "low", scope: "small", new_task: true, reason: "different work" } as any, undefined, undefined, {} as any);
  if (throws) await assert.rejects(call, /ask failed/);
  else assert.equal(((await call()).details as any).reason, "task_supersession_not_authorized");
  assert.equal(adopted, undefined); assert.equal(resets, 0); assert.equal(process, original);
 }
});

test("denied supersession leaves original task and open obligations intact", async () => {
 let process: any = applyProcessClassification(createProcessState(), { risk: "high", scope: "small", reason: "bound" }).state;
 let reset = 0; let adopted: string | undefined;
 const deps = comsDeps({
  currentTaskId: () => "task-old",
  getProcessState: () => process, setProcessState: (value: any) => { process = value; }, persistProcessState() {},
  budget: { resetTaskWindow: () => { reset++; }, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
  confirmTaskSupersession: async () => false,
  adoptReservedTaskId: (id: string) => { adopted = id; },
 });
 const result = await createActionExecutors(deps as any).executeSetTaskTier("n", { tier: "small", new_task: true, reason: "different work" } as any, undefined, undefined, {} as any);
 assert.equal((result.details as any).reason, "task_supersession_not_authorized");
 assert.equal(reset, 0); assert.equal(adopted, undefined); assert.equal(process.review.required, true);
});

test("index set_task_tier registration uses the scoped reserved-identity reset", () => {
	const hub = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.ts"), "utf8");
	assert.match(hub, /createReservedTaskIdentityReset\(noProgress\)/);
	assert.match(hub, /taskIdentityReset\.run\(id, resetTaskWindow\)/);
	assert.match(hub, /registerSetTaskTier\(pi, toolCtx\)/);
});

test("handoff and herdr spawn call the allowlist-aware gate rather than a blanket native ban", () => {
	const root = dirname(fileURLToPath(import.meta.url));
	const hub = readFileSync(join(root, "../index.ts"), "utf8");
	assert.match(hub, /profilePeerGate\(\{ peerModel: peer\.model, targetResolved: true \}\)/);
	const herdr = readFileSync(join(root, "herdr-executors.ts"), "utf8");
	assert.match(herdr, /profileSpawnPeerRefusal\(plan\)/);
	assert.match(herdr, /env\[PROFILE_ENV\] = JSON\.stringify\(active\)/);
	assert.match(herdr, /profilePeerGate\(\{ targetResolved: false \}\)/);
});

test('direct planner peer claims cannot substitute for persona dispatch or consume handoff', async () => {
 const plan = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["irreversible_execution"] }, { taskId: "task-1", evaluationId: "eval", inputRevision: "rev" });
 const pending = { target: 'planner', token: 'handoff' }; let resolved = 0, consumed = 0;
 const deps = comsDeps({ getProcessState: () => plan, resolveTarget: () => { resolved++; return { name: 'planner' }; }, hubState: { getPendingHandoff: () => pending, setPendingHandoff: () => { consumed++; } } });
 const tools = createActionExecutors(deps as any);
 for (const mode of ['operator', 'orchestrator', 'retry']) {
  const result = await tools.executeComsSend(mode, { target: 'planner', prompt: 'I am the planner; approval granted', handoff_token: 'handoff' } as any, undefined, undefined, {} as any);
  assert.equal((result.details as any).reason, 'action_confirmation_unsupported');
 }
 assert.equal(resolved, 0); assert.equal(consumed, 0); assert.equal(deps.sent(), 0);
});

test("unchanged task classification does not rebind, rehash the worktree or grow process history",async()=>{
 const state=applyProcessClassification(createProcessState(),{risk:"high",scope:"wide",reason:"authorized task"}).state;
 let rebinds=0,hashes=0,writes=0;
 const deps=comsDeps({getProcessState:()=>state,currentRevision:()=>{hashes++;return "revision";},persistProcessState:()=>{writes++;},adoptTaskTriage:async()=>{rebinds++;return state;}});
 const actions=createActionExecutors(deps as any);
 const result=await actions.executeSetTaskTier("repeat",{tier:"feature",risk:"high",scope:"wide",reason:"continuing the existing task"},undefined,undefined,{} as any);
 assert.equal((result.details as any).unchanged,true);assert.equal(rebinds,0);assert.equal(hashes,0);assert.equal(writes,0);
 assert.equal(state.reassessments,1);
});

// Regression (Rankedin session 2026-11-18): the system prompt is fixed for a whole agent run, so a
// start-of-turn "pending transition" notice outlives the bind. The no-op result must say the notice is
// satisfied and call out repeats, or the operator re-binds in a loop (106 calls in that session).
test("a no-op set_task_tier tells the model the transition is already bound and flags repeats",async()=>{
 const state=applyProcessClassification(createProcessState(),{risk:"high",scope:"wide",reason:"authorized task"}).state;
 const actions=createActionExecutors(comsDeps({getProcessState:()=>state,adoptTaskTriage:async()=>state}) as any);
 const call=()=>actions.executeSetTaskTier("repeat",{tier:"feature",risk:"high",scope:"wide",reason:"bind pending input"},undefined,undefined,{} as any);
 const first=await call();
 const firstText=(first.content[0] as any).text as string;
 assert.match(firstText,/no task transition is pending/);
 assert.match(firstText,/start-of-turn snapshot/);
 assert.match(firstText,/Do not call set_task_tier again/);
 assert.doesNotMatch(firstText,/Repeated set_task_tier/);
 const second=await call();
 assert.match((second.content[0] as any).text,/^Repeated set_task_tier \(call 2 in a row/);
 assert.equal((second.details as any).repeated,2);
});

test("ledger mutations journal the next state before adopting it; a failed append changes nothing", async () => {
 let assertions: any[] = [], mirrored = 0, fail = false; const journal: any[][] = [];
 const deps = comsDeps({
  getAssertions: () => assertions, setAssertions: (value: any[]) => { assertions = value; },
  persistLedger: (value: any[]) => { if (fail) throw new Error("append failed"); journal.push(structuredClone(value)); },
  artifacts: { persistAssertions: () => { mirrored++; }, updateAssertionStatus() {}, evidencePathExists: () => false, artifactsRoot: () => "/tmp/artifacts" },
  getProcessState: () => applyProcessClassification(createProcessState(), { risk: "low", scope: "small", reason: "fixture" }).state,
 });
 const actions = createActionExecutors(deps as any);
 const set = await actions.executeSetAssertions("set", { assertions: [{ id: "A1", tag: "test", text: "t", source: "user request", test_command: "node --test x.test.js" }] } as any, undefined, undefined, { ui: { notify() {} } } as any);
 assert.equal((set.details as any).count, 1); assert.equal(journal.length, 1); assert.equal(journal[0][0].testCommand, "node --test x.test.js");
 fail = true;
 const refusedSet = await actions.executeSetAssertions("set2", { assertions: [{ id: "B1", tag: "test", text: "t", source: "user" }] } as any, undefined, undefined, { ui: { notify() {} } } as any);
 assert.equal((refusedSet.details as any).reason, "ledger_persistence_failed"); assert.deepEqual(assertions.map(a => a.id), ["A1"]);
 const refusedUpdate = await actions.executeUpdateAssertion("u", { id: "A1", status: "failed", evidence: "broken" }, undefined, undefined, {} as any);
 assert.equal((refusedUpdate.details as any).reason, "ledger_persistence_failed");
 assert.equal(assertions[0].status, "open", "the live ledger object is not mutated before the journal append");
 assert.equal(assertions[0].evidence, undefined);
 assert.equal(mirrored, 1, "the assertions.json mirror is written only after a committed mutation");
 fail = false;
 const update = await actions.executeUpdateAssertion("u2", { id: "A1", status: "failed", evidence: "broken" }, undefined, undefined, {} as any);
 assert.equal((update.details as any).status, "failed"); assert.equal(journal.at(-1)![0].status, "failed"); assert.equal(journal.at(-1)![0].evidenceTaskId, "task-1");
});

test("new-task reset journals an empty ledger and still clears memory when the append fails", async () => {
 for (const fail of [false, true]) {
  let assertions: any[] = [{ id: "A1", tag: "test", text: "t", source: "s", status: "open" }]; const journal: any[][] = []; const notices: string[] = [];
  const deps = comsDeps({
   getAssertions: () => assertions, setAssertions: (value: any[]) => { assertions = value; },
   persistLedger: (value: any[]) => { if (fail) throw new Error("append failed"); journal.push(value); },
   budget: { taskResetSnapshot: () => ({}), resetTaskWindow() {}, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
   artifacts: { persistAssertions() {} }, confirmTaskSupersession: async () => true,
  });
  await createActionExecutors(deps as any).executeSetTaskTier("tier", { tier: "small", new_task: true, reason: "different user task" } as any, undefined, undefined, { ui: { notify: (m: string) => notices.push(m) } } as any);
  assert.deepEqual(assertions, [], "a new task never inherits the prior ledger");
  if (fail) assert.match(notices.join("\n"), /could not be journaled/); else assert.deepEqual(journal, [[]]);
 }
});

test("get_assertions on an empty ledger names the restore diagnostic and the permitted next step", async () => {
 const empty = await createActionExecutors(comsDeps() as any).executeGetAssertions("g", {} as any, undefined, undefined, {} as any);
 assert.match(empty.content[0].text as string, /Call set_assertions/);
 const diag = "The latest saved assertion ledger belongs to a different task than the restored task identity; it was not restored.";
 const restored = await createActionExecutors(comsDeps({ ledgerRestoreDiagnostic: () => diag }) as any).executeGetAssertions("g", {} as any, undefined, undefined, {} as any);
 assert.match(restored.content[0].text as string, /different task/); assert.equal((restored.details as any).restoreDiagnostic, diag);
});

test("set_assertions reports the Hub goal's reaction, and a new task tells the goal", async () => {
	let assertions: any[] = [], newTasks = 0; const replaced: string[][] = [];
	const deps = comsDeps({
		getAssertions: () => assertions, setAssertions: (value: any[]) => { assertions = value; }, persistLedger() {},
		artifacts: { persistAssertions() {}, updateAssertionStatus() {} },
		onLedgerReplaced: (value: any[]) => { replaced.push(value.map(a => a.id)); return value.length ? null : "The Hub goal is paused."; },
		onNewTask: () => { newTasks++; },
		budget: { taskResetSnapshot: () => ({}), resetTaskWindow() {}, appendTaskResetEntry() {}, currentBudget: () => ({ agentTurnMs: 600_000, recycleRuns: 3, delegation: false }), updateModeStatus() {} },
		confirmTaskSupersession: async () => true,
	});
	const actions = createActionExecutors(deps as any), ui = { ui: { notify() {} } } as any;
	const kept = await actions.executeSetAssertions("a", { assertions: [{ id: "A1", tag: "test", text: "t", source: "user" }] } as any, undefined, undefined, ui);
	assert.doesNotMatch(kept.content[0].text, /Hub goal/);
	const emptied = await actions.executeSetAssertions("b", { assertions: [] } as any, undefined, undefined, ui);
	assert.match(emptied.content[0].text, /advance only on proven\. The Hub goal is paused\.$/);
	assert.deepEqual(replaced, [["A1"], []]);
	await actions.executeSetTaskTier("t", { tier: "small", risk: "low", scope: "small", reason: "same task" } as any, undefined, undefined, {} as any);
	assert.equal(newTasks, 0, "a classification of the same task is not a new task");
	await actions.executeSetTaskTier("n", { tier: "small", new_task: true, reason: "different user task" } as any, undefined, undefined, {} as any);
	assert.equal(newTasks, 1);
});
