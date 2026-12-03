import test from 'node:test';
import { exercise } from './durable-entry.fixture.ts';

test(
	'bare just fleet accepts an independently reviewed task in a PTY and restores it passively',
	{ timeout: 240000 },
	(t) => exercise(t, true, 'group-pty')
);

test('a short input, passive reattachment, and the refused launches that Durable cannot serve', { timeout: 120000 }, (t) =>
	exercise(t, false, 'compare')
);
