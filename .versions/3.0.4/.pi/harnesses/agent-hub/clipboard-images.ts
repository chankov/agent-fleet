// Pi pastes a clipboard image as a temporary file path (`<tmpdir>/pi-clipboard-<uuid>.<ext>`)
// in the editor. That path is outside the project, so neither the operator nor a subagent
// may read it. Turn each such path into an image attachment for the operator's turn and a
// copy inside the session artifacts, which subagents can be given by path.
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export type ClipboardImage = { type: 'image'; data: string; mimeType: string };
export const CLIPBOARD_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Clipboard image paths in `text`, under Pi's temporary directory. */
export function clipboardImagePaths(text: string, temp = tmpdir()): string[] {
	const roots = [...new Set([temp.replace(/\/+$/, ''), '/tmp'])].map(escape).join('|');
	const pattern = new RegExp(`(?:${roots})/pi-clipboard-[0-9a-f-]{36}\\.(?:png|jpe?g|gif|webp)`, 'gi');
	return [...new Set(text.match(pattern) ?? [])];
}

/**
 * Attach the clipboard images named in `text`. Each readable image is copied to
 * `<artifactsRoot>/clipboard/` and its path in the text is replaced by that copy, so the
 * operator can pass it to a subagent. A path that is not a private regular image file
 * stays as typed.
 */
export function attachClipboardImages(text: string, artifactsRoot: string | undefined, temp = tmpdir()): { text: string; images: ClipboardImage[]; attached: string[] } {
	const images: ClipboardImage[] = [], attached: string[] = [];
	let next = text;
	for (const path of clipboardImagePaths(text, temp)) {
		try {
			const info = lstatSync(path);
			if (!info.isFile() || info.nlink !== 1 || info.size > CLIPBOARD_IMAGE_MAX_BYTES || (process.getuid && info.uid !== process.getuid())) continue;
			const mimeType = MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
			if (!mimeType) continue;
			const bytes = readFileSync(path);
			let shared = path;
			if (artifactsRoot) {
				const directory = join(artifactsRoot, 'clipboard');
				mkdirSync(directory, { recursive: true, mode: 0o700 });
				shared = join(directory, basename(path));
				try { copyFileSync(path, shared, constants.COPYFILE_EXCL); }
				catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
			}
			images.push({ type: 'image', data: bytes.toString('base64'), mimeType });
			attached.push(shared);
			next = next.split(path).join(`[clipboard image ${images.length}, attached; file for subagents: ${shared}]`);
		} catch { /* Leave the path as typed. */ }
	}
	return { text: next, images, attached };
}
