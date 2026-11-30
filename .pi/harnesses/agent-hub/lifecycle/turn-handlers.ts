import type { ExtensionContext } from "@mariozechner/pi-coding-agent";

import { confirmationOutcome } from "../capability-confirmation.ts";

export interface TurnLifecyclePorts {
	setTurnState(state: "working" | "idle"): void;
	startMonitorTurn(): void;
	finishMonitorTurn(): void;
	startAskUser(id: string): void;
	endAskUser(id: string, endedAt: number): number;
	getExternalBlockerMarker(): string;
	acknowledgeExternalBlocker(): void;
	addAskUserWait(waitMs: number): void;
	applyWorkMode(): void;
	closeTurnActiveTime(now: number): void;
	openTaskClock(now: number): void;
	startHistoryTurn(now: number): void;
	resetTurnBudgetState(): void;
	updateModeStatus(): void;
	buildPrompt(): { systemPrompt: string };
	endHistoryTurn(now: number): void;
	unaddressedPeerWarning(): string | null;
	settlePeerTurn(ctx: ExtensionContext): Promise<void>;
	settlePressure(ctx: ExtensionContext): Promise<void>;
	dispatchQueuedPeerTurn(): void;
	/** Settlement starts: the goal waits for its own step at the end. */
	beginGoalTurn?(): void;
	/** A step before the goal's own threw: the goal must not stay active with nothing running. */
	goalSettleFailed?(ctx: ExtensionContext, error: unknown): void;
	/** Last settlement step: the Hub goal may start one follow-up turn. */
	settleGoal?(ctx: ExtensionContext, aborted: boolean): void | Promise<void>;
	/** The run is over, whatever failed: forget what started it. */
	endGoalTurn?(): void;
}

export interface TurnLifecycleHandlers {
	beforeAgentPresence(): void;
	toolStart(event: any): void;
	toolEnd(event: any): void;
	beforeAgentStart(): { systemPrompt: string };
	/**
	 * Turn start for a run Pi began without `before_agent_start` (Pi 1.1.0 custom-message runs,
	 * see run-prompt.ts). Same clock, history, budget and status reset as `beforeAgentStart`, but
	 * no work-mode refresh: Pi declared this run's tool loadout from a snapshot taken before
	 * `agent_start`, so changing it now would leave the first request's declarations out of step
	 * with its executable tools. No accepted input changed the capabilities since the last refresh.
	 */
	beforeUnannouncedRun(): { systemPrompt: string };
	agentEnd(ctx: ExtensionContext): Promise<void>;
	agentSettled(ctx: ExtensionContext, aborted?: boolean): Promise<void>;
	/** The Hub's agent_settled is still running. Pi already counts the session as idle by then. */
	settling(): boolean;
}

export function createTurnLifecycleHandlers(ports: TurnLifecyclePorts): TurnLifecycleHandlers {
	const pendingQuestions = new Map<string, string>();
	let settlements = 0;
	const resetTurn = (applyWorkMode: boolean) => {
		if (applyWorkMode) ports.applyWorkMode();
		const startedAt = Date.now();
		ports.closeTurnActiveTime(startedAt);
		ports.openTaskClock(startedAt);
		ports.startHistoryTurn(startedAt);
		ports.resetTurnBudgetState();
		ports.updateModeStatus();
	};
	return {
		beforeAgentPresence() { ports.setTurnState("working"); ports.finishMonitorTurn(); ports.startMonitorTurn(); },
		toolStart(event) {
			if (event.toolName !== "ask_user") return;
			ports.startAskUser(event.toolCallId);
			const marker = ports.getExternalBlockerMarker();
			if (marker && typeof event.args?.context === "string" && event.args.context.includes(marker)) pendingQuestions.set(event.toolCallId, marker);
		},
		toolEnd(event) {
			if (event.toolName !== "ask_user") return;
			const marker = pendingQuestions.get(event.toolCallId);
			pendingQuestions.delete(event.toolCallId);
			if (marker && marker === ports.getExternalBlockerMarker() && !event.isError && confirmationOutcome(event.result) === "promoted") ports.acknowledgeExternalBlocker();
			const endedAt = Date.now();
			ports.addAskUserWait(ports.endAskUser(event.toolCallId, endedAt));
		},
		beforeAgentStart() { resetTurn(true); return ports.buildPrompt(); },
		beforeUnannouncedRun() { resetTurn(false); return ports.buildPrompt(); },
		async agentEnd(ctx) {
			const endedAt = Date.now();
			ports.closeTurnActiveTime(endedAt);
			ports.endHistoryTurn(endedAt);
			const warning = ports.unaddressedPeerWarning();
			if (warning) ctx.ui.notify(warning, "warning");
		},
		async agentSettled(ctx, aborted = false) {
			settlements++;
			try {
				ports.finishMonitorTurn();
				ports.beginGoalTurn?.();
				try {
					try {
						await ports.settlePeerTurn(ctx);
						try {
							await ports.settlePressure(ctx);
						} finally {
							ports.dispatchQueuedPeerTurn();
						}
					} catch (error) {
						ports.goalSettleFailed?.(ctx, error);
						throw error;
					}
					// After every other step, so a goal turn never jumps ahead of recovery or peer work.
					await ports.settleGoal?.(ctx, aborted);
				} finally {
					ports.endGoalTurn?.();
				}
			} finally {
				settlements--;
			}
		},
		settling: () => settlements > 0,
	};
}

/** Custom coms messages skip before_agent_start, but every run emits agent_start. */
export function registerTurnPresence(
 events: {on(event: any, handler: (...args: any[]) => unknown): unknown},
 handlers: Pick<TurnLifecycleHandlers, "beforeAgentPresence">,
): void {
 events.on("agent_start", () => handlers.beforeAgentPresence());
}

/** Register after recovery handlers so queued peer work starts only after settlement work completes. */
export function registerTurnSettlement(
 events: {on(event: any, handler: (...args: any[]) => unknown): unknown},
 handlers: Pick<TurnLifecycleHandlers, "agentSettled">,
): void {
 events.on("agent_settled", (event: { aborted?: boolean } | undefined, ctx: ExtensionContext) => handlers.agentSettled(ctx, event?.aborted === true));
}
