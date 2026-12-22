// Tests for the pure Claude-bridge logic (sentinels, prompt framing, hook
// records, reply extraction, serial queue), the bridge's registry record, and
// the runner: claude-code command construction.

import test from "node:test";
import assert from "node:assert/strict";

import {
	CLAUDE_STARTUP_REGISTRATION_SLACK_MS,
	CLAUDE_STARTUP_TIMEOUT_MS,
	completionSentinel,
	extractSentinelReply,
	transcriptTurnReply,
	formatPanePrompt,
	IDLE_WAIT_BACKOFF_MS,
	IDLE_WAIT_CAP_MS,
	idleWaitBudgetMs,
	idleWaitDelayMs,
	isClaudePaneReady,
	waitForClaudePaneReady,
	parseHookRecord,
	PromptQueue,
	REPLY_TIMEOUT_HARD_CAP_MS,
	ReplyPendingError,
	isReplyPendingError,
	replyDeadlineAt,
	resolveReplyTimeoutMs,
} from "./claude-bridge-core.ts";
import { peerCommand } from "./herdr-layout.ts";
import { bridgeRegistryEntry, bridgeRegistryIdentity } from "../coms-claude-bridge.ts";
import { PEER_READY_TIMEOUT_MS } from "../../../../.pi/harnesses/lib/spawned-peers.js";

const ENV = {
	prompt: "What is the answer?",
	sender_name: "orchestrator",
	sender_cwd: "/repo",
	msg_id: "01MSGID",
};

test("formatPanePrompt frames the sender; sentinel mode appends the marker request", () => {
	const plain = formatPanePrompt(ENV, false);
	assert.match(plain, /^\[coms message from orchestrator @ \/repo\] What is the answer\?$/);
	const sentinel = formatPanePrompt(ENV, true);
	assert.match(sentinel, /<<COMS_DONE:01MSGID>>/);
});

test("parseHookRecord accepts {text}, rejects garbage", () => {
	assert.deepEqual(parseHookRecord('{"text":"hi","written_at":"t"}'), { text: "hi", written_at: "t" });
	assert.equal(parseHookRecord("{"), null);
	assert.equal(parseHookRecord('{"no_text":1}'), null);
});

test("extractSentinelReply pulls the reply between prompt echo and sentinel", () => {
	const pane = [
		"❯ [coms message from orchestrator @ /repo] What is the answer?",
		`End your reply with this exact line so the bridge can capture it: ${completionSentinel("01MSGID")} ${boundary}`,
		"● The answer is 42.",
		"It always was.",
		completionSentinel("01MSGID"),
		"❯",
	].join("\n");
	assert.equal(extractSentinelReply(pane, "01MSGID", boundary), "The answer is 42.\nIt always was.");
	// sentinel absent → null (keep waiting)
	assert.equal(extractSentinelReply("nothing here", "01MSGID"), null);
	// TUI rules stripped
	const framed = `x: ${completionSentinel("01MSGID")} ${boundary}\n━━━━━━\n● reply line\n━━━━━━\n${completionSentinel("01MSGID")}`;
	assert.equal(extractSentinelReply(framed, "01MSGID", boundary), "reply line");
});

test("extractSentinelReply reads a narrow pane: wrapped markers and Claude Code's own rows under the reply", () => {
	const id = "01M8WD3NX62AF0NJVWCX78SVTH.b9c0f5ac525ead2a2060a57f35b30fc8ab7d66a98c481195947ebcc3f82f3e00";
	const nonce = "<<COMS_REQUEST:01M8WD3NX62AF0NJVWCX78SVTH:01M8WD3NZCXHDHJYQJ2XTD6D8H>>";
	const pane = [
		"  bridge can capture it: <<COMS_DONE:01M8WD3NX6",
		"  2AF0NJVWCX78SVTH.b9c0f5ac525ead2a2060a57f35b3",
		"  0fc8ab7d66a98c481195947ebcc3f82f3e00>>",
		"  End of request (do not copy):",
		"  <<COMS_REQUEST:01M8WD3NX62AF0NJVWCX78SVTH:01M",
		"  8WD3NZCXHDHJYQJ2XTD6D8H>>",
		"",
		"● A short joke.",
		"",
		"  <<COMS_DONE:01M8WD3NX62AF0NJVWCX78SVTH.b9c0f5a",
		"  c525ead2a2060a57f35b30fc8ab7d66a98c481195947eb",
		"  cc3f82f3e00>>",
		"",
		"✻ Worked for 2s · done 12:13 AM",
		"",
		"        ✔ Update installed · Restart to update",
		"────────────────────────────",
		"❯",
		"────────────────────────────",
		"  Opus 5.6 [26%]",
		"  ⏵⏵ auto mode on (shift+tab to cycle)",
	].join("\n");
	assert.equal(extractSentinelReply(pane, id, nonce), "A short joke.");
	// Prose after the marker means the reply went on: still pending.
	assert.equal(extractSentinelReply(pane.replace("✻ Worked for 2s · done 12:13 AM", "And one more thing"), id, nonce), null);
});

test("transcriptTurnReply returns only the finished current turn's text", () => {
	const row = (value: unknown) => JSON.stringify(value);
	const user = (content: unknown, extra = {}) => row({ type: "user", message: { content }, ...extra });
	const assistant = (content: unknown[], stop_reason: string) => row({ type: "assistant", message: { content, stop_reason } });
	const done = [user("earlier"), assistant([{ type: "text", text: "old answer" }], "end_turn"),
		user("now"), assistant([{ type: "thinking", thinking: "" }], "end_turn"), assistant([{ type: "text", text: "new answer" }], "end_turn"), row({ type: "mode" })];
	assert.equal(transcriptTurnReply(done.join("\n")), "new answer");
	// A new prompt with no reply yet never returns the previous turn's text.
	assert.equal(transcriptTurnReply([...done, user("next")].join("\n")), null);
	// Mid-turn: the last message stopped for a tool, and its result does not start a turn.
	assert.equal(transcriptTurnReply([user("now"), assistant([{ type: "text", text: "checking" }, { type: "tool_use" }], "tool_use"), user([{ type: "tool_result" }])].join("\n")), null);
	// A tail cut mid-line is skipped, not fatal.
	assert.equal(transcriptTurnReply(`{"type":"assis\n${done.slice(2).join("\n")}`), "new answer");
});

test("Claude peer readiness waits for the Claude process, not the early bridge registration", async () => {
	assert.equal(isClaudePaneReady({ agent_status: "unknown" }), false, "plain shell before Claude starts");
	assert.equal(isClaudePaneReady({ agent_status: "idle" }), false, "idle shell is not a ready Claude peer");
	assert.equal(isClaudePaneReady({ agent: "pi", agent_status: "idle" }), false);
	assert.equal(isClaudePaneReady({ agent: "claude", agent_status: "unknown" }), false);
	assert.equal(isClaudePaneReady({ agent: "Claude", agent_status: "idle" }), true);
	assert.equal(isClaudePaneReady({ agent: "claude", agent_status: "working" }), true);
	assert.equal(isClaudePaneReady({ agent: "claude", agent_status: "blocked" }), false, "blocked is not a fresh ready pane");

	let now = 0;
	const states = [
		{ agent_status: "unknown" },
		{ agent_status: "idle" },
		{ agent: "claude", agent_status: "idle" },
	];
	const result = await waitForClaudePaneReady(
		async () => states.shift() ?? { agent: "claude", agent_status: "idle" },
		{ timeoutMs: 1_000, pollMs: 100, now: () => now, sleep: async (ms) => { now += ms; } },
	);
	assert.equal(result.ready, true);
	assert.equal(result.waitedMs, 200);
	assert.deepEqual(result.last, { agent: "claude", agent_status: "idle" });
});

test("Claude startup leaves time to publish registration before peer readiness expires", () => {
	const registrationSlackMs = PEER_READY_TIMEOUT_MS - CLAUDE_STARTUP_TIMEOUT_MS;
	assert.ok(
		registrationSlackMs >= CLAUDE_STARTUP_REGISTRATION_SLACK_MS,
		`expected at least ${CLAUDE_STARTUP_REGISTRATION_SLACK_MS}ms registration slack, got ${registrationSlackMs}ms`,
	);
});

test("Claude readiness polling stops exactly at its bounded startup deadline", async () => {
	let now = 0;
	let probes = 0;
	const result = await waitForClaudePaneReady(
		async () => {
			probes++;
			return { agent: "claude", agent_status: "unknown" };
		},
		{ timeoutMs: 250, pollMs: 100, now: () => now, sleep: async (ms) => { now += ms; } },
	);
	assert.deepEqual(result, {
		ready: false,
		waitedMs: 250,
		last: { agent: "claude", agent_status: "unknown" },
	});
	assert.equal(probes, 4, "probe at 0ms, 100ms, 200ms, and the 250ms deadline");
});

test("PromptQueue serializes strictly and reports depth", () => {
	const q = new PromptQueue<string>();
	assert.equal(q.depth, 0);
	q.push("a");
	q.push("b");
	assert.equal(q.depth, 2);
	const first = q.take();
	assert.equal(first?.envelope, "a");
	assert.equal(q.depth, 2); // 1 active + 1 waiting
	assert.equal(q.take(), null); // strictly serial
	q.done();
	assert.equal(q.take()?.envelope, "b");
	q.done();
	assert.equal(q.take(), null);
	assert.equal(q.depth, 0);
});

// ━━ registry record ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
//
// The bridge rebuilt its whole registry record inline on every 30s keepalive,
// `started_at: nowIso()` included — so the field was always "about 30 seconds
// ago" and every bridged Claude peer showed a ~30s uptime in the fleet panel
// no matter how long it had been running. Same regression the pi harnesses
// fixed; same test shape: two writes, one session, two hours apart.

const REGISTRATION = {
	sessionId: "01KYFW92KPDGDYT3MAAM6JA6JN",
	name: "claude-main",
	purpose: "Claude Code (bridged pane)",
	endpoint: "/home/nchankov/.pi/coms/sockets/01KYFW92KPDGDYT3MAAM6JA6JN.sock",
	cwd: "/home/nchankov/repos/agent-fleet",
	startedAt: "2026-07-26T18:00:00.000Z",
};

test("the keepalive carries started_at forward and only moves heartbeat_at", () => {
	const identity = bridgeRegistryIdentity(REGISTRATION);
	const first = bridgeRegistryEntry(identity, { now: "2026-07-26T18:00:30.000Z", pid: 4242, queueDepth: 0 });
	const later = bridgeRegistryEntry(identity, { now: "2026-07-26T20:00:00.000Z", pid: 4242, queueDepth: 2 });

	assert.equal(first.started_at, REGISTRATION.startedAt);
	assert.equal(later.started_at, REGISTRATION.startedAt, "two hours of keepalives must not reset the start");
	assert.equal(first.heartbeat_at, "2026-07-26T18:00:30.000Z");
	assert.equal(later.heartbeat_at, "2026-07-26T20:00:00.000Z");
	assert.equal(later.queue_depth, 2, "queue depth is live, unlike started_at");
});

test("the bridge entry carries the fields the fleet panel reads", () => {
	const entry = bridgeRegistryEntry(bridgeRegistryIdentity(REGISTRATION), {
		now: "2026-07-26T18:00:30.000Z",
		pid: 4242,
		queueDepth: 0,
	});

	assert.equal(entry.session_id, REGISTRATION.sessionId);
	assert.equal(entry.name, "claude-main");
	assert.equal(entry.model, "claude-code");
	assert.equal(entry.endpoint, REGISTRATION.endpoint);
	assert.equal(entry.cwd, REGISTRATION.cwd);
	assert.equal(entry.pid, 4242, "the pid comes from the live process, not from registration");
	assert.equal(entry.explicit, false);
	assert.equal(entry.version, 1);
	// Not observable from outside a Claude pane — must still be present, and 0,
	// so the card and the herdr annotation agree.
	assert.equal(entry.context_used_pct, null);
 assert.equal(entry.context_measurement,'unknown');
});

test("runner: claude-code peers build a _claude-peer command; misuse rejected", () => {
	assert.deepEqual(
		peerCommand({ name: "claude-main", runner: "claude-code", model: "opus" }),
		["just", "_claude-peer", "claude-main", "opus"],
	);
	assert.deepEqual(
		peerCommand({ name: "claude-main", runner: "claude-code", model: "opus" }, "acme"),
		["just", "_claude-peer", "claude-main", "opus", "acme"],
	);
	// no persona required; a missing model keeps the project positional aligned
	assert.deepEqual(peerCommand({ name: "c", runner: "claude-code" }, "acme"), ["just", "_claude-peer", "c", "", "acme"]);
	assert.throws(() => peerCommand({ name: "x", runner: "cursor" }), /Unknown runner/);
	// pi peers still demand a persona
	assert.throws(() => peerCommand({ name: "x" }), /missing a persona/);
});

test("resolveReplyTimeoutMs lets the caller's deadline win, clamped to the hard cap", () => {
	// The field failure: caller asked 1_800_000, bridge default was 600_000, and the
	// caller was failed at the bridge's number.
	assert.equal(resolveReplyTimeoutMs(1_800_000, 600_000), 1_800_000);
	// A caller may also ask for less than the bridge default.
	assert.equal(resolveReplyTimeoutMs(60_000, 600_000), 60_000);
	// No request → the bridge's configured value.
	assert.equal(resolveReplyTimeoutMs(null, 600_000), 600_000);
	assert.equal(resolveReplyTimeoutMs(undefined, 600_000), 600_000);
	// Junk and non-positive values fall back rather than producing an instant timeout.
	assert.equal(resolveReplyTimeoutMs("soon", 600_000), 600_000);
	assert.equal(resolveReplyTimeoutMs(0, 600_000), 600_000);
	assert.equal(resolveReplyTimeoutMs(-5, 600_000), 600_000);
	// Nobody holds a pane forever.
	assert.equal(resolveReplyTimeoutMs(99_999_999, 600_000), REPLY_TIMEOUT_HARD_CAP_MS);
	assert.equal(resolveReplyTimeoutMs(null, 99_999_999), REPLY_TIMEOUT_HARD_CAP_MS);
});

test("one absolute reply deadline includes the idle wait", () => {
	assert.equal(replyDeadlineAt(1_000, 60_000), 61_000);
	assert.equal(replyDeadlineAt(1_000, -1), 1_000);
});

test("reply deadline exhaustion is a pending outcome, not an error response", () => {
	const pending = new ReplyPendingError("still running");
	assert.equal(isReplyPendingError(pending), true);
	assert.equal(isReplyPendingError(new Error("permission denied")), false);
});

test("idle-wait backoff climbs and then holds", () => {
	assert.equal(idleWaitDelayMs(0), IDLE_WAIT_BACKOFF_MS[0]);
	assert.equal(idleWaitDelayMs(1), IDLE_WAIT_BACKOFF_MS[1]);
	// Past the last step the delay holds instead of growing without bound.
	const last = IDLE_WAIT_BACKOFF_MS[IDLE_WAIT_BACKOFF_MS.length - 1];
	assert.equal(idleWaitDelayMs(IDLE_WAIT_BACKOFF_MS.length), last);
	assert.equal(idleWaitDelayMs(999), last);
	// Defensive against a negative attempt counter.
	assert.equal(idleWaitDelayMs(-1), IDLE_WAIT_BACKOFF_MS[0]);
	// Strictly increasing until the plateau, so retries actually back off.
	for (let i = 1; i < IDLE_WAIT_BACKOFF_MS.length; i++) {
		assert.ok(IDLE_WAIT_BACKOFF_MS[i] > IDLE_WAIT_BACKOFF_MS[i - 1]);
	}
});

test("idle-wait budget never eats more than half the reply budget", () => {
	assert.equal(idleWaitBudgetMs(60_000), 30_000);
	// Capped, so a 30-minute request does not spend 15 minutes waiting to start.
	assert.equal(idleWaitBudgetMs(1_800_000), IDLE_WAIT_CAP_MS);
	// A zero/absent budget preserves the old fail-fast behaviour.
	assert.equal(idleWaitBudgetMs(0), 0);
	assert.equal(idleWaitBudgetMs(-1), 0);
	assert.equal(idleWaitBudgetMs(NaN), 0);
});

const boundary = "<<COMS_REQUEST:01MSGID:fresh>>";
test("current request provenance rejects prompt echo, stale and foreign markers", () => {
 const echo = `${formatPanePrompt(ENV, true)} ${boundary}`;
 assert.equal(extractSentinelReply(echo, ENV.msg_id, boundary), null);
 assert.equal(extractSentinelReply(`old reply\n${completionSentinel(ENV.msg_id)}`, ENV.msg_id, boundary), null);
 assert.equal(extractSentinelReply(`${echo}\n● reply\n${completionSentinel('foreign')}`, ENV.msg_id, boundary), null);
 assert.equal(extractSentinelReply(`${echo}\n● current\nsecond line\n${completionSentinel(ENV.msg_id)}\n❯`, ENV.msg_id, boundary), 'current\nsecond line');
});

for (const [name, region] of Object.entries({
 inline: 'instruction <<COMS_DONE:01MSGID>>', quoted: '"<<COMS_DONE:01MSGID>>"',
 empty: completionSentinel(ENV.msg_id), incomplete: 'reply\n<<COMS_DONE:01MSGID>',
 foreign: 'reply\n<<COMS_DONE:foreign>>\n<<COMS_DONE:01MSGID>>',
 duplicate: `${boundary}\nreply\n${completionSentinel(ENV.msg_id)}`,
})) test(`ambiguous ${name} capture stays pending`, () => {
 assert.equal(extractSentinelReply(`prompt ${boundary}\n${region}`, ENV.msg_id, boundary), null);
});
test('Markdown quoted terminal marker stays pending', () => {
 assert.equal(extractSentinelReply(`prompt ${boundary}\nexplained\n> ${completionSentinel(ENV.msg_id)}`, ENV.msg_id, boundary), null);
});
for (const prefix of ['❯', '●']) test(`${prefix} terminal marker supports current reply and preserves Markdown quote text`, () => {
 assert.equal(extractSentinelReply(`prompt ${boundary}\n● reply\n> quoted text\n${prefix} ${completionSentinel(ENV.msg_id)}`, ENV.msg_id, boundary), 'reply\n> quoted text');
});
test('missing current boundary fails closed even with a terminal marker', () => {
 assert.equal(extractSentinelReply(`reply\n${completionSentinel(ENV.msg_id)}`, ENV.msg_id), null);
});
