import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dependencies = fileURLToPath(new URL("../../../node_modules", import.meta.url));

// Put package resolution in the parent, outside the Git workspace under observation.
export function createPiFixtureWorkspace(t, prefix) {
  const parent = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  symlinkSync(dependencies, join(parent, "node_modules"), "dir");
  const workspace = join(parent, "workspace");
  mkdirSync(workspace);
  return workspace;
}
