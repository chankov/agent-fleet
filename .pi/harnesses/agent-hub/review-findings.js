// Review-finding counting in a review's prose. The Hub decides a review from the
// numbered findings list (review-ledger.ts); this count is used only where no list
// exists: the private-configuration current-state review (private-config-review.ts).
//
// It COUNTS and never rewrites a review. No rule the hub can evaluate distinguishes
// "invents a manifest nobody asked for" from "this logs a connection string": both
// are a heading and a bullet, so the Hub never demotes a finding by its position.

// Heading forms the review personas emit: "### Critical Issues", "## Important",
// "#### Blocking findings". Also matches the bare label form ("**Critical:**").
const BLOCKING_HEADING = /^(#{1,6})\s*(?:\d+[.)]\s*)?\**\s*(critical|important|blocking)\b/i;
const NONBLOCKING_HEADING = /^(#{1,6})\s*\**\s*(non[- ]?blocking|suggestions?|nits?|minor|optional|what'?s done well|strengths)\b/i;
const ANY_HEADING = /^(#{1,6})\s/;

// A finding inside a section: a bullet, a numbered item, or a bolded lead-in.
const FINDING_ITEM = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/;

// Inline forms used when a reviewer skips headings entirely:
// "CRITICAL: the token is logged", "- **Important** — retries are unbounded".
const INLINE_BLOCKING = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\**\s*(critical|important|blocker|blocking)\b\s*\**\s*[:—-]/i;

/**
 * Count blocking vs non-blocking findings in a review's text.
 * Returns { blocking, nonBlocking, sections, sawHeadings } — `sections` names the
 * blocking headings that were found, for the notice.
 */
export function countReviewFindings(text) {
	const lines = String(text || "").split("\n");
	let mode = "none"; // none | blocking | nonblocking
	let blocking = 0;
	let nonBlocking = 0;
	let sawHeadings = false;
	const sections = [];
	let inFence = false;

	for (const rawLine of lines) {
		const line = rawLine.replace(/\r$/, "");
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;

		if (ANY_HEADING.test(line)) {
			sawHeadings = true;
			if (BLOCKING_HEADING.test(line)) {
				mode = "blocking";
				sections.push(line.replace(/^#{1,6}\s*/, "").replace(/\**/g, "").trim());
			} else if (NONBLOCKING_HEADING.test(line)) {
				mode = "nonblocking";
			} else {
				mode = "none";
			}
			continue;
		}

		if (FINDING_ITEM.test(line)) {
			if (mode === "blocking") blocking++;
			else if (mode === "nonblocking") nonBlocking++;
			else if (INLINE_BLOCKING.test(line)) blocking++;
			continue;
		}
		// Un-bulleted inline label outside any section ("CRITICAL: ...").
		if (mode === "none" && INLINE_BLOCKING.test(line)) blocking++;
	}

	return { blocking, nonBlocking, sections, sawHeadings };
}
