// SDK owner for a normal interactive/RPC Hub. All resource paths are fixed at launch.
import { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, SessionManager, SettingsManager, ProjectTrustStore, getAgentDir, InteractiveMode, runRpcMode, resolveCliModel, resolveModelScopeWithDiagnostics, parseArgs, type AgentSession } from '@earendil-works/pi-coding-agent';
import { realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createSubmissionRead } from './durable-session-read.ts';
const args=parseArgs(process.argv.slice(2));
const cwd=process.cwd(), agentDir=getAgentDir(), home=dirname(realpathSync(fileURLToPath(import.meta.url)));
const expected=realpathSync(resolve(home,'index.ts')), guard=realpathSync(resolve(home,'../damage-control-continue/index.ts'));
const paths=(args.extensions??[]).map(p=>realpathSync(resolve(cwd,p)));
if(paths.filter(p=>p===expected).length!==1 || !paths.includes(guard))throw Error('Missing mandatory Fleet guards');
const sdkRequire=createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const jiti=sdkRequire('jiti').createJiti(import.meta.url,{alias:Object.fromEntries(['pi-coding-agent','pi-tui'].map(n=>['@mariozechner/'+n,fileURLToPath(import.meta.resolve('@earendil-works/'+n))]))});
const {registerHub}=await jiti.import(expected);
const runtime=await createAgentSessionRuntime(async ({cwd:dir,agentDir,sessionManager,sessionStartEvent})=>{
 let session:AgentSession|undefined;
 const settingsManager=SettingsManager.create(dir,agentDir,{projectTrusted:args.projectTrustOverride??new ProjectTrustStore(agentDir).get(dir)??false});
 const services=await createAgentSessionServices({cwd:dir,agentDir,settingsManager,extensionFlagValues:args.unknownFlags,resourceLoaderOptions:{additionalExtensionPaths:paths.filter(p=>p!==expected),noExtensions:args.noExtensions,noSkills:args.noSkills,noContextFiles:args.noContextFiles,noPromptTemplates:args.noPromptTemplates,noThemes:args.noThemes,additionalSkillPaths:args.skills,additionalThemePaths:args.themes,additionalPromptTemplatePaths:args.promptTemplates,disabledBuiltinExtensions:args.noMcp?['mcp']:undefined,systemPrompt:args.systemPrompt,appendSystemPrompt:args.appendSystemPrompt,extensionFactories:[{name:'fleet-owned-hub',factory:pi=>registerHub(pi,(signal:AbortSignal)=>async(path:string)=>{
  const loaded=services.resourceLoader.getExtensions();
  if(!session||loaded.errors.length||![guard,'<inline:fleet-owned-hub>'].every(id=>loaded.extensions.some(ext=>(ext.resolvedPath===id||ext.path===id)&&ext.handlers.get('tool_call')?.length)))throw Error('Fleet guard not active');
  return createSubmissionRead(session,signal)(path);
 },fileURLToPath(new URL('./durable-entry-host.ts',import.meta.url)))}]}});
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
 return {...created,services,diagnostics:services.diagnostics};
},{cwd,agentDir,sessionManager:SessionManager.create(cwd,args.sessionDir)});
if(args.mode==='rpc')await runRpcMode(runtime);else await new InteractiveMode(runtime,{initialMessages:args.messages,verbose:args.verbose,tuiMode:args.tuiMode,initialThemeSetting:args.useTheme}).run();
