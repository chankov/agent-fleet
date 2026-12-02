import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ENVELOPE_EXAMPLES } from "./lib/envelopes.ts";
import type { PersonaDefinition } from "./lib/personas.ts";
import { Run } from "./lib/run.ts";
import type { Voice } from "./lib/voices.ts";
import { debateWorkflow, debateWorkflowPreflight, debateWorkflowValidate } from "./wf-debate.ts";
import { pollWorkflow, pollWorkflowPreflight, pollWorkflowValidate } from "./wf-poll.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const persona: PersonaDefinition = {
	name: "researcher", description: "read only", tools: "read,grep,find,ls", model: "provider/model",
	systemPrompt: "Research only", file: "agents/researcher.md", writes: [],
};
const voices: Voice[] = [
	{ name: "sol", model: "openai-codex/gpt-6.2-sol", thinking: "medium" },
	{ name: "grok", model: "xai/grok-4.7", thinking: "medium" },
	{ name: "opus", model: "anthropic/claude-opus-5-5", thinking: "medium", integrator: true },
];

const panelWorkflows = [
	{ name: "poll", validate: pollWorkflowValidate, preflight: pollWorkflowPreflight },
	{ name: "debate", validate: debateWorkflowValidate, preflight: debateWorkflowPreflight },
];

test("poll and debate require --panel and list available panels", () => {
	for (const workflow of panelWorkflows) {
		assert.throws(() => workflow.validate({ args: ["question"] }, ROOT), error => {
			assert.equal((error as { exitCode?: number }).exitCode, 2, workflow.name);
			assert.match((error as Error).message, /requires --panel/, workflow.name);
			assert.match((error as Error).message, /default/, workflow.name);
			return true;
		}, workflow.name);
	}
});

test("poll and debate refuse models invisible to a clean-room child", () => {
	for (const workflow of panelWorkflows) {
		assert.throws(() => workflow.preflight(ROOT, { panel: "default" }, {
			voices,
			checkVisibility: models => ({
				models: models.map(model => ({
					model, ok: false, failed: ["child-visible"],
					reasons: [`${model}: child-visible check failed — not listed`],
				})),
			}),
		}), error => {
			assert.equal((error as { exitCode?: number }).exitCode, 3, workflow.name);
			assert.match((error as Error).message, /not visible to a clean-room child/, workflow.name);
			assert.match((error as Error).message, /openai-codex\/gpt-6.2-sol/, workflow.name);
			return true;
		}, workflow.name);
	}
});

test("poll dry-run runs request, parallel voices, collect, merge, and finishes once", async () => {
	const runtime = mkdtempSync(join(tmpdir(), "wf-poll-"));
	try {
		const run = new Run({ cwd: runtime, runId: "poll-dry" });
		const result = await pollWorkflow(run, { args: ["should we use A?"], dryRun: true, cwd: runtime, panel: "default" }, { persona, voices });
		assert.equal(result.exitCode, 0);
		assert.equal(result.accepted, true);
		const starts = run.trace.events().filter(event => event.type === "phase_start");
		assert.equal(starts[0].phase, "request");
		assert.equal(starts[0].kind, "engineer");
		for (const voice of voices) {
			assert.ok(starts.some(event => event.phase === `poll-${voice.name}` && event.kind === "agent" && event.owner === voice.name));
		}
		assert.ok(starts.some(event => event.phase === "collect" && event.kind === "code"));
		assert.equal(starts.at(-1)?.phase, "merge");
		assert.equal(starts.at(-1)?.kind, "agent");
		assert.throws(() => run.finish({ accepted: true }), /exactly once/);
	} finally { rmSync(runtime, { recursive: true, force: true }); }
});

test("poll: missing question is a start refusal", () => {
	assert.throws(() => pollWorkflowValidate({ args: [], panel: "default" }, ROOT), error => {
		assert.equal((error as { exitCode?: number }).exitCode, 2);
		assert.match((error as Error).message, /requires a question/);
		return true;
	});
});

test("poll acceptance is tied to a merge result", async () => {
	const runtime = mkdtempSync(join(tmpdir(), "wf-poll-nomerge-"));
	try {
		const run = new Run({ cwd: runtime, runId: "poll-nomerge" });
		const result = await pollWorkflow(run, { args: ["A or B?"], dryRun: true, cwd: runtime, panel: "default" }, {
			persona, voices: voices.map(voice => ({ ...voice, integrator: undefined })),
		});
		assert.equal(result.accepted, false);
		assert.match(result.reason ?? "", /no voice with integrator: true/);
		assert.equal(ENVELOPE_EXAMPLES.merge.recommendation.length > 0, true);
	} finally { rmSync(runtime, { recursive: true, force: true }); }
});

test("debate dry-run runs request, per-round voices, collect, and finishes once with no merge", async () => {
	const runtime = mkdtempSync(join(tmpdir(), "wf-debate-"));
	try {
		const run = new Run({ cwd: runtime, runId: "debate-dry" });
		const result = await debateWorkflow(run, { args: ["should we use A?"], dryRun: true, cwd: runtime, panel: "default", rounds: 2 }, { persona, voices });
		assert.equal(result.exitCode, 0);
		assert.equal(result.accepted, true);
		const starts = run.trace.events().filter(event => event.type === "phase_start").map(event => event.phase);
		assert.equal(starts[0], "request");
		assert.ok(starts.includes("debate-sol-r1"));
		assert.ok(starts.includes("collect-r1"));
		assert.ok(starts.includes("debate-sol-r2"));
		assert.ok(starts.includes("collect-r2"));
		assert.equal(starts.some(phase => phase === "merge"), false);
		assert.throws(() => run.finish({ accepted: true }), /exactly once/);
	} finally { rmSync(runtime, { recursive: true, force: true }); }
});

test("debate: missing question, bad --rounds, and --apply are start refusals", () => {
	assert.throws(() => debateWorkflowValidate({ args: [], panel: "default" }, ROOT), /requires a question/);
	assert.throws(() => debateWorkflowValidate({ args: ["q"], panel: "default", rounds: 1 }, ROOT), /from 2 to 5/);
	assert.throws(() => debateWorkflowValidate({ args: ["q"], panel: "default", apply: true }, ROOT), /does not take --apply/);
});

test("debate acceptance is tied to at least two surviving voices", async () => {
	const runtime = mkdtempSync(join(tmpdir(), "wf-debate-few-"));
	try {
		const run = new Run({ cwd: runtime, runId: "debate-few" });
		const result = await debateWorkflow(run, { args: ["A or B?"], dryRun: true, cwd: runtime, panel: "default" }, {
			persona, voices: voices.slice(0, 1),
		});
		assert.equal(result.accepted, false);
		assert.equal(ENVELOPE_EXAMPLES.debate.position.length > 0, true);
	} finally { rmSync(runtime, { recursive: true, force: true }); }
});
