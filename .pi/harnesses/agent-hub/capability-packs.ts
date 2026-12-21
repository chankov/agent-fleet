import type { CapabilityConfirmationState } from "./capability-confirmation.ts";

export const CAPABILITY_PACKS = ["core", "fleet", "verification", "peer", "workspace", "compaction"] as const;
export type CapabilityPack = (typeof CAPABILITY_PACKS)[number];
export type ContextState = "normal" | "approaching-compaction" | "imminent-compaction";

export interface PendingOperation {
	pack: Exclude<CapabilityPack, "core">;
	kind: string;
}

export interface CapabilityResolutionInput {
	userText: string;
	/** The task's declared risk and scope. */
	process?: { risk: string; scope: string };
	taskPacks: readonly CapabilityPack[];
	/** Provisional packs persist as provisional; they must never silently become active. */
	provisionalPacks?: readonly CapabilityPack[];
	comsReady: boolean;
	herdrReady: boolean;
	pendingOperations: readonly PendingOperation[];
	contextState: ContextState;
	/** Only an explicit lifecycle action may shrink task-scoped packs. */
	newTask?: boolean;
	/** A Hub goal was requested or is held for this task: its checklist lives in the ledger. */
	goal?: boolean;
}

export type CapabilityReason =
	| "core"
	| "inactive"
	| "operator-default"
	| "explicit-fleet"
	| "explicit-verification"
	| "risk-scope-verification"
	| "explicit-peer"
	| "explicit-workspace"
	| "explicit-compaction"
	| "approaching-compaction"
	| "imminent-compaction"
	| "ambiguous-fleet"
	| "ambiguous-peer"
	| "ambiguous-workspace"
	| "task-retained"
	| "pending-operation"
	| "goal-active";

export interface CapabilityResolution {
	active: CapabilityPack[];
	provisional: CapabilityPack[];
	reasons: Record<CapabilityPack, CapabilityReason>;
	confirmationRequired: CapabilityPack[];
	/** Persist this compact state for the current task; it contains no user text. */
	nextTaskPacks: CapabilityPack[];
}

/** Session-safe capability metadata. It intentionally contains no user message. */
export interface PersistedCapabilityState {
	taskPacks: CapabilityPack[];
	active: CapabilityPack[];
	provisional: CapabilityPack[];
	reasons: Record<CapabilityPack, CapabilityReason>;
	confirmationRequired: CapabilityPack[];
	confirmation: CapabilityConfirmationState;
}

export function persistedCapabilityState(resolution: CapabilityResolution, confirmation: CapabilityConfirmationState = {}): PersistedCapabilityState {
	return {
		taskPacks: resolution.nextTaskPacks,
		active: resolution.active,
		provisional: resolution.provisional,
		reasons: resolution.reasons,
		confirmationRequired: resolution.confirmationRequired,
		confirmation,
	};
}

export function latestPersistedCapabilityState(entries: readonly unknown[]): PersistedCapabilityState | null {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: unknown; customType?: unknown; data?: Partial<PersistedCapabilityState> } | null;
		if (entry?.type !== "custom" || entry.customType !== "agent-hub-capability-packs") continue;
		const data = entry.data;
		if (!data || !Array.isArray(data.taskPacks) || !Array.isArray(data.active) || !Array.isArray(data.provisional) || !Array.isArray(data.confirmationRequired) || !data.reasons) continue;
		const valid = (packs: unknown[]): packs is CapabilityPack[] => packs.every(pack => typeof pack === "string" && CAPABILITY_PACKS.includes(pack as CapabilityPack));
		if (!valid(data.taskPacks) || !valid(data.active) || !valid(data.provisional) || !valid(data.confirmationRequired)) continue;
		const defaults: Record<CapabilityPack, CapabilityReason> = { core: "core", fleet: "inactive", verification: "inactive", peer: "inactive", workspace: "inactive", compaction: "inactive" };
		return {
			taskPacks: ordered(data.taskPacks), active: ordered(data.active), provisional: ordered(data.provisional),
			reasons: { ...defaults, ...data.reasons },
			confirmationRequired: ordered(data.confirmationRequired),
			confirmation: data.confirmation && typeof data.confirmation === "object" ? data.confirmation as CapabilityConfirmationState : {},
		};
	}
	return null;
}

function matches(text: string, expression: RegExp): boolean {
	return expression.test(text);
}

function isAvailable(pack: CapabilityPack, input: CapabilityResolutionInput): boolean {
	return pack !== "peer" || input.comsReady
		? pack !== "workspace" || input.herdrReady
		: false;
}

/**
 * Resolves semantic operation families locally. The input text is inspected only
 * for this call; no raw text is included in the resolution or persisted state.
 */
function intentFor(text: string): Record<Exclude<CapabilityPack, "core">, boolean> {
	const normalized = text.toLowerCase();
	return {
		fleet: matches(normalized, /\b(dispatch|delegate|delegation|specialist|research(?:\s+helper)?|spawn\s+(?:an?\s+)?agent)\b/),
		// Language is supplementary discovery only. Writable-operation acceptance is
		// enforced independently by the dispatch task contract.
		verification: matches(normalized, /\b(verification|verify|acceptance\s+(?:criteria|gate|work)|assertions?|parity)\b/)
			|| matches(normalized, /(?:провери|проверка|критери(?:и|ите)\s+за\s+приемане|приемателн(?:и|ите)\s+критерии|верификац)/),
		// "comms" is how the channel is usually spelled and dictated; an external or peer reviewer is one.
		peer: explicitPeerIntent(normalized),
		workspace: matches(normalized, /\b(herdr|(?:open|spawn)\s+(?:a\s+)?pane|watcher|notify|notification)\b/),
		compaction: matches(normalized, /\b(compaction|request_compaction|compact\s+(?:the\s+)?(?:context|conversation|session))\b/),
	};
}

export function explicitPeerIntent(text: string): boolean {
	return /\b(comm?s|existing\s+peer|claude(?:-|\s+)reviewer|(?:external|peer)\s+reviewer|peer\s+(?:message|reply|channel)|message\s+(?:the\s+)?peer)\b/i.test(text);
}

function ambiguousPack(text: string, input: CapabilityResolutionInput): CapabilityPack | null {
	const normalized = text.toLowerCase();
	if (input.comsReady && matches(normalized, /\b(contact|message|reach)\s+(them|someone)\b/)) return "peer";
	if (input.herdrReady && matches(normalized, /\b(start|open)\s+(it|something)\s+(somewhere|else)\b/)) return "workspace";
	if (matches(normalized, /\b(somebody|someone|another\s+person)\s+else\s+(?:to\s+)?(?:handle|do|work)\b/)) return "fleet";
	return null;
}

function ordered(packs: Iterable<CapabilityPack>): CapabilityPack[] {
	const set = new Set(packs);
	return CAPABILITY_PACKS.filter(pack => set.has(pack));
}

/** A pure, deterministic resolver for the model-visible capability profile. */
export function resolveCapabilityPacks(input: CapabilityResolutionInput): CapabilityResolution {
	const intent = intentFor(input.userText);
	const active = new Set<CapabilityPack>(["core"]);
	const provisional = new Set<CapabilityPack>();
	const reasons: Record<CapabilityPack, CapabilityReason> = {
		core: "core", fleet: "inactive", verification: "inactive", peer: "inactive", workspace: "inactive", compaction: "inactive",
	};
	const activate = (pack: CapabilityPack, reason: CapabilityReason) => {
		if (!isAvailable(pack, input)) return;
		active.add(pack);
		reasons[pack] = reason;
	};

	if (!input.newTask) {
		for (const pack of input.taskPacks) {
			if (pack !== "core" && pack !== "compaction") activate(pack, "task-retained");
		}
		for (const pack of input.provisionalPacks ?? []) {
			if (pack !== "core" && pack !== "compaction" && isAvailable(pack, input)) {
				provisional.add(pack);
				reasons[pack] = `ambiguous-${pack}` as CapabilityReason;
			}
		}
	}
	for (const operation of input.pendingOperations) activate(operation.pack, "pending-operation");

	if (intent.fleet) activate("fleet", "explicit-fleet");
	if (intent.verification) activate("verification", "explicit-verification");
	if (input.process?.risk === "high" || input.process?.scope === "wide") activate("verification", "risk-scope-verification");
	// A goal keeps the ledger tools; a more specific reason, when present, is kept.
	if (input.goal && !active.has("verification")) activate("verification", "goal-active");
	if (intent.peer) activate("peer", "explicit-peer");
	if (intent.workspace) activate("workspace", "explicit-workspace");
	if (intent.compaction) activate("compaction", "explicit-compaction");
	if (input.contextState === "approaching-compaction") activate("compaction", "approaching-compaction");
	if (input.contextState === "imminent-compaction") activate("compaction", "imminent-compaction");

	// The operator always holds its delegation tools: whether to delegate is its
	// judgment, not a keyword match on the user's wording (PHILOSOPHY, 2026-11-11).
	// More specific reasons (explicit, retained, leased) are kept when present.
	if (!active.has("fleet")) activate("fleet", "operator-default");
	provisional.delete("fleet");

	const ambiguous = ambiguousPack(input.userText, input);
	if (ambiguous && !active.has(ambiguous) && isAvailable(ambiguous, input)) {
		provisional.add(ambiguous);
		reasons[ambiguous] = `ambiguous-${ambiguous}` as CapabilityReason;
	}

	const activePacks = ordered(active);
	const provisionalPacks = ordered(provisional);
	const nextTaskPacks = ordered(activePacks.filter(pack => pack !== "core" && pack !== "compaction"));
	return { active: activePacks, provisional: provisionalPacks, reasons, confirmationRequired: provisionalPacks, nextTaskPacks };
}
