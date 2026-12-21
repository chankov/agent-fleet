// The local endpoints share this owner-private journal. The socket wakes a
// waiting sender; only the journal can settle a versioned message.
import { createHash } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	existsSync,
	lstatSync,
	realpathSync,
	statSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { loadSQLite } from './sqlite.ts';
import type { DatabaseSync } from 'node:sqlite';

export type DeliveryPeer = { session_id: string; endpoint: string; started_at: string; delivery_binding?: string };
type Message = { msg_id: string; delivery_version?: number; delivery_binding?: string };
export type PeerRequest = { name: string; task: string; request: string };
export type PeerReceipt = PeerRequest & {
 id: string; session: string; startedAt: string;
 status: 'pending' | 'received' | 'shown' | 'error';
 shown: boolean;
};
type Result = { response: unknown; error: string | null };
type Observation = {
	status: 'complete' | 'pending';
	response?: unknown;
	error?: string | null;
	deliveryState?: string;
};

const payloadDigest = (value: string) => createHash('sha256').update(value).digest('hex');
function epoch(peer: DeliveryPeer) {
	return JSON.stringify([peer.session_id, peer.endpoint, peer.started_at]);
}

// A prepared delivery may move only between registrations of the same logical
// session and authority. A receipt-only bridge can prove an already-ended turn,
// but its pane identity cannot authorize a new submission.
export function deliveryBinding(kind: 'pi' | 'claude', cwd: string, session: string, model: string, readOnly: boolean, receiptOnly = false) {
	const root = realpathSync(cwd);
	const stat = statSync(root, { bigint:true });
	return (receiptOnly ? 'receipt:' : 'session:') + payloadDigest(JSON.stringify([kind, root, String(stat.dev), String(stat.ino), session, model, readOnly]));
}

// Keep the v0 six-column wire table readable by already-running peers.
function migrate(db: DatabaseSync) {
	db.exec('BEGIN IMMEDIATE');
	try {
		const version = db.prepare('PRAGMA user_version').get()?.user_version;
		if (version === 0) {
			db.exec(`CREATE TABLE IF NOT EXISTS delivery (id TEXT PRIMARY KEY,owner TEXT NOT NULL,peer TEXT NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL,result TEXT);
				CREATE INDEX IF NOT EXISTS delivery_by_owner ON delivery(owner)`);
			const columns = db
				.prepare('PRAGMA table_info(delivery)')
				.all()
				.map((row) => row.name);
			if (
				columns.join(',') !== 'id,owner,peer,payload,state,result' ||
				db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
			)
				throw Error('unsupported coms journal layout');
			db.exec(`CREATE TABLE retention(id TEXT PRIMARY KEY, settled_at INTEGER NOT NULL);
				CREATE INDEX retention_by_time ON retention(settled_at);
				INSERT INTO retention SELECT id,unixepoch()*1000 FROM delivery WHERE state IN ('complete','cancelled');
				CREATE TRIGGER retain_settled AFTER UPDATE OF state ON delivery WHEN NEW.state IN ('complete','cancelled')
				BEGIN INSERT OR IGNORE INTO retention VALUES(NEW.id,unixepoch()*1000); END;
				PRAGMA user_version=1`);
		}
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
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
		if (initialize && !existsSync(path)) {
			try {
				closeSync(openSync(path, 'wx', 0o600));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
			}
		}
		const file = lstatSync(path);
		if (
			!file.isFile() ||
			file.nlink !== 1 ||
			(process.getuid && file.uid !== process.getuid()) ||
			file.mode & 0o022
		)
			throw Error('coms journal must be private');
		if (file.mode & 0o077) chmodSync(path, 0o600); // v0 relied on the private enclosing directory.
		const SQLite = loadSQLite().DatabaseSync;
		const db: DatabaseSync = new SQLite(path);
		try {
			db.exec('PRAGMA busy_timeout=3000');
			const version = () => db.prepare('PRAGMA user_version').get()?.user_version;
			if (version() === 0) {
				const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='delivery'").get();
				if (exists) {
					const scratch = mkdtempSync(join(directory, '.check-'));
					try {
						const copy = join(scratch, 'journal.db');
						db.prepare('VACUUM INTO ?').run(copy);
						const probe: DatabaseSync = new SQLite(copy);
						try {
							migrate(probe);
						} finally {
							probe.close();
						}
					} finally {
						rmSync(scratch, { recursive: true, force: true });
					}
				}
				migrate(db);
			}
			if (version() !== 1) throw Error('unsupported coms journal version');
			if (initialize) {
				db.function('delivery_digest', (value) => payloadDigest(String(value)));
				db.prepare(
					"UPDATE delivery SET payload=delivery_digest(payload),result=NULL,state='expired' WHERE id IN (SELECT id FROM retention WHERE settled_at < ?) AND state IN ('complete','cancelled')"
				).run(Date.now() - 30 * 86400_000);
			}

			return run(db);
		} finally {
			db.close();
		}
	}

	function admission(peer: DeliveryPeer, message: Message): 'prepared' | 'duplicate' | 'refused' {
		if (message.delivery_version !== 1 || (message.delivery_binding && message.delivery_binding !== peer.delivery_binding) || !existsSync(path)) return 'refused';
		return withDb((db) => {
			const row = db
				.prepare(
					"SELECT state FROM delivery WHERE id=? AND peer=? AND (payload=? OR (state='expired' AND payload=?))"
				)
				.get(message.msg_id, epoch(peer), JSON.stringify(message), payloadDigest(JSON.stringify(message)));
			if (!row) return 'refused';
			return row.state === 'prepared' ? 'prepared' : 'duplicate';
		});
	}

	return {
		prepare(owner: string, peer: DeliveryPeer, message: Message, direct?: PeerRequest) {
			withDb(db => {
				// Local metadata only. Never change the delivery envelope or duplicate its result.
				db.exec('BEGIN IMMEDIATE');
				try {
					db.prepare("INSERT INTO delivery VALUES(?,?,?,?,'prepared',NULL)")
						.run(message.msg_id, owner, epoch(peer), JSON.stringify(message));
					if (direct) {
						db.exec('CREATE TABLE IF NOT EXISTS peer_result(id TEXT PRIMARY KEY, name TEXT NOT NULL, task TEXT NOT NULL, request TEXT NOT NULL, shown_at INTEGER)');
						db.prepare('INSERT INTO peer_result(id,name,task,request) VALUES(?,?,?,?)')
							.run(message.msg_id, direct.name, direct.task, direct.request);
					}
					db.exec('COMMIT');
				} catch (error) { db.exec('ROLLBACK'); throw error; }
			}, true);
		},
		peerResults(owner: string, unseenOnly = false): PeerReceipt[] {
			if (!existsSync(path)) return [];
			return withDb(db => {
				if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='peer_result'").get()) return [];
				const rows = db.prepare(`SELECT d.id,d.peer,d.state,r.name,r.task,r.request,r.shown_at,
					CASE WHEN d.state='complete' THEN json_extract(d.result,'$.error') IS NOT NULL ELSE 0 END AS failed
					FROM delivery d JOIN peer_result r ON r.id=d.id
					WHERE d.owner=? ${unseenOnly ? 'AND r.shown_at IS NULL' : ''} ORDER BY d.rowid DESC`).all(owner);
				return rows.map(row => {
					const [session,,startedAt] = JSON.parse(String(row.peer));
					const shown = row.shown_at !== null;
					return { id:String(row.id), name:String(row.name), task:String(row.task), request:String(row.request),
						session, startedAt, shown,
						status: row.failed || row.state==='cancelled' || row.state==='expired' ? 'error'
							: row.state !== 'complete' ? 'pending' : shown ? 'shown' : 'received' };
				});
			});
		},
		publishOnce(owner: string, id: string, display: () => void) {
			if (!existsSync(path)) return false;
			return withDb(db => {
				// Two attached windows can both have read the same unseen row. Only the
				// winner publishes. Do not commit the marker if synchronous display fails.
				db.exec('BEGIN IMMEDIATE');
				try {
					const claimed = db.prepare(`UPDATE peer_result SET shown_at=? WHERE id=? AND shown_at IS NULL
						AND EXISTS (SELECT 1 FROM delivery d WHERE d.id=peer_result.id AND d.owner=? AND d.state IN ('complete','cancelled','expired'))`)
						.run(Date.now(),id,owner).changes;
					if (claimed) display();
					db.exec('COMMIT');
					return !!claimed;
				} catch (error) { db.exec('ROLLBACK'); throw error; }
			});
		},
		rebindPrepared(owner:string, message:Message, previous: readonly string[], successor:DeliveryPeer) {
			if (!message.delivery_binding?.startsWith('session:') || successor.delivery_binding !== message.delivery_binding) return false;
			return withDb(db => !!db.prepare("UPDATE delivery SET peer=? WHERE owner=? AND id=? AND peer=? AND payload=? AND state='prepared'")
				.run(epoch(successor),owner,message.msg_id,JSON.stringify(previous),JSON.stringify(message)).changes);
		},
		// Read only the original wire record for the exact turn proven by local
		// history. Old records without a binding have no transferable authority.
		claimedMessage(peer:DeliveryPeer, id:string): Message | undefined {
			if (!peer.delivery_binding || !existsSync(path)) return;
			return withDb(db => {
				const row = db.prepare("SELECT payload FROM delivery WHERE id=? AND state IN ('claimed','stop_requested')").get(id);
				if (!row) return;
				const message = JSON.parse(String(row.payload)) as Message;
				return message.delivery_binding === peer.delivery_binding ? message : undefined;
			});
		},
		finishRecovered(peer:DeliveryPeer, message:Message, result:Result) {
			if (!peer.delivery_binding || message.delivery_binding !== peer.delivery_binding) return false;
			return withDb(db => !!db.prepare("UPDATE delivery SET peer=?,state='complete',result=? WHERE id=? AND payload=? AND state IN ('claimed','stop_requested')")
				.run(epoch(peer),JSON.stringify(result),message.msg_id,JSON.stringify(message)).changes);
		},
		known(id: string) {
			return existsSync(path) && withDb((db) => !!db.prepare('SELECT 1 FROM delivery WHERE id=?').get(id));
		},
		admission,
		claim(peer: DeliveryPeer, message: Message): 'claimed' | 'duplicate' | 'refused' {
			if (message.delivery_version !== 1 || (message.delivery_binding && message.delivery_binding !== peer.delivery_binding) || !existsSync(path)) return 'refused';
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
				if (row.state === 'expired') return { status: 'complete', error: 'delivery receipt expired' };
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
