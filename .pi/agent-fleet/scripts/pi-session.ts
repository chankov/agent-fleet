// The workspace owns configuration/resources; Pi's actual cwd is the selected checkout.
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {buildSessionLaunch} from './lib/session-launch.ts';
try{
 const args = process.argv.slice(2);
 const separator = args.indexOf('--');
 const options = separator < 0 ? args : args.slice(0, separator);
 const tail = separator < 0 ? [] : args.slice(separator);
 const hub = options.some((arg, i) => ['-e', '--extension'].includes(arg) && options[i+1]?.endsWith('/agent-hub/index.ts'));
 let backend: string | undefined;
 const forwarded: string[] = [];
 for (let i = 0; i < options.length; i++) {
  const arg = options[i];
  if (hub && (arg === '--hub-backend' || arg.startsWith('--hub-backend='))) {
   if (backend !== undefined) throw Error('Specify --hub-backend only once');
   backend = arg === '--hub-backend' ? options[++i] : arg.slice('--hub-backend='.length);
   if (backend !== 'durable' && backend !== 'legacy') throw Error('--hub-backend must be durable or legacy');
  } else forwarded.push(arg);
 }
 const attach = forwarded.includes('--hub-durable-session');
 const legacyHistory = forwarded.some(arg => ['--session', '--continue', '-c', '--resume', '-r'].includes(arg.split('=')[0]));
 if (hub && attach && (legacyHistory || backend === 'legacy')) throw Error('Do not mix Durable attachment with legacy Hub history');
 if (hub && legacyHistory && backend === 'durable') throw Error('Legacy Pi history cannot be promoted to a Durable Hub session');
 const durable = hub && backend !== 'legacy' && !legacyHistory;
 const launch = buildSessionLaunch([...forwarded, ...tail]);
 launch.env = { ...launch.env, AGENT_FLEET_HUB_DURABLE: durable ? '1' : '0' };
 if (durable) {
  if (forwarded.some(arg => ['--api-key', '--no-session'].includes(arg.split('=')[0]))) {
   throw Error('Durable Hub requires persistent sessions and configured Pi credentials; for --no-session or --api-key use --hub-backend legacy');
  }
  // Resolve from the Hub resource, not the target cwd or an unrelated global Pi.
  const hubPath = launch.args.find((arg, i) => i > 0 && ['-e', '--extension'].includes(launch.args[i-1]) && arg.endsWith('/agent-hub/index.ts'))!;
  const hubRequire = createRequire(resolve(launch.cwd, hubPath));
  const sdk = (name: string) => {
   const pkg = `@earendil-works/${name}`;
   const directory = hubRequire.resolve.paths(pkg)?.map(base => join(base, pkg)).find(base => existsSync(join(base, 'package.json')));
   if (!directory) throw Error(`Durable Hub requires ${pkg} 1.6.1 beside the Hub runtime`);
   const {version} = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
   if (version !== '1.6.1') throw Error(`Durable Hub requires ${name} 1.6.1 (found ${version})`);
   return directory;
  };
  sdk('pi-durable');
  const cli = join(sdk('pi-coding-agent'), 'dist/bundle/cli.js');
  const rpc = forwarded.some((arg,i)=>arg==='--mode' && forwarded[i+1]==='rpc');
  const pipe = !rpc && (!process.stdin.isTTY || !process.stdout.isTTY);
  if (forwarded.includes('--offline')) launch.env.PI_OFFLINE='1';
  if (pipe || forwarded.some(arg=>arg.startsWith('@')) || forwarded.some(arg => ['--print','-p','--help','-h','--version','--export'].includes(arg)) || forwarded.some((arg,i)=>arg==='--mode' && ['json','text'].includes(forwarded[i+1]))) launch.command=cli;
  else { launch.command=process.execPath; launch.args=[...process.execArgv,resolve(launch.cwd,hubPath,'../durable-sdk-ui.ts'),...launch.args]; }
 }
 const result=spawnSync(launch.command,launch.args,{cwd:launch.cwd,env:launch.env,stdio:'inherit'});
 if(result.error)throw result.error;
 process.exitCode=result.status??(result.signal==='SIGINT'?130:result.signal==='SIGTERM'?143:1);
}catch(error){console.error(`fleet: ${error instanceof Error?error.message:String(error)}`);process.exitCode=1;}
