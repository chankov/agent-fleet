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
