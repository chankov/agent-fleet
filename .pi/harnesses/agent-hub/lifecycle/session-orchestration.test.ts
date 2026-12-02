import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applySessionOverrides, resetHubSession } from "./session-orchestration.ts";
import { DEFAULT_OVERRIDES } from "../config/overrides.ts";
import { createModelPolicy } from "../policy/models.ts";
import type { AgentDef } from "../types.ts";

const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");

test("session reset disposes the old fleet UI before context replacement and installs the new one", () => {
	assert.match(source, /const clearHubWidgets = \(\): void => \{ fleetUiGeneration\+\+; fleetActions\?\.reset\(\); gridUI\.dispose\(\); \};/);
	assert.match(source, /clearWidgets: \(\) => clearHubWidgets\(\),/);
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

import { registerSessionOrchestration, treeMoveRefusal } from "./session-orchestration.ts";
import { SESSION_START_STEP_ORDER, type SessionStartDependencies } from "../session-start.ts";

const quiet = { settling: false, compaction: false, ownsAttempts: false, runningAgents: 0, runningResearch: 0, panels: 0, goalConfirmation: false, awaitingDecision: false, retainedInputs: 0, goalFollowUp: false };

test("a tree move is refused while Hub work is in flight or an interrupted operation is undecided", () => {
	assert.equal(treeMoveRefusal(quiet), null);
	assert.match(treeMoveRefusal({ ...quiet, settling: true })!, /still settling the last turn/);
	assert.match(treeMoveRefusal({ ...quiet, compaction: true })!, /context compaction is pending/);
	assert.match(treeMoveRefusal({ ...quiet, ownsAttempts: true })!, /dispatches are still running.*\/af-agents-kill/);
	assert.match(treeMoveRefusal({ ...quiet, runningAgents: 1 })!, /dispatches are still running/);
	assert.match(treeMoveRefusal({ ...quiet, runningResearch: 2 })!, /research is still running/);
	assert.match(treeMoveRefusal({ ...quiet, panels: 1 })!, /poll or debate panel is still running/);
	assert.match(treeMoveRefusal({ ...quiet, goalConfirmation: true })!, /goal confirmation waits for your answer/);
	assert.match(treeMoveRefusal({ ...quiet, awaitingDecision: true })!, /\/af-recover/);
	assert.match(treeMoveRefusal({ ...quiet, retainedInputs: 1 })!, /input you typed is retained/);
	assert.match(treeMoveRefusal({ ...quiet, goalFollowUp: true })!, /follow-up turn is about to start.*\/af-goal pause/);
});

function treeHarness(restore: () => Promise<void>) {
	const handlers = new Map<string, Function>(), calls: string[] = [], notes: string[] = [];
	const steps = Object.fromEntries(SESSION_START_STEP_ORDER.map(name => [name, async () => { calls.push(name); }])) as SessionStartDependencies;
	let state = { ...quiet, runningAgents: 1 };
	registerSessionOrchestration({ on: (name: string, fn: Function) => handlers.set(name, fn) } as never, steps,
		{ finishEvidence() {}, shutdownComs: async () => {}, shutdownMonitor: async () => {}, removeExemptions() {}, terminateChildren() {}, clearPoolWidget() {} },
		{ state: () => state, restore: async () => { calls.push("restore"); await restore(); }, restored: () => calls.push("restored"), failed: (_ctx, error) => calls.push(`failed:${(error as Error).message}`) });
	// Inside session_before_tree Pi reports the session as not idle (tree-pi.integration.test.ts); the Hub does not ask.
	const ctx = { isIdle: () => false, ui: { notify: (message: string) => notes.push(message) } } as never;
	return { handlers, calls, notes, ctx, settle: () => { state = quiet; } };
}

test("a tree move cancels with the reason, or restores the branch without the session start steps", async () => {
	const h = treeHarness(async () => {});
	assert.deepEqual(await h.handlers.get("session_before_tree")!({}, h.ctx), { cancel: true });
	assert.match(h.notes[0], /^The Hub stays on this branch: Hub dispatches are still running/);
	h.settle();
	assert.equal(await h.handlers.get("session_before_tree")!({}, h.ctx), undefined, "ctx.isIdle() is not consulted");
	await h.handlers.get("session_tree")!({}, h.ctx);
	assert.deepEqual(h.calls, ["restore", "restored"], "no session start step runs again");
});

test("a restore that throws after Pi moved the leaf is reported as failed, never as restored", async () => {
	const h = treeHarness(async () => { throw new Error("evidence unreadable"); });
	h.settle();
	await h.handlers.get("session_tree")!({}, h.ctx);
	assert.deepEqual(h.calls, ["restore", "failed:evidence unreadable"]);
});

test("every Hub restore reads the current branch, not the whole session file", () => {
	assert.match(source, /const journalEntries = \(ctx: ExtensionContext\): unknown\[\] => ctx\.sessionManager\.getBranch\?\.\(\) \?\? ctx\.sessionManager\.getEntries\(\);/);
	assert.equal((source.match(/sessionManager\.getEntries\(\)/g) ?? []).length, 2, "only the fallback inside journalEntries and sessionWideEntries read the whole file");
	// The whole file is read for one session-wide fact only: retry grants already spent on any branch.
	assert.match(source, /const sessionWideEntries = \(ctx: ExtensionContext\): unknown\[\] => ctx\.sessionManager\.getEntries\(\);/);
	assert.deepEqual(source.match(/sessionWideEntries\([^)]*\)/g), ["sessionWideEntries(_ctx)"], "one use: the spent-grant scan");
	assert.match(source, /noProgress\.noteSessionHistory\(sessionWideEntries\(_ctx\)\)/);
	assert.match(source, /captureBaselineTools: \(\) => \{ baselineTools = pi\.getActiveTools\(\); \},/);
	// A session start reads the saved state before startup appends its own entries.
	assert.match(source, /resetSession: async \(_ctx\) => \{\n\t\t\t\/\/ A Durable attach opens a new journal[^\n]*\n\t\t\timportAttachedState\(_ctx\);\n[^\n]*\n\t\t\trestoreEntries = journalEntries\(_ctx\); journalGeneration\+\+; treeRestoreFailure = null; goalSwitchFailure = null; capabilityPersistenceHeld = true;/);
	assert.match(source, /restoreRoster: async \(_ctx\) => \{\n\t\t\tawait restoreJournalState\(_ctx, restoreEntries \?\? journalEntries\(_ctx\), "start"\);/);
	assert.match(source, /restoreCapabilityState\(restoreEntries \?\? journalEntries\(_ctx\)\);\n\t\t\trestoreEntries = null;/);
	// A tree move reads the branch once, first, and takes the loadout Pi restored from it.
	assert.match(source, /async function restoreBranch\(ctx: ExtensionContext\): Promise<void> \{\n\t\tconst entries = journalEntries\(ctx\);\n\t\tjournalGeneration\+\+; treeRestoreFailure = null; goalSwitchFailure = null; capabilityPersistenceHeld = true;/);
	assert.match(source, /\/\/ Pi restored the destination's tool loadout before session_tree, as it does on a resume\.\n\t\tbaselineTools = pi\.getActiveTools\(\);/);
	assert.match(source, /const \{ recoveryRestored \} = await restoreJournalState\(ctx, entries, "tree"\);\n[^\n]*\n\t\tif \(!recoveryRestored\) throw new Error\([^\n]*\n\t\trestoreCapabilityState\(entries\);/);
	// Session start releases its hold and snapshot even when a step throws.
	assert.match(source, /\}, \(\) => \{\n[^\n]*\n\t\trestoreEntries = null; capabilityPersistenceHeld = false;\n\t\}\);/);
});
