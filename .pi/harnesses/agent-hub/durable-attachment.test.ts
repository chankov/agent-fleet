import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createDurableEntry } from "./durable-entry.ts";
import { commandPath, digest, durableHubStoreAddress, processInstance, publishRecord, writeFleetPhase, receiptPath } from "./durable-entry-store.ts";

for (const [scenario, title] of [
	["queued", "a queued Pi message cannot start a turn in the next session"],
	["peer", "closing the window does not report a peer instruction as failed before its receipt"],
	["widget", "leaving a session removes the operator's live widget and busy state"],
] as const) test(title, async t => {
	const root = mkdtempSync(join(tmpdir(), "fleet-attachment-"));
	const agent = join(root, "agent"), cwd = join(root, "worktree"), host = join(root, "unused.mjs");
	mkdirSync(agent); mkdirSync(cwd); writeFileSync(host, "");
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	const events = new Map<string, (event: object, context: ExtensionContext) => void>();
	let widget: unknown;
	const pi = {
		on: (name: string, handler: (event: object, context: ExtensionContext) => void) => events.set(name, handler),
		registerCommand() {}, registerMessageRenderer() {}, getFlag() {}, getThinkingLevel() {}, sendMessage() {},
	} as unknown as ExtensionAPI;
	const entry = createDurableEntry(pi, async () => "", undefined, host);
	const open = () => {
		const id = randomUUID();
		const ctx = {
			mode: "tui", cwd, sessionManager: { getSessionId: () => id }, model: { provider: "fixture", id: "offline" },
			ui: { setStatus() {}, setWidget(name: string, value: unknown) { if (name === "hub-durable-live") widget = value; } },
		} as unknown as ExtensionContext;
		events.get("session_start")!({}, ctx);
		return { ctx, dir: durableHubStoreAddress(agent, cwd, "default", id).directory };
	};
	const first = open();
	t.after(() => {
		events.get("session_shutdown")!({}, first.ctx);
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		rmSync(root, { recursive: true, force: true });
	});
	if (scenario === "peer") {
		let settled = false;
		void entry.submitInstruction("offline", "inspect").finally(() => { settled = true; }).catch(() => {});
		await new Promise(resolve => setImmediate(resolve));
		assert.ok(entry.busy());
		events.get("session_shutdown")!({}, first.ctx);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(settled, false);
	} else if (scenario === "queued") {
		const pending = entry.input(first.ctx, "only for the first session");
		events.get("session_shutdown")!({}, first.ctx);
		const second = open();
		await pending;
		assert.deepEqual(readdirSync(second.dir).filter(name => name.endsWith(".command.json")), []);
	} else {
		const key = digest("live");
		publishRecord(commandPath(first.dir, key), { requestId: "live", admittedAt: Date.now() });
		publishRecord(join(first.dir, key + ".owner.json"), { pid: process.pid, instance: processInstance(process.pid) });
		publishRecord(join(first.dir, key + ".live.json"), { v: 1, startedAt: 1, updatedAt: 2, phase: "model", activity: Array.from({ length: 12 }, (_, i) => ({ callId: String(i), startedAt: 1, tool: i ? "read" : "ask_user", status: i ? "done" : "waiting" })), text: "1\n2\n3\n4\n5\nprevious answer" });
		for (let i = 0; i < 100 && !widget; i++) await delay(20);
		assert.ok(widget && entry.operator());
		const terminal = { rows: 80 };
		const component = (widget as (tui: { terminal: typeof terminal }) => { render(width: number): string[] })({ terminal });
		assert.equal(component.render(80).length, 18);
		terminal.rows = 16;
		const short = component.render(80);
		assert.equal(short.length, 4);
		assert.match(short[0], /ask_user/);
		assert.match(short.at(-1)!, /previous answer/);
		terminal.rows = 3;
		assert.deepEqual(component.render(80), []);
		events.get("session_shutdown")!({}, first.ctx);
		open();
		assert.equal(widget, undefined);
		assert.equal(entry.operator(), null);
	}
});

for (const notifications of [true, false]) test(`idle observation bounds old reads and sees late acceptance (watch: ${notifications})`, async t => {
	const agent = mkdtempSync(join(tmpdir(), "fleet-observe-"));
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	const id = randomUUID();
	const cwd = join(agent, "worktree"); mkdirSync(cwd);
	const ctx = { cwd, mode: "rpc", sessionManager: { getSessionId: () => id }, ui: { setStatus() {} } } as unknown as ExtensionContext;
	const events = new Map<string, (event: object, context: ExtensionContext) => void>();
	const messages: string[] = [];
	createDurableEntry({
		on: (name: string, handler: (event: object, context: ExtensionContext) => void) => events.set(name, handler),
		registerCommand() {}, registerMessageRenderer() {}, getFlag() {},
		sendMessage({ content }: { content: string }) { messages.push(content); },
	} as unknown as ExtensionAPI, async () => "");
	t.after(() => {
		events.get("session_shutdown")?.({}, ctx);
		t.mock.restoreAll();
		syncBuiltinESMExports();
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		rmSync(agent, { recursive: true, force: true });
	});
	const { directory } = durableHubStoreAddress(agent, cwd, "default", id);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	for (let i = 0; i < 100; i++) {
		const key = digest(String(i));
		writeFileSync(commandPath(directory, key), JSON.stringify({ requestId: String(i), admittedAt: i }));
		writeFileSync(receiptPath(directory, key), JSON.stringify({ submissionId: i, text: "answer" }));
	}
	if (!notifications) {
		t.mock.method(fs, "watch", () => { throw Error("unavailable"); });
		syncBuiltinESMExports();
	}
	events.get("session_start")!({}, ctx);
	const read = t.mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	await delay(240);
	assert.ok(read.mock.calls.filter(call => String(call.arguments[0]).endsWith(".phase.json")).length < 100);
	writeFleetPhase(directory, digest("95"), { phase: "review", acceptance: { revision: "late", evidenceRef: "verified" } });
	for (let i = 0; i < 200 && !messages.some(line => line.includes("revision late")); i++) await delay(25);
	assert.equal(messages.filter(line => line.includes("revision late")).length, 1);
	assert.equal(messages.filter(line => line === "answer").length, 100);
});
