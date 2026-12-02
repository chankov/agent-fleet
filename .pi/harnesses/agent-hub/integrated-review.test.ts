import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { beginDurableAssignment, readDurableAssignments, type DurableAssignment } from './durable-assignment-ledger.ts';
import { digest, groupDigest, groupReviewReasons, integratedMembers, integratedReportHash, verifyGroupDiff } from './integrated-review.ts';
import { createProcessState, evaluateProcessObligations, requireIntegratedReview } from './process-obligations.ts';

const receipt = {path:'left.ts',sha256:digest('contents'),bytes:8};
const writer: DurableAssignment = {
	id:'a', sequence:1, role:'editor', agent:'editor', practices:['implementation'], parallel:true, scope:['left.ts'], task:'write the left export',
	dependencies:[], after:[], baseRevision:'before', head:null, dispatchId:'dispatch-a', state:'succeeded', changedFiles:['left.ts'], evidence:[receipt],
};

test('integrated review requires observed writes, matching independent reads and complete attribution', () => {
	const review = (edits: Partial<DurableAssignment>, reads = [receipt], registered = ['left.ts']) =>
		groupReviewReasons([{...writer,...edits}],reads,registered,'reviewer');
	assert.deepEqual(review({}), []);
	assert.ok(review({state:'running'}).includes('group_result_missing:editor'));
	assert.ok(review({changedFiles:undefined}).includes('group_editor_receipt_missing:editor'));
	assert.ok(review({changedFiles:[],evidence:[]}).includes('group_changes_missing'));
	assert.ok(review({scope:['right.ts']}).includes('group_write_outside_scope:left.ts'));
	assert.ok(review({agent:'reviewer'}).includes('group_self_review'));
	assert.ok(review({}, [{...receipt,sha256:digest('stale')}]).includes('group_readback_missing:left.ts'));
	assert.ok(review({},[receipt],['left.ts','foreign.ts']).includes('group_change_unattributed:foreign.ts'));
	assert.ok(review({dependencies:['absent']}).includes('group_dependency_missing:editor'));
});

test('group membership includes explicit dependencies but excludes unrelated failed runs and the final reviewer', () => {
	const serial = {...writer, parallel:false, id:'serial'};
	const unrelated = {...serial,id:'failed',state:'failed' as const};
	const group = {...writer,sequence:3,dependencies:['serial']};
	const reviewer = {...writer,id:'final',sequence:4,parallel:false,role:'reviewer' as const,practices:['independent-review'],dependencies:['a']};
	assert.deepEqual(integratedMembers([unrelated, serial, group, reviewer]).map(row => row.id), ['serial','a']);
});

test('restored group proof closes only with the same revision, group and retained regular report', t => {
	const root = mkdtempSync(join(tmpdir(),'af-integrated-'));
	t.after(() => rmSync(root,{recursive:true,force:true}));
	const cwd = join(root,'work'), agentDirectory = join(root,'pi');
	mkdirSync(cwd); mkdirSync(agentDirectory);
	const owner = {project:'af',cwd,agentDirectory,hubSession:randomUUID(),taskId:'task-5'};
	const call = (id: string) => ({...owner,toolCallId:id,requestId:id,inputRevision:'r',signal:new AbortController().signal,admit:()=>true,stateLocations:()=>({evidenceSessionDir:cwd,journalFile:''})});
	beginDurableAssignment(call('first'),writer)({state:'succeeded',dispatchId:'first',changedFiles:writer.changedFiles,evidence:[receipt]});
	const directory = join(cwd,'artifacts/evidence');
	mkdirSync(directory,{recursive:true});
	const reportPath = join(directory,'integrated.md'), revision = 'a'.repeat(64);
	const record = JSON.stringify({schema:'agent-fleet.integrated-review/v1',taskId:owner.taskId,revision,groupDigest:groupDigest(owner),members:readDurableAssignments(owner)});
	writeFileSync(reportPath,record);
	const reportHash = integratedReportHash(cwd,reportPath);
	const state = requireIntegratedReview(createProcessState());
	state.risk='low';
	state.review = state.acceptance = {required:true,evidenceRef:reportPath,revision};
	state.integratedReview = {proof:{owner,revision,sessionDir:cwd,reportHash,reportPath,groupDigest:groupDigest(owner)}};
	const accepted = (observed = revision) => evaluateProcessObligations(state,{writable:true,budgetTier:'small',currentRevision:observed}).accepted;
	assert.equal(accepted(),true);
	assert.equal(accepted('b'.repeat(64)),false);
	writeFileSync(reportPath,'different');
	assert.equal(accepted(),false);
	rmSync(reportPath);
	const other = join(root,'outside');
	writeFileSync(other,record); symlinkSync(other,reportPath);
	assert.equal(accepted(),false);
	rmSync(reportPath); writeFileSync(reportPath,record);
	beginDurableAssignment(call('second'),{...writer,agent:'editor--p2',scope:['other.ts']});
	assert.equal(accepted(),false);
});

test('the default integrated command verifies tracked and untracked changes without disturbing the operator index', t => {
	const cwd = mkdtempSync(join(tmpdir(), 'af-group-diff-'));
	t.after(() => rmSync(cwd,{recursive:true,force:true}));
	const git = (...args:string[]) => execFileSync('git',args,{cwd,stdio:'pipe'});
	git('init','-q');
	writeFileSync(join(cwd,'left.ts'),'old\n');
	git('add','left.ts');
	git('-c','user.name=Fleet','-c','user.email=fleet@invalid','commit','-qm','base');
	const index = readFileSync(join(cwd,'.git/index'));
	const paths = ['left.ts','new.ts'];
	writeFileSync(join(cwd,paths[0]!),'new\n');
	writeFileSync(join(cwd,paths[1]!),'untracked\n');
	const member = {...writer, changedWritePaths:paths};
	assert.deepEqual(verifyGroupDiff(cwd,paths,[member]), ['git','--literal-pathspecs','diff','--check','HEAD','--',...paths]);
	assert.throws(() => verifyGroupDiff(cwd,paths,[{...member,changedWritePaths:[paths[0]!]}]), /group_content_change_unproven/);
	writeFileSync(join(cwd,paths[1]!),'trailing whitespace  \n');
	assert.throws(() => verifyGroupDiff(cwd,paths,[member]), /group_diff_check_failed/);
	assert.deepEqual(readFileSync(join(cwd,'.git/index')),index);
});
