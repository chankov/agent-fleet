// macOS has no counterpart to bubblewrap's --die-with-parent: without this, a native
// agent would keep working after its Hub was killed, with nobody left to supervise it.
export const PARENT_PID_ENV = 'AGENT_FLEET_NATIVE_PARENT_PID';

/** Environment for a native child that must not outlive this process. Empty where the sandbox already does it. */
export function parentWatchEnv(platform: NodeJS.Platform = process.platform): Record<string, string> {
	return platform === 'darwin' ? { [PARENT_PID_ENV]: String(process.pid) } : {};
}

/** In the child: end its whole process group once the recorded parent is gone. */
export function watchParent(intervalMs = 500): void {
	const parent = Number(process.env[PARENT_PID_ENV]);
	// One generation only: a process this agent starts has its own parent.
	delete process.env[PARENT_PID_ENV];
	if (!Number.isSafeInteger(parent) || parent <= 1) return;
	const end = () => {
		// The Hub starts native agents as group leaders, so this reaches their tools too.
		try { process.kill(-process.pid, 'SIGKILL'); } catch { process.kill(process.pid, 'SIGKILL'); }
	};
	// The Hub died before this agent loaded.
	if (process.ppid === 1) end();
	// sandbox-exec replaces itself, so the Hub is the direct parent. A launcher in between is not watched.
	if (process.ppid !== parent) return;
	setInterval(() => { if (process.ppid !== parent) end(); }, intervalMs).unref();
}
