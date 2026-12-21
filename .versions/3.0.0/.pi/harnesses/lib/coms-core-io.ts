import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import type { ComsRegistryEntry } from "./coms-registry-entry.ts";

export const COMS_DIR = process.env.PI_COMS_DIR || path.join(os.homedir(), ".pi", "coms");
export const MAX_HOPS = Number(process.env.PI_COMS_MAX_HOPS) || 5;
export const TIMEOUT_MS = Number(process.env.PI_COMS_TIMEOUT_MS) || 1_800_000;
export const PING_INTERVAL_MS = Number(process.env.PI_COMS_PING_INTERVAL_MS) || 10_000;
export const KEEPALIVE_INTERVAL_MS = 30_000;
export const LINE_CAP_BYTES = 64 * 1024;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const FALLBACK_PALETTE = [
	"#72F1B8", "#36F9F6", "#FF7EDB", "#FEDE5D",
	"#C792EA", "#FF8B39", "#4D9DE0", "#FFAA8B",
];

export type RegistryEntry = ComsRegistryEntry;
export type ComsTurnState = "idle" | "working";
export type PeerStatus = "idle" | "queued" | "working" | "booting";
export type EnvelopeType = "prompt" | "response" | "ping" | "instruction_receipt_request";

export function derivePeerStatus(
	turnState: ComsTurnState,
	waitingDepth: number,
	hasCurrentInbound: boolean,
): PeerStatus {
	if (turnState === "working") return "working";
	return hasCurrentInbound || waitingDepth > 0 ? "queued" : "idle";
}

export function nextInboundForDispatch<T extends { fulfilled: boolean }>(
	entries: Iterable<T>,
	turnState: ComsTurnState,
	hasCurrentInbound: boolean,
): T | null {
	if (turnState !== "idle" || hasCurrentInbound) return null;
	for (const entry of entries) {
		if (!entry.fulfilled) return entry;
	}
	return null;
}

export interface Envelope {
 version?: 1;
 owner?: InstructionTag['owner'];
 wireId?: string;
	type: EnvelopeType;
	msg_id: string;
	sender_session: string;
	sender_endpoint: string;
	hops: number;
	timestamp: string;
}

export type InstructionTag = { version: 1; owner: { project: string; peer: string; sessionId: string; startedAt: string } };
export interface PromptEnvelope extends Envelope {
	delivery_version?: 1;
 delivery_binding?: string;
	review_protocol?: "v1";
 instruction?: InstructionTag;
	type: "prompt";
	prompt: string;
	sender_name: string;
	sender_cwd: string;
	conversation_id?: string | null;
	response_schema?: object | null;
	reply_timeout_ms?: number | null;
}

export interface ResponseEnvelope extends Envelope {
	type: "response";
 instruction?: { version: 1; owner: InstructionTag['owner']; receipt: import('./coms-instruction-receipts.ts').TerminalReceipt | null };
	response: any;
	error?: string | null;
}

export interface PingEnvelope extends Envelope {
	type: "ping";
}

export interface AgentCard {
	name: string;
	purpose: string;
	model: string;
	color: string;
	context_used_pct: number | null;
 context_measurement?: "measured" | "unknown";
	queue_depth: number;
	pane_id?: string | null;
	status?: PeerStatus;
}

export interface Pong {
	type: "pong";
	msg_id: string;
	agent_card: AgentCard;
}

export interface PendingReply {
	deliveryOwner?: string;
	delivery_version?: 1;
 delivery_binding?: string;
	review_protocol?: "v1";
	resolve: (value: any) => void;
	reject: (err: Error) => void;
	timer: NodeJS.Timeout | null;
	promise: Promise<{ response?: any; error?: string | null }>;
	result?: { response?: any; error?: string | null };
	target_name: string;
	target_session: string;
	target_endpoint: string;
	created_at: string;
}

export interface InboundContext {
	delivery?: PromptEnvelope;
	finalReviewRequested?: boolean;
	review_protocol?: "v1";
	msg_id: string;
	hops: number;
	sender_endpoint: string;
	sender_session: string;
	sender_name: string;
	sender_cwd: string;
	prompt: string;
	response_schema?: object | null;
	fulfilled: boolean;
 instruction?: InstructionTag;
}

export interface ComsIdentity {
	delivery_version?: 1;
 delivery_binding?: string;
 baseProject?:string;
 targetId?:string;
	session_id: string;
	name: string;
	purpose: string;
	color: string;
	project: string;
	explicit: boolean;
	cwd: string;
	model: string;
	endpoint: string;
	registryFile: string;
	started_at: string;
	/** `true` only when registration verified the read-only tool evidence. */
	read_only?: boolean;
}

interface CliFlags {
	name?: string;
	purpose?: string;
	project?: string;
	color?: string;
	explicit?: boolean;
	/** `--coms-read-only`: a REQUEST to declare read-only, never the proof. */
	readOnly?: boolean;
}

// ── Read-only declaration (PLAN-11-01, maintainer decision D3) ──
//
// The Hub admits a researcher/reviewer coms peer only when the peer declares
// `read_only: true` in its registry entry. The flag below is only a request:
// the claim is published when the session's own tool state proves it, so a
// mistyped launch cannot advertise a writable peer as read-only.

/** pi extension flag a launcher passes to request the read-only declaration. */
export const COMS_READ_ONLY_FLAG = "coms-read-only";

/**
 * The only tools a read-only pi peer may have registered or active: pi's
 * inspection built-ins, nothing else. Everything outside — bash, edit, write,
 * MCP, codemode/tool_search, extension tools, AND the coms tools — disqualifies.
 * coms_send is excluded on purpose (operator decision): a read-only peer must
 * not ask a writable peer to act for it, matching native read-only children,
 * which have no coms tools either. Answering an inbound request needs no tool:
 * the coms runtime itself sends the reply (settleTurn → respond → sendEnvelope)
 * when the turn settles.
 */
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

export type ReadOnlyEvidence =
	| { ok: true; allowlist: string[]; active: string[]; registered: string[] }
	| { ok: false; reason: string };

/**
 * The `--tools`/`-t` allowlist pi was launched with (last occurrence wins, as
 * in pi's own parser; scanning stops at `--`). `null` when none was given.
 */
export function launchToolAllowlist(argv: readonly string[]): string[] | null {
	let found: string[] | null = null;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--") break;
		if ((arg === "--tools" || arg === "-t") && i + 1 < argv.length) {
			found = argv[++i].split(",").map(entry => entry.trim()).filter(entry => entry.length > 0);
		}
	}
	return found;
}

type ToolIntrospection = { getActiveTools?: () => string[]; getAllTools?: () => Array<{ name: string }> };

/**
 * Decide from evidence the session can check itself whether it may declare
 * `read_only: true`. All three must hold:
 *   1. pi was launched with a plain `--tools` allowlist inside
 *      READ_ONLY_TOOL_NAMES. pi drops every tool outside that list from its
 *      registry (late extension tools included), so `setActiveTools()` can
 *      never bring bash/edit/write back for the rest of the session — this is
 *      what makes the tool set "fixed at launch". `+name`/`-name` entries
 *      modify pi's defaults and `*` patterns are open-ended, so both refuse.
 *   2. Every REGISTERED tool (`getAllTools()`) is in the read-only set —
 *      registered-but-inactive tools could be activated later, and codemode/
 *      deferred tools stay callable without being active.
 *   3. Every ACTIVE tool (`getActiveTools()`) is in the read-only set.
 */
export function assessReadOnlyToolSet(pi: ToolIntrospection, argv: readonly string[] = process.argv): ReadOnlyEvidence {
	if (typeof pi.getActiveTools !== "function" || typeof pi.getAllTools !== "function") {
		return { ok: false, reason: "this pi build does not expose getActiveTools()/getAllTools(), so the tool set cannot be verified" };
	}
	const allowlist = launchToolAllowlist(argv);
	if (allowlist === null) return { ok: false, reason: "pi was not launched with a --tools allowlist, so its tool set is not fixed at launch" };
	const open = allowlist.filter(entry => entry.includes("*") || entry.startsWith("+") || entry.startsWith("-"));
	if (open.length > 0) return { ok: false, reason: `the --tools allowlist is not a plain name list (${open.join(", ")})` };
	const allowlistExtra = allowlist.filter(name => !READ_ONLY_TOOL_NAMES.has(name));
	if (allowlistExtra.length > 0) return { ok: false, reason: `the --tools allowlist permits non-read-only tools: ${allowlistExtra.join(", ")}` };
	let active: string[];
	let registered: string[];
	try {
		active = [...pi.getActiveTools()];
		registered = pi.getAllTools().map(tool => tool.name);
	} catch (error) {
		return { ok: false, reason: `tool introspection failed: ${error instanceof Error ? error.message : String(error)}` };
	}
	const registeredExtra = [...new Set(registered.filter(name => !READ_ONLY_TOOL_NAMES.has(name)))].sort();
	if (registeredExtra.length > 0) return { ok: false, reason: `tools outside the read-only set are registered: ${registeredExtra.join(", ")}` };
	const activeExtra = [...new Set(active.filter(name => !READ_ONLY_TOOL_NAMES.has(name)))].sort();
	if (activeExtra.length > 0) return { ok: false, reason: `tools outside the read-only set are active: ${activeExtra.join(", ")}` };
	return { ok: true, allowlist, active, registered };
}

export function ulid(): string {
	const rand = crypto.randomBytes(10);
	let timeStr = "";
	let time = Date.now();
	for (let i = 9; i >= 0; i--) {
		timeStr = CROCKFORD[time % 32] + timeStr;
		time = Math.floor(time / 32);
	}
	let randStr = "";
	let bits = 0;
	let value = 0;
	for (const byte of rand) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			randStr += CROCKFORD[(value >> bits) & 31];
		}
	}
	return (timeStr + randStr).slice(0, 26);
}

export function nowIso(): string {
	return new Date().toISOString();
}

export function hexFg(hex: string, text: string): string {
	const r = parseInt(hex.slice(1, 3), 16);
	const g = parseInt(hex.slice(3, 5), 16);
	const b = parseInt(hex.slice(5, 7), 16);
	return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
}

export function abbreviateModel(model: string): string {
	let abbreviated = model || "";
	if (abbreviated.startsWith("claude-")) abbreviated = abbreviated.slice("claude-".length);
	return abbreviated.length > 14 ? abbreviated.slice(0, 14) : abbreviated;
}

export function isValidHex(hex: string): boolean {
	return /^#[0-9a-fA-F]{6}$/.test(hex);
}

export function fallbackColor(sessionId: string): string {
	const hash = crypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 8);
	return FALLBACK_PALETTE[Number(BigInt(`0x${hash}`)) % FALLBACK_PALETTE.length];
}

export function parseComsFrontmatter(raw: string): { name?: string; description?: string; color?: string; body: string } {
	const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
	if (!match) return { body: raw };
	const frontmatter: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const index = line.indexOf(":");
		if (index <= 0) continue;
		const key = line.slice(0, index).trim();
		let value = line.slice(index + 1).trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1);
		}
		frontmatter[key] = value;
	}
	return { name: frontmatter.name, description: frontmatter.description, color: frontmatter.color, body: match[2] };
}

export function readCliFlags(pi: ExtensionAPI): CliFlags {
	const name = pi.getFlag("name") as string | undefined;
	const purpose = pi.getFlag("purpose") as string | undefined;
	const project = pi.getFlag("project") as string | undefined;
	const color = pi.getFlag("color") as string | undefined;
	const explicit = pi.getFlag("explicit") as boolean | undefined;
	// Undefined in any extension that did not register the flag (agent-hub):
	// pi.getFlag answers only for the calling extension's own flags.
	const readOnly = pi.getFlag(COMS_READ_ONLY_FLAG) as boolean | undefined;
	return {
		name: name && name.length > 0 ? name : undefined,
		purpose: purpose && purpose.length > 0 ? purpose : undefined,
		project: project && project.length > 0 ? project : undefined,
		color: color && color.length > 0 ? color : undefined,
		explicit: explicit === true,
		readOnly: readOnly === true,
	};
}

function findSystemPromptPath(argv: string[]): string | null {
	const scan = (flag: string): string | null => {
		for (let i = 0; i < argv.length; i++) {
			if (argv[i] !== flag || i + 1 >= argv.length) continue;
			const candidate = argv[i + 1];
			if (!candidate.endsWith(".md")) continue;
			try {
				if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
			} catch { /* try the next candidate */ }
		}
		return null;
	};
	return scan("--system-prompt") ?? scan("--append-system-prompt");
}

export function readFrontmatterFromArgv(argv: string[]): { name?: string; description?: string; color?: string } {
	const promptPath = findSystemPromptPath(argv);
	if (!promptPath) return {};
	try {
		const { name, description, color } = parseComsFrontmatter(fs.readFileSync(promptPath, "utf8"));
		return { name, description, color };
	} catch {
		return {};
	}
}

export function projectAgentsDir(project: string): string {
	return path.join(COMS_DIR, "projects", project, "agents");
}

function registryFilePath(project: string, name: string): string {
	return path.join(projectAgentsDir(project), `${name}.json`);
}

export function writeRegistryAtomic(entry: RegistryEntry, project: string): string {
	const dir = projectAgentsDir(project);
	fs.mkdirSync(dir, { recursive: true });
	const finalPath = registryFilePath(project, entry.name);
	const temporaryPath = `${finalPath}.tmp`;
	fs.writeFileSync(temporaryPath, JSON.stringify(entry, null, 2));
	fs.renameSync(temporaryPath, finalPath);
	return finalPath;
}

export function readAllRegistryEntries(project: string): RegistryEntry[] {
	const dir = projectAgentsDir(project);
	if (!fs.existsSync(dir)) return [];
	let files: string[];
	try { files = fs.readdirSync(dir); } catch { return []; }
	const entries: RegistryEntry[] = [];
	for (const file of files) {
		if (!file.endsWith(".json")) continue;
		try {
			const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as RegistryEntry;
			if (parsed && typeof parsed.session_id === "string") entries.push(parsed);
		} catch { /* skip malformed entries */ }
	}
	return entries;
}

export function readAllRegistryEntriesAcrossProjects(): RegistryEntry[] {
	return listProjects().flatMap(readAllRegistryEntries);
}

export function removeRegistryEntry(project: string, name: string): void {
	try { fs.unlinkSync(registryFilePath(project, name)); } catch { /* best effort */ }
}

export function pruneDeadEntries(project: string): RegistryEntry[] {
	const live: RegistryEntry[] = [];
	for (const entry of readAllRegistryEntries(project)) {
		try {
			process.kill(entry.pid, 0);
			live.push(entry);
		} catch (error: any) {
			if (error?.code === "ESRCH") removeRegistryEntry(project, entry.name);
			else live.push(entry);
		}
	}
	return live;
}

export function pruneDeadEntriesAllProjects(): RegistryEntry[] {
	return listProjects().flatMap(pruneDeadEntries);
}

export function resolveUniqueName(project: string, desiredName: string): string {
	const liveNames = new Set(pruneDeadEntries(project).map(entry => entry.name));
	if (!liveNames.has(desiredName)) return desiredName;
	let suffix = 2;
	while (liveNames.has(`${desiredName}${suffix}`)) suffix++;
	return `${desiredName}${suffix}`;
}

export function listProjects(): string[] {
	const root = path.join(COMS_DIR, "projects");
	try {
		return fs.readdirSync(root).filter(name => {
			try { return fs.statSync(path.join(root, name)).isDirectory(); } catch { return false; }
		});
	} catch {
		return [];
	}
}

export function makeEndpoint(sessionId: string): string {
	return process.platform === "win32"
		? `\\\\.\\pipe\\pi-coms-${sessionId}`
		: path.join(COMS_DIR, "sockets", `${sessionId}.sock`);
}

export function probeStaleSocket(endpoint: string): Promise<"in_use" | "stale"> {
	return new Promise(resolve => {
		const socket = net.createConnection({ path: endpoint });
		let settled = false;
		const finish = (verdict: "in_use" | "stale") => {
			if (settled) return;
			settled = true;
			try { socket.destroy(); } catch { /* ignore */ }
			resolve(verdict);
		};
		const timer = setTimeout(() => finish("stale"), 250);
		socket.once("connect", () => { clearTimeout(timer); finish("in_use"); });
		socket.once("error", () => { clearTimeout(timer); finish("stale"); });
	});
}

export async function bindEndpoint(endpoint: string, handler: (socket: net.Socket) => void): Promise<net.Server> {
	if (process.platform !== "win32" && fs.existsSync(endpoint)) {
		if (await probeStaleSocket(endpoint) === "in_use") throw new Error(`coms: endpoint already in use (${endpoint})`);
		try { fs.unlinkSync(endpoint); } catch { /* best effort */ }
	}
	return new Promise<net.Server>((resolve, reject) => {
		const server = net.createServer(handler);
		server.once("error", reject);
		server.listen(endpoint, () => {
			server.removeListener("error", reject);
			resolve(server);
		});
	});
}

export function readOneLine(socket: net.Socket): Promise<string> {
	return new Promise((resolve, reject) => {
		let buffer = "";
		let settled = false;
		const onData = (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			if (buffer.length > LINE_CAP_BYTES) {
				if (settled) return;
				settled = true;
				socket.removeListener("data", onData);
				reject(new Error("line too large"));
				return;
			}
			const newline = buffer.indexOf("\n");
			if (newline < 0 || settled) return;
			settled = true;
			socket.removeListener("data", onData);
			resolve(buffer.slice(0, newline));
		};
		socket.on("data", onData);
		socket.once("error", error => { if (!settled) { settled = true; reject(error); } });
		socket.once("close", () => { if (!settled) { settled = true; reject(new Error("connection closed before line received")); } });
	});
}

export class PeerRefusal extends Error {}

export function sendEnvelope(endpoint: string, envelope: Envelope | Pong | { type: string; msg_id?: string; [key: string]: any }, onLostAck?: (error: Error) => void): Promise<any> {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection({ path: endpoint });
		let settled = false;
		let submitted = false;
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			try { socket.destroy(); } catch { /* ignore */ }
			if (submitted && onLostAck) {
				onLostAck(error);
				resolve(undefined);
			} else reject(error);
		};
		if (onLostAck) socket.setTimeout(5000, () => fail(new Error("coms acknowledgment timed out")));
		socket.once("error", fail);
		socket.once("connect", async () => {
			try {
				socket.write(`${JSON.stringify(envelope)}\n`);
				submitted = true;
				const parsed = JSON.parse(await readOneLine(socket));
				try { socket.end(); } catch { /* ignore */ }
				if (settled) return;
				settled = true;
				if (parsed?.type === "nack" && parsed.msg_id === envelope.msg_id) reject(new PeerRefusal(parsed.error || "nack"));
				else if (parsed?.type === "nack") reject(new Error("uncorrelated refusal"));
				else resolve(parsed);
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)));
			}
		});
	});
}
