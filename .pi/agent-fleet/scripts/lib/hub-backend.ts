// How a Hub session starts. The Hub runs on the Durable backend only; this refuses,
// with the reason, every launch Durable cannot serve. Pure: the launcher supplies the
// environment and the platform probes, so every rule here is testable.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

export interface HubBackendSelection {
	/** True for a Hub session; false for any other Pi session this launcher starts. */
	durable: boolean;
	/** Launcher arguments without --hub-backend. */
	forwarded: string[];
	/** A limitation of this start, shown once on stderr. */
	notice?: string;
}

export interface DurablePlatform {
	/** Durable owner identity and pinned role reads: procfs on Linux; ps, sysctl and /.vol on macOS. */
	host(): boolean;
	/** Editors, reviewer shells and active checks require the write sandbox: bwrap on Linux, Seatbelt on macOS. */
	sandbox(): boolean;
	/** The sandbox to name when it does not work. */
	sandboxName: string;
}

const darwin = process.platform === 'darwin';

function hostSupported(): boolean {
	if (!['x64', 'arm64'].includes(process.arch)) return false;
	if (!darwin) return process.platform === 'linux' && existsSync('/proc/self/stat');
	const { dev, ino } = statSync('/', { bigint: true });
	return ['/bin/ps', '/usr/sbin/sysctl', `/.vol/${dev}/${ino}/.`].every(path => existsSync(path));
}

export const hostPlatform: DurablePlatform = {
	host: hostSupported,
	sandboxName: darwin ? 'sandbox-exec' : 'bwrap',
	sandbox: () => {
		const [command, args] = darwin ? ['sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']]
			: ['bwrap', ['--die-with-parent', '--ro-bind', '/', '/', '--', 'true']] as const;
		try { return spawnSync(command, args, { stdio: 'ignore', timeout: 5_000 }).status === 0; }
		catch { return false; }
	},
};

const flag = (arg: string) => arg.split('=')[0];
const PI_HISTORY = ['--session', '--fork', '--session-id', '--continue', '-c', '--resume', '-r'];
const EPHEMERAL = ['--api-key', '--no-session'];

/**
 * A Hub is a Durable session or it does not start. `--hub-backend durable` is still
 * accepted, since it is the only backend; the removed `legacy` value is refused by name.
 */
export function selectHubBackend(options: readonly string[], hub: boolean, env: NodeJS.ProcessEnv, platform: DurablePlatform = hostPlatform): HubBackendSelection {
	let backend: string | undefined;
	const forwarded: string[] = [];
	for (let i = 0; i < options.length; i++) {
		const arg = options[i]!;
		if (hub && (arg === '--hub-backend' || arg.startsWith('--hub-backend='))) {
			if (backend !== undefined) throw Error('Specify --hub-backend only once');
			backend = arg === '--hub-backend' ? options[++i] : arg.slice('--hub-backend='.length);
			if (backend === 'legacy') throw Error('The Legacy Hub backend was removed; the Hub runs on the Durable backend only');
			if (backend !== 'durable') throw Error('--hub-backend accepts only durable');
		} else forwarded.push(arg);
	}
	if (!hub) return { durable: false, forwarded };
	const attach = forwarded.some(arg => flag(arg) === '--fleet-session');
	const history = forwarded.find(arg => PI_HISTORY.includes(flag(arg)));
	if (history) throw Error(`${flag(history)} reopens Pi session history, which a Hub does not have; continue a Hub session with --fleet-session <id> (the Hub prints the id when it starts and when it exits)`);
	const ephemeral = forwarded.find(arg => EPHEMERAL.includes(flag(arg)));
	if (ephemeral) throw Error(`The Hub needs a persistent session and configured Pi credentials, so it does not start with ${flag(ephemeral)}`);
	if (env.AGENT_FLEET_DURABLE_ENABLED === '0' && !attach) throw Error('New Hub sessions are disabled (AGENT_FLEET_DURABLE_ENABLED=0); attach to an existing one with --fleet-session <id>');
	if (!platform.host()) throw Error('The Hub requires Linux (x64 or arm64) with procfs, or macOS (x64 or arm64)');
	if (!platform.sandbox()) return { durable: true, forwarded, notice: `No working ${platform.sandboxName} sandbox. Ordinary inspection can run without bash. Restore ${platform.sandboxName} for editors, reviewer checks and profiles that require isolation.` };
	return { durable: true, forwarded };
}
