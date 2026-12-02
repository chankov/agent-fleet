// .pi/agent-fleet/scripts/lib/claude-bridge-core.ts
//
// Pure logic for the Claude Code coms bridge (.pi/agent-fleet/scripts/coms-claude-bridge.ts):
// prompt formatting, completion sentinels, hook-record parsing, reply
// extraction from pane text, and the serial prompt queue. No sockets, no fs,
// no herdr — everything here runs under node --test.

export const SENTINEL_PREFIX = "<<COMS_DONE:";

// ── reply-timeout and idle-wait policy ──
//
// Two field failures live here. First, the bridge only ever read its own
// --reply-timeout: a caller that asked for 1_800_000ms was still told "no reply
// within 600000ms", so a review that honestly takes more than ten minutes could
// not succeed at all. Second, a pane that was mid-turn threw instantly, which
// turned every busy moment into a hard error — ten of eighteen coms_await calls
// in one session died that way, the caller hot-retried every few seconds, and
// then fell back to reading the pane 127 times to watch progress by hand.

/** No caller may hold a pane hostage indefinitely. */
export const REPLY_TIMEOUT_HARD_CAP_MS = 3_600_000;

/** Backoff while waiting for a busy pane, in ms; the last step repeats. */
export const IDLE_WAIT_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000];

/** Longest we will ever wait for a pane to go idle before giving up. */
export const IDLE_WAIT_CAP_MS = 120_000;

/** A bridge process starts before `claude` in the shared shell recipe. */
export const CLAUDE_STARTUP_REGISTRATION_SLACK_MS = 5_000;
export const CLAUDE_STARTUP_TIMEOUT_MS = 40_000;
export const CLAUDE_STARTUP_POLL_MS = 250;

export interface ClaudePaneState {
	agent?: unknown;
	agent_status?: unknown;
}

/** Registration is readiness only after Herdr has detected the Claude process. */
export function isClaudePaneReady(pane: ClaudePaneState): boolean {
	const agent = String(pane.agent ?? "").toLowerCase();
	const status = String(pane.agent_status ?? "unknown").toLowerCase();
	return agent === "claude" && ["idle", "working", "blocked", "done"].includes(status);
}

export async function waitForClaudePaneReady(
	probe: () => Promise<ClaudePaneState>,
	options: {
		timeoutMs?: number;
		pollMs?: number;
		now?: () => number;
		sleep?: (ms: number) => Promise<void>;
	} = {},
): Promise<{ ready: boolean; waitedMs: number; last: ClaudePaneState | null }> {
	const timeoutMs = Math.max(0, options.timeoutMs ?? CLAUDE_STARTUP_TIMEOUT_MS);
	const pollMs = Math.max(1, options.pollMs ?? CLAUDE_STARTUP_POLL_MS);
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const startedAt = now();
	let last: ClaudePaneState | null = null;
	for (;;) {
		try {
			last = await probe();
			if (isClaudePaneReady(last)) return { ready: true, waitedMs: now() - startedAt, last };
		} catch {
			// Herdr may briefly race pane creation; retry inside the bounded startup window.
		}
		const remaining = timeoutMs - (now() - startedAt);
		if (remaining <= 0) return { ready: false, waitedMs: now() - startedAt, last };
		await sleep(Math.min(pollMs, remaining));
	}
}

/**
 * The caller's own deadline wins — it knows how long the work takes — falling
 * back to the bridge's configured timeout and always clamped to the hard cap.
 */
export function resolveReplyTimeoutMs(requested: unknown, fallbackMs: number, capMs = REPLY_TIMEOUT_HARD_CAP_MS): number {
	const asked = Number(requested);
	const base = Number.isFinite(asked) && asked > 0 ? asked : fallbackMs;
	return Math.max(1, Math.min(base, capMs));
}

/** One absolute deadline shared by idle waiting and reply collection. */
export function replyDeadlineAt(startedAtMs: number, timeoutMs: number): number {
	return Number(startedAtMs) + Math.max(0, Number(timeoutMs) || 0);
}

/**
 * The pane accepted the prompt but did not finish inside the caller's budget.
 * This is deliberately not a response error: the work may still complete.
 */
export class ReplyPendingError extends Error {
	readonly pending = true;
	constructor(message: string) {
		super(message);
		this.name = "ReplyPendingError";
	}
}

export function isReplyPendingError(error: unknown): error is ReplyPendingError {
	return error instanceof ReplyPendingError || Boolean((error as { pending?: unknown } | null)?.pending);
}

/** Backoff delay for the nth idle-wait attempt (0-based); the last step repeats. */
export function idleWaitDelayMs(attempt: number): number {
	const i = Math.max(0, Math.min(Math.floor(attempt), IDLE_WAIT_BACKOFF_MS.length - 1));
	return IDLE_WAIT_BACKOFF_MS[i];
}

/**
 * How long to wait for a busy pane. Never more than half the caller's reply
 * budget — waiting to start must not consume the time meant for the answer.
 */
export function idleWaitBudgetMs(replyTimeoutMs: number, capMs = IDLE_WAIT_CAP_MS): number {
	const half = Math.floor((Number(replyTimeoutMs) || 0) / 2);
	return Math.max(0, Math.min(capMs, half));
}

export function completionSentinel(msgId: string): string {
	return `${SENTINEL_PREFIX}${msgId}>>`;
}

// The prompt as typed into the Claude Code pane. Mirrors the pi side's
// "[from name @ cwd]" framing so Claude knows who is asking; in sentinel mode
// (no Stop hook seen yet) it also asks for the completion marker.
export function formatPanePrompt(
	env: { prompt: string; sender_name: string; sender_cwd: string; msg_id: string; review_protocol?: string },
	sentinelMode: boolean,
	requestBoundary?: string,
): string {
	const header = `[coms message from ${env.sender_name} @ ${env.sender_cwd}] `;
	const sentinelNote = sentinelMode
		? `\n\nEnd ${env.review_protocol === "v1" ? "only your final review" : "your reply"} with this exact line so the bridge can capture it: ${completionSentinel(env.msg_id)}${requestBoundary ? `\nEnd of request (do not copy):\n${requestBoundary}` : ""}`
		: "";
	return `${header}${env.prompt}${sentinelNote}`;
}

// Stop-hook record: the hook writes {text, session_id?, written_at} as JSON.
export interface HookRecord {
	text: string;
	written_at?: string;
	[key: string]: unknown;
}

export function parseHookRecord(raw: string): HookRecord | null {
	try {
		const rec = JSON.parse(raw);
		if (rec && typeof rec.text === "string") return rec as HookRecord;
		return null;
	} catch {
		return null;
	}
}

// In a review capture Claude marks each response with a bullet. Only inspect
// the latest response; never search its prose for a plausible JSON suffix.
export function extractPaneReview(paneText: string, msgId: string, boundary: string): string | null {
 const parts = paneText.replace(/\x1b\[[0-9;]*m/g, "").split(boundary);
 if (parts.length !== 2) return null;
 const rows = parts[1].split(/\r?\n/);
 const start = rows.map(row => /^[●⏺] /.test(row)).lastIndexOf(true);
 if (start < 0) return null;
 const turn = rows.slice(start);
 turn[0] = turn[0].slice(2);
 const end = turn.findIndex(row => row.trim() === completionSentinel(msgId));
 if (end < 1 || turn.slice(end + 1).some(row => !/^[\s❯─━┏┗┃│]*$/.test(row))) return null;
 return turn.slice(0, end).join("\n");
}

// Claude Code breaks a long unbroken marker across rows with its own indentation, so the
// terminal's unwrapped view still shows it in pieces. A marker has no whitespace of its own:
// put each one back on a single row. Reply prose is left as the pane shows it.
function rejoinWrapped(text: string, markers: readonly string[]): string {
 for (const marker of markers) {
  const pieces = [...marker].map(ch => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[ \\t]*(?:\\r?\\n[ \\t]*)?");
  text = text.replace(new RegExp(pieces, "g"), marker);
 }
 return text;
}
// Rows Claude Code prints under a finished reply: the turn timer and its own notices.
const CLAUDE_STATUS_ROW = /^[✻✽✶✳✢✔✓*·]\s/;

/** The current turn in a Claude Code transcript: the prompt that started it and, once it has ended, its final text. */
export interface TranscriptTurn { prompt: string; reply: string | null }

/**
 * Reads the current turn from a Claude Code transcript (JSONL). A prompt starts a turn; tool
 * results and meta entries do not. Each message is stored as it streams, thinking and text as
 * separate entries; the turn has ended only when its last message carries a stop reason other
 * than a tool call. `prompt` is empty when the read began after the turn's start.
 */
export function transcriptTurn(raw: string): TranscriptTurn {
 let prompt = "", text: string | null = null, ended = false;
 for (const line of raw.split("\n")) {
  if (!line.trim()) continue;
  let entry: any;
  try { entry = JSON.parse(line); } catch { continue; }
  const content = entry?.message?.content;
  if (entry?.type === "user" && !entry.isMeta) {
   const typed = typeof content === "string" ? content
    : Array.isArray(content) && !content.some((c: any) => c?.type === "tool_result") ? content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text as string).join("\n") : null;
   if (typed !== null) { prompt = typed; text = null; ended = false; }
  } else if (entry?.type === "assistant" && Array.isArray(content)) {
   const stop = entry.message.stop_reason;
   if (stop === "tool_use") { text = null; ended = false; continue; }
   const parts = content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text as string);
   if (parts.length) text = parts.join("\n");
   ended = typeof stop === "string";
  }
 }
 return { prompt, reply: ended ? text : null };
}
export const transcriptTurnReply = (raw: string): string | null => transcriptTurn(raw).reply;

// Completion requires the unique boundary submitted for this request, not merely
// a matching marker in scrollback. Missing/truncated provenance stays pending.
export function extractSentinelReply(paneText: string, msgId: string, requestBoundary?: string): string | null {
 if (!requestBoundary) return null;
 const sentinel = completionSentinel(msgId);
 const clean = rejoinWrapped(paneText.replace(/\x1b\[[0-9;]*m/g, ""), [requestBoundary, sentinel]);
 const boundaryAt = clean.indexOf(requestBoundary);
 if (boundaryAt < 0 || clean.indexOf(requestBoundary, boundaryAt + requestBoundary.length) >= 0) return null;
 const region = clean.slice(boundaryAt + requestBoundary.length);
 // Strip known Claude TUI prefixes, but preserve Markdown quote text (`>`).
 const lines = region.split("\n").map(l => l.replace(/^[●⏺❯\s]+/, "").trimEnd());
 const end = lines.findIndex(l => l === sentinel);
 if (end < 0) return null;
 // Below the reply Claude Code draws its own rows (turn timer, notices) and then the input box,
 // which starts at the first rule. Anything else after the marker means the reply went on.
 const after = lines.slice(end + 1);
 const box = after.findIndex(l => /^[─━]{8,}$/.test(l));
 if ((box < 0 ? after : after.slice(0, box)).some(l => l.trim() && !/^[─━┏┗┃│]+$/.test(l) && !CLAUDE_STATUS_ROW.test(l))) return null;
 const reply = lines.slice(0, end).filter(l => l.trim() && !/^[─━┏┗┃│]+$/.test(l));
 if (reply.some(l => /<<COMS_(?:DONE|REQUEST):/.test(l)) || !reply.length) return null;
 return reply.join("\n").trim() || null;
}

// ━━ Serial prompt queue ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//
// One prompt at a time per pane; queue depth is reported in the agent card.

export interface QueuedPrompt<T> {
	envelope: T;
	enqueued_at: string;
}

export class PromptQueue<T> {
	private items: Array<QueuedPrompt<T>> = [];
	private active = false;

	get depth(): number {
		return this.items.length + (this.active ? 1 : 0);
	}

	push(envelope: T, now: () => string = () => new Date().toISOString()): void {
		this.items.push({ envelope, enqueued_at: now() });
	}

	// Take the next prompt if none is being processed. Callers MUST call
	// done() when processing finishes (success or failure).
	take(): QueuedPrompt<T> | null {
		if (this.active) return null;
		const next = this.items.shift();
		if (!next) return null;
		this.active = true;
		return next;
	}

	done(): void {
		this.active = false;
	}
}
