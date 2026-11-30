// Whether a specialist's delegate children ended (goal-retry.ts). delegate.ts spawns each child in
// its own process group and records the child's pid as a "process" event, so the specialist's own
// group being empty does not prove its delegates ended: a child that outlived its parent keeps its
// own group. Unknown is never proof.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The pids of the delegate children recorded in a delegation event directory; null when unreadable. */
export function delegatePids(eventDir: string): number[] | null {
	let text: string;
	try { text = readFileSync(join(eventDir, "events.jsonl"), "utf8"); }
	catch (error) { return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? [] : null; }
	const pids = new Set<number>();
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try { const event = JSON.parse(line); if (event?.t === "process" && Number.isSafeInteger(event.pid) && event.pid > 1) pids.add(event.pid); }
		catch { /* a torn last line is not a process event */ }
	}
	return [...pids];
}

/** True only when every recorded delegate child's process group has no process left. */
export function delegatesGone(eventDir: string): boolean {
	const pids = delegatePids(eventDir);
	if (!pids) return false;
	return pids.every(pid => {
		try { process.kill(-pid, 0); return false; }
		catch (error) { return (error as NodeJS.ErrnoException)?.code === "ESRCH"; }
	});
}
