// One set of status marks and one tree drawing for every place the Hub lists agents:
// the strip below the editor, the Fleet dashboard and the history screen.
import type { ThemeLike } from "./fleet-dashboard-view.ts";

/** running ● · done ✓ · failed ✗ · queued ◦ · stale ○ · stopped or idle ⊘ */
const MARKS: Readonly<Record<string, readonly [glyph: string, color: string]>> = {
	running: ["●", "warning"], done: ["✓", "success"], error: ["✗", "error"], pending: ["◦", "dim"], stale: ["○", "dim"], idle: ["⊘", "dim"],
};
export const fleetMarkGlyph = (status: string): string => (MARKS[status] ?? ["▪", "dim"])[0];
/** The mark in its status colour. A theme without colours returns the bare glyph. */
export const fleetMark = (status: string, theme: ThemeLike): string => { const [glyph, color] = MARKS[status] ?? ["▪", "dim"]; return theme.fg(color, glyph); };

/**
 * Tree connectors for one row. `lastAtDepth` has one flag per level, the row's own last:
 * ancestors draw "│  " (or blanks once they were the last child), the row itself "├─ " or "└─ ".
 */
export function treeBranch(lastAtDepth: readonly boolean[]): string {
	if (!lastAtDepth.length) return "";
	return lastAtDepth.slice(0, -1).map(last => last ? "   " : "│  ").join("") + (lastAtDepth.at(-1) ? "└─ " : "├─ ");
}
