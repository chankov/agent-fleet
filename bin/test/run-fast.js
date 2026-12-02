import { configuredConcurrency, runNodeTestWithRerun } from "./helpers/node-test-rerun.js";
import { missingNamedTests } from "./helpers/assert-named-tests.js";
import { selectFullSpecializedTestFiles } from "./helpers/test-phases.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const fastTestFiles = [
  "bin/test/features.test.js",
  "bin/test/coms-stop-hook.test.js",
  ".pi/agent-fleet/scripts/coms-claude-bridge.test.ts",
  ".pi/harnesses/agent-hub/process-obligations.test.ts",
  ".pi/harnesses/agent-hub/goal.test.ts",
  ".pi/harnesses/agent-hub/goal-runtime.test.ts",
  ".pi/harnesses/agent-hub/goal-transition.test.ts",
  ".pi/harnesses/agent-hub/silence-clock.test.ts",
  ".pi/harnesses/agent-hub/goal-retry.test.ts",
  ".pi/harnesses/agent-hub/delegate-liveness.test.ts",
  ".pi/harnesses/agent-hub/review-ledger.test.ts",
  ".pi/harnesses/agent-hub/tools/goal.test.ts",
  ".pi/harnesses/agent-hub/commands/goal.test.ts",
  ".pi/harnesses/lib/goal-view.test.ts",
  ".pi/harnesses/lib/operator-view.test.ts",
  ".pi/harnesses/agent-hub/attach-import.test.ts",
  ".pi/harnesses/agent-hub/operator-current-state.test.ts",
  ".pi/harnesses/agent-hub/operator-review-reconciliation.test.ts",
  ".pi/harnesses/agent-hub/context/assertion-journal.test.ts",
  ".pi/harnesses/agent-hub/assertion-ledger-reload.integration.test.ts",
  ".pi/harnesses/agent-hub/hub-system-prompt-pi.integration.test.ts",
  ".pi/harnesses/agent-hub/lifecycle/run-prompt.test.ts",
  "bin/test/pi-runtime.test.js",
  "bin/test/overrides.test.js",
  "bin/test/catalogue-accepted.test.js",
  "bin/test/catalogue-attribution.test.js",
  "bin/test/catalogue-maintenance-rules.test.js",
  "bin/test/catalogue-portable-rules.test.js",
  "bin/test/catalogue-commands.test.js",
  "bin/test/catalogue-prompts.test.js",
  "bin/test/catalogue-security.test.js",
  "bin/test/minimal-catalogue.test.js",
  "bin/test/manifest.test.js",
  "bin/test/skill-archives.test.js",
  "bin/test/skill-zip.test.js",
  "bin/test/set-codex-mcp.test.js",
  "bin/test/mcp-probe.test.js",
  "bin/test/desired.test.js",
  "bin/test/installation-state-lifecycle.test.js",
  ".pi/harnesses/lib/installation-state.test.js",
  ".pi/harnesses/lib/fleet-config/snapshot.test.ts",
  ".pi/harnesses/lib/fleet-config/view.test.ts",
  ".pi/harnesses/lib/fleet-config/registration.test.ts",
  ".pi/harnesses/lib/fleet-config/cli-bridge.test.ts",
  ".pi/harnesses/lib/fleet-config/mutations.test.ts",
  ".pi/harnesses/lib/fleet-config/mutation-flows.test.ts",
  "bin/test/inspect.test.js",
  ".pi/harnesses/lib/workspace-context.test.ts",
  ".pi/harnesses/lib/policy-roots.test.ts",
  ".pi/harnesses/lib/codex-compat.test.ts",
  ".pi/harnesses/lib/codex-contract.test.ts",
  ".pi/harnesses/lib/codex-notification-profile.test.ts",
  ".pi/harnesses/lib/fleet-notification-bootstrap.test.ts",
  ".pi/harnesses/lib/fleet-codex-chat-view.test.ts",
  ".pi/harnesses/agent-hub/ui/fleet-dashboard.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-bootstrap.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-coms-stream.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-bootstrap-integration.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-bootstrap-probe.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-desktop-preflight.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-desktop-discovery.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-permissions.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-preflight-diagnostics.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-send-lineage.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-native-presence.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-measurement.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-probe-transcript.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-daemon-observer.test.ts",
  "bin/test/codex-ws-installed.test.js",
  ".pi/harnesses/lib/codex-queue-compatibility.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-catalog-readiness.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-desktop-queue.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-event-runtime.test.ts",
  ".pi/harnesses/lib/damage-policy.test.ts",
  ".pi/harnesses/lib/session-target.test.ts",
  ".pi/harnesses/lib/coms-worktree.test.ts",
  ".pi/harnesses/lib/worktree-integrations.test.ts",
  ".pi/harnesses/lib/system1/worktree-scopes.test.ts",
  ".pi/harnesses/lib/system1/worktree-consumers.test.ts",
  ".pi/harnesses/agent-hub/worktree-safety.test.ts",
  ".pi/harnesses/agent-hub/worktree-local-rules.test.ts",
  ".pi/harnesses/agent-hub/proactive-snapshot.test.ts",
  ".pi/harnesses/agent-hub/execution-evidence.test.ts",
  ".pi/harnesses/agent-hub/tools/run-flow.test.ts",
  ".pi/agent-fleet/scripts/lib/session-launch.test.ts",
  ".pi/agent-fleet/scripts/lib/peer-target.test.ts",
  ".pi/agent-fleet/scripts/lib/worktree-flow.test.ts",
  ".pi/agent-fleet/scripts/workflows/lib/workspace-config.test.ts",
  "bin/test/project-provenance.test.js",
  "bin/test/standards-profiles.test.js",
  "bin/test/verify.test.js",
  "bin/test/plan.test.js",
  "bin/test/transaction.test.js",
  "bin/test/system1-migration.test.js",
  "bin/test/system1-migration-cli.test.js",
  "bin/test/doctor-system1.test.js",
  ".pi/harnesses/lib/system1/config.test.js",
  ".pi/harnesses/lib/system1/config-v2.test.js",
  ".pi/harnesses/lib/system1/config-example.test.js",
  ".pi/harnesses/lib/system1/config-context-compaction.test.js",
  ".pi/harnesses/agent-hub/context-continuity.test.ts",
  ".pi/harnesses/agent-hub/context-compaction-runtime.test.ts",
  ".pi/harnesses/agent-hub/context-compaction-capture.test.ts",
  ".pi/harnesses/lib/system1/config-loader.test.js",
  ".pi/harnesses/lib/system1/config-proactive.test.js",
  ".pi/harnesses/lib/system1/config-triage.test.js",
  ".pi/harnesses/agent-hub/system1-config.integration.test.ts",
  "bin/test/reconcile.test.js",
  "bin/test/retired-personas.test.js",
  "bin/test/setup-delivery.test.js",
  "bin/test/release-workflow.test.js",
  "bin/test/node-test-rerun.test.js",
  ".pi/harnesses/agent-hub/proactive-config.test.ts",
  ".pi/harnesses/agent-hub/proactive-selection.test.ts",
  ".pi/harnesses/agent-hub/proactive-evaluate.test.ts",
  ".pi/harnesses/agent-hub/proactive-runtime.test.ts",
  ".pi/harnesses/agent-hub/proactive-rules.test.ts",
  ".pi/harnesses/agent-hub/proactive-local.test.ts",
  ".pi/harnesses/agent-hub/proactive-findings.test.ts",
  ".pi/harnesses/agent-hub/return-contract.test.js",
  ".pi/harnesses/agent-hub/return-extract.test.js",
  ".pi/harnesses/agent-hub/evidence-rules.test.js",
  ".pi/harnesses/agent-hub/run-budget.test.js",
  ".pi/harnesses/agent-hub/supervised-execution.test.ts",
  ".pi/harnesses/lib/approval-loader.test.ts",
  ".pi/harnesses/lib/damage-guard-loader.test.ts",
  ".pi/harnesses/lib/process-shared.test.ts",
  ".pi/extensions/compact-and-continue/index.test.ts",
  ".pi/harnesses/lib/semantic-approval.test.ts",
  ".pi/harnesses/lib/identical-dialog.test.ts",
  ".pi/harnesses/agent-hub/review-reuse.test.ts",
  ".pi/harnesses/agent-hub/review-continuity.test.ts",
  ".pi/harnesses/agent-hub/specialist-result.test.ts",
  ".pi/harnesses/agent-hub/tool-catalog-runtime.test.ts",
  ".pi/harnesses/agent-hub/policy/work-mode.test.ts",
  ".pi/harnesses/agent-hub/history-projection.test.ts",
  ".pi/harnesses/agent-hub/execution-trace.test.ts",
  ".pi/harnesses/damage-control-continue/false-positive-regressions.test.js",
  ".pi/harnesses/damage-control-continue/bash-policy-safety-review.test.js",
  ".pi/harnesses/damage-control-continue/bash-policy-lexical-review.test.js",
  ".pi/harnesses/damage-control-continue/bash-policy-analysis.test.ts",
  ".pi/harnesses/agent-hub/task-continuation.test.ts",
  ".pi/harnesses/agent-hub/operator-watchdog.test.ts",
  ".pi/harnesses/agent-hub/assertion-ledger.test.js",
  ".pi/harnesses/agent-hub/provider-semaphore.test.js",
  ".pi/harnesses/agent-hub/tools/poll-panel.test.ts",
  ".pi/harnesses/agent-hub/tools/debate-panel.test.ts",
  ".pi/harnesses/agent-hub/debate-progress.test.ts",
  ".pi/harnesses/agent-hub/debate-skill.test.ts",
  ".pi/harnesses/agent-hub/decision-questions.test.ts",
  ".pi/harnesses/agent-hub/system1-questions.test.ts",
  ".pi/harnesses/agent-hub/task-brief.test.ts",
  ".pi/harnesses/agent-hub/scope-overlap.test.ts",
  ".pi/harnesses/agent-hub/parallel-writers.test.ts",
  ".pi/harnesses/agent-hub/parallel-assignments.test.ts",
  ".pi/harnesses/agent-hub/review-independence.test.ts",
  ".pi/harnesses/agent-hub/context-window.test.js",
  ".pi/harnesses/agent-hub/backend-policy.test.js",
  ".pi/agent-fleet/scripts/workflows/lib/writer-lease.test.ts",
  ".pi/agent-fleet/scripts/workflows/lib/writer-lease-race.test.ts",
];

// The snapshot tests exercise a production 1500ms deadline; the other files
// launch many real Git/SDK subprocesses. Isolate these integration scenarios
// from parallel CPU contention without changing any production time budget.
const fullOnlyBoundedFiles = [
  ".pi/harnesses/agent-hub/proactive-observer.test.ts",
];
const deadlineSensitiveFiles = new Set([
  ...fullOnlyBoundedFiles,
  // Owned Unix/WS bootstrap fixtures retain production connection/write deadlines.
  ".pi/agent-fleet/scripts/fleet-codex-bootstrap-integration.test.ts",
  ".pi/agent-fleet/scripts/fleet-codex-bootstrap.test.ts",
  ".pi/harnesses/agent-hub/proactive-snapshot.test.ts",
  ".pi/harnesses/lib/system1/worktree-consumers.test.ts",
  ".pi/agent-fleet/scripts/lib/session-launch.test.ts",
  ".pi/agent-fleet/scripts/lib/worktree-flow.test.ts",
  // Spawns real Pi processes over RPC for reload/resume.
  ".pi/harnesses/agent-hub/assertion-ledger-reload.integration.test.ts",
  // Spawns the real Pi CLI with the production Hub (custom-message prompt delivery).
  ".pi/harnesses/agent-hub/hub-system-prompt-pi.integration.test.ts",
]);
export function selectFastTestFiles({ full = false, phase } = {}) {
  const candidates = full ? [...fastTestFiles, ...fullOnlyBoundedFiles] : fastTestFiles;
  const missing = missingNamedTests(candidates.map(file => resolve(root, file)));
  if (missing.length) throw new Error(`Missing fast-lane tests: ${missing.join(", ")}`);
  if (phase && !["bounded", "parallel"].includes(phase)) throw new Error(`Unknown fast test phase: ${phase}`);
  const specialized = full ? new Set(selectFullSpecializedTestFiles()) : new Set();
  return candidates.filter(file =>
    !specialized.has(file) && (!phase || deadlineSensitiveFiles.has(file) === (phase === "bounded")));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const phase = process.argv.find(arg => arg.startsWith("--phase="))?.slice("--phase=".length);
  const files = selectFastTestFiles({ full: process.argv.includes("--full"), phase });
  console.log(`Fast lane: ${files.length} focused test files.`);
  const phases = [
    { name: "bounded integrations", concurrency: 1, files: files.filter(file => deadlineSensitiveFiles.has(file)) },
    { name: "parallel", concurrency: configuredConcurrency(), files: files.filter(file => !deadlineSensitiveFiles.has(file)) },
  ];
  for(const phase of phases){
    if(!phase.files.length)continue;
    const concurrency = phase.concurrency;
    console.log(`Fast lane phase: ${phase.name} (${phase.files.length} files, concurrency ${concurrency})`);
    // Under CI, failed tests get one rerun; retried passes are reported as flaky.
    const result=runNodeTestWithRerun({args:[`--test-concurrency=${concurrency}`,"--test-timeout=30000",...phase.files],cwd:root,label:`Fast lane (${phase.name})`});
    if(result.error){console.error(`Unable to start the fast test lane: ${result.error.message}`);process.exitCode=1;break;}
    if(result.status!==0){process.exitCode=result.status??1;break;}
  }
}
