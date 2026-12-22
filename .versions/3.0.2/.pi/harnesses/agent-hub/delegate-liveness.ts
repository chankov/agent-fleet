// Whether a specialist's delegate children ended (goal-retry.ts). delegate.ts spawns each child in
// its own process group and records the child's pid as a "process" event, so the specialist's own
// group being empty does not prove its delegates ended: a child that outlived its parent keeps its
// own group. Unknown is never proof.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The pids of the delegate children recorded in a delegation event directory, or null when the record
 * cannot prove which children exist: unreadable, a line that does not parse, or a child whose launch
 * record has neither its pid nor its exit. delegate.ts refuses to launch a child whose launch record
 * cannot be written, so a missing file means no child was launched.
 */
export function delegatePids(eventDir: string): number[] | null {
	let text: string;
	try { text = readFileSync(join(eventDir, "events.jsonl"), "utf8"); }
	catch (error) { return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? [] : null; }
	const pids = new Set<number>(), launched = new Set<string>(), accounted = new Set<string>();
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let event: any;
		try { event = JSON.parse(line); } catch { return null; }
		const id = typeof event?.id === "string" ? event.id : null;
		if (event?.t === "spawn" && id) launched.add(id);
		else if (event?.t === "process" && id && Number.isSafeInteger(event.pid) && event.pid > 1) { pids.add(event.pid); accounted.add(id); }
		else if (event?.t === "exit" && id) accounted.add(id);
	}
	for (const id of launched) if (!accounted.has(id)) return null;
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
