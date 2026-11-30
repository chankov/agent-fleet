import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import { redactSecrets } from "../lib/fleet-transcript-store.ts";
import { RECOVERY_CATEGORIES, type RecoveryCategory } from "./recovery-contract.ts";
import { readWatchdogEvents, buildProactiveReport, readProactiveReport, readTaskTriageReport, buildTaskTriageReport, type ProactiveReportInput } from "./system1-report.ts";
import { projectTaskTriage, type TaskTriageProjectionInput, type TaskTriageSessionView } from "../lib/fleet-read-model.ts";
import { projectWatchdogReadback, type TaskTriageActivity } from "./system1-activity.ts";
export type TaskTriageAuditInput = Omit<TaskTriageProjectionInput, "process"> & { activity?: ReturnType<TaskTriageActivity["live"]> };
import { createNoProgressGuard, projectRecoveryRows } from './no-progress.ts';
import { latestProcessState } from "./process-obligations.ts";
import { createHash } from "node:crypto";
import { taskTriageActionAuditRecord, type TaskTriageActionAuditRecord } from "./task-triage-authorization.ts";
import { projectExecutionTrace, type ExecutionTraceSnapshot } from "./execution-trace.ts";
import { TOOL_CATALOG_ENTRY_TYPE } from "./tool-catalog-state.ts";
import { GOAL_ENTRY, parseGoalRecord } from "./goal-runtime.ts";
import { GOAL_TRANSITION_ENTRY, parseGoalTransition } from "./goal-transition.ts";
import type { GoalRecord } from "./goal.ts";

const RESULT_SCHEMA = "agent-fleet.runtime-result/v1";
const PROTOCOL_SCHEMA = "agent-fleet.tool-protocol-diagnostic/v1";
const AUDIT_STATUSES = new Set(["accepted", "not_accepted", "authorized", "authorized_once", "budget_authorized", "retry_authorized_once", "passed", "failed", "missing", "stale", "unsupported", "busy", "invalid_input", "resource_exhausted", "operator_cancelled", "verification_failed", "tool_protocol_error", "unknown_tool", "indeterminate", "completed_unverified", "unavailable", "cleared", "open", "abandoned", "settled"]);
type Availability = "available" | "unavailable";
type AuditKind = "refusal" | "verification" | "tool_protocol" | "budget_permission" | "retry_permission" | "human_intervention" | "process_obligation" | "watchdog" | "recovery" | "goal" | "review_finding";

export interface SessionAuditEvent {
	kind: AuditKind;
	rootSessionId: string | null;
	childDispatchId: string | null;
	childSessionId: string | null;
	snapshotId: string | null;
	repeatCount: number;
	category?: RecoveryCategory;
    operationId?: string | null;
    attemptId?: string | null;
    technicalBlock?: 'open' | 'cleared';
    openRequirements?: string[];
	status: string;
	taskId?: string | null;
	requestId?: string | null;
	operation?: string | null;
	evidence: Availability;
	risk?: "unknown" | "low" | "high";
	scope?: "unknown" | "read-only" | "small" | "wide";
	budgetTier?: string | null;
	obligations?: Record<string, "satisfied" | "open" | "unverified" | "unsupported" | "waived">;
	processAdditions?: TaskTriageSessionView["process"]["additions"];
	appliedRuleIds?: string[];
	currentStage?: string;
	admissibleNextAction?: string;
	auditScope?: string[];
	explanation?: string;
	watchdog?: { evaluation: string; llm: string; llmStatus: string; providerStatus: string; reason: string; source: string; applied: string; outcome: string };
	/** A Hub goal transition; the condition text is not part of the audit. */
	/** updatedAt tells two transitions of one goal apart, so dedup keeps each pause. */
	goal?: { goalId: string; source: GoalRecord["source"]["kind"]; pauseReason?: string; continuations: number; updatedAt: number };
}

export interface SessionAuditSummary {
	schema: "agent-fleet.session-audit/v1";
	readOnly: true;
	identity: {
		rootSessionId: string | null;
		children: Array<{ dispatchId: string; sessionId: string | null }>;
		snapshots: Array<{ snapshotId: string }>;
	};
	events: SessionAuditEvent[];
	executionTrace: ReturnType<typeof projectExecutionTrace>;
	/** Under Pi 1.1 each active-tool change re-declares the changed schemas in the transcript. */
	toolCatalog: ReturnType<typeof projectToolCatalogChanges>;
	proactive: ReturnType<typeof buildProactiveReport> | ReturnType<typeof readProactiveReport>;
	taskTriage: TaskTriageSessionView & { metrics: ReturnType<typeof readTaskTriageReport>; actions: ReturnType<typeof projectTaskTriageActions> };
	unavailable: string[];
}

const text = (value: unknown, max = 256): string | null => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const runtimeId = (value: unknown): string | null => { const normalized = text(value); return normalized && redactSecrets(normalized) === normalized && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(normalized) ? normalized : null; };
const status = (value: unknown): string => { const normalized = text(value, 64); return normalized && AUDIT_STATUSES.has(normalized) ? normalized : "unavailable"; };
const operation = (value: unknown): string | null => { const normalized = text(value, 16); return normalized && ["dispatch", "research", "retry"].includes(normalized) ? normalized : null; };
/** Only transitions: continuation accounting on an active goal is not an event. */
function goalTransition(prior: GoalRecord | undefined, goal: GoalRecord): string | null {
	if (!prior) return goal.status === "active" ? "goal_activated" : `goal_${goal.status}`;
	if (prior.status === goal.status && prior.pause?.reason === goal.pause?.reason) return null;
	if (goal.status === "active") return prior.status === "paused" ? "goal_resumed" : null;
	return `goal_${goal.status}`;
}
const GOAL_EXPLANATION: Record<string, string> = {
	goal_activated: "Human-confirmed goal; recorded state decides when it is met.",
	goal_resumed: "Resumed by the human.",
	goal_achieved: "Every confirmed row proven for the current revision and the process accepted.",
	goal_cleared: "Cleared by the human.",
	goal_superseded: "The task changed.",
	goal_replaced: "Replaced by a newer human-confirmed goal.",
	goal_continued: "Hub-started continuation turns so far.",
};
const object = (value: unknown): Record<string, any> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null;
function readJson(path: string): Record<string, any> | null { try { return object(JSON.parse(readFileSync(path, "utf8"))); } catch { return null; } }
function recovery(value: unknown): RecoveryCategory | undefined { return RECOVERY_CATEGORIES.includes(value as RecoveryCategory) ? value as RecoveryCategory : undefined; }
function entryData(entry: unknown): { type: string | null; id: string | null; data: Record<string, any> | null; details: Record<string, any> | null } {
	const row = object(entry), message = object(row?.message);
	return {
		type: text(row?.customType) ?? text(row?.type),
		id: runtimeId(row?.id) ?? runtimeId(message?.id) ?? runtimeId(message?.toolCallId),
		data: object(row?.data),
		details: object(message?.details) ?? object(row?.details),
	};
}
function runtimeResult(details: Record<string, any> | null): Record<string, any> | null {
	const value = object(details?.runtimeResult) ?? (details?.schema === RESULT_SCHEMA ? details : null);
	return value?.schema === RESULT_SCHEMA ? value : null;
}

/** Diagnostic joins only: durable consumption is not proof of execution or semantic acceptance. */
export function projectTaskTriageActions(entries: readonly unknown[], binding?: Pick<TaskTriageProjectionInput, "taskId" | "inputRevision">) {
 type ActionRow = { metadata: TaskTriageActionAuditRecord; requested: boolean; denied: boolean; grant: boolean; consumed: boolean;
  consumptionFailed: boolean; execution: "not_recorded" | "tool_result_ok" | "tool_result_error"; ambiguous: boolean; seen: Set<string> };
 const rows = new Map<string, ActionRow>();
 let invalidRecords = 0, overflow = false;
 const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
 const uuid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
 for (const entry of entries) {
  const record = entryData(entry);
  const observation = record.type === "agent-hub-task-triage-action-observation";
  const grant = record.type === "agent-hub-task-triage-action-grant", consumed = record.type === "agent-hub-task-triage-action-consumed";
  if (observation || grant || consumed) {
   const data = record.data;
   let metadata: TaskTriageActionAuditRecord | null = null;
   if (observation && data?.schema === "task-triage-action-audit/v1" && uuid(data.taskId) && hash(data.inputRevision)
    && hash(data.actionFingerprint) && hash(data.callFingerprint) && ["bash", "edit", "write"].includes(data.operation)
    && ["requested", "not_granted", "consumption_failed"].includes(data.status)
    && Object.keys(data).length === 7) metadata = { schema: data.schema, taskId: data.taskId, inputRevision: data.inputRevision,
     actionFingerprint: data.actionFingerprint, callFingerprint: data.callFingerprint, operation: data.operation, status: data.status };
   else if (!observation && data) metadata = taskTriageActionAuditRecord(data as any, "requested");
   if (!metadata) { invalidRecords++; continue; }
   const key = JSON.stringify([metadata.taskId, metadata.inputRevision, metadata.callFingerprint]);
   let row = rows.get(key);
   if (!row) {
    if (rows.size >= 300) { overflow = true; continue; }
    row = { metadata, requested: false, denied: false, grant: false, consumed: false, consumptionFailed: false, execution: "not_recorded", ambiguous: false, seen: new Set() };
    rows.set(key, row);
   }
   const type = grant ? "grant" : consumed ? "consumed" : metadata.status;
   if (row.seen.has(type) || row.metadata.actionFingerprint !== metadata.actionFingerprint || row.metadata.operation !== metadata.operation) row.ambiguous = true;
   row.seen.add(type);
   if (grant) { if (row.denied || row.consumed) row.ambiguous = true; row.grant = true; }
   else if (consumed) { if (!row.grant || row.denied || row.consumptionFailed) row.ambiguous = true; row.consumed = true; }
   else if (metadata.status === "requested") row.requested = true;
   else if (metadata.status === "not_granted") { if (row.grant || row.consumed) row.ambiguous = true; row.denied = true; }
   else { if (row.consumed || !row.grant) row.ambiguous = true; row.consumptionFailed = true; }
   continue;
  }
  const message = object(object(entry)?.message);
  if (message?.role !== "toolResult" || typeof message.toolCallId !== "string" || !message.toolCallId || message.toolCallId.length > 512) continue;
  const call = createHash("sha256").update(message.toolCallId).digest("hex");
  const matching = [...rows.values()].filter(row => row.metadata.callFingerprint === call && row.metadata.operation === message.toolName && row.consumed);
  if (matching.length > 1) { matching.forEach(row => { row.ambiguous = true; }); continue; }
  const row = matching[0]; if (!row) continue;
  if (row.execution !== "not_recorded") row.ambiguous = true;
  if (typeof message.isError === "boolean") row.execution = message.isError ? "tool_result_error" : "tool_result_ok";
 }
 const records = [...rows.values()].map(row => ({ taskId: row.metadata.taskId, inputRevision: row.metadata.inputRevision,
  actionFingerprint: row.metadata.actionFingerprint, operation: row.metadata.operation,
  binding: !binding?.taskId || !binding?.inputRevision ? "unbound" : row.metadata.taskId === binding.taskId && row.metadata.inputRevision === binding.inputRevision ? "current" : "stale",
  authorization: row.ambiguous ? "ambiguous" : row.grant ? "recorded_grant" : row.denied ? "not_granted" : "not_recorded",
  consumption: row.ambiguous ? "ambiguous" : row.consumptionFailed ? "persistence_failed" : row.consumed ? "recorded_once" : "not_recorded",
  execution: row.ambiguous ? "not_recorded" : row.denied || row.consumptionFailed ? "blocked" : row.execution }));
 return { availability: records.length ? "recorded" : "unavailable", records, invalidRecords, overflow,
  ambiguous: records.filter(row => row.authorization === "ambiguous").length, completeness: "retained session entries only; no replay authority" };
}

/** Build an allowlisted audit from runtime-owned records. Prompt, output, payload, paths and environment values are never copied. */
export function buildSessionAudit(input: { entries: readonly unknown[]; sessionDir: string; proactive?: ProactiveReportInput; taskTriage?: TaskTriageAuditInput; executionTrace?: ExecutionTraceSnapshot }): SessionAuditSummary {
	const unavailable = new Set<string>(), meta = readJson(join(input.sessionDir, "session.json"));
	const rootSessionId = runtimeId(meta?.sessionId) ?? runtimeId(basename(input.sessionDir));
	if (!meta) unavailable.add("root_session_metadata");
	const children = new Map<string, string | null>(), snapshots = new Set<string>();
	const rawEvents: Omit<SessionAuditEvent, "repeatCount">[] = [];
	const add = (event: Omit<SessionAuditEvent, "repeatCount">) => rawEvents.push(event);
	const dispatchRoot = join(input.sessionDir, "dispatches");
	if (existsSync(dispatchRoot)) {
		for (const dispatchPathId of readdirSync(dispatchRoot).sort()) {
			const dispatchId = runtimeId(dispatchPathId);
			if (!dispatchId) { unavailable.add("child_identity"); continue; }
			const result = readJson(join(dispatchRoot, dispatchPathId, "result.json"));
			if (!result) { unavailable.add(`child_result:${dispatchId}`); children.set(dispatchId, null); continue; }
			const childSessionId = text(result.sessionPath) ? runtimeId(basename(String(result.sessionPath)).replace(/\.jsonl?$/i, "")) : null;
			children.set(dispatchId, childSessionId);
			const category = recovery(result.recoveryCategory);
			if (category) add({ kind: "refusal", rootSessionId, childDispatchId: dispatchId, childSessionId, snapshotId: null, category, status: status(result.status), evidence: "available" });
			if (object(result.protocolDiagnostic)?.schema === PROTOCOL_SCHEMA) add({ kind: "tool_protocol", rootSessionId, childDispatchId: dispatchId, childSessionId, snapshotId: null, category: "tool_protocol_error", status: "tool_protocol_error", evidence: "available" });
		}
	} else unavailable.add("child_execution_records");

    // Compaction snapshots contain prior append-only rows; project once from the last snapshot.
    let projected: any[] = [];
    try {
        // The audit must not infer an empty or clean history from an invalid checkpoint.
        createNoProgressGuard().restore(input.entries);
        projected = projectRecoveryRows(input.entries);
    } catch {
        unavailable.add('recovery_history_integrity');
    }
    const attemptDispatch = new Map<string, string>();
    const recoveryDispatch = new Map<string, { operationId: string; attemptId: string }>();
    const attemptCategory = new Map<string, RecoveryCategory>();
    const attemptRequirements = new Map<string, string[]>();
    for (const row of projected) {
        const event = object(row?.event), type = text(event?.type), opId = runtimeId(event?.operationId), attemptId = runtimeId(event?.attemptId);
        if (row?.kind === 'guard' && type === 'evidence') {
            const evidence = object(event?.evidence), id = runtimeId(evidence?.dispatchId);
            if (id && Array.isArray(evidence?.openRequirements)) attemptRequirements.set(id, evidence.openRequirements.map(runtimeId).filter((x: string | null): x is string => !!x).slice(0, 64));
        }
        if (row?.kind !== 'ledger' || !opId || !attemptId) continue;
        const dispatchId = type === 'start' || type === 'dispatch' ? runtimeId(event?.dispatchId) : attemptDispatch.get(attemptId) ?? null;
        if (dispatchId) { attemptDispatch.set(attemptId, dispatchId); recoveryDispatch.set(dispatchId, { operationId: opId, attemptId }); }
        if (type === 'failure') { const category = recovery(event?.category); if (category) attemptCategory.set(attemptId, category); }
        if (!['start','failure','settled','grant','technical','abandon','complete'].includes(type ?? '')) continue;
        const category = attemptCategory.get(attemptId), technicalBlock = type === 'technical' && ['open','cleared'].includes(event?.status) ? event?.status as 'open' | 'cleared' : undefined;
        add({ kind: 'recovery', rootSessionId, childDispatchId: dispatchId, childSessionId: dispatchId ? children.get(dispatchId) ?? null : null, snapshotId: null,
            taskId: runtimeId(event?.taskId), operationId: opId, attemptId, category,
            status: type === 'technical' ? technicalBlock ?? 'unavailable' : type === 'grant' ? 'authorized_once' : type === 'abandon' ? 'abandoned' : type === 'settled' ? 'settled' : type === 'failure' ? 'failed' : 'open',
            technicalBlock, openRequirements: type === 'technical' && dispatchId ? attemptRequirements.get(dispatchId) ?? [] : undefined,
            evidence: type === 'technical' || type === 'settled' ? 'available' : 'available',
            explanation: type === 'grant' ? (event?.source === 'goal'
                ? `Goal-authorized one automatic retry${runtimeId(event?.goalId) ? ` (goal ${runtimeId(event?.goalId)})` : ''}: the watchdog stopped a read-only attempt whose whole process tree ended; the retry stays within the original scope and deliverables.`
                : 'Human-authorized one-use indeterminate retry; partial side effects and duplicate effects were warned; no automatic execution.') : type === 'technical' ? 'Technical assessment only; failed execution and parent acceptance remain independent.' : undefined });
    }
	let latestProcess: unknown;
	// Latest record of each goal in file order: the closing continuation count.
	const goals = new Map<string, GoalRecord>();
	// Goal transitions follow each entry's own ancestry: goals confirmed on sibling branches of
	// the session tree never replaced one another. A journal without ids reads in file order.
	const parents = new Map<string, string | null>();
	for (const entry of input.entries) { const row = object(entry), id = text(row?.id); if (id) parents.set(id, text(row?.parentId) ?? null); }
	const lineage = (entry: unknown): Set<string> | null => {
		const id = text(object(entry)?.id);
		if (!id || !parents.has(id)) return null;
		const ids = new Set<string>();
		for (let at: string | null | undefined = id; at && !ids.has(at); at = parents.get(at)) ids.add(at);
		return ids;
	};
	const goalHistory = new Map<string, { at: string | null; goal: GoalRecord }[]>();
	const visibleGoal = (goalId: string, seen: Set<string> | null): GoalRecord | undefined => {
		const history = goalHistory.get(goalId) ?? [];
		for (let i = history.length - 1; i >= 0; i--) { const at = history[i].at; if (!seen || at === null || seen.has(at)) return history[i].goal; }
		return undefined;
	};
	const recordGoal = (goal: GoalRecord, at: string | null): void => { goalHistory.set(goal.goalId, [...(goalHistory.get(goal.goalId) ?? []), { at, goal }]); };
	/** A newly confirmed goal ends the live one it replaces on its own branch; the journal holds one current goal per branch. */
	const recordGoalEntry = (goal: GoalRecord, entry: unknown): void => {
		const seen = lineage(entry), at = text(object(entry)?.id);
		for (const id of [...goalHistory.keys()]) {
			const prior = id === goal.goalId ? undefined : visibleGoal(id, seen);
			if (!prior || (prior.status !== "active" && prior.status !== "paused")) continue;
			const ended: GoalRecord = { ...prior, status: "superseded", updatedAt: goal.updatedAt };
			recordGoal(ended, at);
			add({ kind: "goal", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(prior.taskId), requestId: runtimeId(prior.goalId),
				status: "goal_replaced", evidence: "available", goal: { goalId: prior.goalId, source: prior.source.kind, continuations: prior.continuations, updatedAt: goal.updatedAt }, explanation: GOAL_EXPLANATION.goal_replaced });
		}
		const transition = goalTransition(visibleGoal(goal.goalId, seen), goal);
		recordGoal(goal, at);
		goals.set(goal.goalId, goal);
		if (transition) add({ kind: "goal", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(goal.taskId), requestId: runtimeId(goal.goalId),
			status: transition, evidence: "available",
			goal: { goalId: goal.goalId, source: goal.source.kind, ...(goal.pause ? { pauseReason: goal.pause.reason } : {}), continuations: goal.continuations, updatedAt: goal.updatedAt },
			explanation: goal.pause ? redactSecrets(goal.pause.detail).slice(0, 200) : GOAL_EXPLANATION[transition] ?? transition });
	};
	for (const entry of input.entries) {
		const record = entryData(entry), snapshotId = record.type === "compaction" || record.type === "session_compact" ? record.id : null;
		if (snapshotId) { snapshots.add(snapshotId); continue; }
		if (record.type === "agent-hub-process-state") {
			latestProcess = record.data;
			if (record.data && Object.hasOwn(record.data, "additions")) {
				const projected = projectTaskTriage({ ...input.taskTriage, process: record.data }).process;
				add({ kind: "process_obligation", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null,
					status: projected.completion === "process_complete" ? "accepted" : "not_accepted",
					risk: projected.declaration.risk as SessionAuditEvent["risk"], scope: projected.declaration.scope as SessionAuditEvent["scope"],
					budgetTier: projected.declaration.budgetTier, obligations: projected.obligations ?? undefined, processAdditions: projected.additions,
					currentStage: projected.currentStage, evidence: projected.availability === "available" ? "available" : "unavailable",
					explanation: "Process status only; waivers remain waived and per-effect confirmation is independent of task acceptance." });
				continue;
			}
			const data = record.data, risk = ["unknown", "low", "high"].includes(data?.risk) ? data!.risk as "unknown" | "low" | "high" : "unknown";
			const budgetTier = ["trivial", "small", "feature", "project"].includes(data?.budgetTier) ? data!.budgetTier : null;
			const scope = ["unknown", "read-only", "small", "wide"].includes(data?.scope) ? data!.scope : "unknown";
			const appliedRuleIds = Array.isArray(data?.appliedRuleIds) ? data.appliedRuleIds.filter((v: unknown) => typeof v === "string").slice(0, 8) : [];
			const currentStage = text(data?.currentStage, 64) ?? "unavailable", admissibleNextAction = text(data?.admissibleNextAction, 160) ?? "unavailable";
			const auditScope = Array.isArray(data?.auditScope) ? data.auditScope.filter((v: unknown) => typeof v === "string").slice(0, 64) : [];
			const raw = object(data?.obligations), obligations: Record<string, "satisfied" | "open" | "unverified" | "unsupported"> = {};
			for (const name of ["risk", "acceptance", "review", "plan"]) {
				const item = object(raw?.[name]), value = item?.status;
				obligations[name] = ["satisfied", "open", "unverified", "unsupported"].includes(value) ? value : "unsupported";
			}
			add({ kind: "process_obligation", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null,
				status: Object.values(obligations).some(value => value !== "satisfied") ? "not_accepted" : "accepted", risk, scope, budgetTier,
				obligations, appliedRuleIds, currentStage, admissibleNextAction, auditScope, explanation: `Risk ${risk}; scope ${scope}; budget tier ${budgetTier ?? "unavailable"} limits spend only. Open obligations: ${Object.entries(obligations).filter(([, value]) => value !== "satisfied").map(([name]) => name).join(", ") || "none"}.`, evidence: "available" });
			continue;
		}
		if (record.type === GOAL_TRANSITION_ENTRY) {
			const transition = parseGoalTransition(record.data);
			if (!transition) { unavailable.add("goal_transition_integrity"); continue; }
			latestProcess = transition.process;
			const closed = transition.closedObligations;
			add({ kind: "process_obligation", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(transition.oldTaskId), requestId: runtimeId(transition.goal.goalId),
				status: "closed_new_goal", openRequirements: [...closed], evidence: "available",
				explanation: `A human-confirmed new goal started a new task (${runtimeId(transition.newTaskId) ?? "unavailable"}). Reason: new goal. Closed open obligations of the previous task: ${closed.join(", ") || "none"}.${transition.carried.length ? ` Rows that kept their proof: ${transition.carried.length}.` : ""}` });
			recordGoalEntry(transition.goal, entry);
			continue;
		}
		if (record.type === GOAL_ENTRY) {
			const goal = parseGoalRecord(record.data);
			if (!goal) { unavailable.add("goal_record_integrity"); continue; }
			recordGoalEntry(goal, entry);
			continue;
		}
		if (record.type === "agent-hub-budget-continuation") {
			const correlation = object(record.data?.correlation), evidence = correlation ? "available" as const : "unavailable" as const;
			const base = { rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(correlation?.task_id), requestId: runtimeId(correlation?.request_id), operation: operation(correlation?.operation), evidence };
			add({ ...base, kind: "budget_permission", status: "authorized" });
			add({ ...base, kind: "human_intervention", status: "budget_authorized" });
			continue;
		}
		if (record.type === "agent-hub-retry-authorized") {
			const correlation = object(record.data?.correlation), dispatchId = runtimeId(record.data?.dispatchId), evidence = correlation ? "available" as const : "unavailable" as const;
			const base = { rootSessionId, childDispatchId: dispatchId, childSessionId: dispatchId ? children.get(dispatchId) ?? null : null, snapshotId: null, taskId: runtimeId(correlation?.taskId), requestId: runtimeId(correlation?.requestId), operation: operation(correlation?.operation), evidence };
			add({ ...base, kind: "retry_permission", status: "authorized_once" });
			add({ ...base, kind: "human_intervention", status: "retry_authorized_once" });
			continue;
		}
		const details = record.details, result = runtimeResult(details);
		if (!result) {
			const category = recovery(details?.recoveryCategory);
			if (category) {
				const dispatchId = runtimeId(details?.dispatchId) ?? runtimeId(details?.previousDispatchId);
				add({ kind: category === "tool_protocol_error" ? "tool_protocol" : "refusal", rootSessionId, childDispatchId: dispatchId, childSessionId: dispatchId ? children.get(dispatchId) ?? null : null, snapshotId: null, category, status: status(details?.status ?? category), evidence: "available" });
			}
			continue;
		}
		const execution = object(result.execution), verification = object(result.verification), acceptance = object(result.acceptance), task = object(result.task);
		const dispatchId = runtimeId(execution?.dispatchId), childSessionId = dispatchId ? children.get(dispatchId) ?? null : null;
		if (verification?.status !== "passed") add({ kind: "verification", rootSessionId, childDispatchId: dispatchId, childSessionId, snapshotId: null, status: status(verification?.status), taskId: runtimeId(task?.id), evidence: verification?.status ? "available" : "unavailable" });
		const category = recovery(details?.recoveryCategory);
		if (category) add({ kind: category === "tool_protocol_error" ? "tool_protocol" : "refusal", rootSessionId, childDispatchId: dispatchId, childSessionId, snapshotId: null, category, status: status(details?.status ?? acceptance?.status), taskId: runtimeId(task?.id), evidence: "available" });
        const linked = dispatchId ? recoveryDispatch.get(dispatchId) : undefined;
        if (linked && acceptance?.status === 'accepted' && result.execution?.status === 'completed' && verification?.status === 'passed')
            add({ kind:'recovery', rootSessionId, childDispatchId:dispatchId, childSessionId, snapshotId:null, taskId:runtimeId(task?.id), operationId:linked.operationId, attemptId:linked.attemptId, status:'accepted', evidence:'available' });
	}
	// Continuation-only journal entries are not transitions, so a running goal's latest
	// count would show nowhere: one closing event carries it when no transition did.
	for (const [goalId, goal] of goals) {
		const last = rawEvents.filter(event => event.kind === "goal" && event.goal?.goalId === goalId).at(-1);
		if (!last || last.goal?.continuations === goal.continuations) continue;
		add({ kind: "goal", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(goal.taskId), requestId: runtimeId(goal.goalId),
			status: "goal_continued", evidence: "available", goal: { goalId: goal.goalId, source: goal.source.kind, ...(goal.pause ? { pauseReason: goal.pause.reason } : {}), continuations: goal.continuations, updatedAt: goal.updatedAt },
			explanation: GOAL_EXPLANATION.goal_continued });
	}

	// The findings the review lists handed to the human (review-ledger.ts): recommendations and late
	// findings of the latest recorded process state. Numbers, kind, reason and requirement only, never
	// the reviewer's wording or locations.
	const reviewState = latestProcessState(latestProcess === undefined ? [] : [{ customType: "agent-hub-process-state", data: latestProcess }]);
	for (const record of reviewState.reviewHistory ?? []) for (const item of record.ledger?.findings ?? []) {
		if (item.disposition !== "recommendation" && item.disposition !== "late") continue;
		const requirement = runtimeId(item.requirement);
		add({ kind: "review_finding", rootSessionId, childDispatchId: null, childSessionId: null, snapshotId: null, taskId: runtimeId(record.taskId), requestId: runtimeId(item.id),
			status: item.disposition, evidence: "available",
			explanation: `${item.disposition === "late" ? "Late finding" : "Recommendation"} for the human from review round ${item.round}: ${redactSecrets(item.why ?? "unconfirmed").slice(0, 120)}${requirement ? `; requirement ${requirement}` : ""}.` });
	}

	// Trace-only, read-only projection: unknown/interrupted is not guessed into a verdict.
	const watchdogTrace = readWatchdogEvents(input.sessionDir);
	if (watchdogTrace.integrity.partialTail || watchdogTrace.integrity.invalidRecords || watchdogTrace.integrity.readError) unavailable.add("watchdog_trace_integrity");
	for (const check of projectWatchdogReadback(watchdogTrace.events)) {
		const dispatchId = runtimeId(check.dispatchId), attemptId = runtimeId(check.attemptId), checkId = runtimeId(check.checkId);
		if (!dispatchId || !attemptId || !checkId) continue;
		const allowed = new Set(["continue", "advisory", "drift_stop", "judge_unavailable", "discard"]);
		add({ kind: "watchdog", rootSessionId, childDispatchId: dispatchId, childSessionId: children.get(dispatchId) ?? null,
			snapshotId: runtimeId(check.snapshotId), requestId: checkId, taskId: attemptId,
			status: allowed.has(check.outcome) ? check.outcome : check.evaluation === "interrupted" || check.llm === "interrupted" ? "indeterminate" : "unavailable",
			watchdog: {
				evaluation: ["finished", "interrupted", "unknown"].includes(check.evaluation) ? check.evaluation : "unknown",
				llm: ["finished", "interrupted", "none"].includes(check.llm) ? check.llm : "unknown",
				llmStatus: ["verdict", "unavailable", "cancelled"].includes(check.llmStatus ?? "") ? check.llmStatus! : "unknown",
				providerStatus: ["ok", "skipped", "unavailable", "unsupported", "cancelled"].includes(check.status) ? check.status : "unknown",
				reason: ["timeout", "network", "auth", "rate_limit", "overloaded", "invalid_config", "invalid_request", "missing_key", "consumer_off", "state_too_large", "disposed", "interrupted", "unknown"].includes(check.reason) ? check.reason : "unknown",
				source: ["llm", "none", "system1"].includes(check.source) ? check.source : "unknown",
				applied: check.applied === "yes" || check.applied === "no" ? check.applied : "unknown",
				outcome: allowed.has(check.outcome) ? check.outcome : "unknown",
			},
			evidence: check.evaluation === "interrupted" || check.llm === "interrupted" ? "unavailable" : "available" });
	}
	const diskMetrics = readTaskTriageReport(input.sessionDir);
	// Disk includes prior session instances. Use bounded live fallback only if this
	// observer lost writes; report the source rather than duplicating its events.
	const liveActivity = input.taskTriage?.activity;
	const metrics = liveActivity?.degraded ? { ...buildTaskTriageReport(liveActivity.events, liveActivity, diskMetrics.observability),
		availability: "session-memory", scope: "bounded-live-observer; durable trace degraded" } : diskMetrics;
	const taskTriage = { ...projectTaskTriage({ ...input.taskTriage, process: latestProcess }), metrics, actions: projectTaskTriageActions(input.entries, input.taskTriage) };
	if (taskTriage.actions.invalidRecords || taskTriage.actions.ambiguous || taskTriage.actions.overflow) unavailable.add("task_triage_action_integrity");
	if (latestProcess !== undefined && taskTriage.process.availability === "unavailable") unavailable.add("task_triage_process_integrity");
	if (taskTriage.metrics.observability.degraded) unavailable.add("task_triage_trace_integrity");
	const deduped = new Map<string, SessionAuditEvent>();
	for (const event of rawEvents) {
		const key = JSON.stringify([event.kind, event.rootSessionId, event.childDispatchId, event.childSessionId, event.snapshotId, event.category ?? null, event.status, event.taskId ?? null, event.requestId ?? null, event.operation ?? null, event.risk ?? null, event.scope ?? null, event.budgetTier ?? null, event.obligations ?? null, event.processAdditions ?? null, event.appliedRuleIds ?? null, event.currentStage ?? null, event.admissibleNextAction ?? null, event.auditScope ?? null, event.watchdog ?? null, event.operationId ?? null, event.attemptId ?? null, event.technicalBlock ?? null, event.openRequirements ?? null, event.goal ?? null]);
		const prior = deduped.get(key);
		if (prior) prior.repeatCount++;
		else deduped.set(key, { ...event, repeatCount: 1 });
	}
	return {
		schema: "agent-fleet.session-audit/v1", readOnly: true,
		identity: { rootSessionId, children: [...children].map(([dispatchId, sessionId]) => ({ dispatchId, sessionId })), snapshots: [...snapshots].map(snapshotId => ({ snapshotId })) },
		events: [...deduped.values()], executionTrace: projectExecutionTrace(input.entries, input.executionTrace), toolCatalog: projectToolCatalogChanges(input.entries), proactive: input.proactive ? buildProactiveReport(input.proactive) : readProactiveReport(input.sessionDir), taskTriage, unavailable: [...unavailable].sort(),
	};
}

/** Names and counts only: how often the model-visible tool set changed and by how much. */
export function projectToolCatalogChanges(entries: readonly unknown[]) {
	let changes = 0, toolsAdded = 0, toolsRemoved = 0;
	for (const entry of entries) {
		const value = entry as { type?: unknown; customType?: unknown; data?: { delta?: { added?: unknown; removed?: unknown; evidence?: { changed?: unknown } } } } | null;
		if (value?.type !== "custom" || value.customType !== TOOL_CATALOG_ENTRY_TYPE || value.data?.delta?.evidence?.changed !== true) continue;
		changes++;
		toolsAdded += Array.isArray(value.data.delta.added) ? value.data.delta.added.length : 0;
		toolsRemoved += Array.isArray(value.data.delta.removed) ? value.data.delta.removed.length : 0;
	}
	return { changes, toolsAdded, toolsRemoved };
}

export function formatSessionAudit(summary: SessionAuditSummary): string { return JSON.stringify(summary, null, 2); }

export async function showSessionAudit(ctx: ExtensionContext, sessionDir: string, proactive?: ProactiveReportInput, taskTriage?: TaskTriageAuditInput, executionTrace?: ExecutionTraceSnapshot): Promise<void> {
	ctx.ui.notify(formatSessionAudit(buildSessionAudit({ entries: ctx.sessionManager.getEntries(), sessionDir, proactive, taskTriage, executionTrace })), "info");
}
