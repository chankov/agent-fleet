import test from "node:test";
import assert from "node:assert/strict";
import { durableCompactionSettings, COMPACTION_TARGET_PERCENT } from "./context-compaction-policy.js";

test("the Durable operator compacts at the policy target, not at Pi's own reserve", () => {
	const pi = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
	const big = durableCompactionSettings(pi, 272000);
	assert.equal(272000 - big.reserveTokens, Math.floor(272000 * COMPACTION_TARGET_PERCENT / 100));
	assert.deepEqual([big.enabled, big.keepRecentTokens, big.backgroundTokens], [true, 20000, 0]);
	// A smaller window keeps less verbatim, so one compaction falls well under the early threshold.
	const small = durableCompactionSettings(pi, 64000);
	assert.equal(64000 - small.reserveTokens, 44800);
	assert.equal(small.keepRecentTokens, 19200);
	// Below about 55k tokens Pi's own reserve is already larger than the policy's and stays.
	assert.equal(durableCompactionSettings(pi, 32000).reserveTokens, 16384);
});

test("Pi's own settings still win where they are stricter, and enabled:false stays off", () => {
	assert.equal(durableCompactionSettings({ reserveTokens: 120000 }, 272000).reserveTokens, 120000);
	assert.equal(durableCompactionSettings({ enabled: false }, 272000).enabled, false);
	assert.deepEqual(durableCompactionSettings(undefined, undefined), { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 0 });
});
