import test from "node:test";
import assert from "node:assert/strict";
import { createRunPromptDelivery, projectRunPrompt } from "./run-prompt.ts";

const tool = (name: string) => ({ name, description: name, parameters: { type: "object", properties: {} } });

function delivery() {
	const built: string[] = [];
	const runPrompt = createRunPromptDelivery({ startUnannouncedRun: () => { built.push(`hub-${built.length + 1}`); return { systemPrompt: built.at(-1)! }; } });
	return { runPrompt, built };
}

const transcript = [
	{ role: "system", content: "", sections: { preamble: "Pi base prompt" }, toolsAdded: [tool("read"), tool("bash")], timestamp: 1 },
	{ role: "user", content: [{ type: "text", text: "task" }], timestamp: 2 },
	{ role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 3 },
	{ role: "system", content: "", toolsAdded: [tool("dispatch_agent")], toolsRemoved: [{ name: "bash" }], timestamp: 4 },
	{ role: "custom", customType: "coms-inbound", content: "[from peer]", display: true, timestamp: 5 },
];

test("a run Pi announced keeps Pi's forced prompt: no rebuild, no projection", () => {
	const { runPrompt, built } = delivery();
	runPrompt.announce();
	runPrompt.agentStart();
	assert.deepEqual(built, []);
	assert.equal(runPrompt.unannounced(), false);
	assert.equal(runPrompt.project(transcript), undefined);
	runPrompt.settle();
});

test("an unannounced run builds the Hub prompt once and projects it on every request", () => {
	const { runPrompt, built } = delivery();
	runPrompt.agentStart();
	runPrompt.agentStart(); // agent.continue() inside the same Pi run
	assert.deepEqual(built, ["hub-1"]);
	assert.equal(runPrompt.unannounced(), true);
	const first = runPrompt.project(transcript)!;
	const second = runPrompt.project(transcript)!;
	assert.deepEqual(first, second);
	assert.equal(first[0].role, "system");
	assert.equal((first[0] as any).content, "hub-1");
	assert.equal((first[0] as any).sections, undefined, "the base prompt sections are replaced, not merged");
	assert.deepEqual((first[0] as any).toolsAdded.map((t: any) => t.name), ["read", "dispatch_agent"], "the current replayed loadout is declared");
	assert.deepEqual(first.slice(1), transcript.filter(m => m.role !== "system"), "conversation order is untouched");
	assert.equal(transcript.filter(m => m.role === "system").length, 2, "the transcript itself is not mutated");
	runPrompt.settle();
	assert.equal(runPrompt.project(transcript), undefined);
	assert.equal(runPrompt.unannounced(), false);
	runPrompt.agentStart();
	assert.deepEqual(built, ["hub-1", "hub-2"], "the next unannounced run rebuilds");
});

test("an announcement whose prompt() never started a run is cleared at settle", () => {
	const { runPrompt, built } = delivery();
	runPrompt.announce();
	runPrompt.settle();
	runPrompt.agentStart();
	assert.deepEqual(built, ["hub-1"]);
	runPrompt.settle();
	// A deferred human prompt after a settled custom run is announced again.
	runPrompt.announce();
	runPrompt.agentStart();
	assert.deepEqual(built, ["hub-1"]);
});

test("projection without a system message declares no tools", () => {
	const [head, ...rest] = projectRunPrompt([{ role: "user" }], "hub");
	assert.deepEqual(Object.keys(head).sort(), ["content", "role", "timestamp"]);
	assert.deepEqual(rest, [{ role: "user" }]);
});
