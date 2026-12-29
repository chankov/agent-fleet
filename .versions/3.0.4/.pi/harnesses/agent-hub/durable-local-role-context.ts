import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export interface DurableLocalRoleStateLocations {
	readonly evidenceSessionDir: string;
	readonly journalFile: string;
}

export interface DurableLocalRoleContext {
	readonly agentDirectory: string;
	readonly cwd: string;
	readonly project: string;
	readonly hubSession: string;
	readonly requestId: string;
	/** Display handle allocated by the window before a background dispatch. */
	readonly backgroundRun?: string;
	readonly ingress?: 'inspection-restart' | 'recovery';
	readonly taskId: string;
	readonly inputRevision: string;
	readonly signal: AbortSignal;
	/** Live check of the submitting attachment, lifetime and original Fleet journal row. */
	admit(): boolean;
	/** Native execution reports only live observations and process-tree evidence. */
	peerWait?(): void;
	treeEnded?(confirmed: boolean): void;
	observe?(snapshot: () => ReturnType<typeof import("./background-status.ts").observeDispatch>): void;
	/**
	 * The dispatch passed every admission check and its agent is about to run. From here the
	 * Hub window may answer the operator's call at once and keep the agent as its own work.
	 */
	launched?(run: DurableLaunchedRun): void;
}

export interface DurableLaunchedRun {
	readonly agent: string;
	readonly task: string;
	/** Changes the working tree, or runs checks whose changed-file observation must stay exact. */
	readonly tracked: boolean;
	/** Set when the runtime confines this writer to these paths. */
	readonly isolatedScope?: readonly string[];
}

export interface DurableLocalRoleCall extends DurableLocalRoleContext {
	readonly toolCallId: string;
	/** Parent-owned paths, available only while the issuing attachment is live. */
	stateLocations(): DurableLocalRoleStateLocations;
}

const prefix = 'fleet-durable-role-';
const liveRole = new AsyncLocalStorage<DurableLocalRoleCall>();

/** Only an in-process owner can install this context; it is never read from IPC or disk. */
export async function withDurableLocalRole<T>(context: DurableLocalRoleContext, locations: DurableLocalRoleStateLocations, run: (owner: DurableLocalRoleCall) => Promise<T>): Promise<T> {
	const owner = new AbortController();
	const signal = AbortSignal.any([owner.signal, context.signal]);
	const snapshot = Object.freeze({ ...locations });
	const admit = () => {
		try { return !signal.aborted && context.admit() === true; }
		catch { return false; }
	};
	const scoped = Object.freeze({ ...context, toolCallId: `${prefix}${randomUUID()}`, signal, admit, stateLocations: () => {
		if (!admit()) throw Error('Durable role admission changed');
		return snapshot;
	} });
	try {
		if (!scoped.admit()) throw Error('Durable role admission changed');
		return await liveRole.run(scoped, run, scoped);
	} finally { owner.abort(); }
}

/** A revoked context remains visible as revoked; it must not select Legacy. */
export function currentDurableLocalRole(): DurableLocalRoleCall | undefined {
	return liveRole.getStore();
}

/** A marked SDK call cannot silently become an unbound local role launch. */
export function durableLocalRoleForToolCall(id: string): DurableLocalRoleCall | undefined {
	const owner = currentDurableLocalRole();
	if (!owner && !id.startsWith(prefix)) return undefined;
	if (!owner || owner.toolCallId !== id || !owner.admit()) throw Error('Durable role admission changed');
	return owner;
}
