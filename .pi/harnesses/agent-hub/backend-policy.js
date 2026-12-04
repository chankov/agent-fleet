// Dispatch backend policy — pure logic for routing dispatch_agent calls to a
// native pi subagent or a coms peer (.pi/agents/dispatch-policy.yaml).
// Parsing + resolution only: no I/O, no pi imports, testable under node --test.
// The wiring (pool lookup, envelope send, fallback spawn) lives in index.ts.
//
// Routes are keyed by runtime role (PLAN-11-01, D11). `peer:` names the coms
// address, which is distinct from the role; without it the peer has the role's
// name. A parallel instance (`reviewer--p2`) uses its role's route.

import { basePersonaName } from "./run-budget.js";

const NAME_RE = /^[A-Za-z0-9_-]+$/;
const ROUTE_ROLES = new Set(["researcher", "reviewer", "editor"]);
const DEFAULT_GRACE_S = 30;

export const DEFAULT_POLICY = Object.freeze({
	default: "native",
	grace_s: DEFAULT_GRACE_S,
	substitutions: {},
});

function stripComment(line) {
	// Values in this file never contain '#'; a minimal comment strip is enough.
	const i = line.indexOf("#");
	return i < 0 ? line : line.slice(0, i);
}

// Minimal parser for the specific dispatch-policy.yaml shape:
//   default: native | coms
//   grace_s: <seconds>
//   routes:                 (legacy spelling: substitutions)
//     <role>:               (researcher | reviewer | editor)
//       peer: <coms address> (default: the role name)
//       prefer: native | coms
//       fallback: native | none
//       timeout_s: <seconds>
// Not a general YAML parser; tolerant of comments and blank lines only.
// Never throws: malformed input degrades to DEFAULT_POLICY pieces, with a
// warning per dropped construct so the hub can notify once.
export function parseDispatchPolicy(raw) {
	const policy = { default: "native", grace_s: DEFAULT_GRACE_S, substitutions: {} };
	const warnings = [];
	if (typeof raw !== "string" || raw.trim() === "") return { policy, warnings };

	let inSubstitutions = false;
	let currentMember = null;

	for (const rawLine of String(raw).split("\n")) {
		const line = stripComment(rawLine.replace(/\s+$/, ""));
		if (line.trim() === "") continue;
		const indent = line.length - line.trimStart().length;
		const content = line.trim();
		const kv = content.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
		if (!kv) {
			warnings.push(`dispatch-policy: ignored unparseable line: ${content}`);
			// Don't let fields after a broken member header leak into the previous member.
			currentMember = null;
			continue;
		}
		const [, key, value] = kv;

		if (indent === 0) {
			currentMember = null;
			inSubstitutions = false;
			if ((key === "routes" || key === "substitutions") && value === "") {
				inSubstitutions = true;
			} else if (key === "default") {
				if (value === "native" || value === "coms") policy.default = value;
				else warnings.push(`dispatch-policy: default must be native|coms, got "${value}"`);
			} else if (key === "grace_s") {
				const n = Number(value);
				if (Number.isFinite(n) && n >= 0) policy.grace_s = Math.floor(n);
				else warnings.push(`dispatch-policy: grace_s must be a non-negative number, got "${value}"`);
			} else {
				warnings.push(`dispatch-policy: unknown top-level key "${key}"`);
			}
			continue;
		}

		if (!inSubstitutions) continue;

		// Member header (one indent level, no value).
		if (value === "") {
			if (NAME_RE.test(key) && ROUTE_ROLES.has(key.toLowerCase())) {
				currentMember = key.toLowerCase();
				policy.substitutions[currentMember] = { prefer: "coms", fallback: "native" };
			} else if (NAME_RE.test(key)) {
				warnings.push(`dispatch-policy: "${key}" is not a role; routes are keyed by researcher, reviewer or editor (use peer: <address> for the coms name)`);
				currentMember = null;
			} else {
				warnings.push(`dispatch-policy: invalid member name "${key}"`);
				currentMember = null;
			}
			continue;
		}

		// Member field (deeper indent, key: value).
		if (!currentMember) {
			warnings.push(`dispatch-policy: field "${key}" outside a member block`);
			continue;
		}
		const sub = policy.substitutions[currentMember];
		if (key === "peer") {
			if (NAME_RE.test(value)) sub.peer = value;
			else warnings.push(`dispatch-policy: ${currentMember}.peer must be a coms address, got "${value}"`);
		} else if (key === "prefer") {
			if (value === "native" || value === "coms") sub.prefer = value;
			else warnings.push(`dispatch-policy: ${currentMember}.prefer must be native|coms, got "${value}"`);
		} else if (key === "fallback") {
			if (value === "native" || value === "none") sub.fallback = value;
			else warnings.push(`dispatch-policy: ${currentMember}.fallback must be native|none, got "${value}"`);
		} else if (key === "timeout_s") {
			const n = Number(value);
			if (Number.isFinite(n) && n > 0) sub.timeout_s = Math.floor(n);
			else warnings.push(`dispatch-policy: ${currentMember}.timeout_s must be a positive number, got "${value}"`);
		} else {
			warnings.push(`dispatch-policy: unknown field "${key}" for member ${currentMember}`);
		}
	}

	return { policy, warnings };
}

/** The route for an agent key: a parallel instance uses its role's route. */
export function policyRoute(policy, agentName) {
	return (policy?.substitutions || {})[basePersonaName(agentName)];
}

// Decide the backend for one dispatch. Pure: the caller supplies the CURRENT
// live pool peer names (peersInScope() at dispatch time — hub and peers boot
// in parallel, so this must never be cached from team activation).
//
// Returns one of:
//   { backend: "native" }
//   { backend: "native", comsMissedNotice: "<member> prefers a coms peer ..." }
//   { backend: "coms", peerName, timeout_s? }   — peerName is the pool's exact spelling
//   { backend: "await-coms", grace_s }          — coms-required, peer not live yet: poll, then refuse
export function resolveDispatchBackend({ agentName, policy, livePeerNames, requestedBackend = "auto" }) {
	if (!["auto", "native", "coms"].includes(requestedBackend)) {
		return { backend: "invalid", requestedBackend };
	}
	if (requestedBackend === "native") return { backend: "native" };

	const p = policy && typeof policy === "object" ? policy : DEFAULT_POLICY;
	const sub = policyRoute(p, agentName);
	const name = String(sub?.peer || basePersonaName(agentName)).toLowerCase();
	const live = Array.isArray(livePeerNames) ? livePeerNames : [];
	const match = live.find((n) => String(n).toLowerCase() === name);

	if (requestedBackend === "coms") {
		if (match === undefined) return { backend: "coms-unavailable", peerName: name };
		const out = { backend: "coms", peerName: String(match), explicit: true };
		if (sub && sub.timeout_s) out.timeout_s = sub.timeout_s;
		return out;
	}

	const prefer = sub ? sub.prefer : p.default === "coms" ? "coms" : "native";
	if (prefer !== "coms") return { backend: "native" };
	if (match !== undefined) {
		const out = { backend: "coms", peerName: String(match) };
		if (sub && sub.timeout_s) out.timeout_s = sub.timeout_s;
		return out;
	}

	if (sub && sub.fallback === "none") {
		return { backend: "await-coms", grace_s: Number.isFinite(p.grace_s) ? p.grace_s : DEFAULT_GRACE_S };
	}
	return {
		backend: "native",
		comsMissedNotice:
			`${agentName}: prefers a coms peer but none named "${name}" is live in the pool — using the native subagent.`,
	};
}

/** The command that starts a missing peer, with the Hub's own project so both land in one pool. */
function peerStartCommand(peer, project, readOnly) {
	return `just fleet peer ${peer}${readOnly ? " --read-only" : ""}${project && project !== "default" ? ` --project ${project}` : ""}`;
}

// The refusal for an explicit backend:"coms" whose peer is not in the pool. `peerName` is the
// routed address (dispatch-policy `peer:`); without a route it is the role's own name.
// `readOnly`: the role is read-only, so only a peer started with --read-only is accepted.
export function explicitComsRefusal(agentName, peerName, project, readOnly = false) {
	const peer = String(peerName || agentName || "").toLowerCase();
	return (
		`"${agentName}" asked for the explicit coms backend, but its peer "${peer}" is not live in this Hub's pool. ` +
		`Nothing was started. The human starts the peer in another pane with \`${peerStartCommand(peer, project, readOnly)}\` ` +
		"(add `--runner claude-code` for a Claude Code peer; herdr_spawn_peer does the same when that tool is active), " +
		"then /af-coms shows it and the dispatch can be repeated. backend: native runs the Hub's own agent instead."
	);
}

// The refusal returned when a coms-required member's peer never appeared
// within the grace window.
export function comsRequiredRefusal(agentName, graceS, peerName, project, readOnly = false) {
	const peer = String(peerName || agentName).toLowerCase();
	return (
		`"${agentName}" is configured as coms-required (fallback: none) but no live peer named ` +
		`"${peer}" appeared in the pool within ${graceS}s. ` +
		`Start it with \`${peerStartCommand(peer, project, readOnly)}\` (or herdr_spawn_peer inside Herdr), widen the pool with /af-coms, ` +
		"or set `fallback: native` in .pi/agents/dispatch-policy.yaml."
	);
}
