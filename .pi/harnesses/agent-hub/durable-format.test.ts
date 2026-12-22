import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, symlinkSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from './durable-sqlite.ts';
import { SQLITE_MIGRATIONS } from '@earendil-works/pi-durable/storage/sqlite';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openCompatibleConversation, checkConversationSchema, checkStoreDefinition } from './durable-format.ts';

test('loading Durable storage only silences the SQLite experimental notice', () => {
	const entry = new URL('./durable-entry-store.ts', import.meta.url);
	const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
		const original = process.emitWarning;
		await import(${JSON.stringify(entry.href)});
		if (process.emitWarning !== original) throw Error('warning handler changed');
		process.emitWarning('unrelated notice', 'ExperimentalWarning');
	`], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '0' } });
	assert.equal(child.status, 0, child.stderr);
	assert.match(child.stderr, /ExperimentalWarning: unrelated notice/);
	assert.doesNotMatch(child.stderr, /ExperimentalWarning: SQLite/);
});

for (const version of [1, 2]) test(`upgrade schema ${version} and reopen it, rejecting unsupported tool definitions`, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'conversation.sqlite');
	const db = new DatabaseSync(file);
	db.exec(
		`CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY, version INTEGER); INSERT INTO durable_schema VALUES(1,${version})`
	);
	for (const migration of SQLITE_MIGRATIONS.slice(0, version)) {
		for (const stmt of migration.statements) db.exec(stmt);
	}
	db.exec(`INSERT INTO documents (kind, family, key_value, scope_kind, owner_id, created_at, record)
		VALUES ('"note"', 0, '"saved-key"', 'session', 1, 0, '{}')`);
	if (version === 2) {
		writeFileSync(join(dir, 'fleet-format.json'), JSON.stringify({ schema: 1, tools: 1, runtime: '1.7.0' }), { mode: 0o600 });
	}
	db.close();
	const storage = await openCompatibleConversation(dir);
	await storage.close(BACKGROUND_CONTEXT);
	if (version === 1) assert.equal(JSON.parse(readFileSync(join(dir, 'fleet-format.json'), 'utf8')).runtime, '1.11.0');
	assert.equal(checkConversationSchema(dir), 3);
	const reopened = await openCompatibleConversation(dir);
	await reopened.close(BACKGROUND_CONTEXT);
	const next = new DatabaseSync(file, { readOnly: true });
	try {
		assert.equal(next.prepare("SELECT key_value FROM documents WHERE kind = 'note'").get()?.key_value, 'saved-key');
	} finally {
		next.close();
	}
	writeFileSync(join(dir, 'fleet-format.json'), JSON.stringify({ schema: 1, tools: 999, runtime: '1.7.0' }));
	const bytes = readFileSync(file);
	assert.throws(() => checkStoreDefinition(dir), /unsupported/i);
	await assert.rejects(openCompatibleConversation(dir), /unsupported/i);
	assert.deepEqual(readFileSync(file), bytes);
});

for (const runtime of ['1.6.1', '1.10.0']) test(`a store written by Pi ${runtime} stays readable; an unknown runtime is refused`, (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'af-format-runtime-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const format = join(dir, 'fleet-format.json');
	writeFileSync(format, JSON.stringify({ schema: 1, tools: 1, runtime }), { mode: 0o600 });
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
