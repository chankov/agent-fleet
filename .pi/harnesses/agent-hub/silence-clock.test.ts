import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { holdForHuman, humanWaitOpen, noteActivity, silenceMinutes, watchActivity, watchHolds } from "./silence-clock.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("activity reaches every watcher of any of its keys, until they unsubscribe", () => {
	const seen: string[] = [];
	const stopA = watchActivity(["agent-a", "dispatch-a"], () => seen.push("a"));
	const stopB = watchActivity(["dispatch-a"], () => seen.push("b"));
	noteActivity("dispatch-a"); noteActivity("agent-a"); noteActivity("other"); noteActivity(undefined);
	assert.deepEqual(seen, ["a", "b", "a"]);
	stopA(); stopB();
	noteActivity("dispatch-a");
	assert.deepEqual(seen, ["a", "b", "a"]);
});

test("a human wait is open until each of its releases ran once; a release counts as activity", () => {
	let activity = 0;
	const stop = watchActivity(["agent-h"], () => activity++);
	const first = holdForHuman("agent-h"), second = holdForHuman("agent-h");
	assert.equal(humanWaitOpen(["agent-h"]), true);
	first(); first();
	assert.equal(humanWaitOpen(["agent-h"]), true, "a second open wait keeps the clock stopped");
	second();
	assert.equal(humanWaitOpen(["agent-h", "x"]), false);
	assert.equal(activity, 2);
	stop();
	assert.equal(humanWaitOpen([]), false);
	holdForHuman(undefined)();
});

test("a hold watcher sees each wait open and end for its keys, so a delegate's clock can be held too", () => {
	const seen: boolean[] = [];
	const stop = watchHolds(["spec-a", "dispatch-a"], open => seen.push(open));
	const one = holdForHuman("spec-a"), two = holdForHuman("dispatch-a");
	holdForHuman("someone-else")();
	one(); two();
	stop();
	holdForHuman("spec-a")();
	assert.deepEqual(seen, [true, true, true, false], "open, open, still open after the first release, closed after the second; nothing after unsubscribe");
});

test("the stop message names whole minutes plainly", () => {
	assert.deepEqual([silenceMinutes(15 * 60_000), silenceMinutes(90_000)], ["15", "1.5"]);
});

test("wiring: every human approval path holds the clock for the child it decides for, and helper events count", () => {
	// Damage-Control access escalation: the queue and the dialog, keyed by the child's agent id.
	const access = source("./access-approval.ts");
	assert.match(access, /const releaseSilence = holdForHuman\(agent\);\n\t\tconst ask = askQueue\.run\(/);
	assert.match(access, /void ask\.finally\(\(\) => \{ releaseSilence\(\);/);
	// System 1 damage-guard hold: the human decides inside approval.request, keyed by the owner (dispatch) id.
	assert.match(source("./damage-guard-hub.ts"), /const releaseSilence=holdForHuman\(owner\.owner\);\n  let result;try\{result=await approval\.request\(action,event\.input,context\.signal\);\}finally\{releaseSilence\(\);\}/);
	// A delegated helper's event is activity for the specialist's dispatch.
	assert.match(source("./dispatch-observability.ts"), /noteActivity\(state\.dispatchId\);/);
	// The clocks listen on both ids: the agent id (access escalation) and the dispatch/owner id (damage guard, helpers).
	assert.match(source("./dispatch-native-spawn.ts"), /silence: \{ ms: turnBudget\.silenceMs, keys: \[run\.agentKey, run\.dispatchId\] \}/);
	assert.match(source("./research/spawn-run.ts"), /silence: \{ ms: deps\.budget\.currentBudget\(\)\.silenceMs, keys: \[`research-r\$\{state\.id\}`, ownerId\] \}/);
	assert.match(source("./dispatch-native.ts"), /state\.dispatchId = dispatchId;/);
	// No child of the Hub keeps a turn deadline; the Hub's own short model calls do.
	for (const file of ["./dispatch-native-spawn.ts", "./research/spawn-run.ts", "./dispatch-native-prepare.ts", "./delegate.ts"]) assert.doesNotMatch(source(file), /turnDeadlineMs:/, file);
	assert.match(source("./dispatch-coms.ts"), /turnDeadlineMs: 60_000/);
});
