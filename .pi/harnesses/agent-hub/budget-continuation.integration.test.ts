import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Continuation quotas were removed (2026-10-15): usage stays visible, the watchdog
// supervises repeated work, and no path asks the human to renew a budget.
const indexSource = fs.readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const budgetSource = fs.readFileSync(new URL("./context/budgets.ts", import.meta.url), "utf8");
const dispatchExecutionSource = fs.readFileSync(new URL("./tools/dispatch-execution.ts", import.meta.url), "utf8");
const noProgressSource = fs.readFileSync(new URL("./no-progress.ts", import.meta.url), "utf8");
const source = `${indexSource}\n${budgetSource}\n${dispatchExecutionSource}\n${noProgressSource}`;

test("dispatch, research and flow paths carry no continuation quota or budget confirmation", () => {
	assert.doesNotMatch(source, /checkTurnBudget|checkTaskBudget|remainingTaskResearch|checkReviewRoundCap|orchestratorTurnBudget/);
	assert.doesNotMatch(source, /budgetRecovery|continueTaskBudgetWindow|renewTurnBudgetWindow|af-budget-continue|agent-hub-budget-continuation/);
});

test("compaction cannot reset or manufacture a recovery decision", () => {
	const start = indexSource.indexOf('pi.on("session_compact"');
	const end = indexSource.indexOf('\n\tpi.on("input"', start);
	assert.ok(start >= 0 && end > start);
	const body = indexSource.slice(start, end);
	assert.doesNotMatch(body, /confirmOneUseRetry|authorize\(/);
});
