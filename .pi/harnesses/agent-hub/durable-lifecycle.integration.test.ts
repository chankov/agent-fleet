import test from 'node:test';
import { exercise } from './durable-entry.fixture.ts';

test(
	'bare just fleet accepts an independently reviewed task in a PTY and restores it passively',
	{ timeout: 240000 },
	(t) => exercise(t, true, 'group-pty')
);

test('same short input and passive reattachment on Legacy and Durable', { timeout: 120000 }, (t) =>
	exercise(t, false, 'compare')
);
