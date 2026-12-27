/** Operator-approved automatic policy. Explicit user compaction is independent. */
export const COMPACTION_MIN_PERCENT = 50;
export const COMPACTION_EARLY_PERCENT = 60;
export const COMPACTION_TARGET_PERCENT = 70;
export const COMPACTION_MAX_PERCENT = 80;
/** One hysteresis band of new history since the first post-compaction measurement. */
export const COMPACTION_REARM_GROWTH_PERCENT = COMPACTION_TARGET_PERCENT - COMPACTION_EARLY_PERCENT;

/** @param {unknown} value @returns {value is number} */
const count = value => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** A window whose post-compaction baseline stays above the early threshold (system
 * prompt, tool schemas, summary and kept recent turns) can never fall below it, so
 * automatic compaction also re-arms once that much new history could be summarized.
 * @param {number|null|undefined} baselineTokens first measurement after a compaction
 * @param {number|null|undefined} tokens
 * @param {number|null|undefined} contextWindow
 */
export function compactionRearmed(baselineTokens, tokens, contextWindow) {
 if (!count(tokens) || !count(baselineTokens) || !count(contextWindow) || contextWindow === 0) return false;
 return tokens - baselineTokens >= contextWindow * COMPACTION_REARM_GROWTH_PERCENT / 100;
}

/** Compaction left usage between its target and the ceiling: another compaction
 * cannot reach the target before one band of growth, so holding work at the ceiling
 * would only stall it. A baseline at or above the ceiling still stops work, because
 * the window cannot hold the history that compaction keeps.
 * @param {number|null|undefined} baselineTokens
 * @param {number|null|undefined} contextWindow
 */
export function compactionShortOfTarget(baselineTokens, contextWindow) {
 if (!count(baselineTokens) || !count(contextWindow) || contextWindow === 0) return false;
 const percent = baselineTokens / contextWindow * 100;
 return percent >= COMPACTION_TARGET_PERCENT && percent < COMPACTION_MAX_PERCENT;
}

/**
 * Pi Durable compaction settings that follow this policy for a conversation the Durable host runs
 * (the Hub operator). Above `contextWindow - reserveTokens` Durable makes the next model request
 * wait for a compaction and then continues the same run, so no new input is needed. The reserve is
 * set so that this happens at the target percentage, unless Pi's own settings already reserve more.
 * Background compaction stays off: each host lives for one request, and a summary still being
 * written when the request ends would outlive it. Pi's `enabled: false` turns automatic compaction
 * off; manual compaction always works.
 * @param {{ enabled?: boolean, reserveTokens?: number, keepRecentTokens?: number } | undefined} settings Pi's compaction settings for the model
 * @param {number | null | undefined} contextWindow
 * @returns {{ enabled: boolean, reserveTokens: number, keepRecentTokens: number, backgroundTokens: number }}
 */
export function durableCompactionSettings(settings, contextWindow) {
 const enabled = settings?.enabled !== false;
 const reserve = count(settings?.reserveTokens) ? Math.floor(settings.reserveTokens) : 16384;
 const keep = count(settings?.keepRecentTokens) ? Math.floor(settings.keepRecentTokens) : 20000;
 if (!count(contextWindow) || contextWindow <= 0) return { enabled, reserveTokens: reserve, keepRecentTokens: keep, backgroundTokens: 0 };
 const window = Math.floor(contextWindow);
 const reserveTokens = Math.max(reserve, Math.ceil(window * (100 - COMPACTION_TARGET_PERCENT) / 100));
 // What a summary keeps verbatim must fit well below the early threshold, or one compaction could
 // not bring usage back under it.
 const keepRecentTokens = Math.max(1, Math.min(keep, Math.floor(window * COMPACTION_EARLY_PERCENT / 200)));
 return { enabled, reserveTokens, keepRecentTokens, backgroundTokens: 0 };
}
