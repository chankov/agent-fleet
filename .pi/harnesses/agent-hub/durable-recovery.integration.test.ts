import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cancelPath, digest, durableState, processInstance, publishRecord, stoppedPath, type HubDurableReceipt } from "./durable-entry-store.ts";
import {exercise} from "./durable-entry.fixture.ts";
test('crash before host action: UI remains passive and racing starts execute once', {timeout:60000}, t=>exercise(t,false,'before'));
test('changed worktree fences activation of the original pending command', {timeout:60000}, t=>exercise(t,false,'worktree'));
test('crash after published result: UI and racing starts reuse the receipt', {timeout:60000}, t=>exercise(t,false,'result'));
test("host crash after external commit before receipt: observation is passive and restart cannot replay", {timeout:60000}, t=>exercise(t,false,true));

test('reattached UI sees original pending decision and cancellation fences late approval', {timeout:60000}, t=>exercise(t,false,'decision'));
test('read time budget expires before delayed approval; no protected content delivered', {timeout:90000}, t=>exercise(t,false,'expiry'));
test('Herdr panel observes original decision passively after UI death', {timeout:90000}, t=>exercise(t,false,'panel'));
test('Herdr reads authoritative cancellation while the original UI projection remains', {timeout:90000}, t=>exercise(t,false,'panel-cancel'));
test('after a newer command completes, racing explicit starts of the older command perform no inference or effect', {timeout:60000}, t=>exercise(t,false,'stale'));
test('Fleet submission binding is persisted before the first host action', {timeout:60000}, t=>exercise(t,false,'journal'));
test('recovery refuses a command whose authoritative Fleet journal binding is missing', {timeout:60000}, t=>exercise(t,false,'missing-binding'));
test('cancelling a request stops its owner and fences late approval without replay', {timeout:60000}, t=>exercise(t,false,'request-cancel'));
test('noninteractive just fleet hub print, JSON and piped stdin use the Durable owner', {timeout:90000}, t=>exercise(t,false,'batch'));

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
    expect('stopped', success, phase);
});
