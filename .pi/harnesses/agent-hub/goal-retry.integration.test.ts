// Checkpoint B of the goal-led autonomy plan: a silent specialist under a goal is stopped by
// the watchdog's silence rule, retried once with a narrower task, and a second stop pauses the
// goal; without a goal the stop goes to /af-recover. Real child processes run it: a scripted
// `pi` that writes one line and falls silent, spawnPiAgent's silence clock and process-group
// check. The production dispatch executor and no-progress guard admit and record it, and the
// goal loop decides with the Hub's own recovery hold and follow-up notes (goal-retry.ts). Only
// the threshold is short: the Hub's own minimum is one minute.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssertionsArtifactsContext } from "./context/assertions-artifacts.ts";
import { createGoalRecord, evaluateGoal, goalFingerprint, pausedGoal, type Assertion } from "./goal.ts";
import { createGoalLoop, createGoalStore } from "./goal-runtime.ts";
import { goalRetryInstruction, recoveryHold, retryAdmitted } from "./goal-retry.ts";
import { spawnPiAgent } from "./spawn.ts";
import { createDispatchExecutor } from "./tools/dispatch-execution.ts";
import { prepareDeps } from "./tools/dispatch-execution.test-support.ts";

const SILENCE_MS = 300;
const ledger: Assertion[] = [{ id: "AF-1", tag: "test", text: "the parser review is done", source: "user request", status: "open" }];

function silentPi(bin: string) {
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "pi"), `#!/usr/bin/env node
process.stdin.resume();
process.stdout.write(JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "looking " } }) + "\\n");
setInterval(() => {}, 1000);
`);
	chmodSync(join(bin, "pi"), 0o755);
}

function scenario(t: TestContext, goal: boolean) {
	const cwd = mkdtempSync(join(tmpdir(), "goal-retry-e2e-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q", cwd]);
	mkdirSync(join(cwd, "src", "tokenizer"), { recursive: true });
	writeFileSync(join(cwd, "src", "parser.ts"), "export {}\n");
	const bin = join(cwd, ".bin"); silentPi(bin);
	// The read-only role: without an active-check review mode it gets read tools only (no shell),
	// so the stopped attempt changed nothing.
	const d: any = prepareDeps({ agents: ["reviewer"], tools: "read,bash,grep,find,ls" });
	d.state.getSessionDir = () => cwd;
	d.artifacts = createAssertionsArtifactsContext({ getAssertions: () => [], getSessionDir: () => cwd, getRunHistoryKeep: () => 2, setStatus() {} });
	d._agents.get("reviewer").def.readOnly = true;
	const guard = d.noProgress;
	const store = createGoalStore({ append: () => {}, now: () => 1 });
	if (goal) store.commit(createGoalRecord({ goalId: "goal-e2e", taskId: guard.taskId(), condition: "review the parser", source: { kind: "command", label: "/af-goal" }, assertions: ledger, now: 1 }));
	// As index.ts wires it: only a running goal of the current task grants the retry.
	d.activeGoalId = () => { const current = store.current(); return current?.status === "active" && current.taskId === guard.taskId() ? current.goalId : null; };
	const tasks: string[] = [];
	// As dispatch-native-prepare.ts: physical admission rechecks the carried goal check before the spawn.
	let beforeSpawn: (access: unknown) => boolean = access => retryAdmitted(access as object);
	d.dispatchAgent = async (agent: string, task: string, ...rest: unknown[]) => {
		if (!beforeSpawn(rest[8])) return { output: "Native admission changed while queued; no child started.", exitCode: 143, elapsed: 0, dispatchId: `refused-${tasks.length}`, lifecycle: { launched: false, closeSeen: false } };
		tasks.push(task);
		const res = await spawnPiAgent({
			model: "fake/model", tools: "read,grep,find,ls", thinking: "off", appendSystemPrompt: "fixture", prompt: task,
			sessionFile: join(cwd, `session-${tasks.length}.jsonl`), env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
			silence: { ms: SILENCE_MS, keys: [agent] }, toolWatchdog: { timeoutMs: null, termGraceMs: 200, settleGraceMs: 50 },
		} as any);
		const reason = res.termination?.reason;
		// The exit code dispatch-native-complete.ts gives a classified stop.
		return { output: res.output, exitCode: reason ? (reason === "cancelled" ? 130 : reason === "drift_stop" ? 125 : 124) : res.exitCode, elapsed: 1,
			dispatchId: `run-${tasks.length}`, termination: res.termination, lifecycle: res.lifecycle };
	};
	const execute = createDispatchExecutor(d);
	const dispatch = (params: Record<string, unknown>) => execute(`call-${tasks.length}`, { agent: "reviewer", task: "review the parser", scope: ["src"], ...params } as any, undefined, undefined, { cwd } as any) as Promise<any>;
	const sent: string[] = [], notices: string[] = [];
	const verdict = { accepted: false, currentStage: "review" as const, admissibleNextAction: "dispatch a reviewer", obligations: { risk: { status: "satisfied" as const }, acceptance: { status: "satisfied" as const }, review: { status: "open" as const }, plan: { status: "satisfied" as const } } };
	const loop = createGoalLoop({
		store, taskId: () => guard.taskId(), assertions: () => ledger,
		evaluate: () => { const evaluation = evaluateGoal({ assertions: ledger, verdict, taskId: guard.taskId(), revision: "r" }); return { evaluation, verdict, fingerprint: goalFingerprint(evaluation.rows, verdict, String(tasks.length)) }; },
		block: () => recoveryHold(guard),
		notes: () => guard.goalRetries().map((retry: any) => goalRetryInstruction({ operationId: retry.operationId, agent: retry.agent ?? "the specialist" })),
		send: message => { sent.push(message); }, notify: (_ctx, message) => { notices.push(message); }, now: () => 2,
	});
	const ctx = { isIdle: () => true } as never;
	/** The operator's turn ends: the goal step runs last in agent_settled. */
	const settle = () => loop.settle(ctx, false);
	/** Pi starts the follow-up the goal sent. */
	const startFollowUp = () => { const text = sent.at(-1)!; loop.onInput(text, "extension", "continue", ctx); loop.agentStart(); loop.messageStart({ role: "user", content: [{ type: "text", text }] }); };
	return { guard, store, dispatch, tasks, sent, notices, settle, startFollowUp, beforeSpawn: (fn: (access: unknown) => boolean) => { beforeSpawn = fn; } };
}

const text = (result: any) => result.content.map((item: any) => item.text).join("\n");

test("checkpoint B: a silent specialist under a goal is stopped, retried once narrower, and a second stop pauses the goal", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({});
	assert.equal(first.details.termination?.reason, "silence_timeout", JSON.stringify(first.details.termination));
	assert.deepEqual([first.details.lifecycle?.closeSeen, first.details.lifecycle?.groupGone, first.details.inspectionOnly], [true, true, true]);
	assert.equal(first.details.goalRetry?.granted, true, text(first));
	const operationId = first.details.goalRetry.operationId;
	// The operator's turn ends without retrying: the goal is not held, and its follow-up says what to do.
	s.settle();
	assert.equal(s.store.current()?.status, "active");
	assert.match(s.sent.at(-1)!, new RegExp(`Dispatch reviewer again once with "RETRY_OF: ${operationId}" as the first line of a narrower task`));

	s.startFollowUp();
	const retry = await s.dispatch({ task: `RETRY_OF: ${operationId}\nreview only the tokenizer`, scope: ["src/tokenizer"] });
	assert.equal(s.tasks.length, 2);
	assert.equal(s.tasks[1].includes("RETRY_OF"), false);
	assert.equal(retry.details.termination?.reason, "silence_timeout");
	assert.equal(s.guard.inspect(operationId)?.attempts.length, 2, "the retry is the same operation");
	assert.equal(retry.details.goalRetry?.granted, false);
	assert.match(text(retry), /the one retry of operation .* was already used/);
	s.settle();
	const paused = s.store.current()!;
	assert.deepEqual([paused.status, paused.pause?.reason], ["paused", "blocked"]);
	assert.match(paused.pause!.detail, new RegExp(`stopped again after the goal's one automatic retry of operation ${operationId}; inspect it with /af-recover`));

	const third = await s.dispatch({ task: `RETRY_OF: ${operationId}\nonce more`, scope: ["src/tokenizer"] });
	assert.equal(third.details.reason, "retry_not_authorized");
	assert.equal(s.tasks.length, 2, "no third launch");
});

test("checkpoint B: a wider retry sent as a narrowing is refused at dispatch and launches nothing", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({ scope: ["src/tokenizer"] });
	const operationId = first.details.goalRetry.operationId;
	const wider = await s.dispatch({ task: `RETRY_OF: ${operationId}\nlook everywhere`, scope: ["src"] });
	assert.equal(wider.details.reason, "retry_widens_scope");
	assert.equal(s.tasks.length, 1);
	s.settle();
	assert.equal(s.store.current()?.status, "active", "the grant still waits; the goal is not held");
});

test("the grant waits for the goal that gave it: once the human pauses the goal, RETRY_OF is refused and launches nothing", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({});
	const operationId = first.details.goalRetry.operationId;
	s.store.commit(pausedGoal(s.store.current()!, "interrupted", "Esc", 3));
	const retry = await s.dispatch({ task: `RETRY_OF: ${operationId}\nreview only the tokenizer`, scope: ["src/tokenizer"] });
	assert.equal(retry.details.reason, "retry_goal_inactive");
	assert.match(text(retry), /the goal that authorized this retry is no longer active/);
	assert.equal(s.tasks.length, 1, "nothing launched");
	assert.notEqual(s.guard.goalRetry(operationId), null, "the grant still waits for the human");
});

test("a paused goal's grant is not spent by re-dispatching the original contract without RETRY_OF", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({});
	const operationId = first.details.goalRetry.operationId;
	s.store.commit(pausedGoal(s.store.current()!, "interrupted", "Esc", 3));
	const plain = await s.dispatch({});
	assert.equal(plain.details.status, "no_progress_refused");
	assert.equal(s.tasks.length, 1, "no second child under the same operation");
	assert.equal(s.guard.inspect(operationId)?.attempts.length, 1);
});

test("a goal paused while its retry waits for physical admission launches nothing", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({});
	const operationId = first.details.goalRetry.operationId;
	s.beforeSpawn((access: any) => { s.store.commit(pausedGoal(s.store.current()!, "interrupted", "Esc", 3)); return retryAdmitted(access); });
	const retry = await s.dispatch({ task: `RETRY_OF: ${operationId}\nreview only the tokenizer`, scope: ["src/tokenizer"] });
	assert.equal(s.tasks.length, 1, "the retry did not start");
	assert.equal(retry.details.lifecycle?.launched, false);
});

test("a RETRY_OF line below the first line is task text, not a retry", { timeout: 60_000 }, async t => {
	const s = scenario(t, true);
	const first = await s.dispatch({ scope: ["src/tokenizer"] });
	const operationId = first.details.goalRetry.operationId;
	const quoted = await s.dispatch({ task: `review the parser file\nRETRY_OF: ${operationId}`, scope: ["src/parser.ts"] });
	assert.notEqual(quoted.details.reason, "retry_not_authorized");
	assert.notEqual(s.guard.goalRetry(operationId), null, "the quoted line did not consume the grant");
	assert.ok(s.tasks.at(-1)!.includes(`RETRY_OF: ${operationId}`), "the child sees its task unchanged");
});

test("checkpoint B: without a goal the stop waits for /af-recover, as before", { timeout: 60_000 }, async t => {
	const s = scenario(t, false);
	const first = await s.dispatch({});
	assert.equal(first.details.termination?.reason, "silence_timeout");
	assert.equal(first.details.goalRetry, undefined);
	const op = s.guard.byDispatch("run-1")!;
	assert.equal(s.guard.inspect(op.operationId)?.indeterminateGrantUsed, false);
	assert.match(recoveryHold(s.guard)!.detail, /awaits a recovery decision; inspect it with \/af-recover/);
	const again = await s.dispatch({});
	assert.equal(again.details.status, "no_progress_refused");
	assert.equal(s.tasks.length, 1);
	// The mapping the scenario's scripted dispatch copies.
	assert.match(readFileSync(new URL("./dispatch-native-complete.ts", import.meta.url), "utf8"), /exitCode: reason === "cancelled" \? 130 : reason === "drift_stop" \? 125 : 124,/);
});
