import test from 'node:test';
import { exercise } from './durable-entry.fixture.ts';

test(
	'public Durable Hub recovers complete and claimed deliveries after simultaneous Hub and bridge loss',
	{ timeout: 120_000 },
	(t) => exercise(t, false, 'coms')
);
