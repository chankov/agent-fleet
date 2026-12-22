import { observeDispatch, treeEnded } from "./background-status.ts";
import { profileForcesNativePeers, profilePeerGate, readActiveProfile, type ActiveModelProfile } from './policy/profile-runtime.ts';
import { resolveAssist, type ResolvedAssistFlags } from "./assist-profile.ts";
import { randomUUID } from "node:crypto";
import { beginExecutionEvidence, finishExecutionEvidence } from "./execution-evidence.ts";
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { TIMEOUT_MS } from "../lib/coms-core.ts";
import { comsRequiredRefusal, explicitComsRefusal, policyRoute, resolveDispatchBackend } from "./backend-policy.js";
import { monitorKeyForAgent } from "./monitor-control.ts";
import { normalizeAgentInput, safeAgentKey, safePathWithin } from "./helpers.ts";
import { prepareNativeRun } from "./dispatch-native-prepare.ts";
import { currentDurableLocalRole } from "./durable-local-role-context.ts";
import { effectiveProcessStage, processPreEffectGate } from "./process-obligations.ts";
import { runPreparedNative } from "./dispatch-native-spawn.ts";
import { currentRecoveryAttempt } from "./no-progress.ts";
import { completeNativeRun } from "./dispatch-native-complete.ts";
import type { TaskResumeInput } from "./task-resume-contract.ts";
import { dispatchAccess, isInspectionAccess, type DispatchAccess } from "./dispatch-access.ts";
import { carryRetryAdmission } from "./goal-retry.ts";
import { peerNameMatches, readOnlyRestartGuidance } from "../../agent-fleet/scripts/lib/peer-launch.ts";
import { comsAuthor, selfAuthoredPaths } from "./review-closure.ts";
import { isReviewPersona } from "./run-budget.js";
import type {
	DispatchInputArtifactPreview,
	NativeBackend,
	NativeDispatchDeps,
	NativeDispatchResult,
	NativeDispatchState,
	NativeRunBase,
} from "./dispatch-native-types.ts";

interface NativeDispatchArgs {
	agentName: string;
	task: string;
	ctx: ExtensionContext;
	inputArtifacts: DispatchInputArtifactPreview[];
	scopeGlobs: string[];
	watchdogParam?: boolean;
	requestedBackend: NativeBackend;
	resumeRequested: boolean;
	resumeContract?: Omit<TaskResumeInput, "previous">;
	access?: DispatchAccess;
	/** The task revision basis (revisionScopes); [] at a root repository. */
	revisionScopes?: string[];
	assistSnapshot: ResolvedAssistFlags;
	activeProfileSnapshot?: ActiveModelProfile;
}

function missingOrRunning(deps: NativeDispatchDeps, agentName: string): NativeDispatchResult | NativeDispatchState {
	const state = deps.getAgentState(normalizeAgentInput(agentName));
	if (!state) {
		return {
			output: `Agent "${agentName}" not found. Available: ${deps.listAgentStates().map(item => deps.displayName(item.def.name)).join(", ")}`,
			exitCode: 1,
			elapsed: 0,
		};
	}
	if (state.status === "running") {
		return {
			output: `Busy refusal: agent "${deps.displayName(state.def.name)}" is already running. Nothing was started, queued, retried, or charged; re-invoke explicitly after it is idle.`,
			exitCode: 1,
			elapsed: 0,
		};
	}
	return state;
}

function beginNativeRun(deps: NativeDispatchDeps, state: NativeDispatchState, args: NativeDispatchArgs, dispatchId = randomUUID()): NativeRunBase {
	const { task, ctx, inputArtifacts, scopeGlobs, watchdogParam } = args;
	const sessionDir = deps.getSessionDir();
	const durableOwner = currentDurableLocalRole();
	const recovery = durableOwner ? currentRecoveryAttempt() : undefined;
	const evidenceDir = beginExecutionEvidence(sessionDir, dispatchId, {
		agent: state.def.name, task, scope: scopeGlobs, backendRequested: args.requestedBackend,
		...(durableOwner && recovery ? { durableSubmission: {
			requestId: durableOwner.requestId, taskId: durableOwner.taskId, inputRevision: durableOwner.inputRevision,
			operationId: recovery.operationId, attemptId: recovery.attemptId,
		} } : {}),
	}, inputArtifacts);
	state.status = "running";
	state.task = task;
	state.lastScope = [...scopeGlobs];
	state.toolCount = 0;
	state.messageCount = 0;
	state.elapsed = 0;
	state.lastWork = "";
	state.lastBackend = undefined;
	state.comsPeerModel = undefined;
	state.runCount++;
	state.killedByOperator = false;
	state.restarting = false;
	deps.flushTimelineStore(state);
	state.timeline = [];
	state.dispatchId = dispatchId;
	const transcriptPath = safePathWithin(sessionDir, "transcripts", `${safeAgentKey(state.def.name)}-${dispatchId}.jsonl`);
	state.transcriptStore = deps.createTranscriptStore(transcriptPath);
	state.delegationsWatcher?.close();
	state.delegationsWatcher = undefined;
	state.delegations = undefined;
	deps.updateWidget();

	const histEntry = deps.executionHistory.start("agent", deps.displayName(state.def.name));
	state.histEntry = histEntry;
	const agentKey = safeAgentKey(state.def.name);
	const runNumber = state.runCount;
	const monitorKey = monitorKeyForAgent(state.def.name, dispatchId);
	const monitorStart = deps.startMonitorChild({
		key: monitorKey,
		id: `run-${dispatchId}`,
		generation: 1,
		specialist: agentKey,
	}, process.env);
	const startTime = Date.now();
	state.timer = setInterval(() => {
		state.elapsed = Date.now() - startTime;
		deps.updateWidget();
	}, 1000);

	const finishRun = async (output: string, exitCode: number, options?: { idle?: boolean; pending?: boolean; notice?: string }): Promise<NativeDispatchResult> => {
		await monitorStart?.then(task => deps.finalizeMonitorChild(
			task,
			output,
			options?.pending ? "blocked" : exitCode === 0 ? "completed" : "failed",
		));
		clearInterval(state.timer);
		state.elapsed = Date.now() - startTime;
		state.status = options?.idle ? "idle" : exitCode === 0 ? "done" : "error";
		state.lastWork = output.split("\n").filter(line => line.trim()).pop() || "";
		if (output.trim()) deps.appendTimelineText(state, "text", output);
		deps.updateWidget();
		state.zoomRender?.(true);
		deps.executionHistory.end(histEntry, state.status);
		if (options?.notice) ctx.ui.notify(options.notice, state.status === "done" || state.status === "idle" ? "info" : "error");
		const onTerminate = state.onTerminate;
		state.onTerminate = undefined;
		onTerminate?.();
		return { dispatchId, transcriptPath, output, exitCode, elapsed: state.elapsed, ...(options?.pending ? { pending: true } : {}) };
	};

	return {
		access: args.access,
		trace: deps.traceNative?.(dispatchId, agentKey),
		dispatchId, transcriptPath, sessionDir, evidenceDir, deps, state, ctx, task, inputArtifacts, scopeGlobs, revisionScopes: args.revisionScopes ?? [], watchdogParam, launchIdentity:deps.launchIdentity?.(),
		key: normalizeAgentInput(args.agentName),
		personaKey: state.def.name.toLowerCase(),
		agentKey, runNumber, histEntry, monitorKey, monitorStart, startTime,
		assistSnapshot: args.assistSnapshot,
		activeProfileSnapshot: args.activeProfileSnapshot,
		finishRun,
	};
}

async function routeDispatch(run: NativeRunBase, requestedBackend: NativeBackend): Promise<NativeDispatchResult | null> {
	const { deps, state, task, ctx, inputArtifacts, scopeGlobs, personaKey, monitorKey, startTime, histEntry } = run;
	const livePeerNames = () => deps.isComsReady() && deps.getIdentity() ? deps.peersInScope().map(entry => entry.name) : [];
	// A routing refusal launches nothing (no child, no peer message): an explicit no-launch fact, so recovery
	// records it as "not started" and a corrected backend or peer is a fresh admission, never an unknown effect.
	const notStarted = async (text: string) => ({ ...await run.finishRun(text, 1), lifecycle: { launched: false, closeSeen: false } });
	const comsProject = (): string | undefined => { const project = (deps.getIdentity() as { project?: unknown } | null | undefined)?.project; return typeof project === "string" ? project : undefined; };
	const isolationRequired = run.assistSnapshot['write-isolation'];
	const inspection = isInspectionAccess(run.access);
	// Researcher and reviewer: a coms route is admitted only to a peer that declares enforced read-only tools (D3).
	const readOnlyRole = run.access?.writable === false;
	const processState = deps.getProcessState?.();
	const confirmationRequired = !!processState && effectiveProcessStage(processState, "confirmation");
	if (confirmationRequired) {
		const gate = processPreEffectGate(processState!, "child", personaKey);
		if (gate) return notStarted(gate.message);
		if (requestedBackend === "coms") return notStarted("Confirmation-required stage production needs a guarded native child; coms has no exact effect binding.");
	}
	const forceNative = (!!currentDurableLocalRole() && requestedBackend !== "coms") || (readOnlyRole && !inspection) || run.access?.reviewMode === "run-checks" || confirmationRequired || isolationRequired || (run.activeProfileSnapshot ? profileForcesNativePeers(run.activeProfileSnapshot) : false);
	if (isolationRequired && requestedBackend === "coms") return notStarted("Write isolation is native-only; coms dispatch refused because remote isolation cannot be claimed.");
	if (forceNative && requestedBackend === 'coms') return notStarted('Active model profile requires native execution; coms dispatch refused.');
	const dispatchPolicy = forceNative ? { default: 'native', grace_s: 0, substitutions: {} } : deps.getDispatchPolicy();
	let route: any = resolveDispatchBackend({ agentName: state.def.name, policy: dispatchPolicy, livePeerNames: livePeerNames(), requestedBackend });
	if (route.backend === "invalid") return notStarted(`Invalid dispatch backend "${route.requestedBackend}". Expected auto|native|coms.`);
	if (route.backend === "coms-unavailable") return notStarted(explicitComsRefusal(deps.displayName(state.def.name), route.peerName, comsProject(), readOnlyRole));
	if (route.backend === "await-coms") {
		const graceS = route.grace_s;
		const deadline = Date.now() + graceS * 1000;
		state.lastWork = `waiting for coms peer (≤${graceS}s)...`;
		deps.updateWidget();
		while (Date.now() < deadline && route.backend !== "coms") {
			await new Promise(resolve => setTimeout(resolve, 1000));
			route = resolveDispatchBackend({ agentName: state.def.name, policy: dispatchPolicy, livePeerNames: livePeerNames(), requestedBackend });
		}
		if (route.backend !== "coms") return notStarted(comsRequiredRefusal(deps.displayName(state.def.name), graceS, policyRoute(dispatchPolicy, state.def.name)?.peer, comsProject(), readOnlyRole));
	}
	if (route.backend === "native" && route.comsMissedNotice && !deps.wasComsMissNotified(personaKey)) {
		deps.markComsMissNotified(personaKey);
		ctx.ui.notify(route.comsMissedNotice, "warning");
	}
	if (route.backend === "coms") {
		const peer = deps.peersInScope().find(entry => peerNameMatches(String(route.peerName), entry.name));
		const enforcedReadOnly = (peer as { read_only?: boolean } | undefined)?.read_only === true;
		const readOnlyRefusal = readOnlyRole && !enforcedReadOnly
			? `${deps.displayName(state.def.name)} is a read-only role; coms peer "${route.peerName}" does not declare enforced read-only tools, so it cannot take this assignment. Nothing was started. ${readOnlyRestartGuidance(String(route.peerName), comsProject(), peer?.model)}; then the dispatch can be repeated.`
			: null;
		// Self-review is decided before the run (plan task 5): a peer address that authored a file
		// in this review's scope could not close it, whatever its session. The post-run check stays.
		const selfAuthored = !readOnlyRefusal && isReviewPersona(state.def.name)
			? selfAuthoredPaths(processState?.changeAuthors, comsAuthor({ address: String(route.peerName) }), scopeGlobs)
			: [];
		const selfReviewRefusal = selfAuthored.length
			? `Self-review refused before start (review_self_authored): coms peer "${route.peerName}" authored ${selfAuthored.slice(0, 12).join(", ")}${selfAuthored.length > 12 ? " …" : ""} in this review's scope, and the author of reviewed work cannot approve it.`
			: null;
		const gateRefusal = readOnlyRefusal ?? selfReviewRefusal;
		const profileRefusal = gateRefusal ? { content: [{ type: "text" as const, text: gateRefusal }] } : run.activeProfileSnapshot ? profilePeerGate({ peerModel: peer?.model, targetResolved: !!peer }, run.activeProfileSnapshot) : null;
		if (profileRefusal) {
			const allowNativeFallback = !route.explicit && (policyRoute(dispatchPolicy, personaKey)?.fallback ?? "native") !== "none";
			// Refused before any launch: a corrected backend or peer is a fresh admission, not a retry.
			if (!allowNativeFallback && selfReviewRefusal) return notStarted(`${selfReviewRefusal} Dispatch the reviewer with backend: native, or route it to a peer that changed none of these files.`);
			if (!allowNativeFallback) return notStarted(profileRefusal.content[0].text);
			if (selfReviewRefusal) ctx.ui.notify(`${selfReviewRefusal} An independent native reviewer runs instead.`, "warning");
			else if (!deps.wasComsMissNotified(personaKey)) {
				deps.markComsMissNotified(personaKey);
				ctx.ui.notify(profileRefusal.content[0].text, "warning");
			}
		} else {
			void deps.registerMonitorWaitOnly(monitorKey, state);
			const allowNativeFallback = !route.explicit && (policyRoute(dispatchPolicy, personaKey)?.fallback ?? "native") !== "none";
			const timeoutMs = route.timeout_s ? route.timeout_s * 1000 : TIMEOUT_MS;
			const comsResult = await deps.dispatchViaComs(state, task, route.peerName, timeoutMs, allowNativeFallback, ctx, inputArtifacts, scopeGlobs, peer?.session_id);
			if (comsResult) {
				histEntry.name = `${deps.displayName(state.def.name)} (coms)`;
				return run.finishRun(comsResult.output, comsResult.exitCode, {
					idle: comsResult.abandoned || comsResult.pending,
					pending: comsResult.pending,
					notice: comsResult.abandoned
						? `${deps.displayName(state.def.name)} coms dispatch abandoned (the peer pane keeps running)`
						: comsResult.pending
							? `${deps.displayName(state.def.name)} coms dispatch is pending (the peer pane keeps running)`
							: `${deps.displayName(state.def.name)} ${comsResult.exitCode === 0 ? "done" : "error"} in ${Math.round((Date.now() - startTime) / 1000)}s (coms peer)`,
				});
			}
		}
	}
	state.lastBackend = "native";
	state.comsPeerModel = undefined;
	return null;
}

async function dispatchNative(deps: NativeDispatchDeps, args: Omit<NativeDispatchArgs, "assistSnapshot" | "activeProfileSnapshot">): Promise<NativeDispatchResult> {
	const activeProfileSnapshot = readActiveProfile();
	const assist = resolveAssist(activeProfileSnapshot?.profile.assist);
	const found = missingOrRunning(deps, args.agentName);
	if (!("def" in found)) return found;
	const access = (args.access || found.def.readOnly) ? dispatchAccess(found.def, args.access?.reviewMode) : undefined;
	if (args.access && (args.access.writable !== access?.writable || args.access.tools !== access?.tools || args.access.activeCheck !== access?.activeCheck)) {
		return { output: "Dispatch access changed before native admission.", exitCode: 1, elapsed: 0, lifecycle: { launched: false, closeSeen: false } };
	}
	// A parallel writer and a read-only active check are sandboxed whatever the profile says;
	// isolation forces native and refuses coms.
	// A Durable editor writes only inside its scope, enforced by the same OS sandbox.
	const isolate = deps.isolationRequested?.(args.agentName) === true || access?.activeCheck === true ||
		(!!currentDurableLocalRole() && access?.writable === true);
	const assistSnapshot = isolate ? { ...assist, "write-isolation": true } : assist;
	const effectiveArgs: NativeDispatchArgs = { ...args, activeProfileSnapshot, assistSnapshot };
	const durableOwner = currentDurableLocalRole();
	const dispatchId = randomUUID();
	if (durableOwner) {
		const recovery = currentRecoveryAttempt();
		const bound = recovery?.taskId === durableOwner.taskId && recovery.toolCallId === durableOwner.toolCallId && recovery.bindDispatch(dispatchId);
		if (!bound) return { output: 'durable_reviewer_binding_unavailable: physical dispatch id was not bound to the reserved operation before effects. Nothing started.', exitCode: 1, elapsed: 0, lifecycle: { launched: false, closeSeen: false } };
	}
	const runAccess = access && { ...access, comsWriter: args.access?.comsWriter };
	carryRetryAdmission(args.access, runAccess);
	const run = beginNativeRun(deps, found, { ...effectiveArgs, access: runAccess }, dispatchId);
	found.progress = {};
	durableOwner?.observe?.(() => observeDispatch(found, dispatchId));
	let enteredNative = false;
	const execute = async () => {
		const routed = await routeDispatch(run, args.requestedBackend);
		if (routed) return routed;
		const prepared = await prepareNativeRun(run, args.resumeRequested, args.resumeContract);
		if ("output" in prepared) return prepared;
		enteredNative = true;
		const outcome = await runPreparedNative(prepared);
		return { ...await completeNativeRun(prepared, outcome), sessionPath: prepared.agentSessionFile };
	};
	let result: NativeDispatchResult;
	try { result = await execute(); }
	catch (error) { result = await run.finishRun(`Dispatch exception: ${error instanceof Error ? error.stack : String(error)}`, 1); }
	durableOwner?.treeEnded?.(!enteredNative || treeEnded(result.lifecycle));
	run.trace?.finish(result);
	deps.flushTimelineStore(run.state);
	return finishExecutionEvidence(run.evidenceDir, result);
}

export function createDispatchNative(deps: NativeDispatchDeps) {
	return {
		dispatchAgent: (
			agentName: string,
			task: string,
			ctx: ExtensionContext,
			inputArtifacts: DispatchInputArtifactPreview[] = [],
			scopeGlobs: string[] = [],
			watchdogParam?: boolean,
			requestedBackend: NativeBackend = "auto",
			resumeRequested = false,
			resumeContract?: Omit<TaskResumeInput, "previous">,
			revisionScopes: string[] = [],
			access?: DispatchAccess,
		) => dispatchNative(deps, { agentName, task, ctx, inputArtifacts, scopeGlobs, watchdogParam, requestedBackend, resumeRequested, resumeContract, revisionScopes, access }),
	};
}
