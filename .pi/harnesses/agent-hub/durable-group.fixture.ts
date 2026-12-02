import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { evaluateProcessObligations, latestProcessState } from './process-obligations.ts';
import { revisionOf } from './scope-gate.js';
import { setTimeout as delay } from 'node:timers/promises';

const paths = ['left.ts', 'right.ts'];
const updated = (path: string) => `export const value = "${path}";\n`;

type Message = { role: string; content: unknown };
type Tool = [name: string, args: Record<string, unknown>];

function batch(id: number, tools: Tool[]) {
	return { role: 'assistant', tool_calls: tools.map(([name, args], index) => ({
		index, id: `group-${id}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
	})) };
}

export function groupFixture(agentDir: string, cwd: string) {
	function attempts() {
		const root = join(agentDir, 'fleet-durable');
		if (!existsSync(root)) return [];
		return readdirSync(root).flatMap(session => {
			const directory = join(root, session);
			return readdirSync(directory).filter(name => /^role-[a-f0-9]{64}$/.test(name)).flatMap(name => {
				const role = join(directory, name);
				const file = join(role, 'role-attempt.json');
				if (!existsSync(file)) return [];
				const identity = JSON.parse(readFileSync(file, 'utf8'));
				const receipt = join(role, 'role-receipt.json');
				return [{ identity, receipt: existsSync(receipt) ? JSON.parse(readFileSync(receipt, 'utf8')) : null }];
			});
		});
	}

	const result = (changed: string[], summary: string, evidence: string[]) => ({
		status: 'completed', summary, changed_files: changed,
		assertions_proven: [], assertions_unproven: [], assertions_failed: [], tests_run: [],
		open_risks: [], requires_user_decision: [], evidence: evidence.map(path => ({ path })),
	});
	const fixture = {
		async turn(id: number, tools: string[], history: Message[]) {
			const outputs = history.filter(message => message.role === 'tool');
			if (tools.includes('dispatch_agent')) {
				const continuation = history.findIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('Finalize the integrated group'));
				if (continuation >= 0) {
					if (history.slice(continuation + 1).some(row => row.role === 'tool')) return {role: 'assistant', content: 'group-results-returned'};
					return batch(id, [['dispatch_agent', {
						agent: 'reviewer', backend: 'native', scope: paths, practices: ['independent-review'],
						after: ['r1', 'editor', 'editor--p2'], task: 'Review both integrated exports against the researched interface.',
					}]]);
				}
				if (!outputs.length) return batch(id, [['set_risk_scope', {risk: 'low', reason: 'Two local fixture exports with exact isolated checks'}]]);
				if (outputs.length === 1) return batch(id, [['spawn_research', {parallel: true, task: 'Read the current left export and report the shared interface.', model:'fixture/offline', goal:'Identify the export', expected_result:'value export', read_scope:[paths[0]]}]]);
				if (outputs.length === 2) return batch(id, paths.map(path => ['dispatch_agent', {
					agent: 'editor', backend: 'native', scope: [path], parallel: true,
					task: `Implement the shared value export in ${path}. Assignment GROUP-FILE=${path}. Read back the result.`,
				}]));
				return {role: 'assistant', content: 'group-awaiting-review'};
			}
			if (tools.includes('read') && !tools.includes('submit_result')) {
				return outputs.length ? {role:'assistant',content:'Interface: export const value.'} : batch(id,[['read',{path: paths[0]}]]);
			}
			if (tools.includes('write')) {
				const path = /GROUP-FILE=(left\.ts|right\.ts)/.exec(JSON.stringify(history))?.[1];
				if (!path) throw Error('Editor received no fixture assignment');
				if (path === paths[0] && !outputs.length) {
					// The first editor cannot start writing before the second has written
					// its file. A serial implementation fails this check.
					const deadline = performance.now() + 30_000;
					while (!existsSync(join(cwd, paths[1])) || readFileSync(join(cwd, paths[1]), 'utf8') !== updated(paths[1])) {
						if (performance.now() > deadline) return {role:'assistant',content:'Second editor never completed concurrently'};
						await delay(40);
					}
				}
				switch (outputs.length) {
					case 0: return batch(id, [['write', {path, content: updated(path)}]]);
					case 1: return batch(id, [['read', {path}]]);
					case 2: return batch(id, [['submit_result', result([path], `Implemented ${path}`, [path])]]);
					default: return {role: 'assistant', content: `Implemented ${path}`};
				}
			}
			if (tools.includes('submit_result')) {
				if (outputs.length < paths.length) return batch(id, [['read', {path: paths[outputs.length]}]]);
				if (outputs.length === paths.length) {
					// A review closes on its findings list, not on the verdict alone.
					return batch(id, [['submit_result', { ...result([], 'Verdict: APPROVE. Both integrated exports match the agreed interface.', paths), review: { statuses: [], findings: [] } }]]);
				}
				return {role: 'assistant', content: 'Verdict: APPROVE. Both integrated exports match the agreed interface.'};
			}
			throw Error('Unexpected public group fixture catalog: ' + tools.join(','));
		},
		verify(cwd: string, sessionFile: string, reviewed: boolean, detail: () => string) {
			// Every role runs natively, so no Durable SDK worker store exists; the
			// assignment ledger in the Durable store records the group.
			assert.equal(attempts().length, 0, detail());
			const stores = join(agentDir, 'fleet-durable');
			// A reopened UI may add its own store before it switches to this session, so
			// pick the one store that holds an assignment ledger.
			const ledgers = readdirSync(stores).map(name => join(stores, name, 'assignments.sqlite')).filter(path => existsSync(path));
			assert.equal(ledgers.length, 1, `${readdirSync(stores).join(',')}\n${detail()}`);
			const db = new DatabaseSync(ledgers[0], { readOnly: true });
			const rows = db.prepare('SELECT id, task, admission, outcome FROM assignments ORDER BY sequence').all();
			db.close();
			const ledger = rows.map(row => ({ ...JSON.parse(String(row.admission)),
				...(row.outcome === null ? { state: 'running' } : JSON.parse(String(row.outcome))), id: String(row.id), taskId: String(row.task) }));
			assert.equal(ledger.length, reviewed ? 4 : 3, JSON.stringify(ledger));
			const researcher = ledger.find(row => row.role === 'researcher');
			assert.ok(researcher?.parallel && researcher.dispatchId);
			const editorsLedger = ledger.filter(row => row.role === 'editor');
			assert.deepEqual(editorsLedger.map(row => row.agent).sort(), ['editor', 'editor--p2']);
			assert.ok(ledger.every(row => row.state === 'succeeded'), JSON.stringify(ledger));
			const entries = readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
			const state = latestProcessState(entries);
			const verdict = evaluateProcessObligations(state, { writable: true, currentRevision: scopes => revisionOf(cwd,[...scopes]) });
			assert.equal(verdict.accepted, reviewed, JSON.stringify({state, verdict}));
			assert.equal(!!state.integratedReview?.proof, reviewed);
			assert.ok(state.review.required);
			if (reviewed) {
				const review = ledger.find(row => row.role === 'reviewer');
				assert.deepEqual(review?.dependencies, [researcher.id, ...editorsLedger.map(row => row.id)]);
				assert.equal(state.integratedReview?.proof?.owner.taskId, review?.taskId);
			}
			assert.equal(new Set(ledger.map(row => row.dispatchId)).size, ledger.length, 'one dispatch per assignment');
			for (const path of paths) {
				assert.equal(readFileSync(join(cwd,path),'utf8'), updated(path));
				assert.deepEqual(editorsLedger.filter(row => JSON.stringify(row.scope) === JSON.stringify([path])).length, 1, JSON.stringify(editorsLedger));
			}
			if (!reviewed) return;
			const artifacts = join(cwd, '.pi/agent-sessions/sessions');
			const assessments = readdirSync(artifacts).flatMap(session => {
				const directory = join(artifacts, session, 'artifacts/evidence');
				return existsSync(directory) ? readdirSync(directory)
					.filter(name => /^reviewer-acceptance-.*\.md$/.test(name))
					.map(name => JSON.parse(readFileSync(join(directory, name), 'utf8'))) : [];
			});
			assert.equal(assessments.length, 1, detail());
			const assessment = assessments[0];
			assert.equal(assessment.reviewEvidence?.status, 'final', JSON.stringify(assessment));
			assert.equal(assessment.acceptance.accepted, true);
			assert.ok(assessment.verification.requirements.some((row: {id: string; status: string}) =>
				row.id === 'AF-MIN-CHANGE' && row.status === 'passed'));
			const proof = state.integratedReview!.proof!;
			const report = JSON.parse(readFileSync(proof.reportPath, 'utf8'));
			assert.equal(report.verification.exitCode, 0);
			assert.equal(report.verification.inspectedRevision, proof.revision);
			assert.deepEqual(report.verification.command.slice(0, 5), ['git', '--literal-pathspecs', 'diff', '--check', 'HEAD']);
		},
	};
	return fixture;
}
