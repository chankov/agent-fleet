import type { DelegationObservableState } from "./dispatch-observability.ts";

export interface Progress {
	lastActivity?: number;
	lastSuccess?: { tool: string; at: number };
	failures?: number;
	waitingApproval?: boolean;
	model?: string;
	thinking?: string;
}

export function recordResult(progress: Progress, tool: string, error: boolean | undefined, at: number) {
	progress.lastActivity = at;
	if (error === false) progress.lastSuccess = { tool: tool.slice(0, 80), at };
	progress.failures = error === true ? (progress.failures ?? 0) + 1 : error === false ? 0 : undefined;
}

function summary(progress?: Progress) {
	return {
		lastActivity: progress?.lastActivity ?? null,
		lastSuccess: progress?.lastSuccess ?? null,
		consecutiveFailures: progress?.failures ?? null,
	};
}

export function observeDispatch(state: DelegationObservableState, dispatchId: string, now = Date.now()) {
	if (state.dispatchId !== dispatchId) return { dispatchId, status: "unknown" };
	const children = Array.from(state.delegations?.values() ?? [], child => ({
		id: child.id, parent: child.parent, role: child.role, model: child.model,
		status: child.status, elapsedMs: child.elapsed || now - child.startedAt, ...summary(child.progress),
	}));
	const waiting = children.some(child => child.status === "running");
	return {
		dispatchId, model: state.progress?.model ?? null, ...summary(state.progress),
		status: state.progress?.waitingApproval ? "awaiting_approval" : waiting ? "delegating"
			: state.progress?.lastActivity ? "running" : "unknown",
		children,
	};
}

export const statusSpec = {
	name: "agent_status",
	description: "Inspect this task's live background agents and delegates. Omit run to list. An exact run also retrieves recent stop receipts in this session. wait_cancelled ends the local wait only; the peer may still run. Check lastSuccess and failures separately from activity. Timestamps are Unix milliseconds.",
	parameters: { type: "object", properties: { run: { type: "string" } }, additionalProperties: false },
};

export const stopSpec = {
	name: "agent_stop",
	description: "Request cancellation of one owned background run and its delegates by exact run ID. Check agent_status for confirmation. Never automatically retry cancelled work.",
	parameters: { ...statusSpec.parameters, required: ["run"] },
};

interface Stoppable {
	run: AbortController;
	stopped: boolean;
	current(): boolean;
	stopSource?: "human" | "operator";
	unconfirmed?: boolean;
}

export function cancelAgent(agent: Stoppable, source: "human" | "operator") {
	if (agent.stopped) return;
	agent.stopped = true;
	agent.stopSource = source;
	agent.run.abort();
}

export function requestStop(agents: ReadonlyMap<string, Stoppable>, id: unknown) {
	const agent = typeof id === "string" && /^[0-9a-f]{8}$/.test(id) ? agents.get(id) : undefined;
	if (!agent) return "unknown";
	// A repeated stop only reads the attachment's pending receipt.
	if (!agent.stopped && !agent.current()) return "unknown";
	if (agent.unconfirmed) return "termination_unconfirmed";
	cancelAgent(agent, "operator");
	return "stopping";
}

export function treeEnded(lifecycle?: { launched: boolean; closeSeen: boolean; groupGone?: boolean }) {
	return lifecycle?.launched === false || (lifecycle?.closeSeen === true && lifecycle.groupGone === true);
}
