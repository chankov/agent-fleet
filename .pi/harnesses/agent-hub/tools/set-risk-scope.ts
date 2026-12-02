import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { Text } from "@mariozechner/pi-tui";
import type { SetRiskScopeParams, ToolContext } from "./context.ts";

/** The operator declares the current task's correctness risk and process scope. It never starts a
 * new task: only a human-confirmed goal does (goal-transition.ts). */
export function registerSetRiskScope(pi: ExtensionAPI, toolCtx: ToolContext): void {
	pi.registerTool({
		name: "set_risk_scope",
		label: "Set Risk and Scope",
		description:
			"Declare the current task's correctness risk and process scope, never inferred from prose. A risk change or a scope expansion needs a reason; expansion also reassesses risk. Lowering never clears acceptance, plan or review. Binds a pending input to this task.",
		parameters: Type.Object({
			risk: Type.String({ description: "unknown | low | high" }),
			scope: Type.Optional(Type.String({ description: "read-only | small | wide; omit to keep the scope" })),
			reason: Type.Optional(Type.String({ description: "Why the risk changed or the scope expanded." })),
		}),
		execute(toolCallId, params, signal, onUpdate, ctx) {
			return toolCtx.executeSetRiskScope(toolCallId, params as SetRiskScopeParams, signal, onUpdate, ctx);
		},
		renderCall(args, theme) {
			const a = args as { risk?: unknown; scope?: unknown; reason?: unknown };
			return new Text(
				theme.fg("toolTitle", theme.bold("set_risk_scope ")) +
				theme.fg("accent", `${String(a.risk || "?")}/${String(a.scope || "?")}`) +
				theme.fg("dim", a.reason ? ` — ${String(a.reason).slice(0, 60)}` : ""),
				0, 0,
			);
		},
	});
}
