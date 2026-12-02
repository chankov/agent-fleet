import assert from "node:assert/strict";
import test from "node:test";
import { ATTACH_IMPORT_ENTRY, attachAlreadyImported, attachStateEntries } from "./attach-import.ts";
import { GOAL_ENTRY, restoreGoal } from "./goal-runtime.ts";
import { createGoalRecord } from "./goal.ts";

const line = (row: object) => JSON.stringify(row);

test("an attach carries the Hub's state entries over, in order, and leaves the rest with their journal", () => {
	const goal = createGoalRecord({ goalId: "g1", taskId: "task-1", condition: "history shows the operator", source: { kind: "prompt", label: "human prompt" }, assertions: [{ id: "AF-1", tag: "test", text: "npm test passes", source: "plan", status: "open" } as never], now: 1 });
	const journal = [
		line({ type: "session", id: "first" }),
		line({ type: "custom", customType: "agent-hub-process-state", data: { risk: "low" } }),
		"{ a torn line",
		line({ type: "custom", customType: "agent-hub-durable-submission", data: { requestId: "r1" } }),
		line({ type: "custom_message", customType: "hub-durable-result", content: "answer" }),
		line({ type: "custom", customType: "coms-log", data: {} }),
		line({ type: "custom", customType: GOAL_ENTRY, data: goal }),
		line({ type: "custom", customType: ATTACH_IMPORT_ENTRY, data: { from: "older.jsonl" } }),
		"",
	].join("\n");
	const entries = attachStateEntries(journal);
	assert.deepEqual(entries.map(entry => entry.customType), ["agent-hub-process-state", GOAL_ENTRY]);
	// What the new journal then holds is what the ordinary restore reads: the goal survives the attach.
	const copied = entries.map(entry => ({ type: "custom", ...entry }));
	const restored = restoreGoal(copied, "task-1", 2);
	assert.equal(restored.goal?.goalId, "g1");
	assert.equal(restored.goal?.condition, "history shows the operator");
	assert.equal(attachAlreadyImported(copied, "first.jsonl"), false);
	assert.equal(attachAlreadyImported([...copied, { type: "custom", customType: ATTACH_IMPORT_ENTRY, data: { from: "first.jsonl" } }], "first.jsonl"), true);
	assert.deepEqual(attachStateEntries(""), []);
});
