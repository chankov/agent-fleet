import assert from "node:assert/strict";
import test from "node:test";

import {
	CAPABILITY_PACKS,
	latestPersistedCapabilityState,
	persistedCapabilityState,
	resolveCapabilityPacks,
	type CapabilityResolutionInput,
} from "./capability-packs.ts";

const base = (overrides: Partial<CapabilityResolutionInput> = {}): CapabilityResolutionInput => ({
	userText: "hello",
	taskPacks: [],
	comsReady: false,
	herdrReady: false,
	pendingOperations: [],
	contextState: "normal",
	...overrides,
});

const surface = (input: Partial<CapabilityResolutionInput> = {}) => {
	const resolution = resolveCapabilityPacks(base(input));
	return { active: resolution.active, provisional: resolution.provisional, confirmationRequired: resolution.confirmationRequired };
};

const explicitIntentCases: Array<{
		name: string;
		input?: Partial<CapabilityResolutionInput>;
		active: string[];
		provisional?: string[];
	}> = [
		{ name: "greeting exposes core and the operator's fleet", active: ["core", "fleet"] },
		{ name: "operator direct work still holds fleet tools", input: { userText: "Fix the parser and run its tests." }, active: ["core", "fleet"] },
				{ name: "explicit delegation enables fleet", input: { userText: "Delegate this to a specialist." }, active: ["core", "fleet"] },
		{ name: "explicit research enables fleet", input: { userText: "Spawn a research helper for this." }, active: ["core", "fleet"] },
		{ name: "a wide scope enables verification", input: { userText: "Implement this feature.", process: { risk: "low", scope: "wide" } }, active: ["core", "fleet", "verification"] },
		{ name: "a high risk enables verification", input: { userText: "Implement this feature.", process: { risk: "high", scope: "small" } }, active: ["core", "fleet", "verification"] },
		{ name: "explicit assertions enable verification", input: { userText: "Verify the acceptance criteria." }, active: ["core", "fleet", "verification"] },
		{ name: "equivalent Bulgarian acceptance request enables verification", input: { userText: "Провери критериите за приемане." }, active: ["core", "fleet", "verification"] },
		{ name: "explicit ready coms enables peer", input: { userText: "Send this through coms to the existing peer.", comsReady: true }, active: ["core", "fleet", "peer"] },
		{ name: "unready coms never enables peer", input: { userText: "Send this through coms to the existing peer.", comsReady: false }, active: ["core", "fleet"] },
		{ name: "the usual 'comms' spelling enables peer", input: { userText: "Ask the comms reviewer for a second opinion.", comsReady: true }, active: ["core", "fleet", "peer"] },
		{ name: "an external reviewer is a peer", input: { userText: "Have the external reviewer check the docs.", comsReady: true }, active: ["core", "fleet", "peer"] },
		{ name: "explicit ready pane enables workspace", input: { userText: "Open a Herdr pane for the watcher.", herdrReady: true }, active: ["core", "fleet", "workspace"] },
		{ name: "unready Herdr never enables workspace", input: { userText: "Open a Herdr pane for the watcher.", herdrReady: false }, active: ["core", "fleet"] },
		{ name: "explicit compaction enables compaction", input: { userText: "Please compact the conversation." }, active: ["core", "fleet", "compaction"] },
		{ name: "approaching context exposes compaction", input: { contextState: "approaching-compaction" }, active: ["core", "fleet", "compaction"] },
		{ name: "imminent context enables compaction", input: { contextState: "imminent-compaction" }, active: ["core", "fleet", "compaction"] },
		{ name: "ordinary compact code wording does not enable compaction", input: { userText: "Make this compact." }, active: ["core", "fleet"] },
		{ name: "mixed explicit intent enables each matching pack", input: { userText: "Delegate a specialist, message the peer on coms, and open a Herdr pane.", comsReady: true, herdrReady: true }, active: ["core", "fleet", "peer", "workspace"] },
	];

for (const row of explicitIntentCases) {
	test(`capability resolver: ${row.name}`, () => {
		const actual = surface(row.input);
		assert.deepEqual(actual.active, row.active);
		assert.deepEqual(actual.provisional, row.provisional ?? []);
		assert.deepEqual(actual.confirmationRequired, row.provisional ?? []);
	});
}

test("minimal changed-task verification does not require the heavy verification pack below a wide scope or a high risk", () => {
	for (const process of [{ risk: "unknown", scope: "unknown" }, { risk: "low", scope: "small" }, { risk: "low", scope: "read-only" }]) {
		assert.deepEqual(surface({ userText: "fully implement PLAN54", process }), {
			active: ["core", "fleet"], provisional: [], confirmationRequired: [],
		});
	}
});

test("readiness is a prerequisite and never becomes intent", () => {
	assert.deepEqual(surface({ comsReady: true, herdrReady: true }), {
		active: ["core", "fleet"], provisional: [], confirmationRequired: [],
	});
});

test("ambiguous execution gets only the smallest ready provisional pack", () => {
	// Fleet is always active for the operator, so ambiguous delegation needs no confirmation.
	assert.deepEqual(surface({ userText: "Could you get somebody else to handle this?" }), {
		active: ["core", "fleet"], provisional: [], confirmationRequired: [],
	});
	assert.deepEqual(surface({ userText: "Can you contact them about this?", comsReady: true }), {
		active: ["core", "fleet"], provisional: ["peer"], confirmationRequired: ["peer"],
	});
	assert.deepEqual(surface({ userText: "Can you start it somewhere?", herdrReady: true }), {
		active: ["core", "fleet"], provisional: ["workspace"], confirmationRequired: ["workspace"],
	});
	assert.deepEqual(surface({ userText: "Can you contact them about this?", comsReady: false }), {
		active: ["core", "fleet"], provisional: [], confirmationRequired: [],
	});
});

test("operator fleet uses the default reason only when no specific reason applies", () => {
	assert.equal(resolveCapabilityPacks(base()).reasons.fleet, "operator-default");
	assert.equal(resolveCapabilityPacks(base({ userText: "Delegate this." })).reasons.fleet, "explicit-fleet");
	assert.equal(resolveCapabilityPacks(base({ taskPacks: ["fleet"] })).reasons.fleet, "task-retained");
});

test("resolution is deterministic and reasons never retain user text", () => {
	const input = base({ userText: "Delegate a specialist and send a message through coms.", comsReady: true });
	const first = resolveCapabilityPacks(input);
	const second = resolveCapabilityPacks({ ...input, userText: `${input.userText}` });
	assert.deepEqual(first, second);
	assert.ok(Object.values(first.reasons).every(reason => !reason.includes("Delegate a specialist")));
	assert.equal(first.reasons.fleet, "explicit-fleet");
	assert.equal(first.reasons.peer, "explicit-peer");
});

test("provisional packs persist without silently becoming active", () => {
	const continued = resolveCapabilityPacks(base({
		userText: "continue direct work",
		provisionalPacks: ["peer"],
		comsReady: true,
	}));
	assert.deepEqual(continued.active, ["core", "fleet"]);
	assert.deepEqual(continued.provisional, ["peer"]);
	assert.deepEqual(continued.confirmationRequired, ["peer"]);

	// A legacy persisted provisional fleet is superseded by the operator's own fleet.
	const legacy = resolveCapabilityPacks(base({ provisionalPacks: ["fleet"] }));
	assert.deepEqual(legacy.provisional, []);

	const reset = resolveCapabilityPacks(base({ provisionalPacks: ["peer"], comsReady: true, newTask: true }));
	assert.deepEqual(reset.provisional, []);
});

test("runtime compaction is transient and never becomes a retained task pack", () => {
	const approaching = resolveCapabilityPacks(base({
		taskPacks: ["fleet"],
		contextState: "approaching-compaction",
	}));
	assert.deepEqual(approaching.active, ["core", "fleet", "compaction"]);
	assert.deepEqual(approaching.nextTaskPacks, ["fleet"]);
	assert.equal(approaching.reasons.compaction, "approaching-compaction");

	const recovered = resolveCapabilityPacks(base({
		taskPacks: approaching.nextTaskPacks,
		contextState: "normal",
	}));
	assert.deepEqual(recovered.active, ["core", "fleet"]);
	assert.deepEqual(recovered.nextTaskPacks, ["fleet"]);
});

test("task packs are monotonic and pending operations lease active packs", () => {
	const continued = resolveCapabilityPacks(base({
		taskPacks: ["fleet", "verification"],
		userText: "Fix the parser.",
	}));
	assert.deepEqual(continued.active, ["core", "fleet", "verification"]);
	assert.deepEqual(continued.nextTaskPacks, ["fleet", "verification"]);
	assert.equal(continued.reasons.fleet, "task-retained");

	const leased = resolveCapabilityPacks(base({
		pendingOperations: [{ pack: "peer", kind: "message" }],
		comsReady: true,
	}));
	assert.deepEqual(leased.active, ["core", "fleet", "peer"]);
	assert.deepEqual(leased.nextTaskPacks, ["fleet", "peer"]);
	assert.equal(leased.reasons.peer, "pending-operation");
});

test("explicit new-task reset safely drops stale packs but keeps the operator fleet and pending leases", () => {
	const reset = resolveCapabilityPacks(base({
		taskPacks: ["fleet", "verification", "peer", "workspace"],
		pendingOperations: [{ pack: "peer", kind: "message" }],
		comsReady: true,
		herdrReady: true,
		newTask: true,
	}));
	assert.deepEqual(reset.active, ["core", "fleet", "peer"]);
	assert.deepEqual(reset.nextTaskPacks, ["fleet", "peer"]);
	assert.equal(reset.reasons.fleet, "operator-default");
	assert.equal(reset.reasons.peer, "pending-operation");
});

test("persisted capability metadata is compact, restores only valid state, and excludes user text", () => {
	const resolution = resolveCapabilityPacks(base({ userText: "Delegate this exact secret request", process: { risk: "low", scope: "wide" } }));
	const persisted = persistedCapabilityState(resolution);
	assert.doesNotMatch(JSON.stringify(persisted), /secret request/);
	assert.deepEqual(latestPersistedCapabilityState([
		{ type: "custom", customType: "agent-hub-capability-packs", data: { taskPacks: ["bad"] } },
		{ type: "custom", customType: "agent-hub-capability-packs", data: persisted },
	]), persisted);
});

test("all output packs are known and peer/workspace are never active without readiness", () => {
	{
		for (const comsReady of [false, true]) {
			for (const herdrReady of [false, true]) {
				const result = resolveCapabilityPacks(base({ comsReady, herdrReady, userText: "delegate, coms peer, Herdr pane" }));
				for (const pack of [...result.active, ...result.provisional]) {
					assert.ok(CAPABILITY_PACKS.includes(pack));
					if (pack === "peer") assert.equal(comsReady, true);
					if (pack === "workspace") assert.equal(herdrReady, true);
				}
			}
		}
	}
});

test("first explicit Claude reviewer request selects only an available peer pack", () => {
	for (const userText of ["Please use the claude reviewer.", "claude-reviewer  peer  ⇄ code", "external reviewer via comms", "why it cannot dispatch to that peer via coms ?!?"]) {
		assert.ok(resolveCapabilityPacks(base({ userText, comsReady: true })).active.includes("peer"), userText);
		assert.ok(!resolveCapabilityPacks(base({ userText })).active.includes("peer"));
	}
	for (const userText of ["Please use the plot reviewer", "review locally", "Claude wrote this", "claude-reviewers"]) {
		assert.ok(!resolveCapabilityPacks(base({ userText, comsReady: true })).active.includes("peer"));
	}
});
