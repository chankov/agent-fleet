import type { OperatorContext } from "./durable-context.ts";
import { DatabaseSync } from "./durable-sqlite.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ModelThinkingLevel, UserMessage, Usage } from "@earendil-works/pi-ai";
import type { UsageState } from "@earendil-works/pi-durable";
import type { ActivitySummary } from "./durable-live.ts";

export interface HubDurableCommand {
	peerTools?: boolean;
	requestId: string;
	journalSessionId?: string;
	fleetJournalFile?: string;
	fleetTask?: { taskId: string; inputRevision: string };
	fleetPhase?: FleetPhase;
	worktreeIdentity: string;
	compact?: { keepRecentTokens?: number };
	inputDigest: string;
	content: UserMessage["content"];
	instructions: string;
	model: { provider: string; modelId: string };
	thinkingLevel?: ModelThinkingLevel;
	display: boolean;
	admittedAt: number;
	/** The operator's other active tools, forwarded to the attached session and its guards. */
	operatorTools?: OperatorToolSpec[];
	/** The registered description and schema of the Fleet tools the host runs itself (dispatch_agent,
	 * spawn_research), so the operator sees each field's meaning and allowed values. */
	fleetToolSpecs?: OperatorToolSpec[];
	/** `request_compaction` is active: the host offers its own, which compacts the Durable conversation. */
	compactionTool?: boolean;
}

/** Name, description and JSON Schema of an active session tool. Never a grant by itself. */
export interface OperatorToolSpec { name: string; description: string; parameters: Record<string, unknown> }

export interface CompactProjection { head: number; summary: string; retained: number[] }

export type HubDurableReceipt = (
	| { submissionId: number; inputEntry?: number; answerEntry?: number; text: string; usage: Usage; conversationUsage: UsageState }
	| { submissionId: number; summary: string; conversationUsage: UsageState }
	| { submissionId?: number; inputEntry?: number; failure: string; conversationUsage?: UsageState }) & { operatorContext?: OperatorContext; projection?: CompactProjection; activity?: ActivitySummary[]; compaction?: { requested: boolean; outcome: string; continued: boolean } };

export function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function worktreeIdentity(cwd: string): string {
	const path = realpathSync(cwd);
	const { dev, ino } = statSync(path, { bigint: true });
	return digest(`${path}\0${dev}\0${ino}`);
}

export function isOutsideWorktree(path: string, worktree: string): boolean {
	const rel = relative(realpathSync(worktree), path);
	return isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`);
}

/** Stable address used by the live Hub and passive readers. No directory creation. */
export function durableHubStoreAddress(agentDirectory: string, checkout: string, project: string, sessionId: string) {
	if (typeof sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(sessionId)) throw Error('Invalid --fleet-session identity');
	const agentDir = realpathSync(agentDirectory);
	const worktree = realpathSync(checkout);
	if (!isOutsideWorktree(agentDir, worktree)) throw Error('Durable Hub requires a Pi agent directory outside the worktree');
	const root = join(agentDir, 'fleet-durable');
	return { root, directory: join(root, digest(`${worktree}\0${project}\0${sessionId}`)) };
}

export function privateDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const info = lstatSync(path);
	if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
		throw Error("Durable Hub directory must be private and owned by the current user");
	}
}

export function readRecord<T>(path: string): T | undefined {
	try { return JSON.parse(readFileSync(path, "utf8")) as T; }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

/** Publish a complete file once. Never replace a previously admitted command or receipt. */
export function publishRecord(path: string, value: unknown): boolean {
	const temp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
	try {
		linkSync(temp, path);
		const directory = openSync(dirname(path), "r");
		try { fsyncSync(directory); } finally { closeSync(directory); }
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return false;
	} finally { unlinkSync(temp); }
}

export function commandPath(dir: string, key: string): string { return join(dir, `${key}.command.json`); }
export function receiptPath(dir: string, key: string): string { return join(dir, `${key}.receipt.json`); }

export interface FleetPhase {
	phase: string;
	/** Written by releases that still had task tiers; read from old records only. */
	budgetTier?: string;
	acceptance?: { revision: string; evidenceRef: string };
}

export function fleetBinding(command: HubDurableCommand) {
	return { ...command.fleetTask, requestId: command.requestId, inputDigest: command.inputDigest, worktreeIdentity: command.worktreeIdentity };
}

export function findFleetBinding(file: string, command: HubDurableCommand) {
	if (!command.fleetTask) return undefined;
	let journal: string;
	try { journal = readFileSync(file, "utf8"); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
	const rows = journal.split("\n").flatMap(line => {
		try { return [JSON.parse(line)]; } catch { return []; }
	});
	if (rows[0]?.type !== "session" || rows[0]?.id !== command.journalSessionId) return undefined;
	return rows.reverse().find(row => row.type === "custom" && row.customType === "agent-hub-durable-submission" &&
		Object.entries(fleetBinding(command)).every(([key, value]) => row.data?.[key] === value));
}

export function writeFleetPhase(dir: string, key: string, phase: FleetPhase): void {
	const path = join(dir, `${key}.phase.json`);
	const tmp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(tmp, JSON.stringify(phase), { flag: "wx", mode: 0o600, flush: true });
	try { renameSync(tmp, path); }
	catch (error) { unlinkSync(tmp); throw error; }
}

export function readFleetPhase(dir: string, key: string): FleetPhase | undefined {
	return readRecord<FleetPhase>(join(dir, `${key}.phase.json`));
}

export function cancelPath(dir: string, key: string): string { return join(dir, `${key}.cancel.json`); }
export function stoppedPath(dir: string, key: string): string { return join(dir, `${key}.stopped.json`); }

/** Operator decision to close an interrupted request. It never authorizes a replay. */
export function reconcilePath(dir: string, key: string): string { return join(dir, `${key}.reconcile.json`); }

export type DurableState = "running" | "waiting_decision" | "cancelling" | "stopped" | "effect_unknown" | "accepted";

export function durableState(dir: string, key: string, result: HubDurableReceipt | undefined, fleetPhase: FleetPhase | undefined): DurableState {
	const owner = readRecord<{ pid: number; instance: string | null }>(join(dir, `${key}.owner.json`));
	const live = owner?.instance && owner.instance === processInstance(owner.pid);
	const uncertain = !live && (owner || readRecord(join(dir, "active.json")) === key);
	if (!result && !live && readRecord(join(dir, "active.json")) === key) return "effect_unknown";
	if (readRecord(stoppedPath(dir, key))) return "stopped";
	if (readRecord(cancelPath(dir, key))) return result ? "stopped" : uncertain ? "effect_unknown" : "cancelling";
	if (result) return !("failure" in result) && fleetPhase?.acceptance ? "accepted" : "stopped";
	if (uncertain) return "effect_unknown";
	const wait = readRecord<{ expiresAt: number }>(join(dir, `${key}.wait.json`));
	if (wait && Date.now() < wait.expiresAt && !readRecord(join(dir, `${key}.wait-end.json`))) return "waiting_decision";
	return live ? "running" : "stopped";
}

export type HostAdmission = { submissionId: number } | { compactionTaskId: number };
export function admissionPath(dir: string, key: string): string { return join(dir, `${key}.admission.json`); }

// Reservation precedes command publication. Its stable rowid orders concurrent
// UIs independently of wall clocks; gaps from interrupted publication are inert.
export function reserveCommand(dir: string, key: string): boolean {
 const db = new DatabaseSync(join(dir, 'order.sqlite'));
 try {
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS commands (generation INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, activated INTEGER NOT NULL DEFAULT 0)');
  return db.prepare('INSERT OR IGNORE INTO commands(key) VALUES (?)').run(key).changes === 1;
 } finally { db.close(); }
}
// Caller holds the session-wide host lock. Commit before any external work.
export function claimGeneration(dir: string, key: string): boolean {
 const db = new DatabaseSync(join(dir,'order.sqlite'));
 try {
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS commands (generation INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, activated INTEGER NOT NULL DEFAULT 0)');
  return db.prepare('UPDATE commands SET activated=1 WHERE key=? AND generation >= (SELECT coalesce(max(generation),0) FROM commands WHERE activated=1)').run(key).changes === 1;
 } finally { db.close(); }
}
export function processInstance(pid: number): string | null {
 try {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')')+2).split(' ');
  if (['Z','X'].includes(fields[0]) || !/^\d+$/.test(fields[19])) return null;
  return readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()+':'+fields[19];
 } catch { return null; }
}
