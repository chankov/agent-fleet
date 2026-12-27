import { createDriftMonitor } from "./drift-watchdog.js";
import type { PiRunControl } from "./spawn.ts";

/** Each child owns its own streak. Repetition alone is normal for read-only work. */
export function delegateProgress(held: () => boolean = () => false) {
	let monitor = createDriftMonitor();
	let control: PiRunControl | undefined;
	let detail = "";
	let repeated = false;
	let truncated = 0;
	return {
		onControl(handle: PiRunControl) { control = handle; },
		onToolStart(name: string, args: string, id?: string) {
			if (monitor.onToolStart(name, args, id)?.rule === "loop") repeated = true;
		},
		onToolEnd(name: string, id?: string, failed?: boolean, output?: string) {
			if (detail) return;
			const violation = monitor.onToolEnd(name, failed, id);
			if (failed !== true || held()) {
				monitor = createDriftMonitor();
				repeated = false;
				truncated = 0;
				return;
			}
			if (output?.includes("hit the output token limit")) truncated++;
			if (violation?.rule !== "failures") return;
			detail = violation.detail + (repeated ? " (repeated arguments)" : "")
				+ (truncated ? `; ${truncated} truncated calls, token budget cause unknown` : "");
			control?.terminate("drift_stop");
		},
		reason: () => detail,
	};
}
