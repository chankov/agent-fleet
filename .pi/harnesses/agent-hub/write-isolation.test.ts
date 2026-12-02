import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import test from "node:test";
import { OPERATOR_REVIEW_BUILD_TEMP, OPERATOR_REVIEW_TEMP, confineNativeChild, linuxUserNamespaceSandboxAvailable, policyFor } from "./write-isolation.ts";
import { assertSafeSandboxStdio, killPiTree, nativeChildEnv, spawnPiAgent } from "./spawn.ts";
import { piStateGrants } from "./dispatch-native-prepare.ts";

const hasLinuxSandbox = linuxUserNamespaceSandboxAvailable();

// Temp dirs are removed when the current test (or the file) finishes, even on failure;
// retries cover a sandboxed descendant that is still exiting.
function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	test.after?.(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
	return dir;
}

function fixture() {
	const root = tempDir("fleet-t6c-");
	mkdirSync(join(root, "allowed-dir"));
	mkdirSync(join(root, "blocked-dir"));
	mkdirSync(join(root, "runtime"));
	mkdirSync(join(root, "artifacts"));
	mkdirSync(join(root, "temp"));
	writeFileSync(join(root, "allowed.txt"), "before");
	writeFileSync(join(root, "blocked.txt"), "user-before");
	return root;
}

function shellLaunch(root: string, script: string, extra: Record<string, unknown> = {}) {
	return confineNativeChild({
		enabled: true,
		cwd: root,
		allowlist: ["allowed.txt", "allowed-dir/"],
		runtimePaths: [join(root, "runtime")],
		artifactPaths: [join(root, "artifacts")],
		tempPaths: [join(root, "temp")],
		command: "/bin/sh",
		args: ["-c", script],
		...extra,
	});
}

function runLaunch(launch: ReturnType<typeof shellLaunch>) {
	assert.equal(launch.applied, true, launch.reason);
	const result = spawnSync(launch.command!, launch.args!, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, encoding: "utf8", timeout: 10_000 });
	return result;
}

test("T6c opt-out leaves the original command and permissions unchanged", () => {
	const off = confineNativeChild({ enabled: false, command: "pi", args: ["--version"], allowlist: ["docs/**"] });
	assert.equal(off.applied, false);
	assert.equal(off.failClosed, false);
	assert.equal(off.permissionExpansion, false);
	assert.equal(off.command, "pi");
	assert.deepEqual(off.args, ["--version"]);
});

test("T6c rejects globs, escaping paths, missing and mismatched backends without fallback", () => {
	const root = fixture();
	for (const allowlist of [["docs/**"], ["../escape"]]) {
		const refused = confineNativeChild({ enabled: true, cwd: root, backend: process.platform === "darwin" ? "seatbelt" : "bubblewrap", allowlist });
		assert.equal(refused.applied, false);
		assert.equal(refused.failClosed, true);
		assert.match(refused.reason ?? "", /glob|escape/i);
	}
	const missing = confineNativeChild({ enabled: true, cwd: root, backend: "missing", allowlist: ["allowed.txt"] });
	assert.equal(missing.applied, false);
	assert.equal(missing.failClosed, true);
	assert.match(missing.reason ?? "", /unavailable/i);
	const mismatched = confineNativeChild({ enabled: true, cwd: root, backend: process.platform === "darwin" ? "bubblewrap" : "seatbelt", allowlist: ["allowed.txt"] });
	assert.equal(mismatched.applied, false);
	assert.equal(mismatched.failClosed, true);
});

test('protected state roots refuse disabled isolation and overlapping grants before launch', () => {
	const root = fixture();
	const state = join(root, 'runtime', 'fleet-state');
	mkdirSync(state);
	const database = join(state, 'worker.sqlite');
	writeFileSync(database, 'fixture');
	const alias = join(root, 'state-alias');
	symlinkSync(state, alias);
	const ambiguous = `${alias}/..`;
	assert.equal(realpathSync.native(ambiguous), realpathSync.native(join(root, 'runtime')));
	for (const platform of ['darwin', 'linux'] as const) {
		const base = { enabled: true, cwd: root, platform, backendPath: '/fixture/sandbox', allowlist: ['allowed.txt'], protectedStateRoots: [state] };
		for (const grants of [
			{ allowlist: ['runtime/'] },
			{ runtimePaths: [database] },
			{ artifactPaths: [state] },
			{ tempPaths: [alias] },
			{ lockDirectories: [join(root, 'runtime')] },
			{ stateFiles: [database] },
		]) {
			const refused = confineNativeChild({ ...base, ...grants });
			assert.equal(refused.applied, false);
			assert.equal(refused.failClosed, true);
			assert.equal(refused.command, undefined);
			assert.equal(refused.reason, 'write grant overlaps protected state root');
		}
		const traversal = confineNativeChild({ ...base, protectedStateRoots: [ambiguous] });
		assert.equal(traversal.reason, 'protected state root contains a dot segment');
		assert.equal(traversal.failClosed, true);
		assert.equal(traversal.command, undefined);
		const disabled = confineNativeChild({ ...base, enabled: false });
		assert.equal(disabled.failClosed, true);
		assert.equal(disabled.command, undefined);
		for (const invalid of ['fleet-state', database, join(root, 'missing')]) {
			const refused = confineNativeChild({ ...base, protectedStateRoots: [invalid] });
			assert.equal(refused.failClosed, true);
			assert.equal(refused.command, undefined);
		}
		const disjoint = confineNativeChild({ ...base, protectedStateRoots: [alias], runtimePaths: [join(root, 'artifacts')] });
		assert.equal(disjoint.applied, true, disjoint.reason);
		assert.deepEqual(disjoint.writableDirectories, [realpathSync(join(root, 'artifacts'))]);
	}
});

test('protected state ancestry checks accept filesystem spelling equivalence', t => {
	const root = fixture();
	const state = join(root, 'runtime', 'ParentState');
	mkdirSync(state);
	writeFileSync(join(state, 'worker.sqlite'), 'fixture');
	const alternate = join(root, 'runtime', 'parentstate');
	if (!existsSync(alternate)) return t.skip('fixture filesystem is case-sensitive');
	const base = { enabled: true, cwd: root, platform: 'darwin' as const, backendPath: '/fixture/sandbox', allowlist: ['allowed.txt'], protectedStateRoots: [alternate] };
	for (const runtimePaths of [[join(state, 'worker.sqlite')], [join(root, 'runtime')], [state]]) {
		const refused = confineNativeChild({ ...base, runtimePaths });
		assert.equal(refused.reason, 'write grant overlaps protected state root');
		assert.equal(refused.failClosed, true);
		assert.equal(refused.command, undefined);
	}
	const disjoint = confineNativeChild({ ...base, artifactPaths: [join(root, 'artifacts')] });
	assert.equal(disjoint.applied, true, disjoint.reason);
});

test('enforced sandbox keeps protected state contents and directory read-only', { skip: !(process.platform === 'darwin' || hasLinuxSandbox) }, () => {
	const root = fixture();
	const state = join(root, 'blocked-dir');
	writeFileSync(join(state, 'worker.sqlite'), 'parent checkpoint');
	writeFileSync(join(state, 'receipt.json'), 'parent receipt');
	const script = [
		'printf permitted > allowed.txt || exit 40',
		'(printf modified > blocked-dir/worker.sqlite) 2>/dev/null && exit 41',
		'(printf sidecar > blocked-dir/worker.sqlite-wal) 2>/dev/null && exit 42',
		'mv blocked-dir/receipt.json blocked-dir/replaced.json 2>/dev/null && exit 43',
		'mv blocked-dir blocked-dir-replaced 2>/dev/null && exit 44',
		'exit 0',
	].join('; ');
	const result = runLaunch(shellLaunch(root, script, { protectedStateRoots: [state] }));
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(root, 'allowed.txt'), 'utf8'), 'permitted');
	assert.equal(readFileSync(join(state, 'worker.sqlite'), 'utf8'), 'parent checkpoint');
	assert.equal(readFileSync(join(state, 'receipt.json'), 'utf8'), 'parent receipt');
	assert.equal(existsSync(join(state, 'worker.sqlite-wal')), false);
});

test("T6c policy is whole-process, direct-write, damage-control overlay and never rollback", () => {
	const policy = policyFor({ allowlist: ["src/allowed.ts"], runtimePaths: [".pi/runtime"], artifactPaths: [".pi/artifacts"] });
	assert.equal(policy.mechanism, process.platform === "darwin" ? "seatbelt" : "bubblewrap");
	assert.equal(policy.wholeProcessIncludingDescendants, true);
	assert.equal(policy.damageControlRole, "overlay");
	assert.equal(policy.directWritesOnly, true);
	assert.equal(policy.permissionExpansion, false);
	assert.equal(policy.rollsBackUserEdits, false);
	assert.equal(policy.protectsConcurrentUserWrites, false);
});

test("T6c macOS Seatbelt contract grants exact paths plus narrow null/tty devices only", () => {
	const root = fixture();
	const policy = confineNativeChild({ enabled: true, platform: "darwin", backend: "seatbelt", backendPath: "/usr/bin/sandbox-exec", cwd: root, allowlist: ["allowed.txt", "allowed-dir/"], runtimePaths: [join(root, "runtime")], artifactPaths: [join(root, "artifacts")], tempPaths: [join(root, "temp")], command: "/bin/sh", args: ["-c", "true"] });
	assert.equal(policy.applied, true);
	const exactFile = realpathSync(join(root, "allowed.txt")); const exactDirectory = realpathSync(join(root, "allowed-dir"));
	assert.match(policy.seatbeltProfile ?? "", new RegExp(`\\(literal \\"${exactFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\"\\)`));
	assert.doesNotMatch(policy.seatbeltProfile ?? "", new RegExp(`\\(subpath \\"${exactFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\"\\)`));
	assert.match(policy.seatbeltProfile ?? "", new RegExp(`\\(subpath \\"${exactDirectory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\"\\)`));
	assert.match(policy.seatbeltProfile ?? "", /\(literal "\/dev\/null"\)/);
	assert.match(policy.seatbeltProfile ?? "", /\(literal "\/dev\/tty"\)/);
	assert.doesNotMatch(policy.seatbeltProfile ?? "", /\(subpath "\/dev/);
});

test("T6c Darwin canonicalizes trusted runtime aliases such as /tmp to /private/tmp", () => {
	const root = fixture();
	const trustedAlias = join(root, "runtime-alias"); symlinkSync(join(root, "runtime"), trustedAlias);
	const trusted = confineNativeChild({ enabled: true, platform: "darwin", backend: "seatbelt", backendPath: "/usr/bin/sandbox-exec", cwd: root, allowlist: ["allowed.txt"], tempPaths: [trustedAlias] });
	assert.equal(trusted.applied, true, trusted.reason);
	assert.ok(trusted.writableDirectories?.includes(realpathSync(trustedAlias)));
	assert.equal(trusted.writableDirectories?.includes(trustedAlias), false);
});

test("T6c exact user allowlist paths retain strict symlink rejection", () => {
	const root = fixture();
	const exact = confineNativeChild({ enabled: true, platform: "darwin", backend: "seatbelt", backendPath: "/usr/bin/sandbox-exec", cwd: root, allowlist: ["allowed.txt"] });
	assert.equal(exact.applied, true, exact.reason); assert.deepEqual(exact.writableFiles, [realpathSync(join(root, "allowed.txt"))]);
	const userAlias = join(root, "user-alias"); symlinkSync(join(root, "allowed-dir"), userAlias);
	const refused = confineNativeChild({ enabled: true, platform: "darwin", backend: "seatbelt", backendPath: "/usr/bin/sandbox-exec", cwd: root, allowlist: ["user-alias/"] });
	assert.equal(refused.applied, false); assert.match(refused.reason ?? "", /symlink/i);
});

test("T6c empty approved grant set fails closed explicitly", () => {
	const root = fixture();
	const refused = confineNativeChild({ enabled: true, platform: "darwin", backend: "seatbelt", backendPath: "/usr/bin/sandbox-exec", cwd: root });
	assert.equal(refused.applied, false); assert.equal(refused.failClosed, true); assert.match(refused.reason ?? "", /no approved writable paths/i);
});

test("T6c sandbox spawn stdio invariant rejects inherited descriptors", () => {
	assert.doesNotThrow(() => assertSafeSandboxStdio(["pipe", "pipe", "pipe"]));
	assert.throws(() => assertSafeSandboxStdio(["pipe", "pipe", "pipe", 3] as any), /inherited file descriptors/i);
	assert.throws(() => assertSafeSandboxStdio(["inherit", "pipe", "pipe"] as any), /safe stdio/i);
});

test("T6c Darwin confineNativeChild uses production pipe stdio and denies extra writable inherited FD configuration", { skip: process.platform !== "darwin" }, () => {
	const root = fixture();
	const launch = shellLaunch(root, "printf exact > allowed.txt");
	assert.equal(launch.applied, true, launch.reason);
	assert.equal(launch.command, "/usr/bin/sandbox-exec");
	const productionStdio = ["pipe", "pipe", "pipe"] as const;
	assertSafeSandboxStdio(productionStdio);
	assert.throws(
		() => assertSafeSandboxStdio(["pipe", "pipe", "pipe", 3] as any),
		/inherited file descriptors/i,
	);
	const result = spawnSync(launch.command!, launch.args!, {
		cwd: launch.cwd,
		env: { ...process.env, ...launch.env },
		stdio: [...productionStdio],
		encoding: "utf8",
		timeout: 10_000,
	});
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(root, "allowed.txt"), "utf8"), "exact");
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-before");
});

test("T6c Darwin kernel boundary uses Hub confineNativeChild/sandbox-exec and blocks shell, node descendants and symlink escape", { skip: process.platform !== "darwin" }, () => {
	const root = fixture();
	const outside = tempDir("fleet-t6c-outside-");
	writeFileSync(join(outside, "secret"), "outside-before");
	symlinkSync(join(outside, "secret"), join(root, "allowed-dir", "escape"));
	const script = [
		"printf exact > allowed.txt",
		"printf created > allowed-dir/new.txt",
		"printf runtime > runtime/state",
		"(printf blocked > blocked.txt) 2>/dev/null && exit 41 || true",
		"(sh -c 'printf child > blocked-dir/child') 2>/dev/null && exit 42 || true",
		"(node -e \"require('fs').writeFileSync('blocked-dir/node','x')\") 2>/dev/null && exit 43 || true",
		"(printf escaped > allowed-dir/escape) 2>/dev/null && exit 44 || true",
	].join("; ");
	const launch = shellLaunch(root, script);
	assert.equal(launch.applied, true, launch.reason);
	assert.equal(launch.command, "/usr/bin/sandbox-exec");
	assert.match(launch.seatbeltProfile ?? "", /deny file-write\*/);
	const result = runLaunch(launch);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(root, "allowed.txt"), "utf8"), "exact");
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-before");
	assert.equal(existsSync(join(root, "blocked-dir", "child")), false);
	assert.equal(existsSync(join(root, "blocked-dir", "node")), false);
	assert.equal(readFileSync(join(outside, "secret"), "utf8"), "outside-before");
});

test("T6c Darwin cancellation stops sandbox descendants writing the allowlisted pulse file", { skip: process.platform !== "darwin" }, async () => {
	const root = fixture();
	const launch = shellLaunch(root, "sh -c 'while :; do date +%s > allowed-dir/pulse; sleep 0.03; done' & wait");
	assert.equal(launch.applied, true, launch.reason);
	const child = spawn(launch.command!, launch.args!, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, detached: true, stdio: "ignore" });
	for (let i = 0; i < 40 && !existsSync(join(root, "allowed-dir", "pulse")); i++) await new Promise(resolve => setTimeout(resolve, 25));
	assert.equal(existsSync(join(root, "allowed-dir", "pulse")), true);
	killPiTree(child, "SIGTERM");
	await new Promise(resolve => child.once("close", resolve));
	const stoppedAt = readFileSync(join(root, "allowed-dir", "pulse"), "utf8");
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(readFileSync(join(root, "allowed-dir", "pulse"), "utf8"), stoppedAt);
});

test("T6c Linux kernel boundary blocks shell, python/indirect descendants and symlink escape while allowing exact files/new directory files/support roots", { skip: !hasLinuxSandbox }, () => {
	const root = fixture();
	const outside = tempDir("fleet-t6c-outside-");
	writeFileSync(join(outside, "secret"), "outside-before");
	symlinkSync(join(outside, "secret"), join(root, "allowed-dir", "escape"));
	const script = [
		"printf exact > allowed.txt",
		"printf created > allowed-dir/new.txt",
		"printf runtime > runtime/state",
		"printf artifact > artifacts/report",
		"printf temp > temp/work",
		"(printf blocked > blocked.txt) 2>/dev/null && exit 41 || true",
		"(sh -c 'printf child > blocked-dir/child') 2>/dev/null && exit 42 || true",
		"(node -e \"require('fs').writeFileSync('blocked-dir/node','x')\") 2>/dev/null && exit 43 || true",
		"(printf escaped > allowed-dir/escape) 2>/dev/null && exit 44 || true",
	].join("; ");
	const launch = shellLaunch(root, script);
	assert.equal(launch.writableDirectories?.includes(root), false, "the whole dispatch cwd must stay read-only");
	assert.equal(launch.writableDirectories?.includes(process.env.HOME ?? ""), false, "HOME must never be silently writable");
	const result = runLaunch(launch);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(root, "allowed.txt"), "utf8"), "exact");
	assert.equal(readFileSync(join(root, "allowed-dir", "new.txt"), "utf8"), "created");
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-before");
	assert.equal(existsSync(join(root, "blocked-dir", "child")), false);
	assert.equal(existsSync(join(root, "blocked-dir", "node")), false);
	assert.equal(readFileSync(join(outside, "secret"), "utf8"), "outside-before");
	assert.equal(readFileSync(join(root, "runtime", "state"), "utf8"), "runtime");
	assert.equal(readFileSync(join(root, "artifacts", "report"), "utf8"), "artifact");
});

test("T2 sandboxed spawn receives the post-merge env with TYPESAFE_API_KEY removed", { skip: !hasLinuxSandbox }, async () => {
	const root = fixture();
	const previous = process.env.TYPESAFE_API_KEY;
	process.env.TYPESAFE_API_KEY = "sandbox-sentinel";
	process.env.AF_OTHER_CREDENTIAL = "keep-other";
	const report = join(root, "allowed-dir", "env-report.json");
	try {
		writeFileSync(join(root, "pi"), [
			"#!/usr/bin/env node",
			"const fs=require('node:fs');",
			"const report={typesafeAbsent:process.env.TYPESAFE_API_KEY==null,otherPresent:process.env.AF_OTHER_CREDENTIAL!=null};",
			"fs.writeFileSync(process.env.ENV_REPORT, JSON.stringify(report));",
			"process.stdout.write(JSON.stringify({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'isolated'}})+'\\n');",
		].join("\n"), { mode: 0o755 });
		const filtered = nativeChildEnv(process.env, { TYPESAFE_API_KEY: "reinjected", AF_OTHER_CREDENTIAL: "keep-other" });
		assert.equal(Object.prototype.hasOwnProperty.call(filtered, "TYPESAFE_API_KEY"), false);
		const result = await spawnPiAgent({
			model: "local/m", tools: "read", thinking: "off", sessionFile: join(root, "runtime", "session"), prompt: "probe",
			cwd: root, detached: true, activeProfileSnapshot: undefined,
			env: { PATH: `${root}:${process.env.PATH}`, TMPDIR: join(root, "temp"), ENV_REPORT: report, TYPESAFE_API_KEY: "reinjected", AF_OTHER_CREDENTIAL: "keep-other" },
			writeIsolation: { enabled: true, cwd: root, allowlist: ["allowed-dir/"], runtimePaths: [join(root, "runtime")], artifactPaths: [join(root, "artifacts")], tempPaths: [join(root, "temp")] },
		});
		assert.equal(result.exitCode === 0, true);
		assert.equal(JSON.parse(readFileSync(report, "utf8")).typesafeAbsent, true);
		assert.equal(JSON.parse(readFileSync(report, "utf8")).otherPresent, true);
		assert.equal(process.env.TYPESAFE_API_KEY === "sandbox-sentinel", true);
	} finally {
		if (previous === undefined) delete process.env.TYPESAFE_API_KEY;
		else process.env.TYPESAFE_API_KEY = previous;
		delete process.env.AF_OTHER_CREDENTIAL;
	}
});

test("the outer Linux sandbox provides private shared memory without a host bind or source writes", { skip: !hasLinuxSandbox }, () => {
	const root = fixture();
	const marker = `/dev/shm/${root.split("/").at(-1)}`;
	const target = join(root, "temp", "cargo-target");
	const launch = shellLaunch(root, `set -e
		test "$(stat -f -c %T /dev/shm)" = tmpfs
		for dir in / /dev /dev/shm "$TMPDIR"; do test "$(stat -c %u "$dir")" = "$(id -u)"; done
		test "$(stat -c %a /)" = 755
		test "$(stat -c %a /dev/shm)" = 700
		test "$(stat -c %a "$TMPDIR")" = 700
		touch "$TMPDIR/private"
		touch "$BUILD_TEMP/package-build"
		# Fleet discovery creates a real socket at <temp>/ad-XXXXXX/sockets/<64 hex bytes>.
		node -e 'const fs=require("node:fs"),net=require("node:net");const p=fs.mkdtempSync(process.env.BUILD_TEMP+"/ad-")+"/sockets";fs.mkdirSync(p);const s=net.createServer();s.listen(p+"/"+"a".repeat(64),()=>s.close());'
		if touch /.agent-fleet-unexpected-write 2>/dev/null; then exit 43; fi
		if touch /dev/.agent-fleet-unexpected-write 2>/dev/null; then exit 44; fi
		touch "$AF_SHM_MARKER"
		mkdir "$CARGO_TARGET_DIR"
		touch "$CARGO_TARGET_DIR/built"
		if (printf sandbox > blocked.txt) 2>/dev/null; then exit 42; fi`,
		{ allowlist: [], privateSharedMemory: true, env: { AF_SHM_MARKER: marker, CARGO_TARGET_DIR: target, TMPDIR: OPERATOR_REVIEW_TEMP, BUILD_TEMP: OPERATOR_REVIEW_BUILD_TEMP } });
	const args = launch.args!;
	assert.equal(launch.writableDirectories?.includes("/dev/shm"), false, "no writable host bind");
	assert.ok(args.slice(0, args.indexOf("--")).some((arg, index) => arg === "--tmpfs" && args[index + 1] === "/dev/shm"), "the outer launcher mounts tmpfs");
	const result = runLaunch(launch);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(existsSync(marker), false, "sandbox writes never reached host shared memory");
	assert.equal(existsSync(join(target, "built")), true);
	assert.equal(existsSync(join(root, "temp", "package-build")), true);
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-before");
});

test("T6c actual spawnPiAgent transport wraps the fake Pi process and reports applied isolation", { skip: !hasLinuxSandbox }, async () => {
	const root = fixture();
	const fakePi = `#!/usr/bin/env node\nconst fs=require('node:fs'); const cp=require('node:child_process');\nfs.writeFileSync('allowed-dir/from-pi','ok');\ntry { fs.writeFileSync('blocked-dir/from-pi','bad'); } catch {}\ncp.spawnSync('/bin/sh',['-c','printf bad > blocked-dir/from-shell'],{stdio:'ignore'});\nprocess.stdout.write(JSON.stringify({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'isolated'}})+'\\n');`;
	writeFileSync(join(root, "pi"), fakePi, { mode: 0o755 });
	const result = await spawnPiAgent({
		model: "local/m", tools: "read,bash", thinking: "off", sessionFile: join(root, "runtime", "session"), prompt: "probe",
		cwd: root, detached: true, env: { PATH: `${root}:${process.env.PATH}`, TMPDIR: join(root, "temp") },
		writeIsolation: { enabled: true, cwd: root, allowlist: ["allowed-dir/"], runtimePaths: [join(root, "runtime")], artifactPaths: [join(root, "artifacts")], tempPaths: [join(root, "temp")] },
	});
	assert.equal(result.exitCode, 0, result.stderr);
	assert.equal(result.output, "isolated"); assert.equal(result.writeIsolation?.applied, true);
	assert.equal(readFileSync(join(root, "allowed-dir", "from-pi"), "utf8"), "ok");
	assert.equal(existsSync(join(root, "blocked-dir", "from-pi")), false);
	assert.equal(existsSync(join(root, "blocked-dir", "from-shell")), false);
});

test("Pi lock directories accept new lock entries while their existing code, prompts and settings stay read-only", { skip: !hasLinuxSandbox }, () => {
	// Real Pi 1.5 takes <file>.lock directories beside trust/auth/settings at startup; without
	// this grant every sandboxed child failed with EROFS before doing any work.
	const root = realpathSync(tempDir("fleet-pi-locks-"));
	const agent = join(root, "agent"), project = join(root, "project");
	for (const dir of ["runtime", "artifacts", "temp", "agent/extensions", "project/.pi/harnesses", "project/src"]) mkdirSync(join(root, dir), { recursive: true });
	for (const [file, body] of [["agent/AGENTS.md", "global\n"], ["agent/settings.json", "{}\n"], ["agent/auth.json", "{}\n"], ["project/.pi/settings.json", "{}\n"], ["project/.pi/harnesses/code.ts", "// code\n"]]) writeFileSync(join(root, file), body);
	const env = { PI_CODING_AGENT_DIR: agent } as NodeJS.ProcessEnv;
	const run = (script: string) => {
		const launch = confineNativeChild({
			enabled: true, cwd: project, allowlist: ["src"], runtimePaths: [join(root, "runtime")], artifactPaths: [join(root, "artifacts")], tempPaths: [join(root, "temp")],
			...piStateGrants(project, env), command: "/bin/sh", args: ["-c", script],
		});
		assert.equal(launch.applied, true, launch.reason);
		assert.deepEqual(launch.lockDirectories, [agent, join(project, ".pi")]);
		return spawnSync(launch.command!, launch.args!, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, encoding: "utf8", timeout: 10_000 }).status;
	};
	assert.equal(run(`mkdir ${agent}/trust.json.lock && rmdir ${agent}/trust.json.lock`), 0, "agent-dir lock entries are creatable");
	assert.equal(run(`mkdir ${project}/.pi/settings.json.lock && rmdir ${project}/.pi/settings.json.lock`), 0, "project .pi lock entries are creatable");
	assert.equal(run(`echo '{}' > ${agent}/auth.json`), 0, "auth.json stays writable for token refresh");
	assert.equal(run(`touch ${project}/src/x`), 0, "the scope stays writable");
	for (const script of [`touch ${agent}/extensions/x`, `echo x >> ${agent}/AGENTS.md`, `echo x >> ${agent}/settings.json`, `rm -r ${agent}/extensions`,
		`touch ${project}/.pi/harnesses/x`, `echo x >> ${project}/.pi/settings.json`, `touch ${project}/README.md`]) assert.notEqual(run(script), 0, script);
	assert.equal(readFileSync(join(agent, "AGENTS.md"), "utf8"), "global\n");
	assert.equal(existsSync(join(agent, "extensions")), true);
});

test("T6c concurrent user edits outside the allowlist are preserved", { skip: !hasLinuxSandbox }, async () => {
	const root = fixture();
	const launch = shellLaunch(root, "sleep 0.15; (printf sandbox > blocked.txt) 2>/dev/null || true; sleep 0.15");
	assert.equal(launch.applied, true, launch.reason);
	const child = spawn(launch.command!, launch.args!, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, stdio: "ignore" });
	await new Promise(resolve => setTimeout(resolve, 75));
	writeFileSync(join(root, "blocked.txt"), "user-concurrent");
	const code = await new Promise<number | null>(resolve => child.once("close", resolve));
	assert.equal(code, 0);
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-concurrent");
});

test("T6c cancellation kills the sandbox process group and its writing descendant", { skip: !hasLinuxSandbox }, async () => {
	const root = fixture();
	const launch = shellLaunch(root, "sh -c 'while :; do date +%s%N > allowed-dir/pulse; sleep 0.03; done' & wait");
	assert.equal(launch.applied, true, launch.reason);
	const child = spawn(launch.command!, launch.args!, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, detached: true, stdio: "ignore" });
	for (let i = 0; i < 40 && !existsSync(join(root, "allowed-dir", "pulse")); i++) await new Promise(resolve => setTimeout(resolve, 25));
	assert.equal(existsSync(join(root, "allowed-dir", "pulse")), true);
	killPiTree(child, "SIGTERM");
	await new Promise(resolve => child.once("close", resolve));
	const stoppedAt = readFileSync(join(root, "allowed-dir", "pulse"), "utf8");
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(readFileSync(join(root, "allowed-dir", "pulse"), "utf8"), stoppedAt);
});

test("T6c a broken backend fails closed and never retries the command unsandboxed", { skip: process.platform !== "linux" }, () => {
	const root = fixture();
	const launch = shellLaunch(root, "printf unsafe > blocked.txt", { backendPath: "/bin/false" });
	const result = runLaunch(launch);
	assert.notEqual(result.status, 0);
	assert.equal(readFileSync(join(root, "blocked.txt"), "utf8"), "user-before");
});

test("reviewer project settings locks and new evidence entries leave the host checkout unchanged", {skip: !hasLinuxSandbox}, () => {
 const root = realpathSync(tempDir("fleet-review-settings-"));
 const project = join(root, "checkout"), projectPi = join(project, ".pi");
 mkdirSync(projectPi, {recursive:true}); mkdirSync(join(root, "scratch"));
 writeFileSync(join(projectPi, "settings.json"), "{}");
 symlinkSync("settings.json", join(projectPi, "settings-alias"));
 const launch = confineNativeChild({
  enabled:true, cwd:project, tempPaths:[join(root, "scratch")], lockDirectories:[projectPi], privateProjectLocks:true,
  command:"/bin/sh", args:["-ec", 'test "$(cat .pi/settings-alias)" = "{}"; mkdir .pi/settings.json.lock; rmdir .pi/settings.json.lock; touch .pi/review-evidence.md'],
 });
 assert.equal(launch.applied, true, launch.reason);
 const result = runLaunch(launch);
 assert.equal(result.status, 0, result.stderr);
 assert.equal(existsSync(join(projectPi, "review-evidence.md")), false);
});

test("Git discovers the reviewed checkout from below its private .pi mount", {skip: !hasLinuxSandbox}, () => {
	const project = realpathSync(tempDir("fleet-review-git-"));
	const projectPi = join(project, ".pi");
	mkdirSync(join(projectPi, "harnesses"), { recursive: true });
	mkdirSync(join(project, "scratch"));
	const init = spawnSync("git", ["init", "--quiet", project], { encoding: "utf8" });
	assert.equal(init.status, 0, init.stderr);
	const launch = confineNativeChild({
		enabled: true, cwd: project, tempPaths: [join(project, "scratch")],
		lockDirectories: [projectPi], privateProjectLocks: true,
		command: "git", args: ["-C", ".pi/harnesses", "rev-parse", "--show-toplevel"],
	});
	assert.equal(launch.applied, true, launch.reason);
	const result = runLaunch(launch);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), project);
});
