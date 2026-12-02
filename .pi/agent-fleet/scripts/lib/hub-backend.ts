// Which backend a new Hub session starts with. Pure: the launcher supplies the
// environment and the platform probes, so every rule here is testable.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface HubBackendSelection {
	durable: boolean;
	/** Launcher arguments without --hub-backend. */
	forwarded: string[];
	/** Why an unspecified backend became Legacy. Shown once on stderr. */
	notice?: string;
}

export interface DurablePlatform {
	/** Durable owner identity and descriptor-pinned role reads need Linux procfs. */
	procfs(): boolean;
	/** Local Durable reviewers and editors run only inside the bwrap sandbox. */
	sandbox(): boolean;
}

export const hostPlatform: DurablePlatform = {
	procfs: () => process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch) && existsSync('/proc/self/stat'),
	sandbox: () => {
		try { return spawnSync('bwrap', ['--die-with-parent', '--ro-bind', '/', '/', '--', 'true'], { stdio: 'ignore', timeout: 5_000 }).status === 0; }
		catch { return false; }
	},
};

const flag = (arg: string) => arg.split('=')[0];
const LEGACY_HISTORY = ['--session', '--fork', '--session-id', '--continue', '-c', '--resume', '-r'];
const EPHEMERAL = ['--api-key', '--no-session'];

/**
 * An explicit choice is honoured or refused, never silently replaced. Without
 * one, a new Hub is Durable only where Durable can run every local role;
 * otherwise it stays on Legacy, as before the Durable backend existed.
 */
export function selectHubBackend(options: readonly string[], hub: boolean, env: NodeJS.ProcessEnv, platform: DurablePlatform = hostPlatform): HubBackendSelection {
	let backend: string | undefined;
	const forwarded: string[] = [];
	for (let i = 0; i < options.length; i++) {
		const arg = options[i]!;
		if (hub && (arg === '--hub-backend' || arg.startsWith('--hub-backend='))) {
			if (backend !== undefined) throw Error('Specify --hub-backend only once');
			backend = arg === '--hub-backend' ? options[++i] : arg.slice('--hub-backend='.length);
			if (backend !== 'durable' && backend !== 'legacy') throw Error('--hub-backend must be durable or legacy');
		} else forwarded.push(arg);
	}
	if (!hub) return { durable: false, forwarded };
	const attach = forwarded.some(arg => flag(arg) === '--hub-durable-session');
	const legacyHistory = forwarded.some(arg => LEGACY_HISTORY.includes(flag(arg)));
	const ephemeral = forwarded.some(arg => EPHEMERAL.includes(flag(arg)));
	if (attach && (legacyHistory || backend === 'legacy')) throw Error('Do not mix Durable attachment with legacy Hub history');
	if (legacyHistory && backend === 'durable') throw Error('Legacy Pi history cannot be promoted to a Durable Hub session');
	const disabled = env.AGENT_FLEET_DURABLE_ENABLED === '0';
	if (disabled && backend === 'durable' && !attach) throw Error('New Durable assignments are disabled');
	if (backend === 'legacy' || legacyHistory || (disabled && !attach)) return { durable: false, forwarded };
	const requested = backend === 'durable' || attach;
	if (ephemeral) {
		if (requested) throw Error('Durable Hub requires persistent sessions and configured Pi credentials; for --no-session or --api-key use --hub-backend legacy');
		return { durable: false, forwarded, notice: 'using the Legacy Hub backend: --no-session and --api-key have no Durable session' };
	}
	if (!platform.procfs()) {
		if (requested) throw Error('Durable Hub requires Linux (x64 or arm64) with procfs; use --hub-backend legacy on this platform');
		return { durable: false, forwarded, notice: 'using the Legacy Hub backend: the Durable backend requires Linux (x64 or arm64) with procfs' };
	}
	// An explicit request may still run the Hub and researchers; reviewer and
	// editor dispatch then report the missing sandbox before launch.
	if (!requested && !platform.sandbox()) {
		return { durable: false, forwarded, notice: 'using the Legacy Hub backend: Durable reviewers and editors need a working bwrap user-namespace sandbox (choose --hub-backend durable to start without it)' };
	}
	return { durable: true, forwarded };
}
