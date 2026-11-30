// /tree moves the session to another leaf of the same file. The Hub rebuilds its
// journal-backed state (task identity, process state, ledger, goal, capability packs)
// from the branch it moved to, as a resume does, and refuses the move while its own work
// is in flight. The production Hub runs in a child process against a fake Pi with a real
// tree; the fake navigates as Pi 1.1.0 does (tree-pi.integration.test.ts pins that).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const harness = (indexUrl: string, goalUrl: string) => `
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
const stub = "export const copyToClipboard=()=>{},getMarkdownTheme=()=>({}),getAgentDir=()=>process.env.HOME,isToolCallEventType=(name,event)=>event.toolName===name;export class CustomEditor{};export class DynamicBorder{};";
const tui = "export const Key={},matchesKey=()=>false,isKeyRelease=()=>false,truncateToWidth=s=>s,visibleWidth=s=>s.length,wrapTextWithAnsi=s=>[s];export class Text{};export class Container{addChild(){}};export class Spacer{};export class Box{};export class Markdown{};";
registerHooks({ resolve(specifier, context, next) {
	if (specifier === "@mariozechner/pi-coding-agent") return { url: "data:text/javascript," + encodeURIComponent(stub), shortCircuit: true };
	if (specifier === "@mariozechner/pi-tui") return { url: "data:text/javascript," + encodeURIComponent(tui), shortCircuit: true };
	return next(specifier, context);
} });
const { default: register } = await import(${JSON.stringify(indexUrl)});
const { createGoalRecord } = await import(${JSON.stringify(goalUrl)});

// A session file holds a tree: every entry hangs under the leaf it was appended at.
const handlers = new Map(), commands = new Map(), tools = new Map(), entries = [], notes = [], followUps = [];
let leaf = null, seq = 0, running = false, navigating = false, failBranch = false, failType = null, failAfter = null, failNext = false;
// failType: the next append of that type fails. failAfter: the append right after that type fails (a crash after it).
const append = (customType, data) => {
	if (failNext || failType === customType) { failNext = false; failType = null; throw new Error("disk full"); }
	const id = "e" + (++seq); entries.push({ type: "custom", id, parentId: leaf, customType, data, timestamp: new Date(seq * 1000).toISOString() }); leaf = id;
	if (failAfter === customType) { failAfter = null; failNext = true; }
};
const branch = () => { const byId = new Map(entries.map(e => [e.id, e])); const out = []; for (let id = leaf; id;) { const e = byId.get(id); if (!e) break; out.unshift(e); id = e.parentId; } return out; };
const pi = new Proxy({
	events: { on() { return () => {}; }, emit() {} },
	on(name, fn) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); },
	registerCommand(name, value) { commands.set(name, value); }, registerTool(value) { tools.set(value.name, value); },
	appendEntry: append, getFlag(name) { return name === "solo" ? true : undefined; }, getActiveTools() { return ["read", "bash", "edit", "write"]; }, getAllTools() { return []; },
	setActiveTools() {}, getThinkingLevel() { return "off"; }, sendUserMessage(text) { followUps.push(text); }, sendMessage() {},
}, { get(target, key) { return key in target ? target[key] : () => {}; } });
// Like Pi 1.1.0: navigating the tree counts as compaction, so isIdle() is false inside both tree events.
const ctx = {
	cwd: process.cwd(), model: { provider: "fake", id: "worker", contextWindow: 100000 }, hasUI: false, isIdle: () => !running && !navigating, abort() {}, getContextUsage: () => undefined,
	sessionManager: { getEntries: () => entries.slice(), getBranch: () => { if (failBranch) { failBranch = false; throw new Error("branch unreadable"); } return branch(); }, getSessionId: () => "tree-fixture", getSessionFile: () => undefined, getLeafId: () => leaf },
	ui: { notify(message) { notes.push(String(message)); }, select: async () => undefined, setStatus() {}, setWidget() {}, setFooter() {}, setEditorText() {}, getEditorText: () => "", setWorkingMessage() {}, setTitle() {} },
};
register(pi);
const emit = async (name, event) => { let last; for (const fn of handlers.get(name) || []) { const result = await fn(event, ctx); if (result !== undefined) last = result; } return last; };
const prompt = async () => (await emit("before_agent_start", { type: "before_agent_start", prompt: "x", systemPrompt: "" }))?.systemPrompt ?? "";
const call = async (name, params) => { const result = await tools.get(name).execute(name + "-" + seq, params, undefined, undefined, ctx); assert.notEqual(result.isError, true, name + ": " + JSON.stringify(result.content)); return result; };
// The task the latest ledger record on the branch belongs to; a goal transition carries the new task's ledger.
const ledgerTask = () => { const e = branch().filter(e => e.customType === "agent-hub-assertion-ledger" || e.customType === "agent-hub-goal-transition").at(-1); return e?.customType === "agent-hub-goal-transition" ? e.data.newTaskId : e?.data?.taskId; };
const capabilities = () => branch().filter(e => e.customType === "agent-hub-capability-packs").at(-1)?.data;
const goalStatus = async () => { notes.length = 0; await commands.get("af-goal").handler("", ctx); return notes.join("\\n"); };
// Pi's navigateTree: refused before any event during a run; no event for the current leaf.
const moveTo = async target => {
	if (running) throw new Error("Wait for the current response to finish before navigating the session tree.");
	if (target === leaf) return "unchanged";
	navigating = true;
	try {
		const refused = await emit("session_before_tree", { type: "session_before_tree" });
		if (refused?.cancel) return false;
		leaf = target;
		await emit("session_tree", { type: "session_tree", newLeafId: target });
		return true;
	} finally { navigating = false; }
};

`;
const script = (indexUrl: string, goalUrl: string) => harness(indexUrl, goalUrl) + `// Branch A: task A, low risk, small scope, ledger A-1, no goal.
await emit("session_start", { type: "session_start" });
await emit("input", { text: "Build the CSV importer", source: "interactive" });
await call("set_risk_scope", { risk: "low", scope: "small", reason: "synthetic task A" });
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }] });
const taskA = ledgerTask();
assert.ok(taskA, "task A is journaled");
// A second short request without a goal stays in the same task: only a confirmed goal (or a new session) starts one.
await emit("input", { text: "Also accept semicolons as separators", source: "interactive" });
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }] });
assert.equal(ledgerTask(), taskA, "two requests without a goal are one task");
const leafA = leaf;
let state = await prompt();
assert.match(state, /process: risk low; scope small/);
assert.match(state, /A-1/);

// The same branch goes on with a new task, its own ledger and a capability decision.
await emit("input", { text: "Now build the PDF exporter instead", source: "interactive" });
// Only a confirmed goal starts a new task: the human confirms one (first option), then clears it; task B stays.
ctx.hasUI = true; ctx.ui.select = async (_question, options) => options[0];
await commands.get("af-goal").handler("--ledger build the PDF exporter", ctx);
ctx.hasUI = false; ctx.ui.select = async () => undefined;
await commands.get("af-goal").handler("clear", ctx);
followUps.length = 0; // goal B's own follow-up belongs to the cleared goal
const classifiedB = await call("set_risk_scope", { risk: "high", scope: "wide", reason: "the exporter touches every output path" });
assert.equal(classifiedB.details?.status, "ok", JSON.stringify(classifiedB.content));
await call("set_assertions", { assertions: [{ id: "B-1", tag: "test", text: "the exporter writes PDF", source: "user request" }] });
const taskB = ledgerTask();
assert.ok(taskB && taskB !== taskA, "a new task on this branch");
append("agent-hub-capability-packs", { ...capabilities(), confirmation: { workspace: "declined" } });
// A resume adopts the saved decision; startup's own reset does not shadow it with a default.
await emit("session_start", { type: "session_start" });
assert.equal(capabilities()?.confirmation?.workspace, "declined", "a resume keeps the saved capability decision");
assert.equal(ledgerTask(), taskB);

// A new goal starts a new task as one journal record. When that record cannot be written, nothing changes.
failType = "agent-hub-goal-transition";
ctx.hasUI = true; ctx.ui.select = async (_question, options) => options[0];
notes.length = 0;
await commands.get("af-goal").handler("--ledger ship the exporter", ctx);
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.match(notes.join("\\n"), /could not be saved to the session journal \\(disk full\\); nothing changed/);
assert.equal(ledgerTask(), taskB);
assert.match(await goalStatus(), /Hub goal · cleared/, "only the cleared goal of task B");
assert.match(await prompt(), /process: risk high; scope wide/);

// "No" changes nothing: the task, ledger and goal stay, after exactly one question.
let asked = 0;
ctx.hasUI = true; ctx.ui.select = async (_question, options) => { asked++; return options[1]; };
notes.length = 0;
await commands.get("af-goal").handler("--ledger ship the exporter", ctx);
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.equal(asked, 1, "one question");
assert.match(notes.join("\\n"), /declined this goal; nothing changed/);
assert.equal(ledgerTask(), taskB);
assert.match(await goalStatus(), /Hub goal · cleared/, "only the cleared goal of task B");
assert.match(await prompt(), /process: risk high; scope wide/);

// The human confirms a goal through /af-goal --ledger. While the question waits, the Hub stays.
let answer;
asked = 0;
ctx.hasUI = true; ctx.ui.select = (_question, options) => { asked++; return new Promise(resolve => { answer = () => resolve(options[0]); }); };
const confirming = commands.get("af-goal").handler("--ledger ship the exporter", ctx);
await new Promise(resolve => setImmediate(resolve));
assert.ok(answer, "the confirmation is asked");
assert.equal(await moveTo(leafA), false);
assert.match(notes.at(-1), /The Hub stays on this branch: a goal confirmation waits for your answer/);
answer(); await confirming;
assert.equal(asked, 1, "the new goal and its new task take one question");
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.match(await goalStatus(), /ship the exporter[\\s\\S]*active|active[\\s\\S]*ship the exporter/);
// The confirmed goal started task C: the ledger became its checklist, its process state and capability decisions start fresh.
const taskC = ledgerTask();
assert.ok(taskC && taskC !== taskB, "the confirmed goal started a new task");
state = await prompt();
assert.match(state, /process: risk unknown; scope unknown/);
assert.match(state, /B-1/);
assert.match(state, /You have these active packs: [^.]*verification/, "the goal's new task keeps the ledger tools");
append("agent-hub-capability-packs", { ...capabilities(), confirmation: { workspace: "declined" } });
const leafB = leaf;

// The active goal sent its follow-up: until that run starts, the move would carry it to another branch.
assert.equal(followUps.length, 1);
assert.equal(await moveTo(leafA), false);
assert.match(notes.at(-1), /The Hub stays on this branch: the goal's follow-up turn is about to start/);
// Pi delivers it: input, then its run shows the follow-up as its prompt. (No model runs here, so the run is not settled.)
await emit("input", { text: followUps[0], source: "extension" });
await emit("agent_start", { type: "agent_start" });
await emit("message_start", { type: "message_start", message: { role: "user", content: [{ type: "text", text: followUps[0] }] } });

// Pi refuses a move during a run before any event; the Hub is not asked.
running = true;
await assert.rejects(moveTo(leafA), /Wait for the current response/);
running = false;

// To the earlier leaf: task A, its process state and ledger; no goal.
assert.equal(await moveTo(leafA), true);
assert.match(notes.at(-1), /restored its task, ledger, process state and goal/);
state = await prompt();
assert.match(state, /process: risk low; scope small/);
assert.match(state, /A-1/);
assert.doesNotMatch(state, /B-1/);
assert.doesNotMatch(state, /goal \\(human-confirmed/);
assert.match(await goalStatus(), /No Hub goal is set/);
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }, { id: "A-2", tag: "test", text: "bad rows are reported", source: "user request" }] });
assert.equal(ledgerTask(), taskA, "work on this branch continues under task A");
const leafA2 = leaf;

// A restore that fails after Pi moved the leaf is reported and fences dependent work.
failBranch = true;
assert.equal(await moveTo(leafB), true, notes.at(-1));
assert.match(notes.at(-1), /could not finish restoring its state from this branch \\(branch unreadable\\)/);
const fenced = await tools.get("set_assertions").execute("fenced", { assertions: [{ id: "B-9", tag: "test", text: "never saved", source: "user request" }] }, undefined, undefined, ctx);
assert.match(JSON.stringify(fenced.content), /did not finish restoring/);
assert.match(await prompt(), /BLOCKED: The Hub did not finish restoring its state from this branch/);
// Moving again is the way out: the next restore lifts the fence.
assert.equal(await moveTo(leafA2), true, notes.at(-1));
assert.doesNotMatch(await prompt(), /did not finish restoring/);
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }, { id: "A-2", tag: "test", text: "bad rows are reported", source: "user request" }] });

// Back to branch B: its latest task (C), ledger, capability decision and goal, paused with the reason.
assert.equal(await moveTo(leafB), true);
state = await prompt();
assert.match(state, /process: risk unknown; scope unknown/);
assert.equal(ledgerTask(), taskC);
assert.match(state, /B-1/);
assert.doesNotMatch(state, /A-2/);
let status = await goalStatus();
assert.match(status, /ship the exporter/);
assert.match(status, /paused: session resumed[\\s\\S]*You moved in the session tree/);
assert.equal(capabilities()?.confirmation?.workspace, "declined", "a tree move keeps the branch's capability decision");

// A resume left on branch B restores branch B, although branch A's entries are newer in the file.
await emit("session_start", { type: "session_start" });
state = await prompt();
assert.match(state, /process: risk unknown; scope unknown/);
assert.match(state, /B-1/);
status = await goalStatus();
assert.match(status, /ship the exporter/);
assert.match(status, /paused/);
assert.equal(capabilities()?.confirmation?.workspace, "declined", "a resume keeps the saved capability decision");

// A new goal whose switch fails after its record was written (a crash there leaves the same journal):
// dependent work is refused until a resume restores the new task from the record.
failAfter = "agent-hub-goal-transition";
ctx.hasUI = true; ctx.ui.select = async (_question, options) => options[0];
notes.length = 0;
await commands.get("af-goal").handler("--ledger ship the exporter and its docs", ctx);
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.match(notes.join("\\n"), /were recorded, but the Hub could not switch to them \\(disk full\\)/);
const recorded = branch().filter(e => e.customType === "agent-hub-goal-transition").at(-1).data;
assert.equal(recorded.oldTaskId, taskC);
assert.match(await prompt(), /BLOCKED: The Hub recorded a confirmed new goal and its task but did not finish switching/);
const refusedWork = await tools.get("set_assertions").execute("fenced-2", { assertions: [{ id: "C-9", tag: "test", text: "never saved", source: "user request" }] }, undefined, undefined, ctx);
assert.match(JSON.stringify(refusedWork.content), /recorded but not applied/);
await emit("session_start", { type: "session_start" });
state = await prompt();
assert.doesNotMatch(state, /BLOCKED/);
assert.equal(ledgerTask(), recorded.newTaskId);
assert.match(state, /process: risk unknown; scope unknown/);
assert.match(state, /B-1/);
status = await goalStatus();
assert.match(status, /ship the exporter and its docs/);
assert.match(status, /paused/);
assert.doesNotMatch(status, /ship the exporter"/, "the previous goal stays with the previous task");
// A new goal while another goal is held: its new task still opens with the ledger tools.
ctx.hasUI = true; ctx.ui.select = async (_question, options) => options[0];
await commands.get("af-goal").handler("--ledger ship the exporter with a demo", ctx);
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.notEqual(ledgerTask(), recorded.newTaskId, "the replacing goal started its own task");
assert.match(await prompt(), /You have these active packs: [^.]*verification/, "a goal that replaces a held goal keeps the ledger tools");
// Pi closes the session; the Hub releases its endpoints and the process can exit.
await emit("session_shutdown", { type: "session_shutdown" });
console.log("TREE_RESTORE_OK");
`;

function runHub(t: { after(fn: () => void): void }, source: (indexUrl: string, goalUrl: string) => string, marker: RegExp) {
	const root = mkdtempSync(join(tmpdir(), "tree-restore-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, ".ai"));
	writeFileSync(join(root, ".ai", "agent-fleet.json"), JSON.stringify({ features: { system1: false } }));
	mkdirSync(join(root, ".pi", "agents", "personas"), { recursive: true });
	// An observable revision, so a confirmed goal stays active instead of pausing as blocked.
	writeFileSync(join(root, ".gitignore"), "home/\n");
	for (const git of [["init", "-q"], ["add", "-A"], ["-c", "user.name=tree", "-c", "user.email=tree@example.invalid", "commit", "-qm", "init"]]) {
		const done = spawnSync("git", git, { cwd: root, encoding: "utf8" });
		assert.equal(done.status, 0, `git ${git.join(" ")}: ${done.stderr}`);
	}
	const result = spawnSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "--eval", source(new URL("./index.ts", import.meta.url).href, new URL("./goal.ts", import.meta.url).href)], {
		cwd: root, encoding: "utf8", timeout: 50000,
		env: { PATH: process.env.PATH, HOME: root, TERM: "dumb", NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --experimental-transform-types` },
	});
	assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
	assert.match(result.stdout, marker);
}

test("/tree rebuilds the Hub's task, process state, ledger and goal from the branch it moved to", { timeout: 60000 }, t => {
	runHub(t, script, /TREE_RESTORE_OK/);
});

// A session journaled before set_risk_scope replaced set_task_tier: its tool results, the task reset
// the old tool wrote, a process record with a declared tier and a tool catalog naming the old tool.
const oldSession = (indexUrl: string, goalUrl: string) => harness(indexUrl, goalUrl) + `
append("agent-hub-process-state", { schema: "agent-fleet.process-obligations/v1", risk: "high", scope: "wide", budgetTier: "project", obligations: {}, state: { risk: "high", scope: "wide", changedFiles: [] } });
const earlier = leaf;
append("agent-hub-tool-catalog", { snapshot: { schema: "agent-fleet.tool-catalog-state/v1", catalogVersion: "old", tools: ["read", "set_task_tier", "dispatch_agent"], mode: "operator" } });
entries.push({ type: "message", id: "m" + (++seq), parentId: leaf, message: { role: "toolResult", toolName: "set_task_tier", toolCallId: "old-1", content: [{ type: "text", text: "Tier set" }], details: { status: "ok", tier: "feature", newTask: true, newTaskId: "old-task" } } }); leaf = "m" + seq;
append("agent-hub-task-reset", { schema_version: 1, source: "tool:set_task_tier", label: null, prior: { tier: "feature" } });
append("agent-hub-process-state", { schema: "agent-fleet.process-obligations/v1", risk: "low", scope: "small", budgetTier: "feature", obligations: {}, state: { risk: "low", scope: "small", changedFiles: [] } });
await emit("session_start", { type: "session_start" });
const state = await prompt();
assert.match(state, /process: risk low; scope small/, "the old process record restores");
assert.doesNotMatch(state, /\\btier\\b|turn dispatches|task dispatches/, "its tier is ignored and no counters reach the prompt");
assert.ok(tools.has("set_risk_scope") && !tools.has("set_task_tier"), "only the new tool is registered");
const classified = await call("set_risk_scope", { risk: "low", scope: "small", reason: "continuing the old session" });
assert.ok(["ok"].includes(classified.details?.status), JSON.stringify(classified.content));
notes.length = 0;
await commands.get("af-audit")?.handler("", ctx);
assert.ok(notes.length, "/af-audit reports for the old session");
assert.doesNotMatch(notes.join("\\n"), /budgetTier|budget tier/, "the audit ignores the old tier");
// /tree to an older leaf of the same old session restores that branch's process state, tier ignored.
assert.equal(await moveTo(earlier), true);
assert.match(await prompt(), /process: risk high; scope wide/);
assert.doesNotMatch(await prompt(), /\\btier\\b/);
console.log("OLD_SESSION_OK");
`;

test("a session journaled with set_task_tier and a tier restores, moves in the tree and audits without error; the tier is ignored", { timeout: 60000 }, t => {
	runHub(t, oldSession, /OLD_SESSION_OK/);
});
