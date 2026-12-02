import type { SubmissionDispatchTool } from './durable-read-channel.ts';
import type { SubmissionToolOutcome } from './durable-session-read.ts';
import type { OperatorToolSpec } from './durable-entry-store.ts';
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, lit, obj, opt, str, union } from "@earendil-works/pi-schema";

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
export function createDurableResearchExtension(researchThroughSession: (args: Record<string, unknown>) => Promise<string>) {
	const research = defineTool({
		name: "spawn_research",
		description: "Run the attached Fleet session's registered read-only researcher. Do not claim the result before this tool returns.",
		parameters: obj({
			parallel: opt(bool()), task: str(), practices: opt(arr(str())), persona: opt(str()), model: opt(str()),
			artifacts: opt(arr(str())), read_scope: opt(arr(str())), goal: opt(str()), expected_result: opt(str()),
		}),
		execute: async (args) => ({ output: [{ type: "text", text: await researchThroughSession(args) }] }),
	});
	return defineExtension({ name: "fleet-spawn-research", tools: [research] });
}

/** Forwards one dispatch_agent call. The registered Fleet tool owns schema checks and effects. */
export function createDurableDispatchExtension(dispatchThroughSession: (args: Record<string, unknown>, tool: SubmissionDispatchTool) => Promise<string>, peerTools = false) {
	const dispatch = defineTool({
		name: "dispatch_agent",
		description: "Forward one call to the attached Fleet session's registered dispatch_agent tool. Do not claim a worker started before this tool returns.",
		parameters: obj({
			agent: str(), task: str(), practices: opt(arr(str())), artifacts: opt(arr(str())), scope: opt(arr(str())),
			deliverables: opt(arr(str())), scope_mode: opt(str()), watchdog: opt(bool()), review_reason: opt(str()),
			private_config_files: opt(arr(str())), verifier_sources: opt(arr(str())), worktree: opt(str()),
			review_head: opt(str()), review_base: opt(str()), review_mode: opt(str()), parallel: opt(bool()),
			after: opt(arr(str())), backend: opt(str()), triage_id: opt(str()), triage_reason: opt(str()),
		}),
		execute: async (args) => ({ output: [{ type: "text", text: await dispatchThroughSession(args, "dispatch_agent") }] }),
	});
	const classify = defineTool({
		name: "set_task_tier",
		description: "Classify the current Fleet task's spend and risk while retaining its authorized scope.",
		parameters: obj({ tier: union([lit('trivial'), lit('small'), lit('feature'), lit('project')]), risk: opt(union([lit('unknown'), lit('low'), lit('high')])), reason: opt(str()) }),
		execute: async args => ({ output: [{ type: "text", text: await dispatchThroughSession(args, "set_task_tier") }] }),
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
