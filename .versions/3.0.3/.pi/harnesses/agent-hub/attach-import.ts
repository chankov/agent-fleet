// The Hub journals its own state (goal, assertion ledger, process obligations, task and
// recovery records) in the Pi session. An attach to a Durable conversation (--fleet-session)
// opens a new Pi journal, so that state is copied over from the journal the conversation
// last wrote to. Pure: the caller reads the file and appends the entries.

export const ATTACH_IMPORT_ENTRY = "agent-hub-attach-import";
/** A command is anchored to the journal it was admitted in; its binding never moves. */
const STAYS = new Set(["agent-hub-durable-submission", ATTACH_IMPORT_ENTRY]);

export interface AttachedEntry { customType: string; data: unknown }

/** The Hub state entries of a session journal (JSONL text), in order. Lines that do not parse are skipped. */
export function attachStateEntries(journal: string): AttachedEntry[] {
	const entries: AttachedEntry[] = [];
	for (const line of journal.split("\n")) {
		if (!line.trim()) continue;
		let row: { type?: unknown; customType?: unknown; data?: unknown };
		try { row = JSON.parse(line); } catch { continue; }
		if (row?.type !== "custom" || typeof row.customType !== "string" || !row.customType.startsWith("agent-hub-") || STAYS.has(row.customType)) continue;
		entries.push({ customType: row.customType, data: row.data });
	}
	return entries;
}

/** This journal already holds the state of `file`: a second session start must not copy it again. */
export function attachAlreadyImported(current: readonly unknown[], file: string): boolean {
	return current.some(entry => { const e = entry as { type?: unknown; customType?: unknown; data?: { from?: unknown } }; return e?.type === "custom" && e.customType === ATTACH_IMPORT_ENTRY && e.data?.from === file; });
}
