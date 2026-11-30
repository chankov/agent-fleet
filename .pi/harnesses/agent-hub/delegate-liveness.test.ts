import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { delegatePids, delegatesGone } from "./delegate-liveness.ts";

test("a delegate that outlives its parent keeps the tree alive; once its group is gone the tree ended", async t => {
	const dir = mkdtempSync(join(tmpdir(), "af-delegate-liveness-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	assert.deepEqual(delegatePids(dir), [], "no delegation events: no delegates");
	assert.equal(delegatesGone(dir), true);
	// delegate.ts spawns each child in its own process group and records its pid.
	const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { detached: true, stdio: "ignore" });
	t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ } });
	writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ t: "spawn", id: "c1" })}\n${JSON.stringify({ t: "process", id: "c1", pid: child.pid })}\n{"t":"exit"`);
	assert.deepEqual(delegatePids(dir), [child.pid], "a torn last line is ignored");
	assert.equal(delegatesGone(dir), false, "the child's own group is still alive");
	const exited = new Promise(resolve => child.once("exit", resolve));
	process.kill(-child.pid!, "SIGKILL");
	await exited;
	assert.equal(delegatesGone(dir), true);
});
