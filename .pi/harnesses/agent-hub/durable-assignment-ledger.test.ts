import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { beginDurableAssignment, latestDurableDependency, readDurableAssignments, type AssignmentContract } from './durable-assignment-ledger.ts';
import { withDurableLocalRole, type DurableLocalRoleCall } from './durable-local-role-context.ts';
import { assignmentFixture, settleTicks } from './tools/dispatch-execution.test-support.ts';
import { createDispatchExecutor, runClosed, settleAssignment } from './tools/dispatch-execution.ts';
import { plannedReviewGroup, groupDigest } from './integrated-review.ts';
import { reviewInput, retainReview, reusableReview } from './review-reuse.ts';
import { revisionOf } from './scope-gate.js';

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), 'af-group-ledger-'));
	t.after(() => rmSync(dir, {recursive: true, force: true}));
	const cwd = join(dir, 'checkout'), agentDirectory = join(dir, 'pi');
	mkdirSync(cwd); mkdirSync(agentDirectory);
	const hubSession = randomUUID();
	const owner = (toolCallId: string): DurableLocalRoleCall => ({
		project: 'af', taskId: 'task-5', agentDirectory, cwd, hubSession, toolCallId, requestId: randomUUID(),
		inputRevision: 'input', signal: new AbortController().signal, admit: () => true,
		stateLocations: () => { throw Error('unneeded'); },
	});
	const left: AssignmentContract = { agent: 'editor', role: 'editor', practices: ['implementation'], scope: ['left.ts'],
		parallel: true, task: 'use the agreed interface', after: [], head: 'head', baseRevision: 'base' };
	return {owner, left};
}

test('reopened task restores ordered concrete dependency ids, authors, interface and verified returns', t => {
	const {owner, left} = fixture(t);
	assert.deepEqual(readDurableAssignments(owner('new')), []);
	const first = beginDurableAssignment(owner('call-1'), left);
	const second = beginDurableAssignment(owner('call-2'), {...left, agent: 'editor--p2', scope: ['right.ts']});
	const review: AssignmentContract = {...left, agent: 'reviewer', role: 'reviewer', practices: ['independent-review'],
		scope: ['left.ts', 'right.ts'], after: ['editor', 'editor--p2'], parallel: false};
	second({state: 'succeeded', dispatchId: 'second'});
	assert.throws(() => beginDurableAssignment(owner('early'), review), /Unsettled dependency: editor/);
	const evidence = [{path: 'left.ts', sha256: 'a'.repeat(64), bytes: 42}];
	first({state: 'succeeded', dispatchId: 'first', changedFiles: ['left.ts'], evidence, resultRevision: 'new'});
	beginDurableAssignment(owner('review'), review);
	const rows = readDurableAssignments(owner('restart'));
	assert.deepEqual(rows.map(row => [row.id, row.sequence, row.state]), [['call-1', 1, 'succeeded'], ['call-2', 2, 'succeeded'], ['review', 3, 'running']]);
	assert.deepEqual(rows[0], {...left, id: 'call-1', sequence: 1, dependencies: [], state: 'succeeded', dispatchId: 'first',
		changedFiles: ['left.ts'], evidence, resultRevision: 'new'});
	assert.deepEqual(rows[2]?.dependencies, ['call-1', 'call-2']);
	assert.equal(latestDurableDependency(rows, 'editor--p2')?.dispatchId, 'second');
	assert.throws(() => first({state:'failed'}), /already settled/);
});

test('missing returns survive reopen and reserve writer scopes. Other tasks, hubs and replacement checkouts cannot reuse them', t => {
	const {owner, left} = fixture(t);
	const call = owner('interrupted');
	let valid = true;
	const finish = beginDurableAssignment({...call, admit: () => valid}, left);
	valid = false;
	assert.throws(() => finish({state: 'succeeded'}), /owner changed/);
	assert.throws(() => beginDurableAssignment(owner('conflict'), {...left, agent:'editor--p2'}), /reserves scope/);
	assert.throws(() => beginDurableAssignment(owner('sequential'), {...left, agent:'editor--p2', scope:['right.ts'], parallel:false}), /reserves scope/);
	assert.equal(readDurableAssignments(owner('resume'))[0]?.state, 'running');
	assert.deepEqual(readDurableAssignments({...call, taskId: 'new-task'}), []);
	assert.deepEqual(readDurableAssignments({...call, hubSession: randomUUID()}), []);
	renameSync(call.cwd, call.cwd + '-old'); mkdirSync(call.cwd);
	assert.deepEqual(readDurableAssignments(call), []);
});

test('a run stopped with its request releases its scope only when the runtime saw its process close', t => {
	const {owner, left} = fixture(t);
	let valid = true;
	const stopped = owner('stopped');
	const finish = beginDurableAssignment({...stopped, admit: () => valid}, left);
	valid = false;
	// The run's own result is kept (no throw). Without an observed close the row and its reservation stay.
	settleAssignment(finish, {admit: () => valid}, {state: 'succeeded', dispatchId: 'run-1'}, false);
	assert.equal(readDurableAssignments(owner('read'))[0]?.state, 'running');
	assert.throws(() => beginDurableAssignment(owner('retry-early'), left), /Unsettled assignment: editor/);
	// The process was seen to close: the row closes as failed, never as the success the run computed.
	settleAssignment(finish, {admit: () => valid}, {state: 'succeeded', dispatchId: 'run-1', changedFiles: ['left.ts']}, true);
	const row = readDurableAssignments(owner('read'))[0];
	assert.deepEqual([row?.state, row?.dispatchId, row?.changedFiles], ['failed', 'run-1', undefined]);
	beginDurableAssignment(owner('retry'), left);
	// A stale owner can never record anything else on its own.
	let live = true;
	const other = beginDurableAssignment({...owner('other'), admit: () => live}, {...left, agent: 'reviewer', role: 'reviewer', scope: ['right.ts']});
	live = false;
	assert.throws(() => other({state: 'succeeded'}, {closedWithoutOwner: true}), /owner changed/);
	assert.throws(() => other({state: 'failed'}), /owner changed/);
	// A live owner's failure still surfaces.
	assert.throws(() => settleAssignment(() => { throw Error('ledger unavailable'); }, {admit: () => true}, {state: 'failed'}, true), /ledger unavailable/);
	assert.equal(runClosed({launched: true, closeSeen: true}), true);
	assert.equal(runClosed({launched: false, closeSeen: false}), true, 'nothing was launched');
	assert.equal(runClosed({launched: true, closeSeen: false}), false);
	assert.equal(runClosed({launched: true, closeSeen: true, groupGone: false}), false, 'a surviving process group can still write');
	assert.equal(runClosed(undefined), false);
});

test('the most recent failed dependency prevents using an older successful assignment', t => {
	const {owner, left} = fixture(t);
	beginDurableAssignment(owner('first'), left)({state: 'succeeded', dispatchId: 'ok'});
	beginDurableAssignment(owner('second'), left)({state: 'failed', dispatchId: 'failed'});
	assert.throws(() => beginDurableAssignment(owner('third'), {...left, after:['editor']}), /Unsettled dependency/);
	assert.equal(latestDurableDependency(readDurableAssignments(owner('resume')), 'editor')?.dispatchId, 'failed');
});

test('failure to retain the group obligation rolls admission back before a child can start', t => {
	const {owner, left} = fixture(t);
	assert.throws(() => beginDurableAssignment(owner('unadmitted'), left, () => { throw Error('journal unavailable'); }), /journal unavailable/);
	assert.deepEqual(readDurableAssignments(owner('resume')), []);
});

test('a fresh dispatch executor refuses a dependency whose public editor returned without a runtime handoff', async t => {
	const {owner} = fixture(t);
	const f = assignmentFixture(t);
	const identity = {...owner('fixture'), cwd: f.cwd, taskId: f.d.noProgress.taskId()};
	const locations = {evidenceSessionDir:f.d.state.getSessionDir(), journalFile:'fixture-unused'};
	const editor = withDurableLocalRole(identity, locations, call => createDispatchExecutor(f.d as any)(call.toolCallId,
		{agent:'editor', task:'Implement the left export', scope:['src/api/index.ts'], parallel:true, backend:'native'}, undefined, undefined, f.ctx));
	await settleTicks(20);
	assert.equal(f.runs.length, 1);
	f.runs[0]!.settle(0, 'src/api/index.ts');
	await editor;
	const [incomplete] = readDurableAssignments(identity);
	assert.equal(incomplete?.state, 'failed');
	assert.equal(incomplete.changedFiles, undefined);
	const reviewer = await withDurableLocalRole(identity, locations, call => createDispatchExecutor(f.d as any)(call.toolCallId,
		{agent:'reviewer', task:'Review incomplete edit', after:['editor']}, undefined, undefined, f.ctx));
	assert.equal((reviewer.details as {reason:string}).reason, 'dependency_failed');
	assert.equal(f.runs.length, 1, 'a successful exit with no specialist return cannot launch a dependent');
});

test('a process killed after admission leaves a missing return and the fresh public command cannot consume it', async t => {
	const {owner, left} = fixture(t);
	const call = owner('crashed-editor');
	const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
		import { beginDurableAssignment } from ${JSON.stringify(new URL('./durable-assignment-ledger.ts', import.meta.url).href)};
		const [call, contract] = JSON.parse(process.argv[1]);
		beginDurableAssignment({...call, admit: () => true}, contract);
		process.kill(process.pid, 'SIGKILL');
	`, JSON.stringify([call, {...left, agent:'editor--p2'}])], {encoding:'utf8', timeout:10_000});
	assert.equal(child.signal, 'SIGKILL', child.stderr);
	assert.equal(readDurableAssignments(call)[0]?.state, 'running');

	const f = assignmentFixture(t);
	const result = await withDurableLocalRole(call, {evidenceSessionDir:f.d.state.getSessionDir(), journalFile:'fixture-unused'}, child =>
		createDispatchExecutor(f.d as any)(child.toolCallId, {agent:'reviewer', task:'Inspect the second export', after:['editor--p2']},
			undefined, undefined, {...f.ctx, cwd:call.cwd}));
	assert.equal((result.details as {reason:string}).reason, 'dependency_pending');
	assert.equal(f.runs.length, 0);
});

test('a closing after contract enrolls a serial editor and cannot reuse a previously valid ordinary review', async t => {
	const {owner, left} = fixture(t);
	const f = assignmentFixture(t);
	const identity = {...owner('serial-editor'), cwd:f.cwd, taskId:f.d.noProgress.taskId()};
	const file = 'src/api/index.ts', scope = [file], practices = ['independent-review'];
	writeFileSync(join(f.cwd, file), 'export const api = 2;\n');
	beginDurableAssignment(identity, {...left, scope, parallel:false})({state:'succeeded', dispatchId:'serial-editor-run'});
	const before = groupDigest(identity);
	const projection = plannedReviewGroup(identity, ['editor']);
	assert.ok(projection.hasEditor);
	assert.notEqual(projection.digest, before);
	const reportPath = join(identity.agentDirectory, 'ordinary-review.md');
	writeFileSync(reportPath, 'An earlier independent review');
	const state = {...f.d.state.getProcessState(), changedFiles:scope, review:{required:true, revision:revisionOf(f.cwd, []), evidenceRef:reportPath}};
	const input = reviewInput(f.cwd, identity.taskId, 'reviewer', scope, state, [], [], undefined, practices);
	const cached = retainReview(state, input, reportPath, f.cwd);
	assert.ok(reusableReview(cached, input, f.cwd));
	f.d.state.setProcessState(cached);
	const pending = withDurableLocalRole(identity, {evidenceSessionDir:f.d.state.getSessionDir(), journalFile:'fixture-unused'}, child =>
		createDispatchExecutor(f.d as any)(child.toolCallId, {agent:'reviewer', task:'Review all serial work', after:['editor'], backend:'native', practices, scope}, undefined, undefined, f.ctx));
	await settleTicks(20);
	assert.equal(f.runs.length, 1, 'ordinary cache must be insufficient for first integrated review');
	assert.ok(f.d.state.getProcessState().integratedReview);
	assert.equal(groupDigest(identity), projection.digest);
	f.runs[0]!.settle();
	const result = await pending;
	assert.notEqual((result.details as {status:string}).status, 'review_reused');
	assert.equal(groupDigest(identity), projection.digest, 'the reviewer result is independent of the reviewed member fingerprint');
});

test('editor handoff distinguishes a genuine untracked-file delta from a write of identical contents', async t => {
	const {owner} = fixture(t);
	const f = assignmentFixture(t);
	const identity = {...owner('capture'), cwd:f.cwd, taskId:f.d.noProgress.taskId()};
	const file = 'docs/result.txt', original = 'old contents', updated = 'new contents';
	writeFileSync(join(f.cwd, file), original);
	let contents = original;
	f.d.dispatchAgent = async () => {
		writeFileSync(join(f.cwd, file), contents);
		return {output:'done', exitCode:0, elapsed:1, dispatchId:randomUUID(), specialistResultTool:true,
			specialistResult:{status:'completed', summary:'Updated result', changed_files:[file], assertions_proven:[], assertions_unproven:[],
				assertions_failed:[], tests_run:[], open_risks:[], requires_user_decision:[],
				evidence:[{path:file, sha256:createHash('sha256').update(contents).digest('hex'), bytes:Buffer.byteLength(contents)}]}};
	};
	const locations = {evidenceSessionDir:f.d.state.getSessionDir(), journalFile:'fixture-unused'};
	for (const text of [original, updated]) {
		contents = text;
		await withDurableLocalRole(identity, locations, call => createDispatchExecutor(f.d as any)(call.toolCallId,
			{agent:'editor', task:'Write ' + text, scope:[file], parallel:true, backend:'native'}, undefined, undefined, f.ctx));
	}
	const rows = readDurableAssignments(identity);
	assert.equal(rows.length, 2);
	assert.deepEqual(rows.map(row => row.changedFiles), [[file], [file]]);
	assert.deepEqual(rows.map(row => row.changedWritePaths), [[], [file]]);
	assert.ok(rows.every(row => /^[a-f0-9]{64}$/.test(row.resultRevision ?? '')));
});
