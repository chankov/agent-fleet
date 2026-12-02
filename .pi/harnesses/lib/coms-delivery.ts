// The local endpoints share this owner-private journal. The socket wakes a
// waiting sender; only the journal can settle a versioned message.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';

export type DeliveryPeer = { session_id: string; endpoint: string; started_at: string };
type Message = { msg_id: string; delivery_version?: number };
type Result = { response: unknown; error: string | null };
type Observation = {
	status: 'complete' | 'pending';
	response?: unknown;
	error?: string | null;
	deliveryState?: string;
};

const require = createRequire(import.meta.url);
function epoch(peer: DeliveryPeer) {
	return JSON.stringify([peer.session_id, peer.endpoint, peer.started_at]);
}

export function deliveryJournal(root: string, project: string) {
	const directory = join(root, 'delivery-v1');
	const path = join(directory, createHash('sha256').update(project).digest('hex') + '.sqlite');

	function withDb<T>(run: (db: DatabaseSync) => T, initialize = false): T {
		if (initialize) mkdirSync(directory, { recursive: true, mode: 0o700 });
		const st = lstatSync(directory);
		if (!st.isDirectory() || (process.getuid && (st.uid !== process.getuid() || (st.mode & 0o077) !== 0))) {
			throw Error('coms delivery directory is not private');
		}
		if (existsSync(path) && !lstatSync(path).isFile()) throw Error('invalid coms journal file');
		const db: DatabaseSync = new (require('node:sqlite').DatabaseSync)(path);
		try {
			db.exec('PRAGMA busy_timeout=3000');
			if (initialize)
				db.exec(`CREATE TABLE IF NOT EXISTS delivery (
				id TEXT PRIMARY KEY, owner TEXT NOT NULL, peer TEXT NOT NULL,
				payload TEXT NOT NULL, state TEXT NOT NULL, result TEXT
			); CREATE INDEX IF NOT EXISTS delivery_by_owner ON delivery(owner)`);
			return run(db);
		} finally {
			db.close();
		}
	}

	function admission(peer: DeliveryPeer, message: Message): 'prepared' | 'duplicate' | 'refused' {
		if (message.delivery_version !== 1 || !existsSync(path)) return 'refused';
		return withDb((db) => {
			const row = db
				.prepare('SELECT state FROM delivery WHERE id=? AND peer=? AND payload=?')
				.get(message.msg_id, epoch(peer), JSON.stringify(message));
			if (!row) return 'refused';
			return row.state === 'prepared' ? 'prepared' : 'duplicate';
		});
	}

	return {
		prepare(owner: string, peer: DeliveryPeer, message: Message) {
			withDb(
				(db) =>
					db
						.prepare("INSERT INTO delivery VALUES(?,?,?,?,'prepared',NULL)")
						.run(message.msg_id, owner, epoch(peer), JSON.stringify(message)),
				true
			);
		},
		known(id: string) {
			return existsSync(path) && withDb((db) => !!db.prepare('SELECT 1 FROM delivery WHERE id=?').get(id));
		},
		admission,
		claim(peer: DeliveryPeer, message: Message): 'claimed' | 'duplicate' | 'refused' {
			if (message.delivery_version !== 1 || !existsSync(path)) return 'refused';
			const claimed = withDb(
				(db) =>
					db
						.prepare(
							`UPDATE delivery SET state='claimed'
				WHERE id=? AND peer=? AND payload=? AND state='prepared'`
						)
						.run(message.msg_id, epoch(peer), JSON.stringify(message)).changes
			);
			if (claimed) return 'claimed';
			return admission(peer, message) === 'duplicate' ? 'duplicate' : 'refused';
		},
		finish(peer: DeliveryPeer, id: string, result: Result) {
			return withDb(
				(db) =>
					!!db
						.prepare(
							"UPDATE delivery SET state='complete',result=? WHERE id=? AND peer=? AND state IN ('claimed','stop_requested')"
						)
						.run(JSON.stringify(result), id, epoch(peer)).changes
			);
		},
		cancel(owner: string, id: string, recordStop = false) {
			// A claimed turn may already be visible externally. Leave its receipt open.
			return withDb((db) => {
				const cancelled = db
					.prepare("UPDATE delivery SET state='cancelled' WHERE id=? AND owner=? AND state='prepared'")
					.run(id, owner).changes;
				if (!cancelled && recordStop)
					db.prepare(
						"UPDATE delivery SET state='stop_requested' WHERE id=? AND owner=? AND state='claimed'"
					).run(id, owner);
				return !!cancelled;
			});
		},
		observe(owner: string, id: string): Observation | undefined {
			if (!existsSync(path)) return;
			return withDb((db) => {
				const row = db.prepare('SELECT state,result FROM delivery WHERE owner=? AND id=?').get(owner, id);
				if (!row) return;
				if (row.state === 'complete') return { status: 'complete', ...JSON.parse(String(row.result)) };
				if (row.state === 'cancelled') return { status: 'complete', error: 'cancelled before submission' };
				return { status: 'pending', deliveryState: String(row.state) };
			});
		},
		recent(owner: string) {
			if (!existsSync(path)) return [];
			return withDb((db) =>
				db
					.prepare('SELECT id,state FROM delivery WHERE owner=? ORDER BY rowid DESC LIMIT 20')
					.all(owner)
					.map((row) => ({ id: String(row.id), state: String(row.state) }))
			);
		},
		prepared(owner: string) {
			if (!existsSync(path)) return [];
			return withDb((db) =>
				db
					.prepare("SELECT peer,payload FROM delivery WHERE owner=? AND state='prepared' ORDER BY rowid")
					.all(owner)
					.map((row) => ({
						epoch: JSON.parse(String(row.peer)) as [string, string, string],
						message: JSON.parse(String(row.payload)),
					}))
			);
		},
	};
}
