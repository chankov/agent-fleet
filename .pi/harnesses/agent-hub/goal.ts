import { createHash } from "node:crypto";
import type { Assertion } from "./context/assertions-artifacts.ts";
import type { ObligationStatus, ProcessVerdict } from "./process-obligations.ts";

// Hub goal: a human-confirmed completion condition over the existing assertion
// ledger and process verdict (docs/prds/PRD-af-goal.md, section 3). This module is
// pure: no Pi, no filesystem, no model. The host supplies the recorded state.

export const GOAL_SCHEMA = "agent-fleet.goal/v1" as const;
export const GOAL_CONDITION_MAX_CHARS = 4000;

export type GoalStatus = "active" | "paused" | "achieved" | "cleared" | "superseded";
export type GoalPauseReason = "interrupted" | "needs_human" | "no_recorded_progress" | "blocked" | "checklist_changed" | "operator_report" | "session_resumed" | "human";
export type GoalSourceKind = "command" | "prompt" | "peer" | "codex-instruction";

export interface GoalRecord {
	schema: typeof GOAL_SCHEMA;
	goalId: string;
	taskId: string;
	/** The human's words, at most GOAL_CONDITION_MAX_CHARS. */
	condition: string;
	source: { kind: GoalSourceKind; label: string };
	/** Assertion ids the human saw when confirming. */
	confirmedIds: string[];
	/** checklistDigest over the confirmed assertions; statuses are not part of it. */
	checklistDigest: string;
	status: GoalStatus;
	pause?: { reason: GoalPauseReason; detail: string };
	/** Accounting only, never a limit. */
	continuations: number;
	unchangedTurns: number;
	lastFingerprint: string | null;
	confirmedAt: number;
	updatedAt: number;
}

/** ✓ proven · ↻ stale · ✗ failed · ○ open · ? needs a human. */
export type GoalRowStatus = "proven" | "stale" | "failed" | "open" | "needs_human";
export type GoalRowDetail = "revision_changed" | "revision_unavailable" | "other_task" | ObligationStatus;
export interface GoalRow {
	key: string;
	kind: "assertion" | "process";
	label: string;
	tag?: string;
	status: GoalRowStatus;
	detail?: GoalRowDetail;
}

export type GoalVerdictInput = Pick<ProcessVerdict, "accepted" | "obligations" | "currentStage" | "admissibleNextAction">;
export interface GoalEvaluationInput {
	assertions: readonly Assertion[];
	verdict: GoalVerdictInput;
	taskId: string;
	/** Current revision, or null/"unavailable" when it cannot be observed. */
	revision: string | null;
	/** process_persistence_blocked, task_transition_pending. */
	runtimeBlocks?: readonly string[];
}
export interface GoalEvaluation {
	rows: GoalRow[];
	open: GoalRow[];
	done: number;
	total: number;
	met: boolean;
	/** Something is open, and every open row waits for a human (manual or runtime-ui). */
	humanOnly: boolean;
}

const HUMAN_TAGS = new Set(["manual", "runtime-ui"]);
const observable = (revision: string | null): revision is string => !!revision && revision !== "unavailable";

function assertionRow(assertion: Assertion, taskId: string, revision: string | null): GoalRow {
	const tag = assertion.tag.trim().toLowerCase();
	const base = { key: assertion.id, kind: "assertion" as const, label: assertion.text, tag };
	if (assertion.status === "failed") return { ...base, status: "failed" };
	const human = HUMAN_TAGS.has(tag);
	if (assertion.status !== "proven") return { ...base, status: human ? "needs_human" : "open" };
	// A proven status counts only for this task and this revision.
	const detail: GoalRowDetail | null = assertion.evidenceTaskId !== taskId ? "other_task"
		: !observable(revision) ? "revision_unavailable"
		: assertion.evidenceRevision !== revision ? "revision_changed" : null;
	if (!detail) return { ...base, status: "proven" };
	return { ...base, status: human ? "needs_human" : "stale", detail };
}

function processRow(key: "risk" | "plan" | "acceptance" | "review", status: ObligationStatus): GoalRow {
	const row = { key, kind: "process" as const, label: key, detail: status };
	if (status === "satisfied" || status === "waived") return { ...row, status: "proven" };
	if (status === "unverified") return { ...row, status: "stale" };
	return { ...row, status: "open" };
}

/** Ledger rows in ledger order, then risk and plan while not satisfied, then acceptance and review. */
export function goalRows(input: Pick<GoalEvaluationInput, "assertions" | "verdict" | "taskId" | "revision">): GoalRow[] {
	const rows = input.assertions.map(assertion => assertionRow(assertion, input.taskId, input.revision));
	for (const key of ["risk", "plan"] as const) {
		const status = input.verdict.obligations[key].status;
		if (status !== "satisfied" && status !== "waived") rows.push(processRow(key, status));
	}
	// Action confirmation is checked before each exact effect; it is not a completion stage.
	for (const key of ["acceptance", "review"] as const) rows.push(processRow(key, input.verdict.obligations[key].status));
	return rows;
}

export function evaluateGoal(input: GoalEvaluationInput): GoalEvaluation {
	const rows = goalRows(input);
	const open = rows.filter(row => row.status !== "proven");
	const unblocked = (input.runtimeBlocks ?? []).length === 0;
	return {
		rows, open, done: rows.length - open.length, total: rows.length,
		met: open.length === 0 && input.verdict.accepted && unblocked,
		humanOnly: open.length > 0 && open.every(row => row.status === "needs_human") && unblocked,
	};
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const checklistEntry = (a: Assertion) => [a.id, a.tag.trim().toLowerCase(), a.text, a.testCommand ?? null, a.compilerCommand ?? null, a.criticalConditions ?? []];

/** Identity of what the human confirmed: order and statuses do not matter. */
export function checklistDigest(assertions: readonly Assertion[]): string {
	return sha256([...assertions].map(checklistEntry).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

/**
 * How the ledger moved under a goal. Adding a row is fine; removing or editing a
 * confirmed row needs a fresh confirmation.
 */
export function checklistChange(goal: Pick<GoalRecord, "confirmedIds" | "checklistDigest">, assertions: readonly Assertion[]): "unchanged" | "added" | "changed" {
	const byId = new Map(assertions.map(a => [a.id, a]));
	const confirmed = goal.confirmedIds.map(id => byId.get(id));
	if (confirmed.some(a => !a)) return "changed";
	if (checklistDigest(confirmed as Assertion[]) !== goal.checklistDigest) return "changed";
	return assertions.length > goal.confirmedIds.length ? "added" : "unchanged";
}

/** Recorded progress: changes when any row status, the process verdict or the revision changes. */
export function goalFingerprint(rows: readonly GoalRow[], verdict: GoalVerdictInput, revision: string | null): string {
	return sha256([
		rows.map(row => [row.kind, row.key, row.status, row.detail ?? null]),
		Object.entries(verdict.obligations).map(([key, value]) => [key, value?.status ?? null]).sort(),
		verdict.accepted, verdict.currentStage, revision,
	]);
}

export interface NewGoalInput {
	goalId: string;
	taskId: string;
	condition: string;
	source: GoalRecord["source"];
	assertions: readonly Assertion[];
	now: number;
}
/** An active goal over the current ledger, as the human confirmed it. */
export function createGoalRecord(input: NewGoalInput): GoalRecord {
	return {
		schema: GOAL_SCHEMA, goalId: input.goalId, taskId: input.taskId,
		condition: input.condition.trim().slice(0, GOAL_CONDITION_MAX_CHARS),
		source: { kind: input.source.kind, label: input.source.label },
		confirmedIds: input.assertions.map(a => a.id), checklistDigest: checklistDigest(input.assertions),
		status: "active", continuations: 0, unchangedTurns: 0, lastFingerprint: null,
		confirmedAt: input.now, updatedAt: input.now,
	};
}

/** Pausing never widens authority, so it is the safe direction for any doubt. */
export function pausedGoal(goal: GoalRecord, reason: GoalPauseReason, detail: string, now: number): GoalRecord {
	return { ...goal, status: "paused", pause: { reason, detail }, updatedAt: now };
}
