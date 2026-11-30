import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { Text } from "@mariozechner/pi-tui";
import type { GoalProposal } from "../goal-runtime.ts";
import { GOAL_CONDITION_MAX_CHARS } from "../goal.ts";
import { safeTerminalText } from "../../lib/fleet-strip-view.ts";

export interface GoalToolPorts {
	propose(input: { condition: string; checklist?: unknown }, ctx: ExtensionContext, signal?: AbortSignal): Promise<GoalProposal>;
	pause(reason: string): { status: "paused" | "refused"; message: string };
}

export const PAUSE_GOAL_DESCRIPTION = "Pause the Hub goal when you cannot make progress, with the reason. The Hub stops starting turns for it; only the human resumes or clears it.";

export const PROPOSE_GOAL_DESCRIPTION =
	"Propose a Hub goal: the human's completion condition and its checklist of sourced assertions, checked against recorded proof and the process obligations. " +
	"Use it when asked, in any language, to keep working until something holds. A new goal starts a new task with the checklist you pass (without one, the current ledger); " +
	"nothing changes until the human confirms once. The current goal's condition again re-confirms the current ledger in the same task. " +
	"Only that human answer activates a goal or starts a task; you cannot activate, clear or mark it met.";

/** The model's one goal entry point. Activation stays a correlated human decision (goal-runtime.ts). */
export function registerGoalTools(pi: ExtensionAPI, ports: GoalToolPorts): void {
	pi.registerTool({
		name: "propose_goal",
		label: "Propose Goal",
		description: PROPOSE_GOAL_DESCRIPTION,
		parameters: Type.Object({
			condition: Type.String({ description: `The condition, in the human's words (≤${GOAL_CONDITION_MAX_CHARS} chars).` }),
			checklist: Type.Optional(Type.Array(Type.Object({
				id: Type.String({ description: "Stable id (A1, A2)." }),
				tag: Type.String({ description: "test | runtime-ui | code-grep | manual." }),
				text: Type.String(),
				source: Type.String(),
				reference: Type.Optional(Type.String()),
				test_command: Type.Optional(Type.String({ description: "Exact bash check for test/code-grep." })),
				compiler_command: Type.Optional(Type.String({ description: "Exact additional bash compiler check." })),
				critical_conditions: Type.Optional(Type.Array(Type.String())),
			}), { description: "The new task's checklist, in set_assertions form. It becomes the ledger only when the human confirms. Rows proven for the current task at the current revision with the same text, source and check keep their proof." })),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const { condition, checklist } = params as { condition?: unknown; checklist?: unknown };
			const result = await ports.propose({ condition: String(condition ?? ""), ...(checklist !== undefined ? { checklist } : {}) }, ctx, signal);
			if (result.status === "activated") {
				const ids = result.goal.confirmedIds.join(", ");
				const task = result.newTask ? ` A new task began with this checklist as its ledger${result.newTask.closedObligations.length ? `; it closed the previous work's open obligations (${result.newTask.closedObligations.join(", ")})` : ""}${result.newTask.carried.length ? `; ${result.newTask.carried.join(", ")} kept their proof` : ""}.` : "";
				return { content: [{ type: "text", text: `The human confirmed the goal; it is active${result.replaced ? " and replaces the previous one" : ""}.${task} Condition: "${result.goal.condition}". Checklist: ${ids} + acceptance, review. Recorded state decides when it is met; prove rows with update_assertion and close the process obligations as usual. Do not report the goal as met yourself.` }],
					details: { status: "activated", goalId: result.goal.goalId, confirmedIds: result.goal.confirmedIds, ...(result.newTask ? { taskId: result.goal.taskId, closedObligations: result.newTask.closedObligations, carried: result.newTask.carried } : {}) } };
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
