// Run in a fresh process: os.tmpdir() and child compiler cwd must observe the
// alternate environment from startup. Keep this root outside the source tree
// and away from Linux's /tmp so hardcoded /tmp assertions fail on Linux too.
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runNodeTestWithRerun, withTestConcurrency } from "./node-test-rerun.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// Keep room for Unix socket names below the aliased test directory.
const temp = mkdtempSync(join(homedir(), ".af-port-"));
const alias = `${temp}-alias`;
const physicalTests = [
  ".pi/harnesses/lib/changed-file-diagnostics.test.ts",
  ".pi/harnesses/agent-hub/tools/dispatch-execution.test.ts",
  ".pi/harnesses/agent-hub/tools/dispatch-evidence.test.ts",
  ".pi/harnesses/agent-hub/tools/dispatch-decisions.test.ts",
  ".pi/harnesses/agent-hub/tools/dispatch-result.test.ts",
  ".pi/harnesses/agent-hub/proactive-rules.test.ts",
  ".pi/harnesses/agent-hub/proactive-local.test.ts",
  ".pi/harnesses/agent-hub/proactive-runtime.test.ts",
  ".pi/harnesses/agent-hub/proactive-snapshot.test.ts",
  ".pi/harnesses/agent-hub/proactive-feedback.test.ts",
  ".pi/harnesses/agent-hub/system1-report.test.ts",
  ".pi/harnesses/agent-hub/no-progress.test.ts",
];
const proactiveAliasTests = [
  ".pi/harnesses/agent-hub/proactive-rules.test.ts",
  ".pi/harnesses/agent-hub/proactive-local.test.ts",
  ".pi/harnesses/agent-hub/proactive-runtime.test.ts",
];
const workspaceAliasTests = [
  ".pi/agent-fleet/scripts/lib/peer-target.test.ts",
  ".pi/agent-fleet/scripts/lib/session-launch.test.ts",
  ".pi/agent-fleet/scripts/lib/worktree-flow.test.ts",
  ".pi/agent-fleet/scripts/workflows/lib/workspace-config.test.ts",
  ".pi/harnesses/agent-hub/execution-evidence.test.ts",
  ".pi/harnesses/agent-hub/tools/run-flow.test.ts",
  ".pi/harnesses/agent-hub/worktree-local-rules.test.ts",
  ".pi/harnesses/agent-hub/worktree-safety.test.ts",
  ".pi/harnesses/lib/coms-worktree.test.ts",
  ".pi/harnesses/lib/damage-policy.test.ts",
  ".pi/harnesses/lib/policy-roots.test.ts",
  ".pi/harnesses/lib/session-target.test.ts",
  ".pi/harnesses/lib/system1/worktree-consumers.test.ts",
  ".pi/harnesses/lib/system1/worktree-scopes.test.ts",
  ".pi/harnesses/lib/workspace-context.test.ts",
  ".pi/harnesses/lib/worktree-integrations.test.ts",
];

function testEnv(directory) {
  return { ...process.env, TMPDIR: directory, TMP: directory, TEMP: directory };
}

function runPortabilityFiles(label, directory, files) {
  const result = runNodeTestWithRerun({
    label, args: withTestConcurrency(["--test-timeout=120000", ...files]),
    cwd: root, env: testEnv(directory),
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

try {
  symlinkSync(temp, alias, "dir");
  try {
    const physicalStatus = runPortabilityFiles("Portability (temp root)", temp, physicalTests);
    const ci = process.env.CI && process.env.CI !== "false";
    const aliasFiles = ci ? proactiveAliasTests : [...proactiveAliasTests, ...workspaceAliasTests];
    const aliasStatus = runPortabilityFiles("Portability (aliased temp root)", alias, aliasFiles);
    // Linux CI also checks the whole fast lane under an alias. On macOS the
    // normal fast CI step already runs under /var -> /private/var.
    const runFullAlias = process.platform !== "darwin" && ci;
    const fastAlias = runFullAlias
      ? spawnSync(process.execPath, [join(root, "bin/test/run-fast.js")], { cwd: root, env: testEnv(alias), stdio: "inherit" })
      : { status: 0 };
    if (fastAlias.error) throw fastAlias.error;
    process.exitCode = physicalStatus || aliasStatus || (fastAlias.status ?? 1);
  } finally {
    unlinkSync(alias);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
