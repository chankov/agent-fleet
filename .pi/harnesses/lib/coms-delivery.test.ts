import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliveryJournal } from './coms-delivery.ts';

test('a peer claims once, returns while the Hub is down, and a reopened sender observes the original result', (t) => {
	const root = mkdtempSync(join(tmpdir(), 'coms-delivery-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const peer = { session_id: 'peer-A', endpoint: 'socket-A', started_at: 'epoch-A' };
	const envelope = { msg_id: 'one', prompt: 'hello', delivery_version: 1 };
	const journal = () => deliveryJournal(root, 'project');
	journal().prepare('owner', peer, envelope);
	assert.equal(journal().claim({ ...peer, session_id: 'replacement' }, envelope), 'refused');
	assert.equal(journal().claim(peer, { ...envelope, prompt: 'different' }), 'refused');
	assert.equal(journal().claim(peer, envelope), 'claimed');
	assert.equal(journal().claim(peer, envelope), 'duplicate');
	assert.equal(journal().observe('another', 'one'), undefined);
	assert.equal(journal().cancel('owner', 'one', true), false);
	assert.equal(journal().observe('owner', 'one')?.deliveryState, 'stop_requested');
	assert.equal(journal().claim(peer, envelope), 'duplicate');
	journal().finish(peer, 'one', { response: 'done', error: null });
	assert.deepEqual(journal().observe('owner', 'one'), { status: 'complete', response: 'done', error: null });
});

test('direct replies belong to one Durable session and retain their task across recovery', t => {
 const root = mkdtempSync(join(tmpdir(), 'coms-results-'));
 t.after(() => rmSync(root, {recursive:true, force:true}));
 const open = () => deliveryJournal(root,'project');
 const peer = {session_id:'session', endpoint:'socket', started_at:'now'};
 const envelope = {msg_id:'one',delivery_version:1};
 open().prepare('owner',peer,envelope,{name:'claude-reviewer',task:'original',request:'r'});
 assert.equal(open().peerResults('owner')[0].status,'pending');
 assert.equal(open().publishOnce('owner','one',()=>assert.fail()),false);
 open().claim(peer,envelope);
 open().finish(peer,'one',{response:'report',error:null});
 assert.deepEqual(open().peerResults('another'),[]);
 assert.deepEqual(deliveryJournal(root,'other').peerResults('owner'),[]);
 assert.equal(open().publishOnce('another','one',()=>assert.fail()),false);
 const [row] = open().peerResults('owner');
 assert.deepEqual([row.id,row.name,row.task,row.request,row.status,row.session,row.startedAt],['one','claude-reviewer','original','r','received','session','now']);
 assert.equal(open().publishOnce('owner','one',()=>{}),true);
 assert.equal(open().publishOnce('owner','one',()=>assert.fail()),false);
 assert.equal(open().peerResults('owner')[0].status,'shown');
 assert.deepEqual(open().peerResults('owner',true),[]);
 assert.equal(open().observe('owner','one')?.response,'report');
});
