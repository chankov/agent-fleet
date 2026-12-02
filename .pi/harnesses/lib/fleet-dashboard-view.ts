import type { FleetRow, ProactiveSessionView, TaskTriageSessionView } from "./fleet-read-model.ts";
import { proactiveHistoryLines } from "./fleet-detail-view.ts";
import { moveSelection, type Selection } from "./fleet-selection.ts";
import { confirmFleetAction, type FleetConfirmation } from "./fleet-dashboard-ops.ts";
import { safeTerminalText, treePrefix, type TextMetrics } from "./fleet-strip-view.ts";
import { fleetMark, treeBranch } from "./fleet-marks.ts";
import { operatorLineShown, renderOperatorLine, type OperatorView } from "./operator-view.ts";

export interface ThemeLike { fg(color: string, text: string): string; bold(text: string): string; bg?(color: string, text: string): string; }
export const FLEET_CHROME_ROWS = 4;
export interface FleetViewModel {
	rows: readonly FleetRow[];
	selection: Selection;
	summary: { running: number; done: number; failed: number; totalTokens: number; intervals: Array<[number, number]>; wallMs: number };
	filterQuery?: string;
	showFinished: boolean;
	scrollOffset?: number;
	confirmation?: string;
	comsLines?: readonly string[];
	proactive?: ProactiveSessionView;
	taskTriage?: TaskTriageSessionView;
	/** "◎ goal N/M" while a Hub goal is held (lib/goal-view.ts goalHeaderBadge). */
	goalBadge?: string;
	/** The operator's own turn (lib/operator-view.ts). When given, its line leads the list and the agents hang from it. Omitted: no operator line. */
	operator?: OperatorView | null;
	now?: number;
}

/** Session history, including Hub turns with no dispatched worker rows. No strip expiry filter. */
export function renderProactiveHistory(session: ProactiveSessionView, width: number): string[] {
	const w = Math.max(1, width);
	return session.owners.flatMap(owner => [fit(` ${safeTerminalText(owner.owner)} · ${safeTerminalText(owner.attempt)}`, w, { truncateToWidth: (s, n) => Array.from(s).slice(0, n).join(""), visibleWidth: s => Array.from(s).length }), ...proactiveHistoryLines(owner, w)]);
}

const fit = (text: string, width: number, metrics: TextMetrics) => metrics.truncateToWidth(text, Math.max(0, width));
const padCells = (text: string, width: number, metrics: TextMetrics) => text + " ".repeat(Math.max(0, width - metrics.visibleWidth(text)));
const duration = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}`;
const tokens = (n: number | null) => n == null ? "—" : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
const context = (pct: number | null) => pct == null ? "[automatic]  —" : `[${"#".repeat(Math.max(0, Math.min(10, Math.round(pct / 10))))}${"·".repeat(Math.max(0, 10 - Math.round(pct / 10)))}] ${Math.round(pct)}%`;

/**
 * Task-triage session metadata as rows for the Fleet config Runtime tab (/af-config runtime,
 * `c` from the dashboard). Session metadata, not a worker or an acceptance badge; it never
 * reads provider/disk state. Labels and details are plain text: the config view scrubs them.
 */
export function taskTriageRuntimeRows(view: TaskTriageSessionView | undefined): Array<{ label: string; detail: string; origin: string }> {
 if (!view) return [];
 const { assessment, process } = view;
 const counts = [...new Set(process.additions.map(a => a.reason))].map(reason => {
  const matching = process.additions.filter(a => a.reason === reason);
  return `${reason}: ${matching.filter(a => a.status === "active").length} active / ${matching.filter(a => a.status === "waived").length} waived`;
 });
 const origin = "task triage · experimental";
 return [
  { label: "Task triage", detail: `${assessment.status} · ${assessment.binding} · not acceptance`, origin },
  { label: "Triage blockers", detail: `${process.blockers.join(", ") || "none recorded"} · /af-audit for metadata`, origin },
  { label: "Triage declared", detail: `${process.declaration.risk}/${process.declaration.scope} · stage ${process.currentStage}`, origin },
  { label: "Triage obligations", detail: process.obligations ? Object.entries(process.obligations).map(([k, v]) => `${k} ${v}`).join(" · ") : "unknown", origin },
  { label: "Triage probabilities", detail: assessment.probabilities ? Object.entries(assessment.probabilities).map(([k, p]) => `${k}=${p}`).join(" · ") : "unknown", origin },
  { label: "Triage additions", detail: `${counts.join(" · ") || "none recorded"} · ${!process.additions.length ? "no addition evidence" : process.additions.some(a => a.binding !== "current") ? "stale/unbound source evidence" : "current source evidence"}`, origin },
  { label: "Triage process", detail: `${process.completion} · Task acceptance: ${view.taskAcceptance}`, origin },
 ];
}

/** One header field instead of a metadata block, so task triage never pushes worker rows down. */
export function taskTriageHeaderBadge(view: TaskTriageSessionView): string {
 const blockers = view.process.blockers.length;
 return `triage ${safeTerminalText(view.process.currentStage)}${blockers ? ` · ${blockers} blocker${blockers === 1 ? "" : "s"}` : ""}`;
}

/** Render a constant-height, width-bounded fleet list without pi runtime dependencies. */
export function renderFleetDashboard(vm: FleetViewModel, width: number, bodyHeight: number, theme: ThemeLike, metrics: TextMetrics): string[] {
	const w = Math.max(1, width), body = Math.max(0, bodyHeight);
	const review = vm.proactive;
	const reviewBadge = review ? ` · Review ${review.evaluating ? "evaluating" : review.partial ? "partial" : "history"} ${review.currentViolations} deterministic/${review.currentSuspicions} suspicions` : "";
	const triageBadge = vm.taskTriage ? ` · ${taskTriageHeaderBadge(vm.taskTriage)}` : "";
	const goalBadge = vm.goalBadge ? ` · ${safeTerminalText(vm.goalBadge)}` : "";
	const summary = `${vm.summary.running} running · ${vm.summary.done} done${vm.summary.failed ? ` · ${vm.summary.failed} failed` : ""} · ${duration(vm.summary.wallMs)} · ${tokens(vm.summary.totalTokens)} tok${reviewBadge}${triageBadge}${goalBadge}`;
	const title = ` Fleet ${vm.filterQuery ? `· filter: ${safeTerminalText(vm.filterQuery)}` : ""}`;
	const header = fit(title, Math.max(1, w - metrics.visibleWidth(summary) - 1), metrics);
	const lines: string[] = [fit(theme.bold(header) + " " + theme.fg("dim", summary), w, metrics), theme.fg("dim", "╭" + "─".repeat(Math.max(0, w - 2)) + "╮")];
	// The same tree as the strip below the editor: the operator first, its agents as branches.
	const rooted = vm.operator !== undefined && body > 0 && operatorLineShown(vm.operator, vm.summary.running > 0);
	if (rooted) lines.push(fit(`  ${renderOperatorLine(vm.operator ?? null, vm.summary.running > 0, vm.now ?? Date.now(), Math.max(0, w - 2), theme, metrics) ?? ""}`, w, metrics));
	const listBody = rooted ? body - 1 : body;
	const lastRoot = [...vm.rows].reverse().find(row => row.depth === 0)?.key;
	const rootIsLast = (index: number): boolean => { for (let i = index; i >= 0; i--) if (vm.rows[i].depth === 0) return vm.rows[i].key === lastRoot; return true; };
	if (vm.rows.length === 0) {
		const message = "no agents dispatched yet";
		lines.push(...Array.from({ length: listBody }, (_, i) => i === Math.floor(listBody / 2) ? fit(theme.fg("dim", " ".repeat(Math.max(0, Math.floor((w - metrics.visibleWidth(message)) / 2))) + message), w, metrics) : ""));
	} else {
		const offset = Math.max(0, Math.min(vm.scrollOffset ?? 0, Math.max(0, vm.rows.length - listBody)));
		for (let i = 0; i < listBody; i++) {
			const row = vm.rows[offset + i];
			if (!row) { lines.push(""); continue; }
			const selected = offset + i === vm.selection.index;
			const indent = !rooted ? treePrefix(row.lastAtDepth, row.depth)
				: theme.fg("dim", treeBranch(row.depth === 0 ? [rootIsLast(offset + i)] : [rootIsLast(offset + i), ...(row.lastAtDepth ?? Array.from({ length: row.depth }, () => false))]));
			const badge = row.system1 && row.system1.runToken === row.runToken ? ` ${safeTerminalText(row.system1.compact)}` : "";
			const proactiveBadge = row.proactive && row.proactive.runToken === row.runToken ? ` Review ${row.proactive.currentViolations} deterministic/${row.proactive.currentSuspicions} suspicions · ${row.proactive.coverage}` : "";
			const name = `${selected ? "❯" : " "} ${indent}${fleetMark(row.status, theme)} ${safeTerminalText(row.name)}${badge}${proactiveBadge}`;

			const parts = [name, row.kind, `${row.backend === "coms" ? "⇄ " : ""}${safeTerminalText(row.model)}`, context(row.contextPct), tokens(row.contextTokens), duration(row.elapsed), row.toolCount == null ? "—" : String(row.toolCount), safeTerminalText(row.lastWork)];
			const count = w < 80 ? 4 : w < 105 ? 6 : 8;
			const line = fit(parts.slice(0, count).join("  "), w, metrics);
			lines.push(selected && theme.bg ? theme.bg("selectedBg", padCells(line, w, metrics)) : line);
		}
	}
	lines.push(theme.fg("dim", "╰" + "─".repeat(Math.max(0, w - 2)) + "╯"));
	lines.push(fit(theme.fg("dim", vm.confirmation ?? "↑↓ select · ←→ thinking · Enter open · h history · c config · m substitute · x kill · r restart · f filter · a all · q close"), w, metrics));
	const coms = vm.comsLines ?? [];
	lines.push(...coms);
	const total = body + FLEET_CHROME_ROWS + coms.length;
	return lines.slice(0, total).concat(Array(Math.max(0, total - lines.length)).fill(""));
}

export type DashboardConfirm = FleetConfirmation;
export interface DashboardControllerState {
	selection: Selection;
	scrollOffset: number;
	filtering: boolean;
	filterQuery: string;
	showFinished: boolean;
	confirm: DashboardConfirm;
}
export type DashboardIntent =
	| null
	| "close"
	| "substitute"
	| "history"
	| "config"
	| { open: string }
	| { kill: string }
	| { restart: string };

/** Pure keyboard transitions for the fleet list controller (mirrors detailTransition). */
export function dashboardTransition(
	input: string,
	state: DashboardControllerState,
	rows: readonly { key: string; runToken?: string }[],
	bodyHeight: number,
	now = Date.now(),
): DashboardIntent {
	if (state.filtering) {
		if (input === "\u001b") {
			state.filterQuery = "";
			state.filtering = false;
		} else if (input === "\r") {
			state.filtering = false;
		} else if (input === "\u007f" || input === "\b") {
			state.filterQuery = Array.from(state.filterQuery).slice(0, -1).join("");
		} else if (input.length === 1) {
			state.filterQuery += input;
		}
		return null;
	}
	const selected = rows[state.selection.index];
	if (input !== "x" && input !== "r") state.confirm = null;
	if (input === "\u001b[A" || input === "k" || input === "\u001b[B" || input === "j") {
		moveSelection(state.selection, rows, input === "\u001b[A" || input === "k" ? -1 : 1);
		const viewport = Math.max(1, bodyHeight);
		if (state.selection.index < state.scrollOffset) state.scrollOffset = state.selection.index;
		else if (state.selection.index >= state.scrollOffset + viewport) state.scrollOffset = state.selection.index - viewport + 1;
		state.scrollOffset = Math.max(0, Math.min(state.scrollOffset, Math.max(0, rows.length - viewport)));
		return null;
	}
	if (input === "\u001b[5~" || input === "\u001b[6~") {
		const viewport = Math.max(1, bodyHeight);
		moveSelection(state.selection, rows, (input === "\u001b[5~" ? -1 : 1) * viewport);
		state.scrollOffset = Math.max(0, Math.min(state.selection.index, Math.max(0, rows.length - viewport)));
		return null;
	}
	if (input === "f") {
		state.filtering = true;
		return null;
	}
	if (input === "a") {
		state.showFinished = !state.showFinished;
		return null;
	}
	if (input === "m" || input === "M") return "substitute";
	if (input === "h" || input === "H") return "history";
	if (input === "c" || input === "C") return "config";
	if (input === "\r" && selected) return { open: selected.key };
	if (input === "x" || input === "r") {
		if (!selected) return null;
		const action = input === "x" ? "kill" : "restart";
		const result = confirmFleetAction(state.confirm, action, selected, now);
		state.confirm = result.confirmation;
		if (!result.confirmed) return null;
		return action === "kill" ? { kill: selected.key } : { restart: selected.key };
	}
	if (input === "\u001b" || input === "q") return "close";
	return null;
}
