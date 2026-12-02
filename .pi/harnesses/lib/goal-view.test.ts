import assert from "node:assert/strict";
import test from "node:test";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { goalHeader, goalOpenSummary, renderGoalChecklist, type GoalViewModel, type GoalViewRow } from "./goal-view.ts";

const metrics = { visibleWidth, truncateToWidth };
const theme = { fg: (_: string, text: string) => text, bold: (text: string) => text };
const row = (key: string, status: GoalViewRow["status"], label = key, kind: GoalViewRow["kind"] = "assertion"): GoalViewRow => ({ key, kind, label, status });
const prdRows: GoalViewRow[] = [
	row("AF-1", "proven", "npm test passes"),
	row("AF-2", "proven", "build-manifest --check is clean"),
	row("AF-3", "open", "footer keeps the gauge at 40 columns"),
	row("acceptance", "proven", "acceptance", "process"),
	row("review", "open", "review", "process"),
];
const view = (over: Partial<GoalViewModel> = {}): GoalViewModel => ({ status: "active", rows: prdRows, done: 3, total: 5, continuations: 4, elapsedMs: 12 * 60_000, ...over });

test("active goal: the PRD example, line for line", () => {
	assert.deepEqual(renderGoalChecklist(view(), 80, 10, theme, metrics), [
		"◎ goal 3/5 · review open +1 · 4 turns · 12m",
		"  ● AF-1  npm test passes  done",
		"  ● AF-2  build-manifest --check is clean  done",
		"  ▸ AF-3  footer keeps the gauge at 40 columns  now",
		"  ● acceptance  done",
		"  ● review",
	]);
});

test("paused and achieved goals say why and what to run", () => {
	const needsYou = view({ status: "paused", pauseReason: "needs_human", rows: [row("AF-4", "needs_human", "the footer looks right"), row("review", "proven", "review", "process")], done: 4, total: 5 });
	assert.equal(renderGoalChecklist(needsYou, 80, 1, theme, metrics)[0], "◎ goal 4/5 · paused: needs you (AF-4) · /af-goal");
	assert.equal(goalHeader(view({ status: "paused", pauseReason: "interrupted" }), 80, metrics), "◎ goal 3/5 · paused: interrupted · /af-goal resume");
	assert.equal(goalHeader(view({ status: "paused", pauseReason: "checklist_changed" }), 80, metrics), "◎ goal 3/5 · paused: checklist changed · /af-goal --ledger");
	assert.equal(goalHeader(view({ status: "paused", pauseReason: "human" }), 80, metrics), "◎ goal 3/5 · paused: paused by you · /af-goal resume");
	assert.deepEqual(renderGoalChecklist(view({ status: "achieved", done: 5 }), 80, 10, theme, metrics), ["◉ goal 5/5 · achieved"], "an achieved goal folds to its header");
});

test("the header drops elapsed time, then turns, then the open text; goal N/M stays", () => {
	const full = goalHeader(view(), 200, metrics);
	assert.equal(full, "◎ goal 3/5 · review open +1 · 4 turns · 12m");
	assert.equal(goalHeader(view(), visibleWidth(full) - 1, metrics), "◎ goal 3/5 · review open +1 · 4 turns");
	assert.equal(goalHeader(view(), visibleWidth("◎ goal 3/5 · review open +1 · 4 turns") - 1, metrics), "◎ goal 3/5 · review open +1");
	assert.equal(goalHeader(view(), 20, metrics), "◎ goal 3/5");
	assert.equal(goalHeader(view({ status: "paused", pauseReason: "no_recorded_progress" }), 24, metrics), "◎ goal 3/5 · paused");
	assert.equal(goalHeader(view({ continuations: 0, elapsedMs: 30_000 }), 80, metrics), "◎ goal 3/5 · review open +1", "no zero turns, no sub-minute time");
	assert.equal(goalHeader(view({ continuations: 1, elapsedMs: 125 * 60_000 }), 80, metrics), "◎ goal 3/5 · review open +1 · 1 turn · 2h05m");
});

test("the open summary names a failure first, then a process stage, then the ledger", () => {
	assert.equal(goalOpenSummary([row("AF-1", "open"), row("review", "open", "review", "process"), row("AF-2", "failed")]), "AF-2 failed +2");
	assert.equal(goalOpenSummary([row("AF-1", "needs_human"), row("acceptance", "stale", "acceptance", "process")]), "acceptance stale +1");
	assert.equal(goalOpenSummary([row("AF-1", "needs_human")]), "AF-1 needs you");
	assert.equal(goalOpenSummary([row("AF-1", "proven")]), null);
	assert.equal(goalHeader(view({ rows: [row("AF-1", "proven")], done: 1, total: 1 }), 80, metrics), "◎ goal 1/1 · checking · 4 turns · 12m");
});

test("rows that do not fit: open first, proven folded, the rest counted", () => {
	assert.deepEqual(renderGoalChecklist(view(), 80, 4, theme, metrics), [
		"◎ goal 3/5 · review open +1 · 4 turns · 12m",
		"  ● 3 done",
		"  ▸ AF-3  footer keeps the gauge at 40 columns  now",
		"  ● review",
	]);
	const many = view({ rows: [row("AF-1", "open"), row("AF-2", "failed"), row("AF-3", "stale"), row("AF-4", "proven"), row("review", "open", "review", "process")], done: 1 });
	assert.deepEqual(renderGoalChecklist(many, 80, 4, theme, metrics).slice(1), ["  ▸ AF-1  AF-1  now", "  ● AF-2  AF-2  failed", "  ↓ 2 more open"]);
	assert.deepEqual(renderGoalChecklist(many, 80, 2, theme, metrics).slice(1), ["  ↓ 4 open"]);
	assert.deepEqual(renderGoalChecklist(view(), 80, 1, theme, metrics), ["◎ goal 3/5 · review open +1 · 4 turns · 12m"]);
	assert.deepEqual(renderGoalChecklist(view(), 80, 0, theme, metrics), []);
	assert.deepEqual(renderGoalChecklist(view(), 0, 5, theme, metrics), []);
});

test("no line is wider than the terminal; from 12 columns the header keeps goal N/M", () => {
	const long = view({ rows: [...prdRows, row("AF-9", "open", "x".repeat(300))], done: 3, total: 6, continuations: 12345, elapsedMs: 99 * 3_600_000 });
	for (let width = 4; width <= 200; width++) {
		for (const candidate of [long, view({ status: "paused", pauseReason: "needs_human" }), view({ status: "achieved" })]) {
			const lines = renderGoalChecklist(candidate, width, 6, theme, metrics);
			for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
			if (width >= 12) assert.match(lines[0], /goal \d+\/\d+/, `${width}: ${lines[0]}`);
		}
	}
});

test("terminal controls in ledger text cannot reach the screen", () => {
	const hostile = view({ rows: [row("AF-1\x1b[2J", "open", "evil\x1b]0;title\x07 text\nnext")], done: 0, total: 1 });
	const lines = renderGoalChecklist(hostile, 80, 3, theme, metrics);
	assert.ok(lines.every(line => !/[\x00-\x1f]/.test(line)), JSON.stringify(lines));
	assert.equal(lines[1], "  ▸ AF-1  evil text next  now");
});

test("the Fleet badge is one short field", async () => {
	const { goalHeaderBadge } = await import("./goal-view.ts");
	assert.equal(goalHeaderBadge({ status: "active", done: 3, total: 5 }), "◎ goal 3/5");
	assert.equal(goalHeaderBadge({ status: "paused", done: 3, total: 5 }), "◎ goal 3/5 paused");
	assert.equal(goalHeaderBadge({ status: "achieved", done: 5, total: 5 }), "◉ goal 5/5 achieved");
});

test("a paused header writes only sanitized assertion ids", () => {
	const paused = view({ status: "paused", pauseReason: "needs_human", rows: [row("AF-\u001b[31m4\u0007", "needs_human", "check it")], done: 0, total: 1 });
	const header = goalHeader(paused, 120, metrics);
	assert.doesNotMatch(header, /[\u0000-\u001f\u007f]/, "no control bytes reach the widget");
	assert.match(header, /needs you/);
});
