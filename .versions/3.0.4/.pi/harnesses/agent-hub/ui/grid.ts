import { withHubSyncTiming } from '../sync-timing.ts';
import { truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import { selectWidgetRows, summariseWidget, system1Visible, type FleetRow, type ProactiveSessionView } from "../../lib/fleet-read-model.ts";
import { renderFleetStrip } from "../../lib/fleet-strip-view.ts";
import { renderGoalChecklist, type GoalViewModel } from "../../lib/goal-view.ts";
import { ACTIVITY_FRAME_MS, activityFrame, operatorAnimates, renderOperatorLine, type OperatorView } from "../../lib/operator-view.ts";
export interface GridWidgetContext {
	mode?: string;
	ui: { setWidget(name: string, widget: unknown, options?: unknown): void };
}
export interface GridUIContext {
	getWidgetContext(): GridWidgetContext | null | undefined;
	getRows(now: number): FleetRow[];
	/** Optional atomic common projection; existing getRows-only consumers remain supported. */
	getSnapshot?(now: number): { rows: FleetRow[]; proactive?: ProactiveSessionView };
	/** The Hub goal view, evaluated by the host; painting never computes it. */
	getGoal?(now: number): GoalViewModel | null;
	/** The operator's own turn, when one is in flight or awaits the human; painting never computes it. */
	getOperator?(now: number): OperatorView | null;
	now?(): number;
	setTimeout?(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
	clearTimeout?(timer: ReturnType<typeof setTimeout>): void;
}

/**
 * Two read-only widgets. Above the editor: the Hub goal checklist while a goal is held.
 * Below it: the operator's own line with its activity mark, then the Fleet strip of working agents. It never takes keyboard input: no editor
 * wrapper, no selection, no toggle. The Fleet dashboard (Alt+A) is the interactive
 * surface. The goal does not move as agents come and go.
 */
export function createGridUI(deps: GridUIContext) {
	const clock = deps.now ?? Date.now;
	const schedule = deps.setTimeout ?? ((fn:()=>void,ms:number)=>setTimeout(fn,ms));
	const cancel = deps.clearTimeout ?? clearTimeout;
	let owner: GridWidgetContext | null = null, widgetInstalled = false;
	let tui: any, timer: ReturnType<typeof setTimeout> | undefined, disposed = false, lastDisplayKey = "", lastRows: FleetRow[] = [], lastProactive: ProactiveSessionView | undefined, lastGoal: GoalViewModel | null = null, lastOperator: OperatorView | null = null, epoch = 0;

	const GOAL_WIDGET = "agent-goal";
	// Without a goal the panel below may use a third of the terminal; with one, the goal above and the
	// panel below get a quarter each, so the transcript keeps at least half.
	const maxRows = () => Number.isFinite(tui?.terminal?.rows) ? Math.max(0, Math.floor(tui.terminal.rows / (lastGoal ? 4 : 3))) : 0;
	const goalRows = () => Number.isFinite(tui?.terminal?.rows) ? Math.max(1, Math.floor(tui.terminal.rows / 4)) : 0;
	function snapshot(now: number) {
		const source = deps.getSnapshot ? deps.getSnapshot(now) : { rows: deps.getRows(now), proactive: undefined };
		const review = source.proactive;
		lastProactive = review && (review.evaluating > 0 || now < review.retainUntil) ? review : undefined;
		lastRows = selectWidgetRows(source.rows, now);
		lastGoal = deps.getGoal?.(now) ?? null;
		lastOperator = deps.getOperator?.(now) ?? null;
		return lastRows;
	}
	const agentsRunning = (rows: readonly FleetRow[]) => rows.some(row => row.status === "running" && !row.structuralOnly);
	/** The activity mark turns only while the operator or an agent actually runs. */
	const animating = (rows: readonly FleetRow[]) => !!deps.getOperator && operatorAnimates(lastOperator, agentsRunning(rows));
	function needsTimer(rows: readonly FleetRow[], now: number): boolean {
		return !!lastProactive || !!lastOperator || rows.some(row => row.status === "running" || ((row.status === "done" || row.status === "error") && row.endedAt != null && now < row.endedAt + 10_000) || system1Visible(row, now));
	}
	/** Agents tick every 500 ms; a goal alone only ages its minute counter. */
	const GOAL_TICK_MS = 30_000;
	let timerFast = false, timerSpin = false;
	function arm() {
		if (disposed || (timer && timerFast && timerSpin)) return;
		const now = clock(), rows = snapshot(now);
		const fast = needsTimer(rows, now), spin = fast && animating(rows);
		// The mark's frame rate replaces the agents' tick only while something runs.
		if (timer && timerFast && !spin) return;
		if (timer && timerFast && spin) { cancel(timer); timer = undefined; }
		// A slow goal tick gives way as soon as agents need the 500 ms tick.
		if (timer) { if (!fast) return; cancel(timer); timer = undefined; }
		if (!fast && !lastGoal) return;
		const armedEpoch = epoch;
		timerFast = fast; timerSpin = spin;
		timer = schedule(() => { timer = undefined; if (disposed || armedEpoch !== epoch) return; const before = lastDisplayKey; refresh(false); if (before !== lastDisplayKey) tui?.requestRender?.(); arm(); }, spin ? ACTIVITY_FRAME_MS : fast ? 500 : GOAL_TICK_MS);
	}
	function displayKey(rows: readonly FleetRow[], now: number): string {
		return JSON.stringify([lastOperator ?? null, animating(rows) ? activityFrame(now) : null, lastGoal ? [lastGoal.status, lastGoal.pauseReason ?? null, lastGoal.done, lastGoal.total, lastGoal.continuations, Math.floor(lastGoal.elapsedMs / 60_000), lastGoal.rows.map(row => [row.key, row.status, row.label])] : null, Math.floor(now / 1000), rows.map(row => [row.key, row.runToken, row.status, Math.floor(row.elapsed / 1000), row.lastWork, row.system1 && row.system1.runToken === row.runToken ? [row.system1.checkId, row.system1.phase, row.system1.label, row.system1.elapsedMs, row.system1.retainUntil, row.system1.llmRelation] : null, lastProactive && row.proactive && row.proactive.runToken === row.runToken ? [row.proactive.turns, row.proactive.reviewed, row.proactive.partial, row.proactive.currentViolations, row.proactive.currentSuspicions, row.proactive.stale, row.proactive.resolved] : null]), lastProactive && [lastProactive.turns, lastProactive.reviewed, lastProactive.partial, lastProactive.evaluating, lastProactive.currentViolations, lastProactive.currentSuspicions, lastProactive.stale, lastProactive.resolved, lastProactive.retainUntil], maxRows(), tui?.terminal?.columns ?? null]);
	}
	function refresh(request = true) {
		if (disposed) return;
		withHubSyncTiming('ui.refresh', () => {
			install();
			const now = clock(), rows = snapshot(now), next = displayKey(rows, now), changed = next !== lastDisplayKey;
			lastDisplayKey = next;
			if (request && changed) tui?.requestRender?.();
			arm();
		});
	}
	function install() {
		const ctx = deps.getWidgetContext() ?? null;
		if (!ctx || disposed) return;
		if (owner !== ctx) { disposeOwned(); owner = ctx; widgetInstalled = false; }
		if (widgetInstalled) return;
		widgetInstalled = true;
		ctx.ui.setWidget("agent-running", (widgetTui: any, theme: any) => {
			tui = widgetTui;
			refresh(false);
			return { invalidate() { lastDisplayKey = ""; refresh(); }, render(width: number): string[] { return withHubSyncTiming('ui.render', () => {
				const metrics = { visibleWidth, truncateToWidth }, total = maxRows();
				// The operator line sits directly above its agents and takes one row of the strip's share.
				const operator = total && deps.getOperator ? renderOperatorLine(lastOperator, agentsRunning(lastRows), clock(), width, theme, metrics) : null;
				const strip = (rows: number) => operator == null
					? renderFleetStrip({ rows: lastRows, summary: summariseWidget(lastRows), proactive: lastProactive, maxRows: rows }, width, theme, metrics)
					: rows > 0 ? [operator, ...renderFleetStrip({ rows: lastRows, summary: summariseWidget(lastRows), proactive: lastProactive, maxRows: rows - 1, rooted: true }, width, theme, metrics)] : [];
				return strip(total);
			}); } };
		}, { placement: "belowEditor" });
		// The goal has its own place above the editor: what is to be reached stays in view while the
		// panel below shows who is working on it. It never takes keys either.
		ctx.ui.setWidget(GOAL_WIDGET, (widgetTui: any, theme: any) => {
			tui ??= widgetTui;
			return { invalidate() { lastDisplayKey = ""; refresh(); }, render(width: number): string[] { return withHubSyncTiming('ui.render', () =>
				lastGoal ? renderGoalChecklist(lastGoal, width, goalRows(), theme, { visibleWidth, truncateToWidth }) : []); } };
		});
	}
	function disposeOwned() {
		epoch++;
		if (!owner) return;
		if (timer) { cancel(timer); timer = undefined; }
		timerFast = false; timerSpin = false;
		try { owner.ui.setWidget("agent-running", undefined); } catch {}
		try { owner.ui.setWidget(GOAL_WIDGET, undefined); } catch {}
		widgetInstalled = false; tui = undefined;
		lastRows = []; lastProactive = undefined; lastGoal = null; lastOperator = null; lastDisplayKey = "";
	}
	function reset() { disposeOwned(); owner = null; disposed = false; install(); }
	function dispose() { disposed = true; disposeOwned(); owner = null; }
	return { updateWidget: refresh, reset, dispose };
}
