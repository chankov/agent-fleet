import test from "node:test";
import { exercise } from "./durable-entry.fixture.ts";

test("the Durable operator compacts at 70% of its window and continues by itself; request_compaction compacts and continues the same request", { timeout: 180_000 }, t =>
	exercise(t, false, 'compaction-policy'));
