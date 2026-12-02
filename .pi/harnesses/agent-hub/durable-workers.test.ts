import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { currentDurableLocalRole, durableLocalRoleForToolCall, withDurableLocalRole } from './durable-local-role-context.ts';
import { bindRoleAttempt, inspectDurablePredecessor, prepareDurableContinuation, reserveDurableSuccessor, roleAttemptStorePath, runResearcherReadAttempt } from './durable-role-attempt.ts';
import { durableHubStoreAddress, privateDirectory, worktreeIdentity } from './durable-entry-store.ts';
import { identifyRoleReadTarget, openRoleReadTarget, supportsRoleReadTarget, validDurableEditorFile } from './durable-role-read-target.ts';
import { spawnPiAgent, type SpawnPiAgentOptions } from './spawn.ts';
import { createInheritedRoleToolChannel, signRoleTool, verifyRoleToolFrame, type RoleAttemptIdentity, type RoleToolFrame } from "./durable-role-protocol.ts";
import { bindPilotEvidenceResult, bindResolvedEvidenceResult, specialistResultSchema } from "./specialist-result.ts";
import { admitDurableRoleExtensions, durableInspectionExtensions, durablePilotGuard } from './safety-routing.ts';
import { selectDurableResearchLaunch } from './research/spawn-run.ts';
import { selectDurableInspectionReviewer } from './dispatch-native-spawn.ts';
import { fileURLToPath } from 'node:url';
import { RESEARCH_SDK_CATALOG } from './durable-role-protocol.ts';

const identity = (attemptId: string): RoleAttemptIdentity => ({
	project: "agent-fleet", worktree: "/tmp/work", hubSession: "hub", taskId: "task", dispatchId: "dispatch",
	operationId: "operation", attemptId, backend: "pi-durable-1.6.1", role: "researcher", practices: ["research"],
	catalog: ['read'], model: { provider: "fixture", modelId: "offline" }, scope: ["notes.txt"], inputRevision: 'a'.repeat(64), inputDigest: "abc",
	resultContract: "one finding", authority: false,
});

test('Durable editor admits only existing exact single-link files in the worktree', t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-editor-grant-')));
	t.after(() => rmSync(root, {recursive: true, force: true}));
	mkdirSync(join(root, 'src'));
	writeFileSync(join(root, 'src', 'target'), 'original');
	symlinkSync('src', join(root, 'alias'));
	assert.equal(validDurableEditorFile(root, 'src/target'), true);
	for (const name of ['', '.', 'src', 'src/*', '../src/target', 'alias/target', 'missing', join(root, 'src/target')]) {
		assert.equal(validDurableEditorFile(root, name), false, name);
	}
	fs.linkSync(join(root,'src/target'), join(root,'second-name'));
	assert.equal(validDurableEditorFile(root, 'src/target'), false);
});

test('Durable research selection keeps Legacy when disabled and fences an unprepared catalog', () => {
	assert.equal(selectDurableResearchLaunch({ durable: false, tools: [...RESEARCH_SDK_CATALOG], extensions: [durablePilotGuard()], boundedOutput: false, filesystem: false }), 'legacy');
	assert.equal(selectDurableResearchLaunch({ durable: true, tools: [...RESEARCH_SDK_CATALOG], extensions: [durablePilotGuard()], boundedOutput: false, filesystem: false }), 'durable');
	const fenced = selectDurableResearchLaunch({ durable: true, tools: ['read'], extensions: [durablePilotGuard()], boundedOutput: false, filesystem: false });
	assert.equal(typeof fenced, 'object');
});

test('inspection reviewer admission accepts only the exact prepared extension set', () => {
	const guard = durablePilotGuard();
	const extensions = [guard, fileURLToPath(new URL('./task-triage-stage-guard.ts', import.meta.url)), fileURLToPath(new URL('./specialist-result.ts', import.meta.url))];
	assert.equal(selectDurableInspectionReviewer({
		role: 'reviewer', inspection: true, linked: false, queued: false,
		tools: ['read', 'grep', 'find', 'ls', 'submit_result'], extensions,
		boundedOutput: false, filesystem: false, delegated: false,
	}), 'durable');
	const dropped = selectDurableInspectionReviewer({
		role: 'reviewer', inspection: true, linked: false, queued: false,
		tools: ['read', 'grep', 'find', 'ls', 'submit_result'], extensions: [guard, extensions[2]],
		boundedOutput: false, filesystem: false, delegated: false,
	});
	assert.equal('fence' in dropped, true);
	if ('fence' in dropped) assert.match(dropped.fence, /exact guard, stage guard and specialist-result/);
	const editor = selectDurableInspectionReviewer({
		role: 'editor', inspection: false, linked: false, queued: false,
		tools: ['read'], extensions: [guard], boundedOutput: false, filesystem: false, delegated: false,
	});
	assert.equal('fence' in editor, true);
	if ('fence' in editor) assert.match(editor.fence, /editor and other modes/);
});

test('inspection extension admission is exact and the descriptor resolver does not invent assertion ids', () => {
	const [guard, stage, result] = durableInspectionExtensions();
	assert.equal(admitDurableRoleExtensions().mode, 'guard');
	assert.deepEqual(admitDurableRoleExtensions([guard]).extensions, [guard]);
	assert.equal(admitDurableRoleExtensions([guard, stage, result]).mode, 'inspection');
	assert.throws(() => admitDurableRoleExtensions([stage, guard, result]), /durable_role_extensions_unsupported/);
	assert.throws(() => admitDurableRoleExtensions([guard, stage]), /durable_role_extensions_unsupported/);
	assert.match(JSON.stringify(specialistResultSchema()), /A\[0-9\]\+/);
	assert.equal(JSON.stringify(specialistResultSchema([])).includes('A1'), false);
	const admitted = [{ path: 'notes.txt', sha256: 'ab'.repeat(32), bytes: 4 }];
	const input = {
		status: 'completed', summary: 'cited the guarded read', changed_files: [],
		assertions_proven: [], assertions_unproven: [], assertions_failed: [],
		tests_run: [], open_risks: [], requires_user_decision: [], evidence: [{ path: 'missing-evidence.txt' }],
	};
	assert.throws(() => bindResolvedEvidenceResult(input, ['A1'], path => admitted.find(item => item.path === path)), /not backed by a guarded read/);
	assert.throws(() => bindResolvedEvidenceResult({ ...input, assertions_proven: [{ id: 'A1', evidence: 'notes.txt' }], evidence: [] }, [], () => admitted[0]), /Invalid submit_result fields/);
});

test('pilot submit_result binds admitted descriptor metadata and refuses an unsupported reference', () => {
	const admitted = [{ path: 'notes.txt', sha256: 'ab'.repeat(32), bytes: 13 }];
	const input = {
		status: 'completed', summary: 'cited the guarded read', changed_files: [],
		assertions_proven: [{ id: 'A1', evidence: 'notes.txt' }], assertions_unproven: [], assertions_failed: [],
		tests_run: ['npm run typecheck:hub'], open_risks: [], requires_user_decision: [], evidence: [{ path: 'notes.txt' }],
	};
	const bound = bindPilotEvidenceResult(input, ['A1'], admitted);
	assert.equal(bound.evidence[0]?.sha256, admitted[0]?.sha256);
	assert.equal(bound.tests_run[0], 'npm run typecheck:hub');
	assert.throws(() => bindPilotEvidenceResult({
		...input, assertions_proven: [], evidence: [{ path: 'not-read.txt' }],
	}, ['A1'], admitted), /not backed by a guarded read/);
});

test('unavailable descriptor metadata stops the pilot before admitting or claiming an attempt', { skip: !supportsRoleReadTarget() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-unavailable-')));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const originalOpen = fs.openSync;
	const originalClose = fs.closeSync;
	const opened: number[] = [];
	const closed: number[] = [];
	const openProbe = t.mock.method(fs, 'openSync', (...args: Parameters<typeof originalOpen>) => {
		if (typeof args[0] === 'string' && args[0].startsWith('/proc/self/fd/') &&
			typeof args[1] === 'number' && (args[1] & 0o10000000)) throw Error('fixture: metadata pin unavailable');
		const fd = originalOpen(...args);
		opened.push(fd);
		return fd;
	});
	const closeProbe = t.mock.method(fs, 'closeSync', (fd: number) => {
		originalClose(fd);
		closed.push(fd);
	});
	syncBuiltinESMExports();
	let admissions = 0;
	let result: ReturnType<typeof runResearcherReadAttempt>;
	try {
		const attempt = identity('unavailable');
		result = runResearcherReadAttempt({ ...attempt, agentDirectory: root, cwd: root, prompt: 'fixture' }, {
			signal: new AbortController().signal,
			admit: () => { admissions++; return false; },
		});
	} finally {
		openProbe.mock.restore();
		closeProbe.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(opened.length, 2);
	assert.deepEqual(closed, opened.toReversed());
	const refused = await result;
	assert.equal(refused.status, 'parity_unproven');
	assert.equal(refused.reason, 'descriptor_relative_read_unavailable');
	assert.equal(admissions, 0);
	assert.deepEqual(readdirSync(root), []);
});

test('role read target detects replacement of the scoped fixture directory', { skip: !supportsRoleReadTarget() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-read-target-')));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const directory = join(root, 'artifacts');
	const file = join(directory, 'finding.txt');
	mkdirSync(directory);
	writeFileSync(file, 'original fixture');
	const target = await identifyRoleReadTarget(file);
	try {
		const handle = await openRoleReadTarget(target);
		try { assert.equal(await handle.readFile('utf8'), 'original fixture'); }
		finally { await handle.close(); }
		renameSync(file, join(directory, 'completed.txt'));
		writeFileSync(file, 'new fixture file');
		await assert.rejects(openRoleReadTarget(target), /target changed/);
		renameSync(directory, join(root, 'completed-artifacts'));
		mkdirSync(directory);
		writeFileSync(file, 'new fixture directory');
		await assert.rejects(openRoleReadTarget(target), /target directory changed/);
	} finally { await target.close(); }
	await target.close();
	await assert.rejects(openRoleReadTarget(target), /target directory changed/);
});

test('the live local role binding is submission-local and cannot outlive its executor', async () => {
	const owner = new AbortController();
	const session = { agentDirectory: '/fixture/agent', cwd: '/fixture/worktree', project: 'fixture', hubSession: 'hub',
		taskId: 'task', inputRevision: 'a'.repeat(64), signal: owner.signal, admit: () => true };
	const locations = { evidenceSessionDir: '/fixture/evidence', journalFile: '/fixture/pi-session.jsonl' };
	let late: Promise<void> | undefined;
	let markedId: string | undefined;
	let release!: () => void;
	const completed = new Promise<void>(resolve => { release = resolve; });
	await Promise.all([
		withDurableLocalRole({ ...session, requestId: 'first' }, locations, async () => {
			await nextTick();
			const bound = currentDurableLocalRole();
			assert.ok(bound);
			assert.equal(bound.requestId, 'first');
			assert.deepEqual(bound.stateLocations(), locations);
			assert.ok(Object.isFrozen(bound.stateLocations()));
			markedId = bound.toolCallId;
			assert.equal(durableLocalRoleForToolCall(markedId), bound);
			assert.throws(() => durableLocalRoleForToolCall('unrelated-call'), /admission changed/);
			late = completed.then(() => {
				assert.equal(currentDurableLocalRole(), bound);
				assert.equal(bound?.signal.aborted, true);
				assert.equal(bound.admit(), false);
				assert.throws(() => bound.stateLocations(), /admission changed/);
				assert.throws(() => durableLocalRoleForToolCall(bound.toolCallId), /admission changed/);
			});
		}),
		withDurableLocalRole({ ...session, requestId: 'second' }, { ...locations, evidenceSessionDir: '/fixture/other-evidence' }, async () => {
			await nextTick();
			assert.equal(currentDurableLocalRole()?.requestId, 'second');
			assert.equal(currentDurableLocalRole()?.stateLocations().evidenceSessionDir, '/fixture/other-evidence');
		}),
	]);
	assert.equal(currentDurableLocalRole(), undefined);
	assert.equal(durableLocalRoleForToolCall('legacy-call'), undefined);
	assert.ok(markedId);
	assert.throws(() => durableLocalRoleForToolCall(markedId), /admission changed/);
	release();
	assert.ok(late);
	await late;
	owner.abort();
	await assert.rejects(withDurableLocalRole({ ...session, requestId: 'revoked' }, locations, async () => assert.fail('stale executor')), /admission changed/);
});

test('predecessor disposition requires a correlated private binding and no execution state', t => {
	const agentDirectory = mkdtempSync(join(tmpdir(), 'fleet-role-predecessor-'));
	t.after(() => rmSync(agentDirectory, { recursive: true, force: true }));
	const original = { ...identity('attempt-1'), inputDigest: 'b'.repeat(64), hubSession: '01234567-89ab-4cde-8fed-0123456789ab', worktree: worktreeIdentity(process.cwd()) };
	const input = { ...original, cwd: process.cwd(), agentDirectory };
	const { root, directory } = durableHubStoreAddress(agentDirectory, input.cwd, input.project, input.hubSession);
	privateDirectory(root);
	privateDirectory(directory);
	const store = roleAttemptStorePath(input);
	assert.equal(inspectDurablePredecessor(input), 'unverified');
	assert.deepEqual(readdirSync(directory), []);
	bindRoleAttempt(store, original);
	assert.equal(inspectDurablePredecessor(input), 'bound_not_started');
	assert.equal(inspectDurablePredecessor({ ...input, operationId: 'other' }), 'unverified');
	assert.equal(inspectDurablePredecessor({ ...input, attemptId: 'other' }), 'unverified');
	assert.equal(inspectDurablePredecessor({ ...input, inputRevision: 'c'.repeat(64) }), 'unverified');
	assert.deepEqual(readdirSync(store), ['role-attempt.json']);
	const claim = join(store, 'execution-claimed.json');
	writeFileSync(claim, JSON.stringify({ attemptId: input.attemptId }), { mode: 0o600 });
	assert.equal(inspectDurablePredecessor(input), 'claimed');
	unlinkSync(claim);
	writeFileSync(join(store, 'conversation.sqlite'), '');
	assert.equal(inspectDurablePredecessor(input), 'unverified');
	assert.equal(prepareDurableContinuation(input, 'latest'), 'unverified');
	unlinkSync(join(store, 'conversation.sqlite'));
	assert.equal(prepareDurableContinuation(input, 'latest'), 'retired');
	assert.equal(prepareDurableContinuation(input, 'latest'), 'retired', 'a denial before dispatch spends no execution right');
	assert.equal(reserveDurableSuccessor(input, 'latest', 'owner-1'), true);
	assert.equal(reserveDurableSuccessor(input, 'latest', 'owner-2'), false);
	assert.equal(prepareDurableContinuation(input, 'latest'), 'successor_reserved');
	assert.equal(prepareDurableContinuation(input, 'later-no-launch'), 'retired');
});

test('role attempt binds a private store before execution and rejects conflicts without replay', t => {
	const storeDir = mkdtempSync(join(tmpdir(), 'fleet-role-bind-'));
	t.after(() => rmSync(storeDir, { recursive: true, force: true }));
	const bound = bindRoleAttempt(storeDir, identity("attempt-1"));
	assert.equal(bound.authority, false);
	assert.equal(bound.phase, "bound");
	assert.equal(readdirSync(storeDir).includes("conversation.sqlite"), false);
	assert.equal(bindRoleAttempt(storeDir, identity("attempt-1")).phase, "bound");
	assert.throws(() => bindRoleAttempt(storeDir, { ...identity("attempt-1"), inputDigest: "other" }), /conflicting_role_attempt/);
	assert.throws(() => bindRoleAttempt(storeDir, { ...identity('attempt-1'), inputRevision: 'b'.repeat(64) }), /conflicting_role_attempt/);
	assert.equal(readFileSync(join(storeDir, "role-attempt.json"), "utf8").includes('"authority":false'), true);
});

test('dispatch store address stays under the trusted private root and outside the worktree', t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-path-')));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, 'worktree'), agentDirectory = join(root, 'agent');
	mkdirSync(cwd);
	privateDirectory(agentDirectory);
	const address = { cwd, agentDirectory, project: 'fixture', hubSession: '01234567-89ab-4cde-8fed-0123456789ab', dispatchId: '../dispatch' };
	const hub = durableHubStoreAddress(agentDirectory, cwd, address.project, address.hubSession);
	assert.throws(() => roleAttemptStorePath(address), { code: 'ENOENT' });
	assert.deepEqual(readdirSync(agentDirectory), [], 'worker lookup does not provision a Hub');
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	const path = roleAttemptStorePath(address);
	assert.match(path.slice(hub.directory.length), /^\/role-[a-f0-9]{64}$/);
	assert.notEqual(path, roleAttemptStorePath({ ...address, dispatchId: 'other' }));
	assert.deepEqual(readdirSync(hub.directory), []);
	const inside = join(cwd, 'agent');
	privateDirectory(inside);
	assert.throws(() => roleAttemptStorePath({ ...address, agentDirectory: inside }), /outside the worktree/);
	const otherSession = { ...address, hubSession: '01234567-89ab-4cde-8fed-0123456789ac' };
	const otherHub = durableHubStoreAddress(agentDirectory, cwd, otherSession.project, otherSession.hubSession);
	assert.throws(() => roleAttemptStorePath(otherSession), { code: 'ENOENT' });
	symlinkSync(hub.directory, otherHub.directory);
	assert.throws(() => roleAttemptStorePath(otherSession), /canonical/);
	unlinkSync(otherHub.directory);
	privateDirectory(otherHub.directory);
	assert.notEqual(roleAttemptStorePath(otherSession), path);
});

test("tool frames without hooks or authentication are not parity", () => {
	const binding = { challenge: 'c', attemptId: 'attempt-1', callId: 'read-1', path: 'notes.txt', tool: 'read', arguments: { path: 'notes.txt' }, pid: 9 };
	const expected = { ...binding, secret: 'fixture-secret' };
	const body: Omit<RoleToolFrame, 'mac'> = {
		...binding, hooks: { beforeToolCall: true, afterToolCall: true }, executed: true,
		denied: false, isError: false, text: 'SOURCE', sdk: { name: '@earendil-works/pi-agent-core', version: '1.6.1' }, modelLoop: false,
	};
	const encode = (value: typeof body) => JSON.stringify({ ...value, mac: signRoleTool(expected.secret, value) });
	assert.equal(verifyRoleToolFrame(encode(body), expected).ok, true);
	assert.equal(verifyRoleToolFrame(JSON.stringify({ ...body, mac: 'nope' }), expected).ok, false);
	assert.equal(verifyRoleToolFrame(JSON.stringify({ text: 'SOURCE' }), expected).ok, false);
	const missing = { ...body, hooks: { beforeToolCall: true as const, afterToolCall: false } };
	assert.equal(verifyRoleToolFrame(encode(missing), expected).ok, false);
	for (const key of ['attemptId', 'callId', 'path', 'tool'] as const) {
		assert.deepEqual(verifyRoleToolFrame(encode(body), { ...expected, [key]: 'different' }), {
			ok: false, reason: 'tool_request_mismatch',
		});
	}
	assert.deepEqual(verifyRoleToolFrame(encode({ ...body, arguments: { path: 'other.txt' } }), expected), {
		ok: false, reason: 'tool_request_mismatch',
	});
});

test('fixture launcher refuses an unsupported Fleet configuration before hooks or physical launch', async t => {
	const root = mkdtempSync(join(tmpdir(), 'fleet-role-refusal-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const base: SpawnPiAgentOptions = {
		model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read',
		cwd: root, prompt: '', sessionFile: join(root, 'session.jsonl'),
		durableRoleTool: { storeDir: root, attach: () => assert.fail('unexpected attachment') },
	};
	const otherExtension = join(root, 'unexpected-extension.ts');
	writeFileSync(otherExtension, 'export default function fixture() {}');
	const guard = durablePilotGuard();
	const unsupported = [[], [otherExtension], [guard, otherExtension], [guard, guard], ['relative-guard.ts']];
	for (const extensions of unsupported) {
		let admissions = 0;
		const stopped = await runResearcherReadAttempt({ ...identity('extensions'), agentDirectory: root, cwd: root, prompt: 'fixture', extensions }, {
			signal: new AbortController().signal,
			admit: () => { admissions++; return false; },
		});
		assert.equal(stopped.reason, 'durable_role_extensions_unsupported');
		assert.equal(admissions, 0);
	}
	for (const options of [
		...unsupported.map(extensions => ({ extensions })),
		{ resume: true },
		{ tools: 'read,edit' },
		{ boundedOutputDir: join(root, 'output') },
		{ physicalAttempt: { generation: 2 } },
	]) {
		const result = await spawnPiAgent({ ...base, ...options }, { onProcess: () => assert.fail('unexpected launch') });
		assert.equal(result.spawnError, 'durable_role_tool_parity_unproven');
		assert.deepEqual(result.lifecycle, { launched: false, closeSeen: false });
	}
	const reviewer = await spawnPiAgent({
		...base, tools: 'read,ls',
		durableRoleTool: { ...base.durableRoleTool, role: 'reviewer', catalog: ['read', 'ls'] },
	}, { onProcess: () => assert.fail('reviewer without a sandbox must not launch') });
	assert.equal(reviewer.spawnError, 'durable_role_tool_parity_unproven');
	assert.deepEqual(readdirSync(root), ['unexpected-extension.ts'], 'unsupported launches do not create state');
});

test('pilot requests the exact catalog and refuses a disagreeing physical lease before launch', async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-lease-')));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const revoked = new AbortController();
	const result = await spawnPiAgent({
		model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read',
		cwd: root, prompt: '', sessionFile: join(root, 'session.jsonl'),
		durableRoleTool: { storeDir: root, attach: () => assert.fail('unexpected attachment') },
		damageRegistration: {
			tools: ['read', 'ls'], validate: () => true,
			open(physical) {
				assert.deepEqual(physical.tools, ['read']);
				return { assignment: undefined!, identity: { owner: 'fixture', attempt: 'fixture', cwd: root, tools: [], signal: revoked.signal },
					validate: () => true, revoke: () => revoked.abort() };
			},
		},
	}, { onProcess: () => assert.fail('catalog/lease mismatch reached physical launch') });
	assert.equal(result.lifecycle?.launched, false);
	assert.match(result.spawnError ?? '', /damage_physical_lease_invalid/);
	assert.equal(revoked.signal.aborted, true);
});

test('inherited tool frames reject duplicates, stale challenges and late lines', async () => {
	const stdin = { write: () => true };
	const channel = createInheritedRoleToolChannel({ stdin, pid: 9 });
	channel.ingest(JSON.stringify({ type: 'catalog', sessionStart: true, extensionBinds: 1, tools: ['read'], extensions: ['/guard'], pid: 9 }));
	const request = { secret: 'fixture-secret', challenge: 'c', attemptId: 'attempt-1', callId: 'read-1', path: 'notes.txt', tool: 'read', arguments: { path: 'notes.txt' }, scope: ['notes.txt'] };
	const body: Omit<RoleToolFrame, 'mac'> = {
		...request, pid: 9, hooks: { beforeToolCall: true, afterToolCall: true }, executed: true, denied: false, isError: false,
		text: 'SOURCE', sdk: { name: '@earendil-works/pi-agent-core', version: '1.6.1' }, modelLoop: false,
	};
	const line = JSON.stringify({ type: 'result', seq: 1, ...body, mac: signRoleTool(request.secret, body) });
	const pending = channel.call(request);
	channel.ingest(line);
	assert.equal((await pending).text, 'SOURCE');
	channel.ingest(line);
	await assert.rejects(channel.call({ ...request, callId: 'read-2', challenge: 'other' }), /stale_or_duplicate_frame|transport_lost/);
	const late = createInheritedRoleToolChannel({ stdin, pid: 9 });
	late.ingest(JSON.stringify({ type: 'catalog', sessionStart: true, extensionBinds: 1, tools: ['read'], extensions: ['/guard'], pid: 9 }));
	const second = late.call(request);
	assert.equal(late.canDrainOnExit(0, null), false, 'even exit 0 is unexpected with a pending call');
	late.abandon('transport_lost');
	// Model the launcher's ordering: exit notification, then a buffered reply,
	// with no close event in between.
	late.ingest(line);
	await assert.rejects(second, /transport_lost/);
	assert.equal(late.failureSignal.aborted, true);
});

test('inherited transport accepts only a requested shutdown and poisons post-shutdown frames', async () => {
	const catalog = JSON.stringify({ type: 'catalog', sessionStart: true, extensionBinds: 1, tools: ['read'], extensions: ['/guard'], pid: 9 });
	const ack = JSON.stringify({ type: 'shutdown', sessionShutdown: 1, pid: 9 });
	for (const invalid of [ack, 'null']) {
		const unsolicited = createInheritedRoleToolChannel({ stdin: { write: () => true }, pid: 9 });
		unsolicited.ingest(catalog);
		unsolicited.ingest(invalid);
		await assert.rejects(unsolicited.shutdown(), /unexpected_shutdown|unexpected_frame/);
		assert.equal(unsolicited.healthy, false);
	}
	const writes: string[] = [];
	const channel = createInheritedRoleToolChannel({ stdin: { write: line => { writes.push(line); return true; } }, pid: 9 });
	channel.ingest(catalog);
	const shutdown = channel.shutdown();
	const joinedShutdown = channel.shutdown();
	assert.deepEqual(writes.map(line => JSON.parse(line)), [{ type: 'shutdown' }]);
	assert.equal(channel.canDrainOnExit(1, null), false);
	assert.equal(channel.canDrainOnExit(null, 'SIGTERM'), false);
	assert.equal(channel.canDrainOnExit(0, null), true);
	channel.ingest(ack);
	await Promise.all([shutdown, joinedShutdown]);
	assert.equal(channel.healthy, true);
	channel.ingest(ack);
	assert.equal(channel.healthy, false);
	await assert.rejects(channel.shutdown(), /unexpected_frame/);
});

test('sandbox wrapper supervision pid is not the pipe-correlated SDK pid', async () => {
	const stdin = { write: () => true };
	const channel = createInheritedRoleToolChannel({ stdin, pid: 10 }, { sandboxWrapper: true });
	channel.ingest(JSON.stringify({ type: 'catalog', sessionStart: true, extensionBinds: 1, tools: ['read'], extensions: ['/guard'], pid: 42 }));
	const catalog = await channel.catalog;
	assert.equal(catalog.pid, 42);
	const request = { secret: 'fixture-secret', challenge: 'c', attemptId: 'attempt-1', callId: 'read-1', path: 'notes.txt', tool: 'read', arguments: { path: 'notes.txt' }, scope: ['notes.txt'] };
	const body: Omit<RoleToolFrame, 'mac'> = {
		...request, pid: 42, hooks: { beforeToolCall: true, afterToolCall: true }, executed: true, denied: false, isError: false,
		text: 'SOURCE', sdk: { name: '@earendil-works/pi-agent-core', version: '1.6.1' }, modelLoop: false,
	};
	const pending = channel.call(request);
	channel.ingest(JSON.stringify({ type: 'result', seq: 1, ...body, mac: signRoleTool(request.secret, body) }));
	assert.equal((await pending).pid, 42);
	const shutdown = channel.shutdown();
	channel.ingest(JSON.stringify({ type: 'shutdown', sessionShutdown: 1, pid: 10 }));
	await assert.rejects(shutdown, /unexpected_shutdown/);
	const direct = createInheritedRoleToolChannel({ stdin, pid: 10 });
	direct.ingest(JSON.stringify({ type: 'catalog', sessionStart: true, extensionBinds: 1, tools: ['read'], extensions: ['/guard'], pid: 42 }));
	await assert.rejects(direct.catalog, /unexpected_frame/);
});

test('requested durable pilot sandbox fails closed and does not launch unsandboxed', async t => {
	const root = mkdtempSync(join(tmpdir(), 'fleet-role-sandbox-refusal-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const state = join(root, 'fleet-durable');
	const scratch = join(state, 'scratch');
	mkdirSync(scratch, { recursive: true });
	const base: SpawnPiAgentOptions = {
		model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read',
		cwd: root, prompt: '', sessionFile: join(root, 'session.jsonl'),
		durableRoleTool: { storeDir: state, attach: () => assert.fail('unexpected attachment') },
	};
	for (const writeIsolation of [
		{ enabled: true, cwd: root, backend: 'missing' as const, tempPaths: [join(root, 'scratch')], protectedStateRoots: [state] },
		{ enabled: false, cwd: root, tempPaths: [join(root, 'scratch')], protectedStateRoots: [state] },
		{ enabled: true, cwd: root, platform: 'linux' as const, backend: 'bubblewrap' as const, backendPath: '/usr/bin/bwrap', tempPaths: [scratch], protectedStateRoots: [state] },
	]) {
		if (writeIsolation.tempPaths[0] === join(root, 'scratch')) mkdirSync(writeIsolation.tempPaths[0], { recursive: true });
		const result = await spawnPiAgent({ ...base, writeIsolation }, { onProcess: () => assert.fail('unsandboxed or refused launch') });
		assert.equal(result.lifecycle?.launched, false);
		assert.equal(result.writeIsolation?.applied, false);
		assert.equal(result.writeIsolation?.failClosed, true);
		assert.match(result.spawnError ?? '', /unavailable|protected state|overlaps protected state/);
	}
	const permittedScratch = join(root, 'scratch');
	const noLease = await spawnPiAgent({ ...base, writeIsolation: {
		enabled: true, cwd: root, platform: 'linux', backend: 'bubblewrap', backendPath: '/usr/bin/bwrap',
		tempPaths: [permittedScratch], protectedStateRoots: [state],
	} }, { onProcess: () => assert.fail('sandboxed pilot launched without a physical lease') });
	assert.equal(noLease.lifecycle?.launched, false);
	assert.equal(noLease.spawnError, 'sandboxed_role_authority_unavailable');
});
