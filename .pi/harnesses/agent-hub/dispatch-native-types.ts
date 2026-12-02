import type { ChildProcess } from "node:child_process";
import type { ObserverAssignment } from "./proactive-observer.ts";
import type { ProactiveConfig } from "./proactive-types.ts";
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { RegistryEntry } from "../lib/coms-core.ts";
import type { FleetTranscriptStore } from "../lib/fleet-transcript-store.ts";
import type { SpecialistContextManifest } from "../lib/context-budget-child-prompt.ts";
import type { ExecutionHistoryStore, HistoryEntry, HistoryStatus } from "./ui/history-store.ts";
import type { TimelineEntry } from "./ui/zoom.ts";
import type { DelegationChild, DelegationObservableState } from "./dispatch-observability.ts";
import type { ComsDispatchResult, DispatchInputArtifactPreview } from "./dispatch-coms.ts";
import type { PiRunControl, SpawnPiAgentCallbacks, SpawnPiAgentOptions, SpawnPiAgentResult } from "./spawn.ts";
import type { TaskResumeContract } from "./task-resume-contract.ts";
import type { ResolvedAssistFlags } from "./assist-profile.ts";
import type { ActiveModelProfile } from "./policy/profile-runtime.ts";
import type { WriteIsolationRequest, WriteIsolationResult } from "./write-isolation.ts";
import type { DispatchAccess } from "./dispatch-access.ts";

export type NativeBackend = "auto" | "native" | "coms";

export interface NativeSubagentRole {
	model: string;
	fallbackModel?: string;
	tools?: string;
	thinking?: string;
}

export interface NativeAgentDefinition {
	name: string;
	description: string;
	tools: string;
	readOnly?: boolean;
	/** True when the persona declared a tools field instead of inheriting it. */
	toolsExplicit?: boolean;
	model?: string;
	fallbackModel?: string;
	models?: string[];
	subagents?: Record<string, NativeSubagentRole>;
	practiceModels?: Record<string, { model: string; thinking?: string }>;
	delegateDepth?: number;
	thinking?: string;
	systemPrompt: string;
	file: string;
}

export interface NativeTimelineTarget {
	timeline: TimelineEntry[];
	transcriptStore?: FleetTranscriptStore;
	transcriptPending?: TimelineEntry;
	transcriptFlushTimer?: ReturnType<typeof setTimeout>;
	zoomRender?: (force?: boolean) => void;
}

export interface NativeDispatchState extends NativeTimelineTarget, DelegationObservableState {
	dispatchId?: string;
	def: NativeAgentDefinition;
	status: "idle" | "running" | "done" | "error";
	task: string;
	toolCount: number;
	messageCount: number;
	elapsed: number;
	lastWork: string;
	contextPct: number;
	contextTokens: number;
	sessionFile: string | null;
	specialistManifest?: SpecialistContextManifest;
	resumeContract?: TaskResumeContract;
	runCount: number;
	runsSinceFresh: number;
	timer?: ReturnType<typeof setInterval>;
	delegations?: Map<string, DelegationChild>;
	proc?: ChildProcess;
	killedByOperator?: boolean;
	restarting?: boolean;
	driftFence?: { dispose(): void };
	onTerminate?: () => void;
	lastScope?: string[];
	lastBackend?: "native" | "coms";
	comsPeerModel?: string;
	comsAbort?: () => void;
	histEntry?: HistoryEntry;
}

export interface NativeExecutionDiagnostics {
	reason: string | null;
	processExitCode: number | null;
	assistantError: string | null;
	stderr: string;
	spawnError: string | null;
	modelUsed: string | null;
	/** Which practice (and tier) selected the model, or `role` (D9); from the prepared run. */
	modelSource?: string;
	effectiveTools: string[];
	toolCallsStarted: number | null;
	termination: SpawnPiAgentResult["termination"] | null;
	modelFallback: SpawnPiAgentResult["modelFallback"] | null;
}

export interface NativeDispatchResult {
 specialistResult?: import("./specialist-result.ts").SpecialistResult;
 specialistResultTool?: boolean;
 runtimeTests?: import("./runtime-test-check.ts").RuntimeTestRecord[];
 writeIsolation?: Pick<WriteIsolationResult, "applied" | "failClosed" | "mechanism" | "permissionExpansion" | "rollsBackUserEdits" | "protectsConcurrentUserWrites">;
 toolEvents?: import("./tool-protocol.ts").ToolExecutionEvent[];
	/** T3 runtime lifecycle facts: launch/close/termination are separate from exit/acceptance. */
	lifecycle?: { launched: boolean; closeSeen: boolean; runtimeCaptureIntegrity?: SpawnPiAgentResult["lifecycle"]["runtimeCaptureIntegrity"] };
	evidencePath?: string;
	sessionPath?: string;
	dispatchId?: string;
	transcriptPath?: string;
	diagnostics?: NativeExecutionDiagnostics;
	output: string;
	exitCode: number;
	elapsed: number;
	billed?: number;
	out?: number;
	sessionReset?: NativeSessionReset | null;
	pending?: boolean;
}

export interface NativeSessionReset {
	reason: string;
	quarantined: string | null;
	retried: boolean;
}

export interface NativeDispatchPolicy {
	default: string;
	grace_s: number;
	substitutions: Record<string, { prefer: string; fallback: string; timeout_s?: number }>;
}

export interface NativeProviderSemaphore {
	run<T>(model: string, fn: () => Promise<T>): Promise<T>;
}

export interface NativeDamageContract {
 readonly taskId: string;
 readonly instructions: string;
 readonly scope: readonly string[];
 readonly deliverables: readonly string[];
 readonly artifacts: readonly string[];
 readonly permissions: readonly string[];
}

/** Parent-only admission input; model and environment are not authority. */
export interface NativeDamagePreparation {
 readonly ownerId: string;
 readonly cwd: string;
 readonly tools: readonly string[];
 readonly contract: NativeDamageContract;
 admit(): boolean;
}

export interface NativeDispatchDeps {
	traceNative?(owner: string, actor: string): ReturnType<typeof import("./execution-trace.ts").createNativeExecutionTrace>;
 prepareDamageGuard?(input: NativeDamagePreparation): import('./damage-guard-owners.ts').DamageSpawnRegistration | null | undefined | Promise<import('./damage-guard-owners.ts').DamageSpawnRegistration | null | undefined>;
 prepareDiscovery?:import('./file-discovery/native-context.ts').PrepareNativeDiscovery;
 launchIdentity?():unknown;
 nativeAdmission?(personaKey:string):boolean;
	/** True while this agent runs as an isolated parallel writer: its launch must be OS-sandboxed. */
	isolationRequested?(agentName: string): boolean;
	getAgentState(key: string): NativeDispatchState | undefined;
	getProcessState?(): import("./process-obligations.ts").ProcessObligationState;
	listAgentStates(): NativeDispatchState[];
	getSessionDir(): string;
	getDispatchPolicy(): NativeDispatchPolicy;
	isComsReady(): boolean;
	getIdentity(): unknown | null;
	peersInScope(): RegistryEntry[];
	wasComsMissNotified(personaKey: string): boolean;
	markComsMissNotified(personaKey: string): void;
	startMonitorChild(input: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<any> | undefined;
	finalizeMonitorChild(task: any, output: string, status: "blocked" | "completed" | "failed" | "cancelled"): Promise<unknown> | unknown;
	registerMonitorWaitOnly(key: string, state: NativeDispatchState): Promise<unknown> | unknown;
	registerMonitorProcess(task: any, proc: ChildProcess): Promise<unknown> | unknown;
	appendMonitorOutput(task: any, delta: string): Promise<unknown> | unknown;
	getContextWindow(): number;
	currentBudget(): any;
	bumpRecycle(): void;
	bumpDriftStop(): void;
	getSessionHealthIo(): any;
	getSafetyHarnessPath(): string | null;
	getDelegateExtensionPath(): string | null;
	getReconSearchTimeoutMs(): number | null;
	getProjectDocsPaths(): string[];
	getUserLanguage(): string;
	getWatchdogSetting(): any;
	getWatchdogAgentOverride(key: string): any;
	getWatchdogSystem1?(): import("./system1-runtime.ts").WatchdogSystem1Session | null;
	getWatchdogActivity?(): import("./system1-activity.ts").WatchdogActivity | null;
	getProactiveRuntime?(): ReturnType<typeof import("./proactive-runtime.ts").createProactiveRuntime> | null;
	getProactiveConfig?(): ProactiveConfig | null;
	getProactiveCapture?(): ReturnType<typeof import("./proactive-runtime.ts").createHubCapture> | null;
	getPolicyRoots?(): import("../lib/policy-roots.ts").PolicyRootTable | undefined;
	getWorkMode(): any;
	providerSemaphore: NativeProviderSemaphore;
	executionHistory: Pick<ExecutionHistoryStore, "start" | "end">;
	displayName(name: string): string;
	shortModel(model: string): string;
	/** Practice-aware (D9): the first practice in assignment order with a selection wins; none → the role. */
	resolvedModel(def: NativeAgentDefinition, practices?: readonly string[]): string | undefined;
	resolvedThinking(def: NativeAgentDefinition, practices?: readonly string[]): string | undefined;
	/** `role` or `practice:<id>:<tier>` for the same resolution; absent means `role`. */
	modelSelectionSource?(def: NativeAgentDefinition, practices?: readonly string[]): string;
	resolveThinkingLevel(raw?: string): string;
	resolvedSubagentModel(personaKey: string, role: string, model: string): string;
	substitutedModel(model: string | undefined): string | undefined;
	modelWindowLookup(ctx: ExtensionContext): (provider: string, modelId: string) => any;
	specialistProjectPolicyPaths(cwd: string): string[];
	guardrailEnv(agentKey: string): Record<string, string>;
	appendInputArtifacts(task: string, artifacts: DispatchInputArtifactPreview[]): string;
	appendDeclaredScope(task: string, scopeGlobs: string[]): string;
	flushTimelineStore(target: NativeTimelineTarget): void;
	appendTimelineText(target: NativeTimelineTarget, kind: "text" | "thinking", delta: string): void;
	appendTimelineEvent(target: NativeTimelineTarget, event: TimelineEntry): TimelineEntry;
	createTranscriptStore(path: string): FleetTranscriptStore;
	updateWidget(): void;
	startDelegationWatch(state: NativeDispatchState, dir: string): void;
	dispatchViaComs(
		state: NativeDispatchState,
		task: string,
		peerName: string,
		timeoutMs: number,
		allowNativeFallback: boolean,
		ctx: ExtensionContext,
		inputArtifacts: DispatchInputArtifactPreview[],
		scopeGlobs: string[],
	expectedSession?: string,
	): Promise<ComsDispatchResult | null>;
	runDriftJudge(input: any, ctx: ExtensionContext): Promise<import("./drift-runtime.ts").DriftJudgeOutcome | { verdict: string; reason: string } | null>;
	createDriftMonitor?(config: { scopeGlobs: string[]; allowGlobs: string[] }): import("./drift-runtime.ts").DriftMonitorLike;
	notifyProviderQueue(model: string, label: string, ctx: ExtensionContext): void;
	spawnPiAgentWithModelFallback(
		options: SpawnPiAgentOptions,
		fallbackModel: string | undefined,
		callbacks: SpawnPiAgentCallbacks,
	): Promise<SpawnPiAgentResult>;
}

export interface NativeRunBase {
	access?: DispatchAccess;
	trace?: ReturnType<typeof import("./execution-trace.ts").createNativeExecutionTrace>;
	readonly sessionDir: string;
 readonly launchIdentity?:unknown;
	readonly evidenceDir: string;
	readonly dispatchId: string;
	readonly transcriptPath: string;
	deps: NativeDispatchDeps;
	state: NativeDispatchState;
	ctx: ExtensionContext;
	task: string;
	inputArtifacts: DispatchInputArtifactPreview[];
	scopeGlobs: string[];
	/** The task revision basis; [] at a root repository (whole repository). */
	revisionScopes?: string[];
	watchdogParam?: boolean;
	key: string;
	personaKey: string;
	agentKey: string;
	runNumber: number;
	histEntry: HistoryEntry;
	monitorKey: string;
	monitorStart?: Promise<any>;
	startTime: number;
	assistSnapshot: ResolvedAssistFlags;
	activeProfileSnapshot?: ActiveModelProfile;
	finishRun(output: string, exitCode: number, options?: { idle?: boolean; pending?: boolean; notice?: string }): Promise<NativeDispatchResult>;
}

export interface PreparedNativeRun extends NativeRunBase {
 readonly assignedEvidenceFile?: string;
 admittedCwd: string;
 nativeAdmitted(): boolean;
 damageRegistration?: import('./damage-guard-owners.ts').DamageSpawnRegistration | null;
 discoveryContext?:import('./file-discovery/native-context.ts').NativeDiscoveryContext|null;
 discoveryAdmitted?():boolean;
	model: string;
	/** Which practice (and tier) selected the model, or `role`; also on the bound resume contract. */
	modelSource: string;
	originalModelFallback?: string;
	agentWindow: { window: number; source: string };
	agentSessionFile: string;
	turnBudget: any;
	sessionRecycled: boolean;
	sessionReset: NativeSessionReset | null;
	effectiveTools: string;
	extensions: string[];
	delegateEnv?: Record<string, string>;
	writeIsolation?: WriteIsolationRequest;
	writeIsolationPolicy?: WriteIsolationResult;
	proactiveAssignment?: ObserverAssignment;
	thinkingLevel: string;
	wantThinking: boolean;
	resumeContract: TaskResumeContract;
	resumeAllowed: boolean;
	replacementSystemPrompt: string;
	runPrompt: string;
	/** Set only after the exact inspection reviewer preparation was admitted. */
	durableInspection?: boolean;
	durableEditor?: boolean;
}

export interface NativeSpawnOutcome {
	res: Omit<SpawnPiAgentResult, 'lifecycle'> & { lifecycle?: SpawnPiAgentResult['lifecycle'] };
	runBilled: number;
	runOut: number;
	sessionRecycled: boolean;
	sessionReset: NativeSessionReset | null;
	driftStop: { rule: string; detail: string; verdict: string; reason: string } | null;
	driftAdvisories: Array<{ rule: string; detail: string; verdict: string; reason: string }>;
}

export type { DispatchInputArtifactPreview, HistoryStatus, PiRunControl, SpawnPiAgentCallbacks, SpawnPiAgentOptions };
