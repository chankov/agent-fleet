// A confirmed new goal is the one way a new task begins (PHILOSOPHY.md, 2026-11-30).
// The switch is one journal entry: the new task, its goal, its checklist and its
// process state. Restore reads the branch through that entry, so a crash between the
// entry and the in-memory switch, a resume or a /tree move all land on the same task.
import { ASSERTION_LEDGER_ENTRY, ASSERTION_LEDGER_SCHEMA, assertionLedgerSnapshot, type AssertionLedgerSnapshot } from "./context/assertion-journal.ts";
import { GOAL_ENTRY, parseGoalRecord } from "./goal-runtime.ts";
import type { GoalRecord } from "./goal.ts";
import { normalizeProcessState, PROCESS_OBLIGATIONS_SCHEMA, TASK_TRANSITION_ENTRY_TYPE } from "./process-obligations.ts";
import { RECOVER_ENTRY } from "./no-progress.ts";
import { TASK_INPUT_ENTRY_TYPE, TASK_INPUT_MAX_CHARS } from "./task-continuation.ts";

export const GOAL_TRANSITION_ENTRY = "agent-hub-goal-transition";
export const GOAL_TRANSITION_SCHEMA = "agent-fleet.goal-transition/v1";

/**
 * Entries that describe one task. Before the latest transition they belong to the
 * previous task, so restore never reads them. Session-wide entries (recovery history,
 * the triage call counter, the tool catalog, logs) are kept.
 */
export const TASK_SCOPED_ENTRY_TYPES: ReadonlySet<string> = new Set([
	"agent-hub-process-state", TASK_TRANSITION_ENTRY_TYPE, ASSERTION_LEDGER_ENTRY, GOAL_ENTRY,
	"agent-hub-task-reset", "agent-hub-task-input", "agent-hub-capability-packs", "agent-hub-unknown-tool-counter",
]);

export interface GoalTransition {
	schema: typeof GOAL_TRANSITION_SCHEMA;
	oldTaskId: string;
	newTaskId: string;
	reason: "new_goal";
	/** The open process obligations of the previous task, shown in the question and closed by the answer. */
	closedObligations: string[];
	/** Checklist rows that kept their proof (same requirement, source, check and revision). */
	carried: string[];
	replacedGoalId: string | null;
	goal: GoalRecord;
	ledger: AssertionLedgerSnapshot;
	/** The new task's process-state journal record (processAuditRecord), triage additions included. */
	process: { schema: typeof PROCESS_OBLIGATIONS_SCHEMA; state: unknown; [key: string]: unknown };
	/** The human's accepted request the new task carries on (bounded like the task-input entry); restore gives it back. */
	acceptedInput?: string;
	at: number;
}

const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 256;
const words = (value: unknown, max: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => typeof item === "string" && item.length <= 256);

/** A validated transition, or null for anything this version does not understand. */
export function parseGoalTransition(data: any): GoalTransition | null {
	if (!data || typeof data !== "object" || data.schema !== GOAL_TRANSITION_SCHEMA || data.reason !== "new_goal") return null;
	if (!id(data.oldTaskId) || !id(data.newTaskId) || data.oldTaskId === data.newTaskId) return null;
	if (!words(data.closedObligations, 16) || !Array.isArray(data.carried) || !data.carried.every((item: unknown) => typeof item === "string")) return null;
	if (data.acceptedInput !== undefined && (typeof data.acceptedInput !== "string" || !data.acceptedInput.trim() || data.acceptedInput.length > TASK_INPUT_MAX_CHARS)) return null;
	if (data.replacedGoalId !== null && !id(data.replacedGoalId)) return null;
	if (typeof data.at !== "number" || !Number.isFinite(data.at) || data.at < 0) return null;
	const goal = parseGoalRecord(data.goal);
	if (!goal || goal.taskId !== data.newTaskId || goal.status !== "active") return null;
	const ledger = data.ledger;
	if (!ledger || ledger.schema !== ASSERTION_LEDGER_SCHEMA || ledger.taskId !== data.newTaskId || !Array.isArray(ledger.assertions)) return null;
	let snapshot: AssertionLedgerSnapshot;
	try { snapshot = assertionLedgerSnapshot(data.newTaskId, ledger.assertions); } catch { return null; }
	// The rows that kept their proof are rows of this ledger: the same bound as the ledger, nothing separate.
	const rows = new Set(snapshot.assertions.map(row => row.id));
	if (new Set(data.carried).size !== data.carried.length || !data.carried.every((id: string) => rows.has(id))) return null;
	const process = data.process;
	if (!process || process.schema !== PROCESS_OBLIGATIONS_SCHEMA) return null;
	try { normalizeProcessState(process.state); } catch { return null; }
	return {
		schema: GOAL_TRANSITION_SCHEMA, oldTaskId: data.oldTaskId, newTaskId: data.newTaskId, reason: "new_goal",
		closedObligations: [...data.closedObligations], carried: [...data.carried], replacedGoalId: data.replacedGoalId,
		goal, ledger: snapshot, process: structuredClone(process), at: data.at,
		...(typeof data.acceptedInput === "string" ? { acceptedInput: data.acceptedInput } : {}),
	};
}

const entryType = (row: any): unknown => row?.customType ?? row?.type;
const isTransition = (row: any) => row?.type === "custom" && row.customType === GOAL_TRANSITION_ENTRY;
const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });

export interface TransitionView {
	/** The branch as restore reads it. */
	entries: unknown[];
	/** The latest transition, when it is valid. */
	transition: GoalTransition | null;
	/** The latest transition is unreadable: restore must refuse dependent work. */
	corrupt: boolean;
}

/**
 * The branch as restore reads it. Before the latest transition, task entries are the
 * previous task's and are left out; at the transition stand the entries it implies (the
 * new task's identity, process state, cleared transition fence, ledger and goal); after
 * it, everything as written.
 */
export function projectTaskTransition(entries: readonly unknown[]): TransitionView {
	let at = -1;
	for (let i = entries.length - 1; i >= 0; i--) if (isTransition(entries[i])) { at = i; break; }
	if (at < 0) return { entries: [...entries], transition: null, corrupt: false };
	const transition = parseGoalTransition((entries[at] as any).data);
	if (!transition) return { entries: [...entries], transition: null, corrupt: true };
	const before = entries.slice(0, at).filter(row => !TASK_SCOPED_ENTRY_TYPES.has(entryType(row) as string));
	const implied = [
		custom(RECOVER_ENTRY, { kind: "guard", event: { type: "task", taskId: transition.newTaskId } }),
		custom("agent-hub-process-state", transition.process),
		custom(TASK_TRANSITION_ENTRY_TYPE, { pending: false }),
		custom(ASSERTION_LEDGER_ENTRY, transition.ledger),
		custom(GOAL_ENTRY, transition.goal),
		...(transition.acceptedInput ? [custom(TASK_INPUT_ENTRY_TYPE, { text: transition.acceptedInput })] : []),
	];
	return { entries: [...before, ...implied, ...entries.slice(at + 1)], transition, corrupt: false };
}
