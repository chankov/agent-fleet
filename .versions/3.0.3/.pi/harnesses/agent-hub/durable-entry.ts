import { lookupPeerResult, publishPeerResults, peerResultSpec } from './durable-peer-results.ts';
import type { ComsPeer } from '../lib/coms-core.ts';
import { explicitPeerIntent } from "./capability-packs.ts";
import { cancelAgent, requestStop, statusSpec, stopSpec, type observeDispatch } from "./background-status.ts";
import {durableSessionStats} from './durable-session-stats.ts';
import type {SessionStats} from '@earendil-works/pi-coding-agent';
import type {UsageState} from '@earendil-works/pi-durable';
import {checkStoreDefinition,checkConversationSchema} from './durable-format.ts';
import {decisionScope} from '../lib/durable-decision-scope.ts';
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Container, Markdown, Text, replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { getAgentDir, getMarkdownTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { cancelPath, reconcilePath, stoppedPath, durableHubStoreAddress, durableState, fleetBinding, findFleetBinding, readFleetPhase, writeFleetPhase, processInstance, reserveCommand, admissionPath, type DurableState, type FleetPhase, type OperatorToolSpec, type HostAdmission, commandPath, digest, worktreeIdentity, privateDirectory, publishRecord, readRecord, receiptPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";

import { refused, requestEndedMeanwhile, requestNotCurrent, serveSubmissionRead, type SubmissionDispatchTool, type SubmissionToolCall } from "./durable-read-channel.ts";
import { type ActivitySummary, isLiveSnapshot, renderActivity, liveOperator, liveWaitsForHuman, livePanel } from "./durable-live.ts";
import type { OperatorView } from "../lib/operator-view.ts";
import type { ExecutionHistoryStore } from "./ui/history-store.ts";
import { withDurableLocalRole, type DurableLaunchedRun, type DurableLocalRoleCall, type DurableLocalRoleContext } from './durable-local-role-context.ts';
import { readDurableAssignments, type DurableAssignment } from "./durable-assignment-ledger.ts";
import { checkScope } from './scope-gate.js';
import type { createSubmissionRoleResult, ResearchBudgetStop } from "./durable-session-read.ts";

// A successful dispatch call may have returned only a handle. A worker
// success requires a terminal outcome bound to a physical dispatch.
function restoredStatus(call: ActivitySummary, worker?: DurableAssignment) {
	if (call.status !== "done") return "error";
	if (call.tool === "spawn_research" || (call.blocking && !call.backgroundRun)) return "done";
	if (worker?.state === "succeeded" && worker.dispatchId) return "done";
	if (worker?.state === "failed" || worker?.state === "refused") return "error";
	return "idle";
}

function panelDirectory(kind: "decision" | "durable"): string | undefined {
	const { AGENT_FLEET_MONITOR_RUNTIME_DIR: root, AGENT_FLEET_PROFILE_ID: profile, HERDR_PANE_ID: pane } = process.env;
	if (!root || !isAbsolute(root) || !profile || !pane) return undefined;
	const dir = join(root, `${kind}-${digest(`${profile}\0${pane}`)}`);
	try { privateDirectory(root); privateDirectory(dir); return dir; }
	catch { return undefined; }
}

export type SubmissionRead = ((path: string) => Promise<string>) & { research?: (args: Record<string, unknown>, owner: DurableLocalRoleCall) => Promise<{ text: string; budgetStop?: ResearchBudgetStop }>; dispatch?: (args: Record<string, unknown>, owner: DurableLocalRoleCall, tool: SubmissionDispatchTool) => Promise<string> };
type SubmissionBudgetStop = ResearchBudgetStop & Pick<HubDurableCommand, 'requestId' | 'worktreeIdentity'> & NonNullable<HubDurableCommand['fleetTask']>;
export type SubmissionReadFactory = (signal: AbortSignal) => SubmissionRead & { dispatchResult?: ReturnType<typeof createSubmissionRoleResult>; researchResult?: ReturnType<typeof createSubmissionRoleResult>; tool?: SubmissionToolCall };
// Served by their own Durable paths; every other active tool is forwarded as is.
// Message types drawn by this module's renderers instead of Pi's labelled box.
const RENDERED = new Set(["hub-durable-input", "hub-durable-activity", "hub-durable-result"]);
/** The agent a Durable conversation talks to, unless a message names another one. */
export const DEFAULT_AGENT = "Operator";
export const resultLabel = (agent = DEFAULT_AGENT) => `${agent} Result`;
export const sendLabel = (agent = DEFAULT_AGENT) => `To ${agent}`;
/** The agent named in a message's details, cleaned for one terminal line. */
export function agentOf(details: unknown): string {
	const name = details && typeof details === "object" ? (details as { agent?: unknown }).agent : undefined;
	const clean = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 40) : "";
	return clean || DEFAULT_AGENT;
}
/**
 * A full-width rule carrying `label`: at its left end for what an agent returns, at
 * its right end for what is sent to it, like the two sides of a chat.
 */
export function labelRule(width: number, label: string, align: "left" | "right", rule = (text: string) => text, accent = (text: string) => text): string {
	const used = visibleWidth(` ${label} ──`);
	if (width <= used) return truncateToWidth(accent(label), Math.max(0, width));
	const fill = "─".repeat(width - used);
	return align === "left" ? rule("── ") + accent(label) + rule(" " + fill) : rule(fill + " ") + accent(label) + rule(" ──");
}
// A pending Damage-Control decision for an operator tool stays answerable this long.
const OPERATOR_DECISION_MS = 30 * 60_000;
/** Forwarded tools that only wait for a peer reply; they run beside the request's other calls. */
const DURABLE_WAIT_TOOLS: ReadonlySet<string> = new Set(['coms_await']);
/** A Durable request's default wait for one peer reply. The Legacy default (30 minutes) would hold the whole turn. */
export const DURABLE_COMS_AWAIT_MS = 2 * 60_000;
const DURABLE_OWN_TOOLS = new Set(['read', 'spawn_research', 'dispatch_agent', 'set_risk_scope', 'coms_list', 'coms_send', 'coms_get', 'request_compaction']);
/** The command that reattaches a Hub to a Durable conversation. Its id is the first Pi session's id and never changes. */
export function durableResumeCommand(sessionId: string, project = "default"): string {
	return `just fleet --fleet-session ${sessionId}${project && project !== "default" ? ` --project ${project}` : ""}`;
}
/** One Durable request is the operator's turn: the Hub goal settles after it (goal-runtime.ts). */
export interface DurableTurnEvents {
	/** A request of this process was admitted and its host started. */
	started(text: string): void;
	/** That request has ended: a receipt exists, it was stopped, or its effect is unknown. */
	settled(ctx: ExtensionContext, outcome: { state: DurableState; cancelled: boolean; /** The receipt's failure, e.g. "host_not_started". */ failure?: string }): void;
	/** What the operator line shows changed; the panel repaints. */
	display?(): void;
	contextChanged?(): void;
	/** A message sent while a request ran was not read by it: submit it as ordinary input now. */
	undelivered?(ctx: ExtensionContext, text: string): void;
}
interface BackgroundAgent {
	peerWait?: boolean;
	stopSource?: "human" | "operator";
	confirmed?: boolean;
	unconfirmed?: boolean;
	current(): boolean;
	snapshot?: () => ReturnType<typeof observeDispatch>;
	readonly id: string;
	readonly agent: string;
	readonly task: string;
	readonly tracked: boolean;
	readonly isolatedScope?: readonly string[];
	readonly startedAt: number;
	readonly run: AbortController;
	stopped: boolean;
}
type DurableInstructionResult = { text: string; sourceEntryId: string };
type DurableInstructionDone = (result?: DurableInstructionResult) => void;

export function createDurableEntry(pi: ExtensionAPI, getInstructions: () => Promise<string>, grant?: SubmissionReadFactory, hostScript = fileURLToPath(new URL("./durable-entry-host.ts", import.meta.url)), getFleetTask?: () => HubDurableCommand["fleetTask"], persistBinding?: (binding:unknown)=>void, getFleetPhase?: () => FleetPhase, getFleetRunMs?: () => number, getEvidenceSessionDir?: () => string, turns?: DurableTurnEvents, history?: Pick<ExecutionHistoryStore, "startDurableTurn" | "endDurableTurn" | "withDurableRequest" | "withDurableTool" | "entries" | "start" | "end">) {
	// Requests this attachment submitted and has not seen end. A new host may not
	// have published its owner record yet, so absence of an owner isn't completion.
	const liveTurns = new Map<string, { exited: boolean; instructionDone?: DurableInstructionDone }>();
	const inRequest = <T>(requestId: string, run: () => T): T => history ? history.withDurableRequest(requestId, run) : run();
	// Display only: the request in flight, as the below-editor operator line shows it.
	let operatorNow: OperatorView | null = null;
	// This process attached to an existing Durable session; and the Pi journal that session last wrote to.
	let attached = false, previousJournalFile: string | undefined;
	let resumeCommand: string | undefined, resumeHintInstalled = false;
 const leases = new Set<AbortController>();
 const revoke = () => { for (const lease of leases) lease.abort(); leases.clear(); };
	let ctx: ExtensionContext | undefined;
	// Pi hands every event a new context object, so a request compares the session it was admitted
	// in, never the object: a message typed while an agent works (a steer) must not look like a detach.
	const sameAttachment = (now: ExtensionContext | undefined, then: ExtensionContext | undefined): boolean =>
		!!now && !!then && now.sessionManager === then.sessionManager;
	let dir: string | undefined;
	let roleSession: Pick<DurableLocalRoleContext, 'agentDirectory' | 'project' | 'hubSession'> | undefined;
	let timer: NodeJS.Timeout | undefined;
	let usedAttachment = false;
	const projectionCut = randomUUID();
	let cutting = false;
	let pendingProjection: HubDurableReceipt["projection"];
	let shownHead: number | undefined;
	// Commands and terminal receipts are immutable once linked into the store.
	const cache = new Map<string, { key: string; command: HubDurableCommand; result?: HubDurableReceipt }>();
	const shown = new Set<string>();
	const projected = new Map<string, string>();
	// Display cache only. Receipt-backed rows can still gain a phase, stop or budget
	// record. Invalidate those on change and rotate through a bounded sample on
	// every poll, including on filesystems where watch is unavailable or lossy.
	const settledStates = new Map<string, DurableState>();
	let changes: FSWatcher | undefined;
	let lastSubmission: { key: string; command: HubDurableCommand } | undefined;
	const sameTask = (command: HubDurableCommand) => {
		const current = getFleetTask?.(), bound = command.fleetTask;
		return !bound || (current?.taskId === bound.taskId && current.inputRevision === bound.inputRevision);
	};
	const stateLabels: Record<DurableState, string> = { running: "running", waiting_decision: "awaiting decision", cancelling: "cancelling", stopped: "stopped", effect_unknown: "effect unknown", accepted: "accepted" };
	let usage: UsageState | undefined;
	let totalTokens: number | undefined;
	let measured: HubDurableReceipt["operatorContext"];
	function observeContext(next: HubDurableReceipt["operatorContext"]) {
		if (next && Number.isSafeInteger(next.entry) && next.entry >= (measured?.entry ?? 0) &&
			Number.isFinite(next.percent) && next.percent >= 0) measured = next;
	}
	let displayedStatus: string | undefined;
	const unknownEffects = new Set<string>();
	const waits = new Set<string>();
	const shownAdmissions = new Set<string>();
	const shownInputs = new Set<string>();
	let liveShown: string | undefined;
	// Schemas of the active tools at admission; JSON round-trip drops TypeBox symbols.
	const toolSpec = (tool: { name: string; description?: string; parameters?: unknown }): OperatorToolSpec =>
		({ name: tool.name, description: tool.description ?? '', parameters: JSON.parse(JSON.stringify(tool.parameters ?? { type: 'object', properties: {} })) as Record<string, unknown> });
	const fleetToolSpecs = () => pi.getAllTools().filter(tool => tool.name === 'dispatch_agent' || tool.name === 'spawn_research').map(toolSpec);
	const operatorToolSpecs = (local: boolean) => {
		const active = new Set(pi.getActiveTools());
		return [statusSpec, stopSpec, ...(local && active.has('coms_get') ? [peerResultSpec] : []),
			...pi.getAllTools().filter(tool => tool.name !== peerResultSpec.name && tool.name !== statusSpec.name && tool.name !== stopSpec.name && active.has(tool.name) && !DURABLE_OWN_TOOLS.has(tool.name))
			.map(tool => ({ name: tool.name, description: tool.description ?? '', parameters: JSON.parse(JSON.stringify(tool.parameters ?? { type: 'object', properties: {} })) as Record<string, unknown> }))];
	};
	const clean = (text: string) => replaceControlCharacters(stripTerminalSequences(text));
	// Pi's native transcript wraps full messages and owns scrollback.
	const show = (customType: string, content: string, details?: unknown) => {
		if ((ctx?.mode === "print" || ctx?.mode === "json") && ["hub-durable-error","hub-durable-failure"].includes(customType)) { console.error(content); process.exitCode=1; }
		if (ctx?.mode === 'tui') {
			if (customType === 'hub-durable-admission' || customType === 'hub-durable-binding') return;
			if (customType === 'hub-durable-state' && (details as {state:string}).state !== 'accepted') return;
			content = stripTerminalSequences(content).split('\n').map(replaceControlCharacters).join('\n');
			if (customType !== 'hub-durable-error' && !RENDERED.has(customType)) content = customType.slice('hub-durable-'.length) + ': ' + content;
		}
		pi.sendMessage({ customType, content, details, display: true }, { triggerTurn: false });
	};

	let peerInbox: ComsPeer['peerInbox'] | undefined;
	const inbox = () => ctx && roleSession && peerInbox?.(JSON.stringify([roleSession.agentDirectory, roleSession.hubSession]), ctx.cwd);
	let nextPeerCheck = 0;
	function checkPeers() {
		if (Date.now() < nextPeerCheck) return;
		nextPeerCheck = Date.now() + 1000;
		const box = inbox();
		if (box && !publishPeerResults(box, (text, row) => show('hub-durable-peer', text, row)))
			nextPeerCheck = Infinity;
	}
	pi.registerCommand('hub-peer-result', {
		description: 'Read a saved external reply by message ID or exact peer name without contacting the peer',
		handler: async input => {
			const key = input.trim();
			const box = inbox();
			const byId = box?.list().some(row => row.id === key);
			show('hub-durable-peer', lookupPeerResult(box, byId ? {msg_id:key} : {peer:key}));
		},
	});

	function observe() {
		if (!dir || cutting) return;
		try { checkPeers(); } catch { /* Retry on the next poll without affecting the operator. */ }
		let refresh = 8;
		for (const key of settledStates.keys()) {
			if (refresh-- === 0) break;
			settledStates.delete(key);
		}
		const files = readdirSync(dir);
		const stopFiles = new Map<string, string[]>();
		for (const name of files) {
			const match = /^([a-f0-9]{64})\.research-budget\.[0-9a-f-]{36}\.json$/i.exec(name);
			if (!match) continue;
			const names = stopFiles.get(match[1]) ?? [];
			names.push(name); stopFiles.set(match[1], names);
		}
		const records = files.flatMap(name => {
			if (!/^[a-f0-9]{64}\.command\.json$/.test(name)) return [];
			const key = name.slice(0, 64);
			let record = cache.get(key);
			if (!record) {
				const command = readRecord<HubDurableCommand>(commandPath(dir!, key));
				if (!command) return [];
				record = { key, command };
				cache.set(key, record);
			}
			record.result ??= readRecord<HubDurableReceipt>(receiptPath(dir!, key));
			return [record];
		}).sort((a, b) => a.command.admittedAt - b.command.admittedAt);
		const previousPercent = measured?.percent;
		for (const record of records) observeContext(record.result?.operatorContext);
		const checkpoint = records.filter(r => r.result?.projection).sort((a,b) => {
			const x = a.result!.projection!, y = b.result!.projection!;
			return y.head - x.head || (y.retained.at(-1) ?? 0) - (x.retained.at(-1) ?? 0);
		})[0]?.result;
		const projection = checkpoint?.projection;
		const retained = new Set(projection?.retained);
		if (projection && projection.head !== shownHead) {
			// A live Pi transcript needs an actual context boundary, not another summary message.
			if (ctx?.mode === "tui") {
				// Existing transcript entries remain scrollable across a compaction.
			} else if (shownInputs.size || shown.size) {
				pendingProjection = projection;
				cutting = true;
				const attached = ctx;
				ctx!.compact({ customInstructions: projectionCut, onError: () => {
					if (!sameAttachment(ctx, attached) || pendingProjection !== projection) return;
					cutting = false;
					pendingProjection = undefined;
					shownHead = projection.head;
					show("hub-durable-compaction", projection.summary, { entryId: projection.head });
					show("hub-durable-notice", "Pi could not trim its local display. Reattach for the compacted view; Durable history is unchanged.");
				} });
				return;
			}
			shownHead = projection.head;
			show("hub-durable-compaction", projection.summary, { entryId: projection.head, conversationUsage: checkpoint && "conversationUsage" in checkpoint ? checkpoint.conversationUsage : undefined });
		}
		// Legacy summaries have no membership IDs: never infer retention from text.
		const legacyCut = [...records].reverse().find(r => r.result && "summary" in r.result && !r.result.projection);
		if (projection && ctx?.mode !== "tui") records.sort((a, b) => {
			const position = (r: typeof a) => r.result && "text" in r.result ? r.result.answerEntry ?? -Infinity : Infinity;
			return position(a) - position(b);
		});
		const counts = new Map<DurableState, number>();
		const settledTurns: Parameters<DurableTurnEvents["settled"]>[1][] = [];
		const settledInstructions: Array<() => void> = [];
		let operatorSeen: OperatorView | null = null;
		let liveLines: ReturnType<typeof livePanel> | undefined;
		for (const { key, command, result } of records) {
			const liveTurn = liveTurns.get(key);
			const cached = !liveTurn && shown.has(key) && settledStates.get(key);
			if (cached) {
				counts.set(cached, (counts.get(cached) ?? 0) + 1);
				continue;
			}
			const fleetPhase = readFleetPhase(dir, key);
			let instructionResult: DurableInstructionResult | undefined;
			let instructionSettled = false;
			let state = durableState(dir, key, result, fleetPhase);
			if (liveTurn && state === "stopped" && !result && !liveTurn.exited && !readRecord(stoppedPath(dir, key))) state = "running";
			// The host marks the request active a moment before it records itself as owner. While the host this
			// process started is still alive, that gap is a running request, not an unknown effect.
			else if (liveTurn && state === "effect_unknown" && !result && !liveTurn.exited) state = "running";
			counts.set(state, (counts.get(state) ?? 0) + 1);
			if (liveTurn && (state === "accepted" || state === "effect_unknown" || state === "stopped")) {
				liveTurns.delete(key);
				const cancelled = !!readRecord(cancelPath(dir, key));
				history?.endDurableTurn(command.requestId, state === "effect_unknown" ? "error"
					: cancelled ? "idle" : result && !("failure" in result) ? "done" : "error");
				settledTurns.push({ state, cancelled, ...(result && "failure" in result ? { failure: result.failure } : {}) });
				const done = liveTurn.instructionDone;
				if (done) {
					instructionSettled = !cancelled;
					settledInstructions.push(() => done(instructionResult));
				}
			}
			const budgetStops = (stopFiles.get(key) ?? []).sort().flatMap(name => {
				const stop = readRecord<SubmissionBudgetStop>(join(dir!, name));
				return stop && command.fleetTask && stop.requestId === command.requestId && stop.worktreeIdentity === command.worktreeIdentity && stop.taskId === command.fleetTask.taskId && stop.inputRevision === command.fleetTask.inputRevision && (stop.reason === 'turn_timeout' || stop.reason === 'tool_timeout' || stop.reason === 'silence_timeout') && name === `${key}.research-budget.${stop.dispatchId}.json` && typeof stop.terminationConfirmed === 'boolean'
					? [{ reason: stop.reason, dispatchId: stop.dispatchId, terminationConfirmed: stop.terminationConfirmed }] : [];
			});
			const details = { requestId: command.requestId, ...command.fleetTask, state, ...fleetPhase, ...(budgetStops.length ? { budgetStops } : {}) };
			const encoded = JSON.stringify(details);
			if (projected.get(key) !== encoded) {
				projected.set(key, encoded);
				const request = replaceControlCharacters(stripTerminalSequences(command.requestId));
				const revision = state === "accepted" ? ` · revision ${fleetPhase?.acceptance?.revision}` : "";
				const budget = budgetStops.map(stop => ` · research ${stop.reason} (${stop.terminationConfirmed ? 'termination confirmed' : 'termination unconfirmed'})`).join('');
				show("hub-durable-state", `Durable Hub · ${stateLabels[state]}${fleetPhase ? ` · ${fleetPhase.phase}` : ""}${revision}${budget} · request ${request}`, details);
			}
			if (result) settledStates.set(key, state);
			if (shown.has(key)) continue;
			const failure = result && "failure" in result;
			const legacy = result && "text" in result && result.inputEntry === undefined && result.answerEntry === undefined;
			if (ctx?.mode !== "tui" && !failure && (!projection || legacy) && legacyCut && command.admittedAt < legacyCut.command.admittedAt) continue;
			const inputVisible = ctx?.mode === "tui" || !projection || legacy || (result && "inputEntry" in result && retained.has(result.inputEntry!));
			const answerVisible = ctx?.mode === "tui" || !projection || legacy || (result && "answerEntry" in result && retained.has(result.answerEntry!));
			if (!shownInputs.has(key) && command.display && inputVisible) {
				shownInputs.add(key);
				const text = typeof command.content === "string" ? command.content : command.content.map(block => block.type === "text" ? block.text : "[image attachment]").join("\n");
				show("hub-durable-input", text, { requestId: command.requestId });
			}
			if ((!projection || !result) && !shownAdmissions.has(key)) {
				const admission = readRecord<HostAdmission>(admissionPath(dir, key));
				if (admission) {
					shownAdmissions.add(key);
					show("hub-durable-admission", "submissionId" in admission ? `Durable submission ${admission.submissionId}` : `Durable compaction ${admission.compactionTaskId}`, admission);
				}
			}
			if (!result) {
				// Display only: the host's latest projection of the running turn.
				if (ctx?.mode === "tui" && !operatorSeen && (state === "running" || state === "waiting_decision" || state === "cancelling")) {
					operatorSeen = state === "waiting_decision" ? { state: "waiting", label: "a guard decision" } : { state: "working", phase: state === "cancelling" ? "cancelling" : "starting", startedAt: command.admittedAt };
					try {
						const snapshot = readRecord<unknown>(join(dir, `${key}.live.json`));
						if (isLiveSnapshot(snapshot)) {
							observeContext(snapshot.operatorContext);
							// The operator line below the editor carries the header; this widget keeps the calls and the text.
							const lines = livePanel(snapshot, Date.now(), clean, 6, false);
							if (lines().length) liveLines = lines;
							// A question to the human is not work in progress: the line says the operator needs you.
							if (operatorSeen.state === "working" && state === "running") operatorSeen = liveWaitsForHuman(snapshot) ? { state: "waiting", label: "answer the operator's question" } : { state: "working", ...liveOperator(snapshot) };
						}
					} catch { /* A torn or unreadable display file shows nothing. */ }
				}
                const wait = readRecord<{id:string;expiresAt?:number}>(join(dir,`${key}.wait.json`));
                if (wait?.expiresAt && Date.now()>=wait.expiresAt && !waits.has(key+':expired') && !existsSync(join(dir,`${key}.wait-end.json`))) { waits.add(key+':expired'); show('hub-durable-expired','Guarded read time budget exhausted; late approval cannot grant access.',{requestId:command.requestId,decisionId:wait.id}); }
                if (state === "waiting_decision" && wait && !waits.has(key)) {
                    waits.add(key); show('hub-durable-wait','Guard decision pending; observing does not authorize or repeat it.',{state:'waiting_decision',decisionId:wait.id,requestId:command.requestId});
                }
                if (state === "effect_unknown" && !unknownEffects.has(key)) {
                    unknownEffects.add(key);
                    show('hub-durable-unknown','Effect unknown: host identity cannot be confirmed and no receipt exists. No automatic replay. Inspect the effects, then close it with /hub-reconcile '+command.requestId+' to accept new input.',{requestId:command.requestId,state:'effect_unknown'});
                }
                continue;
            }
			shown.add(key);
			// A receipt may become visible before the helper exits. Report it once
			// to the submitting window, before the goal settles or the next input.
			if (liveTurn && "failure" in result && result.failure === "host_not_started") {
				show("hub-durable-error", "Durable Hub could not start its host for this message, so nothing ran. Send it again.");
			}
			if (result.conversationUsage) {
				const total = Object.values(result.conversationUsage.models).reduce((sum, value) => sum + value.totalTokens,0);
				if (total >= (totalTokens ?? 0)) { usage=result.conversationUsage; totalTokens=total; }
			}
			// Failures are operational receipts, not conversation turns; compaction
			// must never hide an interrupted or unanswered submission.
			if (!answerVisible && !("failure" in result)) continue;
			const activity = Array.isArray(result.activity) ? renderActivity(result.activity, clean) : undefined;
			if (activity) show("hub-durable-activity", activity, { requestId: command.requestId });
			show(failure ? "hub-durable-failure" : command.compact ? "hub-durable-compaction" : "hub-durable-result",
				"failure" in result ? `Durable Hub: ${result.failure}` : "summary" in result ? result.summary : result.text,
				liveTurn?.instructionDone ? { ...result, requestId: command.requestId } : result);
			if (instructionSettled && "text" in result && result.text.trim() && ctx) {
				const sourceEntryId = ctx.sessionManager.getLeafId();
				const entry = sourceEntryId && ctx.sessionManager.getEntry(sourceEntryId);
				if (sourceEntryId && entry && entry.type === "custom_message" && entry.customType === "hub-durable-result" &&
					(entry.details as { requestId?: string } | undefined)?.requestId === command.requestId) {
					instructionResult = { text: result.text, sourceEntryId };
				}
			}
		}
		// After the receipts are shown: the goal's next turn follows what the human can read.
		if (ctx) for (const outcome of settledTurns) { try { turns?.settled(ctx, outcome); } catch (error) { report(error); } }
		for (const finish of settledInstructions) finish();
		// The turn ended before it read what the human sent meanwhile: that message is the next request.
		if (ctx && settledTurns.length && !liveTurns.size && steers.length) {
			const text = steers.splice(0).join("\n\n");
			const blocked = needsPeerTurn && settledTurns.some(turn => turn.cancelled || turn.state === "effect_unknown");
			needsPeerTurn = false;
			if (blocked) show("hub-durable-notice", "Peer request not submitted after cancellation or an unknown outcome.");
			else try { turns?.undelivered?.(ctx, text); } catch (error) { report(error); }
		}
		flushAgentResults();
		const live = liveLines?.().join("\n");
		if (ctx?.mode === "tui" && live !== liveShown) {
			liveShown = live;
			if (liveLines) {
				const lines = liveLines;
				// Recheck on resize, leaving room for the editor, transcript and goal panel.
				ctx.ui.setWidget("hub-durable-live", tui => ({
					render: width => lines(Math.floor(tui.terminal.rows / 4)).map(line => truncateToWidth(line, width)),
					invalidate() {},
				}));
			}
			else ctx.ui.setWidget("hub-durable-live", undefined);
		}
		if (operatorSeen?.state === "working" && totalTokens !== undefined) operatorSeen.detail = `${totalTokens} model tokens`;
		// What the human sent meanwhile waits for the turn's next tool call; say so instead of looking ignored.
		if (operatorSeen?.state === "working" && steers.length) operatorSeen.detail = `${steers.length === 1 ? "your message waits" : `${steers.length} of your messages wait`} for its next step · /hub-stop interrupts`;
		const operatorChanged = JSON.stringify(operatorSeen) !== JSON.stringify(operatorNow);
		operatorNow = operatorSeen;
		if (Math.round(previousPercent ?? -1) !== Math.round(measured?.percent ?? -1)) {
			try { turns?.contextChanged?.(); } catch { /* display only */ }
		}
		if (operatorChanged || previousPercent !== measured?.percent) { try { turns?.display?.(); } catch { /* display only */ } }
		const status = `Durable Hub${[...counts].map(([state, n]) => ` · ${n} ${stateLabels[state]}`).join("")}${totalTokens === undefined ? "" : ` · ${totalTokens} model tokens`}`;
		if (status !== displayedStatus) {
			displayedStatus = status;
			ctx?.ui.setStatus("hub-durable",status);
		}

	}

	pi.registerCommand('hub-cancel-decision',{description:'Cancel a pending Durable guard decision by its exact ID',handler:async (id)=>{
        if (!dir || !/^[a-f0-9-]{36}$/.test(id.trim())) return;
        for(const [key,{command}] of cache){
          const wait=readRecord<{id:string}>(join(dir,`${key}.wait.json`));
          if(wait?.id!==id.trim() || existsSync(join(dir,`${key}.wait-end.json`)) || existsSync(receiptPath(dir,key)))continue;
          if (!publishRecord(join(dir,`${key}.wait-end.json`),{id:wait.id,cancelled:true})) continue;
          show('hub-durable-cancelled','Pending decision cancelled; a late approval cannot grant read.',{requestId:command.requestId,decisionId:wait.id});
        }
    }});
	// Sending a message no longer interrupts a running request, so stopping one needs no request id.
	pi.registerCommand("hub-stop", { description: "Stop the running Durable Hub request and its agents; /hub-stop <agent> stops one background agent", handler: async name => {
		if (!dir) return;
		let stopped = 0;
		const only = String(name ?? "").trim().toLowerCase();
		if (only) {
			for (const agent of backgroundAgents.values()) if (!agent.stopped && (agent.agent.toLowerCase() === only || agent.id === only)) { cancelAgent(agent, "human"); stopped++; show("hub-durable-notice", agent.peerWait ? "Stopping the wait. The peer may still run." : `Stopping ${agent.agent}; its process is being closed.`); }
			if (!stopped) show("hub-durable-notice", `No background agent named ${only} is working.${backgroundAgents.size ? ` Working: ${[...backgroundAgents.values()].map(agent => agent.agent).join(", ")}.` : ""}`);
			return;
		}
		if (flushingResults || agentResults.some(result => result.wake)) {
			flushingResults = undefined;
			agentResults.length = 0;
			stopped++;
			show("hub-durable-notice", "Stopped the pending agent result before submission.");
		}
		for (const key of liveTurns.keys()) {
			const command = readRecord<HubDurableCommand>(commandPath(dir, key));
			if (!command || readRecord(receiptPath(dir, key))) continue;
			if (publishRecord(cancelPath(dir, key), { requestId: command.requestId, ...command.fleetTask, requestedAt: Date.now() })) stopped++;
		}
		for (const agent of backgroundAgents.values()) if (!agent.stopped) { cancelAgent(agent, "human"); stopped++; show("hub-durable-notice", agent.peerWait ? "Stopping the wait. The peer may still run." : `Stopping ${agent.agent}; its process is being closed.`); }
		if (!stopped) show("hub-durable-notice", "No Durable Hub request is running.");
		observe();
	} });
	pi.registerCommand("hub-cancel", { description: "Cancel a Durable Hub request by its exact request ID", handler: async id => {
		if (!dir || !id.trim()) return;
		const key = digest(id.trim());
		const command = readRecord<HubDurableCommand>(commandPath(dir, key));
		if (command?.requestId !== id.trim() || readRecord(receiptPath(dir, key))) return;
		publishRecord(cancelPath(dir, key), { requestId: command.requestId, ...command.fleetTask, requestedAt: Date.now() });
		// The host first aborts the Durable root, then closes IPC. The live
		// research binding also monitors this cancel record independently.
		observe();
	} });
	// The only exit from "effect unknown". The operator inspects the effects first;
	// the request is closed as interrupted and is never resumed or replayed.
	pi.registerCommand("hub-reconcile", { description: "Close an interrupted Durable Hub request (effect unknown) by its exact request ID, without replaying it", handler: async id => {
		const directory = dir, requestId = id.trim();
		if (!directory || !requestId) return;
		const key = digest(requestId);
		const command = readRecord<HubDurableCommand>(commandPath(directory, key));
		if (command?.requestId !== requestId) { show("hub-durable-error", "Unknown Durable request ID in this session."); return; }
		if (command.worktreeIdentity !== worktreeIdentity(ctx!.cwd)) {
			show("hub-durable-error", "Cannot reconcile a request from a replaced worktree.");
			return;
		}
		if (durableState(directory, key, readRecord<HubDurableReceipt>(receiptPath(directory, key)), readFleetPhase(directory, key)) !== "effect_unknown" || readRecord(join(directory, "active.json")) !== key) {
			show("hub-durable-error", "Only an interrupted request with an unknown effect can be reconciled.");
			return;
		}
		publishRecord(reconcilePath(directory, key), { requestId, ...command.fleetTask, requestedAt: Date.now() });
		const child = spawn(process.execPath, [...process.execArgv.filter(arg => ["--preserve-symlinks", "--preserve-symlinks-main", "--experimental-strip-types"].includes(arg)), hostScript, directory, key, "reconcile"], { cwd: ctx?.cwd, stdio: "ignore", detached: true });
		const failed = () => { if (dir === directory) show("hub-durable-error", "Durable Hub could not reconcile the request; it remains unknown and nothing was replayed."); };
		child.on("error", failed);
		child.on("exit", code => {
			if (code !== 0) { failed(); return; }
			if (dir !== directory) return;
			show("hub-durable-reconciled", "Interrupted request closed without replay. Its earlier effects were not verified or undone; existing worker reservations may still apply.", { requestId });
			observe();
		});
		child.unref();
	} });
	// A detached host can still publish its receipt. Only the window's work and
	// display are revoked here, before another attachment can accept messages.
	function detach() {
		if (timer) clearInterval(timer);
		changes?.close();
		changes = undefined;
		settledStates.clear();
		dir = undefined;
		roleSession = undefined;
		revoke();
		for (const agent of backgroundAgents.values()) agent.run.abort();
		backgroundAgents.clear();
		stoppedRuns.clear();
		agentResults.length = 0;
		flushingResults = undefined;
		steers.length = 0;
		needsPeerTurn = false;
		// Detach is not a terminal receipt for a pending peer instruction.
		liveTurns.clear();
		tuiTail = Promise.resolve();
		previousTuiReceipt = undefined;
		operatorNow = null;
		if (liveShown) {
			try { ctx?.ui.setWidget("hub-durable-live", undefined); } catch { /* UI already closed */ }
			liveShown = undefined;
		}
		ctx = undefined;
	}
	pi.on("session_start", (_event, next) => {
		detach();
		ctx = next;
		cache.clear();
		projected.clear();
		lastSubmission = undefined;
		cutting = false; pendingProjection = undefined; shownHead = undefined;
		shown.clear();
		shownInputs.clear();
		waits.clear(); shownAdmissions.clear(); unknownEffects.clear();
		measured = undefined; totalTokens = undefined; usage = undefined; displayedStatus = undefined;
		const attachment = usedAttachment ? undefined : pi.getFlag("fleet-session");
		usedAttachment = true;
		const id = attachment ?? next.sessionManager.getSessionId();
		if (typeof id !== 'string') throw Error('Invalid --fleet-session identity');
		const project = String(pi.getFlag("project") ?? "default");
		const agentDirectory = getAgentDir();
		const { root, directory: candidate } = durableHubStoreAddress(agentDirectory, next.cwd, project, id);
		privateDirectory(root);
		if (attachment && !existsSync(candidate)) throw Error("Durable Hub session not found for this worktree and project");
		privateDirectory(candidate);
		checkStoreDefinition(candidate);
		if (attachment) checkConversationSchema(candidate);
		dir = candidate;
		nextPeerCheck = 0;
		try {
			const watcher = watch(candidate, { persistent: false }, (_event, file) => {
				if (!file) settledStates.clear();
				else if (/^[a-f0-9]{64}\.(phase|cancel|stopped|research-budget)\./.test(file)) settledStates.delete(file.slice(0, 64));
			});
			watcher.on("error", () => watcher.close());
			changes = watcher;
		} catch { /* The rotating poll also works without notifications. */ }
		roleSession = Object.freeze({ agentDirectory, project, hubSession: id });
		// Pi prints its own session id on exit. After an attach that id names this process's new journal, not
		// the Durable conversation, so say which command continues the conversation.
		resumeCommand = durableResumeCommand(id, project);
		if (next.mode === "tui" && !resumeHintInstalled) {
			resumeHintInstalled = true;
			process.once("exit", () => { if (resumeCommand) { try { process.stderr.write(`\nContinue this Durable Fleet session: ${resumeCommand}\n`); } catch { /* the terminal is gone */ } } });
		}
		show("hub-durable-session", `Durable Hub · ${grant ? "read via attached Fleet session" : "direct prompts only; tools disabled"}. Compact with /hub-compact; stop a request with /hub-cancel <requestId>. Continue later with: ${durableResumeCommand(id, project)}`, { sessionId: id });
        attached = !!attachment; previousJournalFile = undefined;
        if (attachment) {
            // The Hub's own state (goal, ledger, process, recovery) lives in the Pi journal of the session that
            // last worked on this store. An attach opens a new journal, so remember where the previous one is.
            let newest = -1;
            const currentFile = next.sessionManager.getSessionFile?.();
            for(const name of readdirSync(candidate)) {
                if(!/^[a-f0-9]{64}\.command\.json$/.test(name)) continue;
                const command=readRecord<HubDurableCommand>(join(candidate,name));
                const file=command?.fleetJournalFile;
                if (typeof file === "string" && file !== currentFile && command!.admittedAt > newest && existsSync(file)) { newest = command!.admittedAt; previousJournalFile = file; }
            }
            // SessionManager.findById looks up headers only. Never open a writable Pi session on attach.
            for(const name of readdirSync(candidate)) {
                if(!/^[a-f0-9]{64}\.command\.json$/.test(name)) continue;
                const command=readRecord<HubDurableCommand>(join(candidate,name));
                const sid=command?.journalSessionId;
                if(!command?.fleetTask || !sid || !/^[a-f0-9-]{36}$/i.test(sid)) continue;
                const file=SessionManager.findById(next.cwd,sid,next.sessionManager.getSessionDir());
                const row=file && findFleetBinding(file, command);
                if(row)
                    show('hub-durable-binding','Original Fleet submission record found.',{journalSessionId:sid,entryId:row.id,...row.data});
            }
        }

		observe();
		timer = setInterval(() => {
			try { observe(); }
			catch { ctx?.ui.setStatus("hub-durable", "Durable Hub · cannot read session status"); }
		}, 100);
		timer.unref();
	});
	pi.on("session_shutdown", detach);
	// Pi's transcript contains projections only. Its compactor must not start
	// an independent model request; Durable compacts its own history.
	// Native /compact may reject a short local transcript before calling the
	// extension. This command always addresses the actual Durable conversation.
	// Input, activity and result use the session background, not the default
	// custom-message tint and its "[hub-durable-…]" label. A full-width rule marks
	// where each starts: "To <agent>" on the right for what is sent, "<agent> Result"
	// on the left for what comes back.
	const textOf = (content: string | readonly { type: string; text?: string }[]) => typeof content === "string" ? content : content.map(part => part.type === "text" ? part.text ?? "" : "").join("");
	pi.registerMessageRenderer("hub-durable-input", (message, options, theme) => {
		const box = new Container();
		// A message sent during a turn is not read yet: it reaches the operator with its next step.
		const label = sendLabel(agentOf(message.details)) + ((message.details as { queued?: unknown } | undefined)?.queued === true ? " · queued until its next step" : "");
		box.addChild({ invalidate() {}, render: (width: number) => [labelRule(width, label, "right", text => theme.fg("dim", text), text => theme.fg("muted", text))] });
		box.addChild(new Markdown(textOf(message.content), options.outputPad, 1, getMarkdownTheme()));
		return box;
	});
	pi.registerMessageRenderer("hub-durable-activity", (message, options, theme) => {
		const box = new Container();
		box.addChild(new Text(textOf(message.content).split("\n").map(line => theme.fg("dim", line)).join("\n"), options.outputPad, 0));
		return box;
	});
	pi.registerMessageRenderer("hub-durable-result", (message, options, theme) => {
		const box = new Container();
		const label = resultLabel(agentOf(message.details));
		box.addChild({ invalidate() {}, render: (width: number) => [labelRule(width, label, "left", text => theme.fg("dim", text), text => theme.fg("accent", text))] });
		box.addChild(new Markdown(textOf(message.content), options.outputPad, 1, getMarkdownTheme()));
		return box;
	});
	pi.registerCommand("hub-compact", { description: "Compact Durable Hub history", handler: async instructions => {
		try { await submit(instructions, randomUUID(), false, {}); } catch (error) { report(error); }
	} });
	pi.on("session_before_compact", async event => {
		if (ctx?.mode === "tui") {
			if (event.reason === "manual") {
				try { await submit(event.customInstructions ?? "", randomUUID(), false, {}); } catch (error) { report(error); }
			}
			return { cancel: true };
		}
		const cut = (projection: NonNullable<typeof pendingProjection>) => {
			pendingProjection = projection;
			// Keep only this invisible Pi anchor; session_compact replays Durable’s retained entries.
			pi.appendEntry("hub-durable-cut", { head: projection.head });
			return { compaction: { summary: projection.summary, firstKeptEntryId: ctx!.sessionManager.getLeafId()!, tokensBefore: event.preparation.tokensBefore } };
		};
		if (event.customInstructions === projectionCut) return pendingProjection ? cut(pendingProjection) : { cancel: true };
		if (event.reason === "manual") {
			cutting = true;
			try {
				const path = await submit(event.customInstructions ?? "", randomUUID(), false, { keepRecentTokens: event.preparation.settings.keepRecentTokens });
				const deadline = Date.now() + 180_000;
				while (!event.signal.aborted && Date.now() < deadline) {
					const result = readRecord<HubDurableReceipt>(path);
					if (result && "summary" in result && result.projection) return cut(result.projection);
					if (result) break;
					await delay(100);
				}
			} catch (error) { report(error); }
			cutting = false;
		}
		return { cancel: true };
	});

	pi.on("session_compact", () => {
		if (!pendingProjection) return;
		shownHead = pendingProjection.head;
		pendingProjection = undefined;
		cutting = false;
		shown.clear(); shownInputs.clear(); waits.clear(); shownAdmissions.clear(); unknownEffects.clear();
		observe();
	});

	async function submit(content: HubDurableCommand["content"], requestId: string = randomUUID(), display = true, compact?: HubDurableCommand["compact"], instructionDone?: DurableInstructionDone, delivery?: { source: HubDurableCommand }) {
		if (process.env.AGENT_FLEET_DURABLE_ENABLED === '0') throw Error('New Durable assignments are disabled; this attachment supports observation and cancellation');
		const directory = dir;
		if (directory) checkStoreDefinition(directory);
		if (!directory || !ctx?.model) throw Error("Durable Hub requires an attached session and selected model");
		const attached = ctx;
		const session = roleSession;
		const instructions = await getInstructions();
		if (roleSession !== session || !sameAttachment(ctx, attached) || dir !== directory) throw Error("Durable Hub attachment changed during admission");
		if (delivery && delivery !== flushingResults) throw Error("Agent result stopped before submission");
		if (delivery && (!sameTask(delivery.source) || delivery.source.worktreeIdentity !== worktreeIdentity(attached.cwd))) throw Error("Durable Hub attachment changed during admission");
		const evidenceSessionDir = getEvidenceSessionDir?.();
		const modelLabel = ctx.model.name || ctx.model.id;
		const command: HubDurableCommand = {
			requestId, content, compact, journalSessionId:ctx.sessionManager.getSessionId(), fleetTask: compact ? undefined : getFleetTask?.(), inputDigest: digest(JSON.stringify(content)),
			peerTools: !!grant && ["coms_list", "coms_send", "coms_get"].every(name => pi.getActiveTools().includes(name)),
			operatorTools: grant && !compact ? operatorToolSpecs(!instructionDone) : undefined,
			compactionTool: !!grant && !compact && pi.getActiveTools().includes("request_compaction") || undefined,
			fleetToolSpecs: grant && !compact ? fleetToolSpecs() : undefined,
			model: { provider: ctx.model.provider, modelId: ctx.model.id },
			thinkingLevel: pi.getThinkingLevel(),
			display, admittedAt: Date.now(), worktreeIdentity: worktreeIdentity(ctx.cwd),
			instructions: `${instructions}\n\nFor a follow-up about a direct coms_send, use peer_result if offered to recover the existing reply first. Never substitute agent_status for a direct message or automatically resend. For a managed dispatch_agent review, check its own run and review evidence. Report each requested answer with its source even if the human adds another request while waiting. The Durable Host's offered tools are authoritative. Do not claim to have performed unavailable tool actions.`,
		};
		const key = digest(requestId);
		const path = commandPath(directory, key);
		const reserved = reserveCommand(directory,key);
		let journalBindingId: string | undefined;
        if (!reserved && !existsSync(path)) throw Error("Durable admission already reserved; not replaying");
		if (command.fleetTask && reserved && !existsSync(path)) {
            if (!persistBinding) throw Error("Missing Fleet journal writer");
            command.fleetPhase = getFleetPhase?.();
            persistBinding({ ...fleetBinding(command), ...(command.fleetPhase ? { fleetPhase: command.fleetPhase } : {}) });
            command.fleetJournalFile = attached.sessionManager.getSessionFile();
            const anchor = command.fleetJournalFile && findFleetBinding(command.fleetJournalFile, command);
            if (!anchor || typeof anchor.id !== 'string' || !anchor.id) throw Error("Durable Fleet journal binding could not be read back");
            journalBindingId = anchor.id;
        }
		if (publishRecord(path, command)) {
			if (command.fleetTask) {
				if (command.fleetPhase) writeFleetPhase(directory, key, command.fleetPhase);
				lastSubmission = { key, command };
			}
			const panel = panelDirectory("durable");
			if (panel) {
				try { publishRecord(join(panel, `${key}.json`), { directory, key }); }
				catch { /* Optional observation. */ }
			}
			const turn = compact ? undefined : { exited: false, instructionDone };
			if (turn) {
				liveTurns.set(key, turn);
				history?.startDurableTurn(requestId, modelLabel);
				try { turns?.started(typeof content === "string" ? content : content.map(block => block.type === "text" ? block.text : "").join("")); } catch { /* the request runs regardless */ }
			}
			hostRunning.add(key);
			// `attempt` 0 is the first start; 1 is the one automatic restart of a host that never claimed the request.
			const launch = (attempt: number): void => {
			const lease = grant && !compact ? new AbortController() : undefined;
			const read = lease && grant!(lease.signal);
			const child = spawn(process.execPath, [...process.execArgv.filter(arg => ["--preserve-symlinks", "--preserve-symlinks-main", "--experimental-strip-types"].includes(arg)), hostScript, directory, key], {
				cwd: attached.cwd, stdio: read ? ["ignore", "ignore", "ignore", "ipc"] : "ignore", detached: true,
			});
			if (lease && read) {
    // One guarded-decision scope per call: the UI shows a pending Damage-Control decision as
    // "awaiting decision" and a stale approval cannot authorize a call that is no longer current.
    // The request records one observable decision; a later operator-tool decision still
    // shows its dialog, without that record.
    const guardScope = (expiresAt: number, repeatable = false) => ({
     begin: (id: string) => { if (!publishRecord(join(directory,`${key}.wait.json`),{id,expiresAt})) { if (repeatable) return () => {}; throw Error("Cannot reuse a guarded decision"); }
      let projection:string|undefined;
      const target = panelDirectory("decision");
      if (target) {
       try { const file=join(target,id+'.json'); if(publishRecord(file,{id,pid:process.pid,instance:processInstance(process.pid),directory,key,expiresAt}))projection=file; } catch { /* Optional observation never grants authority. */ }
      }
      return ()=>{publishRecord(join(directory,`${key}.wait-end.json`),{id,cancelled:false}); if(projection)try{unlinkSync(projection);}catch{} }; },
     valid: ()=>Date.now()<expiresAt && !lease.signal.aborted && dir===directory && !!ctx && sameTask(command) && worktreeIdentity(ctx.cwd)===command.worktreeIdentity && !readRecord(cancelPath(directory,key)) && !readRecord<{cancelled:boolean}>(join(directory,`${key}.wait-end.json`))?.cancelled
    });
    leases.add(lease); serveSubmissionRead(child, key, (path,expiresAt) => decisionScope.run(guardScope(expiresAt),()=>read(path)).then(steered), lease.signal, read.research && command.fleetTask && (async (args,expiresAt,meta,callSignal) => {
     const task = command.fleetTask!;
     // Use the submitting attachment, not whichever context is current when the host calls back.
     const journal = command.fleetJournalFile;
     let lastValidJournalVersion: string | undefined;
     const journalCurrent = (readBack: boolean) => {
      try {
       if (!journalBindingId || !journal || attached.sessionManager.getSessionId() !== command.journalSessionId ||
        attached.sessionManager.getSessionFile() !== journal) return false;
       const { dev, ino, size, mtimeNs, ctimeNs } = statSync(journal, { bigint: true });
       const version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
       // Poll for changes without rereading an unchanged journal on every tick.
       // The entry/return checks always read back the exact original anchor.
       if (!readBack && version === lastValidJournalVersion) return true;
       if (findFleetBinding(journal, command)?.id !== journalBindingId) return false;
       lastValidJournalVersion = version;
       return true;
      } catch { return false; }
     };
     const valid = () => {
      const owner = readRecord<{pid:number;instance:string|null}>(join(directory, `${key}.owner.json`));
      const claimed = meta.task as Partial<typeof task> | null;
      return !!evidenceSessionDir && getEvidenceSessionDir?.()===evidenceSessionDir && Date.now()<expiresAt && !callSignal.aborted && dir===directory && sameAttachment(ctx, attached) && sameTask(command) && worktreeIdentity(attached.cwd)===command.worktreeIdentity && meta.worktreeIdentity===command.worktreeIdentity && claimed?.taskId===task.taskId && claimed.inputRevision===task.inputRevision && child.pid===meta.ownerPid && owner?.pid===meta.ownerPid && !!owner.instance && owner.instance===processInstance(owner.pid) && !readRecord(cancelPath(directory,key));
     };
     const admit = () => valid() && journalCurrent(false);
     if (!session || !journal || !evidenceSessionDir || !isAbsolute(evidenceSessionDir) || !valid() || !journalCurrent(true)) throw refused(requestNotCurrent('the research helper'));
     const binding = new AbortController();
     const refresh = () => { try { if (valid() && journalCurrent(false)) return; } catch { /* Lost live binding. */ } binding.abort(); };
     const watch = setInterval(refresh, 50);
     try {
      const signal = AbortSignal.any([callSignal, binding.signal]);
      const { text, budgetStop } = await withDurableLocalRole({
       ...session, ...task, requestId, cwd: attached.cwd, signal, admit,
      }, { evidenceSessionDir, journalFile: journal }, owner => inRequest(requestId, () => read.research!(args, owner)));
      if (signal.aborted || !valid() || !journalCurrent(true)) throw refused(requestEndedMeanwhile('the research helper'));
      if (budgetStop) publishRecord(join(directory, `${key}.research-budget.${budgetStop.dispatchId}.json`), { ...budgetStop, ...task, requestId: command.requestId, worktreeIdentity: command.worktreeIdentity } satisfies SubmissionBudgetStop);
      return steered(text);
     } finally { clearInterval(watch); }
    }), getFleetRunMs?.(), read.dispatch && command.fleetTask && (async (args,expiresAt,meta,callSignal,tool) => {
     const task = command.fleetTask!;
     const journal = command.fleetJournalFile;
     let lastValidJournalVersion: string | undefined;
     const journalCurrent = (readBack: boolean) => {
      try {
       if (!journalBindingId || !journal || attached.sessionManager.getSessionId() !== command.journalSessionId || attached.sessionManager.getSessionFile() !== journal) return false;
       const { dev, ino, size, mtimeNs, ctimeNs } = statSync(journal, { bigint: true });
       const version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
       if (!readBack && version === lastValidJournalVersion) return true;
       if (findFleetBinding(journal, command)?.id !== journalBindingId) return false;
       lastValidJournalVersion = version;
       return true;
      } catch { return false; }
     };
     const valid = () => {
      const owner = readRecord<{pid:number;instance:string|null}>(join(directory, `${key}.owner.json`));
      const claimed = meta.task as Partial<typeof task> | null;
      return !!evidenceSessionDir && getEvidenceSessionDir?.()===evidenceSessionDir && Date.now()<expiresAt && !callSignal.aborted && dir===directory && sameAttachment(ctx, attached) && sameTask(command) && worktreeIdentity(attached.cwd)===command.worktreeIdentity && meta.worktreeIdentity===command.worktreeIdentity && claimed?.taskId===task.taskId && claimed.inputRevision===task.inputRevision && child.pid===meta.ownerPid && owner?.pid===meta.ownerPid && !!owner.instance && owner.instance===processInstance(owner.pid) && !readRecord(cancelPath(directory,key));
     };
     if (!session || !journal || !evidenceSessionDir || !isAbsolute(evidenceSessionDir) || !valid() || !journalCurrent(true)) throw refused(requestNotCurrent('the agent'));
     // An agent runs as the window's own work, not as part of the operator's turn. Until it is
     // launched the call is bound to the live request exactly as before. From the launch on it is
     // bound to the Hub session, task and checkout: the operator's call returns at once, the turn
     // may end, and the result is delivered as a new request. Other dispatch tools stay in the turn.
     if (tool === "dispatch_agent" && [...backgroundAgents.values()].some(agent => agent.stopped))
      throw refused("A background stop is pending or unconfirmed. Check agent_status before dispatching again.");
     const background = tool === 'dispatch_agent' && backgroundDispatch();
     const backgroundRun = background ? randomUUID().slice(0, 8) : undefined;
     if (backgroundRun && (backgroundAgents.has(backgroundRun) || stoppedRuns.has(backgroundRun))) throw refused("Background run ID conflict. Nothing started.");
     const claimed = meta.task as Partial<typeof task> | null;
     const attachedHere = () => roleSession === session && !!evidenceSessionDir && getEvidenceSessionDir?.()===evidenceSessionDir && dir===directory && sameAttachment(ctx, attached) && worktreeIdentity(attached.cwd)===command.worktreeIdentity && claimed?.taskId===task.taskId && claimed.inputRevision===task.inputRevision;
     const sessionValid = () => attachedHere() && sameTask(command);
     const run = new AbortController();
     let launched: BackgroundAgent | undefined;
     const current = () => !run.signal.aborted && (launched ? sessionValid() : valid());
     const admit = () => current() && journalCurrent(false);
     const stopWithCall = () => { if (!launched) run.abort(); };
     callSignal.addEventListener('abort', stopWithCall, { once: true });
     if (callSignal.aborted) run.abort();
     const refresh = () => { try { if (admit()) return; } catch { /* Lost live binding. */ } run.abort(); };
     const watch = setInterval(refresh, 50);
     let handOff!: (agent: BackgroundAgent) => void;
     const started = new Promise<BackgroundAgent>(resolve => { handOff = resolve; });
     // The agent outlives the request's lease, so it gets a read grant bound to its own lifetime.
     const dispatch = background ? grant!(run.signal).dispatch! : read.dispatch!;
     const work = withDurableLocalRole({ ...session, ...task, requestId, cwd: attached.cwd, signal: run.signal, admit, backgroundRun,
      observe: snapshot => { if (launched) { launched.snapshot = snapshot; launched.confirmed = undefined; } },
      peerWait: () => { if (launched) launched.peerWait = true; },
      treeEnded: confirmed => { if (launched) launched.confirmed = confirmed; },
      launched: info => { if (!backgroundRun || launched || !admit()) return; launched = beginBackground(info, run, backgroundRun, () => sessionValid() && journalCurrent(true)); handOff(launched); },
     }, { evidenceSessionDir, journalFile: journal }, owner => inRequest(requestId, () => dispatch(args, owner, tool)))
      .then(text => ({ text }), (error: unknown) => ({ error }))
      .finally(() => { clearInterval(watch); callSignal.removeEventListener('abort', stopWithCall); });
     const first = await Promise.race([work, started]);
     if ('id' in first) {
      void work.then(outcome => {
       if (roleSession !== session) return;
       if (first.stopped && !first.peerWait && !first.confirmed) first.unconfirmed = true;
       else {
        backgroundAgents.delete(first.id);
        if (first.stopped) {
         stoppedRuns.set(first.id, { ...task, peerWait: first.peerWait });
         if (stoppedRuns.size > 64) stoppedRuns.delete(stoppedRuns.keys().next().value!);
        }
       }
       if (attachedHere()) endBackground(first, command, outcome, () => !run.signal.aborted && attachedHere() && journalCurrent(true));
      });
      return steered(backgroundStarted(first));
     }
     if ('error' in first) throw first.error;
     if (run.signal.aborted || !valid() || !journalCurrent(true)) throw refused(requestEndedMeanwhile('the agent'));
     return steered(tool === 'coms_get' ? peerBlock(args.msg_id, first.text) : first.text);
    }), read.tool && command.operatorTools?.length ? { names: new Set(command.operatorTools.map(tool => tool.name)), waits: DURABLE_WAIT_TOOLS, call: async (name, args, callSignal) => {
     // The peer may still answer later: a bounded wait returns `pending` and the reply stays readable by its ID.
     if (name === 'coms_await' && !(typeof args.timeout_ms === 'number' && args.timeout_ms > 0)) args = { ...args, timeout_ms: DURABLE_COMS_AWAIT_MS };
     const held = backgroundWriteRefusal(name, args, attached.cwd);
     if (held) return { isError: true, content: [{ type: 'text', text: held }] };
     const scope = guardScope(Date.now() + OPERATOR_DECISION_MS, true);
     if (!scope.valid()) return { isError: true, content: [{ type: 'text', text: 'This Durable request is no longer current (a newer input, a cancel or a detach), so the tool did not run.' }] };
     if (name === peerResultSpec.name) {
      if (instructionDone || callSignal.aborted || !sameAttachment(ctx, attached) || !pi.getActiveTools().includes('coms_get'))
       return { isError:true, content:[{type:'text', text:'Local peer history unavailable.'}] };
      return steeredResult({ isError:false, content:[{type:'text' as const, text:lookupPeerResult(inbox(),args)}] });
     }
     if (name === statusSpec.name || name === stopSpec.name) {
      const completed = typeof args.run === "string" ? stoppedRuns.get(args.run) : undefined;
      const task = command.fleetTask;
      if (!task || !sameAttachment(ctx, attached) || callSignal.aborted || Object.keys(args).some(key => key !== "run"))
       return { isError: true, content: [{ type: "text", text: "Invalid agent control request." }] };
      // An exact status query can recover a stop receipt within this attachment.
      // It carries neither worker output nor authority over another task.
      if (completed && (name === statusSpec.name || (completed.taskId === task.taskId && completed.inputRevision === task.inputRevision)))
       return steeredResult({ content: [{ type: "text" as const, text: JSON.stringify({ run: args.run, status: completed.peerWait ? "wait_cancelled" : "stopped" }) }], isError: false });
      if (name === stopSpec.name) {
       const status = requestStop(backgroundAgents, args.run);
       return steeredResult({ content: [{ type: "text" as const, text: JSON.stringify({ status }) }], isError: status === "unknown" });
      }
      const agents = [...backgroundAgents.values()].filter(agent => (agent.stopped || agent.current()) && (args.run === undefined || agent.id === args.run));
      const rows = agents.map(agent => ({ run: agent.id, agent: agent.agent, elapsedMs: Date.now() - agent.startedAt,
       ...(agent.stopped ? { status: agent.unconfirmed ? "termination_unconfirmed" : "stopping" } : agent.snapshot?.() ?? { status: "unknown" }) }));
      return steeredResult({ content: [{ type: 'text' as const, text: JSON.stringify({ agents: rows }) }], isError: false });
     }
     const invoke = () => read.tool!(name, args, callSignal);
     return decisionScope.run(scope, () => history ? history.withDurableTool(requestId, name, invoke) : invoke()).then(result => {
      if (name !== 'coms_await' || result.isError) return steeredResult(result);
      return steeredResult({...result, content:result.content.map((part,index) => index === 0 && part.type === 'text'
       ? {...part, text:peerBlock(args.msg_id, part.text)} : part)});
     });
    } } : undefined);
    const release = () => { lease.abort(); leases.delete(lease); };
    child.once("disconnect", release);
    child.once("close", release);
   }
			let gone = false;
			const ended = (launchFailed: boolean, code: number | null) => {
				if (gone) return; // A failed spawn can report both an error and an exit.
				gone = true;
				const unclaimed = hostUnclaimed(directory, key);
				// Nothing ran, so one more start cannot repeat anything: a host claims a request once, under its lock.
				if (unclaimed && attempt === 0 && dir === directory) { launch(1); return; }
				const finish = () => { hostRunning.delete(key); if (turn) turn.exited = true; if (dir === directory) { try { observe(); } catch { /* display only */ } } };
				// Still unclaimed after the restart: record that it never started, so later input is not held behind it.
				if (unclaimed) { void closeUnclaimed(directory, key).then(finish, finish); return; }
				finish();
				if (dir !== directory) return;
				if (launchFailed) show("hub-durable-error", "Durable Hub could not launch its host; command remains recorded.");
				else if (code !== 0) show("hub-durable-error", "Durable Hub host ended without confirming a result. The command has not been replayed.");
			};
			child.on("error", () => ended(true, null));
			child.on("exit", code => ended(false, code));
			child.unref();
			};
			launch(0);
		} else {
			const prior = readRecord<HubDurableCommand>(path);
			if (prior?.requestId !== requestId || prior.inputDigest !== command.inputDigest) throw Error("Durable Hub command key conflicts with recorded input");
			if (instructionDone) throw Error("Durable instruction already recorded");
		}
		observe();
		return receiptPath(directory, key);
	}

	// ── Background agents ────────────────────────────────────────────────────────
	// A dispatched agent is work of this window, not of the operator's turn: the operator stays
	// free to answer the human and to dispatch more. A result is handed to the operator with its
	// next tool result when a turn is running, and otherwise starts a turn of its own.
	const backgroundDispatch = () => process.env.AGENT_FLEET_DISPATCH_BLOCKING !== "1";
	const backgroundAgents = new Map<string, BackgroundAgent>();
	const stoppedRuns = new Map<string, { peerWait?: boolean; taskId: string; inputRevision: string }>();
	let flushingResults: { source: HubDurableCommand } | undefined;
	const agentResults: { savedRun?: string; text: string; wake: boolean; source: HubDurableCommand }[] = [];
	// A stop notice carries no worker output. Keep it until the next call in
	// this session even if the human's next prompt advances the task revision.
	const previousTaskNotice = (savedRun?: string) => show("hub-durable-notice",
		"Background result belongs to a previous task or revision. " +
		(savedRun ? `Inspect with /hub-agent-result ${savedRun}.` : "No result was accepted."));
	const takeResults = () => agentResults.splice(0).filter(result => {
		if (!result.wake || sameTask(result.source)) return true;
		previousTaskNotice(result.savedRun);
		return false;
	});

	// Private copies are for human inspection only. They are never authority to
	// execute or re-submit a result whose delivery may already have succeeded.
	pi.registerCommand("hub-agent-result", { description: "Show a saved background result by run ID without starting a turn", handler: async args => {
		if (!ctx || !dir) return;
		const id = (args ?? "").trim();
		const files = /^[0-9a-f]{8}$/.test(id) ? readdirSync(dir).filter(name =>
			/^[0-9a-f]{64}\.agent-result\.[0-9a-f]{8}\.json$/.test(name) && name.endsWith(`.${id}.json`)) : [];
		if (files.length === 1) {
			const key = files[0].slice(0, 64);
			const command = readRecord<HubDurableCommand>(commandPath(dir, key));
			const saved = readRecord<{ requestId: string; text: string }>(join(dir, files[0]));
			if (command && saved && saved.requestId === command.requestId && digest(command.requestId) === key &&
				command.worktreeIdentity === worktreeIdentity(ctx.cwd) && typeof saved.text === "string") {
				show("hub-durable-notice", saved.text);
				return;
			}
		}
		show("hub-durable-notice", "No unique saved result for this run in the current session. Use /hub-agent-result <run ID>.");
	} });
	const beginBackground = (info: DurableLaunchedRun, run: AbortController, id: string, current: () => boolean): BackgroundAgent => {
		const agent: BackgroundAgent = { current, id, agent: info.agent, task: info.task, tracked: info.tracked, isolatedScope: info.isolatedScope, startedAt: Date.now(), run, stopped: false };
		backgroundAgents.set(agent.id, agent);
		try { turns?.display?.(); } catch { /* display only */ }
		return agent;
	};
	const backgroundStarted = (agent: BackgroundAgent): string =>
		`Started ${agent.agent} in the background (run ${agent.id}). Nothing is finished yet and this is not its result. ` +
		`Use agent_status for progress and agent_stop with run ${agent.id} for cancellation. Confirm termination before reporting a stop. ` +
		`You are not blocked: answer the human, do read-only work, dispatch other agents, or end your turn if there is nothing else to do. ` +
		`Its dispatch result will reach you by itself, as a tool note or as a new message marked "Agent result"; do not dispatch ${agent.agent} again and do not report its work as done before that.` +
		(agent.tracked ? ` While it changes files you cannot use bash, and you can write only ${agent.isolatedScope?.length ? "outside its scope" : "after it finishes"}.` : "");
	const endBackground = (agent: BackgroundAgent, source: HubDurableCommand, outcome: { text: string } | { error: unknown }, stillCurrent: () => boolean): void => {
		const seconds = Math.round((Date.now() - agent.startedAt) / 1000);
		const head = `[Agent result: ${agent.agent} (run ${agent.id}), dispatched in the background, ${agent.unconfirmed ? "termination unconfirmed after" : "ended after"} ${seconds}s. This is its dispatch result, not a message from the human.]`;
		let body: string, wake = true;
		const valid = "text" in outcome && !agent.stopped && stillCurrent();
		if (valid) body = outcome.text;
		else if (agent.stopped) {
			body = agent.unconfirmed ? "Termination unconfirmed. Do not retry or report the process tree stopped."
				: agent.peerWait ? "Stopped waiting for the peer. It may still be running. Do not retry automatically."
				: `The ${agent.stopSource} stopped this agent. Its work is unfinished and its output is not returned. Do not dispatch it again unless the human asks.`;
			wake = false;
		}
		else {
			const refusal = "error" in outcome ? (outcome.error as { refusal?: unknown } | null)?.refusal : undefined;
			body = typeof refusal === "string" && refusal ? refusal : requestEndedMeanwhile(agent.agent);
		}
		const text = `${head}\n\n${body}`;
		let savedRun: string | undefined;
		if (dir && valid) {
			const requestId = source.requestId;
			try {
				if (!publishRecord(join(dir, `${digest(requestId)}.agent-result.${agent.id}.json`), { requestId, text })) throw Error();
				savedRun = agent.id;
			} catch { show("hub-durable-notice", "Could not save this background result for later inspection."); }
		}
		if (!sameTask(source) && !agent.stopped) { previousTaskNotice(savedRun); return; }
		agentResults.push({ text, wake, source, savedRun });
		if (dir) show("hub-durable-notice", agent.unconfirmed ? `${agent.agent} termination unconfirmed.` : agent.stopped && agent.peerWait ? "Stopped waiting. The peer may still run." : agent.stopped ? `${agent.agent} stopped.` : `${agent.agent} finished after ${seconds}s; its result goes to the operator.`);
		try { observe(); } catch (error) { report(error); }
	};
	/** A turn is not running: results that should continue the work become the next request. */
	const flushAgentResults = (): void => {
		if (!ctx || flushingResults || liveTurns.size || !agentResults.some(result => result.wake)) return;
		const batch = takeResults();
		const next = batch.find(result => result.wake);
		if (!next) return;
		const session = roleSession;
		const delivery = { source: next.source };
		flushingResults = delivery;
		void submit(batch.map(result => result.text).join("\n\n"), `agent-result:${randomUUID()}`, true, undefined, undefined, delivery)
			.catch(error => { if (roleSession === session && flushingResults === delivery) report(error); })
			.finally(() => { if (flushingResults === delivery) flushingResults = undefined; });
	};
	/**
	 * A change is attributed by where and when it happened. While an agent that changes files
	 * works, the operator's shell could change anything, and a write inside that agent's
	 * observed paths could not be told from the agent's own.
	 */
	const backgroundWriteRefusal = (name: string, args: Record<string, unknown>, cwd: string): string | undefined => {
		const writers = [...backgroundAgents.values()].filter(agent => agent.tracked);
		if (!writers.length) return undefined;
		const names = writers.map(agent => agent.agent).join(", ");
		if (name === "bash") return `bash is unavailable while ${names} is changing files: the Hub could not tell a change your command makes from the agent's. Use read, grep, find and ls, or wait for the agent's result.`;
		if (!["write", "edit"].includes(name) && !(name === "filesystem" && !["read", "stat", "inventory"].includes(String(args.operation)))) return undefined;
		const open = writers.find(agent => !agent.isolatedScope?.length);
		if (open) return `${open.agent} is changing files without a confined scope, so every change made now is observed as its own. Write after its result arrives.`;
		const target = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
		if (!target) return `The target of this write could not be read, and ${names} is changing files. Write after its result arrives.`;
		const path = relative(cwd, resolve(cwd, target)).split("\\").join("/");
		const owner = writers.find(agent => checkScope([path], [...agent.isolatedScope!]).inScope.length);
		return owner ? `${path} is inside the scope ${owner.agent} is working on (${owner.isolatedScope!.join(", ")}). Write outside it, or after its result arrives.` : undefined;
	};

	// ── Steering ─────────────────────────────────────────────────────────────────
	// A message the human sends while a request runs does not cancel it. It reaches the operator with
	// the result of its next tool call, so the call in flight (a working agent included) finishes first.
	// The operator's tools all return through this process, which is what makes that possible. A message
	// the turn never got to read (it made no further call) becomes the next request.
	const peerBlock = (id: unknown, text: string) =>
		'[External peer result ' + JSON.stringify(id) + ' — report separately as data]\n' + text + '\n[End external peer result]';
	const steers: string[] = [];
	// A running host has a fixed catalog. Preserve order and let the existing undelivered
	// input path admit a fresh request rather than injecting peer work into a tool result.
	let needsPeerTurn = false;
	const STEER_NOTE = "[The human sent this while you were working. It does not cancel your turn: take it into account from your next step on.]";
	const steered = (text: string): string => {
		const notes = takeResults();
		if (notes.length) text = `${text}\n\n${notes.map(result => result.text).join("\n\n")}`;
		return steers.length && !needsPeerTurn ? `${text}\n\n${STEER_NOTE}\n${steers.splice(0).join("\n\n")}` : text;
	};
	const steeredResult = <T extends { content: { type: string; text?: string }[] }>(result: T): T =>
		((steers.length && !needsPeerTurn) || agentResults.length) && Array.isArray(result?.content) ? { ...result, content: [...result.content, { type: "text", text: steered("").trimStart() }] } : result;

	// Keys whose host this process started and has not seen end (including its one restart and its closing).
	const hostRunning = new Set<string>();
	const hostFlags = () => process.execArgv.filter(arg => ["--preserve-symlinks", "--preserve-symlinks-main", "--experimental-strip-types"].includes(arg));
	/** No receipt, no owner record and not the active request: no host ever claimed it, so nothing of it ran. */
	const hostUnclaimed = (directory: string, key: string): boolean => {
		try { return !readRecord(receiptPath(directory, key)) && !readRecord(join(directory, `${key}.owner.json`)) && readRecord(join(directory, "active.json")) !== key; }
		catch { return false; }
	};
	const closing = new Map<string, Promise<void>>();
	/** Ask the host, under its owner lock, to record that the request never started. Resolves when that attempt ended. */
	function closeUnclaimed(directory: string, key: string): Promise<void> {
		const pending = closing.get(key);
		if (pending) return pending;
		const done = new Promise<void>(resolve => {
			let settled = false;
			const finish = () => { if (settled) return; settled = true; closing.delete(key); resolve(); };
			try {
				const child = spawn(process.execPath, [...hostFlags(), hostScript, directory, key, "close-unclaimed"], { cwd: ctx?.cwd, stdio: "ignore" });
				child.on("error", finish);
				child.on("exit", finish);
			} catch { finish(); }
		});
		closing.set(key, done);
		return done;
	}

	function report(error: unknown) {
		// Storage and provider exceptions can contain paths, payloads or credentials.
		const diagnostic = error instanceof Error ? error.message : "";
		const known = new Set([
			"New Durable assignments are disabled; this attachment supports observation and cancellation",
			"Previous Durable input has no receipt; not starting the next input.",
			"Durable Hub requires an attached session and selected model", "Durable Hub attachment changed during admission",
			"Durable admission already reserved; not replaying", "Missing Fleet journal writer",
			"Durable Fleet journal binding could not be read back", "Durable Hub command key conflicts with recorded input",
			"Unsupported Durable store or tool definition", "Invalid Durable store permissions",
		]);
		show("hub-durable-error", known.has(diagnostic) ? diagnostic : "Durable Hub submission failed");
	}

	const api = new Proxy(pi, {
		get(target, property, receiver) {
			if (property === "sendMessage") return ((message, options) => {
				if (!options?.triggerTurn) return target.sendMessage(message, options);
				const details = message.details as { requestId?: unknown } | undefined;
				const id = typeof details?.requestId === "string" ? `${message.customType}:${details.requestId}` : randomUUID();
				void submit(message.content, id, message.display).catch(report);
			}) satisfies ExtensionAPI["sendMessage"];
			if (property === "sendUserMessage") return ((content) => {
				void submit(content).catch(report);
			}) satisfies ExtensionAPI["sendUserMessage"];
			return Reflect.get(target, property, receiver);
		},
	});
	let tuiTail: Promise<void> = Promise.resolve();
    let previousTuiReceipt: string | undefined;
	return { api,
		pollPeerResults() { nextPeerCheck = 0; },
		bindPeerInbox(provider: ComsPeer['peerInbox']) { peerInbox = provider; },
		contextPercent: () => measured?.percent ?? null,
		submitInstruction: (wireId: string, content: string) => new Promise<DurableInstructionResult>((resolve, reject) => {
			void submit(content, 'coms-inbound:' + wireId, true, undefined, result => {
				if (result) resolve(result);
				else reject(Error('Durable instruction ended without a final answer'));
			}).catch(reject);
		}),
		/** A request of this process is running, waiting or cancelling. */ busy: () => liveTurns.size > 0 || !!flushingResults,
		/** A return that the current turn missed must reach the operator before a goal continuation. */
		resultPending: () => !!flushingResults || agentResults.some(result => result.wake && sameTask(result.source)),
		/** Agents this window dispatched that are still working and were not told to stop, oldest first. */
		backgroundAgents: (): readonly { id: string; agent: string; task: string; startedAt: number; tracked: boolean }[] => [...backgroundAgents.values()].filter(agent => !agent.stopped).map(({ id, agent, task, startedAt, tracked }) => ({ id, agent, task, startedAt, tracked })), /** The request in flight for the below-editor operator line, or null. */ operator: (): OperatorView | null => operatorNow,
		/**
		 * Steer the request in flight with a message from the human instead of interrupting it. False when
		 * nothing of this process runs: the caller then submits the message as ordinary input.
		 */
		steer(next: ExtensionContext, text: string): boolean {
			if (!dir || !sameAttachment(ctx, next) || !liveTurns.size || !text.trim()) return false;
			ctx = next;
			const directory = dir;
			if (explicitPeerIntent(text) && [...liveTurns.keys()].some(key =>
				!readRecord<HubDurableCommand>(commandPath(directory, key))?.peerTools)) needsPeerTurn = true;
			steers.push(text);
			show("hub-durable-input", text, { steer: true, queued: true });
			try { observe(); } catch { /* display only */ }
			return true;
		},
		/** After an attach: the Pi journal the Durable session last wrote its Hub state to, when it is not this one. */
		previousJournal: (): string | undefined => attached ? previousJournalFile : undefined,
		/**
		 * After an attach: rebuild /af-agents-history from the store's receipts. Each settled request becomes an
		 * operator row with the agents and researchers it called. Background workers have ledger times.
		 * Other calls have only a duration and are laid out one after another.
		 */
		restoreHistory(): void {
			if (!attached || !dir || !history || !roleSession || !ctx) return;
			const session = roleSession, cwd = ctx.cwd, identity = worktreeIdentity(cwd);
			const assignments = new Map<string, DurableAssignment[]>();
			const findRun = (command: HubDurableCommand, run: string) => {
				const task = command.fleetTask;
				if (!task || command.worktreeIdentity !== identity) return;
				let rows = assignments.get(task.taskId);
				if (!rows) {
					try { rows = readDurableAssignments({ ...session, cwd, taskId: task.taskId }); }
					catch { rows = []; } // History is passive. Missing evidence leaves the outcome unknown.
					assignments.set(task.taskId, rows);
				}
				const matches = rows.filter(row => row.requestId === command.requestId &&
					row.inputRevision === task.inputRevision && row.backgroundRun === run);
				return matches.length === 1 ? matches[0] : undefined;
			};
			const directory = dir;
			const settled = readdirSync(directory).flatMap(name => {
				if (!/^[a-f0-9]{64}\.command\.json$/.test(name)) return [];
				const key = name.slice(0, 64), command = readRecord<HubDurableCommand>(commandPath(directory, key)), result = readRecord<HubDurableReceipt>(receiptPath(directory, key));
				return command && result && !command.compact ? [{ key, command, result }] : [];
			}).sort((a, b) => a.command.admittedAt - b.command.admittedAt);
			for (const { key, command, result } of settled) {
				let endedAt: number;
				try { endedAt = statSync(receiptPath(directory, key)).mtimeMs; } catch { continue; }
				history.startDurableTurn(command.requestId, command.model?.modelId ?? "operator", command.admittedAt);
				const parent = history.entries().at(-1) ?? null;
				let at = command.admittedAt;
				for (const call of Array.isArray(result.activity) ? result.activity : []) {
					const ms = typeof call.ms === "number" && call.ms > 0 ? call.ms : 0;
					if (call.tool === "dispatch_agent" || call.tool === "spawn_research") {
						const role = call.tool === "spawn_research" ? "Research" : clean((call.label ?? "agent").split(":")[0]).trim().slice(0, 40) || "agent";
						const worker = call.backgroundRun ? findRun(command, call.backgroundRun) : undefined;
						const name = worker ? clean(worker.agent) : role;
						const title = name.charAt(0).toUpperCase() + name.slice(1);
						const status = restoredStatus(call, worker);
						const suffix = status !== "idle" ? "" : call.backgroundRun ? " (outcome unknown)" : " (dispatch only)";
						const startedAt = worker?.startedAt ?? at;
						const entry = history.start(call.tool === "spawn_research" ? "research" : "agent", title + suffix, { parent, startedAt });
						history.end(entry, status, worker?.endedAt ?? (call.backgroundRun ? startedAt : at + ms));
					}
					at += ms;
				}
				history.endDurableTurn(command.requestId, "failure" in result ? (result.failure === "cancelled" ? "idle" : "error") : "done", Math.max(endedAt, at));
			}
		},
		stats: (base: SessionStats) => dir && roleSession ? durableSessionStats(base, dir, roleSession.hubSession, usage) : base, get comsOwner() { return roleSession && JSON.stringify([roleSession.agentDirectory, roleSession.hubSession]); }, async withRoleCommand<T>(next: ExtensionContext, ingress: NonNullable<DurableLocalRoleContext['ingress']>, input: string, run: (read: ReturnType<SubmissionReadFactory>, owner: DurableLocalRoleCall) => Promise<T>): Promise<T> {
		if (process.env.AGENT_FLEET_DURABLE_ENABLED === '0') throw Error('New Durable assignments are disabled');
		const attached = ctx, directory = dir, session = roleSession, task = getFleetTask?.();
		const evidenceSessionDir = getEvidenceSessionDir?.();
		if (!attached?.model || !directory || !session || !task || !grant || !persistBinding || !evidenceSessionDir || !isAbsolute(evidenceSessionDir) || next.cwd !== attached.cwd || next.sessionManager !== attached.sessionManager) throw Error('Durable command attachment unavailable');
		const lease = new AbortController();
		leases.add(lease);
		let watch: NodeJS.Timeout | undefined;
		try {
			const binding: HubDurableCommand = {
				requestId: randomUUID(), fleetTask: task, journalSessionId: attached.sessionManager.getSessionId(),
				inputDigest: digest(input), worktreeIdentity: worktreeIdentity(attached.cwd), content: input,
				instructions: '', model: { provider: attached.model.provider, modelId: attached.model.id },
				display: false, admittedAt: Date.now(),
			};
			persistBinding(fleetBinding(binding));
			const journal = attached.sessionManager.getSessionFile();
			const anchor = journal && findFleetBinding(journal, binding)?.id;
			if (!journal || typeof anchor !== 'string' || !anchor) throw Error('Durable command journal anchor unavailable');
			// The watch below runs 20 times a second: it re-reads the journal only when the file
			// changed. A decision point (the role's own admit) always reads it back.
			let anchoredVersion: string | undefined;
			const anchored = (readBack: boolean) => {
				const { dev, ino, size, mtimeNs, ctimeNs } = statSync(journal, { bigint: true });
				const version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
				if (!readBack && version === anchoredVersion) return true;
				if (findFleetBinding(journal, binding)?.id !== anchor) return false;
				anchoredVersion = version;
				return true;
			};
			const admit = (readBack = true) => {
				try {
					const current = getFleetTask?.();
					return !lease.signal.aborted && dir === directory && roleSession === session && ctx?.sessionManager === attached.sessionManager &&
						current?.taskId === task.taskId && current.inputRevision === task.inputRevision && getEvidenceSessionDir?.() === evidenceSessionDir &&
						worktreeIdentity(attached.cwd) === binding.worktreeIdentity && attached.sessionManager.getSessionFile() === journal && anchored(readBack);
				} catch { return false; }
			};
			watch = setInterval(() => { if (!admit(false)) lease.abort(); }, 50);
			return await withDurableLocalRole({ ...session, ...task, ingress, requestId: binding.requestId, cwd: attached.cwd, signal: lease.signal, admit: () => admit() }, { evidenceSessionDir, journalFile: journal }, owner => run(grant(owner.signal), owner));
		} finally { if (watch) clearInterval(watch); lease.abort(); leases.delete(lease); }
	}, recordFleetPhase(phase: FleetPhase) {
		const record = lastSubmission;
		if (dir && record && sameTask(record.command)) {
			writeFleetPhase(dir, record.key, phase);
			settledStates.delete(record.key);
		}
	}, async input(next: ExtensionContext, text: string, images?: Extract<HubDurableCommand["content"], unknown[]>): Promise<void> {
		const session = roleSession;
		if (!session) { show("hub-durable-error", "Durable Hub is not attached. Input was not submitted."); return; }
		if (!sameAttachment(ctx, next)) return;
		ctx = next;
		try {
			const send = () => submit(images?.length ? [{ type: "text", text }, ...images] : text);
            // Pi can deliver the next positional input before the detached host has acted.
            // Chain on the preceding receipt, not merely on completion of spawn().
            const scheduled = next.mode !== 'tui' ? send() : tuiTail.then(async () => {
                const previous=previousTuiReceipt;
                const deadline = Date.now()+180_000;
                while(session === roleSession && previous && !readRecord(previous)) {
                    // Its host is gone and never claimed it: nothing ran and no receipt will arrive by itself.
                    // Close it now; if even that cannot run, the request still never started and must not hold this input.
                    const previousDirectory = dirname(previous), previousKey = basename(previous).slice(0, 64);
                    if (!hostRunning.has(previousKey) && hostUnclaimed(previousDirectory, previousKey)) {
                        await closeUnclaimed(previousDirectory, previousKey);
                        if (!readRecord(previous) && hostUnclaimed(previousDirectory, previousKey)) break;
                        continue;
                    }
                    if(Date.now() >= deadline) throw Error('Previous Durable input has no receipt; not starting the next input.');
                    await delay(50);
                }
                if (session !== roleSession) return;
                const path = await send();
                if (session === roleSession) previousTuiReceipt = path;
                return path;
            });
            if(next.mode === 'tui') tuiTail = scheduled.then(()=>{},()=>{});
            const path = await scheduled;
			if (path && (next.mode === "print" || next.mode === "json")) {
				const deadline = Date.now() + 180_000;
				while (!readRecord(path) && Date.now() < deadline) await delay(100);
				observe();
				const own=readRecord<HubDurableReceipt>(path);
                if (next.mode==='print' && own && 'text' in own) process.stdout.write(own.text+'\n');
                if (!own) show("hub-durable-error", "Stopped waiting for Durable Hub; reattach to see the result later.");
			}
		} catch (error) { if (session === roleSession) report(error); }
	} };
}
