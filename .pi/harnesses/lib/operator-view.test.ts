import assert from "node:assert/strict";
import test from "node:test";
import { ACTIVITY_FRAMES, ACTIVITY_FRAME_MS, activityFrame, operatorAnimates, renderOperatorLine } from "./operator-view.ts";

const theme: any = { fg: (color: string, text: string) => `<${color}>${text}</>` };
const plain: any = { fg: (_: string, text: string) => text };
const metrics = { visibleWidth: (text: string) => [...text].length, truncateToWidth: (text: string, width: number) => [...text].slice(0, width).join("") };

test("the mark makes one turn in four frames and only turns while something runs", () => {
	assert.deepEqual([0, 1, 2, 3, 4].map(step => ACTIVITY_FRAMES[activityFrame(step * ACTIVITY_FRAME_MS)]), ["⬘", "⬗", "⬙", "⬖", "⬘"]);
	assert.equal(operatorAnimates({ state: "working" }, false), true);
	assert.equal(operatorAnimates({ state: "waiting" }, true), false, "the human is awaited: nothing pretends to progress");
	assert.equal(operatorAnimates(null, true), true);
	assert.equal(operatorAnimates(null, false), false);
});

test("the operator line names the turn, its call and a long silence; idle takes no row", () => {
	assert.equal(renderOperatorLine(null, false, 0, 120, plain, metrics), null);
	assert.equal(renderOperatorLine({ state: "working" }, false, 0, 0, plain, metrics), null);
	assert.equal(renderOperatorLine({ state: "working", phase: "thinking", turn: 4, startedAt: 2_000, updatedAt: 39_000, label: "dispatch_agent editor: fix the footer", detail: "1234 model tokens" }, false, 40_000, 120, plain, metrics),
		"⬘ operator  thinking · turn 4 · 38s  dispatch_agent editor: fix the footer  1234 model tokens");
	assert.equal(renderOperatorLine({ state: "working", phase: "thinking", startedAt: 0, updatedAt: 0, label: "read a.ts" }, false, 95_000, 79, plain, metrics),
		"⬘ operator  thinking · 1m35s  quiet 1m35s", "a narrow terminal keeps the silence and drops the label");
	assert.equal(renderOperatorLine({ state: "waiting" }, true, 250, 120, plain, metrics), "◆ operator  needs you");
	assert.equal(renderOperatorLine(null, true, 250, 120, plain, metrics), "⬗ operator  free · agents work in the background · you can keep talking · /hub-stop stops them");
	assert.equal([...renderOperatorLine({ state: "working", phase: "x".repeat(200) }, false, 0, 20, plain, metrics)!].length, 20, "bounded to the width");
});

test("colour carries who works: accent for the operator, dim for agents only, warning for the human", () => {
	assert.match(renderOperatorLine({ state: "working" }, true, 0, 80, theme, metrics)!, /^<accent>⬘<\/> operator/);
	assert.match(renderOperatorLine(null, true, 0, 80, theme, metrics)!, /^<dim>⬘<\/> <dim>operator/);
	assert.match(renderOperatorLine({ state: "waiting", label: "a guard decision" }, false, 0, 80, theme, metrics)!, /^<warning>◆<\/> operator  <warning>needs you: a guard decision<\/>$/);
	assert.doesNotMatch(renderOperatorLine({ state: "working", label: "\u001b[31mred\u0007" }, false, 0, 120, plain, metrics)!, /\u001b|\u0007/, "terminal sequences never reach the screen");
});
