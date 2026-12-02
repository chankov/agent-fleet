import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachClipboardImages, clipboardImagePaths } from './clipboard-images.ts';
import { agentOf, labelRule, resultLabel, sendLabel } from './durable-entry.ts';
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

test('a result rule starts with the agent name; a sent message ends with it', () => {
	const result = labelRule(40, resultLabel(), 'left');
	assert.equal(result.length, 40);
	assert.ok(result.startsWith('── Operator Result ─'));
	assert.ok(result.endsWith('─'));
	const sent = labelRule(40, sendLabel(), 'right');
	assert.equal(sent.length, 40);
	assert.ok(sent.startsWith('─'));
	assert.ok(sent.endsWith(' To Operator ──'));
	for (const align of ['left', 'right'] as const) assert.ok(visibleWidth(labelRule(5, resultLabel(), align)) <= 5, 'a narrow terminal never overflows');
});

test('the label names the agent in the message, or the operator', () => {
	assert.equal(agentOf(undefined), 'Operator');
	assert.equal(agentOf({ requestId: 'r' }), 'Operator');
	assert.equal(agentOf({ agent: '  ' }), 'Operator');
	assert.equal(resultLabel(agentOf({ agent: 'Reviewer' })), 'Reviewer Result');
	assert.equal(sendLabel(agentOf({ agent: 'Re\u001b[31mviewer\n' })), 'To Re[31mviewer');
});
