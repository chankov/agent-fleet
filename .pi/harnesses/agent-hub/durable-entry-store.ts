import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelThinkingLevel, UserMessage, Usage } from "@earendil-works/pi-ai";
import type { UsageState } from "@earendil-works/pi-durable";

export interface HubDurableCommand {
	requestId: string;
	worktreeIdentity: string;
	compact?: { keepRecentTokens?: number };
	inputDigest: string;
	content: UserMessage["content"];
	instructions: string;
	model: { provider: string; modelId: string };
	thinkingLevel?: ModelThinkingLevel;
	display: boolean;
	admittedAt: number;
}

export interface CompactProjection { head: number; summary: string; retained: number[] }

export type HubDurableReceipt = (
	| { submissionId: number; inputEntry?: number; answerEntry?: number; text: string; usage: Usage; conversationUsage: UsageState }
	| { submissionId: number; summary: string; conversationUsage: UsageState }
	| { submissionId?: number; inputEntry?: number; failure: string }) & { projection?: CompactProjection };

export function digest(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function worktreeIdentity(cwd: string): string {
	const path = realpathSync(cwd);
	const { dev, ino } = statSync(path, { bigint: true });
	return digest(`${path}\0${dev}\0${ino}`);
}

export function privateDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const info = lstatSync(path);
	if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
		throw Error("Durable Hub directory must be private and owned by the current user");
	}
}

export function readRecord<T>(path: string): T | undefined {
	try { return JSON.parse(readFileSync(path, "utf8")) as T; }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

/** Publish a complete file once. Never replace a previously admitted command or receipt. */
export function publishRecord(path: string, value: unknown): boolean {
	const temp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
	try {
		linkSync(temp, path);
		const directory = openSync(dirname(path), "r");
		try { fsyncSync(directory); } finally { closeSync(directory); }
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return false;
	} finally { unlinkSync(temp); }
}

export function commandPath(dir: string, key: string): string { return join(dir, `${key}.command.json`); }
export function receiptPath(dir: string, key: string): string { return join(dir, `${key}.receipt.json`); }

export type HostAdmission = { submissionId: number } | { compactionTaskId: number };
export function admissionPath(dir: string, key: string): string { return join(dir, `${key}.admission.json`); }
