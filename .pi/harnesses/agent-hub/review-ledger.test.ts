import assert from "node:assert/strict";
import test from "node:test";
import { classifyNewFinding, evaluateReviewReport, extractReviewReport, insideChange, isFindingsLedger, ledgerContinues, openFindingsForReviewer, parseLocation, parseReviewReport, type FindingsLedger, type ReviewBinding, type ReviewChange } from "./review-ledger.ts";

const REQUIREMENTS = ["AF-1", "AF-2", "AF-MIN-CHANGE"];
const binding = (over: Partial<ReviewBinding> = {}): ReviewBinding => ({ taskId: "task-1", baseRevision: null, revision: "r1", scope: ["src"], requirementsVersion: "req-v1", ...over });
const blocking = (location: string, over: Record<string, unknown> = {}) => ({ kind: "blocking", location, requirement: "AF-1", summary: `defect at ${location}`, ...over });

/** First round: three blocking findings and one nonblocking. */
function firstRound(): FindingsLedger {
	const verdict = evaluateReviewReport({ prior: null, binding: binding(), requirements: REQUIREMENTS, changes: null, report: { statuses: [], findings: [
		blocking("src/parser.ts:10"), blocking("src/parser.ts:40", { requirement: "AF-2" }), blocking("src/lexer.ts:5"),
		{ kind: "nonblocking", location: "src/parser.ts", summary: "naming" },
	] } });
	assert.equal(verdict.valid, true);
	assert.deepEqual(verdict.accepted, ["F1", "F2", "F3", "F4"]);
	assert.deepEqual(verdict.openBlocking, ["F1", "F2", "F3"]);
	assert.equal(verdict.passes, false);
	return verdict.ledger!;
}
const statuses = (entries: Record<string, string>) => Object.entries(entries).map(([id, status]) => ({ id, status, ...(status === "withdrawn" ? { reason: "reviewer misread the code" } : {}) }));

test("locations are repository-relative file[:line]; anything escaping is refused", () => {
	assert.deepEqual(parseLocation("src/a.ts:12"), { file: "src/a.ts", line: 12 });
	assert.deepEqual(parseLocation("src/a.ts:12:5"), { file: "src/a.ts", line: 12 }, "a column is dropped, never read into the file");
	assert.deepEqual(parseLocation("./src//a.ts"), { file: "src/a.ts", line: null });
	assert.deepEqual(parseLocation("src\\win\\a.ts:3"), { file: "src/win/a.ts", line: 3 });
	for (const bad of ["/etc/passwd:1", "../x.ts", "src/../../x.ts", "C:/x.ts", "", "  ", ".", 12, null]) assert.equal(parseLocation(bad), null, String(bad));
});

test("a malformed report is rejected whole: shape, kind, location, summary, requirement, change, status", () => {
	const problems = (raw: unknown) => { const parsed = parseReviewReport(raw); assert.ok("problems" in parsed, JSON.stringify(raw)); return parsed.problems.map(problem => problem.kind); };
	assert.deepEqual(problems(null), ["malformed_report"]);
	assert.deepEqual(problems({ findings: "x" }), ["malformed_report"]);
	// No cap on the number of findings; only the whole list's size is bounded, with a diagnostic.
	assert.equal("report" in parseReviewReport({ statuses: [], findings: Array(250).fill(blocking("a.ts")) }), true, "250 findings are one valid list");
	const oversized = parseReviewReport({ statuses: [], findings: Array(600).fill(blocking("a.ts", { summary: "x".repeat(2000) })) });
	assert.match(("problems" in oversized ? oversized.problems[0] : null as any)?.detail, /over the 1048576-byte limit for one list; nothing of it was applied/);
	assert.deepEqual(problems({ findings: [{ ...blocking("a.ts"), kind: "critical" }] }), ["invalid_finding"]);
	assert.deepEqual(problems({ findings: [blocking("../a.ts")] }), ["invalid_finding"]);
	assert.deepEqual(problems({ findings: [blocking("a.ts", { summary: " " })] }), ["invalid_finding"]);
	assert.deepEqual(problems({ findings: [blocking("a.ts", { requirement: 7 })] }), ["invalid_finding"]);
	assert.deepEqual(problems({ findings: [blocking("a.ts", { change: "change-1" })] }), ["invalid_finding"]);
	assert.deepEqual(problems({ statuses: [{ id: "1", status: "fixed" }], findings: [] }), ["invalid_status"]);
	assert.deepEqual(problems({ statuses: [{ id: "F1", status: "done" }], findings: [] }), ["invalid_status"]);
	assert.deepEqual(problems({ statuses: [{ id: "F1", status: "withdrawn" }], findings: [] }), ["invalid_status"]);
	// A first round may omit statuses.
	assert.ok("report" in parseReviewReport({ findings: [] }));
});

test("an invalid report changes nothing: the prior ledger stays and the review does not pass", () => {
	const prior = firstRound();
	for (const report of [{ findings: [{ kind: "blocking" }] }, { statuses: [{ id: "F9", status: "fixed" }], findings: [] }]) {
		const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [], report });
		assert.equal(verdict.valid, false);
		assert.equal(verdict.ledger, prior);
		assert.deepEqual(verdict.openBlocking, ["F1", "F2", "F3"]);
		assert.equal(verdict.passes, false);
	}
});

test("every open finding needs a status by number: a missing one stays open and the report is incomplete", () => {
	const prior = firstRound();
	const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [], report: { statuses: statuses({ F1: "fixed", F2: "fixed", F3: "fixed" }), findings: [] } });
	assert.deepEqual([verdict.valid, verdict.complete, verdict.passes], [true, false, false]);
	assert.deepEqual(verdict.problems, [{ kind: "missing_status", id: "F4" }]);
	assert.deepEqual(verdict.openBlocking, []);
	assert.equal(verdict.ledger!.findings.find(item => item.id === "F4")?.status, "open");
	const all = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [], report: { statuses: statuses({ F1: "fixed", F2: "withdrawn", F3: "fixed", F4: "open" }), findings: [] } });
	assert.deepEqual([all.valid, all.complete, all.passes], [true, true, true], "an open nonblocking finding does not hold the review");
	assert.equal(all.ledger!.findings.find(item => item.id === "F2")?.why, "reviewer misread the code");
	assert.equal(all.ledger!.round, 2);
});

test("a duplicated or unknown number makes the report invalid; so does a status for a closed or human finding", () => {
	const prior = firstRound();
	const run = (entries: { id: string; status: string }[], ledger = prior) => evaluateReviewReport({ prior: ledger, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [], report: { statuses: entries, findings: [] } });
	assert.deepEqual(run([{ id: "F1", status: "fixed" }, { id: "F1", status: "open" }]).problems, [{ kind: "duplicate_id", id: "F1" }]);
	assert.deepEqual(run([{ id: "F7", status: "fixed" }]).problems, [{ kind: "unknown_id", id: "F7" }]);
	const closed = run(statuses({ F1: "fixed", F2: "open", F3: "open", F4: "open" })).ledger!;
	assert.deepEqual(run([{ id: "F1", status: "open" }], closed).problems, [{ kind: "unknown_id", id: "F1" }], "a fixed finding is closed");
	// A first round has nothing to give a status to.
	assert.deepEqual(evaluateReviewReport({ prior: null, binding: binding(), requirements: REQUIREMENTS, changes: null, report: { statuses: [{ id: "F1", status: "fixed" }], findings: [] } }).problems, [{ kind: "unknown_id", id: "F1" }]);
});

test("a new blocking finding without a registered requirement is a recommendation for the human", () => {
	const verdict = evaluateReviewReport({ prior: null, binding: binding(), requirements: REQUIREMENTS, changes: null, report: { findings: [blocking("src/a.ts:1", { requirement: undefined }), blocking("src/a.ts:2", { requirement: "AF-99" })] } });
	assert.deepEqual(verdict.toHuman.map(item => [item.id, item.disposition, item.why]), [["F1", "recommendation", "no registered requirement"], ["F2", "recommendation", "no registered requirement"]]);
	assert.deepEqual([verdict.openBlocking, verdict.passes], [[], true], "a recommendation never blocks the review");
});

test("the Hub numbers new findings after the highest number, whatever the reviewer writes", () => {
	const prior = firstRound();
	const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [{ id: "C1", file: "src/parser.ts", lines: { start: 8, end: 12 } }],
		report: { statuses: statuses({ F1: "open", F2: "open", F3: "open", F4: "open" }), findings: [{ ...blocking("src/parser.ts:9", { change: "C1" }), id: "F1" }] } });
	assert.deepEqual(verdict.accepted, ["F5"]);
});

test("follow-up: a blocking finding inside the named change is accepted; one in untouched code is late", () => {
	const prior = firstRound();
	const changes: ReviewChange[] = [{ id: "C1", file: "src/parser.ts", lines: { start: 8, end: 12 } }, { id: "C2", file: "src/new.ts", lines: null }];
	const verdict = evaluateReviewReport({ prior, binding: binding({ baseRevision: "r1", revision: "r2" }), requirements: REQUIREMENTS, changes,
		report: { statuses: statuses({ F1: "fixed", F2: "fixed", F3: "open", F4: "open" }), findings: [
			blocking("src/parser.ts:11", { change: "C1" }),
			blocking("src/new.ts:200", { change: "C2" }),
			blocking("src/untouched.ts:3"),
		] } });
	assert.deepEqual(verdict.accepted, ["F5", "F6"]);
	assert.deepEqual(verdict.toHuman.map(item => [item.id, item.disposition, item.why]), [["F7", "late", "untouched code"]]);
	assert.deepEqual(verdict.openBlocking, ["F3", "F5", "F6"]);
});

test("follow-up: a regression in an unchanged file caused by a changed caller is accepted when it names the caller's change", () => {
	const prior = firstRound();
	const changes: ReviewChange[] = [{ id: "C1", file: "src/caller.ts", lines: { start: 20, end: 24 } }];
	const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes,
		report: { statuses: statuses({ F1: "fixed", F2: "fixed", F3: "fixed", F4: "fixed" }), findings: [blocking("src/callee.ts:7", { change: "C1", summary: "callee now gets null from the changed caller" })] } });
	assert.deepEqual(verdict.accepted, ["F5"]);
	assert.equal(verdict.ledger!.findings.at(-1)?.why, "regression of C1 in an unchanged file");
	assert.deepEqual(verdict.openBlocking, ["F5"]);
});

test("follow-up: an old bug in a changed file, outside the named change, is unrelated to it and goes to the human", () => {
	const prior = firstRound();
	const changes: ReviewChange[] = [{ id: "C1", file: "src/parser.ts", lines: { start: 8, end: 12 } }, { id: "C2", file: "src/lexer.ts", lines: { start: 1, end: 3 } }];
	const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes,
		report: { statuses: statuses({ F1: "fixed", F2: "fixed", F3: "fixed", F4: "fixed" }), findings: [
			blocking("src/parser.ts:90", { change: "C1", summary: "an old off-by-one, far from the edit" }),
			blocking("src/lexer.ts:50", { change: "C1" }),
			blocking("src/parser.ts:90"),
			blocking("src/parser.ts:90", { change: "C9" }),
		] } });
	assert.deepEqual(verdict.accepted, []);
	assert.deepEqual(verdict.toHuman.map(item => item.why), ["in a changed file outside C1", "in a changed file outside C1", "names no change of the comparison", "unknown change C9"]);
	assert.deepEqual([verdict.openBlocking, verdict.passes], [[], true]);
});

test("follow-up without a comparison: the Hub cannot confirm a change, so a new blocking finding goes to the human", () => {
	const prior = firstRound();
	const verdict = evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: null,
		report: { statuses: statuses({ F1: "open", F2: "fixed", F3: "fixed", F4: "fixed" }), findings: [blocking("src/parser.ts:9", { change: "C1" })] } });
	assert.deepEqual(verdict.toHuman.map(item => item.why), ["the Hub cannot confirm the change without a comparison"]);
	assert.deepEqual(verdict.openBlocking, ["F1"], "the old blocking finding stays open");
});

test("insideChange: ranges are inclusive, whole-file changes contain every line, a deletion touches the lines around it", () => {
	const at = (file: string, line: number | null) => ({ file, line });
	assert.equal(insideChange(at("a.ts", 5), { id: "C1", file: "a.ts", lines: { start: 5, end: 9 } }), true);
	assert.equal(insideChange(at("a.ts", 10), { id: "C1", file: "a.ts", lines: { start: 5, end: 9 } }), false);
	assert.equal(insideChange(at("a.ts", null), { id: "C1", file: "a.ts", lines: { start: 5, end: 9 } }), false);
	assert.equal(insideChange(at("a.ts", null), { id: "C1", file: "a.ts", lines: null }), true);
	assert.equal(insideChange(at("b.ts", 5), { id: "C1", file: "a.ts", lines: null }), false);
	assert.deepEqual([4, 5, 6].map(line => insideChange(at("a.ts", line), { id: "C1", file: "a.ts", lines: { start: 5, end: 4 } })), [true, true, false]);
});

test("a nonblocking finding is recorded as such in every round; it never needs a change", () => {
	assert.deepEqual(classifyNewFinding({ kind: "nonblocking", location: "x.ts", summary: "s" }, { followUp: true, requirements: [], changes: null }), { disposition: "nonblocking" });
});

test("a new list starts for another task, changed requirements or a wider scope; a narrower or equal scope continues", () => {
	const prior = firstRound();
	assert.deepEqual(ledgerContinues(prior, binding({ revision: "r2", scope: ["src/parser.ts"] })), { continues: true });
	assert.deepEqual(ledgerContinues(prior, binding({ revision: "r2" })), { continues: true });
	assert.deepEqual(ledgerContinues(prior, binding({ taskId: "task-2" })), { continues: false, reason: "another task" });
	assert.deepEqual(ledgerContinues(prior, binding({ requirementsVersion: "req-v2" })), { continues: false, reason: "the requirements changed" });
	assert.deepEqual(ledgerContinues(prior, binding({ scope: ["src", "lib"] })), { continues: false, reason: "the review scope widened" });
	assert.deepEqual(ledgerContinues(prior, binding({ scope: [] })), { continues: false, reason: "the review scope widened" });
	const verdict = evaluateReviewReport({ prior, binding: binding({ requirementsVersion: "req-v2" }), requirements: REQUIREMENTS, changes: [], report: { statuses: [], findings: [] } });
	assert.deepEqual([verdict.valid, verdict.problems[0]?.kind, verdict.ledger], [false, "binding_mismatch", prior]);
	// A narrower round keeps the list's original scope, so a later round may review it all again.
	const narrower = evaluateReviewReport({ prior, binding: binding({ revision: "r2", scope: ["src/parser.ts"] }), requirements: REQUIREMENTS, changes: [], report: { statuses: statuses({ F1: "open", F2: "open", F3: "open", F4: "open" }), findings: [] } });
	assert.deepEqual(narrower.ledger!.binding.scope, ["src"]);
	assert.deepEqual(narrower.ledger!.binding.revision, "r2");
});

test("scope containment follows the scope gate's globs: a narrower glob or a file under one continues the list", () => {
	const prior = { ...firstRound(), binding: binding({ scope: ["src/**"] }) };
	assert.deepEqual(ledgerContinues(prior, binding({ scope: ["src/parser.ts"] })), { continues: true });
	assert.deepEqual(ledgerContinues(prior, binding({ scope: ["src/a/**"] })), { continues: true });
	assert.deepEqual(ledgerContinues(prior, binding({ scope: ["**"] })), { continues: false, reason: "the review scope widened" });
});

test("a fresh list carries the previous open findings: each still needs a status, and new findings are placed as in a first round", () => {
	const prior = firstRound();
	const carried = { ...prior, binding: binding({ requirementsVersion: "req-v2" }) };
	const empty = evaluateReviewReport({ prior: carried, binding: binding({ requirementsVersion: "req-v2", revision: "r2" }), requirements: REQUIREMENTS, changes: null, fresh: true, report: { statuses: [], findings: [] } });
	assert.deepEqual([empty.valid, empty.complete, empty.passes, empty.openBlocking], [true, false, false, ["F1", "F2", "F3"]]);
	const answered = evaluateReviewReport({ prior: carried, binding: binding({ requirementsVersion: "req-v2", revision: "r2" }), requirements: REQUIREMENTS, changes: null, fresh: true,
		report: { statuses: statuses({ F1: "fixed", F2: "fixed", F3: "fixed", F4: "fixed" }), findings: [blocking("src/new.ts:3")] } });
	assert.deepEqual([answered.accepted, answered.toHuman.length, answered.openBlocking], [["F5"], 0, ["F5"]], "without a comparison a fresh list still accepts a new blocking finding");
});

test("the review passes only with a valid, complete report and no open blocking finding", () => {
	const prior = firstRound();
	const run = (entries: Record<string, string>) => evaluateReviewReport({ prior, binding: binding({ revision: "r2" }), requirements: REQUIREMENTS, changes: [], report: { statuses: statuses(entries), findings: [] } }).passes;
	assert.equal(run({ F1: "fixed", F2: "fixed", F3: "open", F4: "open" }), false, "an open blocking finding");
	assert.equal(run({ F1: "fixed", F2: "fixed", F3: "fixed" }), false, "incomplete");
	assert.equal(run({ F1: "fixed", F2: "fixed", F3: "withdrawn", F4: "fixed" }), true);
});

test("an incomplete comparison accepts a new blocking finding only inside a confirmed change it names", () => {
	const input = { followUp: true, requirements: REQUIREMENTS, changes: [{ id: "C1", file: "src/a.ts", lines: { start: 1, end: 5 } }] as ReviewChange[], comparisonComplete: false };
	assert.deepEqual(classifyNewFinding(blocking("src/a.ts:3", { change: "C1" }) as any, input), { disposition: "blocking" });
	const human = { disposition: "recommendation", why: "the comparison is incomplete and the Hub cannot confirm this change" };
	for (const finding of [blocking("src/b.ts:3", { change: "C1" }), blocking("src/a.ts:9", { change: "C1" }), blocking("src/untouched.ts:3"), blocking("src/a.ts:3")])
		assert.deepEqual(classifyNewFinding(finding as any, input), human, JSON.stringify(finding));
});

test("the list comes from submit_result first, otherwise from the last review-findings block; a block that is not JSON is refused", () => {
	const block = (body: string) => "verdict\n```review-findings\n" + body + "\n```\n";
	assert.deepEqual(extractReviewReport({ submitted: { review: { statuses: [], findings: [] } }, output: block('{"findings":[1]}') }), { source: "submit_result", raw: { statuses: [], findings: [] } });
	assert.deepEqual(extractReviewReport({ submitted: { status: "completed" }, output: block('{"findings":[]}') + block('{"statuses":[],"findings":[2]}') }), { source: "block", raw: { statuses: [], findings: [2] } });
	assert.deepEqual(extractReviewReport({ output: block("not json") }), { source: "block", raw: "not JSON" });
	assert.equal(extractReviewReport({ output: "```json\n{}\n```" }), null);
	assert.equal(extractReviewReport({ output: "" }), null);
});

test("a ledger reads back from the journal whole or not at all; the reviewer sees its open findings by number", () => {
	const ledger = firstRound();
	assert.equal(isFindingsLedger(structuredClone(ledger)), true);
	for (const broken of [null, { ...ledger, round: 0 }, { ...ledger, binding: { ...ledger.binding, scope: "src" } }, { ...ledger, findings: [...ledger.findings, ledger.findings[0]] },
		{ ...ledger, findings: [{ ...ledger.findings[0], disposition: "critical" }] }, { ...ledger, findings: [{ ...ledger.findings[0], location: { file: "../x", line: 1 } }] }])
		assert.equal(isFindingsLedger(broken), false, JSON.stringify(broken)?.slice(0, 120));
	assert.deepEqual(openFindingsForReviewer(ledger), ["F1 blocking src/parser.ts:10 [AF-1]: defect at src/parser.ts:10", "F2 blocking src/parser.ts:40 [AF-2]: defect at src/parser.ts:40", "F3 blocking src/lexer.ts:5 [AF-1]: defect at src/lexer.ts:5", "F4 nonblocking src/parser.ts: naming"]);
});
