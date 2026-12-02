import test from 'node:test';
import { exercise } from './durable-entry.fixture.ts';
import { supportsRoleReadTarget } from './durable-role-read-target.ts';
import { linuxUserNamespaceSandboxAvailable } from './write-isolation.ts';

test('public Durable Hub integrates two editors in reverse order before independent review', {
	timeout: 180_000,
	skip: !supportsRoleReadTarget() || !linuxUserNamespaceSandboxAvailable(),
}, t => exercise(t, false, 'parallel-group'));
