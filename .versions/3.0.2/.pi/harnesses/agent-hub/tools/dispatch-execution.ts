import {groupDigest, plannedReviewGroup, proofCurrent} from '../integrated-review.ts';
import { decideDispatch, recordDispatchRecoveryEvidence, summarizeDispatchOutcome } from "./dispatch-decisions.ts";
import { decisionQuestionNotice, extractDecisionQuestions } from "../decision-questions.ts";
import { extractSystem1Questions, system1QuestionNotice } from "../system1-questions.ts";
import { beginDispatchEvidence, collectDispatchReceipts, completeDispatchEvidence, diagnoseObservation, incompleteObservation, prepareDispatchCompiler, retainDispatchAssessment } from "./dispatch-evidence.ts";
import type { DispatchExecutorDeps, PreparedDispatch, RunData, Tracking } from "./dispatch-execution-types.ts";
import { renderDispatchResult } from "./dispatch-result.ts";
import { retainedRegressionCoverage, wideRegressionRequired } from "../orchestration-activation.ts";
import { privateRequirements } from '../private-config-review.ts';
import { capturePrivateConfig, privateConfigRevision, type PrivateConfigBinding } from '../private-config-current-state.ts';
import { beginReceiptCapture, receiptDeclarationHash } from "../runtime-receipts.ts";
import { captureReviewBaseline, reviewRound } from "../review-continuity.ts";
import { reviewInput, reusableReview } from "../review-reuse.ts";
import { captureOperatorState, OperatorScopeObservationError, operatorReviewState, operatorScopeSyntax, unknownOperatorScope, type OperatorStateCandidate } from "../operator-current-state.ts";
import { earlyOperatorScopeDiagnostic, formatScopeDiagnostic, type ScopeDiagnostic } from "../scope-diagnostic.ts";
import { minimalChangeRequirement, preflightDeliverables, type AcceptanceRequirement, type DeliverableContract } from "../acceptance.ts";
import { currentRecoveryAttempt, normalizeResearchContract, withNoProgress } from "../no-progress.ts";
import { beginDurableAssignment, latestDurableDependency, readDurableAssignments, type AssignmentContract, type AssignmentOutcomeRecord } from '../durable-assignment-ledger.ts';
import { currentDurableLocalRole, durableLocalRoleForToolCall, type DurableLocalRoleCall } from '../durable-local-role-context.ts';
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

/** `worktree` names the checkout the session already works in (after resolving symlinks). */
export function sameCheckout(cwd: string, worktree: string): boolean {
	if (!worktree.trim()) return true;
	try { return realpathSync(resolvePath(cwd, worktree)) === realpathSync(cwd); } catch { return false; }
}
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { checkScopePersonaGate, isReviewPersona, parallelInstanceName } from "../run-budget.js";
import { checkDocsLane } from "../docs-lane.js";
import { checkExternalBlockerGate, extractExternalBlockers } from "../external-blocker.js";
import { checkScope, nestedRevisionScopes, revisionOf, revisionScopes, snapshotRevision, snapshotWorktree } from "../scope-gate.js";
import { findScopeOverlap } from "../scope-overlap.ts";
import { crossCheck, validateBoundAssertionIds } from "../return-contract.js";
import { shouldExtractReturn } from "../return-extract.js";
import { normalizeAgentInput, safeAgentKey, safePathWithin, taskFingerprint } from "../helpers.ts";
import { MAX_AUTO_RESEARCH_QUESTIONS, MAX_AUTO_RESEARCH_ROUNDS } from "../research/runtime.ts";
import { carryRetryAdmission } from "../goal-retry.ts";
import type { InputArtifactPreview } from "../context/assertions-artifacts.ts";
import type { DispatchAgentParams, SpawnResearchParams, ToolExecutionResult, ToolExecutor, ToolUpdate } from "./context.ts";
import { evaluateProcessObligations, requireIntegratedReview, processAllowsPersona, processPreEffectGate } from "../process-obligations.ts";
import { dispatchAccess, isInspectionAccess, isTrackedAccess, type DispatchAccess } from "../dispatch-access.ts";
import { assignmentPracticeIds, formatAssignmentBlock, isEditorRole, isResearcherRole, isReviewerRole, isRoleName, resolveAssignment, ROLE_NAMES, type ResolvedAssignment } from "../config/roles.ts";
import { PRACTICE_IDS } from "../config/practices.ts";
import {bindWorktreeReview,remoteReview,type ReviewContext} from "../worktree-review.ts";
import { withSessionRoots, sessionRootsFromEnv, workspaceRoot } from "../../lib/workspace-context.ts";

type Gate = { reason: string; message: string } | null;
export type { DispatchExecutionState, DispatchExecutorDeps, WriterEntry } from "./dispatch-execution-types.ts";

/** Native-first skill roots for practice lookup: the workspace, then the Fleet resource root. */
export function assignmentSkillRoots(cwd: string): string[] {
	const roots = [workspaceRoot(cwd)];
	try { const resource = sessionRootsFromEnv()?.resourceRoot; if (resource && !roots.includes(resource)) roots.push(resource); } catch { /* legacy session: workspace only */ }
	return roots;
}

/** Resolve the role and practices of a dispatch; a refusal never starts or charges anything. */
export function resolveDispatchAssignment(agent: string, practices: readonly string[] | undefined, cwd: string): ReturnType<typeof resolveAssignment> {
	return resolveAssignment({ agent, practices }, assignmentSkillRoots(cwd));
}

export function withAssignment(task: string, assignment: ResolvedAssignment | undefined): string {
	return assignment ? `${task}\n\n${formatAssignmentBlock(assignment)}` : task;
}

export function preflightGate(d: DispatchExecutorDeps, persona: string, practices: readonly string[] = []): Gate {
	const s = d.state;
	const blocked = checkExternalBlockerGate({ blockers: s.getExternalBlockers(), acknowledged: s.getExternalBlockerAcknowledged(), askUserAvailable: s.isAskUserAvailable(), marker: s.getExternalBlockerMarker() });
	if (blocked) return blocked;
	const blockedProcess = s.processBlock?.();
	if (blockedProcess) return blockedProcess;
	const process = s.getProcessState?.();
	return process && processAllowsPersona(process, persona) ? null : checkScopePersonaGate(process, persona, [...practices]);
}

function refusalCategoryFor(status: string, reason?: string): "not_started" | "operator_cancelled" | "unknown_tool" {
	const values = [status, reason].filter((v): v is string => typeof v === "string").map(v => v.toLowerCase());
	if (values.some(v => v.includes("operator_cancel") || v === "cancelled" || v === "canceled")) return "operator_cancelled";
	if (values.some(v => v.includes("unknown_tool"))) return "unknown_tool";
	return "not_started";
}

/** T7: authoritative state snapshot rendered into refusals. Prompt prose never changes
 *  state; setter/result/gate share one snapshot. Refusals show the actual
 *  risk/scope/catalog/revision so the operator can correct against reality. */
function refusalSnapshot(d: DispatchExecutorDeps, ctx: ExtensionContext): string {
 try {
  const process = (d.state as any)?.getProcessState?.();
  const catalog = (d as any)?.getToolCatalogVersion?.() ?? "unknown";
  let revision = "unavailable";
  try { const cwd = ctx.cwd || process.cwd(); revision = revisionOf(cwd, revisionScopes(cwd, (d.state as any)?.getProcessState?.()?.changedFiles ?? [])); } catch {}
  return `Snapshot: risk "${process?.risk ?? "unknown"}", scope "${process?.scope ?? "unknown"}", catalog "${catalog}", revision "${revision}". Prompt prose did not change state.`;
 } catch { return "Snapshot unavailable."; }
}

/** Runtime-owned preflight refusal: never launched a process, never produced effects.
 *  Callers must not infer execution from exitCode alone; started:false is authoritative. */
function refusal(d: DispatchExecutorDeps, agent: string, task: string, status: string, message: string, reason?: string, scopeDiagnostic?: ScopeDiagnostic): ToolExecutionResult {
	d.state.getTurnReport().refusals++; d.state.getSessionTotals().refusals++;
	const recoveryCategory = refusalCategoryFor(status, reason);
	return { content: [{ type: "text", text: scopeDiagnostic ? `${message}\n${formatScopeDiagnostic(scopeDiagnostic)}` : message }], details: { agent, task, status, reason: reason ?? status, recoveryCategory, elapsed: 0, exitCode: 1, fullOutput: "", started: false, notStarted: true, effects: "none", ...(scopeDiagnostic ? { scopeDiagnostic } : {}) } };
}

function rosterNames(d: DispatchExecutorDeps): string[] {
	return Array.from(d.state.getAgentStates().values()).map(s => s.def.name);
}

function isResearchDispatchName(d: DispatchExecutorDeps, agent: string): boolean {
	if (isResearcherRole(agent)) return true;
	return d.state.getResearchPersonas().some(p => normalizeAgentInput(p.name) === agent);
}

function unknownAgentMessage(agent: string, available: string[], researchHint: boolean): string {
	const roster = available.length ? available.join(", ") : "(none)";
	if (researchHint) return `"${agent}" is the research role. Call spawn_research (with practices when needed) instead of dispatch_agent. Do not invent a substitute dispatch.`;
	return `The ${agent} role is not installed. Installed roles: ${roster}. Ask the human to install it (agent-fleet setup); every installed role is always available to dispatch. Do not invent a substitute dispatch.`;
}

export function validateDispatchAgent(d: DispatchExecutorDeps, agent: string, task: string, ctx?: ExtensionContext, practices?: readonly string[]): ToolExecutionResult | null {
	// Roles and practices first (D1): a retired persona or unknown practice is refused with its mapping.
	const assignment = resolveDispatchAssignment(agent, practices, ctx?.cwd || process.cwd());
	if (!assignment.ok) return refusal(d, agent, task, assignment.reason, `${assignment.message}\nRoles: ${ROLE_NAMES.join(", ")}. Practices: ${PRACTICE_IDS.join(", ")}.`, assignment.reason);
	const roster = rosterNames(d);
	let onRoster = d.state.getAgentStates().has(agent) || roster.some(name => normalizeAgentInput(name) === agent);
	const available = [...new Set([...roster, ...(d.state.getInstalledAgentNames?.() ?? [])])];
	if (isResearchDispatchName(d, agent)) {
		return refusal(d, agent, task, "research_persona_via_dispatch", unknownAgentMessage(agent, available, true), "research_persona_via_dispatch");
	}
	if (!onRoster) {
		// Every installed role is dispatchable. The first dispatch loads it into the
		// Hub roster, so backend policy and session reuse keep working per role.
		const added = d.state.addInstalledAgent?.(agent) ?? null;
		if (added?.ok) {
			onRoster = true;
			try { ctx?.ui?.notify?.(`dispatch_agent: ${added.message}`, "info"); } catch { /* observational only */ }
		}
	}
	if (!onRoster) {
		return refusal(d, agent, task, "unknown_agent", unknownAgentMessage(agent, available, false), "unknown_agent");
	}
	return null;
}

function dispatchRequirements(d: DispatchExecutorDeps, access: DispatchAccess, task: string, inspection = false): AcceptanceRequirement[] {
	if (!inspection && !isTrackedAccess(access)) return [];
	// validateBoundAssertionIds returns undefined only for an undefined input (legacy caller marker); the ledger map is always an array,
	// so `?? []` is a type narrowing with no runtime effect — an invalid ledger still throws, an empty ledger still yields an empty set.
	const ledgerIds = validateBoundAssertionIds(d.state.getAssertions().map(assertion => assertion.id)) ?? [];
 const ids = new Set(ledgerIds.filter(id => String(task).split(/[^A-Za-z0-9_-]+/).includes(id)));
	const ledger = d.state.getAssertions().filter(assertion => assertion.id === "AF-MIN-CHANGE" || ids.size === 0 || ids.has(assertion.id)).map(assertion => ({
		id: assertion.id, tag: assertion.tag, text: assertion.text, source: assertion.source,
		reference: assertion.reference, criticalConditions: assertion.criticalConditions, testCommand: assertion.testCommand, compilerCommand: assertion.compilerCommand,
		status: assertion.status as AcceptanceRequirement["status"], evidenceTaskId: assertion.evidenceTaskId,
		evidenceRevision: assertion.evidenceRevision, evidenceRefs: assertion.evidence ? [assertion.evidence] : [],
	}));
	const minimal = minimalChangeRequirement(), inherited = ledger.find(r => r.id === minimal.id);
 if (inherited) inherited.criticalConditions = [...new Set([...(inherited.criticalConditions ?? []), ...(minimal.criticalConditions ?? []), ...(inherited.text !== minimal.text ? [minimal.text] : [])])];
 return inherited ? ledger : [...ledger, minimal];
}

function appendRuntimeAcceptanceContract(task: string, requirements: AcceptanceRequirement[]): string {
	if (!requirements.length) return task;
	const lines = requirements.map(requirement => {
		const origin = [requirement.source, requirement.reference].filter(Boolean).join(" · ");
		const critical = requirement.criticalConditions?.length ? ` Critical: ${requirement.criticalConditions.join("; ")}.` : "";
		return `- ${requirement.id} [${requirement.tag}]: ${requirement.text} (source: ${origin}).${critical}${requirement.compilerCommand ? ` Explicit compiler command: ${JSON.stringify(requirement.compilerCommand)} (execute only through approved bash).` : ""}${requirement.testCommand ? ` Explicit verification command: ${JSON.stringify(requirement.testCommand)} (execute only through approved bash).` : ""}`;
	});
	return `${task}\n\n## Runtime acceptance contract (machine-appended)\nThese requirements survive dispatch and compaction. A claim, file presence, or listed command is not proof; report evidence, while the runtime decides acceptance. Run explicit commands unchanged, one bash call per command, sequentially with no overlapping tool calls. Do not append echo, pipe, redirect, or wrap them; runtime captures exit codes, and altered command strings cannot satisfy the declaration.\n${lines.join("\n")}`;
}

function needsComsWriter(d: DispatchExecutorDeps, agent: string, params: DispatchAgentParams): boolean {
	// A read-only role reaches coms only through a peer with enforced read-only tools (D3): no writer slot.
	if (d.state.getAgentStates().get(agent)?.def.readOnly === true) return false;
	if (params.backend === "coms") return true;
	if (params.backend === "native" || params.parallel || (params.review_mode && params.review_mode !== "changes")) return false;
	return d.state.mayRouteToComs?.(agent) === true;
}

const SCOPE_GLOB = /[*?[\]{}!]/;

/**
 * Writes run one at a time unless every concurrent writer is OS-isolated to a
 * disjoint exact scope (PHILOSOPHY, 2026-11-11). Inspection has no writer slot.
 * An isolated writer with an empty scope cannot write to the repository.
 */
export function parallelWriterGate(d: DispatchExecutorDeps, agent: string, params: DispatchAgentParams, comsWriter = needsComsWriter(d, agent, params)): ToolExecutionResult | null {
	const s = d.state; const def = s.getAgentStates().get(agent)?.def;
	if (!def || (!isTrackedAccess(dispatchAccess(def, params.review_mode)) && !comsWriter)) return null;
	const parallel = params.parallel === true;
	const scope = (params.scope || []).map(String).map(entry => entry.trim()).filter(Boolean);
	if (parallel) {
		if (params.backend === "coms") return refusal(d, agent, params.task, "parallel_requires_native", "parallel: true needs the native OS write sandbox; a coms peer cannot be isolated. Use backend auto or native.");
		const glob = scope.find(entry => SCOPE_GLOB.test(entry));
		if (glob) return refusal(d, agent, params.task, "parallel_scope_invalid", `parallel: true needs exact existing files or directories as scope; globs cannot be enforced by the sandbox (${glob}).`);
		if (params.scope_mode === "create") return refusal(d, agent, params.task, "parallel_scope_invalid", "parallel: true needs existing scope paths; create new files inside an existing directory that is in scope.");
	}
	const active = s.getActiveWriters?.()
		?? Array.from({ length: s.getActiveWritableDispatches() }, () => ({ agent: "a writable dispatch", scope: [], isolated: false }));
	if (!active.length) return null;
	const names = active.map(writer => writer.agent).join(", ");
	if (!parallel) return refusal(d, agent, params.task, "writer_active", `${names} is running as a writable dispatch, so writes stay sequential; nothing started or charged. Wait for it to finish, or run writers together by dispatching each with parallel: true and disjoint exact scopes.`);
	const open = active.find(writer => !writer.isolated);
	if (open) return refusal(d, agent, params.task, "writer_active_unisolated", `${open.agent} is running without write isolation, so no other writer may start; nothing started or charged. Wait for it to finish.`);
	for (const writer of active) {
		const overlap = scope.length && writer.scope.length ? findScopeOverlap(scope, writer.scope) : null;
		if (overlap) return refusal(d, agent, params.task, "scope_overlap", `Scope overlaps ${writer.agent}'s running write scope (${overlap.left} ↔ ${overlap.right}); nothing started or charged. Give parallel writers disjoint scopes or wait.`);
	}
	return null;
}


export function prepareDispatch(d: DispatchExecutorDeps, params: DispatchAgentParams, ctx: ExtensionContext, owner?: DurableLocalRoleCall, plannedGroup?: ReturnType<typeof plannedReviewGroup>): PreparedDispatch | ToolExecutionResult {
	const s = d.state; const { task, artifacts, scope, review_reason } = params; const agent = normalizeAgentInput(params.agent);
 const reviewTarget=(ctx as ReviewContext)[remoteReview];
 const registeredTarget=s.getProcessState?.()?.acceptance.worktree;
 if(isReviewPersona(agent) && registeredTarget && registeredTarget.targetId!==reviewTarget?.targetId)
  return refusal(d,agent,task,"worktree_review_refused","This checkpoint belongs to "+registeredTarget.checkout+". Dispatch its review with that worktree.");
 if(reviewTarget && s.getProcessState?.()?.changedFiles.length && registeredTarget?.targetId!==reviewTarget.targetId)
  return refusal(d,agent,task,"worktree_review_refused","Registered task changes belong to another checkout. Open a separate checkpoint task in this Hub.");
 // The checkpoint modes bind a verdict to a revision and have strict preconditions. A request
 // that only wants commits read does not need them: a reviewer reads commits with git.
 const plainCommitReview=" To have commits read and reviewed without a checkpoint verdict, dispatch the reviewer without review_mode, review_base or review_head and name the commits in the task; it reads them with git in its read-only shell.";
 const privateMode = params.review_mode === 'private-config-current-state';
 const operatorMode = params.review_mode === 'operator-current-state';
 if(params.review_head!==undefined && (!params.review_base || !operatorMode))return refusal(d,agent,task,"operator_state_preflight_failed","review_head requires a committed current-state review (review_mode operator-current-state with review_base)."+plainCommitReview);
 if(params.review_base!==undefined && !operatorMode)return refusal(d,agent,task,"operator_state_preflight_failed","review_base requires operator-current-state mode."+plainCommitReview);
 const runChecks = params.review_mode === "run-checks";
 if (!privateMode && (params.private_config_files !== undefined || params.verifier_sources !== undefined)) return refusal(d,agent,task,'private_config_preflight_failed','Private declarations require explicit private-config-current-state mode.');
 if (privateMode) {
  try {
   const tools = String(s.getAgentStates().get(agent)?.def.tools ?? '').split(',').map(t => t.trim());
   if (!isReviewerRole(agent) || params.backend !== 'native' || params.scope_mode === 'create' || scope?.length || params.deliverables?.length || artifacts?.length || !s.getProcessState || (s.getProcessState().changedFiles.length || s.getProcessState().workOrigin || s.getProcessState().acceptance.evidenceRef || s.getProcessState().review.evidenceRef || s.getProcessState().additions?.some(a => a.status === 'active' && a.reason !== 'irreversible_execution')) || tools.some(t => ['edit','write'].includes(t)) || !tools.includes('bash')) throw Error();
   const declarations = s.getAssertions();
   if (!declarations.some(r => r.id !== 'AF-MIN-CHANGE') || declarations.some(r => !['test','code-grep'].includes(r.tag) || !r.testCommand && !r.compilerCommand)) throw Error();
   capturePrivateConfig(ctx.cwd || process.cwd(), params.private_config_files, params.verifier_sources);
  } catch { return refusal(d,agent,task,'private_config_preflight_failed','Private verification requires exact safe configuration/helper declarations, explicit automated checks and an independent native read-only reviewer; no source obligations, artifacts or Git scope.'); }
 }
 if(operatorMode){try{operatorScopeSyntax(scope);}catch{return refusal(d,agent,task,'operator_state_preflight_failed','Current-state scope must contain 1–128 unique exact files; no aliases/globs.');}}
 if(operatorMode && (!isReviewerRole(agent)||params.backend!=='native'||params.scope_mode==='create'||params.deliverables?.length||!s.getProcessState))
  return refusal(d,agent,task,'operator_state_preflight_failed','Current-state verification requires a native reviewer, existing exact files and no deliverables.');
	const rosterRefusal = validateDispatchAgent(d, agent, task, ctx, params.practices);
	if (rosterRefusal) return rosterRefusal;
	const resolvedAssignment = resolveDispatchAssignment(agent, params.practices, ctx.cwd || process.cwd());
	if (!resolvedAssignment.ok) return refusal(d, agent, task, resolvedAssignment.reason, resolvedAssignment.message, resolvedAssignment.reason);
	const assignment = resolvedAssignment;
	const def = s.getAgentStates().get(agent)?.def;
	const access = { ...dispatchAccess(def ?? { tools: "" }, params.review_mode), comsWriter: needsComsWriter(d, agent, params) };
	carryRetryAdmission(params, access);
	if (runChecks && (!isReviewerRole(agent) || !access.tools.split(",").some(tool => tool.trim() === "bash") || params.backend === "coms")) {
		return refusal(d, agent, task, "review_checks_requires_native", "run-checks requires a native reviewer configured with bash; it runs in the write-denying sandbox.");
	}
	if (!access.writable && def?.readOnly && params.deliverables?.length) {
		return refusal(d, agent, task, "read_only_deliverables", "A read-only audit returns its report through submit_result. File deliverables require a separate writer.");
	}
	const writerRefusal = parallelWriterGate(d, agent, params, access.comsWriter);
	if (writerRefusal) return writerRefusal;
	if (s.getAgentStates().get(agent)?.status === "running") return { content: [{ type: "text", text: "Agent is busy; nothing started, queued or charged. Re-invoke explicitly after it is idle." }], details: { status: "busy", reason: "busy", recoveryCategory: "busy", started: false, exitCode: 1 } };
	const processGate = s.processBlock?.() ?? (s.getProcessState ? processPreEffectGate(s.getProcessState(), "child", agent) : { reason: "process_state_unavailable", message: "Process state is unavailable; child launch fails closed." });
	const preflight = preflightGate(d, agent, assignmentPracticeIds(assignment)) ?? processGate ?? (s.getProcessState && processAllowsPersona(s.getProcessState(), agent) ? null : checkDocsLane(agent, scope || [], review_reason));
	if (preflight) return refusal(d, agent, task, preflight.reason, `${preflight.message}\n\n${refusalSnapshot(d, ctx as any)}`, preflight.reason);
	let contract: DeliverableContract;
	try { contract = preflightDeliverables(params, { cwd: ctx.cwd || process.cwd(), sessionDir: s.getSessionDir() }); }
	catch (error) { return refusal(d, agent, task, "scope_preflight_failed", String(error)); }
 const snapshotRoot = ctx.cwd || process.cwd();
 const declaredScopes = (scope || []).map(String).map(x => x.trim()).filter(Boolean);
 const registeredPaths = s.getProcessState?.().changedFiles ?? [];
 const takeSnapshot = () => snapshotWorktree(snapshotRoot, declaredScopes, {
  ignoredScopes: params.parallel === true && access.writable && !privateMode ? declaredScopes : [],
 });
 // Preserve whole-repository coverage. A nonempty basis must also cover every
 // registered sibling when an isolated grant includes ignored outputs.
 const basisFor = (snapshot: any): string[] => {
  if (snapshot?.nested) return nestedRevisionScopes(snapshotRoot, [...declaredScopes, ...registeredPaths]);
  if (snapshot?.skipped) return revisionScopes(snapshotRoot, [...declaredScopes, ...registeredPaths]);
  if (snapshot?.grants?.length) return [...new Set<string>([...snapshot.grants, ...registeredPaths])].sort();
  return revisionScopes(snapshotRoot, registeredPaths);
 };
 const revisionFor=(snapshot:any,basis:string[])=>basis.length?revisionOf(ctx.cwd||process.cwd(),basis):snapshotRevision(snapshot);
 let operatorCandidate:OperatorStateCandidate|undefined,operatorSnapshot:any;
 if(operatorMode){
  try {
   const state=s.getAgentStates().get(agent),tools=String(state?.def.tools??'').split(',').map(t=>t.trim());
   if(!state || (reviewTarget && (access.writable || !access.activeCheck)) || tools.some(t=>['edit','write'].includes(t)))throw Error('operator_state_writable_tools');
   if(!tools.includes('bash'))throw Error('operator_state_tests_unavailable');
   operatorSnapshot=takeSnapshot();
   if(params.review_head!==undefined && params.review_head!==operatorSnapshot.head)throw Error("operator_state_commit_head_changed");
   operatorCandidate=captureOperatorState({scope,reviewBase:params.review_base,cwd:ctx.cwd||process.cwd(),snapshot:operatorSnapshot,revision:revisionFor(operatorSnapshot,basisFor(operatorSnapshot))});
   operatorCandidate.worktree=(ctx as ReviewContext)[remoteReview];
   const registered = s.getProcessState!().changedFiles;
   const omitted = checkScope(registered, operatorCandidate.paths).outOfScope;
   if (omitted.length) {
    // Preserve the existing admission decision even if optional display history is unavailable.
    let prior: ReturnType<NonNullable<typeof s.getTaskDisplayScope>> | undefined;
    try { prior = s.getTaskDisplayScope?.(); } catch { /* no display provenance */ }
    const diagnostic = earlyOperatorScopeDiagnostic({ taskId: d.noProgress.taskId(), prior, registered, omitted, declared: operatorCandidate.paths });
    return refusal(d, agent, task, 'operator_state_preflight_failed', 'operator_state_incomplete_scope', undefined, diagnostic);
   }
  }catch(e){
   const code=e instanceof Error&&/^operator_state_[a-z_]+$/.test(e.message)?e.message:'operator_state_scope_unavailable';
   const diagnostic=e instanceof OperatorScopeObservationError ? e.diagnostic : code==='operator_state_scope_unavailable' ? unknownOperatorScope() : undefined;
   return refusal(d,agent,task,'operator_state_preflight_failed',code==='operator_state_dirty_commit_target'?code+': tracked files have uncommitted changes, and a committed checkpoint review binds its verdict to the committed tree. Commit or stash them first.'+plainCommitReview:code,undefined,diagnostic);
  }
 }
	// One pre-run snapshot is both the revision baseline and a writable run's delta base.
	const beforeSnapshot = operatorSnapshot ?? takeSnapshot();
	const revisionBasis = basisFor(beforeSnapshot);
	const beforeRevision = revisionFor(beforeSnapshot, revisionBasis);
	const reviewConditions = [review_reason ?? "", scope ?? [], params.review_mode ?? "changes", beforeRevision, ...(params.review_base ? [params.review_base] : []),
		s.getWriterGeneration?.(), s.getActiveWritableDispatches() > 0 || !!s.getActiveWriters?.().length];
	const modelFingerprint = taskFingerprint(agent, isReviewPersona(agent) ? `${task}\n${JSON.stringify(reviewConditions)}` : task);
	// The explicit slash request is a separate submission, not another call in the model turn.
	const fingerprint = owner?.ingress === 'inspection-restart' ? JSON.stringify([owner.requestId, modelFingerprint]) : modelFingerprint;
	// A consumed continuation permit is the explicit, human-confirmed repeat of an
	// interrupted attempt (e.g. a watchdog stop this turn), not a model re-dispatch.
	if (s.getTurnDispatchFingerprints().has(fingerprint) && !d.noProgress.continuing?.()) return refusal(d, agent, task, "duplicate_refused", `⚠ Duplicate dispatch refused: you already dispatched ${agent} with this task (or a trivial rewording of it) THIS turn. Use the earlier result — re-read its digest/returnPath — or change the task materially (new instructions, corrected inputs) before re-dispatching.`);
	let inputArtifacts: InputArtifactPreview[];
	try { inputArtifacts = d.artifacts.loadInputArtifacts(artifacts, ctx); }
	catch (err: any) { return { content: [{ type: "text", text: `⚠ Dispatch NOT sent and NOT counted — input artifact could not be resolved:\n${err?.message || err}\n\nFix the path and dispatch again.` }], details: { agent, task, status: "artifact_preflight_failed", reason: "artifact_preflight_failed", recoveryCategory: "not_started" as const, elapsed: 0, exitCode: 1, fullOutput: "", started: false, notStarted: true, effects: "none" } }; }
	const scopeGlobs = (scope || []).map(String).map(x => x.trim()).filter(Boolean);
	const requirements = privateMode ? privateRequirements(s.getAssertions() as AcceptanceRequirement[]) : dispatchRequirements(d, access, operatorMode || runChecks ? '' : task);
 const staticReviewRequirements = !requirements.length && isReviewPersona(agent) ? dispatchRequirements(d, access, "", true) : undefined;
 const processState = s.getProcessState?.();
 const wideReview = assignmentPracticeIds(assignment).includes("independent-review") && wideRegressionRequired(processState);
 const automated = (staticReviewRequirements ?? requirements).filter(r => ["test","code-grep"].includes(r.tag) && r.id !== "AF-MIN-CHANGE");
 if (wideReview) {
  const registered=processState?.changedFiles ?? [];
  if(staticReviewRequirements && registered.length && !scopeGlobs.length)return refusal(d,agent,task,"review_scope_incomplete","Wide acceptance review needs the registered task files in the structured scope before launch. For a separate plan step use a dedicated task ledger and its complete Git delta. Read the registered paths in the task state.");
  if (staticReviewRequirements && !operatorCandidate) {
   const failures = staticReviewRequirements.filter(r => r.status === "failed" && r.evidenceTaskId === d.noProgress.taskId());
   if (failures.length) {
    const cwd = ctx.cwd || process.cwd();
    const revision = revisionOf(cwd, revisionScopes(cwd, registered));
    const current = failures.filter(r => revision !== "unavailable" && r.evidenceRevision === revision);
    if (current.length) return refusal(d, agent, task, "review_blocked_by_failed_check",
     "Repair the observed failure through its normal entry point, then verify the affected criterion before static acceptance review: " + current.map(r => r.id).join(", "));
   }
  }
  const unbound = automated.filter(r => !r.source || !(r.testCommand || r.compilerCommand));
  if (!automated.length || unbound.length) return refusal(d, agent, task, "regression_contract_missing",
   "Declare sourced automated regression checks before acceptance review. Missing declarations: " + (unbound.map(r => r.id).join(", ") || "all scoped checks"));
  if (staticReviewRequirements && processState?.changedFiles.length && scopeGlobs.length &&
      !checkScope(processState.changedFiles, scopeGlobs).outOfScope.length) {
   const coverage = retainedRegressionCoverage(processState.runtimeReceipts, staticReviewRequirements, d.noProgress.taskId(),
    beforeRevision, s.getSessionDir(), scopeGlobs, s.getAcceptedUserInput?.(), inputArtifacts);
   if (!coverage.complete) return refusal(d, agent, task, "regression_evidence_missing",
    "Static review cannot supply missing runtime evidence. Verify these declared checks: " + JSON.stringify(coverage.missing));
  }
 }
	s.setTurnDispatchCount(s.getTurnDispatchCount() + 1); s.setTaskDispatchCount(s.getTaskDispatchCount() + 1);
	if (isReviewPersona(agent)) s.setTaskReviewRounds(s.getTaskReviewRounds() + 1);
	s.getSessionTotals().dispatches++;
	try { s.recordDelegation?.({ agent, kind: "specialist", task, scope: scopeGlobs }); } catch { /* the brief is a record, never a gate */ }
 const privateConfig: PrivateConfigBinding | undefined = privateMode ? {files: [...params.private_config_files!].sort(), sources: [...params.verifier_sources!].sort(), taskId: d.noProgress.taskId(), sessionDir: s.getSessionDir(), declarationHash: receiptDeclarationHash(requirements, scopeGlobs, s.getAcceptedUserInput?.(), inputArtifacts), captureId: '', generation: '', epoch: 0} : undefined;
	const acceptedTask = appendRuntimeAcceptanceContract(withAssignment(task, assignment), requirements) + (privateConfig ? '\n\n## Private configuration current-state review\nReview the declared verifier/helper sources for semantic adequacy and completeness of declared dependencies. Private bodies are NOT input artifacts: never attach, copy, quote or export them. Run each exact declared offline command through approved bash. No activation, notification runtime, sockets, grants, policy changes or journal replay. Return an explicit APPROVE/REJECT and full scoped regression evidence. This private proof cannot satisfy Git source obligations.\nVerifier/helper sources: ' + JSON.stringify(privateConfig.sources) : '') + (operatorCandidate ? '\n\n## Explicit operator-current-state verification\nInspect the exact current candidate; do not modify source or claim historical authorship. Use approved bash for the declared automated checks that lack current receipts, and report the coverage of the reviewed scope. Manual assertions remain unsupported by automation. Return an explicit APPROVE/REJECT; runtime verifies unchanged scope/revision and actual checks. This does not make your read-only task a changed-task success.' : '');
 let coverageBrief = wideReview ? "\n\nFull scoped regression requires current runtime receipts for every declared automated check. Report any gap in the sufficiency of the declared suite. Requirements: " + JSON.stringify(automated.map(r => ({id:r.id, commands:[r.testCommand,r.compilerCommand].filter(Boolean)}))) : "";
 if (wideReview && operatorCandidate && processState?.runtimeReceipts?.records.length) {
  const coverage = retainedRegressionCoverage(processState.runtimeReceipts, requirements, d.noProgress.taskId(),
   beforeRevision, s.getSessionDir(), scopeGlobs, s.getAcceptedUserInput?.(), inputArtifacts);
  const outstanding = [...new Set(coverage.missing.flatMap(r => r.commands))];
  coverageBrief += "\nThe runtime revalidated existing receipts for this candidate. For the automated checks, execute only the outstanding commands: " + JSON.stringify(outstanding) + ". Complete the independent source review and report any open findings.";
 }
 if (operatorCandidate?.commitRange) {
  const {base,head}=operatorCandidate.commitRange;
  if(operatorCandidate.worktree)coverageBrief += `\nLinked checkout: ${operatorCandidate.worktree.checkout} (target ${operatorCandidate.worktree.targetId}).`;
  coverageBrief += `\nInspect the complete committed delta from ${base} to ${head} in the declared files. Record a verdict for the integrated checkpoint.`;
 }
 const declaredTask = contract.files.length ? `${acceptedTask}${coverageBrief}\n\n## Expected deliverables (explicit contract)\nProduce these exact files and report their paths. The hub will read them back; a prose claim is not delivery.\n${contract.files.map(file => `- ${file.path}`).join("\n")}` : acceptedTask + coverageBrief;
	const agentState = s.getAgentStates().get(agent.toLowerCase());
	const resumeContract = {
  declaredChecks: Object.freeze([...new Set(requirements.flatMap(r => [r.testCommand, r.compilerCommand].filter((c): c is string => !!c)))]),
  ...(privateConfig ? {privateConfig} : {}),
  ...(reviewTarget ? {worktreeId:reviewTarget.targetId} : {}),
		taskId: d.noProgress.taskId(), instructions: declaredTask, scope: scopeGlobs,
  // No parent ledger is the supported legacy task-text contract, not a bound minimal-only contract.
  boundAssertionIds: s.getAssertions().length ? Object.freeze(validateBoundAssertionIds(requirements.map(requirement => requirement.id))) : undefined,
		deliverables: contract.files.map(file => file.path), artifacts: inputArtifacts.map(artifact => artifact.path),
		// Practices in assignment order: the first with a practice-level model selects it (D9).
		practices: Object.freeze(assignmentPracticeIds(assignment)),
		model: agentState ? (d.resolvedAgentModel?.(agentState.def, ctx, assignmentPracticeIds(assignment)) ?? agentState.def.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null)) : null,
		permissions: access.tools,
	};
 const integratedDigest = owner && isReviewerRole(agent) && (s.getProcessState?.().integratedReview || plannedGroup?.hasEditor)
	 ? plannedGroup?.digest ?? groupDigest(owner) : undefined;
 return { integratedDigest, assignment, access, privateConfig, operatorCandidate, staticReviewRequirements, beforeSnapshot, reviewInput: !privateMode && s.getProcessState ? reviewInput(ctx.cwd || process.cwd(), d.noProgress.taskId(), agent, scopeGlobs, operatorReviewState(s.getProcessState(),operatorCandidate), s.getAssertions(), inputArtifacts, s.getAcceptedUserInput?.(), assignmentPracticeIds(assignment)) : null, taskToken: d.noProgress.taskToken(), taskId: resumeContract.taskId, beforeRevision, revisionScopes: revisionBasis, requirements, contract, resumeContract, sessionDir: s.getSessionDir(), agent, task: declaredTask, inputArtifacts, scopeGlobs, fingerprint, parallel: params.parallel === true };
}

function startTracking(d: DispatchExecutorDeps, prepared: PreparedDispatch, ctx: ExtensionContext): Tracking {
	const s = d.state; const canWrite = isTrackedAccess(prepared.access) || prepared.access.comsWriter === true;
	const tracking: Tracking = { writable: canWrite, snapshot: null as any, overlapBaseline: s.getWritableOverlapCounter(), writerGeneration: s.getWriterGeneration?.(), concurrentAtStart: s.getActiveWritableDispatches() > 0 || !!s.getActiveWriters?.().length };
	if (canWrite) {
		tracking.concurrentAtStart = s.getActiveWritableDispatches() > 0;
		if (tracking.concurrentAtStart) s.setWritableOverlapCounter(s.getWritableOverlapCounter() + 1);
		s.setActiveWritableDispatches(s.getActiveWritableDispatches() + 1);
		// Registering an isolated writer is what makes its native launch sandboxed to its scope.
		tracking.release = s.beginWriter?.({ agent: prepared.agent, scope: prepared.scopeGlobs, isolated: prepared.parallel === true });
		tracking.writerGeneration = s.getWriterGeneration?.();
		if (prepared.parallel) tracking.isolatedScope = prepared.scopeGlobs;
		tracking.snapshot = prepared.beforeSnapshot ?? snapshotWorktree(ctx.cwd || process.cwd(), prepared.scopeGlobs);
	}
 try { anchorReceipts(); } catch (error) { tracking.release?.(); throw error; }
	return tracking;
 function anchorReceipts(): void {
 if (canWrite && s.getProcessState && s.setProcessState && s.persistProcessVerdict) {
  const processState = s.getProcessState();
  const started = beginReceiptCapture(processState.runtimeReceipts, { taskId: prepared.taskId, sessionDir: prepared.sessionDir, scope: prepared.scopeGlobs, declarationHash: receiptDeclarationHash(prepared.requirements, prepared.scopeGlobs, s.getAcceptedUserInput?.(), prepared.inputArtifacts) }, !tracking.concurrentAtStart);
  const next = { ...processState, runtimeReceipts: started.state };
  if (prepared.privateConfig) { delete next.privateVerification; next.privateVerificationRequired = true; }
  s.setProcessState(next);
  s.persistProcessVerdict(next, evaluateProcessObligations(next, { writable: true, currentRevision: scopes => revisionOf(ctx.cwd || process.cwd(), [...scopes])}));
  if (s.processBlock?.()) throw Error("Runtime receipt capture could not be persisted");
  tracking.receiptCapture = started.capture;
  if (prepared.privateConfig) {
   Object.assign(prepared.privateConfig, {captureId: started.capture.captureId, generation: started.capture.generation, epoch: started.capture.epoch});
   prepared.beforeRevision = privateConfigRevision(ctx.cwd || process.cwd(), prepared.beforeRevision, prepared.privateConfig);
   if (prepared.beforeRevision === 'unavailable') throw Error('Private capture unavailable');
  }
 }
 }
}

async function runWithAutoResearch(d: DispatchExecutorDeps, p: PreparedDispatch, params: DispatchAgentParams, ctx: ExtensionContext, onUpdate: ToolUpdate, signal?: AbortSignal): Promise<RunData> {
	const owner = currentDurableLocalRole();
	// Recovery verified a native Durable predecessor. Keep an original auto
	// request on that backend even if the peer roster changed since the crash.
	const backend = owner?.ingress === 'recovery' ? 'native' : params.backend ?? 'auto';
	let result = await d.dispatchAgent(p.agent, p.task, ctx, p.inputArtifacts, p.scopeGlobs, params.watchdog, backend, false, p.resumeContract, p.revisionScopes, p.access);
	let billed = result.billed ?? 0; let out = result.out ?? 0; const researchRounds: RunData["researchRounds"] = [];
	// The Durable operator can explicitly dispatch a follow-up through its
	// guarded catalog. An implicit helper here has no separate attempt owner.
	while (!owner && !p.operatorCandidate?.worktree && result.exitCode === 0 && !signal?.aborted && researchRounds.length < MAX_AUTO_RESEARCH_ROUNDS && p.taskToken === d.noProgress.taskToken() && p.sessionDir === d.state.getSessionDir()) {
		const questions = d.extractNeedsResearch(result.output).slice(0, MAX_AUTO_RESEARCH_QUESTIONS); if (!questions.length) break;
		d.state.setTaskResearchCount(d.state.getTaskResearchCount() + questions.length);
		onUpdate?.({ content: [{ type: "text", text: `${p.agent} paused for research (${questions.length} question(s)) — spawning read-only helpers...` }], details: { agent: p.agent, task: p.task, status: "researching" } });
		const findingsDir = safePathWithin(p.sessionDir, "findings"); mkdirSync(findingsDir, { recursive: true }); const key = safeAgentKey(d.state.getAgentStates().get(p.agent.toLowerCase())?.def.name ?? p.agent);
		const answered = await Promise.all(questions.map(async question => {
			const def = d.research.anonymousDef(); const state = d.research.createState(def, false, d.research.resolveModel(def, undefined, ctx), d.research.resolveThinking?.(def, undefined));
			const response = await d.research.spawn(state, question, ctx, [], signal); const file = safePathWithin(findingsDir, `${key}-${response.dispatchId ?? randomUUID()}.md`);
			writeFileSync(file, `# Research findings r${state.id}\n\n**Question:** ${question}\n\n${response.exitCode === 0 ? response.output : `(research helper failed, exit ${response.exitCode})\n\n${response.output}`}\n`, { encoding: "utf-8", flag: "wx" }); return { question, file };
		}));
		researchRounds.push({ questions, files: answered.map(a => a.file) });
		const resume = "Research findings for your NEEDS_RESEARCH questions are ready. Read each file with your read tool, then continue from where you paused:\n" + answered.map((a, i) => `${i + 1}. ${a.question}\n   → ${a.file}`).join("\n");
		if (signal?.aborted || p.taskToken !== d.noProgress.taskToken() || p.sessionDir !== d.state.getSessionDir()) break;
		result = await d.dispatchAgent(p.agent, resume, ctx, p.inputArtifacts, p.scopeGlobs, params.watchdog, backend, true, p.resumeContract, p.revisionScopes, p.access); billed += result.billed ?? 0; out += result.out ?? 0;
	}
	return { result, billed, out, researchRounds };
}

/** The runtime saw the run's process close (or never launched one): nothing of it can still write. */
export function runClosed(lifecycle: { launched?: boolean; closeSeen?: boolean; groupGone?: boolean } | undefined): boolean {
	return lifecycle?.launched === false || (lifecycle?.launched === true && lifecycle.closeSeen === true && lifecycle.groupGone !== false);
}

/**
 * Record a finished run in the assignment ledger. A request that ended meanwhile (a stop, a cancel, a
 * detach) no longer owns its row, and the run keeps its own result: turning it into an anonymous error
 * would hide a stop the runtime observed. If the runtime saw the process close, the row is closed as
 * failed, so a stopped editor does not reserve its scope for the rest of the task; otherwise the row
 * stays unsettled, with its reservation, for the reconnecting Hub.
 */
export function settleAssignment(settle: (outcome: AssignmentOutcomeRecord, options?: { closedWithoutOwner?: boolean }) => void, owner: { admit(): boolean } | undefined, outcome: AssignmentOutcomeRecord, closed = false): void {
	try { settle(outcome); }
	catch (error) {
		if (!owner || owner.admit()) throw error;
		if (!closed) return;
		try { settle({ state: 'failed', dispatchId: outcome.dispatchId, reason: 'its request ended before the result was recorded' }, { closedWithoutOwner: true }); }
		catch { /* The row then stays reserved: the safe side. */ }
	}
}

async function finishDispatch(d: DispatchExecutorDeps, p: PreparedDispatch, params: DispatchAgentParams, run: RunData, tracking: Tracking, ctx: ExtensionContext, onUpdate: ToolUpdate): Promise<ToolExecutionResult> {
	const s = d.state;
	const { result } = run;
	const cwd = ctx.cwd || process.cwd();
	const isSourceReview = !p.privateConfig && isReviewPersona(p.agent);
	const sameTaskNow = () => p.taskToken === d.noProgress.taskToken() && p.sessionDir === s.getSessionDir();
	const initial = beginDispatchEvidence(d, p, result, tracking, ctx, sameTaskNow);
	// Keep the extraction and compiler awaits here so the subsequent evidence
	// observes the task, revision and writer state at the original boundaries.
	const { returnPath, ids } = initial;
	if (returnPath && (!result.specialistResultTool || d.returnExtractionAssist?.() === true) && shouldExtractReturn(initial.parsedReturn, ids)) {
		onUpdate?.({ content: [{ type: "text", text: `${p.agent} returned no structured block — extracting it from the report...` }], details: { agent: p.agent, task: p.task, status: "extracting_return" } });
		const recovered = await d.runReturnExtraction(returnPath, ids, ctx);
		if (recovered) { initial.parsedReturn = recovered; initial.contractNotices = crossCheck(recovered, ids); initial.returnExtracted = true; }
	}
	const compiler = prepareDispatchCompiler(p, tracking, initial, cwd, isSourceReview, sameTaskNow);
	let { compilerDiagnostics } = compiler;
	const { observationToCheck } = compiler;
	if (observationToCheck) {
		try {
			compilerDiagnostics = await diagnoseObservation(d, observationToCheck, cwd, initial.key, result.dispatchId ?? randomUUID());
		} catch (error) {
			compilerDiagnostics = incompleteObservation(`compiler diagnostics failed safely: ${String(error)}`, observationToCheck.concurrentWritableOverlap);
		}
	}
	const evidence = completeDispatchEvidence(d, p, result, tracking, initial, compiler, compilerDiagnostics, cwd, isSourceReview, sameTaskNow);
	const receipts = collectDispatchReceipts(
		d, p, result, tracking, evidence, sameTaskNow, () => dispatchRequirements(d, p.access, p.operatorCandidate || p.access.reviewMode === "run-checks" ? "" : params.task), cwd,
	);
	const decision = decideDispatch(d, p, result, tracking, evidence, receipts, cwd, sameTaskNow);
	recordDispatchRecoveryEvidence(d, p, result, evidence, receipts, decision, cwd);
	const outcome = summarizeDispatchOutcome(d, p, result, evidence, decision);
	const assessmentPath = retainDispatchAssessment(d, p, result, evidence, decision, outcome);
	const { sameTask } = evidence;
	const { status } = outcome;
	if (sameTask && [0, 124, 125].includes(result.exitCode)) s.getTurnDispatchFingerprints().add(p.fingerprint);
	if (sameTask) {
		s.getTurnReport().dispatches.push({ agent: p.agent, status, elapsed: result.elapsed, billed: run.billed, out: run.out });
		s.getSessionTotals().billed += run.billed;
		s.getSessionTotals().out += run.out;
	}
	const unresolved = d.extractNeedsResearch(result.output);
	const blockers = extractExternalBlockers(result.output);
	if (sameTask && blockers.length) {
		for (const what of blockers) if (!s.getExternalBlockers().some(b => b.what === what)) s.getExternalBlockers().push({ agent: p.agent, what });
		s.markExternalBlockersPending();
	}
	return renderDispatchResult(d, p, params, run, tracking, { evidence, receipts, decision, outcome, assessmentPath, unresolved, blockers });
}

function dispatchExecutionConditions(d: DispatchExecutorDeps, params: DispatchAgentParams, ctx: ExtensionContext): Record<string, unknown> {
	const agent = normalizeAgentInput(params.agent);
	const state = d.state.getAgentStates().get(agent);
	const processState = isReviewPersona(agent) ? d.state.getProcessState?.() : undefined;
	let regressionPrerequisites: string | undefined;
	if (processState && wideRegressionRequired(processState)) {
		try {
			const scope = params.scope ?? [];
			const cwd = ctx.cwd || process.cwd();
			const requirements = privateRequirements(d.state.getAssertions() as AcceptanceRequirement[]);
			const declaration = receiptDeclarationHash(requirements, scope, d.state.getAcceptedUserInput?.());
			// Only a material change of the declarations or usable coverage can unblock
			// a no-launch refusal. A fresh dispatch ID or a paraphrase is immaterial.
			const staticReview = !params.review_mode || params.review_mode === "changes";
			const revision = revisionOf(cwd, processState.acceptance.revisionScopes ?? []);
			const coverage = staticReview ? retainedRegressionCoverage(processState.runtimeReceipts, requirements,
				d.noProgress.taskId(), revision, d.state.getSessionDir(), scope, d.state.getAcceptedUserInput?.(),
				d.artifacts.loadInputArtifacts(params.artifacts, ctx)) : undefined;
			regressionPrerequisites = createHash("sha256").update(JSON.stringify([declaration, coverage])).digest("hex");
		} catch { regressionPrerequisites = "unavailable"; }
	}
	return {
		...(regressionPrerequisites ? {regressionPrerequisites} : {}),
		model: (state ? d.resolvedAgentModel?.(state.def, ctx) : undefined) ?? state?.def.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null),
		backend: params.backend ?? "auto",
		...(params.review_mode === "operator-current-state" && process.platform === "linux" ? { operatorReviewSandbox: "isolated-cargo-memlock-v3" } : {}),
		...(params.backend !== "coms" && d.fleetInstructionActive?.() ? { fleetInstructionContext: true } : {}),
		...(params.backend !== "coms" && d.damageGuardNativeRegistrationReady?.() ? { damageGuardNativeRegistrationReady: true } : {}),
		// A peer that was missing or refused and was started (again) is a changed prerequisite: the same coms dispatch may be repeated.
		...(params.backend === "coms" && d.explicitComsPeer ? { comsPeer: d.explicitComsPeer(agent) } : {}),
        externalBlockerAcknowledged: d.state.getExternalBlockerAcknowledged(),
	};
}

function researchExecutionConditions(d: DispatchExecutorDeps, params: SpawnResearchParams, ctx: ExtensionContext): Record<string, unknown> {
	const persona = params.persona ? d.state.getResearchPersonas().find(item => item.name.toLowerCase() === params.persona!.toLowerCase()) : undefined;
	try {
		const def = persona ?? d.research.anonymousDef();
		// The same practices as the run itself, so the recorded condition is the model that starts.
		const assignment = resolveDispatchAssignment("researcher", params.practices, ctx.cwd || process.cwd());
		const practices = assignment.ok ? assignmentPracticeIds(assignment) : [];
		return { model: d.research.resolveModel(def, persona ? undefined : params.model, ctx, practices), tools: "read,grep,find,ls", externalBlockerAcknowledged: d.state.getExternalBlockerAcknowledged() };
	} catch {
		return { model: params.model ?? null, tools: "read,grep,find,ls", externalBlockerAcknowledged: d.state.getExternalBlockerAcknowledged() };
	}
}

export function structuredResearchPrompt(params: SpawnResearchParams): string {
	const contract = normalizeResearchContract(params);
	if (!contract.readScope.length && !contract.goal && !contract.expectedResult) return params.task;
	return [params.task, "", "## Structured research contract",
		contract.readScope.length ? `Read scope:\n${contract.readScope.map(path => `- ${path}`).join("\n")}` : "Read scope: not declared",
		contract.goal ? `Goal: ${contract.goal}` : "Goal: not declared",
		contract.expectedResult ? `Expected result: ${contract.expectedResult}` : "Expected result: not declared",
	].join("\n");
}

/**
 * Pure inspection by a read-only role (D12): a reviewer without an active-check
 * mode. It takes no writer slot, so a busy base reader gets its own instance
 * without `parallel: true`. Editors and active checks keep the explicit flag and
 * the writer gate; a coms peer is one live process, so it is never cloned here.
 */
export function isIndependentReader(d: DispatchExecutorDeps, params: DispatchAgentParams): boolean {
	const base = normalizeAgentInput(params.agent);
	const def = d.state.getAgentStates().get(base)?.def;
	if (!def || def.readOnly !== true || isResearcherRole(base) || params.backend === "coms") return false;
	if (params.review_mode && params.review_mode !== "changes") return false;
	return isInspectionAccess(dispatchAccess(def, params.review_mode));
}

/**
 * A role runs one dispatch at a time (one session, one executor). A second
 * `parallel: true` dispatch to a role that is already busy, or a second pure
 * inspection by a read-only role (D12), gets its own instance (editor--p2,
 * reviewer--p2, ...) with a separate session and executor. Claims are counted
 * synchronously, so concurrent tool calls cannot pick the same instance and a
 * refused duplicate cannot free another call's claim. Nothing else changes: the
 * parallel writer gate still decides whether each writer may run.
 */
export function routeParallelInstance(d: DispatchExecutorDeps, params: DispatchAgentParams, reserved: Map<string, number>): { params: DispatchAgentParams; release: () => void } {
	const base = normalizeAgentInput(params.agent);
	const busy = (name: string) => (reserved.get(name) ?? 0) > 0 || d.state.getAgentStates().get(name)?.status === "running"
		|| (d.state.getActiveWriters?.() ?? []).some(writer => writer.agent.toLowerCase() === name);
	let agent = base;
	if ((params.parallel === true || isIndependentReader(d, params)) && busy(base) && d.state.addAgentInstance) {
		for (let n = 2; n <= 16; n++) {
			const candidate = parallelInstanceName(base, n);
			if (busy(candidate)) continue;
			try { if (d.state.addAgentInstance(base, candidate)) agent = candidate; } catch { /* stay on the base; the gate explains */ }
			break;
		}
	}
	reserved.set(agent, (reserved.get(agent) ?? 0) + 1);
	let released = false;
	return { params: agent === base ? params : { ...params, agent }, release: () => {
		if (released) return;
		released = true;
		const left = (reserved.get(agent) ?? 1) - 1;
		if (left > 0) reserved.set(agent, left); else reserved.delete(agent);
	} };
}

/** The settled outcome of an instance's most recent run, bound to the task it ran in. */
interface AssignmentOutcome { taskToken: object; state: "succeeded" | "failed" | "pending"; reason: string; dispatchId?: string }

/**
 * Classify a returned dispatch for `after` consumers (D13). A refusal never ran
 * (busy, gate, duplicate, no-progress) and leaves the previous outcome in place.
 * A run succeeded only when it executed to completion with exit 0 and neither the
 * runtime (protocol error, failed checks, open user question) nor the specialist
 * (partial, blocked) reported it unfinished. Acceptance may still wait for review.
 */
export function assignmentOutcome(result: ToolExecutionResult | undefined): Omit<AssignmentOutcome, "taskToken"> | null {
	if (!result) return { state: "failed", reason: "the dispatch raised an error before returning a result" };
	const details = (result.details ?? {}) as Record<string, unknown>;
	const dispatchId = typeof details.dispatchId === "string" ? details.dispatchId : undefined;
	if (details.status === "review_reused") return { state: "succeeded", reason: "review_reused", dispatchId };
	if (details.started === false || details.notStarted === true || details.status === "busy" || details.status === "no_progress_refused") return null;
	if (details.pending === true || details.executionStatus === "pending") return { state: "pending", reason: "its result is still pending", dispatchId };
	const status = typeof details.status === "string" ? details.status : "unknown";
	const completion = typeof details.specialistCompletion === "string" ? details.specialistCompletion : undefined;
	const exitCode = typeof details.exitCode === "number" ? details.exitCode : null;
	const reason = typeof details.reason === "string" && details.reason.length <= 160 ? `; ${details.reason}` : "";
	if (exitCode !== 0) return { state: "failed", reason: `status ${status}, exit ${exitCode ?? "unknown"}${reason}`, dispatchId };
	if (["tool_protocol_error", "blocked_on_user", "verification_failed"].includes(status)) return { state: "failed", reason: `status ${status}${reason}`, dispatchId };
	if (details.executionStatus !== undefined && details.executionStatus !== "completed") return { state: "failed", reason: `execution ${String(details.executionStatus)}`, dispatchId };
	if (completion === "partial" || completion === "blocked") return { state: "failed", reason: `the specialist reported ${completion}`, dispatchId };
	return { state: "succeeded", reason: status, dispatchId };
}

const AFTER_POLL_MS = 250;

function afterRefusal(d: DispatchExecutorDeps, agent: string, params: DispatchAgentParams, status: string, reason: string, message: string, recoveryCategory: string, extra: Record<string, unknown> = {}): ToolExecutionResult {
	const refused = refusal(d, agent, params.task, status, `${message} Nothing started or charged.`, reason);
	return { ...refused, details: { ...(refused.details as Record<string, unknown>), recoveryCategory, after: params.after, ...extra } };
}

/**
 * Per-assignment availability, ownership and returns (plan task 4, D12/D13).
 * Repeated role names stay independently addressable: each instance key records
 * its own in-flight claim and the outcome of its last run in the current task, and
 * a dispatch with `after` waits until each named instance is idle before any
 * admission, accounting or no-progress bookkeeping happens.
 */
function createAssignmentTracker(d: DispatchExecutorDeps, reserved: Map<string, number>) {
	const outcomes = new Map<string, AssignmentOutcome>();
	// Each queued assignment is its own entry: a dependency names an instance, and an assignment never waits on
	// itself. Entries of one instance name wait in arrival order, so "editor after editor" queues behind the
	// earlier editor assignments instead of deadlocking with a sibling that names the same instance.
	const queued: Array<{ agent: string; after: string[] }> = [];
	const waiters = new Set<() => void>();
	const notify = () => { for (const wake of [...waiters]) wake(); };
	const runningResearch = (name: string) => !!currentDurableLocalRole() && /^r[0-9]+$/.test(name) &&
		d.research.states?.().get(Number(name.slice(1)))?.status === 'running';
	const isRunning = (name: string, self?: { agent: string; after: string[] }) => (reserved.get(name) ?? 0) > 0 || d.state.getAgentStates().get(name)?.status === "running"
		|| runningResearch(name) || queued.some(entry => entry !== self && entry.agent === name && (!self || entry.agent !== self.agent || queued.indexOf(entry) < queued.indexOf(self)));
	const waitsOn = (from: string, target: string, seen = new Set<string>()): boolean => {
		if (from === target) return true;
		if (seen.has(from)) return false;
		seen.add(from);
		return queued.some(entry => entry.agent === from && entry.after.some(next => waitsOn(next, target, seen)));
	};
	const nextChange = (signal?: AbortSignal) => new Promise<void>(resolve => {
		const done = () => { clearTimeout(timer); waiters.delete(done); signal?.removeEventListener("abort", done); resolve(); };
		// Settlement inside this executor wakes waiters at once; the poll observes runs started elsewhere.
		const timer = setTimeout(done, AFTER_POLL_MS);
		waiters.add(done);
		signal?.addEventListener("abort", done, { once: true });
	});

	/** Synchronous input validation: a bad name is refused before anything waits or starts. */
	function dependencies(agent: string, params: DispatchAgentParams): string[] | ToolExecutionResult {
		const after = params.after as unknown;
		if (!Array.isArray(after) || after.some(entry => typeof entry !== "string" || !entry.trim())) {
			return afterRefusal(d, agent, params, "invalid_input", "after_invalid", "after must be an array of agent keys, for example [\"editor\", \"editor--p2\"].", "invalid_input");
		}
		const names = [...new Set(after.map(entry => normalizeAgentInput(entry as string)))];
		const states = d.state.getAgentStates();
		const owner = currentDurableLocalRole();
		const recorded = owner ? readDurableAssignments(owner) : [];
		for (const name of names) {
			if (isResearcherRole(name)) return afterRefusal(d, agent, params, "invalid_input", "after_unknown", `after names ${name}: research runs through spawn_research handles, not dispatch_agent instances.`, "invalid_input");
			if (!states.has(name) && !isRoleName(name) && !latestDurableDependency(recorded, name)) {
				const known = [...states.keys()].filter(key => !isResearcherRole(key)).sort().join(", ") || "(none)";
				return afterRefusal(d, agent, params, "invalid_input", "after_unknown", `after names unknown instance ${name}. Known instances: ${known}.`, "invalid_input");
			}
		}
		// The new assignment is not queued yet, so naming its own instance means the earlier assignments of it.
		// A cycle is a queued entry of a named instance that already waits, directly or not, on this agent.
		const cycle = names.find(name => name === agent
			? queued.some(entry => entry.agent === name && entry.after.some(next => next !== agent && waitsOn(next, agent)))
			: waitsOn(name, agent));
		if (cycle) return afterRefusal(d, agent, params, "invalid_input", "after_cycle", `after would deadlock: ${cycle} is already queued after ${agent}.`, "invalid_input");
		return names;
	}

	/** Wait while any dependency runs, then require a successful settled run of each in this task. */
	async function waitFor(agent: string, names: string[], params: DispatchAgentParams, signal: AbortSignal | undefined, onUpdate: ToolUpdate): Promise<{ leave: () => void } | ToolExecutionResult> {
		const entry = { agent, after: names };
		queued.push(entry);
		let left = false;
		const leave = () => { if (left) return; left = true; const index = queued.indexOf(entry); if (index >= 0) queued.splice(index, 1); notify(); };
		try {
			let shown = "";
			for (;;) {
				if (signal?.aborted) { leave(); return afterRefusal(d, agent, params, "cancelled", "cancelled_while_queued", `Operation cancelled before dispatch while queued after ${names.join(", ")}.`, "operator_cancelled"); }
				const waiting = names.filter(name => isRunning(name, entry));
				if (!waiting.length) break;
				const label = waiting.join(", ");
				if (label !== shown) {
					shown = label;
					onUpdate?.({ content: [{ type: "text", text: `${agent} queued after ${label}; nothing started or charged yet.` }], details: { agent, task: params.task, status: "queued", after: names, waitingFor: waiting } });
				}
				await nextChange(signal);
			}
			const taskToken = d.noProgress.taskToken();
			const owner = currentDurableLocalRole();
			const records = owner ? readDurableAssignments(owner) : [];
			for (const name of names) {
				const row = latestDurableDependency(records, name);
				const outcome = owner ? row && { ...row, taskToken, state: row.state === "running" ? "pending" : row.state } : outcomes.get(name);
				if (!outcome || outcome.taskToken !== taskToken) { leave(); return afterRefusal(d, agent, params, "dependency_unsettled", "dependency_no_result", `No settled result for ${name} in this task; dispatch it first, or drop it from after.`, "not_started", { dependency: name }); }
				if (outcome.state === "pending") { leave(); return afterRefusal(d, agent, params, "dependency_unsettled", "dependency_pending", `Dependency ${name} has not settled: ${outcome.reason ?? "no terminal result is recorded"}${outcome.dispatchId ? ` (dispatch ${outcome.dispatchId})` : ""}. Wait for its result, or drop it from after.`, "not_started", { dependency: name }); }
				if (outcome.state === "failed") { leave(); return afterRefusal(d, agent, params, "dependency_failed", "dependency_failed", `Dependency ${name} failed: ${outcome.reason}${outcome.dispatchId ? ` (dispatch ${outcome.dispatchId})` : ""}; re-dispatch it or drop it from after.`, "not_started", { dependency: name }); }
			}
			return { leave };
		} catch (error) { leave(); throw error; }
	}

	function settle(agent: string, taskToken: object, result: ToolExecutionResult | undefined): void {
		const outcome = assignmentOutcome(result);
		if (outcome) outcomes.set(agent, { ...outcome, taskToken });
	}

	return { dependencies, waitFor, settle, notify };
}

/** Name the instance that ran when routing moved the assignment off its base role. */
function attributeInstance(result: ToolExecutionResult, requested: string, instance: string): ToolExecutionResult {
	if (requested === instance) return result;
	const [first, ...rest] = result.content;
	const note = `ℹ Ran as ${instance} (${requested} was busy). Name it in after to depend on this result.`;
	return {
		...result,
		content: first?.type === "text" ? [{ ...first, text: `${note}\n${first.text}` }, ...rest] : [{ type: "text", text: note }, ...result.content],
		details: { ...((result.details ?? {}) as Record<string, unknown>), instance, requestedAgent: requested },
	};
}

export function createDispatchExecutor(d: DispatchExecutorDeps): ToolExecutor<DispatchAgentParams> {
	const reserved = new Map<string, number>();
	const assignments = createAssignmentTracker(d, reserved);
	const guarded = createGuardedDispatchExecutor(d);
 const execute:ToolExecutor<DispatchAgentParams> = async (id, params, signal, onUpdate, ctx) => {
		const requested = normalizeAgentInput(params.agent);
		let durableOwner: DurableLocalRoleCall | undefined;
		try { durableOwner = durableLocalRoleForToolCall(id); }
		catch { return refusal(d, requested, params.task, 'not_started', 'Durable role admission changed; no dispatch started.', 'not_started'); }
		if (durableOwner && params.backend === "coms") {
			const blockers = [
				...(!isReviewerRole(requested) ? ["role must be reviewer"] : []),
				...(params.parallel ? ["parallel=true"] : []),
				...(params.after?.length ? ["after dependencies"] : []),
				...(durableOwner.ingress ? [durableOwner.ingress + " ingress"] : []),
			];
			if (blockers.length) return refusal(d, requested, params.task, "durable_bridge_unsupported",
				`durable_bridge_unsupported: ${blockers.join(", ")}. Nothing started. Managed peer review requires one reviewer from the operator, without parallel or after. Wait for prerequisites first. For an ordinary peer message use coms_list and coms_send. A message cannot satisfy review gates.`,
				"durable_bridge_unsupported");
		}
		let queue: { leave: () => void } | null = null;
		if (params.after !== undefined) {
			const names = assignments.dependencies(requested, params);
			if (!Array.isArray(names)) return names;
			if (names.length) {
				const waited = await assignments.waitFor(requested, names, params, signal, onUpdate);
				if ("content" in waited) return waited;
				queue = waited;
			}
		}
		if (durableOwner && !durableOwner.admit()) {
			queue?.leave();
			return refusal(d, requested, params.task, 'not_started', 'Durable role admission changed while queued; nothing started.', 'not_started');
		}
		// Routing claims the instance synchronously before the queue entry is released,
		// so another consumer never observes this assignment as neither queued nor running.
		const taskToken = d.noProgress.taskToken();
		const routed = routeParallelInstance(d, params, reserved);
		queue?.leave();
		let result: ToolExecutionResult | undefined;
		try { result = await guarded(id, routed.params, signal, onUpdate, ctx); return attributeInstance(result, requested, routed.params.agent); }
		finally { assignments.settle(routed.params.agent, taskToken, result); routed.release(); assignments.notify(); }
	};
 return (id,params,signal,onUpdate,ctx)=>{
  // A worktree that is the session's own checkout (".", the cwd) names no linked checkout: some
  // models fill every optional field, and the field's presence alone selects the linked-checkout review.
  if(typeof params.worktree==="string" && sameCheckout(ctx.cwd,params.worktree))params={...params,worktree:undefined};
  if(params.worktree===undefined)return execute(id,params,signal,onUpdate,ctx);
  const reject=(message:string)=>refusal(d,params.agent,params.task,"worktree_review_refused",message);
  if(!isReviewerRole(normalizeAgentInput(params.agent)) || params.backend!=="native" ||
    params.review_mode!=="operator-current-state" || !params.review_base || !params.review_head || typeof params.worktree!=="string" || !params.worktree.trim() ||
    (params.practices?.length && !params.practices.includes("independent-review")))
   return Promise.resolve(reject("A linked checkout requires native independent operator-current-state review with review_base and review_head."));
  let target:ReturnType<typeof bindWorktreeReview>;
  try{target=bindWorktreeReview(ctx.cwd,params.worktree);}
  catch(error){return Promise.resolve(reject(String(error)));}
  const child=Object.create(ctx,{cwd:{value:target.roots.executionRoot},[remoteReview]:{value:target.proof}}) as ReviewContext;
  return withSessionRoots(target.roots,()=>execute(id,{...params,worktree:target.roots.executionRoot},signal,onUpdate,child));
 };
}

/** Admit through the trusted Hub owner and invalidate any proof of the preceding group before effects. */
function reserveAssignment(d: DispatchExecutorDeps, owner: DurableLocalRoleCall, contract: AssignmentContract, closingGroup = false) {
	const participant = closingGroup || contract.parallel || (contract.after.length > 0 && !contract.practices.includes('independent-review'));
	return beginDurableAssignment(owner, contract, participant ? () => {
		const state = d.state.getProcessState?.();
		if (!state || !d.state.setProcessState || !d.state.persistProcessVerdict) throw Error('Missing process persistence for integrated review');
		const next = requireIntegratedReview(state);
		d.state.setProcessState(next);
		d.state.persistProcessVerdict(next, evaluateProcessObligations(next, {writable: true,
			currentRevision: scopes => revisionOf(owner.cwd, [...scopes])}));
		if (d.state.processBlock?.()) throw Error('Integrated review obligation could not be persisted');
	} : undefined);
}

function createGuardedDispatchExecutor(d: DispatchExecutorDeps): ToolExecutor<DispatchAgentParams> {
	return withNoProgress(d, "dispatch", async (id, params, signal, onUpdate, ctx) => {
		const capability = d.provisionalCapabilityRefusal("fleet"); if (capability) return capability;
		const agent = normalizeAgentInput(params.agent);
		const invalid = validateDispatchAgent(d, agent, params.task, ctx, params.practices); if (invalid) return invalid;
		const guardedAssignment = resolveDispatchAssignment(agent, params.practices, ctx.cwd || process.cwd());
		const guardedPractices = guardedAssignment.ok ? assignmentPracticeIds(guardedAssignment) : [];
		// Only an independent-review assignment can produce review evidence, so only it may reuse or replace it;
		// a reviewer consulted with another practice gives advice and leaves the recorded review alone.
		const independentReview = guardedPractices.includes("independent-review");
		if (d.state.getAgentStates().get(agent)?.status === "running") return { content: [{ type: "text", text: "Agent is busy; nothing started, queued or charged. Re-invoke explicitly after it is idle." }], details: { status: "busy", reason: "busy", recoveryCategory: "busy", started: false, exitCode: 1 } };
		const processGate = d.state.processBlock?.() ?? (d.state.getProcessState ? processPreEffectGate(d.state.getProcessState(), "child", agent) : { reason: "process_state_unavailable", message: "Process state is unavailable; child launch fails closed." });
		const preflight = preflightGate(d, agent, guardedPractices) ?? processGate ?? (d.state.getProcessState && processAllowsPersona(d.state.getProcessState(), agent) ? null : checkDocsLane(agent, params.scope || [], params.review_reason));
		if (preflight) return refusal(d, agent, params.task, preflight.reason, `${preflight.message}\n\n${refusalSnapshot(d, ctx)}`);
		try { preflightDeliverables(params, { cwd: ctx.cwd || process.cwd(), sessionDir: d.state.getSessionDir() }); }
		catch (error) { return refusal(d, agent, params.task, "scope_preflight_failed", String(error)); }
		if (signal?.aborted) return refusal(d, agent, params.task, "cancelled", "Operation cancelled before dispatch.");
		let durableOwner: DurableLocalRoleCall | undefined;
		try { durableOwner = durableLocalRoleForToolCall(id); }
		catch { return refusal(d, agent, params.task, 'not_started', 'Durable role admission changed; no dispatch started.', 'not_started'); }
		const durablePersona = d.state.getAgentStates().get(agent)?.def;
		if (durableOwner) {
			// Every Durable role runs natively, as on Legacy. Research uses spawn_research.
			const access = durablePersona && dispatchAccess(durablePersona, params.review_mode);
			const editor = isEditorRole(agent) && access?.writable;
			if (!editor && !isReviewerRole(agent)) {
				return refusal(d, agent, params.task, 'durable_reviewer_mode_unsupported', 'Durable dispatch supports an editor or a reviewer. Use spawn_research for research. Nothing started.', 'durable_reviewer_mode_unsupported');
			}
			if (editor && !params.scope?.length) {
				return refusal(d, agent, params.task, 'scope_required', 'A Durable editor writes only inside its scope. Give scope as project-relative files or directories; put new files inside a scoped directory. Nothing started.', 'scope_required');
			}
		}
		let plannedGroup: ReturnType<typeof plannedReviewGroup> | undefined;
		if (durableOwner && independentReview && !params.parallel && params.after?.length) {
			try { plannedGroup = plannedReviewGroup(durableOwner, params.after.map(normalizeAgentInput)); }
			catch (error) { return refusal(d, agent, params.task, 'dependency_unsettled', String(error)); }
		}
        if (independentReview && params.review_base === undefined && params.review_head === undefined && isReviewPersona(agent) && (!params.review_mode || params.review_mode === "changes") && !needsComsWriter(d, agent, params) && !params.review_reason && !params.deliverables?.length && !/(?:USER|ORCHESTRATOR)_ANSWER:/.test(params.task) && !d.state.getActiveWritableDispatches() && !d.state.getActiveWriters?.().length && d.state.getProcessState && !d.state.getProcessState().independentRuntimeRequired) {
            const state=d.state.getProcessState();
            let cached=null;
            try {
                const scope = params.scope ?? [];
                const artifacts = d.artifacts.loadInputArtifacts(params.artifacts, ctx);
                const taskId = d.noProgress.taskId(), userInput = d.state.getAcceptedUserInput?.();
                const input = reviewInput(ctx.cwd, taskId, agent, scope, state, d.state.getAssertions(), artifacts, userInput, guardedPractices);
                cached = reusableReview(state, input, ctx.cwd);
                if (plannedGroup?.hasEditor && plannedGroup.digest !== state.integratedReview?.proof?.groupDigest) cached = null;
                if (state.integratedReview && !proofCurrent(state.integratedReview.proof, state.review.revision, state.review.evidenceRef)) cached = null;
                if (cached && wideRegressionRequired(state)) {
                    const requirements = privateRequirements(d.state.getAssertions() as AcceptanceRequirement[]);
                    if (!retainedRegressionCoverage(state.runtimeReceipts, requirements, taskId, state.review.revision!,
                        d.state.getSessionDir(), scope, userInput, artifacts).complete) cached = null;
                }
            } catch { cached = null; }
            if(cached){
                const verdict=evaluateProcessObligations(state,{writable:true,currentRevision:(scopes:readonly string[])=>revisionOf(ctx.cwd,[...scopes])});
                d.state.persistProcessVerdict?.(state,verdict);
                if(d.state.processBlock?.())return refusal(d,agent,params.task,"process_state_corrupt","Review reuse could not persist current evidence.");
                return {content:[{type:"text",text:`Independent ${agent} review already covers this unchanged scope and requirements. Reused evidence: ${cached.evidenceRef}. No child launched. New review focus requires review_reason.`}],details:{status:"review_reused",reused:true,started:false,notStarted:true,exitCode:0,elapsed:0,returnPath:cached.evidenceRef,processVerdict:verdict,accepted:verdict.accepted}};
            }
        }
		const prepared = prepareDispatch(d, params, ctx, durableOwner, plannedGroup); if (!("agent" in prepared)) return prepared;
        if(independentReview && params.review_mode !== 'private-config-current-state' && isReviewPersona(agent) && d.state.getProcessState){
            const state=d.state.getProcessState();
            if(state.review.evidenceRef){
                const next={...state,review:{...state.review,evidenceRef:null,revision:null},reviews:(state.reviews??[]).filter(r=>r.agent!==agent)};
                d.state.setProcessState?.(next);d.state.persistProcessVerdict?.(next,evaluateProcessObligations(next,{writable:true,currentRevision:scopes=>revisionOf(ctx.cwd || process.cwd(),[...scopes])}));
                if(d.state.processBlock?.())return refusal(d,agent,params.task,"process_state_corrupt","Fresh review invalidation could not be persisted.");
            }
        }
        if (independentReview && prepared.access.reviewMode === "run-checks" && d.state.getProcessState) {
            const state = d.state.getProcessState();
            const next = { ...state, independentRuntimeRequired: true as const, review: { ...state.review, required: true, evidenceRef: null, revision: null } };
            d.state.setProcessState?.(next);
            d.state.persistProcessVerdict?.(next, evaluateProcessObligations(next, { writable: true, currentRevision: scopes => revisionOf(ctx.cwd || process.cwd(), [...scopes])}));
            if (d.state.processBlock?.()) return refusal(d, agent, params.task, "process_state_corrupt", "Independent runtime review requirement could not be persisted.");
        }
        if (!prepared.privateConfig && isReviewPersona(agent) && d.state.getProcessState) {
            const state=d.state.getProcessState();
            prepared.reviewBaseline=captureReviewBaseline(ctx.cwd,prepared.reviewInput??null,state);
            // The registered requirements a blocking finding may enforce (review-ledger.ts).
            const registered=[...d.state.getAssertions().map(a=>a.id),...prepared.requirements.map(r=>r.id),...(prepared.staticReviewRequirements??[]).map(r=>r.id)];
            const round=reviewRound(state,prepared.reviewInput??null,prepared.reviewBaseline,ctx.cwd,registered,!!params.review_reason);
            prepared.reviewRound=round;
            prepared.task+=round.text;
            if(round.mode==="follow-up")prepared.task+="\nRecorded verification evidence (check its revision and applicability; not automatic proof of a fix): "+JSON.stringify(state.acceptance);
            prepared.resumeContract.instructions=prepared.task;
        } else if (prepared.privateConfig && isReviewPersona(agent) && d.state.getProcessState) {
            // A private-configuration review closes on a findings list too: a first round, with no reuse.
            const registered=[...d.state.getAssertions().map(a=>a.id),...prepared.requirements.map(r=>r.id),...(prepared.staticReviewRequirements??[]).map(r=>r.id)];
            const round=reviewRound(d.state.getProcessState(),null,null,ctx.cwd,registered);
            prepared.reviewRound=round;
            prepared.task+=round.text;
            prepared.resumeContract.instructions=prepared.task;
        }
        let tracking: Tracking;
        try { tracking = startTracking(d, prepared, ctx); }
        catch { d.state.setActiveWritableDispatches(Math.max(0, d.state.getActiveWritableDispatches() - 1)); return refusal(d, agent, params.task, "receipt_capture_failed", "Runtime receipt capture could not be durably anchored; no child launched."); }
		// Esc aborts the tool call; without this the child kept running and the hub stayed "streaming" until it finished on its own.
		const stopOnAbort = () => { try { d.cancelRunningDispatch?.(prepared.agent); } catch { /* the run still settles through its own path */ } };
		signal?.addEventListener("abort", stopOnAbort, { once: true });
		let settle: ReturnType<typeof beginDurableAssignment> | undefined;
		try {
			if (durableOwner && params.backend !== "coms") {
				try {
					settle = reserveAssignment(d, durableOwner, {
						agent, role: isEditorRole(agent) ? 'editor' : 'reviewer', task: params.task,
						scope: prepared.scopeGlobs, deliverables: prepared.contract.files.map(file => file.path), after: [...new Set((params.after ?? []).map(normalizeAgentInput))],
						parallel: params.parallel === true, practices: guardedPractices, baseRevision: prepared.beforeRevision,
						head: (prepared.beforeSnapshot as {head?: string} | undefined)?.head || null,
					}, plannedGroup?.hasEditor);
				} catch (error) { return refusal(d, agent, params.task, 'assignment_not_admitted', String(error)); }
			}
			onUpdate?.({ content: [{ type: "text", text: `Dispatching to ${prepared.agent}...` }], details: { agent, task: prepared.task, status: "dispatching" } });
			// Admitted, reserved and tracked: only the agent's own run is left. The Durable Hub
			// answers the operator's call here and delivers this function's result later.
			try { durableOwner?.launched?.({ agent: prepared.agent, task: prepared.task, tracked: tracking.writable, isolatedScope: tracking.isolatedScope }); } catch { /* the hand-off is the window's concern */ }
			const run = await runWithAutoResearch(d, prepared, params, ctx, onUpdate, signal);
			const result = await finishDispatch(d, prepared, params, run, tracking, ctx, onUpdate);
			if (settle) {
				const details = result.details as {backendUsed?: string; taskIdentity?: {current?: boolean; revision?: {after?: string}};
					changeResult?: {attribution?: string; paths?: string[]}};
				let outcome = assignmentOutcome(result) ?? {state: 'refused' as const, reason: 'dispatch did not start'};
				const submitted = run.result.specialistResultTool === true ? run.result.specialistResult : undefined;
				if (outcome.state === 'succeeded' && (details.backendUsed !== 'native' || !run.result.dispatchId || details.taskIdentity?.current !== true || submitted?.status !== 'completed')) {
					outcome = {state: 'failed', reason: 'missing current, runtime-bound specialist return'};
				}
				const basis = prepared.beforeSnapshot as {head?: string; nested?: boolean} | undefined;
				const observed = details.changeResult;
				const changedWritePaths = submitted && basis?.head && !basis.nested && observed?.attribution === 'certain'
					? submitted.changed_files.filter(path => observed.paths?.includes(path)) : undefined;
				settleAssignment(settle, durableOwner, {...outcome, dispatchId: run.result.dispatchId, resultRevision: details.taskIdentity?.revision?.after,
					...(submitted ? {changedFiles: submitted.changed_files, evidence: submitted.evidence, changedWritePaths} : {})}, runClosed(run.result.lifecycle));
				settle = undefined;
			}
			return result;
		}
		catch (err: any) {
			// A lost attachment leaves the assignment pending for the reconnecting Hub.
			if (settle && durableOwner?.admit()) settle({state: 'failed', reason: 'dispatch execution or result recording failed'});
			return { content: [{ type: "text", text: `Error dispatching to ${prepared.agent}: ${err?.message || err}` }], details: { agent, task: prepared.task, status: "error", elapsed: 0, exitCode: 1, fullOutput: "" } };
		}
		finally { signal?.removeEventListener("abort", stopOnAbort); tracking.release?.(); if (tracking.writable) d.state.setActiveWritableDispatches(Math.max(0, d.state.getActiveWritableDispatches() - 1)); }
	}, (params, ctx) => dispatchExecutionConditions(d, params, ctx));
}

export function createResearchExecutor(d: DispatchExecutorDeps): ToolExecutor<SpawnResearchParams> {
	return withNoProgress(d, "research", researchExecution(d), (params, ctx) => researchExecutionConditions(d, params, ctx));
}

/** Recovery analysis is read-only and each run is an explicit operator request bounded by the
 * coordinator. It must not inherit the research no-progress fence: a crashed analysis would
 * otherwise permanently refuse every later re-analysis of the same interrupted task. */
export function createRecoveryResearchExecutor(d: DispatchExecutorDeps): ToolExecutor<SpawnResearchParams> {
	const execute = researchExecution(d);
	return async (id, params, signal, onUpdate, ctx) => {
		try { normalizeResearchContract(params); }
		catch (error) { return { content: [{ type: "text", text: String(error) }], details: { status: "invalid_input", reason: "invalid_read_scope", recoveryCategory: "invalid_input", started: false, exitCode: 1 } }; }
		return execute(id, params, signal, onUpdate, ctx);
	};
}

function researchExecution(d: DispatchExecutorDeps): ToolExecutor<SpawnResearchParams> {
	return async (id, params, signal, onUpdate, ctx) => {
		let durableOwner: DurableLocalRoleCall | undefined;
		try { durableOwner = durableLocalRoleForToolCall(id); }
		catch { return refusal(d, '', params.task, 'not_started', 'Durable role admission changed; no research started.'); }
		const recoveryAttempt = durableOwner ? currentRecoveryAttempt() : undefined;
		if (durableOwner && (!recoveryAttempt || recoveryAttempt.taskId !== durableOwner.taskId || recoveryAttempt.toolCallId !== id)) {
			return refusal(d, '', params.task, 'not_started', 'Durable role has no current recovery attempt; no research started.');
		}
		const capability = d.provisionalCapabilityRefusal("fleet"); if (capability) return capability; const s = d.state;
		const researchAssignment = resolveDispatchAssignment("researcher", params.practices, ctx.cwd || process.cwd());
		if (!researchAssignment.ok) return refusal(d, "researcher", params.task, researchAssignment.reason, researchAssignment.message, researchAssignment.reason);
		if (params.persona && !isResearcherRole(normalizeAgentInput(params.persona))) {
			const named = resolveDispatchAssignment(normalizeAgentInput(params.persona), params.practices, ctx.cwd || process.cwd());
			const message = !named.ok && named.reason === "retired_persona" ? named.message : `spawn_research runs the researcher role; persona "${params.persona}" is not it. Omit persona, or use "researcher".`;
			return refusal(d, "researcher", params.task, !named.ok ? named.reason : "unknown_role", message, !named.ok ? named.reason : "unknown_role");
		}
		const researchPractices = assignmentPracticeIds(researchAssignment);
		const preflight = preflightGate(d, "researcher", researchPractices); if (preflight) return refusal(d, "", params.task, preflight.reason, `${preflight.message}\n\n${refusalSnapshot(d, ctx)}`, preflight.reason);
		if (signal?.aborted) return refusal(d, "", params.task, "cancelled", "Operation cancelled before research.");
		let def: any; let persona = false;
		if (params.persona) { def = s.getResearchPersonas().find(x => x.name.toLowerCase() === params.persona!.toLowerCase()); if (!def) return { content: [{ type: "text", text: `No research persona "${params.persona}". Available: ${s.getResearchPersonas().map(x => x.name).join(", ") || "(none defined)"}. Omit \`persona\` for an ad-hoc helper. (Nothing started or counted.)` }], details: { status: "not_started", reason: "unknown_agent", recoveryCategory: "not_started" as const, started: false, notStarted: true, effects: "none", exitCode: 1 } }; persona = true; } else def = d.research.anonymousDef();
		const explicitModel = persona ? undefined : params.model;
		const model = d.research.resolveModel(def, explicitModel, ctx, researchPractices); const thinking = d.research.resolveThinking?.(def, explicitModel, researchPractices); let artifacts: InputArtifactPreview[];
		try { artifacts = d.artifacts.loadInputArtifacts(params.artifacts, ctx); } catch (err: any) { return { content: [{ type: "text", text: `⚠ Research NOT spawned and NOT counted — input artifact could not be resolved:\n${err?.message || err}\n\nFix the path and try again.` }], details: { status: "artifact_preflight_failed", reason: "artifact_preflight_failed", recoveryCategory: "not_started" as const, started: false, notStarted: true, effects: "none", exitCode: 1 } }; }
		const taskToken=d.noProgress.taskToken(),sessionDir=s.getSessionDir();
  const admit=()=>taskToken===d.noProgress.taskToken()&&sessionDir===s.getSessionDir()&&!signal?.aborted&&!d.provisionalCapabilityRefusal('fleet')&&!preflightGate(d,"researcher",researchPractices);
  const state = d.research.createState(def, persona, model, thinking);
		let settle: ReturnType<typeof beginDurableAssignment> | undefined;
		if (durableOwner) {
			try {
				const {readScope: scope, goal, expectedResult} = normalizeResearchContract(params);
				const snapshot = snapshotWorktree(ctx.cwd, scope);
				settle = reserveAssignment(d, durableOwner, {agent: `r${state.id}`, role: 'researcher', task: params.task,
					scope, goal, expectedResult, after: [], parallel: params.parallel === true, practices: researchPractices,
					baseRevision: snapshotRevision(snapshot), head: snapshot.head || null});
			} catch (error) {
				d.research.finalize(state, {status: 'error', historyStatus: 'error', lastWork: String(error)});
				return refusal(d, 'researcher', params.task, 'assignment_not_admitted', String(error));
			}
		}
		s.setTurnResearchCount(s.getTurnResearchCount() + 1); s.setTaskResearchCount(s.getTaskResearchCount() + 1); s.getTurnReport().research++; s.getSessionTotals().research++;
  try { s.recordDelegation?.({ agent: persona ? def.name : "research", kind: "research", task: params.task, scope: params.read_scope ?? [], researchId: state.id }); } catch { /* the brief is a record, never a gate */ }
  onUpdate?.({ content: [{ type: "text", text: `Spawning research helper r${state.id}...` }], details: { handle: `r${state.id}`, persona: persona ? def.name : null, status: "spawning" } });
		try { const result = await d.research.spawn(state, withAssignment(structuredResearchPrompt(params), researchAssignment), ctx, artifacts, signal, {readScope:normalizeResearchContract(params).readScope,admit,durableOwner,recoveryAttempt});
			if (settle) {
				const completed = result.exitCode === 0 && !result.termination && result.dispatchId === state.dispatchId &&
					result.lifecycle?.launched === true && result.lifecycle.closeSeen;
				settleAssignment(settle, durableOwner, {state: completed ? 'succeeded' : 'failed', dispatchId: result.dispatchId,
					resultRevision: revisionOf(ctx.cwd, revisionScopes(ctx.cwd, normalizeResearchContract(params).readScope))}, runClosed(result.lifecycle));
				settle = undefined;
			}
			const status = result.termination ? result.termination.reason : result.exitCode === 0 ? "done" : "error"; const output = result.output.length > 8000 ? `${result.output.slice(0, 8000)}\n\n... [truncated]` : result.output; const decisionQuestions = extractDecisionQuestions(result.output); const decisionNotice = decisionQuestionNotice(`research r${state.id}`, decisionQuestions); const system1Questions = extractSystem1Questions(result.output); const system1Notice = system1QuestionNotice(`research r${state.id}`, system1Questions, d.isAskSystem1Active?.() === true); return { content: [{ type: "text", text: `[research r${state.id} · ${persona ? d.displayName(def.name) : "ad-hoc"} · read-only] ${status} in ${Math.round(result.elapsed / 1000)}s\n\n${output}${decisionNotice ? `\n\n${decisionNotice}` : ""}${system1Notice ? `\n\n${system1Notice}` : ""}${result.evidencePath ? `\n\nFull execution evidence: ${result.evidencePath}` : ""}` }], details: { handle: `r${state.id}`, persona: persona ? def.name : null, model, status, decisionQuestions, system1Questions, elapsed: result.elapsed, exitCode: result.exitCode, fullOutput: result.output, dispatchId: result.dispatchId, evidencePath: result.evidencePath, transcriptPath: result.transcriptPath, termination: result.termination, lifecycle: (result as any).lifecycle ?? null, researchContract: normalizeResearchContract(params), artifacts: artifacts.map(a => ({ path: a.path, displayPath: a.displayPath, preview: a.preview, resolvedFromKind: a.resolvedFromKind ?? null })) } }; }
		catch (err: any) {
			if (settle && durableOwner?.admit()) settle({state:'failed', reason:'research execution failed'});
			return { content: [{ type: "text", text: `Error spawning research helper: ${err?.message || err}` }], details: { handle: `r${state.id}`, model, status: "error", elapsed: 0, exitCode: 1, fullOutput: "" } }; }
	};
}
