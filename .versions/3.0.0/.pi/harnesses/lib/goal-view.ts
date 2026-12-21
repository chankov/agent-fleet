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

/** Every step carries the same mark; only the step being worked on has its own. */
export const GOAL_STEP_MARK = "●", GOAL_CURRENT_MARK = "▸";
/** A step's state is its colour and, for anything but a plain open step, one word after its text. */
const STEP: Record<GoalViewRowStatus, { color: string; word: string }> = {
	proven: { color: "success", word: "done" }, stale: { color: "warning", word: "stale" }, failed: { color: "error", word: "failed" },
	open: { color: "muted", word: "" }, needs_human: { color: "warning", word: "needs you" },
};
/** The step being worked on: the first one not yet proven, while the goal runs. */
export function goalCurrentStep(view: Pick<GoalViewModel, "status" | "rows">): string | null {
	return view.status === "active" ? view.rows.find(row => row.status !== "proven")?.key ?? null : null;
}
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

function rowLine(row: GoalViewRow, theme: ThemeLike, current: boolean): string {
	const step = STEP[row.status];
	const text = row.kind === "assertion" ? `${safeTerminalText(row.key)}  ${safeTerminalText(row.label)}` : safeTerminalText(row.label);
	// A failed or stale step stays named as such even while it is the one being worked on.
	const word = current && !step.word ? "now" : step.word;
	const tail = word ? `  ${theme.fg(current && word === "now" ? "accent" : row.status === "proven" ? "dim" : step.color, word)}` : "";
	return current ? `  ${theme.fg("accent", GOAL_CURRENT_MARK)} ${theme.fg("accent", text)}${tail}` : `  ${theme.fg(step.color, GOAL_STEP_MARK)} ${row.status === "proven" ? theme.fg("dim", text) : text}${tail}`;
}

/**
 * The header, then every row that fits. When they do not fit, open rows come first,
 * proven rows fold into one "● N done" line, and what is left becomes "↓ N more open".
 */
export function renderGoalChecklist(view: GoalViewModel, width: number, maxRows: number, theme: ThemeLike, metrics: TextMetrics): string[] {
	const w = Math.max(0, Math.floor(width)), budget = Math.max(0, Math.floor(maxRows));
	if (!w || !budget) return [];
	const lines = [fit(theme.fg(view.status === "achieved" ? "success" : "accent", goalHeader(view, w, metrics)), w, metrics)];
	const room = budget - 1;
	if (view.status === "achieved" || room <= 0) return lines;
	const open = view.rows.filter(row => row.status !== "proven");
	const done = view.rows.length - open.length;
	const current = goalCurrentStep(view), line = (row: GoalViewRow) => rowLine(row, theme, row.key === current);
	let shown: string[];
	if (view.rows.length <= room) shown = view.rows.map(line);
	else if (open.length + (done ? 1 : 0) <= room) shown = [...(done ? [`  ${theme.fg("success", GOAL_STEP_MARK)} ${theme.fg("dim", `${done} done`)}`] : []), ...open.map(line)];
	else if (room === 1) shown = [theme.fg("dim", `  ↓ ${open.length} open`)];
	else shown = [...open.slice(0, room - 1).map(line), theme.fg("dim", `  ↓ ${open.length - (room - 1)} more open`)];
	return [...lines, ...shown.map(line => fit(line, w, metrics))];
}
