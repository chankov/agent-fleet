import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from './durable-sqlite.ts';
import type { SessionStats } from '@earendil-works/pi-coding-agent';
import type { UsageState } from '@earendil-works/pi-durable';

export function durableSessionStats(
	base: SessionStats,
	directory: string,
	sessionId: string,
	usage?: UsageState
): SessionStats {
	const sessionFile = join(directory, 'conversation.sqlite');
	const stats = {
		...base,
		sessionFile,
		sessionId,
		userMessages: 0,
		assistantMessages: 0,
		toolResults: 0,
		toolCalls: 0,
		totalMessages: 0,
		tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		cost: 0,
	};
	if (!existsSync(sessionFile)) return stats;
	const db = new DatabaseSync(sessionFile, { readOnly: true });
	try {
		for (const row of db
			.prepare(
				`SELECT json_extract(m.value,'$.role') AS role,count(*) AS n
			FROM entries e,json_each(e.record,'$.model') m GROUP BY role`
			)
			.all()) {
			const n = Number(row.n);
			if (row.role === 'user') stats.userMessages = n;
			if (row.role === 'assistant') stats.assistantMessages = n;
			if (row.role === 'toolResult') stats.toolResults = n;
		}
		stats.toolCalls = Number(
			db
				.prepare(
					`SELECT count(*) AS n FROM entries e,json_each(e.record,'$.model') m,
			json_each(CASE WHEN json_type(m.value,'$.content')='array' THEN json_extract(m.value,'$.content') ELSE '[]' END) part
			WHERE json_extract(m.value,'$.role')='assistant' AND json_extract(part.value,'$.type')='toolCall'`
				)
				.get()?.n
		);
	} finally {
		db.close();
	}
	stats.totalMessages = stats.userMessages + stats.assistantMessages + stats.toolResults;
	for (const value of [...Object.values(usage?.models ?? {}), ...Object.values(usage?.tools ?? {})]) {
		for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const)
			stats.tokens[key] += value[key];
		stats.tokens.total += value.totalTokens;
		stats.cost += value.cost.total;
	}
	return stats;
}
