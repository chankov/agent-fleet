import test from "node:test";
import assert from "node:assert/strict";
import * as net from "node:net";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MonitorRegistry } from "../../agent-fleet/scripts/lib/hermes-monitor-registry.ts";
import { monitorLifecycleConfig } from "./monitor-lifecycle.ts";

function request(socketPath: string, value: unknown): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const client = net.createConnection(socketPath); let body = "";
		client.setTimeout(500, () => client.destroy(new Error("monitor control response timed out")));
		client.on("connect", () => client.end(JSON.stringify(value) + "\n"));
		client.on("data", (chunk) => { body += chunk; });
		client.on("error", reject);
		client.on("close", () => resolve(body ? JSON.parse(body) : null));
	});
}

/** Root and extracted lifecycle wiring must contain each seam independently. */
const REQUIRED_MONITOR_WIRING: ReadonlyArray<readonly [string, RegExp]> = [
	["lifecycle reads the validated environment", /monitorLifecycleConfig\(process\.env\)/],
	["turn id starts null", /let monitorTurnId: string \| null = null/],
	["turn id is minted per hub turn", /monitorTurnId = `hub-turn-\$\{monitorHubId\}-\$\{crypto\.randomUUID\(\)\}`/],
	["turn start is captured before use", /const monitorStart = monitorTurnId/],
	["parent turn is finished explicitly", /monitorBridge\.finishParent\(monitorTurnId, status\)/],
	["each Durable request is one monitor turn", /started: text => \{ startMonitorTurn\(\);[\s\S]*?settled: \(ctx, outcome\) => \{\n\t\t\tfinishMonitorTurn\(/],
	["bridge is started through the lifecycle", /await lifecycle\.startBridge\(bridge/],
	["children are started on the bridge", /monitorBridge\?\.startChild/],
	["children are finalized by task", /finalizeChildFor\(task/],
	["output is appended by task", /appendOutputFor\(task/],
	["owned processes are registered by task", /registerOwnedProcessFor\(task/],
	["coms runs register a wait-only cancel", /registerWaitOnly\(monitorKey, \(\) => state\.comsAbort\?\.\(\)\)/],
	["recovery evidence is owner-scoped", /getRecoveryEvidence: async \(task: any\)/],
	["recovery evidence comes from the registry", /registry\.evidenceForOwner\(task\.ownerSessionId/],
	["event journal is constructed", /new MonitorEventJournal\(/],
	["typed invoke admission is constructed", /createMonitorInvokeAdmission\(/],
	["the follow-up enqueue uses the shared production seam", /enqueue: createWatchdogFollowUpEnqueue\(/],
	["the session bridge is constructed", /const bridge = createMonitorSessionBridge/],
	["local owned-process cancellation passes the monitor key", /cancelLocalOwnedProcess\(\{ process: state\.proc, monitorBridge, monitorKey:/],
];

/** Root and extracted lifecycle wiring must NOT bypass task-scoped seams. */
const FORBIDDEN_MONITOR_WIRING: ReadonlyArray<readonly [string, RegExp]> = [
	["non-null assertion on the turn id", /parentId: monitorTurnId!/],
	["key-scoped output append", /monitorBridge\?\.appendOutput\(monitorKey/],
	["key-scoped child finalization", /monitorBridge\?\.finalizeChild\(monitorKey/],
	["key-scoped process registration", /monitorBridge\?\.registerOwnedProcess\(monitorKey/],
	["inline follow-up rendering outside the shared seam", /customType: "hermes-watchdog-invoke"/],
];

test("agent-hub session-start wiring initializes monitor lifecycle only from explicit valid fail-closed environment", () => {
	const indexSource = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
	const facadeSource = readFileSync(new URL("./session-start.ts", import.meta.url), "utf8");
	const lifecycleSource = readFileSync(new URL("./lifecycle/monitor-session.ts", import.meta.url), "utf8");
	const source = `${facadeSource}\n${lifecycleSource}\n${indexSource}`;
	assert.match(facadeSource, /"resetSession"[\s\S]*?"restartMonitor"[\s\S]*?"initializeComs"/);

	for (const [label, pattern] of REQUIRED_MONITOR_WIRING) {
		assert.match(source, pattern, label);
	}
	for (const [label, pattern] of FORBIDDEN_MONITOR_WIRING) {
		assert.doesNotMatch(source, pattern, label);
	}

	assert.match(
		source,
		/oldOwner: evidence\.owner,[\s\S]*oldSocket: evidence\.socket,[\s\S]*oldSession: evidence\.session,[\s\S]*oldHerdr: reconciled\.herdr/,
		"rollover evidence keeps owner, socket, session, and Herdr identity together",
	);
	assert.ok(
		(source.match(/monitorKeyForAgent\(state\.def\.name, state\.dispatchId \?\? state\.runCount\)/g) ?? []).length >= 3,
		"dispatch, kill, and restart must derive the same canonical monitor key",
	);
	assert.ok(
		(source.match(/cancelLocalWaitOnly\(\{/g) ?? []).length >= 2,
		"kill and restart must preserve local wait cancellation",
	);
});

test("monitor lifecycle configuration fails closed on missing or unsafe environment", () => {
	assert.equal(monitorLifecycleConfig({}), null, "absent environment disables the monitor");
	assert.equal(
		monitorLifecycleConfig({ AGENT_FLEET_PROFILE_ID: "../real", AGENT_FLEET_MONITOR_RUNTIME_DIR: "/tmp/runtime" }),
		null,
		"a traversing profile id is refused",
	);
	assert.equal(
		monitorLifecycleConfig({ AGENT_FLEET_PROFILE_ID: "profile-a", AGENT_FLEET_MONITOR_RUNTIME_DIR: "relative" }),
		null,
		"a relative runtime directory is refused",
	);
	assert.deepEqual(
		monitorLifecycleConfig({ AGENT_FLEET_PROFILE_ID: "profile-a", AGENT_FLEET_MONITOR_RUNTIME_DIR: "/tmp/runtime" }),
		{ runtimeDir: "/tmp/runtime", profileId: "profile-a", profilePath: "/tmp/runtime/profiles/profile-a" },
	);
});

test("agent-hub index owns registered handles and exposes an authenticated UDS cancel lifecycle without workspace control", async (t) => {
	const index = await import("./monitor-lifecycle.ts") as typeof import("./monitor-lifecycle.ts") & { createMonitorLifecycle?: unknown };
	assert.equal(typeof index.createMonitorLifecycle, "function", "monitor lifecycle must be injectable for session-owned UDS/control wiring");

	const signals: string[] = [];
	const workspace = { closeCalls: 0, close() { this.closeCalls += 1; } };
	const fs = await import("node:fs/promises");
	const runtimeDir = await fs.mkdtemp(join(tmpdir(), "af-mon-"));
	await fs.mkdir(`${runtimeDir}/profile`);
	const lifecycle = (index.createMonitorLifecycle as Function)({
		registry: new MonitorRegistry({ runtimeDir: `${runtimeDir}/runtime` }),
		signal: (pid: number, signal: string) => signals.push(`${pid}:${signal}`),
		wait: async () => true,
		identity: (p: any) => ({ pid: p.pid, starttime: p.startedAt }),
		workspace,
	});
	const registration = await lifecycle.start({ profilePath: `${runtimeDir}/profile`, hubInstanceId: "hub", snapshot: () => ({ tasks: [] }) });
	t.after(async () => { await lifecycle.stop(); await fs.rm(runtimeDir, { recursive: true, force: true }); });
	const handle = lifecycle.registerOwnedGeneration({ profileKey: registration.profileKey, taskId: "task", generation: 2, token: registration.token, process: { pid: 44, startedAt: "start-44" } });
	assert.deepEqual(await request(registration.socketPath, { type: "cancel", token: registration.token, taskId: "task", generation: 1, pid: 1 }), { ok: true, result: { cancelled: false, reason: "unsupported" } });
	assert.deepEqual(await request(registration.socketPath, { type: "cancel", token: registration.token, taskId: "task", generation: 2, handle, pid: 1 }), { ok: true, result: { cancelled: true, state: "cancelled" } });
	assert.deepEqual(signals, ["44:SIGTERM"]);
	const sharedHandle = lifecycle.registerOwnedGeneration({ profileKey: registration.profileKey, taskId: "shared", generation: 3, token: registration.token, process: { pid: 45, startedAt: "start-45" } });
	const [uds, live] = await Promise.all([request(registration.socketPath, { type: "cancel", token: registration.token, taskId: "shared", generation: 3 }), lifecycle.cancelOwnedGeneration({ taskId: "shared", generation: 3 })]);
	assert.deepEqual(uds, { ok: true, result: { cancelled: true, state: "cancelled" } }); assert.deepEqual(live, { cancelled: true, state: "cancelled" }); assert.equal(sharedHandle.length > 0, true); assert.deepEqual(signals, ["44:SIGTERM", "45:SIGTERM"]);
	assert.equal(workspace.closeCalls, 0);
	assert.deepEqual(lifecycle.recordWaitOnlyCancellation({ taskId: "task", generation: 2, lateEvent: { sequence: 9, text: "late" } }), { state: "cancelled", history: [{ sequence: 9, text: "late" }] });
});
