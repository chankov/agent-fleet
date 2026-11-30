import type { ThemeLike } from "./fleet-dashboard-view.ts";
import { safeTerminalText, type TextMetrics } from "./fleet-strip-view.ts";

// The Hub goal checklist below the prompt (docs/prds/PRD-af-goal.md, 4.4). Pure and
// display-cell bounded; the host passes an already evaluated view and never reads
// the filesystem while painting.

export type GoalViewRowStatus = "proven" | "stale" | "failed" | "open" | "needs_human";
export interface GoalViewRow { key: string; kind: "assertion" | "process"; label: string; status: GoalViewRowStatus }
export interface GoalViewModel {
	status: "active" | "paused" | "achieved";
	/** A pause reason id (goal.ts GoalPauseReason) while paused. */
	pauseReason?: string;
	rows: readonly GoalViewRow[];
	done: number;
	total: number;
	/** Hub-started turns so far: accounting only. */
	continuations: number;
	elapsedMs: number;
}

const GLYPH: Record<GoalViewRowStatus, [string, string]> = {
	proven: ["✓", "success"], stale: ["↻", "warning"], failed: ["✗", "error"], open: ["○", "muted"], needs_human: ["?", "warning"],
};
const WORD: Record<GoalViewRowStatus, string> = { proven: "done", stale: "stale", failed: "failed", open: "open", needs_human: "needs you" };
export const GOAL_PAUSE_WORDS: Readonly<Record<string, string>> = {
	interrupted: "interrupted", needs_human: "needs you", no_recorded_progress: "no recorded progress", blocked: "blocked",
	checklist_changed: "checklist changed", operator_report: "operator reported", session_resumed: "session resumed", human: "paused by you",
};
const RESUME_HINT: Readonly<Record<string, string>> = { needs_human: "/af-goal", checklist_changed: "/af-goal --ledger" };

function fit(value: string, width: number, metrics: TextMetrics): string { return metrics.truncateToWidth(value, Math.max(0, width)); }

function elapsed(ms: number): string | null {
	const minutes = Math.floor(Math.max(0, ms) / 60_000);
	if (minutes < 1) return null;
	return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** What is still open, most urgent first: a failure, then a process stage, then the ledger. */
export function goalOpenSummary(rows: readonly GoalViewRow[]): string | null {
	const open = rows.filter(row => row.status !== "proven");
	if (!open.length) return null;
	const first = open.find(row => row.status === "failed") ?? open.find(row => row.kind === "process") ?? open[0];
	const name = first.kind === "process" ? first.label : first.key;
	return `${safeTerminalText(name)} ${WORD[first.status]}${open.length > 1 ? ` +${open.length - 1}` : ""}`;
}

/** Header fields, in the order they are kept: the last one goes first on a narrow terminal. */
function headerFields(view: GoalViewModel): string[] {
	if (view.status === "achieved") return ["achieved"];
	if (view.status === "paused") {
		const reason = view.pauseReason ?? "";
		const waiting = reason === "needs_human" ? view.rows.filter(row => row.status === "needs_human").map(row => safeTerminalText(row.key)) : [];
		const pause = `paused: ${GOAL_PAUSE_WORDS[reason] ?? (safeTerminalText(reason) || "paused")}${waiting.length ? ` (${waiting.join(", ")})` : ""}`;
		return [pause, RESUME_HINT[reason] ?? "/af-goal resume"];
	}
	const fields = [goalOpenSummary(view.rows) ?? "checking"];
	if (view.continuations > 0) fields.push(`${view.continuations} turn${view.continuations === 1 ? "" : "s"}`);
	const time = elapsed(view.elapsedMs);
	if (time) fields.push(time);
	return fields;
}

export function goalHeader(view: GoalViewModel, width: number, metrics: TextMetrics): string {
	const base = `${view.status === "achieved" ? "◉" : "◎"} goal ${view.done}/${view.total}`;
	const fields = headerFields(view);
	for (let count = fields.length; count > 0; count--) {
		const candidate = `${base} · ${fields.slice(0, count).join(" · ")}`;
		if (metrics.visibleWidth(candidate) <= width) return candidate;
	}
	// A paused goal says so even when its reason no longer fits.
	if (view.status === "paused" && metrics.visibleWidth(`${base} · paused`) <= width) return `${base} · paused`;
	return fit(base, width, metrics);
}

/** One header field for the Fleet dashboard. */
export function goalHeaderBadge(view: Pick<GoalViewModel, "status" | "done" | "total">): string {
	return `${view.status === "achieved" ? "◉" : "◎"} goal ${view.done}/${view.total}${view.status === "active" ? "" : ` ${view.status}`}`;
}

function rowLine(row: GoalViewRow, theme: ThemeLike): string {
	const [glyph, color] = GLYPH[row.status];
	const text = row.kind === "assertion" ? `${safeTerminalText(row.key)}  ${safeTerminalText(row.label)}` : safeTerminalText(row.label);
	return `  ${theme.fg(color, glyph)} ${text}`;
}

/**
 * The header, then every row that fits. When they do not fit, open rows come first,
 * proven rows fold into one "✓ N done" line, and what is left becomes "↓ N more open".
 */
export function renderGoalChecklist(view: GoalViewModel, width: number, maxRows: number, theme: ThemeLike, metrics: TextMetrics): string[] {
	const w = Math.max(0, Math.floor(width)), budget = Math.max(0, Math.floor(maxRows));
	if (!w || !budget) return [];
	const lines = [fit(theme.fg(view.status === "achieved" ? "success" : "accent", goalHeader(view, w, metrics)), w, metrics)];
	const room = budget - 1;
	if (view.status === "achieved" || room <= 0) return lines;
	const open = view.rows.filter(row => row.status !== "proven");
	const done = view.rows.length - open.length;
	let shown: string[];
	if (view.rows.length <= room) shown = view.rows.map(row => rowLine(row, theme));
	else if (open.length + (done ? 1 : 0) <= room) shown = [...(done ? [`  ${theme.fg("success", "✓")} ${done} done`] : []), ...open.map(row => rowLine(row, theme))];
	else if (room === 1) shown = [theme.fg("dim", `  ↓ ${open.length} open`)];
	else shown = [...open.slice(0, room - 1).map(row => rowLine(row, theme)), theme.fg("dim", `  ↓ ${open.length - (room - 1)} more open`)];
	return [...lines, ...shown.map(line => fit(line, w, metrics))];
}
