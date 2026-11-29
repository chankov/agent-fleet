import test from "node:test";
import {exercise} from "./durable-entry.fixture.ts";
for (const terminal of [false, true]) test(terminal ? "PTY: default short history renders identically after reconnect" : "normal Hub entry preserves the original input and generated follow-up across UI crashes", { timeout: 60_000 }, t => exercise(t, terminal));
