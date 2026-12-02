import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectHubBackend, type DurablePlatform } from './hub-backend.ts';

const linux: DurablePlatform = { procfs: () => true, sandbox: () => true };
const noSandbox: DurablePlatform = { procfs: () => true, sandbox: () => false };
const other: DurablePlatform = { procfs: () => false, sandbox: () => { throw Error('sandbox is not probed without procfs'); } };
const select = (args: string[], platform = linux, env: NodeJS.ProcessEnv = {}) => selectHubBackend(args, true, env, platform);

test('a new Hub is Durable by default only where every local Durable role can run', () => {
	assert.deepEqual(select([]), { durable: true, forwarded: [] });
	assert.equal(select([], other).durable, false);
	assert.match(select([], other).notice!, /Legacy Hub backend.*Linux/);
	assert.equal(select([], noSandbox).durable, false);
	assert.match(select([], noSandbox).notice!, /bwrap/);
});

test('an explicit Durable request is honoured or refused, never replaced by Legacy', () => {
	assert.deepEqual(select(['--hub-backend', 'durable', '--model', 'x']), { durable: true, forwarded: ['--model', 'x'] });
	assert.equal(select(['--hub-backend=durable'], noSandbox).durable, true);
	assert.throws(() => select(['--hub-backend', 'durable'], other), /requires Linux/);
	assert.throws(() => select(['--hub-durable-session', 'id'], other), /requires Linux/);
	assert.throws(() => select(['--hub-backend', 'durable', '--no-session']), /use --hub-backend legacy/);
	assert.throws(() => select(['--hub-durable-session', 'id', '--api-key=k']), /use --hub-backend legacy/);
});

test('launch flags that worked before Durable keep starting a Legacy Hub', () => {
	for (const args of [['--no-session'], ['--api-key', 'k'], ['--api-key=k']]) {
		const selected = select(args);
		assert.equal(selected.durable, false);
		assert.deepEqual(selected.forwarded, args);
		assert.match(selected.notice!, /no Durable session/);
	}
	for (const args of [['--continue'], ['-c'], ['--resume'], ['--session', 's'], ['--fork=s']]) {
		assert.deepEqual(select(args, other), { durable: false, forwarded: args });
	}
	assert.deepEqual(select(['--hub-backend', 'legacy'], other), { durable: false, forwarded: [] });
});

test('contradictory or repeated choices are refused before launch', () => {
	assert.throws(() => select(['--hub-backend', 'bogus']), /durable or legacy/);
	assert.throws(() => select(['--hub-backend', 'legacy', '--hub-backend', 'durable']), /only once/);
	assert.throws(() => select(['--hub-backend', 'legacy', '--hub-durable-session', 'id']), /Do not mix/);
	assert.throws(() => select(['--continue', '--hub-durable-session', 'id']), /Do not mix/);
	assert.throws(() => select(['--continue', '--hub-backend', 'durable']), /cannot be promoted/);
});

test('the disable switch selects Legacy for new Hubs and still permits attachment', () => {
	const env = { AGENT_FLEET_DURABLE_ENABLED: '0' };
	assert.deepEqual(select([], linux, env), { durable: false, forwarded: [] });
	assert.throws(() => select(['--hub-backend', 'durable'], linux, env), /disabled/);
	assert.equal(select(['--hub-durable-session', 'id'], linux, env).durable, true);
});

test('a non-Hub session never parses the Hub backend flag', () => {
	assert.deepEqual(selectHubBackend(['--hub-backend', 'durable'], false, {}, other), { durable: false, forwarded: ['--hub-backend', 'durable'] });
});
