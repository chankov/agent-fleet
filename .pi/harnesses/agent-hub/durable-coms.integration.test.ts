import test from 'node:test';
import { socketTempBase } from '../../../bin/test/helpers/test-temp.js';
import { exercise } from './durable-entry.fixture.ts';

test(
	'public Durable Hub recovers complete and claimed deliveries after simultaneous Hub and bridge loss',
	{ timeout: 120_000 },
	(t) => exercise(t, false, 'coms', socketTempBase(130))
);

test('Durable Hub returns the exact final result for each queued native Codex instruction', { timeout: 120_000 },
	(t) => exercise(t, false, 'codex-inbound', socketTempBase(130)));
