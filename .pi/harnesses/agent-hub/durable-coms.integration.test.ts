import test from 'node:test';
import { exercise } from './durable-entry.fixture.ts';

test(
	'public Durable Hub lists a versioned external peer, sends once and reads its journal receipt',
	{ timeout: 120_000 },
	(t) => exercise(t, false, 'coms')
);
