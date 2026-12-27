import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkScope } from './scope-gate.js';
import { latestDurableDependency, readDurableAssignments, type DurableAssignment } from './durable-assignment-ledger.ts';
import type { DurableLocalRoleContext } from './durable-local-role-context.ts';

type Owner = Pick<DurableLocalRoleContext, 'agentDirectory'|'project'|'cwd'|'hubSession'|'taskId'>;
export interface IntegratedProof {
	owner: Owner;
	groupDigest: string;
	revision: string;
	sessionDir: string;
	reportPath: string;
	reportHash: string;
}

export function integratedMembers(rows: DurableAssignment[], finalDependencies: readonly string[] = []) {
	// An unrelated earlier task-scoped run cannot poison the group. Include
	// explicit participants and their immutable dependencies, including a
	// serial worker that the group explicitly depends on.
	const members = new Set(finalDependencies);
	for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i]!;
		const finalReview = row.role === 'reviewer' && row.practices.includes('independent-review') && !row.parallel;
		if (finalReview) {
			// A closing reviewer may be the first assignment to compose serial work.
			// Its contract enrolls its predecessors; its own result is a separate proof.
			for (const id of row.dependencies) members.add(id);
		}
		if (!members.has(row.id) && !row.parallel && !(row.dependencies.length && !finalReview)) continue;
		members.add(row.id);
		for (const id of row.dependencies) members.add(id);
	}
	return rows.filter(row => members.has(row.id));
}

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
/** Preview the final review's immutable dependency links before admitting its row. */
export function plannedReviewGroup(owner: Owner, after: readonly string[]) {
	const rows = readDurableAssignments(owner);
	const ids = after.map(name => {
		const latest = latestDurableDependency(rows, name);
		if (latest?.state !== 'succeeded') throw Error('Review dependency no longer settled: ' + name);
		return latest.id;
	});
	const members = integratedMembers(rows, ids);
	return {digest: digest(JSON.stringify(members)), hasEditor: members.some(row => row.role === 'editor')};
}

export function groupDigest(owner: Owner) {
	return digest(JSON.stringify(integratedMembers(readDurableAssignments(owner))));
}

function integratedReportBytes(sessionDir: string, report: string) {
	const root = resolve(realpathSync(sessionDir), 'artifacts/evidence');
	if (dirname(report) !== root || realpathSync(report) !== report) throw Error('Integrated report outside evidence directory');
	const fd = openSync(report, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const st = fstatSync(fd);
		if (!st.isFile() || st.nlink !== 1 || st.size > 1024 * 1024 || st.size === 0) throw Error('Invalid integrated report');
		return readFileSync(fd);
	} finally { closeSync(fd); }
}

export function integratedReportHash(sessionDir: string, report: string) {
	return digest(integratedReportBytes(sessionDir, report));
}

export function proofCurrent(proof: IntegratedProof | undefined, revision: string | null, report: string | null) {
	if (!proof || proof.revision !== revision || proof.reportPath !== report || !report) return false;
	try {
		const bytes = integratedReportBytes(proof.sessionDir,report);
		if (digest(bytes) !== proof.reportHash) return false;
		const record = JSON.parse(bytes.toString('utf8'));
		return record.schema === 'agent-fleet.integrated-review/v1' && record.taskId === proof.owner.taskId &&
			record.revision === revision && record.groupDigest === proof.groupDigest &&
			groupDigest(proof.owner) === proof.groupDigest && digest(JSON.stringify(record.members)) === proof.groupDigest;
	} catch { return false; }
}

type SourceReceipt = {path:string; sha256:string; bytes:number};
export function groupReviewReasons(rows: DurableAssignment[], reads: SourceReceipt[], registered: string[], reviewer?: string) {
	const reasons = new Set<string>();
	const sources = new Map<string, SourceReceipt>();
	if (!rows.some(row => row.role === 'editor')) reasons.add('group_editor_missing');
	for (const row of rows) {
		if (row.state !== 'succeeded' || !row.dispatchId) reasons.add('group_result_missing:' + row.agent);
		if (row.dependencies.some(id => !rows.some(other => other.id === id && other.sequence < row.sequence))) reasons.add('group_dependency_missing:' + row.agent);
		if (row.role !== 'editor') continue;
		if (row.agent === reviewer) reasons.add('group_self_review');
		if (!Array.isArray(row.changedFiles) || !Array.isArray(row.evidence)) reasons.add('group_editor_receipt_missing:' + row.agent);
		for (const path of row.changedFiles ?? []) {
			const evidence = row.evidence?.find(entry => entry.path === path);
			if (!row.scope.length || checkScope([path], row.scope).outOfScope.length) reasons.add('group_write_outside_scope:' + path);
			if (!evidence || !/^[a-f0-9]{64}$/.test(evidence.sha256) || !Number.isSafeInteger(evidence.bytes) || evidence.bytes < 0) reasons.add('group_write_receipt_missing:' + path);
			else sources.set(path, evidence);
		}
	}
	if (!registered.length || !sources.size) reasons.add('group_changes_missing');
	for (const path of new Set([...registered, ...sources.keys()])) {
		const read = reads.find(entry => entry.path === path);
		const write = sources.get(path);
		if (!registered.includes(path) || !write) reasons.add('group_change_unattributed:' + path);
		if (!read || (write && (read.sha256 !== write.sha256 || read.bytes !== write.bytes))) reasons.add('group_readback_missing:' + path);
	}
	return [...reasons];
}

export class GroupReviewError extends Error {}

/** Check the whole integrated diff. Existing untracked grants get a temporary
 * Git index outside the checkout; neither the operator's index nor refs change. */
export function verifyGroupDiff(cwd: string, paths: string[], members: DurableAssignment[]) {
	const git = (args: string[], env = process.env) => execFileSync('git', ['--literal-pathspecs', ...args], {cwd,env,timeout:10_000,encoding:'utf8',stdio:['pipe','pipe','pipe'],input:''});
	const tracked = new Set(git(['ls-tree','-r','--name-only','-z','HEAD','--',...paths]).split('\0'));
	const untracked = paths.filter(path => !tracked.has(path));
	const changed = new Set(members.flatMap(member => member.role === 'editor' ? member.changedWritePaths ?? [] : []));
	if (paths.some(path => !changed.has(path))) throw new GroupReviewError('group_content_change_unproven');
	let temp: string | undefined;
	const env = {...process.env};
	try {
		if (untracked.length) {
			temp = mkdtempSync(join(tmpdir(),'fleet-integrated-diff-'));
			env.GIT_INDEX_FILE = join(temp,'index');
			git(['read-tree','HEAD'],env);
			const empty = git(['hash-object','--stdin'],env).trim();
			for (const path of untracked) git(['update-index','--add','--cacheinfo','100644',empty,path],env);
		}
		const delta = git(['diff','--name-only','-z','HEAD','--',...paths],env).split('\0').filter(Boolean);
		if (delta.length !== paths.length || paths.some(path => !delta.includes(path))) throw new GroupReviewError('group_delta_incomplete');
		const args = ['diff','--check','HEAD','--',...paths];
		git(args,env);
		return ['git','--literal-pathspecs',...args];
	} catch (error) {
		throw error instanceof GroupReviewError ? error : new GroupReviewError('group_diff_check_failed');
	} finally { if (temp) rmSync(temp,{recursive:true,force:true}); }
}
