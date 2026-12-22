import { createHash } from "node:crypto";
import type { Assertion } from "./context/assertions-artifacts.ts";
import type { ObligationStatus, ProcessVerdict } from "./process-obligations.ts";
import { safeTerminalText } from "../lib/fleet-strip-view.ts";

// Hub goal: a human-confirmed completion condition over the existing assertion
// ledger and process verdict (docs/prds/PRD-af-goal.md, section 3). This module is
// pure: no Pi, no filesystem, no model. The host supplies the recorded state.

export const GOAL_SCHEMA = "agent-fleet.goal/v1" as const;
export const GOAL_CONDITION_MAX_CHARS = 4000;

/**
 * The condition as it is confirmed, stored and shown: one line without terminal
 * controls, so text from a peer cannot forge lines of the confirmation.
 */
export const goalConditionText = (value: string): string => safeTerminalText(value);
/** Pause details are built from lists and errors; keep them inside the record schema. */
export const GOAL_PAUSE_DETAIL_MAX_CHARS = 1000;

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
	// Code-unit order: the digest is journaled and compared after a resume, so it must not depend on the locale.
	return sha256([...assertions].map(checklistEntry).sort((a, b) => { const x = String(a[0]), y = String(b[0]); return x < y ? -1 : x > y ? 1 : 0; }));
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
		// Row order is not progress: reordering the ledger must not reset the no-progress count.
		rows.map(row => [row.kind, row.key, row.status, row.detail ?? null]).sort((a, b) => { const x = `${a[0]}\u0000${a[1]}`, y = `${b[0]}\u0000${b[1]}`; return x < y ? -1 : x > y ? 1 : 0; }),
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
		condition: goalConditionText(input.condition).slice(0, GOAL_CONDITION_MAX_CHARS),
		source: { kind: input.source.kind, label: input.source.label },
		confirmedIds: input.assertions.map(a => a.id), checklistDigest: checklistDigest(input.assertions),
		status: "active", continuations: 0, unchangedTurns: 0, lastFingerprint: null,
		confirmedAt: input.now, updatedAt: input.now,
	};
}

/** Pausing never widens authority, so it is the safe direction for any doubt. */
export function pausedGoal(goal: GoalRecord, reason: GoalPauseReason, detail: string, now: number): GoalRecord {
	const bounded = detail.length > GOAL_PAUSE_DETAIL_MAX_CHARS ? `${detail.slice(0, GOAL_PAUSE_DETAIL_MAX_CHARS - 1)}…` : detail;
	return { ...goal, status: "paused", pause: { reason, detail: bounded }, updatedAt: now };
}

// ── After a turn settles (docs/prds/PRD-af-goal.md, 4.2) ─────────────────────

/** Marks the Hub's own follow-up turn; the input handler recognises it by this prefix. */
export const GOAL_CONTINUATION_MARKER = "[Hub goal — not met]";
/** Two Hub-started turns in a row without recorded progress pause the goal (decision D4). */
export const GOAL_UNCHANGED_TURN_LIMIT = 2;

export interface GoalSettleInput {
	goal: GoalRecord | null;
	taskId: string;
	assertions: readonly Assertion[];
	/** Evaluated only for a live goal of this task. */
	evaluation: GoalEvaluation;
	verdict: GoalVerdictInput;
	fingerprint: string;
	/** The run ended by Esc, ctx.abort() or the watchdog. */
	aborted: boolean;
	/** The run that just settled was started by this goal's continuation. */
	goalTurn: boolean;
	/** A continuation was sent and has not started yet. */
	outstanding: boolean;
	/** Context compaction is pending or running: a prompt sent now would be refused by Pi. */
	compacting?: boolean;
	/** False when the current revision cannot be observed, so no row can be proven for it. */
	revisionObservable?: boolean;
	/** A hold that must be lifted elsewhere first, with the command that lifts it. */
	block: { reason: string; detail: string } | null;
	/** Runtime instructions the follow-up carries, e.g. the goal's one automatic retry. */
	notes?: readonly string[];
	now: number;
}
export type GoalSettleDecision =
	| { kind: "none" }
	| { kind: "wait" }
	| { kind: "commit"; goal: GoalRecord; notice: string }
	| { kind: "continue"; goal: GoalRecord; message: string };

const openRowText = (row: GoalRow) => row.kind === "assertion" ? `${row.key} (${row.tag ?? "?"}, ${row.status === "needs_human" ? "needs human" : row.status})` : `${row.label} (${row.detail ?? row.status})`;

/** The follow-up the operator receives. Text only; it authorizes nothing new. */
export function goalContinuationText(goal: GoalRecord, evaluation: GoalEvaluation, verdict: GoalVerdictInput, notes: readonly string[] = []): string {
	const open = evaluation.open.slice(0, 12).map(openRowText);
	if (evaluation.open.length > open.length) open.push(`+${evaluation.open.length - open.length} more`);
	return [
		`${GOAL_CONTINUATION_MARKER} Human-confirmed condition: "${goal.condition}"`,
		`Open: ${open.join(" · ") || "none"}`,
		`Process next step: ${verdict.admissibleNextAction}`,
		"Continue the same authorized task. Do not restart finished work or redispatch pending operations.",
		...notes,
		"If you need a human decision, ask it with ask_user; if you cannot make progress, call pause_goal with the reason instead of ending the turn.",
	].join("\n");
}

const withoutPause = (goal: GoalRecord): GoalRecord => { const { pause: _pause, ...rest } = goal; return rest; };

/**
 * The rules in order; the first match wins. Recorded state decides; nothing here
 * reads a transcript or asks a model.
 */
export function decideGoalSettle(input: GoalSettleInput): GoalSettleDecision {
	const goal = input.goal;
	if (!goal || (goal.status !== "active" && goal.status !== "paused")) return { kind: "none" };
	if (goal.taskId !== input.taskId) return { kind: "commit", goal: { ...withoutPause(goal), status: "superseded", updatedAt: input.now }, notice: "The Hub goal ended: the task changed." };
	if (checklistChange(goal, input.assertions) === "changed") {
		// Nothing completes on a checklist the human has not confirmed.
		if (goal.pause?.reason === "checklist_changed") return { kind: "none" };
		return { kind: "commit", goal: pausedGoal(goal, "checklist_changed", "A confirmed checklist row was removed or edited. Restore it, or confirm the new checklist with /af-goal --ledger (it keeps the condition).", input.now), notice: "Hub goal paused: the confirmed checklist changed." };
	}
	if (input.evaluation.met) return { kind: "commit", goal: { ...withoutPause(goal), status: "achieved", lastFingerprint: input.fingerprint, updatedAt: input.now }, notice: `Hub goal achieved: ${input.evaluation.done}/${input.evaluation.total} proven for the current revision and the process is accepted.` };
	if (goal.status === "paused") return { kind: "none" };
	if (input.aborted) return { kind: "commit", goal: pausedGoal(goal, "interrupted", "The turn was interrupted (Esc, an abort or the watchdog). Run /af-goal resume to continue.", input.now), notice: "Hub goal paused: the turn was interrupted. Resume: /af-goal resume" };
	if (input.outstanding || input.compacting) return { kind: "wait" };
	if (input.block) return { kind: "commit", goal: pausedGoal(goal, "blocked", input.block.detail, input.now), notice: `Hub goal paused: ${input.block.detail}` };
	if (input.revisionObservable === false) {
		const detail = "The current revision cannot be observed (not a Git repository, or a snapshot gap), so no row can be proven for it. Make the workspace observable, then /af-goal resume.";
		return { kind: "commit", goal: pausedGoal(goal, "blocked", detail, input.now), notice: `Hub goal paused: ${detail}` };
	}
	if (input.evaluation.humanOnly) {
		// Row ids are ledger text: shown in the terminal, they get the same treatment as in the confirmation.
		const waiting = input.evaluation.open.map(row => safeTerminalText(row.key)).join(", ");
		return { kind: "commit", goal: pausedGoal(goal, "needs_human", `Waiting for you: ${waiting}. Give the evidence; the goal completes on its own once recorded.`, input.now), notice: `Hub goal waits for you: ${waiting}.` };
	}
	const unchangedTurns = input.goalTurn ? (input.fingerprint === goal.lastFingerprint ? goal.unchangedTurns + 1 : 0) : goal.unchangedTurns;
	if (unchangedTurns >= GOAL_UNCHANGED_TURN_LIMIT)
		return { kind: "commit", goal: pausedGoal({ ...goal, unchangedTurns }, "no_recorded_progress", `${unchangedTurns} Hub-started turns in a row changed no checklist row, process obligation or revision. Look at what blocks it, then /af-goal resume.`, input.now), notice: "Hub goal paused: no recorded progress in the last Hub-started turns." };
	const next: GoalRecord = { ...goal, continuations: goal.continuations + 1, unchangedTurns, lastFingerprint: input.fingerprint, updatedAt: input.now };
	return { kind: "continue", goal: next, message: goalContinuationText(next, input.evaluation, input.verdict, input.notes) };
}

// ── A new task keeps a row's proof only for the same check at the same revision ──

const sameCheck = (a: Assertion, b: Assertion) =>
	a.text === b.text && a.source === b.source && a.tag.trim().toLowerCase() === b.tag.trim().toLowerCase()
	&& (a.testCommand ?? "") === (b.testCommand ?? "") && (a.compilerCommand ?? "") === (b.compilerCommand ?? "")
	&& JSON.stringify(a.criticalConditions ?? []) === JSON.stringify(b.criticalConditions ?? []);

/**
 * The new task's checklist. A row stays proven only when the current ledger has a row
 * proven for the current task with the same requirement, source and check (tag, test and
 * compiler command, critical conditions), observed at the current revision. Every other
 * row starts open.
 */
export function carryProof(draft: readonly Assertion[], current: readonly Assertion[], ctx: { taskId: string; newTaskId: string; revision: string | null }): { assertions: Assertion[]; carried: string[] } {
	const observable = !!ctx.revision && ctx.revision !== "unavailable";
	const carried: string[] = [];
	const assertions = draft.map(row => {
		const base: Assertion = { id: row.id, tag: row.tag, text: row.text, source: row.source, status: "open",
			...(row.reference ? { reference: row.reference } : {}), ...(row.testCommand ? { testCommand: row.testCommand } : {}),
			...(row.compilerCommand ? { compilerCommand: row.compilerCommand } : {}), ...(row.criticalConditions ? { criticalConditions: [...row.criticalConditions] } : {}) };
		const proof = observable ? current.find(old => old.status === "proven" && old.evidenceTaskId === ctx.taskId && old.evidenceRevision === ctx.revision && sameCheck(old, row)) : undefined;
		if (!proof) return base;
		carried.push(row.id);
		return { ...base, status: "proven" as const, ...(proof.evidence ? { evidence: proof.evidence } : {}), evidenceTaskId: ctx.newTaskId, evidenceRevision: proof.evidenceRevision };
	});
	return { assertions, carried };
}
