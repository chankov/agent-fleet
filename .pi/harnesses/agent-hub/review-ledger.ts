// The findings ledger of a review (goal-led autonomy plan, Phase 3). Pure: no Pi, and it
// reads no files. A review returns numbered findings; a follow-up review states what became of each
// open one by its number and may add new ones. The Hub decides with these rules:
//  - Every open finding of the reviewer gets an explicit status by its number. A missing
//    number stays open and leaves the report incomplete; a duplicated or unknown number, or
//    a malformed finding, makes the report invalid and nothing of it is applied.
//  - A new blocking finding must enforce a registered requirement; otherwise it is a
//    recommendation for the human.
//  - In a follow-up round a new blocking finding is accepted only when it names a numbered
//    change of the comparison and its location is inside that change, or (a regression) in a
//    file the comparison did not change. A location in a changed file outside the named change
//    is unrelated to it and goes to the human. Without a named change, a location in untouched
//    code is a late finding; anything else is a recommendation. Without a comparison the Hub
//    cannot confirm a change, so the finding goes to the human.
//  - A review passes only with a valid, complete report and no open blocking finding.
// Recommendations and late findings are the human's to decide; they never block the review
// and the reviewer does not give them a status. The Hub numbers new findings (F1, F2, ...);
// a reviewer never chooses a new number.

import { posix } from "node:path";
import { checkScope } from "./scope-gate.js";

export type FindingKind = "blocking" | "nonblocking";
export type FindingStatus = "open" | "fixed" | "withdrawn";
/** blocking / nonblocking: the reviewer's own findings. recommendation / late: the human's to decide. */
export type FindingDisposition = FindingKind | "recommendation" | "late";
export interface FindingLocation { file: string; /** null: the whole file */ line: number | null }

/** A finding as a reviewer reports it. */
export interface ReportedFinding { kind: FindingKind; location: string; requirement?: string; summary: string; /** The numbered change that caused it (follow-up rounds). */ change?: string }
export interface ReportedStatus { id: string; status: FindingStatus; /** Required for withdrawn. */ reason?: string }
export interface ReviewReport { statuses: ReportedStatus[]; findings: ReportedFinding[] }

/** One numbered change of the comparison between two rounds; lines are the new file's, inclusive. null: the whole file. */
export interface ReviewChange { id: string; file: string; lines: { start: number; end: number } | null }
/** What a ledger is bound to: the task, the compared revisions, the reviewed scope and the requirements version. */
export interface ReviewBinding { taskId: string; baseRevision: string | null; revision: string; scope: readonly string[]; requirementsVersion: string }

export interface LedgerFinding {
	id: string;
	disposition: FindingDisposition;
	location: FindingLocation;
	requirement: string | null;
	summary: string;
	change: string | null;
	status: FindingStatus;
	/** The round that reported it, and the round of its latest status. */
	round: number;
	statusRound: number;
	/** Why a finding went to the human, or why it was withdrawn. */
	why?: string;
}
export interface FindingsLedger { round: number; binding: ReviewBinding; findings: LedgerFinding[] }

export type ReportProblem =
	| { kind: "malformed_report"; detail: string }
	| { kind: "invalid_finding"; index: number; detail: string }
	| { kind: "invalid_status"; id: string; detail: string }
	| { kind: "duplicate_id"; id: string }
	| { kind: "unknown_id"; id: string }
	| { kind: "binding_mismatch"; detail: string }
	| { kind: "missing_status"; id: string }
	| { kind: "stale_list"; detail: string };

export interface ReviewVerdict {
	/** No duplicated, unknown or malformed entry, and the ledger may continue. */
	valid: boolean;
	/** Every open finding of the reviewer got a status. */
	complete: boolean;
	problems: ReportProblem[];
	/** The ledger after this report; the prior one unchanged when the report is invalid. */
	ledger: FindingsLedger | null;
	/** New findings of this round by disposition. */
	accepted: string[];
	toHuman: LedgerFinding[];
	/** Open blocking findings after this report. */
	openBlocking: string[];
	passes: boolean;
}

/** No cap on the number of findings: only the whole list is bounded, by its serialized size, so it fits the journal. */
export const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_SUMMARY = 2000;
const FINDING_ID = /^F[1-9]\d{0,5}$/;
const CHANGE_ID = /^C[1-9]\d{0,5}$/;
const STATUSES: readonly FindingStatus[] = ["open", "fixed", "withdrawn"];

/** "path/to/file.ts:12", "path/to/file.ts:12:5" (the column is dropped) or "path/to/file.ts"; repository-relative, never escaping it. */
export function parseLocation(value: unknown): FindingLocation | null {
	if (typeof value !== "string") return null;
	const match = value.trim().match(/^(.+?)(?::([1-9]\d{0,6})(?::[1-9]\d{0,6})?)?$/);
	if (!match) return null;
	const raw = match[1].replace(/\\/g, "/");
	if (!raw || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
	const file = posix.normalize(raw);
	if (file === "." || file === ".." || file.startsWith("../") || file.includes("\0")) return null;
	return { file, line: match[2] ? Number(match[2]) : null };
}

/** Shape check of a reviewer's report; the Hub never repairs one. */
export function parseReviewReport(raw: unknown): { report: ReviewReport } | { problems: ReportProblem[] } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { problems: [{ kind: "malformed_report", detail: "the report must be an object with statuses and findings" }] };
	const { statuses = [], findings } = raw as Record<string, unknown>;
	if (!Array.isArray(statuses) || !Array.isArray(findings)) return { problems: [{ kind: "malformed_report", detail: "statuses and findings must be arrays" }] };
	const bytes = Buffer.byteLength(JSON.stringify(raw) ?? "", "utf8");
	if (bytes > MAX_REPORT_BYTES) return { problems: [{ kind: "malformed_report", detail: `the list is ${bytes} bytes, over the ${MAX_REPORT_BYTES}-byte limit for one list; nothing of it was applied. Shorten the summaries (every finding still counts) and return the whole list again` }] };
	const problems: ReportProblem[] = [];
	const report: ReviewReport = { statuses: [], findings: [] };
	statuses.forEach(item => {
		const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
		const id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (!FINDING_ID.test(id)) { problems.push({ kind: "invalid_status", id: String(entry.id ?? ""), detail: "a status needs the finding's number (F1, F2, ...)" }); return; }
		if (!STATUSES.includes(entry.status as FindingStatus)) { problems.push({ kind: "invalid_status", id, detail: "status must be open, fixed or withdrawn" }); return; }
		const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
		if (entry.status === "withdrawn" && !reason) { problems.push({ kind: "invalid_status", id, detail: "a withdrawn finding needs the reason" }); return; }
		report.statuses.push({ id, status: entry.status as FindingStatus, ...(reason ? { reason: reason.slice(0, MAX_SUMMARY) } : {}) });
	});
	findings.forEach((item, index) => {
		const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
		if (entry.kind !== "blocking" && entry.kind !== "nonblocking") { problems.push({ kind: "invalid_finding", index, detail: "kind must be blocking or nonblocking" }); return; }
		if (!parseLocation(entry.location)) { problems.push({ kind: "invalid_finding", index, detail: "location must be a repository-relative file, optionally with :line" }); return; }
		const summary = typeof entry.summary === "string" ? entry.summary.trim() : "";
		if (!summary || summary.length > MAX_SUMMARY) { problems.push({ kind: "invalid_finding", index, detail: `summary must be 1–${MAX_SUMMARY} characters` }); return; }
		if (entry.requirement !== undefined && (typeof entry.requirement !== "string" || !entry.requirement.trim())) { problems.push({ kind: "invalid_finding", index, detail: "requirement must be a requirement id" }); return; }
		if (entry.change !== undefined && (typeof entry.change !== "string" || !CHANGE_ID.test(entry.change.trim()))) { problems.push({ kind: "invalid_finding", index, detail: "change must be a change number (C1, C2, ...)" }); return; }
		report.findings.push({ kind: entry.kind, location: (entry.location as string).trim(), summary,
			...(typeof entry.requirement === "string" ? { requirement: entry.requirement.trim() } : {}),
			...(typeof entry.change === "string" ? { change: entry.change.trim() } : {}) });
	});
	return problems.length ? { problems } : { report };
}

/** Whether a scope entry (a path or a glob) lies inside the outer scope, by the scope gate's own matching. */
export const scopeContains = (outer: readonly string[], path: string) => outer.some(root => root === path || root === ".") || checkScope([path], [...outer]).outOfScope.length === 0;

/** Whether a new round continues the ledger, or needs a new list: another task (a new goal), changed requirements or a wider scope. */
export function ledgerContinues(prior: FindingsLedger, binding: ReviewBinding): { continues: true } | { continues: false; reason: string } {
	if (prior.binding.taskId !== binding.taskId) return { continues: false, reason: "another task" };
	if (prior.binding.requirementsVersion !== binding.requirementsVersion) return { continues: false, reason: "the requirements changed" };
	const wider = prior.binding.scope.length ? binding.scope.filter(path => !scopeContains(prior.binding.scope, path)) : [];
	if (wider.length || (prior.binding.scope.length && !binding.scope.length)) return { continues: false, reason: "the review scope widened" };
	return { continues: true };
}

/** Inside a change: the same file and, for a range, the line within it. A pure deletion (end < start) touches the lines around it. */
export function insideChange(location: FindingLocation, change: ReviewChange): boolean {
	if (location.file !== change.file) return false;
	if (!change.lines) return true;
	if (location.line === null) return false;
	const { start, end } = change.lines;
	return end < start ? location.line >= start - 1 && location.line <= start : location.line >= start && location.line <= end;
}

/**
 * Where a new finding goes. First round: the requirement rule only. Follow-up: the change and
 * location rule too. An incomplete comparison lists only the changes the Hub confirmed, so it
 * cannot tell an unchanged file from one it could not compare: there a finding is accepted only
 * inside a confirmed change it names, and everything else goes to the human.
 */
export function classifyNewFinding(finding: ReportedFinding, input: { followUp: boolean; requirements: readonly string[]; changes: readonly ReviewChange[] | null; comparisonComplete?: boolean }): { disposition: FindingDisposition; why?: string } {
	if (finding.kind === "nonblocking") return { disposition: "nonblocking" };
	if (!finding.requirement || !input.requirements.includes(finding.requirement)) return { disposition: "recommendation", why: "no registered requirement" };
	if (!input.followUp) return { disposition: "blocking" };
	const location = parseLocation(finding.location)!;
	if (!input.changes) return { disposition: "recommendation", why: "the Hub cannot confirm the change without a comparison" };
	const changedFiles = new Set(input.changes.map(change => change.file));
	const named = finding.change ? input.changes.find(change => change.id === finding.change) : undefined;
	if (input.comparisonComplete === false) return named && insideChange(location, named)
		? { disposition: "blocking" }
		: { disposition: "recommendation", why: "the comparison is incomplete and the Hub cannot confirm this change" };
	if (!named) return changedFiles.has(location.file)
		? { disposition: "recommendation", why: finding.change ? `unknown change ${finding.change}` : "names no change of the comparison" }
		: { disposition: "late", why: "untouched code" };
	if (insideChange(location, named)) return { disposition: "blocking" };
	if (!changedFiles.has(location.file)) return { disposition: "blocking", why: `regression of ${named.id} in an unchanged file` };
	return { disposition: "recommendation", why: `in a changed file outside ${named.id}` };
}

const openReviewerFindings = (ledger: FindingsLedger | null) => (ledger?.findings ?? []).filter(item => item.status === "open" && (item.disposition === "blocking" || item.disposition === "nonblocking"));

/** Applies one review report to the ledger. An invalid report changes nothing. */
/**
 * `fresh`: a new list that carries the previous list's open findings (a review focus, changed
 * requirements or a wider scope). The carried findings still need a status; new findings are
 * placed as in a first round.
 */
export function evaluateReviewReport(input: { prior: FindingsLedger | null; binding: ReviewBinding; report: unknown; requirements: readonly string[]; changes: readonly ReviewChange[] | null; comparisonComplete?: boolean; fresh?: boolean }): ReviewVerdict {
	const prior = input.prior;
	const reject = (problems: ReportProblem[]): ReviewVerdict => ({ valid: false, complete: false, problems, ledger: prior, accepted: [], toHuman: [], openBlocking: openReviewerFindings(prior).filter(item => item.disposition === "blocking").map(item => item.id), passes: false });
	if (prior) {
		const continued = ledgerContinues(prior, input.binding);
		if (!continued.continues) return reject([{ kind: "binding_mismatch", detail: `${continued.reason}: start a new findings list` }]);
	}
	const parsed = parseReviewReport(input.report);
	if ("problems" in parsed) return reject(parsed.problems);
	const { report } = parsed;
	const open = new Map(openReviewerFindings(prior).map(item => [item.id, item]));
	const problems: ReportProblem[] = [];
	const seen = new Set<string>();
	for (const status of report.statuses) {
		if (seen.has(status.id)) { problems.push({ kind: "duplicate_id", id: status.id }); continue; }
		seen.add(status.id);
		if (!open.has(status.id)) problems.push({ kind: "unknown_id", id: status.id });
	}
	if (problems.length) return reject(problems);

	const round = (prior?.round ?? 0) + 1;
	const byId = new Map(report.statuses.map(status => [status.id, status]));
	const findings: LedgerFinding[] = (prior?.findings ?? []).map(item => {
		const status = byId.get(item.id);
		if (!status) return { ...item };
		return { ...item, status: status.status, statusRound: round, ...(status.status === "withdrawn" ? { why: status.reason } : {}) };
	});
	const missing = [...open.keys()].filter(id => !byId.has(id));
	let next = findings.reduce((max, item) => Math.max(max, Number(item.id.slice(1))), 0);
	const accepted: string[] = [], toHuman: LedgerFinding[] = [];
	for (const finding of report.findings) {
		const placed = classifyNewFinding(finding, { followUp: !!prior && !input.fresh, requirements: input.requirements, changes: input.changes, comparisonComplete: input.comparisonComplete });
		const item: LedgerFinding = {
			id: `F${++next}`, disposition: placed.disposition, location: parseLocation(finding.location)!, requirement: finding.requirement ?? null,
			summary: finding.summary, change: finding.change ?? null, status: "open", round, statusRound: round, ...(placed.why ? { why: placed.why } : {}),
		};
		findings.push(item);
		if (item.disposition === "blocking" || item.disposition === "nonblocking") accepted.push(item.id); else toHuman.push(item);
	}
	// The list keeps the scope it was started for: a narrower round does not shrink what a later round may review.
	const ledger: FindingsLedger = { round, binding: { ...input.binding, scope: [...(prior?.binding.scope ?? input.binding.scope)] }, findings };
	const openBlocking = findings.filter(item => item.disposition === "blocking" && item.status === "open").map(item => item.id);
	const complete = missing.length === 0;
	return { valid: true, complete, problems: missing.map(id => ({ kind: "missing_status" as const, id })), ledger, accepted, toHuman, openBlocking, passes: complete && openBlocking.length === 0 };
}

/** The fenced block a reviewer without submit_result (a coms peer) ends its reply with. */
export const REVIEW_FINDINGS_FENCE = "review-findings";

/**
 * The reviewer's findings list: submit_result's `review` field when the child submitted one,
 * otherwise the last ```review-findings block of the reply. Not found is null; a block that is
 * not JSON comes back as a malformed report, so the list is refused, never guessed.
 */
export function extractReviewReport(input: { submitted?: unknown; output: string }): { source: "submit_result" | "block"; raw: unknown } | null {
	const submitted = input.submitted as { review?: unknown } | null | undefined;
	if (submitted && typeof submitted === "object" && submitted.review !== undefined) return { source: "submit_result", raw: submitted.review };
	const blocks = [...String(input.output ?? "").matchAll(/^```review-findings[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm)];
	const body = blocks.at(-1)?.[1];
	if (body === undefined) return null;
	try { return { source: "block", raw: JSON.parse(body) }; } catch { return { source: "block", raw: "not JSON" }; }
}

/** The reviewer's own open findings, by number, as the next round's instructions list them. */
export function openFindingsForReviewer(ledger: FindingsLedger | null): string[] {
	return openReviewerFindings(ledger).map(item => `${item.id} ${item.disposition} ${item.location.file}${item.location.line ? `:${item.location.line}` : ""}${item.requirement ? ` [${item.requirement}]` : ""}: ${item.summary}`);
}

const DISPOSITIONS: readonly FindingDisposition[] = ["blocking", "nonblocking", "recommendation", "late"];
/** A ledger read back from the journal: whole or not at all. */
export function isFindingsLedger(value: unknown): value is FindingsLedger {
	const ledger = value as FindingsLedger | null;
	if (!ledger || typeof ledger !== "object" || !Number.isSafeInteger(ledger.round) || ledger.round < 1 || !Array.isArray(ledger.findings)) return false;
	const b = ledger.binding;
	if (!b || typeof b.taskId !== "string" || !b.taskId || typeof b.revision !== "string" || typeof b.requirementsVersion !== "string" || !(b.baseRevision === null || typeof b.baseRevision === "string") || !Array.isArray(b.scope) || !b.scope.every(path => typeof path === "string")) return false;
	const ids = new Set<string>();
	return ledger.findings.every(item => !!item && FINDING_ID.test(item.id) && !ids.has(item.id) && !!ids.add(item.id)
		&& DISPOSITIONS.includes(item.disposition) && STATUSES.includes(item.status)
		&& !!item.location && typeof item.location.file === "string" && !!parseLocation(item.location.file) && (item.location.line === null || (Number.isSafeInteger(item.location.line) && item.location.line > 0))
		&& (item.requirement === null || typeof item.requirement === "string") && typeof item.summary === "string" && !!item.summary
		&& (item.change === null || (typeof item.change === "string" && CHANGE_ID.test(item.change)))
		&& Number.isSafeInteger(item.round) && Number.isSafeInteger(item.statusRound) && (item.why === undefined || typeof item.why === "string"));
}
