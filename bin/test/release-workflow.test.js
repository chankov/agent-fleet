import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { fastTestFiles, selectFastTestFiles } from "./run-fast.js";
import { selectFullSpecializedTestFiles, selectPhaseTestFiles } from "./helpers/test-phases.js";
import { selectFullTestFiles } from "./run-full.js";
import { fullTestCommands } from "./run-full-phases.js";

const workflow = YAML.parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"));
const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

test("PRs and releases share Linux/macOS validation without PR publishing authority", () => {
  assert.deepEqual(workflow.on.pull_request.branches, ["main"]);
  assert.equal(workflow.on.pull_request_target, undefined);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  const checks = workflow.jobs["installer-matrix"];
  assert.deepEqual(checks.strategy.matrix.os, ["ubuntu-latest", "macos-15-intel"]);
  assert.equal(checks.permissions, undefined);
  assert.equal(checks.secrets, undefined);
  const commands = checks.steps.map(step => step.run).filter(Boolean);
  for (const command of ["npm run test:fast", "npm run test:portability", "npm run check:manifest", "npm run pack:dry"]) assert.ok(commands.includes(command), command);
  assert.equal(commands.includes("npm run test:full"), false, "release CI must not run the full suite");
  const checkout = checks.steps.find(step => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["persist-credentials"], false);
  assert.ok(!checks.steps.some(step => step.uses?.startsWith("changesets/action@")));
  const release = workflow.jobs.release;
  assert.equal(release.needs, "installer-matrix");
  assert.equal(release.if, "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'");
  assert.deepEqual(release.permissions, { contents: "write", "id-token": "write" });
});

test("only a pending changeset cuts a release: CI versions on main with [skip ci], no release PR", () => {
  const steps = workflow.jobs.release.steps;
  assert.equal(steps.some(step => step.uses?.startsWith("changesets/action@")), false, "no bot release PR");
  const index = name => steps.findIndex(step => step.name === name);
  const version = steps[index("Version pending changesets")];
  const publish = steps[index("Publish to npm, tag and create GitHub Release")];
  assert.ok(version && publish, "version and publish steps exist");
  assert.ok(index("Version pending changesets") < index("Verify package contents"), "pack:dry checks the versioned tree");
  assert.ok(index("Verify package contents") < index("Publish to npm, tag and create GitHub Release"));
  assert.match(version.run, /find \.changeset .*! -name README\.md/);
  assert.match(version.run, /if \[ "\$pending" -eq 0 \]; then[\s\S]*?exit 0/, "no changesets means no new version");
  assert.match(version.run, /npm run version:changeset/);
  assert.match(version.run, /git commit -m "chore: release v\$\{version\} \[skip ci\]"/, "the version commit starts no extra run");
  assert.match(version.run, /git push origin HEAD:main/);
  assert.ok(version.run.indexOf("git push origin HEAD:main") > version.run.indexOf("git commit"));
  assert.match(publish.run, /^npx changeset publish$/m);
  const released = publish.run.indexOf('git ls-remote --exit-code --tags origin "refs/tags/${tag}"');
  assert.ok(released >= 0 && released < publish.run.indexOf("npx changeset publish"), "an existing release tag skips publishing before npm is asked");
  assert.match(publish.run, /gh release create "\$tag"/);
  assert.equal(publish.env.GH_TOKEN, "${{ github.token }}");
});

test("npm test defaults to a fast local lane while the full suite remains available", () => {
  assert.equal(packageJson.scripts.test, "npm run test:fast");
  assert.equal(packageJson.scripts["test:fast"], "node bin/test/run-fast.js");
  assert.equal(packageJson.scripts["test:full"], "node bin/test/run-full-isolated.js");
  assert.equal(packageJson.scripts["test:full:phases"], "node bin/test/run-full-phases.js");
  assert.deepEqual(fullTestCommands.fast, ["npm", "run", "test:fast", "--", "--full"]);
  assert.deepEqual(fullTestCommands.watchdog, ["npm", "run", "test:watchdog-py"]);
  assert.deepEqual(fullTestCommands.package, ["node", "bin/test/prepare-test-package.js"]);
  assert.ok(fullTestCommands.typechecks.some(command => command.includes("typecheck:workflows")));
  assert.ok(fullTestCommands.source.some(command => command.join(" ") === "npm run test:file-discovery -- --full"));
  assert.ok(selectPhaseTestFiles("file-discovery", { full: true })
    .includes(".pi/harnesses/agent-hub/dispatch-triage.test.ts"));
  assert.deepEqual(fullTestCommands.full, ["node", "bin/test/run-full.js"]);
  const fastRunner = readFileSync(new URL("./run-fast.js", import.meta.url), "utf8");
  assert.ok(fastRunner.includes('"bin/test/features.test.js"'));
  assert.ok(fastRunner.includes('".pi/harnesses/agent-hub/proactive-config.test.ts"'));
  assert.doesNotMatch(fastRunner, /proactive-installed|package-hermes-watchdog/);
});

test("the full lane assigns every fast or specialised test file to one phase", () => {
  const standaloneFast = selectFastTestFiles();
  const fullFast = selectFastTestFiles({ full: true });
  const specialised = selectFullSpecializedTestFiles();
  const remaining = selectFullTestFiles();
  const files = [...fullFast, ...specialised, ...remaining];
  const combinedFast = [
    ...selectFastTestFiles({ full: true, phase: "bounded" }),
    ...selectFastTestFiles({ full: true, phase: "parallel" }),
  ];
  const combinedFull = [
    ...selectFullTestFiles({ phase: "tarball" }),
    ...selectFullTestFiles({ phase: "setup" }),
    ...selectFullTestFiles({ phase: "remaining" }),
  ];
  assert.deepEqual(combinedFast.sort(), [...fullFast].sort());
  assert.deepEqual(combinedFull.sort(), [...remaining].sort());
  const observer = ".pi/harnesses/agent-hub/proactive-observer.test.ts";
  assert.ok(selectFastTestFiles({ full: true, phase: "bounded" }).includes(observer));
  assert.ok(!standaloneFast.includes(observer));
  const covered = new Set(files);
  assert.equal(covered.size, files.length, "test files must not run twice");
  for (const file of standaloneFast) assert.ok(covered.has(file), file);
  for (const file of ["context-window.test.js", "backend-policy.test.js"]) {
    assert.ok(fastTestFiles.includes(`.pi/harnesses/agent-hub/${file}`), file);
  }
  assert.ok(remaining.includes("bin/test/package-surfaces.test.js"));
  assert.ok(remaining.includes("bin/test/setup-tty.test.js"));
  assert.ok(selectFullTestFiles({ phase: "setup" }).includes("bin/test/setup-tty.test.js"));
  assert.ok(specialised.includes(".pi/harnesses/lib/system1/config-file-discovery.test.js"));
  assert.ok(fullTestCommands.source.some(command => command.includes("test:damage-relay")));
  assert.match(packageJson.scripts["test:damage-relay"], /run-node-phase\.js --phase=damage-relay/);
});

test("pending changesets target the published package", () => {
  const directory = new URL("../../.changeset/", import.meta.url);
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const metadata = readFileSync(new URL(file, directory), "utf8").split(/^---\s*$/m)[1];
    for (const name of Object.keys(YAML.parse(metadata) ?? {})) assert.equal(name, packageJson.name, file);
  }
});
