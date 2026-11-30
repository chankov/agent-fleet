import test from "node:test";
import assert from "node:assert/strict";

import { countReviewFindings } from "./review-findings.js";

const TEMPLATE_REVIEW = `# Review Summary

The change is sound overall.

### Critical Issues

- The connection string is written to the log at Startup.cs:41.
- Retries are unbounded on a 500 response.

### Important Issues

1. The new provider swallows AuthenticationFailedException.
2. No test covers the local client-secret path.

### Suggestions

- Consider renaming LiveKeyVaultBootstrap.
- The XML docs could name the filter.

### What's Done Well

- The 14-key filter is exact and tested.
`;

test("countReviewFindings counts blocking and non-blocking sections separately", () => {
	const counts = countReviewFindings(TEMPLATE_REVIEW);
	assert.equal(counts.blocking, 4);
	assert.equal(counts.nonBlocking, 3);
	assert.deepEqual(counts.sections, ["Critical Issues", "Important Issues"]);
	assert.equal(counts.sawHeadings, true);
});

test("countReviewFindings ignores bullets inside fenced code", () => {
	const text = [
		"### Critical Issues",
		"",
		"- Real finding.",
		"",
		"```diff",
		"- removed line that looks like a bullet",
		"- another removed line",
		"```",
		"",
		"- Second real finding.",
	].join("\n");
	assert.equal(countReviewFindings(text).blocking, 2);
});

test("countReviewFindings handles reviewers that skip headings", () => {
	const text = [
		"CRITICAL: the token is logged in plaintext",
		"- **Important** — the retry loop is unbounded",
		"Everything else looks fine.",
	].join("\n");
	assert.equal(countReviewFindings(text).blocking, 2);
	assert.equal(countReviewFindings(text).sawHeadings, false);
});

test("countReviewFindings does not count prose or unrelated sections", () => {
	const text = [
		"## Review Summary",
		"- The change is small and well tested.",
		"## Verification Story",
		"- npm test: 126 passed.",
	].join("\n");
	const counts = countReviewFindings(text);
	assert.equal(counts.blocking, 0);
	assert.equal(counts.nonBlocking, 0);
});

test("countReviewFindings recognises the non-blocking heading the clause asks for", () => {
	const text = "## Non-blocking (optional)\n- rename this\n- extract that\n";
	const counts = countReviewFindings(text);
	assert.equal(counts.nonBlocking, 2);
	assert.equal(counts.blocking, 0);
});

test("countReviewFindings tolerates empty and junk input", () => {
	for (const input of ["", undefined, null, "no findings at all"]) {
		const counts = countReviewFindings(input);
		assert.equal(counts.blocking, 0);
		assert.equal(counts.nonBlocking, 0);
	}
});
