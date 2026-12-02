// Real-Pi task-triage acceptance (C2 B5): loads the PRODUCTION agent-hub
// extension in a real Pi runtime with an injectable fake shared System 1
// service with a guarded fake transport (AGENT_HUB_TASK_TRIAGE_FAKE — test-only
// seam in index.ts, not a separate provider/service) and a network guard. Gathers actual registered-hook evidence for
// operator task-triage paths, with and without installed role definitions.
//
// No real API/model credentials: the child environment uses a whitelisted
// synthetic readiness key and NODE_OPTIONS preloads
// bin/test/helpers/system1-no-network.js, which fails the child process on
// any HTTPS attempt.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const hubDir = join(repoRoot, ".pi/harnesses/agent-hub");
const piExecutable = join(repoRoot, "node_modules/.bin/pi");
export const noNetworkPreload = join(repoRoot, "bin/test/helpers/system1-no-network.js");
export const README_CHECK = `node -e 'const fs=require("node:fs");process.exit(fs.readFileSync("README.md","utf8")==="The widget renders a greeting.\\n"?0:1)'`;

export const TRIAGE_CONFIG = {
  version: 1, mode: "experimental", remoteContextApproved: true,
  provider: "typesafe", model: "jev-1.13.0",
  questionVersion: "task-triage/questions/v1", policyVersion: "task-triage/policy/v1",
  limits: { maxTaskBytes: 40960, maxStateBytes: 65536, maxCallsPerSession: 100, timeoutMs: 2000 },
};

export type ScriptStep = { text: string } | { tool: string; args: Record<string, unknown> };

const PROBE_SOURCE = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
// Pi 1.1 declares the prompt and tools as system messages in the transcript.
const toolNames = (ctx: any) => (ctx.tools?.length ? ctx.tools : getCurrentTools(ctx.messages ?? [])).map((t: any) => t.name);
const eventsPath = process.env.TRIAGE_E2E_EVENTS as string;
const contextsPath = process.env.TRIAGE_E2E_CONTEXTS as string;
const script = JSON.parse(process.env.TRIAGE_E2E_SCRIPT as string);
const rec = (p: string, v: unknown) => appendFileSync(p, JSON.stringify(v) + "\n");
let calls = 0;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);
export default function (pi: any) {
  for (const h of ["session_start", "input", "before_agent_start", "turn_end", "session_shutdown"]) {
    pi.on(h, () => rec(eventsPath, { hook: h, at: Date.now() }));
  }
  pi.on("tool_result", (event: any) => rec(eventsPath, {
    hook: "tool_result", id: event.toolCallId, tool: event.toolName,
    isError: event.isError, details: event.details,
    text: clip((event.content ?? []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n"), 3000),
  }));
  pi.registerProvider("triage-e2e", { name: "triage-e2e", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "triage-e2e-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any, ctx: any) {
      const stream = createAssistantMessageEventStream(); calls++;
      queueMicrotask(() => {
        const step = script[Math.min(calls - 1, script.length - 1)];
        const systemPrompt = String(ctx.systemPrompt || getCurrentSystemPrompt(ctx.messages ?? []));
        rec(contextsPath, { call: calls, tools: toolNames(ctx), step,
          promptSignals: { securityChange: systemPrompt.includes("security_change"), review: systemPrompt.includes("review") },
          inbound: clip(JSON.stringify(ctx.messages ?? []), 30000),
          results: (ctx.messages ?? []).filter((m: any) => m.role === "toolResult").map((m: any) => ({
            id: m.toolCallId, isError: m.isError, details: m.details,
            text: clip((m.content ?? []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n"), 3000),
          })) });
        const msg: any = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        if (step && (step as any).tool) {
          const tc = { type: "toolCall", id: "e2e-" + calls, name: (step as any).tool, arguments: (step as any).args ?? {} };
          msg.content.push(tc);
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: tc, partial: msg });
          msg.stopReason = "toolUse";
        } else {
          const text = (step as any)?.text ?? "done";
          msg.content.push({ type: "text", text });
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: msg });
          stream.push({ type: "text_end", contentIndex: 0, content: text, partial: msg });
        }
        stream.push({ type: "done", reason: msg.stopReason, message: msg }); stream.end();
      });
      return stream;
    }});
}
`;

const CHILD_PROVIDER_SOURCE = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
// Pi 1.1 declares the prompt and tools as system messages in the transcript.
const toolNames = (ctx: any) => (ctx.tools?.length ? ctx.tools : getCurrentTools(ctx.messages ?? [])).map((t: any) => t.name);
let calls = 0;
export default function (pi: any) {
  pi.on("tool_result", (event: any) => { if (event.toolName === "bash") appendFileSync(process.env.TRIAGE_CHILD_EVENTS as string, JSON.stringify({ role: "tool_result", tool: "bash", isError: event.isError, runtimeTest: event.details?.runtimeTest ?? null }) + "\n"); });
  pi.registerProvider("triage-e2e", { name: "triage-e2e", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "triage-e2e-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any, ctx: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const results = (ctx.messages ?? []).filter((m: any) => m.role === "toolResult");
        const prompt = JSON.stringify((ctx.messages ?? []).filter((m: any) => m.role === "user"));
        const role = prompt.includes("BUILDER FIXTURE:") ? "builder" : prompt.includes("REVIEW FIXTURE:") ? "reviewer" : "planner";
        const readText = (results[0]?.content ?? []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n");
        const readOk = !!results.length && !results[0].isError && (role === "reviewer" ? readText.includes("widget renders") && !readText.includes("wdiget renders") : readText.includes("wdiget renders"));
        const lastOk = !!results.length && !results.at(-1).isError;
        const step: any = role === "builder" ? results.length === 0 ? { tool: "read", args: { path: "README.md" } }
          : results.length === 1 && readOk ? { tool: "edit", args: { path: "README.md", oldText: "wdiget renders", newText: "widget renders" } }
          : results.length === 2 && lastOk ? { tool: "bash", args: { command: process.env.TRIAGE_CHILD_CHECK } }
          : { text: results.length === 3 && lastOk ? "BUILDER FIXTURE: exact README correction and declared runtime check completed." : "BUILDER REFUSED: read, edit or check failed." }
          : role === "reviewer" ? results.length === 0 ? { tool: "read", args: { path: "README.md" } }
          : { text: readOk ? "VERDICT: APPROVE\nchanged_files: [README.md]\nassertions_proven: []\nassertions_unproven: []\nassertions_failed: []\ntests_run: full regression\nopen_risks: [fixture-only inspection; not an independent A1 return]\nrequires_user_decision: []\n\x60\x60\x60review-findings\n{\"statuses\":[],\"findings\":[]}\n\x60\x60\x60" : "VERDICT: REJECT\nassertions_unproven: [README content not verified]" }
          : results.length ? { text: readOk ? "PLAN: Correct only wdiget renders to widget renders in README.md; preserve other bytes and verify the exact change before review." : "PLAN REFUSED: README read was not verified." }
          : { tool: "read", args: { path: "README.md" } };
        appendFileSync(process.env.TRIAGE_CHILD_EVENTS as string, JSON.stringify({ pid: process.pid, role, call: ++calls, tools: toolNames(ctx), readOk, lastOk, step: step.tool ?? "return" }) + "\n");
        const msg: any = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        if (step.tool) {
          const tc = { type: "toolCall", id: "child-read-" + calls, name: step.tool, arguments: step.args };
          msg.content.push(tc); stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: tc, partial: msg }); msg.stopReason = "toolUse";
        } else {
          msg.content.push({ type: "text", text: step.text });
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: step.text, partial: msg });
          stream.push({ type: "text_end", contentIndex: 0, content: step.text, partial: msg });
        }
        stream.push({ type: "done", reason: msg.stopReason, message: msg }); stream.end();
      });
      return stream;
    } });
}
`;

interface RpcSession {
  loadedHubEntry: string;
  request(message: string): Promise<any>;
  childEvents(): any[];
  notifications(): string[];
  contexts(): any[];
  events(): any[];
  fakeCalls(): any[];
  triageStates(): any[];
  close(): Promise<void>;
  decisions(): { title: string; value: string }[];
  rpc(message: Record<string, unknown>): Promise<any>;
}

const workspaceSessions = new Map<string, RpcSession[]>();
let probeDirectory: string | undefined;
test.after(() => {
  if (probeDirectory) rmSync(probeDirectory, { recursive: true, force: true });
});

function sharedProbeDirectory(): string {
  if (probeDirectory) return probeDirectory;
  const dir = mkdtempSync(join(tmpdir(), "triage-pi-probes-"));
  probeDirectory = dir;
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "probe.ts"), PROBE_SOURCE);
  writeFileSync(join(dir, "child-provider.ts"), CHILD_PROVIDER_SOURCE);
  return dir;
}

export function triageDocument(legacy: Record<string, unknown>) {
 const {version,provider,model,...section}=legacy;
 return {version:2,mode:"auto",provider:"typesafe",model:"jev-1.13.0",apiKeyEnv:"TYPESAFE_API_KEY",consumers:{taskTriage:section}};
}
export function setupWorkspace(t: any, opts: { personas?: string[]; childProvider?: boolean; readOnlyEditor?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "triage-real-pi-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({type:"module"}));
  const offlinePreloaded = process.execArgv.some(arg => arg.includes("system1-no-network.js")) ||
    process.env.NODE_OPTIONS?.split(/\s+/).includes(`--import=${noNetworkPreload}`);
  const retainIndex = opts.childProvider && process.env.PI_OFFLINE === "1" && offlinePreloaded &&
    process.env.AGENT_HUB_TASK_TRIAGE_RETAIN_INDEX?.startsWith(join(tmpdir(), "c2-real-pi-stage-"))
    ? process.env.AGENT_HUB_TASK_TRIAGE_RETAIN_INDEX : null;
  workspaceSessions.set(dir, []);
  t.after(async () => {
    try {
      for (const session of workspaceSessions.get(dir)!.reverse()) await session.close();
    } finally {
      workspaceSessions.delete(dir);
      if (retainIndex) appendFileSync(retainIndex, `${JSON.stringify({ fixture: dir, purpose: "offline native stage evidence" })}\n`);
      else rmSync(dir, { recursive: true, force: true });
    }
  });
  mkdirSync(join(dir, ".ai"), { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  mkdirSync(join(dir, "agent"), { recursive: true });

  writeFileSync(join(dir, ".ai/agent-fleet.json"), JSON.stringify({ features: { system1: true } }));
  writeFileSync(join(dir, ".ai/system1.json"), JSON.stringify(triageDocument(TRIAGE_CONFIG)));
  // Retained workspaces must be replayable after the test process exits.
  if (retainIndex) writeFileSync(join(dir, "probe.ts"), PROBE_SOURCE);
  if (opts.childProvider) {
    const childProvider = join(retainIndex ? dir : sharedProbeDirectory(), "child-provider.ts");
    mkdirSync(join(dir, "bin"));
    if (retainIndex) writeFileSync(childProvider, CHILD_PROVIDER_SOURCE);
    writeFileSync(join(dir, "bin/pi"), `#!/bin/sh\n[ "$PI_OFFLINE" = "1" ] || exit 88\ncase "$NODE_OPTIONS" in *system1-no-network.js*) ;; *) exit 89;; esac\nexec ${JSON.stringify(piExecutable)} -e ${JSON.stringify(childProvider)} "$@"\n`, { mode: 0o700 });
  }
  // Installed role definitions are the roster: every dispatchable role is available from session start (D7).
  if (opts.personas) {
    const members = opts.personas;
    mkdirSync(join(dir, ".pi/agents/personas"), { recursive: true });
    for (const member of members) {
      const desc = member === "editor" ? "Minimal fixture editor for real-Pi triage acceptance" : `Minimal fixture ${member} for real-Pi stage acceptance`;
      writeFileSync(join(dir, `.pi/agents/personas/${member}.md`),
        `---\nname: ${member}\ndescription: ${desc}\ntools: ${opts.childProvider && member === "editor" && !opts.readOnlyEditor ? "read,edit,bash" : "read"}\nmodel: triage-e2e/m\n---\n\n# ${member}\n`);
    }
  }
  return dir;
}

export async function startSession(t: any, dir: string, opts: { fake: string; script: ScriptStep[]; fleetArgs?: string[]; decisions?: string[]; childProvider?: boolean; hubEntry?: string; offlineGuardPath?: string; persistSession?: boolean; savedSession?: string }): Promise<RpcSession> {
  const recordId = workspaceSessions.get(dir)!.length + 1;
  const loadedHubEntry = opts.hubEntry ?? join(hubDir, "index.ts");
  const localProbe = join(dir, "probe.ts");
  const probe = existsSync(localProbe) ? localProbe : join(sharedProbeDirectory(), "probe.ts");
  const env: Record<string, string> = {
    PATH: opts.childProvider ? `${join(dir, "bin")}:${process.env.PATH}` : process.env.PATH!,
    HOME: join(dir, "home"),
    PI_CODING_AGENT_DIR: join(dir, "agent"),
    PI_OFFLINE: "1",
    AGENT_SKILLS_NO_UPDATE_CHECK: "1",
    TYPESAFE_API_KEY: "synthetic-test-only-key",
    TMPDIR: dir,
    TRIAGE_E2E_EVENTS: join(dir, `events-${recordId}.ndjson`),
    TRIAGE_E2E_CONTEXTS: join(dir, `contexts-${recordId}.ndjson`),
    TRIAGE_CHILD_EVENTS: join(dir, `child-events-${recordId}.ndjson`),
    TRIAGE_CHILD_CHECK: README_CHECK,
    TRIAGE_E2E_SCRIPT: JSON.stringify(opts.script),
    AGENT_HUB_TASK_TRIAGE_FAKE: opts.fake,
    AGENT_HUB_TASK_TRIAGE_FAKE_RECORD: join(dir, `fake-calls-${recordId}.ndjson`),
    AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD: join(dir, `triage-states-${recordId}.ndjson`),
    NODE_OPTIONS: `--import=${opts.offlineGuardPath ?? noNetworkPreload}`,
  };
  assert.equal(env.TYPESAFE_API_KEY, "synthetic-test-only-key", "only the synthetic readiness key reaches the guarded child");
  const child: ChildProcess = spawn(piExecutable, [
    "--mode", "rpc", ...(opts.savedSession ? ["--session", opts.savedSession] : opts.persistSession ? ["--session-dir", join(dir, "saved-pi")] : ["--no-session"]), "--no-extensions",
    "-e", join(repoRoot, ".pi/harnesses/damage-control-continue/index.ts"),
    "-e", join(repoRoot, ".pi/harnesses/ask-user-remote/index.ts"),
    "-e", loadedHubEntry,
    "-e", probe,
    ...(opts.fleetArgs ?? ["--solo"]),
    "--model", "triage-e2e/m",
  ], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let seq = 0;
  let ended = false;
  let turns = 0;
  const turnWaiters = new Set<() => void>();
  const failPending = (reason: string) => {
    ended = true;
    for (const wake of turnWaiters) wake();
    turnWaiters.clear();
    for (const callback of pending.values()) callback({ success: false, error: reason });
    pending.clear();
  };
  child.once("error", e => failPending(`Pi spawn error: ${e.message}`));
  child.once("close", (code, signal) => failPending(`Pi exited (${code ?? signal}): ${errText.slice(-4000)}`));
  const signalGroup = (signal: NodeJS.Signals) => {
    if (child.pid && !ended) {
      try { process.kill(-child.pid, signal); } catch (e: any) { if (e.code !== "ESRCH") throw e; }
    }
  };
  let outBuf = "";
  let errText = "";
  let exitStatus: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  child.once("close", (code, signal) => { exitStatus = { code, signal }; });
  const pending = new Map<string, (e: any) => void>();
  const notes: string[] = [];
  const decisions: { title: string; value: string }[] = [];
  child.stderr!.on("data", c => { errText += String(c); });
  child.stdout!.on("data", c => {
    outBuf += String(c);
    for (;;) {
      const nl = outBuf.indexOf("\n");
      if (nl < 0) break;
      const line = outBuf.slice(0, nl).replace(/\r$/, "");
      outBuf = outBuf.slice(nl + 1);
      if (!line) continue;
      let ev: any;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "agent_end") {
        turns++;
        for (const wake of turnWaiters) wake();
      }
      if (ev.type === "response" && ev.id && pending.has(ev.id)) {
        const r = pending.get(ev.id)!;
        pending.delete(ev.id);
        r(ev);
      }
      if (ev.type === "extension_ui_request" && ev.method === "notify") notes.push(String(ev.message ?? ""));
      if (ev.type === "extension_ui_request" && ev.method === "select") {
        const value = opts.decisions?.[decisions.length];
        if (!value || !ev.options?.includes(value)) {
          signalGroup("SIGTERM");
          continue;
        }
        decisions.push({ title: String(ev.title ?? ""), value });
        child.stdin!.write(`${JSON.stringify({ type: "extension_ui_response", id: ev.id, value })}\n`);
      }
    }
  });
  const readNdjson = (p: string) => existsSync(p)
    ? readFileSync(p, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const rpc = (message: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    if (ended) { reject(new Error(`Pi already exited: ${errText}`)); return; }
    const id = `triage-e2e-${++seq}`;
    const timer = setTimeout(() => { pending.delete(id); signalGroup("SIGTERM"); reject(new Error(`RPC timeout: ${message.type}\n${errText}`)); }, 30_000);
    pending.set(id, ev => { clearTimeout(timer); resolve(ev); });
    child.stdin!.write(`${JSON.stringify({ ...message, id })}\n`);
  });
  const session: RpcSession = {
    loadedHubEntry,
    rpc,
    childEvents: () => readNdjson(env.TRIAGE_CHILD_EVENTS),
    request: async (message: string) => {
      const previousTurns = turns;
      const response = await rpc({ type: "prompt", message });
      if (!response.success || message.startsWith("/")) return response;
      if (turns > previousTurns) return response;
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          if (turns <= previousTurns && !ended) return;
          clearTimeout(timer); turnWaiters.delete(wake);
          if (ended && turns <= previousTurns) reject(new Error(`Pi exited before agent_end: ${errText}`));
          else resolve();
        };
        const timer = setTimeout(() => {
          turnWaiters.delete(wake);
          signalGroup("SIGTERM");
          reject(new Error(`agent_end timeout for ${message}\n${errText}`));
        }, 60_000);
        turnWaiters.add(wake);
        wake();
      });
      return response;
    },
    notifications: () => [...notes],
    decisions: () => [...decisions],
    contexts: () => readNdjson(env.TRIAGE_E2E_CONTEXTS),
    events: () => readNdjson(env.TRIAGE_E2E_EVENTS),
    fakeCalls: () => readNdjson(env.AGENT_HUB_TASK_TRIAGE_FAKE_RECORD),
    triageStates: () => readNdjson(env.AGENT_HUB_TASK_TRIAGE_FAKE_STATE_RECORD),
    close: async () => {
      if (!ended) {
        child.stdin!.end();
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(grace); clearTimeout(kill); clearTimeout(bound); resolve(); };
          child.once("close", finish);
          const grace = setTimeout(() => signalGroup("SIGTERM"), 2_000);
          const kill = setTimeout(() => signalGroup("SIGKILL"), 3_000);
          const bound = setTimeout(() => { child.off("close", finish); finish(); }, 5_000);
        });
      }
      assert.doesNotMatch(errText, /System 1 offline tests forbid network requests/, "network guard must not trip");
      assert.deepEqual(exitStatus, { code: 0, signal: null }, `Pi must exit cleanly without an offline-guard latch: ${errText}`);
    },
  };
  workspaceSessions.get(dir)!.push(session);
  return session;
}

export const hookTypes = (s: RpcSession) => s.events().map(e => e.hook);
export const inboundText = (s: RpcSession) => s.contexts().map(c => String(c.inbound ?? "")).join("\n").replaceAll('\\"', '"');
export const toolResult = (s: RpcSession, call: number) => s.contexts().flatMap(c => c.results ?? []).find(r => r.id === `e2e-${call}`);
