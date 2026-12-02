// The one automatic retry a confirmed goal grants (goal-retry.ts, PHILOSOPHY.md 2026-11-30).
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindRetryAdmission, carryRetryAdmission, goalRetryEligibility, goalRetryInstruction, recoveryHold, retryAdmitted, retryWidens } from "./goal-retry.ts";
import { createNoProgressGuard, withNoProgress } from "./no-progress.ts";
import { createRecoverState } from "./recover-state.ts";
import { goalContinuationText } from "./goal.ts";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const stopped = (extra: Record<string, unknown> = {}) => ({
	status: "error", exitCode: 124, termination: { reason: "silence_timeout", confirmed: true, escalated: false },
	lifecycle: { launched: true, closeSeen: true, groupGone: true }, inspectionOnly: true, ...extra,
});

test("eligibility needs a watchdog stop, the whole process tree ended and an attempt that could change nothing", () => {
	assert.deepEqual(goalRetryEligibility(stopped()), { eligible: true, stop: "silence_timeout" });
	assert.deepEqual(goalRetryEligibility(stopped({ termination: { reason: "drift_stop" }, exitCode: 125 })), { eligible: true, stop: "drift_stop" });
	const refused = (details: unknown) => { const verdict = goalRetryEligibility(details); assert.equal(verdict.eligible, false); return (verdict as { reason: string }).reason; };
	assert.match(refused(stopped({ termination: { reason: "cancelled" } })), /a human stopped it/);
	assert.match(refused(stopped({ termination: null })), /watchdog did not stop it/);
	assert.match(refused(stopped({ pending: true })), /pending/);
	for (const lifecycle of [{ launched: true, closeSeen: true }, { launched: true, closeSeen: true, groupGone: false }, { launched: true, closeSeen: false, groupGone: true }, null])
		assert.match(refused(stopped({ lifecycle })), /process tree is not proven/, JSON.stringify(lifecycle));
	assert.match(refused(stopped({ inspectionOnly: false })), /cannot be verified/);
	assert.match(refused(stopped({ inspectionOnly: undefined })), /cannot be verified/);
	assert.match(refused(undefined), /watchdog did not stop it/);
});

test("a retry is within the original only when it narrows scope and deliverables and keeps the mode", () => {
	const original = { scope: ["src", "docs/a.md"], deliverables: ["docs/report.md", "notes.md"] };
	assert.equal(retryWidens(original, { scope: ["src/parser"], deliverables: ["docs/report.md"] }), null);
	assert.equal(retryWidens(original, { scope: ["docs/a.md"], deliverables: [] }), null);
	assert.match(retryWidens(original, { scope: ["src", "lib"], deliverables: [] })!, /scope outside the original: lib/);
	assert.match(retryWidens(original, { scope: ["srcx"], deliverables: [] })!, /scope outside/);
	assert.match(retryWidens(original, { scope: [], deliverables: [] })!, /drops the original scope/);
	assert.match(retryWidens(original, { scope: ["src"], deliverables: ["other.md"] })!, /deliverables outside the original: other\.md/);
	assert.match(retryWidens(original, { scope: ["src"], deliverables: [], scopeMode: "create" })!, /create files/);
	assert.equal(retryWidens({ ...original, scopeMode: "create" }, { scope: ["src"], deliverables: [], scopeMode: "create" }), null);
	assert.match(retryWidens(original, { scope: ["src"], deliverables: [], reviewMode: "run-checks" })!, /review mode/);
	assert.equal(retryWidens(original, { scope: ["src"], deliverables: [], reviewMode: "changes" }), null);
	assert.match(retryWidens({ ...original, reviewMode: "private-config-current-state", privateFiles: ["a"] }, { scope: ["src"], deliverables: [], reviewMode: "private-config-current-state", privateFiles: ["a", "b"] })!, /private configuration/);
	// A glob root matches only itself; a whole-repository root contains everything.
	assert.match(retryWidens({ scope: ["src/*.ts"], deliverables: [] }, { scope: ["src/*.ts/x"], deliverables: [] })!, /scope outside/);
	assert.equal(retryWidens({ scope: ["src/*.ts"], deliverables: [] }, { scope: ["src/*.ts"], deliverables: [] }), null);
	// Containment follows the scope gate's glob matching: a narrower glob or a file under a glob stays inside.
	assert.equal(retryWidens({ scope: ["src/**"], deliverables: [] }, { scope: ["src/a/**", "src/b.ts"], deliverables: [] }), null);
	assert.match(retryWidens({ scope: ["src/**"], deliverables: [] }, { scope: ["**"], deliverables: [] })!, /scope outside/);
	// Containment is proved, not read from the spelling: src/** reaches src/a/b, which src/* does not.
	assert.match(retryWidens({ scope: ["src/*"], deliverables: [] }, { scope: ["src/**"], deliverables: [] })!, /scope outside the original: src\/\*\*/);
	assert.match(retryWidens({ scope: ["src/*.ts"], deliverables: [] }, { scope: ["src/a.ts"], deliverables: [] })!, /scope outside/, "unprovable containment is refused");
	assert.equal(retryWidens({ scope: ["."], deliverables: [] }, { scope: ["anything/here"], deliverables: [] }), null);
	// An unrestricted original (no scope) admits any narrower scope.
	assert.equal(retryWidens({ scope: [], deliverables: [] }, { scope: ["lib"], deliverables: [] }), null);
});

test("the grant event names the goal; an unknown source or a goal without the source is invalid history", () => {
	const start = { type: "start", operationId: "op", attemptId: "a1", taskId: "t", contract: "c", executor: "e", dispatchId: "d1" } as const;
	const base = [start, { type: "failure", operationId: "op", attemptId: "a1", category: "indeterminate" }, { type: "settled", operationId: "op", attemptId: "a1", evidence: "runtime" }] as any[];
	assert.equal(createRecoverState([...base, { type: "grant", operationId: "op", attemptId: "a1", nonce: "n", source: "goal", goalId: "g-1" }]).inspect("op")?.grantGoalId, "g-1");
	assert.equal(createRecoverState([...base, { type: "grant", operationId: "op", attemptId: "a1", nonce: "n" }]).inspect("op")?.grantGoalId, undefined);
	for (const bad of [{ source: "goal" }, { source: "goal", goalId: " " }, { source: "model", goalId: "g" }, { goalId: "g" }])
		assert.throws(() => createRecoverState([...base, { type: "grant", operationId: "op", attemptId: "a1", nonce: "n", ...bad }]), /Invalid recovery history/, JSON.stringify(bad));
});

function workspace(t: TestContext): string {
	const cwd = mkdtempSync(join(tmpdir(), "goal-retry-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q", cwd]);
	writeFileSync(join(cwd, "a.ts"), "a");
	return cwd;
}

/** One stopped specialist under a goal, run through the production guard wrapper. */
function harness(cwd: string, options: { goal?: string | null; details?: Record<string, unknown>[]; persist?: (type: string, data: unknown) => void } = {}) {
	const guard = createNoProgressGuard(options.persist);
	const tasks: string[] = [];
	let n = 0;
	const d: any = { noProgress: guard, artifacts: { loadInputArtifacts: () => [] }, ...(options.goal === undefined ? { activeGoalId: () => "goal-1" } : options.goal === null ? {} : { activeGoalId: () => options.goal }) };
	const run = withNoProgress(d, "dispatch", async (_id, params: any) => {
		tasks.push(params.task);
		const details = options.details?.[n] ?? stopped();
		n++;
		return { content: [{ type: "text", text: "child output" }], details: { dispatchId: `physical-${n}`, ...details } };
	});
	const call = (params: Record<string, unknown>) => run(`call-${n}`, { agent: "reviewer", task: "inspect the parser", scope: ["src", "a.ts"], deliverables: [], ...params } as any, undefined, undefined, { cwd } as any);
	return { guard, call, tasks, launches: () => n };
}
const text = (result: any) => result.content.map((item: any) => item.text).join("\n");

test("a narrower, reworded retry consumes the goal's one grant on the original operation; a third try is refused", async t => {
	const cwd = workspace(t);
	const h = harness(cwd);
	const first = await h.call({});
	const op = h.guard.byDispatch("physical-1")!;
	assert.match(text(first), new RegExp(`Automatic retry authorized once by the confirmed goal for operation ${op.operationId} \\(reviewer; it was silent`));
	assert.deepEqual((first.details as any).goalRetry, { granted: true, operationId: op.operationId, goalId: "goal-1" });
	assert.equal(h.guard.inspect(op.operationId)?.grantGoalId, "goal-1");
	assert.equal(h.guard.goalRetry(op.operationId)?.agent, "reviewer");
	// The goal does not wait for a human while its retry is pending; recovery still sees the operation.
	assert.deepEqual(h.guard.recoverableOperations(true), []);
	assert.equal(recoveryHold(h.guard), null, "the goal keeps running while its retry waits");
	assert.equal(h.guard.hasRecoverableOperations(), true);

	const second = await h.call({ task: `RETRY_OF: ${op.operationId}\nOnly look at the tokenizer this time.`, scope: ["src/tokenizer"] });
	assert.equal(h.launches(), 2);
	assert.equal(h.tasks[1], "Only look at the tokenizer this time.", "the child never sees the RETRY_OF line");
	const after = h.guard.inspect(op.operationId)!;
	assert.equal(after.attempts.length, 2, "the retry is a new attempt of the same operation");
	assert.equal(h.guard.byDispatch("physical-2")?.operationId, op.operationId);
	assert.equal(h.guard.goalRetry(op.operationId), null, "the grant is consumed");
	// It stopped again: no second grant, and the goal now waits for /af-recover with the reason.
	assert.match(text(second), /the one retry of operation .* was already used/);
	assert.deepEqual([(second.details as any).goalRetry.granted, (second.details as any).goalRetry.reason], [false, "retry_already_used"]);
	assert.deepEqual(h.guard.recoverableOperations(true), [{ operationId: op.operationId, goalRetried: true }]);
	assert.match(recoveryHold(h.guard)!.detail, new RegExp(`stopped again after the goal's one automatic retry of operation ${op.operationId}; inspect it with /af-recover`));

	const third = await h.call({ task: `RETRY_OF: ${op.operationId}\nOnce more.`, scope: ["src/tokenizer"] });
	assert.equal((third.details as any).reason, "retry_not_authorized");
	const original = await h.call({});
	assert.equal((original.details as any).status, "no_progress_refused");
	assert.equal(h.launches(), 2);
	// A dispatch that names no operation is other work: its own operation with its own one retry, as the
	// guard keys work without a goal. The stopped operation still holds the goal for /af-recover.
	await h.call({ scope: ["src/other"] });
	assert.notEqual(h.guard.byDispatch("physical-3")?.operationId, op.operationId);
	assert.ok(h.guard.recoverableOperations(true).some(item => item.operationId === op.operationId && item.goalRetried));
});

test("only the RETRY_OF of the named operation under the granting goal spends the goal's grant", async t => {
	const cwd = workspace(t);
	const h = harness(cwd, { details: [stopped(), { status: "done", exitCode: 0 }] });
	await h.call({});
	const op = h.guard.byDispatch("physical-1")!;
	// The original contract re-dispatched without RETRY_OF is not the goal's retry: refused, nothing launched.
	const plain = await h.call({});
	assert.equal((plain.details as any).status, "no_progress_refused");
	assert.equal(h.launches(), 1);
	assert.ok(h.guard.goalRetry(op.operationId), "the grant still waits for its retry");
	// The original contract as the named retry spends it.
	await h.call({ task: `RETRY_OF: ${op.operationId}\ninspect the parser` });
	assert.equal(h.launches(), 2);
	assert.equal(h.guard.inspect(op.operationId)?.attempts.at(-1)?.completed, true);
	assert.equal(h.guard.goalRetry(op.operationId), null);
});

test("a human takes over a goal's waiting grant with /af-recover; the takeover is ordinary human authorization", async t => {
	const cwd = workspace(t);
	const h = harness(cwd, { details: [stopped(), { status: "done", exitCode: 0 }] });
	await h.call({});
	const op = h.guard.byDispatch("physical-1")!, attempt = op.attempts.at(-1)!.attemptId;
	assert.equal(h.guard.canAuthorize(op.operationId, attempt), true, "the waiting goal grant can be taken over");
	assert.equal(h.guard.authorizeIndeterminate(op.operationId, attempt, "human-nonce"), true);
	assert.equal(h.guard.inspect(op.operationId)?.grantGoalId, undefined, "the grant is the human's now");
	assert.equal(h.guard.goalRetry(op.operationId), null);
	await h.call({});
	assert.equal(h.launches(), 2, "the human's grant is spent by re-dispatching the original contract, as before");
	assert.equal(h.guard.authorizeIndeterminate(op.operationId, attempt, "again"), false);
});

test("a spent grant stays spent across branches: /tree back to before the retry cannot launch it again", async t => {
	const cwd = workspace(t);
	const entries: any[] = [];
	const h = harness(cwd, { persist: (customType, data) => entries.push({ customType, data }) });
	await h.call({});
	const op = h.guard.byDispatch("physical-1")!;
	const beforeRetry = entries.length;
	await h.call({ task: `RETRY_OF: ${op.operationId}\nnarrower`, scope: ["src"] });
	assert.equal(h.launches(), 2);
	// The branch as it stood between the grant and the retry, restored in a guard that saw the whole session.
	const tree = createNoProgressGuard((customType, data) => entries.push({ customType, data }));
	tree.noteSessionHistory(entries);
	tree.restore(entries.slice(0, beforeRetry));
	assert.equal(tree.goalRetry(op.operationId), null, "no retry is waiting on that branch any more");
	let launched = 0;
	const run = withNoProgress({ noProgress: tree, artifacts: { loadInputArtifacts: () => [] }, activeGoalId: () => "goal-1" } as any, "dispatch", async () => { launched++; return { content: [], details: { dispatchId: "physical-x", status: "done", exitCode: 0 } }; });
	const third = await run("again", { agent: "reviewer", task: `RETRY_OF: ${op.operationId}\nnarrower`, scope: ["src"], deliverables: [] } as any, undefined, undefined, { cwd } as any);
	assert.equal((third.details as any).reason, "retry_not_authorized");
	const plain = await run("plain", { agent: "reviewer", task: "inspect the parser", scope: ["src", "a.ts"], deliverables: [] } as any, undefined, undefined, { cwd } as any);
	assert.equal((plain.details as any).status, "no_progress_refused");
	assert.equal(launched, 0, "a third attempt never launches");
});

test("the goal is checked again at physical admission: a pause while the retry waits launches nothing", () => {
	const params = {}, access = {};
	let active = true;
	assert.equal(retryAdmitted(access), true, "an ordinary dispatch carries no goal check");
	bindRetryAdmission(params, () => active);
	carryRetryAdmission(params, access);
	assert.equal(retryAdmitted(access), true);
	active = false;
	assert.equal(retryAdmitted(access), false);
	bindRetryAdmission(params, () => { throw new Error("goal store unreadable"); });
	carryRetryAdmission(params, access);
	assert.equal(retryAdmitted(access), false, "an unreadable goal is not active");
});

test("a wider scope, other deliverables or another specialist sent as the retry is refused at dispatch and keeps the grant", async t => {
	const cwd = workspace(t);
	const h = harness(cwd);
	await h.call({});
	const op = h.guard.byDispatch("physical-1")!;
	const retry = (params: Record<string, unknown>) => h.call({ task: `RETRY_OF: ${op.operationId}\nnarrower`, ...params });
	assert.equal(((await retry({ scope: ["src", "a.ts", "lib"] })).details as any).reason, "retry_widens_scope");
	assert.equal(((await retry({ scope: [] })).details as any).reason, "retry_widens_scope");
	assert.equal(((await retry({ scope: ["src"], deliverables: ["new.md"] })).details as any).reason, "retry_widens_scope");
	assert.equal(((await retry({ scope: ["src"], review_mode: "run-checks" })).details as any).reason, "retry_widens_scope");
	assert.equal(((await retry({ agent: "researcher", scope: ["src"] })).details as any).reason, "retry_contract_changed");
	assert.equal(((await retry({ scope: ["src"], practices: ["security"] })).details as any).reason, "retry_contract_changed");
	assert.equal(((await h.call({ task: "RETRY_OF: no-such-operation\nx", scope: ["src"] })).details as any).reason, "retry_not_authorized");
	assert.equal(h.launches(), 1, "no refused retry launched");
	assert.ok(h.guard.goalRetry(op.operationId), "the grant still waits for a narrower retry");
	await retry({ scope: ["src"] });
	assert.equal(h.launches(), 2);
});

test("no automatic retry without proof: survivor in the group, writable role, human stop; without a goal nothing changes", async t => {
	const cases: [string, Record<string, unknown>, RegExp][] = [
		["survivor", stopped({ lifecycle: { launched: true, closeSeen: true, groupGone: false } }), /process tree is not proven/],
		["writer", stopped({ inspectionOnly: false }), /cannot be verified/],
		["human", stopped({ termination: { reason: "cancelled" }, exitCode: 130, status: "operator_cancelled" }), /a human stopped it/],
	];
	for (const [name, details, reason] of cases) {
		const h = harness(workspace(t), { details: [details] });
		const result = await h.call({});
		const op = h.guard.byDispatch("physical-1")!;
		if (name !== "human") {
			assert.match(text(result), reason, name);
			assert.match(text(result), /\/af-recover inspect/, name);
			assert.equal((result.details as any).goalRetry.granted, false, name);
		}
		assert.equal(h.guard.inspect(op.operationId)?.indeterminateGrantUsed, false, name);
		assert.equal(h.guard.goalRetry(op.operationId), null, name);
	}
	for (const goal of [null, ""]) {
		const h = harness(workspace(t), { goal });
		const result = await h.call({});
		assert.equal(text(result), "child output", "no goal, no note");
		assert.equal((result.details as any).goalRetry, undefined);
		const op = h.guard.byDispatch("physical-1")!;
		assert.equal(h.guard.inspect(op.operationId)?.indeterminateGrantUsed, false);
		assert.deepEqual(h.guard.recoverableOperations(true), [{ operationId: op.operationId, goalRetried: false }], "the goal pauses for /af-recover as before");
		assert.match(recoveryHold(h.guard)!.detail, /^An interrupted operation awaits a recovery decision/);
	}
});

test("restore keeps a pending grant pending and a consumed one consumed, and never issues one", async t => {
	const cwd = workspace(t);
	const entries: any[] = [];
	const persist = (customType: string, data: unknown) => entries.push({ customType, data });
	const h = harness(cwd, { persist });
	await h.call({});
	const op = h.guard.byDispatch("physical-1")!;
	const restored = createNoProgressGuard(); restored.restore(entries);
	assert.equal(restored.goalRetry(op.operationId)?.goalId, "goal-1", "the pending grant survives a resume");
	await h.call({ task: `RETRY_OF: ${op.operationId}\nnarrower`, scope: ["src"] });
	const again = createNoProgressGuard(); again.restore(entries);
	assert.equal(again.goalRetry(op.operationId), null);
	assert.equal(again.inspect(op.operationId)?.indeterminateGrantUsed, true);
	assert.deepEqual(again.recoverableOperations(true), [{ operationId: op.operationId, goalRetried: true }]);
	// A stop recorded without a goal gets no grant from a later restore under a goal.
	const plain: any[] = [];
	const noGoal = harness(workspace(t), { goal: null, persist: (customType, data) => plain.push({ customType, data }) });
	await noGoal.call({});
	const resumed = createNoProgressGuard(); resumed.restore(plain);
	assert.equal(resumed.goalRetries().length, 0);
	assert.equal(resumed.inspect(noGoal.guard.byDispatch("physical-1")!.operationId)?.indeterminateGrantUsed, false);
});

test("the goal follow-up carries the retry instruction; the Hub, the audit and /af-recover show the goal's grant", () => {
	const goal: any = { goalId: "g", condition: "parser works", continuations: 0 };
	const message = goalContinuationText(goal, { open: [], done: 0, total: 0 } as any, { admissibleNextAction: "review" } as any, [goalRetryInstruction({ operationId: "op-7", agent: "reviewer" })]);
	assert.match(message, /Do not restart finished work or redispatch pending operations\.\nAutomatic retry authorized once by the confirmed goal for operation op-7 \(reviewer; the watchdog stopped it\)\. Dispatch reviewer again once with "RETRY_OF: op-7"/);
	const hub = source("./index.ts");
	assert.match(hub, /activeGoalId: \(\) => \{ const goal = goalStore\.current\(\); return goal\?\.status === "active" && goal\.taskId === noProgress\.taskId\(\) \? goal\.goalId : null; \}/);
	assert.match(hub, /const recovery = recoveryHold\(noProgress\);\n\t\tif \(recovery\) return recovery;/);
	assert.match(hub, /noProgress\.goalRetries\(\)\.filter\(retry => retry\.goalId === goalId\)\.map\(retry => goalRetryInstruction\(/);
	assert.match(source("./tools/dispatch-result.ts"), /inspectionOnly: isInspectionAccess\(p\.access\),/);
	assert.match(source("./dispatch-native-complete.ts"), /\.\.\.\(typeof groupGone === "boolean" \? \{ groupGone \} : \{\}\)/);
	assert.match(source("./commands/recover.ts"), /grantedBy: \{ goal: op\.grantGoalId \}/);
});

test("through the production dispatch executor: a stopped read-only specialist gets the retry, a writer does not", async t => {
	const { createDispatchExecutor } = await import("./tools/dispatch-execution.ts");
	const { prepareDeps } = await import("./tools/dispatch-execution.test-support.ts");
	const { createAssertionsArtifactsContext } = await import("./context/assertions-artifacts.ts");
	const stop = { output: "partial", exitCode: 124, elapsed: 1, termination: { reason: "silence_timeout", confirmed: true, escalated: false, silence: { quietMs: 900_000, thresholdMs: 900_000 } },
		lifecycle: { launched: true, closeSeen: true, runtimeCaptureIntegrity: "complete", groupGone: true } };
	const setup = (tools: string) => {
		const cwd = workspace(t);
		mkdirSync(join(cwd, "src", "tokenizer"), { recursive: true });
		const d: any = prepareDeps({ tools });
		d.state.getSessionDir = () => cwd;
		d.artifacts = createAssertionsArtifactsContext({ getAssertions: () => [], getSessionDir: () => cwd, getRunHistoryKeep: () => 2, setStatus() {} });
		d.activeGoalId = () => "goal-9";
		const tasks: string[] = [];
		d.dispatchAgent = async (_agent: string, task: string) => { tasks.push(task); return tasks.length === 1 ? { ...stop, dispatchId: "stop-1" } : { output: "done", exitCode: 0, elapsed: 1, dispatchId: "retry-1", lifecycle: { launched: true, closeSeen: true, groupGone: true } }; };
		return { d, cwd, tasks, execute: createDispatchExecutor(d) };
	};
	const reader = setup("read");
	const first: any = await reader.execute("one", { agent: "editor", task: "inspect the parser", scope: ["src"] } as any, undefined, undefined, { cwd: reader.cwd } as any);
	assert.equal(first.details.inspectionOnly, true);
	assert.equal(first.details.lifecycle.groupGone, true);
	assert.equal(first.details.goalRetry?.granted, true, JSON.stringify(first.details.goalRetry));
	const operationId = first.details.goalRetry.operationId;
	const second: any = await reader.execute("two", { agent: "editor", task: `RETRY_OF: ${operationId}\ninspect only the tokenizer`, scope: ["src/tokenizer"] } as any, undefined, undefined, { cwd: reader.cwd } as any);
	assert.equal(reader.tasks.length, 2);
	assert.doesNotMatch(reader.tasks[1], /RETRY_OF/);
	const op = reader.d.noProgress.inspect(operationId);
	assert.deepEqual([op.attempts.length, op.attempts.at(-1).completed], [2, true], "the retry completed the original operation");
	assert.notEqual(second.details.status, "no_progress_refused");

	const writer = setup("read,write");
	const stopped: any = await writer.execute("one", { agent: "editor", task: "fix the parser", scope: ["src"] } as any, undefined, undefined, { cwd: writer.cwd } as any);
	assert.equal(stopped.details.inspectionOnly, false);
	assert.equal(stopped.details.goalRetry?.granted, false);
	assert.match(stopped.content.map((item: any) => item.text).join("\n"), /effects cannot be verified/);
});
