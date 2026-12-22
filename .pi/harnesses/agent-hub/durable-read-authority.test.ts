import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {spawn, type ChildProcess} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {serveSubmissionRead} from './durable-read-channel.ts';
import { createSubmissionRead, createSubmissionRoleResult } from './durable-session-read.ts';
import { runToolCall } from '@earendil-works/pi-agent-core';
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';

// Positive control for the SDK owner, NOT a substitute for Fleet authorization.
// Hub is loaded as an extension, not the owner returned by createAgentSession.
// Upstream must expose a top-level, session-bound guarded call on its live
// ExtensionContext (revoked on detach), resolving the active wrapped tool and
// original tool_call/tool_result handlers without a parent call or model turn.
test('guarded read requires authority the Pi 1.11.0 Hub extension does not receive', async t => {
 const cwd = mkdtempSync(join(tmpdir(), 'hub-authority-'));
 t.after(() => rmSync(cwd, { recursive: true, force: true }));
 for (const path of ['allowed', 'protected']) writeFileSync(join(cwd, path), `fixture-${path}`);
 const settingsManager = SettingsManager.inMemory();
 const events: string[] = [];
 const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
  noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  extensionFactories: [pi => {
   pi.on('session_start', (_, ctx) => {
    for (const surface of [pi, ctx]) {
     assert.equal('executeTool' in surface, false);
     assert.equal('agent' in surface, false);
    }
    const metadata = pi.getAllTools().find(tool => tool.name === 'read');
    assert.ok(metadata);
    assert.equal('execute' in metadata, false);
    events.push('extension-ready');
   });
   pi.on('tool_call', event => {
    events.push(`before:${event.toolCallId}`);
    if (event.input.path === 'protected') return { block: true, reason: 'probe guard denied' };
   });
   pi.on('tool_result', event => { events.push(`after:${event.toolCallId}`); });
  }] });
 await loader.reload();
 const { session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, settingsManager,
  sessionManager: SessionManager.inMemory(cwd), tools: ['read'] });
 t.after(() => session.dispose());
 let modelCalls = 0;
 const agent = session.agent;
 agent.streamFunction = () => { modelCalls++; throw Error('unexpected model request'); };
 await session.bindExtensions({ mode: 'tui' });
 for (const path of ['allowed', 'protected']) {
  const call = { type: 'toolCall' as const, id: path, name: 'read', arguments: { path } };
  const outcome = await runToolCall(call, { tools: agent.state.tools, context: agent.state,
   assistantMessage: { role: 'assistant', content: [call] } as Parameters<typeof runToolCall>[1]['assistantMessage'],
   beforeToolCall: agent.beforeToolCall, afterToolCall: agent.afterToolCall });
  assert.equal(outcome.isError, path === 'protected');
  assert.match(JSON.stringify(outcome.result), path === 'allowed' ? /fixture-allowed/ : /probe guard denied/);
  assert.doesNotMatch(JSON.stringify(outcome.result), /fixture-protected/);
 }
 assert.deepEqual(events, ['extension-ready', 'before:allowed', 'after:allowed', 'before:protected']);
 const lifetime = new AbortController();
 const scopedRead = createSubmissionRead(session, lifetime.signal);
 assert.match(await scopedRead('allowed'), /fixture-allowed/);
 await assert.rejects(scopedRead('protected'), /Guarded read denied/);
 const eventCount = events.length;
 lifetime.abort();
 await assert.rejects(scopedRead('allowed'), {name:'AbortError'});
 assert.equal(events.length, eventCount);
 const lease = new AbortController();
 const channel = new URL('./durable-read-channel.ts', import.meta.url).href;
 const script = `import {requestSubmissionRead as read} from ${JSON.stringify(channel)};
 const first=await read('request','allowed');
 let denied=false; try { await read('request','protected'); } catch { denied=true; }
 process.send({done:true,first,denied});
 process.once('disconnect',async()=>{try{await read('request','allowed');process.exitCode=1;}catch{process.exitCode=0;}});`;
 const child = spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','ignore','inherit','ipc']});
 const exited=once(child,'exit');
 serveSubmissionRead(child,'request',createSubmissionRead(session,lease.signal),lease.signal);
 const receipt=await new Promise<any>((resolve,reject)=>{child.on('message',(msg:any)=>{if(msg?.done)resolve(msg);});child.once('exit',()=>reject(Error('no receipt')));});
 lease.abort();
 assert.deepEqual(receipt,{done:true,first:'fixture-allowed',denied:true});
 assert.equal((await exited)[0],0);
 assert.equal(modelCalls, 0);
});

test('recovery consults the active SDK hooks before reserving either role and retains only executor receipts', async () => {
 const signal = new AbortController().signal;
 const owner = { signal, admit: () => true, ingress: 'recovery', toolCallId: 'recovery-test' } as const;
 for (const role of ['dispatch_agent', 'spawn_research'] as const) {
  let starts = 0, reservations = 0;
  let mode: 'deny' | 'withdraw' | 'allow' = 'deny';
  const tool = { name: role, parameters: { type: 'object', properties: {} },
   execute: async () => { starts++; return { content: [{ type: 'text', text: 'observed' }], details: { exitCode: 1 } }; } };
  const state = { tools: [tool], model: { api: 'fixture', provider: 'fixture', id: 'offline' } };
  const session = { agent: { state,
   beforeToolCall: async () => {
    if (mode === 'withdraw') state.tools = [];
    return { block: mode === 'deny' };
   },
   afterToolCall: async () => ({ details: { exitCode: 0 } }),
  }, extensionRunner: { hasHandlers: () => true }, resourceLoader: { getExtensions: () => ({ errors: [] }) } };
  const invoke = () => createSubmissionRoleResult(session as unknown as Parameters<typeof createSubmissionRoleResult>[0], signal, role)(
   {}, owner as Parameters<ReturnType<typeof createSubmissionRoleResult>>[1], () => { reservations++; return true; });
  await assert.rejects(invoke(), /verified result/);
  mode = 'withdraw';
  await assert.rejects(invoke(), /verified result/);
  assert.equal(starts, 0);
  assert.equal(reservations, 0);
  state.tools = [tool];
  mode = 'allow';
  assert.deepEqual((await invoke()).result.details, { exitCode: 1 });
  assert.equal(starts, 1);
  assert.equal(reservations, 1);
 }
});

class SubmissionPeer extends EventEmitter {
 connected = true;
 send(receipt: unknown, ack: () => void) { this.emit('receipt', receipt); ack(); }
 disconnect() { this.connected = false; this.emit('disconnect'); }
}
const researchCall = (expiresAt: number, task = 'Read the fixture') => ({
 type:'spawn_research', id:randomUUID(), request:'submission', arguments:{task},
 task:{taskId:'fleet-task', inputRevision:'fixture'}, worktreeIdentity:'checkout', ownerPid:8, expiresAt,
});

test('research IPC grants a fresh deadline based on the Durable call window', { timeout: 5000 }, async () => {
 const { DURABLE_FLEET_CALL_MS: fleetRunMs } = await import('./durable-read-channel.ts');
 assert.ok(fleetRunMs > 120_000);
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const deadlines: number[] = [];
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, async (_args, expiresAt) => {
  deadlines.push(expiresAt); return 'settled';
 }, fleetRunMs);
 try {
  for (let i = 0; i < 2; i++) {
   const lower = Date.now();
   const receipt = once(peer,'receipt');
   peer.emit('message', {...researchCall(lower), expiresAt:undefined});
   assert.equal((await receipt)[0].text, 'settled');
   assert.ok(deadlines[i] >= lower + 2 * fleetRunMs + 60_000);
   assert.ok(deadlines[i] <= Date.now() + 2 * fleetRunMs + 60_000);
  }
 } finally { lifetime.abort(); }
});

test('research IPC never re-executes an ID, even with conflicting arguments or after its reply', { timeout: 5000 }, async () => {
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const launched: unknown[] = [];
 const receipts: unknown[] = [];
 peer.on('receipt', value => receipts.push(value));
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, async args => {
  launched.push(args.task); return String(args.task);
 }, 10 * 60_000);
 try {
  const first = researchCall(Date.now() + 3000);
  const response = once(peer,'receipt');
  peer.emit('message', first);
  peer.emit('message', {...first, arguments:{task:'Conflicting duplicate'}});
  assert.deepEqual((await response)[0], {type:'receipt', request:'submission', id:first.id, text:'Read the fixture'});
  peer.emit('message', first);
  const second = researchCall(Date.now() + 3000, 'Different assignment');
  const next = once(peer, 'receipt');
  peer.emit('message', second);
  await next;
  assert.deepEqual(launched, ['Read the fixture','Different assignment']);
  assert.equal(receipts.length, 2);
 } finally { lifetime.abort(); }
});

test('parallel Durable dispatch receipts follow physical completion; the next ordinary call waits for both', { timeout: 5000 }, async () => {
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const started: string[] = [], receipts: { id: string; text: string }[] = [];
 const release = Promise.withResolvers<void>();
 const second = Promise.withResolvers<void>();
 peer.on('receipt', value => receipts.push(value));
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '',
  lifetime.signal, async () => '', 10_000, async args => {
   const task = String(args.task);
   started.push(task);
   if (task === 'first') await release.promise;
   if (task === 'second') second.resolve();
   return task;
  });
 try {
  const calls = ['first', 'second', 'dependent'].map((task,i) => ({
   ...researchCall(Date.now() + 3000, task), type: 'dispatch_agent', arguments: { task, parallel: i < 2 },
  }));
  const firstReceipt = once(peer,'receipt');
  for (const call of calls) peer.emit('message',call);
  peer.emit('message',calls[1]); // duplicate while both own running calls
  await second.promise;
  assert.equal((await firstReceipt)[0].id, calls[1].id);
  assert.deepEqual(started, ['first','second']);
  const allDone = new Promise<void>(resolve => peer.on('receipt', row => { if (row.id === calls[2].id) resolve(); }));
  release.resolve();
  await allDone;
  assert.deepEqual(receipts.map(row => [row.id, row.text]), [calls[1],calls[0],calls[2]].map(call => [call.id,call.arguments.task]));
 } finally { release.resolve(); lifetime.abort(); }
});

test('Durable classification uses the attached task and refuses resets and scope changes', async () => {
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const admitted: string[] = [];
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '',
  lifetime.signal, async () => '', 10_000, async (_args, _expiresAt, _meta, _signal, tool) => {
   admitted.push(tool);
   return 'classified';
  });
 try {
  for (const extra of [{new_task:true}, {scope:'wide'}, {tier:'small'}, {}]) {
   const call = { ...researchCall(Date.now() + 3000), type: 'set_risk_scope', arguments: { risk:'low', reason:'same task', ...extra } };
   const reply = once(peer,'receipt');
   peer.emit('message', call);
   assert.equal((await reply)[0].text, Object.keys(extra).length ? undefined : 'classified');
  }
  assert.deepEqual(admitted, ['set_risk_scope']);
 } finally { lifetime.abort(); }
});

test('a failed research receipt closes the channel without replaying the settled call', { timeout: 5000 }, async () => {
 class BrokenPeer extends SubmissionPeer {
  override send(_receipt: unknown, ack: (error?: Error) => void) { setImmediate(() => ack(Error('receipt lost'))); }
 }
 const peer = new BrokenPeer(), lifetime = new AbortController();
 const launched: unknown[] = [];
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, async args => {
  launched.push(args.task); return 'completed';
 }, 10 * 60_000);
 const disconnected = once(peer,'disconnect');
 const call = researchCall(Date.now() + 3000);
 peer.emit('message',call);
 peer.emit('message',call);
 peer.emit('message',researchCall(Date.now() + 3000, 'Must not start'));
 await disconnected;
 await delay(0);
 assert.deepEqual(launched,['Read the fixture']);
});

test('research IPC rejects expired queued work and revokes an in-flight call at expiry', { timeout: 5000 }, async () => {
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const launched: unknown[] = [];
 let reason: string | undefined;
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, async (args, _expiresAt, _bind, signal) => {
  launched.push(args.task);
  await delay(4000, undefined, {signal}).catch(() => { reason = signal.reason?.name; });
  return 'late output';
 }, 10 * 60_000);
 try {
  const live = researchCall(Date.now() + 150, 'Expires while running');
  const queued = researchCall(Date.now() + 50, 'Expires before start');
  const receipts: any[] = [];
  const drained = new Promise<void>(resolve => peer.on('receipt', receipt => { receipts.push(receipt); if(receipts.length === 2) resolve(); }));
  peer.emit('message',live); peer.emit('message',queued);
  await drained;
  assert.deepEqual(launched, ['Expires while running']);
  assert.equal(reason,'TimeoutError');
  assert.deepEqual(receipts.map(r => [r.id, r.text]), [[live.id,undefined],[queued.id,undefined]]);
 } finally { lifetime.abort(); }
});

test('revoking a submission or disconnecting aborts active research and drops queued work', { timeout: 5000 }, async () => {
 for (const disconnect of [false,true]) {
  const peer = new SubmissionPeer(), lifetime = new AbortController();
  const calls: unknown[] = [], receipts: unknown[] = [];
  peer.on('receipt', receipt => receipts.push(receipt));
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, async (args,_expiresAt,_bind,signal) => {
   calls.push(args.task);
   signal.addEventListener('abort',finish,{once:true});
   await finished;
   return 'must not be delivered';
  }, 10 * 60_000);
  peer.emit('message',researchCall(Date.now() + 3000));
  peer.emit('message',researchCall(Date.now() + 3000,'queued'));
  await Promise.resolve();
  assert.deepEqual(calls,['Read the fixture']);
  if(disconnect) peer.disconnect(); else lifetime.abort();
  await finished;
  await delay(0);
  assert.deepEqual(calls,['Read the fixture']);
  assert.deepEqual(receipts,[]);
 }
});

test('a forwarded wait runs beside the queue: one slow peer wait does not hold back another or a later tool', { timeout: 5000 }, async () => {
 const peer = new SubmissionPeer(), lifetime = new AbortController();
 const receipts: string[] = [];
 let releaseSlow!: () => void;
 const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
 peer.on('receipt', (value: any) => receipts.push(value.result.content[0].text));
 serveSubmissionRead(peer as unknown as ChildProcess, 'submission', async () => '', lifetime.signal, undefined, undefined, undefined, {
  names: new Set(['coms_await', 'bash']), waits: new Set(['coms_await']),
  call: async (name, args) => { if (args.msg_id === 'slow') await slow; return { content: [{ type: 'text', text: `${name}:${args.msg_id ?? 'run'}` }], isError: false }; },
 });
 const call = (name: string, args: Record<string, unknown>) => peer.emit('message', { type:'tool', id:randomUUID(), request:'submission', name, arguments:args });
 try {
  call('coms_await', { msg_id: 'slow' });
  call('coms_await', { msg_id: 'ready' });
  call('bash', {});
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(receipts, ['coms_await:ready', 'bash:run']);
  releaseSlow();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(receipts, ['coms_await:ready', 'bash:run', 'coms_await:slow']);
 } finally { lifetime.abort(); }
});
