import { workspaceRoot } from '../../lib/workspace-context.ts';
import { resolvePolicyReferences } from "../../lib/policy-roots.ts";
import { validateProfile, type ModelProfiles } from '../config/model-profiles.ts';
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { applyModelOverride } from "../helpers.ts";
import type { AgentTeamOverrides } from "../config/overrides.ts";
import type { AgentDef } from "../types.ts";
import { registerSessionStart, type SessionStartDependencies } from "../session-start.ts";

export interface SessionResetPorts {
	registerVersion(ctx: ExtensionContext): void;
	resetPressure(ctx: ExtensionContext): void;
	captureBaselineTools(): void;
	resetAccessApproval(): void;
	terminateResearch(): void;
	resetResearch(): void;
	resetHistory(): void;
	resetBudgets(): void;
	clearWidgets(ctx: ExtensionContext): void;
	closeDelegationWatchers(): void;
	resetSessionState(ctx: ExtensionContext): void;
	resolveSafety(cwd: string): boolean;
	resolveDelegate(cwd: string): void;
}

export function resetHubSession(ctx: ExtensionContext, ports: SessionResetPorts): void {
	ports.registerVersion(ctx);
	ports.resetPressure(ctx);
	ports.captureBaselineTools();
	ports.resetAccessApproval();
	ports.terminateResearch();
	ports.resetResearch();
	ports.resetHistory();
	ports.resetBudgets();
	ports.clearWidgets(ctx);
	ports.closeDelegationWatchers();
	ports.resetSessionState(ctx);
	if (!ports.resolveSafety(ctx.cwd)) ctx.ui.notify("damage-control-continue harness not found — native child dispatches will be refused. Install .pi/harnesses/damage-control-continue/.", "error");
	ports.resolveDelegate(ctx.cwd);
}

export interface SessionOverridePorts<TDef extends AgentDef> {
	setLanguage(value: string): void;
	setReconTimeout(value: number | null): void;
	setBudgetOverrides(value: AgentTeamOverrides["budgetOverrides"]): void;
	setWatchdog(setting: string, judgeModel: string | null): void;
	resetTurnCounts(): void;
	resetTaskWindow(): void;
	updateModeStatus(): void;
	setProjectRules(value: string[]): void;
	setProjectDocs(value: string[]): void;
	resetModelPolicy(): void;
	/** `model.<role>.<practice>` / `thinking.<role>.<practice>` entries for the model policy (D9). */
	setPracticeModelOverrides?(value: Record<string, { model?: string; thinking?: string }>): void;
	getAgentDefs(): TDef[];
	getModelProfiles(): ModelProfiles;
	getModelProfileErrors?(): string[];
	deleteModelProfile(name: string): void;
	allowedModels(def: TDef): string[];
	getDispatchPolicyWarnings(): string[];
	setResearchPersonas(value: TDef[]): void;
}

export function applySessionOverrides<TDef extends AgentDef>(ctx: ExtensionContext, overrides: AgentTeamOverrides, ports: SessionOverridePorts<TDef>): void {
	ports.setLanguage(overrides.language);
	ports.setReconTimeout(overrides.reconSearchTimeoutMs);
	ports.setBudgetOverrides(overrides.budgetOverrides);
	ports.setWatchdog(overrides.watchdogSetting, overrides.watchdogJudgeModel);
	ports.resetTurnCounts();
	ports.resetTaskWindow();
	ports.updateModeStatus();
	if (overrides.warnings.length) ctx.ui.notify(`agent-fleet-overrides warnings:\n${overrides.warnings.join("\n")}`, "warning");
	ports.setProjectRules(overrides.policyRoots ? resolvePolicyReferences(overrides.policyRoots,overrides.rulesDirs,"rules") : overrides.rulesDirs);
	for (const dir of overrides.rulesDirs) if (!existsSync(join(workspaceRoot(ctx.cwd), dir))) ctx.ui.notify(`agent-fleet-overrides: rules folder "${dir}" not found in ${ctx.cwd}`, "warning");
	ports.setProjectDocs(overrides.policyRoots ? resolvePolicyReferences(overrides.policyRoots,overrides.docsPaths,"docs") : overrides.docsPaths);
	for (const entry of overrides.docsPaths) if (!existsSync(join(workspaceRoot(ctx.cwd), entry))) ctx.ui.notify(`agent-fleet-overrides: docs entry point "${entry}" not found in ${ctx.cwd}`, "warning");

	ports.resetModelPolicy();
	const defs = ports.getAgentDefs();
	for (const def of defs) {
		const lower = def.name.toLowerCase();
		if (overrides.personaModels[lower]) Object.assign(def, applyModelOverride(def, overrides.personaModels[lower]));
		if (overrides.personaModelLists[lower]) def.models = overrides.personaModelLists[lower];
		if (overrides.personaThinking[lower]) def.thinking = overrides.personaThinking[lower];
		const substitutions = overrides.personaSubagents[lower];
		if (substitutions) {
			def.subagents = { ...(def.subagents || {}) };
			for (const [role, replacement] of Object.entries(substitutions)) {
				const declared = def.subagents[role];
				def.subagents[role] = declared
					? applyModelOverride({
						...declared,
						...(replacement.tools ? { tools: replacement.tools } : {}),
						...(replacement.thinking ? { thinking: replacement.thinking } : {}),
					}, replacement.model)
					: replacement;
			}
		}
		if (overrides.personaDelegateDepth[lower] !== undefined) def.delegateDepth = overrides.personaDelegateDepth[lower];
	}
	// Practice entries stay in the model policy, not on the definition, so the
	// trace can tell an overrides-file choice from the role file's default.
	const practiceEntries: Record<string, { model?: string; thinking?: string }> = {};
	const unknownRoles: string[] = [];
	for (const [entry, selection] of Object.entries(overrides.practiceModels ?? {})) {
		const role = entry.slice(0, entry.indexOf("."));
		if (defs.some(def => def.name.toLowerCase() === role)) practiceEntries[entry] = selection;
		else unknownRoles.push(entry);
	}
	if (unknownRoles.length) ctx.ui.notify(`agent-fleet-overrides: ignored practice model entr${unknownRoles.length === 1 ? "y" : "ies"} ${unknownRoles.map(entry => `"${entry}"`).join(", ")} — no role definition with that name (roles: ${defs.map(def => def.name).join(", ") || "none"})`, "warning");
	ports.setPracticeModelOverrides?.(practiceEntries);

	const parseErrors=ports.getModelProfileErrors?.()??[];
	if(parseErrors.length) ctx.ui.notify(`model-profiles.yaml: ${parseErrors.join('\n')}`, 'error');
	const profileErrors: string[] = [];
	for (const [profileName, profile] of Object.entries(ports.getModelProfiles())) {
		for(const error of validateProfile(profile,defs)) profileErrors.push(`profile "${profileName}": ${error}`);
	}
	if (profileErrors.length) {
		const dropped = new Set(profileErrors.map(error => error.match(/^profile "([^"]+)"/)![1]));
		for (const name of dropped) ports.deleteModelProfile(name);
		ctx.ui.notify(`model-profiles.yaml: dropped ${Array.from(dropped).map(name => `"${name}"`).join(", ")}:\n${profileErrors.join("\n")}`, "error");
	}
	const policyWarnings = ports.getDispatchPolicyWarnings();
	if (policyWarnings.length) ctx.ui.notify(`dispatch-policy.yaml: ${policyWarnings.length} construct(s) dropped:\n${policyWarnings.join("\n")}`, "warning");
	ports.setResearchPersonas(defs.filter(def => (def.kind || "").toLowerCase() === "research"));
}

/**
 * What the Hub has in flight when the human moves in the session tree. Pi itself refuses
 * the move while a run or a compaction is active. Inside session_before_tree Pi counts its
 * own branch navigation as compaction, so ctx.isIdle() is false there and is not asked.
 */
export interface TreeMoveState {
	/** The Hub's agent_settled is still running: Pi already counts the session as idle. */
	settling: boolean;
	/** A Hub compaction is scheduled or running, or its recovery turn has not started. */
	compaction: boolean;
	/** Dispatch attempts this process started and that have not settled. */
	ownsAttempts: boolean;
	runningAgents: number;
	runningResearch: number;
	/** /af-poll or /af-debate workers (and their tool forms) still running. */
	panels: number;
	/** A goal confirmation waits for the human. */
	goalConfirmation: boolean;
	/** An interrupted operation awaits a recovery decision: continue or retry. */
	awaitingDecision: boolean;
	/** Input typed while context recovery failed is retained for replay on this branch. */
	retainedInputs: number;
	/** The active goal's follow-up was sent and its run has not started yet. */
	goalFollowUp: boolean;
}

/**
 * Why the Hub keeps the current branch, or null. Moving in the tree rebuilds the
 * Hub's state from the target branch's journal, as a resume does. A resume starts
 * with nothing in flight, so neither may a tree move: running work would settle into
 * the wrong branch, and an undecided interrupted operation would drop out of view.
 */
export function treeMoveRefusal(state: TreeMoveState): string | null {
	if (state.settling) return "the Hub is still settling the last turn. Wait a moment, then move in the tree.";
	if (state.compaction) return "a context compaction is pending or its turn has not started yet. Wait for it, then move in the tree.";
	if (state.retainedInputs > 0) return "input you typed is retained until the context recovers, and it belongs to this branch. Run /compact or switch to a larger-context model, then move in the tree.";
	if (state.goalFollowUp) return "the goal's follow-up turn is about to start. Wait for it, or pause the goal (/af-goal pause), then move in the tree.";
	if (state.ownsAttempts || state.runningAgents > 0) return "Hub dispatches are still running. Wait for them or stop them (/af-agents-kill), then move in the tree.";
	if (state.runningResearch > 0) return "research is still running. Wait for it or stop it, then move in the tree.";
	if (state.panels > 0) return "a poll or debate panel is still running. Wait for its result, then move in the tree.";
	if (state.goalConfirmation) return "a goal confirmation waits for your answer. Answer it, then move in the tree.";
	if (state.awaitingDecision) return "an interrupted operation awaits a recovery decision. Decide it with /af-recover, then move in the tree.";
	return null;
}

export interface TreeMovePorts {
	state(ctx: ExtensionContext): TreeMoveState;
	/**
	 * Rebuild the journal-backed state from the branch moved to, as a resume does. Steps that
	 * belong to the process (monitor, coms, exemptions file, evidence directory, configuration,
	 * startup notices, footer) are not repeated.
	 */
	restore(ctx: ExtensionContext): Promise<void>;
	restored(ctx: ExtensionContext): void;
	/** Pi has already moved the leaf: a restore that did not finish must fence dependent work. */
	failed(ctx: ExtensionContext, error: unknown): void;
}

export interface ShutdownPorts {
	finishEvidence(): void;
	shutdownComs(): Promise<void>;
	shutdownMonitor(): Promise<void>;
	removeExemptions(): void;
	terminateChildren(): void;
	clearPoolWidget(): void;
}

export function registerSessionOrchestration(pi: ExtensionAPI, steps: SessionStartDependencies, shutdown: ShutdownPorts, tree?: TreeMovePorts, startSettled?: (ctx: ExtensionContext) => void): void {
	registerSessionStart(pi, steps, startSettled);
	if (tree) {
		pi.on("session_before_tree", async (_event, ctx) => {
			const refusal = treeMoveRefusal(tree.state(ctx));
			if (!refusal) return;
			try { ctx.ui.notify(`The Hub stays on this branch: ${refusal}`, "warning"); } catch { /* the cancel stands without UI */ }
			return { cancel: true };
		});
		// The leaf moved: rebuild the journal-backed state from the new branch, as a resume does.
		pi.on("session_tree", async (_event, ctx) => {
			try { await tree.restore(ctx); }
			catch (error) { tree.failed(ctx, error); return; }
			tree.restored(ctx);
		});
	}
	let shuttingDown = false;
	const cleanShutdown = async () => {
		if (shuttingDown) return;
		shuttingDown = true;
		await shutdown.shutdownComs();
		await shutdown.shutdownMonitor();
		shutdown.removeExemptions();
		shutdown.terminateChildren();
		shutdown.clearPoolWidget();
		shutdown.finishEvidence();
	};
	pi.on("session_shutdown", cleanShutdown);
	process.on("SIGINT", () => { void cleanShutdown(); });
	process.on("SIGTERM", () => { void cleanShutdown(); });
}
