import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from './durable-sqlite.ts';
import { durableHubStoreAddress, privateDirectory, worktreeIdentity } from './durable-entry-store.ts';
import type { DurableLocalRoleCall } from './durable-local-role-context.ts';
import type { RoleName } from './config/roles.ts';
import { findScopeOverlap } from './scope-overlap.ts';

type Owner = Pick<DurableLocalRoleCall, 'agentDirectory' | 'cwd' | 'project' | 'hubSession' | 'taskId'>;
export interface AssignmentContract {
	agent: string;
	role: RoleName;
	task: string;
	scope: string[];
	after: string[];
	parallel: boolean;
	practices: string[];
	goal?: string;
	expectedResult?: string;
	deliverables?: string[];
	baseRevision: string;
	head: string | null;
}
export interface AssignmentOutcomeRecord {
	state: 'succeeded' | 'failed' | 'pending' | 'refused';
	dispatchId?: string;
	resultRevision?: string;
	reason?: string;
	changedFiles?: string[];
	/** Guarded writes whose root checkout bytes also changed during the assignment. */
	changedWritePaths?: string[];
	evidence?: Array<{path: string; sha256: string; bytes: number}>;
}
export interface DurableAssignment extends AssignmentContract, Omit<AssignmentOutcomeRecord, 'state'> {
	id: string;
	sequence: number;
	/** Older ledgers predate the link between a dispatch handle and its actual execution. */
	backgroundRun?: string;
	requestId?: string;
	inputRevision?: string;
	startedAt?: number;
	endedAt?: number;
	dependencies: string[];
	state: 'running' | AssignmentOutcomeRecord['state'];
}

function address(owner: Owner) {
	const { root, directory } = durableHubStoreAddress(owner.agentDirectory, owner.cwd, owner.project, owner.hubSession);
	return { root, directory, path: join(directory, 'assignments.sqlite'), identity: worktreeIdentity(owner.cwd) };
}

function rows(db: DatabaseSync, task: string, identity: string): DurableAssignment[] {
	return db.prepare('SELECT sequence, id, admission, outcome FROM assignments WHERE task = ? AND worktree = ? ORDER BY sequence')
		.all(task, identity).map(row => ({
			...JSON.parse(String(row.admission)), ...(row.outcome === null ? {state: 'running'} : JSON.parse(String(row.outcome))),
			id: String(row.id), sequence: Number(row.sequence),
		}));
}

/** Passive readers never initialize an empty store or borrow an outcome from another task or checkout. */
export function readDurableAssignments(owner: Owner): DurableAssignment[] {
	const { path, identity } = address(owner);
	if (!existsSync(path)) return [];
	const db = new DatabaseSync(path, {readOnly: true});
	try { db.exec('PRAGMA busy_timeout = 2000'); return rows(db, owner.taskId, identity); }
	finally { db.close(); }
}

export function latestDurableDependency(rows: readonly DurableAssignment[], name: string) {
	for (let index = rows.length - 1; index >= 0; index--) {
		const row = rows[index]!;
		if (row.agent === name && row.state !== 'refused') return row;
	}
	return undefined;
}

/** Persist the instance, immutable dependency ids and input contract together before the first child effect. */
export function beginDurableAssignment(owner: DurableLocalRoleCall, contract: AssignmentContract, recordObligation?: () => void) {
	const { root, directory, path, identity } = address(owner);
	privateDirectory(root);
	privateDirectory(directory);
	const db = new DatabaseSync(path);
	try {
		db.exec(`PRAGMA busy_timeout = 2000;
			CREATE TABLE IF NOT EXISTS assignments (
				sequence INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, task TEXT NOT NULL,
				worktree TEXT NOT NULL, admission TEXT NOT NULL, outcome TEXT
			);
			BEGIN IMMEDIATE`);
		if (!owner.admit()) throw Error('Durable assignment owner changed');
		const prior = rows(db, owner.taskId, identity);
		const dependencies = contract.after.map(name => {
			const row = latestDurableDependency(prior, name);
			if (row?.state !== 'succeeded') throw Error('Unsettled dependency: ' + name);
			return row.id;
		});
		for (const row of prior) {
			if (row.state !== 'running' && row.state !== 'pending') continue;
			// Read-only recoveries may have a revoked predecessor without a return.
			// Their immutable ids keep the two attempts distinguishable.
			if (contract.role === 'editor' && row.agent === contract.agent) throw Error('Unsettled assignment: ' + row.agent);
			if (contract.role === 'editor' && row.role === 'editor' &&
				(!row.parallel || !contract.parallel || findScopeOverlap(row.scope, contract.scope))) {
				throw Error('Unsettled editor reserves scope: ' + row.agent);
			}
		}
		// Only a detached dispatch needs extra timing and correlation fields.
		// Preserve the established record shape for synchronous calls.
		const background = owner.backgroundRun ? {
			backgroundRun: owner.backgroundRun, requestId: owner.requestId,
			inputRevision: owner.inputRevision, startedAt: Date.now(),
		} : undefined;
		db.prepare('INSERT INTO assignments (id, task, worktree, admission) VALUES (?, ?, ?, ?)')
			.run(owner.toolCallId, owner.taskId, identity, JSON.stringify({ ...contract, dependencies, ...background }));
		// If the Hub crashes here, either the row and its review obligation survive,
		// or no child could have started and unfinished review stays fail-closed.
		recordObligation?.();
		db.exec('COMMIT');
	} finally { db.close(); }

	// `closedWithoutOwner`: the request ended (a stop, a cancel) and the runtime saw this run's process
	// close. Nothing of it can write any more, so its row may be closed as failed and its scope released.
	// It can never record a success, and a run whose end nobody observed keeps its row and reservation.
	return (outcome: AssignmentOutcomeRecord, options?: { closedWithoutOwner?: boolean }): void => {
		if (!owner.admit() && !(options?.closedWithoutOwner === true && outcome.state === 'failed')) throw Error('Durable assignment owner changed before settlement');
		const end = new DatabaseSync(path);
		try {
			end.exec('PRAGMA busy_timeout = 2000');
			const result = end.prepare('UPDATE assignments SET outcome = ? WHERE id = ? AND task = ? AND worktree = ? AND outcome IS NULL')
				.run(JSON.stringify(owner.backgroundRun ? { ...outcome, endedAt: Date.now() } : outcome), owner.toolCallId, owner.taskId, identity);
			if (!result.changes) throw Error('Durable assignment already settled or no longer present');
		} finally { end.close(); }
	};
}
