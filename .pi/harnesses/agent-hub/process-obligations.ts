import { proofCurrent, type IntegratedProof } from './integrated-review.ts';
import {checkedWorktreeReview,worktreeReviewRevision,type WorktreeReview} from "./worktree-review.ts";
import { basePersonaName, isReviewPersona } from "./run-budget.js";
import { privateProcessProofCurrent, type PrivateProcessProof, type PrivateProofUse } from './private-config-review.ts';
import { normalizeRuntimeReceipts, type RuntimeReceiptState } from "./runtime-receipts.ts";
import { normalizeReviewEvidence, type ReviewEvidence } from "./review-reuse.ts";
import { isChangeAuthor } from "./review-closure.ts";
import { consumeActionGrant, type ActionContract, type ActionGrant } from "./task-triage-authorization.ts";

export const PROCESS_OBLIGATIONS_SCHEMA = "agent-fleet.process-obligations/v1" as const;
export type TaskRisk = "unknown" | "low" | "high";
export type TaskScope = "unknown" | "read-only" | "small" | "wide";
export type ObligationStatus = "satisfied" | "unverified" | "open" | "unsupported" | "waived";
export type ProcessStage = "classify-risk" | "plan" | "execute" | "acceptance" | "review" | "confirm-action" | "complete";

export interface ProcessStageState { worktree?: WorktreeReview; required: boolean; evidenceRef: string | null; revision: string | null; revisionScopes?: string[]; }
/** The current revision: one value, or the revision over a stage's own basis
 * (revisionScopes; [] is the root repository, whole). */
export type CurrentRevision = string | ((scopes: readonly string[]) => string);
/**
 * Whether a stage's evidence still holds. A stage recorded over nested repositories
 * is recomputed over those same repositories and must still cover every registered
 * task file; a root-repository stage ([]) is compared exactly as before.
 */
export function stageRevisionCurrent(stage: ProcessStageState, current: CurrentRevision | undefined, changedFiles: readonly string[]): boolean {
 return revisionStatus(stage, current, changedFiles) === "satisfied";
}

function revisionStatus(stage: ProcessStageState, current: CurrentRevision | undefined, changedFiles: readonly string[]): ObligationStatus {
 const scopes = stage.revisionScopes ?? [];
 if (scopes.length && !changedFiles.every(path => scopes.some(scope => path === scope || path.startsWith(`${scope}/`)))) return "open";
 if (!current || !stage.revision || stage.revision === "unavailable") return "unverified";
 const observed = typeof current === "function" ? current(scopes) : current;
 if (!observed || observed === "unavailable") return "unverified";
 if(stage.worktree){
  if(observed!==stage.revision && observed!==stage.worktree.parentRevision)return "open";
  return worktreeReviewRevision(stage.worktree)===stage.revision ? "satisfied" : "open";
 }
 return observed === stage.revision ? "satisfied" : "open";
}
export interface ProcessAddition { id: string; source: "system1"; taskId: string; evaluationId: string; inputRevision: string; policyVersion: string; questionVersion: string; provider: string; model: string; reason: "security_change" | "wide_change" | "irreversible_execution"; status: "active" | "waived"; waiverReason: string | null; }
export interface ProcessObligationState {
 schema: typeof PROCESS_OBLIGATIONS_SCHEMA; risk: TaskRisk; scope: TaskScope;
 acceptance: ProcessStageState; review: ProcessStageState; plan: ProcessStageState;
 reassessments: number; lastReason: string | null; appliedRuleIds: string[]; changedFiles: string[];
 workOrigin?: "operator-current-state";
 integratedReview?: {proof?: IntegratedProof};
 privateVerification?: PrivateProcessProof;
 privateVerificationRequired?: true;
 independentRuntimeRequired?: true;
 additions?: ProcessAddition[];
 runtimeReceipts?: RuntimeReceiptState;
 reviews?: ReviewEvidence[];
 reviewHistory?: ReviewEvidence[];
 /** Registered task file → who changed it (review-closure.ts identities), for review independence. Absent in older states. */
 changeAuthors?: Record<string, string[]>;
}
export interface ProcessClassificationInput { risk?: string; scope?: string; reason?: string; newTask?: boolean; }
export interface ProcessVerdict {
 accepted: boolean; path: "read-only" | "changed-task" | "operator-current-state" | "private-config-current-state"; risk: TaskRisk; scope: TaskScope; budgetTier: string;
 obligations: Record<"risk" | "acceptance" | "review" | "plan", { status: ObligationStatus; evidenceRef?: string }> & { confirmation?: { status: ObligationStatus } };
 additions: Pick<ProcessAddition, "id" | "taskId" | "evaluationId" | "inputRevision" | "reason" | "status">[];
 appliedRuleIds: string[]; currentStage: ProcessStage; admissibleNextAction: string; auditScope: string[]; explanation: string;
}
const RISKS = new Set<TaskRisk>(["unknown", "low", "high"]), SCOPES = new Set<TaskScope>(["unknown", "read-only", "small", "wide"]);
const scopeRank: Record<TaskScope, number> = { unknown: 0, "read-only": 0, small: 1, wide: 2 };
const cleanReason = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 512) : null;
const strings = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter(v => typeof v === "string" && v.trim()).map(v => v.trim()))].sort() : [];
export function createProcessState(): ProcessObligationState { return { schema: PROCESS_OBLIGATIONS_SCHEMA, risk: "unknown", scope: "unknown", acceptance: { required: true, evidenceRef: null, revision: null }, review: { required: false, evidenceRef: null, revision: null }, plan: { required: false, evidenceRef: null, revision: null }, reassessments: 0, lastReason: null, appliedRuleIds: ["risk-unknown-fail-closed"], changedFiles: [] }; }
export function requireIntegratedReview(state: ProcessObligationState): ProcessObligationState {
 return {...state, integratedReview:{}, review:{required:true,revision:null,evidenceRef:null}};
}
function integratedCurrent(state: ProcessObligationState, revision: CurrentRevision | undefined) {
 return !state.integratedReview || stageRevisionCurrent(state.review, revision, state.changedFiles)
  && proofCurrent(state.integratedReview.proof, state.review.revision, state.review.evidenceRef);
}
export function normalizeProcessState(value: unknown): ProcessObligationState {
 const row = value && typeof value === "object" ? value as any : {}, state = createProcessState();
 if (row.integratedReview !== undefined) {
  if (!row.integratedReview || Array.isArray(row.integratedReview) || typeof row.integratedReview !== "object") throw Error("Invalid integrated review");
  state.integratedReview = structuredClone(row.integratedReview);
 }
 state.runtimeReceipts = normalizeRuntimeReceipts(row.runtimeReceipts);
 if (row.independentRuntimeRequired !== undefined && row.independentRuntimeRequired !== true) throw Error("Invalid independent runtime review requirement");
 if (row.independentRuntimeRequired) {
  state.independentRuntimeRequired = true;
 }
 if (row.privateVerificationRequired !== undefined && row.privateVerificationRequired !== true) throw Error('Invalid private verification requirement; dependent effects are blocked.');
 if (row.privateVerificationRequired === true) state.privateVerificationRequired = true;
 if (row.privateVerification !== undefined) {
  const p = row.privateVerification;
  if (!p || p.origin !== 'private-config-current-state' || typeof p.evidenceRef !== 'string' || !/^[a-f0-9]{64}$/.test(p.evidenceHash) || !/^[a-f0-9]{64}$/.test(p.revision) || !p.binding || !Array.isArray(p.receipts) || p.receipts.length > 64 || Buffer.byteLength(JSON.stringify(p)) > 64 * 1024) throw Error('Invalid private verification state; dependent effects are blocked.');
  state.privateVerification = structuredClone(p);
 }
 if(row.workOrigin!==undefined){if(row.workOrigin!=="operator-current-state")throw new Error("Invalid work origin; dependent effects are blocked.");state.workOrigin=row.workOrigin;}
 if (RISKS.has(row.risk)) state.risk = row.risk; if (SCOPES.has(row.scope)) state.scope = row.scope;
 for (const key of ["acceptance", "review", "plan"] as const) { const stage = row[key] && typeof row[key] === "object" ? row[key] : {}; state[key] = { ...(stage.worktree!==undefined?{worktree:checkedWorktreeReview(stage.worktree)}:{}), required: key !== "plan" && (key === "acceptance" || stage.required === true || key === "review" && (!!state.integratedReview || state.independentRuntimeRequired || state.risk === "high" || state.scope === "wide")), evidenceRef: typeof stage.evidenceRef === "string" && stage.evidenceRef ? stage.evidenceRef : null, revision: typeof stage.revision === "string" && stage.revision ? stage.revision : null, ...(Array.isArray(stage.revisionScopes) && stage.revisionScopes.length && stage.revisionScopes.every((scope: unknown) => typeof scope === "string" && scope) ? { revisionScopes: [...stage.revisionScopes].sort() } : {}) }; }
 // Review/acceptance remain independent of S1. Planning is optional under the current policy; retain old evidence and source additions.
 if (Array.isArray(row.additions) && (row.additions.length > 300 || Buffer.byteLength(JSON.stringify(row.additions)) > 64 * 1024)) throw new Error("Process additions exceed the persistence limit; dependent effects are blocked.");
 if(Array.isArray(row.reviews))state.reviews=normalizeReviewEvidence(row.reviews);
 if(Array.isArray(row.reviewHistory))state.reviewHistory=normalizeReviewEvidence(row.reviewHistory);
 // Authorship decides who may approve a change; corrupt authorship fails closed like a corrupt work origin.
 if(row.changeAuthors!==undefined){const authors=normalizeChangeAuthors(row.changeAuthors);if(!authors)throw new Error("Invalid change authorship; dependent effects are blocked.");if(Object.keys(authors).length)state.changeAuthors=authors;}
 state.additions = Array.isArray(row.additions) ? row.additions.map((a: any) => {
  if (!a || a.source !== "system1" || typeof a.id !== "string" || !a.id || !["taskId", "evaluationId", "inputRevision", "policyVersion", "questionVersion", "provider", "model"].every(k => typeof a[k] === "string" && a[k]) || !["security_change", "wide_change", "irreversible_execution"].includes(a.reason) || !["active", "waived"].includes(a.status) || a.status === "waived" && (typeof a.waiverReason !== "string" || !a.waiverReason)) throw new Error("Invalid process addition; dependent effects are blocked.");
  return { id: a.id, source: "system1" as const, taskId: a.taskId, evaluationId: a.evaluationId, inputRevision: a.inputRevision, policyVersion: a.policyVersion, questionVersion: a.questionVersion, provider: a.provider, model: a.model, reason: a.reason, status: a.status, waiverReason: a.status === "waived" ? a.waiverReason : null };
 }) : [];
 state.reassessments = Number.isSafeInteger(row.reassessments) && row.reassessments >= 0 ? row.reassessments : 0; state.lastReason = cleanReason(row.lastReason);
 state.appliedRuleIds = strings(row.appliedRuleIds).map(id => id === "scope-wide-plan-review" ? "scope-wide-independent-review" : id); state.changedFiles = strings(row.changedFiles); return state;
}
function normalizeChangeAuthors(value: unknown): Record<string, string[]> | null {
 if (!value || typeof value !== "object" || Array.isArray(value)) return null;
 const entries: Array<[string, string[]]> = [];
 for (const [path, ids] of Object.entries(value)) {
  if (!path.trim() || path !== path.trim() || !Array.isArray(ids) || !ids.length || !ids.every(isChangeAuthor)) return null;
  entries.push([path, [...new Set(ids as string[])].sort()]);
 }
 return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
}
/** Records who changed these registered task files. Earlier authors stay: every author of a file is ineligible to approve it. */
export function recordChangeAuthors(state: ProcessObligationState, paths: readonly string[], author: string): ProcessObligationState {
 if (!isChangeAuthor(author)) throw new Error(`Invalid change author ${JSON.stringify(author)}.`);
 const changed = strings(paths); if (!changed.length) return state;
 const authors = new Map(Object.entries(state.changeAuthors ?? {}));
 for (const path of changed) authors.set(path, [...new Set([...(authors.get(path) ?? []), author])].sort());
 return { ...state, changeAuthors: Object.fromEntries([...authors].sort(([a], [b]) => a.localeCompare(b))) };
}
function rules(risk: TaskRisk, scope: TaskScope): string[] { return [...new Set([risk === "unknown" ? "risk-unknown-fail-closed" : risk === "high" ? "risk-high-independent-review" : "risk-low-minimal-acceptance", scope === "wide" ? "scope-wide-independent-review" : scope === "read-only" ? "scope-read-only-lightweight" : "scope-changed-task", "budget-tier-spend-only"])]; }
export function applyProcessClassification(current: ProcessObligationState, input: ProcessClassificationInput): { ok: true; state: ProcessObligationState; message: string } | { ok: false; state: ProcessObligationState; message: string } {
 const reason = cleanReason(input.reason); if (input.newTask && !reason) return { ok: false, state: normalizeProcessState(current), message: "A genuine new task requires a non-empty reason." };
 const base = input.newTask ? createProcessState() : normalizeProcessState(current), risk = input.risk === undefined ? base.risk : String(input.risk).trim().toLowerCase() as TaskRisk, scope = input.scope === undefined ? base.scope : String(input.scope).trim().toLowerCase() as TaskScope;
 if (!RISKS.has(risk)) return { ok: false, state: base, message: `risk must be one of unknown | low | high (got "${input.risk}").` }; if (!SCOPES.has(scope)) return { ok: false, state: base, message: `scope must be one of read-only | small | wide (got "${input.scope}").` };
 const riskWasExplicit = input.risk !== undefined, riskChanged = risk !== base.risk, scopeExpanded = scopeRank[scope] > scopeRank[base.scope];
 if ((riskChanged || scopeExpanded) && !reason) return { ok: false, state: base, message: `${riskChanged ? "Risk change" : "Scope expansion"} requires a non-empty reason.` }; if (scopeExpanded && base.scope !== "unknown" && !riskWasExplicit) return { ok: false, state: base, message: "Scope expansion requires explicit risk reassessment in the same set_task_tier call." };
 const next = normalizeProcessState(base); next.risk = risk; next.scope = scope; next.lastReason = reason ?? next.lastReason; next.appliedRuleIds = rules(risk, scope);
 if (riskWasExplicit && (riskChanged || scopeExpanded || !!reason) || scopeExpanded) next.reassessments++;
 if (risk === "high" || scope === "wide") next.review.required = true;
 if (scopeExpanded) { next.acceptance = { required: true, evidenceRef: null, revision: null }; if (effectiveProcessStage(next, "review")) next.review = { ...next.review, evidenceRef: null, revision: null }; }
 return { ok: true, state: next, message: `Process classified: risk ${next.risk}, scope ${next.scope}.` };
}
export function effectiveProcessStage(state: ProcessObligationState, stage: "plan" | "review" | "confirmation"): boolean { if (stage === "plan") return false; const s = normalizeProcessState(state); return (stage !== "confirmation" && s[stage].required) || !!s.additions?.some(a => a.status === "active" && (stage === "confirmation" ? a.reason === "irreversible_execution" : a.reason === "wide_change" || a.reason === "security_change")); }
export function noteProcessStage(state: ProcessObligationState, stage: "acceptance" | "plan" | "review", evidence: { worktree?:WorktreeReview; evidenceRef: string; revision: string; revisionScopes?: readonly string[]; changedFiles?: string[]; workOrigin?: "operator-current-state" }): ProcessObligationState { const next = normalizeProcessState(state); if ((stage === "plan" || stage === "acceptance" || effectiveProcessStage(next, stage)) && evidence.evidenceRef && evidence.revision) { const { revisionScopes: _previous, worktree: _previousTarget, ...rest } = next[stage]; next[stage] = { ...rest, ...(evidence.worktree?{worktree:checkedWorktreeReview(evidence.worktree)}:{}), evidenceRef: evidence.evidenceRef, revision: evidence.revision, ...(evidence.revisionScopes?.length ? { revisionScopes: [...new Set(evidence.revisionScopes)].sort() } : {}) }; } if (stage === "acceptance" && evidence.changedFiles) { delete next.privateVerification; delete next.privateVerificationRequired; next.changedFiles = strings(evidence.changedFiles); if(evidence.workOrigin)next.workOrigin=evidence.workOrigin;else delete next.workOrigin; } return next; }
export function processOpenObligations(state: ProcessObligationState, revision?: CurrentRevision, privateUse?: PrivateProofUse): string[] { const s = normalizeProcessState(state); const privateRequired = s.privateVerificationRequired || !!s.privateVerification; if (privateProcessProofCurrent(s, privateUse)) return [integratedCurrent(s, revision) ? '' : 'review',s.risk === 'unknown' ? 'risk' : '', effectiveProcessStage(s, 'confirmation') ? 'action_confirmation' : ''].filter(Boolean); return [s.risk === "unknown" ? "risk" : "", privateRequired || s.acceptance.required && (!s.acceptance.evidenceRef || !stageRevisionCurrent(s.acceptance, revision, s.changedFiles)) ? "acceptance" : "", privateRequired || !integratedCurrent(s, revision) || effectiveProcessStage(s, "review") && (!s.review.evidenceRef || !stageRevisionCurrent(s.review, revision, s.changedFiles)) ? "review" : "", effectiveProcessStage(s, "confirmation") ? "action_confirmation" : ""].filter(Boolean); }
// Recovery guidance is derived from effective obligations, not roster size or model advice.
export function missingProcessRoleRecoveryHints(state: ProcessObligationState, roster: ReadonlySet<string>, currentRevision?: CurrentRevision): string {
 const open = processOpenObligations(state, currentRevision);
 const missingReview = open.includes("review") && ![...roster].some(name => isReviewPersona(name));
 return [
  missingReview ? "Review requires the reviewer role: ask the human to install its definition (agent-fleet setup); the Hub dispatches it once installed." : "",
 ].filter(Boolean).join(" ");
}

export const taskTransitionRecoveryHint = "Pending task transition: before dependent effects, call set_task_tier with the current tier and explicit risk/scope to bind this input to the same task; for a genuinely different task use new_task: true with a reason and obtain human supersession authorization if prior obligations are open. For ledger status alone, use get_assertions without binding. Do not waive while pending; bind first, then use only active addition IDs for the bound task.";
/** System-prompt form of the transition hint. Pi fixes the system prompt for the whole agent run, so this
 * text is still visible after set_task_tier has bound the input: it must describe a start-of-turn snapshot
 * that expires on the first set_task_tier result, never a live BLOCKED state (that caused re-bind loops). */
export const taskTransitionPromptNotice = "Start-of-turn notice (a snapshot, not live state): this user input opened a task transition. For a status inquiry, call get_assertions without binding. Before dependent effects, call set_task_tier exactly once - the current tier with explicit risk/scope binds the input to the same task; use new_task: true with a reason only for a genuinely different task. As soon as a set_task_tier result in this turn reports a tier or \"Classification unchanged\", the transition is bound and this notice no longer applies: do not call set_task_tier again, continue the work.";
export const TASK_TRANSITION_ENTRY_TYPE = "agent-hub-task-transition";
export const TRANSITION_DIVERSION_STOP = 2;

/** Resume keeps an unbound transition fenced. A missing entry is the legacy clear state; a corrupt entry fails closed. */
export function latestPendingTaskTransition(entries: readonly unknown[]): boolean | "corrupt" {
 for (let i = entries.length - 1; i >= 0; i--) {
  const entry = entries[i] as { type?: unknown; customType?: unknown; data?: { pending?: unknown } } | null;
  if (!entry || entry.type !== "custom" || entry.customType !== TASK_TRANSITION_ENTRY_TYPE) continue;
  return typeof entry.data?.pending === "boolean" ? entry.data.pending : "corrupt";
 }
 return false;
}

/** First non-recovery tool while a transition is pending gets the hint. The next one stops the turn. */
export function transitionDiversionDecision(count: number, hint: string): { nextCount: number; terminate?: true; reason: string } {
 const nextCount = count + 1;
 if (nextCount >= TRANSITION_DIVERSION_STOP) return { nextCount, terminate: true, reason: `Turn stopped after ${nextCount} tool calls while a task transition was pending. ${hint} Do not call another tool in this turn.` };
 return { nextCount, reason: `${hint} This was diversion ${nextCount} of ${TRANSITION_DIVERSION_STOP}. The next refused tool stops the turn.` };
}

/** One assistant step may emit several tools at once. That step is a single refusal, not a stop:
 *  aborting it prevents the model from calling set_task_tier. A later step that still does not bind stops. */
export function transitionToolDecision(hintDelivered: boolean, count: number, hint: string): { nextCount: number; terminate?: true; reason: string } {
 if (!hintDelivered) return { nextCount: 1, reason: `${hint} This tool was refused, not executed. A later step attempting a fenced tool stops the turn.` };
 return transitionDiversionDecision(Math.max(count, 1), hint);
}

export function activeAdditionRecoveryHints(state: ProcessObligationState, taskId: string, inputRevision: string | undefined): string {
 const descriptions = {
  security_change: "Security-sensitive change: independent review before acceptance (not before authoring).",
  wide_change: "Wide change: independent review before acceptance. Use the existing plan and focused research. Follow Decision routing for unresolved decisions. Planner and plan review are optional.",
  irreversible_execution: "Potentially irreversible execution: exact action-bound, one-use human confirmation before each effect; unsupported child/peer binding refuses the effect.",
 } as const;
 const active = normalizeProcessState(state).additions!.filter(a => a.status === "active" && a.taskId === taskId);
 if (!active.length) return "";
 return `Active System 1 additions (not baseline): ${active.map(a => `${a.id} — ${descriptions[a.reason]} ${inputRevision && a.inputRevision === inputRevision ? `To contest this exact addition, ask the human to run /af-task-triage-waive ${a.id} <reason>.` : "Waiver unavailable for this input revision; do not reuse a stale authorization."}`).join(" ")} A waiver needs human authorization and cannot remove baseline or other additions.`;
}

/** T5/D2: trusted read-only inspection route for refused shell effects.
 *  There is no regex/model-label/operator-mode exemption for arbitrary bash: unknown
 *  shell/backend stays a potential effect. The usable route is the effective catalog's
 *  deterministic inspection tools with an explicit target path — never the shell string. */
export function readOnlyInspectionRoute(): string {
 return "Usable read-only route: read/grep/find/ls with an explicit target path (or the filesystem tool when the deterministic-tools opt-in is enabled). Do not execute the shell string; no slash reset is needed for inspection.";
}
export function processActionGate(state: ProcessObligationState, contract?: ActionContract, grant?: ActionGrant): { reason: string; message: string } | null {
 const pending = normalizeProcessState(state).additions!.filter(a => a.status === "active" && a.reason === "irreversible_execution");
 if (!pending.length) return null;
 if (!contract?.actionId || !contract.taskId || !contract.inputRevision || !contract.operation || !contract.target || pending.some(a => a.taskId !== contract.taskId || a.inputRevision !== contract.inputRevision) || !consumeActionGrant(grant, contract)) return { reason: "action_confirmation_unsupported", message: "A task-triage irreversible-action signal requires exact task/revision/action-bound human confirmation; unsupported binding refuses this effect." };
 return null;
}
export function processPreEffectGate(state: ProcessObligationState, effect: "write" | "child" | "prove", persona = "", revision?: CurrentRevision, privateUse?: PrivateProofUse): { reason: string; message: string } | null {
 let s: ProcessObligationState;
 try { s = normalizeProcessState(state); } catch { return { reason: "process_state_corrupt", message: "Saved process additions are invalid or oversized; dependent effects are blocked until human recovery of the session state." }; }
 // Only the Hub's direct bash/edit/write effects receive exact-action grants.
 // Only currently needed stage producers may pass the child gate. The native
 // launch restricts their tools to inspection; the Hub persists their output;
 // coms cannot supply this boundary. All other child/peer
 // effects refuse an active confirmation addition as unsupported. Even read-only
 // bash is treated as an effect: no shell-content heuristic grants an exemption.
 const stageProducer = effect === "child" && isReviewPersona(persona) && effectiveProcessStage(s, "review") && !s.review.evidenceRef;

 if ((effect === "write" || effect === "child") && !stageProducer) { const confirmation = processActionGate(s); if (confirmation) return confirmation; }
 if (effect === "prove") { const open = processOpenObligations(s, revision, privateUse).filter(x => x !== "acceptance" && x !== "action_confirmation"); if (open.length) return { reason: "process_obligations_open", message: `Assertion cannot become proven while process obligations are open: ${open.join(", ")}.${open.includes("review") ? ` ${reviewRoute(s)}` : ""}` }; }
 return null;
}

/**
 * The nested repositories a task uses (plan phase 7.2): the bases of its recorded
 * stages. A basis is recorded only when the workspace root is not a repository, and
 * only an observable one (a 64-hex revision) is certain to name repositories, since a
 * gap keeps an unobserved path in the basis.
 */
export function nestedRepositoriesInUse(state: Pick<ProcessObligationState, "acceptance" | "review" | "plan">): string[] {
 const stages = [state.acceptance, state.review, state.plan].filter(stage => stage?.revisionScopes?.length && /^[a-f0-9]{64}$/.test(stage.revision ?? ""));
 return [...new Set(stages.flatMap(stage => stage.revisionScopes!))].sort();
}

/** The admissible way to close an open review, so the operator never has to guess one. */
export function reviewRoute(state: Pick<ProcessObligationState, "changedFiles" | "independentRuntimeRequired">): string {
 if (state.independentRuntimeRequired) return "Run an independent native reviewer with review_mode: run-checks, the complete changed-file scope, and the exact declared runtime checks.";
 const raw = "A reply to a raw coms_send is a message, not a review record.";
 if (state.changedFiles.length) return `Close it with an independent dispatch_agent review that covers the task's changed files (${state.changedFiles.slice(0, 5).join(", ")}${state.changedFiles.length > 5 ? ", …" : ""}), run by a reviewer that authored none of them. ${raw}`;
 return `No task change is registered, so no review can close it yet. For edits you made yourself, dispatch_agent reviewer (practices: ["independent-review"]) with backend: native, review_mode: operator-current-state and scope: the exact edited files (it runs the automated assertion checks in the write-denying sandbox); or delegate the edit to an editor and then review that change. If such a review already ran, its result names the refused qualifier in operatorStateVerification.reason with the permitted next step; passing automated checks alone do not register the change. ${raw}`;
}
export function evaluateProcessObligations(state: ProcessObligationState, input: { writable: boolean; budgetTier: string; t2Accepted?: boolean; currentRevision?: CurrentRevision; privateUse?: PrivateProofUse }): ProcessVerdict {
 const s = normalizeProcessState(state); const additions = s.additions!.map(({ id, taskId, evaluationId, inputRevision, reason, status }) => ({ id, taskId, evaluationId, inputRevision, reason, status })); if (!input.writable) return { accepted: false, path: "read-only", risk: s.risk, scope: s.scope, budgetTier: input.budgetTier, obligations: { risk: { status: "unsupported" }, acceptance: { status: "unsupported" }, review: { status: "unsupported" }, plan: { status: "unsupported" } }, additions, appliedRuleIds: rules(s.risk, "read-only"), currentStage: "acceptance", admissibleNextAction: "continue read-only research; changed-task acceptance is unavailable", auditScope: [], explanation: `Read-only source-traceable path; T2 acceptance is unsupported and fails closed. Budget tier ${input.budgetTier} controls per-run resources only.` };
 const status = (stage: ProcessStageState, required = stage.required, revisionBound = true): ObligationStatus => {
  if (!required) return "satisfied";
  if (!stage.evidenceRef) return "open";
  return revisionBound ? revisionStatus(stage, input.currentRevision, s.changedFiles) : "satisfied";
 };
 const obligations: ProcessVerdict["obligations"] = { risk: { status: s.risk === "unknown" ? "open" : "satisfied" }, acceptance: { status: input.t2Accepted ? "satisfied" : status(s.acceptance), ...(s.acceptance.evidenceRef ? { evidenceRef: s.acceptance.evidenceRef } : {}) }, review: { status: status(s.review, effectiveProcessStage(s, "review")), ...(s.review.evidenceRef ? { evidenceRef: s.review.evidenceRef } : {}) }, plan: { status: status(s.plan, effectiveProcessStage(s, "plan"), false), ...(s.plan.evidenceRef ? { evidenceRef: s.plan.evidenceRef } : {}) } };
 const privateCurrent = privateProcessProofCurrent(s, input.privateUse);
 if ((s.privateVerificationRequired || s.privateVerification) && !privateCurrent) for (const stage of ['acceptance', 'review'] as const) obligations[stage] = { status: 'open' };
 if (privateCurrent) for (const stage of ['acceptance', 'review'] as const) obligations[stage] = { status: 'satisfied', evidenceRef: s.privateVerification!.evidenceRef };
 const waivedOnly = (stage: "plan" | "review" | "confirmation") => stage !== "plan" && !effectiveProcessStage(s, stage) && !(stage === "review" && s.review.required) && s.additions!.some(a => a.status === "waived" && (stage === "confirmation" ? a.reason === "irreversible_execution" : a.reason === "wide_change" || a.reason === "security_change"));
 for (const stage of ["plan", "review"] as const) if (waivedOnly(stage)) obligations[stage] = { status: "waived" };
 if (effectiveProcessStage(s, "confirmation") || waivedOnly("confirmation")) obligations.confirmation = { status: effectiveProcessStage(s, "confirmation") ? "open" : "waived" };
 if (!integratedCurrent(s, input.currentRevision)) obligations.review = {status:"open"};
 // Confirmation is checked for each exact effect before execution, not a task-level acceptance stage.
 const open = Object.entries(obligations).filter(([name, x]) => name !== "confirmation" && (x.status !== "satisfied" && x.status !== "waived")).map(([x]) => x), accepted = open.length === 0; const currentStage: ProcessStage = open.includes("risk") ? "classify-risk" : open.includes("acceptance") ? "acceptance" : open.includes("review") ? "review" : "complete";
 const next = currentStage === "classify-risk" ? "set_task_tier with explicit risk and reason" : currentStage === "acceptance" ? "execute and verify the changed task" : currentStage === "review" ? "dispatch an independent reviewer over the current changed scope" : "report completion";
 return { accepted, path: privateCurrent ? 'private-config-current-state' : s.workOrigin ?? "changed-task", risk: s.risk, scope: s.scope, budgetTier: input.budgetTier, obligations, additions, appliedRuleIds: s.appliedRuleIds.length ? s.appliedRuleIds : rules(s.risk,s.scope), currentStage, admissibleNextAction: next, auditScope: s.changedFiles, explanation: `Risk ${s.risk} and scope ${s.scope} determine correctness obligations; budget tier ${input.budgetTier} controls per-run resources only.${open.length ? ` Open: ${open.join(", ")}.` : " All task-level obligations satisfied; source waivers remain waived, not satisfied."}${Object.values(obligations).some(value => value.status === "unverified") ? " Recorded evidence is unverified for the current revision." : ""}${obligations.confirmation?.status === "open" ? " Each future effect still requires exact one-use human confirmation." : ""}` };
}
export function processAllowsPersona(state: ProcessObligationState, persona: string): boolean { const s=normalizeProcessState(state); return effectiveProcessStage(s, "review") && isReviewPersona(persona); }
export function processAuditRecord(state: ProcessObligationState, verdict: ProcessVerdict) { return { schema: PROCESS_OBLIGATIONS_SCHEMA, risk: verdict.risk, scope: verdict.scope, budgetTier: verdict.budgetTier, obligations: Object.fromEntries(Object.entries(verdict.obligations).map(([k,v])=>[k,{status:v.status}])), additions: verdict.additions, appliedRuleIds: verdict.appliedRuleIds, currentStage: verdict.currentStage, admissibleNextAction: verdict.admissibleNextAction, auditScope: verdict.auditScope, explanation: verdict.explanation, state: normalizeProcessState(state) }; }
export function latestProcessState(entries: readonly unknown[]): ProcessObligationState { for(let i=entries.length-1;i>=0;i--){const row=entries[i] as any,type=row?.customType??row?.type;if(type!=="agent-hub-process-state")continue;const data=row?.data;if(data?.schema===PROCESS_OBLIGATIONS_SCHEMA)return normalizeProcessState(data.state??data);}return createProcessState(); }

/** The explicitly declared tier of the task being resumed, or null when it must be assumed again.
 * Session start clears the tier; without this a resumed feature/project task silently ran at the default
 * `small` tier (10-minute child deadline, no delegation). `small` is the default the journal also records
 * for an undeclared tier, so it is indistinguishable and stays assumed. A task reset newer than the last
 * process entry means that entry describes the previous task: nothing is restored. */
export function latestDeclaredBudgetTier(entries: readonly unknown[]): "trivial" | "feature" | "project" | null {
 for (let i = entries.length - 1; i >= 0; i--) {
  const row = entries[i] as any, type = row?.customType ?? row?.type;
  if (type === "agent-hub-task-reset") return null;
  if (type !== "agent-hub-process-state" || row?.data?.schema !== PROCESS_OBLIGATIONS_SCHEMA) continue;
  const tier = row.data.budgetTier;
  return tier === "trivial" || tier === "feature" || tier === "project" ? tier : null;
 }
 return null;
}

/** A saved addition must never authorize a different or ambiguous recovered task. */
export function processTaskIdentityConflicts(state: ProcessObligationState, taskId: string): boolean {
 const ids = new Set(state.additions?.map(addition => addition.taskId));
 return !!state.privateVerification && state.privateVerification.binding.taskId !== taskId || ids.size > 1 || ids.size === 1 && !ids.has(taskId);
}
