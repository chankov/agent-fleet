import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createResearchRuntime, parseResearchHandle, RESEARCH_TOOLS, type ResearchState } from "./runtime.ts";
import { PROFILE_ENV } from "../policy/profile-runtime.ts";
import { createModelPolicy } from "../policy/models.ts";
import { nativeResearchSystemPrompt } from "../../lib/context-budget-child-prompt.ts";

const def = { name: "researcher", description: "Research", tools: "bash", systemPrompt: "prompt", file: "/agents/researcher.md", model: "provider/persona" };

function fixture(overrides: Record<string, unknown> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "research-runtime-"));
	// Removed when the current test (or the file) finishes, even on failure.
	test.after?.(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "transcripts"), { recursive: true });
	let states = new Map<number, ResearchState<typeof def>>();
	let nextId = 1;
	const history: any[] = [];
	const deps: any = {
		getResearchStates: () => states, setResearchStates: (value: typeof states) => { states = value; },
		getNextResearchId: () => nextId, setNextResearchId: (value: number) => { nextId = value; },
		hubState: { getSessionDir: () => dir }, budget: { currentBudget: () => ({ silenceMs: 1234 }) },
		artifacts: { appendInputArtifacts: (prompt: string, artifacts: any[]) => artifacts.length ? `${prompt}\nARTIFACT:${artifacts[0].preview}` : prompt },
		executionHistory: {
			start: (kind: string, name: string) => { const entry = { kind, name, status: "running" }; history.push(entry); return entry; },
			end: (entry: any, status: string) => { entry.status = status; },
		},
		providerSemaphore: { run: async (_model: string, run: () => Promise<unknown>) => run() },
		getSafetyHarnessPath: () => "/safety.ts", getReconSearchTimeoutMs: () => 500, getContextWindow: () => 1000,
		resolvedModel: (agent: typeof def) => agent.model, resolvedThinking: () => "off", resolveThinkingLevel: () => "off",
		fallbackModelFor: () => undefined, substitutedModel: (model: string | undefined) => model,
		modelWindowLookup: () => () => undefined, guardrailEnv: () => ({ SHARED: "yes" }), notifyProviderQueue() {},
		getProjectPolicyPaths: () => [], getProjectDocsPaths: () => [],
		nativeResearchSystemPrompt: () => "research policy", requireSafetyHarness: () => ({ ok: true, extensions: ["/safety.ts"] }),
		shortModel: (model: string) => model.split("/").pop()!, displayName: (name: string) => name.toUpperCase(),
		flushTimelineStore() {}, appendTimelineText: (state: any, kind: string, content: string) => state.timeline.push({ kind, title: kind, content, timestamp: 1 }),
		appendTimelineEvent: (state: any, event: any) => state.timeline.push(event),
		createTranscriptStore: (path: string) => ({ path, append() {} }),
		spawnPiAgentWithModelFallback: async () => ({ output: "findings", stderr: "", exitCode: 0 }),
		...overrides,
	};
	return { runtime: createResearchRuntime<typeof def>(deps), dir, history, states: () => states, nextId: () => nextId };
}

const ctx = { cwd: "/repo", model: { provider: "provider", id: "dispatcher" }, ui: { notify() {} } } as any;

test("parseResearchHandle remains public and root-compatible", () => {
	for (const handle of ["r3", "R3", "#3", "3"]) assert.equal(parseResearchHandle(handle), 3);
	assert.equal(parseResearchHandle("research-3"), null);
});

test("runtime owns monotonic creation ids and root-backed reset", () => {
	const f = fixture();
	const first = f.runtime.createState(def, true, f.runtime.resolveModel(def, undefined, ctx));
	const second = f.runtime.createState(def, true, "provider/other");
	assert.deepEqual([first.id, second.id, f.nextId()], [1, 2, 3]);
	assert.deepEqual([...f.states().keys()], [1, 2]);
	f.runtime.reset();
	assert.equal(f.states().size, 0);
	assert.equal(f.nextId(), 1);
});

test("spawn guard refuses before provider acquisition and evicts the live helper", async () => {
	let acquired = false;
	const f = fixture({
		requireSafetyHarness: () => ({ ok: false, error: "missing safety harness" }),
		providerSemaphore: { run: async () => { acquired = true; } },
	});
	const state = f.runtime.createState(def, true, "provider/model");
	assert.equal(f.states().has(state.id), true);
	const result = await f.runtime.spawn(state, "question", ctx);
	assert.match(result.output, /missing safety harness/);
	assert.equal(acquired, false);
	assert.equal(f.states().has(state.id), false);
	assert.equal(f.history[0].status, "error");
	assert.equal(state.status, "error");
});

test("spawn streams timeline and evicts the live helper without deleting session artifacts", async () => {
	let options: any;
	let acquired = 0;
	const f = fixture({
		providerSemaphore: { run: async (_model: string, run: () => Promise<unknown>) => { acquired++; return run(); } },
		spawnPiAgentWithModelFallback: async (input: any, _fallback: any, events: any) => {
			options = input;
			writeFileSync(input.sessionFile, "session");
			events.onTextDelta("line one\n");
			events.onToolStart("grep", "needle", "c1");
			events.onToolEnd("grep", "c1", false, "match", 8);
			events.onUsage({ input: 100, cacheRead: 25, cacheWrite: 25 });
			return { output: "line one\nfinished", stderr: "", exitCode: 0 };
		},
	});
	const state = f.runtime.createState(def, true, "provider/model");
	const result = await f.runtime.spawn(state, "question", ctx);
	assert.equal(acquired, 1);
	assert.equal(options.tools, RESEARCH_TOOLS);
	assert.equal(options.resume, false);
	assert.deepEqual(options.env, { SHARED: "yes" });
	assert.equal(options.turnDeadlineMs, undefined, "no turn deadline");
	assert.equal(options.silence.ms, 1234);
	assert.deepEqual(options.silence.keys, [`research-r${state.id}`, state.dispatchId], "approvals by agent id and D6 by owner id both hold the clock");
	assert.equal(state.status, "done");
	assert.equal(state.toolCount, 1);
	assert.equal(state.contextTokens, 150);
	assert.deepEqual(state.timeline.map(entry => entry.kind), ["text", "tool-start", "tool-result"]);
	assert.equal(f.history[0].status, "done");
	assert.equal(result.output, "line one\nfinished");
	assert.equal(f.states().has(state.id), false);
	assert.equal(existsSync(f.runtime.sessionPath(state.id)), true);
	const next = f.runtime.createState(def, true, "provider/model");
	assert.equal(next.id, 2);
});

test("research spawn hands configured policy to the production renderer", async () => {
	let systemPrompt = "";
	const f = fixture({
		getProjectPolicyPaths: () => [".ai/rules"],
		getProjectDocsPaths: () => ["docs/README.md"],
		nativeResearchSystemPrompt,
		spawnPiAgentWithModelFallback: async (input: any) => {
			systemPrompt = input.systemPrompt;
			return { output: "done", stderr: "", exitCode: 0 };
		},
	});
	const state = f.runtime.createState(def, true, "provider/model");
	await f.runtime.spawn(state, "inspect", ctx);
	assert.match(systemPrompt, /## Project rules[\s\S]*\.ai\/rules/);
	assert.match(systemPrompt, /Resolve them index-first/);
	assert.match(systemPrompt, /## Project docs[\s\S]*docs\/README\.md/);
	assert.equal((systemPrompt.match(/## Project rules/g) ?? []).length, 1);
	assert.equal((systemPrompt.match(/## Project docs/g) ?? []).length, 1);
});

test("T5 explicit research persona caps are not widened by deterministic-tools", async t => {
	const prior=process.env[PROFILE_ENV];process.env[PROFILE_ENV]=JSON.stringify({name:"deterministic",profile:{version:2,defaults:{model:"provider/model"},assist:{"deterministic-tools":true}}});
	t.after(()=>{if(prior===undefined)delete process.env[PROFILE_ENV];else process.env[PROFILE_ENV]=prior;});
	for(const [tools,expected] of [["read,grep",false],["read,filesystem",true]] as const){
		let options:any;const f=fixture({spawnPiAgentWithModelFallback:async(input:any)=>{options=input;writeFileSync(input.sessionFile,"session");return{output:"done",stderr:"",exitCode:0};}});
		const state=f.runtime.createState({...def,tools,toolsExplicit:true},true,"provider/model");await f.runtime.spawn(state,"inspect",ctx);
		assert.equal(options.tools.split(",").includes("filesystem"),expected);
		assert.equal(options.extensions.some((path:string)=>path.endsWith("/filesystem-tool.ts")),expected);
	}
});

test("spawn appends artifact previews and thrown failures still evict exactly once", async () => {
	let prompt = "";
	const f = fixture({
		spawnPiAgentWithModelFallback: async (input: any) => { prompt = input.prompt; return { output: "artifact finding", stderr: "", exitCode: 0 }; },
	});
	const state = f.runtime.createState(def, true, "provider/model");
	writeFileSync(join(f.dir, "x"), "evidence");
	const result = await f.runtime.spawn(state, "inspect", ctx, [{ preview: "evidence", input: "x", path: join(f.dir, "x"), displayPath: "x" }]);
	assert.match(prompt, /inspect\nARTIFACT:evidence/);
	assert.equal(result.output, "artifact finding");
	assert.equal(f.states().size, 0);

	const throwing = fixture({
		spawnPiAgentWithModelFallback: async () => { throw new Error("boom"); },
	});
	const failed = throwing.runtime.createState(def, true, "provider/model");
	const crashed = await throwing.runtime.spawn(failed, "inspect", ctx);
	assert.match(crashed.output, /boom/);
	assert.equal(throwing.states().size, 0);
	assert.equal(throwing.history[0].status, "error");
	throwing.runtime.finalize(failed, { status: "error", historyStatus: "error", lastWork: "again" });
	assert.equal(throwing.history[0].status, "error");
});

test("timeout, abort, and operator kill finalize history without unlinking sessions", async () => {
	const termination = { reason: "tool_timeout", tool: { toolCallId: "c1", toolName: "read" } };
	const timed = fixture({
		spawnPiAgentWithModelFallback: async (input: any) => {
			writeFileSync(input.sessionFile, "session");
			return { output: "partial", stderr: "", exitCode: 124, termination };
		},
	});
	const timedState = timed.runtime.createState(def, true, "provider/model");
	const timedResult = await timed.runtime.spawn(timedState, "question", ctx);
	assert.equal(timedResult.exitCode, 124);
	assert.equal(timed.states().size, 0);
	assert.equal(timed.history[0].status, "error");
	assert.equal(existsSync(timed.runtime.sessionPath(timedState.id)), true);

	let release!: (value: any) => void;
	const hanging = fixture({
		spawnPiAgentWithModelFallback: () => new Promise(resolve => { release = resolve; }),
	});
	const live = hanging.runtime.createState(def, true, "provider/model");
	writeFileSync(hanging.runtime.sessionPath(live.id), "session");
	const pending = hanging.runtime.spawn(live, "question", ctx);
	const hangDeadline = Date.now() + 1000;
	while (!release && Date.now() < hangDeadline) await new Promise(resolve => setImmediate(resolve));
	assert.equal(typeof release, "function");
	assert.equal(hanging.states().has(live.id), true);
	assert.equal(hanging.history[0].status, "running");
	hanging.runtime.finalize(live, { status: "idle", historyStatus: "idle", lastWork: "(killed by operator)" });
	assert.equal(hanging.states().has(live.id), false);
	assert.equal(hanging.history[0].status, "idle");
	release({ output: "ignored", stderr: "", exitCode: 143 });
	const killed = await pending;
	assert.match(killed.output, /killed by the operator|Error spawning|ignored/);
	assert.equal(hanging.history[0].status, "idle");
	assert.equal(existsSync(hanging.runtime.sessionPath(live.id)), true);
});

test("three parallel helpers are live together and independently disappear", async () => {
	const resolvers: Array<(value: any) => void> = [];
	const f = fixture({
		spawnPiAgentWithModelFallback: async (input: any) => {
			writeFileSync(input.sessionFile, "session");
			return await new Promise(resolve => resolvers.push(resolve));
		},
	});
	const states = [0, 1, 2].map(() => f.runtime.createState(def, true, "provider/model"));
	const pending = states.map(state => f.runtime.spawn(state, `q${state.id}`, ctx));
	assert.equal(f.states().size, 3);
	assert.deepEqual([...f.states().keys()], [1, 2, 3]);
	const deadline = Date.now() + 1000;
	while (resolvers.length < 3 && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
	assert.equal(resolvers.length, 3);
	for (const resolve of resolvers) resolve({ output: "ok", stderr: "", exitCode: 0 });
	await Promise.all(pending);
	assert.equal(f.states().size, 0);
	assert.equal(f.history.length, 3);
	assert.ok(f.history.every(entry => entry.status === "done"));
	for (const state of states) assert.equal(existsSync(f.runtime.sessionPath(state.id)), true);
});

test("research counter reset preserves prior raw session, transcript identity and full failure bundle", async () => {
 const { readFileSync } = await import("node:fs");
 const f = fixture({ spawnPiAgentWithModelFallback: async (opts: any) => {
  writeFileSync(opts.sessionFile, "original raw session");
  return { output: "", exitCode: 1, stderr: "full stderr", assistantError: "SYNTHETIC provider error", toolCallsStarted: 0, modelUsed: "actual/model" };
 } });
 const first = f.runtime.createState(def, true, "provider/model");
 const result = await f.runtime.spawn(first, "original question", ctx);
 const firstPath = f.runtime.sessionPath(first.id);
 f.runtime.reset(); const second = f.runtime.createState(def, true, "provider/model");
 assert.notEqual(f.runtime.sessionPath(second.id), firstPath);
 assert.ok(result.evidencePath); const retained = JSON.parse(readFileSync(result.evidencePath!, "utf8"));
 assert.equal(retained.diagnostics.assistantError, "SYNTHETIC provider error");
 assert.equal(retained.diagnostics.stderr, "full stderr");
 assert.equal(readFileSync(firstPath, "utf8"), "original raw session");
 assert.notEqual(first.dispatchId, second.dispatchId);
});

test("under a complete profile both spawn_research forms take the researcher role's model, thinking and fallback for the practices; an explicit helper model replaces only the model (D9–D10)", async () => {
	// The real model policy: the profile's defaults differ from its researcher.architecture entry.
	const policy = createModelPolicy<any>({ getAllDefs: () => [def], getActiveDef: () => undefined, getResearchDefs: () => [def], refreshUi() {} });
	policy.applyProfile({ version: 2, defaults: { model: "omlx/a", thinking: "off" }, agents: { "researcher.architecture": { model: "omlx/b", thinking: "high" } }, "allowed-models": ["omlx/a", "omlx/b"], fallback: "none", routing: "native" } as any);
	const spawned: any[] = [];
	const fallbackDefs: string[] = [];
	const f = fixture({
		resolvedModel: policy.resolvedModel, resolvedThinking: policy.resolvedThinking,
		resolveThinkingLevel: (value: string | undefined) => value ?? "off",
		fallbackModelFor: (agent: typeof def) => { fallbackDefs.push(agent.name); return undefined; },
		researcherDef: () => def,
		spawnPiAgentWithModelFallback: async (options: any) => { spawned.push(options); return { output: "findings", stderr: "", exitCode: 0 }; },
	});
	const adHoc = f.runtime.anonymousDef();
	assert.equal(adHoc.model, undefined, "the ad-hoc helper has no model of its own");
	assert.equal(policy.resolvedModel(adHoc, ["architecture"]), "omlx/a", "precondition: the profile hands the helper's own name its defaults");
	for (const form of [adHoc, def]) {
		assert.equal(f.runtime.resolveModel(form, undefined, ctx, ["architecture"]), "omlx/b", `${form.name}: the role's practice model`);
		assert.equal(f.runtime.resolveThinking!(form, undefined, ["architecture"]), "high", `${form.name}: the role's practice thinking`);
		assert.equal(f.runtime.resolveModel(form, undefined, ctx, ["research"]), "omlx/a", `${form.name}: no practice entry, the profile's role default`);
		assert.equal(f.runtime.resolveThinking!(form, undefined, ["research"]), "off");
	}
	assert.equal(f.runtime.resolveModel(adHoc, "provider/cheap", ctx, ["architecture"]), "provider/cheap", "an explicit helper model is the operator's choice");
	assert.equal(f.runtime.resolveThinking!(adHoc, "provider/cheap", ["architecture"]), "high", "it replaces the model only");

	// At the start boundary: both forms launch with the same model and thinking, and take the role's fallback.
	for (const form of [adHoc, def]) {
		const state = f.runtime.createState(form, form === def, f.runtime.resolveModel(form, undefined, ctx, ["architecture"]), f.runtime.resolveThinking!(form, undefined, ["architecture"]));
		await f.runtime.spawn(state, "Where should the export rule live?", ctx);
	}
	assert.deepEqual(spawned.map(options => [options.model, options.thinking]), [["omlx/b", "high"], ["omlx/b", "high"]]);
	assert.deepEqual(fallbackDefs, ["researcher", "researcher"], "the fallback comes from the role for both forms");

	const withoutRole = fixture({ researcherDef: () => undefined });
	assert.equal(withoutRole.runtime.resolveModel(withoutRole.runtime.anonymousDef(), undefined, ctx, []), "provider/dispatcher", "no role installed: the chat model, as before");
});

test("research switches the displayed model and context window together on fallback", async () => {
	const f = fixture({
		modelWindowLookup: () => (_: string, id: string) => ({ contextWindow: id === "backup" ? 10000 : 100000 }),
		spawnPiAgentWithModelFallback: async (_: unknown, _fallback: unknown, events: any) => {
			events.onModelFallback({ from: "provider/model", to: "provider/backup", reason: "unavailable" });
			events.onUsage({ input: 5000 });
			return { output: "done", exitCode: 0, stderr: "", modelUsed: "provider/backup" };
		},
	});
	const state = f.runtime.createState(def, true, "provider/model");
	await f.runtime.spawn(state, "question", ctx);
	assert.equal(state.model, "provider/backup");
	assert.equal(state.contextPct, 50);
});
