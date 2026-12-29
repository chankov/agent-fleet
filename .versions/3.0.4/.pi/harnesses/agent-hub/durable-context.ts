import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { ContextView } from "@earendil-works/pi-durable";

export interface OperatorContext {
	entry: number;
	percent: number;
}

// Match Durable's active context estimate. A retained answer from before the
// compaction head measured the old prompt, even if its text is still visible.
export function operatorContext(view: ContextView, window: number): OperatorContext {
	const head = view.head?.id ?? 0;
	let tokens = 0, from = 0;
	for (let i = view.entries.length - 1; i >= 0; i--) {
		if (view.entries[i].id <= head) continue;
		const measured = [...view.contributions[i]].reverse().find(m => m.role === "assistant" && calculateContextTokens(m.usage) > 0);
		if (measured?.role !== "assistant") continue;
		from = view.messages.lastIndexOf(measured) + 1;
		if (from) tokens = calculateContextTokens(measured.usage);
		break;
	}
	for (let i = from; i < view.messages.length; i++) tokens += estimateMessageTokens(view.messages[i]);
	return { entry: Math.max(head, view.entries.at(-1)?.id ?? 0), percent: tokens / window * 100 };
}
