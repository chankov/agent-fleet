import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const testPackageDirectoryKey = "AF_TEST_PACKAGE_DIR";
const metadataFile = "pack.json";

export function getTestPackage({ root, directory, dryRun = false, env = process.env, timeout = 120_000 }) {
  const shared = process.env[testPackageDirectoryKey];
  if (shared) {
    const { source, metadata } = JSON.parse(readFileSync(join(shared, metadataFile), "utf8"));
    if (source === realpathSync(root)) return { metadata, archive: join(shared, metadata.filename) };
  }
  return packTestPackage({ root, directory, dryRun, env, timeout });
}

export function prepareSharedTestPackage(root, directory) {
  const source = realpathSync(root);
  const { metadata } = packTestPackage({ root: source, directory });
  writeFileSync(join(directory, metadataFile), JSON.stringify({ source, metadata }), { mode: 0o600 });
}

// Current-release scenarios only need the root package. Historical upgrade
// scenarios extract the full archive so their three-way merge bases exist.
export function extractCurrentTestPackage({ archive, directory }) {
  execFileSync("tar", [
    "-xzf", archive, "-C", directory, "--strip-components=1",
    "--exclude=package/.versions", "--exclude=package/.versions/*",
  ]);
}

function packTestPackage({ root, directory, dryRun = false, env = process.env, timeout = 120_000 }) {
  const args = ["pack", "--ignore-scripts", "--json", ...(dryRun ? ["--dry-run"] : ["--pack-destination", directory])];
  // Historical release snapshots make the JSON file listing exceed Node's default buffer.
  const [metadata] = JSON.parse(execFileSync("npm", args, {
    cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout,
  }));
  return { metadata, archive: dryRun ? undefined : join(directory, metadata.filename) };
}
