import { truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import { selectWidgetRows, summariseWidget, system1Visible, type FleetRow, type ProactiveSessionView } from "../../lib/fleet-read-model.ts";
import { renderFleetStrip } from "../../lib/fleet-strip-view.ts";
export interface GridWidgetContext {
	mode?: string;
	ui: { setWidget(name: string, widget: unknown, options?: unknown): void };
}
export interface GridUIContext {
	getWidgetContext(): GridWidgetContext | null | undefined;
	getRows(now: number): FleetRow[];
	/** Optional atomic common projection; existing getRows-only consumers remain supported. */
	getSnapshot?(now: number): { rows: FleetRow[]; proactive?: ProactiveSessionView };
	now?(): number;
	setTimeout?(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
	clearTimeout?(timer: ReturnType<typeof setTimeout>): void;
}

/**
 * Read-only below-editor Fleet strip. It lists the working agents whenever any are
 * active and never takes keyboard input: no editor wrapper, no selection, no toggle.
 * The Fleet dashboard (Alt+A) is the interactive surface.
 */
export function createGridUI(deps: GridUIContext) {
	const clock = deps.now ?? Date.now;
	const schedule = deps.setTimeout ?? ((fn:()=>void,ms:number)=>setTimeout(fn,ms));
	const cancel = deps.clearTimeout ?? clearTimeout;
	let owner: GridWidgetContext | null = null, widgetInstalled = false;
	let tui: any, timer: ReturnType<typeof setTimeout> | undefined, disposed = false, lastDisplayKey = "", lastRows: FleetRow[] = [], lastProactive: ProactiveSessionView | undefined, epoch = 0;

	const maxRows = () => Number.isFinite(tui?.terminal?.rows) ? Math.max(0, Math.floor(tui.terminal.rows / 3)) : 0;
	function snapshot(now: number) {
		const source = deps.getSnapshot ? deps.getSnapshot(now) : { rows: deps.getRows(now), proactive: undefined };
		const review = source.proactive;
		lastProactive = review && (review.evaluating > 0 || now < review.retainUntil) ? review : undefined;
		lastRows = selectWidgetRows(source.rows, now);
		return lastRows;
	}
	function needsTimer(rows: readonly FleetRow[], now: number): boolean {
		return !!lastProactive || rows.some(row => row.status === "running" || ((row.status === "done" || row.status === "error") && row.endedAt != null && now < row.endedAt + 10_000) || system1Visible(row, now));
	}
	function arm() {
		if (timer || disposed) return;
		const now = clock(), rows = snapshot(now);
		if (!needsTimer(rows, now)) return;
		const armedEpoch = epoch;
		timer = schedule(() => { timer = undefined; if (disposed || armedEpoch !== epoch) return; const before = lastDisplayKey; refresh(false); if (before !== lastDisplayKey) tui?.requestRender?.(); arm(); }, 500);
	}
	function displayKey(rows: readonly FleetRow[], now: number): string {
		return JSON.stringify([Math.floor(now / 1000), rows.map(row => [row.key, row.runToken, row.status, Math.floor(row.elapsed / 1000), row.lastWork, row.system1 && row.system1.runToken === row.runToken ? [row.system1.checkId, row.system1.phase, row.system1.label, row.system1.elapsedMs, row.system1.retainUntil, row.system1.llmRelation] : null, lastProactive && row.proactive && row.proactive.runToken === row.runToken ? [row.proactive.turns, row.proactive.reviewed, row.proactive.partial, row.proactive.currentViolations, row.proactive.currentSuspicions, row.proactive.stale, row.proactive.resolved] : null]), lastProactive && [lastProactive.turns, lastProactive.reviewed, lastProactive.partial, lastProactive.evaluating, lastProactive.currentViolations, lastProactive.currentSuspicions, lastProactive.stale, lastProactive.resolved, lastProactive.retainUntil], maxRows(), tui?.terminal?.columns ?? null]);
	}
	function refresh(request = true) {
		if (disposed) return;
		install();
		const now = clock(), rows = snapshot(now), next = displayKey(rows, now), changed = next !== lastDisplayKey;
		lastDisplayKey = next;
		if (request && changed) tui?.requestRender?.();
		arm();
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
			return { invalidate() { lastDisplayKey = ""; refresh(); }, render(width: number): string[] {
				return renderFleetStrip({ rows: lastRows, summary: summariseWidget(lastRows), proactive: lastProactive, maxRows: maxRows() }, width, theme, { visibleWidth, truncateToWidth });
			} };
		}, { placement: "belowEditor" });
	}
	function disposeOwned() {
		epoch++;
		if (!owner) return;
		if (timer) { cancel(timer); timer = undefined; }
		try { owner.ui.setWidget("agent-running", undefined); } catch {}
		widgetInstalled = false; tui = undefined;
		lastRows = []; lastProactive = undefined; lastDisplayKey = "";
	}
	function reset() { disposeOwned(); owner = null; disposed = false; install(); }
	function dispose() { disposed = true; disposeOwned(); owner = null; }
	return { updateWidget: refresh, reset, dispose };
}
