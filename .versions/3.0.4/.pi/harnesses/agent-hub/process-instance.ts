import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Which process a pid names right now: boot identity plus process start time, so a
// recycled pid or a reboot never looks like the recorded owner. Null means the
// process is gone, a zombie, or cannot be identified; callers never read it as live.

function linuxInstance(pid: number): string | null {
	const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
	const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
	if (['Z', 'X'].includes(fields[0]) || !/^\d+$/.test(fields[19])) return null;
	return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() + ':' + fields[19];
}

/** Absolute system tools and a fixed locale: PATH and the user's environment cannot change the answer. */
function systemTool(path: string, args: string[]): string | null {
	const run = () => spawnSync(path, args, { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 });
	let result = run();
	// A failed or timed-out launch says nothing about the process; ps itself exits 1 for a missing pid.
	if (result.error || result.signal) result = run();
	return !result.error && result.status === 0 ? result.stdout.trim() : null;
}

let darwinBoot: string | null | undefined;

/** `ps -o stat=,lstart=` output to a start time. macOS reports whole seconds. */
export function parseDarwinStart(output: string): string | null {
	const match = /^(\S+)\s+\w{3} (\w{3})\s+(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/.exec(output.trim());
	if (!match || match[1].startsWith('Z')) return null;
	const at = Date.parse(`${match[3]} ${match[2]} ${match[5]} ${match[4]} UTC`);
	return Number.isFinite(at) ? String(at / 1000) : null;
}

function darwinInstance(pid: number): string | null {
	// Signal 0 answers the common "owner is gone" case without starting ps.
	try { process.kill(pid, 0); }
	catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM') return null; }
	darwinBoot ??= systemTool('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']);
	if (!darwinBoot || !/^[0-9A-F-]{36}$/i.test(darwinBoot)) return null;
	const start = parseDarwinStart(systemTool('/bin/ps', ['-o', 'stat=,lstart=', '-p', String(pid)]) ?? '');
	return start && `${darwinBoot}:${start}`;
}

export function processInstance(pid: number): string | null {
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	try { return process.platform === 'darwin' ? darwinInstance(pid) : linuxInstance(pid); }
	catch { return null; }
}
