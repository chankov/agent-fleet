import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

const codingAgent = import.meta.resolve("@earendil-works/pi-coding-agent");
registerHooks({ resolve(specifier, context, nextResolve) {
	if (specifier === "@mariozechner/pi-coding-agent") return { url: codingAgent, shortCircuit: true };
	return nextResolve(specifier, context);
} });
const { registerInputShortcuts } = await import("./shortcuts.ts");

const plain = (text: string) => text;
const tui: any = { requestRender() {}, terminal: { columns: 80, rows: 24 } };
const theme: any = { borderColor: plain, selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain } };
const keybindings: any = { matches() { return false; } };

test("registered Alt+A and Alt+, dispatch exactly once through the editor host callback; Alt+I and Alt+M are unbound", () => {
	const shortcuts = new Map<string, any>();
	const pi: any = { registerShortcut(key: string, value: any) { shortcuts.set(key, value); } };
	const opened = { mode: 0, dashboard: 0, context: 0, config: 0 }; const ctx: any = { hasUI: true, ui: { select() {}, notify() {} } };
	registerInputShortcuts(pi, { setWidgetContext() { opened.context++; }, openFleetDashboard: async () => { opened.dashboard++; }, openFleetConfig: async () => { opened.config++; } });
	// The Fleet strip no longer wraps the editor: shortcuts reach Pi's own CustomEditor.
	const editor: any = new CustomEditor(tui, theme, keybindings);
	Object.defineProperty(editor, "onExtensionShortcut", { configurable: true, writable: true, value(data: string) {
		for (const [key, registration] of shortcuts) if (matchesKey(data, key as any)) { registration.handler(ctx); return true; }
		return false;
	} });
	assert.deepEqual([...shortcuts.keys()], ["alt+a", "alt+,"]);
	for (const input of ["\x1bm", "\x1ba", "\x1bi", "\x1bm", "\x1ba", "\x1bi", "\x1b,"]) editor.handleInput(input);
	assert.deepEqual(opened, { mode: 0, dashboard: 2, context: 3, config: 1 });
	// If macOS Terminal sends Option+M as its layout character (µ) instead of ESC+m,
	// it is text input, not an Alt shortcut; do not steal legitimate Unicode input.
	editor.handleInput("µ");
	assert.deepEqual(opened, { mode: 0, dashboard: 2, context: 3, config: 1 });
});
