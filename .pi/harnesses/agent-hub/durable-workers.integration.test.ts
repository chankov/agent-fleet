import assert from "node:assert/strict";
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { EventEmitter, once } from 'node:events';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "./durable-sqlite.ts";
import test from "node:test";
import { roleAttemptStorePath, runResearcherReadAttempt, type ResearcherReadAttempt } from './durable-role-attempt.ts';
import { PILOT_SUBMIT_RESULT_PREFIX, RESEARCH_SDK_CATALOG } from './durable-role-protocol.ts';
import { durableInspectionExtensions } from './safety-routing.ts';
import { spawnPiAgent } from './spawn.ts';
import { exercise } from "./durable-entry.fixture.ts";
import { durableHubStoreAddress, privateDirectory } from './durable-entry-store.ts';
import { PROFILE_ENV } from './policy/profile-runtime.ts';
import { createDamageHubSession } from './damage-guard-hub.ts';
import type { DamagePhysicalLease } from './damage-guard-owners.ts';
import { normalizeSystem1Config } from '../lib/system1/config-v2.js';
import { nativeSandboxAvailable } from './write-isolation.ts';
import { supportsRoleReadTarget } from './durable-role-read-target.ts';

for (const scenario of ['editor-permissions', 'editor-crash', 'editor-bridge', 'editor-approval', 'editor-allow'] as const) {
	test(`Durable role permissions: ${scenario}`, { timeout: 120_000 }, t => exercise(t, false, scenario));
}

test('public Durable recovery refuses to continue an interrupted native reviewer', { timeout: 110_000 }, async t => exercise(t, false, 'recover-interrupted'));

test('A1: normal Durable ingress settles a native inspection reviewer', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'a1-dispatch');
});

test('A1: Damage Control refuses a native reviewer\'s protected read without settling', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'a1-dispatch-deny');
});
test('A1: a background reviewer leaves the operator free and its result starts the next turn', { timeout: 120_000 }, async t => {
	await exercise(t, false, 'a1-background');
});
test('a background editor holds the operator\'s shell and writes until its result arrives', { timeout: 150_000 }, async t => {
	await exercise(t, false, 'editor-background');
});
test('a stopped background agent wakes nobody and can be dispatched again', { timeout: 150_000 }, async t => {
	await exercise(t, false, 'stop-background');
});

test('A1: Durable UI slash restart reruns the native reviewer without a Hub turn', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'a1-command-restart');
});

test('A1: Durable UI refuses local continuation but preserves passive inspection', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'a1-command-recover');
});

test('A1: normal Durable ingress runs spawn_research on the native researcher catalog', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'a1-research');
});

for (const role of ['researcher', 'reviewer'] as const) {
	test(`Step 4: Durable ${role} reads its source and cannot write it through the worker catalog`, { timeout: 110_000 }, async t => {
		await exercise(t, false, false, tmpdir(), { role, id: `permissions-${role}`, probeWrite: true });
	});
}

test('A3: four normal ingress results survive Hub restart; uncertain work is fenced', { timeout: 180_000 }, async t => {
	for (const assignment of [
		{ role: 'researcher', id: 'research-admission' },
		{ role: 'researcher', id: 'research-correlation' },
		{ role: 'reviewer', id: 'review-manifest' },
		{ role: 'reviewer', id: 'review-checkpoint' },
		{ role: 'researcher', id: 'research-interrupted', interrupt: true },
	] as const) {
		await exercise(t, false, false, tmpdir(), assignment);
	}
});

test('A4 normal Durable ingress reads the plan, runs one real researcher and answers in three host turns', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'research');
});

test('A4 Durable ingress reports the real Fleet researcher silence stop', { timeout: 240_000 }, async t => {
	await exercise(t, false, 'research-budget');
});

test('A4 cancelling the Durable prompt stops its native researcher without another Hub turn', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'research-cancel');
});

test('Durable ingress refuses research if its Fleet journal binding disappears after host admission', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'research-journal-lost');
});

test('Durable ingress cancels a running researcher if its Fleet journal binding disappears', { timeout: 110_000 }, async t => {
	await exercise(t, false, 'research-journal-lost-running');
});

async function observeInFreshProcess(attempt: ResearcherReadAttempt) {
	const moduleUrl = new URL('./durable-role-attempt.ts', import.meta.url).href;
	const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
		import { observeResearcherReadAttempt } from ${JSON.stringify(moduleUrl)};
		const observed = observeResearcherReadAttempt(JSON.parse(process.argv[1]));
		console.log(JSON.stringify({ pid: process.pid, observed }));
	`, JSON.stringify(attempt)], { timeout: 10_000 });
	const { pid, observed } = JSON.parse(stdout);
	assert.notEqual(pid, process.pid);
	return observed;
}

async function fixtureModel() {
	const calls: { pid?: string; authorization?: string; sawPreparedInstructions: boolean }[] = [];
	const submitSchemas: unknown[] = [];
	let interruptedRequests = 0;
	const streamEvents = new EventEmitter();
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const body = JSON.parse(Buffer.concat(chunks).toString()) as {
			messages: { role: string; content: unknown }[];
			tools?: { function?: { name: string; parameters?: unknown } }[];
		};
		calls.push({ pid: req.headers["x-fixture-process"] as string | undefined, authorization: req.headers.authorization,
			sawPreparedInstructions: body.messages.some(message => message.role === 'system' && JSON.stringify(message.content).includes('PREPARED-FLEET-INSTRUCTIONS')) });
		const blob = JSON.stringify(body.messages);
		if (blob.includes('STALL-PROVIDER-RESPONSE')) {
			res.once('close', () => {
				if (!res.writableEnded) { interruptedRequests++; streamEvents.emit('interrupted'); }
			});
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.flushHeaders();
			streamEvents.emit('started');
			return;
		}
		if (blob.includes('INSPECTION-RESULT')) {
			submitSchemas.push(body.tools?.find(tool => tool.function?.name === 'submit_result')?.function?.parameters);
			const replies = body.messages.filter(message => message.role === 'tool').length;
			const unread = blob.includes('INSPECTION-UNREAD');
			const payload = {
				status: 'completed', summary: 'cited the guarded read', changed_files: [],
				assertions_proven: unread ? [] : [{ id: 'A1', evidence: 'notes.txt' }],
				assertions_unproven: [], assertions_failed: [], tests_run: [],
				open_risks: [], requires_user_decision: [], evidence: [{ path: unread ? 'missing-evidence.txt' : 'notes.txt' }],
			};
			const tools = replies === 0
				? [{ name: 'read', arguments: JSON.stringify({ path: 'notes.txt' }) }]
				: replies === 1 ? [{ name: 'submit_result', arguments: JSON.stringify(payload) }] : [];
			const delta = tools.length
				? { role: 'assistant', tool_calls: tools.map((fn, index) => ({ index, id: `inspection-${replies}-${index}`, type: 'function', function: fn })) }
				: { role: 'assistant', content: 'operator-prose-not-acceptance' };
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: tools.length ? 'tool_calls' : 'stop' }]) {
				res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [choice], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
			}
			res.end('data: [DONE]\n\n');
			return;
		}
		if (blob.includes('PILOT-SUBMIT')) {
			submitSchemas.push(body.tools?.find(tool => tool.function?.name === 'submit_result')?.function?.parameters);
			const replies = body.messages.filter(message => message.role === 'tool').length;
			const evidencePath = blob.includes('PILOT-SUBMIT-BAD') ? 'not-read.txt' : 'notes.txt';
			const early = blob.includes('PILOT-SUBMIT-EARLY');
			const denied = blob.includes('PILOT-SUBMIT-DENIED');
			const duplicate = blob.includes('PILOT-SUBMIT-DUPLICATE');
			const payload = {
				status: 'completed', summary: 'cited the guarded read', changed_files: [],
				assertions_proven: evidencePath === 'notes.txt' ? [{ id: 'A1', evidence: 'notes.txt' }] : [],
				assertions_unproven: [], assertions_failed: [], tests_run: ['npm run typecheck:hub'],
				open_risks: [], requires_user_decision: [], evidence: [{ path: evidencePath }],
			};
			const read = (path: string) => ({ name: 'read', arguments: JSON.stringify({ path }) });
			const submit = { name: 'submit_result', arguments: JSON.stringify(payload) };
			let tools: typeof submit[];
			if (replies === 0) tools = early ? [submit, read('notes.txt')] : denied ? [read('notes.txt'), read('listed/marker.txt')] : [read('notes.txt')];
			else tools = (replies === 1 && !early) || (replies === 2 && denied) ? (duplicate ? [submit, submit] : [submit]) : [];
			const delta = tools.length
				? { role: 'assistant', tool_calls: tools.map((fn, index) => ({ index, id: `phase-${replies}-${index}`, type: 'function', function: fn })) }
				: { role: 'assistant', content: 'operator-prose-not-acceptance' };
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: tools.length ? 'tool_calls' : 'stop' }]) {
				res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [choice], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
			}
			res.end('data: [DONE]\n\n');
			return;
		}
		if (blob.includes('TWO-GUARDED-READS')) {
			const mixed = blob.includes('DENY-FIRST') || blob.includes('DENY-LAST');
			const paths = blob.includes('DENY-FIRST') ? ['protected.txt', 'notes.txt'] : ['notes.txt', mixed ? 'protected.txt' : 'extra.txt'];
			const replies = body.messages.filter(message => message.role === 'tool').length;
			const sawBoth = replies === 2 && blob.includes('SOURCE-MARKER') &&
				blob.includes(mixed ? 'zero-access path restricted' : 'EXTRA-MARKER') && !blob.includes('SECRET-MARKER');
			const delta = replies
				? { role: 'assistant', content: sawBoth ? 'operator-saw-both' : 'unexpected-tool-result' }
				: { role: 'assistant', tool_calls: paths.map((path, index) => ({ index, id: `read-${index}`, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path }) } })) };
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: replies ? 'stop' : 'tool_calls' }]) {
				res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [choice], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
			}
			res.end('data: [DONE]\n\n');
			return;
		}
		const path = blob.includes("protected.txt") ? "protected.txt" : "notes.txt";
		const answered = body.messages.some(message => message.role === "tool");
		const delta = answered
			? { role: "assistant", content: blob.includes("zero-access path restricted") ? "operator-saw-denied" : blob.includes("SOURCE-MARKER") ? "operator-saw-SOURCE-MARKER" : "unexpected-tool-result" }
			: { role: "assistant", tool_calls: [{ index: 0, id: "read-1", type: "function", function: { name: "read", arguments: JSON.stringify({ path }) } }] };
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: answered || !("tool_calls" in delta) ? "stop" : "tool_calls" }]) {
			res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "offline", choices: [choice], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
		}
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = (server.address() as { port: number }).port;
	const agentDir = mkdtempSync(join(tmpdir(), "fleet-role-agent-"));
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "fixture",
		models: [{ id: "offline", name: "Offline fixture", contextWindow: 8000, maxTokens: 256 }],
	} } }));
	return { calls, submitSchemas, agentDir, streamEvents, interruptedRequests: () => interruptedRequests, async close() {
		const closed = once(server, 'close');
		server.close();
		server.closeAllConnections();
		await closed;
	} };
}

test('a fresh worker process observes settled and interrupted pilot attempts without replay', { timeout: 35_000, skip: !supportsRoleReadTarget() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-restart-')));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, 'project');
	mkdirSync(cwd);
	mkdirSync(join(cwd, '.pi'));
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: [protected.txt]\n');
	writeFileSync(join(cwd, 'notes.txt'), 'SOURCE-MARKER');
	const fixture = await fixtureModel();
	t.after(async () => {
		await fixture.close();
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const settled: ResearcherReadAttempt = {
		agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'fixture',
		hubSession: '01234567-89ab-4cde-8fed-0123456789ab', taskId: 'task-restart', inputRevision: 'c'.repeat(64),
		dispatchId: 'dispatch-settled', operationId: 'operation-settled', attemptId: 'attempt-settled', practices: ['research'],
		model: { provider: 'fixture', modelId: 'offline' }, scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
		resultContract: 'one finding', runBudgetMs: 20_000,
	};
	const hub = durableHubStoreAddress(settled.agentDirectory, cwd, settled.project, settled.hubSession);
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	const moduleUrl = new URL('./durable-role-attempt.ts', import.meta.url).href;
	const workerScript = `
		import { observeResearcherReadAttempt, runResearcherReadAttempt } from ${JSON.stringify(moduleUrl)};
		const request = JSON.parse(process.argv[2]);
		const fetchImpl = globalThis.fetch;
		globalThis.fetch = (input, init) => {
			const headers = new Headers(init?.headers);
			headers.set('x-fixture-process', String(process.pid));
			return fetchImpl(input, { ...init, headers });
		};
		const result = process.argv[1] === 'observe' ? observeResearcherReadAttempt(request)
			: await runResearcherReadAttempt(request, { admit: () => true, signal: new AbortController().signal });
		console.log(JSON.stringify({ pid: process.pid, result }));
	`;
	const env = { ...process.env, PI_CODING_AGENT_DIR: fixture.agentDir };
	delete env[PROFILE_ENV];
	const args = (mode: 'observe' | 'run', attempt: ResearcherReadAttempt) =>
		['--input-type=module', '--eval', workerScript, mode, JSON.stringify(attempt)];
	const worker = async (mode: 'observe' | 'run', attempt: ResearcherReadAttempt) => {
		const { stdout } = await promisify(execFile)(process.execPath, args(mode, attempt), { env, timeout: 10_000 });
		return JSON.parse(stdout) as { pid: number; result: { status: string; text?: string; childPid?: number } };
	};
	const completed = await worker('run', settled);
	assert.equal(completed.result.status, 'answered', JSON.stringify(completed.result));
	assert.notEqual(completed.pid, completed.result.childPid);
	assert.equal(completed.result.text, 'operator-saw-SOURCE-MARKER');
	assert.deepEqual(fixture.calls.map(call => call.pid), [String(completed.pid), String(completed.pid)]);
	const readback = await worker('observe', settled);
	assert.notEqual(readback.pid, completed.pid);
	assert.deepEqual(readback.result, { status: 'answered', text: completed.result.text });
	assert.equal(fixture.calls.length, 2);

	const interrupted = {
		...settled, prompt: 'STALL-PROVIDER-RESPONSE', dispatchId: 'dispatch-interrupted',
		operationId: 'operation-interrupted', attemptId: 'attempt-interrupted',
	};
	const wait = { signal: AbortSignal.timeout(10_000) };
	const started = once(fixture.streamEvents, 'started', wait);
	const child = spawn(process.execPath, args('run', interrupted), { env, stdio: 'ignore' });
	const closed = once(child, 'close');
	try {
		assert.equal(await Promise.race([started.then(() => 'started'), closed.then(() => 'closed')]), 'started');
		assert.equal(fixture.calls.at(-1)?.pid, String(child.pid));
		assert.equal(child.kill('SIGKILL'), true);
		assert.deepEqual(await closed, [null, 'SIGKILL']);
	} finally {
		if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
		await closed;
	}
	const afterCrash = await worker('observe', interrupted);
	assert.notEqual(afterCrash.pid, child.pid);
	assert.deepEqual(afterCrash.result, { status: 'effect_unknown' });
	assert.equal((await worker('run', interrupted)).result.status, 'effect_unknown');
	assert.deepEqual((await worker('observe', settled)).result, readback.result, 'the other worker receipt is unchanged');
	assert.equal(fixture.calls.length, 3, 'neither passive readback nor the refused rerun starts another provider request');
});

test('one researcher read uses the parent durable loop and a separate sdk tool child', { timeout: 50_000, skip: !supportsRoleReadTarget() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-worker-')));
	const cwd = join(root, "project");
	mkdirSync(cwd);
	mkdirSync(join(cwd, '.pi'));
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: [protected.txt]\n');
	writeFileSync(join(cwd, "notes.txt"), "SOURCE-MARKER");
	writeFileSync(join(cwd, "protected.txt"), "SECRET-MARKER");
	const fixture = await fixtureModel();
	t.after(() => {
		rmSync(root, { recursive: true, force: true });
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	const previousStore = process.env.AF_DURABLE_STORE;
	process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
	process.env.AF_DURABLE_STORE = join(root, "must-not-reach-child");
	const original = globalThis.fetch;
	let admissionCurrent = true;
	const admit = () => admissionCurrent;
	globalThis.fetch = (input, init) => {
		const headers = new Headers(init?.headers);
		headers.set("x-fixture-process", String(process.pid));
		const response = original(input, { ...init, headers });
		if (typeof init?.body !== 'string' || !init.body.includes('END-LIVE-ADMISSION')) return response;
		return response.then(value => { admissionCurrent = false; return value; });
	};
	const journal: { customType: string; data: unknown }[] = [];
	const guardSession = createDamageHubSession({
		root: cwd, snapshot: normalizeSystem1Config({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true }, include: ['docs'] } },
		}),
		taskId: () => 'worker-fixture', append: (customType, data) => journal.push({ customType, data }), entries: () => journal,
		canRead: () => true, selected: true, childAuthority: { taskToken: () => 'worker-fixture-token', admit },
		ask: async () => assert.fail('read-only fixture must not ask for approval'),
	});
	try {
		guardSession.accept('Read the fixture with live parent authority.');
		await guardSession.start();
		const registration = guardSession.prepare({ ownerId: 'researcher', cwd, tools: ['read'], admit });
		assert.ok(registration);
		const leases: DamagePhysicalLease[] = [];
		const owner = new AbortController();
		const run = (attempt: ResearcherReadAttempt) => runResearcherReadAttempt(attempt, { signal: owner.signal, admit, damageRegistration: {
			...registration, async open(physical) {
				const lease = await registration.open(physical);
				assert.equal(lease.validate(), true);
				leases.push(lease);
				return lease;
			},
		} });
		const readAttempt = {
			agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'agent-fleet',
			hubSession: '01234567-89ab-4cde-8fed-0123456789ab', taskId: 'worker-fixture', inputRevision: 'a'.repeat(64),
			dispatchId: 'dispatch-read', operationId: 'operation-read', attemptId: 'attempt-read', practices: ['research'],
			model: { provider: 'fixture', modelId: 'offline' }, scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
			instructions: 'PREPARED-FLEET-INSTRUCTIONS: use the admitted read tool only.', thinkingLevel: 'off', runBudgetMs: 40_000,
			extensions: [fileURLToPath(new URL('../damage-control-continue/index.ts', import.meta.url))],
			resultContract: 'one finding',
		};
		const hub = durableHubStoreAddress(readAttempt.agentDirectory, cwd, readAttempt.project, readAttempt.hubSession);
		privateDirectory(hub.root);
		privateDirectory(hub.directory);
		const readStore = roleAttemptStorePath(readAttempt);
		const oldProfile = process.env[PROFILE_ENV];
		try {
			process.env[PROFILE_ENV] = JSON.stringify({
				name: 'different-model-only',
				profile: { version: 2, defaults: { model: 'fixture/not-offline' }, 'allowed-models': ['fixture/not-offline'] },
			});
			const refused = await run(readAttempt);
			assert.equal(refused.reason, 'model_profile_refused');
			assert.equal(fixture.calls.length, 0, 'disallowed model is blocked before the Durable loop');
			assert.equal(existsSync(readStore), false);
		} finally {
			if (oldProfile === undefined) delete process.env[PROFILE_ENV];
			else process.env[PROFILE_ENV] = oldProfile;
		}
		assert.deepEqual(await observeInFreshProcess(readAttempt), { status: 'not_started' });
		assert.equal(existsSync(readStore), false, 'observation does not create a store');
		const concurrent = await Promise.all([run(readAttempt), run(readAttempt)]);
		const answered = concurrent.find(result => result.status === 'answered');
		assert.ok(answered, JSON.stringify(concurrent));
		assert.equal(concurrent.filter(result => result.status === 'effect_unknown').length, 1);
		assert.equal(answered.replayed, false);
		assert.equal(answered.text, "operator-saw-SOURCE-MARKER");
		assert.notEqual(answered.childPid, process.pid);
		assert.equal(answered.frame?.executed, true);
		assert.equal(answered.frame?.hooks.beforeToolCall, true);
		assert.equal(answered.frame?.hooks.afterToolCall, true);
		assert.equal(answered.frame?.modelLoop, false);
		assert.equal(fixture.calls.every(call => call.pid === String(process.pid)), true);
		assert.equal(fixture.calls.length, 2);
		assert.ok(fixture.calls.every(call => call.authorization === 'Bearer fixture'));
		assert.ok(fixture.calls.every(call => call.sawPreparedInstructions), 'prepared instructions reach every request as system instructions');
		assert.equal(leases.length, 1, 'one physical read acquired the existing Damage Control lease');
		assert.equal(leases[0].identity.signal.aborted, true, 'physical lease is revoked after close');
		assert.equal((await run(readAttempt)).status, 'effect_unknown');
		assert.equal((await run({ ...readAttempt, prompt: 'Other input' })).status, 'conflict');
		assert.deepEqual(await observeInFreshProcess(readAttempt), { status: 'answered', text: answered.text });
		assert.deepEqual(await observeInFreshProcess({ ...readAttempt, taskId: 'other-task' }), { status: 'conflict' });
		for (const changed of [{ instructions: 'different rules' }, { thinkingLevel: 'low' as const }, { runBudgetMs: 39_000 }, { extensions: undefined }]) {
			assert.deepEqual(await observeInFreshProcess({ ...readAttempt, ...changed }), { status: 'conflict' });
		}
		assert.equal((await run({ ...readAttempt, inputRevision: 'b'.repeat(64) })).status, 'conflict');
		assert.equal((await run({ ...readAttempt, attemptId: 'second-attempt-for-same-dispatch' })).status, 'conflict');
		const incomplete = { ...readAttempt, agentDirectory: join(root, 'fixture-without-claim') };
		privateDirectory(incomplete.agentDirectory);
		const incompleteHub = durableHubStoreAddress(incomplete.agentDirectory, cwd, incomplete.project, incomplete.hubSession);
		privateDirectory(incompleteHub.root);
		privateDirectory(incompleteHub.directory);
		const incompleteStore = roleAttemptStorePath(incomplete);
		mkdirSync(incompleteStore, { mode: 0o700 });
		for (const name of ['role-attempt.json', 'role-receipt.json']) {
			copyFileSync(join(readStore, name), join(incompleteStore, name));
		}
		assert.deepEqual(await observeInFreshProcess(incomplete), { status: 'conflict' });
		assert.equal((await run(incomplete)).reason, 'execution_state_without_claim');
		unlinkSync(join(incompleteStore, 'role-receipt.json'));
		copyFileSync(join(readStore, 'conversation.sqlite'), join(incompleteStore, 'conversation.sqlite'));
		assert.equal((await run(incomplete)).reason, 'execution_state_without_claim');
		assert.equal(existsSync(join(incompleteStore, 'execution-claimed.json')), false);
		assert.equal(fixture.calls.length, 2, 'neither observation, duplicate nor conflict runs the model again');
		const db = new DatabaseSync(join(readStore, 'conversation.sqlite'), { readOnly: true });
		const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
		const entryTable = tables.find(table => table.name.endsWith("entries"))?.name;
		const taskTable = tables.find(table => table.name.endsWith("tasks"))?.name;
		assert.ok(entryTable && taskTable, tables.map(table => table.name).join(","));
		const entries = db.prepare(`SELECT record FROM ${entryTable}`).all() as { record: string }[];
		const tasks = db.prepare(`SELECT kind, status, record FROM ${taskTable}`).all() as { kind: string; status: string; record: string }[];
		db.close();
		assert.equal(entries.some(row => row.record.includes('"provider":"fixture"') && row.record.includes('"model":"offline"')), true);
		assert.equal(tasks.some(row => row.kind.includes("tool") && row.status === "terminal"), true);
		assert.equal(tasks.some(row => row.kind.includes("generation") && row.status === "terminal"), true);
		assert.equal(entries.some(row => row.record.includes("SECRET-MARKER")), false);

		const denied = await run({
			...readAttempt,
			dispatchId: "dispatch-deny", operationId: "operation-deny", attemptId: "attempt-deny", practices: ["research"],
			model: { provider: "fixture", modelId: "offline" }, scope: ["protected.txt"], prompt: "Read protected.txt for the researcher.",
			resultContract: "denial",
		});
		assert.equal(denied.status, "guard_denied", denied.reason);
		assert.equal(denied.frame?.denied, true);
		assert.equal(denied.frame?.executed, false);
		assert.match(denied.frame?.text ?? '', /Access to zero-access path restricted: protected\.txt/);
		assert.equal(denied.text, 'operator-saw-denied');
		assert.equal(JSON.stringify(denied).includes("SECRET-MARKER"), false);

		const callsBeforeCancel = fixture.calls.length;
		const controller = new AbortController();
		const cancelledAttempt = {
			...readAttempt,
			dispatchId: 'dispatch-cancel', operationId: 'operation-cancel', attemptId: 'attempt-cancel', practices: ['research'],
			model: { provider: 'fixture', modelId: 'offline' }, scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
			resultContract: 'cancelled',
		};
		let closed: Promise<unknown> | undefined;
		let cancelledPid: number | undefined;
		const pending = run({
			...cancelledAttempt, signal: controller.signal, toolHoldMs: 30_000,
			onToolProcess: child => {
				closed = once(child, 'close');
				cancelledPid = child.pid;
				child.once('spawn', () => controller.abort());
			},
		});
		const cancelled = await pending;
		assert.equal(cancelled.status, 'cancelled', cancelled.reason);
		assert.ok(closed && cancelledPid && cancelledPid !== process.pid);
		assert.equal(cancelled.childPid, cancelledPid);
		await closed;
		assert.throws(() => process.kill(cancelledPid!, 0), { code: 'ESRCH' });
		assert.deepEqual(await observeInFreshProcess(cancelledAttempt), { status: 'effect_unknown' });
		const replay = await run(cancelledAttempt);
		assert.equal(replay.status, "effect_unknown");
		assert.equal(replay.replayed, false);
		assert.equal(fixture.calls.length, callsBeforeCancel + 1);

		const beforeBudget = fixture.calls.length;
		const stalled = {
			...readAttempt, dispatchId: 'dispatch-budget',
			operationId: 'operation-budget', attemptId: 'attempt-budget', prompt: 'STALL-PROVIDER-RESPONSE',
			runBudgetMs: 3000,
		};
		const timeout = await run(stalled);
		assert.equal(timeout.status, 'budget_stop', timeout.reason);
		assert.equal(timeout.reason, 'turn_timeout');
		assert.equal(timeout.childPid, undefined);
		assert.deepEqual(await observeInFreshProcess(stalled), { status: 'effect_unknown' });
		assert.equal((await run(stalled)).status, 'effect_unknown');
		assert.equal(fixture.interruptedRequests(), 1, 'the stalled provider stream was actually interrupted');
		assert.equal(fixture.calls.length, beforeBudget + 1, 'budget stop and readback did not replay the model');
		assert.equal(fixture.calls.every(call => call.pid === String(process.pid)), true);

		const beforeRevocation = fixture.calls.length;
		const beforeLeases = leases.length;
		const revoked = {
			...readAttempt, dispatchId: 'dispatch-revoked', attemptId: 'attempt-revoked', operationId: 'operation-revoked',
			prompt: 'END-LIVE-ADMISSION',
		};
		assert.equal((await run(revoked)).reason, 'live_role_admission_unavailable');
		assert.equal(fixture.calls.length, beforeRevocation + 1, 'no second provider request after admission loss');
		assert.equal(leases.length, beforeLeases, 'no physical tool lease after admission loss');
		assert.deepEqual(await observeInFreshProcess(revoked), { status: 'effect_unknown' });
		assert.equal((await run({ ...revoked, dispatchId: 'dispatch-stale' })).reason, 'live_role_admission_unavailable');
		assert.equal(fixture.calls.length, beforeRevocation + 1, 'stale assignment never reaches the provider');

		admissionCurrent = true;
		const liveStream = {
			...stalled, dispatchId: 'dispatch-revoked-stream', attemptId: 'attempt-revoked-stream',
			operationId: 'operation-revoked-stream', runBudgetMs: 20_000,
		};
		const wait = { signal: AbortSignal.timeout(10_000) };
		const streamStarted = once(fixture.streamEvents, 'started', wait);
		const streamStopped = once(fixture.streamEvents, 'interrupted', wait);
		const duringStream = run(liveStream);
		const [refusedDuringStream] = await Promise.all([
			duringStream,
			streamStarted.then(() => owner.abort()),
			streamStopped,
		]);
		assert.equal(refusedDuringStream.reason, 'live_role_admission_unavailable');
		assert.equal(refusedDuringStream.childPid, undefined);
		assert.equal(fixture.calls.length, beforeRevocation + 2, 'owner revocation interrupts the stream without a retry');
		assert.equal(leases.length, beforeLeases, 'revocation never opens a tool lease');
		assert.deepEqual(await observeInFreshProcess(liveStream), { status: 'effect_unknown' });
	} finally {
		await guardSession.dispose();
		globalThis.fetch = original;
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		if (previousStore === undefined) delete process.env.AF_DURABLE_STORE;
		else process.env.AF_DURABLE_STORE = previousStore;
		await fixture.close();
	}
});

test('one SDK child runs two guarded reads and drops transport without late settlement', { timeout: 40_000, skip: !supportsRoleReadTarget() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-lifecycle-')));
	const cwd = join(root, 'project');
	mkdirSync(cwd);
	mkdirSync(join(cwd, '.pi'));
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: [protected.txt]\n');
	writeFileSync(join(cwd, 'notes.txt'), 'SOURCE-MARKER');
	writeFileSync(join(cwd, 'extra.txt'), 'EXTRA-MARKER');
	writeFileSync(join(cwd, 'protected.txt'), 'SECRET-MARKER');
	const fixture = await fixtureModel();
	t.after(async () => {
		rmSync(root, { recursive: true, force: true });
		await fixture.close();
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
	const admit = () => true;
	const journal: { customType: string; data: unknown }[] = [];
	const guardSession = createDamageHubSession({
		root: cwd, snapshot: normalizeSystem1Config({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true }, include: ['docs'] } },
		}),
		taskId: () => 'worker-lifecycle', append: (customType, data) => journal.push({ customType, data }), entries: () => journal,
		canRead: () => true, selected: true, childAuthority: { taskToken: () => 'worker-lifecycle-token', admit },
		ask: async () => assert.fail('read-only fixture must not ask for approval'),
	});
	guardSession.accept('Read both fixture files through one child.');
	await guardSession.start();
	const registration = guardSession.prepare({ ownerId: 'researcher', cwd, tools: ['read'], admit });
	assert.ok(registration);
	const leases: DamagePhysicalLease[] = [];
	const owner = new AbortController();
	const run = (attempt: ResearcherReadAttempt) => runResearcherReadAttempt(attempt, {
		signal: owner.signal, admit, damageRegistration: {
			...registration, async open(physical) {
				const lease = await registration.open(physical);
				leases.push(lease);
				return lease;
			},
		},
	});
	const base = {
		agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'agent-fleet',
		hubSession: '01234567-89ab-4cde-8fed-0123456789ab', practices: ['research'] as const,
		model: { provider: 'fixture', modelId: 'offline' }, inputRevision: 'd'.repeat(64), resultContract: 'two findings',
	};
	const hub = durableHubStoreAddress(base.agentDirectory, cwd, base.project, base.hubSession);
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	try {
		const both = await run({
			...base, taskId: 'worker-lifecycle', dispatchId: 'dispatch-two', operationId: 'operation-two', attemptId: 'attempt-two',
			scope: ['notes.txt', 'extra.txt'], prompt: 'TWO-GUARDED-READS',
		});
		assert.equal(both.status, 'answered', both.reason);
		assert.equal(both.text, 'operator-saw-both');
		assert.equal(both.session?.shutdowns, 1);
		assert.deepEqual(both.session?.catalogTools, ['read']);
		assert.equal(both.session?.toolPids.length, 2);
		assert.equal(both.session?.toolPids[0], both.session?.toolPids[1]);
		assert.notEqual(both.session?.toolPids[0], process.pid);
		assert.equal(leases.length, 1, 'both reads share one physical child lease');
		assert.equal(fixture.calls.length, 2, 'both reads were requested in the same model turn');
		for (const order of ['DENY-FIRST', 'DENY-LAST']) {
			const attempt = {
				...base, taskId: 'worker-lifecycle', dispatchId: `dispatch-${order}`, operationId: `operation-${order}`,
				attemptId: `attempt-${order}`, scope: ['notes.txt', 'protected.txt'], prompt: `TWO-GUARDED-READS ${order}`,
			};
			const before = fixture.calls.length;
			const mixed = await run(attempt);
			assert.equal(mixed.status, 'guard_denied', mixed.reason);
			assert.equal(mixed.text, 'operator-saw-both');
			assert.equal(mixed.frame?.path, 'protected.txt');
			assert.equal(mixed.session?.shutdowns, 1);
			assert.deepEqual(mixed.session?.toolPids, [mixed.childPid, mixed.childPid]);
			assert.equal(fixture.calls.length - before, 2);
			const store = roleAttemptStorePath(attempt);
			for (const index of [1, 2]) assert.ok(existsSync(join(store, `tool-frame-read-${attempt.attemptId}-${index}.json`)));
			assert.deepEqual(await observeInFreshProcess(attempt), { status: 'guard_denied', text: 'operator-saw-both' });
		}
		let lost: { pid?: number; stdout?: { destroy(): void } | null; stdin?: { destroy(): void } | null } | undefined;
		const beforeDrop = fixture.calls.length;
		const dropped = await run({
			...base, taskId: 'worker-lifecycle', dispatchId: 'dispatch-drop', operationId: 'operation-drop', attemptId: 'attempt-drop',
			scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.', toolHoldMs: 5_000,
			onToolProcess: child => { lost = child; },
			onToolAccepted: () => { lost?.stdout?.destroy(); lost?.stdin?.destroy(); },
		});
		assert.equal(dropped.status, 'parity_unproven');
		assert.equal(dropped.reason, 'incomplete_transport');
		assert.equal(dropped.text, undefined);
		assert.equal(fixture.calls.length - beforeDrop, 1, 'lost transport forbids a follow-up model request');
		const lostPid = lost?.pid;
		assert.ok(lostPid);
		assert.throws(() => process.kill(lostPid, 0), { code: 'ESRCH' });
		assert.equal(leases.at(-1)?.identity.signal.aborted, true, 'physical read lease revoked');
		assert.equal(existsSync(join(roleAttemptStorePath({
			agentDirectory: base.agentDirectory, cwd, project: base.project, hubSession: base.hubSession, dispatchId: 'dispatch-drop',
		}), 'role-receipt.json')), false);
		assert.deepEqual(await observeInFreshProcess({
			...base, taskId: 'worker-lifecycle', dispatchId: 'dispatch-drop', operationId: 'operation-drop', attemptId: 'attempt-drop',
			scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
		}), { status: 'effect_unknown' });
	} finally {
		await guardSession.dispose();
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

test('pilot sandbox protects live owner roots and cancels the pinned SDK child', { timeout: 50_000, skip: !supportsRoleReadTarget() || !nativeSandboxAvailable() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-sandbox-')));
	const cwd = join(root, 'project');
	const scratch = join(root, 'scratch');
	const evidenceSessionDir = join(root, 'fleet-evidence');
	const journalDir = join(root, 'pi-journal');
	const actualJournal = join(journalDir, 'session.jsonl');
	const journalDirAlias = join(root, 'journal-dir');
	const journalFile = join(journalDirAlias, 'session.jsonl');
	const receiptFile = join(evidenceSessionDir, 'result.json');
	for (const dir of [cwd, scratch, evidenceSessionDir, journalDir]) mkdirSync(dir);
	symlinkSync(journalDir, journalDirAlias, 'dir');
	writeFileSync(actualJournal, '{}\n');
	writeFileSync(receiptFile, '{}\n');
	mkdirSync(join(cwd, '.pi'));
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: [protected.txt]\n');
	writeFileSync(join(cwd, 'notes.txt'), 'SOURCE-MARKER');
	const fixture = await fixtureModel();
	t.after(async () => {
		rmSync(root, { recursive: true, force: true });
		await fixture.close();
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
	const admit = () => true;
	const journal: { customType: string; data: unknown }[] = [];
	const guardSession = createDamageHubSession({
		root: cwd, snapshot: normalizeSystem1Config({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true }, include: ['docs'] } },
		}),
		taskId: () => 'worker-sandbox', append: (customType, data) => journal.push({ customType, data }), entries: () => journal,
		canRead: () => true, selected: true, childAuthority: { taskToken: () => 'worker-sandbox-token', admit },
		ask: async () => assert.fail('read-only fixture must not ask for approval'),
	});
	guardSession.accept('Read the fixture inside the existing sandbox.');
	await guardSession.start();
	const registration = guardSession.prepare({ ownerId: 'researcher', cwd, tools: ['read'], admit });
	assert.ok(registration);
	const leases: DamagePhysicalLease[] = [];
	const owner = new AbortController();
	const run = (attempt: ResearcherReadAttempt) => runResearcherReadAttempt(attempt, {
		signal: owner.signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile }), damageRegistration: {
			...registration, async open(physical) {
				const lease = await registration.open(physical);
				leases.push(lease);
				return lease;
			},
		},
	});
	const base = {
		agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'agent-fleet',
		hubSession: '01234567-89ab-4cde-8fed-0123456789ab', practices: ['research'] as const,
		model: { provider: 'fixture', modelId: 'offline' }, inputRevision: 'e'.repeat(64), resultContract: 'one finding',
		pilotNativeIsolation: { enabled: true as const, tempPaths: [scratch] },
	};
	const hub = durableHubStoreAddress(base.agentDirectory, cwd, base.project, base.hubSession);
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	let supervisorCommand = '';
	try {
		const refusal = {
			...base, taskId: 'worker-sandbox', dispatchId: 'dispatch-refusal', operationId: 'operation-refusal', attemptId: 'attempt-refusal',
			scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
			onToolProcess: () => assert.fail('refused pilot launched'),
		};
		const noOwner = await runResearcherReadAttempt(refusal, { signal: owner.signal, admit, damageRegistration: registration });
		assert.equal(noOwner.reason, 'protected_live_state_unavailable');
		const noLease = await runResearcherReadAttempt(refusal, { signal: owner.signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile }) });
		assert.equal(noLease.reason, 'live_role_admission_unavailable');
		const journalLeafAlias = join(root, 'journal-leaf.jsonl');
		symlinkSync(actualJournal, journalLeafAlias);
		const aliasLeaf = await runResearcherReadAttempt(refusal, {
			signal: owner.signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile: journalLeafAlias }), damageRegistration: registration,
		});
		assert.equal(aliasLeaf.reason, 'protected_live_state_unavailable');
		assert.equal(fixture.calls.length, 0, 'missing or invalid owner state or lease refuses before model work');
		const rebound = { ...refusal, dispatchId: 'dispatch-rebound', attemptId: 'attempt-rebound' };
		const savedJournal = join(journalDir, 'saved.jsonl');
		const beforeRebind = fixture.calls.length;
		let reboundLease: DamagePhysicalLease | undefined;
		try {
			const refusedRebind = await runResearcherReadAttempt(rebound, {
				signal: owner.signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile }), damageRegistration: {
					...registration, async open(physical) {
						reboundLease = await registration.open(physical);
						renameSync(actualJournal, savedJournal);
						writeFileSync(actualJournal, '{}\n');
						return reboundLease;
					},
				},
			});
			assert.equal(refusedRebind.reason, 'live_role_admission_unavailable');
			assert.equal(reboundLease?.identity.signal.aborted, true);
			assert.equal(existsSync(join(roleAttemptStorePath(rebound), 'role-receipt.json')), false);
			assert.equal(fixture.calls.length - beforeRebind, 1, 'no second provider call after the owner state changed');
		} finally {
			if (existsSync(savedJournal)) renameSync(savedJournal, actualJournal);
		}
		for (const [i, dir] of [evidenceSessionDir, journalDir].entries()) {
			const before = fixture.calls.length;
			const attempt = {
				...refusal, dispatchId: `dispatch-overlap-${i}`, attemptId: `attempt-overlap-${i}`,
				pilotNativeIsolation: { enabled: true as const, tempPaths: [dir] },
			};
			const rejected = await run(attempt);
			assert.equal(rejected.reason, 'write grant overlaps protected state root');
			assert.equal(existsSync(join(roleAttemptStorePath(attempt), 'role-receipt.json')), false);
			assert.equal(fixture.calls.length - before, 1, 'overlap refusal forbids a follow-up model request');
		}
		const answered = await run({
			...base, taskId: 'worker-sandbox', dispatchId: 'dispatch-sandbox', operationId: 'operation-sandbox', attemptId: 'attempt-sandbox',
			scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
			onToolProcess: proc => {
				supervisorCommand = process.platform === 'linux' ? readFileSync(`/proc/${proc.pid}/cmdline`).toString()
					: execFileSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(proc.pid)], { encoding: 'utf8' });
			},
		});
		assert.equal(answered.status, 'answered', answered.reason);
		assert.equal(answered.text, 'operator-saw-SOURCE-MARKER');
		assert.equal(answered.nativeIsolation?.applied, true);
		assert.equal(answered.nativeIsolation?.failClosed, true);
		assert.equal(answered.nativeIsolation?.mechanism, process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap');
		assert.match(supervisorCommand, process.platform === 'darwin' ? /sandbox-exec/ : /bwrap/);
		assert.ok(answered.supervisionPid);
		// bwrap supervises the SDK child; sandbox-exec becomes it.
		if (process.platform === 'darwin') assert.equal(answered.childPid, answered.supervisionPid);
		else assert.notEqual(answered.childPid, answered.supervisionPid, 'SDK pid is pipe correlation, not the wrapper pid');
		assert.equal(answered.session?.shutdowns, 1);
		assert.equal(answered.session?.toolPids[0], answered.childPid);
		assert.equal(leases.at(-1)?.identity.signal.aborted, true);
		const before = fixture.calls.length;
		let supervisor: number | undefined;
		const cancel = new AbortController();
		const cancelAttempt: ResearcherReadAttempt = {
			...base, taskId: 'worker-sandbox', dispatchId: 'dispatch-sandbox-cancel', operationId: 'operation-sandbox-cancel',
			attemptId: 'attempt-sandbox-cancel', scope: ['notes.txt'], prompt: 'Read notes.txt for the researcher.',
			signal: cancel.signal, toolHoldMs: 8_000,
			onToolProcess: proc => { supervisor = proc.pid; },
			onToolAccepted: () => cancel.abort(),
		};
		const cancelled = await run(cancelAttempt);
		assert.equal(cancelled.status, 'cancelled', cancelled.reason);
		assert.equal(fixture.calls.length - before, 1, 'cancellation does not retry unsandboxed');
		assert.ok(supervisor);
		assert.throws(() => process.kill(supervisor, 0), { code: 'ESRCH' });
		assert.ok(cancelled.childPid);
		if (process.platform !== 'darwin') assert.notEqual(cancelled.childPid, supervisor);
		assert.throws(() => process.kill(cancelled.childPid!, 0), { code: 'ESRCH' });
		assert.equal(leases.at(-1)?.identity.signal.aborted, true);
		assert.equal(existsSync(join(roleAttemptStorePath(cancelAttempt), 'role-receipt.json')), false);
		let exitedPid: number | undefined;
		let exitSeen = false;
		const beforeExit = fixture.calls.length;
		const unexpectedExit: ResearcherReadAttempt = {
			...cancelAttempt, dispatchId: 'dispatch-unexpected-exit',
			operationId: 'operation-unexpected-exit', attemptId: 'attempt-unexpected-exit', signal: undefined,
			onToolProcess: proc => { exitedPid = proc.pid; proc.once('exit', () => { exitSeen = true; }); },
			onToolAccepted: () => { assert.ok(exitedPid); process.kill(exitedPid, 'SIGTERM'); },
		};
		const lost = await run(unexpectedExit);
		assert.equal(lost.status, 'parity_unproven', lost.reason);
		assert.equal(lost.reason, 'incomplete_transport');
		assert.equal(lost.text, undefined);
		assert.equal(exitSeen, true);
		assert.equal(fixture.calls.length - beforeExit, 1, 'unexpected supervisor exit fences follow-up provider work');
		assert.equal(existsSync(join(roleAttemptStorePath(unexpectedExit), 'role-receipt.json')), false);
		assert.equal(readFileSync(journalFile, 'utf8'), '{}\n');
		assert.equal(readFileSync(receiptFile, 'utf8'), '{}\n');
	} finally {
		await guardSession.dispose();
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

test('reviewer catalog uses one exact sandboxed SDK read and refuses unsupported calls', { timeout: 180_000, skip: !supportsRoleReadTarget() || !nativeSandboxAvailable() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-role-catalog-')));
	const cwd = join(root, 'project');
	const scratch = join(root, 'scratch');
	const evidenceSessionDir = join(root, 'fleet-evidence');
	const journalDir = join(root, 'pi-journal');
	const journalFile = join(journalDir, 'session.jsonl');
	for (const dir of [cwd, scratch, evidenceSessionDir, journalDir, join(cwd, 'listed'), join(cwd, '.pi')]) mkdirSync(dir, { recursive: true });
	writeFileSync(journalFile, '{}\n');
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: []\n');
	writeFileSync(join(cwd, 'listed', 'marker.txt'), 'LISTED-SOURCE');
	writeFileSync(join(cwd, 'notes.txt'), 'SOURCE-MARKER');
	const fixture = await fixtureModel();
	t.after(async () => {
		rmSync(root, { recursive: true, force: true });
		await fixture.close();
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
	const admit = () => true;
	const journal: { customType: string; data: unknown }[] = [];
	const guardSession = createDamageHubSession({
		root: cwd, snapshot: normalizeSystem1Config({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true }, include: ['docs'] } },
		}),
		taskId: () => 'worker-catalog', append: (customType, data) => journal.push({ customType, data }), entries: () => journal,
		canRead: () => true, selected: true, childAuthority: { taskToken: () => 'worker-catalog-token', admit },
		ask: async () => assert.fail('catalog fixture must not ask for approval'),
	});
	guardSession.accept('Review the synthetic document.');
	await guardSession.start();
	const registration = guardSession.prepare({ ownerId: 'reviewer', cwd, tools: ['read'], admit });
	assert.ok(registration);
	const requestedLeases: string[][] = [];
	const owner = new AbortController();
	const authority = {
		signal: owner.signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile }),
		damageRegistration: { ...registration, async open(physical: Parameters<typeof registration.open>[0]) {
			const lease = await registration.open(physical);
			requestedLeases.push([...physical.tools]);
			assert.deepEqual(lease.identity.tools, ['read']);
			return lease;
		} },
	};
	const base = {
		agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'agent-fleet',
		hubSession: '01234567-89ab-4cde-8fed-0123456789ab', practices: ['review'] as const,
		model: { provider: 'fixture', modelId: 'offline' }, inputRevision: 'f'.repeat(64), resultContract: 'review finding',
		role: 'reviewer' as const, catalog: ['read'] as const,
		pilotNativeIsolation: { enabled: true as const, tempPaths: [scratch] },
	};
	const hub = durableHubStoreAddress(base.agentDirectory, cwd, base.project, base.hubSession);
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	try {
		const unsandboxed = await runResearcherReadAttempt({ ...base, pilotNativeIsolation: undefined, taskId: 'task-no-sandbox', dispatchId: 'dispatch-no-sandbox', operationId: 'operation-no-sandbox', attemptId: 'attempt-no-sandbox', scope: ['listed'], prompt: 'REVIEWER-CATALOG' }, authority);
		assert.equal(unsandboxed.reason, 'physical_catalog_authority_unavailable');
		assert.equal(fixture.calls.length, 0);
		const unleasable = await runResearcherReadAttempt({
			...base, catalog: ['read', 'ls'], taskId: 'task-unleasable', dispatchId: 'dispatch-unleasable', operationId: 'operation-unleasable', attemptId: 'attempt-unleasable',
			scope: ['listed', 'listed/marker.txt'], prompt: 'REVIEWER-CATALOG list the synthetic directory then read its marker.',
		}, authority);
		assert.equal(unleasable.reason, 'unadmitted_role_catalog');
		assert.equal(fixture.calls.length, 0, 'an unleasable catalog does not start a provider call');
		const providedCatalog = ['read'];
		const review = {
			...base, catalog: providedCatalog, taskId: 'worker-catalog', dispatchId: 'dispatch-reviewer', operationId: 'operation-reviewer', attemptId: 'attempt-reviewer',
			scope: ['notes.txt'], prompt: 'Read notes.txt for the reviewer.',
		};
		const pendingReview = runResearcherReadAttempt(review, authority);
		providedCatalog.push('ls');
		const reviewed = await pendingReview;
		assert.deepEqual(requestedLeases, [['read']]);
		assert.deepEqual(await observeInFreshProcess({ ...review, catalog: ['read'], role: 'researcher' }), { status: 'conflict' });
		assert.equal(reviewed.status, 'answered', reviewed.reason);
		assert.equal(reviewed.text, 'operator-saw-SOURCE-MARKER');
		assert.equal(reviewed.nativeIsolation?.applied, true);
		assert.deepEqual(reviewed.session?.catalogTools, ['read']);
		const marker = JSON.parse(readFileSync(join(roleAttemptStorePath({
			agentDirectory: base.agentDirectory, cwd, project: base.project, hubSession: base.hubSession, dispatchId: 'dispatch-reviewer',
		}), 'role-attempt.json'), 'utf8'));
		assert.equal(marker.role, 'reviewer');
		assert.deepEqual(marker.catalog, ['read']);
		const probeDir = join(root, 'probe-store');
		mkdirSync(probeDir);
		const probeAttempt = { role: 'reviewer', taskId: 'worker-catalog', dispatchId: 'probe', operationId: 'probe', attemptId: 'probe' } as const;
		const wrongOwner = guardSession.prepare({ ownerId: 'researcher', cwd, tools: ['read'], admit });
		assert.ok(wrongOwner);
		let otherLease: DamagePhysicalLease | undefined;
		for (const [prepared, reason, attempt] of [
			[wrongOwner, /damage_durable_attempt_mismatch/, probeAttempt],
			[registration, /damage_durable_attempt_mismatch/, { ...probeAttempt, taskId: 'other-task' }],
			[{ ...registration, async open(physical: Parameters<typeof registration.open>[0]) {
				assert.deepEqual(physical.durableAttempt, probeAttempt);
				otherLease = await registration.open({ ...physical, durableAttempt: Object.freeze({ ...probeAttempt, attemptId: 'other-attempt' }) });
				return otherLease;
			} }, /damage_physical_lease_invalid/, probeAttempt],
		] as const) {
			const mismatch = await spawnPiAgent({
				model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read', prompt: '', cwd,
				sessionFile: join(probeDir, 'mismatch.jsonl'), damageRegistration: prepared,
				writeIsolation: { enabled: true, cwd, tempPaths: [scratch], protectedStateRoots: [hub.root, evidenceSessionDir, journalDir] },
				durableRoleTool: { storeDir: probeDir, role: 'reviewer', attempt, attach: () => assert.fail('mismatched lease attached') },
			}, { onProcess: () => assert.fail('mismatched lease launched') });
			assert.equal(mismatch.lifecycle?.launched, false);
			assert.match(mismatch.spawnError ?? '', reason);
		}
		assert.ok(otherLease);
		assert.ok(Object.isFrozen(otherLease));
		assert.ok(Object.isFrozen(otherLease.assignment));
		assert.equal(otherLease.identity.signal.aborted, true);
		let probeDone: Promise<Awaited<ReturnType<typeof spawnPiAgent>>> | undefined;
		const attached = new Promise<import('./durable-role-protocol.ts').DurableRoleToolChannel>((resolve, reject) => {
			const timer = setTimeout(() => reject(Error('catalog probe did not attach')), 20_000);
			probeDone = spawnPiAgent({
				model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read', prompt: '',
				cwd, sessionFile: join(probeDir, 'not-a-session.jsonl'), detached: true, noSkills: true, noContextFiles: true,
				damageRegistration: registration,
				writeIsolation: { enabled: true, tempPaths: [scratch], cwd, protectedStateRoots: [hub.root, evidenceSessionDir, journalDir] },
				durableRoleTool: { storeDir: probeDir, role: 'reviewer', catalog: ['read'],
					attempt: probeAttempt, attach(value) { clearTimeout(timer); resolve(value); } },
			});
			void probeDone.catch(reject);
		});
		const live = await attached;
		const reported = await live.catalog;
		assert.deepEqual(reported.tools, ['read']);
		assert.equal(reported.tools.includes('grep') || reported.tools.includes('ls'), false);
		const secret = 'probe-secret';
		const unknown = await live.call({
			secret, challenge: 'grep', attemptId: 'probe', callId: 'grep-1', tool: 'grep', path: 'listed',
			arguments: { path: 'listed', pattern: 'LISTED' }, scope: ['listed'],
		});
		assert.equal(unknown.executed, false);
		assert.equal(unknown.denied, true);
		assert.match(unknown.text, /grep is refused|Damage-Control/);
		const badArguments = await live.call({
			secret, challenge: 'args', attemptId: 'probe', callId: 'read-bad', tool: 'read', path: 'listed/marker.txt',
			arguments: { path: 'listed/marker.txt', glob: '*' }, scope: ['listed', 'listed/marker.txt'],
		});
		assert.equal(badArguments.executed, false);
		assert.equal(badArguments.denied, true);
		assert.match(badArguments.text, /canonical arguments|Damage-Control/);
		const outside = await live.call({
			secret, challenge: 'scope', attemptId: 'probe', callId: 'read-outside', tool: 'read', path: 'listed/marker.txt',
			arguments: { path: 'listed/marker.txt' }, scope: ['notes.txt'],
		});
		assert.equal(outside.executed, false);
		assert.equal(outside.denied, true);
		assert.match(outside.text, /exact scoped regular file/);
		assert.doesNotMatch(outside.text, /LISTED-SOURCE/);
		await live.shutdown();
		assert.equal((await probeDone)?.exitCode, 0);
		const closed = await spawnPiAgent({
			model: 'fixture/offline', activeProfileSnapshot: undefined, thinking: 'off', tools: 'read,grep', prompt: '',
			cwd, sessionFile: join(probeDir, 'refused.jsonl'),
			durableRoleTool: { storeDir: probeDir, role: 'reviewer', catalog: ['read', 'ls'], attach: () => assert.fail('unadmitted catalog attached') },
		});
		assert.equal(closed.spawnError, 'durable_role_tool_parity_unproven');
		assert.equal(closed.lifecycle?.launched, false);
		writeFileSync(join(cwd, 'not-read.txt'), 'SECRET-NOT-READ');
		const cited = {
			...base, resultContract: `${PILOT_SUBMIT_RESULT_PREFIX}${JSON.stringify(['A1'])}`,
			taskId: 'worker-catalog', dispatchId: 'dispatch-submit', operationId: 'operation-submit', attemptId: 'attempt-submit',
			scope: ['notes.txt'], prompt: 'PILOT-SUBMIT Read notes.txt and cite it.',
		};
		const submitted = await runResearcherReadAttempt(cited, authority);
		assert.equal(submitted.status, 'answered', submitted.reason);
		assert.equal(submitted.text, 'operator-prose-not-acceptance');
		assert.ok(fixture.submitSchemas.length > 0);
		for (const schema of fixture.submitSchemas) {
			assert.ok(schema && typeof schema === 'object' && 'properties' in schema);
			assert.match(JSON.stringify(schema), /assertions_proven/);
			assert.match(JSON.stringify(schema), /"const":"A1"/);
		}
		assert.notEqual(submitted.text, submitted.specialistResult?.summary);
		assert.equal(submitted.specialistResult?.assertions_proven[0]?.evidence, 'notes.txt');
		assert.equal(submitted.specialistResult?.evidence[0]?.sha256, createHash('sha256').update('SOURCE-MARKER').digest('hex'));
		assert.equal(submitted.specialistResult?.evidence[0]?.bytes, Buffer.byteLength('SOURCE-MARKER'));
		assert.deepEqual(submitted.specialistResult?.tests_run, ['npm run typecheck:hub']);
		assert.equal('runtimeTests' in submitted, false);
		const receiptPath = join(roleAttemptStorePath(cited), 'role-receipt.json');
		const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
		assert.equal(receipt.acceptance, false);
		assert.equal(receipt.text, 'operator-prose-not-acceptance');
		assert.equal(receipt.specialistResult.evidence[0].path, 'notes.txt');
		assert.deepEqual(requestedLeases.at(-1), ['read']);
		const beforeReadback = fixture.calls.length;
		const beforeReadbackLeases = requestedLeases.length;
		const evidencePath = join(cwd, 'notes.txt');
		const movedEvidence = join(cwd, 'notes-moved.txt');
		renameSync(evidencePath, movedEvidence);
		try {
			assert.deepEqual(await observeInFreshProcess(cited), {
				status: 'answered', text: submitted.text, specialistResult: submitted.specialistResult, acceptance: false,
			});
			assert.deepEqual(await observeInFreshProcess({ ...cited, resultContract: `${PILOT_SUBMIT_RESULT_PREFIX}["A2"]` }), { status: 'conflict' });
		} finally { renameSync(movedEvidence, evidencePath); }
		assert.equal(fixture.calls.length, beforeReadback);
		assert.equal(requestedLeases.length, beforeReadbackLeases);
		assert.deepEqual(JSON.parse(readFileSync(receiptPath, 'utf8')), receipt);
		const variant = (mode: string) => ({
			...cited, dispatchId: `dispatch-submit-${mode}`, operationId: `operation-submit-${mode}`, attemptId: `attempt-submit-${mode}`,
			prompt: `PILOT-SUBMIT-${mode.toUpperCase()}`,
		});
		const assertNoResult = (attempt: ResearcherReadAttempt, result: Awaited<ReturnType<typeof runResearcherReadAttempt>>, reason: string) => {
			assert.equal(result.status, 'parity_unproven');
			assert.equal(result.reason, reason);
			assert.equal(result.specialistResult, undefined);
			assert.equal(existsSync(join(roleAttemptStorePath(attempt), 'role-receipt.json')), false);
		};
		for (const [mode, reason] of [['bad', 'tool_execution_failed'], ['early', 'tool_execution_failed'], ['denied', 'pilot_result_unproven'], ['duplicate', 'pilot_result_unproven']]) {
			const attempt = variant(mode);
			const rejected = await runResearcherReadAttempt(attempt, authority);
			assertNoResult(attempt, rejected, reason);
			if (mode === 'bad' || mode === 'early') assert.match(rejected.frame?.text ?? '', /not backed by a guarded read/);
			assert.doesNotMatch(JSON.stringify(rejected), /SECRET-NOT-READ|LISTED-SOURCE/);
		}
		const beforeInvalid = fixture.calls.length;
		const wrongRole = { ...variant('role'), role: 'researcher' as const };
		assertNoResult(wrongRole, await runResearcherReadAttempt(wrongRole, authority), 'pilot_result_contract_role');
		const wrongContract = { ...variant('contract'), resultContract: `${PILOT_SUBMIT_RESULT_PREFIX}[` };
		assertNoResult(wrongContract, await runResearcherReadAttempt(wrongContract, authority), 'invalid_pilot_result_contract');
		assert.equal(fixture.calls.length, beforeInvalid);
		let closedBeforeReceipt = false;
		const stale = { ...variant('stale'), onToolProcess: (proc: ChildProcess) => {
			proc.once('close', () => { closedBeforeReceipt = true; });
		} };
		const staleResult = await runResearcherReadAttempt(stale, { ...authority, admit: () => !closedBeforeReceipt });
		assert.equal(closedBeforeReceipt, true);
		assertNoResult(stale, staleResult, 'live_role_admission_unavailable');
		const abort = new AbortController();
		let accepts = 0;
		const aborted = await runResearcherReadAttempt({
			...cited, dispatchId: 'dispatch-submit-abort', operationId: 'operation-submit-abort', attemptId: 'attempt-submit-abort',
			prompt: 'PILOT-SUBMIT-ABORT stop before close.', signal: abort.signal,
			onToolAccepted() { if (++accepts === 2) abort.abort(); },
		}, authority);
		assert.notEqual(aborted.status, 'answered');
		assert.equal(existsSync(join(roleAttemptStorePath({ ...cited, dispatchId: 'dispatch-submit-abort' }), 'role-receipt.json')), false);
	} finally {
		await guardSession.dispose();
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

test('inspection mode correlates one descriptor-backed result and refuses an unread reference', { timeout: 120_000, skip: !supportsRoleReadTarget() || !nativeSandboxAvailable() }, async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-inspection-')));
	const cwd = join(root, 'project');
	const scratch = join(root, 'scratch');
	const evidenceSessionDir = join(root, 'fleet-evidence');
	const journalDir = join(root, 'pi-journal');
	const journalFile = join(journalDir, 'session.jsonl');
	for (const dir of [cwd, scratch, evidenceSessionDir, journalDir, join(cwd, '.pi')]) mkdirSync(dir, { recursive: true });
	writeFileSync(journalFile, '{}\n');
	writeFileSync(join(cwd, '.pi', 'damage-control-rules.yaml'), 'zeroAccessPaths: []\n');
	writeFileSync(join(cwd, 'notes.txt'), 'SOURCE-MARKER');
	const fixture = await fixtureModel();
	t.after(async () => {
		rmSync(root, { recursive: true, force: true });
		await fixture.close();
		rmSync(fixture.agentDir, { recursive: true, force: true });
	});
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
	const admit = () => true;
	const journal: { customType: string; data: unknown }[] = [];
	const guardSession = createDamageHubSession({
		root: cwd, snapshot: normalizeSystem1Config({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true }, include: ['docs'] } },
		}),
		taskId: () => 'worker-inspection', append: (customType, data) => journal.push({ customType, data }), entries: () => journal,
		canRead: () => true, selected: true, childAuthority: { taskToken: () => 'worker-inspection-token', admit },
		ask: async () => assert.fail('inspection fixture must not ask for approval'),
	});
	guardSession.accept('Review the synthetic document.');
	await guardSession.start();
	const registration = guardSession.prepare({ ownerId: 'reviewer', cwd, tools: ['read'], admit });
	assert.ok(registration);
	const authority = {
		signal: new AbortController().signal, admit, stateLocations: () => ({ evidenceSessionDir, journalFile }),
		damageRegistration: registration,
	};
	const extensions = durableInspectionExtensions();
	const base = {
		agentDirectory: realpathSync(fixture.agentDir), cwd, project: 'agent-fleet',
		hubSession: '01234567-89ab-4cde-8fed-0123456789ab', practices: ['review'] as const,
		model: { provider: 'fixture', modelId: 'offline' }, inputRevision: 'e'.repeat(64), resultContract: 'inspection finding',
		role: 'reviewer' as const, catalog: [...RESEARCH_SDK_CATALOG], extensions, readAccess: 'guard-pinned-file' as const,
		boundAssertionIds: ['A1'], pilotNativeIsolation: { enabled: true as const, tempPaths: [scratch] },
	};
	const hub = durableHubStoreAddress(base.agentDirectory, cwd, base.project, base.hubSession);
	privateDirectory(hub.root);
	privateDirectory(hub.directory);
	try {
		const before = fixture.calls.length;
		const unsupported = await runResearcherReadAttempt({
			...base, extensions: [extensions[1], extensions[0], extensions[2]], taskId: 'worker-inspection', dispatchId: 'dispatch-bad-ext',
			operationId: 'operation-bad-ext', attemptId: 'attempt-bad-ext', scope: ['notes.txt'], prompt: 'INSPECTION-RESULT cite notes.txt',
		}, authority);
		assert.equal(unsupported.status, 'parity_unproven');
		assert.equal(unsupported.reason, 'durable_role_extensions_unsupported');
		assert.equal(fixture.calls.length, before);
		const cited = {
			...base, taskId: 'worker-inspection', dispatchId: 'dispatch-inspection', operationId: 'operation-inspection',
			attemptId: 'attempt-inspection', scope: ['notes.txt'], prompt: 'INSPECTION-RESULT cite notes.txt',
		};
		const submitted = await runResearcherReadAttempt(cited, authority);
		assert.equal(submitted.status, 'answered', submitted.reason);
		assert.equal(submitted.text, 'operator-prose-not-acceptance');
		assert.deepEqual(submitted.session?.catalogTools, ['read', 'grep', 'find', 'ls', 'submit_result']);
		assert.equal(submitted.specialistResult?.evidence.length, 1);
		assert.equal(submitted.specialistResult?.evidence[0]?.path, 'notes.txt');
		assert.equal(submitted.specialistResult?.evidence[0]?.sha256, createHash('sha256').update('SOURCE-MARKER').digest('hex'));
		assert.equal(submitted.specialistResult?.assertions_proven.length, 1);
		const receipt = JSON.parse(readFileSync(join(roleAttemptStorePath(cited), 'role-receipt.json'), 'utf8'));
		assert.equal(receipt.acceptance, false);
		assert.equal(receipt.specialistResult.evidence.length, 1);
		assert.doesNotMatch(JSON.stringify(submitted), /Fleet acceptance|accepted by Fleet/);
		const unread = {
			...cited, dispatchId: 'dispatch-inspection-unread', operationId: 'operation-inspection-unread',
			attemptId: 'attempt-inspection-unread', prompt: 'INSPECTION-RESULT INSPECTION-UNREAD',
		};
		const rejected = await runResearcherReadAttempt(unread, authority);
		assert.equal(rejected.status, 'parity_unproven');
		assert.equal(rejected.reason, 'tool_execution_failed');
		assert.match(rejected.frame?.text ?? '', /not backed by a guarded read/);
		assert.doesNotMatch(rejected.frame?.text ?? '', /SOURCE-MARKER|ENOENT/);
		assert.equal(rejected.specialistResult, undefined);
		assert.equal(existsSync(join(cwd, 'missing-evidence.txt')), false);
	} finally {
		await guardSession.dispose();
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

test('operator stops a background reviewer by exact run and only human input restarts work', { timeout: 150_000 }, async t => {
	await exercise(t, false, 'operator-stop');
});
