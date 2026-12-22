// The SDK owns the conversation schema. Fleet versions the surrounding
// command/receipt and tool definitions independently of the model.
import { DatabaseSync } from './durable-sqlite.ts';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { publishRecord, readRecord } from './durable-entry-store.ts';

const definition = { schema: 1, tools: 1, runtime: '1.11.0' };
// Pi 1.6.1 and 1.7.0 use schema 2. Rehearse their upgrade before opening the original.
const compatibleRuntimes: readonly string[] = ['1.6.1', '1.7.0', '1.10.0', definition.runtime];
export function checkStoreDefinition(dir: string, initialize = false) {
	const path = join(dir, 'fleet-format.json');
	let stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat && initialize) {
		publishRecord(path, definition);
		stat = lstatSync(path);
	}
	if (!stat) return; // Fleet v0 snapshot, read without conversion.
	if (
		!stat.isFile() ||
		stat.nlink !== 1 ||
		stat.mode & 0o077 ||
		(process.getuid && stat.uid !== process.getuid())
	)
		throw Error('Invalid Durable store permissions');
	const format = readRecord<typeof definition>(path);
	if (
		format?.schema !== definition.schema ||
		format.tools !== definition.tools ||
		!compatibleRuntimes.includes(format.runtime)
	)
		throw Error('Unsupported Durable store or tool definition');
}

// SDK 1.11.0 has three ordered migrations. This check is also used on a
// passive attachment, where importing or starting the scheduler is forbidden.
export function checkConversationSchema(dir: string) {
	const path = join(dir, 'conversation.sqlite');
	const st = lstatSync(path, { throwIfNoEntry: false });
	if (!st) return;
	if (!st.isFile() || st.nlink !== 1 || st.mode & 0o022 || (process.getuid && st.uid !== process.getuid()))
		throw Error('Invalid Durable database permissions');
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const version = db.prepare('SELECT version FROM durable_schema WHERE singleton=1').get()?.version;
		if (version !== 1 && version !== 2 && version !== 3) throw Error();
		return version;
	} catch {
		throw Error('Unsupported Durable conversation schema');
	} finally {
		db.close();
	}
}

export async function openCompatibleConversation(dir: string) {
	const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
	const { CURRENT_SQLITE_SCHEMA_VERSION } = await import('@earendil-works/pi-durable/storage/sqlite');
	const path = join(dir, 'conversation.sqlite');
	checkStoreDefinition(dir);
	const version = checkConversationSchema(dir);
	if (version !== undefined && version < CURRENT_SQLITE_SCHEMA_VERSION) {
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			const scratch = mkdtempSync(join(dir, '.migration-'));
			try {
				const copy = join(scratch, 'copy.sqlite');
				db.prepare('VACUUM INTO ?').run(copy);
				const storage = await openNodeSqliteStorage(copy);
				const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
				await storage.close(BACKGROUND_CONTEXT);
				const checked = new DatabaseSync(copy, { readOnly: true });
				try {
					if (checked.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
						throw Error('Invalid migration copy');
				} finally {
					checked.close();
				}
			} finally {
				rmSync(scratch, { recursive: true, force: true });
			}
		} finally {
			db.close();
		}
	}
	checkStoreDefinition(dir, true);
	return openNodeSqliteStorage(path);
}
