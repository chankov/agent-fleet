import { spawnSync } from "node:child_process";
import { testPhases, selectPhaseTestFiles } from "./helpers/test-phases.js";
import { withTestConcurrency } from "./helpers/node-test-rerun.js";

const args = process.argv.slice(2);
let testArgs = args;
if (args[0]?.startsWith("--phase=")) {
  const name = args[0].slice("--phase=".length);
  const full = args[1] === "--full";
  const files = selectPhaseTestFiles(name, { full });
  const phase = testPhases[name];
  testArgs = [
    ...(phase.stripTypes ? ["--experimental-strip-types"] : []),
    ...(phase.offline === false ? [] : ["--import", "./bin/test/helpers/system1-no-network.js"]),
    "--test", "--test-timeout=120000",
    ...(phase.maxConcurrency ? [`--test-concurrency=${phase.maxConcurrency}`] : []),
    ...files, ...args.slice(full ? 2 : 1),
  ];
}

const result = spawnSync(process.execPath, withTestConcurrency(testArgs), { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
