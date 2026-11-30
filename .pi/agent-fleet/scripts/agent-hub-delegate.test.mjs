import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import registerDelegate from '../../../.pi/harnesses/agent-hub/delegate.ts';

function createFakePi(tmp) {
  const path = join(tmp, 'pi');
  writeFileSync(path, `#!/usr/bin/env node
const fs = require('node:fs');
const mode = process.env.FAKE_PI_MODE;
const event = e => process.stdout.write(JSON.stringify(e) + '\\n');
const modelIndex = process.argv.indexOf('--model');
const model = modelIndex >= 0 ? process.argv[modelIndex + 1] : '';
if (process.env.FAKE_PI_ATTEMPTS) fs.appendFileSync(process.env.FAKE_PI_ATTEMPTS, model + '\\n');
if (process.env.FAKE_PI_ARGS) fs.writeFileSync(process.env.FAKE_PI_ARGS, JSON.stringify(process.argv));
if (mode === 'model-fallback' && model === 'fake/override') {
  event({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'override unavailable', usage: { input: 0, output: 0 } } });
} else if (mode === 'model-fallback') {
  event({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'DIGEST:\\nfallback worked' } });
} else if (mode === 'hang') {
  event({ type: 'tool_execution_start', toolCallId: 'nested-read', toolName: 'read', args: { path: '/disk/nested' } });
  setInterval(() => {}, 1000);
} else if (mode === 'finish') {
  event({ type: 'tool_execution_start', toolCallId: 'nested-read', toolName: 'read', args: { path: '/disk/nested' } });
  setTimeout(() => { event({ type: 'tool_execution_end', toolCallId: 'nested-read', toolName: 'read' }); event({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'finished' } }); }, 60);
} else if (mode === 'cancel') {
  event({ type: 'tool_execution_start', toolCallId: 'nested-read', toolName: 'read', args: { path: '/disk/nested' } });
  setInterval(() => {}, 1000);
}
`);
  chmodSync(path, 0o755);
}

function delegateTool(tmp, timeoutMs, extraConfig = {}) {
  let tool;
  process.env.AGENT_HUB_DELEGATE_CONFIG = JSON.stringify({
    persona: 'builder', tag: 'root', roles: { recon: { model: 'fake/model' } },
    depth: 1, callBudget: 4, remainingSpawns: 4, parentTools: 'read,grep,find,ls',
    personaPrompt: '', eventDir: join(tmp, 'events'), delegateExt: join(tmp, 'delegate.ts'),
    reconSearchTimeoutMs: timeoutMs, cwd: tmp, ...extraConfig,
  });
  registerDelegate({ registerTool(def) { tool = def; } });
  assert.ok(tool, 'delegate extension must register its runtime tool');
  return tool;
}

async function withEnv(values, fn) {
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return await fn(); }
  finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('nested delegate runtime returns tool_timeout metadata and leaves running lifecycle', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-timeout-'));
  try {
    createFakePi(tmp);
    await withEnv({ PATH: `${tmp}:${process.env.PATH ?? ''}`, FAKE_PI_MODE: 'hang' }, async () => {
      const tool = delegateTool(tmp, 20);
      const result = await tool.execute('call-1', { role: 'recon', instruction: 'search' }, undefined, () => {});
      assert.equal(result.details.status, 'tool_timeout');
      assert.equal(result.details.termination.reason, 'tool_timeout');
      assert.equal(result.details.termination.tool.toolCallId, 'nested-read');
      assert.match(result.content[0].text, /tool_timeout/);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('nested delegate preserves off/null instead of restoring the watchdog default', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-off-'));
  try {
    createFakePi(tmp);
    await withEnv({ PATH: `${tmp}:${process.env.PATH ?? ''}`, FAKE_PI_MODE: 'finish' }, async () => {
      const tool = delegateTool(tmp, null);
      const result = await tool.execute('call-2', { role: 'recon', instruction: 'search' }, undefined, () => {});
      assert.equal(result.details.status, 'done');
      assert.equal(result.details.termination, undefined);
      assert.match(result.content[0].text, /done/);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('nested delegate handoff renders configured policy index-first exactly once', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-policy-'));
  try {
    createFakePi(tmp);
    const argsPath = join(tmp, 'args.json');
    await withEnv({ PATH: `${tmp}:${process.env.PATH ?? ''}`, FAKE_PI_MODE: 'finish', FAKE_PI_ARGS: argsPath }, async () => {
      const tool = delegateTool(tmp, null, { projectPolicy: { rulesPaths: ['.ai/rules'], docsPaths: ['docs/README.md'] } });
      const result = await tool.execute('call-policy', { role: 'recon', instruction: 'inspect' }, undefined, () => {});
      assert.equal(result.details.status, 'done');
      const args = JSON.parse(readFileSync(argsPath, 'utf8'));
      const prompt = args.join('\n');
      assert.match(prompt, /## Project rules[\s\S]*\.ai\/rules/);
      assert.match(prompt, /Resolve them index-first/);
      assert.match(prompt, /## Project docs[\s\S]*docs\/README\.md/);
      assert.equal((prompt.match(/## Project rules/g) ?? []).length, 1);
      assert.equal((prompt.match(/## Project docs/g) ?? []).length, 1);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('nested delegate propagates caller cancellation distinctly from tool_timeout', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-cancel-'));
  try {
    createFakePi(tmp);
    await withEnv({ PATH: `${tmp}:${process.env.PATH ?? ''}`, FAKE_PI_MODE: 'cancel' }, async () => {
      const tool = delegateTool(tmp, 1_000);
      const controller = new AbortController();
      const pending = tool.execute('call-3', { role: 'recon', instruction: 'search' }, controller.signal, () => {});
      setTimeout(() => controller.abort(), 30);
      const result = await pending;
      assert.equal(result.details.status, 'cancelled');
      assert.equal(result.details.termination.reason, 'cancelled');
      assert.match(result.content[0].text, /cancelled/);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('nested delegate retries an overridden role on its original persona model', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-fallback-'));
  try {
    createFakePi(tmp);
    const attempts = join(tmp, 'attempts.txt');
    await withEnv({
      PATH: `${tmp}:${process.env.PATH ?? ''}`,
      FAKE_PI_MODE: 'model-fallback',
      FAKE_PI_ATTEMPTS: attempts,
    }, async () => {
      const tool = delegateTool(tmp, null, {
        roles: { recon: { model: 'fake/override', fallbackModel: 'fake/original' } },
      });
      const result = await tool.execute('call-fallback', { role: 'recon', instruction: 'search' }, undefined, () => {});

      assert.equal(result.details.status, 'done');
      assert.equal(result.details.model, 'fake/original');
      assert.deepEqual(result.details.fallback, {
        from: 'fake/override', to: 'fake/original', reason: 'override unavailable',
      });
      assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['fake/override', 'fake/original']);
      assert.match(result.content[0].text, /retried once with original fake\/original/);
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a hung nested delegate has no deadline of its own: stopping its parent stops it', async () => {
  // The Hub's silence rule stops the silent specialist; the specialist's abort reaches the delegate's child.
  const tmp = mkdtempSync(join(tmpdir(), 'agent-hub-delegate-turn-'));
  try {
    createFakePi(tmp);
    await withEnv({ PATH: `${tmp}:${process.env.PATH ?? ''}`, FAKE_PI_MODE: 'hang' }, async () => {
      const tool = delegateTool(tmp, null, { turnDeadlineMs: 400 });
      const parent = new AbortController();
      const started = Date.now();
      setTimeout(() => parent.abort(), 600);
      const result = await tool.execute('call-turn', { role: 'recon', instruction: 'search' }, parent.signal, () => {});
      assert.ok(Date.now() - started >= 600, 'a legacy turnDeadlineMs in the config is ignored');
      assert.equal(result.details.termination.reason, 'cancelled');
    });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
