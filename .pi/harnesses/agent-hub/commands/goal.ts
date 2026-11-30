import type { ExtensionAPI, ExtensionCommandContext } from "@mariozechner/pi-coding-agent";
import type { Assertion } from "../context/assertions-artifacts.ts";
import { checklistChange, pausedGoal, type GoalEvaluation, type GoalRecord, type GoalRow } from "../goal.ts";
import { isLiveGoal, type GoalController, type GoalStore } from "../goal-runtime.ts";
import { GOAL_PAUSE_WORDS } from "../../lib/goal-view.ts";
import { safeTerminalText as safe } from "../../lib/fleet-strip-view.ts";

// `/af-goal`: the human's controls over the Hub goal (docs/prds/PRD-af-goal.md, 4.1 and 4.3).
// The model has no counterpart for clear, resume or activation.

export type GoalCommand =
	| { kind: "status" }
	| { kind: "set"; condition: string }
	| { kind: "ledger"; condition: string }
	| { kind: "pause" | "resume" | "clear" };

/** The operator turn `/af-goal <condition>` starts. It is input from the Hub, never task text. */
export function goalRequestText(condition: string): string {
	return `[Hub goal request · /af-goal] The human set this completion condition: "${condition}". ` +
		"Draft its checklist as sourced assertions in set_assertions form (id, tag, text, source): keep current ledger rows that already express it unchanged (they keep their proof), otherwise new rows (source: \"/af-goal\"; " +
		"an automated tag with its exact test_command where a check exists; manual or runtime-ui only for what needs a human). " +
		"Then call propose_goal with this condition and that checklist; the human confirms condition and checklist once, and the goal starts a new task. Work toward the goal after that confirmation.";
}

export const LEDGER_CONDITION = "Every assertion in the current ledger is proven for the current revision and the process is accepted.";

export function parseGoalCommand(args: string | undefined): GoalCommand {
	const text = (args ?? "").trim();
	if (!text) return { kind: "status" };
	const word = text.toLowerCase();
	if (word === "pause" || word === "resume" || word === "clear") return { kind: word };
	const ledger = /^--ledger(?:\s+([\s\S]*))?$/.exec(text);
	if (ledger) return { kind: "ledger", condition: ledger[1]?.trim() || LEDGER_CONDITION };
	return { kind: "set", condition: text };
}

const GLYPH: Record<GoalRow["status"], string> = { proven: "✓", stale: "↻", failed: "✗", open: "○", needs_human: "?" };
const DETAIL: Record<string, string> = { revision_changed: "revision changed", revision_unavailable: "revision unavailable", other_task: "other task" };
const PAUSE = GOAL_PAUSE_WORDS;
function age(ms: number): string {
	const minutes = Math.max(0, Math.round(ms / 60000));
	return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}
function sourceText(goal: GoalRecord): string {
	return goal.source.kind === "command" ? "/af-goal" : goal.source.kind === "prompt" ? "your message in the Hub" : goal.source.kind === "peer" ? `coms peer ${safe(goal.source.label)}` : `Codex instruction ${safe(goal.source.label)}`;
}

/** The status the human reads; rows come from the same evaluation the Hub decides with. */
export function goalStatusText(goal: GoalRecord | null, evaluation: GoalEvaluation | null, now: number): string {
	if (!goal) return "No Hub goal is set.\nSet one: /af-goal <condition>, or /af-goal --ledger to use the current assertion ledger as the checklist.";
	const head = goal.status === "paused" ? `paused: ${PAUSE[goal.pause?.reason ?? ""] ?? safe(goal.pause?.reason)}` : goal.status;
	const lines = [`◎ Hub goal · ${head}${evaluation ? ` · ${evaluation.done}/${evaluation.total}` : ""}`, `Condition: "${safe(goal.condition)}"`, `Source: ${sourceText(goal)} · confirmed ${age(now - goal.confirmedAt)}`];
	if (goal.pause?.detail) lines.push(`Why: ${safe(goal.pause.detail)}`);
	if (evaluation) for (const row of evaluation.rows) lines.push(`  ${GLYPH[row.status]} ${row.kind === "assertion" ? `${safe(row.key)}  ${safe(row.label)}` : safe(row.label)}${row.detail && DETAIL[row.detail] ? ` (${DETAIL[row.detail]})` : ""}`);
	lines.push(`Continuations: ${goal.continuations}`);
	if (isLiveGoal(goal)) lines.push(goal.status === "paused" ? "Resume: /af-goal resume · Clear: /af-goal clear" : "Pause: /af-goal pause · Clear: /af-goal clear");
	return lines.join("\n");
}

export interface GoalCommandPorts {
	store: GoalStore;
	controller: GoalController;
	taskId(): string;
	evaluate(): GoalEvaluation;
	/** Lease the ledger tools and hand the condition to the operator as a normal turn. Returns why it was not sent, or null. */
	requestFromOperator(condition: string, ctx: ExtensionCommandContext): string | null;
	/** Why the goal must stay paused (a process hold, an operation awaiting /af-recover), or null. */
	resumeBlocked(): string | null;
	/** The current assertion ledger: resume checks whether a changed checklist is back to the confirmed one. */
	assertions?(): readonly Assertion[];
	/** A goal just became active from a command: evaluate it now if the Hub is idle. */
	afterActivation?(ctx: ExtensionCommandContext): void;
	now(): number;
}

export async function handleGoalCommand(args: string | undefined, ctx: ExtensionCommandContext, ports: GoalCommandPorts): Promise<void> {
	const command = parseGoalCommand(args);
	const goal = ports.store.current();
	const live = isLiveGoal(goal) && goal.taskId === ports.taskId() ? goal : null;
	// Pause and clear only remove authority: they take effect even if the journal refuses them.
	const save = (next: GoalRecord, message: string, adoptOnFailure = false) => {
		const saved = ports.store.commit(next, { adoptOnFailure });
		ctx.ui.notify(saved.ok ? message : saved.message, saved.ok ? "info" : "error");
	};
	switch (command.kind) {
		case "status":
			ctx.ui.notify(goalStatusText(goal, goal && goal.taskId === ports.taskId() ? ports.evaluate() : null, ports.now()), "info");
			return;
		case "set": {
			const refused = ports.requestFromOperator(command.condition, ctx);
			ctx.ui.notify(refused ?? "Goal request sent to the operator: it builds the checklist, then asks you to confirm.", refused ? "warning" : "info");
			return;
		}
		case "ledger": {
			// Without a condition of its own, --ledger re-confirms the checklist under the live goal's condition.
			const condition = command.condition === LEDGER_CONDITION && live ? live.condition : command.condition;
			const result = await ports.controller.propose({ condition, source: { kind: "command", label: "/af-goal --ledger" } }, ctx);
			if (result.status === "activated") { ctx.ui.notify(goalStatusText(result.goal, ports.evaluate(), ports.now()), "info"); ports.afterActivation?.(ctx); }
			else if (result.status === "refused" && result.reason === "no_checklist") ctx.ui.notify("The assertion ledger is empty. Use /af-goal <condition> and the operator builds the checklist.", "warning");
			else ctx.ui.notify(result.message, result.status === "refused" ? "warning" : "info");
			return;
		}
		case "pause":
			if (!live) { ctx.ui.notify("No Hub goal to pause.", "warning"); return; }
			if (live.status === "paused") { ctx.ui.notify(`The Hub goal is already paused (${PAUSE[live.pause?.reason ?? ""] ?? live.pause?.reason}).`, "info"); return; }
			save(pausedGoal(live, "human", "Paused with /af-goal pause.", ports.now()), "Hub goal paused. Resume: /af-goal resume", true);
			return;
		case "resume": {
			if (!live) { ctx.ui.notify("No Hub goal to resume.", "warning"); return; }
			if (live.status === "active") { ctx.ui.notify("The Hub goal is already active.", "info"); return; }
			// A checklist restored to what was confirmed (rows may have been added) resumes as usual.
			if (live.pause?.reason === "checklist_changed" && (!ports.assertions || checklistChange(live, ports.assertions()) === "changed")) {
				ctx.ui.notify("The confirmed checklist changed. Restore it, or confirm the new checklist with /af-goal --ledger (it keeps the condition).", "warning"); return;
			}
			const blocked = ports.resumeBlocked();
			if (blocked) { ctx.ui.notify(`The Hub goal stays paused: ${blocked}`, "warning"); return; }
			const { pause: _pause, ...rest } = live;
			save({ ...rest, status: "active", unchangedTurns: 0, updatedAt: ports.now() }, "Hub goal resumed.");
			if (ports.store.current()?.status === "active") ports.afterActivation?.(ctx);
			return;
		}
		case "clear":
			if (!live) { ctx.ui.notify("No Hub goal to clear.", "warning"); return; }
			{ const { pause: _pause, ...rest } = live; save({ ...rest, status: "cleared", updatedAt: ports.now() }, "Hub goal cleared.", true); }
			return;
	}
}

export const GOAL_COMMAND_COMPLETIONS = [
	{ value: "--ledger", label: "--ledger — confirm the current assertion ledger as the goal checklist" },
	{ value: "pause", label: "pause — stop continuing until you resume" },
	{ value: "resume", label: "resume — continue a paused goal" },
	{ value: "clear", label: "clear — remove the goal" },
];

export function registerGoalCommand(pi: ExtensionAPI, ports: GoalCommandPorts): void {
	pi.registerCommand("af-goal", {
		description: "Hub goal: /af-goal shows it · /af-goal <condition> · /af-goal --ledger · pause · resume · clear",
		getArgumentCompletions: prefix => {
			const matched = GOAL_COMMAND_COMPLETIONS.filter(item => item.value.startsWith(prefix.trim().toLowerCase()));
			return matched.length ? matched : null;
		},
		handler: async (args, ctx) => handleGoalCommand(args, ctx, ports),
	});
}
