import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { closeTaskClock, resetTaskClock, resolveTurnBudget, taskClockElapsedMs } from "../run-budget.js";
import { buildHubAuditIdentity } from "../hub-state-audit.js";
import type { ExecutionHistoryStore } from "../ui/history-store.ts";

export interface TurnReport {
	startedAt: number;
	dispatches: { agent: string; status: string; elapsed: number; billed: number; out: number }[];
	research: number;
	recycles: number;
	driftStops: number;
	refusals: number;
}

export interface SessionTotals {
	turns: number;
	dispatches: number;
	research: number;
	recycles: number;
	driftStops: number;
	refusals: number;
	billed: number;
	out: number;
}

export interface BudgetStatePorts {
	getBudgetOverrides(): Record<string, number | null | undefined>;
	getTurnDispatchCount(): number;
	setTurnDispatchCount(value: number): void;
	getTurnResearchCount(): number;
	setTurnResearchCount(value: number): void;
	resetNoProgress(persistTaskIdentity?: boolean): void;
	resetUnknownToolCounter(): void;
	getTaskDispatchCount(): number;
	setTaskDispatchCount(value: number): void;
	getTaskResearchCount(): number;
	setTaskResearchCount(value: number): void;
	getTaskLabel(): string | null;
	setTaskLabel(value: string | null): void;
	getTaskClock(): ReturnType<typeof import("../run-budget.js").createTaskClock>;
	setTaskClock(value: ReturnType<typeof import("../run-budget.js").createTaskClock>): void;
	getTaskReviewRounds(): number;
	setTaskReviewRounds(value: number): void;
	clearTurnDispatchFingerprints(): void;
	clearTaskCapabilities(): void;
	clearExternalBlockers(): void;
	resolveIncomingCapabilities(acceptedUserInput?: string): void;
	applyWorkModeTools(): void;
	getTurnReport(): TurnReport;
	getAuditContext(): { cwd?: string; sessionId?: string; project?: string };
	appendEntry(type: string, data: unknown): void;
	executionHistory: ExecutionHistoryStore;
}

export interface BudgetContext {
	/** Session recycling, delegation and the watchdog's silence threshold; no quotas. */
	currentBudget(): ReturnType<typeof resolveTurnBudget>;
	taskCounters(): { dispatches: number; research: number };
	taskActiveElapsedMs(now?: number): number;
	closeTurnActiveTime(now?: number): void;
	resetTaskWindow(label?: string | null, now?: number, persistTaskIdentity?: boolean, acceptedUserInput?: string): void;
	hubAuditIdentity(ctx?: ExtensionContext): ReturnType<typeof buildHubAuditIdentity>;
	hubLocationSuffix(ctx?: ExtensionContext): string;
}

export function freshTurnReport(now = Date.now()): TurnReport {
	return { startedAt: now, dispatches: [], research: 0, recycles: 0, driftStops: 0, refusals: 0 };
}

export function createSessionTotals(): SessionTotals {
	return { turns: 0, dispatches: 0, research: 0, recycles: 0, driftStops: 0, refusals: 0, billed: 0, out: 0 };
}

export function createBudgetContext(state: BudgetStatePorts): BudgetContext {
	const currentBudget = () => resolveTurnBudget(state.getBudgetOverrides());
	const taskCounters = () => ({ dispatches: state.getTaskDispatchCount(), research: state.getTaskResearchCount() });
	const taskActiveElapsedMs = (now = Date.now()) => taskClockElapsedMs(state.getTaskClock(), now, state.executionHistory.openAskUserWaitMs(now));
	const hubAuditIdentity = (ctx?: ExtensionContext) => {
		const audit = state.getAuditContext();
		return buildHubAuditIdentity({
			cwd: ctx?.cwd ?? audit.cwd ?? process.cwd(), pid: process.pid,
			sessionId: audit.sessionId, project: audit.project,
			workspaceId: process.env.HERDR_WORKSPACE_ID, paneId: process.env.HERDR_PANE_ID,
		});
	};

	return {
		currentBudget, taskCounters, taskActiveElapsedMs,
		closeTurnActiveTime(now = Date.now()) { state.setTaskClock(closeTaskClock(state.getTaskClock(), now)); },
		resetTaskWindow(label = null, now = Date.now(), persistTaskIdentity = true, acceptedUserInput = "") {
			state.setTaskDispatchCount(0);
			state.setTaskResearchCount(0);
			state.setTaskClock(resetTaskClock(state.getTaskClock(), now));
			state.setTaskReviewRounds(0);
			state.resetNoProgress(persistTaskIdentity);
			state.resetUnknownToolCounter();
			state.setTaskLabel(label);
			state.clearTaskCapabilities();
			state.clearExternalBlockers();
			state.clearTurnDispatchFingerprints();
			// Authorized task changes may rebind the current user request after old
			// packs/confirmations were cleared. Startup/resume supplies no input.
			state.resolveIncomingCapabilities(acceptedUserInput);
			state.applyWorkModeTools();
		},
		hubAuditIdentity,
		hubLocationSuffix(ctx) {
			const where = hubAuditIdentity(ctx);
			return `\nRepository: ${where.cwd ?? "unknown"}${where.herdr_pane_id ? ` · pane ${where.herdr_pane_id}` : ""}`;
		},
	};
}
