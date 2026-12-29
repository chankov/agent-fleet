import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PARENT_PID_ENV, parentWatchEnv } from './child-parent-watch.ts';
import { processInstance } from './process-instance.ts';

const module = JSON.stringify(new URL('./child-parent-watch.ts', import.meta.url).href);

test('only macOS children carry the parent watch; bubblewrap already ends them on Linux', () => {
	assert.deepEqual(parentWatchEnv('linux'), {});
	assert.deepEqual(parentWatchEnv('darwin'), { [PARENT_PID_ENV]: String(process.pid) });
});

test('a watched agent and its tools end when the Hub is killed', { skip: !['linux', 'darwin'].includes(process.platform), timeout: 30_000 }, async t => {
	const agent = `import { spawn } from 'node:child_process';
const { watchParent, PARENT_PID_ENV } = await import(${module}); watchParent(50);
const tool = spawn('sleep', ['60'], { stdio: 'ignore' });
console.log(JSON.stringify({ agent: process.pid, tool: tool.pid, leaked: process.env[PARENT_PID_ENV] ?? null }));
setInterval(() => {}, 1000);`;
	const hub = spawn(process.execPath, ['--input-type=module', '-e', `import { spawn } from 'node:child_process';
spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(agent)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'],
	env: { ...process.env, ${PARENT_PID_ENV}: String(process.pid) } });
setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
	const [line] = await once(hub.stdout!, 'data');
	const pids = JSON.parse(String(line)) as { agent: number; tool: number; leaked: string | null };
	t.after(() => { for (const pid of [pids.agent, pids.tool]) try { process.kill(pid, 'SIGKILL'); } catch {} });
	assert.equal(pids.leaked, null);
	await delay(200);
	assert.ok(processInstance(pids.agent), 'a live Hub keeps its agent');
	hub.kill('SIGKILL');
	for (let i = 0; i < 100 && (processInstance(pids.agent) || processInstance(pids.tool)); i++) await delay(50);
	assert.equal(processInstance(pids.agent), null);
	assert.equal(processInstance(pids.tool), null);
});
