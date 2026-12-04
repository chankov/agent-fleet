import { withHubSyncTiming } from './sync-timing.ts';
import { REVIEW_TEST_IMAGE_ENV, REVIEW_TEST_TEMP_ENV } from "./isolated-review-test.ts";
import { RUNTIME_TEST_COMMANDS_ENV, RUNTIME_TEST_ISOLATED_ENV } from "./runtime-test-check.ts";
import { SPECIALIST_RESULT_INSTRUCTION } from "./specialist-result.ts";
import {appendDiscoveryContext} from './file-discovery/native-context.ts';
import { fileURLToPath } from "node:url";
import { isCaptureEnabled } from "./proactive-config.ts";
import type { ProactiveConfig } from "./proactive-types.ts";
import { PROACTIVE_OBSERVER_ENV, isProactiveSpecialist, type ObserverAssignment } from "./proactive-observer.ts";
import { profileFallback, profileChild, PROFILE_ENV } from './policy/profile-runtime.ts';
import { BOUNDED_OUTPUT_DIR_ENV } from './bounded-output.ts';
import { FILESYSTEM_SESSION_DIR_ENV } from './filesystem-tool.ts';
import { chmodSync, mkdirSync, existsSync, copyFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join as joinPath } from "node:path";

/**
 * What a real Pi child must write even under the sandbox: it takes `<file>.lock`
 * directories beside trust.json, auth.json and settings.json in its agent directory
 * and beside the project .pi/settings.json, and rewrites auth.json on token refresh.
 * Existing code and prompt files in those directories stay read-only.
 */
export function piStateGrants(cwd: string, env: NodeJS.ProcessEnv = process.env): { lockDirectories: string[]; stateFiles: string[] } {
	const agentDir = env.PI_CODING_AGENT_DIR?.trim() || joinPath(env.HOME || homedir(), ".pi", "agent");
	return {
		lockDirectories: [agentDir, joinPath(cwd, ".pi")],
		stateFiles: ["auth.json", "models-store.json", "crashes.json", "pi-crash.log"].map(name => joinPath(agentDir, name)),
	};
}
import { applyModelOverride, clampDelegateDepth, DELEGATE_TREE_SPAWN_BUDGET, fallbackModelFor, MAX_DELEGATE_DEPTH, safePathWithin } from "./helpers.ts";
import { contextOverflowDiagnostic, shouldRecycleSession } from "./run-budget.js";
import { estimatePromptTokens, resolveContextWindow, shouldRecycleBeforeSpawn } from "./context-window.js";
import { quarantineIfUnusable } from "./session-health.js";
import { requireSafetyHarness } from "./safety-routing.ts";
import { currentDurableLocalRole } from "./durable-local-role-context.ts";
import { currentRecoveryAttempt } from "./no-progress.ts";
import { buildSpecialistContextManifest, nativeSpecialistSystemPrompt } from "../lib/context-budget-child-prompt.ts";
import { extractAssertionIds } from "./return-contract.js";
import type { NativeDispatchResult, NativeRunBase, PreparedNativeRun } from "./dispatch-native-types.ts";
import { bindResume, type TaskResumeInput } from "./task-resume-contract.ts";
import { OPERATOR_REVIEW_BUILD_TEMP, OPERATOR_REVIEW_TEMP, confineNativeChild, type WriteIsolationRequest } from "./write-isolation.ts";
import { effectiveProcessStage } from "./process-obligations.ts";
import { ACTIVE_CHECK_SANDBOX_REFUSAL, dispatchAccess, isInspectionAccess } from "./dispatch-access.ts";
import { STAGE_GUARD_SHELL_ENV, stageProducerTools } from "./task-triage-stage-guard.ts";
import { retryAdmitted } from "./goal-retry.ts";

export function sessionObserverAssignment(config: ProactiveConfig | null | undefined, personaKey: string, assignment: Omit<ObserverAssignment, "config">): ObserverAssignment | undefined {
	return isProactiveSpecialist(personaKey) && config && isCaptureEnabled(config) ? { ...assignment, config } : undefined;
}

import {remoteReview,type ReviewContext} from "./worktree-review.ts";

export async function prepareNativeRun(base: NativeRunBase, _resumeRequested: boolean, requestedContract?: Omit<TaskResumeInput, "previous">): Promise<PreparedNativeRun | NativeDispatchResult> {
	const { deps, state, ctx, task, inputArtifacts, scopeGlobs, personaKey, agentKey, runNumber } = base;
 const admittedTools=state.def.tools;
 const admittedReadOnly = state.def.readOnly;
 if (base.access) {
  const current = dispatchAccess(state.def, base.access.reviewMode);
  if (current.writable !== base.access.writable || current.tools !== base.access.tools) {
   return base.finishRun("Dispatch access changed during native routing; no child started.", 1);
  }
 }
 const inspection = isInspectionAccess(base.access);
 // A read-only role running checks: shell yes, writes no (sandbox below, decision D4).
 const activeCheck = base.access?.activeCheck === true;
 const isolatedReview = activeCheck && base.access?.reviewMode === "run-checks";
 const operatorReview = activeCheck && base.access?.reviewMode === "operator-current-state";
 const operatorCargoIsolation = operatorReview && process.platform === "linux" && !!process.env[REVIEW_TEST_IMAGE_ENV]?.trim();
 const allowedTools = base.access?.tools ?? state.def.tools;
 const declaredToolList = allowedTools;
 const permissions = inspection ? declaredToolList : requestedContract?.permissions ?? declaredToolList;
 const admittedCwd=ctx.cwd||process.cwd();
 const payloadSnapshot=JSON.stringify([task,scopeGlobs,inputArtifacts]);
	// The assignment's practices select a practice-level model before the role default (D9).
	const practices = requestedContract?.practices;
	const model = deps.resolvedModel(state.def, practices)
		?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "openrouter/google/gemini-3-flash-preview");
	const modelSource = deps.modelSelectionSource?.(state.def, practices) ?? "role";
	const fallbackCandidate = profileFallback(deps.substitutedModel(fallbackModelFor(state.def, model)));
	const originalModelFallback = fallbackCandidate === model ? undefined : fallbackCandidate;
	const agentWindow = resolveContextWindow(model, { lookup: deps.modelWindowLookup(ctx), fallbackWindow: deps.getContextWindow() });
	const agentSessionFile = safePathWithin(base.evidenceDir, "session.json");
	const resumeContract = bindResume({
  worktreeId: requestedContract?.worktreeId,
  privateConfig: requestedContract?.privateConfig,
		taskId: requestedContract?.taskId ?? task,
		instructions: requestedContract?.instructions ?? task,
		scope: requestedContract?.scope ?? scopeGlobs,
		deliverables: requestedContract?.deliverables,
		artifacts: requestedContract?.artifacts ?? inputArtifacts.map(artifact => artifact.path),
		model: requestedContract?.model ?? model,
		practices,
		modelSource,
		permissions,
		boundAssertionIds: requestedContract?.boundAssertionIds,
  previous: state.resumeContract,
	});
 const contractOf=(value: typeof resumeContract)=>Object.freeze({
  ...(value.worktreeId?{worktreeId:value.worktreeId}:{}),
  taskId:value.taskId,instructions:value.instructions,
  ...(value.privateConfig ? {privateConfig:structuredClone(value.privateConfig)} : {}),
  boundAssertionIds:value.boundAssertionIds === undefined ? undefined : Object.freeze([...value.boundAssertionIds]),
  scope:Object.freeze([...value.scope]),deliverables:Object.freeze([...value.deliverables]),
  artifacts:Object.freeze([...value.artifacts]),permissions:Object.freeze([...value.permissions]),
 });
 const admittedContract=contractOf(resumeContract);
 const contractSnapshot=JSON.stringify(admittedContract);
 const currentContract=()=>contractOf(bindResume({
  worktreeId:requestedContract?.worktreeId,
  privateConfig:requestedContract?.privateConfig,
  taskId:requestedContract?.taskId??task,instructions:requestedContract?.instructions??task,
  boundAssertionIds:requestedContract?.boundAssertionIds,
  scope:requestedContract?.scope??scopeGlobs,deliverables:requestedContract?.deliverables,
  artifacts:requestedContract?.artifacts??inputArtifacts.map(a=>a.path),permissions:inspection ? declaredToolList : requestedContract?.permissions??state.def.tools,
 }));
	let resumeAllowed = resumeContract.resumeAllowed && !!state.sessionFile && existsSync(state.sessionFile);
	if (resumeAllowed) copyFileSync(state.sessionFile!, agentSessionFile);
	else if (state.sessionFile) {
		state.sessionFile = null;
		state.specialistManifest = undefined;
		state.runsSinceFresh = 0;
		state.contextPct = 0;
		state.contextTokens = 0;
	}
	const turnBudget = deps.currentBudget();
	let sessionRecycled = false;

	if (state.sessionFile && shouldRecycleSession(state.runsSinceFresh, state.contextPct, turnBudget)) {
		try { unlinkSync(agentSessionFile); } catch {}
		state.sessionFile = null;
		state.runsSinceFresh = 0;
		state.contextPct = 0;
		state.contextTokens = 0;
		sessionRecycled = true;
		resumeAllowed = false;
		deps.bumpRecycle();
		ctx.ui.notify(`${deps.displayName(state.def.name)}: session recycled (stale context) — starting fresh`, "info");
	} else {
		const overflow = contextOverflowDiagnostic(state.runsSinceFresh, state.contextPct, {
			agent: deps.displayName(state.def.name),
			model: deps.resolvedModel(state.def, practices) ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown model"),
		});
		if (overflow) ctx.ui.notify(overflow, "warning");
	}

	let sessionReset = null;
	const health = quarantineIfUnusable(agentSessionFile, deps.getSessionHealthIo());
	if (!health.usable && health.reason) {
		sessionReset = { reason: health.reason, quarantined: health.quarantined, retried: false };
		state.sessionFile = null;
		state.runsSinceFresh = 0;
		state.contextPct = 0;
		state.contextTokens = 0;
		resumeAllowed = false;
		ctx.ui.notify(`${deps.displayName(state.def.name)}: unusable session file quarantined (${health.reason}) — starting fresh`, "warning");
	}

	const subagentRoles = state.def.subagents && Object.keys(state.def.subagents).length > 0
		? Object.fromEntries(Object.entries(state.def.subagents).map(([role, value]) => {
			const effective = deps.resolvedSubagentModel(personaKey, role, value.model);
			const configured = { ...(effective !== value.model ? applyModelOverride(value, effective) : value) };
			const fallback = profileFallback(deps.substitutedModel(configured.fallbackModel));
			const thinking=profileChild(personaKey,role)?.thinking;
			if(thinking!==undefined) configured.thinking=thinking;
			return [role, fallback === configured.model ? { ...configured, fallbackModel: undefined } : { ...configured, fallbackModel: fallback }];
		}))
		: null;
	const delegateExtPath = deps.getDelegateExtensionPath();
	const stageConfirmation = !!deps.getProcessState && effectiveProcessStage(deps.getProcessState(), "confirmation");
	if (stageConfirmation) resumeAllowed = false; // never resume a prior, unguarded tool catalog
	const delegationActive = !inspection && !stageConfirmation && turnBudget.delegation && !isolatedReview && !!subagentRoles && !!delegateExtPath;
	const projectPolicy = {
		rulesPaths: deps.specialistProjectPolicyPaths(ctx.cwd || process.cwd()),
		docsPaths: deps.getProjectDocsPaths(),
	};
	const safetyHarnessPath = deps.getSafetyHarnessPath();
	const safety = requireSafetyHarness(safetyHarnessPath);
	if (!safety.ok) return base.finishRun(safety.error, 1);
	const extensions = [...safety.extensions];
	// Only the Hub's session-start config can authorize child observation. Missing/off stays off
	// even if the on-disk config changes before a later native attempt.
	const linkedReview = !!(ctx as ReviewContext)[remoteReview];
	const config = linkedReview ? undefined : deps.getProactiveConfig?.();
	let proactiveAssignment: ObserverAssignment | undefined;
	if (config && isProactiveSpecialist(personaKey) && isCaptureEnabled(config)) {
		const root = ctx.cwd || process.cwd();
		const directory = safePathWithin(base.evidenceDir, "proactive-turns");
		const context = deps.getProactiveCapture?.()?.nativeContext(base.sessionDir, agentKey, base.dispatchId, task);
		if (context) proactiveAssignment = sessionObserverAssignment(config, personaKey, { root, directory, session: base.sessionDir, owner: agentKey, attempt: base.dispatchId, context, policyRoots:deps.getPolicyRoots?.() });
		if (proactiveAssignment) extensions.push(fileURLToPath(new URL("./proactive-observer.ts", import.meta.url)));
	}
 const assist = base.assistSnapshot;
 const boundedOutput = assist['bounded-output'];
 const declaredTools = declaredToolList.split(",").map(tool => tool.trim()).filter(Boolean);
 const deterministicTools = !inspection && !activeCheck && assist['deterministic-tools'] && (state.def.toolsExplicit !== true || declaredTools.includes("filesystem"));
 if (boundedOutput) extensions.push(fileURLToPath(new URL("./bounded-output.ts", import.meta.url)));
 if (deterministicTools) extensions.push(fileURLToPath(new URL("./filesystem-tool.ts", import.meta.url)));
 if (!stageConfirmation && declaredTools.includes("bash")) extensions.push(fileURLToPath(new URL("./runtime-test-check.ts", import.meta.url)));
	let effectiveTools = deterministicTools && !declaredTools.includes("filesystem") ? `${declaredToolList},filesystem` : declaredToolList;
	if (stageConfirmation || inspection) {
		// Stage children have no exact action binding. The Hub records their
		// response as a run artifact; neither shell nor planner writes are exempt.
		effectiveTools = stageProducerTools(declaredToolList);
		extensions.push(fileURLToPath(new URL("./task-triage-stage-guard.ts", import.meta.url)));
	}
	let delegateEnv: Record<string, string> | undefined;
	if (delegationActive) {
		const delegationDir = safePathWithin(base.evidenceDir, "delegations");
		mkdirSync(delegationDir, { recursive: true, mode: 0o700 });
		try { chmodSync(delegationDir, 0o700); } catch {}
		extensions.push(delegateExtPath!);
		effectiveTools = `${declaredToolList},delegate`;
		delegateEnv = {
			AGENT_HUB_DELEGATE_CONFIG: JSON.stringify({
				persona: state.def.name,
				tag: "root",
				roles: subagentRoles,
				depth: clampDelegateDepth(state.def.delegateDepth ?? MAX_DELEGATE_DEPTH),
				callBudget: DELEGATE_TREE_SPAWN_BUDGET,
				remainingSpawns: DELEGATE_TREE_SPAWN_BUDGET,
				parentTools: effectiveTools,
				personaPrompt: state.def.systemPrompt,
				eventDir: delegationDir,
				damageControl: safetyHarnessPath || undefined,
				delegateExt: delegateExtPath,
				reconSearchTimeoutMs: deps.getReconSearchTimeoutMs(),
				silenceMs: turnBudget.silenceMs,
				boundedOutput,
				boundedOutputDir: safePathWithin(base.evidenceDir, "delegations", "bounded-output"),
				deterministicTools,
				filesystemSessionDir: base.sessionDir,
				cwd: ctx.cwd || process.cwd(),
				projectPolicy,
			}),
		};
		deps.startDelegationWatch(state, delegationDir);
	}

	const manifest = resumeAllowed && state.specialistManifest
		? state.specialistManifest
		: buildSpecialistContextManifest({
			personaName: state.def.name,
			personaPath: state.def.file,
			personaPrompt: state.def.systemPrompt,
			task,
			rulesPaths: projectPolicy.rulesPaths,
			docsPaths: projectPolicy.docsPaths,
			hasAssertions: extractAssertionIds(task).length > 0,
			hasScope: scopeGlobs.length > 0,
			hasArtifacts: inputArtifacts.length > 0,
			delegateRoles: delegationActive ? Object.keys(subagentRoles!) : [],
		});
	state.specialistManifest = manifest;
	const assignedEvidenceFile = activeCheck ? safePathWithin(base.sessionDir, "artifacts", "evidence", `${agentKey}-${base.dispatchId}.md`) : undefined;
	let replacementSystemPrompt = nativeSpecialistSystemPrompt({ manifest, userLanguage: deps.getUserLanguage(), agentKey, runNumber, artifactRoot: safePathWithin(base.sessionDir, "artifacts"), dispatchId: base.dispatchId, assignedEvidenceFile })
		+ (stageConfirmation ? "\n\nActive exact-action confirmation: this stage run has inspection tools only. Return the full plan/review in your final response; the Hub saves that response as the stage artifact. Do not use bash, write, edit, delegate or remote execution. No stage result authorizes a later effect."
			: inspection ? "\n\nRead-only dispatch. Inspect the supplied scope and evidence with the available tools. Return your findings through submit_result. Report checks you could not run as unverified."
			: isolatedReview ? "\n\nRead-only independent runtime review. Run every exact declared verification command sequentially using bash. Fleet starts each one in a separate offline container. Use read, grep, find and ls to inspect files. Report any check that did not run. Return your verdict and findings through submit_result."
   : activeCheck ? `\n\nRead-only active-check dispatch inside a write-denying sandbox. Run the requested checks with bash; the source tree is read-only. Use the writable session temp and evidence directories.${operatorReview ? " Use the launcher-provided CARGO_TARGET_DIR. On Linux, use the private writable /dev/shm provided by the launcher directly." : ""}${operatorCargoIsolation ? " Run exact declared Cargo tests directly through bash. Fleet runs them in its offline Docker test environment." : ""} Do not modify files. A check that needs to write to the working tree belongs to an editor: report it as unverified and say so. Return your findings through submit_result.` : "");
	const thinkingLevel = deps.resolveThinkingLevel(deps.resolvedThinking(state.def, practices));
	const wantThinking = thinkingLevel !== "off";
	extensions.push(fileURLToPath(new URL("./specialist-result.ts", import.meta.url)));
 effectiveTools = [...new Set([...effectiveTools.split(",").filter(Boolean), "submit_result"])].join(",");
	const durableOwner = currentDurableLocalRole();
	if (durableOwner) {
		const recovery = currentRecoveryAttempt();
		const bound = recovery?.taskId === durableOwner.taskId && recovery.toolCallId === durableOwner.toolCallId && recovery.bindDispatch(base.dispatchId);
		if (!bound) return { ...await base.finishRun('durable_reviewer_binding_unavailable: physical dispatch id was not bound to the reserved operation before effects. Nothing started.', 1), lifecycle: { launched: false, closeSeen: false } };
		// Every Durable role runs on the native runtime, exactly as on Legacy: its full
		// catalog, Damage Control and (for an editor) the OS write sandbox. Durable keeps the
		// assignment ledger and the bound operation, so an interrupted run is reported with
		// an unknown effect and never replayed.
	}
 let runPrompt = deps.appendDeclaredScope(deps.appendInputArtifacts(task, inputArtifacts), scopeGlobs) + "\n\n" + SPECIALIST_RESULT_INSTRUCTION;
	let writeIsolation: WriteIsolationRequest | undefined;
	let writeIsolationPolicy;
	// A read-only role whose ceiling declares a shell (the reviewer) gets it for ordinary
	// inspection too, so it can read history and diffs with git. The shell exists only inside
	// the write-denying sandbox; without the sandbox the run stays on the read tools and says so.
	// Under exact-action confirmation a stage producer keeps no shell (task-triage-stage-guard).
	const inspectionShell = inspection && !stageConfirmation && admittedReadOnly === true && String(admittedTools ?? "").split(",").some(tool => tool.trim() === "bash");
	let shellGranted = false;
	if (assist['write-isolation'] || activeCheck || inspectionShell) {
		const artifactRoot = safePathWithin(base.sessionDir, "artifacts");
		const tempRoot = safePathWithin(base.evidenceDir, "runtime-tmp");
		mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });
		mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
		const cargoTarget = operatorReview ? joinPath(tempRoot, "cargo-target") : undefined;
		if (cargoTarget) mkdirSync(cargoTarget, { mode: 0o700, recursive: true });
		writeIsolation = {
			enabled: true,
			cwd: ctx.cwd || process.cwd(),
			allowlist: inspection || activeCheck ? [] : [...scopeGlobs],
			runtimePaths: [base.evidenceDir],
			artifactPaths: [artifactRoot],
			tempPaths: [tempRoot],
			privateProjectLocks: inspection || activeCheck,
			privateSharedMemory: operatorReview && process.platform === "linux",
			...piStateGrants(ctx.cwd || process.cwd()),
		};
		writeIsolationPolicy = confineNativeChild(writeIsolation);
		if (!writeIsolationPolicy.applied && inspectionShell && !assist['write-isolation']) { writeIsolation = undefined; writeIsolationPolicy = undefined; }
		else if (!writeIsolationPolicy.applied) return base.finishRun(`Write isolation refused: ${writeIsolationPolicy.reason ?? "native backend unavailable"}. No unsandboxed child was started.${activeCheck ? ` ${ACTIVE_CHECK_SANDBOX_REFUSAL}` : ""}`, 1);
		if (writeIsolation && writeIsolationPolicy) {
			writeIsolation.backend = writeIsolationPolicy.mechanism;
			writeIsolation.backendPath = writeIsolationPolicy.command;
			const childTemp = writeIsolation.privateSharedMemory ? OPERATOR_REVIEW_TEMP : tempRoot;
			if (writeIsolation.privateSharedMemory) delegateEnv = { ...delegateEnv, AGENT_FLEET_TEST_BUILD_TEMP: OPERATOR_REVIEW_BUILD_TEMP };
			delegateEnv = { ...delegateEnv, TMPDIR: childTemp, TMP: childTemp, TEMP: childTemp, ...(isolatedReview || operatorCargoIsolation ? { [REVIEW_TEST_TEMP_ENV]: tempRoot } : {}), ...(cargoTarget ? { CARGO_TARGET_DIR: cargoTarget } : {}) };
			shellGranted = inspectionShell;
		}
	}
	// Explicit for every guarded child, so an inherited value can never open the shell.
	if (stageConfirmation || inspection) delegateEnv = { ...delegateEnv, [STAGE_GUARD_SHELL_ENV]: shellGranted ? "1" : "0" };
	if (inspectionShell) {
		if (shellGranted) effectiveTools = [...new Set([...effectiveTools.split(",").filter(Boolean), "bash"])].join(",");
		replacementSystemPrompt += shellGranted
			? "\n\nYou have bash inside a sandbox that denies every write to the source tree. Use it only to read: git show, git diff, git log, git status, git blame, and commands that print without changing anything. Never run a command that changes files, the index, branches, stashes, configuration or anything outside this machine. A check that has to write (a build, a test run that creates files, an install) is not yours here: report it as unverified and say so."
			: "\n\nNo shell in this run: the write-denying sandbox is unavailable on this machine, so bash was withheld. Report anything that needs git or a command as unverified and say why.";
	}
	if (base.activeProfileSnapshot) delegateEnv = { ...delegateEnv, [PROFILE_ENV]: JSON.stringify(base.activeProfileSnapshot) };

 const admitted=()=>withHubSyncTiming('native.admission', () => {
  try{return state.def.tools===admittedTools&&state.def.readOnly===admittedReadOnly&&!state.killedByOperator&&!state.restarting&&deps.getAgentState(base.key)===state&&state.dispatchId===base.dispatchId&&deps.getSessionDir()===base.sessionDir&&base.launchIdentity===deps.launchIdentity?.()&&deps.nativeAdmission?.(personaKey)!==false
   &&(ctx.cwd||process.cwd())===admittedCwd&&state.task===task&&JSON.stringify([base.task,scopeGlobs,inputArtifacts])===payloadSnapshot&&JSON.stringify(currentContract())===contractSnapshot;
  }catch{return false;}
 });
 const admissionRefused=async()=>({...await base.finishRun('Native admission cancelled or changed during preparation; no child started.',143),lifecycle:{launched:false,closeSeen:false}});
 const effectiveToolSnapshot=Object.freeze(effectiveTools.split(',').map(t=>t.trim()).filter(Boolean));
 if(!admitted())return admissionRefused();
 const discoveryContext=linkedReview ? undefined : await deps.prepareDiscovery?.({ownerId:base.dispatchId,task:requestedContract?.instructions??task,query:JSON.stringify([requestedContract?.instructions??task,scopeGlobs]),scope:[...scopeGlobs],tools:[...effectiveToolSnapshot],cwd:admittedCwd});
 const discoveryAdmitted=()=>{try{return admitted()&&discoveryContext?.current()!==false;}catch{return false;}};
 if(!discoveryAdmitted())return admissionRefused();
 runPrompt=appendDiscoveryContext(runPrompt,discoveryContext);
 const damageRegistration=await deps.prepareDamageGuard?.(Object.freeze({ownerId:base.dispatchId,cwd:admittedCwd,tools:effectiveToolSnapshot,contract:admittedContract,admit:discoveryAdmitted}));
 // A goal's retry also needs that goal to be active right up to the spawn (goal-retry.ts).
 const nativeAdmitted=()=>withHubSyncTiming('native.registration', () => {
  try{return discoveryAdmitted()&&(!damageRegistration||damageRegistration.validate()===true)&&retryAdmitted(base.access);}catch{return false;}
 });
 if(!nativeAdmitted())return admissionRefused();

	if (state.sessionFile && !sessionRecycled) {
		const overflow = shouldRecycleBeforeSpawn({
			priorTokens: state.contextTokens,
			promptTokens: estimatePromptTokens(runPrompt) + estimatePromptTokens(replacementSystemPrompt),
			window: agentWindow.window,
		});
		if (overflow) {
			try { unlinkSync(agentSessionFile); } catch {}
			state.sessionFile = null;
			state.runsSinceFresh = 0;
			state.contextPct = 0;
			state.contextTokens = 0;
			sessionRecycled = true;
			resumeAllowed = false;
			deps.bumpRecycle();
			ctx.ui.notify(
				`${deps.displayName(state.def.name)}: session recycled before spawn — ${overflow.message}. ` +
				"Resuming would have overflowed the window mid-run; the task text and artifact paths carry the state.",
				"info",
			);
		}
	}

	return {
		...base,
		assignedEvidenceFile,
  discoveryContext,discoveryAdmitted,damageRegistration,nativeAdmitted,admittedCwd,
		model,
		modelSource,
		originalModelFallback,
		agentWindow,
		agentSessionFile,
		turnBudget,
		sessionRecycled,
		sessionReset,
		effectiveTools,
		extensions,
		delegateEnv: {
			...delegateEnv,
   [RUNTIME_TEST_ISOLATED_ENV]: isolatedReview ? "1" : operatorCargoIsolation ? "cargo" : "0",
   [RUNTIME_TEST_COMMANDS_ENV]: JSON.stringify(requestedContract?.declaredChecks ?? []),
			...(boundedOutput ? { [BOUNDED_OUTPUT_DIR_ENV]: safePathWithin(base.evidenceDir, "bounded-output") } : {}),
			...(deterministicTools ? { [FILESYSTEM_SESSION_DIR_ENV]: base.sessionDir } : {}),
			...(proactiveAssignment ? { [PROACTIVE_OBSERVER_ENV]: JSON.stringify(proactiveAssignment) } : {}),
		},
		writeIsolation,
		writeIsolationPolicy,
		proactiveAssignment,
		thinkingLevel,
		wantThinking,
		resumeContract,
		resumeAllowed,
		replacementSystemPrompt,
		runPrompt,
	};
}
