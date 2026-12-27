// SDK owner for a normal interactive/RPC Hub. All resource paths are fixed at launch.
import { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, SessionManager, SettingsManager, ProjectTrustStore, getAgentDir, InteractiveMode, runPrintMode, runRpcMode, resolveCliModel, resolveModelScopeWithDiagnostics, parseArgs, type AgentSession, type SessionStats } from '@earendil-works/pi-coding-agent';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createSubmissionRead, createSubmissionResearch, createSubmissionDispatch, createSubmissionRoleResult, createSubmissionTool } from './durable-session-read.ts';
// Pi normally delays creating JSONL until a user/assistant message exists. A
// Durable UI has no local model turn. Materialize its actual session tree,
// never a synthetic message, before making the command available to a host.
function persistBinding(manager: SessionManager, binding: unknown) {
 const path = manager.getSessionFile();
 if (!manager.isPersisted() || !path) throw Error('Fleet admission needs a persistent Pi session');
 const header = manager.getHeader();
 if (!header) throw Error('Missing Pi session header');
 if (!existsSync(path)) {
  // Pi 1.10 creates the session directory lazily, after Fleet needs its first journal entry.
  mkdirSync(dirname(path), {recursive:true,mode:0o700});
  const leaf = manager.getLeafId();
  const tmp = `${path}.${randomUUID()}.tmp`;
  const snapshot = [header,...manager.getEntries()].map(entry=>JSON.stringify(entry)).join('\n')+'\n';
  writeFileSync(tmp,snapshot,{flag:'wx',mode:0o600,flush:true});
  try { linkSync(tmp,path); } finally { unlinkSync(tmp); }
  manager.setSessionFile(path); // Future SDK appends use this same journal.
  if (leaf) manager.branch(leaf); else manager.resetLeaf();
 }
 manager.appendCustomEntry('agent-hub-durable-submission', binding);
 for (const target of [path,dirname(path)]) {
  const fd=openSync(target,'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
 }
}
const args=parseArgs(process.argv.slice(2));
for(const d of args.diagnostics) { if(d.type==='error') throw Error(d.message); console.warn(d.message); }
if(args.mode==='rpc' && args.fileArgs.length) throw Error('RPC mode does not accept @file arguments');
const batch=args.mode!=='rpc' && (args.print || args.mode==='json' || !process.stdin.isTTY || !process.stdout.isTTY);
const cwd=process.cwd(), agentDir=getAgentDir(), home=dirname(realpathSync(fileURLToPath(import.meta.url)));
const expected=realpathSync(resolve(home,'index.ts')), guard=realpathSync(resolve(home,'../damage-control-continue/index.ts'));
const paths=(args.extensions??[]).map(p=>realpathSync(resolve(cwd,p)));
if(paths.filter(p=>p===expected).length!==1 || !paths.includes(guard))throw Error('Missing mandatory Fleet guards');
const sdkRequire=createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const jiti=sdkRequire('jiti').createJiti(import.meta.url,{alias:Object.fromEntries(['pi-coding-agent','pi-tui'].map(n=>['@mariozechner/'+n,fileURLToPath(import.meta.resolve('@earendil-works/'+n))]))});
const {registerHub}=await jiti.import(expected);
const runtime=await createAgentSessionRuntime(async ({cwd:dir,agentDir,sessionManager,sessionStartEvent})=>{
 let session:AgentSession|undefined;
 let durableStats: ((base:SessionStats)=>SessionStats) | undefined;
 if(args.name)sessionManager.appendSessionInfo(args.name);
 const settingsManager=SettingsManager.create(dir,agentDir,{projectTrusted:args.projectTrustOverride??new ProjectTrustStore(agentDir).get(dir)??false});
 const services=await createAgentSessionServices({cwd:dir,agentDir,settingsManager,extensionFlagValues:args.unknownFlags,resourceLoaderOptions:{additionalExtensionPaths:paths.filter(p=>p!==expected),noExtensions:args.noExtensions,noSkills:args.noSkills,noContextFiles:args.noContextFiles,noPromptTemplates:args.noPromptTemplates,noThemes:args.noThemes,additionalSkillPaths:args.skills,additionalThemePaths:args.themes,additionalPromptTemplatePaths:args.promptTemplates,disabledBuiltinExtensions:args.noMcp?['mcp']:undefined,systemPrompt:args.systemPrompt,appendSystemPrompt:args.appendSystemPrompt,extensionFactories:[{name:'fleet-owned-hub',factory:pi=>registerHub(pi,batch ? undefined : (signal:AbortSignal)=>{
  const loaded=services.resourceLoader.getExtensions();
  if(!session||loaded.errors.length||![guard,'<inline:fleet-owned-hub>'].every(id=>loaded.extensions.some(ext=>(ext.resolvedPath===id||ext.path===id)&&ext.handlers.get('tool_call')?.length)))throw Error('Fleet guard not active');
  const read=createSubmissionRead(session,signal);
  const granted=async(path:string)=>read(path);
  granted.research=createSubmissionResearch(session,signal);
  granted.dispatch=createSubmissionDispatch(session,signal);
  granted.dispatchResult=createSubmissionRoleResult(session,signal);
  granted.researchResult=createSubmissionRoleResult(session,signal,'spawn_research');
  granted.tool=createSubmissionTool(session,signal);
  return granted;
 },fileURLToPath(new URL('./durable-entry-host.ts',import.meta.url)),(binding:unknown)=>persistBinding(sessionManager,binding),(get:(base:SessionStats)=>SessionStats)=>{durableStats=get;})}]}});
 if(services.resourceLoader.getExtensions().errors.length)throw Error('Fleet extension load failed: '+services.resourceLoader.getExtensions().errors.map(e=>e.error).join('; '));
 const patterns=args.models??settingsManager.getEnabledModels()??[];
 const scope=patterns.length?await resolveModelScopeWithDiagnostics(patterns,services.modelRuntime,{signal:AbortSignal.timeout(15000)}):{scopedModels:[],diagnostics:[]};
 const errors=[...services.diagnostics,...scope.diagnostics].filter(d=>d.type==='error');
 if(errors.length)throw Error(errors.map(d=>d.message).join('; '));
 if(args.provider&&!args.model)throw Error('--provider requires --model');
 const chosen=args.model?resolveCliModel({cliModel:args.model,cliProvider:args.provider,cliThinking:args.thinking,inlineApiKey:false,modelRuntime:services.modelRuntime}):undefined;
 if(chosen?.error)throw Error(chosen.error);
 const preferred=scope.scopedModels.find(m=>m.model.provider===settingsManager.getDefaultProvider()&&m.model.id===settingsManager.getDefaultModel());
 const created=await createAgentSessionFromServices({services,sessionManager,sessionStartEvent,model:chosen?.model??preferred?.model??scope.scopedModels[0]?.model,scopedModels:scope.scopedModels,thinkingLevel:args.thinking??chosen?.thinkingLevel,tools:args.tools,excludeTools:args.excludeTools,noTools:args.noTools?'all':args.noBuiltinTools?'builtin':undefined});session=created.session;
 if (durableStats) {
  const localStats=session.getSessionStats.bind(session);
  const projectStats=durableStats;
  session.getSessionStats=()=>projectStats(localStats());
 }
 return {...created,services,diagnostics:services.diagnostics};
},{cwd,agentDir,sessionManager:SessionManager.create(cwd,args.sessionDir)});
if(args.mode==='rpc') await runRpcMode(runtime);
else {
 // Use the same input assembly as the pinned Pi CLI, including @file attachments.
 const cliModule=(name:string)=>new URL(`./cli/${name}.js`,import.meta.resolve('@earendil-works/pi-coding-agent')).href;
 const {buildInitialMessage}=await import(cliModule('initial-message'));
 const {processFileArguments}=await import(cliModule('file-processor'));
 let stdinContent:string|undefined;
 if (!process.stdin.isTTY) { process.stdin.setEncoding('utf8'); let text=''; for await(const chunk of process.stdin) text+=chunk; stdinContent=text.trim()||undefined; }
 const files=args.fileArgs.length?await processFileArguments(args.fileArgs,{autoResizeImages:false}):{};
 const initial=buildInitialMessage({parsed:args,stdinContent,fileText:files.text,fileImages:files.images});
 if(batch) { const code=await runPrintMode(runtime,{...initial,mode:args.mode==='json'?'json':'text',messages:args.messages}); if(code)process.exitCode=code; }
 else await new InteractiveMode(runtime,{...initial,initialMessages:args.messages,verbose:args.verbose,tuiMode:args.tuiMode,initialThemeSetting:args.useTheme}).run();
}
