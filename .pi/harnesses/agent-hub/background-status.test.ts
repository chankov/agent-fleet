import test from "node:test";
import assert from "node:assert/strict";
import { observeDispatch, recordResult, requestStop, treeEnded, type Progress } from "./background-status.ts";

test("status distinguishes activity from progress and rejects reused dispatch state", () => {
	const progress: Progress = {};
	recordResult(progress, "read", false, 1);
	recordResult(progress, "grep", true, 2);
	recordResult(progress, "grep", true, 3);
	const state = { def: { name: "editor" }, dispatchId: "a", progress };
	assert.deepEqual(observeDispatch(state, "b"), { dispatchId: "b", status: "unknown" });
	assert.deepEqual(observeDispatch(state, "a").lastSuccess, { tool: "read", at: 1 });
	assert.equal(observeDispatch(state, "a").consecutiveFailures, 2);
	progress.waitingApproval = true;
	assert.equal(observeDispatch(state, "a").status, "awaiting_approval");
});


test("stop targets only the owned run, is idempotent and needs tree evidence", () => {
	const make = () => ({ run: new AbortController(), stopped: false, current: () => true });
	const first = make(), second = make();
	const agents = new Map([["12345678", first], ["abcdef01", second]]);
	assert.equal(requestStop(agents, "editor"), "unknown");
	first.current = () => false;
	assert.equal(requestStop(agents, "12345678"), "unknown");
	first.current = () => true;
	assert.equal(requestStop(agents, "12345678"), "stopping");
	assert.equal(requestStop(agents, "12345678"), "stopping");
	assert.ok(first.run.signal.aborted);
	assert.ok(!second.run.signal.aborted);
	assert.equal(treeEnded({ launched: true, closeSeen: true, groupGone: false }), false);
	assert.equal(treeEnded(undefined), false);
	assert.equal(treeEnded({ launched: true, closeSeen: true, groupGone: true }), true);
});

test("an outstanding stop remains visible across revisions without cancelling another task", () => {
	const agent = { run: new AbortController(), current: () => false, stopped: true, unconfirmed: false };
	const agents = new Map([["12345678", agent]]);
	assert.equal(requestStop(agents, "12345678"), "stopping");
	agent.unconfirmed = true;
	assert.equal(requestStop(agents, "12345678"), "termination_unconfirmed");
	assert.equal(agent.run.signal.aborted, false);
});
