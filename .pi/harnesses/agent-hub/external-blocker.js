// External-blocker circuit breaker — the pure policy core behind "stop when the
// thing you need is not yours to get".
//
// The observed failure: a runtime-telemetry assertion could not be proven
// because the correlation destination did not exist outside the fleet. Nothing
// stopped the line, so the run kept substituting internal work for the missing
// external fact — building manifests, fixtures, and diagnostic packets — for
// hours, and the assertion ended UNPROVEN anyway. An external blocker is not a
// harder version of the task; it is the end of what delegation can buy.
//
// Protocol: a specialist that cannot proceed without something outside the
// fleet's reach emits `EXTERNAL_BLOCKED: <what is missing and who owns it>`.
// The hub records it and refuses the NEXT dispatch/research until the human confirms
// the outstanding blocker packet — the escalation is the deliverable at that point.

// Runtime plumbing failures are owned by Fleet, not by an external account or
// service. Do not turn them into a global human-question latch. This does not
// authorize retrying the failed action or bypassing an actual policy denial.
const internalRuntimeFailure = what => /damage_physical_registration_unavailable|damage_transport_unavailable|optional assessment transport or registration failed/i.test(what);

/** Pull `EXTERNAL_BLOCKED: …` markers out of a specialist's output. */
export function extractExternalBlockers(output) {
	const blockers = [];
	for (const rawLine of String(output || "").split("\n")) {
		const line = rawLine.trim();
		const match = line.match(/^EXTERNAL_BLOCKED\s*:\s*(.+)$/i);
		if (match) {
			const what = match[1].trim();
			if (what && !internalRuntimeFailure(what) && !blockers.includes(what)) blockers.push(what);
		}
	}
	return blockers;
}

/** Bind direct human chat input to the outstanding blocker packet. */
export function confirmsExternalBlockerInChat(event, marker) {
	return Boolean(marker && ["interactive", "rpc"].includes(event.source) &&
		typeof event.text === "string" && event.text.trim().split(/\r?\n/, 1)[0] === `Confirm ${marker}`);
}

/** The lifecycle recognizes exact tokens. Reject decorated or translated choices
 * before opening a question that a valid human selection could never resolve. */
export function externalBlockerQuestionError(input, marker) {
	if (!marker || typeof input?.context !== "string" || !input.context.includes(marker)) return null;
	const options = input.options;
	if (Array.isArray(options) && options.length === 2 && options[0] === "Confirm" && options[1] === "Cancel" && input.allowMultiple !== true) return null;
	return 'Keep the current blocker marker in context. Use exactly ["Confirm", "Cancel"] with a single selection. Translate the question and context only.';
}

export function checkExternalBlockerGate(state) {
	const blockers = (state?.blockers || []).filter(b => !internalRuntimeFailure(b.what));
	if (blockers.length === 0) return null;
	if (state?.acknowledged) return null;
	const marker = state.marker;

	const list = blockers.map((b) => `  - ${b.what}${b.agent ? ` (reported by ${b.agent})` : ""}`).join("\n");
	const escalation = state?.askUserAvailable
		? "Call `ask_user` with the packet below. Wait for the human's explicit answer before continuing the blocked work." +
		  ` Include ${marker} in the question context, show all listed blockers, and use the exact option labels [\"Confirm\", \"Cancel\"] with a single selection. Translate the question and context only. Confirm means the listed blockers have been addressed.`
		: "`ask_user` is unavailable. Present the packet below in chat and wait for the human's explicit answer before continuing the blocked work. " +
		  `When the listed blockers have been addressed, the human must start their reply with this exact line: Confirm ${marker}\nThey can give the resolution on subsequent lines.`;

	return {
		reason: "external_blocked",
		message: `⛔ EXTERNAL BLOCKER — dispatch refused and NOT counted against any budget.\n\n` +
			`A specialist reported that it needs something outside the fleet's reach:\n${list}\n\n` +
			`Do NOT route around this. Substituting internal work for a missing external fact — building ` +
			`scripts, manifests, fixtures, or diagnostic packets to approximate it — is how a blocked ` +
			`assertion turns into hours of work that still ends UNPROVEN.\n\n` +
			`${escalation}\n\n` +
			`Owner escalation packet (one message, no dispatches):\n` +
			`  1. WHAT is missing and who owns it.\n` +
			`  2. WHICH assertions/tasks are blocked on it, by id.\n` +
			`  3. WHAT is already proven and where the evidence lives (artifact paths).\n` +
			`  4. The concrete OPTIONS for the human: provide the missing access, waive the assertion as ` +
			`UNPROVEN (a waiver is not a PASS), or drop the item from scope.\n` +
			`  5. What you will do while it is blocked — normally: the unrelated remaining work, or nothing.`,
	};
}

/** The protocol paragraph injected into every specialist's system prompt. */
export function externalBlockedProtocol() {
	return [
		"- Internal Fleet registration/transport failures are runtime errors, not EXTERNAL_BLOCKED.",
		"  Report the exact error; do not turn it into a human permission request or bypass a denial.",
		"- External blocker: if you cannot proceed because something OUTSIDE this repo and outside your",
		"  tools is missing — an account, a permission, a deployment credential, a telemetry/monitoring",
		"  destination, a third-party service, a human-only console action — do NOT build a substitute for",
		"  it and do NOT keep trying alternatives. Emit a line of the form",
		"  `EXTERNAL_BLOCKED: <what is missing, who owns it, and what it blocks>`, report what you DID",
		"  prove, and stop. The dispatcher escalates it to the human; approximating the missing fact with",
		"  extra scripts, fixtures, or manifests is the failure this protocol exists to prevent.",
	].join("\n");
}
