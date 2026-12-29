import {chatLines,chatTransition,type ChatView} from '../../lib/fleet-codex-chat-view.ts';
import type {BootstrapChatRow} from '../../../agent-fleet/scripts/lib/fleet-codex-bootstrap.ts';
import type {BootstrapNamespace} from '../../lib/fleet-notification-bootstrap.ts';
import {namespaceKey} from '../../lib/fleet-codex-namespace.ts';
import { Key, matchesKey, truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";
import type { ChildProcess } from "node:child_process";
import type { ModelPolicy } from "../policy/models.ts";
import type { ResearchState } from "../research/runtime.ts";
import type { DetailAgentDef, DetailAgentState, DetailUiContext } from "./detail-panel.ts";
import type { DelegationChild } from "../dispatch-core.ts";
import type { FleetRow, ProactiveFindingView, ProactiveSessionView, TaskTriageSessionView } from "../../lib/fleet-read-model.ts";
import { safeTerminalText } from "../../lib/fleet-strip-view.ts";
import { proactiveReviewLines, openProactiveEvidence, proactiveEvidenceContent, evidenceScroll, normalizeFleetDetailInput, type FleetDetailKey } from "../../lib/fleet-detail-view.ts";
import { evidenceLines } from "./detail-panel.ts";
import { summarise, unionMs } from "../../lib/fleet-read-model.ts";
import { operatorLineShown, type OperatorView } from "../../lib/operator-view.ts";
import { attachFleetDashboardTicker } from "../../lib/fleet-dashboard-ops.ts";
import { dashboardTransition, renderFleetDashboard, FLEET_CHROME_ROWS, type DashboardConfirm } from "../../lib/fleet-dashboard-view.ts";
import { modelPickerTransition, renderFleetSubstitutionPicker, type FleetModelChoice } from "../../lib/fleet-detail-view.ts";
import { FULLSCREEN_OVERLAY, bodyRows, clampScroll, fitToHeight } from "../../lib/fleet-overlay.ts";
import { createPanelResources } from "../../lib/fleet-panel.ts";
import { reconcileSelection, type Selection } from "../../lib/fleet-selection.ts";
import { THINKING_LEVELS } from "../config/overrides.ts";
import { resolveThinkingLevel } from "../presentation.ts";
import type { HistoryEntry } from "./history-store.ts";

export interface DashboardAgentState<TDef extends DetailAgentDef> extends DetailAgentState {
	def: TDef;
	task: string;
	toolCount: number;
	elapsed: number;
	lastWork: string;
	contextPct: number;
	contextTokens: number;
	histEntry?: HistoryEntry;
	delegations?: Map<string, DelegationChild>;
	lastBackend?: "native" | "coms";
	comsPeerModel?: string;
	proc?: ChildProcess;
	comsAbort?: () => void;
	killedByOperator?: boolean;
	runCount: number;
}

export interface FleetDashboardDeps<TDef extends DetailAgentDef, TAgent extends DashboardAgentState<TDef>, TResearch extends ResearchState<TDef>> {
	getAgents(): ReadonlyMap<string, TAgent>;
	onThinkingChanged(): void;
 openSystem1?(ctx: DetailUiContext): Promise<void>;
	getResearch(): ReadonlyMap<number, TResearch>;
	getShowFinished(): boolean;
	setShowFinished(value: boolean): void;
	getFilter(): string;
	setFilter(value: string): void;
	getFleetRows(now: number, unfiltered: boolean): FleetRow[];
	getProactive?(): ProactiveSessionView | undefined;
	getTaskTriage?(): TaskTriageSessionView | undefined;
	getGoalBadge?(): string | undefined;
	/** The operator's own turn, as the strip below the editor shows it. */
	getOperator?(now: number): OperatorView | null;
	readProactiveEvidence?(finding: ProactiveFindingView): string | null;
	actions: {
		open(key: string, runToken: string | undefined, ctx: DetailUiContext, verbose?: boolean): Promise<boolean>;
		execute(action: "kill" | "restart", key: string, runToken: string | undefined, ctx: DetailUiContext): Promise<void>;
	};
	parseResearchHandle(value: string): number | null;
	displayName(name: string): string;
	shortModel(model: string | undefined): string;
	thinkingSuffix(thinking: string | undefined): string;
	modelWithThinking(def: TDef): string;
	resolvedThinking(def: TDef): string | undefined;
	abbreviatePeerModel(model: string): string;
	modelPolicy: ModelPolicy<TDef>;
	loadAvailableModels(ctx: DetailUiContext, current?: string): Promise<FleetModelChoice[] | null>;
	openDetail(row: FleetRow, ctx: DetailUiContext, verbose?: boolean): Promise<boolean>;
	openHistory(ctx: DetailUiContext): Promise<void>;
	/** `c` — the Fleet config screen (/af-config) opened from the dashboard; q/Esc there returns here. */
	openConfig?(ctx: DetailUiContext): Promise<void>;
	modelWorkBlocked(ctx: DetailUiContext): boolean;
	restartSpecialist(state: TAgent, ctx: DetailUiContext): Promise<void>;
	removeResearch(state: TResearch, ctx: DetailUiContext): void;
	killSpecialistProcess(state: TAgent): void;
	abortComs(state: TAgent): void;
	getComsLines(width: number, theme: { fg(color: string, text: string): string }): string[];
 getConnectionLines?(width:number,theme:{fg(color:string,text:string):string}):string[];
 getCodexChats?():BootstrapChatRow[];
 codexChatAction?(kind:'enable'|'disable'|'preflight',namespace:BootstrapNamespace,ctx:DetailUiContext):Promise<void>;
}

type SubstitutionPicker = { stage: "source" | "target"; source?: string; choices: FleetModelChoice[]; index: number; scrollOffset: number };

export function createFleetDashboard<TDef extends DetailAgentDef, TAgent extends DashboardAgentState<TDef>, TResearch extends ResearchState<TDef>>(deps: FleetDashboardDeps<TDef, TAgent, TResearch>) {
	function fleetRows(unfiltered = false, now = Date.now()): FleetRow[] {
		return deps.getFleetRows(now, unfiltered);
	}

	function substitutionSourceChoices(): FleetModelChoice[] {
		return deps.modelPolicy.allKnownModels().map(spec => { const target = deps.modelPolicy.getSubstitution(spec); return { spec, label: target ? `${spec} → ${target} (active this session)` : spec }; });
	}

	function changeThinking(row: FleetRow | undefined, direction: -1 | 1, ctx: DetailUiContext): void {
		if (!row) return;
		const researchId = row.kind === "research" ? deps.parseResearchHandle(row.key) : null;
		const research = researchId == null ? undefined : deps.getResearch().get(researchId);
		const def = row.kind === "specialist" ? deps.getAgents().get(row.key)?.def : research?.persona ? research.def : undefined;
		if (!def || row.backend === "coms") {
			ctx.ui.notify("Thinking can only be changed for native specialist or research personas.", "warning");
			return;
		}
		const current = resolveThinkingLevel(deps.resolvedThinking(def));
		const index = THINKING_LEVELS.findIndex(level => level === current);
		const picked = THINKING_LEVELS[Math.max(0, Math.min(THINKING_LEVELS.length - 1, index + direction))];
		if (picked === current) return;
		deps.modelPolicy.setThinkingOverride(def.name, picked);
		deps.onThinkingChanged();
		ctx.ui.notify(`${deps.displayName(def.name)} thinking → ${picked} (session only; applies on next ${row.kind === "research" ? "spawn_research" : "dispatch"})`, "info");
	}

	async function restartRow(selected: FleetRow, ctx: DetailUiContext): Promise<void> {
		if (deps.modelWorkBlocked(ctx)) return;
		await deps.actions.execute("restart", selected.key, selected.runToken, ctx);
	}

	async function openFleetDashboard(ctx: DetailUiContext, startSubstitution = false): Promise<void> {
		const resources = createPanelResources(), selection: Selection = { index: 0 };
  let connections=false,connectionOffset=0;
  const chats:ChatView={detail:false,offset:0},chatAction:{afterClose?:()=>Promise<void>}={};
		let scrollOffset = 0, filtering = false, detailVerbose = false, confirm: DashboardConfirm = null;
		let reviewHistory = false, historyIndex = 0, findingIndex = 0, historyOffset = 0, evidence: string | null | undefined, evidenceFinding: ProactiveFindingView | undefined, evidenceOffset = 0;
		const history = () => deps.getProactive?.()?.owners.flatMap(owner => owner.history.map(review => ({ owner, review }))) ?? [];
		let picker: SubstitutionPicker | null = startSubstitution ? { stage: "source", choices: substitutionSourceChoices(), index: 0, scrollOffset: 0 } : null;
		const toInput = (data: string) => { const key: FleetDetailKey | undefined = matchesKey(data, Key.up) ? "up" : matchesKey(data, Key.down) ? "down" : matchesKey(data, Key.pageUp) ? "pageUp" : matchesKey(data, Key.pageDown) ? "pageDown" : matchesKey(data, Key.home) ? "home" : matchesKey(data, Key.end) ? "end" : matchesKey(data, Key.enter) ? "enter" : matchesKey(data, Key.escape) ? "escape" : undefined; return normalizeFleetDetailInput(data, key); };
		try { await ctx.ui.custom((tui: any, theme: any, _kb: any, done: (result?: unknown) => void) => {
			attachFleetDashboardTicker(resources, () => tui.requestRender());
			return { render: (w: number) => { const now = Date.now(), rows = fleetRows(false, now); reconcileSelection(selection, rows);
    if(connections&&deps.getCodexChats){const items=deps.getCodexChats(),height=Math.max(4,tui.terminal?.rows??24),content=chatLines(chats,items),body=height-3,index=items.findIndex(r=>namespaceKey(r.namespace)===chats.selected);if(!chats.detail){if(index<chats.offset)chats.offset=Math.max(0,index);if(index>=chats.offset+body)chats.offset=index-body+1;}chats.offset=clampScroll(chats.offset,content.length,body);return fitToHeight(['Codex chats — cached data, not live delivery proof',...content.slice(chats.offset,chats.offset+body),chats.detail?'↑↓ scroll · e enable/reconnect · d disable · p preflight · q/Esc list':'↑↓ select chat · Enter details · e enable/reconnect · d disable · p preflight · q/Esc back'].map(line=>truncateToWidth(safeTerminalText(line),w)),height);}
    if(connections){const height=Math.max(4,tui.terminal?.rows??24),content=deps.getConnectionLines?.(w,theme)??['Connection status unavailable'];connectionOffset=clampScroll(connectionOffset,content.length,height-3);return fitToHeight(['Chat connections — observed state, not delivery proof',...content.slice(connectionOffset,connectionOffset+height-3),'↑↓ / PgUp/PgDn/Home/End scroll · q/Esc back'].map(line=>truncateToWidth(safeTerminalText(line),w)),height);}
    const comsLines = deps.getComsLines(w, theme); const body = bodyRows(tui.terminal?.rows, FLEET_CHROME_ROWS + comsLines.length, 0); if (evidence !== undefined) return fitToHeight(evidenceLines(evidence, w, body, evidenceOffset, evidenceFinding), body + FLEET_CHROME_ROWS + comsLines.length);
				if (picker) return renderFleetSubstitutionPicker(picker.stage, picker.source, picker.choices, picker, w, body, theme);
				if (reviewHistory) { const entries = history(), selected = entries[Math.min(historyIndex, entries.length - 1)]; const heading = selected ? `${safeTerminalText(selected.owner.owner)} · ${safeTerminalText(selected.owner.attempt)} · review ${historyIndex + 1}/${entries.length}` : "Review history unavailable"; const chosen = selected?.review.findings[findingIndex]; const lines = selected ? proactiveReviewLines({ ...selected.review, findings: chosen ? [chosen] : [] }, w) : []; const visible = [heading, ...lines.slice(historyOffset, historyOffset + Math.max(0, body - 2)), `↑↓ review · PgUp/PgDn/Home/End scroll · n finding ${chosen ? findingIndex + 1 : 0}/${selected?.review.findings.length ?? 0} · e evidence · q/Esc back`]; return fitToHeight(visible.map(line => truncateToWidth(line, w)), body + FLEET_CHROME_ROWS + comsLines.length); }
				const operator = deps.getOperator?.(now);
				// The operator line, when shown, takes the first row of the list (fleet-dashboard-view.ts).
				const taskTriage = deps.getTaskTriage?.(), listBody = operator !== undefined && body > 0 && operatorLineShown(operator, rows.some(row => row.status === "running")) ? body - 1 : body;
				if (listBody > 0 && rows.length) { if (selection.index < scrollOffset) scrollOffset = selection.index; else if (selection.index >= scrollOffset + listBody) scrollOffset = selection.index - listBody + 1; }
				scrollOffset = clampScroll(scrollOffset, rows.length, listBody); const summary = summarise(rows); const lines = renderFleetDashboard({ operator, now, rows, selection, scrollOffset, filterQuery: deps.getFilter(), showFinished: deps.getShowFinished(), confirmation: confirm && confirm.until > now ? `press ${confirm.action === "kill" ? "x" : "r"} again to ${confirm.action} ${rows.find(row => row.key === confirm!.key && row.runToken === confirm!.runToken)?.name ?? "agent"}` : undefined, summary: { ...summary, wallMs: unionMs(summary.intervals) }, proactive: deps.getProactive?.(), taskTriage, goalBadge: deps.getGoalBadge?.(), comsLines }, w, body, theme, { visibleWidth, truncateToWidth }); if (deps.getProactive?.()?.owners.some(owner => owner.history.length)) lines[body + 3] = truncateToWidth(" ←→ thinking · 1 System 1 communication · p reviews · h history · Enter detail · q/Esc close", w); if (deps.openSystem1 && !deps.getProactive?.()?.owners.some(owner => owner.history.length)) lines[body + 3] = truncateToWidth(" ←→ thinking · 1 System 1 communication · h history · Enter detail · q/Esc close", w); lines[body+3]=truncateToWidth(' 2 chats · '+lines[body+3],w);return lines; },
				handleInput: async (data: string) => { if(chatAction.afterClose)return;const now = Date.now(), rows = fleetRows(false, now); reconcileSelection(selection, rows); const body = bodyRows(tui.terminal?.rows, FLEET_CHROME_ROWS + deps.getComsLines(tui.terminal?.columns ?? 80, theme).length, 0), input = toInput(data);
     if(connections&&deps.getCodexChats){const intent=chatTransition(input,chats,deps.getCodexChats());if(intent==='back')connections=false;else if(intent==='presence_required')ctx.ui.notify('No unambiguous fresh native presence; call fleet_diagnostics in the exact Codex chat. There is no automatic probe/start/replay.','warning');else if(intent&&deps.codexChatAction){chatAction.afterClose=()=>deps.codexChatAction!(intent.action,intent.namespace,ctx);done();return;}tui.requestRender();return;}
     if(connections){if(input==='\u001b'||input==='q')connections=false;else connectionOffset=evidenceScroll(input,connectionOffset,deps.getConnectionLines?.(tui.terminal?.columns??80,theme).length??0,Math.max(1,(tui.terminal?.rows??24)-3));tui.requestRender();return;}
     if(input==='2'&&!filtering&&!picker&&!reviewHistory&&evidence===undefined){connections=true;connectionOffset=0;chats.offset=0;chats.detail=false;confirm=null;tui.requestRender();return;}
					if (evidence !== undefined) { if (input === "\u001b" || input === "q") { evidence = undefined; evidenceFinding = undefined; } else evidenceOffset = evidenceScroll(input, evidenceOffset, proactiveEvidenceContent(evidence, evidenceFinding, tui.terminal?.columns ?? 80).length, body); tui.requestRender(); return; }
					if (reviewHistory) {
						const entries = history();
						if (input === "\u001b" || input === "q") reviewHistory = false;
						else if (input === "\u001b[A" || input === "k") { historyIndex = Math.max(0, historyIndex - 1); findingIndex = 0; historyOffset = 0; }
						else if (input === "\u001b[B" || input === "j") { historyIndex = Math.min(Math.max(0, entries.length - 1), historyIndex + 1); findingIndex = 0; historyOffset = 0; }
						else if (["\u001b[5~", "\u001b[6~", "\u001b[H", "\u001b[F"].includes(input)) { const selected = entries[historyIndex]?.review; const chosen = selected?.findings[findingIndex]; const lines = selected ? proactiveReviewLines({ ...selected, findings: chosen ? [chosen] : [] }, tui.terminal?.columns ?? 80) : []; historyOffset = evidenceScroll(input, historyOffset, lines.length, Math.max(1, body - 2)); }
						else if (input === "n") { const count = entries[historyIndex]?.review.findings.length ?? 0; findingIndex = count ? (findingIndex + 1) % count : 0; historyOffset = 0; }
						else if (input === "e") { const item = entries[historyIndex], finding = item?.review.findings[findingIndex]; evidenceOffset = 0; evidence = finding && deps.readProactiveEvidence ? openProactiveEvidence(finding, (handle, digest, snapshot, unit, excerpt) => {
							const current = history().find(({ owner, review }) => owner.runToken === finding.runToken && review.turnId === item.review.turnId);
							return current?.review.findings.some(ref => ref.id === finding.id && ref.snapshotHandle === handle && ref.snapshotHash === digest && ref.snapshotId === snapshot && ref.unitId === unit && ref.excerptHash === excerpt) ? deps.readProactiveEvidence!(finding) : null;
						}) : null; evidenceFinding = evidence !== null ? finding : undefined; }
						tui.requestRender(); return;
					}
					if (input === "1" && !filtering && !picker && deps.openSystem1) { confirm = null; await deps.openSystem1(ctx); tui.requestRender(); return; }
					if (input === "p" && !filtering && !picker) { reviewHistory = true; historyIndex = Math.max(0, history().length - 1); findingIndex = 0; tui.requestRender(); return; }
					if (picker) { const action = modelPickerTransition(input, picker, picker.choices.length, body); if (action === "cancel") { if (picker.stage === "target") { const source = picker.source, choices = substitutionSourceChoices(), index = Math.max(0, choices.findIndex(choice => choice.spec === source)); picker = { stage: "source", choices, index, scrollOffset: index }; } else picker = null; } else if (action === "select") { const picked = picker.choices[picker.index]?.spec; if (picked && picker.stage === "source") { const targets = await deps.loadAvailableModels(ctx, deps.modelPolicy.getSubstitution(picked)); if (targets) { const current = deps.modelPolicy.getSubstitution(picked), index = Math.max(0, targets.findIndex(choice => choice.spec === current)); picker = { stage: "target", source: picked, choices: targets, index, scrollOffset: index }; } } else if (picked && picker.source) { await deps.modelPolicy.applySessionSubstitution(picker.source, picked, { loadAvailable: current => deps.loadAvailableModels(ctx, current), notify: (message, level) => ctx.ui.notify(message, level === "success" ? "info" : level) }); picker = null; } } tui.requestRender(); return; }
					if (!filtering && (matchesKey(data, Key.left) || matchesKey(data, Key.right))) {
						confirm = null;
						changeThinking(rows[selection.index], matchesKey(data, Key.left) ? -1 : 1, ctx);
						tui.requestRender(); return;
					}
					const state = { selection, scrollOffset, filtering, filterQuery: deps.getFilter(), showFinished: deps.getShowFinished(), confirm }, intent = dashboardTransition(input, state, rows, body, now); ({ scrollOffset, filtering, confirm } = state); deps.setFilter(state.filterQuery); deps.setShowFinished(state.showFinished);
					if (intent === "close") done(); else if (intent === "history") { confirm = null; await deps.openHistory(ctx); } else if (intent === "config") { confirm = null; if (deps.openConfig) await deps.openConfig(ctx); else ctx.ui.notify("Run /af-config or press Alt+, for the Fleet config screen.", "info"); } else if (intent === "substitute") { confirm = null; const choices = substitutionSourceChoices(); if (!choices.length) ctx.ui.notify("No configured persona or sub-role models are available as substitution sources.", "warning"); else picker = { stage: "source", choices, index: 0, scrollOffset: 0 }; } else if (intent && typeof intent === "object" && "open" in intent) { const selected = rows.find(row => row.key === intent.open); confirm = null; if (selected) detailVerbose = await deps.actions.open(selected.key, selected.runToken, ctx, detailVerbose); } else if (intent && typeof intent === "object" && "kill" in intent) { const selected = rows.find(row => row.key === intent.kill); if (selected) await deps.actions.execute("kill", selected.key, selected.runToken, ctx); else ctx.ui.notify("Selected fleet row no longer exists.", "warning"); } else if (intent && typeof intent === "object" && "restart" in intent) { const selected = rows.find(row => row.key === intent.restart); if (selected) await restartRow(selected, ctx); } tui.requestRender(); },
				invalidate() {}, dispose: () => resources.dispose() };
		}, FULLSCREEN_OVERLAY); } finally { resources.dispose(); }
  if(chatAction.afterClose)await chatAction.afterClose();
	}

	return { fleetRows, openFleetDashboard };
}
