import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createReservedTaskIdentityReset } from "./recovery-authorization.ts";
import { createNoProgressGuard, RECOVER_ENTRY } from "./no-progress.ts";



test("reserved task identity reset gives the no-progress guard the approved UUID", () => {
 let progressId = "old-progress";
 const progress = { adopt: (id: string) => { progressId = id; }, reset: () => { progressId = "random-progress"; } };
 const coordinator = createReservedTaskIdentityReset(progress);
 const approved = randomUUID();
 coordinator.run(approved, () => { progress.reset(); });
 assert.equal(progressId, approved);
});

test("wrapped no-progress reset forwards persistence choice without changing default or reserved adoption", () => {
 const saved: Array<{ type: string; data: any }> = [];
 const progress = createNoProgressGuard((type, data) => saved.push({ type, data }));
 const coordinator = createReservedTaskIdentityReset(progress);
 const taskRows = () => saved.filter(row => row.type === RECOVER_ENTRY && row.data?.kind === "guard" && row.data.event?.type === "task");
 progress.reset(false);
 assert.equal(taskRows().length, 0, "startup reset(false) must not persist a new task row");
 progress.reset();
 assert.equal(taskRows().length, 1, "ordinary reset still persists its new identity");
 assert.equal(taskRows()[0].data.event.taskId, progress.taskId());
 const approved = randomUUID();
 coordinator.run(approved, () => { progress.reset(false); });
 assert.equal(progress.taskId(), approved);
 assert.equal(taskRows().length, 2, "reserved transition still persists its approved identity");
 assert.equal(taskRows()[1].data.event.taskId, approved);
});

test("reserved task identity reset clears its candidate after cancellation or exception", () => {
 let progressId = "old-progress";
 const progress = { adopt: (id: string) => { progressId = id; }, reset: () => { progressId = "unrelated-progress"; } };
 const coordinator = createReservedTaskIdentityReset(progress);
 const approved = randomUUID();
 assert.throws(() => coordinator.run(approved, () => { throw new Error("reset failed"); }), /reset failed/);
 progress.reset();
 assert.equal(progressId, "unrelated-progress");
});
