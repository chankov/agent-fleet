import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const targets = ["agent-hub", "coms", "damage-control-continue"];
const LINKED_LABEL = "\u001b]8;;https://github.com/chankov/agent-fleet\u0007agent fleet\u001b]8;;\u0007";

test("all three target entrypoints import and register their local version module at session start", () => {
	for (const name of targets) {
		const source = readFileSync(join(root, ".pi", "harnesses", name, "index.ts"), "utf8");
		assert.match(source, /from "\.\/version\.ts"/, name);
		if (name === "agent-hub") {
			assert.match(source, /registerSessionOrchestration\(pi, \{[\s\S]*?resetSession:[\s\S]*?registerVersion: registerVersionStatus/, name);
		} else {
			// Synchronous no-argument resets (D6 child disposal) may precede it.
			assert.match(source, /pi\.on\("session_start", async \([^)]*\) => \{(?:\s*\w+\(\);)*\s*registerVersionStatus\(/, name);
		}
	}
});

test("agent-hub custom footer renders the local version before model without the team", () => {
	const source = readFileSync(join(root, ".pi", "harnesses", "agent-hub", "prompts", "session-start.ts"), "utf8");
	// The widest layout carries the version; narrower ones drop it before the model (8d5adba).
	assert.match(source, /\{ version: deps\.version, right: fleetHint/);
	assert.match(source, /deps\.renderLeft\(theme, layout\.version, model, think\)/);
	assert.doesNotMatch(source, /renderLeft\([^)]*activeTeamName/);
});

test("version registration from stacked owners deduplicates on one common key", async () => {
	const statuses = new Map();
	for (const name of targets) {
		const module = await import(`${new URL(`../../.pi/harnesses/${name}/version.ts`, import.meta.url).href}?wiring=${name}`);
		module.registerVersionStatus({ ui: { setStatus: (key, text) => statuses.set(key, text) } });
	}
	assert.equal(statuses.size, 1);
	assert.equal(
		statuses.get("00-agent-fleet-version"),
		`${LINKED_LABEL} v${JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version}`,
	);
});
