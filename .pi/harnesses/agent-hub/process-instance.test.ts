import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { parseDarwinStart, processInstance } from './process-instance.ts';

test('a process instance is stable while the process lives and gone after it exits', { skip: !['linux', 'darwin'].includes(process.platform) }, async () => {
	const own = processInstance(process.pid);
	assert.match(own!, /^[0-9a-f-]{36}:\d+$/i);
	assert.equal(processInstance(process.pid), own);
	const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
	await once(child, 'spawn');
	const instance = processInstance(child.pid!);
	assert.ok(instance);
	assert.equal(instance.split(':')[0], own!.split(':')[0], 'one boot');
	child.kill('SIGKILL');
	await once(child, 'exit');
	assert.equal(processInstance(child.pid!), null);
});

test('an invalid pid never names a process', () => {
	for (const pid of [0, -1, 1.5, NaN, 999_999_999]) assert.equal(processInstance(pid), null);
});

test('ps output maps to a start time; zombies and unknown output do not', () => {
	assert.equal(parseDarwinStart('S    Tue Dec 29 14:30:36 2026    \n'), String(Date.UTC(2026, 11, 29, 14, 30, 36) / 1000));
	assert.equal(parseDarwinStart('Ss+  Sat Jan  2 04:05:06 2027'), String(Date.UTC(2027, 0, 2, 4, 5, 6) / 1000));
	for (const output of ['', 'Z    Tue Dec 29 14:30:36 2026', 'S    29/12/2026 14:30:36']) assert.equal(parseDarwinStart(output), null);
});
