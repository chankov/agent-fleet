import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnPiAgent, spawnPiAgentWithModelFallback } from '../../../.pi/harnesses/agent-hub/spawn.ts';
import { holdForHuman, noteActivity } from '../../../.pi/harnesses/agent-hub/silence-clock.ts';

function withoutContextAdapter(args) {return args.filter((arg,index)=>!arg.endsWith('/context-continuity-child.ts') && !(arg==='-e' && args[index+1]?.endsWith('/context-continuity-child.ts')));}
function createFakePi(tmp, capturePath) {
  const fakePiPath = join(tmp, 'pi');
  writeFileSync(fakePiPath, `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const mode = process.env.FAKE_PI_MODE || 'normal';
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
const modelIndex = process.argv.indexOf('--model');
const model = modelIndex >= 0 ? process.argv[modelIndex + 1] : '';
if (process.env.FAKE_PI_ATTEMPTS) fs.appendFileSync(process.env.FAKE_PI_ATTEMPTS, model + '\\n');
const start = (id, toolName = 'read') => emit({ type: 'tool_execution_start', toolCallId: id, toolName, args: { path: '/disk/' + id } });
const end = (id, toolName = 'read') => emit({ type: 'tool_execution_end', toolCallId: id, toolName });
const done = () => { emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'FAKE OK' } }); emit({ type: 'agent_end', messages: [{ role: 'assistant', usage: { input: 1, output: 2 } }] }); };
if (mode === 'normal') {
  let stdin = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { stdin += chunk; });
  process.stdin.on('end', () => { fs.writeFileSync(process.env.FAKE_PI_CAPTURE, JSON.stringify({ argv: process.argv.slice(2), stdin }), 'utf8'); done(); });
} else if (mode === 'long-activity') {
  setTimeout(done, 90);
} else if (mode === 'parallel') {
  start('completed'); start('hanging');
  setTimeout(() => end('completed'), 10);
  setTimeout(() => start('hanging'), 20); // duplicate must not extend its deadline
  setInterval(() => {}, 1000);
} else if (mode === 'stubborn') {
  process.on('SIGTERM', () => {}); start('stubborn'); setInterval(() => {}, 1000);
} else if (mode === 'each-read-only-tool') {
  start('watch', process.env.FAKE_PI_TOOL_NAME); setInterval(() => {}, 1000);
} else if (mode === 'leader-exits-first') {
  const child = spawn(process.execPath, ['-e', "setInterval(() => {}, 1000)"], { stdio: 'inherit' });
  fs.writeFileSync(process.env.FAKE_CHILD_PID, String(child.pid));
  start('orphan-check'); setTimeout(() => process.exit(0), 10);
} else if (mode === 'stubborn-descendant') {
  const child = spawn(process.execPath, ['-e', "const fs=require('node:fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.env.FAKE_CHILD_PID, String(process.pid)); process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  child.once('message', () => start('stubborn-descendant'));
} else if (mode === 'close-never') {
  const child = spawn(process.execPath, ['-e', "const fs=require('node:fs'); fs.writeFileSync(process.env.FAKE_CHILD_PID, String(process.pid)); process.send('ready'); setInterval(() => {}, 1000)"], { detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  process.on('SIGTERM', () => {}); child.once('message', () => start('close-never')); setInterval(() => {}, 1000);
} else if (mode === 'cancel') {
  start('cancelled'); setInterval(() => {}, 1000);
} else if (mode === 'hang-no-tool') {
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial ' } });
  setInterval(() => {}, 1000);
} else if (mode === 'silent-with-survivor') {
  // A descendant that outlives the leader without holding its pipes: Pi's close comes, the group does not end.
  const child = spawn(process.execPath, ['-e', "const fs=require('node:fs'); process.on('SIGTERM', () => {}); fs.writeFileSync(process.env.FAKE_CHILD_PID, String(process.pid)); process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.once('message', () => { child.disconnect(); emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial ' } }); });
  setInterval(() => {}, 1000);
} else if (mode === 'ticking') {
  // A run that keeps writing (tool progress), then finishes.
  let n = 0; const tick = setInterval(() => { emit({ type: 'tool_execution_update', toolCallId: 't', toolName: 'bash', partialResult: { content: [] } }); if (++n === 8) { clearInterval(tick); done(); } }, 100);
} else if (mode === 'tool-errors') {
  start('e1', 'bash'); emit({ type: 'tool_execution_end', toolCallId: 'e1', toolName: 'bash', isError: true, result: { content: [{ type: 'text', text: 'stderr one' }] } });
  start('e2', 'bash'); emit({ type: 'tool_execution_end', toolCallId: 'e2', toolName: 'bash', result: { isError: false, content: [{ type: 'text', text: 'stdout two' }] } });
  start('e3', 'bash'); end('e3', 'bash');
  done();
} else if (mode === 'model-fallback') {
  if (model === 'fake/override') emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'provider unavailable', usage: { input: 0, output: 0 } } });
  else done();
} else if (mode === 'model-aborted') {
  if (model === 'fake/override') emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'aborted', errorMessage: 'Request aborted: process memory limit exceeded (hard watermark)', usage: { input: 0, output: 0 } } });
  else done();
} else if (mode === 'model-failure-after-tool') {
  if (model === 'fake/override') {
    start('already-worked', 'edit');
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'provider unavailable', usage: { input: 1, output: 0 } } });
  } else done();
} else if (mode === 'deterministic-failure-after-tool') {
  if (model === 'fake/override') {
    start('already-read', 'read');
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'invalid session configuration', usage: { input: 1, output: 0 } } });
  } else done();
}
`);
  chmodSync(fakePiPath, 0o755);
}

async function waitForProcessExit(pid, timeoutMs = 1_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`process ${pid} survived bounded group cleanup`);
}

function options(tmp, env = {}, watchdog = undefined) {
  return {
    model: 'fake/model', tools: 'read,grep', thinking: 'off', appendSystemPrompt: 'fake system',
    sessionFile: join(tmp, 'session.jsonl'), prompt: 'prompt',
    env: { ...env, PATH: `${tmp}:${process.env.PATH ?? ''}` },
    ...(watchdog ? { toolWatchdog: watchdog } : {}),
  };
}

test('spawnPiAgent sends the prompt through stdin instead of an unsupported -- separator', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-spawn-'));
  try {
    const capturePath = join(tmp, 'capture.json');
    createFakePi(tmp, capturePath);
    const prompt = '-- this prompt starts like a CLI option and must still be user input';
    const result = await spawnPiAgent({ ...options(tmp, { FAKE_PI_CAPTURE: capturePath }), prompt, extensions: ['damage-control.ts', 'delegate.ts'], resume: true });
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'FAKE OK');
    const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
    assert.equal(capture.stdin, prompt);
    assert.ok(!capture.argv.includes('--'), 'pi does not accept a standalone -- option separator');
    assert.ok(!capture.argv.includes(prompt), 'prompt should not be passed as an argv option/positional');
    assert.deepEqual(withoutContextAdapter(capture.argv), ['--mode', 'json', '-p', '--no-extensions', '-e', 'damage-control.ts', '-e', 'delegate.ts', '--model', 'fake/model', '--tools', 'read,grep', '--thinking', 'off', '--append-system-prompt', 'fake system', '--session', join(tmp, 'session.jsonl'), '-c']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('spawnPiAgent emits a replacement research policy without inherited skills or context files', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-research-policy-'));
  try {
    const capturePath = join(tmp, 'capture.json');
    createFakePi(tmp, capturePath);
    const replacement = '# Read-only Research Helper\nWorking directory: /repo\nCite path:line.';
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_CAPTURE: capturePath }),
      tools: 'read,grep,find,ls',
      systemPrompt: replacement,
      noSkills: true,
      noContextFiles: true,
      extensions: ['damage-control.ts'],
      resume: true,
    });
    assert.equal(result.exitCode, 0);
    const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
    assert.deepEqual(withoutContextAdapter(capture.argv), ['--mode', 'json', '-p', '--no-extensions', '--no-skills', '--no-context-files', '-e', 'damage-control.ts', '--model', 'fake/model', '--tools', 'read,grep,find,ls', '--thinking', 'off', '--system-prompt', replacement, '--session', join(tmp, 'session.jsonl'), '-c']);
    assert.ok(!capture.argv.includes('--append-system-prompt'));
    assert.ok(!capture.argv.includes('edit'));
    assert.ok(!capture.argv.includes('write'));
    assert.ok(!capture.argv.includes('bash'));
    assert.ok(!capture.argv.includes('delegate'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('overridden model falls back once on a pre-work assistant error', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-model-fallback-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const notices = [];
    const result = await spawnPiAgentWithModelFallback(
      { ...options(tmp, { FAKE_PI_MODE: 'model-fallback', FAKE_PI_ATTEMPTS: attempts }), model: 'fake/override' },
      'fake/original',
      { onModelFallback: notice => notices.push(notice) },
    );

    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'FAKE OK');
    assert.equal(result.modelUsed, 'fake/original');
    assert.deepEqual(result.modelFallback, {
      from: 'fake/override', to: 'fake/original', reason: 'provider unavailable',
    });
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override', 'fake/original']);
    assert.deepEqual(notices, [result.modelFallback]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('overridden model falls back once on a pre-work aborted request', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-model-aborted-fallback-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const result = await spawnPiAgentWithModelFallback(
      { ...options(tmp, { FAKE_PI_MODE: 'model-aborted', FAKE_PI_ATTEMPTS: attempts }), model: 'fake/override' },
      'fake/original',
    );

    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'FAKE OK');
    assert.equal(result.modelUsed, 'fake/original');
    assert.deepEqual(result.modelFallback, {
      from: 'fake/override',
      to: 'fake/original',
      reason: 'Request aborted: process memory limit exceeded (hard watermark)',
    });
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override', 'fake/original']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('overridden model does not fall back after any tool call has started', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-model-no-fallback-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const result = await spawnPiAgentWithModelFallback(
      { ...options(tmp, { FAKE_PI_MODE: 'model-failure-after-tool', FAKE_PI_ATTEMPTS: attempts }), model: 'fake/override' },
      'fake/original',
    );

    assert.equal(result.exitCode, 1, 'assistant stopReason:error is a failed run even when Pi exits 0');
    assert.equal(result.modelUsed, 'fake/override');
    assert.equal(result.modelFallback, undefined);
    assert.equal(result.assistantError, 'provider unavailable');
    assert.equal(result.toolCallsStarted, 1);
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a read-only child falls back once on a provider failure that hit mid-run', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-midrun-fallback-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const notices = [];
    const result = await spawnPiAgentWithModelFallback(
      { ...options(tmp, { FAKE_PI_MODE: 'model-failure-after-tool', FAKE_PI_ATTEMPTS: attempts }), model: 'fake/override' },
      'fake/original',
      { onModelFallback: notice => notices.push(notice) },
      { midRun: true },
    );

    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'FAKE OK');
    assert.equal(result.modelUsed, 'fake/original');
    assert.deepEqual(result.modelFallback, {
      from: 'fake/override', to: 'fake/original', reason: 'provider unavailable',
    });
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override', 'fake/original']);
    assert.deepEqual(notices, [result.modelFallback]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a read-only child does not fallback for a deterministic mid-run failure', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-midrun-deterministic-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const result = await spawnPiAgentWithModelFallback(
      { ...options(tmp, { FAKE_PI_MODE: 'deterministic-failure-after-tool', FAKE_PI_ATTEMPTS: attempts }), model: 'fake/override' },
      'fake/original',
      {},
      { midRun: true },
    );

    assert.equal(result.exitCode, 1);
    assert.equal(result.modelFallback, undefined);
    assert.equal(result.assistantError, 'invalid session configuration');
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a mid-run fallback still refuses to retry a terminated run', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-midrun-terminated-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    const result = await spawnPiAgentWithModelFallback(
      {
        ...options(tmp, { FAKE_PI_MODE: 'each-read-only-tool', FAKE_PI_TOOL_NAME: 'read', FAKE_PI_ATTEMPTS: attempts }, { timeoutMs: 20, termGraceMs: 10, settleGraceMs: 20 }),
        model: 'fake/override',
      },
      'fake/original',
      {},
      { midRun: true },
    );

    // A watchdog kill is a verdict on the work, not a provider outage.
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.modelFallback, undefined);
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('watchdog supervises every read-only research tool name', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-all-tools-'));
  try {
    createFakePi(tmp);
    for (const toolName of ['read', 'grep', 'find', 'ls']) {
      const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'each-read-only-tool', FAKE_PI_TOOL_NAME: toolName }, { timeoutMs: 20, termGraceMs: 10, settleGraceMs: 20 }));
      assert.equal(result.termination?.reason, 'tool_timeout');
      assert.equal(result.termination?.tool?.toolName, toolName);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('watchdog independently clears completed calls and duplicate starts never extend a hanging call', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-watchdog-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'parallel' }, { timeoutMs: 45, termGraceMs: 20, settleGraceMs: 20 }));
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.termination?.tool?.toolCallId, 'hanging');
    assert.equal(result.termination?.tool?.toolName, 'read');
    assert.equal(typeof result.termination?.confirmed, 'boolean', 'bounded settlement reports confirmation state');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('watchdog does not impose a whole-agent deadline when no tool is active', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-long-activity-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'long-activity' }, { timeoutMs: 20, termGraceMs: 10, settleGraceMs: 10 }));
    assert.equal(result.exitCode, 0);
    assert.equal(result.termination, undefined);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('watchdog escalates stubborn processes and settles within a bounded grace period', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-stubborn-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'stubborn' }, { timeoutMs: 20, termGraceMs: 20, settleGraceMs: 20 }));
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.termination?.escalated, true);
    assert.equal(typeof result.termination?.confirmed, 'boolean', 'final timer may settle before close and reports that fact');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('final settlement resolves without close and reports unconfirmed termination', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-close-never-'));
  let orphanPid;
  try {
    const childPidPath = join(tmp, 'orphan.pid');
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'close-never', FAKE_CHILD_PID: childPidPath }, { timeoutMs: 20, termGraceMs: 20, settleGraceMs: 20 }));
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.termination?.escalated, true);
    assert.equal(result.termination?.confirmed, false);
    orphanPid = Number(readFileSync(childPidPath, 'utf8'));
  } finally {
    if (orphanPid) try { process.kill(orphanPid, 'SIGKILL'); } catch {}
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('owned group cleanup kills a descendant after its leader exits first', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-leader-exits-'));
  try {
    const childPidPath = join(tmp, 'child.pid');
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'leader-exits-first', FAKE_CHILD_PID: childPidPath }, { timeoutMs: 35, termGraceMs: 20, settleGraceMs: 20 }));
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.ok(existsSync(childPidPath));
    const pid = Number(readFileSync(childPidPath, 'utf8'));
    await waitForProcessExit(pid);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('watchdog escalates through an owned group to kill stubborn descendants', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-stubborn-descendant-'));
  try {
    const childPidPath = join(tmp, 'child.pid');
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'stubborn-descendant', FAKE_CHILD_PID: childPidPath }, { timeoutMs: 20, termGraceMs: 20, settleGraceMs: 20 }));
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.termination?.escalated, true);
    const pid = Number(readFileSync(childPidPath, 'utf8'));
    await waitForProcessExit(pid);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('tool timeout wins a later cancellation lifecycle race', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-timeout-race-'));
  try {
    createFakePi(tmp);
    const controller = new AbortController();
    const pending = spawnPiAgent(
      { ...options(tmp, { FAKE_PI_MODE: 'cancel' }, { timeoutMs: 20, termGraceMs: 30, settleGraceMs: 30 }), signal: controller.signal },
      { onToolStart: () => setTimeout(() => controller.abort(), 40) },
    );
    const result = await pending;
    assert.equal(result.termination?.reason, 'tool_timeout');
    assert.equal(result.termination?.tool?.toolCallId, 'cancelled');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('caller cancellation uses bounded cleanup and remains distinct from tool timeout', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-cancel-'));
  try {
    createFakePi(tmp);
    const controller = new AbortController();
    const pending = spawnPiAgent({ ...options(tmp, { FAKE_PI_MODE: 'cancel' }, { timeoutMs: 200, termGraceMs: 20, settleGraceMs: 20 }), signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    const result = await pending;
    assert.equal(result.termination?.reason, 'cancelled');
    assert.equal(result.termination?.tool, undefined);
    assert.equal(result.termination?.confirmed, true);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('turn deadline terminates a hanging run even when no watched tool is active', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-turn-deadline-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      turnDeadlineMs: 400,
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    });
    assert.equal(result.termination?.reason, 'turn_timeout');
    assert.equal(result.termination?.tool, undefined);
    assert.equal(result.output, 'partial ');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('turn deadline leaves a fast normal exit untouched', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-turn-fast-'));
  try {
    const capture = join(tmp, 'capture.json');
    createFakePi(tmp, capture);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'normal', FAKE_PI_CAPTURE: capture }),
      turnDeadlineMs: 5_000,
    });
    assert.equal(result.termination, undefined);
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, 'FAKE OK');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('tool timeout wins classification when it fires before the turn deadline', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-turn-race-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'cancel' }, { timeoutMs: 20, termGraceMs: 30, settleGraceMs: 30 }),
      turnDeadlineMs: 2_000,
    });
    assert.equal(result.termination?.reason, 'tool_timeout');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// ── The watchdog's silence rule (PHILOSOPHY.md, 2026-11-30) ─────────────────

test('the silence rule stops a run that writes nothing for the threshold, and says how long it was quiet', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      silence: { ms: 300, keys: ['silent-agent'] },
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    });
    assert.equal(result.termination?.reason, 'silence_timeout');
    assert.ok(result.termination.silence.quietMs >= 300, JSON.stringify(result.termination));
    assert.equal(result.termination.silence.thresholdMs, 300);
    assert.equal(result.output, 'partial ');
    // The stopped child owned its group and left no process in it (goal-retry.ts).
    assert.deepEqual([result.lifecycle.closeSeen, result.lifecycle.groupGone], [true, true]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a descendant that outlives the stopped leader leaves the process tree unended, though close was seen', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-survivor-'));
  const childPidPath = join(tmp, 'child.pid');
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'silent-with-survivor', FAKE_CHILD_PID: childPidPath }),
      silence: { ms: 300, keys: ['survivor-agent'] },
      toolWatchdog: { timeoutMs: null, termGraceMs: 2_000, settleGraceMs: 20 },
    });
    assert.equal(result.termination?.reason, 'silence_timeout');
    assert.equal(result.lifecycle.closeSeen, true);
    assert.equal(result.lifecycle.groupGone, false);
  } finally {
    try { process.kill(Number(readFileSync(childPidPath, 'utf8')), 'SIGKILL'); } catch {}
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('a child that does not own a process group carries no claim about its process tree', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-no-group-'));
  try {
    createFakePi(tmp);
    const result = await spawnPiAgent(options(tmp, { FAKE_PI_MODE: 'long-activity' }));
    assert.equal(result.lifecycle.closeSeen, true);
    assert.equal('groupGone' in result.lifecycle, false);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a run that keeps writing is never stopped for time, however long it runs', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-ticking-'));
  try {
    createFakePi(tmp);
    // 800 ms of work against a 300 ms threshold: every line is activity.
    const result = await spawnPiAgent({ ...options(tmp, { FAKE_PI_MODE: 'ticking' }), silence: { ms: 300, keys: ['ticking-agent'] } });
    assert.equal(result.termination, undefined);
    assert.equal(result.output, 'FAKE OK');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a hold held by another process (a delegate parent mirrors it) stops the clock; every chunk reports activity', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-held-'));
  try {
    createFakePi(tmp);
    let held = true, activity = 0;
    setTimeout(() => { held = false; }, 900);
    const startedAt = Date.now();
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      silence: { ms: 300, keys: [], held: () => held },
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    }, { onActivity: () => { activity++; } });
    assert.equal(result.termination?.reason, 'silence_timeout');
    assert.ok(Date.now() - startedAt >= 1_100, 'not stopped while held');
    assert.ok(activity > 0, 'the partial output counted as activity');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a human approval wait stops the clock; it restarts when the human answers', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-human-'));
  try {
    createFakePi(tmp);
    const release = holdForHuman('waiting-agent');
    let releasedAt = 0;
    setTimeout(() => { releasedAt = Date.now(); release(); }, 900);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      silence: { ms: 300, keys: ['waiting-agent', 'dispatch-x'] },
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    });
    const stoppedAt = Date.now();
    assert.equal(result.termination?.reason, 'silence_timeout');
    assert.ok(releasedAt > 0 && stoppedAt - releasedAt >= 300, `stopped ${stoppedAt - releasedAt} ms after the answer`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("a delegated helper's activity keeps its silent parent alive", async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-silence-helper-'));
  try {
    createFakePi(tmp);
    const started = Date.now();
    let lastNote = 0;
    const helper = setInterval(() => { lastNote = Date.now(); noteActivity('dispatch-helper'); }, 100);
    setTimeout(() => clearInterval(helper), 800);
    const result = await spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      silence: { ms: 300, keys: ['parent-agent', 'dispatch-helper'] },
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    });
    clearInterval(helper);
    assert.equal(result.termination?.reason, 'silence_timeout');
    const stoppedAt = Date.now();
    assert.ok(stoppedAt - started >= 2 * 300, `alive past the threshold while the helper worked: ${stoppedAt - started} ms`);
    assert.ok(stoppedAt - lastNote >= 300 - 20, `stopped a threshold after the helper's last activity: ${stoppedAt - lastNote} ms`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('onControl terminate classifies an external drift stop and preserves partial output', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-drift-stop-'));
  try {
    createFakePi(tmp);
    let control;
    const resultPromise = spawnPiAgent({
      ...options(tmp, { FAKE_PI_MODE: 'hang-no-tool' }),
      toolWatchdog: { timeoutMs: null, termGraceMs: 20, settleGraceMs: 20 },
    }, {
      onControl: c => { control = c; },
      onTextDelta: () => setTimeout(() => control.terminate('drift_stop'), 30),
    });
    const result = await resultPromise;
    assert.equal(result.termination?.reason, 'drift_stop');
    assert.equal(result.output, 'partial ');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('onToolEnd surfaces complete result text, error flags, and measured duration', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-tool-errors-'));
  try {
    createFakePi(tmp);
    const seen = [];
    const result = await spawnPiAgent(
      options(tmp, { FAKE_PI_MODE: 'tool-errors' }),
      { onToolEnd: (tool, _id, isError, output, durationMs) => seen.push([tool, isError, output, durationMs]) },
    );
    assert.equal(result.exitCode, 0);
    assert.deepEqual(seen.map(([tool, isError, output]) => [tool, isError, output]), [
      ['bash', true, 'stderr one'], ['bash', false, 'stdout two'], ['bash', undefined, ''],
    ]);
    assert.ok(seen.every(([, , , durationMs]) => typeof durationMs === 'number' && durationMs >= 0));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
