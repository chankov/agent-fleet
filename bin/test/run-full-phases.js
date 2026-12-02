import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configuredConcurrency } from "./helpers/node-test-rerun.js";

export const fullTestCommands = {
  fast: ["npm", "run", "test:fast", "--", "--full"],
  watchdog: ["npm", "run", "test:watchdog-py"],
  full: ["node", "bin/test/run-full.js"],
  package: ["node", "bin/test/prepare-test-package.js"],
  typechecks: [
    ["npm", "run", "typecheck:workflows"],
    ["npm", "run", "typecheck:hub"],
    ["npm", "run", "typecheck:system1"],
  ],
  source: [
    ["npm", "run", "test:damage-relay"],
    ["npm", "run", "test:agentic"],
    ["npm", "run", "test:file-discovery", "--", "--full"],
    ["npm", "run", "test:system1:service"],
  ],
  installed: [
    ["npm", "run", "test:task-triage"],
    ["npm", "run", "test:task-triage-pilot"],
    ["node", "bin/cli.js", "--version"],
    ["node", "bin/cli.js", "--help"],
  ],
};

function runCommand([command, ...args], { background = false, slots } = {}) {
  const label = [command, ...args].join(" ");
  const started = performance.now();
  console.log(`Full suite starting: ${label}${slots ? ` (${slots} test slots)` : ""}`);
  const child = spawn(process.execPath, command === "npm" ? [process.env.npm_execpath, ...args] : args, {
    stdio: background ? ["ignore", "pipe", "pipe"] : "inherit",
    env: slots ? { ...process.env, AF_TEST_CONCURRENCY: String(slots) } : process.env,
  });
  const output = [];
  if (background) {
    // Keep watchdog dots and archive output out of the Node test reporter's lines.
    child.stdout.on("data", data => output.push([process.stdout, data]));
    child.stderr.on("data", data => output.push([process.stderr, data]));
  }
  return new Promise(resolve => {
    child.once("error", error => console.error(`Cannot start ${label}: ${error.message}`));
    child.once("close", (status, signal) => {
      for (const [stream, data] of output) stream.write(data);
      if (status !== 0) console.error(`Full suite failed: ${label} (${signal ?? status ?? "startup error"})`);
      else console.log(`Full suite finished: ${label} (${Math.round(performance.now() - started)} ms)`);
      resolve(status ?? 1);
    });
  });
}

async function runSeries(commands, options) {
  for (const command of commands) {
    const status = await runCommand(command, options);
    if (status !== 0) return status;
  }
  return 0;
}

async function runSequentialPhases() {
  const fastStatus = await runCommand(fullTestCommands.fast);
  if (fastStatus !== 0) return fastStatus;

  // Only the installed phases consume the archive. The compiler and packer
  // share a background lane while the source files use the Node test slots.
  const [sourceStatus, buildStatus] = await Promise.all([
    runSeries(fullTestCommands.source),
    runSeries([fullTestCommands.package, ...fullTestCommands.typechecks], { background: true }),
  ]);
  return sourceStatus || buildStatus || await runSeries([...fullTestCommands.installed, fullTestCommands.full]);
}

async function runParallelPhases(concurrency) {
  const remainingSlots = Math.ceil(concurrency / 2);
  const specializedSlots = concurrency - remainingSlots;
  const packageResult = runCommand(fullTestCommands.package, { background: true });
  const boundedFast = runCommand([...fullTestCommands.fast, "--phase=bounded"]);
  const earlySetup = runCommand([...fullTestCommands.full, "--phase=setup"], { slots: 1 });
  const boundedTarball = packageResult.then(status => status ||
    runCommand([...fullTestCommands.full, "--phase=tarball"], { background: true, slots: 1 }));
  const typechecks = packageResult.then(status => status ||
    runSeries(fullTestCommands.typechecks, { background: true }));

  // Source phases take the checkout setup slot as soon as it is released.
  // The serial fast and tarball phases fit in the other lane until both end.
  const specialized = earlySetup.then(async setupStatus => {
    if (setupStatus !== 0) return setupStatus;
    const options = { slots: specializedSlots };
    const sourceStatus = await runSeries(fullTestCommands.source, options);
    return sourceStatus || await packageResult || await runSeries([
      [...fullTestCommands.fast, "--phase=parallel"], ...fullTestCommands.installed,
    ], options);
  });
  const remaining = Promise.all([boundedFast, earlySetup, boundedTarball]).then(statuses =>
    statuses.find(Boolean) || runCommand([...fullTestCommands.full, "--phase=remaining"], { slots: remainingSlots }));
  const statuses = await Promise.all([typechecks, remaining, specialized]);
  return statuses.find(Boolean) ?? 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.npm_execpath) throw new Error("Start the full phases through npm.");
  // Python uses independent workspaces and does not consume Node test slots.
  const concurrency = configuredConcurrency();
  const [nodeStatus, watchdogStatus] = await Promise.all([
    concurrency >= 3 ? runParallelPhases(concurrency) : runSequentialPhases(),
    runCommand([...fullTestCommands.watchdog, ...process.argv.slice(2)], { background: true }),
  ]);
  process.exitCode = nodeStatus || watchdogStatus;
}
