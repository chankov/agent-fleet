import { getCurrentSystemMessage } from "@earendil-works/pi-ai";

/**
 * Deliver the Hub operator prompt to Pi runs that did not pass through `before_agent_start`.
 *
 * Pi 1.1.0 forces a `before_agent_start` `systemPrompt` only for runs started by `prompt()`
 * (human input and `sendUserMessage`). A `pi.sendMessage(..., { triggerTurn: true })` sent while
 * idle starts the run directly, so that event never fires and the run would use Pi's base
 * prompt: coms inbound, context continuation, watchdog, handoff, compound, restart, poll and
 * debate turns all start this way. Pi offers no extension API to set the base prompt options,
 * and `agent_start`/`turn_start` cannot return a prompt. `context_with_system` can: it runs
 * before every model request, sees the system messages, and its output is sent as returned.
 *
 * One Pi run spans `before_agent_start` (announced runs only) → `agent_start` (once, plus once per
 * `agent.continue()` inside the same run) → `agent_settled` (always, in Pi's `finally`).
 */
export interface RunPromptPorts {
	/** Turn-start bookkeeping for a run Pi did not announce; returns the prompt for that whole run. */
	startUnannouncedRun(): { systemPrompt: string };
}

export interface RunPromptDelivery {
	/** `before_agent_start`: Pi itself forces the returned prompt for the run about to start. */
	announce(): void;
	/** `agent_start`: the first one of an unannounced run builds that run's prompt. */
	agentStart(): void;
	/** `context_with_system`: the projected request for an unannounced run, else undefined. */
	project<M extends { role: string }>(messages: readonly M[]): M[] | undefined;
	/** `agent_settled`: the run is over. */
	settle(): void;
	/** Whether the current run is one Pi did not announce (diagnostics and tests). */
	unannounced(): boolean;
}

export function createRunPromptDelivery(ports: RunPromptPorts): RunPromptDelivery {
	let announced = false;
	let runActive = false;
	// Built once per run, like Pi's forced prompt, so every request of the run sees the same text.
	let runPrompt: string | undefined;
	return {
		announce() { announced = true; },
		agentStart() {
			if (runActive) return;
			runActive = true;
			if (announced) { announced = false; return; }
			runPrompt = ports.startUnannouncedRun().systemPrompt;
		},
		project(messages) {
			return runPrompt === undefined ? undefined : projectRunPrompt(messages, runPrompt);
		},
		// A prompt() that fails after before_agent_start never starts a run; settle still clears it.
		settle() { announced = false; runActive = false; runPrompt = undefined; },
		unannounced: () => runPrompt !== undefined,
	};
}

/**
 * The same projection Pi applies to a forced prompt (`_installAgentForcedPromptProjection`):
 * one leading system message holding the prompt and the current tool declarations, followed by
 * the conversation without system messages. The transcript itself is not changed.
 */
export function projectRunPrompt<M extends { role: string }>(messages: readonly M[], systemPrompt: string): M[] {
	const current = getCurrentSystemMessage(messages);
	const head = {
		role: "system" as const,
		content: systemPrompt,
		...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
		timestamp: current?.timestamp ?? Date.now(),
	};
	return [head as unknown as M, ...messages.filter(message => message.role !== "system")];
}
