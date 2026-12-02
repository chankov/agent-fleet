import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isolatedFleetTestEnv} from './helpers/test-environment.js';
import {testPackageDirectoryKey} from './helpers/test-package.js';

// Only the project's test process starts a new fixture environment. The Pi
// reviewer keeps its own role, broker assignment and OS-level write isolation.
const ambient = process.env;
const insideFleet = Boolean(ambient.AF_SESSION_ROOTS || ambient.AGENT_HUB_AGENT_ID || ambient.AGENT_FLEET_AGENTIC_CHILD);
const scratch = insideFleet ? realpathSync(ambient.AGENT_FLEET_TEST_BUILD_TEMP || tmpdir()) : undefined;
const resources = mkdtempSync(join(scratch ?? tmpdir(), 'af-full-'));
const home = scratch ? join(resources, 'home') : undefined;
try {
 let env = { ...ambient, [testPackageDirectoryKey]: join(resources, 'package') };
 if (home) {
  env = isolatedFleetTestEnv(env);
  for (const name of Object.keys(env)) {
   if ((name.startsWith('AGENT_FLEET_') && !name.startsWith('AGENT_FLEET_TEST_')) ||
       /^AF_D(?:6|7|9)_/.test(name) || name.startsWith('HERDR_')) delete env[name];
  }
  Object.assign(env, {
   TEMP: scratch, TMP: scratch, TMPDIR: scratch,
   HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'),
   XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
   XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'),
   XDG_RUNTIME_DIR: join(home, 'run'), npm_config_cache: join(home, '.npm'),
   npm_config_userconfig: join(home, '.npmrc'), npm_config_update_notifier: 'false',
  });
  mkdirSync(env.PI_CODING_AGENT_DIR, {recursive:true, mode:0o700});
  mkdirSync(env.XDG_RUNTIME_DIR, {mode:0o700});
 }
 if (!ambient.npm_execpath) throw Error('Start the complete suite with npm run test:full.');
 const result = spawnSync(process.execPath, [ambient.npm_execpath, 'run', 'test:full:phases', '--', ...process.argv.slice(2)], {env, stdio:'inherit'});
 if (result.error) throw result.error;
 process.exitCode = result.status ?? 1;
} finally {
 rmSync(resources, {recursive:true, force:true});
}
