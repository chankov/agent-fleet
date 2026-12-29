import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeIdentity, cancelPath, digest, durableState, processInstance, publishRecord, receiptPath, stoppedPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";
import { setImmediate as nextTurn } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { createDurableEntry } from "./durable-entry.ts";
import type { DurableLocalRoleCall } from "./durable-local-role-context.ts";
import { beginDurableAssignment } from "./durable-assignment-ledger.ts";
import {exercise} from "./durable-entry.fixture.ts";
test('crash before host action: UI remains passive and racing starts execute once', {timeout:180_000}, t=>exercise(t,false,'before'));
test('changed worktree fences activation of the original pending command', {timeout:180_000}, t=>exercise(t,false,'worktree'));
test('crash after published result: UI and racing starts reuse the receipt', {timeout:180_000}, t=>exercise(t,false,'result'));
test("host crash after external commit before receipt: observation is passive and restart cannot replay", {timeout:180_000}, t=>exercise(t,false,true));

test('public reconcile closes cancellation interrupted after stop confirmation and permits the next input', {timeout:180_000}, t=>exercise(t,false,'stopped-without-receipt'));
test('reattached UI sees original pending decision and cancellation fences late approval', {timeout:180_000}, t=>exercise(t,false,'decision'));
test('read time budget expires before delayed approval; no protected content delivered', {timeout:180_000}, t=>exercise(t,false,'expiry'));
test('Herdr panel observes original decision passively after UI death', {timeout:180_000}, t=>exercise(t,false,'panel'));
test('Herdr reads authoritative cancellation while the original UI projection remains', {timeout:180_000}, t=>exercise(t,false,'panel-cancel'));
test('after a newer command completes, racing explicit starts of the older command perform no inference or effect', {timeout:180_000}, t=>exercise(t,false,'stale'));
test('Fleet submission binding is persisted before the first host action', {timeout:180_000}, t=>exercise(t,false,'journal'));
test('recovery refuses a command whose authoritative Fleet journal binding is missing', {timeout:180_000}, t=>exercise(t,false,'missing-binding'));
test('cancelling a request stops its owner and fences late approval without replay', {timeout:180_000}, t=>exercise(t,false,'request-cancel'));
test('noninteractive just fleet hub print, JSON and piped stdin use the Durable owner', {timeout:180_000}, t=>exercise(t,false,'batch'));

test('passive projection distinguishes all six states; a receipt alone is not Fleet acceptance', t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-durable-projection-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const key = digest('request');
    const owner = join(dir, `${key}.owner.json`);
    const wait = join(dir, `${key}.wait.json`);
    const success: HubDurableReceipt = { submissionId: 1, summary: 'model output', conversationUsage: { models: {} } };
    const phase = { phase: 'complete', acceptance: { revision: digest('revision'), evidenceRef: 'fleet-evidence' } };
    const expect = (state: string, receipt?: HubDurableReceipt, evidence?: typeof phase) => {
        const before = readdirSync(dir);
        assert.equal(durableState(dir, key, receipt, evidence), state);
        assert.deepEqual(readdirSync(dir), before);
    };
    publishRecord(owner, { pid: process.pid, instance: processInstance(process.pid) });
    expect('running');
    publishRecord(wait, { expiresAt: Date.now() + 60_000 });
    expect('waiting_decision');
    expect('stopped', success);
    expect('accepted', success, phase);
    publishRecord(cancelPath(dir, key), { requestId: 'request' });
    expect('cancelling');
    unlinkSync(owner);
    publishRecord(owner, { pid: process.pid, instance: 'reused:0' });
    expect('effect_unknown');
    publishRecord(stoppedPath(dir, key), { confirmedAt: Date.now() });
    publishRecord(join(dir, "active.json"), key);
    expect("effect_unknown"); // killed after stop confirmation, before its receipt
    expect('stopped', success, phase);
});

for (const closes of [true, false]) test(`a host that never claims its request is restarted once, then ${closes ? "closed" : "left unclaimed"}, and never holds the next input`, { timeout: 30_000 }, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-tui-receipt-")));
    const agentDir = join(root, "agent");
    const cwd = join(root, "worktree");
    mkdirSync(agentDir);
    mkdirSync(cwd);
    const originalDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => {
        if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = originalDir;
        rmSync(root, { recursive: true, force: true });
    });

    // A host that ends without claiming anything. Asked to close, it records that the request
    // never started (as the real host does under its owner lock) or, in the second run, fails too.
    const host = join(root, "host.mjs");
    const launches = join(root, "launches.log");
    writeFileSync(host, `import { appendFileSync, writeFileSync } from "node:fs";
const [dir, key, mode = "run"] = process.argv.slice(2);
appendFileSync(${JSON.stringify(launches)}, key + " " + mode + "\\n");
if (mode === "close-unclaimed" && ${closes}) {
  writeFileSync(dir + "/" + key + ".receipt.json", JSON.stringify({ failure: "host_not_started" }), { mode: 0o600 });
  // Let the window observe the receipt while this helper is still exiting.
  await new Promise(resolve => setTimeout(resolve, 350));
}
`);
    const id = randomUUID();
    const store = join(agentDir, "fleet-durable", digest(`${cwd}\0default\0${id}`));
    const commands = (): HubDurableCommand[] => readdirSync(store)
        .filter(name => name.endsWith(".command.json"))
        .map(name => JSON.parse(readFileSync(join(store, name), "utf8")));
    type SessionHook = (event: object, context: ExtensionContext) => void;
    const events = new Map<string, SessionHook>();
    const errors: string[] = [];
    const pi = {
        on: (name: string, callback: SessionHook) => events.set(name, callback),
        registerCommand() {},
        registerMessageRenderer() {},
        getFlag() {},
        getThinkingLevel() {},
        sendMessage({ customType, content }: { customType: string; content: string }) {
            if (customType === "hub-durable-error") errors.push(content);
        },
    } as unknown as ExtensionAPI;
    const ctx = {
        mode: "tui", cwd,
        sessionManager: { getSessionId: () => id },
        model: { provider: "fixture", id: "offline" },
        ui: { setStatus() {}, setWidget() {} },
    } as unknown as ExtensionContext;
    const settled: { state: string; failure?: string }[] = [];
    const entry = createDurableEntry(pi, async () => "", undefined, host, undefined, undefined, undefined, undefined, undefined, { started() {}, settled: (_ctx, outcome) => { settled.push({ state: outcome.state, failure: outcome.failure }); } });
    events.get("session_start")!({}, ctx);
    t.after(() => events.get("session_shutdown")!({}, ctx));
    const launched = () => { try { return readFileSync(launches, "utf8").trim().split("\n").map(line => line.split(" ")[1]); } catch { return []; } };
    const until = async (done: () => boolean, what: string) => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(done(), what); };

    await entry.input(ctx, "first");
    const [first] = commands();
    assert.equal(first.content, "first");
    // One automatic restart, then the close: nothing of the request ever ran.
    await until(() => launched().length === 3 && !entry.busy(), "the unclaimed request was restarted once and then closed");
    assert.deepEqual(launched(), ["run", "run", "close-unclaimed"]);
    const receipt = () => { try { return JSON.parse(readFileSync(receiptPath(store, digest(first.requestId)), "utf8")); } catch { return undefined; } };
    assert.deepEqual(receipt(), closes ? { failure: "host_not_started" } : undefined);
    assert.deepEqual(errors, closes ? ["Durable Hub could not start its host for this message, so nothing ran. Send it again."] : []);
    // The goal learns why the turn ended, so it can pause instead of sending a follow-up into the same failure.
    assert.deepEqual(settled, [closes ? { state: "stopped", failure: "host_not_started" } : { state: "stopped", failure: undefined }]);

    // The next input is submitted at once: it does not wait three minutes for a receipt that cannot arrive.
    const began = Date.now();
    await entry.input(ctx, "following");
    assert.ok(Date.now() - began < 10_000);
    assert.deepEqual(commands().map(command => command.content).sort(), ["first", "following"]);
    assert.ok(!errors.includes("Previous Durable input has no receipt; not starting the next input."));
    await until(() => !entry.busy(), "the second request settles the same way");
});

test("a turn ends once: not while its host waits to claim it, and not in the gap before the owner record", { timeout: 30_000 }, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-turn-once-")));
    const agentDir = join(root, "agent"), cwd = join(root, "worktree");
    mkdirSync(agentDir); mkdirSync(cwd);
    const originalDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => { if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = originalDir; rmSync(root, { recursive: true, force: true }); });
    // A host as a queued one behaves: it waits (as behind another host's lock), marks the request
    // active, records itself as owner only a moment later, then publishes the receipt.
    const host = join(root, "host.mjs");
    writeFileSync(host, `import { writeFileSync } from "node:fs";
const [dir, key, mode] = process.argv.slice(2);
if (mode) process.exit(1);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
await wait(600);
writeFileSync(dir + "/active.json", JSON.stringify(key), { mode: 0o600 });
await wait(600);
writeFileSync(dir + "/" + key + ".receipt.json", JSON.stringify({ failure: "fixture_done" }), { mode: 0o600 });
`);
    const id = randomUUID();
    type SessionHook = (event: object, context: ExtensionContext) => void;
    const events = new Map<string, SessionHook>();
    const shown: string[] = [];
    const pi = {
        on: (name: string, callback: SessionHook) => events.set(name, callback),
        registerCommand() {}, registerMessageRenderer() {}, getFlag() {}, getThinkingLevel() {},
        sendMessage({ customType }: { customType: string }) { shown.push(customType); },
    } as unknown as ExtensionAPI;
    const ctx = { mode: "tui", cwd, sessionManager: { getSessionId: () => id }, model: { provider: "fixture", id: "offline" }, ui: { setStatus() {}, setWidget() {} } } as unknown as ExtensionContext;
    const settled: { at: number; state: string; failure?: string }[] = [];
    const began = Date.now();
    const entry = createDurableEntry(pi, async () => "", undefined, host, undefined, undefined, undefined, undefined, undefined,
        { started() {}, settled: (_ctx, outcome) => { settled.push({ at: Date.now() - began, state: outcome.state, failure: outcome.failure }); } });
    events.get("session_start")!({}, ctx);
    t.after(() => events.get("session_shutdown")!({}, ctx));
    await entry.input(ctx, "queued behind another host");
    for (let i = 0; i < 400 && !settled.length; i++) await new Promise(resolve => setTimeout(resolve, 25));
    // A goal settles on this event: early, it would send its follow-up into a turn that is still running.
    assert.equal(settled.length, 1);
    assert.deepEqual([settled[0].state, settled[0].failure], ["stopped", "fixture_done"]);
    assert.ok(settled[0].at >= 1100, `the turn ended with its receipt, not before (${settled[0].at} ms)`);
    assert.ok(!shown.includes("hub-durable-unknown"), "a live host between the active marker and its owner record is not an unknown effect");
    assert.equal(entry.busy(), false);
});

test("an attached Hub finds the previous journal, rebuilds its history from the receipts and names the command that continues the session", async t => {
    const { createExecutionHistoryStore } = await import("./ui/history-store.ts");
    const { durableResumeCommand } = await import("./durable-entry.ts");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-attach-")));
    const agentDir = join(root, "agent"), cwd = join(root, "worktree");
    mkdirSync(agentDir); mkdirSync(cwd);
    const originalDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => { if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = originalDir; rmSync(root, { recursive: true, force: true }); });
    const host = join(root, "host.mjs"); writeFileSync(host, "");
    const first = randomUUID(), second = randomUUID();
    const open = (sessionId: string, sessionFile: string, attach?: string) => {
        type SessionHook = (event: object, context: ExtensionContext) => void;
        const events = new Map<string, SessionHook>(), shown: string[] = [];
        const pi = { on: (name: string, callback: SessionHook) => events.set(name, callback), registerCommand() {}, registerMessageRenderer() {}, getThinkingLevel() {},
            getFlag: (name: string) => name === "fleet-session" ? attach : undefined,
            sendMessage({ content }: { content: string }) { shown.push(content); } } as unknown as ExtensionAPI;
        const ctx = { mode: "rpc", cwd, sessionManager: { getSessionId: () => sessionId, getSessionFile: () => sessionFile, getSessionDir: () => root }, model: { provider: "fixture", id: "offline" }, ui: { setStatus() {}, setWidget() {} } } as unknown as ExtensionContext;
        const history = createExecutionHistoryStore();
        const entry = createDurableEntry(pi, async () => "", undefined, host, undefined, undefined, undefined, undefined, undefined, undefined, history);
        events.get("session_start")!({}, ctx);
        return { entry, history, shown, close: () => events.get("session_shutdown")!({}, ctx) };
    };
    // The first session creates the store; nothing is attached, so nothing is restored.
    const firstJournal = join(root, "first.jsonl"); writeFileSync(firstJournal, JSON.stringify({ type: "session", id: first }) + "\n");
    const original = open(first, firstJournal);
    assert.equal(original.entry.previousJournal(), undefined);
    original.entry.restoreHistory();
    assert.equal(original.history.entries().length, 0);
    assert.ok(original.shown.some(text => text.includes(`Continue later with: just fleet --fleet-session ${first}`)));
    original.close();
    assert.equal(durableResumeCommand("abc", "tools"), "just fleet --fleet-session abc --project tools");

    // Two settled requests of that session, as its host left them.
    const store = join(agentDir, "fleet-durable", digest(`${cwd}\0default\0${first}`));
    const put = (requestId: string, admittedAt: number, receipt: object) => {
        const key = digest(requestId);
        writeFileSync(join(store, `${key}.command.json`), JSON.stringify({ requestId, content: "x", inputDigest: digest(JSON.stringify("x")), journalSessionId: first, fleetJournalFile: firstJournal, fleetTask: { taskId: "t", inputRevision: "r" }, worktreeIdentity: worktreeIdentity(cwd), instructions: "", model: { provider: "p", modelId: "gpt-fixture" }, display: true, admittedAt }), { mode: 0o600 });
        writeFileSync(receiptPath(store, key), JSON.stringify(receipt), { mode: 0o600 });
    };
    put("one", 1_000_000, { submissionId: 1, text: "done", usage: {}, conversationUsage: { models: {} }, activity: [
        { tool: "bash", status: "done", ms: 2_000 }, { tool: "dispatch_agent", label: "editor: add the test", status: "done", ms: 131_000 }, { tool: "dispatch_agent", label: "reviewer: review it", status: "error", ms: 0 }] });
    put("two", 2_000_000, { failure: "cancelled", activity: [{ tool: "spawn_research", label: "count the changes", status: "done", ms: 6_000 }] });

    put("three", 3_000_000, { submissionId: 3, text: "waiting", activity: ["01234567", "12345678", "22345678", "32345678"].map(backgroundRun =>
        ({ tool: "dispatch_agent", label: "reviewer", status: "done", backgroundRun, ms: 100 })) });
    const assign = (backgroundRun: string, requestId = "three") => beginDurableAssignment({
        project: "default", taskId: "t", agentDirectory: agentDir, cwd, hubSession: first, toolCallId: randomUUID(), requestId,
        inputRevision: "r", backgroundRun, signal: new AbortController().signal, admit: () => true,
        stateLocations: () => { throw Error("unused"); },
    }, { agent: "reviewer", role: "reviewer", practices: [], scope: [], parallel: true, task: "inspect", after: [], baseRevision: "base", head: null });
    assign("01234567", "other")({ state: "succeeded", dispatchId: "wrong-request" });
    assign("12345678");
    assign("22345678")({ state: "failed", dispatchId: "bad" });
    const finish = assign("32345678");
    await new Promise(resolve => setTimeout(resolve, 10));
    finish({ state: "succeeded", dispatchId: "ok" });

    // A second Pi session attaches: a new journal, the same Durable conversation.
    const again = open(second, join(root, "second.jsonl"), first);
    t.after(again.close);
    assert.equal(again.entry.previousJournal(), firstJournal, "the journal that holds the goal, the checklist and the process state");
    assert.ok(again.shown.some(text => text.includes(`Continue later with: just fleet --fleet-session ${first}`)), "the Durable id, not the new Pi session id");
    again.entry.restoreHistory();
    const rows = again.history.entries().map(row => [row.kind, row.name, row.model ?? null, row.status, row.parent?.name ?? null, row.endedAt! - row.startedAt]);
    assert.deepEqual(rows.slice(0, 3), [
        ["orchestrator", "Operator", "gpt-fixture", "done", null, rows[0][5]],
        ["agent", "Editor (dispatch only)", null, "idle", "Operator", 131_000],
        ["agent", "Reviewer", null, "error", "Operator", 0],
    ]);
    assert.equal(again.history.entries()[1].startedAt, 1_002_000, "calls follow one another from the request's start");
    assert.deepEqual(rows.slice(6).map(row => [row[1], row[3]]), [
        ["Reviewer (outcome unknown)", "idle"], ["Reviewer (outcome unknown)", "idle"], ["Reviewer", "error"], ["Reviewer", "done"],
    ]);
    const worker = again.history.entries().at(-1)!;
    assert.ok(worker.startedAt > 3_000_000 && worker.endedAt! - worker.startedAt >= 9, "worker times come from the ledger");
    assert.deepEqual(rows.slice(3, 5).map(row => row.slice(0, 5)), [["orchestrator", "Operator", "gpt-fixture", "idle", null], ["research", "Research", null, "done", "Operator"]]);
});

test("a message sent while a request runs steers it with its next tool result; one it never reads becomes the next request", { timeout: 30_000 }, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-steer-")));
    const agentDir = join(root, "agent"), cwd = join(root, "worktree");
    mkdirSync(agentDir); mkdirSync(cwd);
    const originalDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => { if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = originalDir; rmSync(root, { recursive: true, force: true }); });
    // An operator turn as the host runs it: one tool call, then (when told) a second, then the answer.
    const host = join(root, "host.mjs"), out = join(root, "out"), go = join(root, "go");
    writeFileSync(host, `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const [dir, key, mode] = process.argv.slice(2);
if (mode) process.exit(1);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = path => new Promise(resolve => { const id = randomUUID();
  const receive = m => { if (m?.type === "receipt" && m.id === id) { process.off("message", receive); resolve(m.text ?? "REFUSED"); } };
  process.on("message", receive); process.send({ type: "read", id, request: key, path, expiresAt: Date.now() + 20000 }); });
appendFileSync(${JSON.stringify(out)}, JSON.stringify(await read("a.txt")) + "\\n");
while (!existsSync(${JSON.stringify(go)})) await wait(25);
if (process.env.STEER_SECOND_CALL === "1") appendFileSync(${JSON.stringify(out)}, JSON.stringify(await read("b.txt")) + "\\n");
writeFileSync(dir + "/" + key + ".receipt.json", JSON.stringify({ failure: "fixture_done" }), { mode: 0o600 });
process.disconnect();
`);
    const run = async (secondCall: boolean, text = "also cover the empty case") => {
        rmSync(out, { force: true }); rmSync(go, { force: true });
        process.env.STEER_SECOND_CALL = secondCall ? "1" : "0";
        const id = randomUUID();
        type SessionHook = (event: object, context: ExtensionContext) => void;
        const events = new Map<string, SessionHook>(), shown: { customType: string; content: string; details?: any }[] = [];
        const pi = { on: (name: string, callback: SessionHook) => events.set(name, callback), registerCommand() {}, registerMessageRenderer() {}, getFlag() {}, getThinkingLevel() {},
            getActiveTools: () => [], getAllTools: () => [], sendMessage(message: any) { shown.push(message); } } as unknown as ExtensionAPI;
        const ctx = { mode: "tui", cwd, sessionManager: { getSessionId: () => id, getSessionFile: () => join(root, "journal.jsonl") }, model: { provider: "fixture", id: "offline" }, ui: { setStatus() {}, setWidget() {} } } as unknown as ExtensionContext;
        const undelivered: string[] = [], settled: string[] = [];
        const grant = () => Object.assign(async (path: string) => `content of ${path}`, {});
        const entry = createDurableEntry(pi, async () => "", grant as never, host, undefined, undefined, undefined, undefined, undefined,
            { started() {}, settled: (_ctx, outcome) => { settled.push(outcome.state); }, undelivered: (_ctx, text) => { undelivered.push(text); } });
        events.get("session_start")!({}, ctx);
        const until = async (done: () => boolean, what: string) => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(done(), what); };
        const results = () => { try { return readFileSync(out, "utf8").trim().split("\n").map(line => JSON.parse(line) as string); } catch { return []; } };
        assert.equal(entry.steer(ctx, "nothing runs yet"), false, "with nothing running the message is ordinary input");
        await entry.input(ctx, "do the work");
        await until(() => results().length === 1, "the first tool call returned");
        assert.equal(results()[0], "content of a.txt", "no message yet: the result is untouched");
        // The human types while the request runs: nothing is cancelled, the message waits for the next step.
        assert.equal(entry.steer(ctx, text), true);
        assert.equal(entry.busy(), true, "the request keeps running");
        assert.ok(shown.some(message => message.customType === "hub-durable-input" && message.content === text && message.details?.steer === true), "the message is in the transcript");
        assert.equal(entry.operator()?.detail, "your message waits for its next step · /hub-stop interrupts");
        writeFileSync(go, "");
        await until(() => settled.length === 1, "the request ended");
        events.get("session_shutdown")!({}, ctx);
        return { results: results(), undelivered };
    };
    const delivered = await run(true);
    assert.equal(delivered.results[1], "content of b.txt\n\n[The human sent this while you were working. It does not cancel your turn: take it into account from your next step on.]\nalso cover the empty case");
    assert.deepEqual(delivered.undelivered, [], "read by the turn: not submitted again");
    const peer = await run(true, "ask external reviewer via comms");
    assert.equal(peer.results[1], "content of b.txt", "a frozen catalog cannot serve this request");
    assert.deepEqual(peer.undelivered, ["ask external reviewer via comms"], "submit once with refreshed tools");
    const unread = await run(false);
    assert.equal(unread.results.length, 1);
    assert.deepEqual(unread.undelivered, ["also cover the empty case"], "the turn made no further call: the message is the next request");
});

for (const [scenario, title] of [
    ["steer", "a message typed while an agent works does not stop the agent: Pi hands each event a new context object"],
    ["stop", "hub-stop cancels a result waiting for admission without starting another turn"],
    ["recover", "a background result survives detachment during admission without automatic replay"],
    ["switch", "a late background reviewer result cannot start an operator turn in a new session"],
] as const) test(title, { timeout: 30_000 }, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fleet-steer-dispatch-")));
    const agentDir = join(root, "agent"), cwd = join(root, "worktree"), evidence = join(root, "evidence");
    mkdirSync(agentDir); mkdirSync(cwd); mkdirSync(evidence);
    const originalDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => { if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = originalDir; rmSync(root, { recursive: true, force: true }); });
    // The operator's host: it claims the request, asks the window to dispatch one reviewer and records what came back.
    const host = join(root, "host.mjs"), out = join(root, "out");
    writeFileSync(host, `import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const [dir, key, mode] = process.argv.slice(2);
if (mode) process.exit(1);
const command = JSON.parse(readFileSync(dir + "/" + key + ".command.json", "utf8"));
const { processInstance } = await import(${JSON.stringify(new URL("./process-instance.ts", import.meta.url).href)});
const instance = processInstance(process.pid);
writeFileSync(dir + "/" + key + ".owner.json", JSON.stringify({ pid: process.pid, instance }), { mode: 0o600 });
const id = randomUUID();
const text = command.content !== "ask the reviewer" ? "unexpected follow-up" : await new Promise(resolve => {
  process.on("message", m => { if (m?.type === "receipt" && m.id === id) resolve(m.text ?? "REFUSED: " + (m.refusal ?? "no reason")); });
  process.send({ type: "dispatch_agent", id, request: key, arguments: { agent: "reviewer", task: "review the docs" }, task: command.fleetTask, worktreeIdentity: command.worktreeIdentity, ownerPid: process.pid });
});
writeFileSync(${JSON.stringify(out)}, text);
writeFileSync(dir + "/" + key + ".receipt.json", JSON.stringify({ failure: "fixture_done" }), { mode: 0o600 });
process.disconnect();
`);
    const newSession = () => {
        const id = randomUUID(), journal = join(root, id + ".jsonl");
        writeFileSync(journal, JSON.stringify({ type: "session", id }) + "\n");
        return { getSessionId: () => id, getSessionFile: () => journal };
    };
    type SessionHook = (event: object, context: ExtensionContext) => void;
    const events = new Map<string, SessionHook>();
    const messages: string[] = [];
    const commands = new Map<string, (args: string) => Promise<void>>();
    const pi = { on: (name: string, callback: SessionHook) => events.set(name, callback), registerCommand(name: string, command: { handler(args: string): Promise<void> }) { commands.set(name, command.handler); }, registerMessageRenderer() {}, getFlag() {}, getThinkingLevel() {},
        getActiveTools: () => [], getAllTools: () => [], sendMessage(message: { content: string }) { messages.push(message.content); } } as unknown as ExtensionAPI;
    // One session, a new context object per event: exactly what Pi's extension runner does.
    let sessionManager = newSession();
    const context = () => ({ mode: "tui", cwd, sessionManager, model: { provider: "fixture", id: "offline" }, ui: { setStatus() {}, setWidget() {} } }) as unknown as ExtensionContext;
    const previousBlocking = process.env.AGENT_FLEET_DISPATCH_BLOCKING;
    process.env.AGENT_FLEET_DISPATCH_BLOCKING = scenario === "steer" ? "1" : "0";
    t.after(() => {
        if (previousBlocking === undefined) delete process.env.AGENT_FLEET_DISPATCH_BLOCKING;
        else process.env.AGENT_FLEET_DISPATCH_BLOCKING = previousBlocking;
    });
    const review = Promise.withResolvers<string>();
    let signal: AbortSignal | undefined;
    const dispatch = (_args: Record<string, unknown>, owner: DurableLocalRoleCall) => {
        signal = owner.signal;
        owner.launched?.({ agent: "reviewer", task: "review the docs", tracked: false });
        return review.promise;
    };
    const grant = () => Object.assign(async (path: string) => `content of ${path}`, { research: async () => ({ text: "" }), dispatch });
    const started: string[] = [], settled: string[] = [];
    const pause = Promise.withResolvers<string>();
    let admitting = false;
    const entry = createDurableEntry(pi, async () => {
        if (scenario === "steer" || !started.length) return "";
        admitting = true;
        return pause.promise;
    }, grant, host,
        () => ({ taskId: "task-1", inputRevision: "a".repeat(64) }),
        binding => writeFileSync(sessionManager.getSessionFile(), JSON.stringify({ type: "custom", customType: "agent-hub-durable-submission", id: randomUUID(), data: binding }) + "\n", { flag: "a" }),
        undefined, () => 60_000, () => evidence,
        { started(text) { started.push(text); }, settled: (_ctx, outcome) => { settled.push(outcome.state); }, undelivered() {} });
    events.get("session_start")!({}, context());
    t.after(() => events.get("session_shutdown")!({}, context()));
    const until = async (done: () => boolean, what: string) => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 25)); assert.ok(done(), what); };
    await entry.input(context(), "ask the reviewer");
    await until(() => !!signal, "the reviewer started");
    if (scenario === "recover" || scenario === "stop") {
        await until(() => settled.length === 1, "operator settled");
        const id = /run ([0-9a-f]{8})/.exec(readFileSync(out, "utf8"))![1];
        review.resolve("recoverable reviewer output");
        await until(() => admitting, "new result request paused before publication");
        assert.ok(entry.busy(), "no goal or peer can take this slot");
        if (scenario === "stop") {
            await commands.get("hub-stop")!("");
            pause.resolve("");
            await nextTurn();
            assert.equal(entry.busy(), false);
            assert.deepEqual(started, ["ask the reviewer"]);
            return;
        }
        events.get("session_shutdown")!({}, context());
        const original = sessionManager;
        sessionManager = newSession();
        events.get("session_start")!({}, context());
        pause.resolve("");
        await nextTurn();
        await commands.get("hub-agent-result")!(id);
        assert.ok(!messages.some(text => text.includes("recoverable reviewer output")));
        events.get("session_shutdown")!({}, context());
        sessionManager = original;
        events.get("session_start")!({}, context());
        assert.ok(!messages.some(text => text.includes("recoverable reviewer output")));
        await commands.get("hub-agent-result")!(id);
        assert.ok(messages.at(-1)?.includes("recoverable reviewer output"));
        assert.deepEqual(started, ["ask the reviewer"]);
        return;
    }
    if (scenario === "switch") {
        await until(() => settled.length === 1, "the operator ended its turn before the review finished");
        assert.equal(entry.backgroundAgents().length, 1);
        events.get("session_shutdown")!({}, context());
        assert.equal(signal?.aborted, true, "the old reviewer is revoked on detach");
        sessionManager = newSession();
        events.get("session_start")!({}, context());
        review.resolve("the previous session's review");
        await nextTurn();
        assert.deepEqual(started, ["ask the reviewer"], "no result from the detached session wakes this operator");
        assert.deepEqual(entry.backgroundAgents(), []);
        return;
    }
    assert.equal(entry.steer(context(), "also look at the README"), true, "the message steers the running request");
    // The binding is checked 20 times a second: well past that, the reviewer still works.
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(signal?.aborted, false, "the typed message did not stop the reviewer");
    review.resolve("the review found nothing");
    await until(() => settled.length === 1, "the request ended");
    assert.equal(readFileSync(out, "utf8").split("\n\n")[0], "the review found nothing", "the reviewer's result reached the operator");
});

test("the host closes only a request nobody claimed, under the owner lock", t => {
    const store = realpathSync(mkdtempSync(join(tmpdir(), "af-close-unclaimed-")));
    t.after(() => rmSync(store, { recursive: true, force: true }));
    const host = new URL("./durable-entry-host.ts", import.meta.url).pathname;
    const key = digest("unstarted");
    const put = (name: string, value: unknown) => writeFileSync(join(store, name), JSON.stringify(value), { mode: 0o600 });
    put(`${key}.command.json`, { requestId: "unstarted", content: "x", inputDigest: digest(JSON.stringify("x")), worktreeIdentity: "w", instructions: "", model: { provider: "p", modelId: "m" }, display: true, admittedAt: 1 });
    const run = () => spawnSync(process.execPath, [host, store, key, "close-unclaimed"], { stdio: "ignore" }).status;
    const receipt = () => { try { return JSON.parse(readFileSync(receiptPath(store, key), "utf8")); } catch { return undefined; } };

    // A host took the request (the active marker, or its owner record): its effect may exist, so it is not closed here.
    put("active.json", key);
    assert.equal(run(), 1, "the active request");
    assert.equal(receipt(), undefined);
    unlinkSync(join(store, "active.json"));
    put(`${key}.owner.json`, { pid: 2 ** 22 + 1, instance: "old-boot:1" });
    assert.equal(run(), 1, "an owner record, even of a dead host");
    assert.equal(receipt(), undefined);
    unlinkSync(join(store, `${key}.owner.json`));

    // Another request is active: this one was still never claimed.
    put("active.json", digest("another"));
    assert.equal(run(), 0);
    assert.deepEqual(receipt(), { failure: "host_not_started" });
    assert.equal(JSON.parse(readFileSync(join(store, "active.json"), "utf8")), digest("another"), "the active request is untouched");
    assert.equal(run(), 0, "already closed: nothing to do");
    assert.deepEqual(receipt(), { failure: "host_not_started" });
    assert.equal(spawnSync(process.execPath, [host, store, digest("missing"), "close-unclaimed"], { stdio: "ignore" }).status, 1, "no such command");
});

test("reconciliation needs the operator's record and a dead owner; otherwise the store is untouched", t => {
    const store = realpathSync(mkdtempSync(join(tmpdir(), "af-reconcile-")));
    t.after(() => rmSync(store, { recursive: true, force: true }));
    const host = new URL("./durable-entry-host.ts", import.meta.url).pathname;
    const key = digest("interrupted");
    const checkout = join(store, "checkout");
    mkdirSync(checkout);
    const put = (name: string, value: unknown) => writeFileSync(join(store, name), JSON.stringify(value), { mode: 0o600 });
    put(`${key}.command.json`, { requestId: "interrupted", content: "x", inputDigest: digest(JSON.stringify("x")), worktreeIdentity: worktreeIdentity(checkout), instructions: "", model: { provider: "p", modelId: "m" }, display: true, admittedAt: 1 });
    put("active.json", key);
    const run = () => spawnSync(process.execPath, [host, store, key, "reconcile"], { cwd: checkout, stdio: "ignore" }).status;
    const untouched = () => { assert.equal(JSON.parse(readFileSync(join(store, "active.json"), "utf8")), key); assert.throws(() => readFileSync(receiptPath(store, key))); };

    put(`${key}.owner.json`, { pid: 2 ** 22 + 1, instance: "old-boot:1" });
    assert.equal(run(), 1, "no operator record");
    untouched();

    put(`${key}.reconcile.json`, { requestId: "interrupted" });
    unlinkSync(join(store, `${key}.owner.json`));
    put(`${key}.owner.json`, { pid: process.pid, instance: processInstance(process.pid) });
    assert.equal(run(), 1, "live owner");
    untouched();
    assert.equal(spawnSync(process.execPath, [host, store, key, "resume"], { stdio: "ignore" }).status, 1, "unknown mode");
    untouched();

    unlinkSync(join(store, `${key}.owner.json`));
    put(`${key}.owner.json`, { pid: process.pid, instance: "old-boot:1" });
    renameSync(checkout, checkout + "-original");
    mkdirSync(checkout);
    assert.equal(run(), 1, "same path with a different physical checkout cannot reconcile");
    untouched();
    rmSync(checkout,{recursive:true});
    renameSync(checkout + "-original", checkout);
    assert.equal(run(), 0);
    assert.equal(JSON.parse(readFileSync(receiptPath(store, key), "utf8")).failure, "interrupted_reconciled");
    assert.throws(() => readFileSync(join(store, "active.json")));
    assert.equal(run(), 1, "already settled");
});
