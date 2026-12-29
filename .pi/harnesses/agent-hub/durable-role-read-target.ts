import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, statfsSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

// Node has no openat, so each platform supplies a kernel path that names an open
// directory by object, not by spelling: procfs descriptors on Linux, volfs
// (/.vol/<device>/<inode>) on macOS. The SDK never sees these paths. File contents
// can change; this binds the file object only.
export type ReadTarget = Readonly<{ path: string; close(): Promise<void> }>;
const pins = new WeakMap<ReadTarget, { directories: readonly string[]; file: string }>();
const procFd = '/proc/self/fd';
// Linux UAPI O_PATH is not exposed by Node. Use only checked architectures.
const oPath = 0o10000000;
const procSuperMagic = 0x9fa0;
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// XNU's O_EVTONLY, the closest macOS has to O_PATH: it does not keep a volume busy, but
// needs read permission. The pin is only ever used for stat, never for content.
const oEvtOnly = 0x8000;
const pinFlags = process.platform === 'darwin' ? oEvtOnly | constants.O_NOFOLLOW | constants.O_NONBLOCK : oPath | constants.O_NOFOLLOW;
export const ROLE_READ_TARGET_UNAVAILABLE = 'descriptor_relative_read_unavailable';

function hasRoleReadPlatform(): boolean {
	if (!['x64', 'arm64'].includes(process.arch) || typeof constants.O_DIRECTORY !== 'number' || typeof constants.O_NOFOLLOW !== 'number') return false;
	// volfs has no filesystem type of its own; the probe and every walk check what it opened.
	return process.platform === 'darwin' || (process.platform === 'linux' && statfsSync(procFd).type === procSuperMagic);
}

/** A path prefix that resolves inside the open directory, wherever that directory is now. */
function inside(fd: number, stat: { dev: bigint; ino: bigint }): string {
	return process.platform === 'darwin' ? `/.vol/${stat.dev}/${stat.ino}` : `${procFd}/${fd}`;
}

/**
 * macOS filesystems usually ignore case and Unicode form, and /.vol and firmlinks add
 * further names. Path policy compares spellings, so accept only the canonical one.
 */
function canonicalSpelling(path: string): boolean {
	// realpath keeps the data volume's own mount path, a second name for every user file.
	return process.platform !== 'darwin' || (!path.toLowerCase().startsWith('/system/volumes/') && realpathSync.native(path) === path);
}

/** Probe real operations on a known directory; never read directory or file contents. */
export function supportsRoleReadTarget(): boolean {
	try {
		if (!hasRoleReadPlatform()) return false;
		const root = openSync('/', directoryFlags);
		try {
			const rootStat = fstatSync(root, { bigint: true });
			const reopened = openSync(`${inside(root, rootStat)}/.`, directoryFlags);
			try {
				const pin = openSync(`${inside(reopened, fstatSync(reopened, { bigint: true }))}/.`, pinFlags);
				try {
					const stat = fstatSync(pin, { bigint: true });
					return stat.isDirectory() && identity(stat) === identity(rootStat);
				} finally { closeSync(pin); }
			} finally { closeSync(reopened); }
		} finally { closeSync(root); }
	} catch { return false; }
}

export function fileVersion(stat: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string {
	return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function identity(stat: { dev: bigint; ino: bigint }): string {
	if (stat.ino === 0n) throw Error('Cannot identify the authorized SDK target');
	return `${stat.dev}:${stat.ino}`;
}

async function closeAll(handles: FileHandle[]): Promise<void> {
	await Promise.allSettled(handles.reverse().map(handle => handle.close()));
}

async function walk<T>(path: string, leaf: (at: string, ids: readonly string[], directories: FileHandle[]) => Promise<T>): Promise<T> {
	const parts = isAbsolute(path) && path.startsWith('/') ? path.slice(1).split('/') : [];
	if (!parts.length || parts.some(part => !part || part === '.' || part === '..') || !hasRoleReadPlatform()) {
		throw Error('Descriptor-relative SDK read target unavailable');
	}
	const name = parts.pop()!;
	const directories: FileHandle[] = [];
	const ids: string[] = [];
	try {
		// An open directory keeps its inode, so the prefix cannot come to name another one.
		let prefix = '';
		for (const part of ['', ...parts]) {
			const dir = await open(`${prefix}/${part}`, directoryFlags);
			directories.push(dir);
			const stat = await dir.stat({ bigint: true });
			ids.push(identity(stat));
			prefix = inside(dir.fd, stat);
		}
		return await leaf(`${prefix}/${name}`, ids, directories);
	} finally {
		await closeAll(directories);
	}
}

/** Before Damage Control: pin identity, never open the file for content. */
export function identifyRoleReadTarget(path: string): Promise<ReadTarget> {
	return walk(path, async (at, directories, handles) => {
		if (!canonicalSpelling(path)) throw Error('Authorized SDK target must use its canonical path');
		const leaf = await open(at, pinFlags);
		handles.push(leaf);
		const stat = await leaf.stat({ bigint: true });
		if (!stat.isFile()) throw Error('Authorized SDK target must be a regular file');
		const file = identity(stat);
		const held = handles.splice(0);
		const target: ReadTarget = Object.freeze({ path, async close() {
			if (pins.delete(target)) await closeAll(held);
		} });
		pins.set(target, { directories, file });
		return target;
	});
}

/** Exact, single-link project file. Never grant a directory or Fleet/Git state. */
export function validDurableEditorFile(cwd: string, name: string): boolean {
	if (!name || name !== name.trim() || isAbsolute(name) || /[\\*?{}\[\]\x00-\x1f]/.test(name) ||
		name.split('/').some(part => !part || ['.', '..', '.pi', '.git'].includes(part))) return false;
	try {
		const path = resolve(cwd, name);
		if (realpathSync.native(path) !== path) return false;
		const stat = lstatSync(path);
		return stat.isFile() && stat.nlink === 1;
	} catch { return false; }
}

/** After Damage Control: match the recorded directory chain and opened leaf. */
export function openRoleReadTarget(target: ReadTarget, mode: 'read' | 'write' = 'read'): Promise<FileHandle> {
	return walk(target.path, async (at, directories) => {
		const pinned = pins.get(target);
		if (!pinned || pinned.directories.length !== directories.length || directories.some((dir, i) => dir !== pinned.directories[i])) {
			throw Error('Authorized SDK target directory changed');
		}
		const preOpen = lstatSync(at, { bigint: true });
		if (!preOpen.isFile() || identity(preOpen) !== pinned.file) throw Error('Authorized SDK target changed');
		const handle = await open(at, (mode === 'write' ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await handle.stat({ bigint: true });
			if ((mode === 'write' && stat.nlink !== 1n) || !stat.isFile() || pins.get(target) !== pinned || identity(stat) !== pinned.file) throw Error('Authorized SDK target changed');
			return handle;
		} catch (error) {
			await handle.close();
			throw error;
		}
	});
}
