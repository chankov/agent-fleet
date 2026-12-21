import test from "node:test";
import assert from "node:assert/strict";
import { delegateProgress } from "./delegate-progress.ts";

test("one delegate stops on the fifth consecutive failure even across changing errors", () => {
	const stops: string[] = [];
	const child = delegateProgress();
	child.onControl({ terminate: reason => stops.push(String(reason)) });
	for (let i = 0; i < 6; i++) {
		child.onToolStart("grep", "{}", String(i));
		child.onToolEnd("grep", String(i), true, i % 2 ? "Validation failed" : "response hit the output token limit");
		assert.equal(stops.length, i < 4 ? 0 : 1);
	}
	assert.deepEqual(stops, ["drift_stop"]);
	assert.match(child.reason(), /5 consecutive failed/);
});

test("successful repeated searches and corrections preserve progress", () => {
	const child = delegateProgress();
	child.onControl({ terminate: () => assert.fail() });
	for (let i = 0; i < 240; i++) {
		child.onToolStart("grep", "{}", String(i));
		child.onToolEnd("grep", String(i), i % 3 !== 0);
	}
	assert.equal(child.reason(), "");
});

test("human approval waits are excluded from failure streaks", () => {
	let held = true;
	const progress = delegateProgress(() => held);
	progress.onControl({ terminate: () => assert.fail() });
	for (let i = 0; i < 6; i++) {
		progress.onToolStart("read", "{}", String(i));
		progress.onToolEnd("read", String(i), true);
	}
	held = false;
	progress.onToolStart("read", "{}", "retry");
	progress.onToolEnd("read", "retry", false);
});

test("the delegate tool terminates a looping subprocess and returns the cause to its parent", async t => {
	const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { default: register } = await import("./delegate.ts");
	const dir = mkdtempSync(join(tmpdir(), "delegate-loop-"));
	const env = { ...process.env };
	t.after(() => {
		process.env.PATH = env.PATH;
		if (env.AGENT_HUB_DELEGATE_CONFIG === undefined) delete process.env.AGENT_HUB_DELEGATE_CONFIG;
		else process.env.AGENT_HUB_DELEGATE_CONFIG = env.AGENT_HUB_DELEGATE_CONFIG;
		rmSync(dir, { recursive: true, force: true });
	});
	writeFileSync(join(dir, "pi"), `#!/usr/bin/env node
for (let n = 0; n < 5; n++) {
	const call = { toolName: "grep", toolCallId: "id" + n };
	console.log(JSON.stringify({ type: "tool_execution_start", ...call, args: {} }));
	const text = n % 2 ? "pattern: missing" : "response hit the output token limit";
	console.log(JSON.stringify({ type: "tool_execution_end", ...call, isError: true, result: { content: [{ type: "text", text }] } }));
}
setTimeout(() => process.exit(1), 5000);
`, { mode: 0o755 });
	process.env.PATH = dir + ":" + env.PATH;
	process.env.AGENT_HUB_DELEGATE_CONFIG = JSON.stringify({
		persona: "editor", tag: "root", roles: { recon: { model: "fake/recon" } },
		depth: 1, callBudget: 4, remainingSpawns: 4, parentTools: "read,grep,find,ls",
		personaPrompt: "", eventDir: join(dir, "events"), delegateExt: join(dir, "delegate.ts"), cwd: dir,
	});
	let tool: any;
	register({ registerTool(def: unknown) { tool = def; } } as never);
	const result = await tool.execute("loop", { role: "recon", instruction: "map" }, undefined, () => {});
	assert.equal(result.details.status, "drift_stop");
	assert.match(result.content[0].text, /5 consecutive failed.*3 truncated calls.*terminationConfirmed=true/);
});
