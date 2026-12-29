import { spawnSync } from "node:child_process";
import { accessSync, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { constants } from "node:fs";

export type WriteIsolationBackend = "auto" | "bubblewrap" | "seatbelt" | "missing";

export interface WriteIsolationRequest {
	enabled?: boolean;
	platform?: NodeJS.Platform;
	backend?: WriteIsolationBackend;
	backendPath?: string;
	cwd?: string;
	allowlist?: string[];
	runtimePaths?: string[];
	artifactPaths?: string[];
	tempPaths?: string[];
	/** Linux native acceptance checks need their own shared-memory filesystem. */
	privateSharedMemory?: boolean;
	/** Let Pi acquire project settings locks without adding host checkout entries. */
	privateProjectLocks?: boolean;
	/**
	 * Directories where Pi creates `<file>.lock` directories beside its state files
	 * (its agent directory and the project `.pi`). New entries may be created there;
	 * every existing entry stays read-only unless listed in `stateFiles`.
	 */
	lockDirectories?: string[];
	/** Existing Pi state files a child may rewrite (for example auth.json on token refresh). */
	stateFiles?: string[];
	/** Existing parent-owned state roots which must not overlap any child write grant. */
	protectedStateRoots?: readonly string[];
	command?: string;
	args?: string[];
	env?: Record<string, string>;
}

export interface WriteIsolationPolicy {
	mechanism: "bubblewrap" | "seatbelt";
	wholeProcessIncludingDescendants: true;
	damageControlRole: "overlay";
	directWritesOnly: true;
	permissionExpansion: false;
	rollsBackUserEdits: false;
	protectsConcurrentUserWrites: false;
}

export interface WriteIsolationResult extends WriteIsolationPolicy {
	applied: boolean;
	failClosed: boolean;
	reason?: string;
	command?: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
	seatbeltProfile?: string;
	writableFiles?: string[];
	writableDirectories?: string[];
	/** Directories where only new entries (Pi lock directories) are writable. */
	lockDirectories?: string[];
}

export const OPERATOR_REVIEW_TEMP = "/.agent-fleet-review-tmp";
// Keep space for 64-byte managed socket names under the Linux sun_path limit.
export const OPERATOR_REVIEW_BUILD_TEMP = "/.af-build";

const GLOB_META = /[*?\[\]{}!]/;

export function policyFor(input: Pick<WriteIsolationRequest, "platform" | "allowlist" | "runtimePaths" | "artifactPaths" | "tempPaths"> = {}): WriteIsolationPolicy {
	const platform = input.platform ?? process.platform;
	return {
		mechanism: platform === "darwin" ? "seatbelt" : "bubblewrap",
		wholeProcessIncludingDescendants: true,
		damageControlRole: "overlay",
		directWritesOnly: true,
		permissionExpansion: false,
		rollsBackUserEdits: false,
		protectsConcurrentUserWrites: false,
	};
}

function findExecutable(name: string): string | undefined {
	for (const directory of String(process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
		const candidate = resolve(directory, name);
		try { accessSync(candidate, constants.X_OK); return candidate; } catch {}
	}
	return undefined;
}

/** True only when bwrap can actually create a user namespace, not merely when the binary exists. */
export function linuxUserNamespaceSandboxAvailable(): boolean {
	if (process.platform !== "linux") return false;
	const backendPath = findExecutable("bwrap");
	if (!backendPath) return false;
	const probe = spawnSync(backendPath, ["--die-with-parent", "--ro-bind", "/", "/", "--", "true"], { encoding: "utf8", timeout: 5_000 });
	return probe.status === 0;
}

/** True only when this host's own write-isolation backend really starts a child. */
export function nativeSandboxAvailable(): boolean {
	if (process.platform !== "darwin") return linuxUserNamespaceSandboxAvailable();
	const backendPath = findExecutable("sandbox-exec");
	// Seatbelt refuses to nest, so an existing binary is not enough inside another sandbox.
	return !!backendPath && spawnSync(backendPath, ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore", timeout: 5_000 }).status === 0;
}

function quoteSeatbelt(value: string): string {
	return `\"${value.replace(/\\/g, "\\\\").replace(/\"/g, '\\"')}\"`;
}

function canonicalTrustedPath(path: string): string {
	return realpathSync(resolve(path));
}

function strictUserGrantPath(path: string): string {
	const absolute = resolve(path);
	const canonical = canonicalTrustedPath(absolute);
	if (canonical !== absolute || lstatSync(absolute).isSymbolicLink()) throw new Error(`symlink path is unsupported in enforced write isolation: ${path}`);
	return absolute;
}

function resolveApprovedPaths(input: WriteIsolationRequest): { files: string[]; directories: string[] } {
	// The runtime owns cwd/support paths, so canonical aliases such as Darwin's
	// /tmp -> /private/tmp and /var -> /private/var are safe to normalize. User
	// scope grants remain strict below and may not contain any symlink alias.
	const cwd = canonicalTrustedPath(input.cwd ?? process.cwd());
	const files: string[] = [];
	const directories: string[] = [];
	for (const rawValue of input.allowlist ?? []) {
		const raw = String(rawValue).trim();
		if (!raw) continue;
		if (isAbsolute(raw)) throw new Error(`write allowlist paths must be relative to the dispatch cwd: ${raw}`);
		if (GLOB_META.test(raw)) throw new Error(`glob scope is unsupported in enforced write isolation: ${raw}`);
		const candidate = resolve(cwd, raw);
		const fromRoot = relative(cwd, candidate);
		if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(fromRoot))
			throw new Error(`write allowlist path escapes the dispatch cwd: ${raw}`);
		let canonical: string;
		try { canonical = strictUserGrantPath(candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`exact writable files must already exist; create new files only inside an expressly allowed existing directory: ${raw}`);
			throw error;
		}
		if (statSync(canonical).isDirectory()) directories.push(canonical);
		else if (raw.endsWith("/") || raw.endsWith("\\")) throw new Error(`recursive writable directory is not a directory: ${raw}`);
		else files.push(canonical);
	}
	for (const raw of [...(input.runtimePaths ?? []), ...(input.artifactPaths ?? []), ...(input.tempPaths ?? [])]) {
		const candidate = isAbsolute(raw) ? raw : resolve(cwd, raw);
		const canonical = canonicalTrustedPath(candidate);
		if (statSync(canonical).isDirectory()) directories.push(canonical);
		else files.push(canonical);
	}
	return { files: [...new Set(files)], directories: [...new Set(directories)] };
}

/** Canonical lock directories and the existing entries inside them that must stay read-only. */
export function resolveLockDirectories(input: Pick<WriteIsolationRequest, "lockDirectories" | "stateFiles">): { directories: string[]; readOnlyEntries: string[]; stateFiles: string[] } {
	const stateFiles = [...new Set((input.stateFiles ?? []).filter(path => existsSync(path)).map(path => canonicalTrustedPath(path)))];
	const directories: string[] = [];
	const readOnlyEntries: string[] = [];
	for (const raw of input.lockDirectories ?? []) {
		if (!raw || !existsSync(raw) || !statSync(raw).isDirectory()) continue;
		const dir = canonicalTrustedPath(raw);
		if (directories.includes(dir)) continue;
		directories.push(dir);
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			// Symlinks are not rebound: their targets keep the outer read-only root.
			if (entry.isSymbolicLink() || stateFiles.includes(path)) continue;
			readOnlyEntries.push(path);
		}
	}
	return { directories, readOnlyEntries, stateFiles };
}

function validateProtectedStateRoots(
	roots: readonly string[], approved: ReturnType<typeof resolveApprovedPaths>, locks: ReturnType<typeof resolveLockDirectories>,
): void {
	if (!roots.length) return;
	const identities = new Map<string, string>();
	const identity = (path: string) => {
		const cached = identities.get(path);
		if (cached !== undefined) return cached;
		const { dev, ino } = statSync(path, { bigint: true });
		if (ino === 0n) throw Error('cannot identify protected state or grant path');
		const id = `${dev}:${ino}`;
		identities.set(path, id);
		return id;
	};
	const ancestry = (path: string) => {
		const ids = new Set<string>();
		for (let cursor = path;; cursor = dirname(cursor)) {
			ids.add(identity(cursor));
			if (dirname(cursor) === cursor) return ids;
		}
	};
	const grants = [...approved.files, ...approved.directories, ...locks.directories, ...locks.stateFiles];
	const protectedPaths = roots.map(path => {
		if (!isAbsolute(path)) throw Error('protected state root must be absolute');
		// Do not apply lexical normalization to a path whose traversal could
		// cross a symlink before encountering a parent component.
		if (path.split(sep).some(part => part === '.' || part === '..')) throw Error('protected state root contains a dot segment');
		const nativePath = realpathSync.native(path);
		if (!statSync(nativePath).isDirectory()) throw Error('protected state root must be a directory');
		return { id: identity(nativePath), ancestors: ancestry(nativePath) };
	});
	for (const emittedGrant of new Set(grants)) {
		const nativePath = realpathSync.native(emittedGrant);
		const id = identity(nativePath);
		const ancestors = ancestry(nativePath);
		// Compare directory identities, not case or Unicode spelling. Protect
		// the root itself and future entries (SQLite sidecars and receipts).
		if (protectedPaths.some(root => ancestors.has(root.id) || root.ancestors.has(id))) {
			throw Error('write grant overlaps protected state root');
		}
	}
}

function seatbeltRegexPath(path: string): string {
	return path.replace(/[\\^$.*+?()[\]{}|"]/g, "\\$&");
}

function seatbeltProfile(files: string[], directories: string[], lockDirectories: string[] = []): string {
	const grants = [
		// Pi's own lock directories (`<state>.json.lock`) beside its state files; nothing else there.
		...lockDirectories.map(path => `(regex #"^${seatbeltRegexPath(path)}/[^/]+\\.lock(/.*)?$")`),
		...files.map(path => `(literal ${quoteSeatbelt(path)})`),
		...directories.flatMap(path => [`(literal ${quoteSeatbelt(path)})`, `(subpath ${quoteSeatbelt(path)})`]),
		// Ordinary stdio/redirection needs these device nodes. Keep them literal:
		// a blanket /dev grant would create an unrelated write surface.
		`(literal ${quoteSeatbelt("/dev/null")})`,
		`(literal ${quoteSeatbelt("/dev/tty")})`,
	];
	const exception = grants.length === 1 ? grants[0] : `(require-any\n      ${grants.join("\n      ")})`;
	return [
		"(version 1)",
		"(allow default)",
		"(deny file-write*",
		`  (require-not ${exception}))`,
	].join("\n");
}

/** Keep host content read-only while giving the namespace its own trusted path ancestors. */
function operatorReviewRootArgs(approvedTemp?: string): string[] {
	const args = ["--perms", "0755", "--tmpfs", "/"];
	if (approvedTemp && existsSync(OPERATOR_REVIEW_BUILD_TEMP)) throw new Error("private build path already exists on the host");
	for (const entry of readdirSync("/")) {
		if (entry === "dev" || `/${entry}` === OPERATOR_REVIEW_TEMP) continue;
		const path = `/${entry}`;
		if (lstatSync(path).isSymbolicLink()) args.push("--symlink", readlinkSync(path), path);
		else args.push("--ro-bind", path, path);
	}
	return [...args, "--dev", "/dev",
		"--size", "67108864", "--perms", "0700", "--tmpfs", "/dev/shm",
		"--size", "268435456", "--perms", "0700", "--tmpfs", OPERATOR_REVIEW_TEMP,
		// A short second name for the already granted per-dispatch disk directory.
		// Package builds can use it without exhausting the private 256 MiB tmpfs.
		...(approvedTemp ? ["--bind", approvedTemp, OPERATOR_REVIEW_BUILD_TEMP] : [])];
}

export function confineNativeChild(input: WriteIsolationRequest): WriteIsolationResult {
	const base = policyFor(input);
	const command = input.command ?? "pi";
	const originalArgs = [...(input.args ?? [])];
	const cwd = resolve(input.cwd ?? process.cwd());
	if (input.enabled !== true) {
		if (input.protectedStateRoots?.length) return { ...base, applied: false, failClosed: true, reason: 'protected state roots require enforced write isolation', cwd };
		return { ...base, applied: false, failClosed: false, command, args: originalArgs, cwd, env: input.env };
	}

	const platform = input.platform ?? process.platform;
	const expected = platform === "darwin" ? "seatbelt" : platform === "linux" ? "bubblewrap" : null;
	const selected = input.backend && input.backend !== "auto" ? input.backend : expected;
	if (!expected || selected === "missing") return { ...base, applied: false, failClosed: true, reason: `native write-isolation backend unavailable for ${platform}`, cwd };
	if (selected !== expected) return { ...base, applied: false, failClosed: true, reason: `${selected} is not the native write-isolation backend for ${platform}`, cwd };

	let approved: { files: string[]; directories: string[] };
	let locks: ReturnType<typeof resolveLockDirectories>;
	try {
		approved = resolveApprovedPaths(input);
		locks = resolveLockDirectories(input);
		validateProtectedStateRoots(input.protectedStateRoots ?? [], approved, locks);
	}
	catch (error) { return { ...base, applied: false, failClosed: true, reason: error instanceof Error ? error.message : String(error), cwd }; }
	if (approved.files.length === 0 && approved.directories.length === 0)
		return { ...base, applied: false, failClosed: true, reason: "no approved writable paths; refusing sandbox launch with an empty grant set", cwd };

	const backendPath = input.backendPath ?? findExecutable(selected === "bubblewrap" ? "bwrap" : "sandbox-exec");
	if (!backendPath) return { ...base, applied: false, failClosed: true, reason: `${selected} backend unavailable; refusing unsandboxed execution`, cwd };
	if (selected === "bubblewrap") {
		let rootArgs: string[];
		let projectLocks: string | undefined;
		let lockLinks: string[] = [];
		try {
			if (input.privateProjectLocks && existsSync(join(cwd, ".pi"))) {
				projectLocks = realpathSync(join(cwd, ".pi"));
				if (locks.directories.includes(projectLocks)) {
					lockLinks = readdirSync(projectLocks, {withFileTypes:true}).filter(entry => entry.isSymbolicLink()).flatMap(entry => {
						const path = join(projectLocks!, entry.name);
						return ["--symlink", readlinkSync(path), path];
					});
				}
			}
			const temp = input.tempPaths?.length === 1 ? realpathSync(resolve(cwd, input.tempPaths[0])) : undefined;
			rootArgs = input.privateSharedMemory ? operatorReviewRootArgs(temp && approved.directories.includes(temp) ? temp : undefined) : ["--ro-bind", "/", "/",
				...["/dev/null", "/dev/tty"].filter(path => { try { accessSync(path); return true; } catch { return false; } }).flatMap(path => ["--dev-bind", path, path])];
		} catch (error) {
			return { ...base, applied: false, failClosed: true, reason: `cannot prepare native review root: ${error instanceof Error ? error.message : String(error)}`, cwd };
		}
		// Order matters: a later mount wins for its subtree. Lock directories become
		// writable for new entries, their existing entries go back to read-only, then
		// Pi state files and finally the approved grants (which may lie inside them).
		const lockBinds = [
			...locks.directories.flatMap(path => path === projectLocks
				? ["--size", "1048576", "--perms", "0700", "--tmpfs", path, ...lockLinks]
				: ["--bind", path, path]),
			...locks.readOnlyEntries.flatMap(path => ["--ro-bind", path, path]),
			...locks.stateFiles.flatMap(path => ["--bind", path, path]),
		];
		const binds = [
			...approved.directories.flatMap(path => ["--bind", path, path]),
			...approved.files.flatMap(path => ["--bind", path, path]),
		];
		// Git otherwise stops at the private .pi filesystem when started in a harness.
		const gitDiscovery = projectLocks && locks.directories.includes(projectLocks) && existsSync(join(cwd, ".git"))
			? ["--setenv", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "1", "--setenv", "GIT_CEILING_DIRECTORIES",
				[dirname(cwd), input.env?.GIT_CEILING_DIRECTORIES ?? process.env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter)]
			: [];
		return {
			...base, applied: true, failClosed: true, command: backendPath,
			// Do not use bwrap --new-session: the Hub deliberately owns one detached
			// process group so its existing cancellation cascade reaches descendants.
			args: ["--die-with-parent", ...rootArgs, ...lockBinds, ...binds, ...gitDiscovery,
				...(input.privateSharedMemory ? ["--remount-ro", "/dev", "--remount-ro", "/"] : []),
				"--chdir", cwd, "--", command, ...originalArgs],
			cwd, env: input.env, writableFiles: [...approved.files, ...locks.stateFiles], writableDirectories: approved.directories, lockDirectories: locks.directories,
		};
	}
	const profile = seatbeltProfile([...approved.files, ...locks.stateFiles], approved.directories, locks.directories);
	return {
		...base, applied: true, failClosed: true, command: backendPath,
		args: ["-p", profile, "--", command, ...originalArgs], cwd, env: input.env,
		seatbeltProfile: profile, writableFiles: [...approved.files, ...locks.stateFiles], writableDirectories: approved.directories, lockDirectories: locks.directories,
	};
}
