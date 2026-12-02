import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreeIdentity, cancelPath, digest, durableState, processInstance, publishRecord, receiptPath, stoppedPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";
import { setImmediate as nextTurn } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { createDurableEntry } from "./durable-entry.ts";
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
    const dir = mkdtempSync(join(tmpdir(), 'fleet-durable-projection-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const key = digest('request');
    const owner = join(dir, `${key}.owner.json`);
    const wait = join(dir, `${key}.wait.json`);
    const success: HubDurableReceipt = { submissionId: 1, summary: 'model output', conversationUsage: { models: {} } };
    const phase = { phase: 'complete', budgetTier: 'feature', acceptance: { revision: digest('revision'), evidenceRef: 'fleet-evidence' } };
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

test("after refused TUI input, the next input waits for the original receipt and can still run", { timeout: 10_000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), "fleet-tui-receipt-"));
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

    // Control exactly when the detached host's receipt becomes visible.
    const host = join(root, "host.mjs");
    writeFileSync(host, "");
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
    const entry = createDurableEntry(pi, async () => "", undefined, host);
    events.get("session_start")!({}, ctx);
    t.after(() => events.get("session_shutdown")!({}, ctx));
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await entry.input(ctx, "first");
    const [first] = commands();
    assert.equal(first.content, "first");

    const refused = entry.input(ctx, "will time out");
    await nextTurn(); // Let the input start waiting before advancing its deadline.
    t.mock.timers.tick(180_001);
    await refused;
    assert.deepEqual(errors, ["Previous Durable input has no receipt; not starting the next input."]);

    const following = entry.input(ctx, "following");
    await nextTurn();
    assert.deepEqual(commands().map(command => command.content), ["first"]);
    publishRecord(receiptPath(store, digest(first.requestId)), { failure: "previous_host_interrupted" } satisfies HubDurableReceipt);
    await following;
    assert.deepEqual(commands().map(command => command.content).sort(), ["first", "following"]);
    assert.equal(errors.length, 1);
});

test("reconciliation needs the operator's record and a dead owner; otherwise the store is untouched", t => {
    const store = mkdtempSync(join(tmpdir(), "af-reconcile-"));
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
