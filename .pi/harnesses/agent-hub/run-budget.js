// Usage accounting and task-tier policy. Dispatch/research counts and task/turn
// duration are observable, never continuation quotas. Individual child deadlines,
// cancellation and context recycling still bound a physical run.

// Task tiers — the dispatcher's complexity triage, child deadlines and delegation.
// Unset/junk tier is treated as DEFAULT_TASK_TIER (`small`).
export const TASK_TIERS = ["trivial", "small", "feature", "project"];
// The tier ASSUMED when the dispatcher never called set_task_tier. It is
// deliberately not the middle of the range: the tier is task-scoped, so a skipped
// triage latches for the whole task, and skipped triage is exactly the case where
// the dispatcher was not thinking about proportionality. Assuming `feature` there
// unlocked planner/plan-reviewer/security-auditor, loosened the review cap, and
// handed out the full feature envelope — the over-apparatus failure mode, granted
// by forgetting a tool call. Assuming `small` costs an explicit escalation (with a
// reason) when the work really is bigger, which is the cheap direction to be wrong in.
export const DEFAULT_TASK_TIER = "small";

/** "Small", " TRIVIAL " → canonical tier name, or null when unrecognized. */
export function normalizeTaskTier(value) {
	const v = String(value ?? "").trim().toLowerCase();
	return TASK_TIERS.includes(v) ? v : null;
}

// Session-recycle context threshold (percent, measured over input+cacheRead+
// cacheWrite): beyond this, resuming the specialist session mostly re-bills
// stale context, so a fresh session is cheaper than the memory is worth.
export const RECYCLE_CONTEXT_PCT = 60;

// Hard ceiling: at or past a full window the accumulated session no longer
// fits, so no threshold override may keep it alive. Session 1 of the
// post-mortem logged 315% → 176% → 100% while the configured threshold was
// still being consulted as if it were advisory.
export const HARD_RECYCLE_CONTEXT_PCT = 100;

// Session recycling, delegation and the specialist's run bound no longer depend on the task tier
// (2026-11-30, PLAN-goal-led-autonomy tasks 4 and 5): a specialist's session is recycled after this
// many runs (or by context, see shouldRecycleSession), delegation is always available within its own
// caps (helpers.ts: 4 helpers, depth 1), and no specialist, research helper or delegate has a turn
// deadline. The watchdog stops one after DEFAULT_WATCHDOG_SILENCE_MS without observed activity
// (silence-clock.ts, spawn.ts); `watchdog-silence-min` changes the threshold, nothing turns it off.
export const SPECIALIST_RECYCLE_RUNS = 5;
export const DEFAULT_WATCHDOG_SILENCE_MS = 15 * 60_000;

/** Overrides may only lower the recycle run count and set the silence threshold. Legacy quota and deadline overrides are ignored. */
export function resolveTurnBudget(_tier, overrides = {}) {
	const recycle = overrides.recycleRuns;
	return {
		recycleRuns: recycle === undefined || recycle === null ? SPECIALIST_RECYCLE_RUNS : Math.min(SPECIALIST_RECYCLE_RUNS, recycle),
		delegation: true,
		silenceMs: Number.isSafeInteger(overrides.watchdogSilenceMs) && overrides.watchdogSilenceMs > 0 ? overrides.watchdogSilenceMs : DEFAULT_WATCHDOG_SILENCE_MS,
	};
}

/**
 * Recycle the specialist's accumulated session before this run? True when the
 * session already served `recycleRuns` runs, its context reached a full window
 * (HARD_RECYCLE_CONTEXT_PCT, not overridable), or it passed the configured
 * RECYCLE_CONTEXT_PCT — resuming past any of those mostly re-bills stale
 * context on every subsequent model call.
 */
export function shouldRecycleSession(runsSinceFresh, contextPct, budget, thresholdPct = RECYCLE_CONTEXT_PCT) {
	if (runsSinceFresh <= 0) return false;
	if (contextPct >= HARD_RECYCLE_CONTEXT_PCT) return true;
	if (budget.recycleRuns != null && runsSinceFresh >= budget.recycleRuns) return true;
	return contextPct >= thresholdPct;
}

/**
 * The one case recycling cannot fix: a *fresh* session already measured over a
 * full window means a single run overflowed on its own, so there is no
 * accumulated history to drop. Either `contextWindow` is wrong for that
 * provider or the run genuinely ran over — both need a human, not a retry.
 * Returns the diagnostic line, or null when recycling covers the situation.
 */
export function contextOverflowDiagnostic(runsSinceFresh, contextPct, { agent = "agent", model = "unknown model" } = {}) {
	if (runsSinceFresh > 0) return null;
	if (!(contextPct >= HARD_RECYCLE_CONTEXT_PCT)) return null;
	return (
		`⚠ ${agent} measured ${Math.round(contextPct)}% context on a fresh session (${model}) — ` +
		"recycling cannot help, one run overflowed the window on its own. Either the resolved " +
		"contextWindow is wrong for this provider or the run genuinely ran over: check the model's " +
		"declared window and narrow the task's inputs."
	);
}

/** One-line usage chip: "Tier: small · 1 disp · 0 res · task 4 disp". Counts, never quotas.
 * @param {{dispatches: number, research: number}} counters this turn
 * @param {string|null} [tier]
 * @param {{dispatches: number}|null} [task] counts for the whole task
 */
export function budgetStatusLine(counters, tier = null, task = null) {
	const taskSuffix = task ? ` · task ${task.dispatches} disp` : "";
	return `Tier: ${tier || DEFAULT_TASK_TIER} · ${counters.dispatches} disp · ${counters.research} res${taskSuffix}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Tier ratchet (the tier is TASK-scoped, not turn-scoped)
// ─────────────────────────────────────────────────────────────────────────────
//
// Turn-scoped tiers cannot bind on a steered run: every follow-up message reset
// the tier to null, the next dispatch re-assumed `feature`, and a two-word
// correction ("no, only the one line") bought six fresh dispatches. Worse, the
// reset direction was always upward — nobody re-declares `trivial` after a
// steering message, so the effective tier drifted to the ceiling.
//
// The tier now survives the turn and moves by ratchet: DOWN is free (cheap and
// self-limiting), UP costs an explicit reason that is recorded and shown. Only
// an explicit new task (`set_task_tier` with `new_task: true`) clears it.

export const TIER_RANK = { trivial: 0, small: 1, feature: 2, project: 3 };

/**
 * Move the task tier from `current` to `next`.
 * Returns { ok, tier, escalated, reason, message }: `tier` is always the tier
 * that should be in force afterwards, so a refused escalation keeps the old one.
 */
export function applyTierChange(current, next, reason = "") {
	const target = normalizeTaskTier(next);
	if (!target) {
		return {
			ok: false,
			tier: current ?? null,
			escalated: false,
			reason: "unknown_tier",
			message: `Unknown tier "${next}" — expected one of: ${TASK_TIERS.join(", ")}. ` +
				`Tier unchanged (${current ?? "unset"}).`,
		};
	}
	const from = normalizeTaskTier(current);
	if (!from) {
		return { ok: true, tier: target, escalated: false, reason: "initial", message: `Task tier: ${target}.` };
	}
	if (TIER_RANK[target] <= TIER_RANK[from]) {
		return {
			ok: true,
			tier: target,
			escalated: false,
			reason: TIER_RANK[target] === TIER_RANK[from] ? "unchanged" : "lowered",
			message: `Task tier: ${from} → ${target}.`,
		};
	}
	if (!String(reason || "").trim()) {
		return {
			ok: false,
			tier: from,
			escalated: false,
			reason: "raise_without_reason",
			message: `⚠ Tier escalation ${from} → ${target} refused: raising the tier needs an explicit ` +
				"`reason` naming what the ask turned out to contain that the lower tier does not cover. " +
				`Tier stays ${from}. Lowering the tier never needs a reason.`,
		};
	}
	return {
		ok: true,
		tier: target,
		escalated: true,
		reason: "raised",
		message: `⚠ Task tier ESCALATED ${from} → ${target}: ${String(reason).trim()}`,
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Task clock — active time is visible accounting, never a continuation quota
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ACTIVE milliseconds in one turn: wall clock minus the time the human was away.
 * A lunch break, an overnight pause or a long `ask_user` answer is not fleet work,
 * so the reported task duration excludes it.
 */
export function turnActiveMs(turnStartedAt, now, askUserWaitMs = 0) {
	if (!turnStartedAt) return 0;
	return Math.max(0, now - turnStartedAt - Math.max(0, askUserWaitMs || 0));
}

/** A serializable, deterministic task clock. `active` is authoritative. */
export function createTaskClock() {
	return { active: false, accumulatedMs: 0, turnStartedAt: 0, askUserWaitMs: 0 };
}

/**
 * Open a task turn. A still-open prior interval is closed first as defensive
 * recovery for a missing end event; normal turns are closed by agent_end.
 */
export function openTaskClock(clock, now) {
	const base = clock?.active ? closeTaskClock(clock, now) : { ...createTaskClock(), ...clock };
	return { ...base, active: true, turnStartedAt: now, askUserWaitMs: 0 };
}

/** Add a completed ask_user wait to the currently open turn. */
export function addTaskClockWait(clock, waitMs) {
	if (!clock?.active) return { ...createTaskClock(), ...clock };
	return {
		...clock,
		askUserWaitMs: Math.max(0, clock.askUserWaitMs || 0) + Math.max(0, waitMs || 0),
	};
}

/** Finished turns plus the open turn, excluding completed and in-flight waits. */
export function taskClockElapsedMs(clock, now, openWaitMs = 0) {
	if (!clock) return 0;
	const accumulated = Math.max(0, clock.accumulatedMs || 0);
	if (!clock.active) return accumulated;
	return accumulated + turnActiveMs(
		clock.turnStartedAt,
		now,
		Math.max(0, clock.askUserWaitMs || 0) + Math.max(0, openWaitMs || 0),
	);
}

/** Close the current turn once. Repeated closes are no-ops. */
export function closeTaskClock(clock, now) {
	const base = { ...createTaskClock(), ...clock };
	if (!base.active) return base;
	return {
		active: false,
		accumulatedMs: taskClockElapsedMs(base, now),
		turnStartedAt: 0,
		askUserWaitMs: 0,
	};
}

/**
 * Open a fresh task window. During an active turn, the new task begins at the
 * reset instant; between turns, no timestamp is carried into the next task.
 */
export function resetTaskClock(clock, now) {
	const active = clock?.active === true;
	return {
		active,
		accumulatedMs: 0,
		turnStartedAt: active ? now : 0,
		askUserWaitMs: 0,
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Heavy practice gate (B3) — the apparatus follows the declared scope and risk
// ─────────────────────────────────────────────────────────────────────────────
//
// "A trivial ask gets one specialist" was prose in the system prompt, and prose
// lost: a one-line Azure permission change was routed through planner →
// plan-reviewer → security-auditor and grew a 1216-line plan. A heavy practice
// opens a pipeline (plans, reviews, findings that ratchet back into the plan), so
// it is refused in code unless the task's declared scope is wide or its risk high.
// Until 2026-11-30 the task tier decided this; the tier is a model label and no
// longer sizes the process (PHILOSOPHY.md, Proportionality).

// Roles replaced personas (PLAN-11-01): weight now comes from the practices an
// assignment opens, and the only reviewer is the `reviewer` role.
export const HEAVY_PRACTICES = ["architecture"];
export const HEAVY_REVIEW_PRACTICES = ["security"];
export const REVIEW_PERSONAS = ["reviewer"];

/**
 * Refuse a heavy practice unless the task's declared scope is wide or its risk is
 * high. Returns null when allowed, else { reason, message }.
 */
export function checkScopePersonaGate(process, persona, practices = []) {
	const scope = process?.scope ?? "unknown", risk = process?.risk ?? "unknown";
	if (scope === "wide" || risk === "high") return null;
	const name = basePersonaName(persona);
	const ids = (practices || []).map(id => String(id).trim().toLowerCase());
	const heavy = ids.filter(id => HEAVY_PRACTICES.includes(id) || (name === "reviewer" && HEAVY_REVIEW_PRACTICES.includes(id)));
	if (!heavy.length) return null;
	const label = `${name} with ${heavy.join(", ")}`;
	return {
		reason: "scope_persona_gate",
		message: `⚠ ${label} needs a wide scope or a high risk; this task is declared scope ${scope}, risk ${risk}. This dispatch was NOT counted against any budget.\n` +
			`Below that the apparatus is one specialist plus its own evidence: no planning pipeline, no plan review, ` +
			`no separate audit pass. Each of those opens a document/finding loop whose output then has to be executed and re-reviewed.\n` +
			`Either dispatch the assignment that does the actual work (an editor with implementation, testing or ` +
			`documentation, or a reviewer with independent-review), or — if the work really is wide or risky — call set_task_tier ` +
			`with scope "wide" (or risk "high") and a reason naming what it turned out to contain. Do not widen the scope merely to unlock a practice.`,
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Review finding budget (B6) — a review is a gate, and a gate has a size
// ─────────────────────────────────────────────────────────────────────────────
//
// Unbounded review authority is a ratchet: every round produced new blocking
// findings, each finding added an invariant to the plan, and the enlarged plan
// justified another round. PLAN37 recorded P37-001…011, R37-IMM-001 and six
// script-review remediations — none of which the user asked for. The cap is on
// BLOCKING findings only; everything else still gets reported, just not as a gate.

export const BLOCKING_FINDING_CAPS = { trivial: 1, small: 2, feature: 5, project: null };

// Review rounds are observable, never a continuation quota; independent review
// evidence is unchanged.

/** Blocking-finding cap for a tier; null = uncapped (project / unset tier). */
export function blockingFindingCap(tier) {
	const t = normalizeTaskTier(tier);
	if (!t) return null;
	return BLOCKING_FINDING_CAPS[t] ?? null;
}

/** Is this a review persona (gets the finding-budget clause)? */
/** Reserved infix of a parallel persona instance: builder--p2 ... builder--p16. */
export const PARALLEL_INSTANCE_INFIX = "--p";

/** The instance name for slot n (2..16) of a persona. */
export function parallelInstanceName(persona, n) {
	return `${String(persona || "").trim().toLowerCase()}${PARALLEL_INSTANCE_INFIX}${n}`;
}

/**
 * The persona a parallel instance was cloned from; any other name is returned
 * normalized. Role rules use it so an instance keeps the base persona's review
 * meaning and tier gates. Agent keys are slugs, so the instance marker is the
 * reserved `--p<n>` suffix rather than a plain `-<n>` that a real name may use.
 */
export function basePersonaName(persona) {
	const name = String(persona || "").trim().toLowerCase();
	const match = /^(.+)--p([2-9]|1[0-6])$/.exec(name);
	return match ? match[1] : name;
}

export function isReviewPersona(persona) {
	return REVIEW_PERSONAS.includes(basePersonaName(persona));
}

/**
 * The finding-budget clause appended to a review persona's task text.
 * Returns null when the persona is not a reviewer or the tier is uncapped.
 */
export function reviewBudgetClause(tier, persona) {
	if (!isReviewPersona(persona)) return null;
	const cap = blockingFindingCap(tier);
	if (cap == null) return null;
	return [
		`## Finding budget (task tier: ${normalizeTaskTier(tier)})`,
		``,
		`Report at most ${cap} BLOCKING finding${cap === 1 ? "" : "s"}. Rank by severity and put everything`,
		`else under a "## Non-blocking (optional)" heading — non-blocking findings are advice, and must not`,
		`gate the change or be re-raised as blockers in a later round.`,
		``,
		`A blocking finding may only enforce an invariant the task, the plan, or the project rules ALREADY`,
		`state. It may NOT introduce a new invariant, a new evidence artifact, a new script/manifest/fixture,`,
		`or a new process requirement — that is scope growth wearing a reviewer's hat. If you believe a new`,
		`invariant is genuinely needed, write it under "## Non-blocking (optional)" as a recommendation for`,
		`the human to decide, and do not block on it.`,
	].join("\n");
}
