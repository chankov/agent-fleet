import { AsyncLocalStorage } from "node:async_hooks";

export type HistoryKind = "orchestrator" | "agent" | "research" | "delegate";
export type HistoryStatus = "running" | "done" | "error" | "idle";

export interface HistoryEntry {
	kind: HistoryKind;
	name: string;
	startedAt: number;
	endedAt: number | null;
	status: HistoryStatus;
	parent: HistoryEntry | null;
	awaitIntervals?: Array<[number, number]>;
	/** Only Durable operator rows have a selected model. */
	model?: string;
}

export interface ExecutionHistoryStore {
	entries(): readonly HistoryEntry[];
	onChange(listener: () => void): () => void;
	start(kind: HistoryKind, name: string, options?: { parent?: HistoryEntry | null; startedAt?: number }): HistoryEntry;
	end(entry: HistoryEntry, status: HistoryStatus, endedAt?: number): void;
	reset(): void;
	startTurn(startedAt?: number): void;
	endTurn(endedAt?: number): void;
	startDurableTurn(requestId: string, model: string, startedAt?: number): void;
	endDurableTurn(requestId: string, status: HistoryStatus, endedAt?: number): void;
	withDurableRequest<T>(requestId: string, run: () => T): T;
	withDurableTool<T>(requestId: string, name: string, run: () => Promise<T>): Promise<T>;
	renewTurnStartedAt(startedAt?: number): void;
	turnStartedAt(): number;
	startAskUser(toolCallId: string, startedAt?: number): void;
	endAskUser(toolCallId: string, endedAt?: number): number;
	openAskUserWaitMs(now?: number): number;
}

export function createExecutionHistoryStore(now: () => number = Date.now): ExecutionHistoryStore {
	const history: HistoryEntry[] = [];
	const listeners = new Set<() => void>();
	const askUserStarts = new Map<string, { startedAt: number; durable?: HistoryEntry | null }>();
	const durableTurns = new Map<string, HistoryEntry>();
	const durableRequest = new AsyncLocalStorage<string>();
	const durableParent = (requestId: string) => durableTurns.get(requestId) ?? null;
	const turnAskUserIntervals: Array<[number, number]> = [];
	let currentOrchestrator: HistoryEntry | null = null;
	let turnActive = false;
	let currentTurnStartedAt = 0;

	const changed = () => { for (const listener of listeners) listener(); };
	const push = (kind: HistoryKind, name: string, parent: HistoryEntry | null, startedAt: number, model?: string): HistoryEntry => {
		const entry: HistoryEntry = { kind, name, startedAt, endedAt: null, status: "running", parent, ...(model !== undefined && { model }) };
		history.push(entry);
		changed();
		return entry;
	};
	const ensureOrchestrator = (): HistoryEntry | null => {
		if (!turnActive) return null;
		if (!currentOrchestrator) {
			currentOrchestrator = push("orchestrator", "Dispatcher", null, currentTurnStartedAt);
			if (turnAskUserIntervals.length) {
				currentOrchestrator.awaitIntervals = [...turnAskUserIntervals];
				turnAskUserIntervals.length = 0;
			}
		}
		return currentOrchestrator;
	};
	const descendantOf = (node: HistoryEntry, ancestor: HistoryEntry): boolean => {
		let parent = node.parent;
		while (parent) {
			if (parent === ancestor) return true;
			parent = parent.parent;
		}
		return false;
	};

	return {
		entries: () => history,
		onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
		start(kind, name, options = {}) {
			const requestId = durableRequest.getStore();
			const parent = options.parent !== undefined ? options.parent
				: kind !== "agent" && kind !== "research" ? null
				: requestId === undefined ? ensureOrchestrator() : durableParent(requestId);
			return push(kind, name, parent, options.startedAt ?? now());
		},
		end(entry, status, endedAt = now()) {
			entry.endedAt = endedAt;
			entry.status = status;
			if (entry.kind !== "delegate") {
				for (const candidate of history) {
					if (candidate.endedAt === null && descendantOf(candidate, entry)) {
						candidate.endedAt = endedAt;
						if (candidate.status === "running") candidate.status = status === "error" ? "error" : "done";
					}
				}
			}
			changed();
		},
		reset() {
			history.length = 0;
			currentOrchestrator = null;
			turnActive = false;
			currentTurnStartedAt = 0;
			askUserStarts.clear();
			durableTurns.clear();
			turnAskUserIntervals.length = 0;
			changed();
		},
		startTurn(startedAt = now()) {
			if (currentOrchestrator?.endedAt === null) {
				currentOrchestrator.endedAt = startedAt;
				if (currentOrchestrator.status === "running") currentOrchestrator.status = "done";
			}
			turnActive = true;
			currentTurnStartedAt = startedAt;
			currentOrchestrator = null;
			askUserStarts.clear();
			turnAskUserIntervals.length = 0;
			changed();
		},
		endTurn(endedAt = now()) {
			turnActive = false;
			if (currentOrchestrator) {
				currentOrchestrator.endedAt = endedAt;
				if (currentOrchestrator.status === "running") currentOrchestrator.status = "done";
				currentOrchestrator = null;
			}
			currentTurnStartedAt = 0;
			changed();
		},
		startDurableTurn(requestId, model, startedAt = now()) {
			if (!durableTurns.has(requestId)) durableTurns.set(requestId, push("orchestrator", "Operator", null, startedAt, model));
		},
		endDurableTurn(requestId, status, endedAt = now()) {
			const entry = durableTurns.get(requestId);
			if (!entry) return;
			durableTurns.delete(requestId);
			// Workers own their completion; clipping in the UI handles an interrupted turn.
			entry.endedAt = endedAt;
			entry.status = status;
			changed();
		},
		withDurableRequest: (requestId, run) => durableRequest.run(requestId, run),
		withDurableTool: (requestId, name, run) => durableRequest.run(requestId, async () => {
			// SDK-forwarded calls do not emit Legacy tool execution events.
			const operator = name === "ask_user" ? durableParent(requestId) : null;
			if (!operator) return run();
			const startedAt = now();
			try { return await run(); }
			finally { (operator.awaitIntervals ??= []).push([startedAt, now()]); changed(); }
		}),
		renewTurnStartedAt(startedAt = now()) { currentTurnStartedAt = startedAt; },
		turnStartedAt: () => currentTurnStartedAt,
		startAskUser(toolCallId, startedAt = now()) {
			const requestId = durableRequest.getStore();
			askUserStarts.set(toolCallId, { startedAt, durable: requestId === undefined ? undefined : durableParent(requestId) });
		},
		endAskUser(toolCallId, endedAt = now()) {
			const wait = askUserStarts.get(toolCallId);
			askUserStarts.delete(toolCallId);
			if (!wait) return 0;
			const { startedAt, durable } = wait;
			const interval: [number, number] = [startedAt, endedAt];
			const parent = durable === undefined ? currentOrchestrator : durable;
			if (parent) (parent.awaitIntervals ??= []).push(interval);
			else if (durable === undefined) turnAskUserIntervals.push(interval);
			changed();
			return Math.max(0, endedAt - startedAt);
		},
		openAskUserWaitMs(at = now()) {
			let total = 0;
			for (const { startedAt } of askUserStarts.values()) total += Math.max(0, at - startedAt);
			return total;
		},
	};
}
