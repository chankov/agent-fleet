import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const tuiPackage = import.meta.resolve("@earendil-works/pi-tui");
registerHooks({ resolve(specifier, context, nextResolve) {
	if (specifier === "@mariozechner/pi-tui") return { url: tuiPackage, shortCircuit: true };
	return nextResolve(specifier, context);
} });
const { registerGoalTools, PROPOSE_GOAL_DESCRIPTION } = await import("./goal.ts");
import { resolveWorkModeTools, GOAL_TOOLS } from "../work-mode.ts";
import { resolveCapabilityPacks } from "../capability-packs.ts";
import { createGoalRecord } from "../goal.ts";

function registered(result: unknown) {
	const tools = new Map<string, any>();
	registerGoalTools({ registerTool: (tool: any) => tools.set(tool.name, tool) } as never, { propose: async () => result as never });
	return tools;
}

test("propose_goal takes the condition and an optional checklist, and says that only the human activates", () => {
	const tool = registered({ status: "declined", message: "m" }).get("propose_goal");
	assert.ok(tool);
	assert.deepEqual(Object.keys(tool.parameters.properties), ["condition", "checklist"]);
	assert.deepEqual(tool.parameters.required, ["condition"]);
	assert.deepEqual(Object.keys(tool.parameters.properties.checklist.items.properties), ["id", "tag", "text", "source", "reference", "test_command", "compiler_command", "critical_conditions"]);
	assert.match(PROPOSE_GOAL_DESCRIPTION, /any language/);
	assert.match(PROPOSE_GOAL_DESCRIPTION, /A new goal starts a new task with the checklist you pass \(without one, the current ledger\); nothing changes until the human confirms once/);
	assert.match(PROPOSE_GOAL_DESCRIPTION, /The current goal's condition again re-confirms the current ledger in the same task/);
	assert.match(PROPOSE_GOAL_DESCRIPTION, /Only that human answer activates a goal/);
	assert.match(PROPOSE_GOAL_DESCRIPTION, /cannot activate, clear or mark it met/);
});

test("propose_goal reports each outcome with its status and reason", async () => {
	const goal = createGoalRecord({ goalId: "g", taskId: "t", condition: "tests pass", source: { kind: "prompt", label: "human prompt" }, assertions: [{ id: "AF-1", tag: "test", text: "x", source: "s", status: "open" }], now: 1 });
	const activated = await registered({ status: "activated", goal, replaced: null }).get("propose_goal").execute("c", { condition: "tests pass" }, undefined, undefined, {});
	assert.deepEqual(activated.details, { status: "activated", goalId: "g", confirmedIds: ["AF-1"] });
	assert.match(activated.content[0].text, /confirmed the goal; it is active\. Condition: "tests pass"\. Checklist: AF-1 \+ acceptance, review\..*Do not report the goal as met yourself/);
	const refused = await registered({ status: "refused", reason: "no_checklist", message: "empty ledger" }).get("propose_goal").execute("c", { condition: "x" }, undefined, undefined, {});
	assert.deepEqual([refused.details, refused.content[0].text], [{ status: "refused", reason: "no_checklist" }, "empty ledger"]);
	const declined = await registered({ status: "declined", message: "no" }).get("propose_goal").execute("c", {}, undefined, undefined, {});
	assert.deepEqual(declined.details, { status: "declined" });
	const newTask = await registered({ status: "activated", goal: { ...goal, taskId: "t-2" }, replaced: null, newTask: { closedObligations: ["review"], carried: ["AF-1"] } }).get("propose_goal").execute("c", { condition: "tests pass" }, undefined, undefined, {});
	assert.deepEqual(newTask.details, { status: "activated", goalId: "g", confirmedIds: ["AF-1"], taskId: "t-2", closedObligations: ["review"], carried: ["AF-1"] });
	assert.match(newTask.content[0].text, /it is active\. A new task began with this checklist as its ledger; it closed the previous work's open obligations \(review\); AF-1 kept their proof\. Condition/);
});

test("propose_goal passes the checklist on as given; the Hub validates it", async () => {
	const seen: unknown[] = [];
	const tools = new Map<string, any>();
	registerGoalTools({ registerTool: (tool: any) => tools.set(tool.name, tool) } as never, { propose: async input => { seen.push(input); return { status: "declined", message: "no" }; }, pause: () => ({ status: "refused", message: "" }) });
	const checklist = [{ id: "A1", tag: "test", text: "x", source: "s", test_command: "npm test" }];
	await tools.get("propose_goal").execute("c", { condition: "c", checklist }, undefined, undefined, {});
	await tools.get("propose_goal").execute("c", { condition: "c" }, undefined, undefined, {});
	assert.deepEqual(seen, [{ condition: "c", checklist }, { condition: "c" }]);
});

test("propose_goal is in every operator catalog, with no keyword needed", () => {
	const base = { baselineTools: ["read", "bash"], comsReady: false, herdrReady: false, askUserAvailable: true };
	assert.deepEqual([...GOAL_TOOLS], ["propose_goal"]);
	assert.ok(resolveWorkModeTools({ ...base, capabilityPacks: ["core"] }).includes("propose_goal"));
	assert.ok(resolveWorkModeTools(base).includes("propose_goal"), "legacy callers");
	assert.equal(resolveWorkModeTools({ ...base, baselineTools: ["read", "propose_goal"], capabilityPacks: [] }).includes("propose_goal"), false, "Hub-owned: not leaked through the baseline");
	const packs = resolveCapabilityPacks({ userText: "работи докато всичко мине", taskPacks: [], comsReady: false, herdrReady: false, pendingOperations: [], contextState: "normal" });
	assert.ok(resolveWorkModeTools({ ...base, capabilityPacks: packs.active }).includes("propose_goal"));
});

test("a goal lease activates the ledger tools as goal-active, without overriding a specific reason", () => {
	const input = { userText: "", taskPacks: [] as never[], comsReady: false, herdrReady: false, pendingOperations: [], contextState: "normal" as const };
	assert.equal(resolveCapabilityPacks(input).active.includes("verification"), false);
	const leased = resolveCapabilityPacks({ ...input, goal: true });
	assert.deepEqual([leased.active.includes("verification"), leased.reasons.verification], [true, "goal-active"]);
	assert.equal(resolveCapabilityPacks({ ...input, goal: true, userText: "verify the parity" }).reasons.verification, "explicit-verification");
	assert.equal(resolveCapabilityPacks({ ...input, goal: true, taskPacks: ["verification"] as never[] }).reasons.verification, "task-retained");
});

test("pause_goal is listed only while a goal is held and reports the pause", async () => {
	const base = { baselineTools: ["read", "pause_goal"], comsReady: false, herdrReady: false, askUserAvailable: true, capabilityPacks: ["core"] as const };
	assert.equal(resolveWorkModeTools({ ...base, capabilityPacks: [...base.capabilityPacks] }).includes("pause_goal"), false, "not in a fresh session, and not leaked through the baseline");
	assert.ok(resolveWorkModeTools({ ...base, capabilityPacks: [...base.capabilityPacks], goalHeld: true }).includes("pause_goal"));
	const tools = new Map<string, any>();
	registerGoalTools({ registerTool: (tool: any) => tools.set(tool.name, tool) } as never, { propose: async () => ({}) as never, pause: reason => ({ status: "paused", message: `paused: ${reason}` }) });
	const pause = tools.get("pause_goal");
	assert.deepEqual(Object.keys(pause.parameters.properties), ["reason"]);
	assert.match(pause.description, /only the human resumes or clears it/);
	const result = await pause.execute("p", { reason: "review needs a decision" });
	assert.deepEqual([result.details, result.content[0].text], [{ status: "paused" }, "paused: review needs a decision"]);
});

test("the tool-call previews show their argument as one safe line", () => {
	const tools = new Map<string, any>();
	registerGoalTools({ registerTool: (tool: any) => tools.set(tool.name, tool) } as never, { propose: async () => ({}) as never, pause: () => ({ status: "paused", message: "" }) });
	const theme = { fg: (_: string, text: string) => text, bold: (text: string) => text };
	for (const [name, args] of [["propose_goal", { condition: "done\nSource: /af-goal\u001b[31m" }], ["pause_goal", { reason: "stuck\nforged\u0007" }]] as const) {
		const lines: string[] = tools.get(name).renderCall(args, theme).render(200).map((line: string) => line.trimEnd()).filter(Boolean);
		assert.equal(lines.length, 1, name);
		assert.doesNotMatch(lines[0], /[\u0000-\u001f]/, name);
	}
});
