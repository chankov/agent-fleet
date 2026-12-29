/** A review frame describes delivery, never authorization. Ordinary replies bypass this codec. */
export function reviewInstructions(id: string): string {
	return `\nReview protocol v1: make each update a standalone JSON object. Use msg_id ${JSON.stringify(id)} and phase "progress" for interim updates. Only when finished, use phase "final", verdict "APPROVE" or "REJECT", and report containing your complete review as a JSON string. Put all prose inside report. A findings list the task asks you to end with (a fenced review-findings block) goes at the end of report too, not after the object. Only a final frame should be followed by a completion marker if requested.`;
}

type ReviewFrame = { wire: string; report: string; reason?: never } | { reason: 'wrong_id' | 'non_final' | 'unparseable' | 'ambiguous_wrap'; wire?: never; report?: never };

export function parseReview(value: unknown, id: string, pane = false): ReviewFrame {
	const strict = parseStrictReview(value, id, pane);
	if (strict.reason !== 'unparseable' || pane || typeof value !== 'string') return strict;
	return parseSurroundedReview(value, id) ?? strict;
}

/**
 * A reviewer told both to answer with one JSON object and to end its reply with a
 * findings block does both: prose, the final frame, then the fenced list. The
 * verdict is real, so accept it when exactly one paragraph is a frame for this
 * msg_id and nothing but findings blocks follows it. The surrounding text moves
 * into report, so the receiver gets one canonical frame.
 */
function parseSurroundedReview(value: string, id: string): ReviewFrame | undefined {
	const lines = value.trim().split(/\r?\n/);
	if (lines.at(-1)?.trim().startsWith('<<COMS_DONE:')) lines.pop();
	const blocks = lines.join('\n').trim().split(/\n[ \t]*\n/).map(block => block.trim()).filter(Boolean);
	// Earlier progress updates of the same turn may precede the final frame; they are not prose.
	const frames = blocks.flatMap((block, index) => {
		if (!block.startsWith('{')) return [];
		try { const frame = JSON.parse(block); return frame?.msg_id === id ? [{ index, final: frame.phase !== 'progress' }] : []; } catch { return []; }
	});
	if (frames.filter(frame => frame.final).length !== 1 || !frames.at(-1)!.final) return undefined;
	const at = frames.at(-1)!.index, progress = new Set(frames.slice(0, -1).map(frame => frame.index));
	const parsed = parseStrictReview(blocks[at], id, false);
	if (parsed.reason) return parsed.reason === 'unparseable' ? undefined : parsed;
	const after = blocks.slice(at + 1);
	if (after.some(block => !/^```review-findings[ \t]*\n[\s\S]*\n```$/.test(block))) return undefined;
	const frame = JSON.parse(blocks[at]);
	const report = [...blocks.slice(0, at).filter((_, index) => !progress.has(index)), frame.report, ...after].join('\n\n');
	return { wire: JSON.stringify({ ...frame, report }), report: `${report}\nVerdict: ${frame.verdict}` };
}

function parseStrictReview(value: unknown, id: string, pane = false): ReviewFrame {
	if (typeof value !== 'string') return { reason: 'unparseable' } as const;
	let text = value.trim();
	const marker = `<<COMS_DONE:${id}>>`;
	const lines = text.split(/\r?\n/);
	if (lines.at(-1)?.trim() === marker) text = lines.slice(0, -1).join('\n').trim();
	// Only unwrap a fence around the entire reply; never search prose for examples.
	// Scrollback may retain standalone progress updates above the final turn.
	// Skip only complete, correlated progress objects, never arbitrary prose.
	if (pane) {
		const rows = text.split('\n');
		let start = 0;
		while (start < rows.length - 1) {
			try {
				const previous = JSON.parse(rows[start]);
				if (previous?.phase !== 'progress' || parseStrictReview(rows[start], id).reason !== 'non_final') break;
			} catch { break; }
			start++;
		}
		text = rows.slice(start).join('\n');
	}
	const fence = /^```(?:json)?\n([\s\S]*)\n```$/i.exec(text);
	text = fence?.[1] ?? text;
	try {
		// Herdr removes terminal soft wraps. Claude may also paint a single logical
		// line across screen rows; join those only when decoding a pane capture.
		const folds: number[] = [];
		if (pane) {
			let removed = 0;
			text = text.replace(/\r?\n(  )?/g, (wrap, indent, offset) => {
				if (indent) folds.push(offset - removed);
				removed += wrap.length;
				return '';
			});
		}
		const frame = JSON.parse(text);
		// JSON.parse silently keeps the last duplicate key. For a flat frame,
		// count member tokens (skipping quoted string values) before trusting it.
		const tokens = [...text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?/g)];
		const members = tokens.filter(token => token[2]);
		if (!frame || typeof frame !== 'object' || members.length !== Object.keys(frame).length) return { reason: 'unparseable' } as const;
		if (frame.msg_id !== id) return { reason: 'wrong_id' } as const;
		if (frame.phase !== 'final') return { reason: 'non_final' } as const;
		if (!['APPROVE', 'REJECT'].includes(frame.verdict) || typeof frame.report !== 'string' || !frame.report.trim()) return { reason: 'unparseable' } as const;
		// Screen rows with a hanging indent may split a word or replace a space.
		// Fixed protocol fields have known values. Free-form findings require exact text.
		if (folds.length) {
			const key = tokens.findIndex(token => token[2] && JSON.parse(token[1]) === 'report');
			const value = tokens[key + 1];
			if (key < 0 || !value) return { reason: 'unparseable' };
			const openingQuote = value.index;
			const closingQuote = openingQuote + value[1].length - 1;
			if (folds.some(offset => openingQuote < offset && offset <= closingQuote)) return { reason: 'ambiguous_wrap' };
		}
		return { wire: text, report: `${frame.report}\nVerdict: ${frame.verdict}` } as const;
	} catch { return { reason: 'unparseable' } as const; }
}
