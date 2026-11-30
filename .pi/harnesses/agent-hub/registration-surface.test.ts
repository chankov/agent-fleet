import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const fixturePath = new URL("./fixtures/registration-surface.json", import.meta.url);
const loaderUrl = new URL(
	"../../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js",
	import.meta.url,
);

function sortedKeys(collection: Map<string, unknown>): string[] {
	return [...collection.keys()].sort();
}

function removeAddedSignalListeners(signal: NodeJS.Signals, before: Set<NodeJS.SignalsListener>): void {
	for (const listener of process.listeners(signal)) {
		if (!before.has(listener)) process.removeListener(signal, listener);
	}
}

test("agent-hub registration surface matches the checked-in fixture", async () => {
	const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
	const sigintBefore = new Set(process.listeners("SIGINT"));
	const sigtermBefore = new Set(process.listeners("SIGTERM"));

	try {
		// Use Pi's production extension loader so this captures registrations made by
		// the executed factory rather than names inferred from source text.
		const { loadExtensions } = await import(loaderUrl.href);
		const result = await loadExtensions([extensionPath], repoRoot);
		assert.deepEqual(result.errors, []);
		assert.equal(result.extensions.length, 1);

		const extension = result.extensions[0];
		const actual = {
			tools: sortedKeys(extension.tools),
			commands: sortedKeys(extension.commands),
			flags: sortedKeys(extension.flags),
		};
		assert.deepEqual(actual, fixture);
		assert.equal(extension.commands.has("af-probe"), false);
		assert.equal(extension.tools.has("af_probe_value"), false);
		for (const name of ["af-audit", "af-recover", "af-retry", "af-watchdog"]) assert.ok(extension.commands.has(name), name);
		assert.equal(extension.commands.has("af-work-mode"), false, "the work-mode command was removed");
        const recoverNotices: string[] = [];
        await extension.commands.get('af-recover')!.handler('retry bad;command attempt', { cwd: repoRoot, ui: { notify: (message: string) => recoverNotices.push(message) } } as any);
        assert.match(recoverNotices.at(-1) ?? '', /Usage: \/af-recover/);
        await extension.commands.get('af-retry')!.handler('bad;command', { cwd: repoRoot, ui: { notify: (message: string) => recoverNotices.push(message) } } as any);
        assert.match(recoverNotices.at(-1) ?? '', /Usage: \/af-retry/);
		const notices: string[] = [];
		const watchdog = extension.commands.get("af-watchdog")!;
		const watchdogCtx = { cwd: repoRoot, ui: { notify: (message: string) => notices.push(message) } } as any;
		await watchdog.handler("", watchdogCtx);
		const initialMode = (notices.at(-1) ?? "").match(/System 1 · watchdog · configured [^\n]+/i)?.[0];
		assert.ok(initialMode, "read-only command reports the consumer mode");
		await watchdog.handler("on", watchdogCtx);
		await watchdog.handler("", watchdogCtx);
		assert.match(notices.at(-1) ?? "", /Drift watchdog: on \(hub-wide\)/);
		assert.ok((notices.at(-1) ?? "").includes(initialMode), "arming Layer 1 must not activate System 1");
		await watchdog.handler("auto", watchdogCtx); // restore the in-memory hub setting for this loader run

		// Exercise the real renderer through Pi's alias-aware production loader.
		const dispatch = extension.tools.get("dispatch_agent")!.definition;
		const rendered = dispatch.renderResult!({ content: [], details: { agent: "builder", status: "completed_unverified", executionStatus: "completed", accepted: false, elapsed: 0 } }, { expanded: false } as any, { fg: (_color: string, text: string) => text, bold: (text: string) => text } as any).render(120).join("\n");
		assert.match(rendered, /acceptance unproven/);
		assert.doesNotMatch(rendered, /✓/, "exit-zero alone must not display acceptance");
		assert.ok(extension.tools.has("set_risk_scope"), "real loader registered set_risk_scope");
		assert.equal(extension.tools.has("set_task_tier"), false, "the tier tool is gone");
		const ctx = { cwd: repoRoot, ui: { notify() {}, setStatus() {} } } as any;
		const setRiskScope = extension.tools.get("set_risk_scope")!.definition;
		const classified = await setRiskScope.execute!("t11", { risk: "high", scope: "wide", reason: "production callback gate" }, new AbortController().signal, () => {}, ctx);
		// Loader-only registration has no live Pi session for authoritative process persistence.
		// Classification must fail closed; actual write gating is exercised in live-hook tests.
		assert.deepEqual(classified.details, { status: "refused", reason: "task_triage_persistence" });
	} finally {
		// The hub installs shutdown hooks when its factory runs. Avoid leaking them
		// into other tests when this file shares a Node test process.
		removeAddedSignalListeners("SIGINT", sigintBefore);
		removeAddedSignalListeners("SIGTERM", sigtermBefore);
	}
});
