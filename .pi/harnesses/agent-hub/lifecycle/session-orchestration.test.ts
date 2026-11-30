import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applySessionOverrides, resetHubSession } from "./session-orchestration.ts";
import { DEFAULT_OVERRIDES } from "../config/overrides.ts";
import { createModelPolicy } from "../policy/models.ts";
import type { AgentDef } from "../types.ts";

const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");

test("session reset disposes the old fleet UI before context replacement and installs the new one", () => {
	assert.match(source, /clearWidgets: _ctx => \{ fleetUiGeneration\+\+; fleetActions\?\.reset\(\); gridUI\.dispose\(\); \}/);
	assert.match(source, /resetSessionState: ctx => \{[^}]*widgetCtx = ctx;[^}]*gridUI\.reset\(\); \}/);
	assert.match(source, /clearPoolWidget: \(\) => \{\s*gridUI\.dispose\(\);/);
});

test("resetHubSession invokes UI cleanup once in deterministic lifecycle order", () => {
	const calls: string[] = [];
	const call = (name: string) => () => { calls.push(name); };
	const ctx: any = { cwd: "/tmp", ui: { notify() {} } };
	resetHubSession(ctx, {
		registerVersion: call("version"), resetPressure: call("pressure"), captureBaselineTools: call("tools"), resetAccessApproval: call("approval"), terminateResearch: call("terminate"), resetResearch: call("research"), resetHistory: call("history"), resetBudgets: call("budgets"), clearWidgets: call("widgets"), closeDelegationWatchers: call("watchers"), resetSessionState: call("session"), resolveSafety: () => true, resolveDelegate: call("delegate"),
	});
	assert.deepEqual(calls, ["version", "pressure", "tools", "approval", "terminate", "research", "history", "budgets", "widgets", "watchers", "session", "delegate"]);
});

test("overrides-file practice models reach the model policy after its reset; entries for a missing role warn", () => {
	const defs: AgentDef[] = [{ name: "editor", description: "", tools: "", systemPrompt: "", file: "editor.md", model: "p/role", practiceModels: { planning: { model: "p/file" } } }];
	const policy = createModelPolicy({ getAllDefs: () => defs, getActiveDef: () => defs[0], getResearchDefs: () => [], refreshUi() {} });
	const notices: string[] = [];
	const ctx: any = { cwd: "/tmp", ui: { notify: (message: string) => notices.push(message) } };
	const order: string[] = [];
	const noop = () => {};
	applySessionOverrides(ctx, { ...DEFAULT_OVERRIDES, warnings: [], practiceModels: { "editor.planning": { model: "p/overrides", thinking: "high" }, "builder.planning": { model: "p/x" } } }, {
		setLanguage: noop, setReconTimeout: noop, setBudgetOverrides: noop, setWatchdog: noop, resetTurnCounts: noop, resetTaskWindow: noop, updateModeStatus: noop,
		setProjectRules: noop, setProjectDocs: noop,
		resetModelPolicy: () => { order.push("reset"); policy.reset(); },
		setPracticeModelOverrides: value => { order.push("practices"); policy.setConfiguredPracticeSelections(value); },
		getAgentDefs: () => defs, getModelProfiles: () => ({}), deleteModelProfile: noop, allowedModels: () => [], getDispatchPolicyWarnings: () => [], setResearchPersonas: noop,
	});
	assert.deepEqual(order, ["reset", "practices"]);
	assert.deepEqual(policy.resolvedSelection(defs[0], ["planning"]), { model: "p/overrides", thinking: "high", source: "practice:planning:overrides", practice: "planning" });
	assert.ok(notices.some(message => /ignored practice model entry "builder\.planning" — no role definition/.test(message)), notices.join("\n"));
	assert.equal(defs[0].practiceModels?.planning.model, "p/file", "the role file default is not rewritten");
});

import { registerSessionOrchestration, treeMoveRefusal, TREE_MOVE_SKIPPED_STEPS } from "./session-orchestration.ts";
import { SESSION_START_STEP_ORDER, type SessionStartDependencies } from "../session-start.ts";

test("a tree move is refused while Hub work is in flight or an interrupted operation is undecided", () => {
	const quiet = { idle: true, ownsAttempts: false, runningAgents: 0, runningResearch: 0, recoverable: false };
	assert.equal(treeMoveRefusal(quiet), null);
	assert.match(treeMoveRefusal({ ...quiet, idle: false })!, /a run or a compaction is in progress/);
	assert.match(treeMoveRefusal({ ...quiet, ownsAttempts: true })!, /dispatches are still running.*\/af-agents-kill/);
	assert.match(treeMoveRefusal({ ...quiet, runningAgents: 1 })!, /dispatches are still running/);
	assert.match(treeMoveRefusal({ ...quiet, runningResearch: 2 })!, /research is still running/);
	assert.match(treeMoveRefusal({ ...quiet, recoverable: true })!, /\/af-recover/);
});

test("a tree move cancels with the reason, or rebuilds through the session start steps without the monitor restart", async () => {
	const handlers = new Map<string, Function>(), calls: string[] = [], notes: string[] = [];
	const steps = Object.fromEntries(SESSION_START_STEP_ORDER.map(name => [name, async () => { calls.push(name); }])) as SessionStartDependencies;
	let state = { idle: false, ownsAttempts: false, runningAgents: 0, runningResearch: 0, recoverable: false };
	registerSessionOrchestration({ on: (name: string, fn: Function) => handlers.set(name, fn) } as never, steps,
		{ finishEvidence() {}, shutdownComs: async () => {}, shutdownMonitor: async () => {}, removeExemptions() {}, terminateChildren() {}, clearPoolWidget() {} },
		{ state: () => state, beginRestore: () => calls.push("begin"), endRestore: () => calls.push("end") });
	const ctx = { ui: { notify: (message: string) => notes.push(message) } } as never;
	assert.deepEqual(await handlers.get("session_before_tree")!({}, ctx), { cancel: true });
	assert.match(notes[0], /^The Hub stays on this branch: a run or a compaction is in progress/);
	state = { ...state, idle: true };
	assert.equal(await handlers.get("session_before_tree")!({}, ctx), undefined);
	await handlers.get("session_tree")!({}, ctx);
	assert.deepEqual(calls, ["begin", ...SESSION_START_STEP_ORDER.filter(name => name !== "restartMonitor"), "end"]);
	assert.deepEqual([...TREE_MOVE_SKIPPED_STEPS], ["restartMonitor"]);
});

test("every Hub restore reads the current branch, not the whole session file", () => {
	assert.match(source, /const journalEntries = \(ctx: ExtensionContext\): unknown\[\] => ctx\.sessionManager\.getBranch\?\.\(\) \?\? ctx\.sessionManager\.getEntries\(\);/);
	assert.equal((source.match(/sessionManager\.getEntries\(\)/g) ?? []).length, 1, "only the fallback inside journalEntries reads the whole file");
	assert.match(source, /captureBaselineTools: \(\) => \{ if \(sessionRestoreCause !== "tree"\) baselineTools = pi\.getActiveTools\(\); \},/);
});
