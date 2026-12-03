import type { SubmissionDispatchTool } from './durable-read-channel.ts';
import type { SubmissionToolOutcome } from './durable-session-read.ts';
import type { OperatorToolSpec } from './durable-entry-store.ts';
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, lit, obj, opt, str, union } from "@earendil-works/pi-schema";

/**
 * Optional arguments the model left empty. Some models (GPT-6 Luna among them) fill every optional
 * field with an empty value: "", null or []. Forwarded, the field's presence selects something —
 * an empty `worktree` the linked-checkout review, an empty `private_config_files` the private
 * configuration review — so the call is refused. An empty optional field means the same as none.
 */
export function withoutEmptyOptionals(args: Record<string, unknown>, required: readonly string[] = []): Record<string, unknown> {
	const empty = (value: unknown) => value === "" || value === null || value === undefined || (Array.isArray(value) && value.length === 0);
	return Object.fromEntries(Object.entries(args).filter(([key, value]) => required.includes(key) || !empty(value)));
}

/** The caller supplies a request-scoped live Pi capability, never a cwd or
 * filesystem reader. Without that capability the registry must omit read. */
export function createDurableReadExtension(readThroughSession: (path: string) => Promise<string>) {
	const read = defineTool({
		name: "read",
		description: "Read a file through the attached Fleet session's guarded read tool.",
		parameters: obj({ path: str() }),
		execute: async ({ path }) => ({ output: [{ type: "text", text: await readThroughSession(path) }] }),
	});
	return defineExtension({ name: "fleet-source-read", tools: [read] });
}

/** Forwards one allowlisted spawn_research call. It does not execute research itself. */
export function createDurableResearchExtension(researchThroughSession: (args: Record<string, unknown>) => Promise<string>, spec?: OperatorToolSpec) {
	const research = defineTool({
		name: "spawn_research",
		description: spec?.description || "Run the attached Fleet session's registered read-only researcher. Do not claim the result before this tool returns.",
		// The registered schema carries each field's description; the fallback only its shape.
		parameters: (spec?.parameters as ReturnType<typeof obj> | undefined) ?? obj({
			parallel: opt(bool()), task: str(), practices: opt(arr(str())), persona: opt(str()), model: opt(str()),
			artifacts: opt(arr(str())), read_scope: opt(arr(str())), goal: opt(str()), expected_result: opt(str()),
		}),
		execute: async (args) => ({ output: [{ type: "text", text: await researchThroughSession(withoutEmptyOptionals(args, ["task"])) }] }),
	});
	return defineExtension({ name: "fleet-spawn-research", tools: [research] });
}

/** Forwards one dispatch_agent call. The registered Fleet tool owns schema checks and effects. */
export function createDurableDispatchExtension(dispatchThroughSession: (args: Record<string, unknown>, tool: SubmissionDispatchTool) => Promise<string>, peerTools = false, spec?: OperatorToolSpec) {
	const dispatch = defineTool({
		name: "dispatch_agent",
		description: spec?.description || "Forward one call to the attached Fleet session's registered dispatch_agent tool. Do not claim a worker started before this tool returns.",
		// The registered schema names the allowed values (scope_mode, review_mode, backend) and what
		// each field does; without it a model guesses them. The fallback keeps only the shape.
		parameters: (spec?.parameters as ReturnType<typeof obj> | undefined) ?? obj({
			agent: str(), task: str(), practices: opt(arr(str())), artifacts: opt(arr(str())), scope: opt(arr(str())),
			deliverables: opt(arr(str())), scope_mode: opt(str()), watchdog: opt(bool()), review_reason: opt(str()),
			private_config_files: opt(arr(str())), verifier_sources: opt(arr(str())), worktree: opt(str()),
			review_head: opt(str()), review_base: opt(str()), review_mode: opt(str()), parallel: opt(bool()),
			after: opt(arr(str())), backend: opt(str()), triage_id: opt(str()), triage_reason: opt(str()),
		}),
		execute: async (args) => ({ output: [{ type: "text", text: await dispatchThroughSession(withoutEmptyOptionals(args, ["agent", "task"]), "dispatch_agent") }] }),
	});
	const classify = defineTool({
		name: "set_risk_scope",
		description: "Declare the current Fleet task's correctness risk while retaining its authorized scope. A risk change needs a reason.",
		parameters: obj({ risk: union([lit('unknown'), lit('low'), lit('high')]), reason: opt(str()) }),
		execute: async args => ({ output: [{ type: "text", text: await dispatchThroughSession(withoutEmptyOptionals(args, ["risk"]), "set_risk_scope") }] }),
	});
	const list = defineTool({
		name: "coms_list", description: "List peers and their supported delivery protocol.", parameters: obj({}),
		execute: async args => ({ output: [{ type: "text", text: await dispatchThroughSession(args, "coms_list") }] }),
	});
	const send = defineTool({
		name: "coms_send", description: "Send an ordinary message to a journal-capable peer in the current pool.", parameters: obj({ target: str(), prompt: str() }),
		execute: async args => ({ output: [{ type: "text", text: await dispatchThroughSession(args, "coms_send") }] }),
	});
	const get = defineTool({
		name: "coms_get", description: "Look up the original message by ID, including after reattachment.", parameters: obj({ msg_id: str() }),
		execute: async args => ({ output: [{ type: "text", text: await dispatchThroughSession(args, "coms_get") }] }),
	});
	return defineExtension({ name: "fleet-dispatch-agent", tools: peerTools ? [dispatch, classify, list, send, get] : [dispatch, classify] });
}

/** The operator's other active tools, each forwarded by name to the attached session, where its own
 * guards (Damage Control and Hub gates) run as on Legacy. Not replay-safe: an interrupted call never reruns. */
export function createDurableOperatorExtension(specs: readonly OperatorToolSpec[], call: (name: string, args: Record<string, unknown>) => Promise<SubmissionToolOutcome>) {
	const tools = specs.map(spec => defineTool({
		name: spec.name, description: spec.description, parameters: spec.parameters as ReturnType<typeof obj>,
		replay: "unsafe", executionMode: "sequential",
		execute: async (args: Record<string, unknown>) => {
			const result = await call(spec.name, args);
			return { output: result.content.length ? result.content : [{ type: "text" as const, text: result.isError ? `${spec.name} failed without output` : "(no output)" }], isError: result.isError };
		},
	}));
	return defineExtension({ name: "fleet-operator-tools", tools });
}

/** What the operator asked for with `request_compaction`: the host compacts after the turn ends. */
export interface DurableCompactionRequest { instructions: string; continuation?: string }

const DEFAULT_COMPACTION_INSTRUCTIONS = "Preserve the goal, decisions, files read or changed, blockers and the next step.";

/**
 * `request_compaction` on the Durable Hub. Pi's own extension waits for a Pi turn to end in the Hub
 * window, which never happens there, so the host owns it: the request is recorded, and when the
 * operator's turn ends the host compacts the Durable conversation and, with a continuation prompt,
 * continues the same request without new input.
 */
export function createDurableCompactionExtension(record: (request: DurableCompactionRequest) => void) {
	const compaction = defineTool({
		name: "request_compaction",
		description: "Compact the conversation after this turn. Use only when the user, a skill or a prompt asks for compaction. End your turn after calling it: the Hub then compacts and, when continuationPrompt is given, continues with it as the next step of the same request.",
		parameters: obj({ customInstructions: opt(str()), reason: opt(str()), continuationPrompt: opt(str()) }),
		execute: async ({ customInstructions, reason, continuationPrompt }) => {
			const continuation = continuationPrompt?.trim() || undefined;
			record({ instructions: `Reason: ${reason?.trim() || "The current instructions requested compaction."}\n${customInstructions?.trim() || DEFAULT_COMPACTION_INSTRUCTIONS}`, continuation });
			return { output: [{ type: "text", text: continuation
				? "Compaction queued. End this turn now: the Hub compacts the conversation and then continues with your continuation prompt as the next step."
				: "Compaction queued. End this turn now: the Hub compacts the conversation when it ends." }] };
		},
	});
	return defineExtension({ name: "fleet-request-compaction", tools: [compaction] });
}
