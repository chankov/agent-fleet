import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostPlatform, selectHubBackend, type DurablePlatform } from './hub-backend.ts';

const linux: DurablePlatform = { host: () => true, sandbox: () => true, sandboxName: 'bwrap' };
const noSandbox: DurablePlatform = { ...linux, sandbox: () => false };
const other: DurablePlatform = { ...linux, host: () => false, sandbox: () => { throw Error('sandbox is not probed on an unsupported host'); } };
const select = (args: string[], platform = linux, env: NodeJS.ProcessEnv = {}) => selectHubBackend(args, true, env, platform);

test('a Hub is always a Durable session', () => {
	assert.deepEqual(select([]), { durable: true, forwarded: [] });
	assert.deepEqual(select(['--hub-backend', 'durable', '--model', 'x']), { durable: true, forwarded: ['--model', 'x'] });
	assert.deepEqual(select(['--hub-backend=durable', '--fleet-session', 'id']), { durable: true, forwarded: ['--fleet-session', 'id'] });
});

test('without the sandbox the Hub still starts and says what is refused', () => {
	const selected = select([], noSandbox);
	assert.equal(selected.durable, true);
	assert.match(selected.notice!, /bwrap.*inspection.*without bash.*editors.*checks/);
	assert.match(select([], { ...noSandbox, sandboxName: 'sandbox-exec' }).notice!, /No working sandbox-exec.*Restore sandbox-exec/);
});

test('a launch Durable cannot serve is refused with its reason, never started another way', () => {
	assert.throws(() => select([], other), /requires Linux .* or macOS/);
	assert.throws(() => select(['--fleet-session', 'id'], other), /requires Linux .* or macOS/);
	for (const args of [['--no-session'], ['--api-key', 'k'], ['--api-key=k']]) assert.throws(() => select(args), /persistent session and configured Pi credentials/);
	for (const args of [['--continue'], ['-c'], ['--resume'], ['--session', 's'], ['--fork=s'], ['--continue', '--fleet-session', 'id']]) assert.throws(() => select(args), /--fleet-session <id>/);
});

test('the removed Legacy backend is refused by name', () => {
	assert.throws(() => select(['--hub-backend', 'legacy']), /Legacy Hub backend was removed/);
	assert.throws(() => select(['--hub-backend', 'bogus']), /accepts only durable/);
	assert.throws(() => select(['--hub-backend', 'durable', '--hub-backend', 'durable']), /only once/);
});

test('the disable switch refuses new Hubs and still permits attachment', () => {
	const env = { AGENT_FLEET_DURABLE_ENABLED: '0' };
	assert.throws(() => select([], linux, env), /New Hub sessions are disabled/);
	assert.equal(select(['--fleet-session', 'id'], linux, env).durable, true);
});

test('a non-Hub session never parses the Hub backend flag', () => {
	assert.deepEqual(selectHubBackend(['--hub-backend', 'legacy'], false, {}, other), { durable: false, forwarded: ['--hub-backend', 'legacy'] });
});

test('the real probe admits a Linux or macOS host', { skip: !['linux', 'darwin'].includes(process.platform) }, () => {
	assert.equal(hostPlatform.host(), true);
	assert.equal(hostPlatform.sandboxName, process.platform === 'darwin' ? 'sandbox-exec' : 'bwrap');
});
