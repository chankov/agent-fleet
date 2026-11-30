// The findings list decides review closure (goal-led autonomy plan, Task 9 and Checkpoint C).
// Every Hub module on the path is real: dispatch_agent with its review round, the comparison
// between rounds, the findings ledger, the closure qualifiers, process obligations and the audit.
// Only the children are scripted: an editor that writes files and a reviewer that returns a list.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDispatchExecutor } from "./tools/dispatch-execution.ts";
import { highRiskChangedFixture, NO_FINDINGS } from "./tools/dispatch-execution.test-support.ts";
import { latestProcessState, processAuditRecord } from "./process-obligations.ts";
import { buildSessionAudit } from "./session-audit.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, stdio: "ignore" });
const list = (statuses: Record<string, string>, findings: object[] = []) => "\n```review-findings\n" + JSON.stringify({ statuses: Object.entries(statuses).map(([id, status]) => ({ id, status })), findings }) + "\n```";
const blocking = (location: string, extra: object = {}) => ({ kind: "blocking", location, requirement: "AF-MIN-CHANGE", summary: `defect at ${location}`, ...extra });

async function scenario(t: TestContext) {
	const { cwd, d, process } = await highRiskChangedFixture(t);
	writeFileSync(join(cwd, "src/caller.ts"), "import { value } from './api';\nexport const twice = value * 2;\n");
	writeFileSync(join(cwd, "src/old.ts"), "a\nb\nc\nd\nexport const legacy = 1;\n");
	git(cwd, "add", "src/caller.ts", "src/old.ts"); git(cwd, "commit", "-m", "untouched neighbours");
	const execute = createDispatchExecutor(d as any);
	let edit: Record<string, string> = {}, reply = (_task: string) => "verdict: APPROVE" + NO_FINDINGS, runs = 0;
	const tasks: string[] = [];
	d.dispatchAgent = async (agent: string, task: string) => {
		runs++;
		if (agent === "editor") { for (const [file, content] of Object.entries(edit)) writeFileSync(join(cwd, file), content); return { output: "done", exitCode: 0, elapsed: 1, dispatchId: `edit-${runs}` }; }
		tasks.push(task);
		return { output: reply(task), exitCode: 0, elapsed: 1, dispatchId: `review-${runs}` };
	};
	const editor = async (files: Record<string, string>) => { edit = files; return execute(`edit-${runs}`, { agent: "editor", task: "change the API" } as any, undefined, undefined, { cwd } as any) as Promise<any>; };
	const review = async (answer: (task: string) => string, scope = ["src"], backend?: "coms", extra: Record<string, unknown> = {}) => { reply = answer; if (backend) d._agents.get("reviewer")!.lastBackend = backend; return execute(`review-${runs}`, { agent: "reviewer", task: "Review the change", scope, ...(backend ? { backend } : {}), ...extra } as any, undefined, undefined, { cwd } as any) as Promise<any>; };
	await editor({ "src/api.ts": "export const value = 9;\nexport const other = 1;\nexport const third = 1;\n" });
	return { cwd, d, process, editor, review, tasks };
}

test("checkpoint C: three blocking, then two fixed, a caller regression accepted, untouched code late, one left open; the third round closes", async t => {
	const s = await scenario(t);
	const first = await s.review(() => "**Verdict:** REQUEST CHANGES" + list({}, [blocking("src/api.ts:1"), blocking("src/api.ts:2"), blocking("src/api.ts:3")]));
	assert.deepEqual(first.details.reviewFindings.openBlocking, ["F1", "F2", "F3"]);
	assert.equal(first.details.reviewEvidence.status, "preliminary");
	assert.ok(first.details.reviewEvidence.reasons.includes("blocking_findings"));
	assert.equal(first.details.processVerdict.obligations.review.status, "open");

	// The editor fixes lines 1–2; the fix is committed before the next review.
	await s.editor({ "src/api.ts": "export const value = 10;\nexport const other = 2;\nexport const third = 1;\n" });
	git(s.cwd, "commit", "-qam", "fix the first two");
	let changeId = "";
	const second = await s.review(task => {
		changeId = task.match(/\n(C\d+) src\/api\.ts:1-2\n/)?.[1] ?? "none";
		return "**Verdict:** REQUEST CHANGES" + list({ F1: "fixed", F2: "fixed", F3: "open" }, [
			blocking("src/caller.ts:2", { change: changeId, summary: "twice now doubles the new value" }),
			blocking("src/old.ts:5", { summary: "legacy is unused" }),
		]);
	});
	const round2 = s.tasks.at(-1)!;
	assert.match(round2, /## Review findings list — round 2/);
	assert.match(round2, /\nF3 blocking src\/api\.ts:3 \[AF-MIN-CHANGE\]: defect at src\/api\.ts:3\n/);
	assert.equal(changeId, "C1", "the commit between rounds is a numbered change, not a full review");
	const f = second.details.reviewFindings;
	assert.deepEqual([f.valid, f.complete, f.accepted, f.openBlocking], [true, true, ["F4"], ["F3", "F4"]]);
	assert.deepEqual(f.toHuman.map((item: any) => [item.id, item.disposition, item.why]), [["F5", "late", "untouched code"]]);
	assert.match(second.content[0].text, /For the human to decide: F5 late src\/old\.ts:5 \(untouched code\)/);
	assert.equal(second.details.processVerdict.obligations.review.status, "open", "the goal checklist shows the review open while blocking findings are open");

	// /af-audit lists the late finding for the human, without the reviewer's wording.
	const audit = buildSessionAudit({ entries: [{ customType: "agent-hub-process-state", data: processAuditRecord(s.process(), second.details.processVerdict) }], sessionDir: s.cwd });
	const late = audit.events.filter(event => event.kind === "review_finding");
	assert.deepEqual(late.map(event => [event.requestId, event.status]), [["F5", "late"]]);
	assert.doesNotMatch(JSON.stringify(late), /legacy is unused|src\/old\.ts/);

	await s.editor({ "src/api.ts": "export const value = 10;\nexport const other = 2;\nexport const third = 2;\n", "src/caller.ts": "import { value } from './api';\nexport const twice = value + value;\n" });
	const third = await s.review(() => "**Verdict:** APPROVE" + list({ F3: "fixed", F4: "fixed" }));
	assert.deepEqual([third.details.reviewFindings.passes, third.details.reviewFindings.openBlocking], [true, []]);
	assert.equal(third.details.reviewEvidence.status, "final", JSON.stringify(third.details.reviewEvidence.reasons));
	assert.equal(third.details.processVerdict.obligations.review.status, "satisfied");
});

test("an empty list from a review of part of the changed files does not close the review", async t => {
	const s = await scenario(t);
	await s.editor({ "src/caller.ts": "import { value } from './api';\nexport const twice = value * 3;\n" });
	const partial = await s.review(() => "verdict: APPROVE" + NO_FINDINGS, ["src/caller.ts"]);
	assert.deepEqual([partial.details.reviewFindings.valid, partial.details.reviewFindings.passes], [true, true]);
	assert.equal(partial.details.reviewEvidence.status, "preliminary");
	assert.ok(partial.details.reviewEvidence.reasons.includes("incomplete_scope"));
});

test("a list without a status for an open finding does not close the review", async t => {
	const s = await scenario(t);
	await s.review(() => "**Verdict:** REQUEST CHANGES" + list({}, [blocking("src/api.ts:1"), { kind: "nonblocking", location: "src/api.ts", summary: "naming" }]));
	await s.editor({ "src/api.ts": "export const value = 10;\nexport const other = 1;\nexport const third = 1;\n" });
	const incomplete = await s.review(() => "verdict: APPROVE" + list({ F1: "fixed" }));
	assert.deepEqual([incomplete.details.reviewFindings.complete, incomplete.details.reviewFindings.openBlocking], [false, []]);
	assert.ok(incomplete.details.reviewEvidence.reasons.includes("findings_list_incomplete"), JSON.stringify(incomplete.details.reviewEvidence.reasons));
	assert.equal(incomplete.details.processVerdict.obligations.review.status, "open");
});

test("a valid peer list without the required independent runtime evidence does not close the review", async t => {
	const s = await scenario(t);
	s.d.state.setProcessState!({ ...s.process(), independentRuntimeRequired: true });
	const peer = await s.review(() => "verdict: APPROVE" + NO_FINDINGS, ["src"], "coms");
	assert.equal(peer.details.backendUsed, "coms");
	assert.deepEqual([peer.details.reviewFindings.source, peer.details.reviewFindings.passes], ["block", true]);
	assert.equal(peer.details.reviewEvidence.status, "preliminary");
	assert.ok(peer.details.reviewEvidence.reasons.includes("independent_runtime_unverified"), JSON.stringify(peer.details.reviewEvidence.reasons));
});

test("there is no cap on blocking findings: seven stay open and the review stays open", async t => {
	const s = await scenario(t);
	const many = await s.review(() => "**Verdict:** REQUEST CHANGES" + list({}, Array.from({ length: 7 }, (_, i) => blocking(`src/api.ts:${(i % 3) + 1}`, { summary: `defect ${i + 1}` }))));
	assert.deepEqual(many.details.reviewFindings.openBlocking, ["F1", "F2", "F3", "F4", "F5", "F6", "F7"]);
	assert.doesNotMatch(many.content[0].text, /FINDING BUDGET/);
	assert.doesNotMatch(s.tasks.at(-1)!, /Finding budget|at most \d+ BLOCKING/);
	assert.equal(many.details.processVerdict.obligations.review.status, "open");
});

test("the list is journaled with the process state and follows the branch it was recorded on", async t => {
	const s = await scenario(t);
	const base = processAuditRecord(s.process(), (await s.editor({})).details.processVerdict);
	const reviewed = await s.review(() => "**Verdict:** REQUEST CHANGES" + list({}, [blocking("src/api.ts:1")]));
	const withList = processAuditRecord(s.process(), reviewed.details.processVerdict);
	const entry = (data: unknown) => ({ customType: "agent-hub-process-state", data: structuredClone(data) });
	// Resume: the latest process entry on the branch restores the list.
	assert.equal(latestProcessState([entry(base), entry(withList)]).reviewHistory?.[0]?.ledger?.findings[0]?.id, "F1");
	// /tree to a branch recorded before the review: that branch has no list.
	assert.equal(latestProcessState([entry(base)]).reviewHistory?.find(record => record.ledger)?.ledger, undefined);
});

test("an approval without a findings list does not close the review; the operator asks once more", async t => {
	const s = await scenario(t);
	const prose = await s.review(() => "verdict: APPROVE\nLooks good.");
	assert.deepEqual([prose.details.reviewFindings.valid, prose.details.reviewFindings.askAgain], [false, true]);
	assert.equal(prose.details.reviewEvidence.status, "preliminary");
	assert.ok(prose.details.reviewEvidence.reasons.includes("findings_list_invalid"));
	assert.match(prose.content[0].text, /✗ Findings list refused: no findings list was returned\..*Ask the reviewer once more/);
	const again = await s.review(() => "verdict: APPROVE\nStill fine.");
	assert.equal(again.details.reviewFindings.askAgain, false);
	assert.match(again.content[0].text, /invalid list twice in a row: show the human/);
});

test("a reviewer consulted with another practice never changes the list: F1 stays open for the next independent review", async t => {
	const s = await scenario(t);
	await s.review(() => "**Verdict:** REQUEST CHANGES" + list({}, [blocking("src/api.ts:1")]));
	const advice = await s.review(() => "verdict: APPROVE" + list({ F1: "fixed" }), ["src"], undefined, { task: "Check the test coverage", practices: ["testing"] });
	assert.deepEqual(advice.details.reviewEvidence.reasons, ["review_practice_missing"]);
	assert.equal(advice.details.reviewFindings, undefined, "advice is not a findings round");
	const next = await s.review(() => "verdict: APPROVE" + NO_FINDINGS);
	assert.match(s.tasks.at(-1)!, /\nF1 blocking src\/api\.ts:1 /, "the independent reviewer still sees F1 open");
	assert.deepEqual([next.details.reviewFindings.complete, next.details.reviewFindings.openBlocking], [false, ["F1"]]);
	assert.equal(next.details.processVerdict.obligations.review.status, "open");
});

test("an approval kept before findings lists is not reused: the review runs again and needs a list", async t => {
	const s = await scenario(t);
	const closed = await s.review(() => "verdict: APPROVE" + NO_FINDINGS);
	assert.equal(closed.details.reviewEvidence.status, "final");
	assert.equal((await s.review(() => "unused")).details.status, "review_reused", "a review closed on its list is reused");
	// The same record as an older version kept it: no closure marker.
	const state = s.process();
	s.d.state.setProcessState!({ ...state, reviews: state.reviews!.map(({ closure: _closure, ...rest }: any) => rest) });
	const before = s.tasks.length;
	const again = await s.review(() => "verdict: APPROVE" + NO_FINDINGS);
	assert.notEqual(again.details.status, "review_reused");
	assert.equal(s.tasks.length, before + 1, "the reviewer ran again");
});

