import type { ExtensionContext, Theme } from "@mariozechner/pi-coding-agent";

export const SESSION_START_COMMANDS = [
	"/af-agents-list          Open Fleet Dashboard",
	"/af-agents-history       Timeline of agent runs — durations, parallel markers, grand total",
	"/af-context              Read-only full-screen context budget diagnostic",
	"/af-agent-model <persona>[.<role>] Switch a persona's or sub-role's model",
	"/af-agent-model-thinking <persona> Switch a persona's thinking level",
	"/af-models [profile]     Apply a named model profile to the roles",
	"/af-agent-models-substitute [src tgt] Pick/save a session-wide source → target model substitution",
	"/af-dispatch-policy      Show which members route to coms peers (dispatch-policy.yaml)",
	"/af-agents-kill <name|rN|all> Kill a frozen specialist or remove research helper(s)",
	"/af-agents-restart <name>     Kill + re-run a specialist's last task fresh",
	"/af-zoom <name|rN|child> Scrollable view of an agent / research / delegate-child stream",
	"/af-coms [--all|--project N] Refresh the coms peer pool",
	"/af-handoff <peer>       Hand the session off to a coms peer",
	"/af-goal [condition]     Hub goal: a confirmed condition the Hub keeps working toward (--ledger, pause, resume, clear)",
	"/af-compound [focus]     Capture session lessons into the project rules/docs",
	"/af-poll [--panel NAME]  Ask every voice in a model panel the same question",
	"/af-debate [--panel NAME] Cross-examine every voice in a model panel",
] as const;

export interface SessionStartNoticeData {
	workMode: string;
	/** Dispatchable role definitions on the roster (reviewer, editor). */
	roles: string;
	/** Role definitions that were not found; their dispatches are refused. */
	missingRoles: string;
	practiceCount: number;
	dispatchLabel: string;
	userLanguage: string;
	askUserLabel: string;
	comsLabel: string;
	fleetLabel: string;
}

export function buildSessionStartNotice(data: SessionStartNoticeData): string {
	return [
		`Work Mode: ${data.workMode} (direct tools and delegation)`,
		`Roles: researcher via spawn_research${data.roles ? `; ${data.roles} via dispatch_agent` : ""}${data.missingRoles ? ` (not installed: ${data.missingRoles})` : ""} · ${data.practiceCount} practices`,
		`Dispatch backends: ${data.dispatchLabel}`,
		`User-facing language: ${data.userLanguage} (override in .ai/agent-fleet-overrides.md)`,
		`ask_user: ${data.askUserLabel}; specialist questions go to operator triage via ASK_USER:`,
		`Coms: ${data.comsLabel}`,
		`Fleet: ${data.fleetLabel}`,
		"",
		...SESSION_START_COMMANDS,
	].join("\n");
}

export interface SessionFooterDependencies {
	ctx: ExtensionContext;
	version: string;
	getContextPercent?(): number | null;
	getModel(): string;
	getThinkingLevel(): string | undefined;
	thinkingSuffix(value: string | undefined): string;
	getHint(): string;
	/** `version` is null when the footer drops it to fit a narrow terminal. */
	renderLeft(theme: Theme, version: string | null, model: string, thinking: string): string;
	truncateToWidth(value: string, width: number): string;
	visibleWidth(value: string): number;
}

/**
 * One footer line that degrades by priority instead of clipping its right edge:
 * the version goes first, then the btw hint, then the Fleet hint, then the model is
 * shortened. The context gauge is never dropped; on the narrowest terminals it
 * shrinks to its percentage.
 */
function composeFooterLine(deps: SessionFooterDependencies, theme: Theme, width: number): string {
	const w = Math.max(0, Math.floor(width));
	const model = deps.getModel();
	const think = deps.thinkingSuffix(deps.getThinkingLevel());
	const pct = deps.getContextPercent ? deps.getContextPercent() ?? NaN : deps.ctx.getContextUsage()?.percent ?? 0;
	const percent = Number.isFinite(pct) ? `${Math.round(pct)}%` : "—";
	const filled = Number.isFinite(pct) ? Math.max(0, Math.min(10, Math.round(pct / 10))) : 0;
	const gauge = theme.fg("dim", `[${"#".repeat(filled)}${"-".repeat(10 - filled)}] ${percent} `);
	const separator = theme.fg("muted", "  ·  ");
	const fleetHint = theme.fg("dim", deps.getHint());
	const btwHint = (globalThis as { __btwActivated?: boolean }).__btwActivated
		? theme.fg("muted", "  ·  Alt+' ") + theme.fg("dim", "btw")
		: "";
	const join = (left: string, right: string) => left + " ".repeat(Math.max(1, w - deps.visibleWidth(left) - deps.visibleWidth(right))) + right;
	const layouts: Array<{ version: string | null; right: string }> = [
		{ version: deps.version, right: fleetHint + btwHint + separator + gauge },
		{ version: null, right: fleetHint + btwHint + separator + gauge },
		{ version: null, right: fleetHint + separator + gauge },
		{ version: null, right: gauge },
	];
	for (const layout of layouts) {
		const left = deps.renderLeft(theme, layout.version, model, think);
		if (deps.visibleWidth(left) + 1 + deps.visibleWidth(layout.right) <= w) return join(left, layout.right);
	}
	// Still too wide: shorten the model, never the gauge.
	const room = w - deps.visibleWidth(gauge) - 1;
	if (room >= 4) return join(deps.truncateToWidth(deps.renderLeft(theme, null, model, think), room), gauge);
	if (deps.visibleWidth(gauge) <= w) return " ".repeat(w - deps.visibleWidth(gauge)) + gauge;
	return " ".repeat(Math.max(0, w - deps.visibleWidth(percent))) + deps.truncateToWidth(theme.fg("dim", percent), w);
}

export function createSessionFooter(deps: SessionFooterDependencies) {
	return (_tui: unknown, theme: Theme, footerData: { getExtensionStatuses?(): ReadonlyMap<string, string> } | undefined) => ({
		dispose: () => {},
		invalidate() {},
		render(width: number): string[] {
			const lines = [deps.truncateToWidth(composeFooterLine(deps, theme, width), width)];
			const stt = footerData?.getExtensionStatuses?.().get("voice-stt");
			if (stt && stt.trim()) {
				const color = /REC/.test(stt) ? "accent" : "muted";
				lines.push(deps.truncateToWidth(theme.fg(color, ` ${stt}`), width));
			}
			return lines;
		},
	});
}
