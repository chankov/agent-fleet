import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import type { FileHandle } from 'node:fs/promises';
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runToolCall } from "@earendil-works/pi-agent-core";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { admittedRoleCatalog, canonicalToolArguments, PILOT_SUBMIT_RESULT_TOOL, REFUSED_SEARCH_TOOLS, signRoleTool, type RoleToolFrame, type RoleToolRequest } from './durable-role-protocol.ts';
import { bindPilotEvidenceResult, PILOT_SPECIALIST_RESULT_DESCRIPTION, specialistResultSchema, specialistResultTool } from './specialist-result.ts';
import { validateBoundAssertionIds } from './return-contract.js';
import { admitDurableRoleExtensions, durablePilotGuard } from './safety-routing.ts';

import { fileVersion, identifyRoleReadTarget, openRoleReadTarget, ROLE_READ_TARGET_UNAVAILABLE, supportsRoleReadTarget, type ReadTarget } from './durable-role-read-target.ts';

if (!supportsRoleReadTarget()) throw Error(ROLE_READ_TARGET_UNAVAILABLE);
const cwd = realpathSync.native(process.cwd());
const guardFlag = process.argv.indexOf('--admitted-guard');
if (guardFlag === -1) throw Error('durable_role_extensions_unsupported');
const guard = durablePilotGuard([process.argv[guardFlag + 1] ?? '']);
const inspectionFlag = process.argv.indexOf('--inspection-extensions');
const inspectionExtensions = inspectionFlag === -1 ? undefined : admitDurableRoleExtensions(JSON.parse(process.argv[inspectionFlag + 1] ?? ''));
if (inspectionExtensions && (inspectionExtensions.mode === 'guard' || inspectionExtensions.extensions[0] !== guard)) throw Error('durable_role_extensions_unsupported');
const boundFlag = process.argv.indexOf('--bound-assertion-ids');
const inspectionBoundIds = !inspectionExtensions ? undefined : boundFlag === -1 ? undefined : (() => {
	const parsed = JSON.parse(process.argv[boundFlag + 1] ?? '');
	return parsed === null ? undefined : validateBoundAssertionIds(parsed);
})();
if (inspectionExtensions && boundFlag === -1) throw Error('invalid_bound_assertion_ids');
const modelRuntime = await ModelRuntime.create({
	credentials: new InMemoryCredentialStore(), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
});
const services = await createAgentSessionServices({ cwd, modelRuntime, settingsManager: SettingsManager.inMemory({}, { projectTrusted: false }), resourceLoaderOptions: {
	additionalExtensionPaths: inspectionExtensions ? inspectionExtensions.extensions.slice(0, -1) : [guard], noExtensions: true, noContextFiles: true,
	noSkills: true, noThemes: true, noPromptTemplates: true, disabledBuiltinExtensions: ['mcp'],
} });
const loaded = services.resourceLoader.getExtensions();
const expectedLoaded = inspectionExtensions ? inspectionExtensions.extensions.slice(0, -1) : [guard];
if (services.diagnostics.some(d => d.type === 'error') || loaded.errors.length || loaded.extensions.length !== expectedLoaded.length ||
	expectedLoaded.some((path, index) => loaded.extensions[index]?.resolvedPath !== path || !loaded.extensions[index]?.handlers.get('tool_call')?.length)) {
	throw Error(inspectionExtensions ? 'Required inspection extensions did not load' : 'Required Damage Control extension did not load');
}
const catalogFlag = process.argv.indexOf('--admitted-catalog');
const editor = inspectionExtensions?.mode === 'editor';
const requested = admittedRoleCatalog(process.argv[process.argv.indexOf('--role') + 1], catalogFlag === -1 ? undefined : process.argv[catalogFlag + 1]?.split(','));
const contractFlag = process.argv.indexOf('--pilot-result-contract');
const pilotResultIds = contractFlag === -1 ? undefined : validateBoundAssertionIds(JSON.parse(process.argv[contractFlag + 1] ?? ''));
if (pilotResultIds && (!pilotResultIds.length || inspectionExtensions)) throw Error('invalid_pilot_result_contract');
const descriptorResult = Boolean(inspectionExtensions) || Boolean(pilotResultIds);
// The SDK still owns validation, read output and hooks. This pilot is text-only;
// all content I/O uses the one descriptor checked after the guard permits it.
let activeRead: { path: string; handle: FileHandle; snapshot?: Buffer } | undefined;
function readSource(path: string) {
	if (!activeRead || path !== activeRead.path) throw Error('SDK effective path does not match the authorized target');
	return activeRead;
}
const readOperations = {
	access: async (path: string) => { readSource(path); },
	readFile: async (path: string) => {
		const { handle, snapshot } = readSource(path);
		return snapshot ?? handle.readFile();
	},
	async *createReadStream(path: string) {
		const { handle, snapshot } = readSource(path);
		if (snapshot) { if (snapshot.length) yield snapshot; return; }
		const { size } = await handle.stat();
		if (size > 0) yield* handle.createReadStream({ start: 0, end: size - 1, autoClose: false });
	},
};
function headless<T extends { renderCall?: unknown; renderResult?: unknown }>(definition: T) {
	const { renderCall: _renderCall, renderResult: _renderResult, ...tool } = definition;
	return tool;
}
const refuseWalk = async () => { throw Error('search_walk_refused_before_io'); };
const headlessRead = headless(createReadToolDefinition(cwd, { operations: readOperations }));
const sdkCatalogTools = requested.includes('grep') ? [
	headlessRead,
	headless(createGrepToolDefinition(cwd, { operations: { isDirectory: refuseWalk } })),
	headless(createFindToolDefinition(cwd, { operations: { exists: refuseWalk, glob: refuseWalk } })),
	headless(createLsToolDefinition(cwd, { operations: { exists: refuseWalk, stat: refuseWalk, readdir: refuseWalk } })),
] : editor ? [headlessRead, headless(createWriteToolDefinition(cwd, {operations: {
	// Exact existing files only. The descriptor was pinned before approval.
	mkdir: async () => {},
	async writeFile(path, content) {
		const {handle} = readSource(path);
		await handle.truncate(0);
		await handle.writeFile(content);
		await handle.sync();
	},
}}))] : [headlessRead];
const admittedReads = new Map<string, { path: string; sha256: string; bytes: number }>();
const submitResult = inspectionExtensions ? specialistResultTool({
	boundIds: inspectionBoundIds,
	resolveEvidence: path => admittedReads.get(path),
}) : pilotResultIds ? {
	name: PILOT_SUBMIT_RESULT_TOOL,
	label: 'Submit specialist result',
	description: PILOT_SPECIALIST_RESULT_DESCRIPTION,
	parameters: specialistResultSchema(pilotResultIds),
	async execute(_id: string, input: unknown) {
		const result = bindPilotEvidenceResult(input, pilotResultIds, [...admittedReads.values()]);
		return { content: [{ type: 'text' as const, text: 'Specialist report received; whole-task acceptance remains with the runtime.' }], details: { specialistResult: result } };
	},
} : undefined;
const { session } = await createAgentSessionFromServices({ services, tools: submitResult ? [...requested, PILOT_SUBMIT_RESULT_TOOL] : [...requested], customTools: submitResult ? [...sdkCatalogTools, submitResult] : sdkCatalogTools, sessionManager: SessionManager.inMemory(cwd) });
let extensionFailed = false;
let sessionShutdowns = 0;
await session.bindExtensions({ mode: 'json', onError: () => { extensionFailed = true; } });
const registered = session.agent.state.tools;
const admitted = session.getActiveToolNames();
const sdkTools = new Map(registered.map(tool => [tool.name, tool]));
const expectedNames = submitResult ? [...requested, PILOT_SUBMIT_RESULT_TOOL] : [...requested];
if (extensionFailed || registered.length !== expectedNames.length || admitted.length !== expectedNames.length ||
	expectedNames.some(name => !sdkTools.has(name) || !admitted.includes(name)) ||
	!session.agent.beforeToolCall || !session.agent.afterToolCall) {
	throw Error('Missing live role tools or SDK hooks');
}
const sdk = JSON.parse(readFileSync(new URL("../../../node_modules/@earendil-works/pi-agent-core/package.json", import.meta.url), "utf8")) as { name: string; version: string };
if (sdk.name !== '@earendil-works/pi-agent-core' || sdk.version !== '1.10.0') process.exit(2);
const toolHooks = { beforeToolCall: session.agent.beforeToolCall, afterToolCall: session.agent.afterToolCall };
let seq = 0;
let closed = false;

function write(value: unknown): Promise<void> {
	return new Promise((resolve, reject) => {
		process.stdout.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
	});
}

await write({
	type: 'catalog', sessionStart: true, extensionBinds: 1, tools: [...admitted],
	extensions: inspectionExtensions ? inspectionExtensions.extensions : loaded.extensions.map(extension => extension.resolvedPath), pid: process.pid,
});

async function snapshotEvidence(handle: FileHandle, signal?: AbortSignal) {
	const before = await handle.stat({ bigint: true });
	if (before.size < 0n || before.size > 8n * 1024n * 1024n) throw Error('Guarded evidence exceeds the 8 MiB file limit');
	const bytes = Buffer.alloc(Number(before.size));
	for (let offset = 0; offset < bytes.length;) {
		signal?.throwIfAborted();
		const { bytesRead } = await handle.read(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
		if (bytesRead <= 0) throw Error('Guarded read descriptor ended before its stated size');
		offset += bytesRead;
	}
	const after = await handle.stat({ bigint: true });
	if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw Error('Guarded evidence changed during read');
	signal?.throwIfAborted();
	return {bytes, version: fileVersion(after)};
}

async function exactScopedPath(scope: readonly string[], raw: unknown) {
	if (typeof raw !== 'string' || !raw || raw.split(/[\\/]/).some(part => part === '' || part === '.' || part === '..')) return undefined;
	const path = resolve(cwd, raw);
	if (!scope.some(entry => resolve(cwd, entry) === path)) return undefined;
	try { return await identifyRoleReadTarget(path); }
	catch { return undefined; }
}

async function executeTool(request: RoleToolRequest & { seq: number }) {
	if (closed || request.seq !== seq + 1) throw Error('Invalid role tool call sequence');
	seq = request.seq;
	const refusedSearch = Object.hasOwn(REFUSED_SEARCH_TOOLS, request.tool) ? REFUSED_SEARCH_TOOLS[request.tool as keyof typeof REFUSED_SEARCH_TOOLS] : undefined;
	const isSubmit = request.tool === PILOT_SUBMIT_RESULT_TOOL && descriptorResult;
	const admittedTool = isSubmit || (editor && request.tool === 'write' && requested.includes('write')) || (request.tool === 'read' && requested.includes('read'));
	let argumentText = '';
	try { argumentText = canonicalToolArguments(request.arguments); }
	catch { argumentText = ''; }
	const keys = argumentText ? Object.keys(JSON.parse(argumentText) as object) : [];
	const pathArgument = request.arguments?.path;
	const researchRead = requested.includes('grep') && request.tool === 'read';
	const readKeys = new Set(['path', 'offset', 'limit']);
	const argumentMismatch = isSubmit ? request.path !== PILOT_SUBMIT_RESULT_TOOL || !argumentText
		: editor && request.tool === 'write' ? keys.join(',') !== 'content,path' || typeof request.arguments.content !== 'string' || pathArgument !== request.path
		: researchRead ? !argumentText || keys.some(key => !readKeys.has(key)) || pathArgument !== request.path
		: !argumentText || keys.some(key => key !== 'path') || pathArgument !== request.path;
	const guardPinned = request.access === 'guard-pinned-file' && researchRead;
	let target: ReadTarget | undefined;
	if (admittedTool && !isSubmit && !argumentMismatch) {
		if (guardPinned) {
			// Use one unambiguous absolute path for both the guard and actual SDK I/O.
			// Pin metadata before policy, and open for content only after approval.
			const raw = request.path;
			if (raw && !/^[~@]|[\\\u0000-\u001f\u007f]|[^\x00-\x7f]/u.test(raw) &&
				!raw.split('/').slice(raw.startsWith('/') ? 1 : 0).some(part => !part || part === '.' || part === '..')) {
				target = await identifyRoleReadTarget(resolve(cwd, raw)).catch(() => undefined);
			}
		} else target = await exactScopedPath(request.scope, request.path);
	}
	try { await executeScopedTool(request, target, admittedTool, argumentMismatch, refusedSearch, guardPinned); }
	finally { await target?.close(); }
}

async function executeScopedTool(request: RoleToolRequest & { seq: number }, exact: ReadTarget | undefined,
	admittedTool: boolean, argumentMismatch: boolean, refusedSearch: string | undefined, guardPinned: boolean) {
	const isSubmit = request.tool === PILOT_SUBMIT_RESULT_TOOL && descriptorResult;
	const denyReason = refusedSearch
		?? (!admittedTool ? `Unknown tool refused: ${request.tool}` : undefined)
		?? (argumentMismatch ? (requested.includes('grep') && request.tool === 'read' ? 'Tool arguments refused before I/O' : 'Tool arguments refused: canonical arguments must be exactly {path}') : undefined)
		?? (!isSubmit && !exact ? (guardPinned ? 'Tool path must resolve to one pinned regular file' : 'Tool path must be an exact scoped regular file') : undefined);
	let readEvidence: RoleToolFrame['readEvidence'] = null;
	let resultDetails: RoleToolFrame['resultDetails'] = null;
	const hooks = { beforeToolCall: false, afterToolCall: false };
	let executed = false, denied = false;
	const sdkTool = sdkTools.get(request.tool) ?? {
		name: request.tool, label: request.tool, description: 'refused', parameters: {},
		execute: async () => { executed = true; throw Error('refused tool executed'); },
	};
	const tool = {
		...sdkTool,
		execute: async (id: string, args: { path?: string }, signal?: AbortSignal) => {
			if (isSubmit) {
				signal?.throwIfAborted();
				if (canonicalToolArguments(args) !== canonicalToolArguments(request.arguments)) throw Error('SDK specialist result input changed');
				executed = true;
				return sdkTool.execute(id, args, signal);
			}
			if (refusedSearch) throw Error('Search cannot execute without a traversal lease');
			const pinned = exact;
			if (!pinned || args.path !== pinned.path) throw Error('Missing authorized SDK target');
			if (request.holdMs) await delay(request.holdMs, undefined, { signal });
			signal?.throwIfAborted();
			const handle = await openRoleReadTarget(pinned, request.tool === 'write' ? 'write' : 'read');
			try {
				signal?.throwIfAborted();
				// Use the very same bounded byte snapshot for SDK content and its
				// result evidence, not a second read of mutable descriptor contents.
				const snapshot = descriptorResult && request.tool === 'read' ? await snapshotEvidence(handle, signal) : undefined;
				activeRead = { path: pinned.path, handle, snapshot: snapshot?.bytes };
				const metadata = snapshot ? { path: request.path, sha256: createHash('sha256').update(snapshot.bytes).digest('hex'), bytes: snapshot.bytes.length, ...(editor ? {fileVersion: snapshot.version} : {}) } : null;
				executed = true;
				const outcome = await sdkTool.execute(id, args, signal);
				readEvidence = metadata;
				return outcome;
			} finally {
				activeRead = undefined;
				await handle.close();
			}
		},
	};
	const callArguments = isSubmit || refusedSearch ? request.arguments : { ...request.arguments, path: exact?.path ?? request.path };
	const call = { type: 'toolCall' as const, id: request.callId, name: request.tool, arguments: callArguments as { path?: string } };
	const assistant = {
		role: 'assistant' as const, content: [call], api: 'openai-completions' as const, provider: 'fixture', model: 'tool-only',
		timestamp: Date.now(), stopReason: 'toolUse' as const,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
	const outcome = await runToolCall(call, {
		tools: [tool], context: { messages: [assistant], tools: [tool] }, assistantMessage: assistant,
		beforeToolCall: async (...args) => {
			let verdict: { block?: boolean; reason?: string } | undefined;
			try { verdict = await toolHooks.beforeToolCall(...args); }
			catch { if (!refusedSearch) throw Error('Damage Control hook failed'); }
			hooks.beforeToolCall = true;
			if (extensionFailed && !refusedSearch) throw Error('Damage Control hook failed');
			if (verdict?.block) { denied = true; return verdict; }
			if (denyReason) { denied = true; return { block: true, reason: denyReason }; }
			return verdict;
		},
		afterToolCall: async (...args) => {
			if (denied || refusedSearch) return undefined;
			const verdict = await toolHooks.afterToolCall(...args);
			hooks.afterToolCall = true;
			return verdict;
		},
	});
	if (!outcome.isError && executed && !denied) {
		if (isSubmit) resultDetails = outcome.result.details ?? null;
		if (request.tool === 'write') admittedReads.delete(request.path);
		if (readEvidence) admittedReads.set(request.path, readEvidence);
	}
	const text = outcome.result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
	const body = {
		challenge: request.challenge, attemptId: request.attemptId, callId: request.callId, path: request.path,
		tool: request.tool, arguments: request.arguments,
		pid: process.pid, hooks: { beforeToolCall: true as const, afterToolCall: hooks.afterToolCall },
		executed, denied, isError: denied || outcome.isError, text: text || (denied ? 'role tool denied' : ''),
		readEvidence, resultDetails,
		sdk: { name: '@earendil-works/pi-agent-core' as const, version: '1.10.0' as const }, modelLoop: false as const,
	};
	if (extensionFailed || !hooks.beforeToolCall) throw Error('Role tool hooks failed');
	const frame: RoleToolFrame = { ...body, mac: signRoleTool(request.secret, body) };
	await write({ type: 'result', seq: request.seq, ...frame });
}

let buffer = '';
for await (const chunk of process.stdin) {
	buffer += chunk.toString();
	const lines = buffer.split('\n');
	buffer = lines.pop() || '';
	for (const line of lines) {
		if (!line.trim() || closed) continue;
		const command = JSON.parse(line) as { type?: string; seq?: number };
		if (command.type === 'shutdown') {
			if (closed || sessionShutdowns !== 0) process.exit(2);
			closed = true;
			await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
			sessionShutdowns += 1;
			if (extensionFailed || sessionShutdowns !== 1) process.exit(2);
			session.dispose();
			await services.modelRuntime.settleCredentialWrites();
			await write({ type: 'shutdown', sessionShutdown: sessionShutdowns, pid: process.pid });
			process.exit(0);
		}
		if (command.type !== 'tool' || typeof command.seq !== 'number') process.exit(2);
		await executeTool(command as RoleToolRequest & { seq: number });
	}
}
if (!closed) process.exitCode = 2;
