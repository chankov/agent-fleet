import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { composeFleetFooterHint, renderHubFooterLeft } from "../footer.ts";
import { HARNESS_VERSION } from "../version.ts";

import { buildSessionStartNotice, createSessionFooter } from "./session-start.ts";

const noticeData = {
	workMode: "operator",
	roles: "reviewer, editor",
	missingRoles: "",
	practiceCount: 11,
	dispatchLabel: "all native (no substitutions in .pi/agents/dispatch-policy.yaml)",
	userLanguage: "English",
	askUserLabel: "available (via pi-ask-user)",
	comsLabel: "off (--solo: fixed specialists + research only)",
	fleetLabel: "off (not inside a herdr pane, or no herdr server)",
};

test("session-start notice remains an exact data-oriented template", () => {
	const notice = buildSessionStartNotice(noticeData);
	assert.equal(createHash("sha256").update(notice).digest("hex"), "af3c9b9e952bffade715f7b9c903feae006ca9979e2e2182838d2fef9fe0574a");
	assert.match(notice, /^Work Mode: operator \(direct tools and delegation\)/);
	assert.match(notice, /^Roles: researcher via spawn_research; reviewer, editor via dispatch_agent · 11 practices$/m);
	assert.doesNotMatch(notice, /roster|team|af-agents-(team|add|drop|save)/i, "teams are gone (D7)");
	assert.match(buildSessionStartNotice({ ...noticeData, roles: "editor", missingRoles: "reviewer" }), /^Roles: researcher via spawn_research; editor via dispatch_agent \(not installed: reviewer\) · 11 practices$/m);
	assert.doesNotMatch(notice, /af-work-mode|Alt\+M|orchestrator/i);
	assert.match(notice, /\/af-poll \[--panel NAME\].*same question/);
	assert.match(notice, /\/af-debate \[--panel NAME\].*model panel$/);
});

test("footer uses the injected dispatcher thinking formatter without changing its suffix", () => {
	const footer = createSessionFooter({
		ctx: { getContextUsage: () => ({ percent: 42 }) } as never,
        getContextPercent: () => 77,
		version: "v1",
		getModel: () => "model",
		getThinkingLevel: () => "high",
		thinkingSuffix: value => value === "high" ? " (high)" : "",
		getHint: () => "Alt+A fleet",
		renderLeft: (_theme, version, model, thinking) => `${version} | ${model}${thinking}`,
		truncateToWidth: value => value,
		visibleWidth: value => value.length,
	});
	const theme = { fg: (_color: string, text: string) => text } as never;
	assert.equal(footer({}, theme, undefined).render(80)[0]?.startsWith("v1 | model (high)"), true);
    assert.match(footer({}, theme, undefined).render(80)[0], /77%/);
});

function productionFooter(ctx: { model?: { provider: string; id: string }; getContextUsage(): { percent: number } }) {
	// Exercise the actual wiring expression without loading the entire live Hub.
	const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
	const getter = source.slice(source.indexOf("installFooter: (_ctx)")).match(/getModel:\s*(\(\) => [^\n]+),/);
	assert.ok(getter, "production footer model getter must be present");
	const getModel = runInNewContext(`(${getter[1]})`, { _ctx: ctx }) as () => string;
	let thinking: string | undefined = "medium";
	const factory = createSessionFooter({
		ctx: ctx as never, version: HARNESS_VERSION ?? "unknown", getModel,
		getThinkingLevel: () => thinking, thinkingSuffix: value => value === "medium" ? " (med)" : "",
		getHint: () => composeFleetFooterHint("Operator"), renderLeft: renderHubFooterLeft, truncateToWidth, visibleWidth,
	});
	const theme = { fg: (_color: string, text: string) => text } as never;
	return { footer: factory({}, theme, { getExtensionStatuses: () => new Map([["voice-stt", "REC microphone"]]) }), off: () => { thinking = "off"; } };
}

test("production footer reads the current provider and full model ID on each render", () => {
	const ctx = { model: { provider: "openai-codex", id: "gpt-6.2-sol" }, getContextUsage: () => ({ percent: 42 }) };
	const { footer, off } = productionFooter(ctx);
	assert.match(footer.render(200)[0], /agent fleet.* · openai-codex\/gpt-6\.2-sol \(med\)/);
	ctx.model = { provider: "openrouter", id: "anthropic/claude-sonnet-4.5" };
	assert.match(footer.render(200)[0], / · openrouter\/anthropic\/claude-sonnet-4\.5 \(med\)/);
	off();
	assert.match(footer.render(200)[0], /openrouter\/anthropic\/claude-sonnet-4\.5 {2,}Alt\+A fleet/);
	assert.ok(!footer.render(200)[0].includes("(med)"));
	assert.match(footer.render(200)[0], /Alt\+A fleet/);
	assert.doesNotMatch(footer.render(200)[0], /Alt\+I/);
	assert.ok(!footer.render(200)[0].includes("Alt+M"));
	assert.match(footer.render(200)[0], /\[####------\] 42%/);
	assert.equal(footer.render(200)[1], " REC microphone");
});

test("production footer retains no-model fallback and existing narrow-width truncation", () => {
	const ctx: { model?: { provider: string; id: string }; getContextUsage(): { percent: number } } = { getContextUsage: () => ({ percent: 42 }) };
	const { footer } = productionFooter(ctx);
	assert.match(footer.render(200)[0], / · no-model \(med\)/);
	ctx.model = { provider: "openrouter", id: "organization/very-long-model-identifier" };
	for (const width of [1, 12, 40, 80, 200]) {
		const lines = footer.render(width);
		assert.equal(lines.length, 2);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `line exceeds ${width} columns`);
	}
});

test("narrow footers drop the version first, keep the model, and never drop the context gauge", () => {
	const ctx = { model: { provider: "openai-codex", id: "gpt-6.3-astra" }, getContextUsage: () => ({ percent: 42 }) };
	const { footer } = productionFooter(ctx);
	const gauge = "[####------] 42%", model = "openai-codex/gpt-6.3-astra (med)";
	const wide = footer.render(200)[0];
	assert.match(wide, /agent fleet/); assert.ok(wide.includes(model) && wide.includes("Alt+A fleet") && wide.includes(gauge));
	const at80 = footer.render(80)[0];
	assert.doesNotMatch(at80, /agent fleet/, "the version is the first field to go");
	assert.ok(at80.includes(model) && at80.includes("Alt+A fleet") && at80.includes(gauge), at80);
	for (let width = 4; width <= 200; width++) {
		const line = footer.render(width)[0];
		assert.ok(visibleWidth(line) <= width, `line exceeds ${width} columns`);
		assert.ok(line.includes("42%"), `context percentage missing at ${width} columns`);
		if (width >= 18) assert.ok(line.includes(gauge), `context gauge clipped at ${width} columns: ${line}`);
		if (/agent fleet/.test(line)) assert.ok(line.includes(model) && line.includes("Alt+A fleet"), `version kept while a later field was dropped at ${width}`);
		if (line.includes("Alt+A fleet")) assert.ok(line.includes(model), `fleet hint kept while the model was shortened at ${width}`);
	}
	assert.match(footer.render(30)[0], /openai.*\[####------\] 42%/, "the model is shortened, the gauge stays whole");
});

test("footer renders context usage above 100 percent without crashing", () => {
	const { footer } = productionFooter({ getContextUsage: () => ({ percent: 140 }) });
	assert.match(footer.render(200)[0], /\[##########\] 140%/);
});
