import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let sqlite: typeof import('node:sqlite') | undefined;

export function loadSQLite(): typeof import('node:sqlite') {
	if (sqlite) return sqlite;
	// Node emits this once, synchronously on first load. Keep the override
	// inside that call so other experimental features still report warnings.
	const original = process.emitWarning;
	process.emitWarning = function (warning, type, ...rest) {
		if (type === 'ExperimentalWarning' && warning === 'SQLite is an experimental feature and might change at any time') return;
		Reflect.apply(original, process, [warning, type, ...rest]);
	} as typeof process.emitWarning;
	try {
		sqlite = require('node:sqlite') as typeof import('node:sqlite');
		return sqlite;
	} finally {
		process.emitWarning = original;
	}
}
