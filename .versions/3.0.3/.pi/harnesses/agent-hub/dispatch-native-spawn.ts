import { recordResult } from "./background-status.ts";
import { BOUND_ASSERTION_IDS_ENV, validateBoundAssertionIds } from "./return-contract.js";
import { join, relative } from "node:path";
import { PRIVATE_CONFIG_ENV } from './private-config-current-state.ts';
import { RUNTIME_TEST_SCOPE_ENV, RUNTIME_TEST_BASIS_ENV } from "./runtime-test-check.ts";
import { TRACE_OWNER_ENV } from "../lib/execution-trace.ts";
import { mkdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { watchHolds } from "./silence-clock.ts";
import { ingestObserverManifests } from "./proactive-runtime.ts";
import { contextPct, overWindowDiagnostic, resolveContextWindow } from "./context-window.js";
import { createShadowCoordinator } from "./drift-judge.ts";
import { createDriftRuntime, type DriftRuntime } from "./drift-runtime.ts";
import { appendSystem1TimelineCard } from "./timeline.ts";
import { createDriftMonitor, hubOwnedScopeGlobs, resolveWatchdogActive } from "./drift-watchdog.js";
import { forceQuarantineSession, isCorruptSessionExit } from "./session-health.js";
import type { NativeSpawnOutcome, PiRunControl, PreparedNativeRun, SpawnPiAgentCallbacks, SpawnPiAgentOptions } from "./dispatch-native-types.ts";
import { bumpMessageCount } from "./ui/activity-dots.ts";
import { isResearcherRole } from "./config/roles.ts";
import { delegatesGone } from "./delegate-liveness.ts";
import { safePathWithin } from "./helpers.ts";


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
	const { deps, state, ctx, monitorStart, model, wantThinking } = run;
	let agentWindow = run.agentWindow;
	const progress = state.progress ??= {};
	progress.model = model;
	progress.thinking = run.thinkingLevel;
	let fullText = "";
	let overWindowWarned = false;
	const live = (fn: () => void) => { if (drift.acceptsCallbacks()) fn(); };
	return {
		onActivity: () => { progress.lastActivity = Date.now(); },
		onProcess: proc => {
			state.proc = proc;
			void monitorStart?.then(task => deps.registerMonitorProcess(task, proc));
		},
		onModelFallback: ({ from, to, reason }) => {
			progress.model = to;
			agentWindow = resolveContextWindow(to, { lookup: deps.modelWindowLookup(ctx), fallbackWindow: deps.getContextWindow() });
			state.contextTokens = state.contextPct = 0;
			overWindowWarned = false;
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
			recordResult(progress, toolName, isError, Date.now());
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
						model: progress.model ?? model,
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
	// The specialist's delegates run their own silence clocks in its process: mirror a human approval
	// wait for this specialist to them as a marker file in its delegation directory (delegate.ts).
	const holdMarker = typeof run.evidenceDir === "string" ? safePathWithin(run.evidenceDir, "delegations", "human-hold") : null;
	const mirrorHold = (open: boolean) => { (state.progress ??= {}).waitingApproval = open; if (!holdMarker) return; try { if (open) writeFileSync(holdMarker, ""); else rmSync(holdMarker, { force: true }); } catch { /* no delegation directory: no delegates */ } };
	const stopMirroringHolds = watchHolds([run.agentKey, run.dispatchId], mirrorHold);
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
    // An empty basis means the entire root repository, without ignored files.
    [RUNTIME_TEST_BASIS_ENV]: JSON.stringify(run.revisionScopes ?? []),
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
		// No turn deadline: the watchdog stops a specialist after its silence threshold without activity.
		silence: { ms: turnBudget.silenceMs, keys: [run.agentKey, run.dispatchId] },
	};
	const usageTotals = { billed: 0, out: 0 };
	const callbacks = createSpawnCallbacks(run, drift, usageTotals);
	deps.notifyProviderQueue(model, deps.displayName(state.def.name), ctx);
	let sessionReset = run.sessionReset;
	try {
	const res = await deps.providerSemaphore.run(model, async () => {
  if(!run.nativeAdmitted())return {output:'Native admission changed while queued; no child started.',stderr:'',exitCode:143,modelUsed:model,toolCallsStarted:0,lifecycle:{launched:false,closeSeen:false}};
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
	// The specialist's empty group does not cover its delegates: each runs in a group of its own.
	// A run without an evidence directory has no delegation directory and so no delegates.
	if (res.lifecycle?.groupGone === true && typeof run.evidenceDir === "string" && !delegatesGone(safePathWithin(run.evidenceDir, "delegations"))) res.lifecycle = { ...res.lifecycle, groupGone: false };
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
		stopMirroringHolds();
		mirrorHold(false);
		observerWatch?.close();
		if (proactive && assignment && (state.killedByOperator || state.restarting)) proactive.abort(assignment.owner, assignment.attempt);
		drift.dispose();
		if (state.driftFence === drift.fence) state.driftFence = undefined;
	}
}
