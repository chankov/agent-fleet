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
