// Assertion-ledger contract — pure validation for the `set_assertions` tool.
//
// Two rules, both drawn from the post-mortem of the hub sessions that declared
// 30 assertions (GO1–GO5, A1–A25) in one call and then spent a dispatch plus an
// ASK_USER cycle answering "where were A9–A16 defined?":
//
//   1. Every assertion names its origin, so an id can always be traced back to
//      the plan/spec line it came from. Refused when missing — a sourceless id
//      is exactly the failure that cost the cycle.
//   2. The open ledger is capped at MAX_OPEN_ASSERTIONS per batch. Warned, not
//      refused: a large task legitimately has many assertions, they just should
//      not all be open at once. Declare the rest when their batch starts.

export const MAX_OPEN_ASSERTIONS = 8;

const str = (v) => String(v ?? "").trim();

/**
 * @param {any} input
 * @param {number} [planStep]
 * Validate + normalize one `set_assertions` batch.
 * Returns { ok, refusal?, warning, assertions } — `assertions` is empty on a
 * refusal so a rejected batch can never half-replace the live ledger.
 */
export function validateAssertionBatch(input, planStep = undefined) {
	const batch = Array.isArray(input) ? input : [];

    if (planStep !== undefined) {
        if (!Number.isSafeInteger(planStep) || planStep < 1)
            return {ok:false, reason:"invalid_plan_step", refusal:"plan_step must be a positive integer.", warning:null, assertions:[]};
        // Only exact numbered plan references have an ordering. Common controls
        // and unfamiliar references remain the responsibility of this checkpoint.
        const future = batch.filter(assertion => {
            const match = /^(?:tasks?|steps?|стъпк[аи]|задач[аи])\s+(\d+)(?:\s*[-–—]\s*(\d+))?$/iu.exec(str(assertion?.reference));
            return match && Number(match[1]) > planStep && (!match[2] || Number(match[2]) >= Number(match[1]));
        });
        if (future.length) return {ok:false, reason:"future_plan_criteria", refusal:`Ledger unchanged. Step ${planStep} includes future plan criteria: ${future.map(a=>str(a.id)).join(", ")}. Keep those in the plan for their own steps and submit this step's criteria and common controls.`, warning:null, assertions:[]};
    }

	const sourceless = batch
		.map((a, i) => (str(a?.source) === "" ? str(a?.id) || `#${i + 1}` : null))
		.filter((label) => label !== null);

	if (sourceless.length > 0) {
		return {
			ok: false,
			refusal:
				`Ledger unchanged: ${sourceless.length} assertion(s) declare no source — ${sourceless.join(", ")}. ` +
				"Every assertion must name where it comes from (e.g. source: \"PLAN-x.md:585-595\", " +
				"\"user request\", \"review finding F3\") so a specialist asked to prove it can read the origin " +
				"instead of asking. Re-send the batch with a source on each.",
			warning: null,
			assertions: [],
		};
	}

	const assertions = batch.map((a) => {
		const reference = str(a?.reference);
		const criticalConditions = Array.isArray(a?.critical_conditions)
			? a.critical_conditions.map(str).filter(Boolean)
			: Array.isArray(a?.criticalConditions) ? a.criticalConditions.map(str).filter(Boolean) : [];
		return {
			id: str(a?.id),
			tag: str(a?.tag),
			text: str(a?.text),
			source: str(a?.source),
			...(reference ? { reference } : {}),
            ...(str(a?.test_command) ? { testCommand: str(a.test_command) } : {}),
            ...(str(a?.compiler_command) ? { compilerCommand: str(a.compiler_command) } : {}),
			...(criticalConditions.length ? { criticalConditions } : {}),
		};
	});

	const warning =
		assertions.length > MAX_OPEN_ASSERTIONS
			? `⚠ ${assertions.length} assertions are open at once (soft cap ${MAX_OPEN_ASSERTIONS}). ` +
				"Keep this batch to the assertions the next dispatches actually prove and defer the rest — " +
				"declare them with a fresh set_assertions when their batch starts. Accepted as-is."
			: null;

	return { ok: true, warning, assertions };
}
