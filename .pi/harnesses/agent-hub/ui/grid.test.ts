import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const codingAgent = import.meta.resolve("@earendil-works/pi-coding-agent");
const tuiPackage = import.meta.resolve("@earendil-works/pi-tui");
registerHooks({ resolve(specifier, context, nextResolve) {
	if (specifier === "@mariozechner/pi-coding-agent") return { url: codingAgent, shortCircuit: true };
	if (specifier === "@mariozechner/pi-tui") return { url: tuiPackage, shortCircuit: true };
	return nextResolve(specifier, context);
} });
const { createGridUI } = await import("./grid.ts");
type ProactiveSessionView = import("../../lib/fleet-read-model.ts").ProactiveSessionView;
const { registerInputShortcuts } = await import("../input/shortcuts.ts");

const row = (status: "running" | "done" = "running") => ({ key: "builder", runToken: "builder:1", kind: "specialist" as const, name: "Builder", depth: 0, status, model: "m", backend: "native" as const, contextPct: 20, contextTokens: 1, elapsed: 1000, startedAt: 0, endedAt: status === "done" ? 1000 : undefined, timingKind: "run" as const, toolCount: 1, lastWork: "edit", hasTimeline: true, lastAtDepth: [] });
const plain = (text: string) => text;
const theme: any = { fg: (_: string, text: string) => text, bold: plain, bg: (_: string, text: string) => text, borderColor: plain, selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain } };

function harness(mode = "tui", rowsAt: (now: number) => any[] = () => [row()], reviewAt?: (now: number) => ProactiveSessionView | undefined) {
	let widgetFactory: any, setCount = 0, renders = 0, now = 2000, rowReads = 0, clockReads = 0, editorWrites = 0;
	const timers = new Map<number, () => void>(); let timerId = 0;
	const ui = {
		setWidget(name: string, value: any) { if (name === "agent-running") { setCount++; widgetFactory = value; } },
		getEditorComponent: () => undefined,
		setEditorComponent: () => { editorWrites++; },
	};
	const ctx: any = { mode, ui };
	const grid = createGridUI({ getWidgetContext: () => ctx, getRows: value => { rowReads++; return rowsAt(value); }, ...(reviewAt ? { getSnapshot: (value: number) => { rowReads++; return { rows: rowsAt(value), proactive: reviewAt(value) }; } } : {}), now: () => { clockReads++; return now; }, setTimeout: (fn: () => void) => { const id = ++timerId; timers.set(id, fn); return id as any; }, clearTimeout: (id: any) => { timers.delete(id); } });
	grid.updateWidget();
	const tui: any = { terminal: { rows: 18 }, requestRender() { renders++; } };
	const widget = widgetFactory?.(tui, theme);
	return { grid, ui, tui, widget, timers, setCount: () => setCount, renders: () => renders, rowReads: () => rowReads, clockReads: () => clockReads, editorWrites: () => editorWrites, setNow: (value: number) => { now = value; } };
}

test("grid installs one below-editor widget that always lists working agents without a toggle", () => {
	const h = harness("tui", () => [row(), { ...row(), key: "second", runToken: "second:1", name: "Second" }]);
	assert.equal(h.setCount(), 1);
	const lines = h.widget.render(80);
	assert.equal(lines.length, 3, "summary + both working agents, no expansion step");
	assert.match(lines[0], /2 running/);
	assert.match(lines[1], /Builder/); assert.match(lines[2], /Second/);
	assert.doesNotMatch(lines.join("\n"), /❯|select|Alt\+I|inspect/);
	assert.ok(h.widget.render(80).length <= 6, "one-third terminal budget");
	h.grid.updateWidget(); assert.equal(h.setCount(), 1, "refresh must not re-register");
	assert.equal("toggle" in h.grid, false, "no show/hide control remains");
	assert.equal("withSuspended" in h.grid, false);
});

test("the read-only strip never wraps the editor, so every key reaches the composer unchanged", () => {
	const h = harness();
	h.widget.render(80); h.grid.updateWidget(); h.grid.reset();
	assert.equal(h.editorWrites(), 0, "no editor component is installed or replaced");
});

test("production registrar leaves Alt+I unbound and preserves Alt+A and Alt+, routing", () => {
	const registrations = new Map<string, any>();
	const calls = { dashboard: 0, config: 0 };
	registerInputShortcuts({ registerShortcut: (key: string, spec: any) => registrations.set(key, spec) } as any, {
		setWidgetContext() {},
		openFleetDashboard: async () => { calls.dashboard++; },
		openFleetConfig: async () => { calls.config++; },
	});
	assert.deepEqual([...registrations.keys()], ["alt+a", "alt+,"]);
	const ctx: any = { hasUI: true, ui: { select() {}, notify() {} } };
	registrations.get("alt+a").handler(ctx); registrations.get("alt+,").handler(ctx);
	assert.deepEqual(calls, { dashboard: 1, config: 1 });
});

test("RPC/headless mode renders the same read-only list and never touches the editor", () => {
	const h = harness("rpc");
	const lines = h.widget.render(100);
	assert.equal(lines.length, 2); assert.doesNotMatch(lines.join("\n"), /inspect/);
	assert.match(lines[1], /Builder/);
	assert.equal(h.editorWrites(), 0);
});

test("scheduler is bounded, survives retention after idle, and disposal cancels stale callbacks", () => {
	const h = harness(); h.widget.render(80);
	assert.equal(h.timers.size, 1);
	const callback = [...h.timers.values()][0]; h.timers.clear(); callback();
	assert.equal(h.timers.size, 1, "running work rearms exactly one scheduler");
	const before = h.renders(); h.grid.dispose();
	assert.equal(h.timers.size, 0);
	callback(); assert.equal(h.renders(), before, "disposed callback is passive");
});

test("retention scheduler expires the last completed run and idle refresh wakes for new activity", () => {
	let live = true;
	const h = harness("tui", now => live ? [row()] : [row("done")]); h.widget.render(80);
	live = false; h.setNow(10_999); h.grid.updateWidget();
	assert.equal(h.widget.render(80).length, 2, "terminal run is retained (summary + row) before deadline");
	h.setNow(11_000); const callback = [...h.timers.values()][0]; h.timers.clear(); callback();
	assert.deepEqual(h.widget.render(80), []); assert.equal(h.timers.size, 0, "idle scheduler stops after expiry");
	live = true; h.grid.updateWidget(); assert.equal(h.widget.render(80).length, 2, "event refresh wakes idle widget");
});

test("render is cache-only and a shrinking terminal keeps the summary line", () => {
	const h = harness();
	const clocks = h.clockReads(), rows = h.rowReads(), timers = h.timers.size;
	assert.equal(h.widget.render(80).length, 2);
	assert.equal(h.clockReads(), clocks); assert.equal(h.rowReads(), rows); assert.equal(h.timers.size, timers, "render must not snapshot or arm timers");
	h.tui.terminal.rows = 3; h.grid.updateWidget(); assert.equal(h.widget.render(80).length, 1, "a one-row budget shows only the summary");
	h.tui.terminal.rows = 2; h.grid.updateWidget(); assert.deepEqual(h.widget.render(80), [], "no budget, no strip");
});

test("review snapshot refreshes in same second, retains idle Hub with zero rows, then expires exactly at ten seconds", () => {
	const review: ProactiveSessionView = { consumer: "proactive-review", owners: [], turns: 1, reviewed: 0, partial: 1, evaluating: 1, currentViolations: 0, currentSuspicions: 0, stale: 0, resolved: 0, lastFinishedAt: null, retainUntil: 0 };
	let value = review;
	const h = harness("rpc", () => [], () => value);
	assert.match(h.widget.render(40).join("\n"), /Review 1 partial 1 evaluating/);
	const before = h.renders();
	value = { ...review, evaluating: 0, currentViolations: 1, lastFinishedAt: 2000, retainUntil: 12_000 };
	h.grid.updateWidget();
	assert.ok(h.renders() > before, "same-second finish changes the review display key");
	assert.match(h.widget.render(40).join("\n"), /Review 1 violation/);
	assert.equal(h.timers.size, 1);
	h.setNow(11_999); h.grid.updateWidget(); assert.match(h.widget.render(40).join("\n"), /Review/);
	h.setNow(12_000); const tick = [...h.timers.values()][0]; h.timers.clear(); tick();
	assert.deepEqual(h.widget.render(40), []);
	assert.equal(h.timers.size, 0);
	assert.equal(h.editorWrites(), 0);
});

test("review projection is sampled only on update, never in render, and cancelling is not checked", () => {
	let calls = 0;
	const review: ProactiveSessionView = { consumer: "proactive-review", owners: [], turns: 1, reviewed: 0, partial: 1, evaluating: 0, currentViolations: 0, currentSuspicions: 0, stale: 1, resolved: 0, lastFinishedAt: 1000, retainUntil: 11_000 };
	const h = harness("tui", () => [], () => { calls++; return review; });
	const before = calls;
	assert.match(h.widget.render(80).join("\n"), /Review 1 stale 1 partial/);
	assert.equal(calls, before);
	assert.doesNotMatch(h.widget.render(80).join("\n"), /checked/);
});

test("A15 fast System 1 refresh, idle retention and headless strip do not send chat", () => {
	const system1 = { dispatchId: "d", attemptId: "a", checkId: "check-fast", snapshotId: "s", runToken: "builder:1", phase: "evaluating" as const, compact: "S1 evaluating", label: "S1 evaluating · failures · 0.4s · LLM parallel", detail: "check check-fast", effectiveMode: "shadow" as const, llmRelation: "parallel" as const, rule: "failures", elapsedMs: 400, retainUntil: Number.POSITIVE_INFINITY, status: "unknown", reason: "unknown", statusChoice: "unknown", confidence: null, returnedModel: "unknown", stateVersion: "unknown", questionsVersion: "unknown", policyVersion: "none" as const, usage: "unknown" as const, source: "none" as const, applied: "unknown" as const, outcome: "unknown", llm: "running", llmVerdict: "unknown", degraded: false };
	let phase: "evaluating" | "result" = "evaluating";
	const h = harness("tui", () => [phase === "evaluating" ? { ...row(), system1 } : { ...row(), elapsed: 1000, system1: { ...system1, phase: "result", compact: "S1 on_track", label: "S1 on_track · 402ms · shadow · LLM parallel", elapsedMs: 402, retainUntil: 12_000 } }]);
	assert.match(h.widget.render(90).join("\n"), /S1 evaluating/);
	const renders = h.renders();
	phase = "result";
	h.setNow(2000);
	h.grid.updateWidget();
	assert.ok(h.renders() > renders, "same-second System 1 finish must change the display key");
	assert.match(h.widget.render(90).join("\n"), /S1 on_track/);
	assert.match(h.widget.render(120).join("\n"), /1 tools/);
	assert.match(h.widget.render(120).join("\n"), /edit/);
	const idle = { ...row("done"), status: "idle" as const, endedAt: undefined, toolCount: 1, lastWork: "edit", system1: { ...system1, phase: "cancelled" as const, compact: "S1 cancelled", label: "S1 cancelled", retainUntil: 12_000 } };
	const retained = harness("tui", () => [idle]);
	retained.setNow(11_999);
	retained.grid.updateWidget();
	assert.match(retained.widget.render(80).join("\n"), /S1 cancelled/);
	retained.setNow(12_000);
	const callback = [...retained.timers.values()][0];
	retained.timers.clear();
	callback();
	assert.deepEqual(retained.widget.render(80), []);
	const headless = harness("rpc", () => [{ ...row(), system1 }]);
	assert.match(headless.widget.render(100).join("\n"), /S1 1 evaluating/);
	assert.equal(headless.editorWrites(), 0);
});

// ── Hub goal block (PLAN-af-goal task 8) ─────────────────────────────────────

type GoalViewModel = import("../../lib/goal-view.ts").GoalViewModel;
const goalView = (over: Partial<GoalViewModel> = {}): GoalViewModel => ({ status: "active", done: 1, total: 3, continuations: 0, elapsedMs: 0,
	rows: [{ key: "AF-1", kind: "assertion", label: "npm test passes", status: "proven" }, { key: "AF-2", kind: "assertion", label: "lint is clean", status: "open" }, { key: "review", kind: "process", label: "review", status: "open" }], ...over });
function goalHarness(rowsAt: () => any[], goalAt: () => GoalViewModel | null, terminalRows = 18) {
	let widgetFactory: any, goalFactory: any, goalPlacement: unknown, goalReads = 0; const delays: number[] = [];
	const ui = { setWidget(name: string, value: any, options?: any) { if (name === "agent-running") widgetFactory = value; if (name === "agent-goal") { goalFactory = value; goalPlacement = options?.placement; } }, getEditorComponent: () => undefined, setEditorComponent() {} };
	const ctx: any = { mode: "tui", ui };
	const grid = createGridUI({ getWidgetContext: () => ctx, getRows: () => rowsAt(), getGoal: () => { goalReads++; return goalAt(); }, now: () => 5000,
		setTimeout: ((_fn: () => void, ms: number) => { delays.push(ms); return delays.length as any; }) as any, clearTimeout: (() => {}) as any });
	grid.updateWidget();
	const tui = { terminal: { rows: terminalRows }, requestRender() {} };
	const widget = widgetFactory?.(tui, theme), goal = goalFactory?.(tui, theme);
	return { grid, widget, goal, goalPlacement: () => goalPlacement, delays, goalReads: () => goalReads };
}

test("a goal alone shows only the goal block above the editor, and nothing below it", () => {
	const h = goalHarness(() => [], () => goalView());
	assert.deepEqual(h.goal.render(80), ["◎ goal 1/3 · review open +1", "  ● AF-1  npm test passes  done", "  ▸ AF-2  lint is clean  now", "  ● review"]);
	assert.equal(h.goalPlacement(), undefined, "Pi's default placement: above the editor");
	assert.deepEqual(h.widget.render(80), [], "no agents: the panel below takes no row");
	assert.deepEqual(h.delays, [30_000], "a goal alone ticks slowly, for its minute counter");
});

test("with agents the goal stays above the editor and the strip below keeps its summary and its agents", () => {
	const agents = () => [row(), { ...row(), key: "second", runToken: "second:1", name: "Second" }, { ...row(), key: "third", runToken: "third:1", name: "Third" }];
	const h = goalHarness(agents, () => goalView());
	const above = h.goal.render(80), below = h.widget.render(80);
	assert.deepEqual([above.length, below.length], [4, 4], "a quarter of 18 rows each: the transcript keeps at least half");
	assert.match(above[0], /^◎ goal 1\/3/);
	assert.ok(above.every((line: string) => !/running|Builder/.test(line)) && below.every((line: string) => !/goal/.test(line)), "the goal and the agents never share a widget");
	assert.match(below[0], /running/);
	assert.match(below.join("\n"), /Builder/);
	assert.ok(h.delays.includes(500), "agents keep the fast tick");
	const tiny = goalHarness(agents, () => goalView(), 6);
	assert.deepEqual([tiny.goal.render(80).length, tiny.widget.render(80).length], [1, 1], "a small terminal: the goal header above, the strip summary below");
});

test("without a goal the panel is exactly the strip it was", () => {
	const withGoalHook = goalHarness(() => [row()], () => null).widget.render(80);
	const plain = harness("tui", () => [row()]).widget.render(80);
	assert.deepEqual(withGoalHook, plain);
	assert.deepEqual(goalHarness(() => [], () => null).widget.render(80), []);
	assert.deepEqual(goalHarness(() => [row()], () => null).goal.render(80), [], "no goal: nothing above the editor");
	assert.deepEqual(goalHarness(() => [], () => null).delays, [], "no goal and no agents arm no timer");
});

test("painting reads the cached goal only on refresh, never per render", () => {
	const h = goalHarness(() => [], () => goalView());
	const before = h.goalReads();
	for (let i = 0; i < 5; i++) { h.widget.render(80); h.goal.render(80); }
	assert.equal(h.goalReads(), before, "render uses the snapshot taken at refresh");
	h.grid.updateWidget();
	assert.ok(h.goalReads() > before);
});

test("a slow goal tick gives way to the 500 ms agent tick as soon as agents run", () => {
	let agents: any[] = [];
	const scheduled: number[] = [], cancelled: number[] = [];
	let id = 0;
	const ui = { setWidget(name: string, value: any) { if (name === "agent-running") value({ terminal: { rows: 18 }, requestRender() {} }, theme); }, getEditorComponent: () => undefined, setEditorComponent() {} };
	const ctx: any = { mode: "tui", ui };
	const grid = createGridUI({ getWidgetContext: () => ctx, getRows: () => agents, getGoal: () => goalView(), now: () => 5000,
		setTimeout: ((_fn: () => void, ms: number) => { scheduled.push(ms); return ++id as any; }) as any,
		clearTimeout: ((handle: number) => { cancelled.push(handle); }) as any });
	grid.updateWidget();
	assert.deepEqual(scheduled, [30_000], "a goal alone: the slow tick");
	agents = [row()];
	grid.updateWidget();
	assert.deepEqual([scheduled, cancelled], [[30_000, 500], [1]], "agents started: the slow timer is replaced by the fast one");
	grid.updateWidget();
	assert.equal(scheduled.length, 2, "a fast timer is kept, not re-armed");
});

test("the operator line sits above its agents, turns its mark while something runs and holds it for the human", () => {
	let widgetFactory: any, now = 2000, renders = 0, operator: any = { state: "working", phase: "thinking", turn: 4, startedAt: 1000 }, rows: any[] = [row()];
	const timers = new Map<number, { fn: () => void; ms: number }>(); let timerId = 0;
	const ctx: any = { mode: "tui", ui: { setWidget(name: string, value: any) { if (name === "agent-running") widgetFactory = value; } } };
	const grid = createGridUI({ getWidgetContext: () => ctx, getRows: () => rows, getOperator: () => operator, now: () => now,
		setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId as any; }, clearTimeout: id => { timers.delete(id as any); } });
	grid.updateWidget();
	const widget = widgetFactory({ terminal: { rows: 18 }, requestRender() { renders++; } }, theme);
	const lines = widget.render(120);
	assert.match(lines[0], /^[⬘⬗⬙⬖] operator  thinking · turn 4 · 1s$/, "the operator's own turn, with the activity mark");
	assert.match(lines[1], /^└─ ● Builder/, "its agent hangs from it as a branch");
	assert.match(lines.at(-1), /1 running/, "the summary closes the panel");
	assert.deepEqual([...timers.values()].map(timer => timer.ms), [250], "one timer at the mark's frame rate");
	// The next frame repaints with another quarter of the diamond.
	const before = lines[0][0], painted = renders;
	now += 250; const [id, tick] = [...timers.entries()][0]; timers.delete(id); tick.fn();
	assert.ok(renders > painted, "a new frame is requested");
	assert.notEqual(widget.render(120)[0][0], before);
	// Only agents work: the same line, the operator named as waiting for them.
	operator = null; grid.updateWidget();
	assert.match(widget.render(120)[0], /^[⬘⬗⬙⬖] operator  free · agents work in the background · you can keep talking · \/hub-stop stops them$/);
	// The human is awaited: the mark stops, and the agents' ordinary tick is enough.
	operator = { state: "waiting", label: "a guard decision" }; rows = []; grid.updateWidget();
	assert.deepEqual(widget.render(120), ["◆ operator  needs you: a guard decision"]);
	for (const [key, timer] of [...timers]) { timers.delete(key); timer.fn(); }
	assert.deepEqual([...timers.values()].map(timer => timer.ms), [500], "a held mark does not animate");
	// Nothing runs: the panel takes no row.
	operator = null; grid.updateWidget();
	assert.deepEqual(widget.render(120), []);
	grid.dispose();
});

test("the goal sits above the editor; below it the operator line leads its agents", () => {
	let below: any, above: any;
	const ctx: any = { mode: "tui", ui: { setWidget(name: string, value: any) { if (name === "agent-running") below = value; if (name === "agent-goal") above = value; } } };
	const goal: any = { status: "active", done: 0, total: 1, continuations: 1, elapsedMs: 60_000, rows: [{ key: "AF-1", kind: "assertion", label: "npm test passes", status: "open" }] };
	const grid = createGridUI({ getWidgetContext: () => ctx, getRows: () => [row()], getGoal: () => goal, getOperator: () => ({ state: "working", phase: "running tools" }), now: () => 2000,
		setTimeout: () => 1 as any, clearTimeout: () => {} });
	grid.updateWidget();
	const tui = { terminal: { rows: 18 }, requestRender() {} };
	const panel = below(tui, theme).render(120), checklist = above(tui, theme).render(120);
	assert.deepEqual(checklist.map((line: string) => line.trimEnd()).slice(1), ["  ▸ AF-1  npm test passes  now"]);
	assert.match(checklist[0], /goal 0\/1/);
	assert.match(panel[0], /operator  running tools/);
	assert.match(panel[1], /^└─ ● Builder/);
	assert.ok(panel.length <= 4 && checklist.length <= 4);
	grid.dispose();
});
