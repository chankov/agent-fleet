import test from "node:test";
import assert from "node:assert/strict";
import type { Assertion } from "./context/assertions-artifacts.ts";
import type { ObligationStatus } from "./process-obligations.ts";
import { checklistChange, checklistDigest, evaluateGoal, goalFingerprint, goalRows, type GoalVerdictInput } from "./goal.ts";

const TASK = "task-1", REV = "a".repeat(64);
const assertion = (over: Partial<Assertion> = {}): Assertion => ({ id: "AF-1", tag: "test", text: "npm test passes", source: "user request", status: "open", ...over });
const proven = (over: Partial<Assertion> = {}) => assertion({ status: "proven", evidence: "npm test: 12/12 pass", evidenceTaskId: TASK, evidenceRevision: REV, ...over });
const verdict = (over: Partial<Record<"risk" | "acceptance" | "review" | "plan", ObligationStatus>> = {}): GoalVerdictInput => {
	const obligations = { risk: "satisfied", acceptance: "satisfied", review: "satisfied", plan: "satisfied", ...over } as Record<"risk" | "acceptance" | "review" | "plan", ObligationStatus>;
	const open = Object.values(obligations).some(status => status !== "satisfied" && status !== "waived");
	return { accepted: !open, currentStage: open ? "review" : "complete", admissibleNextAction: open ? "dispatch an independent reviewer over the current changed scope" : "report completion",
		obligations: Object.fromEntries(Object.entries(obligations).map(([key, status]) => [key, { status }])) as GoalVerdictInput["obligations"] };
};
const rowOf = (a: Assertion, revision: string | null = REV) => goalRows({ assertions: [a], verdict: verdict(), taskId: TASK, revision })[0];

test("assertion rows map ledger status, tag, task and revision", () => {
	const cases: Array<[string, Assertion, string | null, string, string | undefined]> = [
		["proven for this task and revision", proven(), REV, "proven", undefined],
		["proven on an older revision", proven({ evidenceRevision: "b".repeat(64) }), REV, "stale", "revision_changed"],
		["proven without a recorded revision", proven({ evidenceRevision: undefined }), REV, "stale", "revision_changed"],
		["proven while the revision cannot be observed", proven(), "unavailable", "stale", "revision_unavailable"],
		["proven while no revision is known", proven(), null, "stale", "revision_unavailable"],
		["proven for another task", proven({ evidenceTaskId: "task-0" }), REV, "stale", "other_task"],
		["open", assertion(), REV, "open", undefined],
		["unproven", assertion({ status: "unproven" }), REV, "open", undefined],
		["failed", assertion({ status: "failed" }), REV, "failed", undefined],
		["failed manual", assertion({ tag: "manual", status: "failed" }), REV, "failed", undefined],
		["open manual", assertion({ tag: "manual" }), REV, "needs_human", undefined],
		["open runtime-ui, any case", assertion({ tag: "Runtime-UI" }), REV, "needs_human", undefined],
		["stale manual", proven({ tag: "manual", evidenceRevision: "b".repeat(64) }), REV, "needs_human", "revision_changed"],
		["proven manual", proven({ tag: "manual" }), REV, "proven", undefined],
		["open code-grep", assertion({ tag: "code-grep" }), REV, "open", undefined],
	];
	for (const [name, a, revision, status, detail] of cases) {
		const row = rowOf(a, revision);
		assert.deepEqual([row.status, row.detail], [status, detail], name);
		assert.deepEqual([row.kind, row.key, row.label], ["assertion", a.id, a.text], name);
	}
});

test("process rows: acceptance and review always, risk and plan only while open", () => {
	const keys = (v: GoalVerdictInput) => goalRows({ assertions: [], verdict: v, taskId: TASK, revision: REV }).map(row => `${row.key}:${row.status}`);
	assert.deepEqual(keys(verdict()), ["acceptance:proven", "review:proven"]);
	assert.deepEqual(keys(verdict({ risk: "open", plan: "unverified", acceptance: "unverified", review: "unsupported" })), ["risk:open", "plan:stale", "acceptance:stale", "review:open"]);
	assert.deepEqual(keys(verdict({ review: "waived", plan: "waived" })), ["acceptance:proven", "review:proven"]);
	const withConfirmation = { ...verdict(), obligations: { ...verdict().obligations, confirmation: { status: "open" as const } } };
	assert.deepEqual(keys(withConfirmation), ["acceptance:proven", "review:proven"], "action confirmation is not a completion row");
});

test("rows keep ledger order, then process rows", () => {
	const rows = goalRows({ assertions: [assertion({ id: "AF-2" }), proven({ id: "AF-1" })], verdict: verdict({ risk: "open" }), taskId: TASK, revision: REV });
	assert.deepEqual(rows.map(row => row.key), ["AF-2", "AF-1", "risk", "acceptance", "review"]);
});

test("a goal is met only when every row is proven, the process is accepted and nothing blocks", () => {
	const base = { assertions: [proven(), proven({ id: "AF-2" })], verdict: verdict(), taskId: TASK, revision: REV };
	const met = evaluateGoal(base);
	assert.deepEqual([met.met, met.done, met.total, met.open.length, met.humanOnly], [true, 4, 4, 0, false]);
	assert.equal(evaluateGoal({ ...base, assertions: [proven(), assertion({ id: "AF-2" })] }).met, false, "an open assertion");
	assert.equal(evaluateGoal({ ...base, assertions: [proven({ evidenceRevision: "b".repeat(64) })] }).met, false, "a stale proof");
	assert.equal(evaluateGoal({ ...base, verdict: verdict({ review: "open" }) }).met, false, "an open review");
	assert.equal(evaluateGoal({ ...base, verdict: { ...verdict(), accepted: false } }).met, false, "a process that is not accepted");
	assert.equal(evaluateGoal({ ...base, runtimeBlocks: ["task_transition_pending"] }).met, false, "a runtime block");
	assert.equal(evaluateGoal({ ...base, revision: "unavailable" }).met, false, "an unobservable revision");
	const empty = evaluateGoal({ ...base, assertions: [] });
	assert.equal(empty.met, true, "an empty ledger still needs the process rows; the host refuses to confirm an empty checklist");
});

test("humanOnly is set when every open row waits for a human", () => {
	const base = { verdict: verdict(), taskId: TASK, revision: REV };
	assert.equal(evaluateGoal({ ...base, assertions: [proven(), assertion({ id: "AF-2", tag: "manual" })] }).humanOnly, true);
	assert.equal(evaluateGoal({ ...base, assertions: [assertion(), assertion({ id: "AF-2", tag: "manual" })] }).humanOnly, false, "an automated row is still open");
	assert.equal(evaluateGoal({ ...base, assertions: [assertion({ tag: "manual" })], verdict: verdict({ review: "open" }) }).humanOnly, false, "the review is still open");
	assert.equal(evaluateGoal({ ...base, assertions: [assertion({ tag: "manual" })], runtimeBlocks: ["process_persistence_blocked"] }).humanOnly, false, "a runtime block comes first");
	assert.equal(evaluateGoal({ ...base, assertions: [proven()] }).humanOnly, false, "nothing is open");
});

test("checklistDigest ignores order and status and covers every confirmed field", () => {
	const a = assertion({ testCommand: "npm test", criticalConditions: ["exit 0"] }), b = assertion({ id: "AF-2", tag: "code-grep", text: "no TODO left" });
	const digest = checklistDigest([a, b]);
	assert.match(digest, /^[a-f0-9]{64}$/);
	assert.equal(checklistDigest([b, a]), digest, "order");
	assert.equal(checklistDigest([{ ...a, status: "proven", evidence: "npm test: pass", evidenceTaskId: TASK, evidenceRevision: REV }, b]), digest, "status and evidence");
	assert.equal(checklistDigest([{ ...a, source: "PLAN.md:12", reference: "x" }, b]), digest, "source and reference are provenance, not the claim");
	assert.equal(checklistDigest([{ ...a, tag: " TEST " }, b]), digest, "tag case and spacing");
	for (const change of [{ id: "AF-9" }, { tag: "manual" }, { text: "npm test passes twice" }, { testCommand: "npm run test:full" }, { compilerCommand: "tsc" }, { criticalConditions: ["exit 1"] }] as Partial<Assertion>[]) {
		assert.notEqual(checklistDigest([{ ...a, ...change }, b]), digest, JSON.stringify(change));
	}
});

test("checklistChange: adding a row is allowed, removing or editing a confirmed row is not", () => {
	const a = assertion(), b = assertion({ id: "AF-2", text: "lint is clean" });
	const goal = { confirmedIds: ["AF-1", "AF-2"], checklistDigest: checklistDigest([a, b]) };
	assert.equal(checklistChange(goal, [b, { ...a, status: "proven" }]), "unchanged");
	assert.equal(checklistChange(goal, [a, b, assertion({ id: "AF-3" })]), "added");
	assert.equal(checklistChange(goal, [a]), "changed", "a confirmed row was removed");
	assert.equal(checklistChange(goal, [a, { ...b, text: "lint has warnings" }]), "changed", "a confirmed row was edited");
	assert.equal(checklistChange(goal, [a, { ...b, id: "af-2" }]), "changed", "ids are exact");
});

test("goalFingerprint changes with any row, the verdict or the revision, and nothing else", () => {
	const input = { assertions: [assertion(), proven({ id: "AF-2" })], verdict: verdict({ review: "open" }), taskId: TASK, revision: REV };
	const print = (over: Partial<typeof input> = {}) => { const next = { ...input, ...over }; return goalFingerprint(goalRows(next), next.verdict, next.revision); };
	const base = print();
	assert.equal(print(), base, "deterministic");
	assert.equal(print({ assertions: [assertion({ evidence: "noise" }), proven({ id: "AF-2", evidence: "other words" })] }), base, "evidence text alone is not progress");
	assert.notEqual(print({ assertions: [proven(), proven({ id: "AF-2" })] }), base, "a row was proven");
	assert.notEqual(print({ assertions: [assertion({ status: "failed" }), proven({ id: "AF-2" })] }), base, "a row failed");
	assert.notEqual(print({ verdict: verdict() }), base, "the review closed");
	assert.notEqual(print({ revision: "c".repeat(64) }), base, "the revision moved");
});

// ── After a turn settles (PLAN-af-goal task 9) ───────────────────────────────

import { createGoalRecord, decideGoalSettle, GOAL_CONTINUATION_MARKER, pausedGoal, type GoalRecord, type GoalSettleInput } from "./goal.ts";

const settleLedger = [proven(), assertion({ id: "AF-2", text: "lint is clean" })];
const liveGoal = (over: Partial<GoalRecord> = {}): GoalRecord => ({ ...createGoalRecord({ goalId: "g-1", taskId: TASK, condition: "ship it", source: { kind: "prompt", label: "human prompt" }, assertions: settleLedger, now: 0 }), ...over });
function settleInput(over: Partial<GoalSettleInput> = {}): GoalSettleInput {
	const v = verdict({ review: "open" });
	const assertions = over.assertions ?? settleLedger;
	const evaluation = evaluateGoal({ assertions, verdict: over.verdict ?? v, taskId: TASK, revision: REV });
	return { goal: liveGoal(), taskId: TASK, assertions, evaluation, verdict: v, fingerprint: "f".repeat(64), aborted: false, goalTurn: false, outstanding: false, block: null, now: 900, ...over };
}
const metInput = () => { const assertions = [proven(), proven({ id: "AF-2", text: "lint is clean" })]; return settleInput({ assertions, verdict: verdict(), evaluation: evaluateGoal({ assertions, verdict: verdict(), taskId: TASK, revision: REV }) }); };

test("settle: no live goal does nothing", () => {
	for (const goal of [null, liveGoal({ status: "achieved" }), liveGoal({ status: "cleared" }), liveGoal({ status: "superseded" })])
		assert.deepEqual(decideGoalSettle(settleInput({ goal })), { kind: "none" }, String(goal?.status));
});

test("settle: a new task supersedes, an edited checklist pauses, a met goal is achieved, even while paused", () => {
	const superseded = decideGoalSettle(settleInput({ taskId: "task-2" }));
	assert.deepEqual([superseded.kind, superseded.kind === "commit" && superseded.goal.status], ["commit", "superseded"]);
	const edited = decideGoalSettle(settleInput({ assertions: [settleLedger[0]] }));
	assert.deepEqual([edited.kind === "commit" && edited.goal.pause?.reason], ["checklist_changed"]);
	const met = decideGoalSettle(metInput());
	assert.deepEqual([met.kind === "commit" && met.goal.status, met.kind === "commit" && met.goal.pause], ["achieved", undefined]);
	assert.match(met.kind === "commit" ? met.notice : "", /achieved: 4\/4 proven/);
	const pausedMet = decideGoalSettle({ ...metInput(), goal: pausedGoal(liveGoal(), "needs_human", "x", 1) });
	assert.equal(pausedMet.kind === "commit" && pausedMet.goal.status, "achieved", "evidence given while paused completes the goal");
	const pausedOpen = decideGoalSettle(settleInput({ goal: pausedGoal(liveGoal(), "interrupted", "Esc", 1), aborted: true }));
	assert.deepEqual(pausedOpen, { kind: "none" }, "a paused goal is not continued");
	const alreadyChanged = decideGoalSettle(settleInput({ goal: pausedGoal(liveGoal(), "checklist_changed", "x", 1), assertions: [settleLedger[0]] }));
	assert.deepEqual(alreadyChanged, { kind: "none" });
});

test("settle: an aborted turn pauses before anything waits or continues", () => {
	const interrupted = decideGoalSettle(settleInput({ aborted: true, outstanding: true, block: { reason: "x", detail: "y" } }));
	assert.deepEqual([interrupted.kind === "commit" && interrupted.goal.pause?.reason], ["interrupted"]);
	assert.match(interrupted.kind === "commit" ? interrupted.notice : "", /\/af-goal resume/);
	assert.equal(decideGoalSettle({ ...metInput(), aborted: true }).kind === "commit" && (decideGoalSettle({ ...metInput(), aborted: true }) as any).goal.status, "achieved", "met wins over aborted");
});

test("settle: an outstanding continuation waits; a hold pauses and names what lifts it", () => {
	assert.deepEqual(decideGoalSettle(settleInput({ outstanding: true, block: { reason: "x", detail: "y" } })), { kind: "wait" });
	const blocked = decideGoalSettle(settleInput({ block: { reason: "recovery_pending", detail: "Inspect it with /af-recover, then /af-goal resume." } }));
	assert.deepEqual([blocked.kind === "commit" && blocked.goal.pause], [{ reason: "blocked", detail: "Inspect it with /af-recover, then /af-goal resume." }]);
});

test("settle: only rows that need a human pause the goal for them", () => {
	const assertions = [proven(), assertion({ id: "AF-2", tag: "manual", text: "looks right" })];
	const input = settleInput({ assertions, verdict: verdict(), evaluation: evaluateGoal({ assertions, verdict: verdict(), taskId: TASK, revision: REV }), goal: liveGoal({ confirmedIds: ["AF-1", "AF-2"], checklistDigest: checklistDigest(assertions) }) });
	const waiting = decideGoalSettle(input);
	assert.deepEqual([waiting.kind === "commit" && waiting.goal.pause?.reason], ["needs_human"]);
	assert.match(waiting.kind === "commit" ? waiting.goal.pause!.detail : "", /Waiting for you: AF-2\./);
});

test("settle: a row id is shown as one safe line in the notice it pauses with", () => {
	const id = "AF-2\n\u001b[2Jinjected";
	const assertions = [proven(), assertion({ id, tag: "manual", text: "looks right" })];
	const input = settleInput({ assertions, verdict: verdict(), evaluation: evaluateGoal({ assertions, verdict: verdict(), taskId: TASK, revision: REV }), goal: liveGoal({ confirmedIds: ["AF-1", id], checklistDigest: checklistDigest(assertions) }) });
	const waiting = decideGoalSettle(input);
	assert.equal(waiting.kind, "commit");
	for (const text of [waiting.kind === "commit" ? waiting.notice : "", waiting.kind === "commit" ? waiting.goal.pause!.detail : ""]) {
		assert.doesNotMatch(text, /[\n\u001b]/, text);
		assert.match(text, /AF-2/);
	}
});

test("settle: two Hub-started turns without recorded progress pause; other turns do not count", () => {
	const fp = "f".repeat(64);
	const first = decideGoalSettle(settleInput({ goal: liveGoal({ lastFingerprint: fp }), fingerprint: fp, goalTurn: true }));
	assert.equal(first.kind, "continue");
	assert.equal(first.kind === "continue" && first.goal.unchangedTurns, 1);
	const second = decideGoalSettle(settleInput({ goal: liveGoal({ lastFingerprint: fp, unchangedTurns: 1 }), fingerprint: fp, goalTurn: true }));
	assert.deepEqual([second.kind === "commit" && second.goal.pause?.reason, second.kind === "commit" && second.goal.unchangedTurns], ["no_recorded_progress", 2]);
	const human = decideGoalSettle(settleInput({ goal: liveGoal({ lastFingerprint: fp, unchangedTurns: 1 }), fingerprint: fp, goalTurn: false }));
	assert.equal(human.kind === "continue" && human.goal.unchangedTurns, 1, "a human or peer turn is not a goal turn");
	const progressed = decideGoalSettle(settleInput({ goal: liveGoal({ lastFingerprint: fp, unchangedTurns: 1 }), fingerprint: "e".repeat(64), goalTurn: true }));
	assert.equal(progressed.kind === "continue" && progressed.goal.unchangedTurns, 0);
});

test("settle: otherwise one continuation, accounted and described", () => {
	const decision = decideGoalSettle(settleInput({ goal: liveGoal({ continuations: 3 }) }));
	assert.equal(decision.kind, "continue");
	if (decision.kind !== "continue") return;
	assert.deepEqual([decision.goal.continuations, decision.goal.lastFingerprint, decision.goal.updatedAt, decision.goal.status], [4, "f".repeat(64), 900, "active"]);
	const lines = decision.message.split("\n");
	assert.equal(lines[0], `${GOAL_CONTINUATION_MARKER} Human-confirmed condition: "ship it"`);
	assert.equal(lines[1], "Open: AF-2 (test, open) · review (open)");
	assert.equal(lines[2], "Process next step: dispatch an independent reviewer over the current changed scope");
	assert.match(decision.message, /Continue the same authorized task\. Do not restart finished work or redispatch pending operations\./);
	assert.match(decision.message, /ask_user/);
});

// ── Review fixes ─────────────────────────────────────────────────────────────

import { GOAL_PAUSE_DETAIL_MAX_CHARS } from "./goal.ts";

test("a goal paused for a changed checklist cannot complete on the unconfirmed one", () => {
	const reduced = [proven()];
	const met = { assertions: reduced, verdict: verdict(), evaluation: evaluateGoal({ assertions: reduced, verdict: verdict(), taskId: TASK, revision: REV }) };
	const paused = pausedGoal(liveGoal(), "checklist_changed", "AF-2 removed", 1);
	assert.equal(met.evaluation.met, true, "the reduced ledger alone would be met");
	assert.deepEqual(decideGoalSettle(settleInput({ ...met, goal: paused })), { kind: "none" });
	const active = decideGoalSettle(settleInput({ ...met, goal: liveGoal() }));
	assert.equal(active.kind === "commit" && active.goal.pause?.reason, "checklist_changed", "an active goal pauses first; it is not achieved");
	const restored = [proven(), proven({ id: "AF-2", text: "lint is clean" })];
	const back = decideGoalSettle(settleInput({ assertions: restored, verdict: verdict(), evaluation: evaluateGoal({ assertions: restored, verdict: verdict(), taskId: TASK, revision: REV }), goal: paused }));
	assert.equal(back.kind === "commit" && back.goal.status, "achieved", "the confirmed checklist, restored and proven, may complete");
});

test("a pending compaction waits; an unobservable revision pauses with its real cause", () => {
	assert.deepEqual(decideGoalSettle(settleInput({ compacting: true })), { kind: "wait" });
	assert.equal(decideGoalSettle(settleInput({ compacting: true, aborted: true })).kind, "commit", "an abort still pauses first");
	const blind = decideGoalSettle(settleInput({ revisionObservable: false }));
	assert.equal(blind.kind === "commit" && blind.goal.pause?.reason, "blocked");
	assert.match(blind.kind === "commit" ? blind.goal.pause!.detail : "", /revision cannot be observed/);
	assert.equal(decideGoalSettle(settleInput({ revisionObservable: true })).kind, "continue");
});

test("pause details are bounded to the record schema", () => {
	const long = pausedGoal(liveGoal(), "needs_human", `Waiting for you: ${"AF-very-long-id, ".repeat(400)}`, 1);
	assert.equal(long.pause!.detail.length, GOAL_PAUSE_DETAIL_MAX_CHARS);
	assert.ok(long.pause!.detail.endsWith("…"));
	assert.equal(pausedGoal(liveGoal(), "human", "short", 1).pause!.detail, "short");
});

test("the checklist digest does not depend on the locale's collation", () => {
	const rows = [assertion({ id: "a-2" }), assertion({ id: "B-1" }), assertion({ id: "Z-9" })];
	const digest = checklistDigest(rows);
	const original = String.prototype.localeCompare;
	// A collation that reverses every comparison, as another locale or ICU build might.
	String.prototype.localeCompare = function (this: string, other: string) { return original.call(other, this); } as typeof original;
	try { assert.equal(checklistDigest(rows), digest); }
	finally { String.prototype.localeCompare = original; }
	assert.equal(checklistDigest([...rows].reverse()), digest, "row order still does not matter");
});

test("the progress fingerprint does not depend on the ledger's order", () => {
	const a = assertion({ id: "AF-1" }), b = assertion({ id: "AF-2", text: "other" });
	const forward = goalRows({ assertions: [a, b], verdict: verdict(), taskId: TASK, revision: REV });
	const backward = goalRows({ assertions: [b, a], verdict: verdict(), taskId: TASK, revision: REV });
	assert.equal(goalFingerprint(forward, verdict(), REV), goalFingerprint(backward, verdict(), REV));
	assert.notEqual(goalFingerprint(forward, verdict(), REV), goalFingerprint(goalRows({ assertions: [proven({ id: "AF-1" }), b], verdict: verdict(), taskId: TASK, revision: REV }), verdict(), REV), "a status change still counts");
});
