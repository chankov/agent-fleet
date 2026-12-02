import {durableSessionStats} from './durable-session-stats.ts';
import type {SessionStats} from '@earendil-works/pi-coding-agent';
import type {UsageState} from '@earendil-works/pi-durable';
import {checkStoreDefinition,checkConversationSchema} from './durable-format.ts';
import {decisionScope} from '../lib/durable-decision-scope.ts';
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Container, Markdown, Text, replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { getAgentDir, getMarkdownTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { cancelPath, reconcilePath, stoppedPath, durableHubStoreAddress, durableState, fleetBinding, findFleetBinding, readFleetPhase, writeFleetPhase, processInstance, reserveCommand, admissionPath, type DurableState, type FleetPhase, type HostAdmission, commandPath, digest, worktreeIdentity, privateDirectory, publishRecord, readRecord, receiptPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";

import { serveSubmissionRead, type SubmissionDispatchTool, type SubmissionToolCall } from "./durable-read-channel.ts";
import { isLiveSnapshot, renderActivity, liveOperator, renderLive } from "./durable-live.ts";
import type { OperatorView } from "../lib/operator-view.ts";
import type { ExecutionHistoryStore } from "./ui/history-store.ts";
import { withDurableLocalRole, type DurableLocalRoleCall, type DurableLocalRoleContext } from './durable-local-role-context.ts';
import type { createSubmissionRoleResult, ResearchBudgetStop } from "./durable-session-read.ts";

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
const DURABLE_OWN_TOOLS = new Set(['read', 'spawn_research', 'dispatch_agent', 'set_risk_scope', 'coms_list', 'coms_send', 'coms_get']);
/** One Durable request is the operator's turn: the Hub goal settles after it (goal-runtime.ts). */
export interface DurableTurnEvents {
	/** A request of this process was admitted and its host started. */
	started(text: string): void;
	/** That request has ended: a receipt exists, it was stopped, or its effect is unknown. */
	settled(ctx: ExtensionContext, outcome: { state: DurableState; cancelled: boolean }): void;
	/** What the operator line shows changed; the panel repaints. */
	display?(): void;
}
export function createDurableEntry(pi: ExtensionAPI, getInstructions: () => Promise<string>, grant?: SubmissionReadFactory, hostScript = fileURLToPath(new URL("./durable-entry-host.ts", import.meta.url)), getFleetTask?: () => HubDurableCommand["fleetTask"], persistBinding?: (binding:unknown)=>void, getFleetPhase?: () => FleetPhase, getFleetRunMs?: () => number, getEvidenceSessionDir?: () => string, turns?: DurableTurnEvents, history?: Pick<ExecutionHistoryStore, "startDurableTurn" | "endDurableTurn" | "withDurableRequest" | "withDurableTool">) {
	// Requests this attachment submitted and has not seen end. A new host may not
	// have published its owner record yet, so absence of an owner isn't completion.
	const liveTurns = new Map<string, { exited: boolean }>();
	const inRequest = <T>(requestId: string, run: () => T): T => history ? history.withDurableRequest(requestId, run) : run();
	// Display only: the request in flight, as the below-editor operator line shows it.
	let operatorNow: OperatorView | null = null;
 const leases = new Set<AbortController>();
 const revoke = () => { for (const lease of leases) lease.abort(); leases.clear(); };
	let ctx: ExtensionContext | undefined;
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
	let lastSubmission: { key: string; command: HubDurableCommand } | undefined;
	const sameTask = (command: HubDurableCommand) => {
		const current = getFleetTask?.(), bound = command.fleetTask;
		return !bound || (current?.taskId === bound.taskId && current.inputRevision === bound.inputRevision);
	};
	const stateLabels: Record<DurableState, string> = { running: "running", waiting_decision: "awaiting decision", cancelling: "cancelling", stopped: "stopped", effect_unknown: "effect unknown", accepted: "accepted" };
	let usage: UsageState | undefined;
	let totalTokens: number | undefined;
	let displayedStatus: string | undefined;
	const unknownEffects = new Set<string>();
	const waits = new Set<string>();
	const shownAdmissions = new Set<string>();
	const shownInputs = new Set<string>();
	let liveShown: string | undefined;
	// Schemas of the active tools at admission; JSON round-trip drops TypeBox symbols.
	const operatorToolSpecs = () => {
		const active = new Set(pi.getActiveTools());
		return pi.getAllTools().filter(tool => active.has(tool.name) && !DURABLE_OWN_TOOLS.has(tool.name))
			.map(tool => ({ name: tool.name, description: tool.description ?? '', parameters: JSON.parse(JSON.stringify(tool.parameters ?? { type: 'object', properties: {} })) as Record<string, unknown> }));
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

	function observe() {
		if (!dir || cutting) return;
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
					if (ctx !== attached || pendingProjection !== projection) return;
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
		const settledTurns: { state: DurableState; cancelled: boolean }[] = [];
		let operatorSeen: OperatorView | null = null;
		let liveLines: string[] | undefined;
		for (const { key, command, result } of records) {
			const fleetPhase = readFleetPhase(dir, key);
			const liveTurn = liveTurns.get(key);
			let state = durableState(dir, key, result, fleetPhase);
			if (liveTurn && state === "stopped" && !result && !liveTurn.exited && !readRecord(stoppedPath(dir, key))) state = "running";
			counts.set(state, (counts.get(state) ?? 0) + 1);
			if (liveTurn && (state === "accepted" || state === "effect_unknown" || state === "stopped")) {
				liveTurns.delete(key);
				const cancelled = !!readRecord(cancelPath(dir, key));
				history?.endDurableTurn(command.requestId, state === "effect_unknown" ? "error"
					: cancelled ? "idle" : result && !("failure" in result) ? "done" : "error");
				settledTurns.push({ state, cancelled });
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
							// The operator line below the editor carries the header; this widget keeps the calls and the text.
							const lines = renderLive(snapshot, Date.now(), clean, 6, false);
							if (lines.length) liveLines = lines;
							if (operatorSeen.state === "working" && state === "running") operatorSeen = { state: "working", ...liveOperator(snapshot) };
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
			if (result.conversationUsage) {
				const total = Object.values(result.conversationUsage.models).reduce((sum, value) => sum + value.totalTokens,0);
				if (total >= (totalTokens ?? 0)) { usage=result.conversationUsage; totalTokens=total; }
			}
			// Failures are operational receipts, not conversation turns; compaction
			// must never hide an interrupted or unanswered submission.
			if (!answerVisible && !("failure" in result)) continue;
			const activity = Array.isArray(result.activity) ? renderActivity(result.activity, clean) : undefined;
			if (activity) show("hub-durable-activity", activity, { requestId: command.requestId });
			show(failure ? "hub-durable-failure" : command.compact ? "hub-durable-compaction" : "hub-durable-result", "failure" in result ? `Durable Hub: ${result.failure}` : "summary" in result ? result.summary : result.text, result);
		}
		// After the receipts are shown: the goal's next turn follows what the human can read.
		if (ctx) for (const outcome of settledTurns) { try { turns?.settled(ctx, outcome); } catch (error) { report(error); } }
		const live = liveLines?.join("\n");
		if (ctx?.mode === "tui" && live !== liveShown) {
			liveShown = live;
			if (liveLines) { const lines = liveLines; ctx.ui.setWidget("hub-durable-live", () => ({ render: (width: number) => lines.map(line => truncateToWidth(line, width)), invalidate() {} })); }
			else ctx.ui.setWidget("hub-durable-live", undefined);
		}
		if (operatorSeen?.state === "working" && totalTokens !== undefined) operatorSeen.detail = `${totalTokens} model tokens`;
		const operatorChanged = JSON.stringify(operatorSeen) !== JSON.stringify(operatorNow);
		operatorNow = operatorSeen;
		if (operatorChanged) { try { turns?.display?.(); } catch { /* display only */ } }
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
	pi.on("session_start", (_event, next) => {
		revoke();
		liveTurns.clear();
		ctx = next;
		dir = undefined;
		roleSession = undefined;
		if (timer) clearInterval(timer);
		cache.clear();
		projected.clear();
		lastSubmission = undefined;


		cutting = false; pendingProjection = undefined; shownHead = undefined;
		shown.clear();
		shownInputs.clear();
		waits.clear(); shownAdmissions.clear(); unknownEffects.clear();
		totalTokens = undefined; usage = undefined; displayedStatus = undefined;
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
		roleSession = Object.freeze({ agentDirectory, project, hubSession: id });
		show("hub-durable-session", `Durable Hub · ${grant ? "read via attached Fleet session" : "direct prompts only; tools disabled"}. Compact with /hub-compact; stop a request with /hub-cancel <requestId>. Reattach with --fleet-session ${id}.`, { sessionId: id });
        if (attachment) {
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
	pi.on("session_shutdown", () => { revoke(); if (timer) clearInterval(timer); dir = undefined; ctx = undefined; liveShown = undefined; });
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
		const label = sendLabel(agentOf(message.details));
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

	async function submit(content: HubDurableCommand["content"], requestId: string = randomUUID(), display = true, compact?: HubDurableCommand["compact"]) {
		if (process.env.AGENT_FLEET_DURABLE_ENABLED === '0') throw Error('New Durable assignments are disabled; this attachment supports observation and cancellation');
		const directory = dir;
		if (directory) checkStoreDefinition(directory);
		if (!directory || !ctx?.model) throw Error("Durable Hub requires an attached session and selected model");
		const attached = ctx;
		const session = roleSession;
		const instructions = await getInstructions();
		if (attached !== ctx || dir !== directory) throw Error("Durable Hub attachment changed during admission");
		const evidenceSessionDir = getEvidenceSessionDir?.();
		const modelLabel = ctx.model.name || ctx.model.id;
		const command: HubDurableCommand = {
			requestId, content, compact, journalSessionId:ctx.sessionManager.getSessionId(), fleetTask: compact ? undefined : getFleetTask?.(), inputDigest: digest(JSON.stringify(content)),
			peerTools: !!grant && ["coms_list", "coms_send", "coms_get"].every(name => pi.getActiveTools().includes(name)),
			operatorTools: grant && !compact ? operatorToolSpecs() : undefined,
			model: { provider: ctx.model.provider, modelId: ctx.model.id },
			thinkingLevel: pi.getThinkingLevel(),
			display, admittedAt: Date.now(), worktreeIdentity: worktreeIdentity(ctx.cwd),
			instructions: `${instructions}\n\nThe Durable Host's offered tools are authoritative. Do not claim to have performed unavailable tool actions.`,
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
			const lease = grant && !compact ? new AbortController() : undefined;
			const read = lease && grant!(lease.signal);
			const child = spawn(process.execPath, [...process.execArgv.filter(arg => ["--preserve-symlinks", "--preserve-symlinks-main", "--experimental-strip-types"].includes(arg)), hostScript, directory, key], {
				cwd: ctx.cwd, stdio: read ? ["ignore", "ignore", "ignore", "ipc"] : "ignore", detached: true,
			});
			const turn = compact ? undefined : { exited: false };
			if (turn) {
				liveTurns.set(key, turn);
				history?.startDurableTurn(requestId, modelLabel);
				try { turns?.started(typeof content === "string" ? content : content.map(block => block.type === "text" ? block.text : "").join("")); } catch { /* the request runs regardless */ }
			}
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
    leases.add(lease); serveSubmissionRead(child, key, (path,expiresAt) => decisionScope.run(guardScope(expiresAt),()=>read(path)), lease.signal, read.research && command.fleetTask && (async (args,expiresAt,meta,callSignal) => {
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
      return !!evidenceSessionDir && getEvidenceSessionDir?.()===evidenceSessionDir && Date.now()<expiresAt && !callSignal.aborted && dir===directory && ctx===attached && sameTask(command) && worktreeIdentity(attached.cwd)===command.worktreeIdentity && meta.worktreeIdentity===command.worktreeIdentity && claimed?.taskId===task.taskId && claimed.inputRevision===task.inputRevision && child.pid===meta.ownerPid && owner?.pid===meta.ownerPid && !!owner.instance && owner.instance===processInstance(owner.pid) && !readRecord(cancelPath(directory,key));
     };
     const admit = () => valid() && journalCurrent(false);
     if (!session || !journal || !evidenceSessionDir || !isAbsolute(evidenceSessionDir) || !valid() || !journalCurrent(true)) throw Error('research binding rejected');
     const binding = new AbortController();
     const refresh = () => { try { if (valid() && journalCurrent(false)) return; } catch { /* Lost live binding. */ } binding.abort(); };
     const watch = setInterval(refresh, 50);
     try {
      const signal = AbortSignal.any([callSignal, binding.signal]);
      const { text, budgetStop } = await withDurableLocalRole({
       ...session, ...task, requestId, cwd: attached.cwd, signal, admit,
      }, { evidenceSessionDir, journalFile: journal }, owner => inRequest(requestId, () => read.research!(args, owner)));
      if (signal.aborted || !valid() || !journalCurrent(true)) throw Error('research binding rejected');
      if (budgetStop) publishRecord(join(directory, `${key}.research-budget.${budgetStop.dispatchId}.json`), { ...budgetStop, ...task, requestId: command.requestId, worktreeIdentity: command.worktreeIdentity } satisfies SubmissionBudgetStop);
      return text;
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
      return !!evidenceSessionDir && getEvidenceSessionDir?.()===evidenceSessionDir && Date.now()<expiresAt && !callSignal.aborted && dir===directory && ctx===attached && sameTask(command) && worktreeIdentity(attached.cwd)===command.worktreeIdentity && meta.worktreeIdentity===command.worktreeIdentity && claimed?.taskId===task.taskId && claimed.inputRevision===task.inputRevision && child.pid===meta.ownerPid && owner?.pid===meta.ownerPid && !!owner.instance && owner.instance===processInstance(owner.pid) && !readRecord(cancelPath(directory,key));
     };
     const admit = () => valid() && journalCurrent(false);
     if (!session || !journal || !evidenceSessionDir || !isAbsolute(evidenceSessionDir) || !valid() || !journalCurrent(true)) throw Error('dispatch binding rejected');
     const binding = new AbortController();
     const refresh = () => { try { if (valid() && journalCurrent(false)) return; } catch { /* Lost live binding. */ } binding.abort(); };
     const watch = setInterval(refresh, 50);
     try {
      const signal = AbortSignal.any([callSignal, binding.signal]);
      const text = await withDurableLocalRole({ ...session, ...task, requestId, cwd: attached.cwd, signal, admit }, { evidenceSessionDir, journalFile: journal }, owner => inRequest(requestId, () => read.dispatch!(args, owner, tool)));
      if (signal.aborted || !valid() || !journalCurrent(true)) throw Error('dispatch binding rejected');
      return text;
     } finally { clearInterval(watch); }
    }), read.tool && command.operatorTools?.length ? { names: new Set(command.operatorTools.map(tool => tool.name)), call: async (name, args, callSignal) => {
     const scope = guardScope(Date.now() + OPERATOR_DECISION_MS, true);
     if (!scope.valid()) return { isError: true, content: [{ type: 'text', text: 'This Durable request is no longer current (a newer input, a cancel or a detach), so the tool did not run.' }] };
     const invoke = () => read.tool!(name, args, callSignal);
     return decisionScope.run(scope, () => history ? history.withDurableTool(requestId, name, invoke) : invoke());
    } } : undefined);
    const release = () => { lease.abort(); leases.delete(lease); };
    child.once("disconnect", release);
    child.once("close", release);
   }
   child.on("error", () => { if (turn) turn.exited = true; if (dir === directory) show("hub-durable-error", "Durable Hub could not launch its host; command remains recorded."); });
			child.on("exit", code => { if (turn) turn.exited = true; if (dir === directory && code !== 0) show("hub-durable-error", "Durable Hub host ended without confirming a result. The command has not been replayed."); });
			child.unref();
		} else {
			const prior = readRecord<HubDurableCommand>(path);
			if (prior?.requestId !== requestId || prior.inputDigest !== command.inputDigest) throw Error("Durable Hub command key conflicts with recorded input");
		}
		observe();
		return receiptPath(directory, key);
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
	return { api, /** A request of this process is running, waiting or cancelling. */ busy: () => liveTurns.size > 0, /** The request in flight for the below-editor operator line, or null. */ operator: (): OperatorView | null => operatorNow, stats: (base: SessionStats) => dir && roleSession ? durableSessionStats(base, dir, roleSession.hubSession, usage) : base, get comsOwner() { return roleSession && JSON.stringify([roleSession.agentDirectory, roleSession.hubSession]); }, async withRoleCommand<T>(next: ExtensionContext, ingress: NonNullable<DurableLocalRoleContext['ingress']>, input: string, run: (read: ReturnType<SubmissionReadFactory>, owner: DurableLocalRoleCall) => Promise<T>): Promise<T> {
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
			const admit = () => {
				try {
					const current = getFleetTask?.();
					return !lease.signal.aborted && dir === directory && roleSession === session && ctx?.sessionManager === attached.sessionManager &&
						current?.taskId === task.taskId && current.inputRevision === task.inputRevision && getEvidenceSessionDir?.() === evidenceSessionDir &&
						worktreeIdentity(attached.cwd) === binding.worktreeIdentity && attached.sessionManager.getSessionFile() === journal && findFleetBinding(journal, binding)?.id === anchor;
				} catch { return false; }
			};
			watch = setInterval(() => { if (!admit()) lease.abort(); }, 50);
			return await withDurableLocalRole({ ...session, ...task, ingress, requestId: binding.requestId, cwd: attached.cwd, signal: lease.signal, admit }, { evidenceSessionDir, journalFile: journal }, owner => run(grant(owner.signal), owner));
		} finally { if (watch) clearInterval(watch); lease.abort(); leases.delete(lease); }
	}, recordFleetPhase(phase: FleetPhase) {
		const record = lastSubmission;
		if (dir && record && sameTask(record.command)) writeFleetPhase(dir, record.key, phase);
	}, async input(next: ExtensionContext, text: string, images?: Extract<HubDurableCommand["content"], unknown[]>): Promise<void> {
		ctx = next;
		try {
			const send = () => submit(images?.length ? [{ type: "text", text }, ...images] : text);
            // Pi can deliver the next positional input before the detached host has acted.
            // Chain on the preceding receipt, not merely on completion of spawn().
            const scheduled = next.mode !== 'tui' ? send() : tuiTail.then(async () => {
                const previous=previousTuiReceipt;
                const deadline = Date.now()+180_000;
                while(previous && !readRecord(previous)) {
                    if(Date.now() >= deadline) throw Error('Previous Durable input has no receipt; not starting the next input.');
                    await delay(50);
                }
                previousTuiReceipt = await send();
                return previousTuiReceipt;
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
		} catch (error) { report(error); }
	} };
}
