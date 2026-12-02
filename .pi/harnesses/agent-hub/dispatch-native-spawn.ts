import { BOUND_ASSERTION_IDS_ENV, validateBoundAssertionIds } from "./return-contract.js";
import { join, relative } from "node:path";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { PRIVATE_CONFIG_ENV } from './private-config-current-state.ts';
import { RUNTIME_TEST_SCOPE_ENV } from "./runtime-test-check.ts";
import { TRACE_OWNER_ENV } from "../lib/execution-trace.ts";
import { mkdirSync, watch } from "node:fs";
import { ingestObserverManifests } from "./proactive-runtime.ts";
import { contextPct, overWindowDiagnostic } from "./context-window.js";
import { createShadowCoordinator } from "./drift-judge.ts";
import { createDriftRuntime, type DriftRuntime } from "./drift-runtime.ts";
import { appendSystem1TimelineCard } from "./timeline.ts";
import { createDriftMonitor, hubOwnedScopeGlobs, resolveWatchdogActive } from "./drift-watchdog.js";
import { forceQuarantineSession, isCorruptSessionExit } from "./session-health.js";
import type { NativeSpawnOutcome, PiRunControl, PreparedNativeRun, SpawnPiAgentCallbacks, SpawnPiAgentOptions } from "./dispatch-native-types.ts";
import { bumpMessageCount } from "./ui/activity-dots.ts";
import { isResearcherRole } from "./config/roles.ts";
import { durablePilotGuard } from "./safety-routing.ts";
import { currentDurableLocalRole, type DurableLocalRoleCall } from "./durable-local-role-context.ts";
import { currentRecoveryAttempt } from "./no-progress.ts";
import { runResearcherReadAttempt } from "./durable-role-attempt.ts";
import { RESEARCH_SDK_CATALOG } from "./durable-role-protocol.ts";
import type { SpawnPiAgentResult } from "./spawn.ts";

/** Exact inspection-reviewer admission. Never drops a prepared extension or
 * treats a partial catalog as the supervised worker. The worker preserves one
 * Damage Control guard only; Fleet specialist-result reads files itself. */
export function selectDurableInspectionReviewer(input: {
	role: string;
	inspection: boolean;
	linked: boolean;
	queued: boolean;
	tools: readonly string[];
	extensions: readonly string[];
	boundedOutput: boolean;
	filesystem: boolean;
	delegated: boolean;
}): 'durable' | { fence: string } {
	if (input.queued) return { fence: 'durable_reviewer_queue_unsupported: deferred after queue is fail-closed pending parity. Nothing started.' };
	if (input.linked) return { fence: 'durable_reviewer_linked_root_unsupported: a linked checkout is fail-closed pending parity. Nothing started.' };
	if (input.role !== 'reviewer' || !input.inspection) return { fence: 'durable_reviewer_mode_unsupported: only an exact read-only inspection reviewer is a candidate; editor and other modes stay fail-closed pending parity. Nothing started.' };
	if (input.boundedOutput || input.filesystem || input.delegated) return { fence: 'durable_reviewer_preparation_unsupported: bounded-output, filesystem or delegate is not part of the supervised worker. Nothing started.' };
	const expected = ['read', 'grep', 'find', 'ls', 'submit_result'];
	if (input.tools.length !== expected.length || expected.some((name, index) => input.tools[index] !== name)) {
		return { fence: 'durable_reviewer_preparation_unsupported: prepared tools are not the inspection read,grep,find,ls,submit_result set. Nothing started.' };
	}
	let guard: string;
	try { guard = durablePilotGuard(); }
	catch { return { fence: 'durable_reviewer_preparation_unsupported: bundled Damage Control guard is unavailable. Nothing started.' }; }
	const same = (left: string, right: string) => { try { return realpathSync.native(left) === realpathSync.native(right); } catch { return false; } };
	const stage = fileURLToPath(new URL('./task-triage-stage-guard.ts', import.meta.url));
	const result = fileURLToPath(new URL('./specialist-result.ts', import.meta.url));
	const exact = input.extensions.length === 3 && same(input.extensions[0], guard) && same(input.extensions[1], stage) && same(input.extensions[2], result);
	if (!exact) return { fence: 'durable_reviewer_preparation_unsupported: prepared extensions are not the exact guard, stage guard and specialist-result set. Nothing started.' };
	return 'durable';
}


import {remoteReview,type ReviewContext} from "./worktree-review.ts";

function startDriftRuntime(run: PreparedNativeRun): DriftRuntime {
	const { deps, state, ctx, watchdogParam, key, scopeGlobs, task, agentKey } = run;
	const linkedReview = !!(ctx as ReviewContext)[remoteReview];
	const armed = !linkedReview && resolveWatchdogActive(
		watchdogParam,
		deps.getWatchdogAgentOverride(key),
		deps.getWatchdogSetting(),
		deps.getWorkMode(),
	);
	const sessionDir = deps.getSessionDir();
	const hubOwnedGlobs = hubOwnedScopeGlobs(sessionDir, relative(ctx.cwd || process.cwd(), sessionDir));
	const monitorConfig = { cwd: ctx.cwd || process.cwd(), scopeGlobs, allowGlobs: hubOwnedGlobs };
	const coordinator = createShadowCoordinator({
		session: () => linkedReview ? null : deps.getWatchdogSystem1?.() ?? null,
		trace: () => deps.getWatchdogActivity?.() ?? null,
		task,
		scopeGlobs,
		hubOwnedGlobs,
		root: ctx.cwd || process.cwd(),
		armed,
		onCard: (text) => {
			try { appendSystem1TimelineCard(state, text); deps.updateWidget(); } catch { /* card delivery is not judgment */ }
		},
	});
	return createDriftRuntime({
		dispatchId: run.dispatchId,
		agentKey,
		agentLabel: deps.displayName(state.def.name),
		task,
		scopeGlobs,
		hubOwnedGlobs,
		armed,
		ctx,
		runDriftJudge: (input) => deps.runDriftJudge(input, ctx),
		monitor: armed ? (deps.createDriftMonitor?.(monitorConfig) ?? createDriftMonitor(monitorConfig)) : null,
		launchShadow: (input) => coordinator.launch(input),
		onOutcome: (outcome) => coordinator.noteOutcome(outcome),
		onDispose: () => coordinator.dispose(),
	});
}

function createSpawnCallbacks(run: PreparedNativeRun, drift: DriftRuntime, usageTotals: { billed: number; out: number }): SpawnPiAgentCallbacks {
	const { deps, state, ctx, monitorStart, agentWindow, model, wantThinking } = run;
	let fullText = "";
	let overWindowWarned = false;
	const live = (fn: () => void) => { if (drift.acceptsCallbacks()) fn(); };
	return {
		onProcess: proc => {
			state.proc = proc;
			void monitorStart?.then(task => deps.registerMonitorProcess(task, proc));
		},
		onModelFallback: ({ from, to, reason }) => {
			state.lastWork = `model fallback: ${deps.shortModel(from)} → ${deps.shortModel(to)}`;
			ctx.ui.notify(`${deps.displayName(state.def.name)}: overridden model ${from} failed before work began; retrying with persona model ${to} (${reason})`, "warning");
			deps.updateWidget();
		},
		...(drift.monitor ? { onControl: (control: PiRunControl) => { drift.bindControl(control); } } : {}),
		onTextDelta: delta => live(() => {
			void monitorStart?.then(task => deps.appendMonitorOutput(task, delta));
			fullText += delta;
			state.lastWork = fullText.split("\n").filter(line => line.trim()).pop() || "";
			bumpMessageCount(state, "text");
			deps.appendTimelineText(state, "text", delta);
			deps.updateWidget();
			state.zoomRender?.();
		}),
		onThinkingDelta: delta => live(() => {
			if (!wantThinking) return;
			deps.appendTimelineText(state, "thinking", delta);
			state.zoomRender?.();
		}),
		onToolStart: (toolName, argStr, callId) => live(() => {
			run.trace?.toolStart(toolName, argStr, callId);
			state.toolCount++;
			deps.appendTimelineEvent(state, {
				kind: "tool-start",
				title: `Tool: ${toolName}`,
				content: argStr,
				timestamp: Date.now(),
				...(callId ? { callId } : {}),
			});
			deps.updateWidget();
			state.zoomRender?.();
			const violation = drift.monitor?.onToolStart(toolName, argStr, callId);
			if (violation) drift.escalate(violation);
		}),
		onToolEnd: (toolName, callId, isError, resultText, durationMs) => live(() => {
			run.trace?.toolEnd(toolName, callId, isError, resultText, durationMs);
			deps.appendTimelineEvent(state, {
				kind: "tool-result",
				title: `Result: ${toolName}`,
				content: resultText ?? "",
				timestamp: Date.now(),
				...(callId ? { callId } : {}),
				status: isError ? "error" : "success",
				...(durationMs == null ? {} : { durationMs }),
			});
			state.zoomRender?.();
			const violation = drift.monitor?.onToolEnd(toolName, isError, callId);
			if (violation) drift.escalate(violation);
		}),
		onUsage: (usage, source) => {
			if (source === "message_end" || (usageTotals.billed === 0 && usageTotals.out === 0)) {
				usageTotals.billed += (usage.input || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
				usageTotals.out += usage.output || 0;
			}
			if (agentWindow.window > 0) {
				state.contextTokens = (usage.input || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
				state.contextPct = contextPct(usage, agentWindow.window);
				if (state.contextPct >= 100 && !overWindowWarned) {
					overWindowWarned = true;
					ctx.ui.notify(overWindowDiagnostic({
						agent: deps.displayName(state.def.name),
						model,
						pct: state.contextPct,
						window: agentWindow.window,
						source: agentWindow.source,
					}), "warning");
				}
				deps.updateWidget();
			}
		},
	};
}

const ROLE_THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Runs the catalog admitted at preparation under the original Fleet attempt. */
async function launchDurableRole(run: PreparedNativeRun, owner: DurableLocalRoleCall): Promise<NativeSpawnOutcome['res']> {
	const fence = (reason: string): SpawnPiAgentResult => ({ output: '', stderr: reason, exitCode: 1, spawnError: reason, modelUsed: run.model, toolCallsStarted: 0, lifecycle: { launched: false, closeSeen: false } });
	const editor = run.durableEditor === true && run.personaKey === 'editor' && run.access?.writable === true;
	if (!editor && run.durableInspection !== true) return fence('durable_reviewer_preparation_unsupported: this run was not admitted as the exact inspection reviewer. Nothing started.');
	const recovery = currentRecoveryAttempt();
	if (!recovery || recovery.taskId !== owner.taskId || recovery.toolCallId !== owner.toolCallId || !recovery.bindDispatch(run.dispatchId)) {
		return fence('durable_reviewer_binding_unavailable: physical dispatch id was not bound to the reserved operation before launch. Nothing started.');
	}
	if (!run.writeIsolationPolicy?.applied || !run.writeIsolation) return fence('durable_reviewer_preparation_unsupported: native write isolation was not applied for the supervised inspection reviewer. Nothing started.');
	if (!run.damageRegistration) return fence('durable_reviewer_preparation_unsupported: damage registration is missing for the supervised inspection reviewer. Nothing started.');
	const [provider, modelId, extra] = run.model.split('/');
	if (!provider || !modelId || extra !== undefined) return fence('durable_reviewer_preparation_unsupported: model is not provider/id. Nothing started.');
	const thinkingLevel = ROLE_THINKING.find(level => level === run.thinkingLevel);
	if (!thinkingLevel) return fence('durable_reviewer_preparation_unsupported: prepared thinking level is not a supervised worker level. Nothing started.');
	if (!run.nativeAdmitted() || !owner.admit()) return fence('durable_reviewer_binding_unavailable: live owner changed before launch. Nothing started.');
	// The SDK tool-only reviewer uses an in-memory session and submits its
	// result over the supervised channel. It needs no writable Fleet evidence,
	// artifact or Pi state directory. Keep its only writable grant disposable.
	let scratch: string;
	try { scratch = mkdtempSync(join(realpathSync(tmpdir()), 'fleet-durable-inspection-')); }
	catch { return fence('durable_reviewer_scratch_unavailable: nothing started'); }
	const attempt = await runResearcherReadAttempt({
		agentDirectory: owner.agentDirectory, cwd: run.admittedCwd, project: owner.project, hubSession: owner.hubSession,
		taskId: owner.taskId, inputRevision: owner.inputRevision, dispatchId: run.dispatchId,
		operationId: recovery.operationId, attemptId: recovery.attemptId,
		practices: run.resumeContract.practices?.length ? run.resumeContract.practices : ['review'],
		model: { provider, modelId }, scope: run.scopeGlobs, prompt: run.runPrompt,
		resultContract: 'fleet-structured-result', role: editor ? 'editor' : 'reviewer', catalog: editor ? ['read','write'] : [...RESEARCH_SDK_CATALOG],
		signal: owner.signal, instructions: editor ? run.replacementSystemPrompt + '\nUse read and write on the assigned exact files. Read back each written file, list it in changed_files and evidence, then call submit_result last.' : run.replacementSystemPrompt, extensions: run.extensions,
		thinkingLevel, runBudgetMs: run.turnBudget.agentTurnMs, readAccess: editor ? 'exact-scope' : 'guard-pinned-file', modelTextCompletion: editor,
		boundAssertionIds: run.resumeContract.boundAssertionIds,
		pilotNativeIsolation: { enabled: true, tempPaths: [scratch], ...(editor ? {allowlist: [...run.scopeGlobs]} : {}) },
		onToolProcess: process => { run.state.proc = process; },
	}, {
		signal: owner.signal,
		admit: () => { try { return run.nativeAdmitted() && owner.admit(); } catch { return false; } },
		damageRegistration: { tools: run.damageRegistration.tools, validate: () => run.nativeAdmitted(), open: physical => run.damageRegistration!.open(physical) },
		stateLocations: () => owner.stateLocations(),
	}).finally(() => { rmSync(scratch, { recursive: true, force: true }); });
	const used = attempt.session?.toolPids.length ?? 0;
	if (attempt.status === 'budget_stop') return { output: '', stderr: '', exitCode: 124, modelUsed: run.model, toolCallsStarted: used, termination: { reason: 'turn_timeout', confirmed: true, escalated: false }, lifecycle: { launched: true, closeSeen: true } };
	if (attempt.status === 'cancelled') return { output: '', stderr: '', exitCode: 130, modelUsed: run.model, toolCallsStarted: used, termination: { reason: 'cancelled', confirmed: true, escalated: false }, lifecycle: { launched: Boolean(attempt.childPid), closeSeen: true } };
	if (attempt.status === 'answered' && attempt.specialistResult && typeof attempt.text === 'string') {
		return { output: attempt.text, stderr: '', exitCode: 0, modelUsed: run.model, toolCallsStarted: used, specialistResult: attempt.specialistResult, specialistResultTool: true, lifecycle: { launched: true, closeSeen: true } };
	}
	const failure = fence(attempt.reason ?? attempt.status);
	if (attempt.executionClaimed || attempt.status === 'effect_unknown') {
		return { ...failure, toolCallsStarted: used, lifecycle: attempt.childPid ? { launched: true, closeSeen: false } : undefined };
	}
	return failure;
}

export async function runPreparedNative(run: PreparedNativeRun): Promise<NativeSpawnOutcome> {
	const { deps, state, ctx, model, effectiveTools, thinkingLevel, replacementSystemPrompt, agentSessionFile, runPrompt, extensions, delegateEnv, turnBudget, personaKey, originalModelFallback } = run;
	// Parent-owned exact IDs. An absent contract or absent IDs is the legacy caller (child keeps A-number
	// extraction; no env key). A provided malformed contract is refused here, before any drift/observer side effect.
	const boundAssertionIds = validateBoundAssertionIds(run.resumeContract?.boundAssertionIds);
	const drift = startDriftRuntime(run);
	const proactive = deps.getProactiveRuntime?.();
	const assignment = run.proactiveAssignment;
	let observerWatch: ReturnType<typeof watch> | undefined;
	let acceptedManifest = false;
	let observerUnavailable = false;
	if (proactive && assignment) {
		proactive.abort(assignment.owner); // a replacement attempt fences its predecessor, not other owners
		try {
			mkdirSync(assignment.directory, { recursive: true, mode: 0o700 });
			const ingest = () => {
				if (state.killedByOperator || state.restarting) { proactive.abort(assignment.owner, assignment.attempt); observerWatch?.close(); observerWatch = undefined; return; }
				try { if (ingestObserverManifests(assignment, proactive.submit) > 0) acceptedManifest = true; }
				catch { observerUnavailable = true; }
			};
			observerWatch = watch(assignment.directory, ingest);
		} catch { observerUnavailable = true; }
	}
	state.driftFence = drift.fence;
	const spawnOptions: SpawnPiAgentOptions = {
  damageRegistration:run.damageRegistration?{
   tools:run.damageRegistration.tools,
   validate:()=>run.nativeAdmitted(),
   open:physical=>run.damageRegistration!.open(physical),
  }:undefined,
  discoveryRegistration:run.discoveryContext?.registration?{...run.discoveryContext.registration,admit:run.discoveryAdmitted}:undefined,
        assignedEvidenceFile: run.assignedEvidenceFile,
        specialistResultTool: extensions.some(path => path.endsWith("/specialist-result.ts")),
        runtimeTestObserver: extensions.some(path => path.endsWith("/runtime-test-check.ts")),
		model,
		activeProfileSnapshot: run.activeProfileSnapshot,
		writeIsolation: run.writeIsolation,
		tools: effectiveTools,
		thinking: thinkingLevel,
		systemPrompt: replacementSystemPrompt,
		noSkills: true,
		noContextFiles: true,
		sessionFile: agentSessionFile,
		resume: run.resumeAllowed,
		prompt: runPrompt,
		cwd: run.admittedCwd,
		extensions,
		env: { ...deps.guardrailEnv(run.agentKey), ...(delegateEnv || {}), [TRACE_OWNER_ENV]: run.dispatchId,
   ...(boundAssertionIds === undefined ? {} : { [BOUND_ASSERTION_IDS_ENV]: JSON.stringify(boundAssertionIds) }),
   [PRIVATE_CONFIG_ENV]: run.resumeContract?.privateConfig ? JSON.stringify(run.resumeContract.privateConfig) : '',
    // A root repository keeps the declared scope (its revision is the whole repository
    // either way); nested repositories use the task basis the Hub records (D8).
    [RUNTIME_TEST_SCOPE_ENV]: JSON.stringify(run.revisionScopes?.length ? run.revisionScopes : run.scopeGlobs) },
		attemptLifecycle: {
   ...drift.attemptLifecycle,
   beforePhysicalSpawn: info=>{
    const attempt=drift.attemptLifecycle.beforePhysicalSpawn(info);
    if(!run.nativeAdmitted())throw Error('native_physical_admission_changed');
    return attempt;
   },
  },
		...(delegateEnv?.AGENT_FLEET_BOUNDED_OUTPUT_DIR ? { boundedOutputDir: delegateEnv.AGENT_FLEET_BOUNDED_OUTPUT_DIR } : {}),
		detached: true,
		...(isResearcherRole(personaKey) ? { toolWatchdog: { timeoutMs: deps.getReconSearchTimeoutMs() } } : {}),
		turnDeadlineMs: turnBudget.agentTurnMs,
	};
	const usageTotals = { billed: 0, out: 0 };
	const callbacks = createSpawnCallbacks(run, drift, usageTotals);
	deps.notifyProviderQueue(model, deps.displayName(state.def.name), ctx);
	let sessionReset = run.sessionReset;
	try {
	const res = await deps.providerSemaphore.run(model, async () => {
  if(!run.nativeAdmitted())return {output:'Native admission changed while queued; no child started.',stderr:'',exitCode:143,modelUsed:model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}};
		const durableOwner = currentDurableLocalRole();
		if (durableOwner) return launchDurableRole(run, durableOwner);
		let result = await deps.spawnPiAgentWithModelFallback(spawnOptions, originalModelFallback, callbacks);
		if (!result.spawnError && isCorruptSessionExit({ code: result.exitCode, output: result.output, stderr: result.stderr })) {
			const quarantine = forceQuarantineSession(agentSessionFile, deps.getSessionHealthIo());
			state.sessionFile = null;
			state.runsSinceFresh = 0;
			state.contextPct = 0;
			state.contextTokens = 0;
			sessionReset = {
				reason: quarantine.ok ? "pi rejected the session file" : quarantine.error!,
				quarantined: quarantine.quarantined,
				retried: quarantine.ok,
			};
			if (quarantine.ok && !run.nativeAdmitted()) {
    sessionReset.retried=false;
    return {output:'Native admission changed before clean retry; no child started.',stderr:'',exitCode:143,modelUsed:model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}};
   }
			if (quarantine.ok) {
				ctx.ui.notify(`${deps.displayName(state.def.name)}: pi rejected the session file — quarantined, retrying once from a clean session`, "warning");
				result = await deps.spawnPiAgentWithModelFallback({ ...spawnOptions, resume: false }, originalModelFallback, callbacks);
			} else {
				ctx.ui.notify(`${deps.displayName(state.def.name)}: pi rejected the session file, but it could not be quarantined — clean retry refused (${quarantine.error})`, "error");
			}
		}
		return result;
	});
	if (proactive && assignment) {
		if (state.killedByOperator || state.restarting) proactive.abort(assignment.owner, assignment.attempt);
		else {
			try { if (ingestObserverManifests(assignment, proactive.submit) > 0) acceptedManifest = true; }
			catch { observerUnavailable = true; }
			if (!acceptedManifest || observerUnavailable) proactive.recordGap(assignment.owner, assignment.attempt, `${assignment.session}:${assignment.owner}:${assignment.attempt}:observer`, "not_instrumented");
		}
	}
	const reconciled = drift.outcomeFor(res);
	return {
		res,
		runBilled: usageTotals.billed,
		runOut: usageTotals.out,
		sessionRecycled: run.sessionRecycled,
		sessionReset,
		driftStop: reconciled.driftStop,
		driftAdvisories: reconciled.driftAdvisories,
	};
	} finally {
		observerWatch?.close();
		if (proactive && assignment && (state.killedByOperator || state.restarting)) proactive.abort(assignment.owner, assignment.attempt);
		drift.dispose();
		if (state.driftFence === drift.fence) state.driftFence = undefined;
	}
}
