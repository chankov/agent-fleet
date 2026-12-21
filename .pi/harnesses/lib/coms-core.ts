import {deliveryBinding, deliveryJournal} from './coms-delivery.ts';
import { parseReview, reviewInstructions } from "./coms-review.ts";
import {publishFleetSourceEvent,fleetSourceDigest} from './fleet-event-source.ts';
import {SessionResponseReader} from './coms-response-read.ts';
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { instructionReceipt, ownerOf, sameOwner, validateInstructionTag } from './coms-instruction-receipts.ts';
import * as fs from "node:fs";
import {sessionRootsFromEnv,projectForSession} from './workspace-context.ts';
import * as net from "node:net";
import * as path from "node:path";

import { buildLiveRegistryEntry } from "./coms-registry-entry.ts";
import {
	HerdrAgentWatch,
	HerdrPresence,
	herdrPaneId,
	herdrPresenceAvailable,
	peerNameFrom,
	type HerdrAgentInfo,
} from "./herdr-presence.ts";
import {
	COMS_DIR,
	KEEPALIVE_INTERVAL_MS,
	LINE_CAP_BYTES,
	MAX_HOPS,
	PING_INTERVAL_MS,
	TIMEOUT_MS,
	assessReadOnlyToolSet,
	bindEndpoint,
	derivePeerStatus,
	fallbackColor,
	isValidHex,
	listProjects,
	makeEndpoint,
	nextInboundForDispatch,
	nowIso,
	projectAgentsDir,
	pruneDeadEntries,
	pruneDeadEntriesAllProjects,
	readCliFlags,
	readFrontmatterFromArgv,
	removeRegistryEntry,
	resolveUniqueName,
	PeerRefusal,
	sendEnvelope,
	ulid,
	writeRegistryAtomic,
	type AgentCard,
	type ComsIdentity,
	type ComsTurnState,
	type InboundContext,
	type PendingReply,
	type PeerStatus,
	type PingEnvelope,
	type Pong,
	type PromptEnvelope,
	type RegistryEntry,
	type ResponseEnvelope,
} from "./coms-core-io.ts";

export * from "./coms-core-io.ts";

export interface ComsListParams {
	project?: string;
	include_explicit?: boolean;
}

export interface ComsSendParams {
	directRequest?: { task: string; request: string };
	require_delivery_v1?: boolean;
	expected_session?: string;
	review_protocol?: "v1";
	target: string;
	prompt: string;
	conversation_id?: string | null;
	response_schema?: object | null;
	reply_timeout_ms?: number | null;
	/** A dispatch retains its writer until a correlated reply even if the initial ACK is lost. */
	await_reply_on_lost_ack?: boolean;
}

export interface ComsSendResult {
	delivery?: "journal-v1" | "legacy";
	cancelDelivery?: () => void;
	msg_id: string;
	target: string;
	target_session: string;
	hops: number;
	promise: PendingReply["promise"];
}

export interface ComsListResult {
	deliveries?: { id: string; state: string }[];
	agents: Array<{
		name: string;
		session_id: string;
		purpose: string;
		model: string;
		cwd: string;
		project: string;
		alive: boolean;
		delivery: "journal-v1"|"legacy";
		context_used_pct: number | null;
		pane_id: string | null;
		status: PeerStatus | null;
		queue_depth: number | null;
		color: string;
	}>;
	project: string;
	scoped: true;
	widenRequested: boolean;
}

export interface CreateComsPeerDeps {
	pi: ExtensionAPI;
	getContext: () => ExtensionContext | null;
	getContextPercent?: () => number | null;
	onPeersChanged?: () => void;
	onDirectPrepared?: () => void;
	getDeliveryOwner?: () => string | undefined;
	acceptInbound?: () => string | null;
 instructionReceipts?: boolean;
	submitDurableInstruction?: (wireId: string, content: string) => Promise<{text: string; sourceEntryId: string}>;
	durableInstructionBusy?: () => boolean;
	handleCustomEnvelope?: (socket: net.Socket, envelope: any) => boolean;
	/** A true result transfers the socket and untouched trailing bytes to the
	 * trusted handler. Ordinary COMS envelopes remain one-shot. */
	handleCustomStream?: (socket: net.Socket, envelope: any, buffered: Buffer) => boolean;
	/** pi's own argv, read for the `--tools` launch allowlist; defaults to process.argv. */
	launchArgv?: readonly string[];
}

export interface ConnectComsOptions {
	ctx: ExtensionContext;
	defaultNamePrefix: string;
	defaultPurpose: string;
}

export type ComsConnectStage = "dirs" | "bind" | "registry";

export class ComsConnectError extends Error {
	readonly stage: ComsConnectStage;

	constructor(stage: ComsConnectStage, cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
		this.name = "ComsConnectError";
		this.stage = stage;
	}
}

export function createComsPeer(deps: CreateComsPeerDeps) {
	const contextPercent = (ctx: ExtensionContext | null) =>
		deps.getContextPercent ? deps.getContextPercent() : ctx?.getContextUsage()?.percent ?? null;
	const { pi } = deps;
	const peerCards = new Map<string, AgentCard & { staleCount: number }>();
	const pendingReplies = new Map<string, PendingReply>();
	const inboundQueue = new Map<string, InboundContext>();
 const responses = new SessionResponseReader();
	const scope = { includeExplicit: false, displayProject: null as string | null };
	let identity: ComsIdentity | null = null;
	// Why a requested read-only declaration was withheld (null when it was not
	// requested or was granted). The entry point surfaces it as a warning.
	let journalOwner = "";
	function bindDeliveryOwner(ctx: ExtensionContext) {
		if (!identity) return;
		const session = deps.getDeliveryOwner?.() ?? ctx.sessionManager?.getSessionId?.() ?? identity.session_id;
		journalOwner = JSON.stringify([fs.realpathSync(ctx.cwd), session]);
		const binding = piBinding(ctx,identity.project,!!identity.read_only);
		if (identity.delivery_binding !== binding) {
			identity.delivery_binding = binding;
			writeLiveRegistry();
			recoverPeerReplies(ctx);
		}
	}

	const journal = () => deliveryJournal(COMS_DIR,identity!.project);
	let readOnlyRefusal: string | null = null;
	let currentInbound: InboundContext | null = null;
	let server: net.Server | null = null;
	let pingTimer: NodeJS.Timeout | null = null;
	let keepaliveTimer: NodeJS.Timeout | null = null;
	let herdrPresence: HerdrPresence | null = null;
	let herdrWatch: HerdrAgentWatch | null = null;
	let turnState: ComsTurnState = "idle";
	let dispatchPaused = false;
	let shuttingDown = false;

	const changed = () => deps.onPeersChanged?.();
	const audit = (entry: Record<string, unknown>) => {
		try { pi.appendEntry("coms-log", entry); } catch { /* best effort */ }
	};
	const ack = (socket: net.Socket, msgId: string) => {
		try { socket.write(`${JSON.stringify({ type: "ack", msg_id: msgId })}\n`); } catch { /* ignore */ }
		try { socket.end(); } catch { /* ignore */ }
	};
	const nack = (socket: net.Socket, msgId: string, error: string) => {
		try { socket.write(`${JSON.stringify({ type: "nack", msg_id: msgId, error })}\n`); } catch { /* ignore */ }
		try { socket.end(); } catch { /* ignore */ }
	};

	function peersInScope(): RegistryEntry[] {
		if (!identity) return [];
		const filter = scope.displayProject ?? identity.project;
		const entries = filter === "*" ? pruneDeadEntriesAllProjects() : pruneDeadEntries(filter);
		return entries.filter(entry => entry.session_id !== identity!.session_id && (scope.includeExplicit || !entry.explicit));
	}

	function resolveTarget(target: string): RegistryEntry | null {
		const entries = peersInScope();
		return entries.find(entry => entry.name === target) ?? entries.find(entry => entry.session_id === target) ?? null;
	}

	function herdrSyncPeerCards(agents: HerdrAgentInfo[]): void {
		if (!identity) return;
		const liveNames = new Set(agents.map(peerNameFrom).filter((name): name is string => !!name));
		const liveSessions = new Set<string>();
		let didChange = false;
		for (const entry of peersInScope()) {
			if (!liveNames.has(entry.name)) continue;
			liveSessions.add(entry.session_id);
			const next = {
				name: entry.name, purpose: entry.purpose, model: entry.model, color: entry.color,
				context_used_pct: entry.context_measurement === "measured" ? entry.context_used_pct ?? null : null, context_measurement:entry.context_measurement??"unknown", queue_depth: entry.queue_depth ?? 0, staleCount: 0,
			};
			const previous = peerCards.get(entry.session_id);
			if (!previous || JSON.stringify(previous) !== JSON.stringify(next)) {
				peerCards.set(entry.session_id, next);
				didChange = true;
			}
		}
		for (const sessionId of [...peerCards.keys()]) {
			if (sessionId !== identity.session_id && !liveSessions.has(sessionId)) {
				peerCards.delete(sessionId);
				didChange = true;
			}
		}
		if (didChange) changed();
	}

	function waitingInboundCount(): number {
		let count = 0;
		for (const queued of inboundQueue.values()) {
			if (!queued.fulfilled && queued !== currentInbound) count += 1;
		}
		return count;
	}

	function peerStatus(): PeerStatus {
		return derivePeerStatus(turnState, waitingInboundCount(), currentInbound !== null);
	}

 function instructionCapability() {
  const manager = deps.getContext()?.sessionManager;
  return deps.instructionReceipts && identity && typeof pi.appendEntry === 'function'
   && typeof manager?.getLeafId === 'function' && typeof manager?.getEntry === 'function'
   ? { version: 1 as const, owner: ownerOf(identity) } : undefined;
 }
 function terminalFor(inbound: InboundContext, response: unknown, error: unknown, sourceEntryId?: string) {
  if (!inbound.instruction || !identity || !sameOwner(ownerOf(identity),inbound.instruction.owner)) return undefined;
  const captured=responses.capture(ownerOf(identity),inbound.msg_id,sourceEntryId,deps.getContext()?.sessionManager,(kind,data)=>pi.appendEntry(kind,data));
  if(captured.sourceSha256)try{
   publishFleetSourceEvent({kind:'message',owner:ownerOf(identity),sourceId:captured.reference.slice('fleet:message/'.length),createdAt:Date.now(),deadline:null,contentDigest:captured.sourceSha256});
  }catch{
   // Notification failure must not destroy a ready response or authorize instruction replay.
   try{pi.appendEntry('coms-response-notification',{reference:captured.reference,status:'unavailable'});}catch{/* Receipt/source remain independently readable. */}
  }
  const receipt = instructionReceipt(ownerOf(identity),inbound.msg_id,response,error);
  try { pi.appendEntry('coms-instruction-receipt',receipt); } catch { /* Wire evidence remains valid; later history may be unknown. */ }
  return receipt;
 }
	function handlePrompt(socket: net.Socket, envelope: PromptEnvelope): void {
  let native = false;
  try { native = validateInstructionTag(envelope,identity ? ownerOf(identity) : {project:'',peer:'',sessionId:'',startedAt:''}); }
  catch { nack(socket,envelope.msg_id,'instruction owner/version/payload mismatch'); return; }
  if (native && (!instructionCapability() || inboundQueue.has(envelope.msg_id))) { nack(socket,envelope.msg_id,'instruction unsupported or duplicate'); return; }
		const refusal = deps.acceptInbound?.();
		if (refusal) { nack(socket, envelope.msg_id, refusal); return; }
		if (typeof envelope.hops !== "number" || envelope.hops >= MAX_HOPS) {
			nack(socket, envelope.msg_id, "hops exceeded");
			return;
		}
		if (envelope.delivery_version !== undefined || journal().known(envelope.msg_id)) {
			if (native || !identity || !currentDeliveryBinding(envelope)) { nack(socket,envelope.msg_id,'incompatible delivery'); return; }
			const admission = journal().admission(identity,envelope);
			if (admission==='refused') { nack(socket,envelope.msg_id,'delivery contract mismatch'); return; }
			if (admission==='duplicate' || inboundQueue.has(envelope.msg_id)) { ack(socket,envelope.msg_id); return; }
		}
		const inbound: InboundContext = {
			...(envelope.delivery_version ? {delivery:envelope} : {}),
			msg_id: envelope.msg_id,
			hops: envelope.hops,
			sender_endpoint: envelope.sender_endpoint,
			sender_session: envelope.sender_session,
			sender_name: envelope.sender_name,
			sender_cwd: envelope.sender_cwd,
			review_protocol: envelope.review_protocol,
			prompt: envelope.prompt,
			response_schema: envelope.response_schema ?? null,
			fulfilled: false,
   ...(native ? {instruction: structuredClone(envelope.instruction!)} : {}),
		};
  const admission = currentInbound || turnState !== 'idle' || dispatchPaused || (native || !!deps.submitDurableInstruction) && deps.durableInstructionBusy?.() ? 'queued' : 'submitted';
  if(identity)try{publishFleetSourceEvent({kind:'message',owner:ownerOf(identity),sourceId:envelope.msg_id,createdAt:Date.parse(envelope.timestamp),deadline:null,contentDigest:fleetSourceDigest({prompt:envelope.prompt,sender:envelope.sender_session})});}catch{nack(socket,envelope.msg_id,'notification durable ingress unavailable');return;}
		inboundQueue.set(envelope.msg_id, inbound);
  if(native&&identity)responses.begin(ownerOf(identity),envelope.msg_id);
  if (native) { socket.write(JSON.stringify({type:'ack',msg_id:envelope.msg_id,instruction:{...instructionCapability(),admission}})+'\n');socket.end(); }
  else ack(socket, envelope.msg_id);
		audit({ event: "inbound_prompt", msg_id: envelope.msg_id, sender: envelope.sender_session, hops: envelope.hops });
		dispatchNextInbound();
	}

	function piBinding(ctx:ExtensionContext | null, project:string, readOnly:boolean) {
		const session = ctx?.sessionManager?.getSessionId?.();
		if (!ctx || !session) return undefined;
		const model = JSON.stringify([ctx.model?.provider,ctx.model?.id]);
		return deliveryBinding('pi',ctx.cwd,JSON.stringify([project,session]),model,readOnly);
	}

	function currentDeliveryBinding(message:PromptEnvelope) {
		return !message.delivery_binding || (!!identity && message.delivery_binding === piBinding(deps.getContext(),identity.project,!!identity.read_only));
	}

	function dispatchNextInbound(): void {
		if (dispatchPaused) return;
		const inbound = nextInboundForDispatch(inboundQueue.values(), turnState, currentInbound !== null);
		// A Durable Hub answers every inbound message as a request of its own, one at a time.
		const durableHub = !!deps.submitDurableInstruction;
		if (!inbound || (inbound.instruction || durableHub) && deps.durableInstructionBusy?.()) return;
		if (inbound.delivery && !inbound.finalReviewRequested && (!identity || !currentDeliveryBinding(inbound.delivery) || journal().claim(identity,inbound.delivery)!=='claimed')) {
			inboundQueue.delete(inbound.msg_id);
			queueMicrotask(dispatchNextInbound);
			return;
		}
		currentInbound = inbound;
		const content = `[from ${inbound.sender_name} @ ${inbound.sender_cwd}]\n\n${inbound.prompt}`;
		if (durableHub) {
			void finishDurableInbound(inbound, content);
			return;
		}
		try {
			pi.sendMessage({
				customType: "coms-inbound",
				content: inbound.finalReviewRequested
					? `Return the completed review as a standalone final frame for the same request.${reviewInstructions(inbound.msg_id)}`
					: content,
				display: true,
				details: { msg_id: inbound.msg_id, sender_session: inbound.sender_session, response_schema: inbound.response_schema ?? null },
			}, { deliverAs: "followUp", triggerTurn: true });
		} catch (error: any) {
			const reason = error?.message ?? String(error);
			inbound.fulfilled = true;
			inboundQueue.delete(inbound.msg_id);
			currentInbound = null;
			audit({ event: "inbound_delivery_failed", msg_id: inbound.msg_id, reason });
			if (identity) {
    if (inbound.delivery) journal().finish(identity,inbound.msg_id,{response:null,error:'peer agent could not start the queued turn'});
    const receipt=terminalFor(inbound,null,'peer agent could not start the queued turn');
				void sendEnvelope(inbound.sender_endpoint, {
     ...(inbound.instruction ? {instruction:{version:1 as const,owner:ownerOf(identity),receipt:receipt??null}} : {}),
					type: "response", msg_id: inbound.msg_id, sender_session: identity.session_id,
					sender_endpoint: identity.endpoint, hops: 0, timestamp: nowIso(), response: null,
					error: "peer agent could not start the queued turn",
				} as ResponseEnvelope).catch((sendError: any) => {
					audit({ event: "inbound_delivery_error_response_failed", msg_id: inbound.msg_id, reason: sendError?.message ?? String(sendError) });
				});
			}
			dispatchNextInbound();
		}
	}

	function settleJournalReply(id: string, pending: PendingReply) {
		if (!pending.deliveryOwner) return false;
		if (pending.result) return true;
		const receipt = journal().observe(pending.deliveryOwner, id);
		if (receipt?.status !== 'complete') return false;
		pending.result = {response: receipt.response, error: receipt.error};
		pending.resolve(pending.result);
		return true;
	}

	function handleResponse(socket: net.Socket, envelope: ResponseEnvelope): void {
		const pending = pendingReplies.get(envelope.msg_id);
		if (pending) {
			if (envelope.sender_session !== pending.target_session || envelope.sender_endpoint !== pending.target_endpoint) {
				audit({
					event: "mismatched_response",
					msg_id: envelope.msg_id,
					expected_session: pending.target_session,
					actual_session: envelope.sender_session,
				});
				nack(socket, envelope.msg_id, "response sender mismatch");
				return;
			}
			if (pending.delivery_version) {
				if (settleJournalReply(envelope.msg_id, pending)) ack(socket, envelope.msg_id);
				else nack(socket, envelope.msg_id, 'no terminal delivery record');
				return;
			}
			if (pending.review_protocol === "v1") {
				if (pending.result) { ack(socket, envelope.msg_id); return; }
				if (!envelope.error) {
					const frame = parseReview(envelope.response, envelope.msg_id);
					if (!frame.report) {
						audit({ event: "review_frame_ignored", msg_id: envelope.msg_id, reason: frame.reason });
						ack(socket, envelope.msg_id);
						return;
					}
					envelope.response = frame.report;
				}
			}
			if (pending.timer) { try { clearTimeout(pending.timer); } catch { /* ignore */ } pending.timer = null; }
			pending.result = { response: envelope.response, error: envelope.error ?? null };
			try { pending.resolve(pending.result); } catch { /* ignore */ }
		} else {
			audit({ event: "orphan_response", msg_id: envelope.msg_id });
		}
		ack(socket, envelope.msg_id);
	}

	function handlePing(socket: net.Socket, envelope: PingEnvelope): void {
		const ctx = deps.getContext();
		const percent = contextPercent(ctx);
		const card: AgentCard = {
			name: identity?.name ?? "unknown",
			purpose: identity?.purpose ?? "",
			model: ctx?.model?.id ?? identity?.model ?? "unknown",
			color: identity?.color ?? "#36F9F6",
			context_used_pct: percent,
   context_measurement: percent == null ? "unknown" : "measured",
			queue_depth: waitingInboundCount(),
			pane_id: herdrPaneId() ?? null,
			status: peerStatus(),
		};
		try { socket.write(`${JSON.stringify({ type: "pong", msg_id: envelope.msg_id, agent_card: card, ...(instructionCapability() ? {instruction:instructionCapability()} : {}) })}\n`); } catch { /* ignore */ }
		try { socket.end(); } catch { /* ignore */ }
	}

	function connectionHandler(socket: net.Socket): void {
		let buffer = Buffer.alloc(0);
		let handled = false;
		const onData = (chunk: Buffer) => {
			if (handled) return;
			buffer = Buffer.concat([buffer, chunk]);
			if (buffer.length > LINE_CAP_BYTES) {
				handled = true;
				socket.removeListener("data", onData);
				nack(socket, "", "malformed envelope");
				return;
			}
			const newline = buffer.indexOf(10);
			if (newline < 0) return;
			handled = true;
			socket.removeListener("data", onData);
			let parsed: any;
			try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, newline))); } catch { nack(socket, "", "malformed envelope"); return; }
			if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string" || typeof parsed.msg_id !== "string" || typeof parsed.sender_session !== "string" || typeof parsed.sender_endpoint !== "string") {
				nack(socket, typeof parsed?.msg_id === "string" ? parsed.msg_id : "", "malformed envelope");
				return;
			}
			try {
				if (deps.handleCustomStream?.(socket, parsed, buffer.subarray(newline + 1))) return;
				if (parsed.type === "prompt") handlePrompt(socket, parsed);
				else if (parsed.type === "response") handleResponse(socket, parsed);
				else if (parsed.type === "ping") handlePing(socket, parsed);
    else if (deps.instructionReceipts && responses.handle(socket,parsed,()=>identity?ownerOf(identity):null,deps.getContext()?.sessionManager)) socket.end();
				else if (!deps.handleCustomEnvelope?.(socket, parsed)) nack(socket, parsed.msg_id, "unknown type");
			} catch {
				nack(socket, parsed.msg_id, "internal error");
			}
		};
		socket.on("data", onData);
		socket.once("error", () => { try { socket.destroy(); } catch { /* ignore */ } });
	}

	function writeLiveRegistry(): void {
		if (!identity) return;
		const ctx = deps.getContext();
		try {
			if (ctx) identity.delivery_binding = piBinding(ctx,identity.project,!!identity.read_only);
			writeRegistryAtomic(buildLiveRegistryEntry(identity, {
				now: nowIso(), pid: process.pid, model: ctx?.model?.id,
				contextUsedPct: contextPercent(ctx), queueDepth: waitingInboundCount(),
			}), identity.project);
		} catch { /* best effort */ }
	}

	async function refresh(): Promise<void> {
		if (!identity) return;
		const peers = peersInScope();
		const results = await Promise.allSettled(peers.map(async entry => {
			const pong = await sendEnvelope(entry.endpoint, {
				type: "ping", msg_id: ulid(), sender_session: identity!.session_id,
				sender_endpoint: identity!.endpoint, hops: 0, timestamp: nowIso(),
			} as PingEnvelope);
			return { entry, pong: pong as Pong };
		}));
		const seen = new Set<string>();
		let didChange = false;
		for (const result of results) {
			if (result.status !== "fulfilled" || !result.value.pong?.agent_card) continue;
			seen.add(result.value.entry.session_id);
			const next = { ...result.value.pong.agent_card, staleCount: 0 };
			const previous = peerCards.get(result.value.entry.session_id);
			if (!previous || JSON.stringify({ ...previous, staleCount: 0 }) !== JSON.stringify(next)) {
				peerCards.set(result.value.entry.session_id, next);
				didChange = true;
			}
		}
		for (const [sessionId, card] of peerCards) {
			if (sessionId === identity.session_id || seen.has(sessionId)) continue;
			card.staleCount = (card.staleCount ?? 0) + 1;
			if (card.staleCount > 6) peerCards.delete(sessionId);
			didChange = true;
		}
		if (didChange) changed();
	}

	async function ping(endpoint: string): Promise<AgentCard | null> {
		if (!identity) return null;
		try {
			const response = await sendEnvelope(endpoint, {
				type: "ping", msg_id: ulid(), sender_session: identity.session_id,
				sender_endpoint: identity.endpoint, hops: 0, timestamp: nowIso(),
			} as PingEnvelope);
			return response?.type === "pong" && response.agent_card ? response.agent_card : null;
		} catch { return null; }
	}

	async function connect(options: ConnectComsOptions): Promise<ComsIdentity> {
		if (identity) { bindDeliveryOwner(options.ctx); return identity; }
		shuttingDown = false;
		const flags = readCliFlags(pi);
		const frontmatter = readFrontmatterFromArgv(process.argv);
  const roots=sessionRootsFromEnv();
  const scopedProject=roots?.mode==='targeted'?projectForSession(flags.project||'default',roots):undefined;
  const project=scopedProject?.project??flags.project??'default';
		const sessionId = ulid();
		const sessionName = typeof pi.getSessionName === "function" ? pi.getSessionName() || undefined : undefined;
		const desiredName = flags.name || sessionName || frontmatter.name || `${options.defaultNamePrefix}-${sessionId.slice(-6)}`;
		const name = resolveUniqueName(project, desiredName);
		if (name !== desiredName) audit({ event: "name_collision", desired: desiredName, assigned: name, project });
		let color = fallbackColor(sessionId);
		if (frontmatter.color && isValidHex(frontmatter.color)) color = frontmatter.color;
		if (flags.color && isValidHex(flags.color)) color = flags.color;
		const endpoint = makeEndpoint(sessionId);
		const cwd = options.ctx.cwd || process.cwd();
  if(roots?.mode==='targeted'&&fs.realpathSync(cwd)!==roots.executionRoot)throw Error('coms_target_cwd_mismatch');
		const model = options.ctx.model?.id ?? "unknown";
		const purpose = flags.purpose || frontmatter.description || options.defaultPurpose;
		// `--coms-read-only` only asks for the declaration; the session's own tool
		// state must prove it. A failed proof still registers — as an ordinary
		// peer without `read_only` — so the Hub falls back instead of trusting it.
		let readOnly = false;
		readOnlyRefusal = null;
		if (flags.readOnly) {
			const evidence = assessReadOnlyToolSet(pi, deps.launchArgv ?? process.argv);
			if (evidence.ok) readOnly = true;
			else readOnlyRefusal = evidence.reason;
		}
		try {
			fs.mkdirSync(projectAgentsDir(project), { recursive: true });
			if (process.platform !== "win32") {
				fs.mkdirSync(path.join(COMS_DIR, "sockets"), { recursive: true });
				try { fs.chmodSync(COMS_DIR, 0o700); } catch { /* best effort */ }
			}
		} catch (error) {
			throw new ComsConnectError("dirs", error);
		}
		try { server = await bindEndpoint(endpoint, connectionHandler); }
		catch (error) { throw new ComsConnectError("bind", error); }
		const startedAt = nowIso();
		let contextUsedPct: number | null = null;
		try { contextUsedPct = contextPercent(options.ctx); }
		catch { /* unavailable measurement must not prevent registration */ }
		// Publish a complete entry atomically on the FIRST write. Native readers
		// require heartbeat_at; waiting for keepalive otherwise exposes ENTRY_INVALID.
		const binding = {delivery_binding: piBinding(options.ctx,project,readOnly)};
		const entry: RegistryEntry = buildLiveRegistryEntry({
			...binding,
			...(scopedProject ? { targetId: roots!.targetId } : {}),
			delivery_version: 1, session_id: sessionId, name, purpose, model, color,
			endpoint, cwd, started_at: startedAt, explicit: flags.explicit === true,
			...(readOnly ? { read_only: true } : {}),
		}, { now: nowIso(), pid: process.pid, contextUsedPct, queueDepth: waitingInboundCount() });
		let registryFile: string;
		try { registryFile = writeRegistryAtomic(entry, project); }
		catch (error) {
			try { server.close(); } catch { /* ignore */ }
			server = null;
			throw new ComsConnectError("registry", error);
		}
		identity = {
			...binding, delivery_version: 1, session_id: sessionId, name, purpose, color, project, explicit: flags.explicit === true,
   ...(scopedProject?{baseProject:scopedProject.baseProject,targetId:roots!.targetId}:{}),
			cwd, model, endpoint, registryFile, started_at: startedAt,
			...(readOnly ? { read_only: true } : {}),
		};
		scope.includeExplicit = false;
		scope.displayProject = project;
		bindDeliveryOwner(options.ctx);
		recoverPeerReplies(options.ctx);
		audit({ event: "boot", session_id: sessionId, name, project, ...(flags.readOnly ? { read_only: readOnly } : {}) });
		if (readOnlyRefusal) audit({ event: "read_only_refused", session_id: sessionId, reason: readOnlyRefusal });

		const useHerdr = await herdrPresenceAvailable();
		if (useHerdr) {
			const paneId = herdrPaneId()!;
			herdrPresence = new HerdrPresence({
				paneId,
				source: `coms:${sessionId}`,
				onError: (error, dialect) => audit({ event: "presence_dialect_rejected", dialect, reason: error?.message ?? String(error) }),
			});
			void herdrPresence.report("idle", { name, project, contextUsedPct, queueDepth: 0 });
			herdrWatch = new HerdrAgentWatch({ ownPaneId: paneId, onChange: herdrSyncPeerCards });
			void herdrWatch.start();
			audit({ event: "presence_backend", backend: "herdr", pane: paneId });
		} else {
			pingTimer = setInterval(() => { void refresh(); }, PING_INTERVAL_MS);
			try { (pingTimer as any).unref?.(); } catch { /* ignore */ }
		}
		keepaliveTimer = setInterval(() => {
			if (!identity) return;
			// A committed reply may outlive either side of the response socket.
			for (const [id, pending] of pendingReplies) {
				if (pending.deliveryOwner && !pending.result) {
					try { settleJournalReply(id, pending); } catch { /* retry observation on the next heartbeat */ }
				}
			}
			const missing = !fs.existsSync(identity.registryFile);
			writeLiveRegistry();
			if (missing) {
				audit({ event: "self_heal", session_id: identity.session_id, reason: "registry file missing" });
				if (!fs.existsSync(identity.registryFile)) writeLiveRegistry();
			}
			if (herdrPresence) {
				void herdrPresence.report(turnState, {
					name: identity.name, project: identity.project,
					contextUsedPct: contextPercent(deps.getContext()), queueDepth: waitingInboundCount(),
				});
			}
			if (herdrWatch) herdrSyncPeerCards(herdrWatch.current());
		}, KEEPALIVE_INTERVAL_MS);
		try { (keepaliveTimer as any).unref?.(); } catch { /* ignore */ }
		if (!useHerdr) void refresh();
		return identity;
	}

	async function list(params: ComsListParams = {}): Promise<ComsListResult> {
		if (!identity) return { agents: [], project: "default", scoped: true, widenRequested: false };
		const scopeProject = scope.displayProject ?? identity.project;
		let widened = false;
		let projects: string[];
		if (scopeProject === "*") projects = params.project && params.project !== "*" ? [params.project] : listProjects();
		else {
			projects = [scopeProject];
			if (params.project && params.project !== scopeProject) widened = true;
		}
		const includeExplicit = scope.includeExplicit && params.include_explicit !== false;
		if (params.include_explicit === true && !scope.includeExplicit) widened = true;
		const collected: Array<{ entry: RegistryEntry; project: string }> = [];
		for (const project of projects) {
			for (const entry of pruneDeadEntries(project)) {
				if (entry.explicit && !includeExplicit) continue;
				if (entry.session_id !== identity.session_id) collected.push({ entry, project });
			}
		}
		const pongs = await Promise.allSettled(collected.map(item => ping(item.entry.endpoint)));
		const agents = collected.map((item, index) => {
			const result = pongs[index];
			const pong = result.status === "fulfilled" ? result.value : null;
			return {
				name: item.entry.name, session_id: item.entry.session_id, purpose: item.entry.purpose,
				delivery: item.entry.delivery_version===1 && item.project===identity!.project ? "journal-v1" as const : "legacy" as const, model: item.entry.model, cwd: item.entry.cwd, project: item.project, alive: pong !== null,
				context_used_pct: pong?.context_used_pct ?? null, pane_id: pong?.pane_id ?? null,
				status: pong?.status ?? "booting", queue_depth: pong?.queue_depth ?? null, color: item.entry.color,
			};
		});
		return { agents, deliveries: journal().recent(journalOwner), project: scopeProject, scoped: true, widenRequested: widened };
	}

	async function send(params: ComsSendParams, auditExtra: Record<string, unknown> = {}): Promise<ComsSendResult> {
		if (!identity) throw new Error("coms not initialised");
		const target = resolveTarget(params.target);
		if (!target) {
			const project = scope.displayProject ?? identity.project;
			throw new Error(`coms: no connected peer "${params.target}" in your pool (project ${project}). Only peers shown in the coms pool are reachable. If you expected this peer, ask the human to widen scope with /af-coms --project <name> or /af-coms --all, then retry.`);
		}
		const hops = currentInbound ? currentInbound.hops + 1 : 0;
		if (hops >= MAX_HOPS) throw new Error(`coms: hop limit reached (${hops} >= ${MAX_HOPS})`);
		if (params.expected_session && target.session_id!==params.expected_session) throw Error('coms peer epoch changed before send');
		const durable = target.delivery_version===1 && (scope.displayProject===identity.project || (scope.displayProject==="*" && pruneDeadEntries(identity.project).some(entry => entry.session_id===target.session_id && entry.endpoint===target.endpoint)));
		if (params.require_delivery_v1 && !durable) throw Error('coms peer supports legacy delivery only');
		const msgId = ulid();
		const owner = journalOwner;
		let resolve!: PendingReply["resolve"];
		let reject!: PendingReply["reject"];
		const promise = new Promise<{ response?: any; error?: string | null }>((res, rej) => { resolve = res; reject = rej; });
		pendingReplies.set(msgId, {
			...(durable ? {delivery_version:1 as const, deliveryOwner:owner} : {}),
			review_protocol: params.review_protocol,
			resolve,
			reject,
			timer: null,
			promise,
			target_name: target.name,
			target_session: target.session_id,
			target_endpoint: target.endpoint,
			created_at: nowIso(),
		});
		let prepared = false;
		try {
			const envelope: PromptEnvelope = {
				...(durable ? {delivery_version:1 as const, ...(target.delivery_binding ? {delivery_binding: target.delivery_binding} : {})} : {}),
				type: "prompt", msg_id: msgId, sender_session: identity.session_id, sender_endpoint: identity.endpoint,
				sender_name: identity.name, sender_cwd: identity.cwd, hops, timestamp: nowIso(), review_protocol: params.review_protocol,
				prompt: params.prompt + (params.review_protocol === "v1" ? reviewInstructions(msgId) : ""),
				conversation_id: params.conversation_id ?? null, response_schema: params.response_schema ?? null,
				reply_timeout_ms: params.reply_timeout_ms ?? null,
			};
			if (durable) {
				journal().prepare(owner, target, envelope, params.directRequest && { ...params.directRequest, name: target.name });
				prepared = true;
				if (params.directRequest) deps.onDirectPrepared?.();
				audit({event:'outbound_prepared',msg_id:msgId,target:target.name,target_session:target.session_id});
			}
			await sendEnvelope(target.endpoint,envelope, durable || params.await_reply_on_lost_ack ? () => audit({ event: "outbound_ack_unknown", msg_id: msgId }) : undefined);
		} catch (error) {
			// A prepared message stays on this route even when the socket outcome is unknown.
			let refused = false;
			// No listener at the endpoint means nothing was submitted. Withdrawing the
			// prepared record first keeps a late claim impossible before any fallback.
			const neverConnected = ["ECONNREFUSED", "ENOENT"].includes((error as NodeJS.ErrnoException)?.code ?? "");
			if (prepared && (error instanceof PeerRefusal || neverConnected)) {
				try { refused = journal().cancel(owner, msgId); } catch { /* retain ambiguous delivery */ }
			}
			if (!prepared || refused) {
				pendingReplies.delete(msgId);
				throw error;
			}
		}
		audit({ event: "outbound_prompt", msg_id: msgId, target: target.name, hops, ...auditExtra });
		const cancelDelivery = durable ? () => {
			const pending = pendingReplies.get(msgId);
			if (journal().cancel(owner, msgId, true) && pending) settleJournalReply(msgId, pending);
		} : undefined;
		return { delivery: durable ? 'journal-v1' : 'legacy', cancelDelivery, msg_id: msgId, target: target.name, target_session: target.session_id, hops, promise };
	}

	function observedDelivery(msgId:string) {
		return identity ? journal().observe(journalOwner,msgId) : undefined;
	}

	function get(msgId: string): { status: "pending" | "complete" | "error"; response?: any; error?: string | null } {
		const saved = observedDelivery(msgId);
		if (saved) return saved;
		const entry = pendingReplies.get(msgId);
		if (!entry || entry.delivery_version) return { status: "error", error: "unknown msg_id" };
		if (!entry.result) return { status: "pending" };
		return { status: "complete", response: entry.result.response, error: entry.result.error ?? null };
	}

	async function awaitReply(msgId: string, timeoutMs = TIMEOUT_MS): Promise<{ status: "pending" | "complete" | "error"; response?: any; error?: string | null }> {
		const saved = observedDelivery(msgId);
		if (saved) {
			const deadline=Date.now()+timeoutMs;
			let result=saved;
			while (result.status==='pending' && Date.now()<deadline && !shuttingDown) {
				await new Promise(resolve=>setTimeout(resolve,Math.min(200,Math.max(0,deadline-Date.now()))));
				result=observedDelivery(msgId) ?? result;
			}
			return result.status === "pending" ? {status:"pending"} : result.error ? {status:"error",error:result.error} : {status:"complete",response:result.response};
		}
		const entry = pendingReplies.get(msgId);
		if (!entry || entry.delivery_version) return { status: "error", error: "unknown msg_id" };
		const timeout = new Promise<{ error: "timeout" }>(resolve => {
			const timer = setTimeout(() => resolve({ error: "timeout" }), timeoutMs);
			try { (timer as any).unref?.(); } catch { /* ignore */ }
		});
		const result = await Promise.race([entry.promise, timeout]);
		if (result.error === "timeout") return { status: "pending" };
		if (result.error) return { status: "error", error: result.error };
		return { status: "complete", response: "response" in result ? result.response : undefined };
	}

	// Only the dispatched, owner-checked instruction on the current branch
	// supplies a guard context. Queue ACKs and persisted messages alone cannot.
	function activeInstructionId(): string | undefined {
		const inbound = currentInbound;
		if (shuttingDown || !identity || !inbound?.instruction || inbound.fulfilled ||
			inbound.sender_session !== "local-codex-instruction" || !sameOwner(inbound.instruction.owner, ownerOf(identity))) return;
		const manager = deps.getContext()?.sessionManager;
		if (!manager) return;
		for (let id = manager.getLeafId(); id;) {
			const entry = manager.getEntry(id);
			if (!entry) return;
			if (entry.type === "message" && entry.message.role === "user") return;
			if (entry.type === "custom_message") {
				const details = entry.details as {msg_id?: string; sender_session?: string} | undefined;
				return entry.customType === "coms-inbound" && details?.msg_id === inbound.msg_id &&
					details.sender_session === inbound.sender_session ? inbound.msg_id : undefined;
			}
			id = entry.parentId;
		}
	}

	function responseForInbound(ctx: ExtensionContext, inbound: InboundContext): { response: any; error: string | null; sourceEntryId?: string } {
		const branch = ctx.sessionManager.getBranch();
		let markerIndex = -1;
		for (let index = branch.length - 1; index >= 0; index -= 1) {
			const entry = branch[index] as any;
			if (entry?.type === "custom_message" && entry?.customType === "coms-inbound" && entry?.details?.msg_id === inbound.msg_id) {
				markerIndex = index;
				break;
			}
		}
		if (markerIndex < 0) return { response: null, error: "peer agent ended without a successful final answer" };

		let message: any = null;
  let sourceEntryId: string | undefined;
		for (let index = branch.length - 1; index > markerIndex; index -= 1) {
			const candidate = branch[index] as any;
			if (candidate?.type === "message" && candidate?.message?.role === "assistant") {
				message = candidate.message;
    sourceEntryId = candidate.id;
				break;
			}
		}
		if (!message || message.stopReason !== "stop") {
			return { response: null, error: "peer agent ended without a successful final answer", sourceEntryId };
		}
		const text = typeof message.content === "string"
			? message.content
			: Array.isArray(message.content)
				? message.content.filter((block: any) => block?.type === "text").map((block: any) => block.text).join("\n")
				: "";
		if (!text.trim()) return { response: null, error: "peer agent produced an empty final answer", sourceEntryId };
		if (inbound.response_schema && typeof inbound.response_schema === "object") {
			try { return { response: JSON.parse(text), error: null }; }
			catch { return { response: null, error: "response not valid JSON" }; }
		}
		return { response: text, error: null, sourceEntryId };
	}

	// Only a persisted coms marker followed by its own final answer proves
	// completion. A user message or another custom turn ends that association.
	function recoverPeerReplies(ctx: ExtensionContext) {
		if (!identity?.delivery_binding) return;
		let pending: PromptEnvelope | undefined;
		const records = journal();
		for (const entry of ctx.sessionManager?.getBranch?.() ?? []) {
			if (entry.type === 'custom_message') {
				pending = undefined;
				if (entry.customType !== 'coms-inbound') continue;
				const details = entry.details as {msg_id?:string;sender_session?:string} | undefined;
				if (!details?.msg_id) continue;
				const wire = records.claimedMessage(identity,details.msg_id) as PromptEnvelope | undefined;
				if (wire && wire.sender_session === details.sender_session) pending = wire;
			} else if (pending && entry.type === 'message') {
				const m = entry.message;
				if (m.role === 'toolResult') continue;
				if (m.role === 'assistant' && m.stopReason === 'toolUse') continue;
				if (m.role === 'assistant' && m.stopReason === 'stop') {
					const text = typeof m.content === 'string' ? m.content : m.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
					const answer = pending.review_protocol === 'v1' ? parseReview(text,pending.msg_id).report : text;
					if (answer?.trim()) {
						try {
							const response = pending.response_schema && !pending.review_protocol ? JSON.parse(answer) : answer;
							records.finishRecovered(identity,pending,{response,error:null});
						} catch { /* An incomplete structured reply cannot settle the turn. */ }
					}
				}
				pending = undefined;
			}
		}
	}

	async function respond(ctx: ExtensionContext, inbound = currentInbound): Promise<void> {
		if (!inbound || !identity || inbound.fulfilled) return;
		let { response, error, sourceEntryId } = responseForInbound(ctx, inbound);
		if (inbound.review_protocol === "v1" && !inbound.instruction && !error) {
			const frame = parseReview(response, inbound.msg_id);
			if (frame.report && inbound.delivery) response = frame.report;
			if (frame.reason) {
				if (!inbound.finalReviewRequested) {
					inbound.finalReviewRequested = true;
					currentInbound = null;
					return; // settleTurn dispatches the follow-up after any pressure hold.
				}
				response = null;
				error = `Review ended without a correlated final frame (${frame.reason}).`;
			}
		}
		await finishInbound(inbound, { response, error, sourceEntryId });
	}

	// The Durable Hub's own turn never settles in this process (Pi takes no turn there), so its
	// answer comes from the request's receipt and is shaped here as settleTurn would shape it.
	async function finishDurableInbound(inbound: InboundContext, content: string) {
		let answer: ReturnType<typeof responseForInbound>;
		try {
			const { text, sourceEntryId } = await deps.submitDurableInstruction!(inbound.msg_id, content);
			answer = { response: text, error: null, sourceEntryId };
			if (!inbound.instruction && inbound.review_protocol === "v1") {
				const frame = parseReview(text, inbound.msg_id);
				if (frame.reason) answer = { response: null, error: `Review ended without a correlated final frame (${frame.reason}).` };
				else if (inbound.delivery) answer.response = frame.report;
			} else if (!inbound.instruction && inbound.response_schema) {
				try { answer.response = JSON.parse(text); }
				catch { answer = { response: null, error: "peer answer is not valid JSON for the requested response_schema" }; }
			}
		} catch {
			answer = { response: null, error: "Durable Hub did not produce a final answer" };
		}
		if (shuttingDown || !identity || currentInbound !== inbound ||
			inbound.instruction && !sameOwner(ownerOf(identity), inbound.instruction.owner)) return;
		await finishInbound(inbound, answer);
		dispatchNextInbound();
	}

	async function finishInbound(inbound: InboundContext, { response, error, sourceEntryId }: ReturnType<typeof responseForInbound>) {
		if (!identity) return;
		if (inbound.delivery) {
			journal().finish(identity, inbound.msg_id, {response, error});
		}
  const receipt=terminalFor(inbound,response,error,sourceEntryId);
		try {
			await sendEnvelope(inbound.sender_endpoint, {
				type: "response", msg_id: inbound.msg_id, sender_session: identity.session_id,
				sender_endpoint: identity.endpoint, hops: 0, timestamp: nowIso(),
    response: inbound.instruction ? receipt?.text??null : response,
    error: inbound.instruction ? receipt?.state==='failed'?'instruction failed':null : error,
    ...(inbound.instruction ? {instruction:{version:1 as const,owner:ownerOf(identity),receipt:receipt??null}} : {}),
			} as ResponseEnvelope);
			audit({ event: "outbound_response", msg_id: inbound.msg_id, error });
		} catch (sendError: any) {
			audit({ event: "outbound_response_failed", msg_id: inbound.msg_id, reason: sendError?.message ?? String(sendError) });
		}
		inbound.fulfilled = true;
		inboundQueue.delete(inbound.msg_id);
		if (currentInbound === inbound) currentInbound = null;
	}

	function setTurnState(state: ComsTurnState): void {
		turnState = state;
		refreshPresence();
	}

	function refreshPresence(): void {
		if (herdrPresence && identity) {
			void herdrPresence.report(turnState, {
				name: identity.name, project: identity.project,
				contextUsedPct: contextPercent(deps.getContext()), queueDepth: waitingInboundCount(),
			});
		}
	}

	async function settleTurn(
		ctx: ExtensionContext,
		options: { dispatchQueued?: boolean } = {},
	): Promise<void> {
		const shouldDispatchQueued = options.dispatchQueued !== false;
		dispatchPaused = !shouldDispatchQueued;
		turnState = "idle";
		const settledInbound = currentInbound;
		if (settledInbound && !(settledInbound.instruction && deps.submitDurableInstruction)) await respond(ctx, settledInbound);
		if (shouldDispatchQueued) dispatchNextInbound();
	}

	function dispatchQueued(): void {
		dispatchPaused = false;
		dispatchNextInbound();
	}

	async function updateScope(args: string, ctx?: ExtensionContext): Promise<void> {
		const deliveryAction = args.trim().match(/^--(resume|cancel) (\S+)$/);
		if (identity && deliveryAction) {
			const [, action, id] = deliveryAction;
			const records = journal();
			const receipt = records.observe(journalOwner, id);
			let notice = "Unknown message in this session.";
			if (receipt) {
				if (action === 'cancel') {
					const cancelled = records.cancel(journalOwner, id, true);
					const pending = pendingReplies.get(id);
					if (cancelled && pending) settleJournalReply(id, pending);
					notice = cancelled ? 'Cancelled before external submission.' :
						receipt.status === 'complete' ? 'Message already settled.' : 'Already claimed. External outcome remains pending on the original route.';
				} else if (receipt.deliveryState === 'prepared') {
					const saved = records.prepared(journalOwner).find(row => row.message.msg_id === id);
					let peer = saved && peersInScope().find(p => p.session_id === saved.epoch[0] && p.endpoint === saved.epoch[1] && p.started_at === saved.epoch[2] && p.delivery_version === 1);
					notice = 'Original peer unavailable. Message retained.';
					if (!peer && saved?.message.delivery_binding?.startsWith('session:')) {
						const local = pruneDeadEntries(identity.project);
						const candidates = peersInScope().filter(p => local.some(e => e.session_id === p.session_id && e.endpoint === p.endpoint && e.started_at === p.started_at) && p.delivery_version === 1 && p.delivery_binding === saved.message.delivery_binding);
						if (candidates.length === 1 && records.rebindPrepared(journalOwner,saved.message,saved.epoch,candidates[0])) peer = candidates[0];
					}
					if (saved && peer) {
						await sendEnvelope(peer.endpoint, saved.message, () => {});
						notice = 'Requested delivery on the original route. Use coms_get to observe the outcome.';
					}
				} else notice = 'Message already claimed or settled. Use coms_get to observe the outcome.';
			}
			ctx?.ui.notify(notice,'info');
			return;
		}
		if (args.includes("--all")) {
			scope.includeExplicit = !scope.includeExplicit;
			try { ctx?.ui.notify(`coms: include_explicit = ${scope.includeExplicit}`, "info"); } catch { /* ignore */ }
		}
		const projectMatch = args.match(/--project\s+(\S+)/);
		if (projectMatch) {
			scope.displayProject = projectMatch[1];
			try { ctx?.ui.notify(`coms: displaying project ${scope.displayProject}`, "info"); } catch { /* ignore */ }
		}
		if (herdrWatch) await herdrWatch.start();
		else await refresh();
	}

	async function shutdown(): Promise<void> {
		if (shuttingDown) return;
		shuttingDown = true;
  responses.clear();
		if (pingTimer) { try { clearInterval(pingTimer); } catch { /* ignore */ } pingTimer = null; }
		if (keepaliveTimer) { try { clearInterval(keepaliveTimer); } catch { /* ignore */ } keepaliveTimer = null; }
		if (herdrWatch) { try { herdrWatch.stop(); } catch { /* ignore */ } herdrWatch = null; }
		if (herdrPresence) { try { void herdrPresence.release(); } catch { /* ignore */ } herdrPresence = null; }
		if (server) { try { server.close(); } catch { /* ignore */ } server = null; }
		if (identity) {
			if (process.platform !== "win32") { try { fs.unlinkSync(identity.endpoint); } catch { /* ignore */ } }
			removeRegistryEntry(identity.project, identity.name);
			audit({ event: "shutdown", session_id: identity.session_id });
		}
	}

	return {
		connect, bindDeliveryOwner, send, list, get, await: awaitReply, refresh, respond, settleTurn, dispatchQueued, dispatchReady: dispatchNextInbound, shutdown,
		activeInstructionId, setTurnState, refreshPresence, updateScope, writeLiveRegistry, ping, peersInScope, resolveTarget,
		peerCards, pendingReplies, inboundQueue, scope,
		get identity() { return identity; },
		/** The inbound message the current turn serves, for provenance only; null for a human or Hub turn. */
		get servingInbound(): Readonly<Pick<InboundContext, "msg_id" | "sender_name" | "sender_session">> & { instruction: boolean } | null {
			return currentInbound ? { msg_id: currentInbound.msg_id, sender_name: currentInbound.sender_name, sender_session: currentInbound.sender_session, instruction: !!currentInbound.instruction } : null;
		},
		// Only the attached owner can read these local receipts. No peer lookup or network call.
		peerInbox(session: string, cwd: string) {
			if (!identity || !server || shuttingDown || journalOwner !== JSON.stringify([fs.realpathSync(cwd), session])) return;
			const records = journal(), owner = journalOwner;
			return {
				list: (unseenOnly = false) => records.peerResults(owner, unseenOnly),
				read: (id: string) => records.observe(owner, id),
				publish: (id: string, display: () => void) => records.publishOnce(owner, id, display),
			};
		},
		get ready() { return identity !== null && server !== null; },
		/** Reason a requested `--coms-read-only` declaration was withheld, else null. */
		get readOnlyRefusal() { return readOnlyRefusal; },
	};
}

export type ComsPeer = ReturnType<typeof createComsPeer>;
