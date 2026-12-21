import test from 'node:test';
import { operatorContext } from './durable-context.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveTracker, activityLabel, isLiveSnapshot, liveOperator, renderActivity, renderLive, writeLive } from './durable-live.ts';

const call = (id: string, name: string, args: Record<string, unknown>) => ({ type: 'toolCall', id, name, arguments: args });
const assistant = (id: number, ...content: unknown[]) => ({ id, model: [{ role: 'assistant', content }] });
const result = (id: number, toolCallId: string, isError = false) => ({ id, model: [{ role: 'toolResult', toolCallId, isError, content: [] }] });
const view = (entries: unknown[], live: Record<string, unknown> = {}) => ({ entries: entries as never, docs: { 'pi.live': live } });
const plain = (text: string) => text;

test('tracks only this turn: earlier requests\' calls stay out', () => {
	const earlier = [assistant(1, call('old', 'read', { path: 'old.txt' })), result(2, 'old')];
	const tracker = new LiveTracker(1_000);
	assert.deepEqual(tracker.advance(view(earlier), 1_000).activity, []);
	const now = tracker.advance(view([...earlier, assistant(3, call('a', 'read', { path: 'a.txt' }))], { run: { turns: 1 }, tools: [{ callId: 'a', name: 'read', status: 'running' }] }), 2_000);
	assert.deepEqual(now.activity.map(a => [a.tool, a.label, a.status]), [['read', 'a.txt', 'running']]);
	assert.equal(now.phase, 'tools');
	assert.equal(now.turns, 1);
});

test('a call ends with its result entry: done or error, with its own duration', () => {
	const tracker = new LiveTracker(0);
	tracker.advance(view([]), 0);
	const calls = [assistant(1, call('r', 'spawn_research', { task: 'Find   the\nbug' }), call('d', 'dispatch_agent', { agent: 'reviewer', task: 'Review it' }))];
	tracker.advance(view(calls, { tools: [{ callId: 'r', name: 'spawn_research', status: 'running' }, { callId: 'd', name: 'dispatch_agent', status: 'waiting' }] }), 1_000);
	const settled = tracker.advance(view([...calls, result(2, 'r'), result(3, 'd', true)]), 4_000);
	assert.deepEqual(settled.activity.map(a => [a.tool, a.label, a.status, a.endedAt! - a.startedAt]), [
		['spawn_research', 'Find the bug', 'done', 3_000], ['dispatch_agent', 'reviewer: Review it', 'error', 3_000],
	]);
	assert.deepEqual(tracker.summary(9_000), [
		{ tool: 'spawn_research', label: 'Find the bug', status: 'done', ms: 3_000 },
		{ tool: 'dispatch_agent', label: 'reviewer: Review it', status: 'error', ms: 3_000 },
	]);
});

test('a call still running at the end is unfinished, and a fast call without a slot is still listed', () => {
	const tracker = new LiveTracker(0);
	tracker.advance(view([]), 0);
	tracker.advance(view([assistant(1, call('fast', 'read', { path: 'x' })), result(2, 'fast'), assistant(3, call('slow', 'read', { path: 'y' }))]), 500);
	assert.deepEqual(tracker.summary(2_000).map(a => [a.label, a.status]), [['x', 'done'], ['y', 'unfinished']]);
});

test('streamed text keeps a bounded tail; thinking, retry and compaction set the phase', () => {
	const tracker = new LiveTracker(0);
	tracker.advance(view([]), 0);
	const long = 'x'.repeat(5_000) + 'END';
	const writing = tracker.advance(view([], { generation: { attempt: 1, message: { role: 'assistant', content: [{ type: 'text', text: long }] } } }), 1);
	assert.equal(writing.phase, 'model');
	assert.ok(writing.text!.endsWith('END') && writing.text!.length <= 1_201);
	assert.equal(tracker.advance(view([], { generation: { attempt: 1, message: { content: [{ type: 'thinking', thinking: 'hm' }] } } }), 2).phase, 'thinking');
	const retry = tracker.advance(view([], { generation: { attempt: 2, retry: { at: 9, error: 'overloaded' } } }), 3);
	assert.deepEqual([retry.phase, retry.retry], ['retry', 'overloaded']);
	assert.equal(tracker.advance(view([], { compactions: [{}] }), 4).phase, 'compacting');
});

test('labels name what a call is for and stay short', () => {
	assert.equal(activityLabel('dispatch_agent', { agent: 'editor', task: 'a'.repeat(200) })!.length, 80);
	assert.equal(activityLabel('coms_send', { target: 'claude-reviewer', prompt: 'secret' }), 'claude-reviewer');
	assert.equal(activityLabel('unknown', { anything: 'x' }), undefined);
	assert.equal(activityLabel('read', undefined), undefined);
});

test('rendering cleans model text and shows the newest lines', () => {
	const snapshot = { v: 1 as const, startedAt: 0, updatedAt: 0, turns: 2, phase: 'tools' as const, text: 'one\ntwo\n\nthree',
		activity: [{ callId: 'a', tool: 'read', label: 'a.txt', status: 'done' as const, startedAt: 0, endedAt: 2_000 }, { callId: 'b', tool: 'dispatch_agent', status: 'running' as const, startedAt: 1_000 }] };
	assert.deepEqual(renderLive(snapshot, 5_000, text => text.toUpperCase(), 2), [
		'◆ operator · running tools · turn 2 · 5s', '  ✓ READ  A.TXT · 2s', '  ⋯ DISPATCH_AGENT · 4s', '  │ TWO', '  │ THREE',
	]);
	assert.equal(renderActivity([{ tool: 'read', label: 'a', status: 'done', ms: 1_400 }, { tool: 'dispatch_agent', status: 'unfinished', ms: 0 }], plain), '✓ read (a) 1s\n… dispatch_agent 0s');
	assert.equal(renderActivity([], plain), undefined);
});

test('the operator line gets the turn and its call in flight; the live widget then omits its header', () => {
	const snapshot = { v: 1 as const, startedAt: 1_000, updatedAt: 4_000, turns: 2, phase: 'tools' as const, text: 'one',
		activity: [{ callId: 'a', tool: 'read', label: 'a.txt', status: 'done' as const, startedAt: 0, endedAt: 2_000 }, { callId: 'b', tool: 'dispatch_agent', label: 'editor: fix it', status: 'running' as const, startedAt: 1_000 }] };
	assert.deepEqual(liveOperator(snapshot), { phase: 'running tools', turn: 2, startedAt: 1_000, updatedAt: 4_000, label: 'dispatch_agent editor: fix it' });
	assert.equal(liveOperator({ ...snapshot, phase: 'thinking', activity: [snapshot.activity[0]] }).label, undefined, 'a finished call is not in flight');
	assert.deepEqual(renderLive(snapshot, 5_000, plain, 6, false), ['  ✓ read  a.txt · 2s', '  ⋯ dispatch_agent  editor: fix it · 4s', '  │ one']);
	assert.deepEqual(renderLive({ ...snapshot, text: undefined, activity: [] }, 5_000, plain, 6, false), [], 'nothing to add above the editor');
});

test('the display file is replaced atomically, private, and validated on read', t => {
	const dir = mkdtempSync(join(tmpdir(), 'af-live-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, 'k.live.json');
	const snapshot = new LiveTracker(0).advance(view([]), 0);
	writeLive(path, snapshot);
	writeLive(path, { ...snapshot, turns: 3 });
	assert.deepEqual(readdirSync(dir), ['k.live.json']);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const read = JSON.parse(readFileSync(path, 'utf8'));
	assert.ok(isLiveSnapshot(read));
	assert.equal(read.turns, 3);
	assert.equal(isLiveSnapshot({ v: 1, startedAt: 0, updatedAt: 0, activity: [{ tool: 1 }] }), false);
	assert.equal(isLiveSnapshot(undefined), false);
});

test("an operator turn whose call in flight is ask_user waits for the human", async () => {
	const { liveWaitsForHuman } = await import("./durable-live.ts");
	const snapshot = (tool: string, status: "running" | "done") => ({ v: 1 as const, startedAt: 1, updatedAt: 2, turns: 1, phase: "tools" as const, activity: [{ callId: "c", tool, status, startedAt: 1 }] });
	assert.equal(liveWaitsForHuman(snapshot("ask_user", "running")), true);
	assert.equal(liveWaitsForHuman(snapshot("ask_user", "done")), false);
	assert.equal(liveWaitsForHuman(snapshot("bash", "running")), false);
});

test('a pending human question stays visible even after twelve newer tool results', () => {
	const tracker = new LiveTracker(0);
	tracker.advance(view([]), 0);
	const entries = [assistant(1, call('question', 'ask_user', {}))];
	const more = Array.from({ length: 12 }, (_, i) => [assistant(2*i+2, call(String(i), 'read', {})), result(2*i+3, String(i))]).flat();
	const snapshot = tracker.advance(view([...entries, ...more]), 10);
	assert.equal(snapshot.activity.length, 12);
	assert.ok(snapshot.activity.some(a => a.tool === 'ask_user'));
	assert.equal(tracker.summary().length, 13);
});

test('a background handle is a dispatch, never a successful worker result', () => {
	const tracker = new LiveTracker(0);
	tracker.advance(view([]), 0);
	const handle = { id: 2, model: [{ role: 'toolResult', toolCallId: 'd', content: [
		{ type: 'text', text: 'Started reviewer in the background (run 01234567). Nothing is finished yet and this is not its result.' }
	] }] };
	const snapshot = tracker.advance(view([assistant(1, call('d', 'dispatch_agent', { agent: 'reviewer' })), handle]), 100);
	assert.match(renderLive(snapshot, 100, plain).join(' '), /↗ dispatch_agent.*01234567/);
	assert.match(renderActivity(tracker.summary(), plain)!, /↗ dispatch_agent.*01234567/);
});

test("operator context includes tool results, drops stale usage at a new compaction head and accepts a smaller new measurement", () => {
	const answer = {
		role: "assistant",
		content: [],
		usage: { input: 400, output: 100, cacheRead: 200, cacheWrite: 0, totalTokens: 700 },
	};
	const tool = { role: "toolResult", content: [{ type: "text", text: "word ".repeat(60) }] };
	const sample = (head?: number) =>
		operatorContext(
			{
				head: head ? { id: head } : undefined,
				entries: [{ id: 2 }, { id: 3 }],
				messages: [answer, tool],
				contributions: [[answer], [tool]],
			} as never,
			1000
		);
	assert.ok(sample().percent > 70);
	assert.ok(sample(4).percent < 20);
	assert.equal(sample(4).entry, 4);
});

test('blocking dispatch keeps completion evidence when replayed without the environment override', () => {
 const previous = process.env.AGENT_FLEET_DISPATCH_BLOCKING;
 try {
  process.env.AGENT_FLEET_DISPATCH_BLOCKING = '1';
  const tracker = new LiveTracker(1000);
  tracker.advance(view([]), 1000);
  tracker.advance(view([assistant(1, call('a', 'dispatch_agent', {})), result(2, 'a')]), 2000);
  delete process.env.AGENT_FLEET_DISPATCH_BLOCKING;
  assert.equal(tracker.summary()[0].blocking, true);
 } finally {
  if (previous === undefined) delete process.env.AGENT_FLEET_DISPATCH_BLOCKING;
  else process.env.AGENT_FLEET_DISPATCH_BLOCKING = previous;
 }
});
