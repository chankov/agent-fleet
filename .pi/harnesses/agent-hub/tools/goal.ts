import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { Text } from "@mariozechner/pi-tui";
import type { GoalProposal } from "../goal-runtime.ts";
import { GOAL_CONDITION_MAX_CHARS } from "../goal.ts";
import { safeTerminalText } from "../../lib/fleet-strip-view.ts";

export interface GoalToolPorts {
	propose(condition: string, ctx: ExtensionContext, signal?: AbortSignal): Promise<GoalProposal>;
	pause(reason: string): { status: "paused" | "refused"; message: string };
}

export const PAUSE_GOAL_DESCRIPTION = "Pause the Hub goal when you cannot make progress, with the reason. The Hub stops starting turns for it; only the human resumes or clears it.";

export const PROPOSE_GOAL_DESCRIPTION =
	"Propose a Hub goal: the human's completion condition, checked against the assertion ledger and process obligations. " +
	"Use it when asked, in any language, to keep working until something holds; declare the checklist with set_assertions first. " +
	"The human confirms once. Only that human answer activates a goal; you cannot activate, clear or mark it met.";

/** The model's one goal entry point. Activation stays a correlated human decision (goal-runtime.ts). */
export function registerGoalTools(pi: ExtensionAPI, ports: GoalToolPorts): void {
	pi.registerTool({
		name: "propose_goal",
		label: "Propose Goal",
		description: PROPOSE_GOAL_DESCRIPTION,
		parameters: Type.Object({
			condition: Type.String({ description: `The condition, in the human's words (≤${GOAL_CONDITION_MAX_CHARS} chars).` }),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const result = await ports.propose(String((params as { condition?: unknown }).condition ?? ""), ctx, signal);
			if (result.status === "activated") {
				const ids = result.goal.confirmedIds.join(", ");
				return { content: [{ type: "text", text: `The human confirmed the goal; it is active${result.replaced ? " and replaces the previous one" : ""}. Condition: "${result.goal.condition}". Checklist: ${ids} + acceptance, review. Recorded state decides when it is met; prove rows with update_assertion and close the process obligations as usual. Do not report the goal as met yourself.` }],
					details: { status: "activated", goalId: result.goal.goalId, confirmedIds: result.goal.confirmedIds } };
			}
			return { content: [{ type: "text", text: result.message }], details: { status: result.status, ...("reason" in result ? { reason: result.reason } : {}) } };
		},
		renderCall(args, theme) {
			const condition = safeTerminalText((args as { condition?: unknown }).condition);
			return new Text(theme.fg("toolTitle", theme.bold("propose_goal ")) + theme.fg("dim", condition.length > 70 ? `${condition.slice(0, 69)}…` : condition), 0, 0);
		},
	});
	pi.registerTool({
		name: "pause_goal",
		label: "Pause Goal",
		description: PAUSE_GOAL_DESCRIPTION,
		parameters: Type.Object({ reason: Type.String({ description: "Why the goal cannot progress, in one sentence." }) }),
		async execute(_toolCallId, params) {
			const result = ports.pause(String((params as { reason?: unknown }).reason ?? ""));
			return { content: [{ type: "text", text: result.message }], details: { status: result.status } };
		},
		renderCall(args, theme) {
			const reason = safeTerminalText((args as { reason?: unknown }).reason);
			return new Text(theme.fg("toolTitle", theme.bold("pause_goal ")) + theme.fg("dim", reason.length > 70 ? `${reason.slice(0, 69)}…` : reason), 0, 0);
		},
	});
}
