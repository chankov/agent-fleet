import assert from "node:assert/strict";
import test from "node:test";

import { buildHubAuditIdentity } from "./hub-state-audit.js";

test("Hub audit identity contains only allowlisted routing fields", () => {
	const identity = buildHubAuditIdentity({
		cwd: "/repo",
		pid: 42,
		sessionId: "session-1",
		project: "af",
		workspaceId: "workspace-1",
		paneId: "w1:p2",
		API_TOKEN: "secret",
		env: { PASSWORD: "secret" },
		prompt: "private task body",
	});
	assert.deepEqual(identity, {
		cwd: "/repo",
		pid: 42,
		session_id: "session-1",
		project: "af",
		herdr_workspace_id: "workspace-1",
		herdr_pane_id: "w1:p2",
	});
	assert.doesNotMatch(JSON.stringify(identity), /secret|private task body/);
});

test("the audit identity is fail-soft for missing or malformed values", () => {
	assert.doesNotThrow(() => buildHubAuditIdentity({ pid: Number.NaN, cwd: 42 }));
	assert.deepEqual(buildHubAuditIdentity({ pid: Number.NaN, cwd: 42 }), { cwd: null, pid: 0, session_id: null, project: null, herdr_workspace_id: null, herdr_pane_id: null });
});
