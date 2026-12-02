import { dispatchAccess, isInspectionAccess, isTrackedAccess } from "./dispatch-access.ts";
import {createCodexBootstrapControls} from './codex-bootstrap.ts';
import {homedir} from 'node:os';
import { privateDeclarationHash, type PrivateProofUse } from './private-config-review.ts';
import { registerDiscoveryHub, configureDiscoveryHub, resetDiscoveryHub, discoveryHubEnabled, discoveryManagedReadbackAllowed, prepareDiscoveryNative } from './file-discovery/hub.ts';
import { registerDamageGuardHub, configureDamageGuardHub, resetDamageGuardHub, acceptDamageGuardInput, prepareDamageGuardNative, damageGuardNativeRegistrationReady } from './damage-guard-hub.ts';
import { bindSemanticScope } from '../lib/semantic-approval.ts';
import { registerAgenticHub, configureAgenticHub, agenticHubEnabled, agenticHubRuntime, resetAgenticHub } from './agentic-hub.ts';
import {worktreeConsumerService} from '../lib/system1/worktree-service.ts';
import { loadSystem1Snapshot } from "../lib/system1/config-loader.js";
import { normalizeSystem1Config } from "../lib/system1/config-v2.js";
import { registerDispatchTriage } from "./tools/dispatch-triage.ts";
import { createTriageRuntime } from "./dispatch-triage-runtime.ts";
import { type TriageConfig, type TriageInput } from "./dispatch-triage-contract.ts";
import { loadTaskTriageConfig } from "./task-triage-config.ts";
import { TASK_TRIAGE_MODEL } from "./task-triage-contract.ts";
import type { JevTransport } from "../lib/system1/jev.ts";
import { createTaskTriageRuntime, evaluatedTaskTriageInputChanged, TASK_TRIAGE_RUNTIME_ENTRY } from "./task-triage-runtime.ts";
import { adoptTaskTriageState, applyTaskTriageAdditions, recoverTaskTriageProcessState } from "./task-triage-obligations.ts";
import { confirmTaskTriageAction, confirmTaskTriageWaiver, consumeActionGrant, taskTriageActionAuditRecord, type TaskTriageActionObservation } from "./task-triage-authorization.ts";
import { registerTaskTriageRecover } from "./commands/task-triage-recover.ts";
import { registerTaskTriageWaiver } from "./commands/task-triage-waive.ts";
import { createCommunicationStore } from "./system1-communication-store.ts";
import { openSystem1Communication } from "./ui/system1-communication.ts";
import { registerRetry } from "./commands/retry.ts";
import { createHash } from "node:crypto";
import { loadProactiveConfig, isCaptureEnabled } from "./proactive-config.ts";
import { createProactiveRuntime, createHubCapture, composeHubProactive } from "./proactive-runtime.ts";
import type { ProactiveConfig } from "./proactive-types.ts";
import { registerRecover, runRecoverCommand } from "./commands/recover.ts";
import { withDurableLocalRole } from './durable-local-role-context.ts';
import { prepareDurableContinuation, reserveDurableSuccessor } from './durable-role-attempt.ts';
import { createRecoveryContinuation } from './recovery-continuation.ts';
import { effectiveProcessStage } from './process-obligations.ts';
import { registerRecoverTask } from './tools/recover-task.ts';
import { createNoProgressGuard, processRecoveryAttempts } from "./no-progress.ts";
import { renderNextInvocation, renderRecoverCommands } from './recover-policy.ts';
import { closeEvidenceSession, pruneEvidenceSessions } from "./execution-evidence.ts";
import { hasExplicitDispatcher, dispatcherSelection, type ModelProfiles } from './config/model-profiles.ts';
import { createProfileActivation } from './policy/profile-activation.ts';
import { readActiveProfile, profileWorkInFlight, withProfileWork, assertProfileModel, profileForcesNativePeers, profilePeerGate } from './policy/profile-runtime.ts';
import { resolveAssist } from './assist-profile.ts';
import { registerFilesystemTool, FILESYSTEM_POLICY_ROOTS_ENV } from './filesystem-tool.ts';
/** Agent Hub composition root: constructs mutable state, contexts, registrars, and ordered lifecycle ports. */

import type { AgentDef, AgentState, ResearchState } from "./types.ts";
import { DEFAULT_OVERRIDES, parseAgentTeamOverrides, type AgentTeamOverrides } from "./config/overrides.ts";
import { loadAgentConfiguration } from "./config/agents.ts";
import type { DispatchAgentParams } from './tools/context.ts';
import { isReviewerRole, isResearcherRole, roleDefinitionNotice, ROLE_NAMES, type IgnoredDefinition, type RoleName } from "./config/roles.ts";
import { PRACTICE_IDS } from "./config/practices.ts";
import { abbrevThinking, displayName, extractAskUserQuestions, extractNeedsResearch, resolveDelegateExtension, resolveThinkingLevel } from "./presentation.ts";
import { MAX_LIVE_ENTRY_CHARS, appendTimelineEvent, appendTimelineText, flushTimelineStore } from "./timeline.ts";
import type { ExtensionAPI, ExtensionContext, Theme } from "@mariozechner/pi-coding-agent";
import { DynamicBorder, getMarkdownTheme as getPiMdTheme, copyToClipboard } from "@mariozechner/pi-coding-agent";
import {
	Text, Box, Container, Spacer, Markdown, matchesKey, Key,
	type AutocompleteItem, truncateToWidth, visibleWidth,
} from "@mariozechner/pi-tui";
import { spawn, type ChildProcess } from "child_process";
import { spawnPiAgent, spawnPiAgentWithModelFallback, killPiTree, type Termination } from "./spawn.ts";
import { fenceOperatorCancel } from "./drift-runtime.ts";
import { researchTerminationOutcome, researchWatchdogSpawnOptions } from "./research-watchdog.ts";
import { composeFleetFooterHint, renderHubFooterLeft } from "./footer.ts";
import { HARNESS_VERSION, registerVersionStatus } from "./version.ts";
import { cancelLocalOwnedProcess, cancelLocalWaitOnly, monitorKeyForAgent } from "./monitor-control.ts";
import { createMonitorLifecycle } from "./monitor-lifecycle.ts";
import { createMonitorSessionBridge } from "./monitor-session-bridge.ts";
import {
	AGENT_ID_ENV, ASK_ENDPOINT_ENV, EXEMPTIONS_FILE_ENV,
	exemptionsFilePath, type AccessRequest,
} from "../lib/damage-control-shared.ts";
import { applyModelOverride, clampDelegateDepth, fallbackModelFor, isReadOnlyToolList, MAX_DELEGATE_DEPTH, normalizeAgentInput, safeAgentKey, safePathWithin, taskFingerprint } from "./helpers.ts";
import { addTaskClockWait, basePersonaName, checkScopePersonaGate, createTaskClock, isReviewPersona, openTaskClock } from "./run-budget.js";
import { checkDocsLane, docsLaneNotice } from "./docs-lane.js";
import { confirmsExternalBlockerInChat, externalBlockerQuestionError } from "./external-blocker.js";
import { DEFAULT_RUN_HISTORY_KEEP, normalizeRunHistoryKeep } from "./run-namespace.js";
import { refreshTaskBrief } from "./task-brief.ts";
import { validateAssertionBatch } from "./assertion-ledger.js";
import { DEFAULT_PROVIDER_LIMITS, createProviderSemaphore, parseProviderLimits } from "./provider-semaphore.js";
import {
	PANE_PROMPT_TIMEOUT_MS,
	launchPeerInPane,
	peerReadyVerdict,
	unaddressedPeerSweep,
} from "../lib/spawned-peers.js";
import { contextPct, estimatePromptTokens, resolveContextWindow } from "./context-window.js";
import { DEFAULT_WATCHDOG_SETTING, WATCHDOG_SETTINGS, normalizeWatchdogSetting, resolveWatchdogActive } from "./drift-watchdog.js";
import { createWatchdogActivity, createTaskTriageActivity, type WatchdogActivity, type TaskTriageActivity } from "./system1-activity.ts";
import { createWatchdogSystem1Session, disposeWatchdogSystem1Session, readWatchdogSystem1Snapshot, type WatchdogSystem1Session } from "./system1-runtime.ts";
import { shouldExtractReturn } from "./return-extract.js";
import { crossCheck, deliveryDisposition, extractAssertionIds, parseDeliveredReturn } from "./return-contract.js";
import { checkScope, diffAgainst, revisionOf, revisionScopes, snapshotWorktree, worktreeRevision } from "./scope-gate.js";
import { validateEvidence } from "./evidence-rules.js";
import { comsRequiredRefusal, explicitComsRefusal, parseDispatchPolicy, policyRoute, resolveDispatchBackend } from "./backend-policy.js";
import { RETIRED_WORK_MODE_NOTICE, WORK_MODE_ENTRY_TYPE, sessionSavedInRetiredWorkMode, type WorkMode } from "./work-mode.ts";
import { registerAgentsList } from "./commands/agents-list.ts";
import { registerAgentsHistory } from "./commands/agents-history.ts";
import { registerAgentsKill } from "./commands/agents-kill.ts";
import { registerAgentsRestart } from "./commands/agents-restart.ts";
import { registerContextCommand } from "./commands/context-command.ts";
import { registerAudit } from "./commands/audit.ts";
import { registerConfig } from "./commands/config.ts";
import { showSessionAudit } from "./session-audit.ts";
import { createExecutionTrace, createNativeExecutionTrace, registerExecutionTrace, EXECUTION_TRACE_ENTRY } from "./execution-trace.ts";
import { beginRuntimeTrace } from "../lib/execution-trace.ts";
import { reportHubSyncTiming, startHubSyncTiming, stopHubSyncTiming, withHubSyncTiming } from "./sync-timing.ts";
import { buildWatchdogReport, buildProactiveReport, commandProactiveLabels, readProactiveReport, formatWatchdogStatus, readWatchdogEvents } from "./system1-report.ts";
import { createProcessState, normalizeProcessState, processAllowsPersona, processOpenObligations, evaluateProcessObligations, latestProcessState, processAuditRecord, processTaskIdentityConflicts, processPreEffectGate, missingProcessRoleRecoveryHints, activeAdditionRecoveryHints, taskTransitionRecoveryHint, taskTransitionPromptNotice, transitionToolDecision, latestPendingTaskTransition, nestedRepositoriesInUse, TASK_TRANSITION_ENTRY_TYPE, type ProcessObligationState, type ProcessVerdict } from "./process-obligations.ts";
import { registerHubReport } from "./commands/hub-report.ts";
import { registerHubTiming } from "./commands/hub-timing.ts";
import { registerZoom } from "./commands/zoom.ts";
import { registerDispatchPolicy } from "./commands/dispatch-policy.ts";
import { registerAgentModel } from "./commands/agent-model.ts";
import { registerAgentModelThinking } from "./commands/agent-model-thinking.ts";
import { registerModels } from "./commands/models.ts";
import { registerAgentModelsSubstitute } from "./commands/agent-models-substitute.ts";
import { registerWatchdog } from "./commands/watchdog.ts";
import { registerComs } from "./commands/coms.ts";
import { registerHandoff } from "./commands/handoff.ts";
import { registerCompound } from "./commands/compound.ts";
import { registerPoll } from "./commands/poll.ts";
import { registerDebate } from "./commands/debate.ts";
import type { CommandContext } from "./commands/context.ts";
import { presentAfPollCommand, runAfPoll, type AfPollHandleInput } from "./poll-command.ts";
import { hubPollWorkflowPorts } from "./poll-runtime.ts";
import { pollBlockWidget, POLL_PANEL_SELECT, registerPollPanel } from "./tools/poll-panel.ts";
import { presentAfDebateCommand, runAfDebate, type AfDebateHandleInput } from "./debate-command.ts";
import { hubDebateWorkflowPorts } from "./debate-runtime.ts";
import { DEBATE_PANEL_ROUNDS, DEBATE_PANEL_SELECT, debateBlockWidget, registerDebatePanel } from "./tools/debate-panel.ts";
import { registerDispatchAgent } from "./tools/dispatch-agent.ts";
import { registerSpawnResearch } from "./tools/spawn-research.ts";
import { registerRunFlow } from "./tools/run-flow.ts";
import { resolvePersona as resolveFlowPersona } from "../../agent-fleet/scripts/workflows/lib/personas.ts";
import { assertProfileModel as assertFlowProfileModel } from "../../agent-fleet/scripts/workflows/lib/model-profile.ts";
import { registerSetRiskScope } from "./tools/set-risk-scope.ts";
import { registerVerificationContract } from "./tools/verification-contract.ts";
import { registerComsTools } from "./tools/coms-tools.ts";
import { registerFleetTools } from "./tools/fleet-tools.ts";
import type { ToolContext } from "./tools/context.ts";
import { createToolExecutionOrchestration } from "./tools/execution-orchestration.ts";
import { latestPersistedCapabilityState, type ContextState, type PendingOperation } from "./capability-packs.ts";
import { contextPressureDiagnostic, createContextPressureState, pressureCapabilityState, transitionContextPressure, type ContextPressureState } from "./context-pressure.ts";
import { confirmationOutcome, capabilityConfirmationPack, capabilityConfirmationQuestion, type ConfirmableCapabilityPack } from "./capability-confirmation.ts";
import { confirmRecoverAction, confirmTaskContinuation, createReservedTaskIdentityReset } from "./recovery-authorization.ts";
import { requestRuntimeAsk } from "../ask-user-remote/runtime-ask.ts";
import { observeAskUserResults } from "../ask-user-remote/index.ts";
import {PermissionRelay,registerPermissionRelay,handlePermissionEnvelope} from './permission-relay.ts';
import { handleQuestionEnvelope, registerQuestionPeer, questionChannel } from "../ask-user-remote/questions.ts";
import { handleObservationEnvelope } from "../lib/coms-observation.ts";
import { handleInstructionReceipt } from "../lib/coms-instruction-receipts.ts";
import { buildHubPeerSpawnPlan, launchHubPeerInPane } from "./peer-spawn-plan.ts";
import { RESEARCH_TOOLS, createResearchRuntime, parseResearchHandle } from "./research/runtime.ts";
import { requireSafetyHarness, resolveSafetyHarness } from "./safety-routing.ts";
import { createAccessApprovalRouter } from "./access-approval.ts";
import { readdirSync, readFileSync, existsSync, unlinkSync, rmSync } from "fs";
import { herdrPaneId } from "../lib/herdr-presence.ts";
import { herdr as herdrApi, herdrAvailable } from "../lib/herdr-client.ts";
import {
	abbreviateModel,
	createComsPeer,
	hexFg,
	nowIso,
	readAllRegistryEntries,
	readAllRegistryEntriesAcrossProjects,
	type ComsIdentity,
	type RegistryEntry as ComsRegistryEntry,
	TIMEOUT_MS,
} from "../lib/coms-core.ts";
import { createGridUI } from "./ui/grid.ts";
import { createFleetSource } from "./ui/fleet-source.ts";
import { buildFleetRows } from "../lib/fleet-read-model.ts";
import { taskTriageRuntimeRows } from "../lib/fleet-dashboard-view.ts";
import { createFleetActions } from "./ui/fleet-actions.ts";
import { createDetailPanel } from "./ui/detail-panel.ts";
import { createFleetDashboard } from "./ui/fleet-dashboard.ts";
import { createContextBudgetUi } from "./ui/context-budget.ts";
import { createFleetConfigUi } from "../lib/fleet-config/ui.ts";
import { createPoolPresentation } from "./ui/pool.ts";
import { registerInputShortcuts } from "./input/shortcuts.ts";
import { createCompletionPresentation } from "./input/completions.ts";
import { createResearchControls } from "./research/controls.ts";
import { currentPiRuntimeVersion } from "./context-continuity-compat.ts";
import { createContextPressureLifecycle, createContextPressureRootState } from "./lifecycle/context-pressure.ts";
import { createTurnLifecycleHandlers, registerTurnPresence, registerTurnSettlement } from "./lifecycle/turn-handlers.ts";
import { createRunPromptDelivery } from "./lifecycle/run-prompt.ts";
import { createMonitorSession } from "./lifecycle/monitor-session.ts";
import { applySessionOverrides, registerSessionOrchestration, resetHubSession } from "./lifecycle/session-orchestration.ts";
import { openZoom, type TimelineEntry, type Zoomable } from "./ui/zoom.ts";
import { openHistory } from "./ui/history.ts";
import { createExecutionHistoryStore, type HistoryEntry } from "./ui/history-store.ts";
import { createHistoryProjectionMemo, projectCoordinationHistory } from "./history-projection.ts";
import { isTaskContinuation, latestAcceptedTaskInput, TASK_INPUT_ENTRY_TYPE, TASK_INPUT_MAX_CHARS } from "./task-continuation.ts";
import { registerOperatorWatchdog } from "./operator-watchdog.ts";
import type { DriftJudgeInput } from "./dispatch-coms.ts";
import { createDispatchComs, createDispatchNative, createDispatchObservability, type DelegationChild } from "./dispatch-core.ts";
import type { FleetRow } from "../lib/fleet-read-model.ts";
import { gridColumnsForSize } from "../lib/fleet-dashboard-ops.ts";
import { createFleetTranscriptStore } from "../lib/fleet-transcript-store.ts";
import type { ContextBudgetComponent } from "../lib/context-budget.ts";
import { buildHubSystemPrompt as assembleHubPrompt } from "./prompts/system-prompt.ts";
import type { HubPromptContext } from "./prompts/context.ts";
import { buildSessionStartNotice, createSessionFooter } from "./prompts/session-start.ts";
import { registerSessionStart } from "./session-start.ts";
import { createHubStateContext } from "./context/hub-state.ts";
import { createAgentStateFactory } from "./context/agent-state.ts";
import { createBudgetContext, createSessionTotals, freshTurnReport, type TurnReport } from "./context/budgets.ts";
import { createAssertionsArtifactsContext, type Assertion, type InputArtifactPreview } from "./context/assertions-artifacts.ts";
import { ASSERTION_LEDGER_ENTRY, assertionLedgerSnapshot, bootstrapLegacyAssertionLedger, restoreAssertionLedger } from "./context/assertion-journal.ts";
import { createGoalController, createGoalLoop, createGoalStore, goalAfterLedgerChange, goalProposalSource, isLiveGoal, operatorPause, type GoalLoopState, type GoalTaskBegin, type GoalTaskBegun } from "./goal-runtime.ts";
import { GOAL_TRANSITION_ENTRY, GOAL_TRANSITION_SCHEMA, parseGoalTransition, projectTaskTransition, type GoalTransition } from "./goal-transition.ts";
import { registerGoalTools } from "./tools/goal.ts";
import { goalRequestText, registerGoalCommand } from "./commands/goal.ts";
import { evaluateGoal, goalFingerprint, type GoalEvaluation, type GoalRecord } from "./goal.ts";
import { goalRetryInstruction, recoveryHold } from "./goal-retry.ts";
import { goalHeaderBadge, goalOpenSummary, type GoalViewModel } from "../lib/goal-view.ts";
import { createModelPolicy } from "./policy/models.ts";
import { createRosterPolicy } from "./policy/roster.ts";
import { createWorkModePolicy } from "./policy/work-mode.ts";
import { catalogSnapshot, latestPersistedToolCatalog, toolCatalogNotice, TOOL_CATALOG_ENTRY_TYPE, type ToolCatalogDelta } from "./tool-catalog-state.ts";
import { createToolCatalogRuntime } from "./tool-catalog-runtime.ts";
import { createUnknownToolCounter, latestPersistedUnknownToolCounter, observeUnknownToolCalls, restoreUnknownToolCounter, unknownToolNotice, UNKNOWN_TOOL_COUNTER_ENTRY_TYPE } from "./unknown-tool-counter.ts";
import { buildProjectDocsProtocol, buildProjectRulesProtocol, nativeResearchSystemPrompt } from "../lib/context-budget-child-prompt.ts";
import { join, resolve } from "path";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// ── Extension ────────────────────────────────────

const CONTEXT_WARN_THRESHOLD = 70;

/**
 * Test-only transport seam for real-Pi acceptance. With the offline guard,
 * the normal shared System 1 service uses deterministic wire responses rather
 * than HTTPS; config, readiness, adapter, deadlines and consumers remain real.
 * A profile alone cannot activate this seam outside the guarded test process.
 */
let taskTriageFakeInstances = 0;
function resolveTaskTriageTestTransport(): JevTransport | undefined {
	const profile = process.env.AGENT_HUB_TASK_TRIAGE_FAKE;
	const guard = `--import=${fileURLToPath(new URL("../../../bin/test/helpers/system1-no-network.js", import.meta.url))}`;
	if (!profile || process.env.PI_OFFLINE !== "1" || !process.env.NODE_OPTIONS?.split(/\s+/).includes(guard)) return undefined;
	const hot = profile === "security" ? "security_change" : profile === "wide" ? "wide_change" : profile === "irreversible" ? "irreversible_execution" : null;
	if (!hot && profile !== "plain" && profile !== "timeout" && profile !== "context-safe") return undefined;
	const instanceId = ++taskTriageFakeInstances;
	return async request => {
		const wire = JSON.parse(request.body.toString("utf8"));
		const recordPath = process.env.AGENT_HUB_TASK_TRIAGE_FAKE_RECORD;
		if (recordPath) {
			try { fs.appendFileSync(recordPath, JSON.stringify({ at: Date.now(), profile, instanceId, pid: process.pid, questions: Object.keys(wire.questions), stateFingerprint: createHash("sha256").update(JSON.stringify(wire.state)).digest("hex"), questionFingerprint: createHash("sha256").update(JSON.stringify(wire.questions)).digest("hex"), stack: (new Error("fake-transport").stack ?? "").split("\n").slice(1, 6) }) + "\n"); } catch { /* evidence best-effort */ }
		}
        if(profile === "context-safe" && wire.questions.boundary && process.env.AGENT_HUB_CONTEXT_FAKE_DELAY_MS) {
            const delay=Number(process.env.AGENT_HUB_CONTEXT_FAKE_DELAY_MS);
            if(Number.isFinite(delay) && delay>0 && delay<=500) await new Promise(resolve=>setTimeout(resolve,delay));
        }
		if (profile === "timeout") {
			return new Promise((_, reject) => {
				if (request.signal.aborted) return reject(new Error("guarded fake transport deadline"));
				request.signal.addEventListener("abort", () => reject(new Error("guarded fake transport deadline")), { once: true });
			});
		}
		return { status: 200, headers: {}, body: JSON.stringify({ model: TASK_TRIAGE_MODEL,
			answers: Object.fromEntries(Object.keys(wire.questions).map(id => {
    if(profile === "context-safe" && (id === "boundary" || id === "retention")) {
     const choice=id === "boundary"?"safe":"active_step";
     const keys=id === "boundary"?["safe","unsafe","unknown"]:["standard","active_step","decisions","unknown"];
     return [id,{type:"choice",choice,confidence:0.95,probabilities:Object.fromEntries(keys.map(key=>[key,key===choice?0.95:0.05/(keys.length-1)]))}];
    }
    return [id,{type:"noul",noul:id === hot?0.95:0.05}];
   })),
			usage: { input_tokens: 1, output_tokens: 1 },
		}) };
	};
}

import { attachClipboardImages } from "./clipboard-images.ts";
import { createDurableEntry, type DurableTurnEvents, type SubmissionReadFactory } from "./durable-entry.ts";
import { DURABLE_FLEET_CALL_MS } from "./durable-read-channel.ts";
import { ATTACH_IMPORT_ENTRY, attachAlreadyImported, attachStateEntries } from "./attach-import.ts";
import type { OperatorView } from "../lib/operator-view.ts";

export default function (extensionApi: ExtensionAPI) { return registerHub(extensionApi); }
export function registerHub(extensionApi: ExtensionAPI, grant?: SubmissionReadFactory, hostScript?: string, persistBinding?: (binding:unknown)=>void, provideStats?: (get: ReturnType<typeof createDurableEntry>["stats"])=>void) {
	// One Durable request is one operator turn. The goal loop settles after it exactly as it
	// does after agent_settled, which a Durable Hub never emits (the UI's own agent takes no turn).
	let operatorRunStartedAt: number | undefined;
	const executionHistory = createExecutionHistoryStore();
	const durableGoalTurns: DurableTurnEvents = {
		display: () => refreshFleetUi?.(),
		// The turn ended without reading a message sent meanwhile: it is the human's next input, with all that implies.
		undelivered: (ctx, text) => { void handleHubInput({ type: "input", text, source: "interactive" }, ctx); },
		started: text => { goalLoop.agentStart(); goalLoop.requestStarted(text); },
		settled: (ctx, outcome) => {
			goalLoop.beginSettle(false);
			try {
				// Durable owns recovery: an unknown effect is never repeated by the goal.
				if (outcome.state === "effect_unknown") goalLoop.turnUnknown(ctx, "The last Durable request ended without a receipt, so its effect is unknown. Inspect it, close it with /hub-reconcile, then /af-goal resume.");
				// The host never started: the turn did nothing, and a follow-up would only meet the same failure.
				else if (outcome.failure === "host_not_started") goalLoop.turnUnknown(ctx, "The Durable Hub could not start its host for the last turn, so nothing ran. Fix what stops the host (see the Hub's error), then /af-goal resume.", "Hub goal paused: the Durable host did not start.");
				else goalLoop.settle(ctx, outcome.cancelled);
			} catch (error) { goalLoop.settleFailed(ctx, error); }
			finally { goalLoop.endSettle(); queueMicrotask(coms.dispatchReady); }
		},
	};
	const durable = process.env.AGENT_FLEET_HUB_DURABLE === "1"
		? createDurableEntry(extensionApi, async () => { await assessHubInput(); return buildHubSystemPrompt().systemPrompt; }, grant, hostScript, () => accessTaskIdentity(), persistBinding, () => durableFleetPhase(processState, evaluateProcessObligations(processState, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() })), () => DURABLE_FLEET_CALL_MS, () => sessionDir, durableGoalTurns, executionHistory)
		: undefined;
	if (durable) provideStats?.(durable.stats);
	const pi = durable?.api ?? extensionApi;
	pi.registerFlag("fleet-session", { description: "Reattach a Durable Hub session by id", type: "string" });
	// ── Embedded coms: identity CLI flags ──
	// Registered here (factory load time) so pi's CLI parser accepts them. Because
	// coms is EMBEDDED (one extension, not a second `-e`), these register exactly once.
	pi.registerFlag("name", { description: "Coms: override agent name (else frontmatter or auto-generated)", type: "string", default: undefined });
	pi.registerFlag("purpose", { description: "Coms: override agent purpose (else frontmatter description)", type: "string", default: undefined });
	pi.registerFlag("project", { description: "Coms: project namespace for peer discovery", type: "string", default: "default" });
	pi.registerFlag("color", { description: "Coms: hex color #RRGGBB (else frontmatter or palette fallback)", type: "string", default: undefined });
	pi.registerFlag("explicit", { description: "Coms: hide from auto-discovery; addressable only by exact name", type: "boolean", default: false });
	pi.registerFlag("solo", { description: "Run without the coms layer (fixed specialists + research only — `just fleet hub --solo`)", type: "boolean", default: false });
	pi.registerFlag("work-mode", { description: "Deprecated and ignored: the Hub has one operator work mode", type: "string", default: undefined });

	// ── Embedded coms: shared peer state ──
	let currentCtx: ExtensionContext | null = null;
	let refreshFleetUi = () => {};
 const permissionRelay=new PermissionRelay(()=>observationOwner(),()=>accessTaskIdentity());registerPermissionRelay(pi,permissionRelay);registerPermissionRelay(pi.events,permissionRelay);
 const codexControls=createCodexBootstrapControls(pi,{owner:()=>observationOwner(),context:()=>currentCtx,changed:()=>refreshFleetUi()});
 const connectionControl=codexControls.control;
 const refreshConnections=()=>{void codexControls.refresh();};
	const coms = createComsPeer({
		pi,
		getDeliveryOwner: () => durable?.comsOwner,
		getContext: () => currentCtx,
		instructionReceipts: true,
		submitDurableInstruction: durable?.submitInstruction,
		durableInstructionBusy: durable?.busy,
		onPeersChanged: () => refreshFleetUi(),
		handleCustomStream: (socket, envelope, buffered) => codexControls.control.handleStream(socket, envelope, buffered),
		handleCustomEnvelope: (socket, envelope) => {
   if(connectionControl.handle(socket,envelope))return true;
			if (handleObservationEnvelope(socket, envelope, {
				owner: observationOwner,
				session: () => currentCtx?.sessionManager,
				questions: () => { const owner = observationOwner(); return owner ? questionChannel.list(owner) : { status: 'stale' }; },
    permissions:()=>permissionRelay.summary(),
			})) return true;
			if (handleInstructionReceipt(envelope, socket, observationOwner, currentCtx?.sessionManager)) return true;
			if (handlePermissionEnvelope(socket,envelope,permissionRelay,observationOwner())) return true;
   if (handleQuestionEnvelope(socket, envelope)) return true;
			if (envelope.type !== "access_request") return false;
			void accessApprovalRouter.handle(socket, envelope as AccessRequest);
			return true;
		},
	});
	function observationOwner() { return coms.ready && coms.identity ? {
		project: coms.identity.project, peer: coms.identity.name,
		sessionId: coms.identity.session_id, startedAt: coms.identity.started_at,
	} : null; }
	const unregisterQuestions = registerQuestionPeer(() => coms.ready && coms.identity ? {
		project: coms.identity.project, peer: coms.identity.name,
		sessionId: coms.identity.session_id, startedAt: coms.identity.started_at,
	} : null);
	let identity: ComsIdentity | null = null;
	const peerCards = coms.peerCards;
	const pendingReplies = coms.pendingReplies;
	const inboundQueue = coms.inboundQueue;
	let comsReady = false;
	let monitorLifecycle: ReturnType<typeof createMonitorLifecycle> | null = null;
	let monitorHubId: string | null = null;
	let monitorTurnId: string | null = null;
	let monitorBridge: ReturnType<typeof createMonitorSessionBridge> | null = null;
	let monitorOwnerId: string | undefined;

	// ── Damage-control exemptions + access escalation state ──
	// exemptionsFile is the session-scoped shared exemptions file: /af-allow
	// session grants (via the co-loaded damage-control-continue) and approved
	// escalations land here, and spawned children read it through the
	// AGENT_HUB_EXEMPTIONS_FILE env plumbing.
	let exemptionsFile: string | null = null;
 const accessEpochs=new Map<string,string>();
 const accessTaskIdentity=()=>({taskId:noProgress.taskId(),inputRevision:crypto.createHash('sha256').update(JSON.stringify({task:hubTaskText ?? restoredTaskInput,revision:taskTriage?.current?.revision??''})).digest('hex')});
	const accessApprovalRouter = createAccessApprovalRouter({
  relay:permissionRelay,appendPermissionLog:entry=>pi.appendEntry('damage-permission-decision',entry),taskIdentity:accessTaskIdentity,currentChild:request=>accessEpochs.get(request.agent)===request.accessEpoch&&agentStates.get(request.agent)?.status==='running',
		traceBus: pi.events,
		getContext: () => currentCtx,
		getExemptionsFile: () => exemptionsFile,
		appendLog: (entry) => { pi.appendEntry("damage-control-log", entry); },
		now: nowIso,
	});

	const agentStates: Map<string, AgentState> = new Map();
	// Live-only research helpers, keyed by numeric id (handle `rN`). Visible in the
	// Fleet Dashboard (Alt+A) while running; evicted from this map on every terminal
	// outcome. Session/transcript/findings files and /af-agents-history survive.
	let researchStates: Map<number, ResearchState> = new Map();
	// Metadata only: prompt text is never retained by this ledger.
	let lastHubLedger: ContextBudgetComponent[] = [];
	let nextResearchId = 1;

	let researchPersonas: AgentDef[] = [];
	/** Agent files the Hub does not dispatch (decision D2) and roles with no definition. */
	let ignoredAgentDefinitions: IgnoredDefinition[] = [];
	let missingRoleDefinitions: RoleName[] = [];
	let allAgentDefs: AgentDef[] = [];
	/** Installed personas dispatch_agent may target: research personas use spawn_research, and
	 *  `kind: orchestrator` only documents the Hub role. */
	const dispatchableAgentDefs = (): AgentDef[] => allAgentDefs.filter(def => !["research", "orchestrator"].includes((def.kind || "").toLowerCase()));
	// Named model profiles from .pi/agents/model-profiles.yaml (validated at
	// session start) and the session-lifetime per-persona model overrides set by
	// /af-agent-model and /af-models (lowercase persona name → pi model spec). Overrides
	// reset on session_start; profiles make re-applying cheap.
	let modelProfiles: ModelProfiles = {};
	let modelProfileErrors: string[] = [];
	// Backend routing policy (.pi/agents/dispatch-policy.yaml): per dispatch, a
	// role whose route prefers coms is served by the live pool peer at the route's
	// `peer:` address instead of a native subagent spawn. Routes are keyed by role
	// (D11); read them through policyRoute(), which maps a parallel instance to its
	// role. Missing file → everything native (status quo).
	let dispatchPolicy: {
		default: string;
		grace_s: number;
		substitutions: Record<string, { peer?: string; prefer: string; fallback: string; timeout_s?: number }>;
	} = { default: "native", grace_s: 30, substitutions: {} };
	let dispatchPolicyWarnings: string[] = [];
	// One "coms peer missing → native" notice per role or instance per session.
	const comsMissNotified = new Set<string>();

	let gridCols = 2;
	let widgetCtx: any;
	let sessionDir = "";
	let contextWindow = 0;
	// Per-provider in-flight cap for the hub's OWN spawns (specialists and
	// research helpers, which the dispatcher can start in parallel). Delegate
	// children are gated by the same policy inside their parent's process. The
	// drift judge and the return extractor are deliberately NOT gated: both run
	// while a specialist holds a permit, so queueing them behind that specialist
	// would stall the very watchdog that is supposed to stop it.
	const providerSemaphore = createProviderSemaphore({
		...DEFAULT_PROVIDER_LIMITS,
		...parseProviderLimits(process.env.AGENT_HUB_PROVIDER_LIMITS),
	});
	/**
	 * pi's model registry as a plain lookup — the documented source for every
	 * model's window, and the same one the dispatcher's own window comes from.
	 */
	function modelWindowLookup(ctx: any): (provider: string, modelId: string) => any {
		return (provider, modelId) => ctx?.modelRegistry?.find?.(provider, modelId);
	}

	/** Say so when a run is about to wait on a provider permit, not just hang. */
	function notifyProviderQueue(model: string, label: string, ctx: any): void {
		const cap = providerSemaphore.limitFor(model);
		if (cap == null || providerSemaphore.inFlight(model) < cap) return;
		const ahead = providerSemaphore.queued(model) + 1;
		ctx?.ui?.notify(
			`${label}: queued — ${cap} requests already in flight on this provider (${ahead} waiting). ` +
			"Raise or disable the cap with AGENT_HUB_PROVIDER_LIMITS (e.g. custom=4, custom=off).",
			"info",
		);
	}

	let activeWritableDispatches = 0;
	let writableOverlapCounter = 0;
 function currentProcessRevision(scopes: readonly string[]): string {
  return currentCtx?.cwd ? revisionOf(currentCtx.cwd, [...scopes]) : "unavailable";
 }
 function privateProofUse(cwd = currentCtx?.cwd || process.cwd()): PrivateProofUse {
  return { cwd, taskId: noProgress.taskId(), sessionDir, declarationHash: privateDeclarationHash(assertions as any, hubTaskText), activeWriters: activeWritableDispatches, overlap: writableOverlapCounter };
 }
	let pendingHandoff: { target: string; token: string } | null = null;
	const hubStateCtx = createHubStateContext({
		getCurrentContext: () => currentCtx, setCurrentContext: value => { currentCtx = value; },
		getExemptionsFile: () => exemptionsFile, setExemptionsFile: value => { exemptionsFile = value; },
		getSessionDir: () => sessionDir, setSessionDir: value => { sessionDir = value; },
		getWidgetContext: () => widgetCtx, setWidgetContext: value => { widgetCtx = value; },
		getPendingHandoff: () => pendingHandoff, setPendingHandoff: value => { pendingHandoff = value; },
	});
	let userLanguage: string = DEFAULT_OVERRIDES.language;
	// Project rule folders from the overrides file's `rules:` key (repo-relative,
	// validated at session_start). Non-empty → every dispatched specialist gets a
	// "Project rules" prompt block; personas resolve the folders index-first (a
	// top-level README.md/index.md is a loading manifest) with recursive discovery
	// as the no-index fallback.
	let projectRulesDirs: string[] = [];
	// Project documentation entry points from the overrides file's `docs:` key
	// (repo-relative files or folders, validated at session_start). Non-empty →
	// dispatched specialists and research helpers get a "Project docs" prompt block.
	let projectDocsPaths: string[] = [];

	// Prompt blocks for the project's own rules (HOW — compliance) and docs
	// (WHAT/WHY — orientation). Rules discovery is index-first so a curated rule
	// tree (README manifest + session bundles) is honored instead of bulk-read;
	// the blind recursive find is only the no-index fallback. The validation duty
	// itself is written into the planning and independent-review practices.
	function buildRulesProtocol(): string {
		return buildProjectRulesProtocol(projectRulesDirs);
	}

	function buildDocsProtocol(): string {
		return buildProjectDocsProtocol(projectDocsPaths);
	}

	/** One canonical repository context file plus explicitly configured rule roots. */
	function specialistProjectPolicyPaths(cwd: string): string[] {
		const canonical = ["AGENTS.md", "CLAUDE.md"].find(candidate => existsSync(path.join(cwd, candidate)));
		return [...new Set([...(canonical ? [canonical] : []), ...projectRulesDirs])];
	}
	// The one supported safety harness. Every native specialist, researcher, and
	// nested delegate receives it; a missing harness refuses child dispatch.
	let safetyHarnessPath: string | null = null;
	// Resolved once at session_start: the delegate extension injected into
	// specialists that declare `subagents:` (null → delegation disabled).
	let delegateExtPath: string | null = null;
	// Per-tool deadline for read/grep/find/ls in research helpers/delegates. There is no
	// whole-run bound: the watchdog's silence rule stops a silent child (silence-clock.ts).
	let reconSearchTimeoutMs: number | null = 120_000;
	// ── Usage accounting (run-budget.js) ──
	// Dispatch/research counts and active time are visible accounting in /af-hub-report
	// and /af-audit, never continuation quotas or prompt/status-line content.
	// Turn counters reset in before_agent_start; task counters span the whole TASK
	// and are cleared only when a confirmed goal starts a new task, never by an
	// ordinary user message.
	let budgetOverrides: AgentTeamOverrides["budgetOverrides"] = {};
	let turnDispatchCount = 0;
	let turnResearchCount = 0;
	let taskDispatchCount = 0;
	let taskResearchCount = 0;
	// The task clock charges ACTIVE time only — turns that ran, minus the time the
	// dispatcher spent blocked on ask_user. Raw wall clock would bill the human's
	// lunch break, an overnight pause, and every long answer against the task.
	// The explicit clock state makes `active` authoritative: a stale timestamp can
	// never turn inter-turn idle time into task work.
	let taskClock = createTaskClock();
	// Review dispatches spent on this task (review-round cap).
	let taskReviewRounds = 0;
	// Correctness obligations persist for the current task and reset only when a
	// confirmed goal starts a new task.
	let processState = createProcessState();
	let taskTriage: ReturnType<typeof createTaskTriageRuntime> | null = null;
	let taskTriageTestTransportActive = false;
	let taskTriageActivity: TaskTriageActivity | null = null;
	let taskTriageConfigStatus: "active" | "off" | "invalid" = "off";
	let taskTriageConfigured = false;
	let processPersistenceBlocked = false;
	// Why the last tree restore did not finish, or null. Pi had already moved the leaf, so the
	// Hub's state may mix two branches: dependent effects stay refused until a restore succeeds.
	let treeRestoreFailure: string | null = null;
	// Why the switch to a confirmed new goal's task did not finish after its record was written, or null.
	// The record is authoritative: dependent effects stay refused until a resume or a tree move restores it.
	let goalSwitchFailure: string | null = null;
	let pendingTaskTransition = false;
	let transitionDiversions = 0;
	let transitionHintDelivered = false;
	let transitionBatchRefused = false;
	const processBlock = () => treeRestoreFailure ? { reason: "process_state_corrupt", message: `The Hub did not finish restoring its state from this branch of the session tree (${treeRestoreFailure}); dependent effects remain refused. Ask the human to move in the tree again or resume the session. Never edit session JSONL or reset obligations.` } : goalSwitchFailure ? { reason: "process_state_corrupt", message: `The Hub recorded a confirmed new goal and its task but did not finish switching to them (${goalSwitchFailure}); dependent effects remain refused. Ask the human to resume the session or move in the tree, which restores the new task from its record. Never edit session JSONL or reset obligations.` } : processPersistenceBlocked ? { reason: "process_state_corrupt", message: "Process persistence is blocked; dependent effects remain refused. Ask the human to run /af-task-triage-recover for a checked in-session append/readback; if it refuses, inspect or resume a valid session. Never edit session JSONL or reset obligations." } : pendingTaskTransition ? { reason: "task_transition_pending", message: taskTransitionRecoveryHint } : null;
	function durableFleetPhase(state: ProcessObligationState, verdict: ProcessVerdict) {
		const revision = state.acceptance.revision;
		const evidenceRef = verdict.obligations.acceptance.evidenceRef;
		return {
			phase: verdict.currentStage,
			...(verdict.accepted && !processBlock() && revision && revision !== "unavailable" && evidenceRef && evidenceRef === state.acceptance.evidenceRef
				? { acceptance: { revision, evidenceRef } } : {}),
		};
	}
	const persistProcessVerdict = (state: ProcessObligationState, verdict: ProcessVerdict) => {
		try { pi.appendEntry("agent-hub-process-state", processAuditRecord(state, verdict)); }
		catch { processPersistenceBlocked = true; return; }
		try { durable?.recordFleetPhase(durableFleetPhase(state, verdict)); }
		catch { /* Projection failure never changes the authoritative verdict. */ }
	};
	// Duplicate-dispatch guard: fingerprints of (agent, task) already dispatched
	// THIS turn. Auto-research resumes and /af-agents-restart call dispatchAgent
	// directly, so only real dispatcher tool calls are guarded.
	const turnDispatchFingerprints = new Set<string>();
	// ── External-blocker circuit breaker (external-blocker.js) ──
	// Set when a specialist reports it needs something outside the fleet's reach;
	// gates dispatch until a human confirms the current packet or a new task starts.
	let externalBlockers: { agent: string; what: string }[] = [];
	let externalBlockerAcknowledged = false;
	let externalBlockerMarker = "";
	function acknowledgeExternalBlocker() {
		externalBlockers = [];
		externalBlockerAcknowledged = true;
		externalBlockerMarker = "";
	}
	// Per-run artifact archive retention (run-namespace.js).
	let runHistoryKeep: number | null = DEFAULT_RUN_HISTORY_KEEP;
	// ── Drift watchdog (drift-watchdog.js) ──
	// Hub-wide setting from the overrides file, live-switchable via /af-watchdog;
	// per-agent overrides ("on"/"off") win over it, and a dispatch_agent
	// `watchdog` param wins over both.
	let watchdogSetting: string = DEFAULT_WATCHDOG_SETTING;
	let watchdogJudgeModel: string | null = null;
	let watchdogSystem1: WatchdogSystem1Session | null = null;
 const communicationStore = createCommunicationStore();
 let triageRuntime: ReturnType<typeof createTriageRuntime> | null = null;
	let proactiveRuntime: ReturnType<typeof createProactiveRuntime> | null = null;
	let system1Snapshot: ReturnType<typeof loadSystem1Snapshot> = normalizeSystem1Config(null);
	let proactiveConfig: ProactiveConfig | null = null;
	let proactiveHubDeliveries = 0;
	const proactiveReportInput = () => proactiveRuntime ? { records: proactiveRuntime.records, history: proactiveRuntime.findings.history, current: proactiveRuntime.findings.current, activity: proactiveRuntime.activity.live(), feedback: { hubDelivered: proactiveHubDeliveries, nativeDelivered: null } } : undefined;
	let hubTaskText: string | undefined;
	let restoredTaskInput: string | undefined;
	const hubCapture = createHubCapture({ root: () => currentCtx?.cwd || process.cwd(), task: () => hubTaskText, policyRoots:()=>sessionOverrides?.policyRoots });
	let watchdogActivity: WatchdogActivity | null = null;
	const watchdogAgentOverrides = new Map<string, "on" | "off">();
	// ── Per-turn cost report (/af-hub-report) ──
	let turnReport: TurnReport = freshTurnReport();
	let lastTurnReport: TurnReport | null = null;
	const sessionTotals = createSessionTotals();
	// Session-wide delegated-spend counter (tokens across all delegate children),
	// surfaced in the status line. Resets on session_start.
	let delegatedTokens = 0;

	const noProgress = createNoProgressGuard((type, data) => pi.appendEntry(type, data), processRecoveryAttempts());
	const executionTrace = createExecutionTrace({
		identity: () => ({ taskId: noProgress.taskId(), inputRevision: hubTaskText ?? "" }),
		persist: row => withHubSyncTiming('trace.persist', () => pi.appendEntry(EXECUTION_TRACE_ENTRY, row)),
	});
	registerExecutionTrace(pi, executionTrace);
	const taskTriageMetadata = () => {
		const current = taskTriage?.current;
		return { taskId: noProgress.taskId(), inputRevision: taskTriage?.inputRevision, configuredStatus: taskTriageConfigStatus,
			runtimeBlocks: [...(processPersistenceBlocked ? ["process_persistence_blocked" as const] : []), ...(pendingTaskTransition ? ["task_transition_pending" as const] : [])],
			assessment: current ? { taskId: current.taskId, evaluationId: current.evaluationId, inputRevision: current.revision, assessment: current.assessment } : undefined };
	};
	let taskIdentityReset: ReturnType<typeof createReservedTaskIdentityReset>;
	let unknownToolCounter = createUnknownToolCounter({ limit: 3 });
	const toolCatalogRuntime = createToolCatalogRuntime(catalogSnapshot("operator", []));
	let latestToolCatalogDelta: ToolCatalogDelta | null = null;
	let latestUnknownToolNotice = "";
	const seenUnknownToolCalls = new Set<string>();
	const resetUnknownToolCounterForCurrentTask = () => {
		unknownToolCounter.resetForNewTask(noProgress.taskId());
		seenUnknownToolCalls.clear();
		latestUnknownToolNotice = "";
	};
	const budgetCtx = createBudgetContext({
		getBudgetOverrides: () => budgetOverrides,
		getTurnDispatchCount: () => turnDispatchCount, setTurnDispatchCount: value => { turnDispatchCount = value; },
		getTurnResearchCount: () => turnResearchCount, setTurnResearchCount: value => { turnResearchCount = value; },
		resetNoProgress: (persistTaskIdentity) => noProgress.reset(persistTaskIdentity), resetUnknownToolCounter: resetUnknownToolCounterForCurrentTask,
		getTaskDispatchCount: () => taskDispatchCount, setTaskDispatchCount: value => { taskDispatchCount = value; },
		getTaskResearchCount: () => taskResearchCount, setTaskResearchCount: value => { taskResearchCount = value; },
		getTaskClock: () => taskClock, setTaskClock: value => { taskClock = value; },
		getTaskReviewRounds: () => taskReviewRounds, setTaskReviewRounds: value => { taskReviewRounds = value; },
		clearTurnDispatchFingerprints: () => turnDispatchFingerprints.clear(),
		clearTaskCapabilities: () => workModePolicy.resetCapabilities(),
		clearExternalBlockers: () => { externalBlockers = []; externalBlockerAcknowledged = false; externalBlockerMarker = ""; },
		resolveIncomingCapabilities: (acceptedUserInput = "") => { resolveIncomingCapabilities(acceptedUserInput, true); }, applyWorkModeTools: () => { applyWorkModeTools(); },
		getTurnReport: () => turnReport,
		getAuditContext: () => ({ cwd: identity?.cwd ?? currentCtx?.cwd, sessionId: identity?.session_id, project: identity?.project }),
		appendEntry: (type, data) => { pi.appendEntry(type, data); },
		executionHistory,
	});
	const {
		currentBudget, closeTurnActiveTime, resetTaskWindow,
		hubAuditIdentity, hubLocationSuffix,
	} = budgetCtx;
	taskIdentityReset = createReservedTaskIdentityReset(noProgress);

	// ── Verification Contract: assertion ledger (advisory) ──
	// Mutable ownership remains here; the extracted runtime receives explicit ports.
	let assertions: Assertion[] = [];
	// The journal the Hub restores from: the current branch, leaf to root. Sibling branches are
	// not authority (a linear session's branch is the whole file), so /tree and a resume after
	// /tree restore the state recorded on the branch the session is on.
	const journalEntries = (ctx: ExtensionContext): unknown[] => ctx.sessionManager.getBranch?.() ?? ctx.sessionManager.getEntries();
	/** The whole session file, every branch: read only for what is physical and session-wide, the retry grants already spent. */
	const sessionWideEntries = (ctx: ExtensionContext): unknown[] => ctx.sessionManager.getEntries();
	// The branch as it stood when a session start began: startup itself appends entries (a fresh
	// capability snapshot, the tool catalog), and those must not shadow what was saved.
	let restoreEntries: unknown[] | null = null;
	// Bumped on every restore from the journal; an answer to a question asked before does not count after.
	let journalGeneration = 0;
	// Capability snapshots are not written while a restore runs: a reset default must not become
	// the branch's latest state before the saved one is adopted.
	let capabilityPersistenceHeld = false;
	// The human-confirmed Hub goal over this ledger (docs/prds/PRD-af-goal.md); journaled like the ledger.
	const goalStore = createGoalStore({ append: (type, data) => pi.appendEntry(type, data), now: () => Date.now(), onChange: goal => {
		// Only the step that achieves it shows it; a restored achieved goal stays off screen.
		if (goal?.status === "achieved" && lastAdoptedGoal?.goalId === goal.goalId && lastAdoptedGoal.status !== "achieved") achievedGoalShown = goal.goalId;
		lastAdoptedGoal = goal; refreshGoalView();
	} });
	// An achieved goal stays on screen until the human next types something.
	let achievedGoalShown: string | null = null;
	let lastAdoptedGoal: GoalRecord | null = null;
	// Whether pause_goal is listed: only while a goal is held for the task.
	let goalToolsHeld = false;
	// False until session start has restored the session's own capability state. Before
	// that, refreshing capabilities would persist a fresh snapshot that the restore then
	// reads back, losing the saved packs and confirmations.
	let goalSessionReady = false;
	// The evaluated goal for painting; refreshed on goal, ledger and process changes and at turn end.
	let goalViewCache: { view: Omit<GoalViewModel, "elapsedMs">; confirmedAt: number } | null = null;
	// The task a goal proposal asked the ledger tools for (propose_goal on an empty ledger).
	let goalLeaseTaskId: string | null = null;
	// Why session start could not restore the ledger; shown while the ledger is empty.
	let ledgerRestoreDiagnostic: string | null = null;
	// Set while session start could not establish an authoritative task identity:
	// journaling a ledger then would bind it to (and persist) a non-authoritative ID.
	let ledgerPersistenceFence: string | null = null;
	/** The authoritative, task-bound journal record. Throws when the append fails. */
	function persistAssertionLedger(value: Assertion[]): void {
		if (ledgerPersistenceFence) throw new Error(ledgerPersistenceFence);
		// The first task has no reset event; without a saved identity a reload mints a
		// new task ID and the snapshot would be refused as foreign.
		noProgress.persistTaskIdentity();
		pi.appendEntry(ASSERTION_LEDGER_ENTRY, assertionLedgerSnapshot(noProgress.taskId(), value));
		ledgerRestoreDiagnostic = null;
	}
	/** Runs after the recovery guard established the authoritative task identity. */
	function restoreAssertionLedgerForSession(trusted: { recovery: boolean; identity: boolean }, branch: readonly unknown[]): string | null {
		assertions = []; ledgerRestoreDiagnostic = null; ledgerPersistenceFence = null;
		const next = "Re-declare the same sourced assertions with set_assertions for this same task; do not open a new task or reset.";
		if (!trusted.recovery || !trusted.identity) {
			const cause = !trusted.recovery ? "recovery history rejected" : "saved process state names a different task";
			ledgerPersistenceFence = `task identity not established at session start (${cause})`;
			ledgerRestoreDiagnostic = `The assertion ledger was not restored because the task identity could not be established (${cause}). Ledger changes are refused until the session's recovery entries are repaired and the session is resumed; do not re-declare under this identity, open a new task or reset.`;
			return ledgerRestoreDiagnostic;
		}
		// The current leaf only (read through the latest goal transition): sibling branches and summarized model context are not authority.
		const restored = restoreAssertionLedger(branch, noProgress.taskId());
		if (restored.status !== "none") { assertions = restored.assertions; ledgerRestoreDiagnostic = restored.diagnostic ?? null; return ledgerRestoreDiagnostic; }
		const legacy = bootstrapLegacyAssertionLedger(branch);
		if (legacy.status === "bootstrapped") {
			try { persistAssertionLedger(legacy.assertions); assertions = legacy.assertions; return legacy.diagnostic ?? null; }
			catch { ledgerRestoreDiagnostic = `Migrated assertion declarations could not be saved to the session journal, so they were not adopted. ${next}`; return ledgerRestoreDiagnostic; }
		}
		ledgerRestoreDiagnostic = legacy.diagnostic ?? null;
		return ledgerRestoreDiagnostic;
	}
	const assertionsArtifactsCtx = createAssertionsArtifactsContext({
		getAssertions: () => assertions,
		getSessionDir: () => sessionDir,
		getRunHistoryKeep: () => runHistoryKeep,
		setStatus: (key, value) => { widgetCtx?.ui?.setStatus(key, value); },
		getTaskBriefPath: () => currentTaskBrief(),
	});

	// ── Parallel writers (plan B, phase 4): who writes where, and who is sandboxed ──
	const activeWriters = new Map<number, { agent: string; scope: string[]; isolated: boolean }>();
	const isolatedWriterAgents = new Set<string>();
	let writerSequence = 0;

	// ── Task brief: the shared record every delegated agent reads (plan B, phase 3) ──
	type BriefEntry = { agent: string; kind: "specialist" | "research"; task: string; scope: string[]; researchId?: number };
	let briefLog: { taskId: string; entries: BriefEntry[] } = { taskId: "", entries: [] };
	const briefEntries = (): BriefEntry[] => {
		const id = noProgress.taskId();
		if (briefLog.taskId !== id) briefLog = { taskId: id, entries: [] };
		return briefLog.entries;
	};
	function recordDelegation(entry: BriefEntry): void {
		const entries = briefEntries();
		entries.push({ ...entry, task: entry.task.slice(0, 1000), scope: entry.scope.slice(0, 32) });
		if (entries.length > 40) entries.splice(0, entries.length - 40);
	}
	function currentTaskBrief(): string | null {
		if (!sessionDir) return null;
		try {
			return refreshTaskBrief(artifactsRoot(), {
				taskId: noProgress.taskId(), risk: processState.risk, scope: processState.scope,
				requirements: assertions.map(a => ({ id: a.id, status: a.status, text: a.text, source: a.source })),
				delegations: briefEntries().map(entry => ({
					...entry,
					status: entry.kind === "research"
						? (researchStates.get(entry.researchId ?? -1)?.status ?? "finished")
						: (agentStates.get(entry.agent.toLowerCase())?.status ?? "finished"),
				})),
			});
		} catch { return null; }
	}
	const {
		persistAssertions, assertionStatusLine, renderAssertionLedgerLines, renderAssertionLedgerText,
		updateAssertionStatus, artifactsRoot, ensureArtifactsLayout, archivePreviousRun,
		loadInputArtifacts, appendInputArtifacts, writeRunArtifact, evidencePathExists,
		listArtifactFiles, renderArtifactIndexText, appendMachineHandoffSections,
	} = assertionsArtifactsCtx;

	const modelPolicy = createModelPolicy<AgentDef>({
		getAllDefs: () => allAgentDefs,
		getActiveDef: name => agentStates.get(name)?.def,
		getResearchDefs: () => researchPersonas,
		refreshUi: () => updateWidget(),
	});
	const {
		allowedModels, substitutedModel, resolvedModel, resolvedSubagentModel,
		resolvedThinking,
	} = modelPolicy;

	let profileCommandContext: any;
	const profileActivation = createProfileActivation({
		busy: () => !profileCommandContext?.isIdle?.() || profileWorkInFlight()>0 ||
			Array.from(agentStates.values()).some(state=>state.status==='running') ||
			Array.from(researchStates.values()).some(state=>state.status==='running'),
		defs: () => allAgentDefs,
		available: async () => {
			await profileCommandContext.modelRegistry.refresh?.();
			return (profileCommandContext.modelRegistry.getAvailable?.()??[]).map((m:any)=>`${m.provider}/${m.id}`);
		},
		dispatcher: () => profileCommandContext?.model ? {model:`${profileCommandContext.model.provider}/${profileCommandContext.model.id}`,thinking:pi.getThinkingLevel()} : undefined,
		setDispatcher: async selection => {
			const slash=selection.model.indexOf('/');
			const model=profileCommandContext.modelRegistry.find(selection.model.slice(0,slash),selection.model.slice(slash+1));
			if(!model || !await pi.setModel(model)) return false;
			if(selection.thinking) pi.setThinkingLevel(selection.thinking as any);
			return true;
		},
		apply: profile => modelPolicy.applyProfile(profile),
	});
	pi.on('model_select', async (event,ctx) => {
		contextWindow=event.model.contextWindow||0;
		if(profileActivation.switching()) return;
		const active=readActiveProfile();if(!active || !hasExplicitDispatcher(active.profile)) return;
		try { assertProfileModel(`${event.model.provider}/${event.model.id}`,active); }
		catch(error) {
			ctx.abort();ctx.ui.notify(String(error),'error');
			if(hasExplicitDispatcher(active.profile)) {
				const target=dispatcherSelection(active.profile).model, slash=target.indexOf('/');
				const model=ctx.modelRegistry.find(target.slice(0,slash),target.slice(slash+1));
				if(model) await pi.setModel(model);
			}
		}
	});
	pi.on('before_provider_request', async (_event,ctx) => {
		const active=readActiveProfile();
		if(!ctx.model || !active || !hasExplicitDispatcher(active.profile)) return;
		try { assertProfileModel(`${ctx.model.provider}/${ctx.model.id}`,active); }
		catch(error) {ctx.abort();ctx.ui.notify(String(error),'error');}
	});

	function appendDeclaredScope(task: string, scopeGlobs: string[]): string {
		if (!scopeGlobs || scopeGlobs.length === 0) return task;
		return task + `\n\n## Declared scope — advisory guardrail\nStay within these paths/globs when changing files; changes outside them will be flagged to the dispatcher for a human decision, not auto-reverted.\n${scopeGlobs.map(s => `- ${s}`).join("\n")}`;
	}

	function loadAgents(cwd: string): void {
		if (sessionDir) closeEvidenceSession(sessionDir);
		loadAgentConfiguration(cwd, {
			setSessionDir: hubStateCtx.setSessionDir, getSessionDir: hubStateCtx.getSessionDir,
			archivePreviousRun, ensureArtifactsLayout, resetAssertions: () => { assertions = []; },
			setAgentDefs: value => { allAgentDefs = value; },
			setModelProfiles: value => { modelProfiles = value; }, setModelProfileErrors: errors => { modelProfileErrors=errors; }, setDispatchPolicy: value => { dispatchPolicy = value; },
			setDispatchPolicyWarnings: value => { dispatchPolicyWarnings = value; },
			setIgnoredDefinitions: (ignored, missing) => { ignoredAgentDefinitions = ignored; missingRoleDefinitions = missing; },
		});
		pruneEvidenceSessions(sessionDir, runHistoryKeep);
	}

	const agentStateFactory = createAgentStateFactory(() => sessionDir);
	const { sessionHealthIo, adoptableSessionFile, freshAgentState } = agentStateFactory;

	// Auto-size grid columns based on roster size
	function recomputeGrid() {
		gridCols = gridColumnsForSize(agentStates.size);
	}

	// The roster is every installed dispatchable role (researcher runs through
	// spawn_research) plus parallel instances; there are no teams (PLAN-11-01, D7).
	const rosterPolicy = createRosterPolicy<AgentDef, AgentState>({
		getDispatchableDefs: dispatchableAgentDefs, getStates: () => agentStates,
		clearBackendNotices: () => comsMissNotified.clear(), createFreshState: freshAgentState,
		adoptSession: adoptableSessionFile,
		recompute: recomputeGrid, refreshUi: () => updateWidget(), displayName,
	});
	/** Dispatchable roles on the roster ("reviewer, editor") and role definitions that are not installed. */
	function rosterRoles(): { roles: string; missing: string } {
		const dispatchable = new Set(dispatchableAgentDefs().map(def => def.name.toLowerCase()));
		return { roles: ROLE_NAMES.filter(name => dispatchable.has(name)).join(", "), missing: missingRoleDefinitions.join(", ") };
	}

	// ── Shared model presentation ─────────────────
	// These formatters serve the extracted grid and the remaining composition-root
	// call sites. Keep one implementation so cards, fleet rows, menus, fallback
	// notices, and the footer retain the same presentation semantics.
	function shortModel(model: string | undefined): string {
		return model ? model.split("/").pop()! : "default";
	}

	// A " (code)" thinking badge for display, or "" when the level is off.
	function thinkingSuffix(rawThinking: string | undefined): string {
		const code = abbrevThinking(resolveThinkingLevel(rawThinking));
		return code ? ` (${code})` : "";
	}

	// The model + thinking badge a persona would dispatch with: "gpt-5.5 (xh)".
	function modelWithThinking(def: AgentDef): string {
		return shortModel(resolvedModel(def)) + thinkingSuffix(resolvedThinking(def));
	}

	// ── Shared fleet source + below-editor widget ───────────────────────────
	const fleetSource = createFleetSource({
		getAgents: () => agentStates,
		getResearch: () => researchStates,
		getPeerInputs: format => fleetPeerInputs(format),
		getPeerCards: () => peerCards,
		getPendingReplies: () => pendingReplies.values(),
		displayName,
		modelForAgent: state => state.lastBackend === "coms" ? shortModel(state.comsPeerModel) : modelWithThinking(state.def),
		modelForResearch: state => shortModel(state.model) + thinkingSuffix(state.thinking ?? resolvedThinking(state.def)),
		modelForPeer: abbreviateModel,
		getSystem1: () => watchdogActivity?.live() ?? null,
		getTaskTriage: () => {
			if (!taskTriageConfigured && !processState.additions?.length) return null;
			// A UI repaint does not inspect the filesystem. Recorded evidence is shown as unverified.
			try { return { ...taskTriageMetadata(), process: { schema: processState.schema, ...evaluateProcessObligations(processState, { writable: true, privateUse: privateProofUse() }) } }; }
			catch { return { ...taskTriageMetadata(), process: { schema: "invalid" } }; }
		},
		getProactive: () => proactiveRuntime ? { records: proactiveRuntime.records, history: proactiveRuntime.findings.history, current: proactiveRuntime.findings.current, activity: proactiveRuntime.activity.live() } : null,
	});
	let fleetActions: ReturnType<typeof createFleetActions<AgentState, ResearchState>> | null = null;
	let fleetUiGeneration = 0;
	// A Durable Hub's turn runs in its host; otherwise it is Pi's own run. One source for every view.
	const operatorView = (): OperatorView | null => durable ? durable.operator() : goalController.pending() ? { state: "waiting", label: "confirm the goal" } : goalLoop.runActive() ? { state: "working", startedAt: operatorRunStartedAt } : null;
	const gridUI = createGridUI({
		getWidgetContext: () => widgetCtx,
		getRows: now => fleetSource.rows(now, { showFinished: true }),
		getSnapshot: now => { const source = fleetSource.snapshot(now); return { rows: buildFleetRows(source, { showFinished: true }), proactive: source.proactive }; },
		getGoal: now => goalViewCache ? { ...goalViewCache.view, elapsedMs: now - goalViewCache.confirmedAt } : null,
		// A Durable Hub's turn runs in its host; otherwise it is Pi's own run.
		getOperator: () => operatorView(),
	});
	const { updateWidget } = gridUI;
	refreshFleetUi = updateWidget;

	// ── Delegation observability ─────────────────
	const dispatchObservability = createDispatchObservability({
		getSessionDir: () => sessionDir,
		getDelegatedTokens: () => delegatedTokens,
		setDelegatedTokens: value => { delegatedTokens = value; },
		getWidgetContext: () => widgetCtx,
		executionHistory,
		displayName,
		safeAgentKey,
		safePathWithin,
		createTranscriptStore: createFleetTranscriptStore,
		appendTimelineText,
		appendTimelineEvent,
		updateWidget,
	});
	const { startDelegationWatch } = dispatchObservability;

	// ── Dispatch Agent (returns Promise) ─────────

	// ── Extracted coms dispatch, drift judge, and return extraction ──
	/** True when the role's route prefers coms, or the policy default does (D11: a parallel instance uses its role's route). */
	function prefersComsRoute(agent: string): boolean {
		return (policyRoute(dispatchPolicy, agent)?.prefer ?? dispatchPolicy.default) === "coms";
	}
	function mayRouteToComs(agent: string): boolean {
		if (!prefersComsRoute(agent)) return false;
		const configured = policyRoute(dispatchPolicy, agent);
		const profile = readActiveProfile();
		if (profile && (profileForcesNativePeers(profile) || resolveAssist(profile.profile.assist)['write-isolation'])) return false;
		const peers = comsReady && identity ? peersInScope() : [];
		const route = resolveDispatchBackend({ agentName: agent, policy: dispatchPolicy, livePeerNames: peers.map(peer => peer.name) });
		if (route.backend === "coms" && profile && configured?.fallback !== "none") {
			// The peer address is distinct from the role (D11): gate the peer the route resolved to.
			const peerName = String((route as { peerName?: string }).peerName ?? "").toLowerCase();
			const peer = peers.find(candidate => candidate.name.toLowerCase() === peerName);
			if (profilePeerGate({ peerModel: peer?.model, targetResolved: !!peer }, profile)) return false;
		}
		return route.backend === "coms" || route.backend === "await-coms";
	}
	function reserveUnisolatedWriter(agent: string): () => void {
		const id = ++writerSequence;
		activeWriters.set(id, { agent, scope: [], isolated: false });
		activeWritableDispatches++;
		return () => { if (activeWriters.delete(id)) activeWritableDispatches--; };
	}
	const dispatchComs = createDispatchComs({
		getIdentity: () => identity,
		resolveTarget: target => coms.resolveTarget(target),
		send: (params, auditExtra) => coms.send(params, auditExtra),
		getPendingReply: msgId => pendingReplies.get(msgId),
		deletePendingReply: msgId => { pendingReplies.delete(msgId); },
		retainPendingWriter: (agent, reply) => {
			const release = reserveUnisolatedWriter(agent);
			// Local timeout/cancellation only stops waiting. The correlated peer reply ends its work.
			void reply.then(release, () => {});
		},
		getSessionDir: () => sessionDir,
		getWatchdogJudgeModel: () => watchdogJudgeModel,
		getResearcherModel: () => {
			const researcherDef = allAgentDefs.find(def => def.name.toLowerCase() === "researcher");
			return researcherDef ? resolvedModel(researcherDef) ?? null : null;
		},
		displayName,
		safeAgentKey,
		safePathWithin,
		appendInputArtifacts,
		appendDeclaredScope,
		buildRulesProtocol,
		buildDocsProtocol,
		updateWidget,
		spawnPiAgent,
	});
	const { dispatchViaComs, runDriftJudge, runReturnExtraction } = dispatchComs;
	registerOperatorWatchdog(pi, { setting: () => watchdogSetting, taskId: () => noProgress.taskId(), task: () => hubTaskText, runDriftJudge: (input, ctx) => runDriftJudge(input as unknown as DriftJudgeInput, ctx as ExtensionContext) });

	const nativeDispatch = createDispatchNative({
		traceNative: (owner, actor) => createNativeExecutionTrace(executionTrace, owner, actor),
  prepareDamageGuard:input=>prepareDamageGuardNative(pi,input),
  prepareDiscovery:input=>prepareDiscoveryNative(pi,input),
  launchIdentity:()=>noProgress.taskToken(),
  nativeAdmission:persona=>withHubSyncTiming('native.policy', () => !processBlock()&&!provisionalCapabilityRefusal('fleet')&&!processPreEffectGate(processState,'child',persona)),
		isolationRequested: name => isolatedWriterAgents.has(String(name).trim().toLowerCase()),
		getAgentState: key => agentStates.get(key),
		getProcessState: () => processState,
		listAgentStates: () => Array.from(agentStates.values()),
		getSessionDir: () => sessionDir,
		getDispatchPolicy: () => dispatchPolicy,
		isComsReady: () => comsReady,
		getIdentity: () => identity,
		peersInScope: () => peersInScope(),
		wasComsMissNotified: personaKey => comsMissNotified.has(personaKey),
		markComsMissNotified: personaKey => { comsMissNotified.add(personaKey); },
		startMonitorChild: (input, env) => {
			const monitorStart = monitorTurnId;
			return monitorStart ? monitorBridge?.startChild({ ...input, parentId: monitorStart }, env) : undefined;
		},
		finalizeMonitorChild: (task, output, status) => monitorBridge?.finalizeChildFor(task, output, status),
		registerMonitorWaitOnly: (monitorKey, state) => monitorBridge?.registerWaitOnly(monitorKey, () => state.comsAbort?.()),
		registerMonitorProcess: (task, proc) => monitorBridge?.registerOwnedProcessFor(task, proc),
		appendMonitorOutput: (task, delta) => monitorBridge?.appendOutputFor(task, delta),
		getContextWindow: () => contextWindow,
		currentBudget,
		bumpRecycle: () => { turnReport.recycles++; sessionTotals.recycles++; },
		bumpDriftStop: () => { turnReport.driftStops++; sessionTotals.driftStops++; },
		getSessionHealthIo: () => sessionHealthIo,
		getSafetyHarnessPath: () => safetyHarnessPath,
		getDelegateExtensionPath: () => delegateExtPath,
		getReconSearchTimeoutMs: () => reconSearchTimeoutMs,
		getProjectDocsPaths: () => projectDocsPaths,
		getUserLanguage: () => userLanguage,
		getWatchdogSetting: () => watchdogSetting,
		getWatchdogAgentOverride: key => watchdogAgentOverrides.get(key),
		getWatchdogSystem1: () => watchdogSystem1,
		getWatchdogActivity: () => watchdogActivity,
		getProactiveRuntime: () => proactiveRuntime,
		getProactiveConfig: () => proactiveConfig,
		getProactiveCapture: () => proactiveRuntime ? hubCapture : null,
		getPolicyRoots: () => sessionOverrides?.policyRoots,
		getWorkMode: () => getWorkMode(),
		providerSemaphore,
		executionHistory,
		displayName,
		shortModel: model => shortModel(model),
		resolvedModel,
		resolvedThinking,
		modelSelectionSource: (def, practices) => modelPolicy.resolvedSelection(def as AgentDef, practices).source,
		resolveThinkingLevel,
		resolvedSubagentModel,
		substitutedModel,
		modelWindowLookup,
		specialistProjectPolicyPaths,
		guardrailEnv,
		appendInputArtifacts,
		appendDeclaredScope,
		flushTimelineStore,
		appendTimelineText,
		appendTimelineEvent,
		createTranscriptStore: createFleetTranscriptStore,
		updateWidget,
		startDelegationWatch,
		dispatchViaComs,
		runDriftJudge,
		notifyProviderQueue,
		spawnPiAgentWithModelFallback,
	});
	const { dispatchAgent } = nativeDispatch;

	// Shared child guardrail environment. Dispatch-native and research use the
	// same root-owned exemptions and coms escalation endpoint.
	function guardrailEnv(agentId: string): Record<string, string> {
  const epoch=crypto.randomUUID();accessEpochs.set(agentId,epoch);
		const env: Record<string, string> = { [AGENT_ID_ENV]: agentId,AGENT_HUB_ACCESS_EPOCH:epoch };
		if (sessionOverrides?.policyRoots) env[FILESYSTEM_POLICY_ROOTS_ENV]=JSON.stringify(sessionOverrides.policyRoots);
		if (exemptionsFile) env[EXEMPTIONS_FILE_ENV] = exemptionsFile;
		if (comsReady && identity) env[ASK_ENDPOINT_ENV] = identity.endpoint;
		return env;
	}

	// ── Research helper runtime ────────────────────
	// The composition root owns the mutable bindings; the runtime reaches them only
	// through these explicit ports so later controls can keep stable handles.
	const researchRuntime = createResearchRuntime<AgentDef>({
  prepareDamageGuard:input=>prepareDamageGuardNative(pi,input),
  prepareDiscovery:input=>prepareDiscoveryNative(pi,input),
  launchIdentity:()=>noProgress.taskToken(),
  researchAdmission:()=>!processBlock(),
		getResearchStates: () => researchStates,
		setResearchStates: value => { researchStates = value; },
		getNextResearchId: () => nextResearchId,
		setNextResearchId: value => { nextResearchId = value; },
		hubState: hubStateCtx, budget: budgetCtx, artifacts: assertionsArtifactsCtx,
		executionHistory, providerSemaphore,
		getSafetyHarnessPath: () => safetyHarnessPath,
		getReconSearchTimeoutMs: () => reconSearchTimeoutMs,
		getContextWindow: () => contextWindow,
		resolvedModel, resolvedThinking, resolveThinkingLevel, fallbackModelFor, substitutedModel,
		researcherDef: () => allAgentDefs.find(def => def.name.toLowerCase() === "researcher"),
		modelWindowLookup, guardrailEnv, notifyProviderQueue, spawnPiAgentWithModelFallback,
		getProjectPolicyPaths: specialistProjectPolicyPaths,
		getProjectDocsPaths: () => projectDocsPaths,
		nativeResearchSystemPrompt, requireSafetyHarness, shortModel, displayName,
		flushTimelineStore, appendTimelineText, appendTimelineEvent,
		createTranscriptStore: createFleetTranscriptStore,
		onElapsed: () => updateWidget(),
	});

	// ── Embedded coms: shared registry, transport, and pool core ──
	const peersInScope = () => coms.peersInScope();
	const resolveTarget = (target: string) => coms.resolveTarget(target);

	const poolPresentation = createPoolPresentation({
		getIdentity: () => identity,
		getDisplayProject: () => coms.scope.displayProject,
		includeExplicitPeers: () => coms.scope.includeExplicit,
		getPeerCards: () => peerCards,
		readProjectEntries: readAllRegistryEntries,
		readAllEntries: readAllRegistryEntriesAcrossProjects,
		truncate: truncateToWidth,
	});
	const fleetPeerInputs = poolPresentation.peerInputs;

	// ── Extracted tool execution wiring ──
	// Mutable fleet state remains composition-owned; executor modules receive ports.
	let herdrFleetReady = false;
	const hubSpawnedPeers = new Map<string, { name: string; paneId: string | null; addressed: boolean }>();
	const markPeerAddressed = (name: string) => {
		const entry = hubSpawnedPeers.get(String(name || "").toLowerCase());
		if (entry) entry.addressed = true;
	};
	let lastHubPiSpawnAt: number | null = null;

	let askUserAvailable = false;
	const isAskUserAvailable = () => askUserAvailable && pi.getActiveTools().includes("ask_user");
	let baselineTools: string[] = [];
	let contextPressureState: ContextPressureState = createContextPressureState();
	const pressureRootState = createContextPressureRootState();

	function pendingCapabilityOperations(): PendingOperation[] {
		const pending: PendingOperation[] = [];
		if (pendingTaskTransition) pending.push({ pack: "fleet", kind: "task-transition" });
		if (processOpenObligations(processState, currentProcessRevision, privateProofUse()).some(stage => stage === "plan" || stage === "review")) pending.push({ pack: "fleet", kind: "process-stage" });
		if (Array.from(agentStates.values()).some(state => state.status === "running") || Array.from(researchStates.values()).some(state => state.status === "running")) pending.push({ pack: "fleet", kind: "child" });
		if (pendingReplies.size > 0 || pendingHandoff) pending.push({ pack: "peer", kind: "message" });
		if (hubSpawnedPeers.size > 0) pending.push({ pack: "workspace", kind: "pane" });
		return pending;
	}
	function recordToolCatalogChange(change: { fromMode: WorkMode; toMode: WorkMode; previous: readonly string[]; next: readonly string[]; reason: "refresh" | "mode_switch" }): void {
		const { snapshot, delta } = toolCatalogRuntime.reconcile(change);
		latestToolCatalogDelta = delta;
		unknownToolCounter.noteCatalogChange(delta.catalogVersion);
		const evidenceRef = `session-entry:${TOOL_CATALOG_ENTRY_TYPE}:${delta.catalogVersion}`;
		let persisted = false;
		try { persisted = toolCatalogRuntime.persist({ snapshot, delta }, (type, data) => pi.appendEntry(type, data), change.reason); } catch {}
		if (persisted && delta.evidence.changed) noProgress.establishToolStateChange(delta.evidence.previousCatalogVersion, delta.evidence.catalogVersion, evidenceRef);
	}
	function capabilityContextState(): ContextState {
		return pressureCapabilityState(contextPressureState, currentCtx?.getContextUsage?.()?.percent);
	}
	const workModePolicy = createWorkModePolicy({
		getBaselineTools: () => baselineTools, getRosterSize: () => agentStates.size,
		getDeterministicToolsEnabled: () => resolveAssist(readActiveProfile()?.profile.assist)['deterministic-tools'],
		getAgenticAskEnabled: () => agenticHubEnabled(pi),
   getFileDiscoveryEnabled: () => discoveryHubEnabled(pi),
		getDispatchTriageEnabled: () => triageRuntime?.available === true,
  getRecoveryAvailable: () => noProgress.hasRecoverableOperations(),
		getComsReady: () => comsReady,
		getHerdrReady: () => herdrFleetReady, getAskUserAvailable: () => askUserAvailable,
		getIdentityLabel: () => identity ? `${identity.name}@${identity.project}` : null,
		getProcessClassification: () => ({ risk: processState.risk, scope: processState.scope }), getPendingOperations: pendingCapabilityOperations,
		getGoalHeld: () => { const goal = goalStore.current(); return isLiveGoal(goal) && goal.taskId === noProgress.taskId(); },
		getGoalLease: () => { const goal = goalStore.current(); return goalLeaseTaskId === noProgress.taskId() || (isLiveGoal(goal) && goal.taskId === noProgress.taskId()); },
		getContextState: capabilityContextState, getActiveTools: () => pi.getActiveTools(), setActiveTools: tools => pi.setActiveTools(tools),
		recordToolCatalog: recordToolCatalogChange,
		persist: (type, data) => { if (capabilityPersistenceHeld) throw new Error("capability state is being restored"); pi.appendEntry(type, data); },
	});
	const {
		getWorkMode, getCapabilityResolution, resolveIncomingCapabilities, provisionalCapabilityRefusal,
		applyWorkModeTools, statusText: workModeStatusText,
	} = workModePolicy;


	function addParallelAgentInstance(base: string, instance: string): boolean {
		const def = dispatchableAgentDefs().find(candidate => candidate.name.toLowerCase() === base);
		if (!def) return false;
		// The instance keeps the base persona's prompt file, tools and the model and
		// thinking it resolves to now, so project model overrides still apply.
		const clone: AgentDef = { ...def, name: instance, model: resolvedModel(def) ?? def.model, thinking: resolvedThinking(def) ?? def.thinking };
		const result = rosterPolicy.addInstance(clone);
		if (result.ok) widgetCtx?.ui?.notify?.(`dispatch_agent: ${result.message}`, "info");
		return result.ok;
	}
	const toolCtx: ToolContext = createToolExecutionOrchestration({
		dispatch: {
			state: {
				getAcceptedUserInput: () => hubTaskText,
				getTurnDispatchCount: () => turnDispatchCount, setTurnDispatchCount: value => { turnDispatchCount = value; },
				getTurnResearchCount: () => turnResearchCount, setTurnResearchCount: value => { turnResearchCount = value; },
				getTaskDispatchCount: () => taskDispatchCount, setTaskDispatchCount: value => { taskDispatchCount = value; },
				getTaskResearchCount: () => taskResearchCount, setTaskResearchCount: value => { taskResearchCount = value; },
				getTaskReviewRounds: () => taskReviewRounds, setTaskReviewRounds: value => { taskReviewRounds = value; },
				getTurnReport: () => turnReport, getSessionTotals: () => sessionTotals,
				getProcessState: () => processState, setProcessState: value => { processState = value; }, persistProcessVerdict, processBlock,
				getTurnDispatchFingerprints: () => turnDispatchFingerprints,
				getExternalBlockers: () => externalBlockers,
				getExternalBlockerAcknowledged: () => externalBlockerAcknowledged,
				markExternalBlockersPending: () => {
					externalBlockerAcknowledged = false;
					externalBlockerMarker = `[[external-blocker:${crypto.randomUUID()}]]`;
				},
				getExternalBlockerMarker: () => externalBlockerMarker,
				isAskUserAvailable, getUserLanguage: () => userLanguage, getSessionDir: () => sessionDir,
				getAgentStates: () => agentStates as any, getAssertions: () => assertions, getResearchPersonas: () => researchPersonas,
				getInstalledAgentNames: () => dispatchableAgentDefs().map(def => def.name),
				recordDelegation,
				// Same structured declarations already rendered in the task brief, never its prose or on-disk content.
				getTaskDisplayScope: () => ({ taskId: briefLog.taskId, entries: briefLog.entries.filter(entry => entry.kind === 'specialist').flatMap(entry => entry.scope) }),
				getActiveWriters: () => Array.from(activeWriters.values()),
				mayRouteToComs,
				addAgentInstance: (base, instance) => addParallelAgentInstance(base, instance),
				beginWriter: entry => {
					const id = ++writerSequence;
					activeWriters.set(id, entry);
					if (entry.isolated) isolatedWriterAgents.add(entry.agent.toLowerCase());
					let released = false;
					return () => {
						if (released) return;
						released = true;
						activeWriters.delete(id);
						if (entry.isolated) isolatedWriterAgents.delete(entry.agent.toLowerCase());
					};
				},
				addInstalledAgent: name => {
					const def = dispatchableAgentDefs().find(candidate => candidate.name.toLowerCase() === String(name).trim().toLowerCase());
					return def ? rosterPolicy.add(def.name) : null;
				},
				getActiveWritableDispatches: () => activeWritableDispatches, setActiveWritableDispatches: value => { activeWritableDispatches = value; },
				getWriterGeneration: () => writerSequence,
				getWritableOverlapCounter: () => writableOverlapCounter, setWritableOverlapCounter: value => { writableOverlapCounter = value; },
			},
			budget: budgetCtx, noProgress, artifacts: assertionsArtifactsCtx, research: researchRuntime,
			provisionalCapabilityRefusal,
   dispatchAgent: (agent, task, ...args) => dispatchAgent(agent, noProgress.recoveryTask(task), ...args),
   cancelRunningDispatch: agent => {
    const state = agentStates.get(agent) ?? agentStates.get(agent.toLowerCase());
    if (!state || state.status !== "running") return;
    if (state.comsAbort) { state.comsAbort(); return; }
    // No process yet means the launch is still being prepared: the flag makes admission refuse it.
    fenceOperatorCancel(state); state.killedByOperator = true;
    if (state.proc) cancelLocalOwnedProcess({ process: state.proc, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), treeKill: killPiTree });
   },
   runReturnExtraction,
			returnExtractionAssist: () => resolveAssist(readActiveProfile()?.profile.assist)['return-extraction'],
			extractNeedsResearch, extractAskUserQuestions, contextPressure: percent => percent >= CONTEXT_WARN_THRESHOLD, displayName, isAskSystem1Active: () => agenticHubEnabled(pi),
			resolvedAgentModel: (def, ctx, practices) => resolvedModel(def as AgentDef, practices) ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined),
			getToolCatalogVersion: () => toolCatalogRuntime.catalogForMessage().catalogVersion,
			// Only a running goal grants the automatic retry; a paused goal leaves recovery to the human.
			activeGoalId: () => { const goal = goalStore.current(); return goal?.status === "active" && goal.taskId === noProgress.taskId() ? goal.goalId : null; },
			fleetInstructionActive: () => !!coms.activeInstructionId(),
			damageGuardNativeRegistrationReady: () => !processBlock() && damageGuardNativeRegistrationReady(pi),
		},
		actions: {
			budget: budgetCtx, artifacts: assertionsArtifactsCtx, hubState: hubStateCtx,
   getAcceptedUserInput: () => hubTaskText,
			provisionalCapabilityRefusal,
			getProcessState: () => processState, setProcessState: value => { processState = value; },
			processBlock, adoptTaskTriage: async (id, expandedScope) => {
				if (processPersistenceBlocked) throw new Error("corrupt process state");
				const next = await adoptTaskTriageState({ runtime: taskTriage, taskId: id,
					expandedScope, pendingTransition: pendingTaskTransition, state: processState,
					persist: state => pi.appendEntry("agent-hub-process-state", processAuditRecord(state, evaluateProcessObligations(state, { writable: true, currentRevision: currentProcessRevision}))),
					onPostCommitFailure: () => { processPersistenceBlocked = true; },
				});
				pendingTaskTransition = false;
				transitionDiversions = 0;
				transitionHintDelivered = false;
				transitionBatchRefused = false;
				try { pi.appendEntry(TASK_TRANSITION_ENTRY_TYPE, { pending: false }); } catch { processPersistenceBlocked = true; }
				return next;
			},
			persistProcessState: value => persistProcessVerdict(value, evaluateProcessObligations(value, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() })),
			getTaskDispatchCount: () => taskDispatchCount, getTaskResearchCount: () => taskResearchCount,
			getTurnReport: () => turnReport, getAssertions: () => assertions, setAssertions: value => { assertions = value; },
			persistLedger: persistAssertionLedger, ledgerRestoreDiagnostic: () => ledgerRestoreDiagnostic,
			onLedgerReplaced: value => {
				const next = goalAfterLedgerChange(goalStore.current(), value, noProgress.taskId(), Date.now());
				if (!next) return null;
				goalStore.commit(next, { adoptOnFailure: true });
				return "The Hub goal is paused: a confirmed checklist row was removed or edited. The human must confirm the new checklist: call propose_goal with the same condition, or the human runs /af-goal --ledger.";
			},
			currentTaskId: () => noProgress.taskId(), currentRevision: ctx => { const cwd = ctx.cwd || process.cwd(); return revisionOf(cwd, revisionScopes(cwd, processState.changedFiles)); },
			revisionOf: (ctx, scopes) => revisionOf(ctx.cwd || process.cwd(), [...scopes]),
   privateProofUse: ctx => privateProofUse(ctx.cwd || process.cwd()),
			getIdentity: () => identity, getComs: () => coms, resolveTarget,
			appendMachineHandoffSections, markPeerAddressed,
		},
		herdr: {
			getProcessState: () => processState, processBlock,
			provisionalCapabilityRefusal, isFleetReady: () => herdrFleetReady, isComsReady: () => comsReady,
			getIdentity: () => identity, getCurrentContext: () => currentCtx, peersInScope,
			getComsPeerNames: () => peersInScope().map(peer => peer.name), herdr: herdrApi,
			getLastPiSpawnAt: () => lastHubPiSpawnAt, setLastPiSpawnAt: value => { lastHubPiSpawnAt = value; },
			recordSpawnedPeer: (name, paneId) => { hubSpawnedPeers.set(name.toLowerCase(), { name, paneId, addressed: false }); },
		},
	});

 const runContinuation = createRecoveryContinuation({
  guard: noProgress,
  research: toolCtx.executeRecoveryResearch, execute: toolCtx.executeDispatchAgent,
  sessionDir: () => sessionDir,
  // A recorded parallel instance (builder--p2) does not survive a restart; re-create it
  // from its base persona so the continuation keeps the original executor identity.
  prepareAgent: agent => {
   const name = normalizeAgentInput(agent), base = basePersonaName(name);
   if (base === name || agentStates.has(name)) return true;
   try { addParallelAgentInstance(base, name); } catch { return false; }
   return agentStates.has(name);
  },
  revision: (ctx, invocation) => {
   const cwd = ctx.cwd || process.cwd();
   const revision = revisionOf(cwd, revisionScopes(cwd, [...(invocation?.scope ?? []), ...processState.changedFiles]));
   if (revision === 'unavailable') return revision;
   const inputs = assertionsArtifactsCtx.loadInputArtifacts(invocation?.artifacts, ctx).map(input => [input.path, createHash('sha256').update(readFileSync(input.path)).digest('hex')]);
   return createHash('sha256').update(JSON.stringify({ revision, inputs })).digest('hex');
  },
  contextIdentity: () => createHash('sha256').update(JSON.stringify({ input: hubTaskText, assertions, assessment: taskTriage?.current?.revision, profile: readActiveProfile() })).digest('hex'),
  confirm: (input, ctx, ports) => confirmTaskContinuation(input, ctx, {
   ...ports, taskId: () => noProgress.taskId(), language: () => userLanguage,
   ask: (id, params, askCtx, signal) => requestRuntimeAsk(pi.events, id, params, askCtx, signal),
   startWait: id => executionHistory.startAskUser(id),
   endWait: (id, sameTask) => { const wait = executionHistory.endAskUser(id, Date.now()); if (sameTask && wait > 0) taskClock = addTaskClockWait(taskClock, wait); },
  }),
 });
 // Both the slash command and the registered tool enter here. Even when the
 // saved specialist is a peer, continuation first needs a local researcher.
 const continueTask: typeof runContinuation = async (id, request, signal, onUpdate, ctx) => {
  if (!durable) return runContinuation(id, request, signal, onUpdate, ctx);
  const refuse = (reason: string, text: string) => ({
   content: [{ type: 'text' as const, text: 'Durable local continuation refused: ' + text }],
   details: { status: 'recovery_refused', reason, started: false, exitCode: 1 },
  });
  const basis = noProgress.continuationBasis(request.operationId, request.attemptId);
  const invocation = basis && noProgress.invocation(request.operationId, basis.attemptId);
  if (!basis || !noProgress.canContinue(request.operationId, request.attemptId) || invocation?.tool !== 'dispatch_agent' || !('agent' in invocation.params) ||
      !isReviewerRole(normalizeAgentInput(invocation.params.agent)) || invocation.params.backend === 'coms')
   return refuse('durable_recovery_owner_unavailable', 'no live recovery owner for the original native inspection.');
  try {
   return await durable.withRoleCommand(ctx, 'recovery', JSON.stringify(['af-recover', request.operationId, request.attemptId]), async (read, owner) => {
    const { researchResult, dispatchResult } = read;
    if (!researchResult || !dispatchResult) return refuse('durable_recovery_owner_unavailable', 'guarded tools unavailable.');
    const predecessor = { ...owner, operationId: request.operationId, attemptId: basis.attemptId, dispatchId: basis.dispatchId, role: 'reviewer' as const };
    const disposition = prepareDurableContinuation(predecessor, request.attemptId);
    if (disposition === 'successor_reserved') return refuse('successor_reserved', 'another attachment already reserved this continuation. Inspect the successor before retrying.');
    if (disposition !== 'retired') return refuse('durable_predecessor_' + disposition, disposition === 'claimed' ? 'the predecessor was already claimed; effects may exist.' : 'the predecessor binding could not be verified.');
    const lifetime = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
    const context = { ...owner, signal: lifetime };
    return runContinuation(id, request, lifetime, onUpdate, ctx, {
     research: async (_id, params) => withDurableLocalRole(context, owner.stateLocations(), async child =>
      (await researchResult({ ...params }, child)).result),
     execute: async (_id, params) => withDurableLocalRole(context, owner.stateLocations(), async child =>
      (await dispatchResult({ ...params }, child, () => reserveDurableSuccessor(predecessor, request.attemptId, owner.requestId))).result),
    });
   });
  } catch { return refuse('durable_recovery_owner_unavailable', 'live command attachment unavailable.'); }
 };
 registerRecoverTask(pi, continueTask);
	function triageInput(task: string, scope: string[], language: string, domain: string): TriageInput {
  const candidates = [...agentStates.values()].map(s => {
   const name = s.def.name.toLowerCase();
   const research = isResearcherRole(name) || researchPersonas.some(p => p.name.toLowerCase() === name);
   const gate = processBlock() ?? processPreEffectGate(processState, "child", name) ?? (processAllowsPersona(processState,name) ? null : checkScopePersonaGate(processState,name)) ?? checkDocsLane(name, scope, undefined);
   return { name, description: s.def.description, ...(research ? { excluded: "research_persona" } : s.status === "running" ? { excluded: "busy" } : gate ? { excluded: gate.reason } : {}) };
  });
  return { taskId: noProgress.taskId(), task, scope, language, domain, candidates, constraints: JSON.stringify({ process: { risk: processState.risk, scope: processState.scope }, externalBlocked: externalBlockers.length > 0 && !externalBlockerAcknowledged }), complete: !(externalBlockers.length > 0 && !externalBlockerAcknowledged) };
 }
 registerDamageGuardHub(pi);
 registerAgenticHub(pi);
 registerDiscoveryHub(pi);
	registerDispatchTriage(pi, { runtime: () => triageRuntime, input: triageInput, blocked: () => provisionalCapabilityRefusal("fleet") });

 // Keep the extracted tool surface flat and greppable in this composition root.
	registerDispatchAgent(pi, toolCtx, { disposition: (id, persona, reason) => triageRuntime?.disposition(id, persona, reason) ?? false, submitted: (id, persona, status) => triageRuntime?.submitted(id, persona, status) });
	registerSpawnResearch(pi, toolCtx);
	registerRunFlow(pi, {
		sessionDir: () => sessionDir,
		taskId: () => noProgress.taskId(),
		processObligations: () => evaluateProcessObligations(processState, { writable: false}),
		nestedRepositories: () => nestedRepositoriesInUse(processState),
		effectiveScoutConfig: cwd => {
			const persona = resolveFlowPersona("researcher", cwd);
			const model = persona.model!;
			assertFlowProfileModel(model);
			return { model, profile: readActiveProfile()?.name ?? null, tools: persona.tools.split(",").map(value => value.trim()).filter(Boolean), fallback: persona.fallbackModel ?? null, allowlisted: true };
		},
		reserveBudget: async (_params, _ctx, signal) => {
			if (signal?.aborted) return { charged: false, operation: "research", owner: "hub", refusal: "Flow cancelled before it was counted." };
			turnResearchCount++; taskResearchCount++; turnReport.research++; sessionTotals.research++;
			return { charged: true, operation: "research", owner: "hub" };
		},
	});
	/** What Poll and Debate share: the working directory, the configured panel and one dispatch charge per run. */
	function hubPanelPorts(ctx: ExtensionContext): Pick<AfPollHandleInput, "cwd" | "configuredPanel" | "checkBudget" | "chargeBudget"> {
		return {
			cwd: ctx.cwd || process.cwd(),
			configuredPanel: workspace => readActiveProfile()?.name ?? parseAgentTeamOverrides(workspace).pollPanel,
			checkBudget: async () => null,
			chargeBudget: () => {
				turnDispatchCount += 1;
				taskDispatchCount += 1;
				sessionTotals.dispatches += 1;
			},
		};
	}
	/** Panel poll ports shared by `/af-poll` and `poll_panel`; target, roster and workers live in poll-runtime.ts. */
	function hubPollPorts(ctx: ExtensionContext, command: "/af-poll" | "poll_panel"): Omit<AfPollHandleInput, "args"> {
		return { ...hubPanelPorts(ctx), ...hubPollWorkflowPorts({ command }) };
	}

	registerPollPanel(pi, {
		blocked: () => provisionalCapabilityRefusal("fleet")?.content[0]?.text ?? null,
		run: (params, ctx, onProgress) => withProfileWork(() => runAfPoll({ ...params, ...hubPollPorts(ctx, "poll_panel"), selectHint: POLL_PANEL_SELECT, onProgress })),
	});
	/** Debate ports shared by `/af-debate` and `debate_panel`; target, roster and rounds live in debate-runtime.ts. */
	function hubDebatePorts(ctx: ExtensionContext, command: "/af-debate" | "debate_panel"): AfDebateHandleInput {
		return { ...hubPanelPorts(ctx), ...hubDebateWorkflowPorts({ command }) };
	}
	registerDebatePanel(pi, {
		blocked: () => provisionalCapabilityRefusal("fleet")?.content[0]?.text ?? null,
		run: (params, ctx, onProgress) => withProfileWork(() => runAfDebate({ ...params, ...hubDebatePorts(ctx, "debate_panel"), selectHint: DEBATE_PANEL_SELECT, roundsHint: DEBATE_PANEL_ROUNDS, onProgress })),
	});
	/**
	 * A confirmed new goal starts a new task (goal-transition.ts): one journal entry, then the
	 * in-memory switch. A failed entry changes nothing. A failed switch after it leaves dependent
	 * work refused until a resume or a /tree move restores the new task from that entry.
	 */
	async function beginGoalTask(input: GoalTaskBegin, ctx: ExtensionContext, signal: AbortSignal): Promise<GoalTaskBegun> {
		const newTaskId = input.goal.taskId, at = Date.now(), generation = journalGeneration;
		// The pending input belongs to the new task: the human just confirmed the switch, so triage binds it there.
		let bound: Awaited<ReturnType<NonNullable<typeof taskTriage>["bindInput"]>> = null;
		if (pendingTaskTransition && taskTriage) {
			try { bound = await taskTriage.bindInput(newTaskId, true); } catch { bound = null; }
			if (!bound) { taskTriage.restore(journalEntries(ctx)); return { ok: false, reason: "task_triage_unbound", message: "The pending input could not be evaluated for the new task, so no goal was set and nothing changed. Try again, or ask the human to run /af-task-triage-recover." }; }
			if (signal.aborted || generation !== journalGeneration || noProgress.taskId() !== input.oldTaskId) { taskTriage.restore(journalEntries(ctx)); return { ok: false, reason: "cancelled", message: "The session moved while the new task was prepared; no goal was set." }; }
		}
		const state = bound ? applyTaskTriageAdditions(createProcessState(), bound.assessment, { taskId: newTaskId, evaluationId: bound.evaluationId, inputRevision: bound.revision }) : createProcessState();
		const transition: GoalTransition = {
			schema: GOAL_TRANSITION_SCHEMA, oldTaskId: input.oldTaskId, newTaskId, reason: "new_goal",
			closedObligations: [...input.closedObligations], carried: [...input.carried], replacedGoalId: input.replaced?.goalId ?? null,
			goal: input.goal, ledger: assertionLedgerSnapshot(newTaskId, input.assertions),
			process: processAuditRecord(state, evaluateProcessObligations(state, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() })),
			at,
			// A restart right after the switch keeps the request the human confirmed the goal for.
			...(hubTaskText?.trim() && hubTaskText.length <= TASK_INPUT_MAX_CHARS ? { acceptedInput: hubTaskText } : {}),
		};
		// Never write a record restore would refuse: the reader's checks run on it first.
		if (!parseGoalTransition(structuredClone(transition))) {
			if (bound) taskTriage?.restore(journalEntries(ctx));
			return { ok: false, reason: "goal_transition_invalid", message: "The new goal's task record would not read back (its checklist or carried rows are outside what a resume accepts); nothing changed. Propose a smaller checklist." };
		}
		try { pi.appendEntry(GOAL_TRANSITION_ENTRY, transition); }
		catch (error) {
			if (bound) taskTriage?.restore(journalEntries(ctx));
			return { ok: false, reason: "goal_persistence_failed", message: `The new goal and task could not be saved to the session journal (${error instanceof Error ? error.message : String(error)}); nothing changed.` };
		}
		try {
			pendingTaskTransition = false; transitionDiversions = 0; transitionHintDelivered = false; transitionBatchRefused = false;
			processState = state;
			taskIdentityReset.run(newTaskId, () => resetTaskWindow(at, true, hubTaskText ?? ""));
			bindSemanticScope(newTaskId, hubTaskText ? createHash("sha256").update(hubTaskText).digest("hex") : "");
			taskTriage?.retirePredecessor(bound);
			assertions = input.assertions.map(a => ({ ...a, ...(a.criticalConditions ? { criticalConditions: [...a.criticalConditions] } : {}) }));
			ledgerRestoreDiagnostic = null;
			persistAssertions(); updateAssertionStatus();
			goalStore.adoptRecorded(input.goal);
			// The window reset resolves packs as a new task, without a goal. The new task holds one now:
			// resolve again so it keeps the ledger tools, also when a held goal was replaced (held stays true).
			workModePolicy.refreshCapabilities(); applyWorkModeTools();
			return { ok: true, goal: goalStore.current()! };
		} catch (error) {
			const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 300);
			goalSwitchFailure = reason;
			ledgerPersistenceFence = `the new goal's task was recorded but not applied (${reason})`;
			return { ok: false, reason: "transition_apply_failed", message: `The new goal and task were recorded, but the Hub could not switch to them (${reason}). Dependent work stays refused until the session is resumed or the human moves in /tree, which restores them.` };
		}
	}
	const goalController = createGoalController({
		store: goalStore, taskId: () => noProgress.taskId(), assertions: () => assertions, language: () => userLanguage,
		ask: (id, question, askCtx, signal) => requestRuntimeAsk(pi.events, id, question, askCtx, signal),
		startWait: id => executionHistory.startAskUser(id),
		endWait: (id, sameTask) => { const wait = executionHistory.endAskUser(id, Date.now()); if (sameTask && wait > 0) taskClock = addTaskClockWait(taskClock, wait); },
		blocked: () => ledgerPersistenceFence ? { reason: "task_identity_unestablished", message: `the task identity is not established (${ledgerPersistenceFence}); repair the session recovery entries first.` } : processBlock(),
		// A pending task transition does not hold a new goal back: the switch binds that input to the new task.
		transitionBlocked: () => ledgerPersistenceFence ? { reason: "task_identity_unestablished", message: `the task identity is not established (${ledgerPersistenceFence}); repair the session recovery entries first.` } : treeRestoreFailure || goalSwitchFailure || processPersistenceBlocked ? processBlock() : null,
		inFlight: () => {
			const agents = [...agentStates.values()].filter(state => state.status === "running").length, research = [...researchStates.values()].filter(state => state.status === "running").length, panels = profileWorkInFlight();
			const busy = [agents ? `${agents} specialist${agents === 1 ? "" : "s"}` : "", research ? `${research} research job${research === 1 ? "" : "s"}` : "", panels ? `${panels} panel${panels === 1 ? "" : "s"}` : ""].filter(Boolean);
			return busy.length ? `${busy.join(", ")} of the current task ${busy.length === 1 && (agents + research + panels) === 1 ? "is" : "are"} still running.` : null;
		},
		openObligations: () => processOpenObligations(processState, currentProcessRevision, privateProofUse()),
		revision: () => { try { const cwd = currentCtx?.cwd || process.cwd(); return revisionOf(cwd, revisionScopes(cwd, processState.changedFiles)); } catch { return null; } },
		beginTask: beginGoalTask, newTaskId: () => crypto.randomUUID(),
		leaseVerification: () => { goalLeaseTaskId = noProgress.taskId(); workModePolicy.refreshCapabilities(); applyWorkModeTools(); },
		generation: () => journalGeneration,
		newId: () => crypto.randomUUID(), now: () => Date.now(),
	});
	/** The same recorded state the Hub decides with: ledger, process verdict, task and revision. */
	// agent_end, agent_settled and the goal commit evaluate within milliseconds of each
	// other: reuse one revision scan until a tool runs or the inputs change.
	let goalStateMemo: { at: number; key: readonly unknown[]; state: GoalLoopState } | null = null;
	function goalState(fresh = false): GoalLoopState {
		const key = [assertions, processState, noProgress.taskId(), pendingTaskTransition, processPersistenceBlocked, treeRestoreFailure, goalSwitchFailure, currentCtx?.cwd], now = Date.now();
		if (!fresh && goalStateMemo && now - goalStateMemo.at < 1000 && goalStateMemo.key.every((value, i) => value === key[i])) return goalStateMemo.state;
		const cwd = currentCtx?.cwd || process.cwd();
		let revision: string;
		try { revision = revisionOf(cwd, revisionScopes(cwd, processState.changedFiles)); } catch { revision = "unavailable"; }
		const verdict = evaluateProcessObligations(processState, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() });
		const evaluation = evaluateGoal({ assertions, verdict, taskId: noProgress.taskId(), revision,
			runtimeBlocks: [...(processPersistenceBlocked || treeRestoreFailure || goalSwitchFailure ? ["process_persistence_blocked"] : []), ...(pendingTaskTransition ? ["task_transition_pending"] : [])] });
		const state = { evaluation, verdict, fingerprint: goalFingerprint(evaluation.rows, verdict, revision), revisionObservable: !!revision && revision !== "unavailable" };
		goalStateMemo = { at: now, key, state };
		return state;
	}
	function goalEvaluation(): GoalEvaluation { return goalState().evaluation; }
	/** Holds the goal must not continue past; each names what lifts it. */
	function goalBlock(): { reason: string; detail: string } | null {
		if (treeRestoreFailure) return { reason: "tree_restore_incomplete", detail: `The Hub did not finish restoring its state from this branch (${treeRestoreFailure}); move in the tree again or resume the session, then /af-goal resume.` };
		if (goalSwitchFailure) return { reason: "goal_switch_incomplete", detail: `The Hub recorded the new goal's task but did not finish switching to it (${goalSwitchFailure}); resume the session or move in the tree, then /af-goal resume.` };
		if (ledgerPersistenceFence) return { reason: "task_identity_unestablished", detail: `The task identity is not established (${ledgerPersistenceFence}); repair the session recovery entries, then /af-goal resume.` };
		if (processPersistenceBlocked) return { reason: "process_state_corrupt", detail: "Process persistence is blocked; run /af-task-triage-recover, then /af-goal resume." };
		if (pendingTaskTransition) return { reason: "task_transition_pending", detail: "A task transition is pending: the operator must bind it with set_risk_scope first. Then /af-goal resume." };
		if (externalBlockers.length && !externalBlockerAcknowledged) return { reason: "external_blocker", detail: `A specialist reported ${externalBlockers.length} external blocker${externalBlockers.length === 1 ? "" : "s"} that need your confirmation; then /af-goal resume.` };
		// An operation the goal already granted its one retry is not waiting for a human (goal-retry.ts).
		const recovery = recoveryHold(noProgress);
		if (recovery) return recovery;
		if (pressureRootState.pressure.phase === "failed") return { reason: "compaction_failed", detail: "Context compaction failed; run /compact or switch to a larger-context model, then /af-goal resume." };
		return null;
	}
	const goalLoop = createGoalLoop({
		// A settlement decides (achieved, continue): it observes the workspace now, never a display memo.
		store: goalStore, taskId: () => noProgress.taskId(), assertions: () => assertions, evaluate: () => goalState(true), block: goalBlock,
		// Only the goal that granted a retry may offer it: a re-confirmed goal has a new id, and its
		// follow-up must not ask for a retry the dispatch gate then refuses (retry_goal_inactive).
		notes: () => { const goalId = goalStore.current()?.goalId; return noProgress.goalRetries().filter(retry => retry.goalId === goalId).map(retry => goalRetryInstruction({ operationId: retry.operationId, agent: retry.agent ?? "the specialist" })); },
		// Pi refuses a prompt while compaction runs, before any input handler sees it; a
		// queued recovery turn (continuation or replayed input) already carries the task on.
		compacting: ctx => pressureRootState.automaticPending || pressureRootState.automaticRunning || pressureLifecycle.recoveryTurnPending() || !ctx.isIdle(),
		// A Durable Hub's turn runs in its host: Pi itself stays idle while a request is in flight.
		idle: ctx => ctx.isIdle() && !durable?.busy(),
		// Under Durable the input handler admits the follow-up and submits it as the next request.
		send: message => pi.sendUserMessage(message),
		notify: (ctx, message, level) => { try { ctx.ui.notify(message, level); } catch { /* print mode */ } },
		humanInput: () => { if (achievedGoalShown) { achievedGoalShown = null; refreshGoalView(); } },
		now: () => Date.now(),
	});
	/** Evaluate once and cache: painting the panel never computes a revision. */
	function refreshGoalView(): void {
		const goal = goalStore.current();
		const ownTask = !!goal && goal.taskId === noProgress.taskId();
		const shown = ownTask && (isLiveGoal(goal) || (goal!.status === "achieved" && achievedGoalShown === goal!.goalId)) ? goal! : null;
		if (!shown) goalViewCache = null;
		else {
			const evaluation = goalEvaluation();
			goalViewCache = { confirmedAt: shown.confirmedAt, view: { status: shown.status === "paused" ? "paused" : shown.status === "achieved" ? "achieved" : "active", ...(shown.pause ? { pauseReason: shown.pause.reason } : {}),
				rows: evaluation.rows.map(({ key, kind, label, status }) => ({ key, kind, label, status })), done: evaluation.done, total: evaluation.total, continuations: shown.continuations } };
		}
		const held = ownTask && isLiveGoal(goal);
		if (held !== goalToolsHeld) {
			goalToolsHeld = held;
			// At session start the capability step applies the catalog itself (getGoalHeld).
			if (goalSessionReady) { try { workModePolicy.refreshCapabilities(); applyWorkModeTools(); } catch { /* the next turn applies it */ } }
		}
		try { gridUI.updateWidget(); } catch { /* the panel repaints on the next refresh */ }
	}
	registerGoalCommand(pi, {
		store: goalStore, controller: goalController, taskId: () => noProgress.taskId(), evaluate: goalEvaluation, now: () => Date.now(),
		requestFromOperator: (condition, ctx) => {
			if (pressureRootState.automaticPending || pressureRootState.automaticRunning || (!ctx.isIdle() && !goalLoop.runActive())) return "Context compaction is running, so the request was not sent. Run /af-goal again when it finishes.";
			goalLeaseTaskId = noProgress.taskId(); workModePolicy.refreshCapabilities(); applyWorkModeTools();
			// A user-role turn keeps the operator prompt; a custom message would not (goal-pi.integration.test.ts).
			if (ctx.isIdle()) pi.sendUserMessage(goalRequestText(condition)); else pi.sendUserMessage(goalRequestText(condition), { deliverAs: "followUp" });
			return null;
		},
		resumeBlocked: () => goalBlock()?.detail ?? null,
		assertions: () => assertions,
		afterActivation: ctx => goalLoop.activated(ctx),
	});
	// Set when a Hermes watchdog request starts or joins the run; cleared when it settles.
	let goalWatchdogTurn = false;
	registerGoalTools(pi, {
		// The source comes from what started the turn, never from the tool's arguments.
		propose: async ({ condition, checklist }, ctx, signal) => {
			const origin = goalProposalSource({ watchdogTurn: goalWatchdogTurn, inbound: coms.servingInbound });
			if ("refused" in origin) return { status: "refused", reason: "watchdog_turn", message: origin.refused };
			if (checklist === undefined) return goalController.propose({ condition, source: origin.source }, ctx, signal);
			// The same rules as set_assertions: every row names its source.
			const verdict = validateAssertionBatch(checklist);
			if (!verdict.ok) return { status: "refused", reason: "invalid_checklist", message: `No goal was proposed: ${verdict.refusal!.replace(/^Ledger unchanged: /, "")}` };
			return goalController.propose({ condition, source: origin.source, checklist: verdict.assertions.map(a => ({ ...a, status: "open" as const })) }, ctx, signal);
		},
		pause: reason => operatorPause(goalStore, noProgress.taskId(), reason, Date.now()),
	});
	registerSetRiskScope(pi, toolCtx);
	registerVerificationContract(pi, toolCtx);
	registerComsTools(pi, toolCtx);
	registerFleetTools(pi, toolCtx);
	registerFilesystemTool(pi, {
		enabled: () => resolveAssist(readActiveProfile()?.profile.assist)['deterministic-tools'],
		sessionDir: () => sessionDir,
		policyRoots: () => sessionOverrides?.policyRoots,
		managedReadbackAllowed: handle => discoveryManagedReadbackAllowed(pi,handle),
	});

	const researchControls = createResearchControls({
		runtime: researchRuntime,
		refresh: () => {},
		getAgents: () => agentStates, displayName, modelWorkBlocked: () => false,
		cancelWait: (state, kind) => cancelLocalWaitOnly({ abort: state.comsAbort, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), event: { kind } }),
		cancelOwned: state => { fenceOperatorCancel(state); cancelLocalOwnedProcess({ process: state.proc, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), treeKill: killPiTree }); },
		restartSpecialist: async (state: AgentState, ctx, ingress) => {
   if(state.resumeContract?.worktreeId){
    ctx.ui.notify("Restart this worktree review through dispatch_agent with the original checkout and commit range.", "warning");
    return;
   }
			const key = state.def.name.toLowerCase();
			const peerRestart = () => {
				if (state.lastBackend !== "coms") return undefined;
				const access = dispatchAccess(state.def);
				if (!mayRouteToComs(key) || (access.writable === false && !isInspectionAccess(access)) ||
					isolatedWriterAgents.has(key) || effectiveProcessStage(processState, 'confirmation')) return undefined;
				const route = resolveDispatchBackend({ agentName: key, policy: dispatchPolicy, livePeerNames: peersInScope().map(peer => peer.name) });
				// Pin a live peer: disappearance or a later peer gate must not fall through
				// to an unowned Legacy child. The peer-required wait already has no fallback.
				return route.backend === 'coms' ? 'coms' as const : route.backend === 'await-coms' ? 'auto' as const : undefined;
			};
			const refuseLocalRestart = () => ctx.ui.notify('Durable local restart refused: no live command owner is bound to a new worker attempt. No local restart started.', 'warning');
			let backend: 'auto' | 'coms' = 'auto';
			if (durable) {
				if (state.proc || (state.status === 'running' && state.lastBackend !== 'coms')) { refuseLocalRestart(); return; }
				const peer = peerRestart();
				if (!peer) {
					const dispatchId = state.dispatchId;
					const operation = dispatchId ? noProgress.byDispatch(dispatchId) : undefined;
					const latest = operation?.attempts.at(-1);
					const invocation = operation && latest ? noProgress.invocation(operation.operationId, latest.attemptId) : undefined;
					const params = invocation?.tool === 'dispatch_agent' ? invocation.params as DispatchAgentParams : undefined;
					if (ingress !== 'slash' || !operation || operation.abandoned || operation.taskId !== noProgress.taskId() ||
						!latest || !latest.completed || latest.category || latest.dispatchId !== dispatchId ||
						state.status === 'running' || state.proc || state.comsAbort || state.lastBackend !== 'native' ||
						!params || params.backend !== 'native' || normalizeAgentInput(params.agent) !== key || !isReviewerRole(key) ||
						!isInspectionAccess(dispatchAccess(state.def, params.review_mode))) { refuseLocalRestart(); return; }
					try {
						const outcome = await durable.withRoleCommand(ctx, 'inspection-restart', JSON.stringify(['af-agents-restart', key, operation.operationId, latest.attemptId]), async (read, owner) => {
							if (!read.dispatchResult) throw Error('Guarded dispatch unavailable');
							return read.dispatchResult({ ...params }, owner, () => {
								const current = noProgress.inspect(operation.operationId);
								const attempt = current?.attempts.at(-1);
								return agentStates.get(key) === state && state.dispatchId === dispatchId && state.status !== 'running' && !state.proc && !state.comsAbort &&
									!!current && !current.abandoned && attempt?.attemptId === latest.attemptId && !!attempt.completed && !attempt.category && !peerRestart();
							});
						});
						ctx.ui.notify(outcome.result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'), outcome.isError ? 'warning' : 'info');
					} catch { refuseLocalRestart(); }
					return;
				}
				backend = peer;
			}
			const restartingOwnChild = !!state.proc && state.status === "running";
			if (state.lastBackend === "coms" && (state.comsAbort || [...activeWriters.values()].some(writer => writer.agent.toLowerCase() === key))) {
				ctx.ui.notify("Wait for the peer's terminal reply before restarting this dispatch.", "warning");
				return;
			}
			if (state.status === "running" && (state.proc || state.comsAbort)) {
				let resolveTermination!: () => void;
				const terminated = new Promise<void>(resolve => { resolveTermination = resolve; });
				state.onTerminate = resolveTermination;
				fenceOperatorCancel(state);
				if (state.proc) { state.killedByOperator = true; state.restarting = true; if (state.dispatchId) proactiveRuntime?.abort(safeAgentKey(state.def.name), state.dispatchId); killPiTree(state.proc); }
				else await cancelLocalWaitOnly({ abort: state.comsAbort, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), event: { kind: "restart" } });
				await terminated;
			}
			if (durable && backend === 'auto') {
				const peer = peerRestart();
				if (!peer) { refuseLocalRestart(); return; }
				backend = peer;
			}
			const access = { ...dispatchAccess(state.def), comsWriter: mayRouteToComs(key) };
			const needsWriter = isTrackedAccess(access) || access.comsWriter;
			const otherWriter = [...activeWriters.values()].some(writer => !(restartingOwnChild && writer.agent.toLowerCase() === key));
			if (needsWriter && otherWriter) {
				ctx.ui.notify("Wait for the active writer to finish before restarting this dispatch.", "warning");
				return;
			}
			const release = needsWriter ? reserveUnisolatedWriter(key) : undefined;
			try {
				state.sessionFile = null;
				const result = await dispatchAgent(state.def.name, state.task, ctx, [], state.lastScope ?? state.resumeContract?.scope ?? [], undefined, backend, false, undefined, [], access);
				pi.sendMessage({ customType: "agent-restart-result", content: `[${displayName(state.def.name)}] restarted by operator and ${result.exitCode === 0 ? "completed" : "failed"} in ${Math.round(result.elapsed / 1000)}s.`, display: true }, { deliverAs: "followUp", triggerTurn: true });
			} finally { release?.(); }
		},
	});

	// ── ask_user Tool (dispatcher → human) ──
	//
	// We do NOT register `ask_user` here. The recommended companion package
	// `pi-ask-user` (see docs/pi-setup.md) owns that tool name with a richer
	// implementation. Registering our own conflicts regardless of load order:
	//   - if we register first, pi-ask-user fails to load
	//   - if pi-ask-user registers first, our registration fails
	// and pi has no synchronous probe at load time — `pi.getAllTools()` is
	// a runtime action method that throws when called from the factory.
	//
	// Instead, in `session_start` (where action methods ARE allowed) we check
	// `pi.getAllTools()`, gate `ask_user` into `setActiveTools` only if present,
	// and warn the user to `pi install npm:pi-ask-user` if it's missing.


	// ── Commands ─────────────────────────────────

	// /af-config and Alt+, — read-only configuration screen (shared with coms peers via lib/fleet-config).
	const fleetConfigUi = createFleetConfigUi({
		readHubOverrides: cwd => parseAgentTeamOverrides(cwd),
		livePeerNames: () => identity ? readAllRegistryEntries(identity.project).map(entry => entry.name) : [],
		runtimeRows: () => [
			{ label: "Work mode", detail: workModeStatusText(), origin: "runtime" },
			{ label: "Roles", detail: (({ roles, missing }) => `researcher via spawn_research${roles ? `; ${roles}` : ""}${missing ? ` · not installed: ${missing}` : ""} · ${agentStates.size} on the roster · ${PRACTICE_IDS.length} practices`)(rosterRoles()), origin: "config/roles.ts" },
			{ label: "Coms identity", detail: identity ? `${identity.name}@${identity.project}${comsReady ? "" : " · not ready"}` : "not connected", origin: "runtime" },
			// Moved here from the Fleet dashboard so the metadata never pushes worker rows down.
			...taskTriageRuntimeRows(fleetSource.snapshot(Date.now()).taskTriage),
			{ label: "Node", detail: process.version, origin: "runtime" },
			{ label: "Related screens", detail: "/af-agents-list · /af-dispatch-policy · /af-context · /af-allowed · /af-coms", origin: "runtime" },
		],
	});
	const openFleetConfig = (ctx: ExtensionContext, args = "") => fleetConfigUi.open(ctx, args);

	const commandCtx: CommandContext = {
		setWidgetContext: ctx => { widgetCtx = ctx; },
		modelCommands: {
			policy: modelPolicy,
			activeAgents: agentStates,
			getResearchPersonas: () => researchPersonas,
			getProfiles: () => modelProfiles,
			prefersComs: name => prefersComsRoute(name),
			updateWidget,
			shortModel,
			activateProfile: (name, profile, ctx) => {
				profileCommandContext = ctx;
				return profileActivation.activate(name, profile);
			},
			applyWorkModeTools,
			openSubstitutions: ctx => openFleetDashboard(ctx, true),
			applySubstitution: (source, target, ctx) => modelPolicy.applySessionSubstitution(source, target, {
				loadAvailable: current => loadAvailableModelChoices(ctx, current),
				// Pi's RPC UI forwards the existing substitution "success" severity verbatim.
				notify: (message, level) => ctx.ui.notify(message, level as Parameters<typeof ctx.ui.notify>[1]),
			}),
		},
		handleTaskTriageRecover: () => {
			if (!processPersistenceBlocked) return false;
			try {
				const recovered = recoverTaskTriageProcessState({ state: processState, current: taskTriage?.current ? { taskId: taskTriage.current.taskId, evaluationId: taskTriage.current.evaluationId, inputRevision: taskTriage.current.revision, assessment: taskTriage.current.assessment } : null,
					taskId: noProgress.taskId(),
					append: record => pi.appendEntry("agent-hub-process-state", record),
					entries: () => currentCtx ? projectTaskTransition(journalEntries(currentCtx)).entries : [],
				});
				processState = recovered;
				processPersistenceBlocked = false;
				resolveIncomingCapabilities(""); applyWorkModeTools();
				return true;
			} catch { return false; }
		},
		handleTaskTriageWaive: async (args, ctx) => {
			const [id, ...words] = args.trim().split(/\s+/);
			const addition = processState.additions?.find(a => a.id === id && a.status === "active" && a.taskId === noProgress.taskId());
			if (!addition || !words.length || processBlock()) return false;
			const next = await confirmTaskTriageWaiver(processState, { taskId: addition.taskId, evaluationId: addition.evaluationId, inputRevision: addition.inputRevision, additionId: id, reason: words.join(" ") }, {
				taskId: () => noProgress.taskId(), inputRevision: () => taskTriage?.current?.revision ?? "",
				ask: (nonce, question, askCtx, signal) => requestRuntimeAsk(pi.events, nonce, question, askCtx, signal, undefined, 'permission'),
				startWait: nonce => executionHistory.startAskUser(nonce), endWait: (nonce, sameTask) => { const wait = executionHistory.endAskUser(nonce, Date.now()); if (sameTask && wait > 0) taskClock = addTaskClockWait(taskClock, wait); },
				persist: value => pi.appendEntry("agent-hub-process-state", processAuditRecord(value, evaluateProcessObligations(value, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() }))),
			}, ctx);
			if (next) processState = next;
			return !!next;
		},
		handleAudit: async (ctx, args = "") => {
			const input = proactiveReportInput();
			await showSessionAudit(ctx, sessionDir, input && { ...input, labels: commandProactiveLabels(sessionDir, args) }, {
				...taskTriageMetadata(), activity: taskTriageActivity?.live(),
			}, executionTrace.snapshot());
		},
		handleRetry: async (args, ctx) => {
            const dispatchId = args?.trim();
            if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(dispatchId)) { ctx.ui.notify("Usage: /af-retry <dispatchId>", "error"); return; }
            const op = noProgress.byDispatch(dispatchId), attempt = op?.attempts.find(a => a.dispatchId === dispatchId);
            if (!op || !attempt) { ctx.ui.notify("Unknown dispatch ID; no retry authorized.", "error"); return; }
            await commandCtx.handleRecover(`retry ${op.operationId} ${attempt.attemptId}`, ctx);
        },
        handleRecover: async (args, ctx) => {
            await runRecoverCommand(args, ctx, {
                noProgress,
                continueTask,
                reportContinuation: (content, details) => pi.sendMessage({ customType: 'agent-hub-recovery-continuation', content, display: true, details }, { deliverAs: 'followUp', triggerTurn: false }),
                currentRevision: cwd => scopes => revisionOf(cwd, [...scopes]),
                confirm: confirmRecoverAction,
                askPorts: (op, attempt, action) => ({
                    taskId: () => noProgress.taskId(), language: () => userLanguage,
                    ask: (id: string, params: any, askCtx: any, signal: AbortSignal) => requestRuntimeAsk(pi.events, id, params, askCtx, signal),
                    startWait: (id: string) => executionHistory.startAskUser(id),
                    endWait: (id: string, sameTask: boolean) => { const wait = executionHistory.endAskUser(id, Date.now()); if (sameTask && wait > 0) taskClock = addTaskClockWait(taskClock, wait); },
                    valid: () => { const current = noProgress.inspect(op.operationId); return current?.attempts.at(-1)?.attemptId === attempt.attemptId && (action === "abandon" ? !current.abandoned && noProgress.isIdle(op.executor) : noProgress.canAuthorize(op.operationId, attempt.attemptId)); },
                    consume: (nonce: string) => action === "abandon" ? noProgress.abandon(op.operationId, attempt.attemptId, nonce) : attempt.category === "indeterminate" ? noProgress.authorizeIndeterminate(op.operationId, attempt.attemptId, nonce) : noProgress.authorize(attempt.dispatchId),
                }),
            });
        },

		handleAgentsList: async (_args, _ctx) => {
			widgetCtx = _ctx;
			await openFleetDashboard(_ctx);
		},
		handleAgentsHistory: async (_args, ctx) => {
			widgetCtx = ctx;
			await openHistory(ctx, executionHistory, () => "Agent Hub");
		},
		handleAgentsKill: async (args, ctx) => { widgetCtx = ctx; await researchControls.handleKill(args, ctx); },
		handleAgentsRestart: async (args, ctx) => { widgetCtx = ctx; await researchControls.handleRestart(args, ctx); },
		handleContext: async (_args, ctx) => {
			widgetCtx = ctx;
			await openContextBudget(ctx);
		},
		handleConfig: async (args, ctx) => {
			widgetCtx = ctx;
			await openFleetConfig(ctx, args);
		},
		handleHubTiming: async (args, ctx) => {
			const action = args.trim();
			if (action === "start") startHubSyncTiming();
			else if (action === "stop") stopHubSyncTiming();
			else if (action && action !== "report") {
				ctx.ui.notify("Usage: /af-hub-timing [start|report|stop]", "warning");
				return;
			}
			ctx.ui.notify(reportHubSyncTiming(), "info");
		},
		handleHubReport: async (args, ctx) => {
			widgetCtx = ctx;
			const fmtTok = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
			const renderReport = (label: string, r: TurnReport): string => {
				const billed = r.dispatches.reduce((n, d) => n + d.billed, 0);
				const out = r.dispatches.reduce((n, d) => n + d.out, 0);
				const rows = r.dispatches.map(d => `  ${d.agent}: ${d.status} in ${Math.round(d.elapsed / 1000)}s · ${fmtTok(d.billed)} billed / ${fmtTok(d.out)} out`);
				return [
					`${label} — ${r.dispatches.length} dispatch(es) · ${r.research} research · ` +
						`${fmtTok(billed)} billed / ${fmtTok(out)} out · ${r.recycles} recycle(s) · ${r.driftStops} drift stop(s) · ${r.refusals} refusal(s)`,
					...rows,
				].join("\n");
			};
			const lines: string[] = [];
			if (turnReport.dispatches.length > 0 || turnReport.research > 0 || turnReport.refusals > 0) {
				lines.push(renderReport("Current turn", turnReport));
			}
			if (lastTurnReport) lines.push(renderReport("Last turn", lastTurnReport));
			// The task's usage counters live here and in /af-audit only, never in the status line or the prompt.
			lines.push(`Task — ${taskDispatchCount} dispatch(es) · ${taskResearchCount} research · ${taskReviewRounds} review round(s) · ${Math.round(budgetCtx.taskActiveElapsedMs() / 60_000)} min active`);
			lines.push(
				`Session — ${sessionTotals.turns} dispatching turn(s) · ${sessionTotals.dispatches} dispatch(es) · ${sessionTotals.research} research · ` +
				`${fmtTok(sessionTotals.billed)} billed / ${fmtTok(sessionTotals.out)} out · ${sessionTotals.recycles} recycle(s) · ` +
				`${sessionTotals.driftStops} drift stop(s) · ${sessionTotals.refusals} refusal(s)`,
			);
			const sweep = unaddressedPeerSweep(Array.from(hubSpawnedPeers.values()));
			if (sweep) lines.push(sweep.message);
			const trace = readWatchdogEvents(sessionDir);
			lines.push(`Watchdog System 1 — ${JSON.stringify(buildWatchdogReport(trace.events, watchdogActivity?.live(), trace.integrity))}`);
			const proactiveInput = proactiveReportInput();
			lines.push(`Proactive review — ${JSON.stringify(proactiveInput ? buildProactiveReport({ ...proactiveInput, labels: commandProactiveLabels(sessionDir, args) }) : readProactiveReport(sessionDir))}`);
			ctx.ui.notify(lines.join("\n\n"), "info");
		},
		handleZoom: async (args, ctx) => {
			widgetCtx = ctx;
			const arg = args?.trim() || "";
			const rid = parseResearchHandle(arg);
			const target: Zoomable | undefined = rid != null
				? researchStates.get(rid)
				: arg
					? agentStates.get(arg.toLowerCase()) ?? findDelegationChild(arg)?.child
					: undefined;
			if (!target) {
				const rosterKnown = Array.from(agentStates.values()).map(s => displayName(s.def.name)).join(", ");
				const researchKnown = Array.from(researchStates.values()).map(s => `r${s.id}`).join(", ");
				const childKnown = Array.from(agentStates.values())
					.flatMap(s => Array.from(s.delegations?.keys() || [])).join(", ");
				const known = [rosterKnown, researchKnown, childKnown].filter(Boolean).join(", ");
				ctx.ui.notify(`Usage: /af-zoom <name|rN|child-id>. Known: ${known || "none"}`, "error");
				return;
			}
			const rowKey = (rid != null ? `r${rid}` : arg).toLowerCase();
			const row = fleetRows(true).find(r => r.key.toLowerCase() === rowKey);
			if (row) await openFleetDetail(row, ctx);
			else await openZoom(target, ctx);
		},
		handleDispatchPolicy: async (_args, ctx) => {
			widgetCtx = ctx;
			const live = new Set(comsReady && identity ? peersInScope().map(e => e.name.toLowerCase()) : []);
			// Routes are keyed by role (D11); a parallel instance uses its role's route and peer address.
			const lines = Array.from(agentStates.values()).map(s => {
				const key = s.def.name.toLowerCase();
				const route = policyRoute(dispatchPolicy, key);
				if (!prefersComsRoute(key)) return `${displayName(s.def.name)}: native`;
				const peer = String(route?.peer || basePersonaName(key)).toLowerCase();
				const fb = route?.fallback === "none" ? "coms-required" : "coms, fallback native";
				return `${displayName(s.def.name)}: ${fb} — peer ${peer} ${live.has(peer) ? "LIVE" : "not in pool"}`;
			});
			const policyPath = join(ctx.cwd || process.cwd(), ".pi", "agents", "dispatch-policy.yaml");
			const src = existsSync(policyPath) ? ".pi/agents/dispatch-policy.yaml" : "(no dispatch-policy.yaml — all native)";
			ctx.ui.notify(
				`Dispatch backends — ${src}, default: ${dispatchPolicy.default}\n${lines.join("\n") || "(no dispatchable role installed)"}\n` +
				`Routing is decided per dispatch against the live coms pool (/af-coms to refresh).`,
				"info",
			);
		},
		handleWatchdog: async (args, ctx) => {
			widgetCtx = ctx;
			const parts = (args || "").trim().split(/\s+/).filter(Boolean);
			if (parts.length === 0) {
				const perAgent = watchdogAgentOverrides.size > 0
					? Array.from(watchdogAgentOverrides.entries()).map(([k, v]) => `${k}: ${v}`).join(", ")
					: "(none)";
				ctx.ui.notify(
					`Drift watchdog: ${watchdogSetting} (hub-wide)\nPer-agent overrides: ${perAgent}\n` +
					`Judge model: ${watchdogJudgeModel || "(researcher persona's, else dispatcher's)"}\n` +
					`${formatWatchdogStatus(watchdogSystem1, watchdogActivity)}\n` +
					`Usage: /af-watchdog on|off|auto — or /af-watchdog <agent> on|off|clear`,
					"info",
				);
				return;
			}
			if (parts.length === 1) {
				const setting = normalizeWatchdogSetting(parts[0]);
				if (!setting) {
					ctx.ui.notify(`Unknown setting "${parts[0]}" — expected one of: ${WATCHDOG_SETTINGS.join(", ")} (or /af-watchdog <agent> on|off|clear)`, "error");
					return;
				}
				watchdogSetting = setting;
				ctx.ui.notify(`Drift watchdog → ${setting} (applies from the next dispatch)`, "info");
				return;
			}
			const agentKey = normalizeAgentInput(parts[0]);
			const value = parts[1].toLowerCase();
			if (!agentStates.has(agentKey)) {
				ctx.ui.notify(`"${parts[0]}" is not a dispatchable role or instance (${Array.from(agentStates.values()).map(s => s.def.name).join(", ")})`, "error");
				return;
			}
			if (value === "clear") {
				watchdogAgentOverrides.delete(agentKey);
				ctx.ui.notify(`Drift watchdog override cleared for ${agentKey} (hub-wide setting "${watchdogSetting}" applies)`, "info");
				return;
			}
			if (value !== "on" && value !== "off") {
				ctx.ui.notify(`Per-agent watchdog must be on, off, or clear — got "${parts[1]}"`, "error");
				return;
			}
			watchdogAgentOverrides.set(agentKey, value);
			ctx.ui.notify(`Drift watchdog for ${agentKey} → ${value} (overrides the hub-wide "${watchdogSetting}")`, "info");
		},
		handleComs: async (args, ctx) => {
			if (!comsReady) { ctx.ui.notify("coms is not active in this session.", "warning"); return; }
			await coms.updateScope((args ?? "").trim(), ctx);
		},
		handleHandoff: async (args, ctx) => {
			if (!comsReady) { ctx.ui.notify("coms is not active in this session — /af-handoff unavailable.", "warning"); return; }
			const target = (args ?? "").trim();
			if (!target) {
				ctx.ui.notify("Usage: /af-handoff <peer>. See the coms pool for live peer names.", "error");
				return;
			}
			const peer = resolveTarget(target);
			if (!peer) {
				ctx.ui.notify(`coms: no live peer "${target}". Use /af-coms to refresh the pool.`, "error");
				return;
			}
			const refusal=profilePeerGate({ peerModel: peer.model, targetResolved: true });if(refusal){ctx.ui.notify(refusal.content[0].text,"error");return;}
			const handoffToken = crypto.randomBytes(8).toString("hex");
			hubStateCtx.setPendingHandoff({ target: peer.name, token: handoffToken });
			pi.sendMessage({
				customType: "coms-handoff",
				content:
					`HANDOFF REQUEST → peer "${peer.name}".\n\n` +
					`Compose a SELF-CONTAINED handoff brief (the peer does NOT share your context): state the ` +
					`overall goal, what's been done so far, key decisions and constraints, the current status, ` +
					`and the concrete next steps you want the peer to take. Then call ` +
					`coms_send(target: "${peer.name}", handoff_token: "${handoffToken}", prompt: <the brief only; the hub appends the verification ledger and artifact index in code only when this token matches>), coms_await its msg_id, and relay ` +
					`the peer's reply to me in ${userLanguage}.`,
				display: true,
			}, { deliverAs: "followUp", triggerTurn: true });
			ctx.ui.notify(`Handoff to ${peer.name}: asking the dispatcher to compose a brief…`, "info");
		},
		handleCompound: async (args, ctx) => {
			// Compound learning is an editor assignment with the documentation practice (PLAN-11-01).
			if (!agentStates.has("editor")) {
				ctx.ui.notify(
					"compound: the editor role is not installed — run agent-fleet setup, then re-run /af-compound.",
					"warning",
				);
				return;
			}
			const focus = (args ?? "").trim();
			const rulesLine = projectRulesDirs.length > 0
				? projectRulesDirs.join(", ")
				: "(none declared in .ai/agent-fleet-overrides.md — the editor must locate an existing rules tree or, failing that, propose lessons without writing)";
			const docsLine = projectDocsPaths.length > 0
				? projectDocsPaths.join(", ")
				: "(none declared)";
			pi.sendMessage({
				customType: "compound-learning",
				content:
					`COMPOUND REQUEST — capture this session's lessons into the project's rules and docs (compound-learning pass).\n\n` +
					`1. From THIS session's context, compose a candidate-lessons brief: user corrections, review findings that recurred, ` +
					`wrong assumptions that cost rework, debugging root causes, and changes that invalidated existing docs. At most 5 lessons; ` +
					`each is one imperative sentence plus a one-line Why (the failure it prevents) and a one-line Evidence (what happened this session). ` +
					`${focus ? `Focus especially on: ${focus}. ` : ""}` +
					`If nothing rises to a lesson, tell the user there is nothing worth compounding and stop.\n` +
					`2. Follow Decision routing to confirm the list with the user in ${userLanguage}. Wait for explicit approval of the final wording before dispatch.\n` +
					`3. Dispatch agent "editor" with practices ["documentation"] and a SELF-CONTAINED task (it shares none of your context) containing: the approved lessons verbatim ` +
					`(with Why + Evidence); the project rule folders: ${rulesLine}; the docs entry points: ${docsLine}; the assertion ledger path ` +
					`.pi/agent-sessions/assertions.json (when it exists); and the instruction to read skills/compound-learning/SKILL.md and follow it exactly — ` +
					`dedupe index-first against the existing rule tree, minimal diffs on existing files, caps of 5 lessons / 1 new file. State that the user ` +
					`already approved this lesson list, so it may apply without a second gate. Pass the relevant review/return/evidence artifact paths via the ` +
					`dispatch's artifacts array — paths only, never pasted bodies.\n` +
					`4. Relay the editor's file-by-file result to me in ${userLanguage}.`,
				display: true,
			}, { deliverAs: "followUp", triggerTurn: true });
			ctx.ui.notify("Compound: asking the dispatcher to compose the candidate-lessons brief…", "info");
		},
		handlePoll: async (args, ctx) => {
			// No in-place transcript update exists in the Pi SDK: a live widget, then one outcome entry.
			await withProfileWork(() => presentAfPollCommand({ args: args ?? "", ...hubPollPorts(ctx, "/af-poll") }, {
				show: pollBlockWidget(ctx.ui),
				send: (message, options) => pi.sendMessage(message, options),
			}));
		},
		handleDebate: async (args, ctx) => {
			// Same presentation as /af-poll: a live widget redrawn in place, then one outcome entry.
			await withProfileWork(() => presentAfDebateCommand({ args: args ?? "", ...hubDebatePorts(ctx, "/af-debate") }, {
				show: debateBlockWidget(ctx.ui),
				send: (message, options) => pi.sendMessage(message, options),
			}));
		},
		getAgentsKillCompletions: prefix => completions.agentsKill(prefix),
		getZoomCompletions: prefix => completions.zoom(prefix),
		getAgentModelCompletions: prefix => completions.agentModels(prefix),
		getAgentModelThinkingCompletions: prefix => completions.agentThinking(prefix),
		getModelProfileCompletions: prefix => completions.modelProfiles(prefix),
		getSubstituteCompletions: prefix => completions.substitutions(prefix),
		getComsPeerCompletions: prefix => completions.comsPeers(prefix),
		getSubagentTargetCompletions: prefix => completions.subagentTargets(prefix),
	};

	// Keep the complete command surface flat and greppable in this composition root.
	registerAgentsList(pi, commandCtx);
	registerAgentsHistory(pi, commandCtx);
	registerContextCommand(pi, commandCtx);
	registerAudit(pi, commandCtx);
	registerConfig(pi, commandCtx);
	registerWatchdog(pi, commandCtx);
	registerHubReport(pi, commandCtx);
	registerHubTiming(pi, commandCtx);
	registerZoom(pi, commandCtx);
	registerAgentModel(pi, commandCtx);
	registerAgentModelThinking(pi, commandCtx);
	registerModels(pi, commandCtx);
	registerAgentModelsSubstitute(pi, commandCtx);
	registerDispatchPolicy(pi, commandCtx);
	registerAgentsKill(pi, commandCtx);
	registerAgentsRestart(pi, commandCtx);
	registerComs(pi, commandCtx);
	registerHandoff(pi, commandCtx);
	registerCompound(pi, commandCtx);
	registerPoll(pi, commandCtx);
	registerRetry(pi, commandCtx);
	registerRecover(pi, commandCtx);
	registerDebate(pi, commandCtx);
	registerTaskTriageRecover(pi, commandCtx);
	registerTaskTriageWaiver(pi, commandCtx);

	const detailPanel = createDetailPanel<AgentDef, AgentState, ResearchState>({
		getAgent: key => agentStates.get(key),
		getResearch: id => researchStates.get(id),
		parseResearchHandle,
		findDelegationChild,
		modelPolicy,
		displayName,
		shortModel,
		refreshUi: updateWidget,
		getDispatchPreference: name => prefersComsRoute(name.toLowerCase()) ? "coms" : "native",
		maxLiveEntryChars: MAX_LIVE_ENTRY_CHARS,
		getProactive: () => fleetSource.snapshot(Date.now()).proactive,
		readProactiveEvidence: (finding) => proactiveRuntime?.findings.readback(finding.snapshotHandle, finding.snapshotHash, finding.snapshotId, finding.unitId, finding.excerptHash) ?? null,
		currentFleetRow: key => fleetSource.rows(Date.now(), { showFinished: true }).find(row => row.key === key),
	});
	const { openFleetDetail, loadAvailableModelChoices } = detailPanel;

	fleetActions = createFleetActions<AgentState, ResearchState>({
		getRows: () => fleetSource.rows(Date.now(), { showFinished: true }),
		getAgents: () => agentStates,
		getResearch: () => researchStates,
		parseResearchHandle,
		displayName,
		modelWorkBlocked: () => false,
		restartSpecialist: researchControls.restartSpecialist,
		removeResearch: researchControls.remove,
		killSpecialistProcess: state => { fenceOperatorCancel(state); cancelLocalOwnedProcess({ process: state.proc, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), treeKill: killPiTree }); },
		abortComs: state => { state.comsAbort?.(); },
		openDetail: openFleetDetail,
		generation: () => fleetUiGeneration,
	});
	let fleetShowFinished = false;
	let fleetFilter = "";
	const fleetDashboard = createFleetDashboard<AgentDef, AgentState, ResearchState>({
		onThinkingChanged: updateWidget,
  openSystem1: ctx => openSystem1Communication(ctx, communicationStore),
		getFleetRows: (now, unfiltered) => fleetSource.rows(now, unfiltered ? { showFinished: true } : { showFinished: fleetShowFinished, query: fleetFilter }),
		getTaskTriage: () => fleetSource.snapshot(Date.now()).taskTriage,
		getGoalBadge: () => goalViewCache ? goalHeaderBadge(goalViewCache.view) : undefined,
		getOperator: () => operatorView(),
		getProactive: () => fleetSource.snapshot(Date.now()).proactive,
		readProactiveEvidence: (finding) => proactiveRuntime?.findings.readback(finding.snapshotHandle, finding.snapshotHash, finding.snapshotId, finding.unitId, finding.excerptHash) ?? null,
		actions: fleetActions,
		getAgents: () => agentStates,
		getResearch: () => researchStates,
		getShowFinished: () => fleetShowFinished,
		setShowFinished: value => { fleetShowFinished = value; },
		getFilter: () => fleetFilter,
		setFilter: value => { fleetFilter = value; },
		parseResearchHandle,
		displayName,
		shortModel,
		thinkingSuffix,
		modelWithThinking,
		resolvedThinking,
		abbreviatePeerModel: abbreviateModel,
		modelPolicy,
		loadAvailableModels: loadAvailableModelChoices,
		openDetail: openFleetDetail,
		openHistory: ctx => openHistory(ctx, executionHistory, () => "Agent Hub"),
		openConfig: ctx => fleetConfigUi.open(ctx as ExtensionContext),
		modelWorkBlocked: () => false,
		restartSpecialist: researchControls.restartSpecialist,
		removeResearch: researchControls.remove,
		killSpecialistProcess: state => { fenceOperatorCancel(state); cancelLocalOwnedProcess({ process: state.proc, monitorBridge, monitorKey: monitorKeyForAgent(state.def.name, state.dispatchId ?? state.runCount), treeKill: killPiTree }); },
		abortComs: state => { state.comsAbort?.(); },
		getComsLines: (width, theme) => poolPresentation.render(width, theme),
  getConnectionLines: width => codexControls.lines().map(line=>truncateToWidth(line,width)),
  getCodexChats:()=>codexControls.rows(),
  codexChatAction:async(kind,namespace)=>{if(!currentCtx)throw Error('native_pi_ui_unavailable');await codexControls.action(kind,namespace,currentCtx);},
	});
	const { fleetRows, openFleetDashboard: openFleetDashboardRaw } = fleetDashboard;
	const openFleetDashboard = (ctx: any, startSubstitution = false) => openFleetDashboardRaw(ctx, startSubstitution);

	const contextBudgetUi = createContextBudgetUi<AgentDef, AgentState, ResearchState>({
		getAgents: () => agentStates,
		getResearch: () => researchStates,
		getAllDefs: () => allAgentDefs,
		getResearchPersonas: () => researchPersonas,
		getPeers: () => peerCards.values(),
		modelPolicy,
		displayName,
		getProjectDocsPaths: () => projectDocsPaths,
		getUserLanguage: () => userLanguage,
		getDelegateExtensionPath: () => delegateExtPath,
		safeAgentKey,
		projectPolicyPaths: specialistProjectPolicyPaths,
		modelWindowLookup,
		getResearchTools: () => RESEARCH_TOOLS,
		getPromptLedger: () => lastHubLedger,
		getPressureState: () => contextPressureState,
		buildHubSystemPrompt: () => { buildHubSystemPrompt(); },
		getAllTools: () => typeof pi.getAllTools === "function" ? pi.getAllTools() : [],
		getActiveTools: () => typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [],
		getCommands: () => typeof pi.getCommands === "function" ? pi.getCommands() : [],
	});
	const { openContextBudget } = contextBudgetUi;

	// A delegate child anywhere on the roster, by its id (e.g. "quality-1").
	function findDelegationChild(arg: string): { child: DelegationChild; owner: AgentState } | null {
		const lower = arg.toLowerCase();
		for (const state of agentStates.values()) {
			const child = Array.from(state.delegations?.values() ?? []).find(candidate => candidate.id.toLowerCase() === lower);
			if (child) return { child, owner: state };
		}
		return null;
	}

	const completions = createCompletionPresentation({
		getAgents: () => agentStates.values(), getResearch: () => researchStates.values(),
		getResearchPersonas: () => researchPersonas, getModelProfiles: () => modelProfiles,
		getPeers: peersInScope, displayName, shortModel, resolvedModel, resolvedThinking,
		resolveThinkingLevel, resolvedSubagentModel,
		getSubagentOverride: (persona, role) => modelPolicy.getSubagentOverride(persona, role),
		getSubstitutionSources: () => modelPolicy.allKnownModels().map(spec => {
			const target = modelPolicy.getSubstitution(spec);
			return { spec, label: target ? `${spec} → ${target} (active this session)` : spec };
		}),
	});

	registerInputShortcuts(pi, {
		setWidgetContext: ctx => { widgetCtx = ctx; }, openFleetDashboard,
		openFleetConfig: ctx => openFleetConfig(ctx),
	});

	// Root owns subscription order; lifecycle modules own handler bodies.
	registerTurnPresence(pi, {
		beforeAgentPresence: () => { operatorRunStartedAt = Date.now(); pressureLifecycle.agentStart(); goalLoop.agentStart(); turnHandlers.beforeAgentPresence(); refreshFleetUi?.(); },
	});

	// /af-handoff <peer> — hand the session off to a coms peer. Per decision G1 we do NOT
	// extract the compaction summary; instead we ask the dispatcher LLM (next turn) to
	// compose a SELF-CONTAINED brief and coms_send it, then await + relay the reply.
	// /af-compound [focus] — end-of-session compound-learning pass. Mirrors /af-handoff's
	// shape: the dispatcher LLM (which saw the whole session) composes the
	// candidate-lessons brief itself, gates it on the user, then dispatches the
	// editor (documentation practice) to land the approved lessons per skills/compound-learning/SKILL.md.
	// The rules/docs targets come from the overrides file; artifacts travel as
	// paths through the dispatch's `artifacts` array, never as pasted bodies.
	// ── ask_user wait tracking (for /af-agents-history real-work) ──
	// pi-ask-user blocks the dispatcher turn while the human answers. Bracket each
	// ask_user call with its tool_execution start/end so /af-agents-history can subtract
	// that "away from keyboard" time from the dispatcher's real work.
	// T11 production pre-effect gate: operator direct side effects use the same task-scoped process state as child dispatch.
	pi.on("tool_call", async (event: any, ctx) => {
		const toolName = String(event.toolName || "").toLowerCase();
		const block = processBlock();
		const gate = ["bash", "edit", "write"].includes(toolName) ? processPreEffectGate(processState, "write") : null;
		const finishPolicy = beginRuntimeTrace(pi.events, { kind: "policy", id: `process:${event.toolCallId}`, parentId: String(event.toolCallId), source: "process", tool: toolName, rule: block?.reason ?? gate?.reason ?? "no_process_hold", reason: block?.reason ?? gate?.reason });
		try {
		// set_risk_scope binds the fence in the same task. ask_user reaches the human. Only the typed ledger read can inspect normal pending state without binding.
		// The first assistant step may emit several tools together. Refuse that whole step without aborting,
		// so the model can still call set_risk_scope. Abort only a later step that ignores the hint; terminate
		// alone cannot stop siblings whose calls already returned.
		const statusRead = block?.reason === "task_transition_pending" && event.toolName === "get_assertions";
		// A new goal resolves a pending transition itself: the human's one confirmation binds the input to the goal's new task.
		const goalProposal = block?.reason === "task_transition_pending" && toolName === "propose_goal";
		if (block && !statusRead && !goalProposal && toolName !== "set_risk_scope" && toolName !== "ask_user") {
			const decision = transitionToolDecision(transitionHintDelivered, transitionDiversions, block.message);
			transitionDiversions = decision.nextCount;
			transitionBatchRefused = true;
			if (decision.terminate) ctx?.abort?.();
			finishPolicy({ status: "blocked" });
			return { block: true, terminate: decision.terminate, reason: decision.reason };
		}
		if (toolName === "ask_user") {
			const reason = externalBlockerQuestionError(event.input, externalBlockerMarker);
			if (reason) { finishPolicy({ status: "blocked" }); return { block: true, reason }; }
		}
		if (!["bash", "edit", "write"].includes(toolName)) return;
		if (!gate) return;
		if (gate.reason !== "action_confirmation_unsupported") { finishPolicy({ status: "blocked" }); return { block: true, reason: gate.message }; }
		const bound = taskTriage?.current;
		// Pi's tool_call contract provides the exact call id and input; absent fields cannot be bound.
		if (!bound || bound.taskId !== noProgress.taskId() || !event.toolCallId || !event.input || !ctx) { finishPolicy({ status: "blocked" }); return { block: true, reason: gate.message }; }
		const action = { taskId: bound.taskId, inputRevision: bound.revision, actionId: String(event.toolCallId), operation: String(event.toolName), target: crypto.createHash("sha256").update(JSON.stringify(event.input)).digest("hex"), cwd: ctx.cwd };
		const observeAction = (status: TaskTriageActionObservation) => {
			try { const record = taskTriageActionAuditRecord(action, status); if (record) pi.appendEntry("agent-hub-task-triage-action-observation", record); }
			catch { /* Diagnostic trace cannot alter effect authorization. */ }
		};
		observeAction("requested");
		let presentationFailure = "";
		const grant = await confirmTaskTriageAction(action, {
			relay:permissionRelay,permissionAudit:entry=>pi.appendEntry('task-triage-permission-decision',entry),
   presentationRefused: reason => { presentationFailure = `Task-triage approval was not shown: ${reason}. Exact action presentation refused; no authorization issued.`; },
			taskId: () => noProgress.taskId(), inputRevision: () => taskTriage?.current?.revision ?? "",
			ask: (id, question, askCtx, signal) => requestRuntimeAsk(pi.events, id, question, askCtx, signal, { parentId: action.actionId, source: "task-triage" }, 'permission'),
			startWait: id => executionHistory.startAskUser(id), endWait: (id, sameTask) => { const wait = executionHistory.endAskUser(id, Date.now()); if (sameTask && wait > 0) taskClock = addTaskClockWait(taskClock, wait); },
		}, ctx, contract => { pi.appendEntry("agent-hub-task-triage-action-grant", contract); return true; }, undefined, { input: event.input, cwd: ctx.cwd });
		if (processBlock() || ctx.cwd !== action.cwd || String(event.toolName) !== action.operation || String(event.toolCallId) !== action.actionId
			|| noProgress.taskId() !== action.taskId || taskTriage?.current?.revision !== action.inputRevision
			|| crypto.createHash("sha256").update(JSON.stringify(event.input)).digest("hex") !== action.target) { finishPolicy({ status: "blocked" }); return { block: true, reason: "Action changed while confirmation was pending; effect refused." }; }
		if (!grant || !consumeActionGrant(grant, action)) { observeAction("not_granted"); finishPolicy({ status: "blocked" }); return { block: true, reason: presentationFailure || gate.message }; }
		try { pi.appendEntry("agent-hub-task-triage-action-consumed", action); }
		catch { observeAction("consumption_failed"); finishPolicy({ status: "blocked" }); return { block: true, reason: "One-use authorization consumption could not be persisted; effect refused." }; }
		} catch (error) { finishPolicy({ status: "failed" }); throw error; }
		finally { finishPolicy({ status: "allowed" }); }
	});
	pi.on("tool_execution_start", async event => turnHandlers.toolStart(event));
	observeAskUserResults(({ params, result, phase }) => {
		const pack = capabilityConfirmationPack(params.context);
		if (!pack) return;
		if (phase === "start") workModePolicy.setCapabilityConfirmation(pack, "pending");
		else {
			const outcome = confirmationOutcome(result);
			if (!outcome) return;
			workModePolicy.setCapabilityConfirmation(pack, outcome);
			resolveIncomingCapabilities("");
			applyWorkModeTools();
		}
	});

	pi.on("tool_execution_end", async event => turnHandlers.toolEnd(event));

	// ── System Prompt Override ───────────────────


	const hubPromptCtx: HubPromptContext = {
		getTriageBeforeDispatch: () => triageRuntime?.orchestratorBeforeDispatch === true,
		getAgenticAskMode: () => agenticHubRuntime(pi)?.mode ?? "off",
		getArtifactRoot: () => sessionDir ? artifactsRoot() : null,
		getCapabilityResolution,
		getActiveTools: () => pi.getActiveTools(),
		getToolCatalogNotice: () => [latestToolCatalogDelta ? toolCatalogNotice(latestToolCatalogDelta) : "", latestUnknownToolNotice].filter(Boolean).join("\n"),
		getAgents: () => dispatchableAgentDefs().map(def => ({
			name: def.name,
			displayName: displayName(def.name),
			description: def.description,
			tools: def.tools,
			readOnly: def.readOnly,
			model: resolvedModel(def),
		})),
		getProviderLimits: () => providerSemaphore.snapshot(),
		getResearchPersonas: () => researchPersonas.map(def => ({
			name: def.name,
			displayName: displayName(def.name),
			description: def.description,
			model: resolvedModel(def),
			thinking: resolveThinkingLevel(resolvedThinking(def)),
		})),
		getPromptState: () => ({
            requirements: assertions.map(a=>({id:a.id,text:a.text,source:a.source,reference:a.reference,criticalConditions:a.criticalConditions,recordedStatus:a.status,evidenceRevision:a.evidenceRevision,evidenceTaskId:a.evidenceTaskId})),
			processRisk: processState.risk,
			processScope: processState.scope,
			...(goalViewCache ? { goal: `${goalViewCache.view.status}${goalViewCache.view.pauseReason ? ` (${goalViewCache.view.pauseReason})` : ""} ${goalViewCache.view.done}/${goalViewCache.view.total}; open: ${goalOpenSummary(goalViewCache.view.rows) ?? "none"}` } : {}),
			processOpen: Object.entries(evaluateProcessObligations(processState, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() }).obligations).filter(([, value]) => value.status === "open" || value.status === "unverified").map(([name]) => name),
			nestedRepositories: nestedRepositoriesInUse(processState),
			provisionalConfirmations: getCapabilityResolution().provisional
				.filter(pack => workModePolicy.getCapabilityConfirmation()[pack as ConfirmableCapabilityPack] !== "declined")
				.map(pack => ({
					pack,
					reason: getCapabilityResolution().reasons[pack],
					pending: workModePolicy.getCapabilityConfirmation()[pack as ConfirmableCapabilityPack] === "pending",
					question: capabilityConfirmationQuestion(pack as ConfirmableCapabilityPack),
				})),
		}),
		getWorkMode,
		getUserLanguage: () => userLanguage,
		getRulesProtocol: buildRulesProtocol,
		getDocsProtocol: buildDocsProtocol,
		isComsReady: () => comsReady,
		getIdentity: () => identity,
		isHerdrFleetReady: () => herdrFleetReady,
	};

	// This is also called by /af-context before the first turn. Keep prompt assembly
	// in this one production path so its ledger describes the exact next replacement.
	function buildHubSystemPrompt(): { systemPrompt: string } {
		const built = assembleHubPrompt(hubPromptCtx);
		lastHubLedger = built.ledger;
		const names = new Set(Array.from(agentStates.values(), s => s.def.name.toLowerCase()));
		const missingRoles = missingProcessRoleRecoveryHints(processState, names, currentProcessRevision);
		const additions = activeAdditionRecoveryHints(processState, noProgress.taskId(), taskTriage?.current?.revision);
		return { systemPrompt: `${built.systemPrompt}\n\nTask-triage (experimental, uncertain): ${JSON.stringify(taskTriage?.status ?? { status: "skipped", detail: "consumer_off" })}. This does not change limits or authorize effects.${processPersistenceBlocked || treeRestoreFailure || goalSwitchFailure ? ` BLOCKED: ${processBlock()!.message}` : pendingTaskTransition ? ` ${taskTransitionPromptNotice}` : ""}${missingRoles ? ` ${missingRoles} Never substitute an unrelated role.` : ""}${additions ? ` ${additions}` : ""}` };
	}

	const turnHandlers = createTurnLifecycleHandlers({
		setTurnState: state => coms.setTurnState(state),
		finishMonitorTurn: () => { if (monitorBridge && monitorTurnId) { monitorBridge.finishParent(monitorTurnId, "completed"); monitorTurnId = null; } },
		startMonitorTurn: () => { if (monitorBridge && monitorHubId) { monitorTurnId = `hub-turn-${monitorHubId}-${crypto.randomUUID()}`; monitorBridge.startParent({ id: monitorTurnId, hubInstanceId: monitorHubId, checkoutId: currentCtx?.cwd || process.cwd() }); } },
		startAskUser: id => executionHistory.startAskUser(id), endAskUser: (id, at) => executionHistory.endAskUser(id, at),
		getExternalBlockerMarker: () => externalBlockerMarker, acknowledgeExternalBlocker,
		addAskUserWait: waitMs => { if (waitMs > 0) taskClock = addTaskClockWait(taskClock, waitMs); },
		applyWorkMode: applyWorkModeTools, closeTurnActiveTime, openTaskClock: at => { taskClock = openTaskClock(taskClock, at); }, startHistoryTurn: at => executionHistory.startTurn(at),
		resetTurnBudgetState: () => {
			turnDispatchCount = 0; turnResearchCount = 0; turnDispatchFingerprints.clear();
			if (turnReport.dispatches.length > 0 || turnReport.research > 0 || turnReport.refusals > 0) { lastTurnReport = turnReport; sessionTotals.turns++; }
			turnReport = freshTurnReport();
		},
		buildPrompt: buildHubSystemPrompt, endHistoryTurn: at => executionHistory.endTurn(at),
		unaddressedPeerWarning: () => unaddressedPeerSweep(Array.from(hubSpawnedPeers.values()))?.message ?? null,
		settlePeerTurn: ctx => coms.settleTurn(ctx, { dispatchQueued: false }),
		settlePressure: ctx => pressureLifecycle.agentSettled(ctx),
		dispatchQueuedPeerTurn: () => coms.dispatchQueued(),
		// The Hub's own abort for compaction is not an interruption of the goal.
		beginGoalTurn: () => goalLoop.beginSettle(pressureLifecycle.ownInterrupt()),
		goalSettleFailed: (ctx, error) => goalLoop.settleFailed(ctx, error),
		settleGoal: (ctx, aborted) => goalLoop.settle(ctx, aborted),
		endGoalTurn: () => { goalWatchdogTurn = false; goalLoop.endSettle(); },
	});
	// Pi 1.1.0 skips before_agent_start for custom-message runs; build the same Hub prompt for them at agent_start.
	const runPromptDelivery = createRunPromptDelivery({ startUnannouncedRun: () => turnHandlers.beforeUnannouncedRun() });
	pi.on("agent_start", () => runPromptDelivery.agentStart());
	pi.on("context_with_system", event => {
		const messages = runPromptDelivery.project(event.messages);
		return messages ? { messages } : undefined;
	});
	pi.on("agent_settled", () => runPromptDelivery.settle());
	async function assessHubInput() {
		if (taskTriageTestTransportActive && process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD) {
			try { fs.appendFileSync(process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD, JSON.stringify({ pid: process.pid, phase: "before_agent_start", consumerPresent: !!taskTriage, consumerStatus: taskTriage?.status.status ?? null, consumerDetail: taskTriage?.status.detail ?? null, calls: taskTriage?.calls ?? null, processPersistenceBlocked, rosterBlocked: false, pendingTaskTransition }) + "\n"); } catch { /* diagnostic only */ }
		}
		// Pressure recovery gates run first; assessment runs before this model input.
		if (taskTriage && !processPersistenceBlocked) {
			// Persist the first task identity before binding a pre-model assessment:
			// compaction/resume must not mint a new ID for the same cached input.
			try { noProgress.persistTaskIdentity(); } catch { processPersistenceBlocked = true; }
			const assessment = processPersistenceBlocked ? null : await taskTriage.evaluate(noProgress.taskId());
			// Guarded offline fixture diagnostics: metadata only, never task text or provider payload.
			if (taskTriageTestTransportActive && process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD) {
				try { fs.appendFileSync(process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD, JSON.stringify({ pid: process.pid, phase: "assessment", inputRevision: assessment?.revision ?? null, fingerprint: assessment?.fingerprint ?? null, taskId: assessment?.taskId ?? null, status: assessment?.assessment.status ?? null, calls: taskTriage.calls, pendingTaskTransition, processPersistenceBlocked }) + "\n"); } catch { /* diagnostic only */ }
			}
			if (assessment && !pendingTaskTransition && !processPersistenceBlocked) {
				try {
					const next = applyTaskTriageAdditions(processState, assessment.assessment, { taskId: assessment.taskId, evaluationId: assessment.evaluationId, inputRevision: assessment.revision });
                    if(JSON.stringify(next)!==JSON.stringify(normalizeProcessState(processState))) {
                        pi.appendEntry("agent-hub-process-state", processAuditRecord(next, evaluateProcessObligations(next, { writable: true, currentRevision: currentProcessRevision})));
                        processState = next;
                    }
				} catch { processPersistenceBlocked = true; }
			}
		}
		// Assessment can open a plan/review lease after input resolved its original packs.
		if (taskTriage) workModePolicy.refreshCapabilities();
	}
	pi.on("before_agent_start", async () => {
		runPromptDelivery.announce();
		await assessHubInput();
		const result = turnHandlers.beforeAgentStart();
		toolCatalogRuntime.beginTurn();
		return result;
	});

	const pressureLifecycle = createContextPressureLifecycle({
  continuity: { pi, runtimeVersion: currentPiRuntimeVersion(), taskIdentity: (() => { let token: object | undefined, revision=0; return () => { const next=noProgress.taskToken(); if(next!==token){token=next;revision++;} return {task:noProgress.taskId(),revision}; }; })() },
		getState: () => pressureRootState,
		setPressure: value => { contextPressureState = value; pressureRootState.pressure = value; },
		getCurrentContext: () => currentCtx,
		appendEntry: (type, data) => pi.appendEntry(type, data),
		sendUserMessage: (content, options) => pi.sendUserMessage(content as any, options),
		resolveCapabilities: resolveIncomingCapabilities, applyWorkMode: applyWorkModeTools,
		modelWorkBlocked: () => false,
		onAcceptedInput: (text, source, replayed) => {
			if ((source === "extension" && !replayed) || !text.trim()) return;
            // Only input the human typed reaches this point (coms arrives as custom messages, automatic turns as extension input).
            try { noProgress.releaseUserInterrupts(); } catch { /* the fence then still needs /af-retry */ }
            if(hubTaskText && isTaskContinuation(text))return;
            // The first bare continuation after a resume re-accepts the task the session was working on.
            const resumedInput = !hubTaskText && isTaskContinuation(text) ? restoredTaskInput : undefined;
            restoredTaskInput = undefined;
            if (resumedInput) text = resumedInput;
            else if (text.length <= TASK_INPUT_MAX_CHARS) { try { pi.appendEntry(TASK_INPUT_ENTRY_TYPE, { text }); } catch { /* restore aid only */ } }
			if (evaluatedTaskTriageInputChanged(taskTriage?.current ?? null, text)) { pendingTaskTransition = true; transitionDiversions = 0; transitionHintDelivered = false; transitionBatchRefused = false; try { pi.appendEntry(TASK_TRANSITION_ENTRY_TYPE, { pending: true }); } catch { processPersistenceBlocked = true; } }
			hubTaskText = text;
            executionTrace.input(crypto.randomUUID());
            try { noProgress.persistTaskIdentity(); acceptDamageGuardInput(pi, text); bindSemanticScope(noProgress.taskId(), createHash("sha256").update(text).digest("hex")); } catch { processPersistenceBlocked = true; }
			taskTriage?.input(text, "interactive");
		},
	});
	pi.on("message_start", event => { const message = (event as { message?: { role?: string; customType?: string } }).message; goalLoop.messageStart(message); if (message?.role === "custom" && message.customType === "hermes-watchdog-invoke") goalWatchdogTurn = true; });
	pi.on("message_end", async (event, ctx) => {
		const diagnostics = observeUnknownToolCalls({ message: event.message, catalog: toolCatalogRuntime.catalogForMessage(), taskId: unknownToolCounter.snapshot().activeTaskId || noProgress.taskId(), counter: unknownToolCounter, seenCallIds: seenUnknownToolCalls });
		for (const diagnostic of diagnostics) {
			latestUnknownToolNotice = unknownToolNotice(diagnostic);
			try { pi.appendEntry(UNKNOWN_TOOL_COUNTER_ENTRY_TYPE, { snapshot: unknownToolCounter.snapshot(), diagnostic }); } catch {}
		}
  if (event.message.role === 'toolResult' && noProgress.hasRecoverableOperations() !== pi.getActiveTools().includes('recover_task')) applyWorkModeTools();
		pressureLifecycle.messageEnd(event, ctx);
	});
	pi.on("turn_start", event => { toolCatalogRuntime.beginModelRequest(); hubCapture.start(event.turnIndex); });
	pi.on("turn_end", async (event, ctx) => {
		if (transitionBatchRefused && pendingTaskTransition) transitionHintDelivered = true;
		transitionBatchRefused = false;
		await pressureLifecycle.turnEnd(ctx);
		const text = event.message.role === "assistant" ? event.message.content.filter(c => c.type === "text").map(c => c.text).join("") : "";
		hubCapture.end(event.turnIndex, text);
	});
	// Stable historical views keep the provider prompt cache valid between turns.
	const historyProjection = createHistoryProjectionMemo();
	pi.on("context", async (event, ctx) => {
        const projection=projectCoordinationHistory(event.messages,sessionDir,historyProjection);
        if(projection.added)try{pi.appendEntry("agent-hub-context-projection",{projected:projection.projected,added:projection.added,savedBytes:projection.savedBytes});}catch{/* diagnostics cannot alter the model view */}
		pressureLifecycle.context(ctx);
		const context = hubCapture.hubContext();
		const text = context && proactiveRuntime?.feedback?.take("hub", "direct", context);
		if (text) { proactiveHubDeliveries++; return { messages: [...projection.messages, { role: "custom" as const, customType: "agent-fleet.proactive-advisory", content: text, display: false, timestamp: Date.now() }] }; }
        if(projection.projected)return {messages:projection.messages};
	});
	pi.on("session_compact", async (event, ctx) => {
		// A goal continuation submitted during the compaction was refused before input;
		// outside agent_settled nothing else evaluates the goal afterwards.
		goalLoop.compacted(ctx, event.willRetry === true);
        noProgress.compact(projectTaskTransition(journalEntries(ctx)).entries);
		if (!processPersistenceBlocked) persistProcessVerdict(processState, evaluateProcessObligations(processState, { writable: true, currentRevision: currentProcessRevision, privateUse: privateProofUse() }));
		const result = toolCatalogRuntime.compact({
			mode: getWorkMode(), getEffectiveTools: () => pi.getActiveTools(),
			persist: (type, data) => pi.appendEntry(type, data), counterSnapshot: () => unknownToolCounter.snapshot(),
			retainCounter: () => unknownToolCounter.noteCompaction(),
			establishToolStateChange: (previous, next, evidenceRef) => noProgress.establishToolStateChange(previous, next, evidenceRef),
			settle: restored => pressureLifecycle.sessionCompact(restored),
			onError: error => { try { pi.appendEntry("agent-hub-tool-catalog-error", { reason: "compaction_restore", error: error instanceof Error ? error.message : String(error) }); } catch {} },
		});
		if (result) latestToolCatalogDelta = result.delta;
	});
	pi.on("session_compact_failed", async (event, ctx) => {
		// A real failure leaves the context full; a cancelled or retried one does not stop the goal.
		if (!event.aborted && !event.willRetry && event.errorMessage) goalLoop.compactionFailed(ctx, event.errorMessage);
		else goalLoop.compacted(ctx, event.willRetry === true);
	});
	const TASK_STEER_ENTRY = "agent-hub-task-steer";
	const handleHubInput = async (event: any, ctx: ExtensionContext): Promise<any> => {
		if (externalBlockerMarker && !isAskUserAvailable() && confirmsExternalBlockerInChat(event, externalBlockerMarker)) acknowledgeExternalBlocker();
		// A pasted clipboard image arrives as a temporary path outside the project. Attach it
		// and keep a copy in the session artifacts that subagents can be given.
		const clipboard = attachClipboardImages(event.text, sessionDir ? join(sessionDir, "artifacts") : undefined);
		if (clipboard.images.length) event = { ...event, text: clipboard.text, images: [...(event.images ?? []), ...clipboard.images] };
		// While a Durable request runs, what the human types steers it and interrupts nothing: the task and
		// its input revision stay as they are, so the running request keeps its leases and its agents keep
		// working. /hub-stop is the interrupt. Commands, images and Hub-generated input take the usual path.
		if (durable?.busy() && event.source !== "extension" && typeof event.text === "string" && event.text.trim() && !event.text.trimStart().startsWith("/") && !event.images?.length && durable.steer(ctx, event.text)) {
			goalLoop.onInput(event.text, event.source, "handled", ctx);
			try { pi.appendEntry(TASK_STEER_ENTRY, { text: event.text.slice(0, TASK_INPUT_MAX_CHARS) }); } catch { /* audit aid only */ }
			return { action: "handled" };
		}
		const outcome = pressureLifecycle.input(event, ctx);
		// The goal recognises its own follow-up and drops it if the goal stopped meanwhile.
		const action = goalLoop.onInput(event.text ?? "", event.source, outcome.action, ctx);
		if (durable && action !== "handled") {
			await durable.input(ctx, event.text, event.images);
			return { action: "handled" };
		}
		if (clipboard.images.length && action === "continue") return { action: "transform", text: event.text, images: event.images };
		return { action };
	};
	pi.on("input", handleHubInput);

	// ── Session Start ────────────────────────────

	let sessionOverrides: ReturnType<typeof parseAgentTeamOverrides> | undefined;
	let sessionSoloMode = false;
	const monitorSession = createMonitorSession({
		pi,
		getBridge: () => monitorBridge, setBridge: value => { monitorBridge = value; },
		getLifecycle: () => monitorLifecycle, setLifecycle: value => { monitorLifecycle = value; },
		setHubId: value => { monitorHubId = value; },
		getOwnerId: () => monitorOwnerId, setOwnerId: value => { monitorOwnerId = value; },
		queueDepth: () => inboundQueue.size,
	});
	// Approvals the human gave for one task and branch: a session start or a tree move ends them.
	const resetApprovalGrants = (): void => { codexControls.resetSession(); accessApprovalRouter.reset(); permissionRelay.reset(); accessEpochs.clear(); };
	const closeAllDelegationWatchers = (): void => { for (const st of agentStates.values()) { st.delegationsWatcher?.close(); st.delegationsWatcher = undefined; } };
	const clearHubWidgets = (): void => { fleetUiGeneration++; fleetActions?.reset(); gridUI.dispose(); };
	/** State that belongs to the task and the branch, not to the process or its configuration. */
	function resetTaskScope(): void {
		hubCapture.reset(); goalSessionReady = false; goalStore.reset(); goalLoop.reset(); hubTaskText = undefined; restoredTaskInput = undefined;
		proactiveHubDeliveries = 0; taskClock = createTaskClock(); noProgress.prepareSessionRestore(); resetUnknownToolCounterForCurrentTask();
		toolCatalogRuntime.restore(catalogSnapshot(getWorkMode(), [])); latestToolCatalogDelta = null;
	}
	/** The agentic ask and file discovery read the current branch and restore their counters from it. */
	function configureAdvisoryHubs(ctx: ExtensionContext): void {
		const service = watchdogSystem1?.sharedService;
		configureAgenticHub(pi, { snapshot: system1Snapshot, service, ctx, sessionDir, communicationStore, taskId: () => noProgress.taskId() });
		configureDiscoveryHub(pi, { snapshot: system1Snapshot, service, ctx, sessionDir, communicationStore, taskId: () => noProgress.taskId() });
	}
	/**
	 * The journal-backed state of the current branch: roster, task identity and transition,
	 * process state, recovery history, accepted input, ledger, goal, damage guard,
	 * tool catalog. `sessionEntries` is the branch as it stood when the restore began.
	 */
	async function restoreJournalState(_ctx: ExtensionContext, branchEntries: unknown[], cause: "start" | "tree"): Promise<{ recoveryRestored: boolean }> {
		// A confirmed new goal started a new task: read the branch through that record (goal-transition.ts).
		const view = projectTaskTransition(branchEntries), sessionEntries = view.entries;
		// Every installed dispatchable role is on the roster from session start; there
		// are no teams to restore (D7). Parallel instances join on demand. The rest of
		// this phase restores process state, recovery, the ledger and the tool catalog.
		rosterPolicy.populate();
		// Resume restores the persisted fence. A missing entry is the legacy clear state.
		const restoredTransition = latestPendingTaskTransition(sessionEntries);
		pendingTaskTransition = restoredTransition !== false;
		transitionDiversions = 0;
		transitionHintDelivered = false;
		transitionBatchRefused = false;
		try { processState = latestProcessState(sessionEntries); processPersistenceBlocked = restoredTransition === "corrupt" || view.corrupt; }
		catch { processState = createProcessState(); processPersistenceBlocked = true; }
		taskTriage?.restore(sessionEntries);
		const savedTaskIds = new Set(processState.additions?.map(addition => addition.taskId));
		// A rejected history keeps the guard's restore fence (dispatch refuses with
		// recovery_restore_failed) but must not abort the rest of session start.
		let recoveryRestored = true;
		// Spent retry grants are session-wide: the restored branch may predate the attempt that used one.
		try { noProgress.noteSessionHistory(sessionWideEntries(_ctx)); } catch { /* the branch's own history still applies */ }
		try { noProgress.restore(sessionEntries, savedTaskIds.size === 1 ? [...savedTaskIds][0] : undefined); }
		catch { recoveryRestored = false; _ctx.ui?.notify?.('Recovery history could not be restored; dispatch stays refused until it is repaired. Inspect the session recovery entries.', 'error'); }
		const identityConflict = processTaskIdentityConflicts(processState, noProgress.taskId());
		if (identityConflict) processPersistenceBlocked = true;
		if (recoveryRestored && !identityConflict && !processPersistenceBlocked) restoredTaskInput = latestAcceptedTaskInput(sessionEntries);
		// The acceptance ledger follows the task identity it was saved under, never a newer evidence directory.
		const ledgerNotice = restoreAssertionLedgerForSession({ recovery: recoveryRestored, identity: !identityConflict && !view.corrupt }, sessionEntries);
		persistAssertions(); updateAssertionStatus();
		// The goal follows the same task identity as the ledger; an untrusted identity restores none.
		const goalNotice = recoveryRestored && !identityConflict && !view.corrupt ? goalStore.restore(sessionEntries, noProgress.taskId(), cause === "tree" ? "You moved in the session tree; run /af-goal resume to continue on this branch." : undefined) : (goalStore.reset(), null);
		if (goalNotice) { try { _ctx.ui?.notify?.(goalNotice, 'warning'); } catch { /* the goal is simply absent */ } }
		if (ledgerNotice) { try { _ctx.ui?.notify?.(ledgerNotice, 'warning'); } catch { /* get_assertions repeats it */ } }
		await configureDamageGuardHub(pi, { fleetInstruction: () => coms.activeInstructionId(), snapshot: system1Snapshot, service: watchdogSystem1?.sharedService, ctx: _ctx, taskId: () => noProgress.taskId(), childAuthority: { taskToken: () => noProgress.taskToken(), admit: () => !processBlock() } });
		if (taskTriageTestTransportActive && process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD) {
			try { fs.appendFileSync(process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD, JSON.stringify({ pid: process.pid, phase: "restore", processPersistenceBlocked, savedTaskIdCount: savedTaskIds.size, taskIdMatchesAddition: savedTaskIds.size === 1 && savedTaskIds.has(noProgress.taskId()), consumerPresent: !!taskTriage, calls: taskTriage?.calls ?? null, consumerStatus: taskTriage?.status.status ?? null }) + "\n"); } catch { /* diagnostic only */ }
		}
		const persistedCatalog = latestPersistedToolCatalog(sessionEntries);
		if (persistedCatalog) toolCatalogRuntime.restore(persistedCatalog);
		const persistedUnknownTools = latestPersistedUnknownToolCounter(sessionEntries);
		if (persistedUnknownTools) unknownToolCounter = restoreUnknownToolCounter(persistedUnknownTools, { limit: 3 });
		const legacyWorkModeFlag = pi.getFlag("work-mode");
		// The orchestrator mode was removed (2026-11-11). Tell the human once, then
		// record the operator so a resumed session does not repeat the notice.
		// The flag belongs to the process: a tree move does not repeat its notice.
		const legacyFlag = cause === "start" && typeof legacyWorkModeFlag === "string" ? legacyWorkModeFlag.trim() : "";
		if (legacyFlag || sessionSavedInRetiredWorkMode(sessionEntries)) {
			_ctx.ui.notify(legacyFlag ? `--work-mode ${legacyFlag} is ignored. ${RETIRED_WORK_MODE_NOTICE}` : RETIRED_WORK_MODE_NOTICE, "warning");
			if (sessionSavedInRetiredWorkMode(sessionEntries)) { try { pi.appendEntry(WORK_MODE_ENTRY_TYPE, { workMode: "operator" }); } catch { /* the notice repeats next resume */ } }
		}
		return { recoveryRestored };
	}
	/** The saved capability packs of the branch, then the tool loadout they imply. */
	function restoreCapabilityState(entries: unknown[]): void {
		const persistedCapabilities = latestPersistedCapabilityState(projectTaskTransition(entries).entries);
		workModePolicy.restoreCapabilities({ taskPacks: persistedCapabilities?.taskPacks ?? [], provisional: persistedCapabilities?.provisional ?? [], confirmation: persistedCapabilities?.confirmation ?? {} });
		capabilityPersistenceHeld = false;
		resolveIncomingCapabilities("");
		applyWorkModeTools();
		// From here a goal change may refresh the catalog; this apply already listed pause_goal if held.
		goalSessionReady = true;
	}
	/**
	 * /tree: rebuild the journal-backed state from the branch moved to, as a resume does. The
	 * process keeps its monitor, coms identity, exemptions file, evidence directory, configuration
	 * and footer, and no startup notice repeats. Nothing is in flight: the move was refused otherwise.
	 */
	async function restoreBranch(ctx: ExtensionContext): Promise<void> {
		const entries = journalEntries(ctx);
		journalGeneration++; treeRestoreFailure = null; goalSwitchFailure = null; capabilityPersistenceHeld = true;
		await resetDamageGuardHub(pi);
		pressureLifecycle.reset(ctx);
		// Pi restored the destination's tool loadout before session_tree, as it does on a resume.
		baselineTools = pi.getActiveTools();
		resetApprovalGrants(); researchRuntime.reset(); executionHistory.reset();
		resetTaskScope(); clearHubWidgets(); closeAllDelegationWatchers();
		delegatedTokens = 0; gridUI.reset();
		turnDispatchCount = 0; turnResearchCount = 0;
		resetTaskWindow(Date.now(), false);
		configureAdvisoryHubs(ctx);
		const { recoveryRestored } = await restoreJournalState(ctx, entries, "tree");
		// A rejected history leaves the previous branch's recovery guard installed: not a restore.
		if (!recoveryRestored) throw new Error("this branch's recovery history could not be restored");
		restoreCapabilityState(entries);
		workModePolicy.updateStatus(ctx);
		updateWidget();
	}
	/**
	 * The Hub journals its state (goal, assertion ledger, process obligations, task and recovery records)
	 * in the Pi session, while an attach to a Durable session (--fleet-session) opens a new Pi journal.
	 * Copy that state from the journal the Durable session last wrote to, once, so the ordinary restore
	 * below finds it and the next attach finds it in this journal. Submission bindings stay with their
	 * own journal: a command is anchored to the file it was admitted in.
	 */
	function importAttachedState(ctx: ExtensionContext): void {
		const file = durable?.previousJournal();
		if (!file || attachAlreadyImported(journalEntries(ctx), file)) return;
		let copied = 0;
		try {
			for (const entry of attachStateEntries(fs.readFileSync(file, "utf8"))) { pi.appendEntry(entry.customType, entry.data); copied++; }
			pi.appendEntry(ATTACH_IMPORT_ENTRY, { from: file, entries: copied });
		} catch (error) {
			try { ctx.ui.notify(`The Hub could not read its saved state from the previous session journal (${error instanceof Error ? error.message : String(error)}). The conversation is attached; the goal, checklist and process state start empty.`, "warning"); } catch { /* print mode */ }
			return;
		}
		if (copied) { try { ctx.ui.notify("The Hub restored its goal, checklist and process state from the previous session of this Durable conversation.", "info"); } catch { /* print mode */ } }
	}
	registerSessionOrchestration(pi, {
		resetSession: async (_ctx) => {
			// A Durable attach opens a new journal: bring the Hub's saved state over before anything reads it.
			importAttachedState(_ctx);
			// Read the saved state before startup appends anything of its own.
			restoreEntries = journalEntries(_ctx); journalGeneration++; treeRestoreFailure = null; goalSwitchFailure = null; capabilityPersistenceHeld = true;
			await resetDamageGuardHub(pi); resetHubSession(_ctx, {
			registerVersion: registerVersionStatus, resetPressure: pressureLifecycle.reset,
			captureBaselineTools: () => { baselineTools = pi.getActiveTools(); },
			resetAccessApproval: resetApprovalGrants,
			terminateResearch: () => { for (const st of researchStates.values()) if (st.proc && st.status === "running") { st.killedByOperator = true; st.proc.kill("SIGTERM"); } },
			resetResearch: researchRuntime.reset, resetHistory: executionHistory.reset,
			resetBudgets: () => { resetTaskScope(); proactiveRuntime = null; proactiveConfig = null; system1Snapshot = normalizeSystem1Config(null); resetAgenticHub(pi); resetDiscoveryHub(pi); },
			clearWidgets: () => clearHubWidgets(),
			closeDelegationWatchers: closeAllDelegationWatchers,
			resetSessionState: ctx => { delegatedTokens = 0; hubSpawnedPeers.clear(); widgetCtx = ctx; contextWindow = ctx.model?.contextWindow || 0; gridUI.reset(); },
			resolveSafety: cwd => Boolean(safetyHarnessPath = resolveSafetyHarness(cwd)), resolveDelegate: cwd => { delegateExtPath = resolveDelegateExtension(cwd); },
			});
		},
		restartMonitor: _ctx => monitorSession.restart(_ctx),
		initializeComs: async (_ctx) => {
			// ── Embedded coms init ──
			// Always refresh the ctx the coms handlers use. Bind the endpoint + register
			// in the pool exactly once per process (guard on comsReady), so a /new session
			// keeps the same peer identity rather than leaking a second socket. On any
			// failure we degrade: comsReady stays false and the coms_* tools are withheld.
			hubStateCtx.setCurrentContext(_ctx);
			sessionSoloMode = pi.getFlag("solo") === true;
			if (comsReady && !sessionSoloMode) coms.bindDeliveryOwner(_ctx);
			if (!comsReady && !sessionSoloMode) {
				try {
					identity = await coms.connect({ ctx: _ctx, defaultNamePrefix: "hub", defaultPurpose: "agent-hub dispatcher" });
					comsReady = true;
					try {
						_ctx.ui.setStatus("coms", `📡 ${identity.name}@${identity.project}`);
					} catch { /* hasUI may be false — non-fatal */ }
				} catch (err) {
					comsReady = false;
					try { _ctx.ui?.notify?.(`📡 coms: init failed — ${err instanceof Error ? err.message : String(err)} (coms tools disabled)`, "error"); } catch { /* ignore */ }
				}
			}
		},
		initializeExemptions: (_ctx) => {
			try {
				system1Snapshot = loadSystem1Snapshot(_ctx.cwd || process.cwd());
				const config = loadProactiveConfig(_ctx.cwd || process.cwd(), system1Snapshot);
				if (isCaptureEnabled(config)) proactiveConfig = config;
			} catch { /* invalid config fails closed */ }
			// ── Damage-control shared exemptions file ──
			// One per hub session (solo mode included). Exporting the path on our own
			// process.env lets the co-loaded damage-control-continue mirror /af-allow
			// session grants into the same file the spawned children read.
			if (!exemptionsFile) {
				hubStateCtx.setExemptionsFile(exemptionsFilePath(identity?.session_id ?? `hub-solo-${process.pid}`));
				process.env[EXEMPTIONS_FILE_ENV] = exemptionsFile!;
			}
		},
		loadAgents: (_ctx) => {
			// Allocate a fresh namespace; shared legacy files belong to prior/live sessions.
			sessionOverrides = parseAgentTeamOverrides(_ctx.cwd);
			fleetConfigUi.recordBaseline(_ctx.cwd);
			try {
				const config = loadProactiveConfig(_ctx.cwd,system1Snapshot,sessionOverrides.policyRoots);
				proactiveConfig = isCaptureEnabled(config) ? config : null;
			} catch { proactiveConfig = null; /* invalid consent fails closed */ }
			runHistoryKeep = sessionOverrides.runHistoryKeep;

			loadAgents(_ctx.cwd);
			// Composition follows applyOverrides: approved roots and the shared service do not exist yet.
			const roleNotice = roleDefinitionNotice(ignoredAgentDefinitions, missingRoleDefinitions);
			if (roleNotice) _ctx.ui.notify(roleNotice, "warning");

			// Surface non-fatal persona frontmatter warnings (skipped subagents roles,
			// bad delegate_depth) once per session.
			const fmWarnings = allAgentDefs.flatMap(d => (d.warnings || []).map(w => `${d.name}: ${w}`));
			if (fmWarnings.length > 0) {
				_ctx.ui.notify(`Persona frontmatter warnings:\n${fmWarnings.join("\n")}`, "warning");
			}
			if (!delegateExtPath && allAgentDefs.some(d => d.subagents)) {
				_ctx.ui.notify(
					"delegate.ts not found next to agent-hub — `subagents:` declarations are inert (specialists dispatch without a delegate tool).",
					"warning",
				);
			}
		},
		applyOverrides: (_ctx) => {
			if (!sessionOverrides) throw new Error("session_start applyOverrides ran before loadAgents");
			watchdogSystem1 = disposeWatchdogSystem1Session(watchdogSystem1);
   communicationStore.dispose();
   triageRuntime?.dispose(); triageRuntime = null;
			taskTriage?.dispose(); taskTriage = null;
			taskTriageActivity?.dispose(); taskTriageActivity = null;
			try { watchdogActivity?.dispose(); } catch { /* trace disposal must not block the session */ }
			// Stable for a real session across snapshot replacement; G2 must not split one session into artificial samples.
			watchdogActivity = sessionDir ? createWatchdogActivity({ directory: `${sessionDir}/artifacts/watchdog`, sessionId: path.basename(sessionDir) }) : null;
			const taskTriageTestTransport = resolveTaskTriageTestTransport();
			taskTriageTestTransportActive = !!taskTriageTestTransport;
			watchdogSystem1 = createWatchdogSystem1Session({ ...readWatchdogSystem1Snapshot({
				cwd: _ctx.cwd,
    snapshot: system1Snapshot,
				configuredMode: sessionOverrides.watchdogSystem1Mode,
				watchdogSetting: sessionOverrides.watchdogSetting,
				env: process.env,
				transport: taskTriageTestTransport,
				warnings: sessionOverrides.warnings,
			}), wrapService: service => communicationStore.wrap(service, { provider: "typesafe", model: "jev-1.13.0" }) });
			const triageConfig = (system1Snapshot?.consumers.dispatchTriage.config ?? null) as TriageConfig | null;
   const taskTriageConfig = loadTaskTriageConfig(_ctx.cwd || process.cwd(), system1Snapshot);
   const sharedService = watchdogSystem1?.sharedService;
			configureAdvisoryHubs(_ctx);
   const serviceUnavailableReason = watchdogSystem1?.readiness.status === "ready" ? "unavailable" : watchdogSystem1?.readiness.reason ?? "unavailable";
   taskTriageConfigured = taskTriageConfig.status !== "missing";
   taskTriageConfigStatus = taskTriageConfig.status === "active" ? "active" : taskTriageConfig.status === "invalid" ? "invalid" : "off";
   taskTriageActivity = taskTriageConfig.status === "active" ? createTaskTriageActivity({ directory: sessionDir ? path.join(sessionDir, "artifacts/task-triage-activity") : undefined }) : null;
   taskTriage = taskTriageConfig.status === "active" ? createTaskTriageRuntime({ root: _ctx.cwd || process.cwd(), service: worktreeConsumerService(sharedService,system1Snapshot.document,'taskTriage'), serviceUnavailableReason, persist: state => pi.appendEntry(TASK_TRIAGE_RUNTIME_ENTRY, state), observer: taskTriageActivity! }) : null;
   if (taskTriageTestTransportActive && process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD) {
    try { fs.appendFileSync(process.env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD, JSON.stringify({ pid: process.pid, phase: "service_init", configStatus: taskTriageConfig.status, consumerPresent: !!taskTriage, fakeTransportActive: taskTriageTestTransportActive, sharedServiceReady: !!sharedService, serviceUnavailableReason }) + "\n"); } catch { /* diagnostic only */ }
   }
   if (taskTriage && !sharedService) {
    try { _ctx.ui.notify(`Task triage is enabled but unavailable (${serviceUnavailableReason}); no inference or new requirements will be added. Existing process obligations remain enforced.`, "warning"); }
    catch { /* Optional UI must not change process enforcement. The prompt retains the status. */ }
   }
   triageRuntime = createTriageRuntime({ config: triageConfig, service: worktreeConsumerService(watchdogSystem1?.sharedService,system1Snapshot.document,'dispatchTriage'),
    current: input => triageInput(input.task,input.scope,input.language,input.domain),
    trace: event => pi.appendEntry("agent-hub-triage", event),
   });
   applySessionOverrides(_ctx, sessionOverrides, {
				setLanguage: value => { userLanguage = value; },
				setReconTimeout: value => { reconSearchTimeoutMs = value; }, setBudgetOverrides: value => { budgetOverrides = value; },
				setWatchdog: (setting, judge) => { watchdogSetting = setting; watchdogJudgeModel = judge; },
				resetTurnCounts: () => { turnDispatchCount = 0; turnResearchCount = 0; },
				// Session setup clears in-memory budgets before restore, not the saved task.
				// A persisted reset here would append a new task event after the old one.
				resetTaskWindow: () => resetTaskWindow(Date.now(), false),
				setProjectRules: value => { projectRulesDirs = value; }, setProjectDocs: value => { projectDocsPaths = value; },
				resetModelPolicy: () => {modelPolicy.reset();profileActivation.reset();applyWorkModeTools();},
				setPracticeModelOverrides: value => modelPolicy.setConfiguredPracticeSelections(value), getModelProfileErrors: () => modelProfileErrors, getAgentDefs: () => allAgentDefs, getModelProfiles: () => modelProfiles,
				deleteModelProfile: name => { delete modelProfiles[name]; }, allowedModels,
				getDispatchPolicyWarnings: () => dispatchPolicyWarnings, setResearchPersonas: value => { researchPersonas = value; },
			});
			if (proactiveConfig && sessionDir) {
				try { proactiveRuntime = composeHubProactive({ config: proactiveConfig, root: _ctx.cwd, sessionDir,
					rulesRoots: sessionOverrides.rulesDirs, policyRoots: sessionOverrides.policyRoots, service: worktreeConsumerService(watchdogSystem1?.sharedService,system1Snapshot.document,'proactiveReview'), capture: hubCapture, onChange: updateWidget }); }
				catch { proactiveRuntime = null; proactiveConfig = null; } // unavailable composition never reports reviewed
			}
		},
		restoreRoster: async (_ctx) => {
			await restoreJournalState(_ctx, restoreEntries ?? journalEntries(_ctx), "start");
			// The history of an attached Durable session is rebuilt from its receipts, after this start's reset.
			try { durable?.restoreHistory(); } catch { /* the history starts empty */ }
		},
		resolveCapabilities: async (_ctx) => {
			// Probe for `ask_user` (registered by the `pi-ask-user` companion package
			// when installed). Action methods like getAllTools are runtime-only, so
			// this MUST happen at session_start, not at extension load.
			askUserAvailable = pi.getAllTools().some(t => t.name === "ask_user");

			// Fleet tools are available only inside a herdr pane with a live server.
			// The work mode policy adds gated groups without activating unavailable tools.
			herdrFleetReady = herdrPaneId() !== null && (await herdrAvailable()) !== null;
			restoreCapabilityState(restoreEntries ?? journalEntries(_ctx));
			restoreEntries = null;
			if (pressureLifecycle.observe(_ctx, "session_start") === "compact-now") {
				setTimeout(() => pressureLifecycle.runCompaction(_ctx, "session_start"), 0);
			}
			workModePolicy.updateStatus(_ctx);
		},
		notifyStartup: (_ctx) => {
			const roster = rosterRoles();
			_ctx.ui.setStatus("hub-roles", `Roles: ${roster.roles || "(none installed)"}`);
			const askUserLabel = pi.getActiveTools().includes("ask_user")
				? "available (via pi-ask-user)"
				: "unavailable (questions in chat)";
			const comsLabel = comsReady && identity
				? `📡 ${identity.name}@${identity.project} — peers via coms_list; /af-handoff <peer> to delegate`
				: sessionSoloMode
					? "off (--solo: fixed specialists + research only)"
					: "off (endpoint bind failed — coms tools disabled)";
			const fleetLabel = herdrFleetReady
				? "herdr — spawn/read/close panes + notify (herdr_* tools active)"
				: "off (not inside a herdr pane, or no herdr server)";
			// Role-keyed routes (D11): each route shows the coms address that serves the role.
			const routes = ROLE_NAMES.flatMap(role => {
				const route = policyRoute(dispatchPolicy, role);
				return route ? [`${role} → ${route.peer || role} (${route.prefer}${route.fallback === "none" ? ", required" : ""})`] : [];
			});
			const dispatchLabel = routes.length > 0 || dispatchPolicy.default === "coms"
				? `default ${dispatchPolicy.default}${routes.length ? `; ${routes.join(", ")}` : ""} — a live peer on a coms route wins (/af-dispatch-policy for status)`
				: "all native (no routes in .pi/agents/dispatch-policy.yaml)";
			_ctx.ui.notify(buildSessionStartNotice({
				workMode: getWorkMode(),
				roles: roster.roles,
				missingRoles: roster.missing,
				practiceCount: PRACTICE_IDS.length,
				dispatchLabel,
				userLanguage,
				askUserLabel,
				comsLabel,
				fleetLabel,
			}), "info");
		},
		updateWidget: (_ctx) => {
			updateWidget();
		},
		installFooter: (_ctx) => {
			_ctx.ui.setFooter(createSessionFooter({
				ctx: _ctx,
				version: HARNESS_VERSION ?? "unknown",
				getModel: () => _ctx.model ? `${_ctx.model.provider}/${_ctx.model.id}` : "no-model",
				getThinkingLevel: () => pi.getThinkingLevel?.() ?? undefined,
				thinkingSuffix,
				getHint: () => composeFleetFooterHint(),
				renderLeft: renderHubFooterLeft,
				truncateToWidth,
				visibleWidth,
			}));
		},
	}, {
		finishEvidence: () => { if (sessionDir) closeEvidenceSession(sessionDir); },
		shutdownComs: async () => { await resetDamageGuardHub(pi); unregisterQuestions(); await coms.shutdown(); }, shutdownMonitor: () => monitorSession.shutdown(),
		removeExemptions: () => {
			if (!exemptionsFile) return;
			try { fs.unlinkSync(exemptionsFile); } catch {}
			hubStateCtx.setExemptionsFile(null);
		},
		terminateChildren: () => {
			hubCapture.reset(); proactiveRuntime = null;
			watchdogSystem1 = disposeWatchdogSystem1Session(watchdogSystem1);
   communicationStore.dispose();
   triageRuntime?.dispose(); triageRuntime = null;
			taskTriage?.dispose(); taskTriage = null;
			taskTriageActivity?.dispose(); taskTriageActivity = null;
			taskTriageConfigStatus = "off"; taskTriageConfigured = false;
			try { watchdogActivity?.dispose(); } catch { /* trace disposal must not block shutdown */ }
			watchdogActivity = null;
			for (const st of [...agentStates.values(), ...researchStates.values()]) {
				fenceOperatorCancel(st);
				if (st.proc && st.status === "running") try { st.killedByOperator = true; st.proc.kill("SIGTERM"); } catch {}
			}
		},
		clearPoolWidget: () => {
			gridUI.dispose();
			if (currentCtx?.hasUI) try { currentCtx.ui.setWidget("coms-pool", undefined); } catch {}
		},
	}, {
		// /tree: Pi refuses the move while a run or compaction is active; the Hub refuses while
		// its own work is in flight, then rebuilds from the target branch.
		state: () => ({
			// A Durable request in flight is the operator's turn in progress.
			settling: turnHandlers.settling() || durable?.busy() === true,
			compaction: pressureRootState.automaticPending || pressureRootState.automaticRunning || pressureLifecycle.recoveryTurnPending(),
			// After a failed restore the guard may still hold the previous branch's operations;
			// moving again is the way out, so they do not block it.
			ownsAttempts: noProgress.ownsAttempts(), awaitingDecision: !treeRestoreFailure && noProgress.awaitsDecision(),
			retainedInputs: pressureRootState.deferredInputs.length, goalFollowUp: goalLoop.followUpPending(),
			runningAgents: [...agentStates.values()].filter(state => state.status === "running").length,
			runningResearch: [...researchStates.values()].filter(state => state.status === "running").length,
			panels: profileWorkInFlight(), goalConfirmation: goalController.pending(),
		}),
		restore: restoreBranch,
		restored: ctx => { try { ctx.ui.notify("The Hub restored its task, ledger, process state and goal from the branch you moved to.", "info"); } catch { /* print mode */ } },
		failed: (ctx, error) => {
			const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 300);
			treeRestoreFailure = reason;
			ledgerPersistenceFence = `the move in the session tree did not finish restoring (${reason})`;
			try { ctx.ui.notify(`The Hub could not finish restoring its state from this branch (${reason}). Dispatch, process changes and the goal stay refused: move in the tree again, or resume the session.`, "error"); } catch { /* print mode */ }
		},
	}, () => {
		// Also when a step threw: Pi keeps the session, so capability changes must be journaled again.
		restoreEntries = null; capabilityPersistenceHeld = false;
	});

	// Ledger and process tools change the goal rows; file edits show at turn end.
	const GOAL_REFRESH_TOOLS = new Set(["set_assertions", "update_assertion", "set_risk_scope", "dispatch_agent", "recover_task"]);
	pi.on("tool_execution_end", event => { goalStateMemo = null; if (goalViewCache && GOAL_REFRESH_TOOLS.has(String((event as { toolName?: unknown }).toolName))) refreshGoalView(); });
	pi.on("agent_end", async (_event, ctx) => {
		if (goalViewCache) refreshGoalView();
		toolCatalogRuntime.endTurn();
		await turnHandlers.agentEnd(ctx);
	});
	registerTurnSettlement(pi, {
		agentSettled: (ctx, aborted) => turnHandlers.agentSettled(ctx, aborted),
	});

}
