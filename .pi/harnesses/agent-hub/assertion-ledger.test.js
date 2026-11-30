import test from "node:test";
import assert from "node:assert/strict";

import { MAX_OPEN_ASSERTIONS, validateAssertionBatch } from "./assertion-ledger.js";

const sourced = (id) => ({ id, tag: "test", text: `${id} holds`, source: `PLAN.md:${id}` });

test("a sourced batch within the cap passes clean", () => {
	const batch = ["A1", "A2", "A3"].map(sourced);
	const res = validateAssertionBatch(batch);
	assert.equal(res.ok, true);
	assert.equal(res.refusal, undefined);
	assert.equal(res.warning, null);
	assert.equal(res.assertions.length, 3);
	assert.deepEqual(res.assertions[0], { id: "A1", tag: "test", text: "A1 holds", source: "PLAN.md:A1" });
});

test("exactly the cap passes without a warning", () => {
	const batch = Array.from({ length: MAX_OPEN_ASSERTIONS }, (_, i) => sourced(`A${i + 1}`));
	const res = validateAssertionBatch(batch);
	assert.equal(res.ok, true);
	assert.equal(res.warning, null);
});

test("a sourceless assertion is refused and named by id", () => {
	const res = validateAssertionBatch([
		sourced("A1"),
		{ id: "A2", tag: "test", text: "A2 holds" },
		{ id: "A3", tag: "test", text: "A3 holds", source: "   " },
	]);
	assert.equal(res.ok, false);
	assert.match(res.refusal, /A2/);
	assert.match(res.refusal, /A3/);
	assert.doesNotMatch(res.refusal, /A1/);
	assert.match(res.refusal, /source/i);
	// Refused batches never produce a ledger.
	assert.deepEqual(res.assertions, []);
});

test("an unidentified sourceless assertion is named by position", () => {
	const res = validateAssertionBatch([{ tag: "test", text: "something" }]);
	assert.equal(res.ok, false);
	assert.match(res.refusal, /#1/);
});

test("more than the cap warns with a split suggestion but still passes", () => {
	const batch = Array.from({ length: 30 }, (_, i) => sourced(`A${i + 1}`));
	const res = validateAssertionBatch(batch);
	assert.equal(res.ok, true);
	assert.equal(res.assertions.length, 30);
	assert.match(res.warning, /30/);
	assert.match(res.warning, new RegExp(String(MAX_OPEN_ASSERTIONS)));
	assert.match(res.warning, /defer/i);
});

test("the source refusal wins over the cap warning", () => {
	const batch = Array.from({ length: 30 }, (_, i) => sourced(`A${i + 1}`));
	delete batch[12].source;
	const res = validateAssertionBatch(batch);
	assert.equal(res.ok, false);
	assert.match(res.refusal, /A13/);
});

test("an empty batch clears the ledger without complaint", () => {
	const res = validateAssertionBatch([]);
	assert.equal(res.ok, true);
	assert.equal(res.warning, null);
	assert.deepEqual(res.assertions, []);
});

test("fields are trimmed and non-array input is treated as empty", () => {
	const res = validateAssertionBatch([{ id: " A1 ", tag: " test ", text: " holds ", source: " PLAN.md:1 " }]);
	assert.deepEqual(res.assertions[0], { id: "A1", tag: "test", text: "holds", source: "PLAN.md:1" });
	assert.equal(validateAssertionBatch(undefined).ok, true);
	assert.deepEqual(validateAssertionBatch(null).assertions, []);
});

test("requirement reference and critical conditions normalize without breaking legacy assertions", () => {
 const res = validateAssertionBatch([{ id: "A1", tag: "test", text: "UTC rule", source: "user request", reference: " PLAN.md:42 ", critical_conditions: [" UTC calendar day ", "", "not current instant"] }]);
 assert.deepEqual(res.assertions[0], { id: "A1", tag: "test", text: "UTC rule", source: "user request", reference: "PLAN.md:42", criticalConditions: ["UTC calendar day", "not current instant"] });
});

test('optional compiler command preserves AF-MIN-CHANGE ledger declarations', () => {
 const row = { id: 'AF-MIN-CHANGE', tag: 'test', text: 'inherited condition', source: 'user', test_command: 'node --test exact.js', compiler_command: 'tsc --noEmit', critical_conditions: ['Historical logs are not imported as current runtime checks.'] };
 const result = validateAssertionBatch([row]);
 assert.equal(result.ok, true);
 assert.equal(result.assertions[0].compilerCommand, row.compiler_command);
 assert.deepEqual(result.assertions[0].criticalConditions, row.critical_conditions);
});

test("a numbered checkpoint refuses future plan steps without dropping cross-cutting or prior criteria", () => {
 const batch = ["Контролни точки", "Task 1", "Task 2", "Tasks 3–4", "Task 5"].map((reference,i)=>({...sourced("A"+(i+1)),reference}));
 assert.equal(validateAssertionBatch(batch).ok,true);
 const refusal=validateAssertionBatch(batch,2);
 assert.equal(refusal.ok,false);
 assert.match(refusal.refusal,/A4, A5/);
 assert.deepEqual(refusal.assertions,[]);
 assert.equal(validateAssertionBatch(batch.slice(0,3),2).assertions.length,3);
});
