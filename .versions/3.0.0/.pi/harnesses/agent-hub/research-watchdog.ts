import type { Termination } from "./spawn.ts";
import { silenceMinutes } from "./silence-clock.ts";

/** Spawn policy shared by every native read-only research-helper path. */
export function researchWatchdogSpawnOptions(timeoutMs: number | null, signal?: AbortSignal) {
	return {
		detached: true,
		signal,
		toolWatchdog: { timeoutMs },
	};
}

/** Stable terminal result used by research lifecycle code after parent cleanup. */
export function researchTerminationOutcome(id: number, termination: Termination) {
	const reason = termination.reason;
	const tool = termination.tool;
	const status = reason; // "tool_timeout" | "turn_timeout" | "silence_timeout" | "drift_stop" | "cancelled"
	const lastWork = reason === "tool_timeout"
		? `tool_timeout: ${tool?.toolName || "tool"} (${tool?.toolCallId || "unknown"})`
		: reason === "silence_timeout"
			? `silence_timeout: no activity for ${silenceMinutes(termination.silence?.quietMs ?? 0)} min`
			: reason === "turn_timeout"
			? "turn_timeout: per-run deadline exceeded"
			: reason === "drift_stop"
				? "drift_stop: stopped by the drift watchdog"
				: "cancelled by caller";
	const metadata = reason === "tool_timeout"
		? `toolCallId=${tool?.toolCallId || "unknown"}, tool=${tool?.toolName || "unknown"}, deadline=${tool?.deadlineAt || "unknown"}, terminationConfirmed=${termination.confirmed}`
		: `terminationConfirmed=${termination.confirmed}`;
	const explanation = reason === "tool_timeout"
		? "exceeded its per-tool watchdog"
		: reason === "silence_timeout"
			? `was stopped by the watchdog: nothing was observed for ${silenceMinutes(termination.silence?.quietMs ?? 0)} min (threshold ${silenceMinutes(termination.silence?.thresholdMs ?? 0)} min, watchdog-silence-min in ## agent-hub) — narrow the question`
			: reason === "turn_timeout"
			? "exceeded its deadline — narrow the question"
			: reason === "drift_stop"
				? "was stopped by the drift watchdog"
				: "was cancelled by its caller";
	return {
		status,
		lastWork,
		output: `${status}: research helper r${id} ${explanation} (${metadata}).`,
		exitCode: reason === "cancelled" ? 130 : reason === "drift_stop" ? 125 : 124,
	};
}
