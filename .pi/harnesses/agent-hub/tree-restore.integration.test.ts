// /tree moves the session to another leaf of the same file. The Hub rebuilds its
// journal-backed state (task identity, process state, ledger, goal) from the branch
// it moved to, as a resume does, and refuses the move while its own work is in flight.
// The production Hub runs in a child process against a fake Pi with a real tree.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const script = (indexUrl: string, goalUrl: string) => `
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
const handlers = new Map(), commands = new Map(), tools = new Map(), entries = [], notes = [];
let leaf = null, seq = 0, idle = true;
const append = (customType, data) => { const id = "e" + (++seq); entries.push({ type: "custom", id, parentId: leaf, customType, data, timestamp: new Date(seq * 1000).toISOString() }); leaf = id; };
const branch = () => { const byId = new Map(entries.map(e => [e.id, e])); const out = []; for (let id = leaf; id;) { const e = byId.get(id); if (!e) break; out.unshift(e); id = e.parentId; } return out; };
const pi = new Proxy({
	events: { on() { return () => {}; }, emit() {} },
	on(name, fn) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); },
	registerCommand(name, value) { commands.set(name, value); }, registerTool(value) { tools.set(value.name, value); },
	appendEntry: append, getFlag() { return undefined; }, getActiveTools() { return ["read", "bash", "edit", "write"]; }, getAllTools() { return []; },
	setActiveTools() {}, getThinkingLevel() { return "off"; }, sendUserMessage() {}, sendMessage() {},
}, { get(target, key) { return key in target ? target[key] : () => {}; } });
const ctx = {
	cwd: process.cwd(), model: { provider: "fake", id: "worker", contextWindow: 100000 }, hasUI: false, isIdle: () => idle, abort() {}, getContextUsage: () => undefined,
	sessionManager: { getEntries: () => entries.slice(), getBranch: () => branch(), getSessionId: () => "tree-fixture", getSessionFile: () => undefined, getLeafId: () => leaf },
	ui: { notify(message) { notes.push(String(message)); }, select: async () => undefined, setStatus() {}, setWidget() {}, setFooter() {}, setEditorText() {}, getEditorText: () => "", setWorkingMessage() {}, setTitle() {} },
};
register(pi);
const emit = async (name, event) => { let last; for (const fn of handlers.get(name) || []) { const result = await fn(event, ctx); if (result !== undefined) last = result; } return last; };
const prompt = async () => (await emit("before_agent_start", { type: "before_agent_start", prompt: "x", systemPrompt: "" }))?.systemPrompt ?? "";
const call = async (name, params) => { const result = await tools.get(name).execute(name + "-" + seq, params, undefined, undefined, ctx); assert.notEqual(result.isError, true, name + ": " + JSON.stringify(result.content)); return result; };
const ledgerTask = () => branch().filter(e => e.customType === "agent-hub-assertion-ledger").at(-1)?.data?.taskId;
const goalStatus = async () => { notes.length = 0; await commands.get("af-goal").handler("", ctx); return notes.join("\\n"); };
const moveTo = async target => { const refused = await emit("session_before_tree", { type: "session_before_tree" }); if (refused?.cancel) return false; leaf = target; await emit("session_tree", { type: "session_tree", newLeafId: target }); return true; };

// Branch A: task A, low risk, small scope, ledger A-1, no goal.
await emit("session_start", { type: "session_start" });
await emit("input", { text: "Build the CSV importer", source: "interactive" });
await call("set_task_tier", { tier: "feature", risk: "low", scope: "small", reason: "synthetic task A" });
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }] });
const taskA = ledgerTask(), leafA = leaf;
assert.ok(taskA, "task A is journaled");
let state = await prompt();
assert.match(state, /process: risk low; scope small/);
assert.match(state, /A-1/);

// The same branch goes on with a new task, its own ledger and a confirmed goal.
await emit("input", { text: "Now build the PDF exporter instead", source: "interactive" });
// Task A has open obligations, so the human confirms the supersession (first option).
ctx.hasUI = true; ctx.ui.select = async (_question, options) => options[0];
const superseded = await call("set_task_tier", { tier: "feature", risk: "high", scope: "wide", reason: "the human changed tasks", new_task: true });
ctx.hasUI = false; ctx.ui.select = async () => undefined;
assert.notEqual(superseded.details?.status, "refused", JSON.stringify(superseded.content));
await call("set_assertions", { assertions: [{ id: "B-1", tag: "test", text: "the exporter writes PDF", source: "user request" }] });
const taskB = ledgerTask();
assert.ok(taskB && taskB !== taskA, "a new task on this branch");
append("agent-hub-goal", createGoalRecord({ goalId: "goal-b", taskId: taskB, condition: "ship the exporter", source: { kind: "command", label: "/af-goal" },
	assertions: [{ id: "B-1", tag: "test", text: "the exporter writes PDF", source: "user request", status: "open" }], now: 1 }));
const leafB = leaf;

// Moving to the leaf that holds the goal restores it, paused, with the reason.
assert.equal(await moveTo(leafB), true);
assert.match(await goalStatus(), /paused: session resumed[\\s\\S]*You moved in the session tree/);
state = await prompt();
assert.match(state, /process: risk high; scope wide/);
assert.match(state, /B-1/);
assert.doesNotMatch(state, /A-1/);

// A move is refused while the Hub is busy, and the state stays.
idle = false;
assert.equal(await moveTo(leafA), false);
assert.match(notes.at(-1), /The Hub stays on this branch: a run or a compaction is in progress/);
idle = true;

// Back to the earlier leaf: task A, its process state and ledger; no goal.
assert.equal(await moveTo(leafA), true);
state = await prompt();
assert.match(state, /process: risk low; scope small/);
assert.match(state, /A-1/);
assert.doesNotMatch(state, /B-1/);
assert.doesNotMatch(state, /goal \\(human-confirmed/);
assert.match(await goalStatus(), /No Hub goal is set/);
await call("set_assertions", { assertions: [{ id: "A-1", tag: "test", text: "the importer parses CSV", source: "user request" }, { id: "A-2", tag: "test", text: "bad rows are reported", source: "user request" }] });
assert.equal(ledgerTask(), taskA, "work on this branch continues under task A");

// A resume left on branch B restores branch B, although branch A's entries are newer in the file.
leaf = leafB;
await emit("session_start", { type: "session_start" });
state = await prompt();
assert.match(state, /process: risk high; scope wide/);
assert.match(state, /B-1/);
assert.match(await goalStatus(), /Hub goal/);
console.log("TREE_RESTORE_OK");
`;

test("/tree rebuilds the Hub's task, process state, ledger and goal from the branch it moved to", { timeout: 60000 }, t => {
	const root = mkdtempSync(join(tmpdir(), "tree-restore-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, ".ai"));
	writeFileSync(join(root, ".ai", "agent-fleet.json"), JSON.stringify({ features: { system1: false } }));
	mkdirSync(join(root, ".pi", "agents", "personas"), { recursive: true });
	const source = script(new URL("./index.ts", import.meta.url).href, new URL("./goal.ts", import.meta.url).href);
	const result = spawnSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "--eval", source], {
		cwd: root, encoding: "utf8", timeout: 50000,
		env: { PATH: process.env.PATH, HOME: root, TERM: "dumb", NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --experimental-transform-types` },
	});
	assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
	assert.match(result.stdout, /TREE_RESTORE_OK/);
});
