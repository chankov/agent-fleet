import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { symlinkSync, appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	gitOperation, handleGitMcp, isolateGitMetadata, pinnedGitMcpConfigIsSafe, pinnedGitMcpConfigJson, runGit,
} from "./fleet-reviewer-git-mcp.ts";

function git(cwd: string, ...args: string[]) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

function fixture() {
	const checkout = mkdtempSync(join(tmpdir(), "fleet-git-mcp-"));
	git(checkout, "init", "-b", "main");
	git(checkout, "config", "user.email", "t@example.com");
	git(checkout, "config", "user.name", "t");
	writeFileSync(join(checkout, "note.txt"), "one\n");
	git(checkout, "add", "note.txt");
	git(checkout, "commit", "-m", "add note");
	writeFileSync(join(checkout, "note.txt"), "two\n");
	writeFileSync(join(checkout, "dirty.txt"), "keep\n");
	const hookDir = join(checkout, "hooks");
	mkdirSync(hookDir);
	writeFileSync(join(hookDir, "post-checkout"), "#!/bin/sh\ntouch \"$PWD/hook-ran\"\n", { mode: 0o755 });
	git(checkout, "config", "core.hooksPath", hookDir);
	return checkout;
}

test("typed git operations stay in the bound checkout and do not run hooks or change dirty files", async () => {
	const checkout = fixture();
	const status = await gitOperation(checkout, "git_status", {});
	assert.match(status, /note.txt/);
	assert.match(status, /dirty.txt/);
	const log = await gitOperation(checkout, "git_log", { maxCount: 1 });
	assert.match(log, /add note/);
	const rev = log.slice(0, log.indexOf("\t"));
	const shown = await gitOperation(checkout, "git_show", { revision: rev, path: "note.txt" });
	assert.match(shown, /add note/);
	const diff = await gitOperation(checkout, "git_diff", { path: "note.txt" });
	assert.match(diff, /two/);
	assert.equal(readFileSync(join(checkout, "dirty.txt"), "utf8"), "keep\n");
	assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "two\n");
	await assert.rejects(gitOperation(checkout, "git_show", { revision: "--upload-pack=evil" }), /INVALID_REVISION/);
	await assert.rejects(gitOperation(checkout, "git_diff", { path: "../dirty.txt" }), /INVALID_PATH/);
	await assert.rejects(gitOperation(checkout, "git_status", { path: "note.txt" }), /INVALID_ARGUMENTS/);
	const denied = await handleGitMcp(checkout, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "git_commit", arguments: {} } });
	assert.match(JSON.stringify(denied), /UNKNOWN_TOOL/);
	const config = pinnedGitMcpConfigJson(checkout);
	assert.equal(config.startsWith("{}"), false);
	assert.equal(pinnedGitMcpConfigIsSafe(config, checkout), true);
	assert.equal(pinnedGitMcpConfigIsSafe(config.replace("fleet-reviewer-git", "other"), checkout), false);
	assert.equal(pinnedGitMcpConfigIsSafe(`${config} `, checkout), false);
	await assert.rejects(gitOperation(checkout, "git_diff", { path: ":(exclude)note.txt" }), /INVALID_PATH/);
});

test("git spawn ignores inherited git env and bounds output and time", async () => {
	const checkout = fixture();
	const bin = join(checkout, "fake-git");
	writeFileSync(bin, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$PWD/args\"\nenv > \"$PWD/env\"\nexit 0\n");
	chmodSync(bin, 0o755);
	process.env.GIT_DIR = "/evil";
	try {
		await runGit(checkout, ["status"], { gitBin: bin });
	} finally { delete process.env.GIT_DIR; }
	const args = readFileSync(join(checkout, "args"), "utf8");
	assert.match(args, /core\.hooksPath=\/dev\/null/);
	assert.doesNotMatch(args, /upload-pack|GIT_DIR/);
	const env = readFileSync(join(checkout, "env"), "utf8");
	assert.match(env, /GIT_CONFIG_COUNT=0/);
	assert.match(env, /GIT_NO_LAZY_FETCH=1/);
	assert.match(env, /^GIT_DIR=.*fleet-git-meta-/m);
	assert.doesNotMatch(env, /^GIT_DIR=\/evil/m);
	const huge = await runGit(checkout, ["log"], { outputLimit: 8 });
	assert.equal(huge.truncated, true);
	const sleeper = join(checkout, "sleep-git");
	writeFileSync(sleeper, "#!/bin/sh\nsleep 2\n");
	chmodSync(sleeper, 0o755);
	await assert.rejects(runGit(checkout, ["status"], { gitBin: sleeper, timeoutMs: 80 }), /TIME_LIMIT/);
});

function indexDigest(checkout: string): string {
	return createHash("sha256").update(readFileSync(join(checkout, ".git", "index"))).digest("hex");
}

test("a hostile non-LFS filter is refused and the index is unchanged", async () => {
	const checkout = fixture();
	const before = indexDigest(checkout);
	appendFileSync(join(checkout, ".git", "config"), "\n[filter \"hostile\"]\n\tclean = touch filter-ran\n\tprocess = touch filter-ran\n");
	writeFileSync(join(checkout, ".gitattributes"), "* filter=hostile\n");
	await assert.rejects(gitOperation(checkout, "git_diff", { path: "note.txt" }), /GIT_CONFIG_UNSAFE/);
	assert.equal(existsSync(join(checkout, "filter-ran")), false);
	assert.equal(indexDigest(checkout), before);
	const redirected = fixture();
	const redirectedIndex = indexDigest(redirected);
	const elsewhere = mkdtempSync(join(tmpdir(), "fleet-git-elsewhere-"));
	appendFileSync(join(redirected, ".git", "config"), `\n[core]\n\tworktree = ${elsewhere}\n`);
	await assert.rejects(gitOperation(redirected, "git_status", {}), /GIT_CONFIG_UNSAFE/);
	assert.equal(indexDigest(redirected), redirectedIndex);
	const signed = fixture();
	const signedIndex = indexDigest(signed);
	appendFileSync(join(signed, ".git", "config"), "\n[gpg]\n\tprogram = touch gpg-ran\n");
	await assert.rejects(gitOperation(signed, "git_log", { maxCount: 1 }), /GIT_CONFIG_UNSAFE/);
	assert.equal(existsSync(join(signed, "gpg-ran")), false);
	assert.equal(indexDigest(signed), signedIndex);
});

test("stdio tools/call returns the bound checkout status", async () => {
	const checkout = fixture();
	const before = indexDigest(checkout);
	const script = fileURLToPath(new URL("./fleet-reviewer-git-mcp.ts", import.meta.url));
	const child = spawn(process.execPath, ["--experimental-strip-types", script, "--checkout", checkout], { stdio: ["pipe", "pipe", "pipe"] });
	const lines = [
		{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
		{ jsonrpc: "2.0", method: "notifications/initialized" },
		{ jsonrpc: "2.0", id: 2, method: "tools/list" },
		{ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "git_status", arguments: {} } },
	];
	child.stdin.write(`${lines.map(line => JSON.stringify(line)).join("\n")}\n`);
	child.stdin.end();
	const out = await new Promise<string>((resolve, reject) => {
		let text = "";
		child.stdout.on("data", (chunk: Buffer) => { text += chunk.toString(); });
		child.once("error", reject);
		child.once("close", code => code === 0 ? resolve(text) : reject(new Error(`stdio exit ${code}`)));
	});
	const messages = out.trim().split("\n").map(line => JSON.parse(line));
	assert.equal(messages[0].result.serverInfo.name, "fleet-reviewer-git");
	assert.deepEqual(messages[1].result.tools.map((tool: { name: string }) => tool.name), ["git_status", "git_log", "git_show", "git_diff"]);
	assert.equal(messages[2].result.isError, false);
	assert.match(messages[2].result.content[0].text, /note.txt/);
	assert.equal(indexDigest(checkout), before);
});

test("concurrent inline MCP configs do not share a temp file", () => {
	const left = fixture();
	const right = fixture();
	const shared = join(tmpdir(), "fleet-reviewer-git-mcp", "mcp.json");
	const before = existsSync(shared) ? statSync(shared).mtimeMs : null;
	const configs = [pinnedGitMcpConfigJson(left), pinnedGitMcpConfigJson(right)];
	assert.notEqual(configs[0], configs[1]);
	assert.equal(pinnedGitMcpConfigIsSafe(configs[0], left), true);
	assert.equal(pinnedGitMcpConfigIsSafe(configs[1], right), true);
	assert.equal(pinnedGitMcpConfigIsSafe(configs[0], right), false);
	const after = existsSync(shared) ? statSync(shared).mtimeMs : null;
	assert.equal(after, before);
});

test("private git metadata is owner-only, commit-only, and rejects alternates", async () => {
	const checkout = fixture();
	const isolated = isolateGitMetadata(checkout);
	try {
		assert.equal(statSync(isolated.gitDir).mode & 0o777, 0o700);
		assert.equal(statSync(join(isolated.gitDir, "index")).mode & 0o777, 0o600);
		assert.match(readFileSync(join(isolated.gitDir, "config"), "utf8"), /worktree = /);
		assert.doesNotMatch(readFileSync(join(isolated.gitDir, "config"), "utf8"), /filter\./);
	} finally { isolated.cleanup(); }
	const log = await gitOperation(checkout, "git_log", { maxCount: 1 });
	const blob = log.slice(0, log.indexOf("\t"));
	const tree = spawnSync("git", ["rev-parse", `${blob}^{tree}`], { cwd: checkout, encoding: "utf8" });
	await assert.rejects(gitOperation(checkout, "git_show", { revision: tree.stdout.trim() }), /NOT_COMMIT/);
	mkdirSync(join(checkout, ".git", "objects", "info"), { recursive: true });
	writeFileSync(join(checkout, ".git", "objects", "info", "alternates"), "/tmp/other-objects\n");
	await assert.rejects(gitOperation(checkout, "git_status", {}), /GIT_ALTERNATES/);
});

test("stdio ping is empty and frames stay bounded utf-8", async () => {
	const checkout = fixture();
	const script = fileURLToPath(new URL("./fleet-reviewer-git-mcp.ts", import.meta.url));
	const child = spawn(process.execPath, ["--experimental-strip-types", script, "--checkout", checkout], { stdio: ["pipe", "pipe", "pipe"] });
	child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" })}\n`);
	child.stdin.end();
	const out = await new Promise<string>((resolve, reject) => {
		let text = "";
		child.stdout.on("data", (chunk: Buffer) => { text += chunk.toString("utf8"); });
		child.once("error", reject);
		child.once("close", code => code === 0 ? resolve(text) : reject(new Error(`stdio exit ${code}`)));
	});
	const message = JSON.parse(out.trim());
	assert.equal(message.id, 9);
	assert.deepEqual(message.result, {});
});

test("copied runtime closure can load the bridge and its git mcp", async () => {
	const root = fileURLToPath(new URL("../../..", import.meta.url));
	const closure = JSON.parse(readFileSync(join(root, "bin/catalog/harness-runtime-closure.json"), "utf8"));
	const manifest = JSON.parse(readFileSync(join(root, "install-manifest.json"), "utf8"));
	const item = manifest.items.find((entry: { id?: string }) => entry.id === "companion:harness-runtime-closure");
	const listed = new Set(item.agents.pi.source);
	assert.equal(closure.files.includes(".pi/agent-fleet/scripts/fleet-reviewer-git-mcp.ts"), true);
	assert.equal(listed.has(".pi/agent-fleet/scripts/fleet-reviewer-git-mcp.ts"), true);
	const dest = mkdtempSync(join(tmpdir(), "fleet-closure-"));
	for (const rel of closure.files) {
		if (rel === "justfile") continue;
		mkdirSync(join(dest, rel, ".."), { recursive: true });
		cpSync(join(root, rel), join(dest, rel));
	}
	const bridge = readFileSync(join(dest, ".pi/agent-fleet/scripts/coms-claude-bridge.ts"), "utf8");
	assert.match(bridge, /fleet-reviewer-git-mcp\.ts/);
	assert.equal(existsSync(join(dest, ".pi/agent-fleet/scripts/fleet-reviewer-git-mcp.ts")), true);
	const loaded = spawnSync(process.execPath, ["--experimental-strip-types", "-e", "await import('./.pi/agent-fleet/scripts/fleet-reviewer-git-mcp.ts');"], { cwd: dest, encoding: "utf8" });
	assert.equal(loaded.status, 0, loaded.stderr);
});

test("ordinary config, shallow history and packed HEAD work without walking unrelated refs", async () => {
 const checkout = fixture();
 git(checkout, "commit", "-am", "second");
 git(checkout, "pack-refs", "--all");
 appendFileSync(join(checkout, ".git/config"), '[core]\n filemode\n[submodule "s"]\n active = true\n[url "https://example.com/"]\n insteadOf = example:\n');
 writeFileSync(join(checkout, ".git/shallow"), spawnSync("git", ["rev-parse","HEAD"], {cwd:checkout}).stdout);
 symlinkSync(join(checkout, "note.txt"), join(checkout, ".git/refs/unrelated"));
 const meta = isolateGitMetadata(checkout);
 try { assert.equal(existsSync(join(meta.gitDir, "refs/unrelated")), false); }
 finally { meta.cleanup(); }
 const log = await gitOperation(checkout, "git_log", {maxCount: 5});
 assert.match(log, /second/);
 assert.doesNotMatch(log, /add note/);
});

test("standard local Git LFS configuration is accepted without running its helpers", async () => {
	const checkout = fixture();
	appendFileSync(join(checkout, ".git/config"), '[filter "lfs"]\n clean = git-lfs clean -- %f\n smudge = git-lfs smudge -- %f\n process = git-lfs filter-process\n required = true\n');
	writeFileSync(join(checkout, ".gitattributes"), "*.txt filter=lfs\n");
	assert.match(await gitOperation(checkout, "git_status", {}), /note.txt/);
	assert.match(await gitOperation(checkout, "git_diff", { path: "note.txt" }), /two/);
	git(checkout, "config", "filter.lfs.clean", "touch filter-ran");
	await assert.rejects(gitOperation(checkout, "git_status", {}), /GIT_CONFIG_UNSAFE/);
	assert.equal(existsSync(join(checkout, "filter-ran")), false);
});

test("the private index never advances the racy Git timestamp", () => {
	const checkout = fixture();
	const original = statSync(join(checkout, ".git/index")).mtimeMs;
	const meta = isolateGitMetadata(checkout);
	try {
		assert.ok(statSync(join(meta.gitDir, "index")).mtimeMs <= original);
	} finally { meta.cleanup(); }
});
