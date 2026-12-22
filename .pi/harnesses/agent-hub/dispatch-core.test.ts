import { observeDispatch } from "./background-status.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExecutionTrace, createNativeExecutionTrace, projectExecutionTrace } from "./execution-trace.ts";
import { linuxUserNamespaceSandboxAvailable } from "./write-isolation.ts";
import { createDispatchComs, createDispatchNative, createDispatchObservability, type ComsDispatchState, type DelegationObservableState, type NativeDispatchState } from "./dispatch-core.ts";
import { PROFILE_ENV } from "./policy/profile-runtime.ts";
import { buildProjectDocsProtocol, buildProjectRulesProtocol } from "../lib/context-budget-child-prompt.ts";
import { createProjectPolicyFixture, FIXTURE_POLICY_MARKER } from "../../../bin/test/helpers/project-policy-fixture.js";
import { parseAgentFile } from "./config/agents.ts";
import { applyRoleCeiling, selectRoleDefinitions } from "./config/roles.ts";
import { dispatchAccess } from "./dispatch-access.ts";
import { bindResume } from "./task-resume-contract.ts";

const fixtureSession = mkdtempSync(join(tmpdir(), "af-dispatch-"));
test.after(() => rmSync(fixtureSession, { recursive: true, force: true }));

function comsDeps(overrides: Record<string, unknown> = {}) {
	let pending: any;
	return {
		getIdentity: () => ({ session_id: "hub" } as any),
		resolveTarget: () => ({ name: "builder", model: "peer-model", context_used_pct: 12 } as any),
		send: async () => {
			pending = {
				promise: Promise.resolve({ response: "peer reply" }),
				timer: null,
				resolve() {},
				reject() {},
				created_at: "now",
			};
			return { msg_id: "m1", target: "builder", target_session: "peer", hops: 0, promise: pending.promise };
		},
		getPendingReply: () => pending,
		deletePendingReply: () => { pending = undefined; },
		getSessionDir: () => fixtureSession,
		getWatchdogJudgeModel: () => null,
		getResearcherModel: () => null,
		displayName: (name: string) => name,
		safeAgentKey: (name: string) => name,
		safePathWithin: (root: string, ...parts: string[]) => [root, ...parts].join("/"),
		appendInputArtifacts: (task: string) => task,
		appendDeclaredScope: (task: string) => task,
		buildRulesProtocol: () => "",
		buildDocsProtocol: () => "",
		updateWidget() {},
		spawnPiAgent: async () => ({ output: "", exitCode: 0 }),
		...overrides,
	} as any;
}

const extensionContext = { ui: { notify() {} }, model: null } as any;

test("a coms peer that does not answer in time stays pending: it is not stopped, and its reply can be awaited by msg_id", async () => {
	let kept: any, deleted = false;
	const coms = createDispatchComs(comsDeps({
		send: async () => { kept = { promise: new Promise(() => {}), timer: null, resolve() {}, reject() {}, created_at: "now" }; return { msg_id: "m-late", target: "builder", target_session: "peer", hops: 0, promise: kept.promise }; },
		getPendingReply: () => kept,
		deletePendingReply: () => { deleted = true; },
	}));
	const state: ComsDispatchState = { def: { name: "builder" }, runCount: 1, contextPct: 0, lastWork: "" };
	const run = coms.dispatchViaComs(state, "task", "builder", 50, false, extensionContext, [], []);
	// Keep the process alive for the production unref'ed timer.
	const alive = setTimeout(() => {}, 5000);
	const result: any = await run;
	clearTimeout(alive);
	assert.equal(result.pending, true);
	assert.match(result.output, /coms dispatch pending after 0s \(msg_id m-late\)\. The peer may still complete; use coms_get\/coms_await with this msg_id instead of re-dispatching/);
	assert.equal(deleted, false, "the pending reply stays registered for coms_await");
});

test("coms dispatch preserves fallback refusal and successful reply mapping", async () => {
	const missing = createDispatchComs(comsDeps({ getIdentity: () => null, resolveTarget: () => null }));
	const missingState: ComsDispatchState = { def: { name: "builder" }, runCount: 1, contextPct: 0, lastWork: "" };
	assert.equal(await missing.dispatchViaComs(missingState, "task", "builder", 100, true, extensionContext, [], []), null);
	assert.match((await missing.dispatchViaComs(missingState, "task", "builder", 100, false, extensionContext, [], []))!.output, /fallback: none/);

	let deleted = false;
	const connected = createDispatchComs(comsDeps({ deletePendingReply: () => { deleted = true; } }));
	const state: ComsDispatchState = { def: { name: "builder" }, runCount: 2, contextPct: 0, lastWork: "" };
	const result = await connected.dispatchViaComs(state, "task", "builder", 100, false, extensionContext, [], []);
	assert.deepEqual(result, { output: "peer reply", exitCode: 0, elapsed: 0 });
	assert.equal(state.lastBackend, "coms");
	assert.equal(state.comsPeerModel, "peer-model");
	assert.equal(state.contextPct, 12);
	assert.equal(deleted, true);
});

for (const disposition of ["timeout", "abandon"]) test(`coms ${disposition} keeps the writer bound to the late reply`, async () => {
	let respond!: (result: { response: string }) => void;
	const reply = new Promise<{ response: string }>(resolve => { respond = resolve; });
	const pending = { promise: reply, timer: null };
	let held = false;
	const coms = createDispatchComs(comsDeps({
		getPendingReply: () => pending,
		deletePendingReply: () => assert.fail("late reply must still be deliverable"),
		retainPendingWriter: (agent: string, terminal: typeof reply) => {
			assert.equal(agent, "builder");
			assert.equal(terminal, reply);
			held = true;
			void terminal.then(() => { held = false; });
		},
	}));
	const state: ComsDispatchState = { def: { name: "builder" }, runCount: 1, contextPct: 0, lastWork: "" };
	const run = coms.dispatchViaComs(state, "task", "builder", disposition === "abandon" ? 5000 : 1, false, extensionContext, [], []);
	// Keep the process alive for the production unref'ed timer.
	await new Promise(resolve => setTimeout(resolve, 10));
	if (disposition === "abandon") state.comsAbort!();
	const result = await run;
	assert.ok(result?.pending || result?.abandoned);
	assert.equal(held, true);
	respond({ response: "done" });
	await reply;
	assert.equal(held, false);
});

test("coms handoff carries the shared index-first project policy", async () => {
	let prompt = ""; let pending: any;
	const coms = createDispatchComs(comsDeps({
		buildRulesProtocol: () => buildProjectRulesProtocol([".ai/rules"]),
		buildDocsProtocol: () => buildProjectDocsProtocol(["docs/README.md"]),
		send: async (input: any) => {
			prompt = input.prompt;
			pending = { promise: Promise.resolve({ response: "done" }), timer: null, resolve() {}, reject() {}, created_at: "now" };
			return { msg_id: "policy", target: "builder", target_session: "peer", hops: 0, promise: pending.promise };
		},
		getPendingReply: () => pending,
	}));
	const state: ComsDispatchState = { def: { name: "builder" }, runCount: 1, contextPct: 0, lastWork: "" };
	const result = await coms.dispatchViaComs(state, "inspect", "builder", 100, false, extensionContext, [], []);
	assert.equal(result?.exitCode, 0);
	assert.match(prompt, /## Project rules[\s\S]*\.ai\/rules/);
	assert.match(prompt, /Resolve them index-first/);
	assert.match(prompt, /## Project docs[\s\S]*docs\/README\.md/);
	assert.equal((prompt.match(/## Project rules/g) ?? []).length, 1);
	assert.equal((prompt.match(/## Project docs/g) ?? []).length, 1);
});

function nativeState(): NativeDispatchState {
	return {
		def: { name: "builder", description: "Build", tools: "read", systemPrompt: "Builder prompt", file: "/agents/builder.md" },
		status: "idle",
		task: "",
		toolCount: 0,
		messageCount: 0,
		elapsed: 0,
		lastWork: "",
		contextPct: 0,
		contextTokens: 0,
		sessionFile: null,
		runCount: 0,
		runsSinceFresh: 0,
		timeline: [],
	};
}

function nativeDeps(state: NativeDispatchState, overrides: Record<string, unknown> = {}) {
	const historyEntry: any = { kind: "agent", name: "Builder", startedAt: 1, endedAt: null, status: "running", parent: null };
	return {
		getAgentState: () => state,
		listAgentStates: () => [state],
		getSessionDir: () => fixtureSession,
		getDispatchPolicy: () => ({ default: "native", grace_s: 0, substitutions: {} }),
		isComsReady: () => false,
		getIdentity: () => null,
		peersInScope: () => [],
		wasComsMissNotified: () => false,
		markComsMissNotified() {},
		getMonitorTurnId: () => null,
		startMonitorChild: () => undefined,
		finalizeMonitorChild() {},
		registerMonitorWaitOnly() {},
		registerMonitorProcess() {},
		appendMonitorOutput() {},
		getContextWindow: () => 100_000,
		currentBudget: () => ({ delegation: false, agentTurnMs: null }),
		bumpRecycle() {},
		bumpDriftStop() {},
		getSessionHealthIo: () => ({ existsSync: () => false, readFileSync: () => "", renameSync() {} }),
		getSafetyHarnessPath: () => "/safety.ts",
		getDelegateExtensionPath: () => null,
		getReconSearchTimeoutMs: () => 1000,
		getProjectDocsPaths: () => [],
		getUserLanguage: () => "English",
		getWatchdogSetting: () => "off",
		getWatchdogAgentOverride: () => undefined,
		getWorkMode: () => "operator",
		providerSemaphore: { run: async (_model: string, fn: () => Promise<unknown>) => fn() },
		executionHistory: { start: () => historyEntry, end: (entry: any, status: string) => { entry.status = status; } },
		displayName: (name: string) => name[0].toUpperCase() + name.slice(1),
		shortModel: (model: string) => model.split("/").pop()!,
		resolvedModel: () => "provider/model",
		resolvedThinking: () => "off",
		resolveThinkingLevel: () => "off",
		resolvedSubagentModel: (_persona: string, _role: string, model: string) => model,
		substitutedModel: (model: string | undefined) => model,
		modelWindowLookup: () => () => undefined,
		specialistProjectPolicyPaths: () => [],
		guardrailEnv: () => ({}),
		appendInputArtifacts: (task: string) => task,
		appendDeclaredScope: (task: string) => task,
		flushTimelineStore() {},
		appendTimelineText: (target: any, kind: "text" | "thinking", content: string) => target.timeline.push({ kind, title: kind, content, timestamp: 1 }),
		appendTimelineEvent: (target: any, event: any) => { target.timeline.push(event); return event; },
		createTranscriptStore: () => ({ append() {} }),
		updateWidget() {},
		startDelegationWatch() {},
		dispatchViaComs: async () => null,
		runDriftJudge: async () => null,
		notifyProviderQueue() {},
		spawnPiAgentWithModelFallback: async () => ({ output: "native reply", exitCode: 0, stderr: "", toolCallsStarted: 0, modelUsed: "provider/model" }),
		...overrides,
	} as any;
}

test("an unrestricted managed Claude reviewer is refused with relaunch guidance and nothing starts", async () => {
	const def = applyRoleCeiling(parseAgentFile("agents/reviewer.md")!);
	const state = { ...nativeState(), def };
	let started = 0;
	const native = createDispatchNative(nativeDeps(state, {
		getDispatchPolicy: () => ({ default: "native", grace_s: 0, substitutions: { reviewer: { peer: "claude-reviewer", prefer: "coms", fallback: "none" } } }),
		isComsReady: () => true,
		getIdentity: () => ({}),
		peersInScope: () => [{ name: "claude-reviewer", model: "claude-code" }],
		dispatchViaComs: async () => { started++; return { output: "no", exitCode: 0 }; },
		spawnPiAgentWithModelFallback: async () => { started++; return { output: "native", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
	}));
	const refused = await native.dispatchAgent(def.name, "review remotely", { ui: { notify() {} } } as any, [], [], undefined, "coms");
	assert.match(refused.output, /does not declare enforced read-only tools/);
	assert.match(refused.output, /just fleet peer claude-reviewer/);
	assert.match(refused.output, /Restarting only the Claude process does not restore it/);
	assert.equal(started, 0);
	const other = createDispatchNative(nativeDeps(state, {
		getDispatchPolicy: () => ({ default: "coms", grace_s: 0, substitutions: {} }),
		isComsReady: () => true,
		getIdentity: () => ({}),
		peersInScope: () => [{ name: "reviewer" }],
		dispatchViaComs: async () => { started++; return { output: "no", exitCode: 0 }; },
	}));
	const piRefused = await other.dispatchAgent(def.name, "review remotely", { ui: { notify() {} } } as any, [], [], undefined, "coms");
	assert.match(piRefused.output, /`just fleet peer reviewer --read-only`/);
	assert.equal(started, 0);
});

test("the reviewer role launches with inspection tools, runs checks only in the write-denying sandbox, and reaches only enforced read-only peers", { skip: process.platform === "linux" && !linuxUserNamespaceSandboxAvailable() }, async t => {
	const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "hub-native-read-only-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const def = applyRoleCeiling(parseAgentFile("agents/reviewer.md")!);
	assert.ok(def?.readOnly, "the reviewer role is read-only by its code-owned ceiling");
	assert.equal(def.tools, "read,bash,grep,find,ls");
	const contract = { taskId: "audit", instructions: "review", scope: [], permissions: ["read", "bash", "edit"], model: "provider/model" };
	const state = { ...nativeState(), def, sessionFile: join(root, "old.json"), resumeContract: bindResume(contract) };
	writeFileSync(state.sessionFile, "{}\n");
	const launches: Array<{ tools: string; extensions: string[]; resume: boolean; env?: Record<string, string>; writeIsolation?: { enabled: boolean; allowlist: string[]; privateSharedMemory?: boolean; tempPaths?: string[] } }> = [];
	const notices: string[] = [];
	let comsCalls = 0;
	let peers: Array<{ name: string; read_only?: boolean }> = [{ name: def.name }];
	const native = createDispatchNative(nativeDeps(state, {
		getSessionDir: () => root,
		getDispatchPolicy: () => ({ default: "coms", grace_s: 0, substitutions: {} }),
		isComsReady: () => true, getIdentity: () => ({}), peersInScope: () => peers,
		dispatchViaComs: async () => { comsCalls++; return { output: "remote", exitCode: 0 }; },
		currentBudget: () => ({ delegation: true, agentTurnMs: null }),
		getDelegateExtensionPath: () => "/must-not-load-delegate.ts",
		spawnPiAgentWithModelFallback: async (opts: any) => {
			launches.push(opts);
			return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0 };
		},
	}));
	const ctx = { ...extensionContext, cwd: root, ui: { notify: (text: string) => notices.push(text) } };
	// Inspection: the policy prefers coms, but the live peer does not declare enforced read-only tools.
	const audit = await native.dispatchAgent(def.name, "review", ctx, [], [], undefined, "auto", true, contract);
	assert.equal(audit.exitCode, 0, audit.output);
	assert.equal(comsCalls, 0, "an unenforced peer never receives read-only work");
	assert.ok(notices.some(text => /does not declare enforced read-only tools/.test(text)), "the native fallback is announced");
	// Ordinary inspection keeps the reviewer's shell too, for git history and diffs, but only
	// inside the write-denying sandbox and behind the stage guard.
	assert.deepEqual(launches[0].tools.split(","), ["read", "grep", "find", "ls", "submit_result", "bash"]);
	assert.equal(launches[0].writeIsolation?.enabled, true, "an inspection shell never runs unsandboxed");
	assert.deepEqual(launches[0].writeIsolation?.allowlist, [], "an inspection has no write grant");
	assert.equal(launches[0].env?.AGENT_FLEET_INSPECTION_SHELL, "1");
	assert.match((launches[0] as any).systemPrompt, /bash inside a sandbox that denies every write[\s\S]*Never run a command that changes files/);
	assert.equal(launches[0].resume, false);
	assert.ok(launches[0].extensions.some(path => path.endsWith("/task-triage-stage-guard.ts")));
	assert.ok(!launches[0].extensions.some(path => /must-not-load|runtime-test-check|filesystem-tool/.test(path)));
	// An explicit coms request to an unenforced peer is refused before any launch.
	const refused = await native.dispatchAgent(def.name, "review remotely", ctx, [], [], undefined, "coms");
	assert.match(refused.output, /read-only role; coms peer "reviewer" does not declare enforced read-only tools/);
	assert.match(refused.output, /`just fleet peer reviewer --read-only`/, "the refusal names the working launch flag");
	const claudeNative = createDispatchNative(nativeDeps(state, {
		getSessionDir: () => root,
		getDispatchPolicy: () => ({ default: "native", grace_s: 0, substitutions: { reviewer: { peer: "claude-reviewer", prefer: "coms", fallback: "none" } } }),
		isComsReady: () => true,
		getIdentity: () => ({}),
		peersInScope: () => [{ name: "claude-reviewer", model: "claude-code" }],
		dispatchViaComs: async () => { throw new Error("unrestricted managed reviewer must not be dispatched"); },
		currentBudget: () => ({ delegation: true, agentTurnMs: null }),
	}));
	const claudeRefused = await claudeNative.dispatchAgent(def.name, "review remotely", ctx, [], [], undefined, "coms");
	assert.match(claudeRefused.output, /does not declare enforced read-only tools/);
	assert.match(claudeRefused.output, /just fleet peer claude-reviewer/);
	assert.match(claudeRefused.output, /Restarting only the Claude process does not restore it/);
	assert.equal(launches.length, 1, "the unrestricted managed reviewer starts nothing");
	assert.doesNotMatch(refused.output, /peers\.yaml/, "the refusal does not point at the removed peers.yaml");
	assert.equal(launches.length, 1);
	// Active checks keep the shell, inside the sandbox with an empty repository write allowlist.
	const verification = await native.dispatchAgent(def.name, "verify", ctx, [], ["src"], undefined, "auto", false, undefined, [], dispatchAccess(def, "run-checks"));
	assert.equal(verification.exitCode, 0, verification.output);
	assert.ok(launches[1].tools.split(",").includes("bash"));
	assert.ok(!launches[1].tools.split(",").some(tool => ["write", "edit", "filesystem"].includes(tool)));
	assert.ok(launches[1].extensions.some(path => path.endsWith("/runtime-test-check.ts")));
 assert.ok(!launches[1].tools.split(",").includes("delegate"), "isolated runtime checks stay inside the reviewer");
	assert.equal(launches[1].writeIsolation?.enabled, true, "a read-only active check is always sandboxed");
	assert.deepEqual(launches[1].writeIsolation?.allowlist, [], "the declared scope never becomes a write grant for a reader");
	assert.equal(comsCalls, 0);
	assert.equal(launches[1].writeIsolation?.privateSharedMemory, false);
	const previousImage = process.env.AGENT_FLEET_REVIEW_TEST_IMAGE;
	process.env.AGENT_FLEET_REVIEW_TEST_IMAGE = "local-review-image";
	const acceptance = await native.dispatchAgent(def.name, "verify operator state", ctx, [], ["src"], undefined, "native", false, undefined, [], dispatchAccess(def, "operator-current-state")).finally(() => {
		if (previousImage === undefined) delete process.env.AGENT_FLEET_REVIEW_TEST_IMAGE;
		else process.env.AGENT_FLEET_REVIEW_TEST_IMAGE = previousImage;
	});
	assert.equal(launches[2].env?.AGENT_FLEET_RUNTIME_TEST_ISOLATED, process.platform === "linux" ? "cargo" : "0");
	assert.equal(acceptance.exitCode, 0, acceptance.output);
	assert.deepEqual(launches[2].writeIsolation?.allowlist, []);
	assert.equal(launches[2].writeIsolation?.privateSharedMemory, process.platform === "linux");
	assert.ok(launches[2].env?.TMPDIR);
	assert.equal(launches[2].env?.CARGO_TARGET_DIR, join(launches[2].writeIsolation!.tempPaths![0], "cargo-target"));
	if (process.platform === "linux") assert.equal(launches[2].env?.TMPDIR, "/.agent-fleet-review-tmp");
	// A peer that declares enforced read-only tools may take inspection work.
	peers = [{ name: def.name, read_only: true }];
	for (const backend of ["auto", "coms"] as const) {
		const peer = await native.dispatchAgent(def.name, "review through peer", ctx, [], [], undefined, backend, false, undefined, [], dispatchAccess(def));
		assert.equal(peer.output, "remote");
	}
	assert.equal(comsCalls, 2);
	assert.equal(launches.length, 3);
});

test("the stage guard lets bash through only when the Hub granted the sandboxed inspection shell", async () => {
	const { stageProducerToolGate } = await import("./task-triage-stage-guard.ts");
	assert.equal(stageProducerToolGate("bash", false) === null, false);
	assert.equal(stageProducerToolGate("bash", true), null);
	for (const tool of ["write", "edit", "delegate"]) assert.ok(stageProducerToolGate(tool, true), `${tool} stays refused`);
	assert.equal(stageProducerToolGate("read", false), null);
});

test("self-review is decided before start: an auto route takes a native reviewer, an explicit or required coms route is refused, another peer runs", async () => {
	const { applyProcessClassification, createProcessState, recordChangeAuthors } = await import("./process-obligations.ts");
	const { comsAuthor } = await import("./review-closure.ts");
	const def = applyRoleCeiling(parseAgentFile("agents/reviewer.md")!);
	const state = { ...nativeState(), def };
	// The peer authored a file in scope under its first session; it was restarted since.
	const base = applyProcessClassification(createProcessState(), { risk: "high", scope: "small", reason: "fixture" }).state;
	const process = recordChangeAuthors({ ...base, changedFiles: ["src/client.ts"] }, ["src/client.ts"], comsAuthor({ address: "claude-main", sessionId: "s1" }));
	let policy: any = { default: "native", grace_s: 0, substitutions: { reviewer: { peer: "claude-main", prefer: "coms", fallback: "native" } } };
	const peers = [{ name: "claude-main", read_only: true, session_id: "s2" }, { name: "claude-reviewer", read_only: true }];
	const comsTargets: string[] = []; const notices: string[] = []; let launches = 0;
	const native = createDispatchNative(nativeDeps(state, {
		getDispatchPolicy: () => policy, getProcessState: () => process,
		isComsReady: () => true, getIdentity: () => ({}), peersInScope: () => peers,
		dispatchViaComs: async (_state: unknown, _task: string, peerName: string) => { comsTargets.push(peerName); return { output: "remote", exitCode: 0 }; },
		spawnPiAgentWithModelFallback: async () => { launches++; return { output: "native review", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
	}));
	const ctx = { ...extensionContext, ui: { notify: (text: string) => notices.push(text) } };
	const review = (backend: "auto" | "coms", scope = ["src"]) => native.dispatchAgent(def.name, "review", ctx, [], scope, undefined, backend, false, undefined, [], dispatchAccess(def));

	const auto = await review("auto");
	assert.equal(auto.output, "native review", "the auto route runs an independent native reviewer");
	assert.deepEqual(comsTargets, [], "the author never receives its own review");
	assert.equal(launches, 1);
	assert.ok(notices.some(text => /Self-review refused before start \(review_self_authored\): coms peer "claude-main" authored src\/client\.ts/.test(text) && /native reviewer runs instead/.test(text)));

	const explicit = await review("coms");
	assert.equal(explicit.exitCode, 1);
	assert.match(explicit.output, /Self-review refused before start .*Dispatch the reviewer with backend: native/);
	assert.deepEqual(explicit.lifecycle, { launched: false, closeSeen: false }, "nothing launched, so a corrected dispatch is a fresh admission");
	policy = { ...policy, substitutions: { reviewer: { peer: "claude-main", prefer: "coms", fallback: "none" } } };
	assert.match((await review("auto")).output, /Self-review refused before start/, "a coms-required route is refused, not rerouted");
	assert.equal(launches, 1, "a refused review costs no run");
	assert.deepEqual(comsTargets, []);

	assert.equal((await review("auto", ["docs"])).output, "remote", "outside the authored scope the peer may review");
	policy = { ...policy, substitutions: { reviewer: { peer: "claude-reviewer", prefer: "coms", fallback: "none" } } };
	assert.equal((await review("auto")).output, "remote", "a peer that changed nothing in scope reviews it");
	assert.deepEqual(comsTargets, ["claude-main", "claude-reviewer"]);
});

test("native dispatch refuses a same-persona race before history while distinct personas run in parallel", async () => {
	const builder = nativeState();
	const verifier = nativeState(); verifier.def = { ...verifier.def, name: "verifier" };
	const states = new Map([["builder", builder], ["verifier", verifier]]);
	let historyStarts = 0; let releaseBuilder!: () => void; let releaseVerifier!: () => void;
	const builderGate = new Promise<void>(resolve => { releaseBuilder = resolve; });
	const verifierGate = new Promise<void>(resolve => { releaseVerifier = resolve; });
	const deps = nativeDeps(builder, {
		getAgentState: (key: string) => states.get(key), listAgentStates: () => [...states.values()],
		executionHistory: { start: (_kind: string, name: string) => { historyStarts++; return { kind: "agent", name, startedAt: 1, endedAt: null, status: "running", parent: null }; }, end() {} },
		spawnPiAgentWithModelFallback: async (opts: any) => { await (opts.prompt === "builder task" ? builderGate : verifierGate); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
	});
	const native = createDispatchNative(deps);
	const parent = { aborts: 0, ctx: { ...extensionContext, abort() { parent.aborts++; } } as any };
	const first = native.dispatchAgent("builder", "builder task", parent.ctx);
	await new Promise(resolve => setImmediate(resolve));
	const busy = await native.dispatchAgent("builder", "new builder task", parent.ctx);
	assert.equal(busy.exitCode, 1); assert.match(busy.output, /busy|already running/i);
	assert.equal(historyStarts, 1, "never-started busy work must not create history"); assert.equal(builder.runCount, 1);
	const other = native.dispatchAgent("verifier", "verifier task", parent.ctx);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(historyStarts, 2, "distinct persona remains authorized in parallel"); assert.equal(verifier.status, "running");
	assert.equal(parent.aborts, 0, "busy refusal must not abort the parent or other agent");
	releaseBuilder(); releaseVerifier(); await Promise.all([first, other]);
});

test("native resume transport drops a four-file session for a one-file/new-task contract", async t => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "native-resume-contract-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
	const state = nativeState(); const launches: any[] = [];
	const native = createDispatchNative(nativeDeps(state, { getSessionDir: () => dir,
		spawnPiAgentWithModelFallback: async (opts: any) => { launches.push({ resume: opts.resume, prompt: opts.prompt, systemPrompt: opts.systemPrompt }); writeFileSync(opts.sessionFile, `session-${launches.length}`); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
	}));
	const wide = { taskId: "task-wide", instructions: "edit four files", scope: ["a.ts", "b.ts", "c.ts", "d.ts"], deliverables: ["out/wide.md"], artifacts: [], model: "provider/model", permissions: ["read"] };
	await (native.dispatchAgent as any)("builder", "edit four files", extensionContext, [], wide.scope, undefined, "native", false, wide);
	await (native.dispatchAgent as any)("builder", "continue after research", extensionContext, [], wide.scope, undefined, "native", true, wide);
	const narrow = { taskId: "task-narrow", instructions: "edit a.ts only", scope: ["a.ts"], deliverables: ["out/narrow.md"], artifacts: [], model: "provider/model", permissions: ["read"] };
	await (native.dispatchAgent as any)("builder", "edit a.ts only", extensionContext, [], narrow.scope, undefined, "native", false, narrow);
	assert.deepEqual(launches.map(run => run.resume), [false, true, false]);
	assert.match(launches[2].prompt, /edit a\.ts only/); assert.doesNotMatch(launches[2].systemPrompt, /edit four files/);
	assert.deepEqual((state as any).resumeContract.scope, ["a.ts"]);
});

test("native dispatch hands the production child an index-first project policy prompt", async () => {
	const project = createProjectPolicyFixture("native-policy-handoff-");
	try {
		const state = nativeState();
		let systemPrompt = "";
		const native = createDispatchNative(nativeDeps(state, {
			getSessionDir: () => project.cwd,
			specialistProjectPolicyPaths: () => project.rulesPaths,
			getProjectDocsPaths: () => ["docs/README.md"],
			spawnPiAgentWithModelFallback: async (opts: any) => {
				systemPrompt = opts.systemPrompt;
				return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0, modelUsed: "provider/model" };
			},
		}));
		assert.equal(project.task.includes(FIXTURE_POLICY_MARKER), false);
		const result = await native.dispatchAgent("builder", project.task, { ...extensionContext, cwd: project.cwd } as any);
		assert.equal(result.exitCode, 0);
		assert.match(systemPrompt, /## Project rules[\s\S]*\.ai\/rules/);
		assert.match(systemPrompt, /Resolve them index-first/);
		assert.match(systemPrompt, /Only when a folder has no such index/);
		assert.match(systemPrompt, /## Project docs[\s\S]*docs\/README\.md/);
		assert.equal((systemPrompt.match(/## Project rules/g) ?? []).length, 1);
		assert.equal((systemPrompt.match(/## Project docs/g) ?? []).length, 1);
		assert.doesNotMatch(systemPrompt, /reference-only|UNRELATED_ARCHIVE_SENTINEL/);
	} finally { project.cleanup(); }
});

test("T5 parent consumes bounded-output independently across all four profile flag combinations", async t => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "native-bounded-profile-")); t.after(() => rmSync(root, { recursive: true, force: true }));
	const oldProfile = process.env[PROFILE_ENV];
	t.after(() => { if (oldProfile === undefined) delete process.env[PROFILE_ENV]; else process.env[PROFILE_ENV] = oldProfile; });
	for (const [deterministicTools, boundedOutput, expected] of [
		[false, false, false],
		[true, false, false],
		[false, true, true],
		[true, true, true],
	] as const) {
		process.env[PROFILE_ENV] = JSON.stringify({ name: "bounded", profile: { version: 2, defaults: { model: "provider/model" }, assist: { "deterministic-tools": deterministicTools, "bounded-output": boundedOutput } } });
		const state = nativeState(); const launches: any[] = [];
		const native = createDispatchNative(nativeDeps(state, {
			getSessionDir: () => join(root, `${deterministicTools}-${boundedOutput}`),
			spawnPiAgentWithModelFallback: async (opts: any) => { launches.push(opts); writeFileSync(opts.sessionFile, "session"); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
		}));
		const result = await native.dispatchAgent("builder", "read", { ...extensionContext, cwd: root } as any);
		assert.equal(result.exitCode, 0); assert.equal(launches.length, 1);
		assert.equal(Boolean(launches[0].boundedOutputDir), expected);
		assert.equal(launches[0].extensions.some((path: string) => path.endsWith("/bounded-output.ts")), expected);
	}
});

test("T5 explicit native persona tool caps are not widened by deterministic-tools", async t => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "native-filesystem-cap-")); t.after(() => rmSync(root, { recursive: true, force: true }));
	const oldProfile = process.env[PROFILE_ENV]; process.env[PROFILE_ENV] = JSON.stringify({ name: "deterministic", profile: { version: 2, defaults: { model: "provider/model" }, assist: { "deterministic-tools": true } } });
	t.after(() => { if (oldProfile === undefined) delete process.env[PROFILE_ENV]; else process.env[PROFILE_ENV] = oldProfile; });
	for (const [tools, expected] of [["read,grep", false], ["read,filesystem", true]] as const) {
		const state = nativeState(); state.def = { ...state.def, tools, toolsExplicit: true }; const launches:any[]=[];
		const native = createDispatchNative(nativeDeps(state,{getSessionDir:()=>join(root,String(expected)),spawnPiAgentWithModelFallback:async(opts:any)=>{launches.push(opts);writeFileSync(opts.sessionFile,"session");return{output:"done",exitCode:0,stderr:"",toolCallsStarted:0};}}));
		await native.dispatchAgent("builder","inspect",{...extensionContext,cwd:root} as any);
		assert.equal(launches[0].tools.split(",").includes("filesystem"),expected);
		assert.equal(launches[0].extensions.some((path:string)=>path.endsWith("/filesystem-tool.ts")),expected);
	}
});

test("T6c effective profile reaches real native preparation/spawn, composes with T5/T6b, and refuses coms", { skip: process.platform === "linux" && !linuxUserNamespaceSandboxAvailable() }, async t => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "native-isolation-")); t.after(() => rmSync(root, { recursive: true, force: true }));
	const oldProfile = process.env[PROFILE_ENV];
	process.env[PROFILE_ENV] = JSON.stringify({ name: "isolated", profile: { version: 2, defaults: { model: "provider/model" }, routing: "configured", fallback: "none", assist: { "deterministic-tools": true, "bounded-output": true, "write-isolation": true } } });
	t.after(() => { if (oldProfile === undefined) delete process.env[PROFILE_ENV]; else process.env[PROFILE_ENV] = oldProfile; });
	writeFileSync(join(root, "wide.ts"), "wide"); writeFileSync(join(root, "narrow.ts"), "narrow");
	const sessionDir = join(root, ".session"); const state = nativeState(); state.def.tools = "read,write,bash";
	const launches: any[] = []; let comsCalls = 0;
	const native = createDispatchNative(nativeDeps(state, {
		getSessionDir: () => sessionDir,
		getDispatchPolicy: () => ({ default: "coms", grace_s: 0, substitutions: { builder: { prefer: "coms", fallback: "native" } } }),
		isComsReady: () => true, getIdentity: () => ({}), peersInScope: () => [{ name: "builder", model: "provider/model" }],
		dispatchViaComs: async () => { comsCalls++; return { output: "remote", exitCode: 0, elapsed: 0 }; },
		spawnPiAgentWithModelFallback: async (opts: any) => { launches.push(opts); delete process.env[PROFILE_ENV]; writeFileSync(opts.sessionFile, "session"); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0, modelUsed: "provider/model", writeIsolation: { applied: true, failClosed: true, mechanism: "bubblewrap", permissionExpansion: false, rollsBackUserEdits: false, protectsConcurrentUserWrites: false } }; },
	}));
	const ctx = { ...extensionContext, cwd: root } as any;
	const globContract = { taskId: "glob", instructions: "glob", scope: ["**/*.ts"], deliverables: [], artifacts: [], model: "provider/model", permissions: ["read", "write", "bash"] };
	const globRefusal = await (native.dispatchAgent as any)("builder", "glob", ctx, [], globContract.scope, undefined, "native", false, globContract);
	assert.equal(globRefusal.exitCode, 1); assert.match(globRefusal.output, /glob scope is unsupported/i); assert.equal(launches.length, 0);
	const wide = { taskId: "wide", instructions: "wide", scope: ["wide.ts"], deliverables: [], artifacts: [], model: "provider/model", permissions: ["read", "write", "bash"] };
	const first = await (native.dispatchAgent as any)("builder", "wide", ctx, [], wide.scope, undefined, "auto", false, wide);
	assert.equal(first.exitCode, 0); assert.equal(comsCalls, 0, "auto must force native when isolation is requested");
	assert.equal(launches[0].writeIsolation.enabled, true); assert.deepEqual(launches[0].writeIsolation.allowlist, ["wide.ts"]);
	assert.ok(launches[0].boundedOutputDir); assert.equal(launches[0].activeProfileSnapshot.name, "isolated");
	assert.equal(launches[0].writeIsolation.enabled, true, "switching the profile off during spawn must not tear down the active run snapshot");
	process.env[PROFILE_ENV] = JSON.stringify({ name: "isolated", profile: { version: 2, defaults: { model: "provider/model" }, routing: "configured", fallback: "none", assist: { "deterministic-tools": true, "bounded-output": true, "write-isolation": true } } });
	const narrow = { ...wide, taskId: "narrow", instructions: "narrow", scope: ["narrow.ts"] };
	await (native.dispatchAgent as any)("builder", "narrow", ctx, [], narrow.scope, undefined, "native", false, narrow);
	assert.equal(launches[1].resume, false); assert.deepEqual(launches[1].writeIsolation.allowlist, ["narrow.ts"]);
	process.env[PROFILE_ENV] = JSON.stringify({ name: "isolated", profile: { version: 2, defaults: { model: "provider/model" }, routing: "configured", fallback: "none", assist: { "write-isolation": true } } });
	const refused = await (native.dispatchAgent as any)("builder", "remote", ctx, [], ["narrow.ts"], undefined, "coms", false, narrow);
	assert.equal(refused.exitCode, 1); assert.match(refused.output, /native-only|coms dispatch refused/i); assert.equal(comsCalls, 0);
});

test("an isolated parallel writer is sandboxed and kept native without any profile isolation flag", { skip: process.platform === "linux" && !linuxUserNamespaceSandboxAvailable() }, async t => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
	const root = mkdtempSync(join(tmpdir(), "native-parallel-")); t.after(() => rmSync(root, { recursive: true, force: true }));
	const oldProfile = process.env[PROFILE_ENV]; delete process.env[PROFILE_ENV];
	t.after(() => { if (oldProfile !== undefined) process.env[PROFILE_ENV] = oldProfile; });
	writeFileSync(join(root, "mine.ts"), "mine");
	const state = nativeState(); state.def.tools = "read,write,bash";
	const isolated = new Set<string>(); const launches: any[] = []; let comsCalls = 0;
	const native = createDispatchNative(nativeDeps(state, {
		getSessionDir: () => join(root, ".session"),
		isolationRequested: (name: string) => isolated.has(name.toLowerCase()),
		getDispatchPolicy: () => ({ default: "coms", grace_s: 0, substitutions: { builder: { prefer: "coms", fallback: "native" } } }),
		isComsReady: () => true, getIdentity: () => ({}), peersInScope: () => [{ name: "builder", model: "provider/model" }],
		dispatchViaComs: async () => { comsCalls++; return { output: "remote", exitCode: 0, elapsed: 0 }; },
		spawnPiAgentWithModelFallback: async (opts: any) => { launches.push(opts); writeFileSync(opts.sessionFile, "session"); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0, modelUsed: "provider/model" }; },
	} as any));
	const ctx = { ...extensionContext, cwd: root } as any;
	const contract = { taskId: "p", instructions: "p", scope: ["mine.ts"], deliverables: [], artifacts: [], model: "provider/model", permissions: ["read", "write", "bash"] };
	isolated.add("builder");
	const result = await (native.dispatchAgent as any)("builder", "p", ctx, [], contract.scope, undefined, "auto", false, contract);
	assert.equal(result.exitCode, 0, result.output);
	assert.equal(comsCalls, 0, "isolation forces native even when policy prefers coms");
	assert.equal(launches[0].writeIsolation?.enabled, true);
	assert.deepEqual(launches[0].writeIsolation.allowlist, ["mine.ts"]);
	isolated.clear();
	await (native.dispatchAgent as any)("builder", "p2", ctx, [], contract.scope, undefined, "native", false, { ...contract, taskId: "p2" });
	assert.equal(launches[1].writeIsolation, undefined, "a sequential writer keeps today's unsandboxed launch");
});

test("native dispatch factory preserves coms routing and native completion", async () => {
	const comsState = nativeState();
	const coms = createDispatchNative(nativeDeps(comsState, {
		getDispatchPolicy: () => ({ default: "coms", grace_s: 0, substitutions: {} }),
		isComsReady: () => true,
		getIdentity: () => ({}),
		peersInScope: () => [{ name: "builder" }],
		dispatchViaComs: async (state: NativeDispatchState) => {
			state.lastBackend = "coms";
			return { output: "coms reply", exitCode: 0, elapsed: 0 };
		},
	}));
	const comsResult = await coms.dispatchAgent("builder", "task", extensionContext);
	assert.equal(comsResult.output, "coms reply");
	assert.equal(comsState.status, "done");
	assert.equal(comsState.lastBackend, "coms");

	const state = nativeState();
	const native = createDispatchNative(nativeDeps(state));
	const result = await native.dispatchAgent("builder", "task", extensionContext);
	assert.equal(result.output, "native reply");
	assert.equal(result.exitCode, 0);
	assert.equal(state.status, "done");
	assert.equal(state.lastBackend, "native");
	assert.match(state.sessionFile!, /dispatches\/[a-f0-9-]+\/session\.json$/);
});

test("delegation observability preserves nesting, usage, timeline, and exit history", () => {
	let delegatedTokens = 0;
	const historyEnds: Array<{ status: string; endedAt: number }> = [];
	const state: DelegationObservableState = {
		def: { name: "builder" },
		delegations: new Map(),
		histEntry: { kind: "agent", name: "Builder", startedAt: 1, endedAt: null, status: "running", parent: null },
	};
	const observability = createDispatchObservability({
		getSessionDir: () => "/session",
		getDelegatedTokens: () => delegatedTokens,
		setDelegatedTokens: value => { delegatedTokens = value; },
		getWidgetContext: () => null,
		executionHistory: {
			start: (_kind, name, options) => ({ kind: "delegate", name, startedAt: options?.startedAt ?? 0, endedAt: null, status: "running", parent: options?.parent ?? null }),
			end: (_entry, status, endedAt) => { historyEnds.push({ status, endedAt: endedAt ?? 0 }); },
		},
		displayName: name => name.toUpperCase(),
		safeAgentKey: name => name,
		safePathWithin: (root, ...parts) => [root, ...parts].join("/"),
		createTranscriptStore: () => ({ append() {} } as any),
		appendTimelineText: (target, kind, delta) => { target.timeline.push({ kind, title: kind, content: delta, timestamp: 1 }); },
		appendTimelineEvent: (target, event) => { target.timeline.push(event); return event; },
		updateWidget() {},
	});

	observability.handleDelegationEvent(state, { t: "spawn", id: "quality-1", role: "verifier", model: "model", ts: 10 });
	observability.handleDelegationEvent(state, { t: "timeline", id: "quality-1", kind: "text", delta: "working" });
	observability.handleDelegationEvent(state, { t: "usage", id: "quality-1", input: 7, output: 3 });
	state.dispatchId = "active";
	observability.handleDelegationEvent(state, { t: "tool_result", id: "quality-1", name: "grep", ts: 15, isError: false });
	observability.handleDelegationEvent(state, { t: "tool_result", id: "quality-1", name: "grep", ts: 20, isError: true, output: "private" });
	const observed = observeDispatch(state, "active", 7_200_011);
	assert.equal(observed.status, "delegating");
	assert.equal(observed.children?.[0].elapsedMs, 7_200_001);
	assert.equal(observed.children?.[0].consecutiveFailures, 1);
	assert.equal(observed.children?.[0].lastSuccess?.at, 15);
	assert.doesNotMatch(JSON.stringify(observed), /private/);
	observability.handleDelegationEvent(state, { t: "exit", id: "quality-1", code: 0, elapsed: 25 });

	const child = state.delegations!.get("quality-1")!;
	assert.equal(child.parent, "root");
	assert.equal(child.histEntry?.parent, state.histEntry);
	assert.equal(child.lastWork, "working");
	assert.equal(child.tokens, 10);
	assert.equal(delegatedTokens, 10);
	assert.equal(child.status, "done");
	assert.deepEqual(historyEnds, [{ status: "done", endedAt: 35 }]);
});

test('complete profile with unverified live peer stays native on auto and refuses explicit coms',async()=>{
 const {setActiveProfile,PROFILE_ENV}=await import('./policy/profile-runtime.ts');
 const previous=process.env[PROFILE_ENV];
 setActiveProfile({name:'local',profile:{version:2,defaults:{model:'omlx/laguna',thinking:'off'},routing:'native',fallback:'none',services:{'return-extractor':{model:'omlx/qwen'}},'allowed-models':['omlx/laguna','omlx/qwen']}});
 try {
  let peers=0,spawns=0;const state=nativeState();
  const native=createDispatchNative(nativeDeps(state,{getDispatchPolicy:()=>({default:'coms',grace_s:0,substitutions:{}}),isComsReady:()=>true,getIdentity:()=>({}),peersInScope:()=>[{name:'builder'}],resolvedModel:()=> 'omlx/laguna',dispatchViaComs:async()=>{peers++;return null;},spawnPiAgentWithModelFallback:async(o:any,fallback:any)=>{spawns++;assert.equal(o.model,'omlx/laguna');assert.equal(fallback,undefined);return {output:'local',exitCode:0,stderr:''};}}));
  assert.equal((await native.dispatchAgent('builder','task',extensionContext)).exitCode,0);
  assert.equal(peers,0);assert.equal(spawns,1);
  const refused=await native.dispatchAgent('builder','task',extensionContext,[],[],undefined,'coms');
  assert.match(refused.output,/missing or unknown|unverified peers/);assert.equal(spawns,1);assert.equal(peers,0);
  const models:string[]=[];
  const auxiliary=createDispatchComs(comsDeps({getWatchdogJudgeModel:()=> 'cloud/judge',spawnPiAgent:async(o:any)=>{models.push(o.model);assert.equal(o.thinking,'off');return {output:'',exitCode:0};}}));
  await auxiliary.runDriftJudge({agentLabel:'builder',agentKey:'builder',task:'test',scopeGlobs:[],hubOwnedGlobs:[],trail:[],violation:{rule:'test',detail:'test'}},extensionContext);
  await auxiliary.runReturnExtraction('/tmp/profile-report.md',[]);
  assert.deepEqual(models,['omlx/laguna','omlx/qwen']);
 }finally{if(previous===undefined)delete process.env[PROFILE_ENV];else process.env[PROFILE_ENV]=previous;}
});

test('complete profile allowlist uses auto coms when the live peer model is allowed',async()=>{
 const {setActiveProfile,PROFILE_ENV}=await import('./policy/profile-runtime.ts');
 const previous=process.env[PROFILE_ENV];
 setActiveProfile({name:'local',profile:{version:2,defaults:{model:'omlx/laguna',thinking:'off'},routing:'native',fallback:'none','allowed-models':['omlx/laguna','omlx/qwen']}});
 try {
  let peers=0,spawns=0;const state=nativeState();
  const native=createDispatchNative(nativeDeps(state,{getDispatchPolicy:()=>({default:'coms',grace_s:0,substitutions:{}}),isComsReady:()=>true,getIdentity:()=>({}),peersInScope:()=>[{name:'builder',model:'qwen'}],dispatchViaComs:async()=>{peers++;return {output:'peer',exitCode:0,elapsed:0};},spawnPiAgentWithModelFallback:async()=>{spawns++;return {output:'local',exitCode:0,stderr:''};}}));
  const result=await native.dispatchAgent('builder','task',extensionContext);
  assert.equal(result.exitCode,0);assert.equal(result.output,'peer');assert.equal(peers,1);assert.equal(spawns,0);
 }finally{if(previous===undefined)delete process.env[PROFILE_ENV];else process.env[PROFILE_ENV]=previous;}
});

test('complete profile allowlist permits explicit coms when the live peer model is allowed and refuses a foreign model',async()=>{
 const {setActiveProfile,PROFILE_ENV}=await import('./policy/profile-runtime.ts');
 const previous=process.env[PROFILE_ENV];
 setActiveProfile({name:'local',profile:{version:2,defaults:{model:'omlx/laguna',thinking:'off'},routing:'native',fallback:'none','allowed-models':['omlx/laguna','omlx/qwen']}});
 try {
  let peers=0,spawns=0; let live:{name:string,model?:string}[]=[{name:'builder',model:'omlx/laguna'}];
  const state=nativeState();
  const native=createDispatchNative(nativeDeps(state,{getDispatchPolicy:()=>({default:'native',grace_s:0,substitutions:{}}),isComsReady:()=>true,getIdentity:()=>({}),peersInScope:()=>live,dispatchViaComs:async()=>{peers++;return {output:'peer',exitCode:0,elapsed:0};},spawnPiAgentWithModelFallback:async()=>{spawns++;return {output:'local',exitCode:0,stderr:''};}}));
  const allowed=await native.dispatchAgent('builder','task',extensionContext,[],[],undefined,'coms');
  assert.equal(allowed.exitCode,0);assert.equal(allowed.output,'peer');assert.equal(peers,1);assert.equal(spawns,0);
  live=[{name:'builder',model:'anthropic/claude-opus-4-7'}];
  const refused=await native.dispatchAgent('builder','task',extensionContext,[],[],undefined,'coms');
  assert.match(refused.output,/refuses peer model "anthropic\/claude-opus-4-7"/);assert.equal(peers,1);assert.equal(spawns,0);
 }finally{if(previous===undefined)delete process.env[PROFILE_ENV];else process.env[PROFILE_ENV]=previous;}
});

test('local-full serializes every declared child locally without project overrides or cloud fallback',async()=>{
 const {readFileSync}=await import('node:fs');
 const {scanAgentDirs,parseModelProfilesYaml}=await import('./config/agents.ts');
 const {createModelPolicy}=await import('./policy/models.ts');
 const {setActiveProfile,PROFILE_ENV}=await import('./policy/profile-runtime.ts');
 // Only the role definitions are dispatched (D2): the shipped agents/ holds exactly the three roles.
 const defs=selectRoleDefinitions(scanAgentDirs(process.cwd())).roles;const profile=parseModelProfilesYaml(readFileSync('.pi/agents/model-profiles.yaml','utf8'))['local-full'] as any;
 const policy=createModelPolicy({getAllDefs:()=>defs,getActiveDef:n=>defs.find(d=>d.name===n),getResearchDefs:()=>[],refreshUi(){}});
 policy.applyProfile(profile);
 const previous=process.env[PROFILE_ENV];setActiveProfile({name:'local-full',profile});
 let roles=0;
 try{
  for(const def of defs.filter(d=>d.subagents)){
   const state=nativeState();state.def=def;
   const run=createDispatchNative(nativeDeps(state,{resolvedModel:policy.resolvedModel,resolvedThinking:policy.resolvedThinking,resolvedSubagentModel:policy.resolvedSubagentModel,currentBudget:()=>({delegation:true,agentTurnMs:null}),getDelegateExtensionPath:()=> '/tmp/delegate.ts',spawnPiAgentWithModelFallback:async(opts:any,fallback:any)=>{
    assert.ok(profile['allowed-models'].includes(opts.model));assert.equal(fallback,undefined);
    const config=JSON.parse(opts.env.AGENT_HUB_DELEGATE_CONFIG);
    for(const entry of Object.values(config.roles) as any[]){roles++;assert.ok(profile['allowed-models'].includes(entry.model));assert.equal(entry.thinking,'off');assert.equal(entry.fallbackModel,undefined);}
    return {output:'local children configured',exitCode:0,stderr:''};
   }}));
   // Current-state reviews still exercise the profile's inspection delegates.
   const access = def.readOnly ? dispatchAccess(def, "operator-current-state") : undefined;
   assert.equal((await run.dispatchAgent(def.name,'task',extensionContext,[],[],undefined,"auto",false,undefined,[],access)).exitCode,0);
  }
  assert.equal(roles,8,'editor (recon, verifier) and reviewer (six inspection children)');
 }finally{if(previous===undefined)delete process.env[PROFILE_ENV];else process.env[PROFILE_ENV]=previous;}
});

test("a native launch takes the first assignment practice with a model choice and records which on its resume contract (D9)", async t => {
	const { mkdtempSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { createModelPolicy } = await import("./policy/models.ts");
	const { resolveThinkingLevel } = await import("./presentation.ts");
	const root = mkdtempSync(join(tmpdir(), "hub-native-practice-model-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const def = applyRoleCeiling(parseAgentFile("agents/editor.md")!);
	const policy = createModelPolicy({ getAllDefs: () => [def], getActiveDef: () => def, getResearchDefs: () => [], refreshUi() {} });
	const state = { ...nativeState(), def };
	const launches: Array<{ model: string; thinking: string; fallback: string | undefined }> = [];
	const native = createDispatchNative(nativeDeps(state, {
		getSessionDir: () => root,
		resolvedModel: policy.resolvedModel, resolvedThinking: policy.resolvedThinking, resolveThinkingLevel,
		modelSelectionSource: (agent: any, practices?: readonly string[]) => policy.resolvedSelection(agent, practices).source,
		spawnPiAgentWithModelFallback: async (opts: any, fallback: string | undefined) => { launches.push({ model: opts.model, thinking: opts.thinking, fallback }); return { output: "done", exitCode: 0, stderr: "", toolCallsStarted: 0 }; },
	}));
	const ctx = { ...extensionContext, cwd: root };
	const contract = (practices: string[]) => ({ taskId: "plan", instructions: `plan ${practices.join(",")}`, scope: [], permissions: def.tools, practices });
	// implementation has no practice model, so planning (second in order) selects the retired planner's model.
	const planned = await native.dispatchAgent(def.name, "plan", ctx, [], [], undefined, "native", false, contract(["implementation", "planning"]));
	assert.equal(planned.exitCode, 0, planned.output);
	assert.deepEqual(launches[0], { model: "openai-codex/gpt-6.3-astra", thinking: "high", fallback: undefined }, "planning and the role share a model, so there is no duplicate fallback");
	assert.equal(state.resumeContract?.modelSource, "practice:planning:role-file");
	assert.deepEqual(state.resumeContract?.practices, ["implementation", "planning"]);
	assert.equal(state.resumeContract?.model, "openai-codex/gpt-6.3-astra");
	// A session choice for the first practice outranks the role file; no practice choice falls back to the role.
	policy.setPracticeOverride("editor", "implementation", "anthropic/claude-opus-5-6");
	await native.dispatchAgent(def.name, "build", ctx, [], [], undefined, "native", false, contract(["implementation", "planning"]));
	assert.deepEqual(launches[1], { model: "anthropic/claude-opus-5-6", thinking: "medium", fallback: "openai-codex/gpt-6.3-astra" });
	assert.equal(state.resumeContract?.modelSource, "practice:implementation:session");
	policy.setPracticeOverride("editor", "implementation", undefined);
	await native.dispatchAgent(def.name, "build", ctx, [], [], undefined, "native", false, contract(["implementation"]));
	assert.deepEqual(launches[2], { model: "openai-codex/gpt-6.3-astra", thinking: "medium", fallback: undefined });
	assert.equal(state.resumeContract?.modelSource, "role");
	assert.equal(bindResume({ ...contract(["planning"]), instructions: "same" }).identity, bindResume({ ...contract(["testing"]), instructions: "same" }).identity, "practices are not part of the bound identity");
});

for (const sample of [
	{ name: "assistant provider failure", result: { exitCode: 1, assistantError: "SYNTHETIC: provider request failed", stderr: "" }, reason: "assistant_error" },
	{ name: "stderr and partial output", result: { exitCode: 1, assistantError: "SYNTHETIC: model failed", stderr: "stderr detail", output: "partial work" }, reason: "assistant_error" },
	{ name: "spawn failure", result: { exitCode: 1, spawnError: "spawn ENOENT", stderr: "spawn stderr" }, reason: "spawn_error" },
	{ name: "operator cancellation with zero process exit", operatorCancelled: true, result: { exitCode: 0, stderr: "cancelled stderr" }, reason: "operator_cancelled" },
	{ name: "classified termination", result: { exitCode: 124, stderr: "watchdog stderr", termination: { reason: "turn_timeout", confirmed: true } }, reason: "turn_timeout" },
]) {
	test(`native completion preserves ${sample.name} diagnostics and execution identity`, async () => {
		const state = nativeState(); let transcript = "";
		const res = { output: "", toolCallsStarted: 0, modelUsed: "provider/actual-model", ...sample.result };
		const native = createDispatchNative(nativeDeps(state, {
			createTranscriptStore: (path: string) => { transcript = path; return { append() {} }; },
			spawnPiAgentWithModelFallback: async () => { if (sample.operatorCancelled) state.killedByOperator = true; return res; },
		}));
		const result = await native.dispatchAgent("builder", "task", extensionContext);
		const diagnostics = (result as any).diagnostics;
		assert.ok(diagnostics, "provider/process diagnostics must not be discarded by completion");
		assert.equal(diagnostics.reason, sample.reason);
		assert.notEqual(result.exitCode, 0, "a failed/cancelled run is never delivered as success");
		assert.equal(diagnostics.stderr, res.stderr);
		assert.equal(diagnostics.assistantError, (res as any).assistantError ?? null);
		assert.equal(diagnostics.modelUsed, "provider/actual-model");
		assert.equal(diagnostics.toolCallsStarted, 0);
		assert.equal(diagnostics.processExitCode, res.exitCode);
		assert.deepEqual(diagnostics.termination, (res as any).termination ?? null);
		assert.equal((result as any).transcriptPath, transcript);
		assert.ok((result as any).dispatchId);
		assert.ok(transcript.includes((result as any).dispatchId));
		if ((res as any).assistantError) assert.ok(result.output.includes((res as any).assistantError));
		if (res.stderr) assert.ok(result.output.includes(res.stderr));
	});
}

test("native completion preserves trusted tool events for parent protocol correlation", async () => {
 const state = nativeState();
 const toolEvents = [{ toolName: "write", toolCallId: "w1", args: JSON.stringify({ path: "docs/out.md" }), completed: true, isError: false }];
 const native = createDispatchNative(nativeDeps(state, {
  spawnPiAgentWithModelFallback: async () => ({ output: "done", exitCode: 0, stderr: "", toolCallsStarted: 1, modelUsed: "provider/model", toolEvents }),
 }));
 const result = await native.dispatchAgent("builder", "task", extensionContext);
 assert.deepEqual((result as any).toolEvents, toolEvents);
});

test("native dispatch exports correlated tool timing and blocked policy without transporting output",async()=>{
 const entries:any[]=[],trace=createExecutionTrace({identity:()=>({taskId:"task",inputRevision:"input"}),persist:row=>entries.push({customType:"agent-hub-execution-trace",data:row})});
 trace.start({kind:"tool",id:"dispatch",tool:"dispatch_agent"});
 const state=nativeState(),native=createDispatchNative(nativeDeps(state,{
  traceNative:(owner:string)=>createNativeExecutionTrace(trace,owner),
  spawnPiAgentWithModelFallback:async(_options:any,_fallback:any,callbacks:any)=>{
   _options.attemptLifecycle.beforePhysicalSpawn({generation:1});
   callbacks.onToolStart('read','PRIVATE_PAYLOAD','read');callbacks.onToolEnd('read','read',false,'PRIVATE_OUTPUT',4);
   callbacks.onToolStart('bash','PRIVATE_COMMAND','blocked');callbacks.onToolEnd('bash','blocked',true,'Damage-Control: bash blocked — PRIVATE_PATH',undefined);
   return {output:'done',exitCode:0,stderr:'',toolCallsStarted:2,modelUsed:'provider/model'};
  },
 }));
 const result=await native.dispatchAgent('builder','task',extensionContext);
 trace.endTool('dispatch',{status:'completed',childId:result.dispatchId,durationMs:10});
 const view=projectExecutionTrace(entries),child=view.spans.find(s=>s.kind==='child');assert.ok(child);
 assert.equal(child.parentSpanId,view.spans.find(s=>s.tool==='dispatch_agent')?.spanId);
 assert.equal(view.spans.find(s=>s.tool==='read')?.executionMs,4);
 assert.equal(view.spans.find(s=>s.tool==='bash'&&s.kind==='tool')?.status,'blocked');
 assert.doesNotMatch(JSON.stringify(view),/PRIVATE_/);
});

test("native retries preserve complete per-dispatch evidence and previous raw session", async t => {
 const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
 const { tmpdir } = await import("node:os"); const { join, dirname } = await import("node:path");
 const dir = mkdtempSync(join(tmpdir(), "native-bundle-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
 const state = nativeState(); let counter = 0; const rawPaths: string[] = [];
 const native = createDispatchNative(nativeDeps(state, { getSessionDir: () => dir,
  spawnPiAgentWithModelFallback: async (opts: any) => { rawPaths.push(opts.sessionFile); writeFileSync(opts.sessionFile, `session ${++counter}`); return { output: `result ${counter}`, exitCode: 0, stderr: "", toolCallsStarted: 1 }; },
 }));
 const first = await native.dispatchAgent("builder", "first task", extensionContext, [], ["src/**"]);
 state.runCount = 0;
 const second = await native.dispatchAgent("builder", "second task", extensionContext, [], ["src/**"]);
 assert.ok(first.evidencePath, "full result bundle must be retained even without assertion IDs");
 assert.notEqual(first.evidencePath, second.evidencePath);
 assert.equal(JSON.parse(readFileSync(first.evidencePath!, "utf8")).output, "result 1");
 const request = JSON.parse(readFileSync(join(dirname(first.evidencePath!), "request.json"), "utf8"));
 assert.equal(request.task, "first task"); assert.deepEqual(request.scope, ["src/**"]);
 assert.notEqual(rawPaths[0], rawPaths[1]); assert.equal(readFileSync(rawPaths[0], "utf8"), "session 1");
});

async function offlineReviewProvider(sessionDir: string, command: string, inspect?: string) {
 const { NO_FINDINGS } = await import("./tools/dispatch-execution.test-support.ts");
 const { mkdirSync, symlinkSync, writeFileSync } = await import("node:fs");
 const { join } = await import("node:path");
 const { resolvePiTestRuntime } = await import("../../../bin/test/helpers/pi-runtime.js");
 const agentHome = join(sessionDir, "fixture-pi");
 const bin = join(agentHome, "bin");
 mkdirSync(bin, { recursive: true });
 const runtime = resolvePiTestRuntime({ root: process.cwd() });
 symlinkSync(runtime.cli, join(bin, "pi"));
 symlinkSync(join(process.cwd(), "node_modules"), join(agentHome, "node_modules"), "dir");
 const provider = join(agentHome, "provider.ts");
 const toolCalls = [
  ...(inspect ? [{ type: "toolCall", id: "review-read", name: "read", arguments: { path: inspect } }] : []),
  { type: "toolCall", id: "review-check", name: "bash", arguments: { command, ...(inspect ? { timeout: 15 } : {}) } },
 ];
 writeFileSync(provider, `
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
let calls = 0;
export default function(pi) {
 pi.registerProvider("review-fixture", {
  name: "Fixture", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "fixture-api",
  models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 1000 }],
  streamSimple(model) {
   const stream = createAssistantMessageEventStream();
   queueMicrotask(() => {
    const tool = ${JSON.stringify(toolCalls)}[calls++];
    const verdict = ${JSON.stringify("**Verdict:** APPROVE" + NO_FINDINGS)};
    const progress = ${Boolean(inspect)} && tool?.name === "bash";
    const content = progress ? [{ type: "text", text: "" }, tool] : tool ? [tool] : [{ type: "text", text: verdict }];
    const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
     usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
     stopReason: tool ? "toolUse" : "stop", timestamp: Date.now() };
    stream.push({ type: "start", partial: message });
    if (progress) {
     stream.push({ type: "text_start", contentIndex: 0, partial: message });
     for (let i = 0; i < 64; i++) {
      content[0].text += ".";
      stream.push({ type: "text_delta", contentIndex: 0, delta: ".", partial: message });
     }
     stream.push({ type: "text_end", contentIndex: 0, content: content[0].text, partial: message });
    }
    if (tool) {
     stream.push({ type: "toolcall_start", contentIndex: progress ? 1 : 0, partial: message });
     stream.push({ type: "toolcall_end", contentIndex: progress ? 1 : 0, toolCall: tool, partial: message });
    } else stream.push({ type: "text_delta", contentIndex: 0, delta: verdict, partial: message });
    stream.push({ type: "done", reason: message.stopReason, message });
    stream.end();
   });
   return stream;
  }
 });
}
`);
 return { bin, provider };
}

test("native reviewer runs Cargo through real Pi and closes the checkpoint with a bound receipt", {
 skip: !process.env.AGENT_FLEET_TEST_REVIEW_IMAGE && "set AGENT_FLEET_TEST_REVIEW_IMAGE to a local Rust image"
}, async t => {
 const { readFileSync, writeFileSync } = await import("node:fs");
 const { join } = await import("node:path");
 const { spawnPiAgent } = await import("./spawn.ts");
 const { highRiskChangedFixture } = await import("./tools/dispatch-execution.test-support.ts");
 const { createDispatchExecutor } = await import("./tools/dispatch-execution.ts");
 const { REVIEW_TEST_IMAGE_ENV } = await import("./isolated-review-test.ts");
 const { cwd, d, process: processState } = await highRiskChangedFixture(t);
 const command = "cargo test --locked --offline";
 Object.assign(d, { dispatchAgent: async () => {
  writeFileSync(join(cwd, "Cargo.toml"), '[package]\nname = "fleet_checkpoint_fixture"\nversion = "0.1.0"\nedition = "2021"\n');
  writeFileSync(join(cwd, "Cargo.lock"), 'version = 3\n\n[[package]]\nname = "fleet_checkpoint_fixture"\nversion = "0.1.0"\n');
  writeFileSync(join(cwd, "src/lib.rs"), '#[test]\nfn isolated() { assert_eq!(std::env::var("CARGO_TARGET_DIR").unwrap(), "/target"); }\n');
  writeFileSync(join(cwd, "src/api.ts"), "export const value = 10;\n");
  return { output: "done", exitCode: 0, elapsed: 1, dispatchId: "fixture-editor-final" };
 } });
 await createDispatchExecutor(d as any)("build-final", { agent: "editor", task: "Final checkpoint implementation" }, undefined, undefined, { cwd } as any);
 writeFileSync(join(cwd, ".git/info/exclude"), "/.pi/agent-sessions/\n");
 const sessionDir = d.state.getSessionDir();
 const { bin, provider } = await offlineReviewProvider(sessionDir, command);
 const reviewer = nativeState();
 reviewer.def = { ...reviewer.def, name: "reviewer", tools: "read,bash,grep,find,ls", readOnly: true };
 d._agents.set("reviewer", reviewer as any);
 d.state.getAssertions = () => [{ id: "A1", tag: "test", text: "Run checkpoint tests", source: "user", testCommand: command, status: "open" }];
 const native = createDispatchNative(nativeDeps(reviewer, {
  getSessionDir: () => sessionDir,
  getSafetyHarnessPath: () => join(process.cwd(), ".pi/harnesses/damage-control-continue/index.ts"),
  resolvedModel: () => "review-fixture/m",
  spawnPiAgentWithModelFallback: (settings: any, _fallback: unknown, callbacks: any) => {
   assert.equal(settings.env.AGENT_FLEET_RUNTIME_TEST_ISOLATED, "1");
   const writableHome = settings.env.AGENT_FLEET_REVIEW_TEST_TEMP;
   return spawnPiAgent({ ...settings, extensions: [...settings.extensions, provider], turnDeadlineMs: 30_000,
    env: { ...settings.env, [REVIEW_TEST_IMAGE_ENV]: process.env.AGENT_FLEET_TEST_REVIEW_IMAGE,
     PATH: bin + ":" + process.env.PATH, HOME: writableHome, PI_CODING_AGENT_DIR: writableHome, PI_OFFLINE: "1" } }, callbacks);
  },
 }));
 Object.assign(d, { dispatchAgent: native.dispatchAgent });
 const result: any = await createDispatchExecutor(d as any)("review", {
  agent: "reviewer", backend: "native", review_mode: "run-checks", task: "Review checkpoint A1", scope: ["src", "Cargo.toml", "Cargo.lock"],
 }, undefined, undefined, { ...extensionContext, cwd });
 assert.equal(result.details.reviewEvidence?.status, "final", JSON.stringify({ diagnostics: result.details.diagnostics, fullOutput: result.details.fullOutput, review: result.details.reviewEvidence, verification: result.details.verificationDiagnostics }));
 assert.equal(result.details.taskAccepted, true);
 assert.equal(result.details.orchestration.closure.status, "closed");
 assert.deepEqual(result.details.orchestration.manifest.commands, [{ command, exitCode: 0 }]);
 assert.equal(result.details.orchestration.manifest.tests.executed, 1);
 const review = JSON.parse(readFileSync(processState().review.evidenceRef!, "utf8"));
 const testReceipt = JSON.parse(readFileSync(review.runtimeChecks[0], "utf8"));
 assert.equal(testReceipt.declaration.executor, review.executor);
 assert.equal(testReceipt.observation.command, command);
 assert.equal(testReceipt.observation.exitCode, 0);
 assert.equal(testReceipt.observation.isolation, "docker");
 assert.equal(testReceipt.observation.beforeRevision, review.revision);
 assert.match(testReceipt.observation.source.fingerprint, /^[a-f0-9]{64}$/);
});

test("main Hub receives exit code zero from guarded bash in a real native linked-worktree reviewer", {
 skip: process.platform !== "darwin" && (process.platform !== "linux" || !linuxUserNamespaceSandboxAvailable()), timeout: 120_000,
}, async t => {
 const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } = await import("node:fs");
 const { tmpdir } = await import("node:os");
 const { join } = await import("node:path");
 const { execFileSync } = await import("node:child_process");
 const { spawnPiAgent } = await import("./spawn.ts");
 const { createDamageHubSession } = await import("./damage-guard-hub.ts");
 const { normalizeSystem1Config } = await import("../lib/system1/config-v2.js");
 const { resolveSessionRoots, withSessionRoots } = await import("../lib/workspace-context.ts");
 const { bindWorktreeReview, remoteReview } = await import("./worktree-review.ts");

 const dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-guarded-review-")));
 t.after(() => rmSync(dir, { recursive: true, force: true }));
 const workspace = join(dir, "main"), checkout = join(dir, "review");
 const sessionDir = join(workspace, ".pi/agent-sessions/sessions/hub");
 mkdirSync(sessionDir, { recursive: true });
 const git = (...args: string[]) => execFileSync("git", ["-C", workspace, ...args], { stdio: "pipe" });
 git("init");
 symlinkSync(join(process.cwd(), ".pi/harnesses"), join(workspace, ".pi/harnesses"), "dir");
 copyFileSync(join(process.cwd(), ".pi/damage-control-rules.yaml"), join(workspace, ".pi/damage-control-rules.yaml"));
 writeFileSync(join(workspace, ".gitignore"), ".pi/agent-sessions/\n");
 writeFileSync(join(workspace, "review-check.cjs"), "if (process.cwd() !== process.argv[2]) process.exit(1);\n");
 git("add", ".");
 git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-m", "review fixture");
 git("worktree", "add", "--detach", checkout);
 const command = `node review-check.cjs ${checkout}`;
 const { bin, provider } = await offlineReviewProvider(sessionDir, command, "review-check.cjs");
 await withSessionRoots(resolveSessionRoots(workspace), async () => {
  const assessments: string[] = [];
  const hub = createDamageHubSession({
   root: workspace, snapshot: normalizeSystem1Config({ version: 2, mode: "auto", provider: "typesafe", model: "jev-1.13.0", apiKeyEnv: "TYPESAFE_API_KEY", consumers: { damageGuard: { mode: "active", remoteScopes: { commands: true }, include: ["docs"] } } }),
   taskId: () => "step-2", append() {}, entries: () => [], canRead: () => true, selected: true,
   childAuthority: { taskToken: () => "step-2", admit: () => true },
   traceBus: { emit: (_channel, value) => { const { start } = value as import("../lib/execution-trace.ts").TraceEnvelope; if (start.source === "damage-guard" && start.tool) assessments.push(start.tool); } },
   ask: async () => assert.fail("benign declared check requested human approval"),
  });
  t.after(() => hub.dispose());
  hub.accept("review step 2");
  await hub.start();
  const { roots, proof } = bindWorktreeReview(workspace, checkout);
  const def = applyRoleCeiling(parseAgentFile("agents/reviewer.md")!);
  const reviewer = { ...nativeState(), def };
  const eventDelay = new Int32Array(new SharedArrayBuffer(4));
  let timelineDeltas = 0;
  const native = createDispatchNative(nativeDeps(reviewer, {
   // Model the synchronous timeline work of a long-lived Hub when a streamed
   // tool call and many preceding deltas are waiting together on child stdout.
   appendTimelineText(_state: unknown, _kind: string, delta: string) {
    if (delta === ".") {
     timelineDeltas++;
     Atomics.wait(eventDelay, 0, 0, 65);
    }
   },
   getSessionDir: () => sessionDir,
   getSafetyHarnessPath: () => join(workspace, ".pi/harnesses/damage-control-continue/index.ts"),
   resolvedModel: () => "review-fixture/m",
   getDelegateExtensionPath: () => join(workspace, ".pi/harnesses/agent-hub/delegate.ts"),
   currentBudget: () => ({ delegation: true, agentTurnMs: null }),
   prepareDamageGuard: (input: Parameters<typeof hub.prepare>[0]) => {
    const registration = hub.prepare(input);
    assert.ok(registration, "the parent broker must register the physical reviewer");
    return registration;
   },
   spawnPiAgentWithModelFallback: (settings: any, _fallback: unknown, callbacks: any) => {
    const home = settings.writeIsolation.tempPaths[0];
    return spawnPiAgent({ ...settings, extensions: [...settings.extensions, provider], turnDeadlineMs: 90_000,
     env: { ...settings.env, HOME: home, PI_CODING_AGENT_DIR: home, PI_OFFLINE: "1", PATH: bin + ":" + process.env.PATH } }, callbacks);
   },
  }));
  const result = await withSessionRoots(roots, () => native.dispatchAgent(def.name, "verify step 2", {
   ...extensionContext, cwd: checkout, [remoteReview]: proof,
  }, [], ["review-check.cjs"], undefined, "native", false, {
   taskId: "step-2", instructions: "verify step 2", scope: ["review-check.cjs"], declaredChecks: [command],
  }, ["independent-review"], dispatchAccess(def, "operator-current-state")));
  const diagnostics = JSON.stringify({ output: result.output, tools: result.toolEvents, bashResult: reviewer.timeline.find(row => row.title === "Result: bash")?.content });
  assert.equal(result.lifecycle?.launched, true, diagnostics);
  assert.equal(result.writeIsolation?.applied, true);
  assert.equal(timelineDeltas, 64, diagnostics);
  assert.deepEqual(assessments, ["bash"], diagnostics);
  const receipt = result.runtimeTests?.find(record => record.command === command);
  assert.equal(receipt?.exitCode, 0, diagnostics);
  assert.match(receipt!.beforeRevision, /^[0-9a-f]{64}$/);
  assert.equal(receipt!.afterRevision, receipt!.beforeRevision);
  assert.ok(result.evidencePath, "Hub persisted the dispatch evidence");
  const saved = JSON.parse(readFileSync(result.evidencePath, "utf8"));
  assert.deepEqual(saved.runtimeTests, result.runtimeTests);
 });
});

test("native fallback measures the active window and labels the warning with the fallback model", async () => {
	const state = nativeState();
	const notices: string[] = [];
	const native = createDispatchNative(
		nativeDeps(state, {
			modelWindowLookup: () => (_: string, id: string) => ({ contextWindow: id === "backup" ? 10000 : 100000 }),
			spawnPiAgentWithModelFallback: async (_: unknown, _fallback: unknown, events: any) => {
				events.onModelFallback({ from: "provider/model", to: "provider/backup", reason: "unavailable" });
				events.onUsage({ input: 11000 }, "message_end");
				return { output: "done", exitCode: 0, stderr: "", modelUsed: "provider/backup" };
			},
		})
	);
	await native.dispatchAgent("builder", "read", {
		...extensionContext,
		ui: { notify: (message: string) => notices.push(message) },
	} as any);
	assert.equal(Math.round(state.contextPct), 110);
	assert.ok(notices.some((message) => message.includes("measured 110%") && message.includes("on provider/backup.")));
});
