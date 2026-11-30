import {decisionScope} from '../lib/durable-decision-scope.ts';
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { cancelPath, durableState, fleetBinding, findFleetBinding, readFleetPhase, writeFleetPhase, processInstance, reserveCommand, admissionPath, type DurableState, type FleetPhase, type HostAdmission, commandPath, digest, worktreeIdentity, privateDirectory, publishRecord, readRecord, receiptPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";

import { serveSubmissionRead } from "./durable-read-channel.ts";

function panelDirectory(kind: "decision" | "durable"): string | undefined {
	const { AGENT_FLEET_MONITOR_RUNTIME_DIR: root, AGENT_FLEET_PROFILE_ID: profile, HERDR_PANE_ID: pane } = process.env;
	if (!root || !isAbsolute(root) || !profile || !pane) return undefined;
	const dir = join(root, `${kind}-${digest(`${profile}\0${pane}`)}`);
	try { privateDirectory(root); privateDirectory(dir); return dir; }
	catch { return undefined; }
}

export type SubmissionReadFactory = (signal: AbortSignal) => (path: string) => Promise<string>;
export function createDurableEntry(pi: ExtensionAPI, getInstructions: () => Promise<string>, grant?: SubmissionReadFactory, hostScript = fileURLToPath(new URL("./durable-entry-host.ts", import.meta.url)), getFleetTask?: () => HubDurableCommand["fleetTask"], persistBinding?: (binding:unknown)=>void, getFleetPhase?: () => FleetPhase) {
 const leases = new Set<AbortController>();
 const revoke = () => { for (const lease of leases) lease.abort(); leases.clear(); };
	let ctx: ExtensionContext | undefined;
	let dir: string | undefined;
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
	let totalTokens: number | undefined;
	const unknownEffects = new Set<string>();
	const waits = new Set<string>();
	const shownAdmissions = new Set<string>();
	const shownInputs = new Set<string>();
	// Pi's terminal transcript is append-only. Own one replaceable widget for
	// durable conversation rows; keep operational messages in the transcript.
	let view: string[] = [];
	const show = (customType: string, content: string, details?: unknown) => {
		
        if ((ctx?.mode === "print" || ctx?.mode === "json") && ["hub-durable-error","hub-durable-failure"].includes(customType)) { console.error(content); process.exitCode=1; }
		if (ctx?.mode === "tui" && ["hub-durable-input", "hub-durable-result", "hub-durable-compaction", "hub-durable-failure"].includes(customType)) {
			const lines = stripTerminalSequences(content).split("\n");
			for (const [i, line] of lines.entries()) {
				view.push(`${i ? "  │ " : `${customType.slice("hub-durable-".length)}: `}${replaceControlCharacters(line)}`);
				if (view.length > 8) view.shift();
			}
			const tail = [...view];
			ctx.ui.setWidget("hub-durable-history", () => ({ render: width => tail.map(line => truncateToWidth(line, width)), invalidate() {} }));
			return;
		}
		pi.sendMessage({ customType, content, details, display: true }, { triggerTurn: false });
	};

	function observe() {
		if (!dir || cutting) return;
		const records = readdirSync(dir).flatMap(name => {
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
				view = [];
				shown.clear(); shownInputs.clear();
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
		if (projection) records.sort((a, b) => {
			const position = (r: typeof a) => r.result && "text" in r.result ? r.result.answerEntry ?? -Infinity : Infinity;
			return position(a) - position(b);
		});
		const counts = new Map<DurableState, number>();
		for (const { key, command, result } of records) {
			const fleetPhase = readFleetPhase(dir, key);
			const state = durableState(dir, key, result, fleetPhase);
			counts.set(state, (counts.get(state) ?? 0) + 1);
			const details = { requestId: command.requestId, ...command.fleetTask, state, ...fleetPhase };
			const encoded = JSON.stringify(details);
			if (projected.get(key) !== encoded) {
				projected.set(key, encoded);
				const request = replaceControlCharacters(stripTerminalSequences(command.requestId));
				const revision = state === "accepted" ? ` · revision ${fleetPhase?.acceptance?.revision}` : "";
				show("hub-durable-state", `Durable Hub · ${stateLabels[state]}${fleetPhase ? ` · ${fleetPhase.phase}` : ""}${revision} · request ${request}`, details);
			}
			if (shown.has(key)) continue;
			const failure = result && "failure" in result;
			const legacy = result && "text" in result && result.inputEntry === undefined && result.answerEntry === undefined;
			if (!failure && (!projection || legacy) && legacyCut && command.admittedAt < legacyCut.command.admittedAt) continue;
			const inputVisible = !projection || legacy || (result && "inputEntry" in result && retained.has(result.inputEntry!));
			const answerVisible = !projection || legacy || (result && "answerEntry" in result && retained.has(result.answerEntry!));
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
                const wait = readRecord<{id:string;expiresAt?:number}>(join(dir,`${key}.wait.json`));
                if (wait?.expiresAt && Date.now()>=wait.expiresAt && !waits.has(key+':expired') && !existsSync(join(dir,`${key}.wait-end.json`))) { waits.add(key+':expired'); show('hub-durable-expired','Guarded read time budget exhausted; late approval cannot grant access.',{requestId:command.requestId,decisionId:wait.id}); }
                if (state === "waiting_decision" && wait && !waits.has(key)) {
                    waits.add(key); show('hub-durable-wait','Guard decision pending; observing does not authorize or repeat it.',{state:'waiting_decision',decisionId:wait.id,requestId:command.requestId});
                }
                if (state === "effect_unknown" && !unknownEffects.has(key)) {
                    unknownEffects.add(key);
                    show('hub-durable-unknown','Effect unknown: host identity cannot be confirmed and no receipt exists. No automatic replay.',{requestId:command.requestId,state:'effect_unknown'});
                }
                continue;
            }
			shown.add(key);
			if (result.conversationUsage) totalTokens = Math.max(totalTokens ?? 0, Object.values(result.conversationUsage.models).reduce((sum, usage) => sum + usage.totalTokens, 0));
			// Failures are operational receipts, not conversation turns; compaction
			// must never hide an interrupted or unanswered submission.
			if (!answerVisible && !("failure" in result)) continue;
			show(failure ? "hub-durable-failure" : command.compact ? "hub-durable-compaction" : "hub-durable-result", "failure" in result ? `Durable Hub: ${result.failure}${command.display ? ` — ${typeof command.content === "string" ? command.content : "[attachment]"}` : ""}` : "summary" in result ? result.summary : result.text, result);
		}
		ctx?.ui.setStatus("hub-durable", `Durable Hub${[...counts].map(([state, n]) => ` · ${n} ${stateLabels[state]}`).join("")}${totalTokens === undefined ? "" : ` · ${totalTokens} model tokens`}`);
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
		observe();
	} });
	pi.on("session_start", (_event, next) => {
		revoke();
		ctx = next;
		dir = undefined;
		if (timer) clearInterval(timer);
		cache.clear();
		projected.clear();
		lastSubmission = undefined;
		view = [];
		if (next.mode === "tui") next.ui.setWidget("hub-durable-history", undefined);
		cutting = false; pendingProjection = undefined; shownHead = undefined;
		shown.clear();
		shownInputs.clear();
		waits.clear(); shownAdmissions.clear(); unknownEffects.clear();
		totalTokens = undefined;
		const attachment = usedAttachment ? undefined : pi.getFlag("hub-durable-session");
		usedAttachment = true;
		const id = attachment ?? next.sessionManager.getSessionId();
		if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw Error("Invalid --hub-durable-session identity");
		const checkout = realpathSync(next.cwd);
		const agentDir = realpathSync(getAgentDir());
		const relativeAgentDir = relative(checkout, agentDir);
		if (!isAbsolute(relativeAgentDir) && relativeAgentDir !== ".." && !relativeAgentDir.startsWith(`..${sep}`)) {
			throw Error("Durable Hub requires a Pi agent directory outside the worktree");
		}
		const root = join(agentDir, "fleet-durable");
		privateDirectory(root);
		const project = pi.getFlag("project") ?? "default";
		const candidate = join(root, digest(`${checkout}\0${project}\0${id}`));
		if (attachment && !existsSync(candidate)) throw Error("Durable Hub session not found for this worktree and project");
		privateDirectory(candidate);
		dir = candidate;
		show("hub-durable-session", `Durable Hub · ${grant ? "read via attached Fleet session" : "direct prompts only; tools disabled"}. Compact with /hub-compact; stop a request with /hub-cancel <requestId>. Reattach with --hub-durable-session ${id}.`, { sessionId: id });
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
	pi.on("session_shutdown", () => { revoke(); if (timer) clearInterval(timer); dir = undefined; ctx = undefined; });
	// Pi's transcript contains projections only. Its compactor must not start
	// an independent model request; Durable compacts its own history.
	// Native /compact may reject a short local transcript before calling the
	// extension. This command always addresses the actual Durable conversation.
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
		const directory = dir;
		if (!directory || !ctx?.model) throw Error("Durable Hub requires an attached session and selected model");
		const attached = ctx;
		const instructions = await getInstructions();
		if (attached !== ctx || dir !== directory) throw Error("Durable Hub attachment changed during admission");
		const command: HubDurableCommand = {
			requestId, content, compact, journalSessionId:ctx.sessionManager.getSessionId(), fleetTask: compact ? undefined : getFleetTask?.(), inputDigest: digest(JSON.stringify(content)),
			model: { provider: ctx.model.provider, modelId: ctx.model.id },
			thinkingLevel: pi.getThinkingLevel(),
			display, admittedAt: Date.now(), worktreeIdentity: worktreeIdentity(ctx.cwd),
			instructions: `${instructions}\n\nThe Durable Host's offered tools are authoritative. Do not claim to have performed unavailable tool actions.`,
		};
		const key = digest(requestId);
		const path = commandPath(directory, key);
		const reserved = reserveCommand(directory,key);
        if (!reserved && !existsSync(path)) throw Error("Durable admission already reserved; not replaying");
		if (command.fleetTask && reserved && !existsSync(path)) {
            if (!persistBinding) throw Error("Missing Fleet journal writer");
            command.fleetPhase = getFleetPhase?.();
            persistBinding({ ...fleetBinding(command), ...(command.fleetPhase ? { fleetPhase: command.fleetPhase } : {}) });
            command.fleetJournalFile = ctx.sessionManager.getSessionFile();
            if (!command.fleetJournalFile || !findFleetBinding(command.fleetJournalFile, command)) throw Error("Durable Fleet journal binding could not be read back");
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
			if (lease && read) {
    leases.add(lease); serveSubmissionRead(child, key, (path,expiresAt) => decisionScope.run({
     begin: id => { if (!publishRecord(join(directory,`${key}.wait.json`),{id,expiresAt})) throw Error("Cannot reuse a guarded decision");
      let projection:string|undefined;
      const target = panelDirectory("decision");
      if (target) {
       try { const file=join(target,id+'.json'); if(publishRecord(file,{id,pid:process.pid,instance:processInstance(process.pid),directory,key,expiresAt}))projection=file; } catch { /* Optional observation never grants authority. */ }
      }
      return ()=>{publishRecord(join(directory,`${key}.wait-end.json`),{id,cancelled:false}); if(projection)try{unlinkSync(projection);}catch{} }; },
     valid: ()=>Date.now()<expiresAt && !lease.signal.aborted && dir===directory && !!ctx && sameTask(command) && worktreeIdentity(ctx.cwd)===command.worktreeIdentity && !readRecord(cancelPath(directory,key)) && !readRecord<{cancelled:boolean}>(join(directory,`${key}.wait-end.json`))?.cancelled
    },()=>read(path)), lease.signal);
    const release = () => { lease.abort(); leases.delete(lease); };
    child.once("disconnect", release);
    child.once("close", release);
   }
   child.on("error", () => { if (dir === directory) show("hub-durable-error", "Durable Hub could not launch its host; command remains recorded."); });
			child.on("exit", code => { if (dir === directory && code !== 0) show("hub-durable-error", "Durable Hub host ended without confirming a result. The command has not been replayed."); });
			child.unref();
		} else {
			const prior = readRecord<HubDurableCommand>(path);
			if (prior?.requestId !== requestId || prior.inputDigest !== command.inputDigest) throw Error("Durable Hub command key conflicts with recorded input");
		}
		observe();
		return receiptPath(directory, key);
	}

	function report(error: unknown) {
		show("hub-durable-error", error instanceof Error ? error.message : "Durable Hub submission failed");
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
	return { api, recordFleetPhase(phase: FleetPhase) {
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
