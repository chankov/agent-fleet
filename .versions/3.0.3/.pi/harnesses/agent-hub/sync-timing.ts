// Local, opt-in Hub diagnostics. No payloads or I/O in the measured path.
type Site = 'trace.persist' | 'ui.refresh' | 'ui.render' | 'native.admission' | 'native.registration' | 'native.policy' | 'native.target';
type Summary = { count: number; totalMs: number; maxMs: number; maxAt: number };
let armedUntil = 0;
const samples = new Map<Site, Summary>();

export function startHubSyncTiming() {
 samples.clear();
 armedUntil = performance.now() + 60_000;
}
export function stopHubSyncTiming() { armedUntil = 0; }
export function withHubSyncTiming<T>(site: Site, run: () => T): T {
 if (!armedUntil) return run();
 const start = performance.now();
 if (start >= armedUntil) { stopHubSyncTiming(); return run(); }
 try { return run(); }
 finally {
  const duration = performance.now() - start;
  const row = samples.get(site) ?? { count: 0, totalMs: 0, maxMs: -1, maxAt: 0 };
  row.count++;
  row.totalMs += duration;
  if (duration > row.maxMs) { row.maxMs = duration; row.maxAt = Math.round(performance.timeOrigin + start); }
  samples.set(site, row);
 }
}
export function reportHubSyncTiming() {
 const state = performance.now() < armedUntil ? 'active' : 'off';
 return [`Hub sync timing: ${state} (nested measurements may overlap)`, ...Array.from(samples, ([site, row]) =>
  `${site}: n=${row.count} total=${row.totalMs.toFixed(2)}ms max=${row.maxMs.toFixed(2)}ms at ${new Date(row.maxAt).toISOString()}`)].join('\n');
}
