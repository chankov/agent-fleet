import {mkdtempSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
// Fixtures comparing physical identities must start from a physical temp root.
// macOS /var -> /private/var and an explicitly aliased TMPDIR are equivalent.
// Tests of logical aliases still create their own symlink after this boundary.
export function canonicalMkdtempSync(prefix){return realpathSync(mkdtempSync(prefix));}
// The physical temp root, for fixtures the code under test refuses to reach
// through a symlinked ancestor (macOS /var, the portability run's aliased TMPDIR).
export function physicalTempRoot(){return realpathSync(tmpdir());}
// Reserve space for the fixture suffix, including separators and mkdtemp's
// random bytes. A Unix socket path can use 103 bytes on macOS and 107 on Linux.
export function socketTempBase(suffixBytes = 70) {
 const fallback = realpathSync('/tmp');
 if (process.platform === 'darwin') return fallback;
 const root = physicalTempRoot();
 return Buffer.byteLength(root) + suffixBytes <= 107 ? root : fallback;
}
