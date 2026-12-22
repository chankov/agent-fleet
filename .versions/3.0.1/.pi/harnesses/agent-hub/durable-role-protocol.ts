import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { validateBoundAssertionIds } from "./return-contract.js";

/** Fixture-only researcher tool frame. A stored record never grants authority. */
export interface RoleAttemptIdentity {
	project: string;
	worktree: string;
	hubSession: string;
	taskId: string;
	dispatchId: string;
	operationId: string;
	attemptId: string;
	backend: "pi-durable-1.10.0";
	role: "researcher" | "reviewer" | "editor";
	/** Exact admitted built-in subset. Not authority and not a search grant. */
	catalog: readonly AdmittedRoleTool[];
	practices: readonly string[];
	model: { provider: string; modelId: string };
	scope: readonly string[];
	inputRevision: string;
	inputDigest: string;
	/** Prepared instructions, thinking level and per-run budget when supplied. */
	preparationDigest?: string;
	resultContract: string;
	/** Inspection only. null is an absent contract; an array is the supplied contract, including empty. */
	boundAssertionIds?: readonly string[] | null;
	/** Persisted identity is not permission to run, read, or replay. */
	authority: false;
}

export interface RoleToolHooks {
	beforeToolCall: true;
	afterToolCall: boolean;
}

export type AdmittedReadOnlyTool = "read" | "grep" | "find" | "ls";
export type AdmittedRoleTool = AdmittedReadOnlyTool | "write";
export const EDITOR_CATALOG = Object.freeze(['read', 'write'] as const);
export function admittedRoleCatalog(role: unknown, value: unknown): readonly AdmittedRoleTool[] {
	if (role !== 'editor') return admittedReadOnlyCatalog(value);
	if (Array.isArray(value) && value.length === 2 && EDITOR_CATALOG.every((name, i) => value[i] === name)) return EDITOR_CATALOG;
	throw Error('unadmitted_role_catalog');
}
export type PilotRole = RoleAttemptIdentity['role'];
export const PILOT_SUBMIT_RESULT_TOOL = "submit_result";
export const PILOT_SUBMIT_RESULT_PREFIX = "pilot-submit-result:";

/** Explicit reviewer contract. Absent means the existing read-only pilot. */
export function pilotResultAssertionIds(resultContract: string): readonly string[] | undefined {
	if (!resultContract.startsWith(PILOT_SUBMIT_RESULT_PREFIX)) return undefined;
	let parsed: unknown;
	try { parsed = JSON.parse(resultContract.slice(PILOT_SUBMIT_RESULT_PREFIX.length)); }
	catch { throw Error("invalid_pilot_result_contract"); }
	const ids = validateBoundAssertionIds(parsed);
	if (!ids?.length) throw Error("invalid_pilot_result_contract");
	return ids;
}

export function admittedPilotRole(value: unknown): PilotRole {
	if (value === undefined || value === 'researcher') return 'researcher';
	if (value === 'reviewer' || value === 'editor') return value;
	throw Error('unadmitted_role');
}

/**
 * These names are real SDK tools. Their implementations walk from a path, glob,
 * or cwd. Exact file pins and the physical read lease do not authorize that walk,
 * so every call is refused before I/O. A catalog entry is not a grant.
 */
export const REFUSED_SEARCH_TOOLS = {
	ls: 'ls is refused before I/O: directory listing is not an exact pinned-file read and has no separate physical lease',
	grep: 'grep is refused before I/O: ripgrep walks from a path or the cwd, and that walk is not a pinned-file read',
	find: 'find is refused before I/O: a glob walk is not an exact pinned-file read',
} as const;

interface RoleToolBinding {
	challenge: string;
	attemptId: string;
	callId: string;
	path: string;
	tool: string;
	arguments: Readonly<Record<string, unknown>>;
}

export interface RoleToolRequest extends RoleToolBinding {
	secret: string;
	scope: readonly string[];
	holdMs?: number;
	/** Absent means the pilot exact-scope file list. Never inferred from cwd or read_scope. */
	access?: 'exact-scope' | 'guard-pinned-file';
}

export function canonicalToolArguments(value: unknown): string {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalid_tool_arguments");
	const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
	return JSON.stringify(Object.fromEntries(entries));
}

const READ_ONLY_CATALOG = Object.freeze(['read'] as const);
/** Production researcher names, in tools-string order. Not a directory grant. */
export const RESEARCH_SDK_CATALOG = Object.freeze(['read', 'grep', 'find', 'ls'] as const);
export function admittedReadOnlyCatalog(value: unknown): readonly AdmittedReadOnlyTool[] {
	if (value === undefined || (Array.isArray(value) && value.length === 1 && value[0] === 'read')) return READ_ONLY_CATALOG;
	if (Array.isArray(value) && value.length === RESEARCH_SDK_CATALOG.length && RESEARCH_SDK_CATALOG.every((name, index) => value[index] === name)) return RESEARCH_SDK_CATALOG;
	throw Error('unadmitted_role_catalog');
}

export function leasedRoleTools(catalog: readonly AdmittedRoleTool[]): readonly AdmittedRoleTool[] {
	return catalog.filter(tool => !Object.hasOwn(REFUSED_SEARCH_TOOLS, tool));
}

/** Exact tools admitted after one session_start. Not authorization. */
export interface RoleToolCatalogFrame {
	type: 'catalog';
	sessionStart: true;
	extensionBinds: 1;
	tools: readonly string[];
	extensions: readonly string[];
	pid: number;
}

export interface DurableRoleToolChannel {
	catalog: Promise<RoleToolCatalogFrame>;
	readonly sessionShutdowns: number;
	readonly healthy: boolean;
	readonly failureSignal: AbortSignal;
	call(request: RoleToolRequest, hooks?: { onAccepted?: () => void }): Promise<RoleToolFrame>;
	shutdown(): Promise<void>;
	ingest(line: string): void;
	/** Whether exit is expected and an already requested shutdown may drain its ACK. */
	canDrainOnExit(code: number | null, signal: NodeJS.Signals | null): boolean;
	abandon(reason?: string): void;
}

export interface RoleToolFrame extends RoleToolBinding {
	pid: number;
	hooks: RoleToolHooks;
	executed: boolean;
	denied: boolean;
	isError: boolean;
	text: string;
	/** Descriptor metadata from a successful exact read. Not a new path grant. */
	readEvidence?: { path: string; sha256: string; bytes: number; fileVersion?: string } | null;
	/** Structured SDK tool details. Model prose is not this object. */
	resultDetails?: { specialistResult?: unknown } | null;
	sdk: { name: "@earendil-works/pi-agent-core"; version: "1.10.0" };
	modelLoop: false;
	mac: string;
}

export function signRoleTool(secret: string, frame: Omit<RoleToolFrame, "mac">): string {
	return createHmac("sha256", secret).update(canonical(frame)).digest("hex");
}

function canonical(frame: Omit<RoleToolFrame, "mac">): string {
	return JSON.stringify({
		challenge: frame.challenge,
		attemptId: frame.attemptId,
		callId: frame.callId,
		path: frame.path,
		tool: frame.tool,
		arguments: canonicalToolArguments(frame.arguments),
		pid: frame.pid,
		before: frame.hooks.beforeToolCall,
		after: frame.hooks.afterToolCall,
		executed: frame.executed,
		denied: frame.denied,
		isError: frame.isError,
		text: frame.text,
		readEvidence: stableValue(frame.readEvidence ?? null),
		resultDetails: stableValue(frame.resultDetails ?? null),
		sdk: frame.sdk,
		modelLoop: frame.modelLoop,
	});
}

function stableValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableValue);
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => [key, stableValue(item)]));
	}
	return value;
}

/** Correlate a fixture reply with its live child and request. Not proof of isolation. */
export function verifyRoleToolFrame(raw: string, expected: RoleToolBinding & { secret: string; pid: number }):
	{ ok: true; frame: RoleToolFrame } | { ok: false; reason: string } {
	let parsed: RoleToolFrame;
	try { parsed = JSON.parse(raw) as RoleToolFrame; }
	catch { return { ok: false, reason: "unauthenticated_result_frame" }; }
	if (!parsed || parsed.modelLoop !== false || parsed.sdk?.name !== "@earendil-works/pi-agent-core" || parsed.sdk.version !== "1.10.0") {
		return { ok: false, reason: "sdk_parity_unproven" };
	}
	if (parsed.hooks?.beforeToolCall !== true) return { ok: false, reason: "missing_before_tool_hook" };
	if (parsed.challenge !== expected.challenge || parsed.pid !== expected.pid || !Number.isSafeInteger(expected.pid) || expected.pid <= 0) {
		return { ok: false, reason: 'tool_process_mismatch' };
	}
	if (parsed.attemptId !== expected.attemptId || parsed.callId !== expected.callId || parsed.path !== expected.path || parsed.tool !== expected.tool) {
		return { ok: false, reason: 'tool_request_mismatch' };
	}
	try {
		if (canonicalToolArguments(parsed.arguments) !== canonicalToolArguments(expected.arguments)) return { ok: false, reason: 'tool_request_mismatch' };
	} catch {
		return { ok: false, reason: 'malformed_tool_frame' };
	}
	if (typeof parsed.executed !== 'boolean' || typeof parsed.denied !== 'boolean' || typeof parsed.isError !== 'boolean' ||
		typeof parsed.hooks.afterToolCall !== 'boolean' || typeof parsed.text !== 'string' || typeof parsed.mac !== 'string') {
		return { ok: false, reason: 'malformed_tool_frame' };
	}
	const success = !parsed.isError && !parsed.denied;
	if (success && (parsed.hooks.afterToolCall !== true || parsed.executed !== true)) return { ok: false, reason: "missing_after_tool_hook" };
	if (parsed.denied && (parsed.executed !== false || parsed.isError !== true || parsed.hooks.afterToolCall !== false)) {
		return { ok: false, reason: "guard_denial_unproven" };
	}
	const { mac, ...body } = parsed;
	const expectedMac = signRoleTool(expected.secret, body);
	const left = Buffer.from(mac);
	const right = Buffer.from(expectedMac);
	if (left.length !== right.length || !timingSafeEqual(left, right)) return { ok: false, reason: "unauthenticated_result_frame" };
	return { ok: true, frame: parsed };
}

export function sameIdentity(left: RoleAttemptIdentity, right: RoleAttemptIdentity): boolean {
	return isDeepStrictEqual(left, right);
}

interface RoleToolPipe {
	stdin: { write(chunk: string): boolean; on?(event: 'error', listener: () => void): unknown } | null;
	pid?: number;
}

/**
 * Bidirectional framing on the inherited stdio pipes. Not a listener and not authority.
 * `sandboxWrapper` means proc.pid is the process-group supervisor, not the SDK child.
 * Catalog, result and shutdown must still share one pipe-reported child pid.
 */
export function createInheritedRoleToolChannel(proc: RoleToolPipe, options?: { sandboxWrapper?: boolean }): DurableRoleToolChannel {
	const lifetime = new AbortController();
	let failure: Error | undefined;
	let catalogSeen = false;
	let sdkPid = options?.sandboxWrapper ? undefined : proc.pid;
	let shutdownRequested = false;
	let seq = 0;
	let sessionShutdowns = 0;
	let pending: { seq: number; request: RoleToolRequest; resolve: (frame: RoleToolFrame) => void; reject: (error: Error) => void } | undefined;
	let resolveCatalog: (frame: RoleToolCatalogFrame) => void = () => {};
	let rejectCatalog: (error: Error) => void = () => {};
	const catalog = new Promise<RoleToolCatalogFrame>((resolve, reject) => {
		resolveCatalog = resolve;
		rejectCatalog = reject;
	});
	catalog.catch(() => {});
	let resolveShutdown: () => void = () => {};
	let rejectShutdown: (error: Error) => void = () => {};
	const shutdownAck = new Promise<void>((resolve, reject) => {
		resolveShutdown = resolve;
		rejectShutdown = reject;
	});
	shutdownAck.catch(() => {});
	const abandon = (reason = 'transport_lost') => {
		if (failure) return;
		failure = Error(reason);
		rejectCatalog(failure);
		rejectShutdown(failure);
		pending?.reject(failure);
		pending = undefined;
		lifetime.abort(failure);
	};
	proc.stdin?.on?.('error', () => abandon());
	const write = (value: unknown) => {
		if (failure || !proc.stdin) {
			abandon();
			return;
		}
		try {
			proc.stdin.write(JSON.stringify(value) + '\n');
		} catch {
			abandon();
		}
	};
	return {
		catalog,
		get sessionShutdowns() { return sessionShutdowns; },
		canDrainOnExit(code, signal) { return !failure && shutdownRequested && code === 0 && signal === null; },
		get healthy() { return failure === undefined; },
		failureSignal: lifetime.signal,
		abandon,
		ingest(line: string) {
			if (failure) return;
			let message: Record<string, unknown>;
			try { message = JSON.parse(line) as Record<string, unknown>; }
			catch { abandon('unexpected_frame'); return; }
			if (!message || typeof message !== 'object' || Array.isArray(message) || sessionShutdowns !== 0) {
				abandon('unexpected_frame');
				return;
			}
			if (!catalogSeen) {
				const reportedPid = message.pid;
			const correlatedPid = typeof reportedPid === 'number' && Number.isSafeInteger(reportedPid) && reportedPid > 0 &&
				(options?.sandboxWrapper || reportedPid === proc.pid);
			if (message.type !== 'catalog' || message.sessionStart !== true || message.extensionBinds !== 1 || !correlatedPid ||
					!Array.isArray(message.tools) || !message.tools.every(name => typeof name === 'string') ||
					!Array.isArray(message.extensions) || !message.extensions.every(path => typeof path === 'string')) {
					abandon('unexpected_frame');
					return;
				}
				catalogSeen = true;
				sdkPid = reportedPid;
				resolveCatalog(message as unknown as RoleToolCatalogFrame);
				return;
			}
			if (message.type === 'catalog') { abandon('duplicate_frame'); return; }
			if (message.type === 'shutdown') {
				if (!shutdownRequested || pending || message.sessionShutdown !== 1 || message.pid !== sdkPid) {
					abandon('unexpected_shutdown');
					return;
				}
				sessionShutdowns = 1;
				resolveShutdown();
				return;
			}
			const item = pending;
			if (message.type !== 'result' || !item || message.seq !== item.seq) {
				abandon('stale_or_duplicate_frame');
				return;
			}
			const verified = verifyRoleToolFrame(line, { ...item.request, pid: sdkPid ?? 0 });
			if (!verified.ok) { abandon(verified.reason); return; }
			pending = undefined;
			item.resolve(verified.frame);
		},
		call(request, hooks) {
			if (failure) return Promise.reject(failure);
			if (!catalogSeen || shutdownRequested || pending) {
				abandon('invalid_call_order');
				return Promise.reject(failure);
			}
			const current = ++seq;
			return new Promise((resolve, reject) => {
				pending = { seq: current, request, resolve, reject };
				write({ ...request, type: 'tool', seq: current });
				if (failure) return;
				try { hooks?.onAccepted?.(); }
				catch (error) { abandon(error instanceof Error ? error.message : 'transport_lost'); }
			});
		},
		async shutdown() {
			if (failure) throw failure;
			if (!shutdownRequested) {
				if (!catalogSeen || pending) abandon('invalid_shutdown_order');
				else {
					shutdownRequested = true;
					write({ type: 'shutdown' });
				}
			}
			await shutdownAck;
			if (failure) throw failure;
		},
	};
}
