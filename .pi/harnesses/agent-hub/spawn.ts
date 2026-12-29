import { resultFromToolEvent, SPECIALIST_EVIDENCE_FILE_ENV } from "./specialist-result-receipt.ts";
import type { SpecialistResult } from "./specialist-result.ts";
import { admittedPilotRole, admittedRoleCatalog, createInheritedRoleToolChannel, leasedRoleTools, type DurableRoleToolChannel } from './durable-role-protocol.ts';
import { createContextContinuityBroker } from './context-continuity-broker.ts';
import { openContextOwner, revokeContextOwner } from './context-continuity-owners.ts';
import { CONTEXT_CHANNEL_ENV, parseContextChannel } from './context-continuity-client.ts';
import { fileURLToPath } from 'node:url';
import { setImmediate as yieldToIO } from 'node:timers/promises';
import { withHubSyncTiming } from './sync-timing.ts';
let contextBroker: ReturnType<typeof createContextContinuityBroker> | undefined;
import { runtimeTestObservationFromResult, type RuntimeTestRecord } from "./runtime-test-check.ts";
import { createToolEventRecorder, type ToolExecutionEvent } from "./tool-protocol.ts";
import { readActiveProfile, assertProfileModel, profileFallback, withProfileWork, PROFILE_ENV, type ActiveModelProfile } from './policy/profile-runtime.ts';
import { DISCOVERY_CHILD_ENV_KEYS, openDiscoveryAttempt, type DiscoverySpawnRegistration } from './file-discovery/owners.ts';
import { realpathSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { sessionRootsFromEnv,sessionGitEnv } from '../lib/workspace-context.ts';
import { readDamagePolicy } from '../lib/damage-policy.ts';
import { resourceClosureGaps } from '../lib/resource-closure.js';
import { damageAssignmentEnv, type DamagePhysicalLease, type DamageSpawnRegistration, type DurableDamageAttempt } from './damage-guard-owners.ts';
import { admitDurableRoleExtensions } from './safety-routing.ts';
import { validateBoundAssertionIds } from './return-contract.js';
import { SYSTEM1_API_KEY_ENV } from "../lib/system1/config.js";
import { parentWatchEnv } from "./child-parent-watch.ts";
import { confineNativeChild, type WriteIsolationRequest, type WriteIsolationResult } from "./write-isolation.ts";
/**
 * spawnPiAgent — the ONE place agent-hub code spawns a headless `pi` child and
 * parses its JSON event stream. Research helpers and read-only delegate children
 * opt into the per-tool watchdog here, rather than trusting an agent-side timer.
 */

import { spawn, type ChildProcess } from "child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { boundOutput } from "./deterministic-fs.ts";
import { humanWaitOpen, watchActivity } from "./silence-clock.ts";

export interface PiUsage {
	input?: number;
	output?: number;
	[k: string]: any;
}

export interface ToolTimeout {
	toolCallId: string;
	toolName: string;
	args: string;
	startedAt: number;
	deadlineAt: number;
}

export interface Termination {
	reason: "tool_timeout" | "turn_timeout" | "silence_timeout" | "drift_stop" | "cancelled";
	confirmed: boolean;
	escalated: boolean;
	tool?: ToolTimeout;
	/** silence_timeout: how long nothing was observed, and the threshold. */
	silence?: { quietMs: number; thresholdMs: number };
}

/** External run control handed to the caller via onControl (drift watchdog). */
export interface PiRunControl {
	/** Terminate the child group with the given classification (default "drift_stop"). */
	terminate(reason?: "drift_stop" | "cancelled"): void;
}

export interface ToolWatchdogOptions {
	/** Per read-only tool call deadline. null disables the watchdog. */
	timeoutMs: number | null;
	/** Grace after SIGTERM, followed by SIGKILL. Kept injectable for focused tests. */
	termGraceMs?: number;
	/** Bound on final settlement; never wait forever for close or inherited pipes. */
	settleGraceMs?: number;
	/** Only these tool names are watched (research/delegate read-only surface). */
	tools?: readonly string[];
}

export interface SpawnPiAgentOptions {
 /** Exact document from the parent dispatch, outside a linked reviewer checkout. */
 assignedEvidenceFile?: string;
 /** Trusted parent registration; a fresh lease is opened for EVERY physical launch. Never an env override. */
 discoveryRegistration?: DiscoverySpawnRegistration;
 /** Independent trusted D6 factory; never inherited or coupled to D9 readiness. */
 damageRegistration?: DamageSpawnRegistration;
 /** Enabled only by native preparation with the runtime observer extension. */
 runtimeTestObserver?: boolean;
 specialistResultTool?: boolean;
 /** Snapshotted at dispatch start; presence prevents a mid-run profile switch changing this launch. */
 activeProfileSnapshot?: ActiveModelProfile;
 /** Native-only whole-process write boundary. Omission preserves the legacy launch. */
 writeIsolation?: WriteIsolationRequest;
	model: string;
	tools: string;
	thinking: string;
	/** Replacement prompt; mutually exclusive with appendSystemPrompt when spawning. */
	systemPrompt?: string;
	/** Prompt appended to Pi's inherited prompt (legacy/default child policy). */
	appendSystemPrompt?: string;
	/** Disable automatic global skill discovery for a minimized child. */
	noSkills?: boolean;
	/** Disable AGENTS.md/CLAUDE.md and other automatic context-file discovery. */
	noContextFiles?: boolean;
	sessionFile: string;
	resume?: boolean;
	prompt: string;
	extensions?: string[];
	env?: Record<string, string>;
	/** Own a process group. Required for a watchdog/cancellation kill cascade. */
	detached?: boolean;
	cwd?: string;
	/** Parent tool cancellation; classified separately from a tool timeout. */
	signal?: AbortSignal;
	/** Distinguishes physical launches that share one callback object. Identity is owned by the lifecycle. */
	physicalAttempt?: { generation: number };
	/** Optional per-physical-spawn fence. Omission preserves every existing launcher. */
	attemptLifecycle?: {
		beforePhysicalSpawn(info: { generation: number }): { signal?: AbortSignal } | void;
		afterPhysicalSpawn(info: { generation: number }): void;
	};
	toolWatchdog?: ToolWatchdogOptions;
	/**
	 * Whole-run deadline: one timer from spawn start; on expiry the child group is
	 * terminated with reason "turn_timeout" (same SIGTERM→SIGKILL→settle cascade as
	 * the per-tool watchdog). null/undefined disables it. Unlike the tool watchdog
	 * this bounds the ENTIRE run, thinking and non-watched tools included.
	 */
	turnDeadlineMs?: number | null;
	/**
	 * Silence rule (PHILOSOPHY.md, 2026-11-30): terminate with reason "silence_timeout" after
	 * `ms` without observed activity. Activity is any stdout line of the child, or activity
	 * reported for one of `keys` (silence-clock.ts: a delegated helper's events). An open human
	 * approval wait for one of `keys` stops the clock; it restarts when the wait ends. Same
	 * SIGTERM→SIGKILL→settle cascade as the other terminations. null/undefined disables it.
	 */
	silence?: { ms: number; keys: readonly string[]; /** Another process's human approval wait for this child (a delegate's parent mirrors it); true stops the clock. */ held?: () => boolean } | null;
	/** Opt-in T5 transport bound; complete original output is retained under this directory. */
	boundedOutputDir?: string;
	/**
	 * Fixture-only. Parent Durable owns the model loop; this launch is only the
	 * guarded tool process. Absent means the existing Pi model launch.
	 */
	durableRoleTool?: {
		storeDir: string;
		role?: 'researcher' | 'reviewer' | 'editor';
		catalog?: readonly string[];
		/** Reviewer-only. Does not add a Damage Control tool or a file grant. */
		pilotResultAssertionIds?: readonly string[];
		/** Exact canonical inspection triple. Not ambient and not a fallback. */
		inspectionExtensions?: readonly string[];
		/** null means the absent real contract. An array is used as supplied, including empty. */
		boundAssertionIds?: readonly string[] | null;
		attempt?: DurableDamageAttempt;
		attach: (channel: DurableRoleToolChannel) => void;
	};
}

export interface ModelFallbackNotice {
	from: string;
	to: string;
	reason: string;
}

export interface SpawnPiAgentCallbacks {
	onProcess?(proc: ChildProcess): void;
	onModelFallback?(notice: ModelFallbackNotice): void;
	/** Receives a terminate handle for parent-side classified stops (drift watchdog). */
	onControl?(control: PiRunControl): void;
	onTextDelta?(delta: string): void;
	onThinkingDelta?(delta: string): void;
	onToolStart?(toolName: string, argStr: string, toolCallId?: string): void;
	/** Result text is the complete textual tool payload; duration is measured in the parent process. */
	onToolEnd?(toolName: string, toolCallId?: string, isError?: boolean, resultText?: string, durationMs?: number): void;
	onUsage?(usage: PiUsage, source: "message_end" | "agent_end"): void;
	/** Every chunk the child writes (its silence clock's activity, tool progress included). */
	onActivity?(): void;
}

export interface SpawnPiAgentResult {
 specialistResult?: SpecialistResult;
 specialistResultTool?: boolean;
 runtimeTests?: RuntimeTestRecord[];
 toolEvents?: ToolExecutionEvent[];
	output: string;
	exitCode: number | null;
	stderr: string;
	spawnError?: string;
	/** Assistant-level provider/model failure reported in Pi's JSON stream. */
	assistantError?: string;
	toolCallsStarted: number;
	modelUsed: string;
	modelFallback?: ModelFallbackNotice;
	/** Present only when parent-side bounded termination was requested. */
	termination?: Termination;
	/** T3 runtime lifecycle facts: launched/close/termination are separate dimensions.
	 *  Safety refusal and spawn failure never launched; timeout without close stays uncertain. */
	lifecycle: { launched: boolean; closeSeen: boolean; /** Parent-observed tool stream integrity, independent of completed checks. */ runtimeCaptureIntegrity?: "complete" | "tainted";
		/** Only for a child that owns its process group: whether that group had no process left at settlement. Absent: not proven. */
		groupGone?: boolean };
	boundedOutput?: { truncated: boolean; totalBytes: number; handle: string; contentPath: string; sha256: string };
	writeIsolation?: Pick<WriteIsolationResult, "applied" | "failClosed" | "mechanism" | "permissionExpansion" | "rollsBackUserEdits" | "protectsConcurrentUserWrites">;
}

const DEFAULT_TERM_GRACE_MS = 1_000;
const DEFAULT_SETTLE_GRACE_MS = 1_000;
const WATCHED_TOOLS = new Set(["read", "grep", "find", "ls"]);

/** Sandboxed children must not inherit writable descriptors outside the mount policy. */
export function assertSafeSandboxStdio(stdio: readonly unknown[]): void {
	if (stdio.length !== 3) throw new Error("write isolation refuses extra inherited file descriptors");
	if (stdio.some(value => value !== "pipe")) throw new Error("write isolation requires safe stdio pipes");
}

/** Credential names removed from the final native child environment. Parent env is never mutated. */
export const NATIVE_CHILD_STRIPPED_ENV_KEYS = [SYSTEM1_API_KEY_ENV, SPECIALIST_EVIDENCE_FILE_ENV, ...DISCOVERY_CHILD_ENV_KEYS] as const;

/** The sandbox helper may echo env. Never publish that echo on the spawn result. */
function isolationWithoutEnv<T extends { env?: Record<string, string> }>(isolation: T): Omit<T, "env"> {
	const published = { ...isolation };
	delete published.env;
	return published;
}

/** Drop undefined entries so the sandbox helper receives a string env. */
function envRecord(env: NodeJS.ProcessEnv): Record<string, string> {
	const record: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string") record[key] = value;
	}
	return record;
}

/** Merge parent + overrides, then strip System 1 credentials and inherited D9 assignments. */
export function nativeChildEnv(
	base: NodeJS.ProcessEnv = process.env,
	overrides?: Record<string, string | undefined> | NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
 for(const key of ['AF_SESSION_ROOTS','AF_TARGET_BASE_PROJECT','AF_TARGET_EFFECTIVE_PROJECT'])if(overrides&&Object.prototype.hasOwnProperty.call(overrides,key)&&overrides[key]!==base[key])throw Error(`child_session_context_override:${key}`);
 const roots=sessionRootsFromEnv(base);
	const merged: NodeJS.ProcessEnv = { ...base };
	if (overrides) {
		for (const [key, value] of Object.entries(overrides)) {
			if (value === undefined) delete merged[key];
			else merged[key] = value;
		}
	}
	for (const key of Object.keys(merged)) if (key.startsWith('AF_D6') || key.startsWith('AF_D9_') || key.startsWith('AF_D7_') || (NATIVE_CHILD_STRIPPED_ENV_KEYS as readonly string[]).includes(key)) delete merged[key];
 if(roots)merged.AF_SESSION_ROOTS=JSON.stringify(roots);
	return roots?.mode==='targeted'?sessionGitEnv(merged):merged;
}

const discoveryProcessRevocations = new WeakMap<ChildProcess, () => void>();
/** Signal an explicitly owned process group, falling back only for legacy callers. */
export function killPiTree(proc: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
 discoveryProcessRevocations.get(proc)?.();
	const pid = proc.pid;
	if (pid == null) return;
	try {
		process.kill(-pid, signal);
	} catch {
		try { proc.kill(signal); } catch {}
	}
}

function validInspectionBoundIds(value: readonly string[] | null | undefined): boolean {
	if (value === undefined || value === null) return true;
	try { return validateBoundAssertionIds(value) !== undefined; }
	catch { return false; }
}

export function spawnPiAgent(opts: SpawnPiAgentOptions, cbs: SpawnPiAgentCallbacks = {}): Promise<SpawnPiAgentResult> {
	return withProfileWork(async () => {
		try {
			const active = Object.prototype.hasOwnProperty.call(opts, "activeProfileSnapshot")
				? opts.activeProfileSnapshot
				: (readActiveProfile() ?? readActiveProfile(opts.env));
			assertProfileModel(opts.model,active);
			if(active) opts={...opts,env:{...opts.env,[PROFILE_ENV]:JSON.stringify(active)}};
			return await spawnPiAgentUnchecked(opts,cbs);
		} catch(error) {
			return {output:'',stderr:String(error),exitCode:1,spawnError:String(error),modelUsed:opts.model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}};
		}
	});
}

async function spawnPiAgentUnchecked(
	opts: SpawnPiAgentOptions,
	cbs: SpawnPiAgentCallbacks = {},
): Promise<SpawnPiAgentResult> {
 const inherited=nativeChildEnv(process.env,opts.env),roots=sessionRootsFromEnv(inherited);
 const durable = opts.durableRoleTool;
 const unsupportedDurable = (): SpawnPiAgentResult => ({output:'',stderr:'Unsupported runtime configuration for the fixture-only Durable role child',exitCode:1,spawnError:'durable_role_tool_parity_unproven',modelUsed:opts.model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}});
 let durableCatalog: ReturnType<typeof admittedRoleCatalog> | undefined;
 let durableRole: ReturnType<typeof admittedPilotRole> | undefined;
 let durableGuard: string | undefined;
 if (durable) {
  let durableAdmission: ReturnType<typeof admitDurableRoleExtensions>;
  try { durableCatalog = admittedRoleCatalog(durable.role, durable.catalog); durableRole = admittedPilotRole(durable.role); durableAdmission = admitDurableRoleExtensions(opts.extensions); durableGuard = durableAdmission.guard; }
  catch { return unsupportedDurable(); }
  const pilotResultIds = durable.pilotResultAssertionIds;
  const inspection = durableAdmission.mode !== 'guard';
  const editor = durableRole === 'editor';
  const leasedCatalog = leasedRoleTools(durableCatalog);
  if (roots?.mode === 'targeted' || opts.resume || opts.tools !== durableCatalog.join(',') ||
   (opts.damageRegistration && leasedCatalog.some(tool => !opts.damageRegistration!.tools.includes(tool))) ||
   (pilotResultIds && (inspection || durableRole !== 'reviewer' || !opts.writeIsolation || !opts.damageRegistration || !durableCatalog?.includes('read') || pilotResultIds.some(id => typeof id !== 'string'))) ||
   (editor !== (durableAdmission.mode === 'editor')) ||
   (inspection && (!durable.inspectionExtensions || durable.inspectionExtensions.length !== durableAdmission.extensions!.length || durable.inspectionExtensions.some((path, index) => path !== durableAdmission.extensions?.[index]) || (!editor && (durableRole !== 'reviewer' || durableCatalog.join(',') !== 'read,grep,find,ls')) || !opts.writeIsolation || !opts.damageRegistration || pilotResultIds || !validInspectionBoundIds(durable.boundAssertionIds))) ||
   (!inspection && durable.inspectionExtensions) ||
   (durableRole === 'reviewer' && (!opts.writeIsolation || !opts.damageRegistration)) || opts.discoveryRegistration || opts.physicalAttempt ||
   opts.toolWatchdog || opts.boundedOutputDir || opts.assignedEvidenceFile || opts.runtimeTestObserver || opts.specialistResultTool) return unsupportedDurable();
  opts = {...opts, durableRoleTool: {...durable, catalog: durableCatalog}};
 }
 const durableCatalogKey = durableCatalog?.join(',');
 const durableAttempt = durable?.attempt && Object.freeze({...durable.attempt});
 if(roots?.mode==='targeted'){
  if(realpathSync(opts.cwd??process.cwd())!==roots.executionRoot)throw Error('native_child_target_mismatch');
  const extensions=(opts.extensions??[]).map(path=>realpathSync(resolve(roots.workspaceRoot,path)));
  if(extensions.some(path=>![roots.workspaceRoot,roots.resourceRoot].some(root=>path.startsWith(root+'/'))))throw Error('native_child_foreign_resource');
  if(!extensions.includes(realpathSync(join(roots.workspaceRoot,'.pi/harnesses/damage-control-continue/index.ts'))))throw Error('native_child_missing_damage_control');
  const closure=resourceClosureGaps(roots.resourceRoot,extensions,[roots.workspaceRoot]);if(closure.length)throw Error(`native_child_incomplete_resources:${closure.join(';')}`);
  readDamagePolicy(roots.executionRoot,roots);
  const session=resolve(opts.sessionFile);if(![join(roots.workspaceRoot,'.pi/agent-sessions'),join(roots.workspaceRoot,'.pi/flow-sessions')].some(base=>session.startsWith(base+'/')))throw Error('native_child_foreign_session_state');
  opts={...opts,cwd:roots.executionRoot,extensions};
 }
	const promptArg = opts.systemPrompt !== undefined
		? ["--system-prompt", opts.systemPrompt]
		: ["--append-system-prompt", opts.appendSystemPrompt ?? ""];
	const args = [
		"--mode", "json", "-p", "--no-extensions",
		...(opts.noSkills ? ["--no-skills"] : []),
		...(opts.noContextFiles ? ["--no-context-files"] : []),
		...(opts.extensions || []).flatMap(e => ["-e", e]),
		"--model", opts.model, "--tools", opts.tools, "--thinking", opts.thinking,
		...promptArg, "--session", opts.sessionFile,
	];
 if(roots?.mode==='targeted'){
  args.push('--no-approve','--no-mcp','--no-themes','--no-skills','--no-prompt-templates');
  if(!opts.noContextFiles)for(const name of ['AGENTS.md','CLAUDE.md']){const full=join(roots.workspaceRoot,name);if(existsSync(full)){const canonical=realpathSync(full);if(![roots.workspaceRoot,roots.resourceRoot].some(root=>canonical.startsWith(root+'/')))throw Error('native_child_foreign_instructions');args.push('--append-system-prompt',canonical);break;}}
  if(!opts.noSkills)for(const path of ['.pi/skills','skills']){const full=join(roots.workspaceRoot,path);if(existsSync(full)){const canonical=realpathSync(full);if(![roots.workspaceRoot,roots.resourceRoot].some(root=>canonical.startsWith(root+'/')))throw Error('native_child_foreign_skills');args.push('--skill',canonical);}}
 }
	if (opts.resume) args.push("-c");

	const generation = opts.physicalAttempt?.generation ?? 1;
	let attemptSignal: AbortSignal | undefined;
 let discoveryAttempt: ReturnType<typeof openDiscoveryAttempt> | undefined;
 let damageLease: DamagePhysicalLease | undefined;
 let damageEnv: Record<string,string> | undefined;
 let damageRevoked = false;
 const revokeDamage = () => {
  if (damageRevoked || !damageLease) return;
  damageRevoked = true; // Revocation can synchronously abort and re-enter kill.
  damageLease.revoke();
 };
 // Use the entire admitted physical catalog, never the Legacy intersection.
 const damageTools = durableCatalog ? (opts.damageRegistration ? [...leasedRoleTools(durableCatalog)] : []) :
  opts.tools.split(',').map(t=>t.trim()).filter((t,i,all)=>['bash','write','edit','read','filesystem'].includes(t) && opts.damageRegistration?.tools.includes(t) && all.indexOf(t)===i);
 const damageAssigned = damageTools.length > 0;
 const checkTarget=()=>withHubSyncTiming('native.target', () => {if(sessionRootsFromEnv()?.targetId!==roots?.targetId)throw Error('native_child_target_changed');});
 const checkDamage = () => {
  checkTarget();
  if (!damageAssigned) return;
  let valid = false;
  try {
   valid = opts.damageRegistration!.validate() === true && (!damageLease || (!damageRevoked && !damageLease.identity.signal.aborted && damageLease.validate() === true));
  } catch { /* Lost authority is terminal, not optional inference unavailability. */ }
  if (!valid) { revokeDamage(); throw Error('damage_physical_authority_unavailable'); }
 };
 let contextOwner: ReturnType<typeof openContextOwner> | undefined;
 let contextAssignment: string | undefined;
	let attemptEnded = false;
	const endAttempt = () => {
		if (attemptEnded) return;
		attemptEnded = true;
  revokeDamage();
  discoveryAttempt?.revoke();
  if(contextOwner) revokeContextOwner(contextOwner.attempt);
		opts.attemptLifecycle?.afterPhysicalSpawn({ generation });
	};
 try {
 attemptSignal = opts.attemptLifecycle?.beforePhysicalSpawn({ generation })?.signal;
 if (!opts.signal?.aborted && !attemptSignal?.aborted && damageAssigned) {
  checkDamage();
  const cwd = realpathSync(opts.cwd ?? process.cwd());
  try { damageLease = await opts.damageRegistration!.open(durableAttempt ? {tools:damageTools,cwd,durableAttempt} : {tools:damageTools,cwd}); }
  catch (error) {
   const safeCodes=['damage_owner_target_mismatch','damage_owner_authority_unavailable','damage_owner_scope_widening','damage_owner_admission_denied','damage_physical_scope_invalid','damage_broker_unavailable','damage_physical_stale','damage_durable_attempt_mismatch'];
   const reason=error instanceof Error && safeCodes.includes(error.message)?`: ${error.message}`:'';
   throw Error(`damage_physical_registration_unavailable${reason}`);
  }
  try {
   if (!damageLease || typeof damageLease.revoke !== 'function' || typeof damageLease.validate !== 'function' || !damageLease.identity?.signal || !damageLease.identity.attempt || !damageLease.identity.owner || damageLease.identity.cwd !== cwd || damageLease.identity.tools.length !== damageTools.length || damageTools.some(t=>!damageLease!.identity.tools.includes(t))) throw Error();
   if (durable) {
    const { matchesIssuedDurableDamageLease } = await import('./damage-guard-hub.ts');
    if (!durableAttempt || durableAttempt.role !== durableRole || !matchesIssuedDurableDamageLease(damageLease,durableAttempt)) throw Error();
   }
   damageEnv = damageAssignmentEnv(damageLease.assignment);
  } catch { throw Error('damage_physical_lease_invalid'); }
  checkDamage();
 }
 if (!opts.signal?.aborted && !attemptSignal?.aborted && opts.discoveryRegistration) {
  // Do not let even a parent registration claim tools absent from the physical command.
  const effectiveTools = opts.tools.split(',').map(t=>t.trim()).filter(t=>opts.discoveryRegistration!.owner.effectiveTools.includes(t));
  try {
   discoveryAttempt = openDiscoveryAttempt({...opts.discoveryRegistration,owner:{...opts.discoveryRegistration.owner,effectiveTools,cwd:opts.cwd??process.cwd()}});
   if(opts.discoveryRegistration.extension){const extension=roots?.mode==='targeted'?realpathSync(opts.discoveryRegistration.extension):opts.discoveryRegistration.extension;if(roots?.mode==='targeted'&&!extension.startsWith(roots.resourceRoot+'/'))throw Error('native_child_foreign_discovery_resource');args.push('-e',extension);}
  } catch(error) {
   // D9 availability is advisory; authoritative launch admission still fails closed.
   if(error instanceof Error&&['owner_admission_changed','native_child_foreign_discovery_resource'].includes(error.message))throw error;
   opts={...opts,prompt:opts.prompt+'\n\nFile discovery physical attempt: unavailable (registration unavailable). Continue ordinary permitted discovery; original task, scope and gates remain authoritative.'};
  }
 }
	if (opts.signal?.aborted || attemptSignal?.aborted || discoveryAttempt?.signal.aborted || damageLease?.identity?.signal?.aborted) {
		endAttempt();
		return Promise.resolve({
			output: "", stderr: "", exitCode: null, modelUsed: opts.model, toolCallsStarted: 0,
			termination: { reason: "cancelled", confirmed: false, escalated: false },
			lifecycle: { launched: false, closeSeen: false },
		});
	}
 checkDamage();
 if (!opts.durableRoleTool) {
  args.push('-e',roots?.mode==='targeted'?join(roots.resourceRoot,'.pi/harnesses/agent-hub/context-continuity-child.ts'):fileURLToPath(new URL('./context-continuity-child.ts',import.meta.url)));
  try {
   contextBroker ??= createContextContinuityBroker();
   const broker=await contextBroker;
   const parent=parseContextChannel(process.env[CONTEXT_CHANNEL_ENV]);
   contextOwner=openContextOwner(opts.sessionFile,parent?.owner??null);
   contextAssignment=JSON.stringify(broker.assignment(contextOwner));
  } catch { contextBroker=undefined; } // Local child deterministic recovery does not depend on semantic inference.
 }
 if(opts.signal?.aborted || attemptSignal?.aborted || discoveryAttempt?.signal.aborted || damageLease?.identity?.signal?.aborted) {
  endAttempt();return {output:"",stderr:"",exitCode:null,modelUsed:opts.model,toolCallsStarted:0,termination:{reason:"cancelled",confirmed:false,escalated:false},lifecycle:{launched:false,closeSeen:false}};
 }
 checkDamage();
	const childEnv = {...nativeChildEnv(process.env, opts.env), ...(opts.assignedEvidenceFile ? {[SPECIALIST_EVIDENCE_FILE_ENV]:opts.assignedEvidenceFile} : {}), ...discoveryAttempt?.env,...damageEnv,...(contextAssignment?{[CONTEXT_CHANNEL_ENV]:contextAssignment}:{}),...(opts.durableRoleTool?{}:parentWatchEnv())};
	if (opts.durableRoleTool) {
		const storeDir = opts.durableRoleTool.storeDir;
		const env = childEnv as NodeJS.ProcessEnv;
		for (const key of Object.keys(env)) {
			const value = env[key];
			if (key === CONTEXT_CHANNEL_ENV || key === "PI_CODING_AGENT_DIR" || key === "AF_DURABLE_STORE" || key === "AGENT_HUB_ASK_ENDPOINT" || (storeDir && value?.includes(storeDir))) delete env[key];
		}
	}
	const durableLaunchArgs = durableGuard ? [
		fileURLToPath(new URL('./durable-role-tool-child.ts', import.meta.url)),
		'--role', durableRole!, '--admitted-guard', durableGuard, '--admitted-catalog', durableCatalogKey ?? 'read',
		...(opts.durableRoleTool?.pilotResultAssertionIds ? ['--pilot-result-contract', JSON.stringify(opts.durableRoleTool.pilotResultAssertionIds)] : []),
		...(opts.durableRoleTool?.inspectionExtensions ? ['--inspection-extensions', JSON.stringify(opts.durableRoleTool.inspectionExtensions), '--bound-assertion-ids', JSON.stringify(opts.durableRoleTool.boundAssertionIds ?? null)] : []),
	] : [];
	// A requested pilot sandbox must wrap the Node SDK child. Omission stays the
	// existing unsandboxed fixture launch; a refused sandbox never falls through.
	const isolation = opts.writeIsolation ? confineNativeChild({
		...opts.writeIsolation,
		...(opts.durableRoleTool ? { protectedStateRoots: [opts.durableRoleTool.storeDir, ...opts.writeIsolation.protectedStateRoots ?? []] } : {}),
		command: opts.durableRoleTool ? process.execPath : "pi",
		args: durableGuard ? durableLaunchArgs : args,
		env: envRecord(childEnv),
	}) : undefined;
	const publishedIsolation = isolation ? isolationWithoutEnv(isolation) : undefined;
	if (isolation && !isolation.applied) {
		endAttempt();
		return Promise.resolve({
			output: "", stderr: isolation.reason ?? "write isolation unavailable", exitCode: 1,
			spawnError: isolation.reason ?? "write isolation unavailable; unsandboxed execution refused",
			modelUsed: opts.model, toolCallsStarted: 0, writeIsolation: publishedIsolation,
			lifecycle: { launched: false, closeSeen: false },
		});
	}
	if (opts.durableRoleTool && opts.writeIsolation && (!damageLease || !opts.writeIsolation.protectedStateRoots?.length || !isolation?.command || !isolation.args)) {
		endAttempt();
		return { output: '', stderr: 'Sandboxed role launch requires a protected state binding and live Damage Control lease',
			spawnError: 'sandboxed_role_authority_unavailable', exitCode: 1, modelUsed: opts.model, toolCallsStarted: 0,
			lifecycle: { launched: false, closeSeen: false } };
	}
	const launchCommand = opts.durableRoleTool ? isolation?.command ?? process.execPath : isolation?.command ?? "pi";
	const launchArgs = opts.durableRoleTool ? isolation?.args ?? durableLaunchArgs : isolation?.args ?? args;
	const watchdog = opts.toolWatchdog;
	const turnDeadlineMs = opts.turnDeadlineMs ?? null;
	// A watchdog or deadline must own its group: group signalling remains valid even
	// after the pi leader exits while an inherited-stdio descendant is still alive.
	const ownsGroup = opts.detached === true || watchdog !== undefined || opts.signal !== undefined || attemptSignal !== undefined || discoveryAttempt !== undefined || damageLease !== undefined || turnDeadlineMs != null || (opts.silence != null && Number.isFinite(opts.silence.ms) && opts.silence.ms > 0) || cbs.onControl !== undefined;
	const watchedTools = new Set(watchdog?.tools ?? WATCHED_TOOLS);
	const timeoutMs = watchdog?.timeoutMs ?? null;
	const termGraceMs = watchdog?.termGraceMs ?? DEFAULT_TERM_GRACE_MS;
	const settleGraceMs = watchdog?.settleGraceMs ?? DEFAULT_SETTLE_GRACE_MS;

	const textChunks: string[] = [];
	const stderrChunks: string[] = [];
	return await new Promise((resolve) => {
		const stdio: ["pipe", "pipe", "pipe"] = ["pipe", "pipe", "pipe"];
		if (isolation) assertSafeSandboxStdio(stdio);
  checkDamage();
  if (opts.signal?.aborted || attemptSignal?.aborted || discoveryAttempt?.signal.aborted || damageLease?.identity.signal.aborted) throw Error('physical_launch_aborted');
		const proc = spawn(launchCommand, launchArgs, {
			stdio,
			env: childEnv,
			...(opts.cwd ? { cwd: opts.cwd } : {}),
			...(ownsGroup ? { detached: true } : {}),
		});
  discoveryProcessRevocations.set(proc,()=>{revokeDamage();discoveryAttempt?.revoke();if(contextOwner)revokeContextOwner(contextOwner.attempt);});
  const originalKill=proc.kill.bind(proc);
  proc.kill=(signal)=>{if(signal!==0){revokeDamage();discoveryAttempt?.revoke();if(contextOwner)revokeContextOwner(contextOwner.attempt);}return originalKill(signal);};

		proc.stdin?.on("error", () => {});
		const roleChannel = opts.durableRoleTool ? createInheritedRoleToolChannel(proc, { sandboxWrapper: isolation?.applied === true }) : undefined;
		if (!roleChannel) proc.stdin?.end(opts.prompt);

		let buffer = "";
		let settled = false;
		let closeSeen = false;
		let termination: Termination | undefined;
		let termTimer: ReturnType<typeof setTimeout> | undefined;
		let settleTimer: ReturnType<typeof setTimeout> | undefined;
		let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
		let silenceTimer: ReturnType<typeof setTimeout> | undefined;
		let stopWatchingActivity = () => {};
		let lastActivity = Date.now();
		let wasHeld = false;
		const calls = new Map<string, ToolTimeout & { timer: ReturnType<typeof setTimeout> }>();

		const clearCalls = () => {
			for (const call of calls.values()) clearTimeout(call.timer);
			calls.clear();
		};
		const cleanup = () => {
			clearCalls();
			if (termTimer) clearTimeout(termTimer);
			if (settleTimer) clearTimeout(settleTimer);
			if (deadlineTimer) clearTimeout(deadlineTimer);
			if (silenceTimer) clearTimeout(silenceTimer);
			stopWatchingActivity();
			opts.signal?.removeEventListener("abort", onAbort);
			attemptSignal?.removeEventListener("abort", onAbort);
   discoveryAttempt?.signal.removeEventListener('abort', onAbort);
   damageLease?.identity?.signal?.removeEventListener('abort', onAbort);
			endAttempt();
		};
		let assistantError: string | undefined;
		let pendingMessageSeparator = false;
  let recoveryAbortEpisode: number | undefined;
		let toolCallsStarted = 0;
 const runtimeTests: RuntimeTestRecord[] = [];
 let specialistResult: SpecialistResult | undefined;
 const resultStarts = new Map<string,unknown>();
 const runtimeTestStarts = new Map<string, string>();
 const overlappedChecks = new Set<string>();
 const seenToolIds = new Set<string>();
 const toolNames = new Map<string,string>();
 let malformedToolOrder = false;
 const invalidateToolOrder = () => {
  malformedToolOrder = true;
  for (const record of runtimeTests) record.exclusive = false;
 };
 const toolEventRecorder = createToolEventRecorder();
 const toolEvents: ToolExecutionEvent[] = toolEventRecorder.events;
		const settle = (code: number | null, spawnError?: string) => {
			if (settled) return;
			settled = true;
			if (code !== 0 || !closeSeen || roleChannel?.sessionShutdowns !== 1) roleChannel?.abandon();
   if (toolStarts.size) invalidateToolOrder();
			cleanup();
			if (termination) termination.confirmed = closeSeen;
			// A pipe held by a descendant must not hold the caller forever.
			try { proc.stdin?.destroy(); } catch {}
			try { proc.stdout?.destroy(); } catch {}
			try { proc.stderr?.destroy(); } catch {}
			// The whole process tree ended only when the owned group has no process left; Pi's
			// close alone does not prove it (goal-retry.ts). Once empty, a group cannot refill.
			const groupGone = (() => {
				if (!ownsGroup || proc.pid == null) return undefined;
				try { process.kill(-proc.pid, 0); return false; }
				catch (error) { return (error as NodeJS.ErrnoException)?.code === "ESRCH"; }
			})();
			const rawOutput = textChunks.join("");
			const bounded = opts.boundedOutputDir ? boundOutput({ content: rawOutput, retentionDir: opts.boundedOutputDir, label: "assistant-reply" }) : null;
			resolve({
				output: bounded?.reply ?? rawOutput,
				// Pi's headless process can exit 0 while the assistant message itself
				// reports stopReason:error. Normalize that to a failed run so callers
				// never mark a provider/model error as successful.
				exitCode: assistantError && code === 0 ? 1 : code,
				stderr: stderrChunks.join(""),
				toolCallsStarted, runtimeTests: [...runtimeTests, ...[...runtimeTestStarts.values()].map(command => ({ producer: "agent-fleet.runtime-test/v1" as const, command, exitCode: null, beforeRevision: "unavailable", afterRevision: "unavailable", exclusive: false }))], toolEvents, specialistResult, specialistResultTool: opts.specialistResultTool,
				modelUsed: opts.model,
				// T3: explicit lifecycle facts travel with every settlement.
				// Missing close or an unconfirmed process tree stays uncertain downstream.
				lifecycle: { launched: true, closeSeen, runtimeCaptureIntegrity: malformedToolOrder ? "tainted" : "complete", ...(groupGone !== undefined ? { groupGone } : {}) },
				...(spawnError ? { spawnError } : {}),
				...(assistantError ? { assistantError } : {}),
				...(termination ? { termination } : {}),
				...(publishedIsolation ? { writeIsolation: publishedIsolation } : {}),
				...(bounded ? { boundedOutput: { truncated: bounded.truncated, totalBytes: bounded.totalBytes, handle: bounded.handle, contentPath: bounded.contentPath, sha256: bounded.hash } } : {}),
			});
		};
		const terminate = (reason: Termination["reason"], tool?: ToolTimeout) => {
			// Set the verdict before notifying transport listeners, which can abort reentrantly.
			if (termination || (roleChannel && settled)) return;
			termination = { reason, confirmed: false, escalated: false, ...(tool ? { tool } : {}) };
			roleChannel?.abandon(reason === 'cancelled' ? 'cancelled' : 'transport_lost');
   revokeDamage();
   discoveryAttempt?.revoke(); // fence replies immediately, not after kill/pipe settlement
			clearCalls();
			killPiTree(proc, "SIGTERM");
			termTimer = setTimeout(() => {
				if (settled) return;
				termination!.escalated = true;
				killPiTree(proc, "SIGKILL");
			}, termGraceMs);
			settleTimer = setTimeout(() => settle(null), termGraceMs + settleGraceMs);
		};
		const onAbort = () => terminate("cancelled");
		const watchAbort = (signal?: AbortSignal) => {
			if (!signal) return;
			if (signal.aborted) onAbort();
			else signal.addEventListener("abort", onAbort, { once: true });
		};
		watchAbort(opts.signal);
		watchAbort(attemptSignal);
  watchAbort(discoveryAttempt?.signal);
  watchAbort(damageLease?.identity.signal);
		// External classified stop (drift watchdog): same first-classification-wins
		// cascade as every other termination path; harmless after settle.

		if (turnDeadlineMs != null) {
			deadlineTimer = setTimeout(() => terminate("turn_timeout"), turnDeadlineMs);
		}
		// Only a real threshold arms the rule; a caller without one (a test double) gets none.
		const silence = opts.silence && Number.isFinite(opts.silence.ms) && opts.silence.ms > 0 ? opts.silence : null;
		if (silence) {
			const arm = (ms: number) => { if (silenceTimer) clearTimeout(silenceTimer); silenceTimer = setTimeout(check, Math.max(0, ms)); };
			const check = () => {
				silenceTimer = undefined;
				if (settled || termination) return;
				const now = Date.now();
				// A human deciding for this child is not silence; the clock restarts when they answer.
				let held = false;
				try { held = silence.held?.() === true; } catch { held = false; }
				// While held, look again often; the end of a hold restarts the clock, as an answered approval does.
				if (held || humanWaitOpen(silence.keys)) { wasHeld = true; lastActivity = now; arm(Math.min(silence.ms, 1_000)); return; }
				if (wasHeld) { wasHeld = false; lastActivity = now; arm(silence.ms); return; }
				const quietMs = now - lastActivity;
				if (quietMs < silence.ms) { arm(silence.ms - quietMs); return; }
				terminate("silence_timeout");
				const stopped = termination as Termination | undefined;
				if (stopped?.reason === "silence_timeout") stopped.silence = { quietMs, thresholdMs: silence.ms };
			};
			lastActivity = Date.now();
			stopWatchingActivity = watchActivity(silence.keys, () => { lastActivity = Date.now(); });
			arm(silence.ms);
		}

		const toolStarts = new Map<string, number>();
		const toolId = (event: any) => {
   const id = event.toolCallId ?? event.tool_call_id ?? event.id;
   return typeof id === "string" && id.trim() ? id : "";
  };
		const toolResultText = (result: any): string => {
			const content = result?.content ?? result;
			if (typeof content === "string") return content;
			if (!Array.isArray(content)) {
				try { return content == null ? "" : JSON.stringify(content); } catch { return String(content ?? ""); }
			}
			return content.map((item: any) => {
				if (typeof item === "string") return item;
				if (item?.type === "text" && typeof item.text === "string") return item.text;
				try { return JSON.stringify(item); } catch { return String(item ?? ""); }
			}).filter(Boolean).join("\n");
		};
		const handleEvent = (event: any) => {

   // The last assistant message decides the run. Pi retries a transient provider error (overloaded, network
   // reset) and continues after a compaction abort inside the same process; a later clean final answer means
   // the earlier failed attempt was recovered, so it must not turn exit 0 into a failed dispatch.
   if(event.type==='message_end' && event.message?.role==='assistant' && event.message.stopReason==='stop' && !event.message.errorMessage) {assistantError=undefined;recoveryAbortEpisode=undefined;}
   if(event.type==='message_end' && event.message?.role==='assistant' && event.message.stopReason==='stop' && recoveryAbortEpisode!==undefined && contextOwner?.status.phase==='continued' && contextOwner.status.episode===recoveryAbortEpisode+1) {assistantError=undefined;recoveryAbortEpisode=undefined;}
			if (event.type === "message_update") {
				const delta = event.assistantMessageEvent;
				if (delta?.type === "text_delta") {
					if (delta.delta && pendingMessageSeparator) textChunks.push("\n");
					if (delta.delta) pendingMessageSeparator = false;
					textChunks.push(delta.delta || ""); cbs.onTextDelta?.(delta.delta || "");
				}
				else if (delta?.type === "thinking_delta") cbs.onThinkingDelta?.(delta.delta || "");
			} else if (event.type === "tool_execution_start") {
				toolCallsStarted++;
				let argStr = "";
				try { argStr = event.args != null ? JSON.stringify(event.args) : ""; } catch {}
				const id = toolId(event);
				const name = event.toolName || "tool";
    if (typeof event.toolName !== "string" || !event.toolName || (event.toolName === "bash" && typeof event.args?.command !== "string")) invalidateToolOrder();
				if (!id || seenToolIds.has(id)) invalidateToolOrder();
    if (id && !seenToolIds.has(id)) {
     seenToolIds.add(id);
     toolStarts.set(id, Date.now());
     toolNames.set(id, name);
    }
				const protocolArgs = event.args && typeof event.args === "object"
					? JSON.stringify(Object.fromEntries(["path", "file", "filePath"].filter(key => typeof event.args[key] === "string").map(key => [key, event.args[key]])))
					: "{}";
				toolEventRecorder.start(name, protocolArgs, id || undefined);
                if (opts.runtimeTestObserver && (toolStarts.size > 1 || !id)) {
                 for (const checkId of runtimeTestStarts.keys()) overlappedChecks.add(checkId);
                 if (id) overlappedChecks.add(id);
                }
				if(opts.specialistResultTool){specialistResult=undefined;resultStarts.clear();} // Further or overlapping tool work invalidates the handoff.
                if(opts.specialistResultTool && event.toolName==="submit_result" && id && toolStarts.size===1)resultStarts.set(id,event.args);
                if (opts.runtimeTestObserver && event.toolName === "bash" && typeof event.args?.command === "string" && toolId(event)) runtimeTestStarts.set(toolId(event), event.args.command);
                cbs.onToolStart?.(name, argStr, id || undefined);
				if (timeoutMs != null && id && watchedTools.has(name) && !calls.has(id)) {
					const startedAt = Date.now();
					const call: ToolTimeout = { toolCallId: id, toolName: name, args: argStr, startedAt, deadlineAt: startedAt + timeoutMs };
					calls.set(id, { ...call, timer: setTimeout(() => terminate("tool_timeout", call), timeoutMs) });
				}
			} else if (event.type === "tool_execution_end") {
				const id = toolId(event);
				if (id) {
					const call = calls.get(id);
					if (call) { clearTimeout(call.timer); calls.delete(id); }
				}
				const rawIsError = event.isError ?? event.is_error ?? event.result?.isError ?? event.result?.is_error;
				toolEventRecorder.end(id || undefined, typeof rawIsError === "boolean" ? rawIsError : undefined);
				if (!id || !toolStarts.has(id) || toolNames.get(id) !== event.toolName) invalidateToolOrder();
    const startedCommand = id ? runtimeTestStarts.get(id) : undefined;
                if (id) runtimeTestStarts.delete(id);
                const submitted=resultFromToolEvent(opts.specialistResultTool,resultStarts.get(id),event.toolName,event.result,rawIsError);
                if(submitted)specialistResult=submitted;
                resultStarts.delete(id);
                const check = runtimeTestObservationFromResult(opts.runtimeTestObserver, startedCommand, event.toolName, event.result);
                if (check) runtimeTests.push({ ...check, startedAt: toolStarts.get(id), finishedAt: Date.now(), ...(malformedToolOrder || overlappedChecks.has(id) ? { exclusive: false } : {}) });
				const startedAt = id ? toolStarts.get(id) : undefined;
				if (id) { toolStarts.delete(id); toolNames.delete(id); }
				cbs.onToolEnd?.(
					event.toolName || "tool",
					id || undefined,
					typeof rawIsError === "boolean" ? rawIsError : undefined,
					toolResultText(event.result),
					startedAt == null ? undefined : Math.max(0, Date.now() - startedAt),
				);
			} else if (event.type === "message_end" && event.message?.role === "custom" && event.message.customType === "agent-fleet-context-continuation") {
				// The run continues after a compaction: what came before (its checkpoint notes included) is
				// working text, and the result is what the continued run writes. The transcript keeps it all.
				textChunks.length = 0; pendingMessageSeparator = false;
			} else if (event.type === "message_end") {
				// Defer the seam until more text arrives; preserve the final message bytes.
				if (event.message?.role === "assistant") pendingMessageSeparator = textChunks.length > 0 && !textChunks.join("").endsWith("\n");
				if (event.message?.role === "assistant"
					&& (event.message.stopReason === "error" || event.message.stopReason === "aborted")) {
     recoveryAbortEpisode=(event.message.stopReason==='aborted' || event.message.errorMessage==='This operation was aborted') && contextOwner?.status.phase==='pending' ? contextOwner.status.episode : undefined;
					assistantError = String(event.message.errorMessage
						|| (event.message.stopReason === "aborted" ? "assistant model request aborted" : "assistant model run failed"));
				}
				if (event.message?.usage) cbs.onUsage?.(event.message.usage, "message_end");
			} else if (event.type === "agent_end") {
				const last = [...(event.messages || [])].reverse().find((m: any) => m.role === "assistant");
				if (last?.usage) cbs.onUsage?.(last.usage, "agent_end");
			}
		};

		// An unparseable stdout line may have carried a tool event: the capture is no longer trustworthy (fail closed).
		// Valid events are handled exactly as before; a handler exception still does not abort the stream.
		let targetLost = false;
		const ingestLine = (line: string, firstInBatch: boolean) => {
			if (roleChannel) { roleChannel.ingest(line); return; }
			if (targetLost) return;
			let event: any;
			try { event = JSON.parse(line); } catch { invalidateToolOrder(); return; }
			// Only streamed display deltas may share the batch's validated binding.
			if (firstInBatch || event?.type !== "message_update") {
				try { checkTarget(); } catch { targetLost = true; terminate("cancelled"); return; }
			}
			try { handleEvent(event); } catch {}
		};
		// The approval broker shares this event loop. Token bursts must yield to its
		// socket, even when an entire response arrives in one stdout chunk.
		const stdout = proc.stdout!;
		stdout.setEncoding("utf-8");
		const drainStdout = async () => {
			let sliceEnd = 0;
			try {
				for await (const chunk of stdout) {
					// Any line the child writes is observed activity (watchdog-silence-pi.integration.test.ts).
					lastActivity = Date.now();
					try { cbs.onActivity?.(); } catch { /* a listener never breaks the stream */ }
					buffer += chunk;
					const lines = buffer.split("\n");
					buffer = lines.pop() || "";
					let checkBatch = true;
					for (const line of lines) {
						if (!line.trim()) continue;
						const nextSlice = performance.now() >= sliceEnd;
						if (nextSlice) await yieldToIO();
						if (settled) return;
						ingestLine(line, checkBatch || nextSlice);
						checkBatch = false;
						if (nextSlice) sliceEnd = performance.now() + 12;
					}
				}
				if (!settled && buffer.trim()) ingestLine(buffer, true);
			} finally {
				if (roleChannel && roleChannel.sessionShutdowns !== 1 && !termination && !settled) terminate('drift_stop');
			}
		};
		const drained = drainStdout().catch(() => { invalidateToolOrder(); });
		proc.stderr!.setEncoding("utf-8");
		proc.stderr!.on("data", (chunk: string) => stderrChunks.push(chunk));
  proc.once('exit', (code, signal) => {
   discoveryAttempt?.signal.removeEventListener('abort', onAbort); damageLease?.identity.signal.removeEventListener('abort', onAbort);
   // Only the clean exit of a child already asked to shut down may drain its buffered ACK.
   if (roleChannel && !roleChannel.canDrainOnExit(code, signal)) terminate('drift_stop');
   revokeDamage(); discoveryAttempt?.revoke();
  });
		proc.on("close", (code) => {
			closeSeen = true;
			void drained.then(() => settle(code));
		});
		proc.on("error", (err) => settle(1, err.message));
  try {
	  if (roleChannel) opts.durableRoleTool!.attach(roleChannel);
	  cbs.onProcess?.(proc);
	  cbs.onControl?.({ terminate: (reason = 'drift_stop') => { if (!settled) terminate(reason); } });
  } catch { terminate('cancelled'); }
	});
 } finally { endAttempt(); }
}

const PROVIDER_FAILURE_RE = /\b(provider unavailable|service unavailable|overloaded|rate limit|too many requests|out of memory|oom|memory limit|resource exhausted|econn(?:reset|refused)|connection (?:reset|refused)|fetch failed|network error|gateway timeout|http\s*5\d\d|\b429\b)\b/i;

function modelFallbackReason(result: SpawnPiAgentResult, midRun = false): string | null {
	// A terminated run (watchdog, deadline, cancellation) is a verdict on the
	// work, not a provider outage — never retry it. A spawn failure never
	// reached a provider at all.
	if (result.spawnError || result.termination) return null;
	const workStarted = result.toolCallsStarted > 0 || Boolean(result.output.trim());
	if (!midRun && workStarted) return null;
	const reason = result.assistantError
		? result.assistantError.slice(-500)
		: result.exitCode !== 0
			? (result.stderr.trim().slice(-500) || `pi exited with code ${result.exitCode ?? "unknown"}`)
			: null;
	if (!reason) return null;
	// Once work began, only a recognizable provider/transport failure is safe to
	// route to another model. Deterministic session/configuration/harness errors
	// must remain visible instead of being masked by an expensive second run.
	if (midRun && workStarted && !PROVIDER_FAILURE_RE.test(reason)) return null;
	return reason;
}

export interface ModelFallbackOptions {
	/**
	 * Retry even when the failed attempt had already started tools or emitted
	 * text. Only pass this for a run that holds NO write-capable tools: the
	 * retry re-executes whatever the first attempt did, which is harmless for a
	 * reader and duplicates edits for a writer. Use `isReadOnlyToolList` on the
	 * effective tool list rather than assuming.
	 */
	midRun?: boolean;
}

/**
 * Run an overridden model and retry once on the original persona model when the
 * first attempt failed for a provider-level reason. By default that means
 * "failed before producing text or starting a tool"; `midRun` extends it to
 * read-only runs, where a provider dying halfway through would otherwise throw
 * the whole run away — and those are exactly the children that exist to protect
 * their parent's context. The session file is restored before the retry so the
 * failed turn never enters the resumable conversation.
 */
export async function spawnPiAgentWithModelFallback(
	opts: SpawnPiAgentOptions,
	fallbackModel?: string,
	cbs: SpawnPiAgentCallbacks = {},
	fallbackOptions: ModelFallbackOptions = {},
): Promise<SpawnPiAgentResult> {
	try { fallbackModel=profileFallback(fallbackModel,readActiveProfile()??readActiveProfile(opts.env)); }
	catch(error) { return {output:'',stderr:String(error),exitCode:1,spawnError:String(error),modelUsed:opts.model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}}; }
	if (!fallbackModel || fallbackModel === opts.model) return spawnPiAgent(opts, cbs);

	const sessionExisted = existsSync(opts.sessionFile);
	let sessionSnapshot: Buffer | undefined;
	if (sessionExisted) {
		try { sessionSnapshot = readFileSync(opts.sessionFile); } catch {}
	}

	const primary = await spawnPiAgent(opts, cbs);
	const reason = modelFallbackReason(primary, fallbackOptions.midRun === true);
	// If an existing resumable session could not be snapshotted, fail closed:
	// retrying would preserve the failed turn and could duplicate the prompt.
	if (!reason || (sessionExisted && !sessionSnapshot)) return primary;

	try {
		if (sessionExisted && sessionSnapshot) writeFileSync(opts.sessionFile, sessionSnapshot);
		else unlinkSync(opts.sessionFile);
	} catch (error: any) {
		if (error?.code !== "ENOENT") return primary;
	}

	const notice: ModelFallbackNotice = { from: opts.model, to: fallbackModel, reason };
	cbs.onModelFallback?.(notice);
	const fallback = await spawnPiAgent({ ...opts, model: fallbackModel }, cbs);
	return { ...fallback, modelFallback: notice };
}
