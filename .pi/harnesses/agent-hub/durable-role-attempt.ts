import {openCompatibleConversation} from './durable-format.ts';
import { randomBytes, createHash } from "node:crypto";
import type { ChildProcess } from 'node:child_process';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { ModelRuntime as PiModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { durableHubStoreAddress, privateDirectory, publishRecord, worktreeIdentity } from './durable-entry-store.ts';
import { admittedPilotRole, admittedRoleCatalog, canonicalToolArguments, leasedRoleTools, PILOT_SUBMIT_RESULT_TOOL, pilotResultAssertionIds, REFUSED_SEARCH_TOOLS, RESEARCH_SDK_CATALOG, sameIdentity, verifyRoleToolFrame, type AdmittedRoleTool, type DurableRoleToolChannel, type RoleAttemptIdentity, type RoleToolFrame } from "./durable-role-protocol.ts";
import { bindPilotEvidenceResult, PILOT_SPECIALIST_RESULT_DESCRIPTION, specialistResultSchema, type PilotAdmittedEvidence, type SpecialistResult } from "./specialist-result.ts";
import { resultFromToolEvent } from "./specialist-result-receipt.ts";
import { spawnPiAgent, type SpawnPiAgentResult } from "./spawn.ts";
import type { WriteIsolationRequest } from "./write-isolation.ts";
import type { DamageSpawnRegistration } from './damage-guard-owners.ts';
import { fileVersion, ROLE_READ_TARGET_UNAVAILABLE, supportsRoleReadTarget, validDurableEditorFile } from './durable-role-read-target.ts';
import { admitDurableRoleExtensions } from './safety-routing.ts';
import { validateBoundAssertionIds } from './return-contract.js';
import { assertProfileModel, readActiveProfile, withProfileWork, type ActiveModelProfile } from './policy/profile-runtime.ts';

export interface ResearcherReadAttempt {
	/** Trusted Pi directory of the session owner, not a model argument. */
	agentDirectory: string;
	cwd: string;
	project: string;
	hubSession: string;
	taskId: string;
	inputRevision: string;
	dispatchId: string;
	operationId: string;
	attemptId: string;
	practices: readonly string[];
	model: { provider: string; modelId: string };
	scope: readonly string[];
	prompt: string;
	resultContract: string;
	/** Defaults to the existing researcher read pilot. Reviewer is a distinct identity. */
	role?: 'researcher' | 'reviewer' | 'editor';
	/** Exact built-in catalog. The pilot supports only read. */
	catalog?: readonly string[];
	signal?: AbortSignal;
	/** Per-run Fleet preparation, when supplied. No pooled task deadline. */
	instructions?: string;
	/** Exact Fleet-prepared list when supplied. Extra extensions remain unsupported. */
	extensions?: readonly string[];
	thinkingLevel?: ModelThinkingLevel;
	runBudgetMs?: number;
	toolHoldMs?: number;
	/** Production research may finish with model text. The pilot still requires a tool frame. */
	modelTextCompletion?: boolean;
	/** Guard-pinned file reads do not treat scope or cwd as a new grant. */
	readAccess?: 'exact-scope' | 'guard-pinned-file';
	/** Real inspection contract. Absent is undefined; empty is an empty array. Never extracted from the prompt. */
	boundAssertionIds?: readonly string[];
	onToolProcess?: (process: ChildProcess) => void;
	/** Called after a correlated read is written to the owned child, before its result is trusted. */
	onToolAccepted?: () => void;
	/**
	 * Opt-in Linux sandbox for this unselected read child only.
	 * Grants must already be explicit fixture scratch or support paths.
	 * Parent state roots are added here and cannot be narrowed by the caller.
	 */
	pilotNativeIsolation?: Pick<WriteIsolationRequest, 'enabled' | 'allowlist' | 'runtimePaths' | 'artifactPaths' | 'tempPaths' | 'privateSharedMemory' | 'privateProjectLocks'>;
}

/** Live parent ports; never loaded from a checkpoint or sent to the child. */
export interface ResearcherReadAuthority {
	/** Aborted by the live owner when the assignment loses its authority. */
	signal: AbortSignal;
	admit(): boolean;
	damageRegistration?: DamageSpawnRegistration;
	/** Parent-owned locations from the live Fleet attachment, never model or checkpoint input. */
	stateLocations?(): { evidenceSessionDir: string; journalFile: string };
}

export type ResearcherReadResult = {
	executionClaimed?: boolean;
	editorReadback?: ReadonlyMap<string, string>;
	status: 'answered' | 'guard_denied' | 'cancelled' | 'budget_stop' | 'effect_unknown' | 'conflict' | 'parity_unproven';
	reason?: string;
	text?: string;
	childPid?: number;
	/** Process-group supervisor. Not the SDK pid and not authority. */
	supervisionPid?: number;
	parentPid: number;
	nativeIsolation?: { applied: boolean; failClosed: boolean; mechanism?: string };
	frame?: RoleToolFrame;
	/** Structured tool result. Not model prose and not acceptance. */
	specialistResult?: SpecialistResult;
	replayed: false;
	session?: { catalogTools: readonly string[]; shutdowns: number; toolPids: readonly number[] };
};

interface AttemptMarker extends RoleAttemptIdentity {
	phase: "bound";
}

interface RoleAttemptReceipt {
	version: 1;
	identity: RoleAttemptIdentity;
	status: 'answered' | 'guard_denied';
	text: string;
	specialistResult?: SpecialistResult;
	/** Parent publication is not task acceptance. */
	acceptance?: false;
}

const roleThinkingLevels: readonly ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function attemptIdentity(input: ResearcherReadAttempt): RoleAttemptIdentity {
	if (!/^[a-f0-9]{64}$/.test(input.inputRevision)) throw Error('Invalid Fleet input revision');
	if (input.thinkingLevel !== undefined && !roleThinkingLevels.includes(input.thinkingLevel)) throw Error('Invalid prepared thinking level');
	if (input.instructions !== undefined && (typeof input.instructions !== 'string' || !input.instructions.trim())) throw Error('Invalid prepared instructions');
	if (input.runBudgetMs !== undefined && !validRoleRunBudget(input.runBudgetMs)) throw Error('Invalid prepared run budget');
	const admittedExtensions = input.extensions === undefined ? undefined : admitDurableRoleExtensions(input.extensions);
	const extensionDigest = admittedExtensions?.extensions ?? [];
	const inspection = admittedExtensions && admittedExtensions.mode !== 'guard';
	const boundAssertionIds = inspection ? input.boundAssertionIds === undefined ? null : validateBoundAssertionIds(input.boundAssertionIds) : undefined;
	const preparation = input.instructions !== undefined || input.thinkingLevel !== undefined || input.runBudgetMs !== undefined || extensionDigest.length || inspection
		? { preparationDigest: createHash('sha256').update(JSON.stringify([input.instructions ?? null, input.thinkingLevel ?? 'off', input.runBudgetMs ?? 40_000, ...extensionDigest, ...(inspection ? [boundAssertionIds] : [])])).digest('hex') }
		: {};
	return {
		...preparation,
		...(inspection ? { boundAssertionIds } : {}),
		project: input.project, worktree: worktreeIdentity(input.cwd), hubSession: input.hubSession, taskId: input.taskId,
		inputRevision: input.inputRevision,
		dispatchId: input.dispatchId, operationId: input.operationId, attemptId: input.attemptId,
		backend: 'pi-durable-1.10.0', role: admittedPilotRole(input.role), catalog: admittedRoleCatalog(input.role, input.catalog),
		practices: [...input.practices], model: { ...input.model },
		scope: [...input.scope], inputDigest: createHash('sha256').update(input.prompt).digest('hex'),
		resultContract: input.resultContract, authority: false,
	};
}

function validRoleRunBudget(ms: number): boolean {
	return Number.isSafeInteger(ms) && ms > 0 && ms <= 0x7fff_ffff;
}

type BoundResearcherReadAttempt = ResearcherReadAttempt & { storeDir: string; guard: string; protectedRoots?: readonly string[] };

/** A dispatch can bind only one attempt under its Hub session's trusted state root. */
export function roleAttemptStorePath(input: Pick<ResearcherReadAttempt, 'agentDirectory' | 'cwd' | 'project' | 'hubSession' | 'dispatchId'>): string {
	if (!isAbsolute(input.agentDirectory) || typeof input.dispatchId !== 'string' || !input.dispatchId.trim()) throw Error('Invalid role store address');
	const { root, directory } = durableHubStoreAddress(input.agentDirectory, input.cwd, input.project, input.hubSession);
	for (const path of [root, directory]) {
		const info = lstatSync(path);
		if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
			throw Error('Role state root must be canonical, private and owner-controlled');
		}
	}
	return join(directory, `role-${createHash('sha256').update(input.dispatchId).digest('hex')}`);
}

function readAttemptRecord<T>(path: string): T | undefined {
	let fd: number;
	try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
		throw error;
	}
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) throw Error('Invalid role record');
		const record = JSON.parse(readFileSync(fd, 'utf8'));
		if (record === null || typeof record !== 'object' || Array.isArray(record)) throw Error('Invalid role record');
		return record as T;
	} finally { closeSync(fd); }
}

export type ObservedRoleAttempt =
	| { status: 'answered' | 'guard_denied'; text: string }
	| { status: 'answered'; text: string; specialistResult: SpecialistResult; acceptance: false }
	| { status: 'not_started' | 'effect_unknown' | 'conflict' };

type DurablePredecessor = Pick<ResearcherReadAttempt, 'agentDirectory' | 'cwd' | 'project' |
	'hubSession' | 'taskId' | 'inputRevision' | 'dispatchId' | 'operationId' | 'attemptId'> &
	{ role: RoleAttemptIdentity['role'] };

/**
 * Passive veto input only. Caller supplies independently verified Fleet lineage
 * and must establish that no live owner can still claim the original attempt.
 * A claimed attempt is never eligible here, even if it has a settled receipt.
 */
export function inspectDurablePredecessor(input: DurablePredecessor): 'absent' | 'bound_not_started' | 'claimed' | 'retired' | 'unverified' {
	try {
		const storeDir = roleAttemptStorePath(input);
		const info = lstatSync(storeDir, { throwIfNoEntry: false });
		// No Durable worker was ever bound to this dispatch: it ran as a native child, which the
		// recovery ledger tracks. There is no worker here that could still start, and nothing to retire.
		if (!info) return 'absent';
		if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) return 'unverified';
		const marker = readAttemptRecord<AttemptMarker>(markerPath(storeDir));
		if (!marker || marker.phase !== 'bound' || marker.authority !== false || marker.backend !== 'pi-durable-1.10.0' ||
			marker.worktree !== worktreeIdentity(input.cwd) || !/^[a-f0-9]{64}$/.test(input.inputRevision) ||
			typeof marker.inputDigest !== 'string' || !/^[a-f0-9]{64}$/.test(marker.inputDigest)) return 'unverified';
		for (const key of ['project', 'hubSession', 'taskId', 'inputRevision', 'dispatchId', 'operationId', 'attemptId', 'role'] as const) {
			if (!input[key]?.trim() || marker[key] !== input[key]) return 'unverified';
		}
		if (admittedPilotRole(marker.role) !== marker.role || !Array.isArray(marker.catalog) ||
			!Array.isArray(marker.practices) || !marker.practices.every(value => typeof value === 'string') ||
			!Array.isArray(marker.scope) || !marker.scope.every(value => typeof value === 'string') ||
			typeof marker.model?.provider !== 'string' || typeof marker.model?.modelId !== 'string' ||
			typeof marker.resultContract !== 'string') return 'unverified';
		admittedRoleCatalog(marker.role, marker.catalog);
		const claim = readAttemptRecord<{ attemptId?: string; retiredAttemptId?: string }>(claimPath(storeDir));
		if (claim?.retiredAttemptId === input.attemptId && !claim.attemptId && !hasExecutionState(storeDir)) return 'retired';
		if (claim) return claim.attemptId === input.attemptId ? 'claimed' : 'unverified';
		return hasExecutionState(storeDir) ? 'unverified' : 'bound_not_started';
	} catch {
		return 'unverified';
	}
}

// Publish on the worker's own exclusive claim path. A late worker cannot start
// after retirement, and an existing worker claim can never be overwritten.
export function retireDurablePredecessor(input: DurablePredecessor) {
	const state = inspectDurablePredecessor(input);
	if (state !== 'bound_not_started') return state;
	try {
		publishRecord(claimPath(roleAttemptStorePath(input)), { retiredAttemptId: input.attemptId });
		return inspectDurablePredecessor(input);
	} catch { return 'unverified' as const; }
}

// A native predecessor has no role store: its one successor is reserved beside the stores, in the
// Hub session's own private directory, under the same once-only rule.
function successorPath(input: DurablePredecessor, latestAttemptId: string, native: boolean): string {
	const store = roleAttemptStorePath(input);
	if (!native) return join(store, `successor-${createHash('sha256').update(latestAttemptId).digest('hex')}.json`);
	return join(dirname(store), `successor-${createHash('sha256').update(`${input.dispatchId}\0${latestAttemptId}`).digest('hex')}.json`);
}

/** 'retired' and 'absent' may continue: the first has a retired Durable worker, the second never had one. */
export function prepareDurableContinuation(input: DurablePredecessor, latestAttemptId: string) {
	const state = retireDurablePredecessor(input);
	if (state !== 'retired' && state !== 'absent') return state;
	try {
		return lstatSync(successorPath(input, latestAttemptId, state === 'absent'), { throwIfNoEntry: false }) ? 'successor_reserved' : state;
	} catch { return 'unverified'; }
}

export function reserveDurableSuccessor(input: DurablePredecessor, latestAttemptId: string, requestId: string): boolean {
	const state = inspectDurablePredecessor(input);
	if (state !== 'retired' && state !== 'absent') return false;
	try { return publishRecord(successorPath(input, latestAttemptId, state === 'absent'), { latestAttemptId, requestId }); }
	catch { return false; }
}

/** Passive receipt readback: no store creation, model initialization, or executor. */
export function observeResearcherReadAttempt(input: ResearcherReadAttempt): ObservedRoleAttempt {
	try {
		const storeDir = roleAttemptStorePath(input);
		const info = lstatSync(storeDir, { throwIfNoEntry: false });
		if (!info) return { status: 'not_started' };
		if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) return { status: 'conflict' };
		const expected = attemptIdentity(input);
		const bound = readAttemptRecord<AttemptMarker>(markerPath(storeDir));
		if (!bound) return { status: 'conflict' };
		const { phase, ...identity } = bound;
		if (phase !== 'bound' || !sameIdentity(identity, expected)) return { status: 'conflict' };
		const receipt = readAttemptRecord<RoleAttemptReceipt>(receiptPath(storeDir));
		const claim = readAttemptRecord<{ attemptId: string }>(claimPath(storeDir));
		if (!claim && !receipt) return { status: hasExecutionState(storeDir) ? 'conflict' : 'not_started' };
		if (claim?.attemptId !== expected.attemptId) return { status: 'conflict' };
		if (!receipt) return { status: 'effect_unknown' };
		if (receipt.version !== 1 || !sameIdentity(receipt.identity, expected) || typeof receipt.text !== 'string' ||
			(receipt.status !== 'answered' && receipt.status !== 'guard_denied')) return { status: 'conflict' };
		const inspection = Object.hasOwn(expected, 'boundAssertionIds');
		const boundIds = inspection ? expected.boundAssertionIds === null ? undefined : expected.boundAssertionIds : pilotResultAssertionIds(expected.resultContract);
		if (inspection || boundIds) {
			if ((expected.role !== 'editor' && expected.role !== 'reviewer') || receipt.status !== 'answered' || receipt.acceptance !== false ||
				!receipt.specialistResult || !Array.isArray(receipt.specialistResult.evidence)) return { status: 'conflict' };
			// Validate saved data using the original result contract, without reopening
			// evidence paths or treating a transport receipt as runtime verification.
			const { evidence, ...fields } = receipt.specialistResult;
			const submitted = { ...fields, evidence: evidence.map(item => ({ path: item.path })) };
			const specialistResult = bindPilotEvidenceResult(submitted, boundIds, evidence);
			if (canonicalToolArguments(specialistResult) !== canonicalToolArguments(receipt.specialistResult)) return { status: 'conflict' };
			return { status: 'answered', text: receipt.text, specialistResult, acceptance: false };
		}
		if ('specialistResult' in receipt || 'acceptance' in receipt) return { status: 'conflict' };
		return { status: receipt.status, text: receipt.text };
	} catch {
		return { status: 'conflict' };
	}
}

function snapshotPilotState(input: ResearcherReadAttempt, authority: ResearcherReadAuthority) {
	const locations = authority.stateLocations?.();
	if (!locations) throw Error('Missing live state locations');
	const { evidenceSessionDir, journalFile } = locations;
	for (const path of [evidenceSessionDir, journalFile]) {
		if (!isAbsolute(path) || path.split(sep).some(part => part === '.' || part === '..')) throw Error('Invalid live state location');
	}
	// Allow trusted directory aliases, but the live journal name must name
	// the regular file directly so its containing namespace is protected.
	const leaf = lstatSync(journalFile, { bigint: true });
	if (!leaf.isFile()) throw Error('Live journal must be a regular, non-symlink file');
	const hub = durableHubStoreAddress(input.agentDirectory, input.cwd, input.project, input.hubSession);
	const roots = Object.freeze([hub.root, evidenceSessionDir, dirname(journalFile)].map(path => realpathSync.native(path)));
	const ids = roots.map(path => {
		const info = lstatSync(path, { bigint: true });
		if (!info.isDirectory() || info.ino === 0n) throw Error('Invalid live state directory');
		return `${info.dev}:${info.ino}`;
	});
	const journal = realpathSync.native(journalFile);
	const verifiedLeaf = lstatSync(journal, { bigint: true });
	if (dirname(journal) !== roots[2] || !verifiedLeaf.isFile() || leaf.ino === 0n || leaf.dev !== verifiedLeaf.dev || leaf.ino !== verifiedLeaf.ino) throw Error('Live journal binding changed');
	return { roots, binding: JSON.stringify([evidenceSessionDir, journalFile, roots, ids, journal, `${leaf.dev}:${leaf.ino}`]) };
}

function markerPath(storeDir: string): string { return join(storeDir, 'role-attempt.json'); }
function receiptPath(storeDir: string): string { return join(storeDir, 'role-receipt.json'); }
function claimPath(storeDir: string): string { return join(storeDir, 'execution-claimed.json'); }
function hasExecutionState(storeDir: string): boolean {
	return ['role-receipt.json', 'tool-started.json', 'role-tool-frame.json', 'conversation.sqlite', 'conversation.sqlite-wal', 'conversation.sqlite-shm', 'conversation.sqlite-journal']
		.some(name => lstatSync(join(storeDir, name), { throwIfNoEntry: false }) !== undefined);
}

export function bindRoleAttempt(storeDir: string, identity: RoleAttemptIdentity): AttemptMarker {
	// The fixture requires an existing parent. Flush its new store entry before
	// any claim or model call, not just the individual files inside the store.
	const parent = openSync(dirname(resolve(storeDir)), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		privateDirectory(storeDir);
		fsyncSync(parent);
	} finally { closeSync(parent); }
	const path = markerPath(storeDir);
	const marker: AttemptMarker = { ...identity, phase: "bound", authority: false };
	if (publishRecord(path, marker)) return marker;
	const existing = readAttemptRecord<AttemptMarker>(path);
	if (existing?.phase === 'bound') {
		const { phase: _phase, ...stored } = existing;
		if (sameIdentity(stored, identity)) return existing;
	}
	throw Object.assign(new Error('conflicting_role_attempt'), { code: 'conflict' });
}

/** Unselected parent Durable loop. Never resumes a store and never falls back to a Legacy model run. */
export function runResearcherReadAttempt(request: ResearcherReadAttempt, authority: ResearcherReadAuthority): Promise<ResearcherReadResult> {
	let catalog: readonly AdmittedRoleTool[], role: RoleAttemptIdentity['role'], pilotIds: readonly string[] | undefined;
	try {
		catalog = admittedRoleCatalog(request.role, request.catalog); role = admittedPilotRole(request.role);
		pilotIds = pilotResultAssertionIds(request.resultContract);
	} catch (error) { return Promise.resolve({ status: 'parity_unproven', reason: (error as Error).message, parentPid: process.pid, replayed: false }); }
	if (pilotIds && role !== 'reviewer') {
		return Promise.resolve({ status: 'parity_unproven', reason: 'pilot_result_contract_role', parentPid: process.pid, replayed: false });
	}
	let guard: string;
	let extensions: readonly string[] | undefined;
	let inspection = false;
	let inspectionBoundIds: readonly string[] | undefined;
	try {
		const prepared = request.extensions;
		const admittedExtensions = admitDurableRoleExtensions(prepared);
		guard = admittedExtensions.guard;
		inspection = admittedExtensions.mode !== 'guard';
		if ((role === 'editor') !== (admittedExtensions.mode === 'editor')) throw Error('editor mode mismatch');
		extensions = prepared === undefined ? undefined : Object.freeze(admittedExtensions.extensions);
		if (inspection) {
			const supported = role === 'editor'
				? request.readAccess === 'exact-scope' && request.scope.length > 0 && request.scope.every(path => validDurableEditorFile(request.cwd, path))
				: role === 'reviewer' && catalog.join(',') === RESEARCH_SDK_CATALOG.join(',') && request.readAccess === 'guard-pinned-file';
			if (pilotIds || !supported) {
				return Promise.resolve({ status: 'parity_unproven', reason: 'durable_inspection_contract_unsupported', parentPid: process.pid, replayed: false });
			}
			inspectionBoundIds = request.boundAssertionIds === undefined ? undefined : validateBoundAssertionIds(request.boundAssertionIds);
		} else if (request.boundAssertionIds !== undefined) {
			return Promise.resolve({ status: 'parity_unproven', reason: 'bound_assertion_ids_require_inspection', parentPid: process.pid, replayed: false });
		}
	} catch (error) {
		const reason = (error as Error).message === 'Invalid bound assertion IDs' ? 'invalid_bound_assertion_ids' : 'durable_role_extensions_unsupported';
		return Promise.resolve({ status: 'parity_unproven', reason, parentPid: process.pid, replayed: false });
	}
	const isolation = request.pilotNativeIsolation;
	const paths = (value?: string[]) => value && [...value];
	const input: ResearcherReadAttempt = {
		...request, role, catalog, extensions, model: { ...request.model }, scope: [...request.scope], practices: [...request.practices],
		pilotNativeIsolation: isolation && {
			enabled: isolation.enabled, allowlist: role === 'editor' ? [...request.scope] : paths(isolation.allowlist), runtimePaths: paths(isolation.runtimePaths),
			artifactPaths: paths(isolation.artifactPaths), tempPaths: paths(isolation.tempPaths),
			privateSharedMemory: isolation.privateSharedMemory,
			privateProjectLocks: isolation.privateProjectLocks,
		},
	};
	const damage = authority?.damageRegistration;
	const authoritySignal = authority?.signal;
	const physicalCatalog = role !== 'researcher';
	let pilotState: ReturnType<typeof snapshotPilotState> | undefined;
	const admitted = () => {
		try {
			return authoritySignal?.aborted === false && authority.admit() === true &&
				(!damage || (leasedRoleTools(catalog).every(tool => damage.tools.includes(tool)) && damage.validate() === true)) &&
				(!pilotState || snapshotPilotState(input, authority).binding === pilotState.binding);
		} catch { return false; }
	};
	const refused = (childPid?: number): ResearcherReadResult => ({
		status: 'parity_unproven', reason: 'live_role_admission_unavailable', parentPid: process.pid, childPid, replayed: false,
	});
	if ((input.thinkingLevel !== undefined && !roleThinkingLevels.includes(input.thinkingLevel)) ||
		(input.instructions !== undefined && (typeof input.instructions !== 'string' || !input.instructions.trim()))) {
		return Promise.resolve({ status: 'parity_unproven', reason: 'invalid_role_preparation', parentPid: process.pid, replayed: false });
	}
	if (!supportsRoleReadTarget()) {
		return Promise.resolve({ status: 'parity_unproven', reason: ROLE_READ_TARGET_UNAVAILABLE, parentPid: process.pid, replayed: false });
	}
	let executionClaimed = false;
	return withProfileWork<ResearcherReadResult>(async () => {
		if (physicalCatalog && !input.pilotNativeIsolation) {
			return { status: 'parity_unproven', reason: 'physical_catalog_authority_unavailable', parentPid: process.pid, replayed: false };
		}
		if (damage && leasedRoleTools(catalog).some(tool => !damage.tools.includes(tool))) {
			return { status: 'parity_unproven', reason: 'damage_lease_missing_catalog_tool', parentPid: process.pid, replayed: false };
		}
		if (!authoritySignal || !admitted() || ((input.pilotNativeIsolation || physicalCatalog) && !damage)) return refused();
		if (input.pilotNativeIsolation) {
			try { pilotState = snapshotPilotState(input, authority); }
			catch { return { ...refused(), reason: 'protected_live_state_unavailable' }; }
		}
		// The launcher validates registration again after lease acquisition and
		// immediately before spawn. Keep the same owner/state binding there too.
		const physicalRegistration = pilotState && damage ? {
			tools: damage.tools, validate: admitted, open: (physical: Parameters<DamageSpawnRegistration['open']>[0]) => damage.open(physical),
		} : damage;
		let profile: ActiveModelProfile | undefined;
		try {
			profile = readActiveProfile();
			assertProfileModel(`${input.model.provider}/${input.model.modelId}`, profile);
		} catch {
			return { status: 'parity_unproven', reason: 'model_profile_refused', parentPid: process.pid, replayed: false };
		}
		const runBudgetMs = input.runBudgetMs ?? 40_000;
		if (!validRoleRunBudget(runBudgetMs)) {
			return { status: 'parity_unproven', reason: 'invalid_run_budget', parentPid: process.pid, replayed: false };
		}
		let storeDir: string, identity: RoleAttemptIdentity;
		try {
			storeDir = roleAttemptStorePath(input);
			identity = attemptIdentity(input);
		} catch {
			return { status: 'conflict', reason: 'invalid_role_store_address', parentPid: process.pid, replayed: false };
		}
		const budget = new AbortController();
		const signal = AbortSignal.any(input.signal ? [input.signal, authoritySignal, budget.signal] : [authoritySignal, budget.signal]);
		const deadline = performance.now() + runBudgetMs;
		const timer = setTimeout(() => budget.abort(), runBudgetMs);
		let result: ResearcherReadResult;
		try {
			result = await runAttempt({ ...input, storeDir, signal, guard, protectedRoots: pilotState?.roots }, identity, profile, admitted, physicalRegistration, pilotIds, () => { executionClaimed = true; });
		} catch (error) {
			if (!signal.aborted) throw error;
			result = { status: 'cancelled', parentPid: process.pid, replayed: false };
		} finally {
			clearTimeout(timer);
		}
		if (input.signal?.aborted) return { status: 'cancelled', parentPid: process.pid, childPid: result.childPid, replayed: false };
		if (authoritySignal.aborted) return refused(result.childPid);
		if (budget.signal.aborted || performance.now() >= deadline) {
			return { status: 'budget_stop', reason: 'turn_timeout', parentPid: process.pid, childPid: result.childPid, replayed: false };
		}
		if (!admitted()) return refused(result.childPid);
		const requireResult = Boolean(pilotIds) || inspection;
		if (requireResult && (result.status === 'answered' || result.specialistResult) && (result.status !== 'answered' || !result.specialistResult || typeof result.text !== 'string')) {
			return { status: 'parity_unproven', reason: 'pilot_result_unproven', parentPid: process.pid, childPid: result.childPid, replayed: false };
		}
		if ((result.status === 'answered' || result.status === 'guard_denied') && typeof result.text === 'string' && (!requireResult || (result.status === 'answered' && result.specialistResult))) {
			if (role === 'editor' && !editorReadbackCurrent(input.cwd, result)) {
				return {status: 'parity_unproven', reason: 'editor_worktree_changed', parentPid: process.pid, replayed: false};
			}
			const receipt: RoleAttemptReceipt = {
				version: 1, identity, status: result.status, text: result.text,
				...(result.specialistResult ? { specialistResult: result.specialistResult, acceptance: false as const } : {}),
			};
			if (!publishRecord(receiptPath(storeDir), receipt)) {
				return { status: 'conflict', reason: 'conflicting_role_receipt', parentPid: process.pid, replayed: false };
			}
		}
		return result;
	}).then(result => executionClaimed ? { ...result, executionClaimed } : result);
}

function editorReadbackCurrent(cwd: string, result: ResearcherReadResult): boolean {
	try {
		return !!result.specialistResult && result.specialistResult.changed_files.every(path =>
			validDurableEditorFile(cwd, path) && result.editorReadback?.get(path) === fileVersion(lstatSync(resolve(cwd, path), {bigint: true})));
	} catch { return false; }
}

function correlatedPilotResult(frames: readonly RoleToolFrame[], boundIds: readonly string[] | undefined, editor: boolean): SpecialistResult | undefined {
	const submits = frames.filter(frame => frame.tool === PILOT_SUBMIT_RESULT_TOOL && !frame.isError && !frame.denied);
	if (submits.length !== 1) return undefined;
	const submitted = submits[0];
	const admitted = new Map<string, PilotAdmittedEvidence>();
	const written = new Map<string, string>();
	if (editor && submitted !== frames.at(-1)) return undefined;
	for (const frame of frames) {
		if (frame === submitted) break;
		if (editor && frame.tool === 'write' && frame.executed && !frame.isError) {
			admitted.delete(frame.path);
			if (typeof frame.arguments.content !== 'string') return undefined;
			written.set(frame.path, createHash('sha256').update(frame.arguments.content).digest('hex'));
		}
		if (frame.tool !== 'read' || frame.isError || frame.denied) continue;
		if (!frame.readEvidence || frame.readEvidence.path !== frame.path) return undefined;
		admitted.set(frame.path, frame.readEvidence);
	}
	try {
		const bound = bindPilotEvidenceResult(submitted.arguments, boundIds, [...admitted.values()]);
		if (editor && (bound.changed_files.length !== written.size || bound.changed_files.some(path => !written.has(path)) ||
			[...written].some(([path, hash]) => !bound.changed_files.includes(path) || !bound.evidence.some(item => item.path === path && item.sha256 === hash)))) return undefined;
		const correlated = resultFromToolEvent(true, submitted.arguments, PILOT_SUBMIT_RESULT_TOOL, { details: submitted.resultDetails }, false);
		if (!correlated || JSON.stringify(correlated) !== JSON.stringify(bound)) return undefined;
		return correlated;
	} catch {
		return undefined;
	}
}

async function runAttempt(input: BoundResearcherReadAttempt, identity: RoleAttemptIdentity, profile: ActiveModelProfile | undefined,
	admitted: () => boolean, damageRegistration: DamageSpawnRegistration | undefined, pilotIds: readonly string[] | undefined, onClaim: () => void): Promise<ResearcherReadResult> {
	// Legacy and passive recovery can load the Hub without a Durable runtime.
	// Resolve the worker SDK before claiming this execution attempt.
	const [{ BACKGROUND_CONTEXT: context }, { ModelRuntime, createFindToolDefinition,
		createGrepToolDefinition, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition },
		{ AssistantEntry, Harness, createRegistry, defineExtension, defineTool }, { obj, str }] = await Promise.all([
		import('@earendil-works/chord/context'), import('@earendil-works/pi-coding-agent'),
		import('@earendil-works/pi-durable'),
		import('@earendil-works/pi-schema'),
	]);
	const parentPid = process.pid;
	try { bindRoleAttempt(input.storeDir, identity); }
	catch (error) {
		const code = (error as { code?: string }).code;
		if (code === 'conflict') return { status: 'conflict', reason: (error as Error).message, parentPid, replayed: false };
		throw error;
	}
	if (input.signal?.aborted) return { status: 'cancelled', parentPid, replayed: false };
	if (hasExecutionState(input.storeDir) && !lstatSync(claimPath(input.storeDir), { throwIfNoEntry: false })) {
		return { status: 'conflict', reason: 'execution_state_without_claim', parentPid, replayed: false };
	}
	// Presence of the claim only denies reuse, even if a process died before recording an outcome.
	if (!publishRecord(claimPath(input.storeDir), { attemptId: input.attemptId })) {
		return { status: 'effect_unknown', reason: 'attempt_already_claimed', parentPid, replayed: false };
	}
	onClaim();
	const models = await ModelRuntime.create({ allowModelNetwork: false, signal: input.signal });
	if (input.signal?.aborted || !models.getModel(input.model.provider, input.model.modelId)) {
		await models.settleCredentialWrites();
		return { status: "parity_unproven", reason: "model_not_available_in_host", parentPid, replayed: false };
	}
	const frames: RoleToolFrame[] = [];
	let childPid: number | undefined;
	let supervisionPid: number | undefined;
	let duplicateTool = false;
	const toolPids: number[] = [];
	const toolRuns: Promise<unknown>[] = [];
	let roleChannel: DurableRoleToolChannel | undefined;
	let childDone: Promise<SpawnPiAgentResult> | undefined;
	let launchRefusal: string | undefined;
	const childLifetime = new AbortController();
	const childSignal = AbortSignal.any(input.signal ? [input.signal, childLifetime.signal] : [childLifetime.signal]);
	let catalogTools: readonly string[] = [];
	let toolSeq = 0;
	const registry = createRegistry();
	const { catalog: catalogToolsExpected, role } = identity;
	const researchCatalog = catalogToolsExpected.length === RESEARCH_SDK_CATALOG.length && RESEARCH_SDK_CATALOG.every((name, index) => catalogToolsExpected[index] === name);
	const sdkTool = (name: AdmittedRoleTool) => {
		const definition = name === 'read' ? createReadToolDefinition(input.cwd)
			: name === 'write' ? createWriteToolDefinition(input.cwd)
			: name === 'grep' ? createGrepToolDefinition(input.cwd)
			: name === 'find' ? createFindToolDefinition(input.cwd)
			: createLsToolDefinition(input.cwd);
		return defineTool({
			name, description: definition.description,
			// The pinned SDK emits TypeBox JSON Schema; Durable consumes that same schema.
			parameters: definition.parameters as unknown as ReturnType<typeof obj>,
			replay: 'unsafe', executionMode: 'sequential',
			execute: (args) => {
				const path = args && typeof args === 'object' && 'path' in args && typeof args.path === 'string' ? args.path : name;
				const run = roleTool(name, path, args as Record<string, unknown>);
				toolRuns.push(run);
				return run;
			},
		});
	};
	const tool = researchCatalog ? sdkTool('read') : defineTool({
		name: "read",
		description: "Read through the guarded role child. This process does not read the file.",
		parameters: obj({ path: str() }),
		replay: "unsafe",
		executionMode: 'sequential',
		execute: ({ path }) => {
			const run = roleTool('read', path);
			toolRuns.push(run);
			return run;
		},
	});
	const searchTools = role === 'editor' ? [sdkTool('write')] : researchCatalog ? [sdkTool('grep'), sdkTool('find'), sdkTool('ls')] : [];
	let opening: Promise<DurableRoleToolChannel> | undefined;
	async function ownedChild() {
		if (roleChannel) return roleChannel;
		if (opening) return opening;
		opening = openOwnedChild();
		return opening;
	}
	async function openOwnedChild() {
		let attached: DurableRoleToolChannel | undefined;
		const observed = { pid: 0 };
		const extensionAdmission = admitDurableRoleExtensions(input.extensions);
		const ready = new Promise<DurableRoleToolChannel>((resolve, reject) => {
			childDone = spawnPiAgent({
				model: `${input.model.provider}/${input.model.modelId}`, activeProfileSnapshot: profile,
				tools: catalogToolsExpected.join(','), thinking: "off", prompt: "",
				sessionFile: join(input.storeDir, "not-a-child-session.jsonl"),
				cwd: input.cwd, signal: childSignal, detached: true, noSkills: true, noContextFiles: true,
				damageRegistration, extensions: input.extensions ? [...input.extensions] : undefined,
				writeIsolation: input.pilotNativeIsolation ? {
					enabled: input.pilotNativeIsolation.enabled,
					allowlist: input.pilotNativeIsolation.allowlist,
					runtimePaths: input.pilotNativeIsolation.runtimePaths,
					artifactPaths: input.pilotNativeIsolation.artifactPaths,
					tempPaths: input.pilotNativeIsolation.tempPaths,
					privateSharedMemory: input.pilotNativeIsolation.privateSharedMemory,
					privateProjectLocks: input.pilotNativeIsolation.privateProjectLocks,
					cwd: input.cwd,
					protectedStateRoots: input.protectedRoots,
				} : undefined,
				attemptLifecycle: {
					beforePhysicalSpawn() { if (!admitted()) throw Error('Live role admission changed before physical launch'); },
					afterPhysicalSpawn() {},
				},
					durableRoleTool: { storeDir: input.storeDir, role, catalog: catalogToolsExpected,
					...(pilotIds ? { pilotResultAssertionIds: pilotIds } : {}),
					...(extensionAdmission.mode !== 'guard' ? { inspectionExtensions: extensionAdmission.extensions, boundAssertionIds: identity.boundAssertionIds ?? null } : {}),
					attempt: { role, taskId: identity.taskId, dispatchId: identity.dispatchId, operationId: identity.operationId, attemptId: identity.attemptId }, attach(channel) {
					attached = channel;
					const fence = () => childLifetime.abort();
					channel.failureSignal.addEventListener('abort', fence, { once: true });
					if (channel.failureSignal.aborted) fence();
					resolve(channel);
				} },
			}, { onProcess: proc => {
				observed.pid = proc.pid ?? 0;
				supervisionPid = proc.pid;
				if (!input.pilotNativeIsolation) childPid = proc.pid;
				input.onToolProcess?.(proc);
			} });
			void childDone.then(result => {
				if (!attached) {
					launchRefusal = result.spawnError;
					reject(Error(launchRefusal ?? 'Tool child did not settle under live authority'));
					childLifetime.abort();
				}
			}, error => { reject(error); childLifetime.abort(); });
		});
		const attachedChannel = await ready;
		const catalog = await attachedChannel.catalog;
		const directChild = !input.pilotNativeIsolation;
		const expectedExtensions = extensionAdmission.extensions ?? [input.guard];
		const expectedSdkTools = pilotIds || extensionAdmission.mode !== 'guard' ? [...catalogToolsExpected, PILOT_SUBMIT_RESULT_TOOL] : [...catalogToolsExpected];
		if (catalog.tools.length !== expectedSdkTools.length || expectedSdkTools.some(name => !catalog.tools.includes(name)) ||
			catalog.extensions.length !== expectedExtensions.length || expectedExtensions.some((path, index) => catalog.extensions[index] !== path) ||
			!Number.isSafeInteger(catalog.pid) || catalog.pid <= 0 || (directChild && catalog.pid !== observed.pid)) {
			attachedChannel.abandon('admitted_catalog_mismatch');
			throw Error('admitted_catalog_mismatch');
		}
		if (input.pilotNativeIsolation) childPid = catalog.pid;
		catalogTools = catalog.tools;
		roleChannel = attachedChannel;
		return attachedChannel;
	}
	let toolQueue: Promise<unknown> = Promise.resolve();
	function roleTool(tool: AdmittedRoleTool | typeof PILOT_SUBMIT_RESULT_TOOL, path: string, toolArguments: Readonly<Record<string, unknown>> = { path }) {
		const run = toolQueue.then(() => roleToolNow(tool, path, toolArguments));
		toolQueue = run.then(() => undefined, () => undefined);
		return run;
	}
	async function roleToolNow(tool: AdmittedRoleTool | typeof PILOT_SUBMIT_RESULT_TOOL, path: string, toolArguments: Readonly<Record<string, unknown>> = { path }) {
			childSignal.throwIfAborted();
			if (!admitted()) throw Error('Live role admission changed');
			const started = join(input.storeDir, 'tool-started.json');
			if (!publishRecord(started, { attemptId: input.attemptId, authority: false })) {
				const existing = readAttemptRecord<{ attemptId: string }>(started);
				if (existing?.attemptId !== input.attemptId) {
					duplicateTool = true;
					throw Error('uncertain_tool_not_replayed');
				}
			}
			const callId = `${tool}-${input.attemptId}-${toolSeq += 1}`;
			if (!publishRecord(join(input.storeDir, `tool-call-${callId}.json`), { attemptId: input.attemptId, callId, tool, path, arguments: toolArguments, authority: false })) {
				duplicateTool = true;
				throw Error('uncertain_tool_not_replayed');
			}
			const request = {
				challenge: randomBytes(16).toString('hex'), secret: randomBytes(16).toString('hex'),
				attemptId: input.attemptId, callId, tool, path, arguments: toolArguments,
				scope: input.readAccess === 'guard-pinned-file' ? [] : input.scope, holdMs: input.toolHoldMs,
				...(input.readAccess === 'guard-pinned-file' ? { access: 'guard-pinned-file' as const } : {}),
			};
			const channel = await ownedChild();
			childSignal.throwIfAborted();
			if (!admitted()) throw Error('Live role admission changed');
			const verified = await channel.call(request, { onAccepted: input.onToolAccepted });
			childSignal.throwIfAborted();
			if (!admitted()) throw Error('Live role admission changed');
			const replay = verifyRoleToolFrame(JSON.stringify(verified), { ...request, pid: childPid ?? 0 });
			if (!replay.ok) throw Object.assign(new Error(replay.reason), { code: 'parity_unproven' });
			if (!publishRecord(join(input.storeDir, `tool-frame-${callId}.json`), replay.frame)) throw Error('Conflicting tool frame');
			frames.push(replay.frame);
			toolPids.push(replay.frame.pid);
			if (replay.frame.isError && !(input.modelTextCompletion && replay.frame.denied)) throw Error(replay.frame.text || 'Tool execution failed');
			return { output: [{ type: 'text' as const, text: replay.frame.text }] };
	}
	function sessionFacts() {
		return { catalogTools, shutdowns: roleChannel?.sessionShutdowns ?? 0, toolPids };
	}
	const extensionAdmission = admitDurableRoleExtensions(input.extensions);
	const inspectionChild = extensionAdmission.mode !== 'guard';
	const resultIds = inspectionChild ? identity.boundAssertionIds === null ? undefined : identity.boundAssertionIds : pilotIds;
	const submit = pilotIds || inspectionChild ? defineTool({
		name: PILOT_SUBMIT_RESULT_TOOL,
		description: PILOT_SPECIALIST_RESULT_DESCRIPTION,
		parameters: specialistResultSchema(resultIds),
		replay: "unsafe",
		executionMode: 'sequential',
		execute: (args) => {
			if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('invalid_tool_arguments');
			const run = roleTool(PILOT_SUBMIT_RESULT_TOOL, PILOT_SUBMIT_RESULT_TOOL, args as Record<string, unknown>);
			toolRuns.push(run);
			return run;
		},
	}) : undefined;
	const extension = defineExtension({ name: role === 'researcher' ? 'fleet-researcher-read' : `fleet-${role}-catalog`, tools: submit ? [tool, ...searchTools, submit] : [tool, ...searchTools] });
	registry.install(extension);
	// Pi Durable 1.10.0 uses streamSimple for turns and completeSimple for
	// compaction. No other model or credential operation is enabled in the pilot.
	const guardedModels = new Proxy(models, {
		get(target, key) {
			if (key === 'getModel') return target.getModel.bind(target);
			if (key === 'streamSimple' || key === 'completeSimple') return (...args: Parameters<PiModelRuntime['streamSimple']>) => {
				const [model, context, options] = args;
				if (childSignal.aborted || !admitted() || model.provider !== input.model.provider || model.id !== input.model.modelId) {
					throw Error('Live role admission changed before provider request');
				}
				return target[key](model, context, { ...options, signal: options?.signal ? AbortSignal.any([options.signal, childSignal]) : childSignal });
			};
			if (typeof key === 'symbol' || key === 'then') return undefined;
			// The SDK binds getAuth while installing client identity. Refuse
			// unsupported operations at invocation, not property lookup.
			return () => { throw Error(`Unsupported Durable role model operation: ${key}`); };
		},
	});
	const harness = await Harness.open(await openCompatibleConversation(input.storeDir), {
		models: guardedModels, registry, settings: { retry: { maxRetries: 0 } },
	}, context);
	let abortRun: (() => void) | undefined;
	try {
		const root = await harness.root(context);
		await root.configure({
			cwd: input.cwd, model: input.model, thinkingLevel: input.thinkingLevel ?? 'off',
			instructions: input.instructions ?? (pilotIds ? "Reviewer pilot. Read an admitted file, then call submit_result. Prose is not acceptance." : "Researcher read fixture. Use the read tool once."),
			extensions: [extension],
		}, context);
		abortRun = () => { void root.abort(context).catch(() => {}); };
		childSignal.addEventListener('abort', abortRun, { once: true });
		if (input.signal?.aborted) return { status: "cancelled", parentPid, replayed: false, session: sessionFacts() };
		const submission = await root.submit({ type: 'input', content: input.prompt, requestId: input.attemptId }, context);
		// An abort racing the submission commit must also stop the admitted run.
		if (childSignal.aborted) await root.abort(context);
		const settled = await submission.wait(context);
		if (input.signal?.aborted) return { status: 'cancelled', childPid, parentPid, replayed: false, session: sessionFacts() };
		if (childSignal.aborted) return { status: 'parity_unproven', reason: launchRefusal ?? 'incomplete_transport', childPid, parentPid, replayed: false, session: sessionFacts() };
		// Incomplete calls and execution errors outrank denials; any denial outranks success.
		const errorFrame = frames.find(item => item.isError && !item.denied);
		const denialFrame = frames.find(item => item.denied && !(input.modelTextCompletion && (item.tool === 'read' || (role === 'editor' && item.tool === 'write') || Object.hasOwn(REFUSED_SEARCH_TOOLS, item.tool))));
		const frame = errorFrame ?? denialFrame ?? frames.at(-1);
		if (input.modelTextCompletion && !frames.length && !duplicateTool && settled.status === 'done' && settled.type === 'input') {
			const entry = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
			const answer = entry?.model?.find(message => message.role === 'assistant');
			if (!answer || answer.provider !== input.model.provider || answer.model !== input.model.modelId || input.signal?.aborted || !admitted()) {
				return { status: input.signal?.aborted ? 'cancelled' : 'parity_unproven', reason: 'selected_model_mismatch', parentPid, replayed: false, session: sessionFacts() };
			}
			return {
				status: 'answered', text: answer.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''),
				childPid, parentPid, replayed: false, session: sessionFacts(),
			};
		}
		if (!frame || duplicateTool || frames.length !== toolRuns.length) {
			return { status: 'parity_unproven', reason: 'tool_parity_unproven', childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		if (errorFrame || settled.status !== 'done' || settled.type !== 'input') {
			return { status: 'parity_unproven', reason: errorFrame ? 'tool_execution_failed' : settled.status, frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		const entry = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
		const answer = entry?.model?.find(message => message.role === "assistant");
		if (!answer || answer.provider !== input.model.provider || answer.model !== input.model.modelId) {
			return { status: "parity_unproven", reason: "selected_model_mismatch", frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		if (input.signal?.aborted || !admitted()) return { status: input.signal?.aborted ? 'cancelled' : 'parity_unproven', reason: 'live_role_admission_unavailable', frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		try { await roleChannel?.shutdown(); }
		catch { return { status: 'parity_unproven', reason: 'incomplete_transport', frame, childPid, parentPid, replayed: false, session: sessionFacts() }; }
		const closed = await childDone;
		if (!roleChannel?.healthy || roleChannel.sessionShutdowns !== 1 || closed?.exitCode !== 0 || !closed.lifecycle?.closeSeen ||
			closed.termination || input.signal?.aborted || !admitted()) {
			return { status: 'parity_unproven', reason: 'incomplete_transport', frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		if (input.pilotNativeIsolation && (closed.writeIsolation?.applied !== true || closed.writeIsolation.failClosed !== true)) {
			return { status: 'parity_unproven', reason: 'pilot_sandbox_not_applied', frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		const specialistResult = (pilotIds || inspectionChild) && !denialFrame ? correlatedPilotResult(frames, resultIds, role === 'editor') : undefined;
		if ((pilotIds || inspectionChild) && !specialistResult) {
			return { status: 'parity_unproven', reason: 'pilot_result_unproven', frame, childPid, parentPid, replayed: false, session: sessionFacts() };
		}
		return {
			status: denialFrame ? "guard_denied" : "answered",
			...(specialistResult ? { specialistResult } : {}),
			...(role === 'editor' ? {editorReadback: new Map(frames.flatMap(frame => frame.readEvidence?.fileVersion
				? [[frame.path, frame.readEvidence.fileVersion] as const] : []))} : {}),
			text: answer.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""),
			frame, childPid, supervisionPid: input.pilotNativeIsolation ? supervisionPid : undefined, parentPid, replayed: false,
			nativeIsolation: closed.writeIsolation ? {
				applied: closed.writeIsolation.applied, failClosed: closed.writeIsolation.failClosed, mechanism: closed.writeIsolation.mechanism,
			} : undefined,
			session: sessionFacts(),
		};
	} catch (error) {
		if (input.signal?.aborted) return { status: 'cancelled', childPid, parentPid, replayed: false, session: sessionFacts() };
		const thrown = error instanceof Error ? error.message : String(error);
		return { status: 'parity_unproven', reason: launchRefusal ?? (thrown && thrown !== 'Error' ? thrown : childSignal.aborted ? 'incomplete_transport' : thrown), childPid, parentPid, replayed: false, session: sessionFacts() };
	} finally {
		if (abortRun) childSignal.removeEventListener('abort', abortRun);
		childLifetime.abort();
		try { await harness.close(context); }
		finally {
			await Promise.allSettled(toolRuns);
			await childDone;
			await models.settleCredentialWrites();
		}
	}
}
