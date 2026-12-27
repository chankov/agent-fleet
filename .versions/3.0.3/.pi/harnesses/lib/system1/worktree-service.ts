import type { EvaluateRequest, System1Service } from './contracts.ts';
import { readDamagePolicy } from '../damage-policy.ts';
import { readSystem1Document } from './config-loader.js';
import { sessionRootsFromEnv,sessionRootsFromEnvAsync,validateSessionRootsAsync,type SessionRoots } from '../workspace-context.ts';
import { worktreeScopePreviewApproved,worktreeScopePreview,worktreeScopePreviewForValidatedRoots } from './worktree-scopes.ts';
// Local-only, request-specific export checks. Never forward callbacks or paths
// used by the guard to the provider; only the existing request is forwarded.
type ExportGate = { current(): boolean; recheckSource?(): Promise<boolean> };
const exportGates = new WeakMap<EvaluateRequest, ExportGate>();
export function guardWorktreeExport<T extends EvaluateRequest>(request:T, current:()=>boolean, recheckSource?:()=>Promise<boolean>): T {
 exportGates.set(request,{current,recheckSource});
 return request;
}

/** Revalidate the exact scope at the provider boundary and before accepting a late result. */
export function worktreeConsumerService(service:System1Service|undefined,document:any,consumer:string,checkout?:SessionRoots):System1Service|undefined {
 if(!service)return undefined;
 // The broker supplies its registered checkout; other callers retain ambient
 // session binding. In either case validate live before consulting consent.
 const binding=checkout??sessionRootsFromEnv();if(!binding||binding.mode!=='targeted')return service;
 let digest:string|undefined;try{digest=worktreeScopePreview(document,consumer,binding)?.digest;}catch{}
 async function liveRoots(signal?:AbortSignal){
  if(!digest||signal?.aborted)return undefined;
  const roots=checkout?await validateSessionRootsAsync(checkout,signal):await sessionRootsFromEnvAsync(signal);
  return !signal?.aborted&&roots?.targetId===binding!.targetId?roots:undefined;
 }
 function approved(roots:SessionRoots|undefined){
  try{
   if(!roots||!readDamagePolicy(roots.executionRoot,roots))return false;
   const latest=readSystem1Document(roots.workspaceRoot,roots);
   const preview=worktreeScopePreviewForValidatedRoots(latest,consumer,roots);
   return preview.digest===digest&&worktreeScopePreviewApproved(preview);
  }catch{return false;}
 }
 return {async evaluate(request){
  const deadline=request.timeoutMs===undefined?Infinity:performance.now()+request.timeoutMs;
  const exportAllowed=exportGates.get(request);
  const live=()=>!request.signal?.aborted&&performance.now()<deadline;
  if(!live())return {status:'cancelled'};
  try {
   if(exportAllowed?.recheckSource){
    // Do not inspect sources for a checkout that no longer has consent.
    if(!approved(await liveRoots(request.signal)))return {status:'unavailable',reason:'invalid_config'};
    if(!live()||!await exportAllowed.recheckSource())return {status:'cancelled'};
   }
   // A source recheck can yield for Git. Never carry its earlier checkout
   // snapshot across that await into the final synchronous export checks.
   if(!live())return {status:'cancelled'};
   if(!approved(await liveRoots(request.signal)))return {status:'unavailable',reason:'invalid_config'};
   if(!live()||(exportAllowed&&!exportAllowed.current())||!live())return {status:'cancelled'};
  } catch {return {status:'unavailable',reason:'invalid_config'};}
  const outgoing={...request,retry:false as const};
  if(request.timeoutMs!==undefined)outgoing.timeoutMs=deadline-performance.now();
  if(!live())return {status:'cancelled'};
  const result=await service.evaluate(outgoing);
  if(!live())return {status:'cancelled'};
  try{return approved(await liveRoots(request.signal))?(live()?result:{status:'cancelled'}):{status:'unavailable',reason:'invalid_config'};}
  catch{return {status:'unavailable',reason:'invalid_config'};}
 }};
}
