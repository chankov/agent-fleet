// Session persistence for the Hub goal. Like the assertion ledger
// (context/assertion-journal.ts), every committed goal state is appended to the
// Pi session journal before it is adopted in memory, and restore reads only the
// latest entry on the current branch, for the same task only.
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { RuntimeQuestion } from "../ask-user-remote/runtime-ask.ts";
import type { Assertion } from "./context/assertions-artifacts.ts";
import { safeTerminalText } from "../lib/fleet-strip-view.ts";
import { carryProof, checklistChange, checklistDigest, createGoalRecord, decideGoalSettle, GOAL_CONDITION_MAX_CHARS, goalConditionText, GOAL_CONTINUATION_MARKER, GOAL_SCHEMA, pausedGoal, type GoalEvaluation, type GoalPauseReason, type GoalRecord, type GoalSettleDecision, type GoalSourceKind, type GoalStatus, type GoalVerdictInput } from "./goal.ts";

export const GOAL_ENTRY = "agent-hub-goal";

export type GoalRestoreStatus = "restored" | "none" | "foreign_task" | "corrupt";
export interface GoalRestore { status: GoalRestoreStatus; goal: GoalRecord | null; diagnostic?: string; /** It was active and is now paused. */ pausedOnResume?: true }

const STATUSES: readonly GoalStatus[] = ["active", "paused", "achieved", "cleared", "superseded"];
const PAUSES: readonly GoalPauseReason[] = ["interrupted", "needs_human", "no_recorded_progress", "blocked", "checklist_changed", "operator_report", "session_resumed", "human"];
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
	// Ids are unique the way the ledger resolves them: update_assertion and the ledger restore ignore case.
	if (!Array.isArray(data.confirmedIds) || !data.confirmedIds.every((id: unknown) => text(id, 256)) || new Set(data.confirmedIds.map((id: string) => id.toLowerCase())).size !== data.confirmedIds.length) return null;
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
export function restoreGoal(branch: readonly unknown[], taskId: string, now: number, why = "The session was resumed; run /af-goal resume to continue."): GoalRestore {
	let latest: unknown, found = false;
	for (let i = branch.length - 1; i >= 0; i--) if (isGoalEntry(branch[i])) { latest = (branch[i] as any).data; found = true; break; }
	if (!found) return { status: "none", goal: null };
	const goal = parseGoalRecord(latest);
	if (!goal) return { status: "corrupt", goal: null, diagnostic: "The latest saved Hub goal is unreadable or has an unknown schema; no goal was restored and no older one is used. Set the goal again with /af-goal." };
	if (goal.taskId !== taskId) return { status: "foreign_task", goal: null };
	if (goal.status !== "active") return { status: "restored", goal };
	return { status: "restored", goal: pausedGoal(goal, "session_resumed", why, now), pausedOnResume: true };
}

export interface GoalStorePorts {
	append(type: string, data: unknown): void;
	now(): number;
	/** After the live goal changed (commit, restore, reset). */
	onChange?(goal: GoalRecord | null): void;
}
export type GoalCommit = { ok: true; goal: GoalRecord } | { ok: false; reason: "goal_persistence_failed"; message: string };

export function createGoalStore(ports: GoalStorePorts) {
	let goal: GoalRecord | null = null;
	const adopt = (next: GoalRecord | null) => { goal = next; ports.onChange?.(goal); };
	/**
	 * Persist first; a failed append leaves the live goal untouched. A step that only
	 * removes authority (pause, supersede, clear) may ask to be adopted anyway, so a
	 * journal failure can never keep a goal running.
	 */
	function commit(next: GoalRecord, options: { adoptOnFailure?: boolean } = {}): GoalCommit {
		const copy = parseGoalRecord(next);
		if (!copy) return { ok: false, reason: "goal_persistence_failed", message: "The goal record is invalid; nothing was recorded." };
		try { ports.append(GOAL_ENTRY, copy); }
		catch (error) {
			if (options.adoptOnFailure && copy.status !== "active") adopt(copy);
			return { ok: false, reason: "goal_persistence_failed", message: `The Hub goal could not be saved to the session journal (${error instanceof Error ? error.message : String(error)}). ${options.adoptOnFailure && copy.status !== "active" ? "It is held in memory for this session only." : "Nothing was recorded."}` };
		}
		adopt(copy);
		return { ok: true, goal: copy };
	}
	/** Session start, after the task identity is established. Returns a diagnostic for the human, if any. */
	function restore(branch: readonly unknown[], taskId: string, why?: string): string | null {
		const restored = restoreGoal(branch, taskId, ports.now(), why);
		if (!restored.goal) { adopt(null); return restored.diagnostic ?? null; }
		// Pausing is the safe direction: adopt it even if the journal refuses the record.
		if (!restored.pausedOnResume) adopt(restored.goal); else commit(restored.goal, { adoptOnFailure: true });
		return null;
	}
	/** Adopt a goal another journal record already holds (a goal transition). */
	function adoptRecorded(next: GoalRecord): void {
		const copy = parseGoalRecord(next);
		if (!copy) throw new Error("the recorded goal is invalid");
		adopt(copy);
	}
	return { current: (): GoalRecord | null => goal, commit, restore, adoptRecorded, reset(): void { adopt(null); } };
}
export type GoalStore = ReturnType<typeof createGoalStore>;

// ── Guards: the ledger or the task moved under a goal ────────────────────────

/** A removed or edited confirmed row pauses the goal; an added row does not. */
export function goalAfterLedgerChange(goal: GoalRecord | null, assertions: readonly Assertion[], taskId: string, now: number): GoalRecord | null {
	if (!isLiveGoal(goal) || goal.taskId !== taskId || goal.pause?.reason === "checklist_changed") return null;
	if (checklistChange(goal, assertions) !== "changed") return null;
	const present = new Set(assertions.map(a => a.id));
	const removed = goal.confirmedIds.filter(id => !present.has(id));
	const what = removed.length ? `Confirmed rows were removed from the ledger: ${removed.join(", ")}.` : "A confirmed row was edited.";
	return pausedGoal(goal, "checklist_changed", `${what} Restore it, or confirm the new checklist with /af-goal --ledger (it keeps the condition), or the operator proposes the goal again for your confirmation.`, now);
}

// ── The operator's one control: pause with a reason ──────────────────────────

const clean = (value: string, max: number) => value.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The model may stop the loop; it can never resume, clear or complete it. */
export function operatorPause(store: GoalStore, taskId: string, reason: string, now: number): { status: "paused" | "refused"; message: string } {
	const goal = store.current();
	if (!isLiveGoal(goal) || goal.taskId !== taskId) return { status: "refused", message: "No Hub goal is held for this task." };
	if (goal.status === "paused") return { status: "refused", message: `The Hub goal is already paused (${goal.pause?.reason}). Only the human resumes it.` };
	const why = clean(reason, 300);
	if (!why) return { status: "refused", message: "Give the reason the goal cannot progress, in one sentence." };
	const saved = store.commit(pausedGoal(goal, "operator_report", `The operator paused: ${why}`, now), { adoptOnFailure: true });
	return { status: "paused", message: `The Hub goal is paused${saved.ok ? "" : " (held in memory only)"}. Tell the human what blocks it; only the human resumes it with /af-goal resume.` };
}

// ── Where a proposal came from ───────────────────────────────────────────────

export interface GoalTurnOrigin {
	/** The run was started by a Hermes watchdog request (monitor-invoke.ts). */
	watchdogTurn: boolean;
	/** The coms inbound the run serves, read from the envelope, never from tool arguments. */
	inbound: { sender_name?: string; sender_session?: string; instruction: boolean } | null;
}
const originText = (value: unknown) => clean(String(value ?? ""), 80) || "unknown";

/**
 * The source the confirmation shows. A watchdog request cannot propose a goal at all:
 * its action set is closed and its autonomy is observe (docs/hermes-watchdog-supervisor.md).
 */
export function goalProposalSource(origin: GoalTurnOrigin): { source: GoalSource } | { refused: string } {
	if (origin.watchdogTurn) return { refused: "A Hermes watchdog request cannot set a Hub goal. Report the suggestion to the human instead; only a human-confirmed request can set one." };
	const inbound = origin.inbound;
	if (!inbound) return { source: { kind: "prompt", label: "human prompt" } };
	const label = `${originText(inbound.sender_name)} · ${originText(inbound.sender_session)}`;
	return { source: { kind: inbound.instruction ? "codex-instruction" : "peer", label } };
}

// ── Proposal and the one human decision ──────────────────────────────────────

export type GoalSource = GoalRecord["source"];
export const LIVE_GOAL_STATUSES: readonly GoalStatus[] = ["active", "paused"];
export const isLiveGoal = (goal: GoalRecord | null | undefined): goal is GoalRecord & { status: "active" | "paused" } => !!goal && LIVE_GOAL_STATUSES.includes(goal.status);

/** What a confirmed new goal switches to: one journal record (goal-transition.ts). */
export interface GoalTaskBegin {
	goal: GoalRecord;
	/** The new task's checklist; carried rows keep their proof. */
	assertions: Assertion[];
	carried: string[];
	/** The current task's open process obligations, shown in the question; the switch closes them. */
	closedObligations: string[];
	oldTaskId: string;
	replaced: GoalRecord | null;
}
export type GoalTaskBegun = { ok: true; goal: GoalRecord } | { ok: false; reason: string; message: string };

export interface GoalControllerPorts {
	store: GoalStore;
	taskId(): string;
	assertions(): readonly Assertion[];
	language(): string;
	/** The runtime question channel (requestRuntimeAsk, kind "question"): local, or remote where ask_user already races. */
	ask(id: string, question: RuntimeQuestion, ctx: ExtensionContext, signal: AbortSignal): Promise<unknown>;
	startWait(id: string): void;
	endWait(id: string, sameTask: boolean): void;
	/** A process hold that refuses dependent effects (pending task transition, blocked persistence). */
	blocked(): { reason: string; message: string } | null;
	/** A hold that refuses a new task. A pending task transition is not one: the new goal resolves it. */
	transitionBlocked(): { reason: string; message: string } | null;
	/** Work in flight that a new task would orphan, or null. */
	inFlight(): string | null;
	/** The current task's open process obligations. */
	openObligations(): string[];
	/** The revision proof is checked at, or null when it cannot be observed. */
	revision(): string | null;
	/** Record the new task as one journal entry, then switch to it. */
	beginTask(input: GoalTaskBegin, ctx: ExtensionContext, signal: AbortSignal): Promise<GoalTaskBegun>;
	newTaskId(): string;
	/** Make the ledger tools available for this task, now. */
	leaseVerification(): void;
	/** Changes when the Hub restores from the journal (a session start or a tree move); an answer from before does not count. */
	generation?(): number;
	newId(): string;
	now(): number;
}
export type GoalProposal =
	| { status: "activated"; goal: GoalRecord; replaced: GoalRecord | null; newTask?: { closedObligations: string[]; carried: string[] } }
	| { status: "declined" | "cancelled"; message: string }
	| { status: "refused"; reason: "no_checklist" | "empty_condition" | "confirmation_pending" | "goal_persistence_failed" | string; message: string };

const bulgarian = (language: string) => /bulgarian|българ/i.test(language);
const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;

function sourceLine(source: GoalSource, bg: boolean): string {
	if (source.kind === "command") return "/af-goal";
	if (source.kind === "prompt") return bg ? "твоето съобщение в Hub-а" : "your message in the Hub";
	if (source.kind === "peer") return `coms peer ${source.label}`;
	return bg ? `Codex инструкция ${source.label}` : `Codex instruction ${source.label}`;
}

/** The question the human answers. Exactly two options; the first is the only affirmative. */
export function goalQuestion(input: { condition: string; source: GoalSource; assertions: readonly Assertion[]; replaces: GoalRecord | null; requestId: string; language: string; newTask?: { closedObligations: readonly string[] } }): RuntimeQuestion {
	const bg = bulgarian(input.language);
	// Everything the record binds is shown in full, one line per row: the condition,
	// each row's text and the commands and conditions its checklist digest covers.
	const shown = input.assertions.map(a => [`- ${safeTerminalText(a.id)} (${safeTerminalText(a.tag)}) ${safeTerminalText(a.text)}${a.status === "proven" ? (bg ? " [доказан]" : " [proven]") : ""}`,
		...(a.testCommand ? [`test: ${safeTerminalText(a.testCommand)}`] : []),
		...(a.compilerCommand ? [`compiler: ${safeTerminalText(a.compilerCommand)}`] : []),
		...(a.criticalConditions?.length ? [`critical: ${a.criticalConditions.map(safeTerminalText).join("; ")}`] : [])].join(" — "));
	const context = [
		`${bg ? "Условие" : "Condition"}: "${goalConditionText(input.condition)}"`,
		`${bg ? "Източник" : "Source"}: ${sourceLine(input.source, bg)}`,
		...(input.source.kind === "peer" || input.source.kind === "codex-instruction"
			? [bg ? "Заявката идва отвън, не от теб в този терминал. Потвърди само ако ти си я поискал." : "This request came from outside the Hub, not from you in this terminal. Confirm only if you asked for it."] : []),
		bg ? "Checklist (от assertion ledger-а):" : "Checklist (from the assertion ledger):",
		...shown,
		bg ? "Плюс процесните изисквания: acceptance и review." : "Plus the process obligations: acceptance and review.",
		bg ? "Goal-ът е изпълнен, когато всеки ред е доказан за текущия revision и процесът е приет. Решава записаното състояние, не модел. Hub-ът го паузира, когато не може да продължи, а operator-ът може да го паузира; само ти можеш да го възобновиш или изчистиш (/af-goal)."
			: "The goal is met when every row is proven for the current revision and the process is accepted. Recorded state decides, not a model. The Hub pauses it when it cannot go on and the operator may pause it; only you can resume or clear it (/af-goal).",
		...(input.replaces ? [bg ? `Това заменя текущия goal: "${clip(goalConditionText(input.replaces.condition), 200)}".` : `This replaces the current goal: "${clip(goalConditionText(input.replaces.condition), 200)}".`] : []),
		...(input.newTask ? [bg ? "Това започва нова задача с този checklist; текущият ledger и goal не се променят, ако откажеш." : "This starts a new task with this checklist; if you decline, the current ledger and goal stay as they are."] : []),
		...(input.newTask?.closedObligations.length ? [bg ? `Затваря отворените процесни задължения на текущата работа: ${input.newTask.closedObligations.map(safeTerminalText).join(", ")}.` : `It closes the open process obligations of the current work: ${input.newTask.closedObligations.map(safeTerminalText).join(", ")}.`] : []),
		`goal-request:${input.requestId}`,
	].join("\n");
	return {
		question: bg ? "Да преследва ли Hub-ът този goal?" : "Should the Hub pursue this goal?",
		context,
		options: bg ? ["Да — преследвай този goal", "Не"] : ["Yes — pursue this goal", "No"],
		allowMultiple: false, allowFreeform: false, allowComment: false,
	};
}

function selected(result: unknown, requestId: string, option: string): boolean {
	const value = result as { isError?: boolean; details?: { cancelled?: boolean; runtimeAsk?: { requestId?: unknown }; response?: { kind?: string; selections?: unknown[] } } } | null;
	const response = value?.details?.response;
	return !value?.isError && value?.details?.cancelled !== true && value?.details?.runtimeAsk?.requestId === requestId
		&& response?.kind === "selection" && response.selections?.length === 1 && response.selections[0] === option;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const copyRow = (a: Assertion): Assertion => ({ ...a, ...(a.criticalConditions ? { criticalConditions: [...a.criticalConditions] } : {}) });

/**
 * Propose a goal and ask the human once. The live goal's condition again re-confirms
 * the current ledger in the same task. Any other condition is a new goal: it starts a
 * new task with the proposed checklist (or the current ledger), and nothing changes
 * until the human says yes. Only a correlated yes for the context the question was
 * asked in counts.
 */
export function createGoalController(ports: GoalControllerPorts) {
	let pending = false;
	async function propose(input: { condition: string; source: GoalSource; checklist?: readonly Assertion[] }, ctx: ExtensionContext, signal?: AbortSignal): Promise<GoalProposal> {
		const condition = goalConditionText(input.condition);
		if (!condition) return { status: "refused", reason: "empty_condition", message: "No goal was proposed: the condition is empty. State the human's completion condition in their words." };
		// The human confirms the text that is stored, so a longer one is refused, not cut.
		if (condition.length > GOAL_CONDITION_MAX_CHARS) return { status: "refused", reason: "condition_too_long", message: `No goal was proposed: the condition has ${condition.length} characters and a goal keeps at most ${GOAL_CONDITION_MAX_CHARS}. State the completion condition more briefly and propose again.` };
		if (pending) return { status: "refused", reason: "confirmation_pending", message: "A goal confirmation is already waiting for the human. Do not ask again; wait for the answer." };
		const taskId = ports.taskId(), current = ports.store.current();
		const live = isLiveGoal(current) && current.taskId === taskId ? current : null;
		const reconfirm = !!live && live.condition === condition;
		if (reconfirm && input.checklist) return { status: "refused", reason: "same_goal_checklist", message: "No goal was proposed: this is the current goal's condition, so it keeps its task and ledger. Change its rows with set_assertions, then call propose_goal with the same condition and no checklist." };
		const held = () => reconfirm ? ports.blocked() : ports.transitionBlocked();
		const hold = held();
		if (hold) return { status: "refused", reason: hold.reason, message: `No goal was proposed: ${hold.message}` };
		if (!reconfirm) { const busy = ports.inFlight(); if (busy) return { status: "refused", reason: "work_in_flight", message: `No goal was proposed: a new goal starts a new task, and ${busy} Wait for it to finish, then propose again.` }; }
		const ledger = ports.assertions().map(copyRow), ledgerDigest = checklistDigest(ledger);
		const draft = input.checklist ? input.checklist.map(copyRow) : ledger;
		if (!draft.length) {
			ports.leaseVerification();
			return { status: "refused", reason: "no_checklist", message: "No goal was proposed: there is no checklist to confirm. Turn the condition into sourced assertions in set_assertions form (id, tag, text, source; an automated tag with its exact test_command where a check exists; manual or runtime-ui only for what needs a human) and call propose_goal again with the same condition and that checklist." };
		}
		const newTaskId = reconfirm ? taskId : ports.newTaskId(), requestId = ports.newId();
		const carry = () => carryProof(draft, ports.assertions(), { taskId, newTaskId, revision: ports.revision() });
		const first = reconfirm ? { assertions: ledger, carried: [] as string[] } : carry();
		const rows = first.assertions, closed = reconfirm ? [] : ports.openObligations();
		// The record must be storable before the human is asked, or their Yes is wasted.
		if (!parseGoalRecord(createGoalRecord({ goalId: requestId, taskId: newTaskId, condition, source: input.source, assertions: rows, now: ports.now() })))
			return { status: "refused", reason: "invalid_checklist", message: `No goal was proposed: the checklist cannot be stored as a goal (assertion ids must be unique, ignoring case, and at most 256 characters). Fix the checklist, then propose again.` };
		const question = goalQuestion({ condition, source: input.source, assertions: rows, replaces: live, requestId, language: ports.language(), ...(reconfirm ? {} : { newTask: { closedObligations: closed } }) });
		const controller = new AbortController(), abort = () => controller.abort(), generation = ports.generation?.();
		if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
		pending = true;
		let result: unknown;
		ports.startWait(requestId);
		try { result = await ports.ask(requestId, question, ctx, controller.signal); }
		catch { result = null; }
		finally { pending = false; signal?.removeEventListener("abort", abort); ports.endWait(requestId, ports.taskId() === taskId); }
		// The answer counts only for the context it was asked in: the branch (a tree move can
		// land on the same task with another goal), the task, the ledger, and for a new task
		// the obligations it closes and the rows that keep their proof.
		const unchanged = !controller.signal.aborted && ports.generation?.() === generation && ports.taskId() === taskId && checklistDigest(ports.assertions()) === ledgerDigest && !held()
			&& (reconfirm || (!ports.inFlight() && sameList(ports.openObligations(), closed) && sameList(carry().carried, first.carried)));
		if (unchanged && selected(result, requestId, question.options[1])) return { status: "declined", message: "The human declined this goal; nothing changed. Do not propose it again unless the human asks." };
		if (!unchanged || !selected(result, requestId, question.options[0])) return { status: "cancelled", message: "The goal confirmation did not complete (cancelled, interrupted, or the task, ledger or open obligations changed while asking). No goal was set." };
		const goal = createGoalRecord({ goalId: requestId, taskId: newTaskId, condition, source: input.source, assertions: rows, now: ports.now() });
		if (reconfirm) {
			const saved = ports.store.commit(goal);
			if (!saved.ok) return { status: "refused", reason: saved.reason, message: saved.message };
			return { status: "activated", goal: saved.goal, replaced: live };
		}
		const begun = await ports.beginTask({ goal, assertions: rows, carried: first.carried, closedObligations: closed, oldTaskId: taskId, replaced: live }, ctx, controller.signal);
		if (!begun.ok) return { status: "refused", reason: begun.reason, message: begun.message };
		return { status: "activated", goal: begun.goal, replaced: live, newTask: { closedObligations: closed, carried: first.carried } };
	}
	return { propose, pending: () => pending };
}
export type GoalController = ReturnType<typeof createGoalController>;

// ── The loop: settle, continue, recognise its own turn ───────────────────────

export interface GoalLoopState { evaluation: GoalEvaluation; verdict: GoalVerdictInput; fingerprint: string; revisionObservable: boolean }
export interface GoalLoopPorts {
	store: GoalStore;
	taskId(): string;
	assertions(): readonly Assertion[];
	/** The recorded state the decision uses; computes the revision once. */
	evaluate(): GoalLoopState;
	/** A hold that must be lifted elsewhere first, or null. */
	block(): { reason: string; detail: string } | null;
	/** What the next follow-up must also tell the operator, e.g. the goal's one automatic retry (goal-retry.ts). */
	notes?(): readonly string[];
	/**
	 * Context compaction is pending or running, or its recovery turn is queued: Pi
	 * refuses a prompt sent during compaction, and a recovery turn already continues.
	 */
	compacting?(ctx: ExtensionContext): boolean;
	/** No operator turn is running. Pi's own idle state by default; a Durable Hub's turn runs in its host, outside Pi. */
	idle?(ctx: ExtensionContext): boolean;
	/** Defer a re-check until the current event is done; an unref'd setTimeout by default. */
	schedule?(fn: () => void, ms: number): unknown;
	/** How long a sent follow-up may take to start a run before the goal pauses; 30 s by default. */
	startCheckMs?: number;
	/** Start the follow-up turn: a user-role message, so the operator prompt applies (goal-pi.integration.test.ts). */
	send(message: string, ctx: ExtensionContext): void;
	notify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error"): void;
	/** Something the human typed reached input. */
	humanInput?(): void;
	now(): number;
}

/**
 * Runs last in agent_settled. At most one continuation is outstanding: Pi defers a
 * turn requested from agent_settled and its queue API cannot see it, so the loop
 * keeps its own flag and clears it only when its message reaches input.
 */
/** The loop numbers each follow-up on its first line, so input can tell the current one from a stale one. */
const FOLLOW_UP_TAG = new RegExp(`^${GOAL_CONTINUATION_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(follow-up (\\d+)\\)`);
const tagFollowUp = (message: string, seq: number): string => message.replace(GOAL_CONTINUATION_MARKER, `${GOAL_CONTINUATION_MARKER} (follow-up ${seq})`);

export function createGoalLoop(ports: GoalLoopPorts) {
	let outstanding = false, goalTurn = false;
	// settling: inside the Hub's agent_settled, whose goal step evaluates anyway.
	// ownAbort: the settling run was aborted by the Hub itself, for compaction.
	// carried: the goal's own turn ended in a wait (compaction); the turn that
	// continues it settles as that goal turn, so the no-progress count sees it.
	// runs: agent_start count; running: a run is active (agent_start until its settle ends).
	// pendingGoalId/pendingSeq: the outstanding follow-up belongs to this goal and send;
	// awaitingStart: that send reached input and its run has not shown it yet;
	// startedSeq: the last send whose own message started a run.
	// waitGeneration: only the latest wait for a recovery turn owns its re-check.
	let settling = false, ownAbort = false, recheckQueued = false, waitGeneration = 0, carried = false, runs = 0, running = false;
	let pendingGoalId: string | null = null, sendSeq = 0, pendingSeq = 0, awaitingStart = 0, startedSeq = 0;
	// Unref'd: a pending check never keeps a print-mode Pi process alive.
	const schedule = ports.schedule ?? ((fn: () => void, ms: number) => { const timer = setTimeout(fn, ms); (timer as { unref?: () => void }).unref?.(); return timer; });
	const startCheckMs = ports.startCheckMs ?? 30_000;
	const idle = (ctx: ExtensionContext): boolean => ports.idle ? ports.idle(ctx) : ctx.isIdle();
	/**
	 * Pi starts the follow-up asynchronously and reports a failure only to its own error
	 * log, so a follow-up that never starts its own run (it was dropped, or it failed after
	 * input) would leave the goal active with nothing running. Another run starting first
	 * (a queued peer turn) does not count. Once Pi is idle, the goal pauses.
	 */
	function watchStart(ctx: ExtensionContext, goalId: string, seq: number): void {
		const check = (): void => {
			const goal = ports.store.current();
			if (startedSeq >= seq || sendSeq !== seq || goal?.goalId !== goalId || goal.status !== "active" || (!outstanding && awaitingStart !== seq)) return;
			if (settling || !idle(ctx) || ports.compacting?.(ctx)) { schedule(check, startCheckMs); return; }
			outstanding = false; awaitingStart = 0; pendingGoalId = null;
			ports.store.commit(pausedGoal(goal, "blocked", "The follow-up turn did not start (Pi reported an error or dropped it). Fix the cause, then /af-goal resume.", ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, "Hub goal paused: its follow-up turn did not start.", "warning");
		};
		schedule(check, startCheckMs);
	}
	/** Evaluate again once the current event is done (outside agent_settled, whose own step evaluates). */
	function queueRecheck(ctx: ExtensionContext): void {
		if (settling || recheckQueued) return;
		recheckQueued = true;
		schedule(() => { recheckQueued = false; if (!settling) kick(ctx); }, 0);
	}
	/**
	 * A wait for compaction or its recovery turn ends with an event, but a recovery turn
	 * that fails before it starts sends none. If no run has started by then, look again.
	 * Each wait owns its own check: an earlier wait's timer must not consume a later one's.
	 */
	function recheckAfterWait(ctx: ExtensionContext): void {
		const since = runs, generation = ++waitGeneration;
		schedule(() => { if (generation === waitGeneration && runs === since && !settling) kick(ctx); }, startCheckMs);
	}
	function apply(decision: GoalSettleDecision, ctx: ExtensionContext): void {
		if (decision.kind === "commit") {
			// Pausing or ending a goal only removes authority and holds in memory; an
			// achievement is a result and counts only once it is journaled.
			const achieved = decision.goal.status === "achieved";
			const saved = ports.store.commit(decision.goal, { adoptOnFailure: !achieved });
			if (achieved && !saved.ok) {
				ports.store.commit(pausedGoal(decision.goal, "blocked", `The goal is met, but the achievement could not be journaled (${saved.message}). Fix the session journal, then /af-goal resume.`, ports.now()), { adoptOnFailure: true });
				ports.notify(ctx, `Hub goal paused: the achievement could not be journaled. ${saved.message}`, "error");
				return;
			}
			ports.notify(ctx, saved.ok ? decision.notice : `${decision.notice} ${saved.message}`, achieved ? "info" : "warning");
			return;
		}
		if (decision.kind !== "continue") return;
		const saved = ports.store.commit(decision.goal);
		if (!saved.ok) {
			// No journaled accounting, no continuation.
			ports.store.commit(pausedGoal(decision.goal, "blocked", "The goal's progress could not be journaled.", ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, `Hub goal paused: ${saved.message}`, "error");
			return;
		}
		outstanding = true; pendingGoalId = saved.goal.goalId; pendingSeq = ++sendSeq;
		try { ports.send(tagFollowUp(decision.message, pendingSeq), ctx); watchStart(ctx, saved.goal.goalId, pendingSeq); }
		catch (error) {
			outstanding = false; pendingGoalId = null;
			ports.store.commit(pausedGoal(saved.goal, "blocked", `The follow-up turn could not start (${error instanceof Error ? error.message : String(error)}).`, ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, "Hub goal paused: the follow-up turn could not start.", "error");
		}
	}
	function settle(ctx: ExtensionContext, aborted: boolean): void {
		const goal = ports.store.current();
		const wasGoalTurn = goalTurn || carried;
		goalTurn = false; carried = false;
		if (!isLiveGoal(goal)) return;
		const state = ports.evaluate();
		const decision = decideGoalSettle({ goal, taskId: ports.taskId(), assertions: ports.assertions(), evaluation: state.evaluation, verdict: state.verdict,
			fingerprint: state.fingerprint, aborted: aborted && !ownAbort, goalTurn: wasGoalTurn, outstanding, compacting: ports.compacting?.(ctx) === true,
			revisionObservable: state.revisionObservable, block: ports.block(), notes: ports.notes?.() ?? [], now: ports.now() });
		if (decision.kind === "wait") { carried = wasGoalTurn; if (!outstanding) recheckAfterWait(ctx); }
		apply(decision, ctx);
	}
	const kick = (ctx: ExtensionContext): void => { if (idle(ctx)) settle(ctx, false); };
	return {
		settle,
		/** A goal that became active while the Hub is idle is evaluated now. */
		kick,
		/** The human activated or resumed the goal: a follow-up that never arrived is not waited for. */
		activated(ctx: ExtensionContext): void { outstanding = false; pendingGoalId = null; kick(ctx); },
		/** Every run emits agent_start. */
		agentStart(): void { runs++; running = true; },
		/**
		 * A run shows its prompt as message_start right after agent_start. Only the run whose
		 * own message is the admitted follow-up is the goal's turn: a follow-up that failed
		 * after input never lends that status to the next run, such as a queued peer turn.
		 */
		messageStart(message: unknown): void {
			if (!awaitingStart) return;
			const value = message as { role?: unknown; content?: unknown } | null;
			if (value?.role !== "user") return;
			const content = value.content, text = typeof content === "string" ? content
				: Array.isArray(content) ? content.map(part => typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : "").join("") : "";
			if (Number(FOLLOW_UP_TAG.exec(text)?.[1] ?? 0) !== awaitingStart) return;
			startedSeq = awaitingStart; awaitingStart = 0; goalTurn = true;
		},
		/**
		 * A Durable Hub submitted a request with this text. The newest follow-up this loop sent is
		 * the goal's own turn once it is submitted: a Durable request has no later message_start, and
		 * other input admitted in between must not make the loop conclude that it never started.
		 */
		requestStarted(text: string): void {
			const seq = Number(FOLLOW_UP_TAG.exec(text)?.[1] ?? 0);
			if (seq === 0 || seq !== sendSeq || seq <= startedSeq) return;
			const goal = ports.store.current();
			if (goal?.status !== "active") return;
			startedSeq = seq; awaitingStart = 0; outstanding = false; pendingGoalId = null; goalTurn = true;
		},
		/** A run is active: agent_start happened and its settlement has not ended. */
		runActive: (): boolean => running,
		/**
		 * A settlement step before the goal's own threw, so the goal step never ran. The goal
		 * would stay active with nothing running: pause it and name the failure.
		 */
		settleFailed(ctx: ExtensionContext, error: unknown): void {
			goalTurn = false; carried = false;
			const goal = ports.store.current();
			if (!isLiveGoal(goal) || goal.status !== "active") return;
			const reason = error instanceof Error ? error.message : String(error);
			ports.store.commit(pausedGoal(goal, "blocked", `Turn settlement failed (${reason}). Look at the Hub's error, then /af-goal resume.`, ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, "Hub goal paused: the turn's settlement failed.", "error");
		},
		/**
		 * The turn ended without a known outcome (a Durable request whose host is gone and left no
		 * receipt), or it never started. Nothing is repeated: the goal pauses until the human has looked.
		 */
		turnUnknown(ctx: ExtensionContext, detail: string, notice = "Hub goal paused: the last turn's effect is unknown."): void {
			goalTurn = false; carried = false; outstanding = false; pendingGoalId = null; awaitingStart = 0;
			const goal = ports.store.current();
			if (!isLiveGoal(goal) || goal.status !== "active") return;
			ports.store.commit(pausedGoal(goal, "blocked", detail, ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, notice, "warning");
		},
		/** The Hub's agent_settled starts; `ownInterrupt` is the Hub's own compaction abort. */
		beginSettle(ownInterrupt: boolean): void { settling = true; ownAbort = ownInterrupt; },
		endSettle(): void { settling = false; ownAbort = false; running = false; },
		/**
		 * A compaction finished or failed. Pi refuses a prompt submitted during compaction
		 * before any input handler runs, so a continuation sent then never reaches onInput.
		 * A compaction outside agent_settled has no settle after it, so the goal is
		 * evaluated once the event is done, unless Pi retries the prompt itself.
		 */
		/**
		 * A compaction failed for a real error (not cancelled, not retried by Pi). The
		 * context is still full, so an active goal pauses instead of sending again.
		 */
		compactionFailed(ctx: ExtensionContext, error: string): void {
			outstanding = false; pendingGoalId = null;
			const goal = ports.store.current();
			if (!isLiveGoal(goal) || goal.status !== "active") return;
			ports.store.commit(pausedGoal(goal, "blocked", `Context compaction failed (${clean(error, 300)}); run /compact or switch to a larger-context model, then /af-goal resume.`, ports.now()), { adoptOnFailure: true });
			ports.notify(ctx, "Hub goal paused: context compaction failed.", "warning");
		},
		/** A session (re)start or a tree move: a follow-up sent before it is not this session's or branch's. */
		reset(): void { outstanding = false; pendingGoalId = null; awaitingStart = 0; goalTurn = false; carried = false; waitGeneration++; },
		compacted(ctx?: ExtensionContext, willRetry = false): void {
			outstanding = false; pendingGoalId = null;
			if (ctx && !willRetry) queueRecheck(ctx);
		},
		/**
		 * Called from the Hub input handler with the action it chose. Returns the action
		 * to use: a continuation whose goal is no longer active is dropped here.
		 */
		onInput(text: string, source: string, action: "continue" | "handled", ctx?: ExtensionContext): "continue" | "handled" {
			if (source === "extension" && text.startsWith(GOAL_CONTINUATION_MARKER)) {
				// Only the outstanding follow-up, of the goal that is active now, is admitted. A
				// deferred one from a goal that was replaced, or paused and resumed, is dropped;
				// an older one never clears the wait for the newer.
				const seq = Number(FOLLOW_UP_TAG.exec(text)?.[1] ?? 0);
				if (seq === 0 || seq !== pendingSeq || pendingGoalId === null) return "handled";
				const current = ports.store.current();
				const mine = current?.goalId === pendingGoalId && current.status === "active";
				outstanding = false; pendingGoalId = null;
				if (action === "handled") return action;
				if (!mine) { if (ctx && current?.status === "active") queueRecheck(ctx); return "handled"; }
				awaitingStart = pendingSeq;
				return "continue";
			}
			if (source !== "extension") {
				// The human spoke: what follows is not the goal's own turn, the no-progress
				// count starts over, and a continuation that never arrived is not waited for.
				if (action === "continue") { goalTurn = false; awaitingStart = 0; }
				outstanding = false; carried = false; pendingGoalId = null;
				const goal = ports.store.current();
				if (isLiveGoal(goal) && goal.unchangedTurns > 0) ports.store.commit({ ...goal, unchangedTurns: 0, updatedAt: ports.now() }, { adoptOnFailure: goal.status === "paused" });
				ports.humanInput?.();
			}
			return action;
		},
		outstanding: () => outstanding,
		/** The active goal's follow-up was sent or admitted and its own run has not started. */
		followUpPending: (): boolean => (outstanding || awaitingStart > 0) && ports.store.current()?.status === "active",
	};
}
export type GoalLoop = ReturnType<typeof createGoalLoop>;
