import { existsSync, realpathSync } from "node:fs";
import { sessionRootsFromEnv } from '../lib/workspace-context.ts';
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from 'node:url';

const CONTINUE_ENTRY = /damage-control-continue[/\\]index\.ts$/;
const MISSING_SAFETY_ERROR = "damage-control-continue harness not found — guarded child dispatch refused";

/** Resolve only the surviving continue harness; never downgrade to an unguarded or hard-stop child. */
export function resolveSafetyHarness(cwd: string, argv: string[] = process.argv): string | null {
 const roots=sessionRootsFromEnv();
 if(roots?.mode==='targeted'){
  const candidate=join(roots.resourceRoot,'.pi/harnesses/damage-control-continue/index.ts');
  return existsSync(candidate)&&realpathSync(candidate).startsWith(roots.resourceRoot+'/')?realpathSync(candidate):null;
 }
	for (let i = 0; i < argv.length - 1; i++) {
		if (argv[i] !== "-e" && argv[i] !== "--extension") continue;
		const candidate = resolve(argv[i + 1]);
		if (CONTINUE_ENTRY.test(candidate) && existsSync(candidate)) return candidate;
	}
	const local = join(cwd, ".pi", "harnesses", "damage-control-continue", "index.ts");
	return existsSync(local) ? local : null;
}

/** Unselected Durable pilot: only the bundled guard is supported. Never drop an
 * explicit extension list or use it to load an alternative implementation. */
export function durablePilotGuard(extensions?: readonly string[]): string {
	const guard = realpathSync.native(fileURLToPath(new URL('../damage-control-continue/index.ts', import.meta.url)));
	if (extensions === undefined) return guard;
	if (!Array.isArray(extensions) || extensions.length !== 1 || typeof extensions[0] !== 'string' ||
		!isAbsolute(extensions[0]) || realpathSync.native(extensions[0]) !== guard) {
		throw Error('durable_role_extensions_unsupported');
	}
	return guard;
}

/** Canonical inspection order. Not a partial catalog and not a substitute guard. */
export function durableInspectionExtensions(): readonly [string, string, string] {
	return [
		durablePilotGuard(),
		realpathSync.native(fileURLToPath(new URL('./task-triage-stage-guard.ts', import.meta.url))),
		realpathSync.native(fileURLToPath(new URL('./specialist-result.ts', import.meta.url))),
	];
}

function sameExtension(value: unknown, expected: string): boolean {
	if (typeof value !== 'string' || !isAbsolute(value)) return false;
	try { return realpathSync.native(value) === expected; }
	catch { return false; }
}

export function isDurableEditorExtensionSet(extensions: readonly string[]): boolean {
	const [guard, , result] = durableInspectionExtensions();
	return extensions.length === 2 && sameExtension(extensions[0], guard) && sameExtension(extensions[1], result);
}

/** Pilot keeps one guard. Inspection is only the exact canonical triple, in order. */
export function admitDurableRoleExtensions(extensions?: readonly string[]):
	| { mode: 'guard'; guard: string; extensions?: readonly [string] }
	| { mode: 'editor'; guard: string; extensions: readonly [string, string] }
	| { mode: 'inspection'; guard: string; extensions: readonly [string, string, string] } {
	const [guard, stage, result] = durableInspectionExtensions();
	if (extensions === undefined) return { mode: 'guard', guard };
	if (extensions.length === 1 && sameExtension(extensions[0], guard)) return { mode: 'guard', guard, extensions: [guard] };
	if (extensions.length === 2 && sameExtension(extensions[0], guard) && sameExtension(extensions[1], result)) {
		return { mode: 'editor', guard, extensions: [guard, result] };
	}
	if (extensions.length === 3 && sameExtension(extensions[0], guard) && sameExtension(extensions[1], stage) && sameExtension(extensions[2], result)) {
		return { mode: 'inspection', guard, extensions: [guard, stage, result] };
	}
	throw Error('durable_role_extensions_unsupported');
}

export function requireSafetyHarness(path: string | null):
	| { ok: true; extensions: string[] }
	| { ok: false; error: string } {
	return path ? { ok: true, extensions: [path] } : { ok: false, error: MISSING_SAFETY_ERROR };
}
