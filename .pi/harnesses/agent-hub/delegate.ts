import { delegateProgress } from "./delegate-progress.ts";
/**
 * delegate — the injected extension that gives an agent-hub specialist a
 * mid-turn `delegate(role, instruction, context?, allow_write?)` tool.
 *
 * The hub adds `-e delegate.ts` (plus `delegate` in the child's `--tools`
 * allowlist — pi's allowlist applies to extension tools too) when a dispatched
 * persona declares `subagents:` in its frontmatter. Everything this extension
 * may spawn comes from AGENT_HUB_DELEGATE_CONFIG (JSON, serialized by the
 * hub): the declared sub-roles and their models, the remaining depth budget,
 * the tree-wide remaining spawn budget, and the event directory. The child
 * process NEVER re-parses persona files — model choice is configuration, not
 * the LLM's whim.
 *
 * Budgets (readable refusals, never silent):
 *   - tree-wide spawn budget: at most 4 delegate children per dispatch
 *   - depth budget: each child receives `depth − 1`; the hub normally omits
 *     delegate tooling from children at remaining depth 0, so a persona with
 *     `delegate_depth: 1` (the default and max) can spawn terminal children
 *
 * Write safety: a child is read-only (read,grep,find,ls) unless it is the ONLY
 * live child and the parent passed `allow_write: true` — then it inherits the
 * parent's tools, intersected with the role's declared `tools:` cap when one
 * exists. Concurrent children are always forced read-only (two agents editing
 * the same files is not solvable with guardrails).
 *
 * Observability: every spawn/process/timeline/usage/exit is appended as JSONL to
 * `<eventDir>/events.jsonl`. The hub watches that file and renders children as
 * nested rows under the parent's grid card (openable via /af-zoom). Kill cascade:
 * each child runs in its own process group (detached) so its whole subtree can be
 * signalled; the parent's SIGTERM trap and its abort signal forward the stop to live
 * children. The "process" event carries the child's pid, so the hub can tell whether
 * a child outlived its parent (delegate-liveness.ts).
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { fileURLToPath } from "node:url";
import { BOUNDED_OUTPUT_DIR_ENV } from "./bounded-output.ts";
import { FILESYSTEM_SESSION_DIR_ENV } from "./filesystem-tool.ts";
import { Type } from "@sinclair/typebox";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "fs";
import type { ChildProcess } from "child_process";
import { killPiTree } from "./spawn.ts";
import { spawnDamageDescendant } from "./damage-guard-descendant.ts";
import { redactSecrets } from "../lib/fleet-transcript-store.ts";
import { buildProjectDocsProtocol, buildProjectRulesProtocol, LONG_RUN_NOTES } from "../lib/context-budget-child-prompt.ts";
import { DEFAULT_PROVIDER_LIMITS, createProviderSemaphore, parseProviderLimits } from "./provider-semaphore.js";
import {
	delegateBudgetRefusal,
	DELEGATE_TREE_SPAWN_BUDGET,
	isReadOnlyToolList,
	normalizeDelegateRuntimeBudgets,
	planDelegateSpawn,
	resolveDelegateTools,
	safeAgentKey,
	safePathWithin,
} from "./helpers.ts";

const DEFAULT_CALL_BUDGET = DELEGATE_TREE_SPAWN_BUDGET;
const RESULT_CAP = 2000;
const DIGEST_MAX_LINES = 30;
// How often buffered text/thinking deltas are flushed into the event file.
const TIMELINE_FLUSH_MS = 700;

// Serialized by the hub into AGENT_HUB_DELEGATE_CONFIG. `tag` is this
// process's node id in the delegation tree ("root" for the specialist itself);
// nested delegate.ts instances get their child id as tag, so every event line
// carries an unambiguous parent chain.
export interface DelegateConfig {
	persona: string;
	tag: string;
	roles: Record<string, { model: string; tools?: string; fallbackModel?: string; thinking?: string }>;
	depth: number;
	callBudget: number;
	remainingSpawns?: number;
	parentTools: string;
	personaPrompt: string;
	eventDir: string;
	damageControl?: string;
	delegateExt: string;
	/** Parent-side per-tool deadline inherited by every terminal child. */
	reconSearchTimeoutMs?: number | null;
	/** The watchdog's silence threshold: each child is stopped after this long without activity (spawn.ts). */
	silenceMs?: number;
	boundedOutput?: boolean;
	boundedOutputDir?: string;
	deterministicTools?: boolean;
	filesystemSessionDir?: string;
	cwd: string;
	projectPolicy?: { rulesPaths: string[]; docsPaths: string[] };
}

// Appended to every child's system prompt so it knows its place in the tree
// and reports tersely (its full report returns through the tool result, which
// lands in the parent's context).
function subagentProtocol(persona: string, role: string, canDelegate: boolean, projectPolicy?: DelegateConfig["projectPolicy"]): string {
	return buildProjectRulesProtocol(projectPolicy?.rulesPaths ?? []) + buildProjectDocsProtocol(projectPolicy?.docsPaths ?? []) + `

## You are the "${role}" sub-agent of a ${persona} specialist
Your parent delegated ONE specific task to you. Do exactly that task — do not
widen scope, do not start unrelated work. Your full output is written to a result
file, but your parent receives only a compact digest. End your final message with
a \`DIGEST:\` section of no more than 30 lines, self-contained, with path:line
citations where relevant. Put the most important findings and next actions there.
${LONG_RUN_NOTES}${canDelegate ? `
You may delegate narrow sub-tasks further via your own delegate tool, within
its declared roles and remaining spawn limit.` : `
You CANNOT delegate further — your remaining depth is 0, so this child has no
delegate tooling. Do the work yourself with the tools you have.`}`;
}

function childResultDigest(output: string, resultPath: string): { text: string; hasDigest: boolean } {
	const lines = String(output || "").split(/\r?\n/);
	const marker = lines.map(l => l.trim()).findIndex(l => /^DIGEST:\s*$/i.test(l));
	if (marker >= 0) {
		const digestLines = lines.slice(marker, marker + DIGEST_MAX_LINES);
		return {
			text: capInline(`${digestLines.join("\n")}\n\nFull output: ${resultPath}\nRead the result file only if this digest is insufficient.`),
			hasDigest: true,
		};
	}
	const fallback = lines.slice(0, DIGEST_MAX_LINES).join("\n");
	return {
		text: capInline(`${fallback}\n\n[no DIGEST section — full output at ${resultPath}]`),
		hasDigest: false,
	};
}

function capInline(text: string): string {
	return text.length > RESULT_CAP ? text.slice(0, RESULT_CAP) + "\n... [digest truncated]" : text;
}

export default function (pi: ExtensionAPI) {
	let cfg: DelegateConfig | null = null;
	try {
		cfg = JSON.parse(process.env.AGENT_HUB_DELEGATE_CONFIG || "");
	} catch {
		cfg = null;
	}
	// Misconfigured (or launched outside the hub): register nothing — the
	// parent simply has no delegate tool.
	if (!cfg || !cfg.roles || !cfg.eventDir) return;
	const config = cfg;
	const budgets = normalizeDelegateRuntimeBudgets(config, DEFAULT_CALL_BUDGET);
	config.depth = budgets.depth;
	config.callBudget = budgets.callBudget;
	config.remainingSpawns = budgets.remainingSpawns;

	let callCount = 0;
	let childSeq = 0;
	// Synchronous reservation counter for the write-safety gate. Incremented at
	// the gate (before any await), so two parallel delegate calls can never both
	// observe "I am the only child" — do NOT replace this with liveChildren.size,
	// which only grows once the child process actually spawns.
	let liveCount = 0;
	const liveChildren = new Set<ChildProcess>();

	// Per-provider concurrency. Four read-only children fanning out at once is a
	// feature against a hosted provider and a mid-run OOM against the local one,
	// so `custom/*` queues past 2 in flight. Queued children still run — they
	// just wait for a permit instead of racing for the same GPU.
	const providerSemaphore = createProviderSemaphore({
		...DEFAULT_PROVIDER_LIMITS,
		...parseProviderLimits(process.env.AGENT_HUB_PROVIDER_LIMITS),
	});

	// Fallback cascade: the primary kill path is the process group (the hub
	// signals the specialist's negative PID), but if only this process is
	// terminated, forward the signal to any live children.
	const treeController = new AbortController();
	const cancelTree = () => {
		treeController.abort();
		for (const child of liveChildren) killPiTree(child, "SIGTERM");
	};
	process.on("SIGTERM", cancelTree);
	pi.on?.("session_shutdown", cancelTree);
	pi.on?.("session_before_switch", cancelTree);

	const redactValue = (value: unknown): unknown => {
		if (typeof value === "string") return redactSecrets(value);
		if (Array.isArray(value)) return value.map(redactValue);
		if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, redactValue(nested)]));
		return value;
	};
	const emit = (event: Record<string, unknown>): boolean => {
		try {
			appendFileSync(safePathWithin(config.eventDir, "events.jsonl"), JSON.stringify(redactValue(event)) + "\n", { encoding: "utf-8", mode: 0o600 });
			return true;
		} catch { return false; }
	};
	/** The Hub mirrors a human approval wait for this specialist here; it stops the children's silence clocks too. */
	const humanHold = () => existsSync(safePathWithin(config.eventDir, "human-hold"));

	const roleNames = Object.keys(config.roles).filter((name) => {
		try { safeAgentKey(name); return true; } catch { return false; }
	});
	if (roleNames.length === 0) return;

	pi.registerTool({
		name: "delegate",
		label: "Delegate",
		description:
			`Spawn one of your declared sub-agents on its pre-configured model and wait for its report. ` +
			`Declared roles: ${roleNames.join(", ")}. Use it to fan out scoped sub-tasks (reviews, scans, ` +
			`doc checks) instead of doing everything yourself; at most ${DELEGATE_TREE_SPAWN_BUDGET} ` +
			`children may be spawned per dispatch, and parallel children are forced read-only. The child ` +
			`does not share your context — pass everything it needs in \`instruction\`/\`context\`.`,
		parameters: Type.Object({
			role: Type.String({ description: `Declared sub-role to spawn. One of: ${roleNames.join(", ")}` }),
			instruction: Type.String({ description: "The specific, self-contained task for the sub-agent." }),
			context: Type.Optional(Type.String({
				description: "Optional background brief pasted above the instruction (the child shares none of " +
					"your context). The keyword 'fork' (full context fork) is accepted but treated as a summary " +
					"brief in v1 — write the brief out.",
			})),
			allow_write: Type.Optional(Type.Boolean({
				description: "Let the child inherit your tools (including write access). Honored only while it " +
					"is your ONLY live child; concurrent children are always read-only. A role-level tools cap " +
					"still wins and refuses delegation if it leaves no tools.",
			})),
		}),

		async execute(_toolCallId, params, _signal, onUpdate) {
			const { role, instruction, context, allow_write } = params as {
				role: string; instruction: string; context?: string; allow_write?: boolean;
			};

			// Readable refusals — budget exhaustion is an answer, not a mystery.
			const budgetRefusal = delegateBudgetRefusal({
				depth: config.depth,
				callBudget: config.callBudget,
				remainingSpawns: config.remainingSpawns ?? 0,
				callCount,
			});
			if (budgetRefusal) {
				return { content: [{ type: "text" as const, text: budgetRefusal }], details: { status: "refused", reason: "limit" } };
			}
			const roleKey = roleNames.find(r => r.toLowerCase() === role.toLowerCase());
			if (!roleKey) {
				return {
					content: [{ type: "text" as const, text:
						`Delegation refused: "${role}" is not a declared sub-role. Declared roles: ` +
						`${roleNames.join(", ")}.` }],
					details: { status: "refused", reason: "unknown_role" },
				};
			}
			const roleDef = config.roles[roleKey];

			// Write safety: read-only unless this is the only live child AND the
			// parent explicitly granted write. The role's tools cap always wins.
			const tools = resolveDelegateTools({
				parentTools: config.parentTools,
				roleTools: roleDef.tools,
				allowWrite: allow_write === true,
				concurrent: liveCount > 0,
			});
			if (tools.refused) {
				return {
					content: [{ type: "text" as const, text:
						`Delegation refused: role "${roleKey}" declares tools "${roleDef.tools}" but none are ` +
						`available under the current parent/concurrency tool policy.` }],
					details: { status: "refused", reason: "tools_unavailable" },
				};
			}
			const signal = _signal ? AbortSignal.any([_signal, treeController.signal]) : treeController.signal;
			if (signal.aborted) return { content: [{ type: "text" as const, text: "Delegation cancelled before launch." }], details: { status: "cancelled" } };
			const effectiveTools = tools.effectiveTools;
			const writeDowngraded = tools.writeDowngraded;

			callCount++;
			childSeq++;
			const plan = planDelegateSpawn({
				tag: config.tag,
				roleKey,
				childSeq,
				depth: config.depth,
				remainingSpawns: config.remainingSpawns ?? 0,
				effectiveTools,
				damageControl: config.damageControl,
				delegateExt: config.delegateExt,
			});
			config.remainingSpawns = plan.nextRemainingSpawns;
			const childId = plan.childId;
			const childDepth = plan.childDepth;
			const childRemainingSpawns = plan.childRemainingSpawns;
			const childCanDelegate = plan.childCanDelegate;
			const childExtensions = [
				...plan.childExtensions,
				...(config.boundedOutput ? [fileURLToPath(new URL("./bounded-output.ts", import.meta.url))] : []),
				...(config.deterministicTools ? [fileURLToPath(new URL("./filesystem-tool.ts", import.meta.url))] : []),
			];
			const childTools = plan.childTools;
			const childConfig: DelegateConfig | null = plan.includeDelegateConfig ? {
				...config,
				tag: childId,
				depth: childDepth,
				remainingSpawns: childRemainingSpawns,
				parentTools: effectiveTools,
			} : null;

			const sessionsDir = safePathWithin(config.eventDir, "sessions");
			const resultsDir = safePathWithin(config.eventDir, "results");
			const childSessionFile = safePathWithin(sessionsDir, `${childId}.jsonl`);
			const boundedOutputDir = config.boundedOutput ? safePathWithin(config.boundedOutputDir ?? config.eventDir, childId) : undefined;
			const childResultFile = safePathWithin(resultsDir, `${childId}.md`);
			try { mkdirSync(sessionsDir, { recursive: true }); } catch {}
			try { mkdirSync(resultsDir, { recursive: true }); } catch {}

			// The launch record is what tells the Hub a child may still be running (delegate-liveness.ts): without it, no launch.
			if (!emit({
				t: "spawn", id: childId, parent: config.tag, role: roleKey,
				model: roleDef.model, tools: effectiveTools, remainingSpawns: childRemainingSpawns, ts: Date.now(),
			})) return { content: [{ type: "text" as const, text: "Delegation refused: the delegation record could not be written, so the child was not started. Do this task yourself." }], details: { status: "refused", reason: "launch_record_unwritable" } };
			onUpdate?.({
				content: [{ type: "text", text: `Delegating to ${roleKey} (${roleDef.model})...` }],
				details: { id: childId, role: roleKey, model: roleDef.model, status: "running" },
			});

			// Buffered timeline streaming: coalesce text/thinking deltas and flush
			// them into the event file on an interval (and on tool/exit), so the
			// hub can render a live /af-zoom timeline without an event per token.
			let pendingKind: "text" | "thinking" | null = null;
			let pendingDelta = "";
			const flushTimeline = () => {
				if (!pendingKind || !pendingDelta) return;
				emit({ t: "timeline", id: childId, kind: pendingKind, delta: pendingDelta });
				pendingDelta = "";
			};
			const queueDelta = (kind: "text" | "thinking", delta: string) => {
				if (pendingKind !== kind) flushTimeline();
				pendingKind = kind;
				pendingDelta += delta;
			};
			const flushTimer = setInterval(flushTimeline, TIMELINE_FLUSH_MS);

			const startTime = Date.now();
			// Time spent waiting for a provider permit, reported alongside `elapsed`
			// so a queued child is never mistaken for a slow one (the run deadline is
			// measured from the spawn, not from here).
			let queuedMs = 0;
			let childProc: ChildProcess | null = null;
			let lastActivityEvent = 0;
			const mode = context?.trim().toLowerCase();
			const brief = context && mode !== "summary" && mode !== "fork" ? context : undefined;
			const prompt = brief
				? `## Context from your parent\n${brief}\n\n## Your task\n${instruction}`
				: instruction;

			let res;
			const progress = delegateProgress(humanHold);
			liveCount++;
			try {
				const providerCap = providerSemaphore.limitFor(roleDef.model);
				if (providerCap != null && providerSemaphore.inFlight(roleDef.model) >= providerCap) {
					const ahead = providerSemaphore.queued(roleDef.model) + 1;
					emit({ t: "queued", id: childId, model: roleDef.model, ahead, ts: Date.now() });
					onUpdate?.({
						content: [{ type: "text", text: `${roleKey} queued — ${providerCap} requests already in flight on this provider (${ahead} waiting)...` }],
						details: { id: childId, role: roleKey, model: roleDef.model, status: "queued" },
					});
				}
				res = await providerSemaphore.run(roleDef.model, () => {
					queuedMs = Date.now() - startTime;
					return spawnDamageDescendant({
					model: roleDef.model,
					tools: childTools,
					thinking: roleDef.thinking ?? "off",
					appendSystemPrompt: subagentProtocol(config.persona, roleKey, childCanDelegate, config.projectPolicy),
					sessionFile: childSessionFile,
					prompt,
					extensions: childExtensions,
					env: {
						AGENT_HUB_DELEGATE_CONFIG: childConfig ? JSON.stringify(childConfig) : "",
						...(boundedOutputDir ? { [BOUNDED_OUTPUT_DIR_ENV]: boundedOutputDir } : {}),
						...(config.deterministicTools && config.filesystemSessionDir ? { [FILESYSTEM_SESSION_DIR_ENV]: config.filesystemSessionDir } : {}),
					},
					...(boundedOutputDir ? { boundedOutputDir } : {}),
					cwd: config.cwd,
					// Each nested child owns its group. The SIGTERM trap above forwards
					// parent cancellation so detached children cannot become orphans.
					detached: true,
					signal,
					// `null` is the explicit `off` override; preserve it rather than
					// silently restoring the default for terminal children.
					toolWatchdog: { timeoutMs: config.reconSearchTimeoutMs === undefined ? 120_000 : config.reconSearchTimeoutMs },
					// The watchdog's silence rule, per child: a hung delegate (the 92-minute conventions scout) is
					// stopped even while a sibling keeps the specialist busy. A human approval wait for the
					// specialist, mirrored by the Hub, stops this clock too.
					silence: config.silenceMs && config.silenceMs > 0 ? { ms: config.silenceMs, keys: [], held: humanHold } : null,
				}, roleDef.fallbackModel, {
					onControl: progress.onControl,
					onProcess: (p) => {
						if (childProc) liveChildren.delete(childProc);
						childProc = p;
						liveChildren.add(p);
						// The Hub checks this child's own process group before it calls the tree ended (delegate-liveness.ts).
						// A child whose pid cannot be recorded is stopped: unrecorded, it could outlive the tree unseen.
						if (p.pid != null && !emit({ t: "process", id: childId, pid: p.pid, ts: Date.now() })) killPiTree(p, "SIGKILL");
					},
					// Child activity, tool progress included, reaches the Hub's clock for the specialist (dispatch-observability.ts).
					onActivity: () => {
						const now = Date.now();
						if (now - lastActivityEvent < 5_000) return;
						lastActivityEvent = now;
						emit({ t: "activity", id: childId, ts: now });
					},
					onModelFallback: (notice) => {
						emit({ t: "model_fallback", id: childId, ...notice, ts: Date.now() });
						onUpdate?.({
							content: [{ type: "text", text: `Override ${notice.from} failed before work began; retrying ${roleKey} with ${notice.to}...` }],
							details: { id: childId, role: roleKey, model: notice.to, fallback: notice, status: "running" },
						});
					},
					onTextDelta: (delta) => queueDelta("text", delta),
					onThinkingDelta: (delta) => queueDelta("thinking", delta),
					onToolStart: (toolName, argStr, callId) => {
						progress.onToolStart(toolName, argStr, callId);
						flushTimeline();
						emit({ t: "tool_start", id: childId, name: toolName, args: argStr, callId, ts: Date.now() });
					},
					onToolEnd: (toolName, callId, isError, resultText, durationMs) => {
						flushTimeline();
						emit({ t: "tool_result", id: childId, name: toolName, output: resultText ?? "", callId, isError, durationMs, ts: Date.now() });
						progress.onToolEnd(toolName, callId, isError, resultText);
					},
					onUsage: (usage, source) => {
						if (source === "message_end") {
							emit({ t: "usage", id: childId, input: usage.input ?? null, output: usage.output ?? null, cacheRead:usage.cacheRead??null,cacheWrite:usage.cacheWrite??null,contextWindow:usage.contextWindow??null });
						}
					},
					}, {
						// A child holding only read tools can be re-run safely, so a
						// provider dying halfway through is recoverable rather than a
						// discarded run. A write-capable child keeps the strict rule:
						// a retry there could duplicate edits. A child that can delegate
						// carries `delegate` in its tool list and so reads as non-read-only
						// here — deliberately: retrying it would re-spawn its grandchildren.
						midRun: isReadOnlyToolList(childTools),
					}, {
						childId, task: instruction, query: JSON.stringify([instruction, brief ?? ""]),
						admit: () => !signal.aborted && config.roles[roleKey] === roleDef && config.depth > childDepth,
					});
				});
			} finally {
				liveCount--;
				clearInterval(flushTimer);
				if (childProc) liveChildren.delete(childProc);
			}

			flushTimeline();
			const elapsed = Date.now() - startTime;
			const code = res.spawnError ? 1 : (res.termination ? (res.termination.reason === "cancelled" ? 130 : res.termination.reason === "drift_stop" ? 125 : 124) : (res.exitCode ?? 1));
			emit({ t: "exit", id: childId, code, elapsed, ...(queuedMs > 0 ? { queuedMs } : {}), termination: res.termination, ts: Date.now() });

			if (res.spawnError) {
				const spawnFailure = `Delegate ${childId} failed to spawn: ${res.spawnError}`;
				try { writeFileSync(childResultFile, spawnFailure + "\n", "utf-8"); } catch {}
				return {
					content: [{ type: "text" as const, text: `${spawnFailure}\n\nFull output: ${childResultFile}` }],
					details: { id: childId, role: roleKey, status: "error", resultPath: childResultFile },
				};
			}

			let output = res.output;
			if (res.termination) {
				const reason = res.termination.reason;
				const tool = res.termination.tool;
				const explanation = reason === "tool_timeout"
					? `exceeded its per-tool watchdog on ${tool?.toolName || "tool"} (${tool?.toolCallId || "unknown"})`
					: reason === "turn_timeout"
						? "exceeded its deadline"
						: reason === "drift_stop"
							? `was stopped by the drift watchdog (${progress.reason()})`
							: "was cancelled by its caller";
				output = `${reason}: delegate ${childId} ${explanation}; terminationConfirmed=${res.termination.confirmed}.`;
			} else if (code !== 0) {
				const errTail = res.stderr.trim().slice(-1000);
				output = output
					? `${output}\n\n[stderr]\n${errTail}`
					: `Delegate ${childId} exited with code ${code} and produced no output.\n\n[stderr]\n${errTail}`;
			}
			try { writeFileSync(childResultFile, output, "utf-8"); } catch {}
			const digest = childResultDigest(output, childResultFile);

			const notes: string[] = [];
			if (writeDowngraded) notes.push("allow_write ignored — other children were live, so it ran read-only");
			if (mode === "fork") notes.push("context: fork is not supported in v1 — the child started fresh from your instruction");
			const noteBlock = notes.length > 0 ? `\n[note: ${notes.join("; ")}]` : "";

			const fallbackNote = res.modelFallback
				? `\n[note: overridden model ${res.modelFallback.from} failed before work; retried once with original ${res.modelFallback.to}]`
				: "";
			return {
				content: [{ type: "text" as const, text:
					`[delegate ${childId} · ${res.modelUsed} · ${effectiveTools}] ${res.termination ? res.termination.reason : code === 0 ? "done" : "error"} ` +
					`in ${Math.round(elapsed / 1000)}s${noteBlock}${fallbackNote}\n\n${digest.text}` }],
				details: { id: childId, role: roleKey, model: res.modelUsed, fallback: res.modelFallback, status: res.termination ? res.termination.reason : code === 0 ? "done" : "error", elapsed, resultPath: childResultFile, digestFound: digest.hasDigest, termination: res.termination },
			};
		},
	});
}
