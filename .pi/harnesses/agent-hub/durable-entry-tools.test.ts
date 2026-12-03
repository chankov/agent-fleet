import test from "node:test";
import assert from "node:assert/strict";
import { withoutEmptyOptionals } from "./durable-entry-tools.ts";

test("empty optional arguments a model filled in are not forwarded as values", () => {
	// Seen with an OpenAI operator: every optional dispatch field arrived as "", and the empty
	// worktree routed an ordinary editor dispatch to the linked-checkout review path.
	// The empty private_config_files and verifier_sources asked for a private configuration review.
	const sent = { agent: "editor", task: "Write notes.", scope: ["notes.md"], worktree: "", backend: "", review_mode: "", review_base: null, parallel: false, practices: [], private_config_files: [], verifier_sources: [], after: [] };
	assert.deepEqual(withoutEmptyOptionals(sent, ["agent", "task"]), { agent: "editor", task: "Write notes.", scope: ["notes.md"], parallel: false });
	// A required field is kept even when empty, so the Fleet tool still reports it.
	assert.deepEqual(withoutEmptyOptionals({ agent: "", task: "" }, ["agent", "task"]), { agent: "", task: "" });
});

test("a worktree that names the session's own checkout is no linked checkout", async () => {
	const { sameCheckout } = await import("./tools/dispatch-execution.ts");
	const { mkdtempSync, mkdirSync, rmSync, symlinkSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "same-checkout-"));
	try {
		const cwd = join(root, "work"), other = join(root, "other");
		mkdirSync(cwd); mkdirSync(other); symlinkSync(cwd, join(root, "alias"));
		for (const same of [".", "", "./", cwd, join(root, "alias")]) assert.equal(sameCheckout(cwd, same), true, same);
		for (const linked of [other, "../other", join(root, "missing")]) assert.equal(sameCheckout(cwd, linked), false, linked);
	} finally { rmSync(root, { recursive: true, force: true }); }
});
