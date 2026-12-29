import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { sessionGitEnv } from "../lib/workspace-context.js";
import { snapshotWorktree } from "./scope-gate.js";

export const REVIEW_TEST_IMAGE_ENV = "AGENT_FLEET_REVIEW_TEST_IMAGE";
export const REVIEW_TEST_TEMP_ENV = "AGENT_FLEET_REVIEW_TEST_TEMP";

export interface ReviewTestSource {
 fingerprint: string;
 revisions: { root: string; head: string }[];
}

const digest = /^[a-f0-9]{64}$/;
const gitHead = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
export function validReviewTestSource(value: unknown): value is ReviewTestSource {
 const source = value as ReviewTestSource | undefined;
 return !!source && typeof source.fingerprint === "string" && digest.test(source.fingerprint) &&
  Array.isArray(source.revisions) && source.revisions.length > 0 && source.revisions.length <= 128 &&
  source.revisions.every(r => r && typeof r.root === "string" && typeof r.head === "string" && gitHead.test(r.head));
}

const within = (parent: string, path: string) => {
 const rel = relative(parent, path);
 return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};

function git(repo: string, args: string[]): string {
 return execFileSync("git", ["-C", repo, "-c", "core.fsmonitor=false", ...args],
  { env: sessionGitEnv(), encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
}

/** Stage and hash the same bytes. The test only sees this copy, even if the live
 * checkout changes or is restored while the test is executing. */
export function reviewTestSource(cwd: string, scopes: string[], destination?: string): ReviewTestSource {
 const workspace = realpathSync(cwd);
 const snapshot = snapshotWorktree(workspace, scopes);
 if (snapshot.skipped || ("gaps" in snapshot && snapshot.gaps.length)) throw Error("Git source revision unavailable");
 const repositories: { root: string; prefix: string; head?: string }[] = "repositories" in snapshot ? snapshot.repositories : [{ root: workspace, prefix: ".", head: snapshot.head }];
 const revisions: ReviewTestSource["revisions"] = [];
 const hash = createHash("sha256");
 for (const { root, prefix, head } of repositories) {
  if (typeof head !== "string" || !gitHead.test(head) || git(root, ["rev-parse", "--show-toplevel"]).replace(/\n$/, "") !== root) throw Error("Expected a Git repository root with a committed HEAD");
  revisions.push({ root: prefix, head });
  const files = [...new Set(git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean))].sort();
  for (const file of files) {
   if (file === ".pi/agent-sessions" || file.startsWith(".pi/agent-sessions/")) continue;
   const path = resolve(root, file);
   if (!within(root, path) || file.split("/").includes(".git")) throw Error("Invalid Git source path");
   let info;
   try { info = lstatSync(path); }
   catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue; throw error; }
   if (realpathSync(dirname(path)) !== dirname(path)) throw Error("Source path traverses a symlink");
   const target = destination && join(destination, prefix, file);
   if (target) mkdirSync(dirname(target), { recursive: true });
   if (info.isSymbolicLink()) {
    const link = readlinkSync(path);
    if (isAbsolute(link) || !within(root, resolve(dirname(path), link))) throw Error(`Source symlink leaves its repository: ${file}`);
    hash.update(JSON.stringify([prefix, file, "symlink", link]));
    if (target) symlinkSync(link, target);
   } else {
    if (!info.isFile()) throw Error(`Unsupported Git source entry: ${file}`);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
     const stat = fstatSync(fd);
     if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev) throw Error(`Source file changed during staging: ${file}`);
     const bytes = readFileSync(fd);
     const mode = stat.mode & 0o111 ? 0o755 : 0o644;
     hash.update(JSON.stringify([prefix, file, mode, createHash("sha256").update(bytes).digest("hex")]));
     if (target) writeFileSync(target, bytes, { mode });
    } finally { closeSync(fd); }
   }
  }
 }
 return { fingerprint: hash.digest("hex"), revisions };
}

// Preserve the exact declaration while passing argv directly, without a user-controlled shell.
const simpleCommand = /^(?:cd ([a-zA-Z0-9_.][a-zA-Z0-9_./-]*) && )?(?:PATH="\$HOME\/\.cargo\/bin:\$PATH" )?(cargo|node|npm|pnpm|yarn|pytest|go|bun|deno|python3|bash)((?: [a-zA-Z0-9_./:=@,+-]+)*)$/;

/** Cargo build and check can supply compilation evidence. Only cargo test can supply test evidence. */
export function reviewTestInvocation(command: string): boolean {
 const parsed = simpleCommand.exec(command);
 return parsed?.[0] === command && parsed[2] === "cargo" && parsed[3].trim().split(/ +/, 1)[0] === "test";
}

type NotRun = "isolation_unavailable" | "unsupported_command" | "missing_cli" | "source_unavailable" | "interrupted";
export interface IsolatedTestOutcome {
 exitCode: number | null;
 notRunReason?: NotRun;
 detail?: string;
 source?: ReviewTestSource;
 isolation?: "docker";
}

interface RunOptions {
 cwd: string; tempRoot: string; scopes: string[]; image: string; command: string;
 onData(data: Buffer): void;
 signal?: AbortSignal;
 timeoutMs?: number;
}

function docker(args: string[], timeoutMs: number, onData: (data: Buffer, stream: "stdout" | "stderr") => void, signal?: AbortSignal): Promise<number | null> {
 return new Promise((done, reject) => {
  const child = spawn("docker", ["--host", "unix:///run/docker.sock", ...args], {
   env: { PATH: "/usr/local/bin:/usr/bin:/bin", DOCKER_CONFIG: "/nonexistent" },
   stdio: ["ignore", "pipe", "pipe"],
  });
  const stop = () => { child.kill("SIGKILL"); };
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  child.stdout.on("data", data => onData(data, "stdout"));
  child.stderr.on("data", data => onData(data, "stderr"));
  child.once("error", reject);
  child.once("close", code => {
   clearTimeout(timer);
   signal?.removeEventListener("abort", stop);
   done(code);
  });
 });
}

const launch = `
set -eu
marker=$1
shift
if ! command -v "$1" >/dev/null; then
 printf '%s missing\\n' "$marker" >&2
 exit 125
fi
if [ "$1" = cargo ]; then
 if [ -d "\${CARGO_HOME:-/usr/local/cargo}/registry" ]; then
  cp -R "\${CARGO_HOME:-/usr/local/cargo}/registry" /tmp/cargo/
 fi
 if [ -d "\${CARGO_HOME:-/usr/local/cargo}/git" ]; then
  cp -R "\${CARGO_HOME:-/usr/local/cargo}/git" /tmp/cargo/
 fi
 export CARGO_HOME=/tmp/cargo
fi
unset DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS XDG_RUNTIME_DIR
printf '%s started\\n' "$marker" >&2
exec "$@"
`;

export async function runIsolatedReviewTest(options: RunOptions): Promise<IsolatedTestOutcome> {
 const { command, cwd, image, scopes, tempRoot, onData, signal } = options;
 const notRun = (notRunReason: NotRun, detail: string, source?: ReviewTestSource): IsolatedTestOutcome =>
  ({ exitCode: null, notRunReason, detail, ...(source ? { source } : {}) });
 const parsed = simpleCommand.exec(command);
 if (parsed?.[0] !== command) return notRun("unsupported_command", "Use one declared test invocation, optionally prefixed with cd <directory> &&.");
 const [, directory = ".", cli, args] = parsed;
 const argv = args.trim().split(/ +/).filter(Boolean);
 if (argv.some(arg => ["--no-run", "--list", "--collect-only", "--help", "--version"].includes(arg))) {
  return notRun("unsupported_command", "The command lists, compiles, or describes tests without executing them.");
 }
 if (process.platform !== "linux" || !image || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,254}$/.test(image)) {
  return notRun("isolation_unavailable", "A trusted local Docker image must be configured in " + REVIEW_TEST_IMAGE_ENV + " on Linux.");
 }
 let staging: string | undefined;
 let source: ReviewTestSource | undefined;
 const name = "fleet-review-" + randomUUID();
 let attempted = false;
 try {
  let imageInfo = "";
  try {
   const status = await docker(["image", "inspect", "--format", '{{.Id}} {{with (index .Config "Volumes")}}{{json .}}{{else}}null{{end}}', image], 10_000,
    data => { imageInfo = (imageInfo + data.toString()).slice(-4096); }, signal);
   if (status !== 0 || !/^sha256:[a-f0-9]{64} (null|\{\})\s*$/.test(imageInfo)) {
    return notRun("isolation_unavailable", "Docker could not verify a local image without declared volumes. " + imageInfo.trim());
   }
  } catch (error) { return notRun("isolation_unavailable", `Docker unavailable: ${String(error)}`); }
  try {
   staging = mkdtempSync(join(realpathSync(tempRoot), "review-source-"));
   if (staging.includes(",")) throw Error("Docker bind paths cannot contain commas");
   const workspace = join(staging, "source");
   mkdirSync(workspace, { mode: 0o755 });
   source = reviewTestSource(cwd, scopes, workspace);
   const requested = resolve(workspace, directory);
   if (!within(workspace, requested) || !within(workspace, realpathSync(requested)) || !lstatSync(requested).isDirectory()) {
    return notRun("unsupported_command", "The working directory must be inside the staged source.", source);
   }
  } catch (error) { return notRun("source_unavailable", `Could not stage Git source: ${String(error)}`); }
  if (signal?.aborted) return notRun("interrupted", "Cancelled before launching the isolated test.", source);
  const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 600_000, 600_000));
  const marker = "fleet-launch-" + randomUUID();
  let started = false, missing = false, cargoTests = false;
  // libtest writes its final summary to stdout. Keep a bounded line prefix so a
  // warning, a fragment of a long line, or a split chunk cannot impersonate it.
  let stdoutLine = "";
  const passingSummary = /^test result: ok\. [1-9]\d* passed; 0 failed; \d+ ignored; \d+ measured; \d+ filtered out; finished in [0-9.]+s\r?$/;
  let tail = "", lastOutput = "";
  const consume = (data: Buffer, stream: "stdout" | "stderr") => {
   const wire = tail + data.toString();
   started ||= wire.includes(marker + " started\n");
   missing ||= wire.includes(marker + " missing\n");
   if (stream === "stdout" && !cargoTests) {
    const lines = data.toString().split("\n");
    lines[0] = stdoutLine + lines[0];
    stdoutLine = lines.pop()!.slice(0, 512);
    cargoTests = lines.some(line => passingSummary.test(line));
   }
   tail = wire.slice(-256);
   lastOutput = (lastOutput + data.toString()).slice(-1024);
   onData(data);
  };
  attempted = true;
  const status = await docker(["run", "--rm", "--pull", "never", "--name", name,
   "--network", "none", "--ipc", "private", "--shm-size", "64m", "--read-only",
   "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--init",
   "--user", `${process.getuid!()}:${process.getgid!()}`, "--ulimit", "memlock=67108864:67108864",
   "--tmpfs", "/tmp:rw,nosuid,nodev,exec,mode=1777", "--tmpfs", "/target:rw,nosuid,nodev,exec,mode=1777",
   "--mount", `type=bind,src=${join(staging!, "source")},dst=/workspace,readonly,bind-recursive=disabled`,
   "--workdir", posix.join("/workspace", directory),
   "--env", "HOME=/tmp", "--env", "TMPDIR=/tmp", "--env", "CARGO_TARGET_DIR=/target",
   "--entrypoint", "/usr/bin/timeout", imageInfo.split(" ")[0], "-k", "5", String(Math.ceil(timeoutMs / 1000)),
   "/bin/sh", "-c", "mkdir -p /tmp/cargo; " + launch, "fleet-review-test", marker, cli, ...argv],
   timeoutMs + 15_000, consume, signal);
  if (signal?.aborted || status === null || (started && [124, 137].includes(status))) return notRun("interrupted", "Isolated test was cancelled or terminated before completion.", source);
  if (missing) return notRun("missing_cli", `Required CLI '${cli}' is missing from the isolation image.`, source);
  if (!started || [125, 126, 127].includes(status)) return notRun("isolation_unavailable", "Isolated test did not launch. " + lastOutput.trim(), source);
  if (status === 0 && reviewTestInvocation(command) && !cargoTests) {
   return notRun("unsupported_command", "Cargo finished without reporting any executed tests.", source);
  }
  return { exitCode: status, source, isolation: "docker" };
 } catch (error) { return notRun("isolation_unavailable", `Isolated test could not launch: ${String(error)}`, source); }
 finally {
  if (attempted) await docker(["rm", "-f", name], 5000, () => {}).catch(() => {});
  if (staging) rmSync(staging, { recursive: true, force: true });
 }
}
