import {currentDurableLocalRole} from './durable-local-role-context.ts';
import { isReviewPersona } from "./run-budget.js";
import { SPECIALIST_CLARIFICATION } from "../lib/clarification-policy.ts";
import { profileService } from './policy/profile-runtime.ts';
import { randomUUID } from "node:crypto";
import { buildDeliverableProtocol } from "../lib/context-budget-child-prompt.ts";
import { unlinkSync,realpathSync } from "node:fs";
import {sessionRootsFromEnv,validateSessionRoots,targetProject} from '../lib/workspace-context.ts';
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { ComsIdentity, ComsSendParams, ComsSendResult, PendingReply, RegistryEntry } from "../lib/coms-core.ts";
import { judgeSessionFileName, type DriftJudgeOutcome } from "./drift-runtime.ts";
import { buildJudgePrompt, parseJudgeVerdict } from "./drift-watchdog.js";
import { externalBlockedProtocol } from "./external-blocker.js";
import { EXTRACTION_DEADLINE_MS, EXTRACTION_MODEL, buildExtractionPrompt, extractionSessionName } from "./return-extract.js";
import { parseStructuredReturn } from "./return-contract.js";
import type { SpawnPiAgentOptions } from "./spawn.ts";

export interface DispatchInputArtifactPreview {
	input: string;
	path: string;
	displayPath: string;
	preview: string;
	resolvedFromKind?: string | null;
}

/** The coms peer that served a dispatch: its registry address and session. A null
 * session means the registry could not tie the work to one session (it changed). */
export interface ComsPeerIdentity { address: string; sessionId: string | null; }

export interface ComsDispatchState {
	dispatchId?: string;
	def: { name: string };
	runCount: number;
	lastBackend?: "native" | "coms";
	comsPeerModel?: string;
	/** Set by each coms route, cleared when it starts; read with comsRouteIdentity. */
	comsPeer?: ComsPeerIdentity;
	contextPct: number;
	lastWork: string;
	comsAbort?: () => void;
}

export interface DriftJudgeInput {
	agentLabel: string;
	agentKey: string;
	task: string;
	scopeGlobs: string[];
	hubOwnedGlobs: string[];
	trail: string[];
	violation: { rule: string; terminal?: boolean; detail: string };
	/** Aborts the judge child. Cancellation is not an unavailable verdict. */
	signal?: AbortSignal;
	/** Unique per check/LLM attempt so a previous finally cannot unlink the new session. */
	sessionKey?: string;
}

export type { DriftJudgeOutcome };

interface SpawnResult {
	output: string;
	exitCode: number | null;
	spawnError?: string;
	termination?: { reason?: string };
}

export interface DispatchComsDeps {
	getIdentity(): ComsIdentity | null;
	resolveTarget(target: string): RegistryEntry | null;
	send(params: ComsSendParams, auditExtra?: Record<string, unknown>): Promise<ComsSendResult>;
	getPendingReply(msgId: string): PendingReply | undefined;
	deletePendingReply(msgId: string): void;
	retainPendingWriter?(agent: string, reply: PendingReply["promise"]): void;
	getSessionDir(): string;
	getWatchdogJudgeModel(): string | null;
	getResearcherModel(): string | null;
	displayName(name: string): string;
	safeAgentKey(name: string): string;
	safePathWithin(root: string, ...parts: string[]): string;
	appendInputArtifacts(task: string, artifacts: DispatchInputArtifactPreview[]): string;
	appendDeclaredScope(task: string, scopeGlobs: string[]): string;
	buildRulesProtocol(): string;
	buildDocsProtocol(): string;
	updateWidget(): void;
	spawnPiAgent(options: SpawnPiAgentOptions): Promise<SpawnResult>;
}

export interface ComsDispatchResult {
	output: string;
	exitCode: number;
	elapsed: number;
	abandoned?: boolean;
	pending?: boolean;
}

/** The peer identity a coms route recorded on its agent state, or null. */
export function comsRouteIdentity(state: unknown): ComsPeerIdentity | null {
	const peer = (state as { comsPeer?: unknown } | null | undefined)?.comsPeer as Partial<ComsPeerIdentity> | undefined;
	if (!peer || typeof peer.address !== "string" || !peer.address) return null;
	return { address: peer.address, sessionId: typeof peer.sessionId === "string" && peer.sessionId ? peer.sessionId : null };
}

async function dispatchViaComs(
	deps: DispatchComsDeps,
	state: ComsDispatchState,
	task: string,
	peerName: string,
	timeoutMs: number,
	allowNativeFallback: boolean,
	ctx: ExtensionContext,
	inputArtifacts: DispatchInputArtifactPreview[],
	scopeGlobs: string[],
	expectedSession?: string,
): Promise<ComsDispatchResult | null> {
 delete state.comsPeer;
 const binding=sessionRootsFromEnv();
 const targetCurrent=()=>{try{return sessionRootsFromEnv()?.targetId===binding?.targetId&&(!binding||validateSessionRoots(binding).targetId===binding.targetId);}catch{return false;}};
 const verified=(entry:RegistryEntry|null)=>{if(!targetCurrent())return false;if(binding?.mode!=='targeted')return true;try{const identity=deps.getIdentity();return entry?.targetId===binding.targetId&&identity?.targetId===binding.targetId&&typeof identity.baseProject==='string'&&identity.project===targetProject(identity.baseProject,binding)&&realpathSync(entry.cwd)===binding.executionRoot;}catch{return false;}};
	const peer = deps.resolveTarget(peerName);
	if (!peer || (expectedSession && peer.session_id !== expectedSession) || !deps.getIdentity() || !verified(peer)) {
		if (allowNativeFallback) return null;
		return { output: `coms dispatch failed: peer "${peerName}" left the pool (fallback: none).`, exitCode: 1, elapsed: 0 };
	}
	state.lastBackend = "coms";
	state.comsPeerModel = peer.model;
	// Review independence (plan task 5) compares this route's peer session with the change's authors.
	state.comsPeer = { address: peer.name, sessionId: typeof peer.session_id === "string" && peer.session_id ? peer.session_id : null };
	state.contextPct = peer.context_used_pct ?? 0;
	state.lastWork = `→ coms peer ${peer.name}...`;
	deps.updateWidget();

	const agentKey = deps.safeAgentKey(state.def.name);
	const runNumber = state.runCount;
	const dispatchProtocol = `

---
## Dispatch protocol (agent-hub)
You are serving a dispatched task as a standing peer; the dispatcher only receives this reply, so make it your complete final answer.
${SPECIALIST_CLARIFICATION}
${externalBlockedProtocol()}
${buildDeliverableProtocol(agentKey, runNumber, deps.safePathWithin(deps.getSessionDir(), "artifacts"), state.dispatchId ?? randomUUID())}
- If the task includes acceptance assertions (A1, A2, ...), include the structured return from skills/orchestration-verification/SKILL.md.` +
		deps.buildRulesProtocol() + deps.buildDocsProtocol();
	const prompt = deps.appendDeclaredScope(deps.appendInputArtifacts(task, inputArtifacts), scopeGlobs) + dispatchProtocol;

	const owner = currentDurableLocalRole();
	owner?.peerWait?.();
	const signal = owner?.signal;
	if (signal?.aborted) return { output: "Cancelled before peer delivery.", exitCode: 1, elapsed: 0, abandoned: true };
	let sent: ComsSendResult;
	try {
		sent = await deps.send({
			target: peer.name, expected_session:peer.session_id, require_delivery_v1:!!currentDurableLocalRole(),
			...(isReviewPersona(state.def.name) ? { review_protocol: "v1" as const } : {}),
			prompt,
			conversation_id: null,
			response_schema: null,
			reply_timeout_ms: timeoutMs,
			await_reply_on_lost_ack: true,
		}, { dispatched_as: state.def.name });
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		if (allowNativeFallback) {
			ctx.ui.notify(`${deps.displayName(state.def.name)}: coms peer unreachable (${msg}) — falling back to a native subagent.`, "warning");
			return null;
		}
		return { output: `coms dispatch to "${peer.name}" failed: ${msg} (fallback: none).`, exitCode: 1, elapsed: 0 };
	}
	const msgId = sent.msg_id;
	const entry = deps.getPendingReply(msgId)!;
	const timeoutPromise = new Promise<{ error: string }>(resolve => {
		entry.timer = setTimeout(() => resolve({ error: "timeout" }), timeoutMs);
		try { (entry.timer as any).unref?.(); } catch {}
	});
	let abandoned = false;
	const abortPromise = new Promise<{ error: string }>(resolve => {
		state.comsAbort = () => {
			if (abandoned) return;
			abandoned = true;
			try { sent.cancelDelivery?.(); } catch { /* The peer may still run. */ }
			resolve({ error: "abandoned" });
		};
	});
	const cancel = state.comsAbort!;
	signal?.addEventListener("abort", cancel, { once: true });
	if (signal?.aborted) cancel(); // cancelled while waiting for the send acknowledgement
	const outcome = await Promise.race([entry.promise, abortPromise, timeoutPromise]).finally(() => {
		signal?.removeEventListener("abort", cancel);
		state.comsAbort = undefined;
		if (entry.timer) clearTimeout(entry.timer);
		entry.timer = null;
	});
	if (abandoned || outcome.error === "timeout") {
		deps.retainPendingWriter?.(state.def.name, entry.promise);
	} else {
		deps.deletePendingReply(msgId);
	}

	const after = deps.resolveTarget(peer.name);
	// A peer that re-registered under another session may have done part of the work: unknown session.
	if (after && after.session_id !== peer.session_id) state.comsPeer = { address: peer.name, sessionId: null };
 if(binding?.mode==='targeted'&&(!verified(after)||after?.session_id!==peer.session_id))return {output:'coms result refused: target or peer ownership changed; no result was accepted.',exitCode:1,elapsed:0};
	if (after?.context_used_pct != null) state.contextPct = after.context_used_pct;
	if (abandoned) {
		return {
			output: `Dispatch to coms peer "${peer.name}" was abandoned by the operator (msg_id ${msgId}). The peer may still be working in its own pane — do NOT auto-retry or re-dispatch; wait for the operator's instruction.`,
			exitCode: 1,
			elapsed: 0,
			abandoned: true,
		};
	}
	const err = outcome.error;
	if (err === "timeout") {
		return {
			output: `coms dispatch pending after ${Math.round(timeoutMs / 1000)}s (msg_id ${msgId}). The peer may still complete; use coms_get/coms_await with this msg_id instead of re-dispatching.`,
			exitCode: 1,
			elapsed: 0,
			pending: true,
		};
	}
	if (err) return { output: `coms peer "${peer.name}" returned an error: ${err}`, exitCode: 1, elapsed: 0 };
	const response = (outcome as { response?: any }).response;
	return { output: typeof response === "string" ? response : JSON.stringify(response, null, 2), exitCode: 0, elapsed: 0 };
}

async function runDriftJudge(deps: DispatchComsDeps, input: DriftJudgeInput, ctx: ExtensionContext): Promise<DriftJudgeOutcome> {
	if (input.signal?.aborted) return { status: "cancelled" };
	const selection=profileService('watchdog');
	const model = selection?.model ?? deps.getWatchdogJudgeModel()
		?? deps.getResearcherModel()
		?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "openrouter/google/gemini-3-flash-preview");
	const judgeSession = deps.safePathWithin(deps.getSessionDir(), judgeSessionFileName(input.sessionKey || randomUUID()));
	try { unlinkSync(judgeSession); } catch {}
	try {
		const res = await deps.spawnPiAgent({
			model,
			tools: "read",
			thinking: selection?.thinking ?? "off",
			appendSystemPrompt: "You are a strict, terse runtime watchdog. Answer with exactly one VERDICT line.",
			sessionFile: judgeSession,
			signal: input.signal,
			prompt: buildJudgePrompt({
				agent: input.agentLabel,
				task: input.task,
				scopeGlobs: input.scopeGlobs,
				hubOwnedGlobs: input.hubOwnedGlobs,
				trail: input.trail,
				violation: input.violation,
			}),
			detached: true,
			turnDeadlineMs: 60_000,
		});
		if (input.signal?.aborted || res.termination?.reason === "cancelled") return { status: "cancelled" };
		if (res.spawnError || res.exitCode !== 0) return { status: "unavailable" };
		const parsed = parseJudgeVerdict(res.output);
		if (!parsed) return { status: "unavailable" };
		return { status: "verdict", verdict: parsed.verdict, reason: parsed.reason };
	} catch {
		return input.signal?.aborted ? { status: "cancelled" } : { status: "unavailable" };
	}
	finally { try { unlinkSync(judgeSession); } catch {} }
}

async function runReturnExtraction(deps: DispatchComsDeps, returnPath: string, assertionIds: string[]): Promise<any | null> {
	const extractSession = deps.safePathWithin(deps.getSessionDir(), extractionSessionName(returnPath));
	try { unlinkSync(extractSession); } catch {}
	try {
		const res = await deps.spawnPiAgent({
			model: profileService('return-extractor')?.model ?? EXTRACTION_MODEL,
			tools: "read",
			thinking: profileService('return-extractor')?.thinking ?? "off",
			appendSystemPrompt: "You restate an existing report in a fixed format. You never judge the work and never invent evidence.",
			sessionFile: extractSession,
			prompt: buildExtractionPrompt({ returnPath, assertionIds }),
			detached: true,
			turnDeadlineMs: EXTRACTION_DEADLINE_MS,
		});
		if (res.spawnError || res.exitCode !== 0) return null;
		return parseStructuredReturn(res.output);
	} catch { return null; }
	finally { try { unlinkSync(extractSession); } catch {} }
}

export function createDispatchComs(deps: DispatchComsDeps) {
	return {
		dispatchViaComs: (
			state: ComsDispatchState,
			task: string,
			peerName: string,
			timeoutMs: number,
			allowNativeFallback: boolean,
			ctx: ExtensionContext,
			inputArtifacts: DispatchInputArtifactPreview[],
			scopeGlobs: string[],
			expectedSession?: string,
		) => dispatchViaComs(deps, state, task, peerName, timeoutMs, allowNativeFallback, ctx, inputArtifacts, scopeGlobs, expectedSession),
		runDriftJudge: (input: DriftJudgeInput, ctx: ExtensionContext) => runDriftJudge(deps, input, ctx),
		runReturnExtraction: (returnPath: string, assertionIds: string[], _ctx?: ExtensionContext) => runReturnExtraction(deps, returnPath, assertionIds),
	};
}
