import assert from "node:assert/strict";
import test from "node:test";
import { createTaskClock } from "../run-budget.js";
import { createNoProgressGuard } from "../no-progress.ts";
import { applyTaskTriageAdditions } from "../task-triage-obligations.ts";
import { createProcessState, evaluateProcessObligations, latestProcessState, processAuditRecord } from "../process-obligations.ts";
import { createExecutionHistoryStore } from "../ui/history-store.ts";
import { createBudgetContext, freshTurnReport } from "./budgets.ts";
import { createWorkModePolicy } from "../policy/work-mode.ts";

function fixture(onReset?: (persistTaskIdentity?: boolean) => void, policy?: ReturnType<typeof createWorkModePolicy>) {
	const values: any = {
		turnDispatch: 3, turnResearch: 2, taskDispatch: 7, taskResearch: 5,
		label: "task", clock: createTaskClock(), reviews: 2, tier: "large", assumed: false,
		report: freshTurnReport(0),
	};
	const events: string[] = [];
	const executionHistory = createExecutionHistoryStore(() => 100);
	executionHistory.startTurn(100);
	const context = createBudgetContext({
		getBudgetOverrides: () => ({}),
		getTurnDispatchCount: () => values.turnDispatch, setTurnDispatchCount: value => { values.turnDispatch = value; events.push("turn-dispatch"); },
		getTurnResearchCount: () => values.turnResearch, setTurnResearchCount: value => { values.turnResearch = value; events.push("turn-research"); },
		resetNoProgress(persistTaskIdentity) { events.push("progress-reset"); onReset?.(persistTaskIdentity); },
		resetUnknownToolCounter() { events.push("unknown-tool-reset"); },
		getTaskDispatchCount: () => values.taskDispatch, setTaskDispatchCount: value => { values.taskDispatch = value; events.push("task-dispatch"); },
		getTaskResearchCount: () => values.taskResearch, setTaskResearchCount: value => { values.taskResearch = value; events.push("task-research"); },
		getTaskLabel: () => values.label, setTaskLabel: value => { values.label = value; events.push("label"); },
		getTaskClock: () => values.clock, setTaskClock: value => { values.clock = value; events.push("clock"); },
		getTaskReviewRounds: () => values.reviews, setTaskReviewRounds: value => { values.reviews = value; events.push("reviews"); },
		getTaskTier: () => values.tier, setTaskTier: value => { values.tier = value; events.push("tier"); },
		getTaskTierAssumed: () => values.assumed, setTaskTierAssumed: value => { values.assumed = value; events.push("assumed"); },
		clearTurnDispatchFingerprints: () => events.push("fingerprints"),
		clearTaskCapabilities: () => { events.push("capabilities"); policy?.resetCapabilities(); },
		clearExternalBlockers: () => events.push("blockers"),
		resolveIncomingCapabilities: (input = "") => { events.push("resolve-capabilities"); policy?.resolveIncomingCapabilities(input, true); },
		applyWorkModeTools: () => events.push("work-mode-tools"),
		getTurnReport: () => values.report,
		setStatus: () => events.push("status"),
		getAuditContext: () => ({ cwd: "/repo" }), appendEntry: () => {}, executionHistory,
	});
	return { context, values, events };
}

test("session setup resets budgets without appending a task identity over a compacted process binding", () => {
	const entries: any[] = [];
	const original = createNoProgressGuard((type, data) => entries.push({ customType: type, data }));
	const taskId = original.taskId();
	original.persistTaskIdentity();
	const bound = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: ["security_change"] },
		{ taskId, evaluationId: "evaluation-1", inputRevision: "revision-1" });
	entries.push({ customType: "agent-hub-process-state", data: processAuditRecord(bound, evaluateProcessObligations(bound, { writable: true, budgetTier: "small" })) });
	original.compact(entries);
	const restored = createNoProgressGuard((type, data) => entries.push({ customType: type, data }));
	const { context } = fixture(persistTaskIdentity => restored.reset(persistTaskIdentity));
	context.resetTaskWindow(null, 300, false); // applySessionOverrides, before restoreRoster
	restored.restore(entries, taskId);
	assert.equal(restored.taskId(), taskId);
	assert.equal(latestProcessState(entries).additions?.[0]?.taskId, restored.taskId());
	assert.equal(entries.filter(e => e.data?.kind === "guard" && e.data.event?.type === "task").length, 1,
		"startup must not invent a newer, authoritative task event");
	restored.persistTaskIdentity();
	assert.equal(entries.filter(e => e.data?.kind === "guard" && e.data.event?.type === "task").length, 1,
		"the next pre-model hook does not duplicate the restored task event");
	context.resetTaskWindow("new task", 400);
	assert.notEqual(restored.taskId(), taskId, "explicit new-task reset still creates a distinct identity");
	assert.equal(entries.filter(e => e.data?.kind === "guard" && e.data.event?.type === "task").length, 2);
});

test("new-task reset preserves the capability, blocker, and status side-effect order", () => {
	const { context, values, events } = fixture();
	context.resetTaskWindow("next", 300);
	assert.equal(values.label, "next");
	assert.equal(values.tier, null);
	assert.equal(values.taskDispatch, 0);
	assert.equal(values.taskResearch, 0);
	assert.equal(values.reviews, 0);
	assert.equal(events.filter(event => event === "progress-reset").length, 1);
	assert.equal(events.filter(event => event === "unknown-tool-reset").length, 1);
	assert.ok(events.indexOf("unknown-tool-reset") > events.indexOf("progress-reset"));
	const ordered = ["capabilities", "blockers", "fingerprints", "resolve-capabilities", "work-mode-tools", "status"];
	assert.deepEqual(events.filter(event => ordered.includes(event)), ordered);
});

test("authorized new-task reset rebinds only current input, clears prior confirmations, and startup never replays it", () => {
 const persisted:unknown[]=[];
 const policy=createWorkModePolicy({getBaselineTools:()=>["read"],getRosterSize:()=>0,getComsReady:()=>false,getHerdrReady:()=>false,getAskUserAvailable:()=>true,getIdentityLabel:()=>null,getProcessClassification:()=>({risk:"low",scope:"small"}),getPendingOperations:()=>[],getContextState:()=>"normal",setActiveTools(){},persist:(_type,data)=>persisted.push(data),replayDeferredInputs(){},watchdogArmed:()=>false});
 const {context}=fixture(undefined,policy);
 policy.resolveIncomingCapabilities("someone else to handle this");policy.setCapabilityConfirmation("fleet","promoted");policy.refreshCapabilities();
 assert.ok(policy.getCapabilityResolution().active.includes("fleet"));
 const current="PRIVATE_CURRENT_INPUT: read README then request_compaction";
 context.resetTaskWindow(null,300,true,current);
 assert.ok(policy.getCapabilityResolution().active.includes("compaction"));
 // The operator keeps fleet by default after a reset; the task-scoped confirmation is cleared.
 assert.equal(policy.getCapabilityResolution().reasons.fleet,"operator-default");
 assert.equal(policy.getCapabilityConfirmation().fleet,undefined);
 assert.ok(!JSON.stringify(persisted).includes("PRIVATE_CURRENT_INPUT"));
 context.resetTaskWindow(null,400,false);
 assert.ok(!policy.getCapabilityResolution().active.includes("compaction"));
});

test("the budget context carries the silence threshold and visible usage, never a quota or turn deadline", () => {
	const { context, values } = fixture();
	values.tier = "small";
	assert.deepEqual(Object.keys(context.currentBudget()).sort(), ["delegation", "recycleRuns", "silenceMs"]);
	assert.deepEqual(context.taskCounters(), { dispatches: 7, research: 5 });
	assert.equal("currentTaskBudget" in context || "continueTaskBudgetWindow" in context, false);
});
