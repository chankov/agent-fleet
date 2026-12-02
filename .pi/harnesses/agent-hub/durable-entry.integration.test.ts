import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exercise } from "./durable-entry.fixture.ts";

test("normal Hub entry preserves the original input and generated follow-up across UI crashes", { timeout: 360_000 }, async t => {
	const scratch = mkdtempSync(join(tmpdir(), "af-"));
	try { await exercise(t, false, false, scratch); }
	finally { t.after(() => rmSync(scratch, { recursive: true, force: true })); }
});

test("PTY: long input, answer, usage and failure survive scrolling and reconnect", { timeout: 360_000 }, t => exercise(t, true));

test("Durable operator runs its own Legacy tools under Damage Control", { timeout: 180_000 }, t => exercise(t, false, 'operator-tools'));
