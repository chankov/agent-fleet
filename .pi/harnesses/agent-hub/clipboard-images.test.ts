import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachClipboardImages, clipboardImagePaths } from './clipboard-images.ts';
import { RESULT_LABEL, resultRule } from './durable-entry.ts';
import { visibleWidth } from '@earendil-works/pi-tui';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

test('a pasted clipboard path becomes an image and a session artifact subagents can read', t => {
	const root = mkdtempSync(join(tmpdir(), 'af-clip-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const temp = join(root, 'tmp'), artifacts = join(root, 'artifacts');
	mkdirSync(temp);
	const path = join(temp, 'pi-clipboard-0f1e2d3c-4b5a-4968-8776-655443322110.png');
	writeFileSync(path, PNG, { mode: 0o600 });
	const result = attachClipboardImages(`fix the colors ${path} please`, artifacts, temp);
	assert.equal(result.images.length, 1);
	assert.equal(result.images[0].mimeType, 'image/png');
	assert.deepEqual(Buffer.from(result.images[0].data, 'base64'), PNG);
	const shared = join(artifacts, 'clipboard', 'pi-clipboard-0f1e2d3c-4b5a-4968-8776-655443322110.png');
	assert.deepEqual(result.attached, [shared]);
	assert.deepEqual(readFileSync(shared), PNG);
	assert.equal(result.text, `fix the colors [clipboard image 1, attached; file for subagents: ${shared}] please`);
	// Pasting the same image again reuses the copy.
	assert.equal(attachClipboardImages(path, artifacts, temp).images.length, 1);
});

test('only Pi clipboard image files are attached; anything else stays as typed', t => {
	const root = mkdtempSync(join(tmpdir(), 'af-clip-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const other = join(root, 'pi-clipboard-0f1e2d3c-4b5a-4968-8776-655443322110.png');
	writeFileSync(other, PNG);
	assert.deepEqual(clipboardImagePaths(`see ${other}`, join(root, 'tmp')), [], 'outside the temporary directory');
	const missing = join(root, 'pi-clipboard-11111111-2222-3333-4444-555555555555.png');
	const kept = attachClipboardImages(`see ${missing}`, undefined, root);
	assert.equal(kept.images.length, 0);
	assert.equal(kept.text, `see ${missing}`);
	assert.equal(existsSync(join(root, 'clipboard')), false);
});

test('the result rule spans the width and ends with the agent name', () => {
	const line = resultRule(40, RESULT_LABEL);
	assert.equal(line.length, 40);
	assert.ok(line.startsWith('─'));
	assert.ok(line.endsWith(`${RESULT_LABEL} ──`));
	assert.ok(visibleWidth(resultRule(5, RESULT_LABEL)) <= 5, 'a narrow terminal never overflows');
});
