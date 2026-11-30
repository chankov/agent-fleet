// The watchdog's silence rule (PHILOSOPHY.md, 2026-11-30): a specialist or research helper is
// stopped after a period without observed activity. spawn.ts counts every stdout line of the
// child; this registry carries the activity the child's own stream cannot show
// (watchdog-silence-pi.integration.test.ts):
//  - a delegated helper's events (delegations/events.jsonl, dispatch-observability.ts);
//  - a human approval wait, which the Hub runs itself (access-approval.ts, damage-guard-hub.ts)
//    and which stops the clock until the human answers.
// Keys are the ids the Hub already gives a child: its agent id and its dispatch id.

const holds = new Map<string, number>();
const watchers = new Map<string, Set<() => void>>();
const holdWatchers = new Map<string, Set<() => void>>();
const notifyHolds = (key: string) => { for (const fn of holdWatchers.get(key) ?? []) { try { fn(); } catch { /* a watcher never breaks the caller */ } } };

/** Something happened on behalf of the child with this key. */
export function noteActivity(key: string | undefined | null): void {
	if (!key) return;
	for (const fn of watchers.get(key) ?? []) { try { fn(); } catch { /* a watcher never breaks the caller */ } }
}

/** A human is deciding for the child with this key; the returned release ends the wait (and counts as activity). */
export function holdForHuman(key: string | undefined | null): () => void {
	if (!key) return () => {};
	holds.set(key, (holds.get(key) ?? 0) + 1);
	notifyHolds(key);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(key) ?? 1) - 1;
		if (left > 0) holds.set(key, left); else holds.delete(key);
		noteActivity(key);
		notifyHolds(key);
	};
}

/** Whether a human approval wait is open for any of these keys. */
export function humanWaitOpen(keys: readonly string[]): boolean {
	return keys.some(key => (holds.get(key) ?? 0) > 0);
}

/** Call `fn` on activity reported for any of these keys. Returns the unsubscribe. */
export function watchActivity(keys: readonly string[], fn: () => void): () => void {
	const unique = [...new Set(keys.filter(Boolean))];
	for (const key of unique) {
		const set = watchers.get(key) ?? new Set();
		set.add(fn);
		watchers.set(key, set);
	}
	return () => {
		for (const key of unique) {
			const set = watchers.get(key);
			if (!set) continue;
			set.delete(fn);
			if (!set.size) watchers.delete(key);
		}
	};
}

/**
 * Call `fn(open)` whenever a human approval wait for one of these keys opens or ends, with whether
 * any is open now. A specialist's delegates run their own clocks in the specialist's process; the
 * Hub mirrors the specialist's holds to them through this (dispatch-native-spawn.ts). Returns the unsubscribe.
 */
export function watchHolds(keys: readonly string[], fn: (open: boolean) => void): () => void {
	const unique = [...new Set(keys.filter(Boolean))];
	const notify = () => fn(humanWaitOpen(unique));
	for (const key of unique) {
		const set = holdWatchers.get(key) ?? new Set();
		set.add(notify);
		holdWatchers.set(key, set);
	}
	return () => {
		for (const key of unique) {
			const set = holdWatchers.get(key);
			if (!set) continue;
			set.delete(notify);
			if (!set.size) holdWatchers.delete(key);
		}
	};
}

/** The silence threshold in minutes, as the stop message names it. */
export function silenceMinutes(ms: number): string {
	const minutes = ms / 60_000;
	return Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
}
