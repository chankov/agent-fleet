import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, symlinkSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SQLITE_MIGRATIONS } from '@earendil-works/pi-durable/storage/sqlite';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openCompatibleConversation, checkStoreDefinition } from './durable-format.ts';

test('admit the previous SDK schema only after migrating a copy; reject an unsupported tool definition', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'conversation.sqlite');
	const db = new DatabaseSync(file);
	db.exec(
		'CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY, version INTEGER); INSERT INTO durable_schema VALUES(1,1)'
	);
	for (const stmt of SQLITE_MIGRATIONS[0].statements) db.exec(stmt);
	db.close();
	const storage = await openCompatibleConversation(dir);
	await storage.close(BACKGROUND_CONTEXT);
	const next = new DatabaseSync(file, { readOnly: true });
	assert.equal(next.prepare('SELECT version FROM durable_schema').get()?.version, 2);
	next.close();
	writeFileSync(join(dir, 'fleet-format.json'), JSON.stringify({ schema: 1, tools: 999, runtime: '1.7.0' }));
	const bytes = readFileSync(file);
	assert.throws(() => checkStoreDefinition(dir), /unsupported/i);
	await assert.rejects(openCompatibleConversation(dir), /unsupported/i);
	assert.deepEqual(readFileSync(file), bytes);
});

test('a store written by Pi 1.6.1 stays readable; an unknown runtime is refused', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-runtime-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const format = join(dir, 'fleet-format.json');
	writeFileSync(format, JSON.stringify({ schema: 1, tools: 1, runtime: '1.6.1' }), { mode: 0o600 });
	assert.doesNotThrow(() => checkStoreDefinition(dir));
	writeFileSync(format, JSON.stringify({ schema: 1, tools: 1, runtime: '1.5.2' }), { mode: 0o600 });
	assert.throws(() => checkStoreDefinition(dir), /unsupported/i);
});

test('a dangling format or database link cannot redirect initialization', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const name of ['fleet-format.json', 'conversation.sqlite']) {
		const link = join(dir, name);
		symlinkSync(join(dir, 'absent'), link);
		await assert.rejects(openCompatibleConversation(dir), /permissions/);
		rmSync(link);
	}
});

test('failed SDK migration on the copy preserves the original store byte for byte', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-invalid-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'conversation.sqlite');
	const db = new DatabaseSync(file);
	db.exec('CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY, version INTEGER); INSERT INTO durable_schema VALUES(1,1)');
	db.close();
	const original = readFileSync(file);
	await assert.rejects(openCompatibleConversation(dir));
	assert.deepEqual(readFileSync(file), original);
});
