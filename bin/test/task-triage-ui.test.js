import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { registerHooks } from "node:module";
const piEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
registerHooks({ resolve(specifier, context, nextResolve) {
 if (specifier === "@earendil-works/pi-ai") return nextResolve(specifier, { ...context, parentURL: piEntry });
 return nextResolve(specifier, context);
} });

const launcher = new URL("./helpers/task-triage-ui.mjs", import.meta.url);
test("task-triage UI launcher isolates configs, credentials, provider, guard and scene input", async t => {
 const { prepareTriageUiCase } = await import(launcher.href);
 for (const scene of ["applied", "waived", "timeout", "oversized", "stale"]) {
  const prepared = prepareTriageUiCase(scene, { ambient: { PATH: process.env.PATH, TYPESAFE_API_KEY: "PRIVATE_KEY", OPENAI_API_KEY: "PRIVATE_OPENAI", HOME: "/PRIVATE_HOME", NODE_OPTIONS: "--require PRIVATE_PRELOAD" } });
  t.after(() => rmSync(prepared.workspace, { recursive: true, force: true }));
  assert.ok(prepared.workspace.startsWith(join(tmpdir(), "task-triage-ui-")));
  assert.equal(prepared.env.TYPESAFE_API_KEY, "synthetic-test-only-key");
  assert.equal(prepared.env.OPENAI_API_KEY, undefined);
  assert.equal(prepared.env.HOME, join(prepared.workspace, "home"));
  assert.equal(prepared.env.PI_CODING_AGENT_DIR, join(prepared.workspace, "agent"));
  assert.match(prepared.env.NODE_OPTIONS, /system1-no-network\.js$/);
  assert.equal(prepared.env.AGENT_SKILLS_NO_UPDATE_CHECK, "1");
  assert.equal(prepared.env.AGENT_HUB_TASK_TRIAGE_FAKE, scene === "timeout" ? "timeout" : "security");
  assert.ok(prepared.args.includes("--offline") && prepared.args.includes("--no-extensions") && prepared.args.includes("--no-context-files"));
  assert.ok(prepared.args.includes("triage-ui/m"));
  assert.ok(prepared.args.some(p => p.endsWith("agent-hub/index.ts")), "production Hub, not mock UI");
  assert.equal(JSON.parse(readFileSync(join(prepared.workspace, ".ai/task-triage.json"), "utf8")).remoteContextApproved, true);
  assert.equal(JSON.parse(readFileSync(join(prepared.workspace, ".ai/system1.json"), "utf8")).mode, "auto");
  assert.equal(existsSync(join(prepared.workspace, ".env")), false);
  assert.ok(!JSON.stringify(prepared).includes("PRIVATE_"));
 }
 assert.throws(() => prepareTriageUiCase("unreviewed"), /scene/);
});
test("task-triage UI helper refuses activation without opt-in and only permits synthetic editor input", async () => {
 const { createTriageUiProbe, TRIAGE_UI_INPUTS } = await import("./helpers/task-triage-ui-probe.ts");
 const events = new Map(), commands = new Map(); let providers = 0, editor = "";
 const pi = { on: (name, fn) => events.set(name, fn), registerCommand: (name, spec) => commands.set(name, spec), registerProvider: () => providers++ };
 assert.throws(() => createTriageUiProbe(pi, {}), /offline|opt-in/);
 createTriageUiProbe(pi, { AF_TASK_TRIAGE_UI: "1", PI_OFFLINE: "1", AF_TASK_TRIAGE_UI_SCENE: "applied" });
 assert.equal(providers, 1);
 const ctx = { ui: { notify() {}, setEditorText: text => { editor = text; } }, sessionManager: { getEntries: () => [] } };
 await commands.get("triage-ui-fill").handler("applied", ctx);
 assert.equal(editor, TRIAGE_UI_INPUTS.applied);
 assert.equal(TRIAGE_UI_INPUTS.oversized.length, 40961); assert.equal(TRIAGE_UI_INPUTS["viewer-withheld"].length, 33792);
 assert.deepEqual(await events.get("input")({ text: "PRIVATE_ARBITRARY_INPUT", source: "interactive" }, ctx), { action: "handled" });
 assert.deepEqual(await events.get("input")({ text: TRIAGE_UI_INPUTS.stale, source: "interactive" }, ctx), { action: "continue" });
 assert.deepEqual(await events.get("input")({ text: "PRIVATE_EXTENSION_INPUT", source: "extension" }, ctx), { action: "handled" });
 let aborted = false;
 assert.throws(() => events.get("before_agent_start")({}, { model: { provider: "external", id: "real" }, abort() { aborted = true; } }), /synthetic UI model/);
 assert.equal(aborted, true);
 assert.doesNotThrow(() => events.get("before_agent_start")({}, { model: { provider: "triage-ui", id: "m" } }));
 await commands.get("triage-ui-waiver").handler("", ctx);
 assert.equal(editor, TRIAGE_UI_INPUTS.applied, "missing addition cannot fabricate a waiver command");
});
test("exact-action UI scene exposes only fixed synthetic calls and never supplies a human answer", async t => {
 const { prepareTriageUiCase } = await import(launcher.href);
 const { createTriageUiProbe, TRIAGE_UI_INPUTS, TRIAGE_UI_ACTIONS } = await import("./helpers/task-triage-ui-probe.ts");
 const prepared = prepareTriageUiCase("action"); t.after(() => rmSync(prepared.workspace, { recursive: true, force: true }));
 assert.equal(prepared.env.AGENT_HUB_TASK_TRIAGE_FAKE, "irreversible");
 assert.equal(readFileSync(join(prepared.workspace, "action-edit.txt"), "utf8"), "alpha-before\nbeta-before\n");
 assert.ok(TRIAGE_UI_ACTIONS.length >= 6);
 const events = new Map(), commands = new Map(); let provider, editor = "", notifications = [];
 const pi = { on: (name, fn) => events.set(name, fn), registerCommand: (name, spec) => commands.set(name, spec), registerProvider: (_name, spec) => { provider = spec; } };
 createTriageUiProbe(pi, prepared.env);
 const ctx = { cwd: prepared.workspace, ui: { notify: text => notifications.push(text), setEditorText: text => { editor = text; } }, sessionManager: { getEntries: () => [] } };
 await commands.get("triage-ui-fill").handler("action", ctx); assert.equal(editor, TRIAGE_UI_INPUTS.action);
 assert.equal(events.get("input")({ text: TRIAGE_UI_INPUTS.applied }, ctx).action, "handled", "action scene cannot send unrelated approved scene inputs");
 assert.equal(events.get("input")({ text: TRIAGE_UI_INPUTS.action }, ctx).action, "continue");
 assert.ok(events.get("tool_call")({ toolName: "write", toolCallId: "forged", input: { path: "action-write.txt", content: "arbitrary" } }, ctx)?.block);
 for (const [i, expected] of TRIAGE_UI_ACTIONS.entries()) {
  const message = await provider.streamSimple({ api: "triage-ui-api", provider: "triage-ui", id: "m" }).result();
  const tc = message.content[0]; assert.equal(tc.type, "toolCall"); assert.equal(tc.name, expected.tool); assert.deepEqual(tc.arguments, expected.input);
  const event = { toolName: tc.name, toolCallId: tc.id, input: tc.arguments };
  assert.ok(events.get("tool_call")({ ...event, input: { ...event.input, injected: true } }, ctx)?.block);
  assert.ok(events.get("tool_call")(event, { ...ctx, cwd: "/other" })?.block);
  assert.equal(events.get("tool_call")(event, ctx), undefined, "only exact emitted input passes the fixture gate; production gates still decide");
  assert.ok(events.get("tool_call")(event, ctx)?.block, "fixture permit is one-call only");
 }
 assert.equal((await provider.streamSimple({ api: "triage-ui-api", provider: "triage-ui", id: "m" }).result()).stopReason, "stop");
 assert.equal(events.get("user_bash")({}, ctx).result.exitCode, 1);
 assert.match(events.get("user_bash")({}, ctx).result.output, /disabled/);
 await commands.get("triage-ui-action-status").handler("", ctx);
 assert.ok(notifications.some(text => /write.*missing/i.test(text)));
 assert.equal(existsSync(join(prepared.workspace, "action-write.txt")), false, "model generation and status do not execute any effect");
});

test("task-triage UI launcher help is write-free and explicit about human acceptance", () => {
 const result = spawnSync(process.execPath, [launcher.pathname, "--help"], { encoding: "utf8" });
 assert.equal(result.status, 0, result.stderr);
 assert.match(result.stdout, /applied.*waived.*timeout.*oversized.*stale/);
 assert.match(result.stdout, /human|човешк/); assert.match(result.stdout, /--keep/);
});
