// The operator's own line in the below-editor panel: what the Hub operator is doing
// right now, with one activity mark. Pure and display-only: the host supplies the
// state (a Durable request's live snapshot, or Pi's own run), nothing here decides.
import type { ThemeLike } from "./fleet-dashboard-view.ts";
import { safeTerminalText, type TextMetrics } from "./fleet-strip-view.ts";

/** working: the operator's turn is in flight. waiting: it cannot continue without the human. */
export interface OperatorView {
	state: "working" | "waiting";
	/** What the turn is doing, e.g. "thinking", "running tools". */
	phase?: string;
	turn?: number;
	startedAt?: number;
	/** When the host last reported anything; a long gap is shown, never hidden behind the animation. */
	updatedAt?: number;
	/** The call in flight or the decision awaited. */
	label?: string;
	/** Extra accounting shown only when the line has room. */
	detail?: string;
}

/** One hollow quarter travels round the diamond while something runs. */
export const ACTIVITY_FRAMES = ["⬘", "⬗", "⬙", "⬖"] as const;
export const ACTIVITY_FRAME_MS = 250;
/** Shown when nothing moves: the human is awaited. */
export const ACTIVITY_HELD = "◆";
const QUIET_AFTER_MS = 30_000;

export const activityFrame = (now: number): number => Math.floor(now / ACTIVITY_FRAME_MS) % ACTIVITY_FRAMES.length;
/** The panel animates only while a turn or an agent is actually running. */
/** The operator line exists: its turn is in flight, it awaits the human, or agents work for it. */
export const operatorLineShown = (view: OperatorView | null, agentsRunning: boolean): boolean => !!view || agentsRunning;
export const operatorAnimates = (view: OperatorView | null, agentsRunning: boolean): boolean => view ? view.state === "working" : agentsRunning;

const seconds = (ms: number): string => {
	const total = Math.max(0, Math.round(ms / 1000));
	return total < 60 ? `${total}s` : `${Math.floor(total / 60)}m${String(total % 60).padStart(2, "0")}s`;
};

/**
 * The operator line, or null when neither the operator nor an agent is active (the
 * panel then takes no row for it). Accent mark: the operator works. Dim mark: only
 * agents work. A held mark in the warning colour: the human is awaited.
 */
export function renderOperatorLine(view: OperatorView | null, agentsRunning: boolean, now: number, width: number, theme: ThemeLike, metrics: TextMetrics, clean: (text: string) => string = safeTerminalText): string | null {
	const w = Math.max(0, Math.floor(width));
	if (!w || (!view && !agentsRunning)) return null;
	const frame = ACTIVITY_FRAMES[activityFrame(now)];
	if (!view) return metrics.truncateToWidth(`${theme.fg("dim", frame)} ${theme.fg("dim", "operator  free · agents work in the background · you can keep talking · /hub-stop stops them")}`, w);
	if (view.state === "waiting") {
		const what = view.label ? `needs you: ${clean(view.label)}` : "needs you";
		return metrics.truncateToWidth(`${theme.fg("warning", ACTIVITY_HELD)} operator  ${theme.fg("warning", what)}`, w);
	}
	const fields = [view.phase ? clean(view.phase) : "working"];
	if (view.turn != null) fields.push(`turn ${view.turn}`);
	if (view.startedAt != null) fields.push(seconds(now - view.startedAt));
	const quiet = view.updatedAt != null && now - view.updatedAt >= QUIET_AFTER_MS ? `  ${theme.fg("warning", `quiet ${seconds(now - view.updatedAt)}`)}` : "";
	const label = view.label && w >= 80 ? `  ${theme.fg("dim", clean(view.label))}` : "";
	const detail = view.detail && w >= 105 ? `  ${theme.fg("dim", clean(view.detail))}` : "";
	return metrics.truncateToWidth(`${theme.fg("accent", frame)} operator  ${fields.join(" · ")}${quiet}${label}${detail}`, w);
}
