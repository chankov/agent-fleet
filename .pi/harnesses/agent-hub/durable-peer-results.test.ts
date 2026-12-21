import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliveryJournal } from '../lib/coms-delivery.ts';
import { lookupPeerResult, publishPeerResults } from './durable-peer-results.ts';

test('interrupted publication retries once, resolves full receipt after restart and separates internal and external work', t => {
	const root = mkdtempSync(join(tmpdir(), 'peer-results-'));
	t.after(() => rmSync(root, {recursive:true,force:true}));
	const peer = { session_id:'epoch', endpoint:'socket', started_at:'now' };
	const journal = () => deliveryJournal(root,'project');
	const inbox = {
		list: (unseen=false) => journal().peerResults('owner',unseen),
		read: (id:string) => journal().observe('owner',id),
		publish: (id:string, display:()=>void) => journal().publishOnce('owner',id,display),
	};
	const start = (id:string) => {
		const message = {msg_id:id,delivery_version:1};
		journal().prepare('owner',peer,message,{name:'claude-reviewer',task:'task',request:id});
		journal().claim(peer,message);
	};
	start('first');
	assert.equal(publishPeerResults(inbox,()=>assert.fail()),true);
	assert.match(lookupPeerResult(inbox,{peer:'claude-reviewer'}),/pending/);
	journal().finish(peer,'first',{response:'external '.repeat(100)+'end-marker',error:null});
	assert.throws(()=>publishPeerResults(inbox,()=>{throw Error('detached');}),/detached/);
	assert.equal(inbox.list()[0].status,'received');
	const messages:string[]=[];
	const show = (text:string) => { messages.push(text); };
	const stale = inbox.list(true);
	assert.equal(publishPeerResults(inbox,show),false);
	publishPeerResults({...inbox,list:()=>stale},show);
	publishPeerResults(inbox,show);
	assert.equal(messages.length,1);
	assert.doesNotMatch(messages[0],/end-marker/);
	assert.match(lookupPeerResult(inbox,{peer:'claude-reviewer'}),/end-marker/);
	assert.match(lookupPeerResult(inbox,{peer:'reviewer'}),/No saved/);
	start('second');
	start('still-pending');
	journal().finish(peer,'second',{response:null,error:'declined'});
	assert.equal(publishPeerResults(inbox,show),true);
	assert.equal(messages.length,2);
	assert.match(messages[1],/Error: declined/);
	assert.match(lookupPeerResult(inbox,{peer:'claude-reviewer'}),/Select one msg_id/);
	assert.match(lookupPeerResult(inbox,{msg_id:'first'}),/end-marker/);
	assert.doesNotMatch(lookupPeerResult(inbox,{msg_id:'first',peer:'x'}),/end-marker/);
});
