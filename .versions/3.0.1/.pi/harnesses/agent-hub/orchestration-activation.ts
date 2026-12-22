import { buildEvidenceManifest } from "./evidence-manifest.ts";
import { selectSpecialists } from "./orchestration-route.ts";
import { recordRoutingObservation } from "./routing-observation.ts";
import { evaluateRuntimeChecks, type AcceptanceRequirement } from "./acceptance.ts";
import { receiptDeclarationHash, staticReviewChecks, type RuntimeReceiptState } from "./runtime-receipts.ts";
import type { ProcessObligationState } from "./process-obligations.ts";
import { affirmativeReviewVerdict } from "./review-verdict.ts";
import { closeReview } from "./review-closure.ts";
import { chooseReviewerRerun } from "./rerun-policy.ts";

// Only recognize a closed, sensitive-object prohibition grammar. Unknown wording
// remains sensitive; never erase an entire mixed sentence or affirmative clause.
function sensitiveWorkSignals(task: string): { secret: boolean; cloud: boolean } {
	const object = "(?:secrets?|credentials?|cloud|aws)";
	const objects = `${object}(?:\\s*(?:,|or|and)\\s*${object})*`;
	// A closed list of prohibited operations, not arbitrary prose after "no".
	const operation = `(?:${object}(?:\\s+(?:operations|calls|writes))?|deploy|sql(?:\\s+execution)?|commits|localserve|version bumps|package downloads)`;
	const operations = `${operation}(?:\\s*(?:/|,|or|and)\\s*${operation})*`;
	const gerund = "(?:reading|accessing|exposing|using|modifying|rotating|printing|copying)";
	const prohibition = new RegExp(`^(?:do not (?:read|access|expose|use|modify|rotate|perform) ${objects}(?: operations)?|no ${operations}|without ${gerund}(?:\\s+(?:or|and)\\s+${gerund})* ${objects})$`, "i");
	const remaining = task.split(/[;.\n]/).filter(clause => {
		const directive = clause.trim().replace(/^(?:[-*]|\d+[)])\s+/, "").replace(/!+$/, "").trim();
		return !prohibition.test(directive);
	}).join(";");
	return { secret: /secret|credential/i.test(remaining), cloud: /\b(cloud|aws)\b/i.test(remaining) };
}

export function activeOrchestrationHandoff(input: {
	agent: string;
	task: string;
	scope: string[];
	revision: string;
	changes: string[];
	exitCode: number;
	command?: string;
	testsExecuted?: number;
	/** Current-revision test invocations observed by the native runtime. */
	reviewTests?: { command: string; exitCode: number }[];
	model?: string;
	elapsedMs?: number;
	questions: string[];
	evidenceRefs: string[];
	review?: { status: "final" | "preliminary"; beforeRevision: string; evidenceRef?: string };
	approvedPlan: boolean;
	risk: "low" | "high";
	scopeBreadth: "narrow" | "wide";
	sharedCode: boolean;
}) {
	const route = selectSpecialists({
		scopeBreadth: input.scopeBreadth,
		risk: input.risk,
		reversible: true,
		approvedPlan: input.approvedPlan,
		unresolvedForks: input.questions,
		selfDeclaredSmall: /small/i.test(input.task),
	}, sensitiveWorkSignals(input.task));
	const reviewRefs = input.review?.evidenceRef ? [...new Set([input.review.evidenceRef, ...input.evidenceRefs])] : input.evidenceRefs;
	const manifest = buildEvidenceManifest({
		revision: input.review?.beforeRevision ?? (input.revision || "unknown"),
		scope: input.scope,
		changes: input.changes,
		commands: input.reviewTests ?? (input.command ? [{ command: input.command, exitCode: input.exitCode }] : []),
		tests: input.reviewTests ? {
			executed: input.reviewTests.length,
			passed: input.reviewTests.filter(test => test.exitCode === 0).length,
			failed: input.reviewTests.filter(test => test.exitCode !== 0).length,
		} : { executed: input.testsExecuted ?? 0, passed: 0, failed: 0 },
		evidenceRefs: reviewRefs,
		openAssertions: input.questions,
		observedRevision: input.revision || "unknown",
	});
	const closureRefs = input.review?.status === "preliminary" ? [] : reviewRefs;
	const closure = closeReview({
		revision: manifest.revision,
		scope: input.scope,
		prose: input.agent.includes("review") ? "PASS" : "",
		origin: closureRefs.length ? "declared" : "missing",
		structuredReturn: closureRefs.length ? { verdict: "PASS", evidenceRefs: closureRefs } : undefined,
	});
	const rerun = chooseReviewerRerun({
		impact: input.scopeBreadth === "wide" ? "wide" : "narrow",
		sharedCode: input.sharedCode,
		selector: input.scope[0] ?? "",
		flaky: false,
		policyMandate: false,
		builderPassed: input.exitCode === 0,
		reviewerRan: input.agent.includes("review"),
	});
	const observation = recordRoutingObservation({
		taskClass: route.stages.join("-"),
		model: input.model ?? "unknown",
		wallMs: input.elapsedMs ?? 0,
		retries: 0,
		refusals: 0,
		contractCompliant: closure.status !== "unproven",
		accepted: closure.status === "closed",
	});
	return { route, manifest, closure, rerun, observation, routingChanged: false as const };
}

/** Compare the whole declared suite with checks already bound to task, revision and requirement by the runtime. */
export function scopedRegressionCoverage(verification: ReturnType<typeof evaluateRuntimeChecks>) {
	const automated = verification.requirements.filter(r => r.tag === "test" || r.tag === "code-grep");
	const missing = automated.filter(r => !r.source || r.status !== "passed" || !r.evidenceRefs.length ||
		(r.id !== "AF-MIN-CHANGE" && !r.testCommand && !r.compilerCommand)).map(r => {
		const expected = [[r.tag, r.testCommand], ["compilation", r.compilerCommand]] as const;
		const commands = expected.flatMap(([kind, command]) => command && !verification.checks.some(c =>
			c.kind === kind && c.command[0] === command && c.status === "passed" && r.evidenceRefs.includes(c.evidenceRef)) ? [command] : []);
		return {id: r.id, commands, status: r.status};
	});
	const declared = automated.some(r => r.id !== "AF-MIN-CHANGE" && !!r.source && !!(r.testCommand || r.compilerCommand));
	return {complete: declared && !missing.length, declared, missing};
}

export function wideRegressionRequired(state: ProcessObligationState | undefined) {
	return state?.scope === "wide" || !!state?.additions?.some(a => a.status === "active" && a.reason === "wide_change");
}

export function retainedRegressionCoverage(state: RuntimeReceiptState | undefined, requirements: AcceptanceRequirement[],
	taskId: string, revision: string, sessionDir: string, scope: string[], acceptedInput: string | undefined, artifacts: {path: string}[]) {
	let checks: ReturnType<typeof staticReviewChecks> = [];
	try {
		const declarationHash = receiptDeclarationHash(requirements, scope, acceptedInput, artifacts);
		checks = staticReviewChecks(state, {taskId, sessionDir, scope, declarationHash}, revision);
	} catch { /* An unavailable artifact cannot lend evidence. */ }
	return scopedRegressionCoverage(evaluateRuntimeChecks({
		task: {id: taskId, current: true, beforeRevision: revision, afterRevision: revision}, requirements, checks,
	}));
}

export function reviewMayClose(input: { revision: string; scope: string[]; output: string; evidenceRef?: string; declared: boolean; wide: boolean; coverage?: ReturnType<typeof scopedRegressionCoverage> }): boolean {
	const rerun = chooseReviewerRerun({
		impact: input.wide ? "wide" : "narrow",
		sharedCode: input.wide,
		selector: input.scope[0] ?? "",
		flaky: false,
		policyMandate: false,
		builderPassed: true,
		reviewerRan: true,
	});
	if (!rerun.accepted) return false;
	if (rerun.mode === "full" && !input.coverage?.complete) return false;
	return closeReview({
		revision: input.revision,
		scope: input.scope,
		prose: input.output,
		origin: input.declared ? "declared" : input.evidenceRef ? "extracted" : "missing",
		structuredReturn: affirmativeReviewVerdict(input.output) ? { verdict: "PASS", evidenceRefs: input.evidenceRef ? [input.evidenceRef] : [] } : undefined,
		evidenceComplete: !!input.evidenceRef,
		evidenceRevision: input.revision,
	}).status === "closed";
}
