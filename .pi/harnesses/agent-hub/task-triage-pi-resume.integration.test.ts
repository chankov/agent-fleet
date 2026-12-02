// Real-Pi task-triage install and saved-session boundaries.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractCurrentTestPackage, getTestPackage } from "../../../bin/test/helpers/test-package.js";
import { noNetworkPreload, repoRoot, setupWorkspace, startSession, triageDocument, TRIAGE_CONFIG } from "./task-triage-real-pi.test-support.ts";

test("extracted tarball real Pi off to consented gates to disabled saved-session resume", { timeout: 240_000 }, async t => {
  const dir = setupWorkspace(t);
  rmSync(join(dir, ".ai/agent-fleet.json")); rmSync(join(dir, ".ai/system1.json"));
  const { archive, metadata } = getTestPackage({ root: repoRoot, directory: dir });
  const extracted = join(dir, "package"); mkdirSync(extracted);
  extractCurrentTestPackage({ archive, directory: extracted });
  const cli = join(extracted, "bin/cli.js");
  const setup = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, "setup", "--workspace", dir, "--preset", "default", ...args, "--json", "--yes"], {
      encoding: "utf8", env: { ...process.env, PI_OFFLINE: "1", NODE_OPTIONS: `--import=${noNetworkPreload}`, TYPESAFE_API_KEY: "" },
    }); assert.equal(result.status, 0, result.stderr);
  };
  setup("--features", "none");
  for (const runtimeRoot of [".pi/harnesses", ".pi/agent-fleet/scripts", ".pi/extensions"]) {
    const deps = join(dir, runtimeRoot, "node_modules"); if (!existsSync(deps)) symlinkSync(join(repoRoot, "node_modules"), deps, "dir");
  }
  const installedHub = join(dir, ".pi/harnesses/agent-hub/index.ts");
  assert.equal(readFileSync(installedHub, "utf8"), readFileSync(join(extracted, ".pi/harnesses/agent-hub/index.ts"), "utf8"));
  const fixtureGuard = join(dir, "bin/test/helpers/system1-no-network.js");
  mkdirSync(join(dir, "bin/test/helpers"), { recursive: true }); copyFileSync(noNetworkPreload, fixtureGuard);
  const off = await startSession(t, dir, { fake: "security", script: [{ text: "off" }], hubEntry: installedHub, offlineGuardPath: fixtureGuard });
  await off.request("Synthetic off baseline"); assert.equal(off.fakeCalls().length, 0); await off.close();
  setup("--features", "system1-task-triage", "--task-triage-consent", "--save-desired");
  const desired = JSON.parse(readFileSync(join(dir, ".ai/agent-fleet.json"), "utf8"));
  assert.equal(desired.features["system1-task-triage"], true);
  assert.equal(desired.features.system1, false, "only explicitly requested features are saved");
  const humanConfig = readFileSync(join(dir, ".ai/system1.json"), "utf8");
  const config = JSON.parse(humanConfig);
  assert.equal(config.mode, "auto");
  assert.equal(config.consumers.taskTriage.remoteContextApproved, true);
  assert.equal(JSON.parse(readFileSync(join(dir, ".ai/agent-fleet-state.json"), "utf8")).taskTriageSelected, true);
  const active = await startSession(t, dir, { fake: "security", script: [{ tool: "write", args: { path: "README.md", content: "synthetic" } },
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "synthetic installed classification" } }, { text: "done" }],
    hubEntry: installedHub, offlineGuardPath: fixtureGuard, persistSession: true });
  const first = await active.request("Synthetic installer trust-boundary change and verify acceptance criteria");
  assert.equal(first.success, true, JSON.stringify({ response: first, states: active.triageStates(), events: active.events() }));
  assert.equal(active.loadedHubEntry, installedHub);
  const states = active.triageStates();
  assert.equal(states.find(s => s.phase === "service_init")?.consumerPresent, true);
  const firstAssessment = states.find(s => s.phase === "assessment");
  assert.equal(firstAssessment?.status, "applied");
  assert.equal(firstAssessment?.calls, 1, "installed first task evaluates before its first model turn");
  assert.equal(active.contexts()[0]?.promptSignals?.securityChange, true);
  assert.equal(active.contexts()[0]?.promptSignals?.review, true);
  assert.equal(active.fakeCalls().length, 2, "explicit scope classification triggers one further scoped evaluation");
  assert.notEqual(active.fakeCalls()[0].stateFingerprint, active.fakeCalls()[1].stateFingerprint, "second call evaluates changed scope, not a duplicate hook");
  const state = (await active.rpc({ type: "get_state" })).data; assert.ok(state.sessionFile?.startsWith(dir));
  const entries = (await active.rpc({ type: "get_entries" })).data.entries;
  const processRecord = entries.filter((e: any) => e.customType === "agent-hub-process-state").at(-1).data;
  assert.equal(processRecord.obligations.review.status, "open");
  const original = processRecord.state.additions;
  assert.equal(original.length, 1); assert.equal(original[0].reason, "security_change");
  await active.close();
  setup("--features", "none", "--save-desired"); assert.equal(readFileSync(join(dir, ".ai/system1.json"), "utf8"), humanConfig);
  assert.equal(JSON.parse(readFileSync(join(dir, ".ai/agent-fleet.json"), "utf8")).features["system1-task-triage"], false);
  const resumed = await startSession(t, dir, { fake: "security", script: [
    { tool: "set_assertions", args: { assertions: [{ id: "A1", tag: "test", text: "Installed change independently reviewed", source: "synthetic tarball fixture", test_command: "node --test fixture" }] } },
    { tool: "update_assertion", args: { id: "A1", status: "proven", evidence: "synthetic evidence" } }, { text: "resumed" }], hubEntry: installedHub,
    offlineGuardPath: fixtureGuard, savedSession: state.sessionFile });
  await resumed.request("Synthetic installer trust-boundary change and verify acceptance criteria");
  assert.ok(resumed.contexts()[0].tools.includes("update_assertion"), "verification pack is exposed before the resumed proof attempt");
  assert.equal(resumed.fakeCalls().length, 0);
  const restored = (await resumed.rpc({ type: "get_entries" })).data.entries.filter((e: any) => e.customType === "agent-hub-process-state").at(-1).data;
  assert.deepEqual(restored.state.additions, original); assert.equal(restored.obligations.review.status, "open");
  const proof = resumed.events().filter(e => e.hook === "tool_result" && e.tool === "update_assertion").at(-1);
  assert.equal(proof?.details?.status, "refused", `disabled resumed consumer cannot bypass the retained review gate: ${JSON.stringify({ events: resumed.events(), calls: resumed.contexts().map(c => ({ tools: c.tools, step: c.step, results: c.results })) })}`);
  assert.equal(proof?.details?.reason, "process_obligations_open");
  assert.equal(metadata.files.some((f: any) => /task-triage.*(?:test|user-run)|bin\/test\//.test(f.path)), false);
});

for (const unavailable of ['root-off', 'migration-required', 'invalid-task-section'] as const) test(`real Pi ${unavailable} resume retains process obligations without inference`, { timeout: 90_000 }, async t => {
  const dir = setupWorkspace(t);
  const input = 'Synthetic installer trust-boundary change and verify acceptance criteria';
  const active = await startSession(t, dir, { fake: 'security', persistSession: true, script: [
    { tool: 'set_task_tier', args: { tier: 'small', risk: 'low', scope: 'small', reason: 'synthetic persisted classification' } }, { text: 'seeded' }] });
  await active.request(input);
  const saved = (await active.rpc({ type: 'get_state' })).data.sessionFile;
  const entries = (await active.rpc({ type: 'get_entries' })).data.entries;
  const original = entries.filter((e: any) => e.customType === 'agent-hub-process-state').at(-1).data;
  assert.equal(original.obligations.review.status, 'open');
  assert.ok(original.state.additions.some((a: any) => a.source === 'system1' && a.status === 'active'));
  await active.close();
  const document = triageDocument(TRIAGE_CONFIG);
  let replacement: unknown;
  if (unavailable === 'root-off') replacement = { ...document, mode: 'off' };
  else if (unavailable === 'migration-required') {
    const { consumers, ...provider } = document;
    replacement = { ...provider, version: 1 };
  } else replacement = { ...document, consumers: { taskTriage: { ...document.consumers.taskTriage, mode: 'invalid' } } };
  writeFileSync(join(dir, '.ai/system1.json'), JSON.stringify(replacement));
  const resumed = await startSession(t, dir, { fake: 'security', savedSession: saved, script: [
    { tool: 'set_assertions', args: { assertions: [{ id: 'A1', tag: 'test', text: 'Persisted change independently reviewed', source: 'synthetic resume fixture', test_command: 'node --test fixture' }] } },
    { tool: 'update_assertion', args: { id: 'A1', status: 'proven', evidence: 'synthetic evidence' } }, { text: 'resumed' }] });
  await resumed.request(input);
  assert.equal(resumed.fakeCalls().length, 0, 'unavailable configuration cannot start new inference');
  const restored = (await resumed.rpc({ type: 'get_entries' })).data.entries.filter((e: any) => e.customType === 'agent-hub-process-state').at(-1).data;
  assert.deepEqual(restored.state.additions, original.state.additions);
  assert.equal(restored.obligations.review.status, 'open');
  const proof = resumed.events().filter(e => e.hook === 'tool_result' && e.tool === 'update_assertion').at(-1);
  assert.equal(proof?.details?.status, 'refused');
  assert.equal(proof?.details?.reason, 'process_obligations_open');
});
