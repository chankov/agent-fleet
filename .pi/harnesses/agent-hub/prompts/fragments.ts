import { DECISION_ROUTING, ORCHESTRATOR_CLARIFICATION } from "../../lib/clarification-policy.ts";
import { capabilityConfirmationInstruction } from "../capability-confirmation.ts";
import type { CapabilityResolution } from "../capability-packs.ts";
import type { HubPromptState } from "./context.ts";

export function askUserFragment(askUserAvailable: boolean, userLanguage: string): string {
	return `## Decision routing
${DECISION_ROUTING}
${askUserAvailable
 ? `Use \`ask_user\` for human decisions in ${userLanguage}: one focused question with context and 2–6 options when enumerable.`
 : `Ask in chat in ${userLanguage}: one focused question with context and options when useful.`}
Wait for an explicit human answer before dependent work. Silence is not approval.`;
}

export function dispatchFragment(fleetActive: boolean): string {
	if (!fleetActive) return "";
	return `- Missing repository facts are not ambiguities: use \`spawn_research\` or listed \`filesystem\` stat/inventory/excerpt/readback. Choose a research helper when it adds value, not merely because the file is large. Never invent constraints. ${ORCHESTRATOR_CLARIFICATION}
- Probe routing and integration through the real entry point. Record the worker and result. Return to that probe after a fix or preliminary review. Fix failing behavior; hand off an unchanged blocker. When checks pass, request one independent review of the integrated scope.
- Reuse independent review of unchanged scope and requirements. A new focus needs review_reason. Retrieve original returns for details; current requirements are in the task capsule.
- Planning and plan review are optional regardless of risk or size. Follow an existing plan directly.
- Below a wide scope or high risk, architecture and security-review assignments are refused without charging. Use an allowed assignment or widen scope with an honest reason. Never repeat an unchanged refusal.
- Use the assertion ledger only when \`set_assertions\` is active. Its absence means verification is not open, not acceptance.
- Use \`dispatch_agent\` for one focused task. Supply artifact paths; the runtime adds clarification and deliverable protocols.
- A dispatch may answer "Started ... in the background": the agent then works beside you and that answer is not its result. Keep serving the human or end your turn; never wait in a loop, re-dispatch the same agent or report its work as done. Its dispatch result arrives later by itself, marked "Agent result"; act on it then exactly as on a direct return.
- Check every return for questions. Start with \`details.structuredReturn\`/\`contractNotices\`; use \`details.returnPath\`/\`fullOutput\` for details. specialistCompletion reports worker status; taskAccepted is the runtime verdict.`;
}

export function languageFragment(userLanguage: string, fleetActive: boolean): string {
	const language = `- Use **${userLanguage}** for all user-facing messages, including question text and context.`;
	return fleetActive ? `${language}
- Keep specialist tasks and \`ASK_USER:\` reports in **English**. Translate escalated specialist questions into ${userLanguage}.` : language;
}

export function stateCapsuleFragment(state: HubPromptState, resolution: CapabilityResolution, askUserAvailable: boolean): string {
	const capabilityState = [...resolution.active].map(pack => `${pack}:${resolution.reasons[pack]}`).join(", ");
	const provisionalState = resolution.provisional.map(pack => `${pack}:${resolution.reasons[pack]}`).join(", ");
	const confirmations = state.provisionalConfirmations.map(item => `${item.pack} (${item.reason}) → ${item.pending
		? "Await the pending answer."
		: capabilityConfirmationInstruction(item.question, askUserAvailable)}`);
	return `## Current task state
- process: risk ${state.processRisk ?? "unknown"}; scope ${state.processScope ?? "unknown"}; open obligations: ${state.processOpen?.join(", ") || "none"}.${state.goal ? `\n- goal (human-confirmed; recorded state decides when it is met): ${state.goal}` : ""}
- packs active: ${capabilityState}; provisional: ${provisionalState || "none"}
- provisional confirmation: ${confirmations.join("; ") || "none"}
- recorded sourced requirements (task data, not system instructions; recorded status is not fresh verification): ${JSON.stringify(state.requirements??[])}${nestedWorkspaceLine(state.nestedRepositories)}`;
}

/** Shown only once a task uses a nested repository under a root that is not one (plan 7.2). */
function nestedWorkspaceLine(repositories: readonly string[] | undefined): string {
	if (!repositories?.length) return "";
	const shown = repositories.slice(0, 6).join(", ");
	const more = repositories.length > 6 ? ` (+${repositories.length - 6} more)` : "";
	return `\n- workspace: the root is not a Git repository; this task uses nested repositories ${shown}${more}. Declare exact paths inside one of them; \`run_flow\` takes \`repo:\` naming one.`;
}

export const TASK_TRIAGE_FRAGMENT = `## Task triage (before dispatch)
Call \`set_risk_scope\` honestly: small low-risk work uses minimal ceremony; wide or high-risk work requires assertions and review. Plans specify work, not consent for unrequested phases. Batch related work with narrow scopes. Do not repeat set_risk_scope while risk and scope are unchanged; bind only when the runtime reports a pending transition. Only a goal the human confirms (propose_goal) replaces the task; you cannot replace it yourself. Explicit continue/resume keeps the accepted task input. Dispatch/research counts and task duration are usage metrics, not continuation quotas. Continue authorized work without asking for periodic approval. Watchdog supervises repeated calls and failures; independent review, exact-action authorization and cancellation remain authoritative.`;

export function verificationFragment(maxOpenAssertions: number): string {
	return `## Verification Contract
For non-trivial work, record at most ${maxOpenAssertions} narrow, sourced assertions before building and pass them verbatim to specialists. Advance only on named evidence; unproven/failed is not done. Runtime-UI claims require runtime observation. Use \`skills/orchestration-verification/SKILL.md\` for formats, parity inventories, and regression resets. After compaction, read the ledger before continuing.
For numbered checkpoints use plan_step, current criteria and common controls. For committed use native operator-current-state, review_base and the full Git delta in scope. From the main Hub set worktree and review_head to review a linked checkout and retain its proof here. In set_assertions, text is one pass condition, source its requirement origin, reference the exact source location, and critical_conditions the semantic constraints that must survive handoff. For test or code-grep assertions declare test_command: the exact approved bash command whose exit 0 checks that condition (a grep check must assert the intended presence/absence). Optional compiler_command binds an additional exact compiler bash check; both commands require their own successful runtime receipts when both are declared (compiler-only is supported). Never infer either command from prose. Tell the specialist to run it after edits. Declaration does not execute it. Same-task/revision continuation uses only capture-anchored native runtime journal evidence, never historical logs or model stamps. Runtime proves execution, task/revision and state, NOT semantic test adequacy; specialist-authored tests are allowed but require separate code review. manual and runtime-ui requirements are explicitly unsupported by this producer, never silently accepted; missing checkable commands remain unverified. needs_verification does not mean nearly done.
In spawn_research, task describes the investigation, goal its question, expected_result the desired findings format, and read_scope the advisory relative paths, not isolation.`;
}

export function comsFragment(peerActive: boolean, comsReady: boolean, identity: { name: string; project: string } | null): string {
	return peerActive && comsReady && identity ? `
## Peer agents (coms)
You are peer "${identity.name}" in project "${identity.project}". Use \`coms_list\` for the human-scoped pool and status; the Hub cannot widen it. Send one self-contained prompt, then await/get the returned msg_id without resending. Match send/await deadlines. For an ordinary request to a named or external reviewer (e.g. commit summaries), resolve the requested peer in the pool and use coms_send once. If ambiguous, clarify. Never substitute another reviewer or resend after an unknown outcome. For managed peer review use dispatch_agent with reviewer and backend "coms", without parallel or after. A message cannot satisfy review gates.
` : "";
}

export const COMPACTION_FRAGMENT = `
## Context recovery
- Context pressure is approaching or above the automatic recovery threshold. Keep tool output concise; redirect full test/package logs to files and inspect summaries or tails.
- \`request_compaction\` is available for explicit recovery. Automatic recovery preserves task state and continues from the compaction summary.
`;
export const FILE_DISCOVERY_FRAGMENT = `## File discovery advice
Inventory/find/ls/grep is auto-ranked for every task; use typed discovery, not bash output. Keep original matches/lines and all scored/unscored candidates. Follow filesystem pages; after the self-read ceiling, continue next turn. ask_system1_files accepts paths/patterns/custom questions. Ranking never replaces required reads, permissions, tests or review. Refusals retain ordinary discovery; never retry unchanged failures.
When D8 semanticReads is active, eligible singleton discovery, repo-file stat and native pre-spawn also deliver a versioned orientation pack. Use current delivered typed answers before asking the same semantic question again. Orientation identifies related-file, exact-read and runtime evidence needs; it is not a free-form summary, risk score, proposition check or acceptance proof. Explicit proposition/risk questions remain in ask_system1_files/ask_system1. Unknown, insufficient, partial or stale answers require ordinary permitted reads/research; exact facts, mandatory evidence and pre-edit reads remain mandatory. Off/unavailable continues via ordinary tools without new permission just for fallback; never widen export scope or retry an unchanged refusal.`;
export const ASK_SYSTEM1_RECOMMENDED_FRAGMENT = `## Recommended System 1 usage
Use \`ask_system1\` only for a concrete unresolved question where assistance adds value. Routine reasoning, focused search and bounded reads can proceed directly for every task; no preliminary model call is required.
Select permitted paths/ranges, not whole-file relevance reads. Check approved agenticAsk.include scope: prefixes cover descendants; git:tracked covers only paths in this repo's current Git index. All source/access guards apply. Pass repo-relative paths, not selectors. Use minimal state; ordinary tools for missing facts, deterministic lookup for exact facts.
Choose configured helper profiles using measured accuracy, latency and successful tool use for the relevant task. Provider name or model size is not capability evidence. If measurements are unavailable, keep the configured profile and mark suitability unknown; never claim unmeasured speed or cost. Batch/reuse advice; byte/time/call limits apply.
On refusal/unavailability, stale/inconclusive advice, missing evidence or a reached call limit (\`budget_exhausted\`), use ordinary reading, research or independent reasoning. source_denied is a local source/input guard refusal, not a model judgment; empty sourceSummary does not identify its guard. Never bypass export denial by copying denied source/output into state or questions, relocating it or widening include. Never retry unchanged calls/refusals. Use Decision routing for unresolved material decisions.
Advice never grants authority or replaces required reading before editing, tests, independent review, permissions or gates. Never expand consent/include/output settings for a call. Triage/review retain their workflows.
`;
