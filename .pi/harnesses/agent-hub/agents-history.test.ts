import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { registerAgentsHistory } from "./commands/agents-history.ts";
import type { CommandContext } from "./commands/context.ts";
import { createDurableEntry } from "./durable-entry.ts";
import { durableHubStoreAddress, publishRecord, receiptPath } from "./durable-entry-store.ts";
import { createExecutionHistoryStore, type ExecutionHistoryStore } from "./ui/history-store.ts";

// Match Pi's extension-loader aliases, using the actual TUI implementation.
registerHooks({ resolve(specifier, context, nextResolve) {
	if (specifier === "@mariozechner/pi-coding-agent" || specifier === "@mariozechner/pi-tui") {
		return nextResolve(specifier.replace("@mariozechner/", "@earendil-works/"), context);
	}
	return nextResolve(specifier, context);
} });
const { openHistory } = await import("./ui/history.ts");

function historyCommand(store: ExecutionHistoryStore) {
	const events = new Map<string, (event: object, ctx: ExtensionContext) => void>();
	type Command = { handler(args: string, ctx: ExtensionContext): Promise<void> };
	const commands = new Map<string, Command>();
	const pi = {
		on: (name: string, hook: (event: object, ctx: ExtensionContext) => void) => events.set(name, hook),
		registerCommand: (name: string, command: Command) => commands.set(name, command),
		registerMessageRenderer() {}, getFlag() {}, getThinkingLevel() {}, sendMessage() {},
	} as unknown as ExtensionAPI;
	let output = "";
	const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
	const ui = {
		setStatus() {}, setWidget() {},
		async custom(factory: (tui: object, theme: object) => { render(width: number): string[] }) {
			output = factory({ terminal: { rows: 24 }, requestRender() {} }, theme).render(100).join("\n");
		},
	};
	registerAgentsHistory(pi, { handleAgentsHistory: (_args, ctx) => openHistory(ctx, store, () => "Agent Hub") } as CommandContext);
	return { pi, events, ui, async render() {
		await commands.get("af-agents-history")!.handler("", { ui } as unknown as ExtensionContext);
		return output;
	} };
}

test("Durable lifecycle renders the admitted model, nested workers and unioned waits through /af-agents-history", async t => {
	const root = mkdtempSync(join(tmpdir(), "af-agents-history-"));
	const cwd = join(root, "worktree");
	const agentDir = join(root, "agent");
	const host = join(root, "fixture-host.mjs");
	t.after(() => rmSync(root, { force: true, recursive: true }));
	mkdirSync(cwd);
	mkdirSync(agentDir);
	writeFileSync(host, ""); // The test publishes receipts at known times, with no model or external service.
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => { if (original === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = original; });

	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
	const history = createExecutionHistoryStore();
	const { pi, events, ui, render } = historyCommand(history);
	const sessionId = "e0bbec46-c9b4-40e4-9395-28c556048126";
	const model = { provider: "fixture", id: "model-id", name: "Actual Model" };
	const ctx = { cwd, mode: "tui", model, sessionManager: { getSessionId: () => sessionId }, ui } as unknown as ExtensionContext;
	const { directory } = durableHubStoreAddress(agentDir, cwd, "default", sessionId);
	const receiptKeys = () => readdirSync(directory).filter(name => name.endsWith(".command.json")).map(name => name.split(".")[0]);
	const settled: string[] = [];
	const entry = createDurableEntry(pi, async () => "", undefined, host, undefined, undefined, undefined, undefined, undefined, {
		started() {}, settled(_ctx, outcome) { settled.push(outcome.state); },
	}, history);
	events.get("session_start")!({}, ctx);
	t.after(() => events.get("session_shutdown")!({}, ctx));
	const tick = (ms: number) => t.mock.timers.tick(ms);
	await entry.input(ctx, "first");
	assert.equal(entry.busy(), true, "missing initial owner record must not settle the operator");
	const [key] = receiptKeys();
	// Use the same request scope as the live role and forwarded tool callbacks.
	const { requestId } = JSON.parse(readFileSync(join(directory, `${key}.command.json`), "utf8"));
	model.name = "Changed after admission";
	tick(2_000);
	const editor = history.withDurableRequest(requestId, () => history.start("agent", "Editor"));
	tick(1_000);
	const delegate = history.start("delegate", "Verifier", { parent: editor });
	tick(1_000);
	const researcher = await history.withDurableRequest(requestId, async () => {
		await Promise.resolve();
		return history.start("research", "Research r1");
	});
	tick(1_000);
	const answer = Promise.withResolvers<string>();
	const question = history.withDurableTool(requestId, "ask_user", () => answer.promise);
	history.end(delegate, "done");
	tick(3_000);
	history.end(editor, "done");
	tick(2_000);
	history.end(researcher, "done");
	tick(1_000);
	answer.resolve("answered");
	await question; // Combined waits were [2s, 11s], not 6 + 6 + 6 seconds.
	tick(4_000);
	assert.deepEqual(settled, []);
	assert.match(await render(), /● Operator \(Actual Model\) +6sec\n/);
	publishRecord(receiptPath(directory, key), { submissionId: 1, text: "done", conversationUsage: { models: {} } });
	tick(100);
	assert.equal(entry.busy(), false);
	assert.deepEqual(settled, ["stopped"]);

	tick(100_000); // The prior duration must stay frozen and the gap must not enter the total.
	const output = await render();
	assert.match(output, /✓ Operator \(Actual Model\) +6sec\n   │→ ✓ Editor +4sec\n     ✓ Verifier \(delegate\) +2sec\n   │→ ✓ Research r1 +6sec/);
	assert.match(output, /Σ real work 18sec · 2 runs +\(agents 12sec \+ operators 6sec\)/);
	assert.doesNotMatch(output, /Changed after admission/);

	// A chat-only Durable request is recorded, unlike a legacy one.
	model.name = "";
	await entry.input(ctx, "second");
	const secondKey = receiptKeys().find(candidate => candidate !== key)!;
	tick(3_000);
	publishRecord(receiptPath(directory, secondKey), { failure: "fixture failure" });
	tick(100);
	assert.match(await render(), /✗ Operator \(model-id\) +3sec\n/);
	assert.match(await render(), /Σ real work 21sec · 2 runs/);

	// Existing receipts are projected on attach, not re-counted as new operator turns.
	history.reset();
	events.get("session_start")!({}, ctx);
	assert.match(await render(), /No agent activity yet/);
	assert.deepEqual(settled, ["stopped", "stopped"]);
});

test("Legacy chat-only turns stay omitted; legacy dispatch, ask wait and detached helpers render as before", async () => {
	const history = createExecutionHistoryStore();
	const { render } = historyCommand(history);
	history.startTurn(1_000);
	history.endTurn(3_000);
	assert.match(await render(), /No agent activity yet/);
	history.startTurn(60_000);
	history.startAskUser("legacy question", 61_000);
	history.endAskUser("legacy question", 63_000);
	const editor = history.start("agent", "Editor", { startedAt: 62_000 });
	history.end(editor, "done", 66_000);
	history.endTurn(70_000);
	const standalone = history.start("research", "Recovery", { startedAt: 100_000 });
	history.end(standalone, "done", 101_000);
	const output = await render();
	assert.match(output, /✓ Dispatcher \(dispatcher\) +5sec\n   ✓ Editor +4sec\n ✓ Recovery +1sec/);
	assert.match(output, /Σ real work 10sec · 2 runs +\(agents 5sec \+ dispatchers 5sec\)/);
	assert.doesNotMatch(output, /elapsed|Operator/);
});

test("Legacy agent durations render as minutes and seconds through /af-agents-history", async () => {
	const history = createExecutionHistoryStore();
	const { render } = historyCommand(history);
	history.startTurn(1_000);
	const longRun = history.start("agent", "Long run", { startedAt: 1_000 });
	history.end(longRun, "done", 621_000);
	const shortRun = history.start("agent", "Short run", { startedAt: 622_000 });
	history.end(shortRun, "done", 627_000);
	history.endTurn(628_000);
	const output = await render();
	assert.match(output, /✓ Long run +10:20min\n/);
	assert.match(output, /✓ Short run +5sec\n/);
});
