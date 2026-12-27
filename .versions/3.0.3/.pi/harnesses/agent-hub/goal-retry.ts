// The one automatic retry a confirmed goal grants (PHILOSOPHY.md, 2026-11-30, principle 2;
// docs/hub-goal.md "One automatic retry"). The watchdog stopped a specialist under an active
// goal; the Hub grants one retry of the same operation only when the retry is proven safe:
//  - the whole process tree ended: Pi's close was seen and its process group is gone, and
//  - the attempt's effects are verifiable: v1 admits inspection access only (read tools, no
//    shell, no write, no delegation), whose attempt cannot change anything.
// The grant is the recovery ledger's one-use indeterminate grant on the original operation,
// marked with the goal (recover-state.ts). The retry names that operation on the first line of
// its task and must stay within the original scope and deliverables; the guard checks it at
// dispatch (no-progress.ts) and consumes the same grant whatever the wording.

import { scopeWithin } from "./scope-gate.js";

/** The task's first line names the operation a retry continues; a RETRY_OF line further down is task text. */
export const RETRY_OF_LINE = /^\s*RETRY_OF:[ \t]*(\S+)[ \t]*(?:\r?\n|$)/;
/** The watchdog stops that may earn the automatic retry. A human stop never does. */
export const GOAL_RETRY_STOPS: readonly string[] = ["silence_timeout", "drift_stop"];

export type GoalRetryEligibility = { eligible: true; stop: string } | { eligible: false; reason: string };

/** Decides from the stopped dispatch's own runtime facts; anything missing is not proof. */
export function goalRetryEligibility(details: unknown): GoalRetryEligibility {
	const d = (details && typeof details === "object" ? details : {}) as Record<string, any>;
	const stop = typeof d.termination?.reason === "string" ? d.termination.reason : null;
	if (!stop || !GOAL_RETRY_STOPS.includes(stop)) return { eligible: false, reason: stop === "cancelled" ? "a human stopped it" : "the watchdog did not stop it" };
	if (d.pending === true) return { eligible: false, reason: "its outcome is pending" };
	const lifecycle = d.lifecycle;
	if (lifecycle?.launched !== true || lifecycle.closeSeen !== true || lifecycle.groupGone !== true) return { eligible: false, reason: "the end of its whole process tree is not proven" };
	if (d.inspectionOnly !== true) return { eligible: false, reason: "its effects cannot be verified (the role could write or run a shell)" };
	return { eligible: true, stop };
}

// Containment must be proved: src/a/** under src/** is inside, src/** under src/* is not (scope-gate.js).
const inside = (path: string, root: string) => scopeWithin(path, root);

/**
 * Whether a retry stays within the original contract: every scope entry inside an original
 * one (an empty original scope is unrestricted; an empty retry scope under a restricted
 * original widens it), every deliverable one of the original deliverables, the same review
 * mode and private files, and no new creation authority. Returns what widens it, or null.
 */
export function retryWidens(original: { scope: readonly string[]; deliverables: readonly string[]; scopeMode?: string; reviewMode?: string; privateFiles?: unknown; verifierSources?: unknown },
	retry: { scope: readonly string[]; deliverables: readonly string[]; scopeMode?: string; reviewMode?: string; privateFiles?: unknown; verifierSources?: unknown }): string | null {
	if (original.scope.length && !retry.scope.length) return "it drops the original scope";
	const outside = original.scope.length ? retry.scope.filter(path => !original.scope.some(root => inside(path, root))) : [];
	if (outside.length) return `scope outside the original: ${outside.join(", ")}`;
	const extra = retry.deliverables.filter(path => !original.deliverables.includes(path));
	if (extra.length) return `deliverables outside the original: ${extra.join(", ")}`;
	if ((retry.scopeMode ?? "existing") !== "existing" && (retry.scopeMode ?? "existing") !== (original.scopeMode ?? "existing")) return "it asks to create files the original did not";
	const mode = (value?: string) => value && value !== "changes" ? value : "changes";
	if (mode(retry.reviewMode) !== mode(original.reviewMode)) return "it changes the review mode";
	if (JSON.stringify(retry.privateFiles ?? null) !== JSON.stringify(original.privateFiles ?? null) || JSON.stringify(retry.verifierSources ?? null) !== JSON.stringify(original.verifierSources ?? null)) return "it changes the private configuration files";
	return null;
}

/** What the operator is told when the goal grants the retry; the same words reach the goal follow-up. */
export function goalRetryInstruction(input: { operationId: string; agent: string; stop?: string }): string {
	const why = input.stop === "silence_timeout" ? "it was silent past the watchdog threshold" : input.stop === "drift_stop" ? "the watchdog judged it was drifting" : "the watchdog stopped it";
	return `Automatic retry authorized once by the confirmed goal for operation ${input.operationId} (${input.agent}; ${why}). Dispatch ${input.agent} again once with "RETRY_OF: ${input.operationId}" as the first line of a narrower task; its scope and deliverables must stay within the original. A second stop pauses the goal for /af-recover.`;
}

/**
 * The goal's recovery hold: an operation waits for a human recovery decision. One the goal
 * already granted its retry does not wait; one that stopped again after it says so.
 */
export function recoveryHold(guard: { recoverableOperations(exceptGoalRetries?: boolean): readonly { operationId: string; goalRetried: boolean }[] }): { reason: "recovery_pending"; detail: string } | null {
	const recoverable = guard.recoverableOperations(true);
	if (!recoverable.length) return null;
	const retried = recoverable.find(op => op.goalRetried);
	return { reason: "recovery_pending", detail: retried
		? `The specialist stopped again after the goal's one automatic retry of operation ${retried.operationId}; inspect it with /af-recover, then /af-goal resume.`
		: "An interrupted operation awaits a recovery decision; inspect it with /af-recover, then /af-goal resume." };
}

// The goal is the authority for its retry until the child starts: the check is carried from the
// guard's admission to the physical spawn (dispatch-native-prepare.ts nativeAdmitted), so a goal
// paused while the retry waits for a provider slot launches nothing. Keyed by the objects that
// carry the dispatch (its parameters, then its access); nothing is serialized.
const retryAdmissions = new WeakMap<object, () => boolean>();
export function bindRetryAdmission(target: object, admitted: () => boolean): void { retryAdmissions.set(target, admitted); }
export function carryRetryAdmission(from: object | undefined | null, to: object | undefined | null): void {
	const admitted = from ? retryAdmissions.get(from) : undefined;
	if (admitted && to) retryAdmissions.set(to, admitted);
}
/** True unless the dispatch is a goal retry whose goal is no longer active. */
export function retryAdmitted(target: object | undefined | null): boolean {
	const admitted = target ? retryAdmissions.get(target) : undefined;
	try { return admitted ? admitted() === true : true; } catch { return false; }
}
