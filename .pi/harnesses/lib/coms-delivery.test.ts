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
