import { receiptDeclarationHash, staticReviewChecks } from '../runtime-receipts.ts';
import { digest, groupReviewReasons, integratedMembers, integratedReportHash, GroupReviewError, verifyGroupDiff } from '../integrated-review.ts';
import { readDurableAssignments, type DurableAssignment } from '../durable-assignment-ledger.ts';
import { currentDurableLocalRole, type DurableLocalRoleCall } from '../durable-local-role-context.ts';
import {worktreeParentRefusal} from "../worktree-review.ts";
import { randomUUID } from "node:crypto";
import { buildRuntimeResult, evaluateRuntimeChecks, minimalChangeRequirement, type AcceptanceRequirement } from "../acceptance.ts";
import { canonicalExecutor } from "../no-progress.ts";
import { operatorReviewState, operatorStateChecksDiagnostic, operatorStateNextStep, persistOperatorStateProof, type OperatorStateCandidate } from "../operator-current-state.ts";
import { reviewMayClose, scopedRegressionCoverage, retainedRegressionCoverage, wideRegressionRequired } from "../orchestration-activation.ts";
import { authorizePlanStatusUpdate } from "../orchestration-route.ts";
import { finishPrivateConfigReview, privateClassification, privateDeclarationHash, type PrivateProofUse } from "../private-config-review.ts";
import { evaluateProcessObligations, noteProcessStage, recordChangeAuthors, type ProcessVerdict, type ProcessObligationState } from "../process-obligations.ts";
import { comsAuthor, nativeAuthor, OPERATOR_AUTHOR, selfAuthoredPaths } from "../review-closure.ts";
import { comsRouteIdentity } from "../dispatch-coms.ts";
import { ledgerVersion, retainReviewHistory, type ReviewRound } from "../review-continuity.ts";
import { evaluateReviewReport, extractReviewReport, type ReviewVerdict } from "../review-ledger.ts";
import type { ReviewInput } from "../review-reuse.ts";
import { retainReview, reviewInput } from "../review-reuse.ts";
import { affirmativeReviewVerdict } from "../review-verdict.ts";
import { isReviewPersona } from "../run-budget.js";
import { assignmentPracticeIds, isEditorRole, isReviewerRole } from "../config/roles.ts";
import { reviewScopeDiagnostic } from "../scope-diagnostic.ts";
import { checkScope, reviewableChangedPaths, revisionOf } from "../scope-gate.js";
import { verificationDiagnostics } from "../verification-diagnostics.ts";
import type { DispatchEvidence, DispatchReceipts } from "./dispatch-evidence.ts";
import type { DispatchExecutorDeps, DispatchResult, PreparedDispatch, ReviewRunEvidence, Tracking } from "./dispatch-execution-types.ts";

type RuntimeResult = ReturnType<typeof buildRuntimeResult> & { process?: ProcessVerdict };
/** A refused self-review names the reviewer identity and the in-scope files it authored. */
type ReviewStageEvidence = ReviewRunEvidence & { regressionCoverage?: ReturnType<typeof scopedRegressionCoverage>; selfAuthored?: { reviewer: string; paths: string[] } };

interface OperatorStateVerification {
	status: "unproven" | "accepted";
	origin: OperatorStateCandidate["origin"];
	historicalAttribution: OperatorStateCandidate["historicalAttribution"];
	worktree?: string;
	commitRange?: OperatorStateCandidate["commitRange"];
	scope: string[];
	revision: string;
	reason?: string;
	failedQualifiers?: string[];
	nextStep?: string;
	evidenceRef?: string;
}

export function decideDispatch(d: DispatchExecutorDeps, p: PreparedDispatch, result: DispatchResult, tracking: Tracking, evidence: DispatchEvidence, receipts: DispatchReceipts, cwd: string, sameTaskNow: () => boolean) {
	const s = d.state;
	const { disposition, observation, submission, parsedReturn, state, key, backendUsed, runPath, returnPath,
		failurePath, sameTask, compilerEvidencePath, readback, protocolDiagnostic, protocolEvidencePath, executionStatus,
		afterRevision, changes, checks } = evidence;
	const { captureExpected, captureCurrent, exclusive, observations, anchored, independentEvidence, reviewOverlapped } = receipts;
	// Each recorded stage is checked over the basis it was recorded with.
	const stageRevision = (scopes: readonly string[]) => scopes.join("\n") === p.revisionScopes.join("\n") ? afterRevision : revisionOf(cwd, [...scopes]);

	const runtimeResult: RuntimeResult = buildRuntimeResult({
		task: { id: p.taskId, current: sameTask && p.taskId === d.noProgress.taskId(), beforeRevision: p.beforeRevision, afterRevision },
		execution: { status: executionStatus, exitCode: result.exitCode, dispatchId: result.dispatchId ?? null },
		changes, requirements: p.requirements, deliverables: readback, checks,
		evidenceRefs: [returnPath ?? undefined, failurePath ?? undefined, compilerEvidencePath ?? undefined, protocolEvidencePath ?? undefined].filter((value): value is string => !!value),
	});
 const diagnosticRevision = exclusive && sameTaskNow() && result.dispatchId && /^[a-f0-9]{64}$/.test(afterRevision) ? afterRevision : undefined;
 const checkDiagnostics = captureExpected && disposition.delivered ? verificationDiagnostics(p.requirements, observations, checks, diagnosticRevision) : null;
	if (submission && (submission.status !== "completed" || submission.requires_user_decision.some(question => question.trim().toLowerCase() !== "none"))) {
  runtimeResult.acceptance = { status: "not_accepted", accepted: false, reasons: [...runtimeResult.acceptance.reasons, "specialist_" + submission.status] };
  runtimeResult.compatibility = { hubAcceptanceStatus: "needs_verification", flowStatus: "rejected" };
 }
 // A private-configuration review closes on a valid, complete findings list without an open blocking finding.
 const privateList = p.privateConfig && p.reviewRound ? (() => {
  const extracted = extractReviewReport({ submitted: submission, output: result.output });
  return evaluateReviewReport({ prior: null, report: extracted ? extracted.raw : { missing: true }, requirements: p.reviewRound!.requirements, changes: null,
   binding: { taskId: p.taskId, baseRevision: null, revision: afterRevision, scope: [...p.privateConfig!.sources], requirementsVersion: "" } });
 })() : null;
 const privateConfigVerification = p.privateConfig ? finishPrivateConfigReview({
  cwd, binding: p.privateConfig, beforeRevision: p.beforeRevision, revision: afterRevision, sameTask: sameTaskNow(), native: backendUsed === 'native',
  reviewerValid: isReviewerRole(state?.def.name ?? '') && !String(state?.def.tools ?? '').split(',').some(t => ['edit','write'].includes(t.trim())),
  stillCurrent: () => sameTaskNow() && s.getActiveWritableDispatches() <= (tracking.writable ? 1 : 0) && s.getWritableOverlapCounter() === tracking.overlapBaseline
   && !s.getProcessState?.().changedFiles.length && !s.getProcessState?.().acceptance.evidenceRef && !s.getProcessState?.().review.evidenceRef
   && s.getProcessState?.().runtimeReceipts?.generation === p.privateConfig!.generation && s.getProcessState?.().runtimeReceipts?.epoch === p.privateConfig!.epoch
   && tracking.receiptCapture?.declarationHash === privateDeclarationHash(s.getAssertions() as AcceptanceRequirement[], s.getAcceptedUserInput?.()),
  exclusive, captureCurrent,
  delivered: disposition.delivered, exitCode: result.exitCode, dispatchId: result.dispatchId, submission, protocolDiagnostic, output: result.output, parsedReturn,
  findingsListPasses: privateList?.passes === true,
  questions: d.extractAskUserQuestions(result.output), research: d.extractNeedsResearch(result.output), verification: runtimeResult.verification, anchored,
  sourceDelta: !!observation?.skipped || !!observation?.paths.length || !!observation?.gaps?.length,
  sourceObligations: !!s.getProcessState?.().changedFiles.length || !!s.getProcessState?.().workOrigin || !!s.getProcessState?.().acceptance.evidenceRef || !!s.getProcessState?.().review.evidenceRef || !!s.getProcessState?.().additions?.some(a => a.status === 'active' && a.reason !== 'irreversible_execution'), returnPath: runPath, writer: d.artifacts.writeRunArtifact, runCount: state?.runCount ?? 0,
 }) : undefined;
 let processVerdict: ProcessVerdict | null = null;
 let reviewEvidence: ReviewStageEvidence | undefined;
 let reviewFindings: ReviewFindingsOutcome | undefined;
 // Who ran this assignment (plan task 5): a native instance bound to its workspace,
 // or the coms peer address and registry session; an unknown coms identity fails closed.
 const executor = backendUsed === "coms" ? comsAuthor(comsRouteIdentity(state)) : nativeAuthor(canonicalExecutor(cwd, p.agent));
 let operatorStateVerification: OperatorStateVerification | undefined = p.operatorCandidate ? {status:'unproven',origin:p.operatorCandidate.origin,historicalAttribution:'not_claimed',scope:p.operatorCandidate.paths,revision:afterRevision,...(p.operatorCandidate.worktree?{worktree:p.operatorCandidate.worktree.checkout,commitRange:p.operatorCandidate.commitRange}:{})} : undefined;
	if (s.getProcessState) {
		let processState = s.getProcessState();
		// Keep earlier task changes in the final review scope, including observed edits from runs that failed verification.
		if (sameTask && tracking.writable && !p.privateConfig && !p.operatorCandidate && observation && !observation.skipped) {
			const paths = reviewableChangedPaths(observation.paths, cwd, p.sessionDir, p.scopeGlobs, p.contract.files.map(file => file.path));
			processState = recordChangeAuthors({ ...processState, changedFiles: [...new Set([...processState.changedFiles, ...paths])].sort() }, paths, executor);
		}
		if (p.access.reviewMode !== "run-checks" && !p.privateConfig && !p.operatorCandidate && runtimeResult.acceptance.accepted && runtimeResult.verification.evidenceRefs[0]) {
			processState = noteProcessStage(processState, "acceptance", { evidenceRef: runtimeResult.verification.evidenceRefs[0], revision: afterRevision, revisionScopes: p.revisionScopes, changedFiles: processState.changedFiles });
		}
		const stage = p.privateConfig ? null : isEditorRole(p.agent) && !!p.assignment && assignmentPracticeIds(p.assignment).includes("planning") ? "plan" : isReviewPersona(p.agent) ? "review" : null;
		const affirmativeReview = affirmativeReviewVerdict(result.output);
		// The author of reviewed work cannot approve it, including after changing role.
		const selfAuthored = stage === "review" ? selfAuthoredPaths(processState.changeAuthors, executor, p.scopeGlobs) : [];
		// Candidate registration happens only after independent review and actual
        // same-revision runtime checks, never from reported past edits.
        const candidateReviewInput=stage==='review'?reviewInput(cwd,p.taskId,p.agent,p.scopeGlobs,operatorReviewState(processState,p.operatorCandidate),s.getAssertions(),p.inputArtifacts,s.getAcceptedUserInput?.(),p.assignment?assignmentPracticeIds(p.assignment):[]):null;
        // Review evidence needs the reviewer role AND the assigned independent-review practice: a reviewer
        // consulted with another practice (testing, security, ...) gives advice, not review evidence, and
        // never changes the findings list.
        const reviewPracticeAssigned = !!p.assignment && assignmentPracticeIds(p.assignment).includes("independent-review");
        // The findings list (review-ledger.ts), decided against the round the reviewer was given.
        if(stage === "review" && reviewPracticeAssigned && disposition.delivered && sameTask && p.reviewRound && p.reviewInput){
            const previous=(processState.reviewHistory??[]).find(r=>r.agent===p.reviewInput!.agent&&r.taskId===p.taskId);
            reviewFindings=decideReviewFindings(p.reviewRound,p.reviewInput,submission,result.output,previous?.invalidLists??0,ledgerVersion(processState,p.taskId));
        }
        const findingsList = reviewFindings?.verdict;
        // Named, ordered qualifiers: the same conjunction as before, so a refusal can
        // say which one failed. Diagnostics never relax or reorder a gate.
        const reviewQualifiers: Array<[string, boolean]> = [
            ["review_practice_missing", reviewPracticeAssigned],
            ["review_self_authored", selfAuthored.length === 0],
            ["tool_protocol_error", !protocolDiagnostic],
            ["deliverable_failed", runtimeResult.compatibility.hubAcceptanceStatus !== "deliverable_failed"],
            ["submission_incomplete", !submission || submission.status === "completed"],
            // The findings list replaces counting findings in the prose: a valid, complete list
            // without an open blocking finding. Every other qualifier stays.
            // An advisory run (no independent-review) has no list to judge; review_practice_missing already refuses it.
            ["findings_list_invalid", !reviewPracticeAssigned || findingsList?.valid === true],
            ["findings_list_incomplete", findingsList?.valid !== true || findingsList.complete],
            ["blocking_findings", findingsList?.valid !== true || findingsList.openBlocking.length === 0],
            ["assertions_failed", !(parsedReturn?.assertions_failed ?? []).length],
            ["unresolved_questions", !d.extractAskUserQuestions(result.output).length],
            ["needs_research", !d.extractNeedsResearch(result.output).length],
            ["requires_user_decision", !(parsedReturn?.requires_user_decision ?? []).some((entry:unknown)=>String(entry).trim().toLowerCase()!=="none")],
            ["review_input_changed", !p.reviewInput || JSON.stringify(p.reviewInput) === JSON.stringify(candidateReviewInput)],
        ];
        const checksRefusal = p.operatorCandidate ? operatorStateChecksDiagnostic({candidate:p.operatorCandidate,revision:afterRevision,sameTask:sameTaskNow(),native:backendUsed==='native',exclusive,verification:runtimeResult.verification}) : null;
        const wide = wideRegressionRequired(processState);
        const coverage = stage === "review" && wide && p.staticReviewRequirements
            ? retainedRegressionCoverage(processState.runtimeReceipts, p.staticReviewRequirements, p.taskId, afterRevision,
                p.sessionDir, p.scopeGlobs, s.getAcceptedUserInput?.(), p.inputArtifacts)
            : scopedRegressionCoverage(runtimeResult.verification);
        const canClose = (scope: string[]) => reviewMayClose({revision:afterRevision, scope, output:result.output,
            evidenceRef:runPath ?? undefined, declared:!!parsedReturn, wide, coverage});
        const parentRefusal = p.operatorCandidate?.worktree ? worktreeParentRefusal(p.operatorCandidate.worktree) : null;
        const candidateQualifiers: Array<[string, boolean]> = p.operatorCandidate ? [
            ...reviewQualifiers,
            [parentRefusal ?? "parent_revision", parentRefusal === null],
            ["not_review_stage", stage==='review'],
            ["not_same_task", sameTaskNow()],
            ["not_delivered", disposition.delivered&&result.exitCode===0],
            ["submission_incomplete", !result.specialistResultTool||submission?.status==='completed'],
            ["review_input_missing", !!p.reviewInput],
            ["verdict_not_affirmative", affirmativeReview],
            ["regression_not_closed", checksRefusal !== null || canClose(p.operatorCandidate.paths)],
            [checksRefusal ?? "runtime_checks", checksRefusal === null],
        ] : [];
        const failedQualifiers = [...new Set(candidateQualifiers.filter(([, ok]) => !ok).map(([code]) => code))];
        const candidateReady = !!p.operatorCandidate && failedQualifiers.length === 0;
        if (p.operatorCandidate && failedQualifiers.length) operatorStateVerification = { ...operatorStateVerification!, reason: failedQualifiers[0], failedQualifiers, nextStep: operatorStateNextStep(failedQualifiers[0]) };
        if(candidateReady&&p.operatorCandidate){
          try {
            const evidenceRef=persistOperatorStateProof({writer:d.artifacts.writeRunArtifact,sessionDir:p.sessionDir,runCount:state?.runCount??0,dispatchId:result.dispatchId||randomUUID(),record:{schema:'agent-fleet.operator-state-verification/v1',...p.operatorCandidate,taskId:p.taskId,checks:runtimeResult.verification.checks,manualAssertions:'not_automatically_proven'}});
            processState=recordChangeAuthors(noteProcessStage(processState,'acceptance',{worktree:p.operatorCandidate.worktree,evidenceRef,revision:afterRevision,revisionScopes:p.revisionScopes,changedFiles:p.operatorCandidate.paths,workOrigin:'operator-current-state'}),p.operatorCandidate.paths,OPERATOR_AUTHOR);
            operatorStateVerification={...operatorStateVerification!,status:'accepted',evidenceRef};
          } catch { operatorStateVerification={...operatorStateVerification!,reason:'evidence_readback_failed',failedQualifiers:['evidence_readback_failed'],nextStep:operatorStateNextStep('evidence_readback_failed')}; }
        }
		const revisionAvailable = [p.beforeRevision, afterRevision].every(revision => /^[a-f0-9]{64}$/.test(revision));
		const reviewRevisionStable = revisionAvailable && p.beforeRevision === afterRevision;
        const independentRuntimeRequired = processState.independentRuntimeRequired === true;
        const runtimeRequirements = p.requirements.filter(r => !!r.source && ["test", "code-grep"].includes(r.tag));
        const independentRuntimePassed = p.access.reviewMode === "run-checks" && backendUsed === "native" &&
            runtimeRequirements.some(r => r.tag === "test" && !!r.testCommand) &&
            runtimeRequirements.every(r => (!r.testCommand || independentEvidence.has(`${r.tag}:${r.testCommand}`)) &&
                (!r.compilerCommand || independentEvidence.has(`compilation:${r.compilerCommand}`)));
		if (stage === "review" && disposition.delivered && runPath) {
			const scopeToReview = operatorReviewState(processState, p.operatorCandidate).changedFiles;
			const reviewScope = checkScope(scopeToReview, p.scopeGlobs);
			const qualifies: Array<[string, boolean]> = [
				["writer_overlap", !reviewOverlapped],
				["revision_unavailable", revisionAvailable],
				["revision_changed", !revisionAvailable || reviewRevisionStable],
				...reviewQualifiers,
				["review_input_missing", !!p.reviewInput],
                ["independent_runtime_unverified", !independentRuntimeRequired || !reviewRevisionStable || selfAuthored.length > 0 || independentRuntimePassed],
				["not_same_task", sameTask],
				["operator_state_unproven", !p.operatorCandidate || operatorStateVerification?.status === "accepted"],
				["not_approved", affirmativeReview],
				["incomplete_scope", scopeToReview.length > 0 && reviewScope.outOfScope.length === 0],
			];
			const reasons = qualifies.filter(([, ok]) => !ok).map(([reason]) => reason);
			if (!reasons.length && !canClose(processState.changedFiles)) reasons.push("regression_not_closed");
			// The registered task files and declaration are comparable only against a
			// stable, same-task input. Neither the declaration nor command receipts
			// enumerate what the reviewer actually inspected or tests exercised.
			const comparableScope = sameTask && sameTaskNow() && !reviewOverlapped && reviewRevisionStable
				&& !!p.reviewInput && !reasons.includes("review_input_changed");
			const scopeDiagnostic = reasons.includes("incomplete_scope")
				? reviewScopeDiagnostic(comparableScope ? reviewScope.outOfScope.length : undefined) : undefined;
            let evidenceRef = runPath;
            if (!reasons.length && independentRuntimeRequired) {
                evidenceRef = d.artifacts.writeRunArtifact(`${key}-independent-review`, state?.runCount ?? 0, JSON.stringify({
                    schema: "agent-fleet.independent-runtime-review/v1", executor, taskId: p.taskId, dispatchId: result.dispatchId,
                    revision: afterRevision, reviewReport: runPath, runtimeChecks: [...independentEvidence.values()],
                }, null, 2), "evidence", randomUUID(), p.sessionDir);
                if (!evidenceRef) reasons.push("independent_runtime_unverified");
            }
			if (processState.integratedReview) {
				const owner = currentDurableLocalRole();
				if (!owner?.admit() || !p.integratedDigest || !result.specialistResultTool || submission?.status !== 'completed' ||
					p.parallel || backendUsed !== 'native' || submission.assertions_unproven.length || result.exitCode !== 0) {
					reasons.push('group_independent_result_missing');
				} else {
					try {
						const members = integratedMembers(readDurableAssignments(owner));
						const groupDigest = digest(JSON.stringify(members));
						if (groupDigest !== p.integratedDigest) reasons.push('group_assignments_changed');
						reasons.push(...groupReviewReasons(members, submission.evidence, processState.changedFiles, p.agent));
						if (!reasons.length) {
							({processState, evidenceRef} = verifyIntegratedResult(d, p, evidence, {
								owner, members, groupDigest, processState, priorEvidence: evidenceRef,
								executor, reads: submission.evidence, runtimeResult, cwd, sameTaskNow,
							}));
						}
					} catch (error) { reasons.push(error instanceof GroupReviewError ? error.message : 'group_verification_failed'); }
				}
			}
			reviewEvidence = { status: reasons.length ? "preliminary" : "final", scope: p.scopeGlobs, ...(wide ? {regressionCoverage: coverage} : {}), beforeRevision: p.beforeRevision, afterRevision, revisionScopes: p.revisionScopes, evidenceRef, reasons, ...(scopeDiagnostic ? { scopeDiagnostic } : {}), ...(selfAuthored.length ? { selfAuthored: { reviewer: executor, paths: selfAuthored } } : {}) };
		}
		// A declared plan must read back successfully; a refusal or unresolved
		// decision is not plan evidence. No declaration still permits a retained
		// nonempty plan return. The Hub cannot judge its semantic adequacy.
		const planProduced = stage !== "plan" || ((!submission || submission.status === "completed") && result.output.trim().length > 0
			&& runtimeResult.compatibility.hubAcceptanceStatus !== "deliverable_failed"
			&& !(parsedReturn?.requires_user_decision ?? []).some((entry: unknown) => String(entry).trim().toLowerCase() !== "none")
			&& d.extractNeedsResearch(result.output).length === 0 && d.extractAskUserQuestions(result.output).length === 0);
		if (stage && planProduced && (stage !== "review" || reviewEvidence?.status === "final") && disposition.delivered && result.exitCode === 0 && sameTask && runPath) {
			processState = noteProcessStage(processState, stage, { worktree:p.operatorCandidate?.worktree, evidenceRef: stage === "review" ? reviewEvidence!.evidenceRef : runPath, revision: afterRevision, revisionScopes: p.revisionScopes });
            if(stage === "review" && !tracking.writable) processState=retainReview(processState,candidateReviewInput,processState.integratedReview ? reviewEvidence!.evidenceRef : runPath,cwd,executor);
		}
        // An ineligible (self-authored) review is not review history either.
        if(stage === "review" && reviewPracticeAssigned && disposition.delivered && sameTask && runPath && p.reviewInput
            && !tracking.writable && !reviewOverlapped && reviewRevisionStable && !selfAuthored.length
            && JSON.stringify(p.reviewInput) === JSON.stringify(candidateReviewInput)){
            let baselineRef:string|null=null;
            try { if(p.reviewBaseline)baselineRef=d.artifacts.writeRunArtifact(key+"-review-baseline",state?.runCount??0,JSON.stringify(p.reviewBaseline),"returns",result.dispatchId,p.sessionDir)||null; }
            catch { /* Without a baseline the next round's comparison is incomplete; the open findings stay. */ }
            processState=retainReviewHistory(processState,p.reviewInput,runPath,baselineRef,cwd,executor,
                reviewFindings?{...(reviewFindings.verdict.valid&&reviewFindings.verdict.ledger?{ledger:reviewFindings.verdict.ledger}:{}),invalid:!reviewFindings.verdict.valid}:{});
            if(reviewFindings)reviewFindings.retained=true;
        }
		const planDeliverable = p.contract.files.map(file => file.path).find(path => /plan/i.test(path));
		if (isEditorRole(p.agent) && planDeliverable && runPath && authorizePlanStatusUpdate({ planPath: planDeliverable, allowedScope: p.scopeGlobs, evidenceRefs: [runPath] }).allowed && sameTask) {
			processState = noteProcessStage(processState, "plan", { evidenceRef: runPath, revision: afterRevision, revisionScopes: p.revisionScopes });
		}
        if (p.privateConfig && privateConfigVerification?.status === 'accepted' && 'evidenceRef' in privateConfigVerification && 'evidenceHash' in privateConfigVerification && 'reviewer' in privateConfigVerification) {
         processState.privateVerification = { origin: 'private-config-current-state', binding: structuredClone(p.privateConfig), revision: afterRevision,
          evidenceRef: privateConfigVerification.evidenceRef as string, evidenceHash: privateConfigVerification.evidenceHash as string, reviewer: privateConfigVerification.reviewer,
          overlap: tracking.overlapBaseline, classification: privateClassification(processState),
          receipts: anchored.map(r => ({ evidenceRef: r.check.evidenceRef, evidenceHash: r.evidenceHash })) };
        }
        const privateUse: PrivateProofUse = { cwd, taskId: d.noProgress.taskId(), sessionDir: s.getSessionDir(), declarationHash: privateDeclarationHash(s.getAssertions() as AcceptanceRequirement[], s.getAcceptedUserInput?.()), activeWriters: s.getActiveWritableDispatches() - (tracking.writable ? 1 : 0), overlap: s.getWritableOverlapCounter() };
		s.setProcessState?.(processState);
		processVerdict = evaluateProcessObligations(processState, { writable: tracking.writable || stage !== null, t2Accepted: !p.privateConfig && !p.operatorCandidate && runtimeResult.acceptance.accepted, currentRevision: stageRevision, ...(p.privateConfig ? { privateUse } : {}) });
		runtimeResult.process = processVerdict;
		if (!processVerdict.accepted) {
			runtimeResult.acceptance = { status: "not_accepted", accepted: false, reasons: [...new Set([...runtimeResult.acceptance.reasons, ...Object.entries(processVerdict.obligations).filter(([, value]) => value.status === "open" || value.status === "unverified").map(([name]) => `process_${name}_open`)])] };
			if (runtimeResult.compatibility.hubAcceptanceStatus !== "deliverable_failed") runtimeResult.compatibility = { hubAcceptanceStatus: "needs_verification", flowStatus: "rejected" };
		}
		s.persistProcessVerdict?.(processState, processVerdict);
		if (s.processBlock?.()) {
			runtimeResult.acceptance = { status: "not_accepted", accepted: false, reasons: [...new Set([...runtimeResult.acceptance.reasons, s.processBlock()!.reason])] };
			runtimeResult.compatibility = { hubAcceptanceStatus: "needs_verification", flowStatus: "rejected" };
		}
	}
	return { runtimeResult, checkDiagnostics, privateConfigVerification, processVerdict, reviewEvidence, operatorStateVerification, reviewFindings };
}

export type DispatchDecision = ReturnType<typeof decideDispatch>;

/** What the Hub made of a reviewer's findings list. `askAgain`: the first invalid list in a row; the operator asks once more. */
export interface ReviewFindingsOutcome { verdict: ReviewVerdict; mode: "first" | "follow-up"; source: "submit_result" | "block" | null; askAgain: boolean; comparison: { complete: boolean; reason?: string; changes: number } | null; retained?: boolean }

/** Evaluates the list against the round the reviewer was given: the same previous list, the same comparison. */
/** `currentVersion`: the task's findings list version when the reviewer finished (review-continuity.ts ledgerVersion). */
export function decideReviewFindings(round: ReviewRound, input: ReviewInput, submission: unknown, output: string, invalidBefore: number, currentVersion = round.version): ReviewFindingsOutcome {
	const extracted = extractReviewReport({ submitted: submission, output });
	const prior = round.prior;
	const comparison = round.comparison ? { complete: round.comparison.complete, ...(round.comparison.reason ? { reason: round.comparison.reason } : {}), changes: round.comparison.changes.length } : null;
	// Another review changed the list while this reviewer worked: its statuses answer an older version.
	if (currentVersion !== round.version) {
		const openBlocking = (prior?.findings ?? []).filter(item => item.status === "open" && item.disposition === "blocking").map(item => item.id);
		return { mode: round.mode, source: extracted?.source ?? null, askAgain: invalidBefore === 0, comparison,
			verdict: { valid: false, complete: false, problems: [{ kind: "stale_list", detail: `another review changed the findings list (version ${round.version} → ${currentVersion}) while this reviewer worked` }], ledger: prior, accepted: [], toHuman: [], openBlocking, passes: false } };
	}
	const verdict = evaluateReviewReport({
		prior, report: extracted ? extracted.raw : { missing: true }, requirements: round.requirements,
		binding: { taskId: input.taskId, baseRevision: prior?.binding.revision ?? null, revision: input.scopeRevision, scope: input.scope, requirementsVersion: input.requirementsVersion ?? "" },
		changes: round.comparison?.changes ?? null, comparisonComplete: round.comparison?.complete, fresh: round.mode === "first",
	});
	if (!extracted) verdict.problems = [{ kind: "malformed_report", detail: "no findings list was returned" }];
	return { verdict, mode: round.mode, source: extracted?.source ?? null, askAgain: !verdict.valid && invalidBefore === 0, comparison };
}

export function recordDispatchRecoveryEvidence(d: DispatchExecutorDeps, p: PreparedDispatch, result: DispatchResult, evidence: DispatchEvidence, receipts: DispatchReceipts, decision: DispatchDecision, cwd: string): void {
	const { sameTask, disposition, afterRevision, changes, readback, isSourceReview, observation, protocolEvidencePath, runPath } = evidence;
	const { reviewOverlapped } = receipts;
	const { reviewEvidence, runtimeResult } = decision;
    if (sameTask && result.dispatchId && !disposition.pending) {
        // T2/F3: use the canonical wrapper identity so production reconcile can match.
        // Previously this wrote raw p.agent while the wrapper used canonical([cwd, actor]).
        d.noProgress.recordDispatchEvidence({
            dispatchId: result.dispatchId, taskId: p.taskId, executor: canonicalExecutor(cwd, p.agent), revision: afterRevision, revisionScopes: p.revisionScopes,
            changedScope: changes.attribution === 'certain' ? changes.paths : [], readback,
            concurrentWriters: isSourceReview ? reviewOverlapped : observation?.concurrentWritableOverlap ?? true,
            effectsRef: protocolEvidencePath ?? undefined,
            completed: disposition.delivered && result.exitCode === 0,
            // A nonblocking review (the reconcile contract) approves with zero blocking findings;
            // whether it also lists suggestions is irrelevant.
            blockingFindings: isSourceReview && reviewEvidence?.reasons.every(reason => reason === "incomplete_scope") ? 0 : -1,
            coveredScope: isReviewPersona(p.agent) && result.exitCode === 0 ? d.noProgress.reviewCoverage(p.taskId).filter(path => checkScope([path], p.scopeGlobs).outOfScope.length === 0) : [],
            edited: p.beforeRevision !== afterRevision || !!observation && (observation.skipped || observation.paths.length > 0),
            evidenceRef: runPath ?? '', openRequirements: runtimeResult.verification.requirements.filter(r => r.status !== 'passed').map(r => r.id),
        });
    }
}

export function summarizeDispatchOutcome(d: DispatchExecutorDeps, p: PreparedDispatch, result: DispatchResult, evidence: DispatchEvidence, decision: DispatchDecision) {
	const { runtimeResult, reviewEvidence, processVerdict } = decision;
	const { submission, parsedReturn, protocolDiagnostic, executionStatus, disposition } = evidence;
	const checkpoint = p.access.reviewMode === "run-checks" || !!p.integratedDigest;
	const checkpointAccepted = checkpoint && reviewEvidence?.status === "final" && processVerdict?.accepted === true;
	const accepted = checkpoint ? checkpointAccepted : !p.operatorCandidate && runtimeResult.acceptance.accepted;
	const acceptanceStatus = checkpointAccepted ? "accepted" : checkpoint && runtimeResult.acceptance.accepted ? "needs_verification" : runtimeResult.compatibility.hubAcceptanceStatus;
	const questions = [...new Set([...d.extractAskUserQuestions(result.output), ...(submission?.requires_user_decision ?? []).filter(question => question.trim().toLowerCase() !== "none")])];
	const contractGap = acceptanceStatus === "deliverable_failed" ? "missing_deliverable" : !parsedReturn && questions.length ? "missing_structured_return" : null;
	const blockedOnUser = questions.length > 0 && !protocolDiagnostic && executionStatus === "completed";
	const status = protocolDiagnostic ? "tool_protocol_error" : blockedOnUser ? "blocked_on_user" : accepted ? "accepted" : executionStatus === "completed" && (runtimeResult.verification.status === "failed" || acceptanceStatus === "deliverable_failed") ? "verification_failed" : executionStatus === "completed" ? "completed_unverified" : disposition.status;
	return { accepted, acceptanceStatus, questions, contractGap, blockedOnUser, status };
}

export type DispatchOutcome = ReturnType<typeof summarizeDispatchOutcome>;

interface IntegratedReviewInput {
	owner: DurableLocalRoleCall;
	members: DurableAssignment[];
	groupDigest: string;
	processState: ProcessObligationState;
	priorEvidence: string;
	executor: string;
	reads: NonNullable<DispatchEvidence['submission']>['evidence'];
	runtimeResult: RuntimeResult;
	cwd: string;
	sameTaskNow(): boolean;
}

function verifyIntegratedResult(d: DispatchExecutorDeps, p: PreparedDispatch, evidence: DispatchEvidence, input: IntegratedReviewInput) {
	const {owner, members, groupDigest, processState, priorEvidence, executor, reads, runtimeResult, cwd, sameTaskNow} = input;
	const {checks,afterRevision,readback,key} = evidence;
	const runCount = evidence.state?.runCount ?? 0;
	const paths = processState.changedFiles;
	const defaultContract = !d.state.getAssertions().length;
	const requirements = p.staticReviewRequirements ?? p.requirements;
	const checked = defaultContract ? [minimalChangeRequirement()] : requirements;
	let verification = checks;
	let command: string[] | undefined;
	if (defaultContract) {
		command = verifyGroupDiff(cwd,paths,members);
	} else {
		const declarationHash = receiptDeclarationHash(checked, p.scopeGlobs, d.state.getAcceptedUserInput?.(), p.inputArtifacts);
		verification = [...checks, ...staticReviewChecks(processState.runtimeReceipts, {taskId:p.taskId, sessionDir:p.sessionDir, scope:p.scopeGlobs, declarationHash}, afterRevision)];
		const validated = evaluateRuntimeChecks({task: {id:p.taskId,current:sameTaskNow(),beforeRevision:p.beforeRevision,afterRevision}, requirements:checked, checks:verification});
		if (!checked.length || d.state.getAssertions().some(a => !checked.some(r => r.id === a.id)) || validated.requirements.some(r => r.status !== 'passed')) throw new GroupReviewError('group_declared_checks_missing');
	}
	if (!sameTaskNow() || !owner.admit() || afterRevision !== revisionOf(cwd,p.revisionScopes)) throw new GroupReviewError('group_revision_changed');
	const serialized = JSON.stringify({schema:'agent-fleet.integrated-review/v1',taskId:p.taskId,revision:afterRevision,executor,groupDigest,members,reviewReport:priorEvidence,
		reads, verification:defaultContract ? {command:command!,exitCode:0,inspectedRevision:afterRevision} : verification});
	const reportPath = d.artifacts.writeRunArtifact(key+'-integrated-review',runCount,serialized,'evidence',randomUUID(),p.sessionDir);
	const reportHash = integratedReportHash(p.sessionDir, reportPath);
	if (reportHash !== digest(serialized)) throw new GroupReviewError('group_report_readback_failed');
	if (defaultContract) verification = [...verification, {producer:'runtime', command:command!,exitCode:0,inspectedRevision:afterRevision,evidenceRef:reportPath,taskId:p.taskId,requirementIds:['AF-MIN-CHANGE']}];
	const aggregate = buildRuntimeResult({task:{id:p.taskId,current:sameTaskNow(),beforeRevision:p.beforeRevision,afterRevision},
		execution:runtimeResult.execution, changes:{status:'changed',paths,attribution:'certain'},requirements:checked,deliverables:readback,checks:verification,evidenceRefs:[reportPath]});
	if (!aggregate.acceptance.accepted) throw new GroupReviewError('group_runtime_verification_failed');
	Object.assign(runtimeResult, aggregate);
	const {agentDirectory,project,hubSession,taskId,cwd:worktree} = owner;
	const integratedReview = {proof:{owner:{agentDirectory,project,hubSession,taskId,cwd:worktree},
		groupDigest,revision:afterRevision,sessionDir:p.sessionDir,reportPath,reportHash}};

	return {processState:noteProcessStage({...processState,integratedReview},'acceptance',{revision:afterRevision,evidenceRef:reportPath,revisionScopes:p.revisionScopes}), evidenceRef:reportPath};
}
