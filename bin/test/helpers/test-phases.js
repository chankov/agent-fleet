import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
export const testPhases = {
  "damage-relay": {
    patterns: [
      ".pi/agent-fleet/scripts/fleet-codex-permissions.integration.test.ts",
      ".pi/agent-fleet/scripts/fleet-codex-desktop-queue.test.ts",
      ".pi/agent-fleet/scripts/fleet-codex-catalog-readiness.test.ts",
      ".pi/agent-fleet/scripts/fleet-codex-event-*.test.ts",
      ".pi/agent-fleet/scripts/fleet-codex-relay-latency.test.ts",
      ".pi/harnesses/lib/damage-control-shared.test.ts",
      ".pi/harnesses/agent-hub/permission*.test.ts",
      ".pi/harnesses/agent-hub/access-approval-isolation.test.ts",
      ".pi/harnesses/lib/damage-auto-policy.test.ts",
      ".pi/harnesses/lib/damage-control-presentation.test.ts",
      ".pi/harnesses/lib/fleet-codex-event-bridge.test.ts",
      ".pi/harnesses/lib/damage-guard-loader.test.ts",
    ],
    stripTypes: true,
  },
  "agentic": {
    patterns: [
      ".pi/harnesses/lib/system1/config-agentic.test.js",
      ".pi/harnesses/agent-hub/agentic*.test.ts",
    ],
  },
  "file-discovery": {
    patterns: [
      ".pi/harnesses/lib/system1/config-file-discovery.test.js",
      ".pi/harnesses/lib/system1/config-v2.test.js",
      ".pi/harnesses/agent-hub/file-discovery/*.test.ts",
      ".pi/harnesses/agent-hub/spawn-system1-env.test.ts",
      ".pi/harnesses/agent-hub/system1-communication-store.test.ts",
      ".pi/harnesses/agent-hub/ui/system1-communication.test.ts",
    ],
    fullPatterns: [".pi/harnesses/agent-hub/dispatch-triage.test.ts"],
    maxConcurrency: 2,
  },
  "system1:service": {
    patterns: [
      ".pi/harnesses/lib/system1/service.test.ts",
      ".pi/harnesses/lib/system1/fake-provider.test.ts",
      ".pi/harnesses/lib/system1/jev.test.ts",
      ".pi/harnesses/lib/system1/demo.test.ts",
      ".pi/harnesses/lib/system1/transport.test.ts",
    ],
    stripTypes: true,
    offline: false,
  },
  "task-triage": {
    patterns: [
      ".pi/harnesses/agent-hub/task-triage-config.test.ts",
      ".pi/harnesses/agent-hub/task-triage-state.test.ts",
      ".pi/harnesses/agent-hub/task-triage-policy.test.ts",
      ".pi/harnesses/agent-hub/task-triage-obligations.test.ts",
      ".pi/harnesses/agent-hub/task-triage-authorization.test.ts",
      ".pi/harnesses/agent-hub/action-presentation-regression.test.ts",
      ".pi/harnesses/agent-hub/task-triage-runtime.test.ts",
      ".pi/harnesses/agent-hub/task-triage-effects.integration.test.ts",
      ".pi/harnesses/agent-hub/task-triage-pressure.integration.test.ts",
      ".pi/harnesses/agent-hub/task-triage-persisted-compaction.integration.test.ts",
      ".pi/harnesses/agent-hub/task-triage-pi-resume.integration.test.ts",
      ".pi/harnesses/agent-hub/task-triage-real-pi.integration.test.ts",
    ],
    stripTypes: true,
  },
  "task-triage-pilot": {
    patterns: [
      "bin/test/task-triage-pilot-budget.test.ts",
      "bin/test/task-triage-pilot.test.ts",
    ],
  },
};

export function selectPhaseTestFiles(name, { full = false } = {}) {
  if (!Object.hasOwn(testPhases, name)) throw new Error(`Unknown test phase: ${name}`);
  const phase = testPhases[name];
  const patterns = full ? [...phase.patterns, ...(phase.fullPatterns ?? [])] : phase.patterns;
  return [...new Set(patterns.flatMap(pattern => {
    const matches = globSync(pattern, { cwd: root }).sort();
    if (matches.length === 0) throw new Error(`No ${name} tests match ${pattern}`);
    return matches;
  }))];
}

export function selectFullSpecializedTestFiles() {
  return Object.keys(testPhases).flatMap(name => selectPhaseTestFiles(name, { full: true }));
}
