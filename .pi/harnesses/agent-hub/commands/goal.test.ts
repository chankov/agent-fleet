import test from "node:test";
import assert from "node:assert/strict";
import type { Assertion } from "../context/assertions-artifacts.ts";
import { createGoalRecord, evaluateGoal, pausedGoal, type GoalRecord, type GoalVerdictInput } from "../goal.ts";
import { createGoalController, createGoalStore } from "../goal-runtime.ts";
import { GOAL_COMMAND_COMPLETIONS, goalRequestText, goalStatusText, handleGoalCommand, LEDGER_CONDITION, parseGoalCommand, registerGoalCommand, type GoalCommandPorts } from "./goal.ts";

const TASK = "task-1", REV = "a".repeat(64);
const ledger: Assertion[] = [
	{ id: "AF-1", tag: "test", text: "npm test passes", source: "s", status: "proven", evidence: "npm test: pass", evidenceTaskId: TASK, evidenceRevision: REV },
	{ id: "AF-2", tag: "manual", text: "the footer looks right", source: "s", status: "open" },
];
const verdict: GoalVerdictInput = { accepted: false, currentStage: "review", admissibleNextAction: "dispatch a reviewer",
	obligations: { risk: { status: "satisfied" }, acceptance: { status: "satisfied" }, review: { status: "open" }, plan: { status: "satisfied" } } };
const goal = (over: Partial<GoalRecord> = {}): GoalRecord => ({ ...createGoalRecord({ goalId: "g-1", taskId: TASK, condition: "ship it", source: { kind: "prompt", label: "human prompt" }, assertions: ledger, now: 0 }), ...over });

function harness(over: { goal?: GoalRecord; ledger?: Assertion[]; blocked?: string | null; answer?: "yes" | "no" } = {}) {
	const notes: Array<[string, string]> = [], requests: string[] = [], appended: any[] = [];
	const store = createGoalStore({ append: (_type, data) => appended.push(data), now: () => 1 });
	if (over.goal) store.commit(over.goal);
	appended.length = 0;
	let assertions = over.ledger ?? ledger, task = TASK;
	const controller = createGoalController({ store, taskId: () => task, assertions: () => assertions, language: () => "English",
		ask: async (id, question) => ({ details: { runtimeAsk: { requestId: id }, response: { kind: "selection", selections: [over.answer === "no" ? question.options[1] : question.options[0]] } } }),
		startWait() {}, endWait() {}, blocked: () => null, transitionBlocked: () => null, inFlight: () => null, openObligations: () => [], revision: () => REV,
		// The Hub records one transition and switches (goal-transition.ts); the fake switches only.
		beginTask: async input => { task = input.goal.taskId; assertions = input.assertions; store.adoptRecorded(input.goal); return { ok: true, goal: store.current()! }; },
		newTaskId: () => "task-2", leaseVerification() {}, newId: () => "req-1", now: () => 5 * 60000 });
	const ports: GoalCommandPorts = { store, controller, taskId: () => task, now: () => 5 * 60000,
		evaluate: () => evaluateGoal({ assertions, verdict, taskId: task, revision: REV }),
		requestFromOperator: condition => { requests.push(condition); }, resumeBlocked: () => over.blocked ?? null };
	const ctx = { ui: { notify: (message: string, level: string) => notes.push([level, message]) } } as never;
	return { run: (args: string) => handleGoalCommand(args, ctx, ports), notes, requests, appended, store };
}

test("parseGoalCommand reads status, the three controls, --ledger and a condition", () => {
	assert.deepEqual(parseGoalCommand(undefined), { kind: "status" });
	assert.deepEqual(parseGoalCommand("   "), { kind: "status" });
	for (const word of ["pause", "Resume", " CLEAR "]) assert.deepEqual(parseGoalCommand(word), { kind: word.trim().toLowerCase() });
	assert.deepEqual(parseGoalCommand("--ledger"), { kind: "ledger", condition: LEDGER_CONDITION });
	assert.deepEqual(parseGoalCommand("--ledger  tests are green "), { kind: "ledger", condition: "tests are green" });
	assert.deepEqual(parseGoalCommand("всички тестове минават"), { kind: "set", condition: "всички тестове минават" });
	assert.deepEqual(parseGoalCommand("pause the deploy until review is closed"), { kind: "set", condition: "pause the deploy until review is closed" });
	assert.deepEqual(parseGoalCommand("--ledgerx"), { kind: "set", condition: "--ledgerx" });
});

test("status shows the condition, every row with its glyph and the controls", () => {
	const text = goalStatusText(goal(), evaluateGoal({ assertions: ledger, verdict, taskId: TASK, revision: REV }), 5 * 60000);
	for (const line of ["◎ Hub goal · active · 2/4", 'Condition: "ship it"', "Source: your message in the Hub · confirmed 5m ago", "  ✓ AF-1  npm test passes", "  ? AF-2  the footer looks right", "  ✓ acceptance", "  ○ review", "Continuations: 0", "Pause: /af-goal pause · Clear: /af-goal clear"])
		assert.ok(text.split("\n").includes(line), `${line}\n---\n${text}`);
	const paused = goalStatusText(pausedGoal(goal(), "needs_human", "AF-2 needs your check.", 0), null, 0);
	assert.match(paused, /^◎ Hub goal · paused: needs you\n/);
	assert.match(paused, /Why: AF-2 needs your check\.\n/);
	assert.match(paused, /Resume: \/af-goal resume · Clear: \/af-goal clear$/);
	assert.match(goalStatusText(null, null, 0), /^No Hub goal is set\./);
	assert.doesNotMatch(goalStatusText(goal({ status: "cleared" }), null, 0), /Pause:|Resume:/);
	const stale = evaluateGoal({ assertions: [{ ...ledger[0], evidenceRevision: "b".repeat(64) }], verdict, taskId: TASK, revision: REV });
	assert.match(goalStatusText(goal(), stale, 0), /↻ AF-1  npm test passes \(revision changed\)/);
});

test("/af-goal <condition> hands the condition to the operator; the request asks for the ledger and propose_goal", async () => {
	const h = harness();
	await h.run("всички тестове минават");
	assert.deepEqual(h.requests, ["всички тестове минават"]);
	assert.match(h.notes[0][1], /sent to the operator/);
	const text = goalRequestText("all tests pass");
	assert.match(text, /^\[Hub goal request · \/af-goal\] The human set this completion condition: "all tests pass"\./);
	assert.match(text, /Draft its checklist as sourced assertions in set_assertions form \(id, tag, text, source\): keep current ledger rows that already express it unchanged \(they keep their proof\), otherwise new rows \(source: "\/af-goal";/);
	assert.match(text, /Then call propose_goal with this condition and that checklist; the human confirms condition and checklist once, and the goal starts a new task\./);
});

test("/af-goal --ledger asks the human directly and shows the result", async () => {
	const h = harness();
	await h.run("--ledger");
	assert.deepEqual([h.store.current()?.status, h.store.current()?.condition, h.store.current()?.source, h.store.current()?.taskId], ["active", LEDGER_CONDITION, { kind: "command", label: "/af-goal --ledger" }, "task-2"]);
	// The current ledger becomes the new task's checklist; AF-1 keeps its proof (same check, same revision).
	assert.match(h.notes[0][1], /^◎ Hub goal · active · 2\/4/);
	const empty = harness({ ledger: [] });
	await empty.run("--ledger");
	assert.deepEqual([empty.store.current(), empty.notes[0][0]], [null, "warning"]);
	assert.match(empty.notes[0][1], /ledger is empty.*\/af-goal <condition>/);
	const declined = harness({ answer: "no" });
	await declined.run("--ledger tests pass");
	assert.equal(declined.store.current(), null);
	assert.match(declined.notes[0][1], /declined/);
});

test("pause, resume and clear change only a live goal of the current task, and each is recorded", async () => {
	const h = harness({ goal: goal() });
	await h.run("pause");
	assert.deepEqual([h.store.current()?.status, h.store.current()?.pause], ["paused", { reason: "human", detail: "Paused with /af-goal pause." }]);
	await h.run("pause");
	assert.match(h.notes.at(-1)![1], /already paused \(paused by you\)/);
	await h.run("resume");
	assert.deepEqual([h.store.current()?.status, h.store.current()?.pause, h.store.current()?.unchangedTurns], ["active", undefined, 0]);
	await h.run("resume");
	assert.match(h.notes.at(-1)![1], /already active/);
	await h.run("clear");
	assert.equal(h.store.current()?.status, "cleared");
	assert.deepEqual(h.appended.map(e => e.status), ["paused", "active", "cleared"]);
	for (const word of ["pause", "resume", "clear"]) { await h.run(word); assert.match(h.notes.at(-1)![1], new RegExp(`No Hub goal to ${word}`)); }
	const foreign = harness({ goal: goal({ taskId: "task-0" }) });
	await foreign.run("clear");
	assert.deepEqual([foreign.store.current()?.status, foreign.appended.length], ["active", 0], "a goal of another task is not live here");
});

test("resume keeps the goal paused while a hold or a changed checklist needs something else first", async () => {
	const held = harness({ goal: pausedGoal(goal({ unchangedTurns: 2 }), "interrupted", "Esc", 0), blocked: "an interrupted operation awaits a recovery decision; inspect it with /af-recover." });
	await held.run("resume");
	assert.deepEqual([held.store.current()?.status, held.appended.length], ["paused", 0]);
	assert.match(held.notes.at(-1)![1], /stays paused: an interrupted operation awaits a recovery decision; inspect it with \/af-recover\./);
	const changed = harness({ goal: pausedGoal(goal(), "checklist_changed", "AF-2 was removed", 0) });
	await changed.run("resume");
	assert.deepEqual([changed.store.current()?.status, changed.appended.length], ["paused", 0]);
	assert.match(changed.notes.at(-1)![1], /Restore it, or confirm the new checklist with \/af-goal --ledger \(it keeps the condition\)/);
});

test("/af-goal is registered with completions for its controls", async () => {
	let registered: any;
	registerGoalCommand({ registerCommand: (name: string, options: unknown) => { registered = { name, ...(options as object) }; } } as never, {} as never);
	assert.equal(registered.name, "af-goal");
	assert.deepEqual(GOAL_COMMAND_COMPLETIONS.map(item => item.value), ["--ledger", "pause", "resume", "clear"]);
	assert.deepEqual(registered.getArgumentCompletions("re").map((item: any) => item.value), ["resume"]);
	assert.deepEqual(registered.getArgumentCompletions("").length, 4);
	assert.equal(registered.getArgumentCompletions("tests pass"), null);
});

test("/af-goal resume evaluates the goal at once; a refused resume does not", async () => {
	const kicked: string[] = [];
	const h = harness({ goal: pausedGoal(goal(), "operator_report", "The operator paused: blocked", 0) });
	const ports = { afterActivation: () => kicked.push("kick") };
	const ctx = { ui: { notify() {} } } as never;
	const live = h.store.current()!;
	await handleGoalCommand("resume", ctx, { store: h.store, controller: {} as never, taskId: () => TASK, evaluate: () => ({}) as never, requestFromOperator() {}, resumeBlocked: () => null, now: () => 1, ...ports });
	assert.deepEqual([h.store.current()?.status, kicked], ["active", ["kick"]]);
	const held = harness({ goal: live });
	await handleGoalCommand("resume", ctx, { store: held.store, controller: {} as never, taskId: () => TASK, evaluate: () => ({}) as never, requestFromOperator() {}, resumeBlocked: () => "a hold", now: () => 1, ...ports });
	assert.deepEqual([held.store.current()?.status, kicked.length], ["paused", 1]);
});

test("pause and clear take effect in memory when the journal refuses them; resume does not", async () => {
	for (const [word, status] of [["pause", "paused"], ["clear", "cleared"]] as const) {
		let fail = false;
		const store = createGoalStore({ append: () => { if (fail) throw new Error("disk full"); }, now: () => 1 });
		store.commit(goal());
		fail = true;
		const notes: string[] = [];
		await handleGoalCommand(word, { ui: { notify: (m: string) => notes.push(m) } } as never, { store, controller: {} as never, taskId: () => TASK, evaluate: () => ({}) as never, requestFromOperator: () => null, resumeBlocked: () => null, now: () => 2 });
		assert.equal(store.current()?.status, status, word);
		assert.match(notes[0], /held in memory for this session only/, word);
	}
	let fail = false;
	const store = createGoalStore({ append: () => { if (fail) throw new Error("disk full"); }, now: () => 1 });
	store.commit(pausedGoal(goal(), "human", "x", 0));
	fail = true;
	await handleGoalCommand("resume", { ui: { notify() {} } } as never, { store, controller: {} as never, taskId: () => TASK, evaluate: () => ({}) as never, requestFromOperator: () => null, resumeBlocked: () => null, now: () => 2 });
	assert.equal(store.current()?.status, "paused", "activation still needs the journal");
});

test("/af-goal <condition> reports a request that could not be sent", async () => {
	const notes: Array<[string, string]> = [];
	const ports = { store: createGoalStore({ append() {}, now: () => 1 }), controller: {} as never, taskId: () => TASK, evaluate: () => ({}) as never, resumeBlocked: () => null, now: () => 1,
		requestFromOperator: () => "Context compaction is running, so the request was not sent. Run /af-goal again when it finishes." };
	await handleGoalCommand("ship it", { ui: { notify: (m: string, l: string) => notes.push([l, m]) } } as never, ports);
	assert.deepEqual(notes, [["warning", "Context compaction is running, so the request was not sent. Run /af-goal again when it finishes."]]);
});

test("--ledger without a condition keeps the live goal's condition; with one it uses it", async () => {
	const conditions: string[] = [];
	const store = createGoalStore({ append() {}, now: () => 1 });
	store.commit(pausedGoal(goal({ condition: "ship the importer with green CI" }), "checklist_changed", "x", 1));
	const ports: GoalCommandPorts = { store, taskId: () => TASK, now: () => 1, evaluate: () => evaluateGoal({ assertions: ledger, verdict, taskId: TASK, revision: REV }),
		controller: { propose: async (input: { condition: string }) => { conditions.push(input.condition); return { status: "declined", message: "no" }; } } as never,
		requestFromOperator: () => null, resumeBlocked: () => null };
	const ctx = { ui: { notify() {} } } as never;
	await handleGoalCommand("--ledger", ctx, ports);
	await handleGoalCommand("--ledger tests are green", ctx, ports);
	store.reset();
	await handleGoalCommand("--ledger", ctx, ports);
	assert.deepEqual(conditions, ["ship the importer with green CI", "tests are green", LEDGER_CONDITION]);
});

test("resume after a checklist change works once the confirmed checklist is back", async () => {
	let assertions: Assertion[] = [{ ...ledger[0], text: "edited" }, ledger[1]];
	const notes: string[] = [];
	const store = createGoalStore({ append() {}, now: () => 1 });
	store.commit(pausedGoal(goal(), "checklist_changed", "x", 1));
	const ports: GoalCommandPorts = { store, controller: {} as never, taskId: () => TASK, now: () => 2, assertions: () => assertions,
		evaluate: () => evaluateGoal({ assertions, verdict, taskId: TASK, revision: REV }), requestFromOperator: () => null, resumeBlocked: () => null };
	const ctx = { ui: { notify: (message: string) => notes.push(message) } } as never;
	await handleGoalCommand("resume", ctx, ports);
	assert.equal(store.current()?.status, "paused");
	assert.match(notes.at(-1)!, /Restore it, or confirm the new checklist with \/af-goal --ledger \(it keeps the condition\)/);
	assertions = [...ledger, { id: "AF-3", tag: "test", text: "added later", source: "s", status: "open" }];
	await handleGoalCommand("resume", ctx, ports);
	assert.equal(store.current()?.status, "active", "restored rows plus an added one resume");
});

test("/af-goal status writes every dynamic field as one line", () => {
	const rows: Assertion[] = [{ id: "AF-1\u001b[2K", tag: "test", text: "first\nAF-9  forged row", source: "s", status: "open" }];
	const paused = pausedGoal(goal({ condition: "ship it" }), "needs_human", "waiting on AF-1\nforged: line", 1);
	const text = goalStatusText(paused, evaluateGoal({ assertions: rows, verdict, taskId: TASK, revision: REV }), 2);
	assert.doesNotMatch(text, /\u001b/);
	assert.ok(!text.split("\n").some(line => line.startsWith("forged") || /^\s*\S\s+AF-9/.test(line)), "no forged lines");
	assert.match(text, /AF-1 {2}first AF-9 forged row/);
	assert.match(text, /^Why: waiting on AF-1 forged: line$/m);
});
