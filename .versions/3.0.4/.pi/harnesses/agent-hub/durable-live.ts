import type { OperatorContext } from "./durable-context.ts";
// Display-only progress of one Durable operator turn. The host derives it from
// Pi Durable's committed `pi.live` view and replaces `<key>.live.json`; the UI
// renders it until the receipt arrives. Nothing here is authority, history, or
// replay state: the receipt and the Durable transcript remain the only record.
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export type LiveStatus = 'running' | 'waiting' | 'done' | 'error';
export type LiveActivity = { callId: string; tool: string; label?: string; backgroundRun?: string; blocking?: boolean; status: LiveStatus; startedAt: number; endedAt?: number };
export type LivePhase = 'model' | 'thinking' | 'tools' | 'retry' | 'compacting';
export type LiveSnapshot = { operatorContext?: OperatorContext; v: 1; startedAt: number; updatedAt: number; turns: number; phase: LivePhase; text?: string; retry?: string; activity: LiveActivity[] };
/** What a receipt keeps of the turn's tool calls. */
export type ActivitySummary = { tool: string; label?: string; backgroundRun?: string; blocking?: boolean; status: 'done' | 'error' | 'unfinished'; ms?: number };

type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
type Message = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
type View = { entries?: readonly { id?: unknown; model?: readonly unknown[] }[]; docs?: Readonly<Record<string, unknown>> };
type Slot = { callId?: string; name?: string; status?: string };

const TEXT_TAIL = 1200, LABEL = 80, KEEP = 12;
const blocks = (message: unknown): Block[] => Array.isArray((message as Message | undefined)?.content) ? (message as { content: Block[] }).content : [];
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text;
const oneLine = (value: unknown) => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : undefined;

/** A short, non-authoritative description of what a call is for. */
export function activityLabel(tool: string, args: Record<string, unknown> | undefined): string | undefined {
	if (!args) return;
	const task = oneLine(args.task);
	const label = tool === 'dispatch_agent' ? [oneLine(args.agent), task].filter(Boolean).join(': ')
		: tool === 'spawn_research' ? task
		: tool === 'read' ? oneLine(args.path)
		: tool === 'coms_send' ? oneLine(args.target)
		: tool === 'coms_get' ? oneLine(args.msg_id)
		: tool === 'set_risk_scope' ? oneLine(args.risk)
		: undefined;
	return label ? clip(label, LABEL) : undefined;
}

// Keep the newest items of each priority, then put them back in transcript order.
function fit<T>(items: T[], limit: number, priority: (item: T) => number): T[] {
	if (items.length <= limit) return items;
	const keep = new Set([...items].reverse().sort((a, b) => priority(b) - priority(a)).slice(0, limit));
	return items.filter(item => keep.has(item));
}
function callPriority(call: LiveActivity) {
	if (call.status === 'waiting' || call.status === 'running') return call.tool === 'ask_user' ? 5 : 3;
	return call.status === 'error' ? 1 : 0;
}

export class LiveTracker {
	readonly startedAt: number;
	#calls = new Map<string, LiveActivity>();
	#labels = new Map<string, string>();
	/** Newest entry before this turn. Earlier requests' calls are not this turn's activity. */
	#after?: number;
	constructor(now = Date.now()) { this.startedAt = now; }

	advance(view: View, now = Date.now()): LiveSnapshot {
		const live = (view.docs?.['pi.live'] ?? {}) as { run?: { turns?: number }; generation?: { message?: unknown; retry?: { error?: string } }; tools?: Slot[]; compactions?: unknown[] };
		const results = new Map<string, Message>();
		const ids = (view.entries ?? []).map(entry => typeof entry.id === 'number' ? entry.id : -Infinity);
		this.#after ??= Math.max(-Infinity, ...ids);
		for (const [i, entry] of (view.entries ?? []).entries()) if (ids[i] > this.#after) for (const message of (entry.model ?? []) as Message[]) {
			if (message?.role === 'toolResult' && typeof message.toolCallId === 'string') results.set(message.toolCallId, message);
			if (message?.role !== 'assistant') continue;
			this.#learn(message);
			// A call that settled between two commits never had a visible slot.
			for (const block of blocks(message)) if (block.type === 'toolCall' && typeof block.id === 'string' && typeof block.name === 'string') this.#call(block.id, block.name, now);
		}
		const partial = live.generation?.message;
		this.#learn(partial);
		for (const slot of live.tools ?? []) {
			if (typeof slot?.callId !== 'string' || typeof slot.name !== 'string') continue;
			const call = this.#call(slot.callId, slot.name, now);
			if (call.endedAt === undefined) call.status = slot.status === 'sleeping' || slot.status === 'waiting' ? 'waiting' : 'running';
		}
		for (const call of this.#calls.values()) {
			call.label = this.#labels.get(call.callId) ?? call.label; // Streamed arguments grow until committed.
			const result = results.get(call.callId);
			if (result && call.endedAt === undefined) {
				call.status = result.isError ? 'error' : 'done';
				call.endedAt = now;
				// Display hint only. The ledger, never a tool's prose, determines a worker's outcome.
				if (!result.isError && call.tool === 'dispatch_agent') {
					if (process.env.AGENT_FLEET_DISPATCH_BLOCKING === '1') call.blocking = true;
					const text = blocks(result)[0]?.text;
					if (typeof text === 'string') call.backgroundRun = /^Started \S+ in the background \(run ([0-9a-f]{8})\)\. Nothing is finished yet/.exec(text)?.[1];
				}
			}
		}
		const content = blocks(partial);
		const text = content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('');
		const last = content.at(-1)?.type;
		const busy = [...this.#calls.values()].some(call => call.endedAt === undefined);
		const phase: LivePhase = live.compactions?.length ? 'compacting' : live.generation?.retry ? 'retry' : busy ? 'tools' : last === 'thinking' ? 'thinking' : 'model';
		return {
			v: 1, startedAt: this.startedAt, updatedAt: now, turns: Number.isSafeInteger(live.run?.turns) ? live.run!.turns! : 0, phase,
			...(text ? { text: text.length > TEXT_TAIL ? '…' + text.slice(-TEXT_TAIL) : text } : {}),
			...(live.generation?.retry ? { retry: clip(String(live.generation.retry.error ?? ''), 200) } : {}),
			activity: fit([...this.#calls.values()], KEEP, callPriority).map(call => ({ ...call })),
		};
	}

	/** Every call this tracker saw, oldest first, for the receipt. */
	summary(now = Date.now()): ActivitySummary[] {
		return [...this.#calls.values()].map(call => ({
			tool: call.tool, ...(call.blocking ? { blocking: true } : {}), ...(call.backgroundRun ? { backgroundRun: call.backgroundRun } : {}), ...(call.label ? { label: call.label } : {}),
			status: call.status === 'done' || call.status === 'error' ? call.status : 'unfinished',
			ms: (call.endedAt ?? now) - call.startedAt,
		}));
	}

	#call(callId: string, tool: string, now: number) {
		let call = this.#calls.get(callId);
		if (!call) { call = { callId, tool, status: 'running', startedAt: now }; this.#calls.set(callId, call); }
		return call;
	}

	#learn(message: unknown) {
		for (const block of blocks(message)) {
			if (block.type !== 'toolCall' || typeof block.id !== 'string' || typeof block.name !== 'string') continue;
			const label = activityLabel(block.name, block.arguments);
			if (label) this.#labels.set(block.id, label);
		}
	}
}

/** Replace the display file atomically; a reader sees the old or the new snapshot, never a torn one. */
export function writeLive(path: string, snapshot: LiveSnapshot) {
	const temp = `${path}.${randomUUID()}.tmp`;
	try { writeFileSync(temp, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 }); renameSync(temp, path); }
	catch { try { unlinkSync(temp); } catch { /* Display only. */ } }
}

export function isLiveSnapshot(value: unknown): value is LiveSnapshot {
	const s = value as LiveSnapshot | undefined;
	return !!s && s.v === 1 && Number.isFinite(s.startedAt) && Number.isFinite(s.updatedAt) && Array.isArray(s.activity) &&
		s.activity.every(a => a && typeof a.tool === 'string' && typeof a.status === 'string' && Number.isFinite(a.startedAt));
}

const ICON: Record<LiveStatus, string> = { running: '⋯', waiting: '◷', done: '✓', error: '✗' };
const PHASE: Record<LivePhase, string> = { model: 'writing', thinking: 'thinking', tools: 'running tools', retry: 'retrying', compacting: 'compacting' };
const seconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;

/** The operator's turn is waiting for the human: its call in flight is a question (ask_user). */
export function liveWaitsForHuman(snapshot: LiveSnapshot): boolean {
	return snapshot.activity.some(a => (a.status === 'running' || a.status === 'waiting') && a.tool === 'ask_user');
}

/** What the below-editor operator line shows of a running turn (lib/operator-view.ts). */
export function liveOperator(snapshot: LiveSnapshot): { phase: string; turn: number; startedAt: number; updatedAt: number; label?: string } {
	const call = [...snapshot.activity].reverse().find(a => a.status === 'running' || a.status === 'waiting');
	return { phase: PHASE[snapshot.phase] ?? 'working', turn: snapshot.turns, startedAt: snapshot.startedAt, updatedAt: snapshot.updatedAt, label: call ? [call.tool, call.label].filter(Boolean).join(' ') : undefined };
}

/** Lines for the live widget; `clean` removes terminal sequences and control characters. The header is omitted where the operator line already shows it. */
export function livePanel(snapshot: LiveSnapshot, now: number, clean: (text: string) => string, textLines = 6, header = true) {
	const lines = header ? [{ priority: 6, text: `◆ operator · ${PHASE[snapshot.phase] ?? 'working'} · turn ${snapshot.turns} · ${seconds(now - snapshot.startedAt)}` }] : [];
	if (snapshot.retry) lines.push({ priority: 4, text: `  retry: ${clean(snapshot.retry)}` });
	for (const call of snapshot.activity) {
		const label = call.label ? `  ${clean(call.label)}` : '';
		const run = call.backgroundRun ? ` · run ${clean(call.backgroundRun)}` : '';
		lines.push({ priority: callPriority(call), text: `  ${run ? '↗' : ICON[call.status] ?? '·'} ${clean(call.tool)}${label}${run} · ${seconds((call.endedAt ?? now) - call.startedAt)}` });
	}
	const text = snapshot.text ? snapshot.text.split('\n').map(line => clean(line).trimEnd()).filter(Boolean).slice(-textLines) : [];
	for (const line of text) lines.push({ priority: 2, text: `  │ ${line}` });
	return (limit = Infinity) => fit(lines, limit, line => line.priority).map(line => line.text);
}

export function renderLive(snapshot: LiveSnapshot, now: number, clean: (text: string) => string, textLines = 6, header = true): string[] {
	return livePanel(snapshot, now, clean, textLines, header)();
}

/** One scrollback line for the receipt: what the operator called and how each call ended. */
export function renderActivity(activity: readonly ActivitySummary[], clean: (text: string) => string): string | undefined {
	if (!activity.length) return;
	const mark = { done: '✓', error: '✗', unfinished: '…' } as const;
	return activity.map(a => {
		const dispatch = a.tool === 'dispatch_agent' && a.status === 'done';
		const run = a.backgroundRun ? ` · run ${clean(a.backgroundRun)}` : '';
		return `${dispatch ? '↗' : mark[a.status] ?? '·'} ${clean(a.tool)}${a.label ? ` (${clean(a.label)})` : ''}${run}${a.ms === undefined ? '' : ` ${seconds(a.ms)}`}`;
	}).join('\n');
}
