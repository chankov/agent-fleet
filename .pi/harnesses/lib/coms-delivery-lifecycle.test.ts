import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSQLite } from './sqlite.ts';
import { mkdtempSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { deliveryJournal } from './coms-delivery.ts';

test('upgrade old delivery rows, retain receipts for 30 days, then erase payloads without reopening delivery', (t) => {
	const { DatabaseSync } = loadSQLite();
	const root = mkdtempSync(join(tmpdir(), 'delivery-upgrade-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, 'delivery-v1');
	mkdirSync(dir, { mode: 0o700 });
	const path = join(dir, createHash('sha256').update('project').digest('hex') + '.sqlite');
	const db = new DatabaseSync(path);
	t.after(() => db.close());
	db.exec(
		'CREATE TABLE delivery(id TEXT PRIMARY KEY, owner TEXT NOT NULL, peer TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL, result TEXT)'
	);
	const peer = { session_id: 'a', endpoint: 'b', started_at: 'c' },
		message = { msg_id: 'old', delivery_version: 1, prompt: 'private input' };
	db.prepare('INSERT INTO delivery VALUES(?,?,?,?,?,?)').run(
		'old',
		'owner',
		JSON.stringify(Object.values(peer)),
		JSON.stringify(message),
		'complete',
		JSON.stringify({ response: 'private output', error: null })
	);
	const journal = deliveryJournal(root, 'project');
	assert.equal(journal.admission(peer, message), 'duplicate');
	assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
	assert.equal(journal.observe('owner', 'old')?.response, 'private output');
	db.exec("UPDATE retention SET settled_at=0 WHERE id='old'");
	journal.prepare('owner', peer, { msg_id: 'next', delivery_version: 1 });
	assert.equal(journal.claim(peer, message), 'duplicate');
	assert.equal(journal.observe('owner', 'old')?.error, 'delivery receipt expired');
	assert.match(
		String(db.prepare("SELECT payload FROM delivery WHERE id='old'").get()?.payload),
		/^[a-f0-9]{64}$/
	);
	assert.equal(journal.admission(peer, { ...message, prompt: 'changed' }), 'refused');
	db.exec('PRAGMA user_version=9');
	assert.throws(() => journal.known('old'), /unsupported/i);
	chmodSync(path, 0o666);
	assert.throws(() => journal.known('old'), /private/i);
});
