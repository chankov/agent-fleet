import test from "node:test";
import assert from "node:assert/strict";
import type { Assertion } from "./context/assertions-artifacts.ts";
import { assertionLedgerSnapshot, restoreAssertionLedger, ASSERTION_LEDGER_ENTRY } from "./context/assertion-journal.ts";
import { createGoalRecord } from "./goal.ts";
import { GOAL_ENTRY, restoreGoal } from "./goal-runtime.ts";
import { GOAL_TRANSITION_ENTRY, GOAL_TRANSITION_SCHEMA, parseGoalTransition, projectTaskTransition, TASK_SCOPED_ENTRY_TYPES, type GoalTransition } from "./goal-transition.ts";
import { createProcessState, evaluateProcessObligations, latestPendingTaskTransition, latestProcessState, processAuditRecord, TASK_TRANSITION_ENTRY_TYPE } from "./process-obligations.ts";
import { createNoProgressGuard, RECOVER_ENTRY } from "./no-progress.ts";
import { latestAcceptedTaskInput, TASK_INPUT_ENTRY_TYPE } from "./task-continuation.ts";

const OLD = "task-old", NEW = "task-new";
const rows: Assertion[] = [{ id: "G-1", tag: "test", text: "the API returns 200", source: "/af-goal", testCommand: "npm run api", status: "open" }];
const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });

function transition(over: Partial<GoalTransition> = {}): GoalTransition {
	const state = { ...createProcessState(), risk: "low" as const, scope: "small" as const };
	return {
		schema: GOAL_TRANSITION_SCHEMA, oldTaskId: OLD, newTaskId: NEW, reason: "new_goal", closedObligations: ["review"], carried: [], replacedGoalId: null,
		goal: createGoalRecord({ goalId: "goal-new", taskId: NEW, condition: "ship the API", source: { kind: "command", label: "/af-goal" }, assertions: rows, now: 10 }),
		ledger: assertionLedgerSnapshot(NEW, rows),
		process: processAuditRecord(state, evaluateProcessObligations(state, { writable: true})) as GoalTransition["process"],
		at: 10, ...over,
	};
}

test("a transition record is read back as written and refused when it does not describe one new task", () => {
	const good = transition();
	assert.deepEqual(parseGoalTransition(structuredClone(good)), good);
	for (const [why, bad] of [
		["same task", { ...good, newTaskId: OLD }],
		["goal of another task", { ...good, goal: { ...good.goal, taskId: OLD } }],
		["inactive goal", { ...good, goal: { ...good.goal, status: "cleared" } }],
		["ledger of another task", { ...good, ledger: { ...good.ledger, taskId: OLD } }],
		["unknown process schema", { ...good, process: { ...good.process, schema: "x" } }],
		["unknown schema", { ...good, schema: "agent-fleet.goal-transition/v0" }],
		["other reason", { ...good, reason: "tier" }],
	] as const) assert.equal(parseGoalTransition(bad), null, why);
});

test("restore reads the branch through the latest transition: the previous task's entries are gone, the new task's are there", () => {
	const t = transition();
	const oldGoal = createGoalRecord({ goalId: "goal-old", taskId: OLD, condition: "old", source: { kind: "prompt", label: "human prompt" }, assertions: [{ ...rows[0], id: "O-1" }], now: 1 });
	const oldState = { ...createProcessState(), risk: "high" as const, scope: "wide" as const };
	const branch = [
		custom(RECOVER_ENTRY, { kind: "guard", event: { type: "task", taskId: OLD } }),
		custom("agent-hub-process-state", processAuditRecord(oldState, evaluateProcessObligations(oldState, { writable: true}))),
		custom(ASSERTION_LEDGER_ENTRY, assertionLedgerSnapshot(OLD, [{ ...rows[0], id: "O-1" }])),
		custom(GOAL_ENTRY, oldGoal),
		custom(TASK_TRANSITION_ENTRY_TYPE, { pending: true }),
		custom("agent-hub-capability-packs", { taskPacks: ["verification"] }),
		custom("agent-hub-task-triage-runtime/v1", { schema: "agent-hub-task-triage-runtime/v1", calls: 1, fingerprints: [] }),
		custom(GOAL_TRANSITION_ENTRY, t),
	];
	const view = projectTaskTransition(branch);
	assert.equal(view.corrupt, false);
	assert.deepEqual(view.transition, t);
	const types = view.entries.map((row: any) => row.customType);
	assert.ok(!types.includes("agent-hub-capability-packs"), "task capability packs do not carry over");
	assert.ok(types.includes("agent-hub-task-triage-runtime/v1"), "the session's triage counter stays");
	assert.ok(!types.includes(GOAL_TRANSITION_ENTRY));
	// What the Hub's own restore functions read from the view.
	const guard = createNoProgressGuard(); guard.restore(view.entries);
	assert.equal(guard.taskId(), NEW);
	assert.deepEqual([latestProcessState(view.entries).risk, latestProcessState(view.entries).scope], ["low", "small"]);
	assert.equal(latestPendingTaskTransition(view.entries), false, "the switch resolved the pending input");
	assert.deepEqual(restoreAssertionLedger(view.entries, NEW).assertions.map(a => a.id), ["G-1"]);
	const goal = restoreGoal(view.entries, NEW, 20);
	assert.deepEqual([goal.status, goal.goal?.goalId, goal.goal?.status], ["restored", "goal-new", "paused"], "a resumed goal comes back paused, as always");
	// The previous task's records are not authority for the new one.
	assert.equal(restoreAssertionLedger(branch, NEW).status, "foreign_task");
});

test("entries written after the transition win; the latest of several transitions decides", () => {
	const first = transition(), second = transition({ oldTaskId: NEW, newTaskId: "task-third", goal: { ...transition().goal, goalId: "goal-third", taskId: "task-third" }, ledger: assertionLedgerSnapshot("task-third", rows) });
	const proven: Assertion[] = [{ ...rows[0], status: "proven", evidence: "npm run api: pass", evidenceTaskId: NEW, evidenceRevision: "a".repeat(64) }];
	const view = projectTaskTransition([custom(GOAL_TRANSITION_ENTRY, first), custom(ASSERTION_LEDGER_ENTRY, assertionLedgerSnapshot(NEW, proven))]);
	assert.equal(restoreAssertionLedger(view.entries, NEW).assertions[0].status, "proven");
	const latest = projectTaskTransition([custom(GOAL_TRANSITION_ENTRY, first), custom(ASSERTION_LEDGER_ENTRY, assertionLedgerSnapshot(NEW, proven)), custom(GOAL_TRANSITION_ENTRY, second)]);
	const guard = createNoProgressGuard(); guard.restore(latest.entries);
	assert.equal(guard.taskId(), "task-third");
	assert.equal(restoreAssertionLedger(latest.entries, "task-third").assertions[0].status, "open");
	assert.equal(restoreGoal(latest.entries, "task-third", 30).goal?.goalId, "goal-third");
});

test("an unreadable latest transition is reported, never skipped for an older state", () => {
	const view = projectTaskTransition([custom(GOAL_TRANSITION_ENTRY, transition()), custom(GOAL_TRANSITION_ENTRY, { ...transition(), schema: "future" })]);
	assert.deepEqual([view.corrupt, view.transition], [true, null]);
	assert.equal(projectTaskTransition([custom(GOAL_ENTRY, transition().goal)]).corrupt, false, "no transition: the branch is read as written");
});

test("the task-scoped entry list names every task record the Hub restores", () => {
	for (const type of ["agent-hub-process-state", TASK_TRANSITION_ENTRY_TYPE, ASSERTION_LEDGER_ENTRY, GOAL_ENTRY, "agent-hub-task-reset", "agent-hub-task-input", "agent-hub-capability-packs", "agent-hub-unknown-tool-counter"]) assert.ok(TASK_SCOPED_ENTRY_TYPES.has(type), type);
	for (const type of [RECOVER_ENTRY, "agent-hub-task-triage-runtime/v1", "agent-hub-tool-catalog"]) assert.ok(!TASK_SCOPED_ENTRY_TYPES.has(type), type);
});

// ── Task triage: the pending input of a new goal belongs to the new task ─────

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTaskTriageRuntime, TASK_TRIAGE_RUNTIME_ENTRY } from "./task-triage-runtime.ts";
import { TASK_TRIAGE_QUESTIONS, TASK_TRIAGE_QUESTION_VERSION } from "./task-triage-contract.ts";
import { applyTaskTriageAdditions } from "./task-triage-obligations.ts";
import { processTaskIdentityConflicts } from "./process-obligations.ts";

const triageAnswer = () => ({ status: "ok" as const, evaluation: { answers: TASK_TRIAGE_QUESTIONS.map(q => ({ questionId: q.id, type: "predicate" as const, probabilityTrue: q.id === "security_change" ? 0.9 : 0.1, uncertainty: { provenance: "provider" as const } })), metadata: { provider: "typesafe", requestedModel: "jev-1.13.0", returnedModel: "jev-1.13.0", questionSetVersion: TASK_TRIAGE_QUESTION_VERSION, latencyMs: 1, attempts: 1 } } });

test("with triage on and a pending input, a crash after the transition record restores one task with its triage binding and no blocker", async t => {
	const root = mkdtempSync(join(tmpdir(), "goal-transition-triage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const journal: unknown[] = [];
	const runtime = createTaskTriageRuntime({ root, service: { evaluate: async () => triageAnswer() } as never, persist: s => journal.push(custom(TASK_TRIAGE_RUNTIME_ENTRY, s)) });
	// The old task bound its input.
	journal.push(custom(RECOVER_ENTRY, { kind: "guard", event: { type: "task", taskId: OLD } }));
	runtime.input("Edit the importer", "interactive");
	const first = await runtime.evaluate(OLD);
	assert.ok(first);
	const oldState = applyTaskTriageAdditions(createProcessState(), first!.assessment, { taskId: OLD, evaluationId: first!.evaluationId, inputRevision: first!.revision });
	journal.push(custom("agent-hub-process-state", processAuditRecord(oldState, evaluateProcessObligations(oldState, { writable: true}))));
	// A different input arrives: the Hub fences it as a pending task transition (index.ts input handler).
	runtime.input("Now rework authentication", "interactive");
	journal.push(custom(TASK_TRANSITION_ENTRY_TYPE, { pending: true }));
	// The human confirms a new goal: triage binds the pending input to the new task, then one record (beginGoalTask).
	const bound = await runtime.bindInput(NEW, true);
	assert.ok(bound);
	const newState = applyTaskTriageAdditions(createProcessState(), bound!.assessment, { taskId: NEW, evaluationId: bound!.evaluationId, inputRevision: bound!.revision });
	journal.push(custom(GOAL_TRANSITION_ENTRY, transition({ process: processAuditRecord(newState, evaluateProcessObligations(newState, { writable: true})) as GoalTransition["process"] })));
	// Crash here: nothing was applied in memory. A resume or a /tree move reads the journal.
	const view = projectTaskTransition(journal);
	const guard = createNoProgressGuard(); guard.restore(view.entries);
	const restored = latestProcessState(view.entries);
	assert.equal(guard.taskId(), NEW);
	assert.ok(restored.additions?.length, "the pending input's obligations are on the new task");
	assert.ok(restored.additions!.every(addition => addition.taskId === NEW));
	assert.equal(processTaskIdentityConflicts(restored, guard.taskId()), false, "no identity blocker");
	assert.equal(latestPendingTaskTransition(view.entries), false, "one confirmation was enough: no pending transition is left");
	assert.equal(restoreGoal(view.entries, NEW, 20).goal?.taskId, NEW);
	assert.equal(restoreAssertionLedger(view.entries, NEW).status, "restored");
	// The triage call counter is session-wide and survives the projection.
	const again = createTaskTriageRuntime({ root, service: { evaluate: async () => triageAnswer() } as never, persist: () => {} });
	again.restore(view.entries);
	assert.equal(again.calls, 2);
});

test("the accepted request travels with the transition: a restart right after it gives the new task its input, not a bare continue", () => {
	const t = transition({ acceptedInput: "Make the API return 200 for /health" });
	const branch = [custom(TASK_INPUT_ENTRY_TYPE, { text: "the previous task's request" }), custom(GOAL_TRANSITION_ENTRY, t)];
	assert.equal(latestAcceptedTaskInput(projectTaskTransition(branch).entries), "Make the API return 200 for /health");
	assert.equal(latestAcceptedTaskInput(projectTaskTransition([custom(TASK_INPUT_ENTRY_TYPE, { text: "old" }), custom(GOAL_TRANSITION_ENTRY, transition())]).entries), undefined, "without it, the previous task's input is not carried over");
	for (const bad of ["", "  ", "x".repeat(32_001), 7]) assert.equal(parseGoalTransition({ ...t, acceptedInput: bad }), null, String(bad).slice(0, 10));
});

test("carried rows are bounded by the ledger, not by a separate cap: 257 proven rows read back", () => {
	const many: Assertion[] = Array.from({ length: 257 }, (_, i) => ({ ...rows[0], id: `G-${i + 1}`, status: "proven" as const }));
	const big = transition({ ledger: assertionLedgerSnapshot(NEW, many), carried: many.map(row => row.id),
		goal: createGoalRecord({ goalId: "goal-big", taskId: NEW, condition: "ship it all", source: { kind: "command", label: "/af-goal" }, assertions: many, now: 10 }) });
	assert.deepEqual(parseGoalTransition(structuredClone(big))?.carried.length, 257);
	assert.equal(parseGoalTransition({ ...big, carried: ["NOT-A-ROW"] }), null, "a carried id must be a row of the ledger");
	assert.equal(parseGoalTransition({ ...big, carried: ["G-1", "G-1"] }), null, "no duplicates");
});

