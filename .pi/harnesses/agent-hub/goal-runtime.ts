// Session persistence for the Hub goal. Like the assertion ledger
// (context/assertion-journal.ts), every committed goal state is appended to the
// Pi session journal before it is adopted in memory, and restore reads only the
// latest entry on the current branch, for the same task only.
import { GOAL_CONDITION_MAX_CHARS, GOAL_SCHEMA, pausedGoal, type GoalPauseReason, type GoalRecord, type GoalSourceKind, type GoalStatus } from "./goal.ts";

export const GOAL_ENTRY = "agent-hub-goal";

export type GoalRestoreStatus = "restored" | "none" | "foreign_task" | "corrupt";
export interface GoalRestore { status: GoalRestoreStatus; goal: GoalRecord | null; diagnostic?: string; /** It was active and is now paused. */ pausedOnResume?: true }

const STATUSES: readonly GoalStatus[] = ["active", "paused", "achieved", "cleared", "superseded"];
const PAUSES: readonly GoalPauseReason[] = ["interrupted", "needs_human", "no_recorded_progress", "blocked", "checklist_changed", "operator_report", "session_resumed"];
const SOURCES: readonly GoalSourceKind[] = ["command", "prompt", "peer", "codex-instruction"];
const HEX64 = /^[a-f0-9]{64}$/;
const text = (value: unknown, max = 512): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const time = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** A validated defensive copy, or null for anything this version does not understand. */
export function parseGoalRecord(data: any): GoalRecord | null {
	if (!data || typeof data !== "object" || Array.isArray(data) || data.schema !== GOAL_SCHEMA) return null;
	if (!text(data.goalId, 128) || !text(data.taskId, 128) || !text(data.condition, GOAL_CONDITION_MAX_CHARS)) return null;
	if (!data.source || !SOURCES.includes(data.source.kind) || typeof data.source.label !== "string" || data.source.label.length > 512) return null;
	if (!Array.isArray(data.confirmedIds) || !data.confirmedIds.every((id: unknown) => text(id, 256)) || new Set(data.confirmedIds).size !== data.confirmedIds.length) return null;
	if (typeof data.checklistDigest !== "string" || !HEX64.test(data.checklistDigest) || !STATUSES.includes(data.status)) return null;
	if (data.pause !== undefined && (!data.pause || !PAUSES.includes(data.pause.reason) || typeof data.pause.detail !== "string" || data.pause.detail.length > 2048)) return null;
	if ((data.status === "paused") !== (data.pause !== undefined)) return null;
	if (!count(data.continuations) || !count(data.unchangedTurns) || !time(data.confirmedAt) || !time(data.updatedAt)) return null;
	if (data.lastFingerprint !== null && (typeof data.lastFingerprint !== "string" || !HEX64.test(data.lastFingerprint))) return null;
	return {
		schema: GOAL_SCHEMA, goalId: data.goalId, taskId: data.taskId, condition: data.condition,
		source: { kind: data.source.kind, label: data.source.label }, confirmedIds: [...data.confirmedIds], checklistDigest: data.checklistDigest,
		status: data.status, ...(data.pause ? { pause: { reason: data.pause.reason, detail: data.pause.detail } } : {}),
		continuations: data.continuations, unchangedTurns: data.unchangedTurns, lastFingerprint: data.lastFingerprint,
		confirmedAt: data.confirmedAt, updatedAt: data.updatedAt,
	};
}

const isGoalEntry = (row: any) => row?.type === "custom" && row.customType === GOAL_ENTRY;

/**
 * The latest goal entry on `branch`, for `taskId` only; never an older one.
 * A goal that was active comes back paused: a resumed session starts no turn
 * on its own.
 */
export function restoreGoal(branch: readonly unknown[], taskId: string, now: number): GoalRestore {
	let latest: unknown, found = false;
	for (let i = branch.length - 1; i >= 0; i--) if (isGoalEntry(branch[i])) { latest = (branch[i] as any).data; found = true; break; }
	if (!found) return { status: "none", goal: null };
	const goal = parseGoalRecord(latest);
	if (!goal) return { status: "corrupt", goal: null, diagnostic: "The latest saved Hub goal is unreadable or has an unknown schema; no goal was restored and no older one is used. Set the goal again with /af-goal." };
	if (goal.taskId !== taskId) return { status: "foreign_task", goal: null };
	if (goal.status !== "active") return { status: "restored", goal };
	return { status: "restored", goal: pausedGoal(goal, "session_resumed", "The session was resumed; run /af-goal resume to continue.", now), pausedOnResume: true };
}

export interface GoalStorePorts {
	append(type: string, data: unknown): void;
	now(): number;
}
export type GoalCommit = { ok: true; goal: GoalRecord } | { ok: false; reason: "goal_persistence_failed"; message: string };

export function createGoalStore(ports: GoalStorePorts) {
	let goal: GoalRecord | null = null;
	/** Persist first; a failed append leaves the live goal untouched. */
	function commit(next: GoalRecord): GoalCommit {
		const copy = parseGoalRecord(next);
		if (!copy) return { ok: false, reason: "goal_persistence_failed", message: "The goal record is invalid; nothing was recorded." };
		try { ports.append(GOAL_ENTRY, copy); }
		catch (error) { return { ok: false, reason: "goal_persistence_failed", message: `The Hub goal could not be saved to the session journal (${error instanceof Error ? error.message : String(error)}). Nothing was recorded.` }; }
		goal = copy;
		return { ok: true, goal: copy };
	}
	/** Session start, after the task identity is established. Returns a diagnostic for the human, if any. */
	function restore(branch: readonly unknown[], taskId: string): string | null {
		goal = null;
		const restored = restoreGoal(branch, taskId, ports.now());
		if (!restored.goal) return restored.diagnostic ?? null;
		// Pausing is the safe direction: adopt it even if the journal refuses the record.
		if (!restored.pausedOnResume || !commit(restored.goal).ok) goal = restored.goal;
		return null;
	}
	return { current: (): GoalRecord | null => goal, commit, restore, reset(): void { goal = null; } };
}
export type GoalStore = ReturnType<typeof createGoalStore>;
