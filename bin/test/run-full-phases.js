import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const fullTestCommands = {
  fast: ["npm", "run", "test:fast", "--", "--full"],
  watchdog: ["npm", "run", "test:watchdog-py"],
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
    ["node", "bin/test/run-full.js"],
  ],
};

function runCommand([command, ...args], background = false) {
  const label = [command, ...args].join(" ");
  console.log(`Full suite starting: ${label}`);
  const child = spawn(process.execPath, command === "npm" ? [process.env.npm_execpath, ...args] : args, {
    stdio: background ? ["ignore", "pipe", "pipe"] : "inherit",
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
      resolve(status ?? 1);
    });
  });
}

async function runSeries(commands, background = false) {
  for (const command of commands) {
    const status = await runCommand(command, background);
    if (status !== 0) return status;
  }
  return 0;
}

async function runNodePhases() {
  const fastStatus = await runCommand(fullTestCommands.fast);
  if (fastStatus !== 0) return fastStatus;

  // Only the installed phases consume the archive. The compiler and packer
  // share a background lane while the source files use the Node test slots.
  const [sourceStatus, buildStatus] = await Promise.all([
    runSeries(fullTestCommands.source),
    runSeries([fullTestCommands.package, ...fullTestCommands.typechecks], true),
  ]);
  return sourceStatus || buildStatus || await runSeries(fullTestCommands.installed);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.npm_execpath) throw new Error("Start the full phases through npm.");
  // Python uses independent workspaces and does not consume Node test slots.
  const [nodeStatus, watchdogStatus] = await Promise.all([
    runNodePhases(),
    runCommand([...fullTestCommands.watchdog, ...process.argv.slice(2)], true),
  ]);
  process.exitCode = nodeStatus || watchdogStatus;
}
