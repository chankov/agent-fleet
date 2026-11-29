import test from "node:test";
import assert from "node:assert/strict";
import type { Assertion } from "./context/assertions-artifacts.ts";
import { createGoalRecord, pausedGoal, type GoalRecord } from "./goal.ts";
import { createGoalStore, GOAL_ENTRY, parseGoalRecord, restoreGoal } from "./goal-runtime.ts";

const TASK = "task-1";
const ledger: Assertion[] = [{ id: "AF-1", tag: "test", text: "npm test passes", source: "user request", status: "open" }];
const goal = (over: Partial<GoalRecord> = {}): GoalRecord => ({ ...createGoalRecord({ goalId: "g-1", taskId: TASK, condition: "  all tests pass  ", source: { kind: "command", label: "/af-goal" }, assertions: ledger, now: 100 }), ...over });
const entry = (data: unknown) => ({ type: "custom", customType: GOAL_ENTRY, data });

function store(fail = false) {
	const appended: Array<{ type: string; data: any }> = [];
	const s = createGoalStore({ append: (type, data) => { if (fail) throw new Error("disk full"); appended.push({ type, data }); }, now: () => 500 });
	return { s, appended };
}

test("createGoalRecord starts active over the confirmed ledger", () => {
	const g = goal();
	assert.deepEqual([g.status, g.condition, g.confirmedIds, g.continuations, g.unchangedTurns, g.lastFingerprint], ["active", "all tests pass", ["AF-1"], 0, 0, null]);
	assert.match(g.checklistDigest, /^[a-f0-9]{64}$/);
	assert.equal(createGoalRecord({ goalId: "g", taskId: TASK, condition: "x".repeat(5000), source: { kind: "prompt", label: "" }, assertions: [], now: 1 }).condition.length, 4000);
});

test("parseGoalRecord accepts a valid record and rejects malformed ones", () => {
	assert.deepEqual(parseGoalRecord(goal()), goal());
	assert.deepEqual(parseGoalRecord(pausedGoal(goal(), "interrupted", "Esc", 200))?.pause, { reason: "interrupted", detail: "Esc" });
	const bad: Array<[string, unknown]> = [
		["schema", { ...goal(), schema: "agent-fleet.goal/v0" }],
		["empty condition", { ...goal(), condition: "" }],
		["source kind", { ...goal(), source: { kind: "hermes", label: "x" } }],
		["duplicate ids", { ...goal(), confirmedIds: ["AF-1", "AF-1"] }],
		["digest", { ...goal(), checklistDigest: "abc" }],
		["status", { ...goal(), status: "done" }],
		["paused without a reason", { ...goal(), status: "paused" }],
		["a reason while active", { ...goal(), pause: { reason: "interrupted", detail: "" } }],
		["pause reason", { ...goal(), status: "paused", pause: { reason: "tired", detail: "" } }],
		["negative count", { ...goal(), continuations: -1 }],
		["fractional count", { ...goal(), unchangedTurns: 1.5 }],
		["fingerprint", { ...goal(), lastFingerprint: "nope" }],
		["array", [goal()]],
		["null", null],
	];
	for (const [name, value] of bad) assert.equal(parseGoalRecord(value), null, name);
});

test("restoreGoal reads only the latest entry, for the same task", () => {
	const older = entry(goal({ status: "achieved" })), latest = entry(goal({ goalId: "g-2" }));
	assert.equal(restoreGoal([], TASK, 1).status, "none");
	assert.equal(restoreGoal([{ type: "custom", customType: "other", data: goal() }], TASK, 1).status, "none");
	assert.equal(restoreGoal([older, latest], TASK, 1).goal?.goalId, "g-2");
	const corrupt = restoreGoal([entry(goal()), entry({ schema: "agent-fleet.goal/v1" })], TASK, 1);
	assert.deepEqual([corrupt.status, corrupt.goal], ["corrupt", null], "no fallback to an older entry");
	assert.match(corrupt.diagnostic ?? "", /not restored|no goal was restored/);
	const foreign = restoreGoal([entry(goal({ taskId: "task-0" }))], TASK, 1);
	assert.deepEqual([foreign.status, foreign.goal], ["foreign_task", null]);
});

test("an active goal comes back paused; other statuses come back unchanged", () => {
	const resumed = restoreGoal([entry(goal())], TASK, 900);
	assert.deepEqual([resumed.goal?.status, resumed.goal?.pause?.reason, resumed.goal?.updatedAt, resumed.pausedOnResume], ["paused", "session_resumed", 900, true]);
	for (const status of ["achieved", "cleared", "superseded"] as const) {
		const restored = restoreGoal([entry(goal({ status }))], TASK, 900);
		assert.deepEqual([restored.goal?.status, restored.goal?.updatedAt, restored.pausedOnResume], [status, 100, undefined], status);
	}
	const paused = restoreGoal([entry(pausedGoal(goal(), "needs_human", "AF-4", 200))], TASK, 900);
	assert.deepEqual([paused.goal?.pause?.reason, paused.pausedOnResume], ["needs_human", undefined]);
});

test("commit persists before it adopts; a failed append changes nothing", () => {
	const ok = store();
	const result = ok.s.commit(goal());
	assert.equal(result.ok, true);
	assert.deepEqual(ok.appended.map(e => [e.type, e.data.goalId]), [[GOAL_ENTRY, "g-1"]]);
	assert.equal(ok.s.current()?.goalId, "g-1");
	const failing = store(true);
	const refused = failing.s.commit(goal());
	assert.equal(refused.ok, false);
	assert.match(refused.ok ? "" : refused.message, /could not be saved.*disk full.*Nothing was recorded/);
	assert.equal(failing.s.current(), null);
	assert.equal(ok.s.commit({ ...goal(), status: "nope" } as never).ok, false, "an invalid record is refused before the journal");
	assert.equal(ok.appended.length, 1);
});

test("commit stores a copy the caller cannot mutate", () => {
	const { s } = store(), g = goal();
	s.commit(g);
	g.confirmedIds.push("AF-9"); g.source.label = "changed";
	assert.deepEqual([s.current()?.confirmedIds, s.current()?.source.label], [["AF-1"], "/af-goal"]);
});

test("restore pauses an active goal once and records it; a refused record still pauses", () => {
	const { s, appended } = store();
	assert.equal(s.restore([entry(goal())], TASK), null);
	assert.deepEqual([s.current()?.status, s.current()?.pause?.reason], ["paused", "session_resumed"]);
	assert.deepEqual(appended.map(e => e.data.status), ["paused"]);
	s.restore([entry(goal()), entry(appended[0].data)], TASK);
	assert.equal(appended.length, 1, "a goal that is already paused is not recorded again");
	const failing = store(true);
	failing.s.restore([entry(goal())], TASK);
	assert.deepEqual([failing.s.current()?.status, failing.s.current()?.pause?.reason], ["paused", "session_resumed"]);
});

test("restore clears the live goal on none, foreign or corrupt, and reset clears it", () => {
	const { s } = store();
	s.commit(goal());
	assert.equal(s.restore([], TASK), null);
	assert.equal(s.current(), null);
	s.commit(goal());
	assert.equal(s.restore([entry(goal({ taskId: "task-0" }))], TASK), null);
	assert.equal(s.current(), null);
	assert.match(s.restore([entry({})], TASK) ?? "", /unreadable/);
	assert.equal(s.current(), null);
	s.commit(goal());
	s.reset();
	assert.equal(s.current(), null);
});

// ── Proposal and confirmation (PLAN-af-goal task 4) ─────────────────────────

import { createGoalController, goalQuestion, isLiveGoal, type GoalControllerPorts } from "./goal-runtime.ts";
import { checklistDigest } from "./goal.ts";

type Answer = "yes" | "no" | "cancel" | "wrong-id" | "throw" | "hang";
function harness(over: { answer?: Answer; ledger?: Assertion[]; language?: string; blocked?: { reason: string; message: string } | null; failAppend?: boolean } = {}) {
	const asked: Array<{ id: string; question: any }> = [], waits: string[] = [];
	let task = TASK, ledgerNow = over.ledger ?? ledger, leases = 0, ids = 0, release: (() => void) | null = null;
	const during: Array<() => void> = [];
	const { s, appended } = store(over.failAppend);
	const ports: GoalControllerPorts = {
		store: s, taskId: () => task, assertions: () => ledgerNow, language: () => over.language ?? "English",
		async ask(id, question, _ctx, signal) {
			asked.push({ id, question });
			for (const fn of during.splice(0)) fn();
			const answer = over.answer ?? "yes";
			if (answer === "throw") throw new Error("ui gone");
			if (answer === "hang") await new Promise<void>((resolve, reject) => { release = resolve; signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); });
			if (answer === "cancel") return { details: { cancelled: true, runtimeAsk: { requestId: id } } };
			const option = answer === "no" ? question.options[1] : question.options[0];
			return { details: { runtimeAsk: { requestId: answer === "wrong-id" ? "other" : id }, response: { kind: "selection", selections: [option] } } };
		},
		startWait: id => waits.push(`start:${id}`), endWait: (id, same) => waits.push(`end:${id}:${same}`),
		blocked: () => over.blocked ?? null, leaseVerification: () => { leases++; },
		newId: () => `req-${++ids}`, now: () => 700,
	};
	return { controller: createGoalController(ports), s, appended, asked, waits, during, leases: () => leases,
		setTask: (id: string) => { task = id; }, setLedger: (next: Assertion[]) => { ledgerNow = next; }, release: () => release?.() };
}
const ctx = {} as never;

test("an empty ledger is refused with no_checklist and leases the ledger tools; nothing is asked", async () => {
	const h = harness({ ledger: [] });
	const result = await h.controller.propose({ condition: "tests pass", source: { kind: "prompt", label: "human prompt" } }, ctx);
	assert.deepEqual([result.status, "reason" in result && result.reason], ["refused", "no_checklist"]);
	assert.match("message" in result ? result.message : "", /set_assertions.*propose_goal again/);
	assert.deepEqual([h.leases(), h.asked.length, h.s.current()], [1, 0, null]);
});

test("an empty condition, a process hold and a pending question are refused without asking", async () => {
	assert.equal((await harness().controller.propose({ condition: "  ", source: { kind: "prompt", label: "" } }, ctx) as any).reason, "empty_condition");
	const held = harness({ blocked: { reason: "task_transition_pending", message: "bind the task first." } });
	const refused = await held.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx);
	assert.deepEqual([(refused as any).reason, held.asked.length], ["task_transition_pending", 0]);
	const hanging = harness({ answer: "hang" });
	const first = hanging.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(hanging.controller.pending(), true);
	assert.equal((await hanging.controller.propose({ condition: "y", source: { kind: "prompt", label: "" } }, ctx) as any).reason, "confirmation_pending");
	hanging.release();
	assert.equal((await first).status, "activated");
	assert.equal(hanging.asked.length, 1);
});

test("one question with two options shows condition, source and checklist", async () => {
	const h = harness();
	await h.controller.propose({ condition: "all tests pass", source: { kind: "prompt", label: "human prompt" } }, ctx);
	assert.equal(h.asked.length, 1);
	const { id, question } = h.asked[0];
	assert.deepEqual(question.options, ["Yes — pursue this goal", "No"]);
	assert.deepEqual([question.allowMultiple, question.allowFreeform, question.allowComment], [false, false, false]);
	for (const part of ['Condition: "all tests pass"', "Source: your message in the Hub", "- AF-1 (test) npm test passes", "acceptance and review", "Only you can pause, resume or clear it", `goal-request:${id}`]) assert.ok(question.context.includes(part), part);
	assert.deepEqual(h.waits, [`start:${id}`, `end:${id}:true`]);
	const bg = goalQuestion({ condition: "x", source: { kind: "command", label: "/af-goal" }, assertions: ledger, replaces: null, requestId: "r", language: "Bulgarian" });
	assert.deepEqual(bg.options, ["Да — преследвай този goal", "Не"]);
	assert.match(bg.context, /Източник: \/af-goal/);
});

test("only a correlated yes for the same task and checklist activates the goal", async () => {
	const yes = harness();
	const activated = await yes.controller.propose({ condition: " all tests pass ", source: { kind: "prompt", label: "human prompt" } }, ctx);
	assert.equal(activated.status, "activated");
	const live = yes.s.current()!;
	assert.deepEqual([live.status, live.condition, live.taskId, live.confirmedIds, live.checklistDigest, live.goalId, live.confirmedAt], ["active", "all tests pass", TASK, ["AF-1"], checklistDigest(ledger), yes.asked[0].id, 700]);
	assert.deepEqual(yes.appended.map(e => e.data.status), ["active"]);
	for (const answer of ["no", "cancel", "wrong-id", "throw"] as const) {
		const h = harness({ answer });
		const result = await h.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx);
		assert.equal(result.status, answer === "no" ? "declined" : "cancelled", answer);
		assert.deepEqual([h.s.current(), h.appended.length], [null, 0], answer);
	}
});

test("an abort, a task change or a checklist change while asking cancels", async () => {
	const aborted = harness({ answer: "hang" }), controller = new AbortController();
	const pending = aborted.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx, controller.signal);
	await new Promise(resolve => setImmediate(resolve));
	controller.abort();
	assert.equal((await pending).status, "cancelled");
	const moved = harness(); moved.during.push(() => moved.setTask("task-2"));
	assert.equal((await moved.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx)).status, "cancelled");
	assert.deepEqual(moved.waits.at(-1)?.endsWith(":false"), true, "the wait is not charged to the new task");
	const edited = harness(); edited.during.push(() => edited.setLedger([{ ...ledger[0], text: "npm test passes twice" }]));
	assert.equal((await edited.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx)).status, "cancelled");
	const proven = harness(); proven.during.push(() => proven.setLedger([{ ...ledger[0], status: "proven", evidence: "npm test: pass", evidenceTaskId: TASK, evidenceRevision: "a".repeat(64) }]));
	assert.equal((await proven.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx)).status, "activated", "a status change is not a checklist change");
	assert.equal(edited.s.current(), null);
});

test("a new goal names the one it replaces; no keeps the old goal", async () => {
	const h = harness();
	await h.controller.propose({ condition: "first", source: { kind: "prompt", label: "" } }, ctx);
	const second = await h.controller.propose({ condition: "second", source: { kind: "prompt", label: "" } }, ctx);
	assert.ok(h.asked[1].question.context.includes('This replaces the current goal: "first"'));
	assert.deepEqual([second.status, second.status === "activated" && second.replaced?.condition, h.s.current()?.condition], ["activated", "first", "second"]);
	const keep = harness();
	await keep.controller.propose({ condition: "first", source: { kind: "prompt", label: "" } }, ctx);
	const answers: Answer[] = ["no"];
	const declining = createGoalController({ store: keep.s, taskId: () => TASK, assertions: () => ledger, language: () => "English",
		ask: async (id, question) => ({ details: { runtimeAsk: { requestId: id }, response: { kind: "selection", selections: [answers[0] === "no" ? question.options[1] : question.options[0]] } } }),
		startWait() {}, endWait() {}, blocked: () => null, leaseVerification() {}, newId: () => "req-x", now: () => 1 });
	assert.equal((await declining.propose({ condition: "second", source: { kind: "prompt", label: "" } }, ctx)).status, "declined");
	assert.equal(keep.s.current()?.condition, "first");
	assert.equal(isLiveGoal(keep.s.current()), true);
});

test("a journal failure after yes refuses and keeps no goal", async () => {
	const h = harness({ failAppend: true });
	const result = await h.controller.propose({ condition: "x", source: { kind: "prompt", label: "" } }, ctx);
	assert.deepEqual([result.status, (result as any).reason, h.s.current()], ["refused", "goal_persistence_failed", null]);
});
