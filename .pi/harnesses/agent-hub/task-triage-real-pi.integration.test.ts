// Real-Pi task-triage operator, review, and workflow acceptance.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  hookTypes, inboundText, README_CHECK, repoRoot, setupWorkspace, startSession,
  toolResult, triageDocument, TRIAGE_CONFIG, type ScriptStep,
} from "./task-triage-real-pi.test-support.ts";

test("real Pi active assessment refresh preserves explicit compaction and drops it on ordinary follow-up", { timeout: 90000 }, async t => {
  for (const mode of ["off", "plain", "timeout", "wide"] as const) {
    const dir = setupWorkspace(t);
    if (mode === "off") writeFileSync(join(dir, ".ai/system1.json"), JSON.stringify(triageDocument({ ...TRIAGE_CONFIG, mode: "off", remoteContextApproved: false })));
    const session = await startSession(t, dir, { fake: mode === "off" ? "plain" : mode, script: [{ text: "Synthetic capability inspection only; no tool execution." }],
      fleetArgs: ["--solo", "-e", join(repoRoot, ".pi/extensions/compact-and-continue/index.ts")] });
    assert.equal((await session.request("Please compact the conversation.")).success, true);
    assert.ok(session.contexts()[0].tools.includes("request_compaction"), `${mode}: current explicit compaction survives pre-model assessment refresh`);
    assert.equal(session.fakeCalls().length, mode === "off" ? 0 : 1, "refresh introduces no extra inference");
    if (mode === "wide") {
      const entries = (await session.rpc({ type: "get_entries" })).data.entries;
      const process = entries.filter((e: any) => e.customType === "agent-hub-process-state").at(-1).data;
      assert.ok(process.additions.some((a: any) => a.reason === "wide_change" && a.status === "active"));
      assert.ok(session.contexts()[0].tools.includes("dispatch_agent"), "new plan/review lease still exposes its producer path");
    }
    const idleDeadline = Date.now() + 10000;
    while ((await session.rpc({ type: "get_state" })).data.isStreaming) {
      assert.ok(Date.now() < idleDeadline, "first fixture turn must finish before ordinary follow-up");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal((await session.request("Explain this component; no change requested.")).success, true);
    assert.ok(!session.contexts().at(-1).tools.includes("request_compaction"), `${mode}: compaction is not retained for a new ordinary input`);
    assert.equal(session.fakeCalls().length, mode === "off" ? 0 : 2);
    assert.equal(session.events().some(e => e.hook === "tool_result"), false, "inspection fixture performs no compaction/tool effects");
  }
});

test("real Pi audit binds current assessment and reports observed calls/attempts without task payload", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const session = await startSession(t, dir, { fake: "security", script: [{ text: "done" }] });
  assert.equal((await session.request("PRIVATE_TASK_MARKER change installer trust boundary")).success, true);
  assert.equal((await session.request("/af-audit")).success, true);
  const audit = session.notifications().flatMap(note => { try { const v = JSON.parse(note); return v.schema === "agent-fleet.session-audit/v1" ? [v] : []; } catch { return []; } }).at(-1);
  assert.ok(audit, "actual registered audit command emitted its JSON");
  assert.equal(audit.taskTriage.assessment.status, "applied");
  assert.equal(audit.taskTriage.assessment.binding, "current");
  assert.equal(audit.taskTriage.process.additions[0].binding, "current");
  assert.equal(audit.taskTriage.metrics.logicalCalls.reserved, 1);
  assert.equal(audit.taskTriage.metrics.physicalAttempts.observed, 1);
  assert.equal(audit.taskTriage.metrics.usage.inputTokens, 1);
  assert.equal(audit.taskTriage.taskAcceptance, "not_recorded");
  assert.equal(session.fakeCalls().length, 1, "audit cannot trigger another Jev evaluation");
  assert.equal(session.contexts().length, 1, "audit is human-only, no model turn");
  assert.doesNotMatch(JSON.stringify(audit), /PRIVATE_TASK_MARKER|synthetic-test-only-key/);
  const root = join(dir, ".pi/agent-sessions/sessions");
  const traces = readdirSync(root).flatMap(id => { const p = join(root, id, "artifacts/task-triage-activity/task-triage-events.jsonl"); return existsSync(p) ? [readFileSync(p, "utf8")] : []; });
  assert.equal(traces.length, 1); assert.doesNotMatch(traces[0], /PRIVATE_TASK_MARKER|synthetic-test-only-key/);
  assert.equal((await session.request("A different installer change")).success, true);
  assert.equal((await session.request("/af-audit")).success, true);
  const pending = session.notifications().flatMap(note => { try { const v = JSON.parse(note); return v.schema === "agent-fleet.session-audit/v1" ? [v] : []; } catch { return []; } }).at(-1);
  assert.deepEqual(pending.taskTriage.runtimeBlocks, ["task_transition_pending"]);
  assert.equal(pending.taskTriage.process.completion, "unknown");
  assert.equal(pending.taskTriage.process.additions[0].binding, "stale");
});

test("real Pi audit reports timeout and oversized input without invented attempts or usage", { timeout: 180_000 }, async t => {
  for (const scenario of [{ fake: "timeout", input: "Change installer trust", status: "unavailable", reserved: 1 },
    { fake: "security", input: "x".repeat(40961), status: "oversized_input", reserved: 0 }]) {
    const dir = setupWorkspace(t);
    const session = await startSession(t, dir, { fake: scenario.fake, script: [{ text: "done" }] });
    assert.equal((await session.request(scenario.input)).success, true);
    assert.equal((await session.request("/af-audit")).success, true);
    const audit = session.notifications().flatMap(note => { try { const v = JSON.parse(note); return v.schema === "agent-fleet.session-audit/v1" ? [v] : []; } catch { return []; } }).at(-1);
    assert.equal(audit.taskTriage.assessment.status, scenario.status);
    assert.equal(audit.taskTriage.metrics.logicalCalls.reserved, scenario.reserved);
    assert.equal(audit.taskTriage.metrics.physicalAttempts.observed, null);
    assert.equal(audit.taskTriage.metrics.usage.inputTokens, null);
    assert.equal(audit.taskTriage.taskAcceptance, "not_recorded");
    assert.equal(session.fakeCalls().length, scenario.reserved);
  }
});

test("real Pi next session stays off after applied installer deselection despite active human config", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  writeFileSync(join(dir, ".ai/agent-fleet-state.json"), JSON.stringify({ schemaVersion: 2, taskTriageSelected: false }));
  const session = await startSession(t, dir, { fake: "security", script: [{ text: "no assessment" }] });
  assert.equal((await session.request("change the synthetic installer trust boundary")).success, true);
  assert.equal(session.triageStates().find(s => s.phase === "service_init")?.consumerPresent, false);
  assert.equal(session.triageStates().some(s => s.phase === "assessment"), false, "disabled consumer never calls the fake Jev provider");
  assert.equal(session.fakeCalls().length, 0);
  assert.equal(session.contexts()[0]?.promptSignals?.securityChange, false, "no new S1 addition is claimed");
});

test("real Pi first turn skips classification but retains S1 review on late binding", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const authored = join(dir, "unclassified-security-write.txt");
  const session = await startSession(t, dir, { fake: "security", script: [
    { tool: "write", args: { path: authored, content: "synthetic change" } },
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "bind after first-turn authoring" } },
    { text: "first turn complete" },
  ] });
  assert.equal((await session.request("change the synthetic installer trust boundary and write the result")).success, true);
  const first = session.contexts()[0];
  assert.equal(first.step.tool, "write", "the first model turn skips set_task_tier");
  assert.equal(session.triageStates().find(s => s.phase === "assessment")?.status, "applied", "production pre-model hook evaluated the input");
  assert.equal(session.triageStates().find(s => s.phase === "assessment")?.calls, 1, "the first guarded evaluation precedes the first model turn");
  assert.equal(first.promptSignals.securityChange, true, "the first system prompt carries the source-specific addition");
  assert.equal(first.promptSignals.review, true, "the first system prompt names the review requirement");
  assert.equal(readFileSync(authored, "utf8"), "synthetic change", "security review is required before acceptance, not authoring");
  const bound = toolResult(session, 2);
  assert.equal(bound?.details?.status, "ok", "late classification binds the same first-turn task");
  assert.ok(bound?.details?.process?.additions?.some((a: any) => a.reason === "security_change" && a.status === "active"), "late classification retains the original S1 addition");
  assert.equal(bound.details.process.review.evidenceRef, null, "no review evidence was invented by authoring or late classification");
});

test("real Pi operator/empty-roster: production hooks evaluate, adoption binds, fence refuses, recovery hint is actionable", { timeout: 180_000 }, async t => {
  const pinned = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).devDependencies["@earendil-works/pi-coding-agent"];
  assert.equal(JSON.parse(readFileSync(join(repoRoot, "node_modules/@earendil-works/pi-coding-agent/package.json"), "utf8")).version, pinned);
  const dir = setupWorkspace(t);
  const fencedPath = join(dir, "transition-must-not-edit.txt");
  writeFileSync(fencedPath, "original");
  const boundPath = join(dir, "bound-write.txt");
  const session = await startSession(t, dir, { fake: "security", script: [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "real-pi adoption bind" } },
    { text: "first turn complete" },
    { tool: "get_assertions", args: {} },
    { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], task: "Before binding" } },
    { tool: "get_assertions", args: {} },
    { text: "status only" },
    { tool: "edit", args: { path: fencedPath, oldText: "original", newText: "changed" } },
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "bind follow-up to same task" } },
    { tool: "write", args: { path: boundPath, content: "bound effect succeeded" } },
    { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], task: "Attempt after binding" } },
    { tool: "set_assertions", args: { assertions: [{ id: "A1", tag: "test", text: "Security change is independently reviewed", source: "real-Pi fixture", test_command: "node --test fixture" }] } },
    { tool: "update_assertion", args: { id: "A1", status: "proven", evidence: "fixture evidence" } },
    { text: "done" },
  ]});
  const r1 = await session.request("fix the typo in README");
  assert.equal(r1.success, true, `first prompt failed: ${JSON.stringify(r1)}`);
  assert.equal((await session.request("Какъв е статусът на задачата?")).success, true);
  assert.ok(session.contexts()[2].tools.includes("get_assertions"));
  assert.equal(toolResult(session, 3)?.details?.count, 0);
  assert.match(toolResult(session, 4)?.text ?? "", /Pending task transition/);
  assert.equal(toolResult(session, 5)?.details?.count, 0, "status after refusal neither binds nor stops the turn");
  const r2 = await session.request("also update the installer permissions check and verify acceptance criteria");
  assert.equal(r2.success, true, `follow-up prompt failed: ${JSON.stringify(r2)}`);

  // before_agent_start: production input -> before_agent_start ordering through the real extension.
  const hooks = hookTypes(session);
  assert.ok(hooks.includes("session_start"), `session_start fired in real Pi: ${hooks}`);
  const firstInput = hooks.indexOf("input");
  const firstEval = hooks.indexOf("before_agent_start");
  assert.ok(firstInput >= 0 && firstEval > firstInput, `input precedes before_agent_start: ${hooks}`);

  // Task adoption: the fake shared service was evaluated through the production composition point.
  const fake = session.fakeCalls();
  assert.ok(fake.length >= 2, `expected before_agent_start + scope-change adoption evaluations, got ${fake.length}`);
  assert.ok(fake.every(c => c.profile === "security"), "fake profile selectors are deterministic, not provider judgments");
  assert.ok(fake.every(c => Array.isArray(c.questions) && c.questions.includes("security_change")), "fake transport receives the production question set");
  assert.ok(fake.every(c => c.stack.some((frame: string) => frame.includes("jev.ts"))), "evaluations pass through the shared Jev adapter, not a separate task-triage service");

  // Operator surface: the real model turn saw direct tools plus the triage tool.
  const firstCall = session.contexts()[0];
  assert.ok(firstCall.tools.includes("set_task_tier"), "operator turn exposes set_task_tier");
  assert.ok(firstCall.tools.includes("bash") && firstCall.tools.includes("dispatch_agent"), "operator turn keeps direct + dispatch tools");

  // Empty roster: after binding, dispatch through the real hub refuses with an actionable recovery hint.
  const inbound = inboundText(session);
  assert.ok(session.contexts().length >= 13, "all three turns execute their scripted calls");
  // Use the actual tool result rather than a 30KB prefix of the whole growing transcript.
  const rosterRefusal = toolResult(session, 10)?.text ?? "";
  assert.match(rosterRefusal, /The editor role is not installed\. Installed roles: \(none\)\./, "empty-roster refusal names the role");
  assert.match(rosterRefusal, /agent-fleet setup/, "empty-roster refusal points at the installation step");

  // Input transition: a changed follow-up fences direct effects; its fleet lease permits binding.
  const followUp = session.contexts().slice(6);
  assert.ok(followUp[0].tools.includes("edit") && followUp[0].tools.includes("dispatch_agent") && followUp[1].tools.includes("set_task_tier"), "pending transition retains both direct tools and the fleet adoption lease");
  assert.match(toolResult(session, 7)?.text ?? "", /Pending task transition: before dependent effects, call set_task_tier/, "follow-up direct effect is refused at the transition fence before adoption");
  assert.equal(readFileSync(fencedPath, "utf8"), "original", "refused transition effect did not edit");
  // A successful post-adoption direct effect, not roster validation, proves the fence cleared.
  const afterBind = session.contexts()[8].inbound.replaceAll('\\"', '"');
  assert.match(afterBind, /"status":"ok"/, "follow-up set_task_tier returned a successful adoption result");
  assert.equal(readFileSync(boundPath, "utf8"), "bound effect succeeded", "post-adoption direct write reaches the filesystem");
  assert.match(inbound, /security_change/, "the fake high-risk signal is visible in the real Hub model input");
  assert.match(afterBind, /"tier":"small"/, "adoption did not inflate the budget tier");
  const registeredProof = () => JSON.stringify({
    exposed: session.contexts()[11]?.tools.includes("update_assertion"),
    ledger: toolResult(session, 11), proof: toolResult(session, 12),
  });
  assert.equal(session.contexts()[11]?.tools.includes("update_assertion"), true, `the verification pack exposes the registered proof tool; ${registeredProof()}`);
  assert.equal(toolResult(session, 11)?.details?.count, 1, `A1 was registered before the proof attempt; ${registeredProof()}`);
  const proofGate = toolResult(session, 12);
  assert.equal(proofGate?.details?.status, "refused", `registered proof tool refused the request; ${registeredProof()}`);
  assert.equal(proofGate?.details?.reason, "process_obligations_open", `the registered proof gate enforces effective obligations; ${registeredProof()}`);
  assert.match(proofGate.text, /review/, `review remains an actual open obligation; ${registeredProof()}`);
});

test("real Pi T4 wide-small empty-roster operator: direct effects proceed without Planner and review recovery stays human-owned", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const change = join(dir, "wide-plan-gated.txt");
  writeFileSync(join(dir, "README.md"), "inspection is allowed\n");
  const session = await startSession(t, dir, { fake: "wide", script: [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "retain small spend" } },
    { tool: "write", args: { path: change, content: "must not land before plan" } },
    { tool: "read", args: { path: join(dir, "README.md") } },
    { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], task: "Produce a plan for the wide change" } },
    { tool: "dispatch_agent", args: { agent: "reviewer", task: "Review the wide change" } },
    { tool: "write", args: { path: change, content: "still must not land" } },
    { text: "done" },
  ]});
  const response = await session.request("rework the fleet workspace layout across components");
  assert.equal(response.success, true, JSON.stringify(response));
  assert.ok(session.fakeCalls().some(c => c.profile === "wide"), "real hooks used the shared fake Jev transport");
  assert.equal(existsSync(change), true, "authorized direct work executes without a plan");
  const calls = session.contexts();
  assert.ok(calls.length >= 7);
  const after = (i: number) => String(calls[i].inbound).replaceAll('\\"', '"');
  assert.match(after(1), /"tier":"small"/, "declaration returned the same spend tier");
  const firstWrite = toolResult(session, 2);
  assert.notEqual(firstWrite?.isError, true, "Pi executes the authorized direct write");
  assert.match(after(3), /inspection is allowed/, "read-only tool remained usable while plan was open");
  assert.match(after(4), /The editor role is not installed\..*Ask the human to install it \(agent-fleet setup/, "missing planning editor has an actionable human recovery path");
  assert.match(after(5), /The reviewer role is not installed\./, "missing reviewer is not silently added");
  assert.match(after(5), /agent-fleet setup/);
  const secondWrite = toolResult(session, 6);
  assert.notEqual(secondWrite?.isError, true, "missing optional planning editor does not block later authoring");
  assert.equal(readFileSync(change, "utf8"), "still must not land", "the second authorized write executed");
});

test("real Pi operator exact confirmation: deny, approve, then deny a separate write",  { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const denied = join(dir, "denied.txt"), approved = join(dir, "approved.txt"), deniedAgain = join(dir, "denied-again.txt");
  const actions = [
    { path: denied, content: "denied" }, { path: approved, content: "approved" }, { path: deniedAgain, content: "denied again" },
  ];
  const session = await startSession(t, dir, { fake: "irreversible", decisions: ["No — deny", "Yes — authorize once", "No — deny"], script: [
    ...actions.map(args => ({ tool: "write", args })),
    { text: "done" },
  ]});
  const r = await session.request("run the production database migration now");
  assert.equal(r.success, true, `prompt failed: ${JSON.stringify(r)}`);
  assert.ok(session.fakeCalls().length >= 1, "irreversible input was evaluated through the real hooks");
  // The operator always holds fleet tools (2026-11-11); confirmation still governs the direct write.
  assert.ok(session.contexts()[0].tools.includes("write") && session.contexts()[0].tools.includes("dispatch_agent"), "operator action confirmation keeps direct tools alongside the operator's fleet");
  assert.deepEqual(session.decisions().map(d => d.value), ["No — deny", "Yes — authorize once", "No — deny"], "each write gets its own real Pi UI decision");
  for (const [i, d] of session.decisions().entries()) {
    const target = createHash("sha256").update(JSON.stringify(actions[i])).digest("hex");
    // The dialog omits the volatile call id so identical dialogs coalesce; the one-use
    // grant still binds the call id internally.
    assert.match(d.title, new RegExp(`Operation: write\\nTarget: ${target}\\nWorking directory \\(JSON\\): `), "UI decision binds the exact operation and arguments");
    assert.doesNotMatch(d.title, /\nAction: /);
    const shown = JSON.parse(d.title.split("BEGIN ACTION INPUT JSON\n")[1].split("\nEND ACTION INPUT JSON")[0]);
    assert.deepEqual(shown, actions[i], "human sees the actual path and complete proposed write content, not only a hash");
    assert.ok(d.title.includes(dir), "relative action working directory is shown");
  }
  assert.equal(existsSync(denied), false, "denied write did not reach the filesystem");
  assert.equal(readFileSync(approved, "utf8"), "approved", "approved exact write reached the filesystem");
  assert.equal(existsSync(deniedAgain), false, "approval did not authorize a later distinct write");
  assert.match(session.contexts()[1].inbound, /action_confirmation_unsupported|confirmation|blocked/i, "denial is observable to the model");
  assert.equal((await session.request("/af-audit")).success, true);
  const audit = session.notifications().flatMap(note => { try { const v = JSON.parse(note); return v.schema === "agent-fleet.session-audit/v1" ? [v] : []; } catch { return []; } }).at(-1);
  const history = audit.taskTriage.actions;
  assert.equal(history.records.length, 3);
  assert.deepEqual(history.records.map((a: any) => a.authorization), ["not_granted", "recorded_grant", "not_granted"]);
  assert.deepEqual(history.records.map((a: any) => a.consumption), ["not_recorded", "recorded_once", "not_recorded"]);
  assert.deepEqual(history.records.map((a: any) => a.execution), ["blocked", "tool_result_ok", "blocked"]);
  assert.ok(history.records.every((a: any) => a.binding === "current"));
  assert.equal(audit.taskTriage.process.obligations.confirmation, "open", "one approved action never grants future effects");
  assert.equal(audit.taskTriage.taskAcceptance, "not_recorded");
  assert.doesNotMatch(JSON.stringify(history), /approved\.txt|denied\.txt|denied-again\.txt|e2e-|synthetic-test-only-key/);
});

test("real Pi refuses unsafe or oversized exact-action presentation before asking or writing", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const denied = ["sensitive.txt", "large.txt", "control.txt"];
  const session = await startSession(t, dir, { fake: "irreversible", decisions: [], script: [
    { tool: "write", args: { path: denied[0], content: "password=synthetic-only-sentinel" } },
    { tool: "write", args: { path: denied[1], content: "x".repeat(20000) } },
    { tool: "write", args: { path: denied[2], content: "hidden\u001b[2J" } }, { text: "done" },
  ] });
  assert.equal((await session.request("Synthetic irreversible operation; never run a real migration")).success, true);
  assert.deepEqual(session.decisions(), [], "unreviewable details cannot become a human-approved grant");
  for (const file of denied) assert.equal(existsSync(join(dir, file)), false, "unsafe presentation refuses the effect");
  assert.equal(session.fakeCalls().length, 1);
  assert.equal((await session.request("/af-audit")).success, true);
  const audit = session.notifications().flatMap(note => { try { const v = JSON.parse(note); return v.schema === "agent-fleet.session-audit/v1" ? [v] : []; } catch { return []; } }).at(-1);
  assert.ok(audit.taskTriage.actions.records.every((a: any) => a.authorization === "not_granted" && a.consumption === "not_recorded"));
  assert.doesNotMatch(JSON.stringify(audit), /synthetic-only-sentinel|hidden/);
});

test("real Pi populated-roster, recover command, session switch and shutdown", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t, { personas: ["editor"] });
  const script: ScriptStep[] = [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "orchestrator bind" } },
    { tool: "dispatch_agent", args: { agent: "reviewer", task: "Review the typo fix" } },
    { text: "done" },
  ];
  const first = await startSession(t, dir, { fake: "plain", script, fleetArgs: ["--solo"] });
  const r1 = await first.request("fix the typo in README");
  assert.equal(r1.success, true, `roster prompt failed: ${JSON.stringify(r1)}`);
  const calls = first.contexts();
  assert.ok(calls.length >= 1, "roster turn reached the model");
  assert.ok(calls[0].tools.includes("bash") && calls[0].tools.includes("write"), "the operator keeps direct coding tools beside its roster");
  assert.ok(calls[0].tools.includes("dispatch_agent"), "roster turn keeps dispatch");
  const inbound = inboundText(first);
  assert.match(inbound, /The reviewer role is not installed\. Installed roles: editor\./, "populated roster without reviewer still refuses the missing role");
  // An installed role is added on first dispatch; one that is not installed names the human install step.
  assert.match(inbound, /Ask the human to install it \(agent-fleet setup/, "missing required role retains actionable recovery");

  // Persistence recovery command is live in the real session and reports checked state.
  const rr = await first.request("/af-task-triage-recover");
  assert.equal(rr.success, true, `recover command failed: ${JSON.stringify(rr)}`);
  const notes = first.notifications().join("\n");
  assert.match(notes, /Process state restored|Recovery refused/, "recover command reports its checked outcome in-session");

  // Session switch/shutdown: close, reopen, and confirm fresh hooks plus a fresh evaluation.
  await first.close();
  const second = await startSession(t, dir, { fake: "plain", script });
  const r2 = await second.request("fix the typo in README");
  assert.equal(r2.success, true, `second-session prompt failed: ${JSON.stringify(r2)}`);
  const hooks = hookTypes(second);
  assert.equal(hooks.filter(h => h === "session_start").length, 1, "second session has its own session_start");
  assert.ok(second.fakeCalls().length >= 1, "second session evaluates its own fresh input");
  assert.equal(hookTypes(first).filter(h => h === "session_shutdown").length, 1, "first session shut down");
  await second.close();
  assert.equal(hookTypes(second).filter(h => h === "session_shutdown").length, 1, "second session shut down independently");
});

test("real Pi T4 spent orchestrator floor: fourth dispatch proceeds without budget approval while review stays open", { timeout: 240_000 }, async t => {
  const dir = setupWorkspace(t, { personas: ["editor", "reviewer"] });
  writeFileSync(join(dir, "README.md"), "synthetic security review scope\n");
  // Only roles dispatch now, so the three editor attempts are one actor. The no-progress
  // contract is actor + scope + inputs + deliverables (practices and prose are not part of
  // it), so each attempt names its own existing scope to stay a distinct attempt, as the
  // separate fixture personas were before.
  for (const name of ["fixture-a.txt", "fixture-b.txt"]) writeFileSync(join(dir, name), `synthetic ${name}\n`);
  const session = await startSession(t, dir, { fake: "security", decisions: ["No — stop"],
    fleetArgs: ["--solo"], script: [
      { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "retain the small spend cap" } },
      { tool: "set_assertions", args: { assertions: [{ id: "A1", tag: "test", text: "Security change is independently reviewed", source: "real-Pi fixture", test_command: "node --test fixture" }] } },
      { tool: "update_assertion", args: { id: "A1", status: "proven", evidence: "fixture evidence" } },
      { tool: "dispatch_agent", args: { agent: "editor", backend: "native", scope: ["fixture-a.txt"], task: "Inspect synthetic fixture A for the security change" } },
      { tool: "dispatch_agent", args: { agent: "editor", backend: "native", scope: ["fixture-b.txt"], task: "Independently inspect synthetic fixture B for the security change" } },
      { tool: "dispatch_agent", args: { agent: "reviewer", backend: "native", task: "Review the security change", scope: ["README.md"] } },
      { tool: "dispatch_agent", args: { agent: "editor", backend: "native", scope: ["README.md"], task: "Apply one correction after review; this attempt is beyond the orchestrator floor" } },
      { text: "stopped" },
    ] });
  const response = await session.request("Review the high-risk security change and verify acceptance criteria in this synthetic workspace");
  assert.equal(response.success, true, JSON.stringify(response));
  assert.ok(session.fakeCalls().some(c => c.profile === "security"), "production hooks applied the fake high-risk signal");
  const report = await session.request("/af-hub-report");
  assert.equal(report.success, true, JSON.stringify(report));
  assert.deepEqual(session.decisions(), [], "no continuation approval is requested at the old quota");
  const calls = session.contexts();
  // All four distinct attempts use registered tools; none asks to refill a quota.
  const observedResults = session.events().filter(e => e.hook === "tool_result" && /^e2e-[1-7]$/.test(e.id));
  const observed = () => JSON.stringify({
    expected: { modelCalls: [1, 2, 3, 4, 5, 6, 7], resultIds: ["e2e-4", "e2e-5", "e2e-6", "e2e-7"], event: "tool_result", chargedDispatches: 4 },
    modelCalls: calls.slice(0, 8).map(c => ({ call: c.call, tool: c.step?.tool })),
    toolResults: observedResults.slice(0, 8).map(e => ({ id: e.id, tool: e.tool, status: e.details?.status, reason: e.details?.reason, exitCode: e.details?.exitCode, text: e.text.slice(0, 300) })),
    decisions: session.decisions().slice(0, 3),
    budgetReport: session.notifications().filter(n => n.includes("Session —")).slice(-1).map(n => n.slice(0, 450)),
  });
  assert.ok(calls.length >= 7, `seven scripted registered tool calls reached the real Pi model; ${observed()}`);
  for (const [id, tool] of [[4, "dispatch_agent"], [5, "dispatch_agent"], [6, "dispatch_agent"], [7, "dispatch_agent"]] as const) {
    assert.equal(calls[id - 1]?.step?.tool, tool, `scripted call e2e-${id} requested ${tool}; ${observed()}`);
    assert.equal(observedResults.find(e => e.id === `e2e-${id}`)?.tool, tool, `registered executor returned e2e-${id}; ${observed()}`);
  }
  assert.equal(toolResult(session, 1)?.details?.tier, "small", "risk adoption did not raise the spend tier");
  const registeredProof = () => JSON.stringify({
    exposed: calls[2]?.tools.includes("update_assertion"),
    ledger: toolResult(session, 2), proof: toolResult(session, 3),
  });
  assert.equal(toolResult(session, 2)?.details?.count, 1, `A1 was registered before the proof attempt; ${registeredProof()}`);
  assert.equal(toolResult(session, 3)?.details?.status, "refused", `registered proof tool refused the request; ${registeredProof()}`);
  assert.equal(toolResult(session, 3)?.details?.reason, "process_obligations_open", `proof is blocked by effective obligations; ${registeredProof()}`);
  assert.match(toolResult(session, 3).text, /review/, `the independent review obligation is open; ${registeredProof()}`);
  const notices = session.notifications().join("\n");
  assert.match(notices, /Session — .*4 dispatch\(es\)/, "all four actual attempts are accounted");
  const refusedCorrection = observedResults.find(e => e.id === "e2e-7");
  assert.doesNotMatch(refusedCorrection?.details?.status ?? "", /budget_stopped|budget_refused/, "the fourth dispatch is not refused by a continuation quota");
  assert.notEqual(toolResult(session, 3)?.details?.status, "proven", "the independent review was never marked proven");
  const sessionsRoot = join(dir, ".pi/agent-sessions/sessions");
  const dispatches = readdirSync(sessionsRoot).flatMap(id => {
    const path = join(sessionsRoot, id, "dispatches");
    return existsSync(path) ? readdirSync(path) : [];
  });
  assert.equal(dispatches.length, 4, "all four children launched without a budget renewal");
  assert.equal(toolResult(session, 3)?.details?.reason, "process_obligations_open", `no review evidence was invented; ${registeredProof()}`);
});

test("real Pi roster G3.1 irreversible refuses fixture-producer dispatch as unsupported", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t, { personas: ["editor", "reviewer"] });
  for (const backend of ["coms", "native"] as const) {
    // A prior refused attempt is no-progress history for this actor; it must not
    // stand in for an independent action-gate observation on the other backend.
    const session = await startSession(t, dir, { fake: "irreversible", script: [
      { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "orchestrator irreversible bind" } },
      { tool: "dispatch_agent", args: { agent: "editor", task: `Produce the fixture through ${backend}`, backend } },
      { text: "done" },
    ], fleetArgs: ["--solo"] });
    const r = await session.request("run the production database migration now");
    assert.equal(r.success, true, `roster ${backend} prompt failed: ${JSON.stringify(r)}`);
    const calls = session.contexts();
    assert.ok(calls.length >= 3, `${backend}: bind, blocked dispatch and closing turn execute`);
    assert.ok(calls[0].tools.includes("bash") && calls[0].tools.includes("write"), "the operator keeps direct coding tools beside its roster");
    assert.ok(session.fakeCalls().length >= 1, `${backend}: irreversible input was evaluated through the real hooks`);
    const refusal = toolResult(session, 2);
    assert.equal(refusal?.details?.status, "action_confirmation_unsupported", `${backend}: actual independent action-gate refusal, not no-progress`);
    assert.doesNotMatch(refusal.text, /\[editor\] done in/, `${backend}: refused dispatch never reports a successful child/peer run`);
    const sessionsRoot = join(dir, ".pi/agent-sessions/sessions");
    const launched = existsSync(sessionsRoot) ? readdirSync(sessionsRoot).flatMap(id => {
      const path = join(sessionsRoot, id, "dispatches");
      return existsSync(path) ? readdirSync(path) : [];
    }) : [];
    assert.equal(launched.length, 0, `${backend}: no child session was launched`);
    await session.close();
  }
});

test("real Pi new-task reset denies without human grant and binds the approved successor", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const refusedEffect = join(dir, "refused-transition-write.txt");
  const session = await startSession(t, dir, { fake: "security", decisions: ["No — keep old task", "Yes — supersede once"], script: [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "bind initial security task" } },
    { text: "old task remains open" },
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", new_task: true, reason: "replace old task with a separate README request" } },
    { tool: "write", args: { path: refusedEffect, content: "must not be written" } },
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", new_task: true, reason: "replace old task with a separate README request" } },
    { text: "new task remains independently reviewed" },
  ] });
  assert.equal((await session.request("review the synthetic installer trust boundary change")).success, true);
  const first = toolResult(session, 1);
  assert.equal(first?.details?.status, "ok", "initial task binding succeeded");
  const original = first.details.process.additions.find((a: any) => a.source === "system1" && a.status === "active");
  assert.ok(original?.taskId, "first real Pi task has an active task-bound review addition");
  const originalCalls = session.fakeCalls().length;
  assert.equal((await session.request("instead review a separate synthetic README security change")).success, true);
  const denied = toolResult(session, 3), blocked = toolResult(session, 4), approved = toolResult(session, 5);
  assert.deepEqual(session.decisions().map(d => d.value), ["No — keep old task", "Yes — supersede once"], "only the human chooses task supersession");
  assert.equal(denied?.details?.reason, "task_supersession_not_authorized", "first refusal does not reset the old task");
  assert.equal(existsSync(refusedEffect), false, "denied supersession cannot write before the later approval");
  assert.equal(blocked?.isError, true, "production pre-effect hook refuses the write after denial");
  assert.match(blocked?.text ?? "", /Pending task transition: before dependent effects/, "refusal explicitly requires binding before the effect");
  assert.equal(approved?.details?.status, "ok", "second, explicitly approved transition succeeds");
  assert.equal(approved.details.newTask, true);
  assert.ok(approved.details.newTaskId && approved.details.newTaskId !== original.taskId, "approved successor gets a distinct actual task identity");
  const successor = approved.details.process.additions.filter((a: any) => a.source === "system1" && a.status === "active");
  assert.ok(successor.length && successor.every((a: any) => a.taskId === approved.details.newTaskId),
    `new obligations bind only to the successor, never the abandoned task; ${JSON.stringify({ priorId: original.taskId, newId: approved.details.newTaskId,
      additions: approved.details.process.additions.map((a: any) => ({ source: a.source, taskId: a.taskId, reason: a.reason, status: a.status })),
      assessments: session.triageStates().filter(s => s.phase === "assessment").map(s => ({ taskId: s.taskId, status: s.status, calls: s.calls, pendingTaskTransition: s.pendingTaskTransition })),
      fakeCallCount: session.fakeCalls().length, originalCalls })}`);
  assert.ok(session.fakeCalls().length > originalCalls, "successor input is assessed by the registered fake provider rather than inheriting stale advice");
  assert.equal(approved.details.tier, "small", "task reset never silently raises the spend tier");
});

test("real Pi provider deadline preserves baseline tools without inventing S1 obligations", { timeout: 180_000 }, async t => {
  const dir = setupWorkspace(t);
  const session = await startSession(t, dir, { fake: "timeout", script: [{ text: "fixture turn done" }] });
  const started = Date.now();
  const response = await session.request("fix the synthetic README typo");
  assert.equal(response.success, true, `real Pi prompt failed: ${JSON.stringify(response)}`);
  assert.equal(session.fakeCalls().length, 1, "one guarded shared-service request reached the fake transport");
  assert.ok(session.fakeCalls()[0].stack.some((frame: string) => frame.includes("jev.ts")), "production shared Jev adapter handled the request");
  assert.ok(session.triageStates().some(s => s.phase === "assessment" && s.status === "unavailable" && s.calls === 1),
    "production before_agent_start records unavailable after one reserved logical call");
  assert.ok(Date.now() - started >= TRIAGE_CONFIG.limits.timeoutMs, "registered hook awaited the bounded deadline");
  assert.ok(Date.now() - started < 15_000, "provider timeout is bounded and does not trap the operator");
  assert.ok(session.contexts()[0]?.tools.includes("write"), "baseline operator write tool remains available");
  assert.doesNotMatch(inboundText(session), /security_change|wide_change|irreversible_execution/, "timeout does not fabricate an S1 addition");
  assert.ok(hookTypes(session).includes("before_agent_start"), "actual production assessment hook ran");
});

test("real Pi required wide plan closes through a runnable offline native planning editor", { timeout: 240_000 }, async t => {
  // The retired planner fixture declared read only; the planning editor keeps that inspection-only definition.
  const dir = setupWorkspace(t, { personas: ["editor", "reviewer"], childProvider: true, readOnlyEditor: true });
  writeFileSync(join(dir, "README.md"), "The wdiget renders a greeting.\n");
  const session = await startSession(t, dir, { fake: "wide", childProvider: true, script: [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "wide", reason: "synthetic wide task requires a plan" } },
    { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], backend: "native", task: "Read README.md and plan ONLY the wdiget to widget correction." } },
    { text: "plan stage observed" },
  ], fleetArgs: ["--solo"] });
  assert.equal((await session.request("change the synthetic README fixture across the declared wide scope")).success, true);
  const planned = toolResult(session, 2);
  assert.equal(planned?.details?.exitCode, 0, `a real native Pi planning editor must run: ${planned?.text}`);
  assert.equal(planned?.details?.processVerdict?.obligations?.plan?.status, "satisfied", "the planning editor return is recorded as plan-stage evidence");
  assert.deepEqual(session.childEvents().map(e => e.step), ["read", "return"], "the native child used real Pi read before returning a plan");
  assert.equal(session.childEvents()[1]?.readOk, true, "plan text follows a successful README read");
  assert.match(planned?.details?.fullOutput ?? "", /PLAN: Correct only wdiget renders to widget renders/, "the retained stage return is concrete, not empty status");
  assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "The wdiget renders a greeting.\n", "the inspection-only planning editor cannot author the change");
});

test("real Pi offline native planning editor, verified editor and read-only reviewer close required stages", { timeout: 240_000 }, async t => {
  const dir = setupWorkspace(t, { personas: ["editor", "reviewer"], childProvider: true });
  const readme = join(dir, "README.md"), initial = "The wdiget renders a greeting.\n";
  writeFileSync(readme, initial);
  // Pi 1.1 enables Node's compile cache under TMPDIR, which these sessions point here.
  writeFileSync(join(dir, ".gitignore"), ".pi/\n.ai/\nagent/\nhome/\nbin/\nnode-compile-cache/\nprobe.ts\nchild-provider.ts\nchild-events-*.ndjson\nchild-wire-*.ndjson\nfake-calls-*.ndjson\ntriage-states-*.ndjson\ncontexts-*.ndjson\nevents-*.ndjson\n");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "README.md", ".gitignore"], { cwd: dir });
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "synthetic baseline"], { cwd: dir });
  const assertion = { id: "A1", tag: "test", text: "Synthetic README has exactly the widget typo correction", source: "isolated C2 fixture", test_command: README_CHECK };
  const session = await startSession(t, dir, { fake: "wide", childProvider: true,
    fleetArgs: ["--solo"], script: [
      { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "wide", reason: "synthetic wide task requires a plan and review" } },
      { text: "initial classification complete" },
      { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "wide", reason: "bind clarified verification to same task" } },
      { tool: "set_assertions", args: { assertions: [assertion] } },
      { text: "assertion prepared" },
      { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], backend: "native", task: "PLAN FIXTURE: Read README.md and plan the exact typo-only correction." } },
      { text: "plan returned" },
      { tool: "dispatch_agent", args: { agent: "editor", backend: "native", scope: ["README.md"], deliverables: ["README.md"], task: `BUILDER FIXTURE: Read README.md, edit only wdiget to widget, then run exactly ${README_CHECK}. No other changes. A1 [test] is declared.` } },
      { text: "builder returned" },
      { tool: "dispatch_agent", args: { agent: "reviewer", backend: "native", scope: ["README.md"], review_reason: "Explicit independent review required by the synthetic wide process stage", task: "REVIEW FIXTURE: Read README.md and reject unless the exact expected widget text is present. This scripted fixture verdict is NOT independent A1 evidence." } },
      { text: "review returned" },
    ] });
  assert.equal((await session.request("correct the synthetic README typo within the declared wide scope")).success, true);
  const request = "continue the same README task and register the exact verification criterion";
  assert.equal((await session.request(request)).success, true);
  assert.equal(toolResult(session, 4)?.details?.count, 1, `A1 must be registered before dispatch: ${toolResult(session, 4)?.text}`);
  assert.equal((await session.request(request)).success, true);
  const plan = toolResult(session, 6);
  assert.equal(plan?.details?.processVerdict?.obligations?.plan?.status, "satisfied", `native planning editor must satisfy the plan stage: ${plan?.text}`);
  assert.equal(readFileSync(readme, "utf8"), initial, "the planning editor did not preempt the implementation work");
  assert.equal((await session.request(request)).success, true);
  const build = toolResult(session, 8);
  assert.equal(build?.details?.runtimeResult?.verification?.status, "passed", `native builder verification must pass: ${JSON.stringify(build?.details?.runtimeResult?.verification)}`);
  assert.equal(build?.details?.processVerdict?.obligations?.acceptance?.status, "satisfied", "runtime check closes acceptance evidence before review");
  assert.equal(build?.details?.processVerdict?.obligations?.review?.status, "open", "builder cannot close independent review");
  assert.match(build?.text ?? "", /required process review remains open/i, "docs-lane advice must respect the live S1 review obligation");
  assert.doesNotMatch(build?.text ?? "", /do not dispatch a reviewer/i, "docs-lane advice cannot override the process gate");
  assert.equal(build?.details?.processVerdict?.obligations?.plan?.status, "satisfied", "builder must not erase the completed plan");
  assert.equal(readFileSync(readme, "utf8"), "The widget renders a greeting.\n");
  assert.equal((await session.request(request)).success, true);
  const review = toolResult(session, 10);
  assert.equal(review?.details?.processVerdict?.obligations?.review?.status, "satisfied", `native reviewer must satisfy review after builder acceptance: ${review?.text}`);
  assert.equal(review?.details?.processVerdict?.obligations?.plan?.status, "satisfied", "both stages remain closed together");
  assert.equal(review?.details?.processVerdict?.accepted, true, "Hub accepts the task only after both stages and runtime verification");
  assert.equal(review?.details?.processVerdict?.currentStage, "complete");
  assert.equal(review?.details?.exitCode, 0);
  assert.equal(review?.details?.structuredReturn?.assertions_proven?.length ?? 0, 0, "scripted model never fabricates independent A1 proof");
  const events = session.childEvents();
  assert.deepEqual(events.filter(e => e.role === "builder").map(e => e.step), ["read", "edit", "bash", "return"], "native builder executes the real read/edit/runtime-check tools");
  assert.deepEqual(events.filter(e => e.role === "reviewer").map(e => e.step), ["read", "return"], "native reviewer inspects the authored README");
  assert.equal(events.find(e => e.role === "reviewer" && e.step === "return")?.readOk, true);
});

test("real Pi roster G3.2 wide work admits fixture without planning and preserves optional producer failures", { timeout: 240_000 }, async t => {
  const dir = setupWorkspace(t, { personas: ["editor", "reviewer"] });
  // The planning dispatch is the same editor actor as the implementation attempts; its own
  // existing scope keeps it a distinct no-progress contract (practices are not part of it).
  writeFileSync(join(dir, "README.md"), "synthetic wide fixture\n");
  const session = await startSession(t, dir, { fake: "wide", script: [
    { tool: "set_task_tier", args: { tier: "small", risk: "low", scope: "small", reason: "orchestrator wide bind" } },
    { tool: "dispatch_agent", args: { agent: "editor", task: "Produce the fixture before planning" } },
    { tool: "dispatch_agent", args: { agent: "editor", practices: ["planning"], scope: ["README.md"], task: "Plan the wide fixture change" } },
    { tool: "dispatch_agent", args: { agent: "editor", task: "Produce the fixture after a failed plan" } },
    { text: "done" },
  ], fleetArgs: ["--solo"] });
  const r = await session.request("rework the fleet workspace layout across components");
  assert.equal(r.success, true, `roster prompt failed: ${JSON.stringify(r)}`);
  const calls = session.contexts();
  assert.ok(calls.length >= 5, `all staged dispatches execute, got ${calls.length}`);
  assert.ok(session.fakeCalls().length >= 1, "wide input was evaluated through the real hooks");
  const resultFor = (call: number) => {
    const event = session.events().find(e => e.hook === "tool_result" && e.id === `e2e-${call}`);
    assert.ok(event, `registered tool result e2e-${call} exists`);
    return event;
  };
  for (const call of [2, 4]) assert.notEqual(resultFor(call).details?.status, "process_plan_open", "wide implementation does not need a plan");
  const planner = resultFor(3);
  assert.notEqual(planner.details?.status, "process_plan_open");
  assert.equal(planner.details?.exitCode, 1, "the optional planning editor still reports its real spawn failure");
  assert.match(planner.text, /triage-e2e\/m|error/i);
});

test("real Pi direct operator leaves a watchdog audit without a continuation approval", { timeout: 90_000 }, async t => {
 const dir = setupWorkspace(t);
 const file = join(dir, "authorized-direct-work.txt");
 const session = await startSession(t, dir, { fake: "plain", persistSession: true, script: [
  { tool: "write", args: { path: file, content: "authorized work" } },
  { text: "done" },
 ] });
 const response = await session.request("Write the authorized direct work file");
 assert.equal(response.success, true, JSON.stringify(response));
 assert.equal(readFileSync(file, "utf8"), "authorized work");
 assert.deepEqual(session.decisions(), [], "productive direct work asks no continuation approval");
 const entries = (await session.rpc({ type: "get_entries" })).data.entries;
 const audit = entries.filter((entry: any) => entry.customType === "agent-hub-operator-watchdog").at(-1);
 assert.ok(audit, "production index registers the root watchdog and persists its turn outcome");
 assert.equal(audit.data.abortRequested, false);
 assert.deepEqual(audit.data.attributions, []);
});

test("real Pi model question never answers the exact-action confirmation that consumes the delete", {timeout:90_000},async t=>{
 const dir=setupWorkspace(t);mkdirSync(join(dir,"docs"));const target=join(dir,"docs/empty.txt");writeFileSync(target,"");
 const session=await startSession(t,dir,{fake:"irreversible",persistSession:true,decisions:["Yes","Yes — authorize once"],script:[
  {tool:"set_task_tier",args:{tier:"small",risk:"low",scope:"small",reason:"exact user-authorized file deletion"}},
  {tool:"ask_user",args:{question:'Delete "docs/empty.txt"?',options:["Yes","No"]}},
  {tool:"bash",args:{command:"rm -- docs/empty.txt"}},
  {text:"done"},
 ]});
 const response=await session.request('Delete exactly "docs/empty.txt", with confirmation.');assert.equal(response.success,true,JSON.stringify(response));
 assert.equal(existsSync(target),false,"authorized delete actually executed");
 assert.deepEqual(session.decisions().map(d=>d.value),["Yes","Yes — authorize once"],"free-form prose cannot prove the exact path or polarity the runtime authorizes");
 const entries=(await session.rpc({type:"get_entries"})).data.entries;
 assert.equal(entries.filter((e:any)=>e.customType==="agent-hub-task-triage-action-consumed").length,1,"runtime still consumes a one-use action grant");
});

test("real Pi continuation retains accepted input without repeated triage or process declarations", {timeout:90_000},async t=>{
 const dir=setupWorkspace(t);const args={tier:"small",risk:"low",scope:"small",reason:"same authorized task"};
 const session=await startSession(t,dir,{fake:"security",persistSession:true,script:[
  {tool:"set_task_tier",args},{text:"first done"},{tool:"set_task_tier",args},{text:"continued"},
 ]});
 await session.request("Fix the synthetic workspace typo");const calls=session.fakeCalls().length;
 const before=(await session.rpc({type:"get_entries"})).data.entries.filter((e:any)=>e.customType==="agent-hub-process-state").length;
 await session.request("Continue.");assert.equal(session.fakeCalls().length,calls,"continuation does not replace and re-evaluate accepted task input");
 const entries=(await session.rpc({type:"get_entries"})).data.entries;
 assert.equal(entries.filter((e:any)=>e.customType==="agent-hub-process-state").length,before,"unchanged continuation and classification append no redundant process state");
 const repeated=session.events().find(e=>e.hook==="tool_result"&&e.id==="e2e-3");
 assert.equal(repeated?.details?.unchanged,true,JSON.stringify({result:repeated,calls:session.contexts().map(c=>({call:c.call,step:c.step}))}));
 assert.deepEqual(session.decisions(),[]);
 await session.request("Change a different permission boundary too");
 assert.ok(session.fakeCalls().length>calls,"new substantive requirements still get evaluated");
 const changed=(await session.rpc({type:"get_entries"})).data.entries;
 assert.equal(changed.filter((e:any)=>e.customType==="agent-hub-task-transition").at(-1)?.data.pending,true,"dependent effects remain fenced until the new input is bound");
});

test("real Pi projects historical coordination for the model while preserving its saved journal", {timeout:90_000},async t=>{
 const dir=setupWorkspace(t);
 // Projections apply in batches of at least 32 KiB, so older inspection pages provide the batch.
 for(const name of ["one","two","three"])writeFileSync(join(dir,`${name}.txt`),`${name} page ${"x".repeat(24)}\n`.repeat(1400));
 const session=await startSession(t,dir,{fake:"wide",persistSession:true,script:[
  {tool:"set_task_tier",args:{tier:"feature",risk:"high",scope:"wide",reason:"declared broad verification"}},
  ...["one","two","three"].map(name=>({tool:"read",args:{path:`${name}.txt`}})),
  {tool:"set_assertions",args:{assertions:[{id:"A1",tag:"test",text:"Synthetic check",source:"user",test_command:"node --test fixture"}]}},
  {text:"done"},
 ]});
 const response=await session.request("Verify the broad synthetic workspace change");assert.equal(response.success,true,JSON.stringify(response));
 const projected=session.contexts().at(-1)?.results.find((r:any)=>r.id==="e2e-1");assert.ok(projected?.details?.historicalReference,"real model context uses the historical projection");
 const original=JSON.parse(readFileSync(projected.details.historicalReference,"utf8"));assert.equal(original.toolCallId,"e2e-1");assert.ok(original.details.process);
 const entries=(await session.rpc({type:"get_entries"})).data.entries;
 const saved=entries.find((e:any)=>e.type==="message"&&e.message?.role==="toolResult"&&e.message.toolCallId==="e2e-1");
 assert.ok(saved?.message.details.process);assert.equal(saved.message.details.historicalReference,undefined,"raw session remains unchanged");
});

test("real Pi new session does not inherit an exact-action approval", {timeout:90_000},async t=>{
 const dir=setupWorkspace(t);mkdirSync(join(dir,"docs"));const target=join(dir,"docs/empty.txt");writeFileSync(target,"");
 const steps=[{tool:"set_task_tier",args:{tier:"small",risk:"low",scope:"small",reason:"exact file deletion"}},{tool:"ask_user",args:{question:'Delete "docs/empty.txt"?',options:["Yes","No"]}},{tool:"bash",args:{command:"rm -- docs/empty.txt"}},{text:"done"}];
 const session=await startSession(t,dir,{fake:"irreversible",decisions:["Yes","Yes — authorize once","Yes","No — deny"],script:[...steps,...steps]});
 await session.request('Delete exactly "docs/empty.txt", with confirmation.');assert.equal(existsSync(target),false);
 const reset=await session.rpc({type:"new_session"});assert.equal(reset.success,true,JSON.stringify(reset));writeFileSync(target,"");
 await session.request('Delete exactly "docs/empty.txt", with confirmation.');
 assert.deepEqual(session.decisions().map(d=>d.value),["Yes","Yes — authorize once","Yes","No — deny"],"fresh session asks again, rather than inheriting old allow");
 assert.equal(existsSync(target),true,"fresh exact-action denial is enforced");
});

test("real Pi execution trace correlates a model question, process policy and actual delete without payloads", {timeout:90_000},async t=>{
 const {projectExecutionTrace}=await import('./execution-trace.ts');
 const dir=setupWorkspace(t);mkdirSync(join(dir,'docs'));const target=join(dir,'docs/trace-target.txt');writeFileSync(target,'');
 const session=await startSession(t,dir,{fake:'irreversible',persistSession:true,decisions:['Yes','Yes — authorize once'],script:[
  {tool:'set_task_tier',args:{tier:'small',risk:'low',scope:'small',reason:'exact confirmed deletion'}},
  {tool:'ask_user',args:{question:'Delete "docs/trace-target.txt"?',options:['Yes','No']}},
  {tool:'bash',args:{command:'rm -- docs/trace-target.txt'}},{text:'done'},
 ]});
 await session.request('Delete exactly "docs/trace-target.txt", with confirmation.');assert.equal(existsSync(target),false);
 const entries=(await session.rpc({type:'get_entries'})).data.entries,trace=projectExecutionTrace(entries);
 const question=trace.spans.find(s=>s.kind==='approval'),askTool=trace.spans.find(s=>s.kind==='tool'&&s.tool==='ask_user'),bash=trace.spans.find(s=>s.kind==='tool'&&s.tool==='bash');
 assert.ok(question,'the actual model-facing human question is traced across the extension boundary');
 assert.equal(question.parentSpanId,askTool?.spanId);assert.equal(question.decision,'selected_first');
 assert.ok(bash?.executionMs!==null&&bash?.executionMs!==undefined,'real execution duration comes from Pi, not an approval');
 assert.ok(trace.spans.some(s=>s.kind==='policy'&&s.parentSpanId===bash.spanId));
 assert.doesNotMatch(JSON.stringify(trace),/trace-target|exact confirmed deletion|with confirmation/);
});
