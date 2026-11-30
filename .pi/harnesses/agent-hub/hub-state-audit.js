// Pure, allowlisted serializer for the Hub's audit identity.
// Callers provide only runtime identity fields; unknown properties are ignored.

function text(value, max = 4096) {
	if (typeof value !== "string") return null;
	const clean = value.replace(/[\r\n]+/g, " ").trim();
	return clean ? clean.slice(0, max) : null;
}

function count(value) {
	return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

/** Return only non-secret process/session routing identity. */
export function buildHubAuditIdentity(input = {}) {
	return {
		cwd: text(input.cwd),
		pid: count(input.pid),
		session_id: text(input.sessionId, 256),
		project: text(input.project, 256),
		herdr_workspace_id: text(input.workspaceId, 256),
		herdr_pane_id: text(input.paneId, 256),
	};
}
