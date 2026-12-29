#!/usr/bin/env node
// Pinned strict stdio MCP for the managed read-only Claude reviewer only.
// One server, four typed read operations, checkout bound at launch. No shell,
// no config/env/hook/pager/filter/lazy-fetch, no path or option injection.
import { spawn } from "node:child_process";
import { utimesSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const GIT_MCP_SERVER = "fleet-reviewer-git";
export const GIT_MCP_TOOLS = ["git_status", "git_log", "git_show", "git_diff"] as const;
/** Claude Code fully-qualified names. dontAsk may run only these four. */
export const GIT_MCP_ALLOWED_TOOLS = GIT_MCP_TOOLS.map(name => `mcp__${GIT_MCP_SERVER}__${name}`).join(",");
export const GIT_OUTPUT_LIMIT = 32_768;
export const GIT_TIME_LIMIT_MS = 5_000;
const FRAME_LIMIT = 1_048_576;
const METADATA_LIMIT = 1_048_576;
const INDEX_LIMIT = 64 * 1_048_576;
const SCRIPT = fileURLToPath(import.meta.url);

export function pinnedGitMcpScript(): string {
	return realpathSync(SCRIPT);
}

/** Inline `--mcp-config` JSON. No file: a shared temp path is writable by other users. */
export function pinnedGitMcpConfigJson(checkout: string): string {
	const bound = realpathSync(checkout);
	return JSON.stringify({
		mcpServers: {
			[GIT_MCP_SERVER]: {
				type: "stdio",
				command: process.execPath,
				args: ["--experimental-strip-types", pinnedGitMcpScript(), "--checkout", bound],
			},
		},
	});
}

/** True only when the text is exactly the one pinned server bound to this checkout. */
export function pinnedGitMcpConfigIsSafe(text: string, boundCheckout: string): boolean {
	try { return text === pinnedGitMcpConfigJson(boundCheckout); } catch { return false; }
}

export function parseCheckoutArg(argv: readonly string[]): string {
	if (argv.length !== 2 || argv[0] !== "--checkout" || !argv[1] || argv[1].startsWith("-")) {
		throw new Error("INVALID_LAUNCH");
	}
	const checkout = realpathSync(argv[1]);
	if (!isAbsolute(checkout)) throw new Error("INVALID_LAUNCH");
	return checkout;
}

const SAFE_REV = /^(?:HEAD|HEAD~\d{1,3}|[0-9a-fA-F]{7,64})$/;

function fail(code: string): never {
	const err = new Error(code);
	err.name = "GitMcpError";
	throw err;
}

function object(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function boundPath(checkout: string, raw: unknown): string | undefined {
	if (raw === undefined) return undefined;
	// Git pathspec magic (`:(exclude)`, `:!`, globs) is rejected, not passed through.
	if (typeof raw !== "string" || raw === "" || raw.length > 512 || raw.startsWith("-") || raw.includes("\0") || isAbsolute(raw)) fail("INVALID_PATH");
	if (/[:*?\[\]\\]/.test(raw) || raw.startsWith("!") || raw.includes(":")) fail("INVALID_PATH");
	if (raw.split(/[/\\]/).some(part => part === ".." || part === "")) fail("INVALID_PATH");
	const abs = resolve(checkout, raw);
	const rel = relative(checkout, abs);
	if (rel.startsWith("..") || rel === "" && raw !== "." || abs !== checkout && !abs.startsWith(checkout + sep)) fail("INVALID_PATH");
	return raw;
}

function revision(raw: unknown, required = false): string | undefined {
	if (raw === undefined) {
		if (required) fail("INVALID_REVISION");
		return undefined;
	}
	if (typeof raw !== "string" || !SAFE_REV.test(raw)) fail("INVALID_REVISION");
	return raw;
}

function fields(v: unknown, optional: string[]): Record<string, unknown> {
	if (!object(v) || Object.keys(v).some(k => !optional.includes(k))) fail("INVALID_ARGUMENTS");
	return v;
}

export interface GitRunResult { stdout: string; truncated: boolean; }

export function gitEnv(basePath: string | undefined): NodeJS.ProcessEnv {
	return {
		PATH: basePath ?? "/usr/bin:/bin",
		LANG: "C",
		LC_ALL: "C",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_COUNT: "0",
		GIT_TERMINAL_PROMPT: "0",
		GIT_PAGER: "cat",
		PAGER: "cat",
		GIT_NO_LAZY_FETCH: "1",
		GIT_OPTIONAL_LOCKS: "0",
		GIT_ALLOW_PROTOCOL: "none",
	};
}

const GIT_PREFIX = [
	"--no-pager", "--no-optional-locks", "--literal-pathspecs",
	"-c", "core.hooksPath=/dev/null",
	"-c", "core.pager=cat",
	"-c", "core.fsmonitor=",
	"-c", "core.sshCommand=",
	"-c", "core.editor=",
	"-c", "sequence.editor=",
	"-c", "diff.external=",
	"-c", "alias.status=",
	"-c", "alias.log=",
	"-c", "alias.show=",
	"-c", "alias.diff=",
	"-c", "log.showSignature=false",
	"-c", "commit.gpgsign=false",
	"-c", "tag.gpgsign=false",
	"-c", "filter.lfs.required=false",
	"-c", "filter.lfs.smudge=",
	"-c", "filter.lfs.clean=",
	"-c", "filter.lfs.process=",
	"-c", "protocol.file.allow=never",
	"-c", "protocol.allow=never",
	"-c", "submodule.recurse=false",
];

// These standard local LFS entries are never copied. GIT_PREFIX also
// explicitly disables all three helpers when reading pointer files.
const standardLfs = new Map([
	["filter.lfs.clean", "git-lfs clean -- %f"],
	["filter.lfs.smudge", "git-lfs smudge -- %f"],
	["filter.lfs.process", "git-lfs filter-process"],
	["filter.lfs.required", "true"],
]);

function unsafeConfigKey(key: string, value: string): boolean {
	if (standardLfs.get(key) === value) return false;
	return key.startsWith("filter.")
		|| key.startsWith("alias.")
		|| key.startsWith("gpg.")
		|| key.startsWith("credential.")
		|| key.startsWith("mergetool.")
		|| key.startsWith("protocol.")
		|| key === "diff.external"
		|| key === "core.fsmonitor"
		|| key === "core.fsmonitorhookversion"
		|| key === "core.sshcommand"
		|| key === "core.editor"
		|| key === "sequence.editor"
		|| key === "log.showsignature"
		|| key === "commit.gpgsign"
		|| key === "tag.gpgsign"
		|| /^diff\.[^.]+\.(textconv|command|cachetextconv)$/.test(key);
}

function readCapped(file: string, max = METADATA_LIMIT): string {
	const st = lstatSync(file);
	if (st.isSymbolicLink() || !st.isFile() || st.size > max) fail("GIT_METADATA_LIMIT");
	return readFileSync(file, "utf8");
}

function readConfigKeys(file: string): Map<string, string> {
	if (!existsSync(file)) return new Map();
	const keys = new Map<string, string>();
	let section = "";
	for (const rawLine of readCapped(file).split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#") || line.startsWith(";")) continue;
		const sec = /^\[([^\s\]]+)(?:\s+"([^"]*)")?\]$/.exec(line);
		if (sec) {
			if (/^include(if)?$/i.test(sec[1])) fail("GIT_CONFIG_UNSAFE");
			section = (sec[2] !== undefined ? `${sec[1]}.${sec[2]}` : sec[1]).toLowerCase();
			continue;
		}
		const kv = /^([A-Za-z0-9-]+)(?:\s*=\s*(.*))?$/.exec(line);
		if (!kv || !section) fail("GIT_CONFIG_UNSAFE");
		keys.set(`${section}.${kv[1].toLowerCase()}`, kv[2] ?? "true");
	}
	return keys;
}

function gitLayout(checkout: string): { gitDir: string; commonDir: string } {
	const dot = join(checkout, ".git");
	const st = lstatSync(dot);
	if (st.isSymbolicLink()) fail("GIT_CONFIG_UNSAFE");
	if (st.isDirectory()) return { gitDir: dot, commonDir: dot };
	if (!st.isFile()) fail("GIT_CONFIG_UNSAFE");
	const text = readCapped(dot).trim();
	const m = /^gitdir:\s*(.+)$/.exec(text);
	if (!m) fail("GIT_CONFIG_UNSAFE");
	const gitDir = realpathSync(isAbsolute(m[1]) ? m[1] : resolve(checkout, m[1]));
	const backRaw = readCapped(join(gitDir, "gitdir")).trim();
	const back = realpathSync(isAbsolute(backRaw) ? backRaw : resolve(gitDir, backRaw));
	if (back !== realpathSync(dot)) fail("GIT_CONFIG_UNSAFE");
	let commonDir = gitDir;
	const commonFile = join(gitDir, "commondir");
	if (existsSync(commonFile)) {
		const rel = readCapped(commonFile).trim();
		commonDir = realpathSync(isAbsolute(rel) ? rel : resolve(gitDir, rel));
	}
	return { gitDir, commonDir };
}

/** Check the source checkout before constructing the private config. Refuse filters, signature helpers, aliases, and a redirected worktree before spawn. */
export function assertGitCheckoutSafe(checkout: string): { gitDir: string; commonDir: string } {
	const bound = realpathSync(checkout);
	const { gitDir, commonDir } = gitLayout(bound);
	const keys = new Map<string, string>();
	for (const file of [join(commonDir, "config"), join(gitDir, "config"), join(gitDir, "config.worktree"), join(commonDir, "config.worktree")]) {
		for (const [k, v] of readConfigKeys(file)) keys.set(k, v);
	}
	for (const [key, value] of keys) if (unsafeConfigKey(key, value)) fail("GIT_CONFIG_UNSAFE");
	const worktree = keys.get("core.worktree");
	if (worktree !== undefined) {
		const resolved = realpathSync(isAbsolute(worktree) ? worktree : resolve(gitDir, worktree));
		if (resolved !== bound) fail("GIT_CONFIG_UNSAFE");
	}
	return { gitDir, commonDir };
}

function trustedWithin(root: string, target: string): string {
	const real = realpathSync(target);
	const rel = relative(root, real);
	if (rel.startsWith("..") || isAbsolute(rel)) fail("GIT_CONFIG_UNSAFE");
	return real;
}

function rejectAlternates(objects: string): void {
	const file = join(objects, "info", "alternates");
	if (!existsSync(file)) return;
	if (readCapped(file).trim()) fail("GIT_ALTERNATES");
}

/** Private owner-only Git metadata. Git never opens the live config, index, or alternates. */
export function isolateGitMetadata(checkout: string): { gitDir: string; env: NodeJS.ProcessEnv; cleanup: () => void } {
	const bound = realpathSync(checkout);
	const layout = assertGitCheckoutSafe(bound);
	const common = realpathSync(layout.commonDir);
	const objects = trustedWithin(common, join(common, "objects"));
	rejectAlternates(objects);
	if (layout.gitDir !== common) rejectAlternates(join(layout.gitDir, "objects"));
	const dir = mkdtempSync(join(tmpdir(), "fleet-git-meta-"));
	const cleanup = () => { rmSync(dir, { recursive: true, force: true }); };
	try {
		chmodSync(dir, 0o700);
		mkdirSync(join(dir, "objects", "info"), { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "objects", "info", "alternates"), `${objects}\n`, { mode: 0o600 });
		writeFileSync(join(dir, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${JSON.stringify(bound)}\n\thooksPath = /dev/null\n`, { mode: 0o600 });
		// The public revision grammar only needs HEAD, its ancestors and object IDs.
		mkdirSync(join(dir, "refs"), { mode: 0o700 });
		let ref = "HEAD";
		const seen = new Set<string>();
		while (!seen.has(ref)) {
			seen.add(ref);
			const source = join(ref === "HEAD" ? layout.gitDir : common, ref);
			if (ref !== "HEAD" && !existsSync(source)) {
				const packed = join(common, "packed-refs");
				if (existsSync(packed) && lstatSync(packed).isFile()) copyFileSync(packed, join(dir, "packed-refs"));
				break; // packed or unborn branch
			}
			if (realpathSync(source) !== source) fail("GIT_CONFIG_UNSAFE");
			const value = readCapped(source);
			mkdirSync(resolve(dir, ref, ".."), { recursive: true, mode: 0o700 });
			writeFileSync(join(dir, ref), value, { mode: 0o600 });
			const next = /^ref:\s*(refs\/[^\r\n]+)$/.exec(value.trim())?.[1];
			if (!next) break;
			if (next.includes("\\") || next.split("/").some(part => !part || part.startsWith("."))) fail("GIT_CONFIG_UNSAFE");
			ref = next;
		}
		const shallow = join(common, "shallow");
		if (existsSync(shallow) && lstatSync(shallow).isFile()) copyFileSync(shallow, join(dir, "shallow"));
		const env: NodeJS.ProcessEnv = { GIT_DIR: dir, GIT_WORK_TREE: bound };
		const index = join(layout.gitDir, "index");
		if (existsSync(index)) {
			const st = lstatSync(index);
			if (st.isSymbolicLink() || !st.isFile() || st.size > INDEX_LIMIT) fail("GIT_METADATA_LIMIT");
			const dest = join(dir, "index");
			copyFileSync(index, dest);
			chmodSync(dest, 0o600);
			// A newer copy hides same-size edits in the original index timestamp's
			// racy window. Round down so Git still checks their contents.
			const timestamp = Math.floor(st.mtimeMs / 1000);
			utimesSync(dest, timestamp, timestamp);
			env.GIT_INDEX_FILE = dest;
		}
		return { gitDir: dir, env, cleanup };
	} catch (error) {
		cleanup();
		throw error;
	}
}

export function runGit(checkout: string, args: string[], opts: { gitBin?: string; path?: string; timeoutMs?: number; outputLimit?: number } = {}): Promise<GitRunResult> {
	const limit = opts.outputLimit ?? GIT_OUTPUT_LIMIT;
	const timeoutMs = opts.timeoutMs ?? GIT_TIME_LIMIT_MS;
	const isolated = isolateGitMetadata(checkout);
	return new Promise<GitRunResult>((resolvePromise, reject) => {
		const child = spawn(opts.gitBin ?? "git", ["--git-dir", isolated.gitDir, "--work-tree", checkout, ...GIT_PREFIX, ...args], {
			cwd: checkout,
			env: { ...gitEnv(opts.path), ...isolated.env },
			stdio: ["ignore", "pipe", "pipe"],
			shell: false,
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let size = 0;
		let truncated = false;
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);

			fn();
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(() => reject(Object.assign(new Error("TIME_LIMIT"), { name: "GitMcpError" })));
		}, timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) {
				truncated = true;
				out.push(chunk.subarray(0, Math.max(0, chunk.length - (size - limit))));
				child.kill("SIGKILL");
				return;
			}
			out.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => { if (err.length < 8) err.push(chunk.subarray(0, 500)); });
		child.once("error", (error) => finish(() => reject(error)));
		child.once("close", (code) => finish(() => {
			if (code !== 0 && !truncated) {
				const detail = Buffer.concat(err).toString("utf8").slice(0, 200).replace(/\s+/g, " ").trim();
				reject(Object.assign(new Error(detail ? `GIT_FAILED:${detail}` : "GIT_FAILED"), { name: "GitMcpError" }));
				return;
			}
			const text = Buffer.concat(out).toString("utf8");
			resolvePromise({ stdout: truncated ? `${text}\n[truncated]` : text, truncated });
		}));
	}).finally(isolated.cleanup);
}

export async function gitOperation(checkout: string, name: string, args: unknown, run = runGit): Promise<string> {
	if (!GIT_MCP_TOOLS.includes(name as typeof GIT_MCP_TOOLS[number])) fail("UNKNOWN_TOOL");
	const input = fields(args ?? {}, name === "git_status" ? [] : name === "git_log" ? ["maxCount", "revision"] : name === "git_show" ? ["revision", "path"] : ["revision", "path", "staged"]);
	const pathArg = boundPath(checkout, input.path);
	const rev = revision(input.revision, name === "git_show");
	if (name === "git_status") {
		const result = await run(checkout, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all"]);
		return result.stdout;
	}
	if (name === "git_log") {
		const max = input.maxCount === undefined ? 20 : input.maxCount;
		if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 30) fail("INVALID_ARGUMENTS");
		const result = await run(checkout, ["log", "-n", String(max), "--format=%H%x09%s", "--end-of-options", ...(rev ? [rev] : [])]);
		return result.stdout;
	}
	const pathspec = pathArg ? ["--", pathArg] : [];
	if (name === "git_show") {
		const typed = await run(checkout, ["cat-file", "-t", "--end-of-options", rev!]);
		if (typed.stdout.trim() !== "commit") fail("NOT_COMMIT");
		const result = await run(checkout, ["show", "--no-ext-diff", "--no-textconv", "--format=medium", "--end-of-options", rev!, ...pathspec]);
		return result.stdout;
	}
	if (input.staged !== undefined && typeof input.staged !== "boolean") fail("INVALID_ARGUMENTS");
	const result = await run(checkout, ["diff", "--no-ext-diff", "--no-textconv", ...(input.staged ? ["--cached"] : []), "--end-of-options", ...(rev ? [rev] : []), ...pathspec]);
	return result.stdout;
}

const tool = (name: string, description: string, properties: object, required: string[]) => ({
	name,
	description,
	inputSchema: { type: "object", properties, required, additionalProperties: false },
	annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
});

function tools() {
	const rev = { type: "string", pattern: "^(HEAD|HEAD~[0-9]{1,3}|[0-9a-fA-F]{7,64})$" };
	const pathSchema = { type: "string", minLength: 1, maxLength: 512 };
	return [
		tool("git_status", "Porcelain status of the bound checkout. No arguments.", {}, []),
		tool("git_log", "Bounded commit subjects in the bound checkout.", { maxCount: { type: "integer", minimum: 1, maximum: 30 }, revision: rev }, []),
		tool("git_show", "Show one commit in the bound checkout.", { revision: rev, path: pathSchema }, ["revision"]),
		tool("git_diff", "Diff the bound checkout. staged selects the index.", { revision: rev, path: pathSchema, staged: { type: "boolean" } }, []),
	];
}

export async function handleGitMcp(checkout: string, message: unknown, run = runGit): Promise<unknown | undefined> {
	if (!object(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
		return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "INVALID_REQUEST" } };
	}
	const id = message.id;
	if (message.method === "notifications/initialized" || message.method === "notifications/cancelled") return undefined;
	const result = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
	const error = (code: number, messageText: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message: messageText } });
	if (message.method === "initialize") {
		return result({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: GIT_MCP_SERVER, version: "1" } });
	}
	if (message.method === "ping") return result({});
	if (message.method === "tools/list") return result({ tools: tools() });
	if (message.method === "tools/call") {
		const params = object(message.params) ? message.params : {};
		try {
			const text = await gitOperation(checkout, String(params.name ?? ""), params.arguments, run);
			return result({ content: [{ type: "text", text }], isError: false });
		} catch (err) {
			const messageText = err instanceof Error && err.name === "GitMcpError" ? err.message : "GIT_FAILED";
			return result({ content: [{ type: "text", text: messageText }], isError: true });
		}
	}
	return error(-32601, "METHOD_NOT_FOUND");
}

async function main(): Promise<void> {
	let checkout: string;
	try { checkout = parseCheckoutArg(process.argv.slice(2)); }
	catch {
		process.stderr.write("GIT_MCP_START_FAILED: INVALID_LAUNCH. Pass --checkout <absolute checkout>.\n");
		process.exitCode = 64;
		return;
	}
	try { assertGitCheckoutSafe(checkout); }
	catch (err) {
		const code = err instanceof Error ? err.message : "GIT_CONFIG_UNSAFE";
		process.stderr.write(`GIT_MCP_START_FAILED: ${code}. Unsupported checkout: need a plain .git directory or a linked worktree with a matching gitdir backlink, no include directives, no helper/filter/alias config, and no unexpected object alternates. This server does not make that checkout usable.\n`);
		process.exitCode = 64;
		return;
	}
	let buffered = Buffer.alloc(0);
	for await (const raw of process.stdin) {
		const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
		if (buffered.length + chunk.length > FRAME_LIMIT) {
			process.stderr.write("GIT_MCP_START_FAILED: FRAME_LIMIT\n");
			process.exitCode = 64;
			return;
		}
		buffered = Buffer.concat([buffered, chunk]);
		let nl = buffered.indexOf(0x0a);
		while (nl >= 0) {
			const line = buffered.subarray(0, nl);
			buffered = buffered.subarray(nl + 1);
			let text = "";
			try { text = new TextDecoder("utf-8", { fatal: true }).decode(line); } catch {
				process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "INVALID_UTF8" } })}\n`);
				nl = buffered.indexOf(0x0a);
				continue;
			}
			if (text.trim()) {
				let message: unknown;
				try { message = JSON.parse(text); } catch { message = null; }
				const response = await handleGitMcp(checkout, message);
				if (response !== undefined) process.stdout.write(`${JSON.stringify(response)}\n`);
			}
			nl = buffered.indexOf(0x0a);
		}
	}
}

const invoked = process.argv[1]?.endsWith("fleet-reviewer-git-mcp.ts") || process.argv[1]?.endsWith("fleet-reviewer-git-mcp.js");
if (invoked) await main();
