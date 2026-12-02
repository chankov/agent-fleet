import {appendDiscoveryContext,type ResearchAdmission} from '../file-discovery/native-context.ts';
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { beginExecutionEvidence, finishExecutionEvidence } from "../execution-evidence.ts";
import { profileFallback, readActiveProfile } from '../policy/profile-runtime.ts';
import { resolveAssist } from '../assist-profile.ts';
import { BOUNDED_OUTPUT_DIR_ENV } from '../bounded-output.ts';
import { FILESYSTEM_SESSION_DIR_ENV } from '../filesystem-tool.ts';
import { boundOutput } from '../deterministic-fs.ts';
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { contextPct, resolveContextWindow } from "../context-window.js";
import { isReadOnlyToolList, safePathWithin } from "../helpers.ts";
import { researchTerminationOutcome, researchWatchdogSpawnOptions } from "../research-watchdog.ts";
import { runResearcherReadAttempt } from "../durable-role-attempt.ts";
import { RESEARCH_SDK_CATALOG } from "../durable-role-protocol.ts";
import { durablePilotGuard } from "../safety-routing.ts";
import { explicitProcessLifecycle, lifecycleAfterSpawnException } from "../recovery-contract.ts";
import type { InputArtifactPreview } from "../context/assertions-artifacts.ts";
import type { ResearchAgentDef, ResearchFinalizeOutcome, ResearchResult, ResearchRuntimeDeps, ResearchState } from "./runtime.ts";
import { bumpMessageCount } from "../ui/activity-dots.ts";

export interface ResearchSpawnPorts<TDef extends ResearchAgentDef> extends ResearchRuntimeDeps<TDef> {
	researchTools: string;
	sessionPath(id: number): string;
	finalize(state: ResearchState<TDef>, outcome: ResearchFinalizeOutcome): void;
}

export function selectDurableResearchLaunch(input: {
	durable: boolean;
	tools: readonly string[];
	extensions: readonly string[];
	boundedOutput: boolean;
	filesystem: boolean;
}): 'legacy' | 'durable' | { fence: string } {
	if (!input.durable) return 'legacy';
	if (input.boundedOutput || input.filesystem) return { fence: 'durable_research_preparation_unsupported: bounded-output or filesystem is not part of the supervised worker' };
	if (input.tools.length !== RESEARCH_SDK_CATALOG.length || RESEARCH_SDK_CATALOG.some((name, index) => input.tools[index] !== name)) {
		return { fence: 'durable_research_preparation_unsupported: prepared tools are not the supervised read,grep,find,ls catalog' };
	}
	try { durablePilotGuard(input.extensions); }
	catch { return { fence: 'durable_research_preparation_unsupported: safety extension is not the single bundled Damage Control guard' }; }
	return 'durable';
}

function completeOutput<TDef extends ResearchAgentDef>(state: ResearchState<TDef>, res: any): string {
	let output = String(res.output ?? "");
	if (res.modelFallback) {
		output = `(ℹ model fallback: ${res.modelFallback.from} failed before work began; retried once with original persona model ${res.modelFallback.to}.)\n\n${output}`;
	}
	if (res.exitCode !== 0) {
		const errText = [res.assistantError, res.stderr].filter(Boolean).join("\n\n").trim();
		const tail = errText.length > 1500 ? `...\n${errText.slice(-1500)}` : errText;
		const errBlock = tail ? `\n\n[stderr]\n${tail}` : "";
		output = output ? `${output}${errBlock}` : `Research helper r${state.id} exited with code ${res.exitCode} and produced no output.${errBlock}`;
	}
	return output;
}

export async function runResearchSpawn<TDef extends ResearchAgentDef>(
	deps: ResearchSpawnPorts<TDef>, state: ResearchState<TDef>, prompt: string, ctx: ExtensionContext,
	inputArtifacts: InputArtifactPreview[] = [], signal?: AbortSignal, admission?:ResearchAdmission,
): Promise<ResearchResult> {
	const startTime = Date.now();
 const launchIdentity = deps.launchIdentity?.(), sessionDir = deps.hubState.getSessionDir();
 const ownerId = state.dispatchId, sessionPath = state.sessionPath, cwd = ctx.cwd || process.cwd();
 const durableOwner = admission?.durableOwner, recoveryAttempt = admission?.recoveryAttempt;
 if (durableOwner) signal = signal ? AbortSignal.any([signal, durableOwner.signal]) : durableOwner.signal;
 const admittedTools = state.def.tools, toolsExplicit = state.def.toolsExplicit, toolCap = deps.researchTools;
 const readScope = Object.freeze([...(admission?.readScope ?? [])]);
 const admitted = () => {
  try {
   const currentScope = admission?.readScope ?? [];
   const locations = durableOwner?.stateLocations();
   return (!durableOwner || (durableOwner.cwd === cwd && locations?.evidenceSessionDir === sessionDir &&
    locations.journalFile === ctx.sessionManager.getSessionFile())) &&
    state.dispatchId === ownerId && state.sessionPath === sessionPath &&
    (ctx.cwd || process.cwd()) === cwd && state.def.tools === admittedTools &&
    state.def.toolsExplicit === toolsExplicit && deps.researchTools === toolCap &&
    currentScope.length === readScope.length && currentScope.every((path, i) => path === readScope[i]) &&
    !signal?.aborted && !state.killedByOperator && deps.getResearchStates().get(state.id) === state &&
    sessionDir === deps.hubState.getSessionDir() && launchIdentity === deps.launchIdentity?.() &&
    deps.researchAdmission?.() !== false && admission?.admit?.() !== false;
  } catch { return false; }
 };
	let result: ResearchResult | undefined;
	let diagnostics: object | null = null;
	let spawnAttempted = false;
	let spawnLifecycle: { launched: boolean; closeSeen: boolean } | undefined;
	const transcriptPath = safePathWithin(state.evidenceDir, "transcript.jsonl");

	const settle = (status: ResearchFinalizeOutcome["status"], historyStatus: ResearchFinalizeOutcome["historyStatus"], lastWork: string, settled: ResearchResult): ResearchResult => {
		state.elapsed = settled.elapsed;
		deps.finalize(state, { status, historyStatus, lastWork });
		deps.flushTimelineStore(state);
		result = finishExecutionEvidence(state.evidenceDir, { ...settled, dispatchId: ownerId, transcriptPath, sessionPath: state.sessionPath, diagnostics });
		return result;
	};

	try {
		const binding = durableOwner && recoveryAttempt?.taskId === durableOwner.taskId && recoveryAttempt.toolCallId === durableOwner.toolCallId
			? { requestId: durableOwner.requestId, taskId: durableOwner.taskId, inputRevision: durableOwner.inputRevision,
				operationId: recoveryAttempt.operationId, attemptId: recoveryAttempt.attemptId }
			: undefined;
		if (durableOwner && (!binding || !admitted() || !recoveryAttempt?.bindDispatch(ownerId))) {
			return settle('error', 'error', 'Research recovery binding refused', {
				output: 'Research recovery binding refused; no child started.', exitCode: 1, elapsed: Date.now() - startTime,
				lifecycle: { launched: false, closeSeen: false },
			});
		}
		beginExecutionEvidence(dirname(dirname(state.evidenceDir)), state.dispatchId, {
			task: prompt, agent: state.def.name, modelRequested: state.model,
			...(binding && { durableSubmission: binding }),
		}, inputArtifacts);
		if (!state.histEntry) state.histEntry = deps.executionHistory.start("research", `Research r${state.id}`);

  if (!admitted()) return settle('error', 'error', 'Research admission cancelled', { output: 'Research cancelled or admission changed; no child started.', exitCode: 143, elapsed: 0, lifecycle: { launched: false, closeSeen: false } });
		const safety = deps.requireSafetyHarness(deps.getSafetyHarnessPath());
		// T3: safety refusal never launched a process — distinct from spawn failure and timeout.
		if (!safety.ok) return settle("error", "error", safety.error, { output: safety.error, exitCode: 1, elapsed: 0, lifecycle: { launched: false, closeSeen: false } });

		state.status = "running";
		state.task = prompt;
		state.toolCount = 0;
		state.messageCount = 0;
		state.elapsed = 0;
		state.lastWork = "";
		deps.flushTimelineStore(state);
		state.timeline = [];
		state.transcriptStore = deps.createTranscriptStore(transcriptPath);

		state.timer = setInterval(() => {
			state.elapsed = Date.now() - startTime;
			deps.onElapsed?.();
		}, 1000);
		const thinkingLevel = deps.resolveThinkingLevel(state.thinking ?? deps.resolvedThinking(state.def));
		const wantThinking = thinkingLevel !== "off";
		const researchWindow = resolveContextWindow(state.model, { lookup: deps.modelWindowLookup(ctx), fallbackWindow: deps.getContextWindow() });
		const fallbackCandidate = profileFallback(deps.substitutedModel(deps.fallbackModelFor(state.def, state.model)));
		const fallback = fallbackCandidate === state.model ? undefined : fallbackCandidate;
		let fullText = "";
		deps.notifyProviderQueue(state.model, `Research r${state.id}`, ctx);

		const assist = resolveAssist(readActiveProfile()?.profile.assist);
		const boundedOutput = assist['bounded-output'];
		const declaredTools = admittedTools.split(",").map(tool => tool.trim()).filter(Boolean);
		const deterministicTools = assist['deterministic-tools'] && (toolsExplicit !== true || declaredTools.includes("filesystem"));
		const boundedOutputDir = safePathWithin(state.evidenceDir, "bounded-output");
		const cappedTools=toolsExplicit===true?toolCap.split(',').filter(t=>declaredTools.includes(t)).join(','):toolCap;
  const researchTools = deterministicTools && !cappedTools.split(",").includes("filesystem") ? `${cappedTools},filesystem` : cappedTools;
  const tools = Object.freeze(researchTools.split(',').filter(Boolean));
  if(!admitted())return settle('error','error','Research admission cancelled',{output:'Research cancelled or admission changed before manifest; no child started.',exitCode:143,elapsed:Date.now()-startTime,lifecycle:{launched:false,closeSeen:false}});
  const discovery=await deps.prepareDiscovery?.(Object.freeze({ownerId,task:prompt,query:prompt,scope:readScope,tools,cwd,signal}));
  const discoveryAdmitted = () => {
   try { return admitted() && discovery?.current() !== false; } catch { return false; }
  };
  if (!discoveryAdmitted()) throw Error('Research admission changed after manifest; no child started.');
  const damage = await deps.prepareDamageGuard?.(Object.freeze({ ownerId, cwd, tools, readScope, signal, admit: discoveryAdmitted }));
  const launchAdmitted = () => {
   try { return discoveryAdmitted() && (!damage || damage.validate() === true); } catch { return false; }
  };
  if (!launchAdmitted()) throw Error('Research admission changed after damage preparation; no child started.');
		const res = await deps.providerSemaphore.run(state.model, async () => {
   if(!launchAdmitted())throw Error('Research admission changed while queued; no child started.');
   spawnAttempted = true;
   const selected = selectDurableResearchLaunch({ durable: Boolean(durableOwner), tools, extensions: safety.extensions, boundedOutput: Boolean(boundedOutput), filesystem: Boolean(deterministicTools) });
   if (selected !== 'legacy') {
    if (selected !== 'durable' || !durableOwner || !binding) {
     const fence = selected === 'durable' ? 'durable_research_binding_unavailable' : selected.fence;
     return { output: '', stderr: fence, exitCode: 1, spawnError: fence, modelUsed: state.model, toolCallsStarted: 0, lifecycle: { launched: false, closeSeen: false } };
    }
    const [provider, modelId, extra] = state.model.split('/');
    if (!provider || !modelId || extra !== undefined) {
     const fence = 'durable_research_preparation_unsupported: model is not provider/id';
     return { output: '', stderr: fence, exitCode: 1, spawnError: fence, modelUsed: state.model, toolCallsStarted: 0, lifecycle: { launched: false, closeSeen: false } };
    }
    const systemPrompt = deps.nativeResearchSystemPrompt({
     ...(state.persona ? { personaName: state.def.name, personaPath: state.def.file } : {}), cwd,
     rulesPaths: deps.getProjectPolicyPaths(cwd), docsPaths: deps.getProjectDocsPaths(),
    });
    const attempt = await runResearcherReadAttempt({
     agentDirectory: durableOwner.agentDirectory, cwd, project: durableOwner.project, hubSession: durableOwner.hubSession,
     taskId: durableOwner.taskId, inputRevision: durableOwner.inputRevision, dispatchId: ownerId,
     operationId: binding.operationId, attemptId: binding.attemptId, practices: ['research'],
     model: { provider, modelId }, scope: [...readScope], prompt: appendDiscoveryContext(deps.artifacts.appendInputArtifacts(prompt, inputArtifacts), discovery),
     resultContract: 'fleet-research-result', role: 'researcher', catalog: [...RESEARCH_SDK_CATALOG], signal,
     instructions: systemPrompt, extensions: safety.extensions, thinkingLevel: thinkingLevel === 'off' || thinkingLevel === 'minimal' || thinkingLevel === 'low' || thinkingLevel === 'medium' || thinkingLevel === 'high' || thinkingLevel === 'xhigh' || thinkingLevel === 'max' ? thinkingLevel : 'off',
     runBudgetMs: deps.budget.currentBudget().agentTurnMs, modelTextCompletion: true, readAccess: 'guard-pinned-file',
     onToolProcess: process => { state.proc = process; },
    }, {
     signal: durableOwner.signal, admit: launchAdmitted,
     damageRegistration: damage ? { tools: damage.tools, validate: launchAdmitted, open: physical => damage.open(physical) } : undefined,
     stateLocations: () => durableOwner.stateLocations(),
    });
    const used = attempt.session?.toolPids.length ?? 0;
    if (attempt.status === 'budget_stop') return { output: '', stderr: '', exitCode: 124, modelUsed: state.model, toolCallsStarted: used, termination: { reason: 'turn_timeout' as const, confirmed: true, escalated: false }, lifecycle: { launched: true, closeSeen: true } };
    if (attempt.status === 'cancelled') return { output: '', stderr: '', exitCode: 130, modelUsed: state.model, toolCallsStarted: used, termination: { reason: 'cancelled' as const, confirmed: true, escalated: false }, lifecycle: { launched: Boolean(attempt.childPid), closeSeen: true } };
    if (attempt.status === 'answered') return { output: attempt.text ?? '', stderr: '', exitCode: 0, modelUsed: state.model, toolCallsStarted: used, lifecycle: { launched: true, closeSeen: true } };
    const fence = attempt.reason ?? attempt.status;
    return { output: '', stderr: fence, exitCode: 1, spawnError: fence, modelUsed: state.model, toolCallsStarted: used, lifecycle: attempt.childPid ? { launched: true, closeSeen: false } : attempt.executionClaimed || attempt.status === 'effect_unknown' ? undefined : { launched: false, closeSeen: false } };
   }
   return deps.spawnPiAgentWithModelFallback({
   discoveryRegistration:discovery?.registration?{...discovery.registration,admit:launchAdmitted}:undefined,
   damageRegistration: damage ? { tools: damage.tools, validate: launchAdmitted, open: physical => damage.open(physical) } : undefined,
   // Read-only launches do not open D6 leases, so every physical attempt needs its own fence.
   attemptLifecycle: {
    beforePhysicalSpawn() { if (!launchAdmitted()) throw Error('Research physical admission changed; no child started.'); },
    afterPhysicalSpawn() {},
   },
			model: state.model, tools: researchTools, thinking: thinkingLevel,
			systemPrompt: deps.nativeResearchSystemPrompt({
				...(state.persona ? { personaName: state.def.name, personaPath: state.def.file } : {}),
				cwd,
				rulesPaths: deps.getProjectPolicyPaths(cwd),
				docsPaths: deps.getProjectDocsPaths(),
			}),
			noSkills: true, noContextFiles: true, sessionFile: sessionPath, resume: false,
			prompt: appendDiscoveryContext(deps.artifacts.appendInputArtifacts(prompt, inputArtifacts),discovery), cwd,
			extensions: [...safety.extensions, ...(boundedOutput ? [fileURLToPath(new URL("../bounded-output.ts", import.meta.url))] : []), ...(deterministicTools ? [fileURLToPath(new URL("../filesystem-tool.ts", import.meta.url))] : [])],
			env: { ...deps.guardrailEnv(`research-r${state.id}`), ...(boundedOutput ? { [BOUNDED_OUTPUT_DIR_ENV]: boundedOutputDir } : {}), ...(deterministicTools ? { [FILESYSTEM_SESSION_DIR_ENV]: dirname(dirname(state.evidenceDir)) } : {}) },
			...(boundedOutput ? { boundedOutputDir } : {}),
			...researchWatchdogSpawnOptions(deps.getReconSearchTimeoutMs(), signal),
			turnDeadlineMs: deps.budget.currentBudget().agentTurnMs,
		}, fallback, {
			onProcess: process => { state.proc = process; },
			onModelFallback: ({ from, to, reason }) => {
				state.lastWork = `model fallback: ${deps.shortModel(from)} → ${deps.shortModel(to)}`;
				ctx.ui.notify(`Research r${state.id}: overridden model ${from} failed before work began; retrying with persona model ${to} (${reason})`, "warning");
			},
			onTextDelta: delta => {
				fullText += delta;
				state.lastWork = fullText.split("\n").filter(line => line.trim()).pop() || "";
				bumpMessageCount(state, "text");
				deps.appendTimelineText(state, "text", delta);
				state.zoomRender?.();
			},
			onThinkingDelta: delta => {
				if (!wantThinking) return;
				deps.appendTimelineText(state, "thinking", delta);
				state.zoomRender?.();
			},
			onToolStart: (toolName, argStr, callId) => {
				state.toolCount++;
				deps.appendTimelineEvent(state, { kind: "tool-start", title: `Tool: ${toolName}`, content: argStr, timestamp: Date.now(), ...(callId ? { callId } : {}) });
				state.zoomRender?.();
			},
			onToolEnd: (toolName, callId, isError, resultText, durationMs) => {
				deps.appendTimelineEvent(state, { kind: "tool-result", title: `Result: ${toolName}`, content: resultText ?? "", timestamp: Date.now(), ...(callId ? { callId } : {}), status: isError ? "error" : "success", ...(durationMs == null ? {} : { durationMs }) });
				state.zoomRender?.();
			},
			onUsage: usage => {
				state.contextTokens = (usage.input || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
				if (researchWindow.window > 0) {
					state.contextPct = contextPct(usage, researchWindow.window);
				}
			},
		}, { midRun: isReadOnlyToolList(researchTools) });
  });

		diagnostics = { assistantError: res.assistantError ?? null, stderr: res.stderr, spawnError: res.spawnError ?? null, modelUsed: res.modelUsed ?? null, toolCallsStarted: res.toolCallsStarted ?? null, termination: res.termination ?? null, processExitCode: res.exitCode };
		state.elapsed = Date.now() - startTime;
		state.proc = undefined;
		// T3: only explicit spawn lifecycle is trusted. Missing facts stay omitted, not inferred.
		spawnLifecycle = explicitProcessLifecycle((res as { lifecycle?: unknown }).lifecycle);
		const lifecycle = spawnLifecycle;
		if (res.spawnError) {
			return settle("error", "error", `Error: ${res.spawnError}`, { output: `Error spawning research helper: ${res.spawnError}`, exitCode: 1, elapsed: state.elapsed, lifecycle });
		}
		if (res.termination) {
			const outcome = researchTerminationOutcome(state.id, res.termination);
			return settle("error", "error", outcome.lastWork, { output: outcome.output, exitCode: outcome.exitCode, elapsed: state.elapsed, termination: res.termination, lifecycle });
		}
		if (state.killedByOperator) {
			state.killedByOperator = false;
			return settle("idle", "idle", "(killed by operator)", { output: `Research helper r${state.id} was killed by the operator before it finished.`, exitCode: res.exitCode == null || res.exitCode === 0 ? 143 : res.exitCode, elapsed: state.elapsed, lifecycle });
		}

		const status = res.exitCode === 0 ? "done" : "error";
		const lastWork = String(res.output ?? "").split("\n").filter((line: string) => line.trim()).pop() || "";
		const completed = completeOutput(state, res);
		const parent = res.boundedOutput ? boundOutput({ content: completed, retentionDir: safePathWithin(state.evidenceDir, "bounded-output", "parent"), label: "parent-summary" }) : null;
		const settled = settle(status, status, lastWork, { output: parent?.reply ?? completed, exitCode: res.exitCode ?? 1, elapsed: state.elapsed, lifecycle });
		ctx.ui.notify(`Research r${state.id} ${status} in ${Math.round(state.elapsed / 1000)}s`, status === "done" ? "info" : "error");
		return settled;
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		state.elapsed = Date.now() - startTime;
		const lifecycle = lifecycleAfterSpawnException({ spawnAttempted, spawnLifecycle, processSeen: !!state.proc });
		return settle("error", "error", `Error: ${message}`, { output: `Error spawning research helper: ${message}`, exitCode: 1, elapsed: state.elapsed, ...(lifecycle ? { lifecycle } : {}) });
	} finally {
		if (!result) {
			state.elapsed = Date.now() - startTime;
			deps.finalize(state, { status: "error", historyStatus: "error", lastWork: "terminated unexpectedly" });
		}
	}
}
