// This process, not the Pi UI, owns the Durable scheduler and credentials.
import { DatabaseSync } from "./durable-sqlite.ts";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { getAgentDir, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AssistantEntry, CompactionEntry, Harness, createRegistry } from "@earendil-works/pi-durable";
import { checkConversationSchema, checkStoreDefinition, openCompatibleConversation } from "./durable-format.ts";
import { cancelPath, reconcilePath, stoppedPath, findFleetBinding, claimGeneration, processInstance, admissionPath, commandPath, digest, worktreeIdentity, privateDirectory, publishRecord, readRecord, receiptPath, type HubDurableCommand, type HubDurableReceipt } from "./durable-entry-store.ts";

import { createDurableCompactionExtension, createDurableDispatchExtension, createDurableOperatorExtension, createDurableReadExtension, createDurableResearchExtension, type DurableCompactionRequest } from "./durable-entry-tools.ts";
import { durableCompactionSettings, COMPACTION_EARLY_PERCENT, COMPACTION_MIN_PERCENT } from "../lib/context-compaction-policy.js";

/** Appended once to a tool result when the operator conversation passes 50%, and again past 60%. */
export const OPERATOR_CHECKPOINT_NOTE = "\n\n[Fleet context checkpoint] This conversation will be compacted soon. In the same reply as your next tool call, also write one short line for every value found or decided so far that the task needs (the exact value with its source): what you write yourself is kept in full. This is not the end of the task: do not stop to report, keep working.";
import { requestSubmissionDispatch, requestSubmissionRead, requestSubmissionResearch, requestSubmissionTool } from "./durable-read-channel.ts";
import { operatorContext } from "./durable-context.ts";
import { LiveTracker, writeLive, type LiveSnapshot } from "./durable-live.ts";

/**
 * Close a request whose host died without a receipt. The operator asked for it
 * by exact request ID after inspecting the effects. Nothing is resumed: the
 * registry has no tools, every model request is refused, and the conversation
 * is aborted before any other call can start the scheduler.
 */
async function reconcile(dir: string, key: string): Promise<void> {
	process.umask(0o077);
	privateDirectory(dir);
	checkStoreDefinition(dir);
	if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid command key");
	const command = readRecord<HubDurableCommand>(commandPath(dir, key));
	if (!command || digest(command.requestId) !== key) throw Error("Missing admitted command");
	const lock = new DatabaseSync(join(dir, "owner.sqlite"));
	try {
		// A live owner holds this lock for its whole run. Never wait for it.
		lock.exec("BEGIN IMMEDIATE");
		const active = join(dir, "active.json");
		const owner = readRecord<{ pid: number; instance: string | null }>(join(dir, `${key}.owner.json`));
		const decision = readRecord<{requestId:string; requestedAt?:number}>(reconcilePath(dir, key));
		if (command.worktreeIdentity !== worktreeIdentity(process.cwd())) throw Error("Worktree identity changed");
		if (readRecord(receiptPath(dir, key)) || readRecord<string>(active) !== key || decision?.requestId !== command.requestId ||
			(owner?.instance && owner.instance === processInstance(owner.pid))) throw Error("Nothing to reconcile");
		let conversationUsage: HubDurableReceipt["conversationUsage"];
		if (checkConversationSchema(dir) !== undefined) {
			const refused = new Proxy({}, { get: (_target, name) => typeof name === "symbol" || name === "then" ? undefined
				: () => { throw Error("Reconciliation never calls a model"); } }) as unknown as ModelRuntime;
			const harness = await Harness.open(await openCompatibleConversation(dir), {
				models: refused, registry: createRegistry(), settings: { retry: { maxRetries: 0 } },
			}, context);
			try {
				const root = await harness.root(context);
				await root.abort(context, { background: true });
				const notice = `The operator closed interrupted request ${command.requestId}. Earlier effects are unknown. Do not retry the interrupted action. Existing worker reservations may still apply.`;
				const marker = await root.submit({type: "write", requestId: "fleet-reconcile:" + key, entry: {
					kind: "fleet.reconciled", data: {requestId: command.requestId},
					model: [{role: "user", content: notice, timestamp: decision.requestedAt ?? command.admittedAt}],
				}}, context);
				if ((await marker.wait(context)).status !== "done") throw Error("Reconciliation marker was not recorded");
				conversationUsage = await harness.usage(context);
			} finally { await harness.close(context); }
		}
		const admission = readRecord<{ submissionId?: number }>(admissionPath(dir, key));
		publishRecord(receiptPath(dir, key), { failure: readRecord(stoppedPath(dir, key)) ? "cancelled" : "interrupted_reconciled", submissionId: admission?.submissionId, conversationUsage } satisfies HubDurableReceipt);
		unlinkSync(active);
	} finally { lock.close(); }
}

/**
 * Close a request that no host ever claimed: no receipt, no owner record, not the active
 * request. Nothing of it ran, so there is no effect to inspect and nothing to replay. The
 * owner lock makes this exclusive with a host that is starting: whoever takes the lock first
 * decides, and the other finds the receipt or the claim.
 */
async function closeUnclaimed(dir: string, key: string): Promise<void> {
	process.umask(0o077);
	privateDirectory(dir);
	if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid command key");
	const command = readRecord<HubDurableCommand>(commandPath(dir, key));
	if (!command || digest(command.requestId) !== key) throw Error("Missing admitted command");
	const lock = new DatabaseSync(join(dir, "owner.sqlite"));
	try {
		// A live owner holds this lock for its whole run. Never wait for it.
		lock.exec("BEGIN IMMEDIATE");
		if (readRecord(receiptPath(dir, key))) return;
		if (readRecord(join(dir, `${key}.owner.json`)) || readRecord<string>(join(dir, "active.json")) === key) throw Error("The request was claimed");
		publishRecord(receiptPath(dir, key), { failure: "host_not_started" } satisfies HubDurableReceipt);
	} finally { lock.close(); }
}

async function run(dir: string, key: string): Promise<void> {
	process.umask(0o077);
	privateDirectory(dir);
	checkStoreDefinition(dir);
	if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid command key");
	const command = readRecord<HubDurableCommand>(commandPath(dir, key));
	if (!command || digest(command.requestId) !== key || digest(JSON.stringify(command.content)) !== command.inputDigest) {
		throw Error("Missing or inconsistent admitted command");
	}
	const receipt = (value: HubDurableReceipt) => publishRecord(receiptPath(dir, key), value);
	const cancelled = () => !!readRecord(cancelPath(dir, key));
	const stopped = () => publishRecord(stoppedPath(dir, key), { confirmedAt: Date.now() });
	// A separate database provides a process-lifetime lock, released by the OS on
	// death. Holding a transaction on the transcript DB would block Durable itself.
	const lock = new DatabaseSync(join(dir, "owner.sqlite"));
	try {
		for (;;) {
			try { lock.exec("BEGIN IMMEDIATE"); break; }
			catch (e) {
				if ((e as { errcode?: number }).errcode !== 5) throw e;
				await delay(100);
			}
		}
		if (readRecord(receiptPath(dir, key))) return;
		try { checkConversationSchema(dir); } catch { receipt({failure:'incompatible_store'}); return; }
		const active = join(dir, "active.json");
		const prior = readRecord<string>(active);
		if (prior && !readRecord(receiptPath(dir, prior))) {
			// No scheduler recovery on observation, and no accidental replay of
			// an uncertain request when another input arrives after a host crash.
			if (prior !== key) receipt({ failure: "previous_host_interrupted" });
			return;
		}
		// Never activate a command in a moved/replaced checkout. Older commands
		// without an admission identity also fail closed; settled receipts above
		// remain readable and uncertain effects retain their original fence.
		if (command.worktreeIdentity !== worktreeIdentity(process.cwd())) {
			receipt({ failure: "worktree_identity_mismatch" });
			return;
		}
		if (cancelled()) { stopped(); receipt({ failure: "cancelled" }); return; }
		if (command.fleetTask) {
			const binding = command.fleetJournalFile && findFleetBinding(command.fleetJournalFile, command);
			if (!binding) { receipt({ failure: "fleet_submission_binding_missing" }); return; }
		}
		if (!claimGeneration(dir,key)) { receipt({failure:"superseded_or_unordered"}); return; }
		if (prior) unlinkSync(active);
		publishRecord(active, key);
		publishRecord(join(dir, `${key}.owner.json`), { pid: process.pid, instance:processInstance(process.pid) });
		if (cancelled()) { stopped(); receipt({ failure: "cancelled" }); unlinkSync(active); return; }
		const models = await ModelRuntime.create({ allowModelNetwork: false });
		const modelInfo = models.getModel(command.model.provider, command.model.modelId);
		if (!modelInfo) {
			receipt({ failure: "model_not_available_in_host" });
			return;
		}
		const registry = createRegistry();
		const live = process.connected && process.send && !command.compact;
		// Before Durable compacts the operator conversation at 70%, the operator writes its findings into
		// its own reply, which a summary keeps in full (a tool result only in its first 2000 characters).
		type CheckpointView = { head?: { id: number }; messages: { role: string; content?: unknown; usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number } }[] };
		let checkpointRoot: { context(at: typeof context): Promise<CheckpointView> } | undefined;
		let checkpointEpisode: { head: number | undefined; levels: Set<number> } = { head: undefined, levels: new Set() };
		const checkpoint = async (result: string): Promise<string> => {
			const window = modelInfo.contextWindow;
			if (!checkpointRoot || !(window > 0)) return "";
			try {
				const view = await checkpointRoot.context(context);
				if (view.head?.id !== checkpointEpisode.head) checkpointEpisode = { head: view.head?.id, levels: new Set() };
				let tokens = 0, from = 0;
				for (let i = view.messages.length - 1; i >= 0; i--) {
					const usage = view.messages[i]!.role === "assistant" ? view.messages[i]!.usage : undefined;
					if (usage) { tokens = usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) + usage.output; from = i + 1; break; }
				}
				for (const message of view.messages.slice(from)) tokens += Math.ceil(JSON.stringify(message.content ?? "").length / 4);
				tokens += Math.ceil(result.length / 4);
				const percent = tokens / window * 100;
				const level = percent >= COMPACTION_EARLY_PERCENT ? COMPACTION_EARLY_PERCENT : percent >= COMPACTION_MIN_PERCENT ? COMPACTION_MIN_PERCENT : 0;
				if (!level || checkpointEpisode.levels.has(level)) return "";
				checkpointEpisode.levels.add(COMPACTION_MIN_PERCENT); checkpointEpisode.levels.add(level);
				return OPERATOR_CHECKPOINT_NOTE;
			} catch { return ""; /* The note is advice; a failed estimate never fails the call. */ }
		};
		const read = live ? createDurableReadExtension(async path => {
			if (cancelled()) throw Error("Durable request cancelled");
			const text = await requestSubmissionRead(key, path);
			if (cancelled()) throw Error("Durable request cancelled");
			return text + await checkpoint(text);
		}) : undefined;
		const research = live && command.fleetTask ? createDurableResearchExtension(async args => {
			if (cancelled()) throw Error("Durable request cancelled");
			const text = await requestSubmissionResearch(key, args, { task: command.fleetTask ?? null, worktreeIdentity: command.worktreeIdentity, ownerPid: process.pid });
			if (cancelled()) throw Error("Durable request cancelled");
			return text + await checkpoint(text);
		}, command.fleetToolSpecs?.find(spec => spec.name === "spawn_research")) : undefined;
		const dispatch = live && command.fleetTask ? createDurableDispatchExtension(async (args, tool) => {
			if (cancelled()) throw Error("Durable request cancelled");
			const text = await requestSubmissionDispatch(key, args, { task: command.fleetTask ?? null, worktreeIdentity: command.worktreeIdentity, ownerPid: process.pid }, tool);
			if (cancelled()) throw Error("Durable request cancelled");
			return text + await checkpoint(text);
		}, command.peerTools, command.fleetToolSpecs?.find(spec => spec.name === "dispatch_agent")) : undefined;
		// Every other active operator tool, as on Legacy, through the session's own guards.
		const operator = live && command.operatorTools?.length ? createDurableOperatorExtension(command.operatorTools, async (name, args) => {
			if (cancelled()) throw Error("Durable request cancelled");
			const result = await requestSubmissionTool(key, name, args);
			if (cancelled()) throw Error("Durable request cancelled");
			const note = await checkpoint(result.content.flatMap(part => part.type === "text" ? [part.text] : []).join(""));
			return note ? { ...result, content: [...result.content, { type: "text" as const, text: note.trimStart() }] } : result;
		}) : undefined;
		// request_compaction: compact after the operator's turn ends, then continue the same request.
		let compactionRequest: DurableCompactionRequest | undefined;
		const compactionTool = live && command.compactionTool ? createDurableCompactionExtension(request => { compactionRequest = request; }) : undefined;
		if (read) registry.install(read);
		if (operator) registry.install(operator);
		if (compactionTool) registry.install(compactionTool);
		if (research) registry.install(research);
		if (dispatch) registry.install(dispatch);
		const modelLifetime = new AbortController();
		// Fleet can revoke an in-flight tool and reply before the host's next
		// cancellation poll. Check the same marker at provider ingress so
		// Durable cannot spend a new model turn processing that rejected tool.
		const requestModels = new Proxy(models, {
			get(target, key) {
				if (key === 'streamSimple' || key === 'completeSimple') return (...args: Parameters<ModelRuntime['streamSimple']>) => {
					if (cancelled()) modelLifetime.abort(Error('Durable request cancelled'));
					modelLifetime.signal.throwIfAborted();
					const [model, input, options] = args;
					const signal = options?.signal ? AbortSignal.any([options.signal, modelLifetime.signal]) : modelLifetime.signal;
					return target[key](model, input, { ...options, signal });
				};
				const member = Reflect.get(target, key, target);
				return typeof member === 'function' ? member.bind(target) : member;
			},
		});
		const harness = await Harness.open(await openCompatibleConversation(dir), {
			models: requestModels, registry, settings: { retry: { maxRetries: 0 } },
		}, context);
		let result: HubDurableReceipt;
		let monitor: NodeJS.Timeout | undefined;
		let stopping: Promise<void> | undefined;
		// Display only: a throttled projection of pi.live for the attached UI.
		const livePath = join(dir, `${key}.live.json`);
		const tracker = new LiveTracker();
		let liveWatch: Awaited<ReturnType<Awaited<ReturnType<typeof harness.root>>["watch"]>> | undefined;
		let liveTimer: NodeJS.Timeout | undefined;
		let pending: LiveSnapshot | undefined;
		let liveClosed = false;
		const flush = () => { liveTimer = undefined; if (pending && !liveClosed) writeLive(livePath, pending); pending = undefined; };
		try {
			const root = await harness.root(context);
			checkpointRoot = root as unknown as typeof checkpointRoot;
			await root.configure({
				cwd: process.cwd(), model: command.model, thinkingLevel: command.thinkingLevel,
				instructions: command.instructions, extensions: [read, research, dispatch, operator, compactionTool].flatMap(extension => extension ? [extension] : []),
				// Fleet's policy (lib/context-compaction-policy.js): the next model request waits for a
				// compaction at 70% of the model's window, well before Pi's own reserve, and the run then
				// continues by itself. A manual compaction keeps what its command asks for.
				compaction: { ...durableCompactionSettings(SettingsManager.create(process.cwd(), getAgentDir()).getCompactionSettings({ provider: command.model.provider, id: command.model.modelId }), modelInfo.contextWindow), ...command.compact },
			}, context);
			// Only the current owner can ask the scheduler to stop. Never open a
			// harness to cancel an interrupted owner: that could replay an effect.
			monitor = setInterval(() => {
				if (cancelled() && !stopping) {
					modelLifetime.abort(Error('Durable request cancelled'));
					stopping = root.abort(context);
					if (process.connected) process.disconnect?.();
					void stopping.catch(() => {}); // Await and propagate before confirming stop.
				}
			}, 50);
			try {
				liveWatch = await root.watch(context, { min: 20 });
				tracker.advance(liveWatch.value);
				let measured: ReturnType<typeof operatorContext> | undefined;
				liveWatch.start(async call => {
					if (call.kind !== "value" || liveClosed) return;
					// Streaming deltas do not change the committed context. Only
					// refresh on a new entry, never per token or per UI render.
					const tail = call.value.entries.at(-1)?.id;
					if (tail && tail !== measured?.entry) {
						try { measured = operatorContext(await root.context(context), modelInfo.contextWindow); }
						catch { measured = undefined; }
					}
					if (liveClosed) return;
					pending = { ...tracker.advance(call.value), operatorContext: measured };
					liveTimer ??= setTimeout(flush, 200);
				});
			} catch { liveWatch = undefined; /* The turn never depends on its display. */ }
			if (cancelled()) {
				result = { failure: "cancelled" };
			} else if (command.compact) {
				const task = await root.compact(typeof command.content === "string" ? command.content : undefined, context);
				publishRecord(admissionPath(dir, key), { compactionTaskId: task });
				const { outcome } = (await harness.waitForTask(task, context)).state;
				const id = outcome.status === "completed" ? outcome.result.submissionId : undefined;
				const placed = id && await (await harness.submission(id, context))?.wait(context);
				const head = placed && placed.status === "done" && placed.type === "write" && await root.commit(tx => tx.entry(CompactionEntry, placed.entry), context);
				const message = head && head.model?.[0];
				const summary = message && message.role === "user" && Array.isArray(message.content) && message.content.find(block => block.type === "text")?.text;
				result = id && summary ? { submissionId: id, summary, conversationUsage: await harness.usage(context) }
					: { failure: outcome.status === "completed" ? "nothing_compacted" : outcome.status };
			} else {
				const submission = await root.submit({ type: "input", content: command.content, requestId: command.requestId }, context);
				publishRecord(admissionPath(dir, key), { submissionId: submission.id });
				const settled = await submission.wait(context);
				if (settled.status === "done" && settled.type === "input") {
					const entry = await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
					const answer = entry?.model?.find(message => message.role === "assistant");
					if (!answer) throw Error("Missing Durable answer entry");
					result = {
						submissionId: submission.id, inputEntry: settled.entry, answerEntry: settled.answer,
						text: answer.content.flatMap(block => block.type === "text" ? [block.text] : []).join(""),
						usage: answer.usage,
						conversationUsage: await harness.usage(context),
					};
				} else {
					result = { submissionId: submission.id, inputEntry: settled.status === "unanswered" ? settled.entry : undefined, failure: settled.status === "unanswered" ? settled.reason : settled.status, conversationUsage: await harness.usage(context) };
				}
				// The operator asked for request_compaction and its turn ended: compact now, then continue
				// the same request with its continuation prompt. Nothing runs after a failed or cancelled turn.
				const requested = compactionRequest;
				if (requested && !("failure" in result) && !cancelled()) {
					const task = await root.compact(requested.instructions, context);
					const { outcome } = (await harness.waitForTask(task, context)).state;
					const id = outcome.status === "completed" ? outcome.result.submissionId : undefined;
					const placed = id === undefined ? undefined : await (await harness.submission(id, context))?.wait(context);
					const compacted = !!placed && placed.status === "done";
					const label = compacted ? "compacted" : outcome.status === "completed" ? "nothing_compacted" : outcome.status;
					let continued = false;
					if (requested.continuation && !cancelled() && (compacted || outcome.status === "completed")) {
						const next = await root.submit({ type: "input", content: `[After compaction] ${requested.continuation}`, requestId: `${command.requestId}:continuation` }, context);
						const done = await next.wait(context);
						if (done.status === "done" && done.type === "input") {
							const entry = await root.commit(tx => tx.entry(AssistantEntry, done.answer), context);
							const answer = entry?.model?.find(message => message.role === "assistant");
							if (answer) {
								const text = answer.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
								result = { ...result, answerEntry: done.answer, text: [result.text, text].filter(Boolean).join("\n\n"), usage: answer.usage, conversationUsage: await harness.usage(context) };
								continued = true;
							}
						}
					}
					result.compaction = { requested: true, outcome: label, continued };
				}
			}
			if (liveWatch) {
				try {
					await liveWatch.stop();
					const final = await root.watch(context, { min: 20 });
					tracker.advance(final.value);
					await final.stop();
				} catch { /* Keep what the live watch saw. */ }
				const activity = tracker.summary();
				if (activity.length) result.activity = activity;
			}
			// Durable orders the head before its retained suffix, including for
			// blocking compactions that never had a Hub compaction command.
			const view = await root.context(context);
			try { result.operatorContext = operatorContext(view, modelInfo.contextWindow); } catch { /* display only */ }
			if (view.head?.kind === CompactionEntry.kind) {
				const message = view.contributions[0]?.[0];
				if (message?.role !== "user") throw Error("Invalid Durable compaction head");
				result.projection = { head: view.head.id,
					summary: typeof message.content === "string" ? message.content : message.content.flatMap(b => b.type === "text" ? [b.text] : []).join(""),
					retained: view.entries.flatMap((e, i) => i && view.contributions[i]?.length ? [e.id] : []),
				};
			}
		} finally {
			clearInterval(monitor);
			liveClosed = true;
			clearTimeout(liveTimer);
			try { await liveWatch?.stop(); } catch { /* Display only. */ }
			try { unlinkSync(livePath); } catch { /* Never written, or already gone. */ }
			try { await stopping; }
			finally { await harness.close(context); await models.settleCredentialWrites(); }
		}
		// This registry has no shell/OS worker tools. Stopping the harness and
		// disconnecting its sole delegated read channel exhausts this host's work.
		// A cancel that arrives after the answer or summary is committed is too late: the result
		// is already in the Durable history, so the receipt keeps it instead of hiding it.
		if (cancelled() && "failure" in result) {
			if (process.connected) process.disconnect?.();
			stopped();
			result = { failure: "cancelled", submissionId: result.submissionId, conversationUsage: result.conversationUsage };
		}
		if (!("failure" in result)) publishRecord(join(dir, `${key}.completed.json`), { submissionId: result.submissionId });
		receipt(result);
		unlinkSync(active);
	} finally { lock.close(); }
}

// Unexpected errors leave the active marker untouched so a later input cannot
// implicitly resume an unclassified effect. Provider errors above are settled.
const [dir, key, mode] = process.argv.slice(2);
await (mode === "reconcile" ? reconcile(dir, key) : mode === "close-unclaimed" ? closeUnclaimed(dir, key) : mode === undefined ? run(dir, key) : Promise.reject(Error("Unknown host mode"))).catch(() => { process.exitCode = 1; });
