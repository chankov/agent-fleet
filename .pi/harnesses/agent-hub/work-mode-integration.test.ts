// Static wiring contracts for the large Hub entrypoint. Live work mode behavior is
// exercised through a real offline Pi RPC process in extension-loader.test.ts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { resolveCapabilityPacks } from "./capability-packs.ts";
import { resolveWorkModeTools } from "./work-mode.ts";
import { applyTaskTriageAdditions } from "./task-triage-obligations.ts";
import { createProcessState, processOpenObligations, processPreEffectGate } from "./process-obligations.ts";

const indexSource = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const triageObligationsSource = readFileSync(new URL("./task-triage-obligations.ts", import.meta.url), "utf8");
const budgetSource = readFileSync(new URL("./context/budgets.ts", import.meta.url), "utf8");
const researchRuntimeSource = readFileSync(new URL("./research/runtime.ts", import.meta.url), "utf8");
const researchSpawnSource = readFileSync(new URL("./research/spawn-run.ts", import.meta.url), "utf8");
const sessionStartSource = readFileSync(new URL("./session-start.ts", import.meta.url), "utf8");
const rosterPolicySource = readFileSync(new URL("./policy/roster.ts", import.meta.url), "utf8");
const modelPolicySource = readFileSync(new URL("./policy/models.ts", import.meta.url), "utf8");
const workModePolicySource = readFileSync(new URL("./policy/work-mode.ts", import.meta.url), "utf8");
const fleetDashboardSource = readFileSync(new URL("./ui/fleet-dashboard.ts", import.meta.url), "utf8");
const contextBudgetUiSource = readFileSync(new URL("./ui/context-budget.ts", import.meta.url), "utf8");
const shortcutSource = readFileSync(new URL("./input/shortcuts.ts", import.meta.url), "utf8");
const pressureLifecycleSource = readFileSync(new URL("./lifecycle/context-pressure.ts", import.meta.url), "utf8");
const turnLifecycleSource = readFileSync(new URL("./lifecycle/turn-handlers.ts", import.meta.url), "utf8");
const researchControlsSource = readFileSync(new URL("./research/controls.ts", import.meta.url), "utf8");
const handoffCommandSource = readFileSync(new URL("./commands/handoff.ts", import.meta.url), "utf8");
const compoundCommandSource = readFileSync(new URL("./commands/compound.ts", import.meta.url), "utf8");
const pollCommandSource = readFileSync(new URL("./commands/poll.ts", import.meta.url), "utf8");
const debateCommandSource = readFileSync(new URL("./commands/debate.ts", import.meta.url), "utf8");
const commandContextSource = readFileSync(new URL("./commands/context.ts", import.meta.url), "utf8");
const dispatchAgentToolSource = readFileSync(new URL("./tools/dispatch-agent.ts", import.meta.url), "utf8");
const spawnResearchToolSource = readFileSync(new URL("./tools/spawn-research.ts", import.meta.url), "utf8");
const setRiskScopeToolSource = readFileSync(new URL("./tools/set-risk-scope.ts", import.meta.url), "utf8");
const verificationContractToolSource = readFileSync(new URL("./tools/verification-contract.ts", import.meta.url), "utf8");
const comsToolsSource = readFileSync(new URL("./tools/coms-tools.ts", import.meta.url), "utf8");
const fleetToolsSource = readFileSync(new URL("./tools/fleet-tools.ts", import.meta.url), "utf8");
const filesystemToolSource = readFileSync(new URL("./filesystem-tool.ts", import.meta.url), "utf8");
const toolContextSource = readFileSync(new URL("./tools/context.ts", import.meta.url), "utf8");
const executionOrchestrationSource = readFileSync(new URL("./tools/execution-orchestration.ts", import.meta.url), "utf8");
const dispatchExecutionSource = readFileSync(new URL("./tools/dispatch-execution.ts", import.meta.url), "utf8");
const agentsRestartCommandSource = readFileSync(new URL("./commands/agents-restart.ts", import.meta.url), "utf8");
const agentsCommandSources = [
	"agents-kill", "agents-restart",
].map(name => readFileSync(new URL(`./commands/${name}.ts`, import.meta.url), "utf8"));
const commandModules = [
	["agents-list", "registerAgentsList"],
	["agents-history", "registerAgentsHistory"],
	["context-command", "registerContextCommand"],
	["audit", "registerAudit"],
	["config", "registerConfig"],
	["watchdog", "registerWatchdog"],
	["hub-report", "registerHubReport"],
	["hub-timing", "registerHubTiming"],
	["zoom", "registerZoom"],
	["agent-model", "registerAgentModel"],
	["agent-model-thinking", "registerAgentModelThinking"],
	["models", "registerModels"],
	["agent-models-substitute", "registerAgentModelsSubstitute"],
	["dispatch-policy", "registerDispatchPolicy"],
	["agents-kill", "registerAgentsKill"],
	["agents-restart", "registerAgentsRestart"],
	["coms", "registerComs"],
	["handoff", "registerHandoff"],
	["compound", "registerCompound"],
	["poll", "registerPoll"],
	["retry", "registerRetry"],
	["recover", "registerRecover"],
	["debate", "registerDebate"],
	["task-triage-recover", "registerTaskTriageRecover"],
	["task-triage-waive", "registerTaskTriageWaiver"],
] as const;
const comsCoreSource = readFileSync(new URL("../lib/coms-core.ts", import.meta.url), "utf8");

test("operator always holds fleet tools; transitions and S1 stages lease them with a specific reason", () => {
 const bind = { taskId: "task-1", evaluationId: "eval-1", inputRevision: "input-1" };
 const baseline = ["read", "grep", "find", "ls", "bash", "edit", "write"];
 const tools = (pendingOperations: Array<{ pack: "fleet"; kind: string }>) => {
  const packs = resolveCapabilityPacks({ workMode: "operator", userText: "Fix the README typo", taskPacks: [], comsReady: false, herdrReady: false, pendingOperations, contextState: "normal" });
  return { packs, active: resolveWorkModeTools({ workMode: "operator", baselineTools: baseline, comsReady: false, herdrReady: false, askUserAvailable: true, capabilityPacks: packs.active }) };
 };
 const ordinary = tools([]);
 assert.deepEqual(ordinary.packs.active, ["core", "fleet"]);
 assert.equal(ordinary.packs.reasons.fleet, "operator-default");
 assert.ok(ordinary.active.includes("set_risk_scope") && ordinary.active.includes("dispatch_agent") && ordinary.active.includes("spawn_research"));
 for (const stage of ["wide_change", "security_change"] as const) {
  const state = applyTaskTriageAdditions(createProcessState(), { status: "applied", reasons: [stage] }, bind);
  const pending = processOpenObligations(state).some(name => name === "plan" || name === "review") ? [{ pack: "fleet" as const, kind: "process-stage" }] : [];
  const { active, packs } = tools(pending);
  assert.equal(packs.reasons.fleet, "pending-operation");
  assert.ok(active.includes("set_risk_scope") && active.includes("dispatch_agent"), stage);
  assert.deepEqual(active.filter(name => baseline.includes(name)), baseline, "operator tools unchanged");
  assert.equal(processPreEffectGate(state, "write"), null);
 }
 const transition = tools([{ pack: "fleet", kind: "task-transition" }]);
 assert.ok(transition.active.includes("set_risk_scope") && transition.active.includes("dispatch_agent"));
 assert.deepEqual(tools([]), ordinary, "no lease when the assessment is unavailable");
 assert.match(indexSource, /pendingTaskTransition[\s\S]*?pack: "fleet", kind: "task-transition"/);
 assert.match(indexSource, /processOpenObligations\(processState, currentProcessRevision, privateProofUse\(\)\)[\s\S]*?pack: "fleet", kind: "process-stage"/);
 assert.match(indexSource, /adoptTaskTriageState\(\{ runtime: taskTriage, taskId: id,[\s\S]*?pendingTransition: pendingTaskTransition/);
 assert.match(triageObligationsSource, /if \(needsBinding\) persist\(base\);[\s\S]*?await runtime!\.bindInput\(taskId\)[\s\S]*?if \(pendingTransition && runtime && !bound\) throw/);
 assert.doesNotMatch(triageObligationsSource, /newTask/, "triage never starts a new task");
 assert.match(indexSource, /onAcceptedInput: \(text, source, replayed\) => \{[\s\S]*?if \(\(source === "extension" && !replayed\) \|\| !text\.trim\(\)\) return;[\s\S]*?evaluatedTaskTriageInputChanged\(taskTriage\?\.current \?\? null, text\)[\s\S]*?pendingTaskTransition = true;[\s\S]*?taskTriage\?\.input\(text, "interactive"\)/);
 assert.match(pressureLifecycleSource, /ports\.onAcceptedInput\?\.\(text, event\.source, replaying\);[\s\S]*?ports\.resolveCapabilities\(text\); ports\.applyWorkMode\(\)/);
});

test("wiring contract: all 25 Hub commands use typed modules and one flat registrar list", () => {
	assert.equal(commandModules.length, 25);
	for (const [file, registrar] of commandModules) {
		const commandSource = readFileSync(new URL(`./commands/${file}.ts`, import.meta.url), "utf8");
		assert.match(commandSource, new RegExp(`export function ${registrar}\\(pi: ExtensionAPI, commandCtx: CommandContext\\)`));
		assert.equal((commandSource.match(/registerCommand\("af-/g) ?? []).length, 1, file);
	}
	assert.equal((indexSource.match(/registerCommand\("af-/g) ?? []).length, 0);
	const flatCalls = commandModules.map(([, registrar]) => `${registrar}\\(pi, commandCtx\\);`).join("\\s*");
	assert.match(indexSource, new RegExp(flatCalls));
});

test("wiring contract: the single work mode has no switching command, shortcut or flag behaviour", () => {
	assert.match(indexSource, /registerFlag\("work-mode", \{ description: "Deprecated and ignored/);
	assert.doesNotMatch(indexSource, /registerWorkMode|registerCommand\("af-work-mode"/);
	assert.doesNotMatch(shortcutSource, /alt\+m|openWorkModePicker/);
	assert.doesNotMatch(commandContextSource, /getWorkModeStatusText|openWorkModePicker|applyWorkModeSelection/);
	assert.match(commandContextSource, /setWidgetContext\(ctx: ExtensionContext\)/);
	for (const removed of ["af-work-mode", "af-posture", "af-research", "af-research-cont", "af-research-rm", "af-research-clear", "af-agents-cont"]) {
		assert.doesNotMatch(indexSource, new RegExp(`registerCommand\\("${removed}"`));
	}
	for (const retained of ["af-agents-kill", "af-agents-restart"]) {
		assert.ok(agentsCommandSources.some(source => source.includes(`registerCommand(\"${retained}\"`)), `${retained} is registered`);
	}
	assert.match(indexSource, /registerHandoff\(pi, commandCtx\)/);
	assert.match(handoffCommandSource, /registerCommand\("af-handoff"[\s\S]*?getComsPeerCompletions[\s\S]*?handleHandoff/);
	assert.match(indexSource, /registerCompound\(pi, commandCtx\)/);
	assert.match(compoundCommandSource, /registerCommand\("af-compound"[\s\S]*?handleCompound/);
	assert.match(indexSource, /registerPoll\(pi, commandCtx\)/);
	assert.match(pollCommandSource, /registerCommand\("af-poll"[\s\S]*?handlePoll/);
	assert.match(indexSource, /registerDebate\(pi, commandCtx\)/);
	assert.match(debateCommandSource, /registerCommand\("af-debate"[\s\S]*?handleDebate/);
	assert.doesNotMatch(indexSource, /if \(workMode === [^)]+\)\s*\{\s*pi\.registerCommand/);
});

test("wiring contract: the heavy-practice gate reads the declared scope and risk, in dispatch and in the dispatch-triage candidates", () => {
	assert.match(indexSource, /\(processAllowsPersona\(processState,name\) \? null : checkScopePersonaGate\(processState,name\)\)/);
	assert.doesNotMatch(indexSource, /checkTierPersonaGate/);
	assert.match(indexSource, /getProcessClassification: \(\) => \(\{ risk: processState\.risk, scope: processState\.scope \}\)/);
});
test("wiring contract: an old orchestrator session is told once and continues as the operator", () => {
	assert.doesNotMatch(workModePolicySource, /WORK_MODE_ENTRY_TYPE|setRestoredWorkMode|commit\(/);
	assert.match(indexSource, /createWorkModePolicy\(\{/);
	assert.match(indexSource, /async function restoreJournalState\(_ctx: ExtensionContext, branchEntries: unknown\[\], cause: "start" \| "tree"\): Promise<\{ recoveryRestored: boolean \}> \{/);
	// Restore reads the branch through the latest goal transition (goal-transition.ts).
	assert.match(indexSource, /const view = projectTaskTransition\(branchEntries\), sessionEntries = view\.entries;/);
	assert.match(indexSource, /restoreRoster: async \(_ctx\) => \{\n\t\t\tawait restoreJournalState\(_ctx, restoreEntries \?\? journalEntries\(_ctx\), "start"\);/);
	assert.match(indexSource, /const legacyFlag = cause === "start" && typeof legacyWorkModeFlag === "string" \? legacyWorkModeFlag\.trim\(\) : "";/, "a tree move does not repeat the flag notice");
	assert.match(indexSource, /if \(legacyFlag \|\| sessionSavedInRetiredWorkMode\(sessionEntries\)\)[\s\S]*?RETIRED_WORK_MODE_NOTICE[\s\S]*?pi\.appendEntry\(WORK_MODE_ENTRY_TYPE, \{ workMode: "operator" \}\)/);
});
test("wiring contract: the Hub has no teams; every installed role is on the roster from session start (D7)", () => {
	for (const removed of ["commands/agents-team.ts", "commands/agents-add.ts", "commands/agents-drop.ts", "commands/agents-save.ts", "tools/team-adjust.ts"]) {
		assert.equal(existsSync(new URL(`./${removed}`, import.meta.url)), false, removed);
	}
	for (const removed of ["af-agents-team", "af-agents-add", "af-agents-drop", "af-agents-save"]) assert.doesNotMatch(indexSource + commandContextSource, new RegExp(removed));
	assert.doesNotMatch(indexSource, /registerFlag\("agent-team"|resolveSessionRoster|NATIVE_ROSTER_ENTRY_TYPE|persistedNativeRosterState|activeTeamName|teams\.yaml|team_adjust|handleAgents(Team|Add|Drop|Save)/);
	assert.doesNotMatch(commandContextSource, /handleAgents(Team|Add|Drop|Save)/);
	assert.doesNotMatch(rosterPolicySource, /activateTeam|persistActiveRoster|ports\.persist|function drop|getTeams|TeamName/);
	assert.match(sessionStartSource, /"restoreRoster"[\s\S]*?"resolveCapabilities"/);
	// restoreRoster keeps its non-roster duties: process state, recovery, the ledger and the tool catalog.
	assert.match(indexSource, /async function restoreJournalState\([^)]*\): Promise<\{ recoveryRestored: boolean \}> \{\s*(?:\/\/[^\n]*\n\s*)*const view = projectTaskTransition\(branchEntries\), sessionEntries = view\.entries;\s*(?:\/\/[^\n]*\n\s*)*rosterPolicy\.populate\(\);[\s\S]*?latestProcessState\(sessionEntries\)[\s\S]*?noProgress\.restore\([\s\S]*?restoreAssertionLedgerForSession\([\s\S]*?latestPersistedToolCatalog\(sessionEntries\)/);
	assert.match(indexSource, /addInstalledAgent: name => \{[\s\S]*?rosterPolicy\.add\(def\.name\)/, "dispatch auto-add stays");
	assert.match(indexSource, /function addParallelAgentInstance\([\s\S]*?rosterPolicy\.addInstance\(clone\)/);
	assert.match(indexSource, /handleCompound: async[\s\S]*?agentStates\.has\("editor"\)[\s\S]*?Dispatch agent "editor" with practices \["documentation"\]/);
	assert.doesNotMatch(indexSource, /documenter/);
	assert.doesNotMatch(workModePolicySource + indexSource, /rosterRecoveryRequired|modelWorkBlockedByRosterRecovery/);
	assert.match(pressureLifecycleSource, /ports\.modelWorkBlocked\(ctx\)[\s\S]*?return \{ action: "handled" \}/);
	assert.doesNotMatch(indexSource, /registerCommand\("af-persona"/);
	assert.doesNotMatch(indexSource, /personaGateEnabled|pickDispatcherPersona/);
	assert.doesNotMatch(indexSource, /throw new Error\("Orchestrator workMode requires --agent-team/);
});

test("wiring contract: dispatch-policy lookups go through the role-keyed policyRoute (D11)", () => {
	assert.doesNotMatch(indexSource, /dispatchPolicy\.substitutions\[/);
	assert.match(indexSource, /function prefersComsRoute\(agent: string\): boolean \{\s*return \(policyRoute\(dispatchPolicy, agent\)\?\.prefer \?\? dispatchPolicy\.default\) === "coms";/);
	assert.match(indexSource, /function mayRouteToComs\(agent: string\): boolean \{\s*if \(!prefersComsRoute\(agent\)\) return false;/);
	assert.match(indexSource, /prefersComs: name => prefersComsRoute\(name\)/);
	assert.match(indexSource, /getDispatchPreference: name => prefersComsRoute\(name\.toLowerCase\(\)\)/);
	assert.match(indexSource, /handleDispatchPolicy: async[\s\S]*?policyRoute\(dispatchPolicy, key\)[\s\S]*?route\?\.peer \|\| basePersonaName\(key\)/);
	assert.match(indexSource, /notifyStartup: \(_ctx\) => \{[\s\S]*?policyRoute\(dispatchPolicy, role\)[\s\S]*?`\$\{role\} → \$\{route\.peer \|\| role\} \(\$\{route\.prefer\}/, "the startup line shows role → peer for each route");
});

test("wiring contract: extracted Hub tools use typed modules and one flat registrar list", () => {
	const toolModules = [
		[dispatchAgentToolSource, "registerDispatchAgent", 1],
		[spawnResearchToolSource, "registerSpawnResearch", 1],
		[setRiskScopeToolSource, "registerSetRiskScope", 1],
		[verificationContractToolSource, "registerVerificationContract", 3],
		[comsToolsSource, "registerComsTools", 4],
		[fleetToolsSource, "registerFleetTools", 5],
		[filesystemToolSource, "registerFilesystemTool", 1],
	] as const;
	assert.equal(toolModules.length, 7);
	for (const [source, registrar, count] of toolModules) {
		const secondParameter = registrar === "registerFilesystemTool" ? "ports: FilesystemToolPorts" : registrar === "registerDispatchAgent" ? "toolCtx: ToolContext, triage[\\s\\S]*?" : "toolCtx: ToolContext";
		assert.match(source, new RegExp(`export function ${registrar}\\(pi: ExtensionAPI, ${secondParameter}\\)`));
		assert.equal((source.match(/registerTool\(\{/g) ?? []).length, count, registrar);
	}
	const extractedNames = ["dispatch_agent", "spawn_research", "set_risk_scope", "set_assertions", "update_assertion", "get_assertions", "coms_list", "coms_send", "coms_get", "coms_await", "herdr_spawn_peer", "herdr_spawn_pane", "herdr_read_pane", "herdr_close_pane", "herdr_notify", "filesystem"];
	assert.equal(extractedNames.length, 16);
	for (const name of extractedNames) assert.doesNotMatch(indexSource, new RegExp(`name: "${name}"`));
	assert.equal((indexSource.match(/registerTool\(\{/g) ?? []).length, 0);
	assert.match(indexSource, /registerDispatchAgent\(pi, toolCtx, \{[^\n]+\}\);\s*registerSpawnResearch\(pi, toolCtx\);\s*registerRunFlow\(pi, \{[\s\S]*?\}\);\s*registerSetRiskScope\(pi, toolCtx\);\s*registerVerificationContract\(pi, toolCtx\);\s*registerComsTools\(pi, toolCtx\);\s*registerFleetTools\(pi, toolCtx\);\s*registerFilesystemTool\(pi, \{/);
	assert.equal(existsSync(new URL("./tools/ask-user.ts", import.meta.url)), false);
	assert.match(toolContextSource, /export interface ToolContext/);
	assert.doesNotMatch(toolContextSource, /executeTeamAdjust|TeamAdjustParams/);
	for (const callback of ["executeDispatchAgent", "executeSpawnResearch", "executeSetRiskScope", "executeSetAssertions", "executeUpdateAssertion", "executeGetAssertions", "executeComsList", "executeComsSend", "executeComsGet", "executeComsAwait", "executeHerdrSpawnPeer", "executeHerdrSpawnPane", "executeHerdrReadPane", "executeHerdrClosePane", "executeHerdrNotify"]) {
		assert.match(toolContextSource, new RegExp(`${callback}: ToolExecutor<`));
	}
	assert.match(toolContextSource, /getAssertionCount\(\): number/);
});

test("wiring contract: research lifecycle is owned by the typed runtime with root-backed state ports", () => {
	assert.match(researchRuntimeSource, /export interface ResearchRuntime</);
	assert.match(researchRuntimeSource, /export function parseResearchHandle/);
	for (const port of ["getResearchStates", "setResearchStates", "getNextResearchId", "setNextResearchId"]) {
		assert.match(researchRuntimeSource, new RegExp(`${port}\\(`));
		assert.match(indexSource, new RegExp(`${port}:`));
	}
	assert.match(indexSource, /createResearchRuntime<AgentDef>\(\{/);
	assert.match(indexSource, /hubState: hubStateCtx, budget: budgetCtx, artifacts: assertionsArtifactsCtx/);
	assert.match(indexSource, /guardrailEnv, notifyProviderQueue, spawnPiAgentWithModelFallback/);
	assert.match(researchSpawnSource, /providerSemaphore\.run/);
	for (const streamPort of ["appendTimelineText", "appendTimelineEvent"]) assert.match(researchSpawnSource, new RegExp(streamPort.replace(".", "\\.")));
	assert.match(researchRuntimeSource, /executionHistory\.end/);
	assert.match(researchRuntimeSource, /finalize\(/);
	assert.match(researchSpawnSource, /artifacts\.appendInputArtifacts/);
	assert.doesNotMatch(indexSource, /async function spawnResearch\(/);
	assert.doesNotMatch(indexSource, /function createResearchState\(/);
	assert.doesNotMatch(indexSource, /function pruneResearch\(/);
});

test("wiring contract: fleet actions reach their persona gate with no tier in between", () => {
	assert.doesNotMatch(budgetSource, /ensureTaskTier|setTaskTier|DEFAULT_TASK_TIER|hub-tier/);
	assert.match(executionOrchestrationSource, /export interface DispatchExecutionContext/);
	assert.match(indexSource, /createToolExecutionOrchestration\(\{[\s\S]*?budget: budgetCtx, noProgress, artifacts: assertionsArtifactsCtx, research: researchRuntime/);
	assert.doesNotMatch(indexSource, /async function executeDispatchAgent|async function executeSpawnResearch|taskTier|DEFAULT_TASK_TIER/);
	assert.match(dispatchExecutionSource, /function prepareDispatch[\s\S]*?preflightGate\(d, agent, assignmentPracticeIds\(assignment\)\)/);
	assert.match(dispatchExecutionSource, /createResearchExecutor[\s\S]*?preflightGate\(d, "researcher", researchPractices\)/);
	assert.doesNotMatch(dispatchExecutionSource, /ensureTaskTier|getTaskTier/);
});

test("wiring contract: Hub applies extracted work mode tools at startup and on refresh", () => {
	const applications = (indexSource + pressureLifecycleSource + turnLifecycleSource).match(/applyWorkMode(?:Tools)?\(\)/g) ?? [];
	assert.ok(applications.length >= 3, `expected startup, command, and lifecycle applications, got ${applications.length}`);
	assert.match(workModePolicySource, /resolveWorkModeTools\(\{/);
	assert.doesNotMatch(workModePolicySource, /async function (applySelection|openPicker)\(/);
	assert.match(indexSource, /registerInputShortcuts\(pi,/);
});

test("wiring contract: policy maps and mutations have one typed owner", () => {
	for (const map of ["personaOverrides", "substitutions", "thinkingOverrides", "subagentOverrides"]) {
		assert.match(modelPolicySource, new RegExp(`const ${map} = new Map`));
		assert.doesNotMatch(indexSource, new RegExp(`const ${map} = new Map`));
	}
	assert.match(indexSource, /createModelPolicy<AgentDef>\(\{/);
	assert.match(indexSource, /createRosterPolicy<AgentDef, AgentState>\(\{/);
	assert.match(indexSource, /createWorkModePolicy\(\{/);
});
test("T11 production wiring gates operator bash edit write before execution", () => {
 assert.match(indexSource, /pi\.on\("tool_call"/);
 assert.match(indexSource, /\["bash", "edit", "write"\]/);
 assert.match(indexSource, /processPreEffectGate\(processState, "write"\)/);
 assert.match(indexSource, /block: true/);
 assert.match(indexSource, /transitionToolDecision\(transitionHintDelivered, transitionDiversions, block\.message\)/);
 assert.match(indexSource, /terminate: decision\.terminate/);
 assert.match(indexSource, /if \(decision\.terminate\) ctx\?\.abort\?\.\(\)/);
 assert.match(indexSource, /latestPendingTaskTransition\(sessionEntries\)/);
});

test("same-turn pressure aborts after a large tool result and compacts only after the run settles", () => {
	assert.match(indexSource, /pi\.on\("message_end"[\s\S]*?pressureLifecycle\.messageEnd/);
	assert.match(pressureLifecycleSource, /messageEnd\(event, ctx\)[\s\S]*?event\.message\.role !== "toolResult"[\s\S]*?observe\(ctx, "message_end", projected\)[\s\S]*?ctx\.abort\(\)/);
	assert.match(indexSource, /pi\.on\("turn_end"[\s\S]*?pressureLifecycle\.turnEnd/);
	assert.match(pressureLifecycleSource, /context\(ctx\)[\s\S]*?automaticPending[\s\S]*?ctx\.abort\(\)/);
	assert.match(indexSource, /settlePressure: ctx => pressureLifecycle\.agentSettled\(ctx\)/);
 assert.match(indexSource, /registerTurnSettlement\(pi,\s*\{\s*agentSettled: \(ctx, aborted\) => turnHandlers\.agentSettled\(ctx, aborted\)/);
 assert.match(turnLifecycleSource, /events\.on\("agent_settled",[\s\S]*?handlers\.agentSettled\(ctx, event\?\.aborted === true\)/);
	assert.match(pressureLifecycleSource, /const runCompaction[\s\S]*?ctx\.compact\(/);
	assert.match(indexSource, /pi\.on\("session_compact", async[\s\S]*?toolCatalogRuntime\.compact\(\{[\s\S]*?retainCounter: \(\) => unknownToolCounter\.noteCompaction\(\)[\s\S]*?settle: restored => pressureLifecycle\.sessionCompact\(restored\)/);
});

test("T4 real lifecycle paths record mode deltas, unknown calls, compaction restore, and explicit new-task reset", () => {
	assert.match(workModePolicySource, /ports\.setActiveTools\(requested\)[\s\S]*?ports\.recordToolCatalog/);
	assert.match(indexSource, /recordToolCatalog: recordToolCatalogChange/);
	assert.match(indexSource, /pi\.on\("before_agent_start"[\s\S]*?toolCatalogRuntime\.beginTurn\(\)/);
	assert.match(indexSource, /pi\.on\("turn_start", event => \{ toolCatalogRuntime\.beginModelRequest\(\);/, "each model request judges calls against the tools it was offered");
	assert.match(indexSource, /revisionOf: \(ctx, scopes\) => revisionOf\(ctx\.cwd \|\| process\.cwd\(\), \[\.\.\.scopes\]\)/, "update_assertion checks each stage over its recorded basis (D8)");
	assert.match(indexSource, /currentRevision: cwd => scopes => revisionOf\(cwd, \[\.\.\.scopes\]\)/, "/af-recover reconciles over the original dispatch's basis");
	assert.match(indexSource, /nestedRepositories: nestedRepositoriesInUse\(processState\)/, "the state capsule names the nested repositories the task uses (7.2)");
	assert.match(indexSource, /pi\.on\("message_end"[\s\S]*?observeUnknownToolCalls\(\{ message: event\.message, catalog: toolCatalogRuntime\.catalogForMessage\(\)/);
	assert.match(indexSource, /getToolCatalogVersion: \(\) => toolCatalogRuntime\.catalogForMessage\(\)\.catalogVersion/);
	assert.match(indexSource, /pi\.on\("agent_end"[\s\S]*?toolCatalogRuntime\.endTurn\(\)/);
	assert.match(indexSource, /UNKNOWN_TOOL_COUNTER_ENTRY_TYPE[\s\S]*?unknownToolCounter\.snapshot\(\)/);
	assert.match(indexSource, /resetNoProgress: \(persistTaskIdentity\) => noProgress\.reset\(persistTaskIdentity\), resetUnknownToolCounter: resetUnknownToolCounterForCurrentTask/);
	assert.match(indexSource, /resetTaskWindow: \(\) => resetTaskWindow\(Date\.now\(\), false\)/, "session setup must not append a new task event before restore");
	assert.doesNotMatch(indexSource, /sendUserMessage\([^)]*unknown.tool|execute\([^)]*unknown.tool/i);
});

test("pressure diagnostics stay metadata-only and feed status plus /af-context", () => {
	assert.match(contextBudgetUiSource, /pressure: contextPressureDiagnostic\(deps\.getPressureState\(\)\)/);
	assert.match(pressureLifecycleSource, /setStatus\("context-pressure",[\s\S]*?state\(\)\.pressure\.phase/);
	assert.match(pressureLifecycleSource, /appendEntry\("agent-hub-context-pressure", \{[\s\S]*?warning_percent:[\s\S]*?automatic_percent:[\s\S]*?last_recovery_outcome:/);
});

test("high-context startup and input defer prompts until compaction completes", () => {
	assert.match(sessionStartSource, /pi\.on\("session_start"[\s\S]*?runSessionStart\(ctx, deps\)/);
	assert.match(indexSource, /resolveCapabilities: async \(_ctx\) => \{[\s\S]*?pressureLifecycle\.observe\(_ctx, "session_start"\)/);
	assert.match(indexSource, /const handleHubInput = async[\s\S]*?pressureLifecycle\.input[\s\S]*?pi\.on\("input", handleHubInput\)/);
	assert.match(pressureLifecycleSource, /state\(\)\.deferredInputs\.push[\s\S]*?action: "handled"/);
	assert.match(pressureLifecycleSource, /const replayDeferred[\s\S]*?ports\.sendUserMessage\(/);
	assert.match(pressureLifecycleSource, /const markSucceeded[\s\S]*?automaticPending = false/, "any observed compaction success clears a stale pending request");
	assert.match(pressureLifecycleSource, /if \(replaying && ports\.modelWorkBlocked\(ctx\)\)[\s\S]*?deferredInputs\.push/, "recovery replay is retained again when a model-work gate is still active");
});

test("the orchestrator-only roster gate is gone; modules keep their own model-work ports", () => {
	assert.doesNotMatch(indexSource, /acceptInbound: \(\) =>|modelWorkBlockedByRosterRecovery/);
	assert.match(fleetDashboardSource, /function restartRow\([\s\S]*?deps\.modelWorkBlocked\(ctx\)/);
	assert.match(researchControlsSource, /async handleRestart\(args, ctx\) \{[\s\S]*?ports\.modelWorkBlocked\(ctx\)/);
	assert.ok((indexSource.match(/modelWorkBlocked: \(\) => false/g) ?? []).length >= 3, "the Hub no longer blocks model work for a missing roster");
	assert.match(agentsRestartCommandSource, /registerCommand\("af-agents-restart"[\s\S]*?handleAgentsRestart/);
});

test("same-turn lifecycle has one pre-model surface assembly point for normal and resumed remote turns", () => {
	assert.match(indexSource, /const handleHubInput = async[\s\S]*?pressureLifecycle\.input[\s\S]*?pi\.on\("input", handleHubInput\)/, "incoming normal and remote messages share Pi's input hook");
	assert.match(indexSource, /pi\.on\("before_agent_start"[\s\S]*?turnHandlers\.beforeAgentStart/, "prompt() turns share the before_agent_start hook");
	// Pi 1.1.0 starts sendMessage(triggerTurn) runs without before_agent_start (hub-system-prompt-pi.integration.test.ts).
	assert.match(indexSource, /createRunPromptDelivery\(\{ startUnannouncedRun: \(\) => turnHandlers\.beforeUnannouncedRun\(\) \}\)/, "custom-message runs build the same Hub prompt at agent_start");
	assert.match(indexSource, /pi\.on\("context_with_system", event => \{\s*const messages = runPromptDelivery\.project\(event\.messages\)/, "and every request of such a run carries it");
	assert.match(indexSource, /pi\.on\("before_agent_start", async \(\) => \{\s*runPromptDelivery\.announce\(\);/, "a prompt() run stays on Pi's own forced prompt");
	assert.match(pressureLifecycleSource, /const text = incomingText\(event\);[\s\S]*?ports\.onAcceptedInput\?\.\(text, event\.source, replaying\);[\s\S]*?ports\.resolveCapabilities\(text\); ports\.applyWorkMode\(\)/);
	assert.match(turnLifecycleSource, /const resetTurn[\s\S]*?ports\.applyWorkMode\(\)/);
	assert.match(indexSource, /function buildHubSystemPrompt\(\): \{ systemPrompt: string \} \{[\s\S]*?assembleHubPrompt\(hubPromptCtx\)/);
	assert.doesNotMatch(indexSource, /classification model|classify.*model request|sendMessage\([\s\S]{0,100}classif/i);
});

test("T9 autonomous-recovery guidance uses the active catalog and read-only route, not slash resets", () => {
	const workModeSource = readFileSync(new URL("./work-mode.ts", import.meta.url), "utf8");
	const obligationsSource = readFileSync(new URL("./process-obligations.ts", import.meta.url), "utf8");
	const hubPromptSource = readFileSync(new URL("../lib/context-budget-hub-prompt.ts", import.meta.url), "utf8");
	assert.match(workModeSource, /read\/grep\/find\/ls with an explicit target path/);
	assert.match(workModeSource, /no slash reset/);
	assert.match(workModeSource, /Tool availability is never gate admission/);
	assert.match(obligationsSource, /readOnlyInspectionRoute/);
	assert.match(obligationsSource, /no regex[\s\S]*?exemption for arbitrary bash/i);
	assert.match(hubPromptSource, /never at routine slash resets/);
	assert.match(dispatchExecutionSource, /Prompt prose did not change state/);
	assert.match(dispatchExecutionSource, /Snapshot: risk/);
});


test("verification-only pack classifies risk without leasing fleet, and the operator still holds fleet", () => {
 const packs=resolveCapabilityPacks({workMode:"operator",userText:"Continue the existing checks",taskPacks:["verification"],comsReady:false,herdrReady:false,pendingOperations:[],contextState:"normal"});
 assert.deepEqual(packs.active,["core","fleet","verification"]);
 const baseline=["read","bash","edit","write"];
 const verificationOnly=resolveWorkModeTools({workMode:"operator",baselineTools:baseline,comsReady:false,herdrReady:false,askUserAvailable:true,capabilityPacks:["core","verification"]});
 for(const name of ["set_risk_scope","set_assertions","update_assertion","get_assertions"])assert.ok(verificationOnly.includes(name),name);
 for(const name of ["dispatch_agent","spawn_research"])assert.ok(!verificationOnly.includes(name),name);
 const tools=resolveWorkModeTools({workMode:"operator",baselineTools:baseline,comsReady:false,herdrReady:false,askUserAvailable:true,capabilityPacks:packs.active});
 for(const name of ["dispatch_agent","spawn_research","set_assertions"])assert.ok(tools.includes(name),name);
 assert.deepEqual(tools.filter(name=>baseline.includes(name)),baseline);
 assert.match(processPreEffectGate(createProcessState(),"prove")!.message,/risk/);
 const both=resolveWorkModeTools({workMode:"operator",baselineTools:baseline,comsReady:false,herdrReady:false,askUserAvailable:true,capabilityPacks:["core","fleet","verification"]});
 assert.equal(both.filter(name=>name==="set_risk_scope").length,1);
});
