import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDocs } from "../lib/docs-check.js";

const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const record = (id, history = "2026-01-31 · PLAN-a — Introduced.") =>
  `<a id="${id.toLowerCase()}"></a>\n<!-- requirement -->\n#### ${id} — Rule\n- **Delivery:** Delivered\n- **History:**\n  - ${history}\n<!-- /requirement -->\n`;

/** A valid tree; `changes` overrides files, and null leaves one out. */
function workspace(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "af-docs-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".git"));
  const files = {
    "src/app.js": "",
    "docs/README.md": "# Docs\n[Billing](modules/billing/README.md) [Open](changes/README.md) [Closed](archive/README.md)\n",
    "docs/modules/billing/README.md": "# Billing\n[Rule](requirements.md#fr-001) [code](../../../src/app.js)\n",
    "docs/modules/billing/requirements.md": `# Requirements\n${record("FR-001")}`,
    "docs/modules/billing/design.md": "# Design\n## Кой пише `данни`\n[here](#кой-пише-данни)\n",
    "docs/modules/billing/CHANGELOG.md": "# Changelog\n",
    "docs/changes/README.md": "# Open\n[Plan](plans/PLAN-b.md)\n",
    "docs/changes/plans/PLAN-b.md": "# Plan\n",
    "docs/archive/README.md": "# Closed\n[Plan](plans/PLAN-a.md)\n",
    "docs/archive/plans/PLAN-a.md": "# Plan\n",
    ...changes,
  };
  for (const [path, body] of Object.entries(files)) {
    if (body === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}
const check = (t, changes) => checkDocs(join(workspace(t, changes), "docs"));
const brief = (result) => result.findings.map(({ level, check: kind, path }) => `${level} ${kind} ${path}`);

test("a valid tree has no findings, including code links, Cyrillic anchors and links inside code", (t) => {
  assert.deepEqual(check(t, { "docs/changes/plans/PLAN-b.md": "# Plan\n`[x](gone.md)`\n```md\n[x](gone.md)\n```\n" }).findings, []);
});

test("broken links fail in living and open documents and only warn in the frozen archive", (t) => {
  const result = check(t, {
    "docs/modules/billing/design.md": "# Design\n[x](gone.md)\n[y](requirements.md#fr-999)\n[z](/home/me/file.md)\n",
    "docs/archive/plans/PLAN-a.md": "[x](gone.md)\n",
  });
  assert.deepEqual(brief(result).sort(), [
    "error anchor modules/billing/design.md", "error link modules/billing/design.md", "error link modules/billing/design.md",
    "warning link archive/plans/PLAN-a.md",
  ]);
  assert.equal(result.findings.find((finding) => finding.check === "anchor").line, 3);
});

test("a link that leaves the repository is a warning because checkout names differ", (t) => {
  assert.deepEqual(brief(check(t, { "docs/changes/plans/PLAN-b.md": "[x](../../../../other/a.js)\n" })), ["warning link changes/plans/PLAN-b.md"]);
});

test("module files, requirement ids and history are checked across split files", (t) => {
  const result = check(t, {
    "docs/modules/billing/CHANGELOG.md": null,
    "docs/modules/billing/notes.md": "# Notes\n",
    "docs/modules/billing/requirements-refunds.md": record("FR-001", "2026-02-01 · Changed without a source."),
  });
  assert.deepEqual(brief(result).sort(), [
    "error module modules/billing", "error requirement modules/billing/requirements.md",
    "warning history modules/billing/requirements-refunds.md", "warning module modules/billing/notes.md",
  ]);
});

test("oversized files, unindexed records and records in both states are reported", (t) => {
  const result = check(t, {
    "docs/modules/billing/design.md": "word ".repeat(5001),
    "docs/changes/plans/PLAN-a.md": "# Plan\n",
  });
  assert.deepEqual(brief(result).sort(), [
    "error lifecycle changes/plans/PLAN-a.md", "warning index changes/plans/PLAN-a.md", "warning size modules/billing/design.md",
  ]);
});

test("the command exits 0 when clean, 2 on errors and 1 on another layout", (t) => {
  const run = (root, ...args) => spawnSync(process.execPath, [cli, "docs-check", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(run(workspace(t)).status, 0);
  const broken = run(workspace(t, { "docs/archive/README.md": null }), "docs", "--json");
  assert.equal(broken.status, 2, broken.stderr);
  assert.ok(JSON.parse(broken.stdout).errors > 0);
  const legacy = mkdtempSync(join(tmpdir(), "af-docs-check-"));
  t.after(() => rmSync(legacy, { recursive: true, force: true }));
  mkdirSync(join(legacy, "docs/prds"), { recursive: true });
  const refused = run(legacy);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /living-specification layout/);
});
