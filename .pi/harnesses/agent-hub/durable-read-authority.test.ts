import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {serveSubmissionRead} from './durable-read-channel.ts';
import { createSubmissionRead } from './durable-session-read.ts';
import { runToolCall } from '@earendil-works/pi-agent-core';
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';

// Positive control for the SDK owner, NOT a substitute for Fleet authorization.
// Hub is loaded as an extension, not the owner returned by createAgentSession.
// Upstream must expose a top-level, session-bound guarded call on its live
// ExtensionContext (revoked on detach), resolving the active wrapped tool and
// original tool_call/tool_result handlers without a parent call or model turn.
test('guarded read requires authority the Pi 1.6.1 Hub extension does not receive', async t => {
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
