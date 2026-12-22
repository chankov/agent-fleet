import {randomUUID} from 'node:crypto';
import {sessionRootsFromEnv,sessionRootsFromEnvAsync,validateSessionRoots,validateSessionRootsAsync,type SessionRoots} from '../lib/workspace-context.ts';
import {realpathSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {validDamageAssignment, type DamageAssignment} from './damage-guard-broker.ts';
import {DAMAGE_ASSIGNMENT_ENV} from '../lib/damage-guard-port.ts';

/** In-process correlation only; supplying these values does not authorize a lease. */
export type DurableDamageAttempt = Readonly<{
 role:'researcher'|'reviewer'|'editor';taskId:string;dispatchId:string;operationId:string;attemptId:string;
}>;

/** Trusted parent factory. Each open owns partial-registration cleanup on failure. */
export interface DamageSpawnRegistration {
 tools: readonly string[];
 validate(): boolean;
 open(physical: {tools: readonly string[];cwd: string;durableAttempt?:DurableDamageAttempt}): DamagePhysicalLease | Promise<DamagePhysicalLease>;
}
export interface DamagePhysicalLease {
 assignment: DamageAssignment;
 identity: DamagePhysicalIdentity;
 validate(): boolean;
 /** Idempotent; revokes the owner and every descendant capability. */
 revoke(): void;
}
export {DAMAGE_ASSIGNMENT_ENV};
/** Transport only; the child reader is takeSpawnedDamageAssignment, not inference/admission authority. */
export function damageAssignmentEnv(assignment: DamageAssignment): Record<string,string> {
 if (!validDamageAssignment(assignment)) throw Error('damage_physical_assignment_invalid');
 return {[DAMAGE_ASSIGNMENT_ENV]: JSON.stringify(assignment)};
}

export interface DamageOwnerAuthority {session:string;taskToken:string;taskId:string;inputRevision:string;}
export interface DamageOwnerSpec {owner:string;tools:readonly string[];cwd:string;}
export type DamagePhysicalIdentity=Readonly<{owner:string;attempt:string;tools:readonly string[];cwd:string;signal:AbortSignal}>;
export type DamageOwnerIdentity=Readonly<DamageOwnerAuthority & DamagePhysicalIdentity>;
/** In-process parent capabilities, not launch permission or serializable credentials. */
export function createDamageOwners(deps:{current():DamageOwnerAuthority;admit(identity:DamageOwnerIdentity):boolean}){
 const binding=sessionRootsFromEnv();
 const targetCurrent=()=>{if(!binding)return !sessionRootsFromEnv();try{return validateSessionRoots(binding).targetId===sessionRootsFromEnv()?.targetId;}catch{return false;}};
 // Only the parent registration factory supplies a selected binding, never a broker frame.
 const targets=new WeakMap<DamageOwnerIdentity,SessionRoots>();
 const targetValid=(selected:SessionRoots|undefined,cwd:string)=>{
  if(!selected)return targetCurrent()&&(!binding||binding.mode!=='targeted'||binding.executionRoot===cwd);
  if(selected.executionRoot!==cwd || validateSessionRoots(selected).targetId!==selected.targetId)return false;
  return sessionRootsFromEnv()?.targetId===selected.targetId || targetCurrent(); // socket callback runs at home
 };
 async function targetValidAsync(selected:SessionRoots|undefined,cwd:string,signal?:AbortSignal){
  if(selected&&selected.executionRoot!==cwd)return false;
  const [target,ambient]=await Promise.allSettled([
   selected&&validateSessionRootsAsync(selected,signal),sessionRootsFromEnvAsync(signal),
  ]);
  if(target.status==='rejected'||ambient.status==='rejected')return false;
  if(selected&&ambient.value?.targetId===selected.targetId)return true;
  if(!binding)return !ambient.value;
  // The live ambient lookup also proves the original home binding only if
  // every field matches; a matching target ID alone is not enough.
  return isDeepStrictEqual(ambient.value,binding)&&(!!selected||binding.mode!=='targeted'||binding.executionRoot===cwd);
 }
 const records=new Map<DamageOwnerIdentity,{controller:AbortController;parent?:DamageOwnerIdentity}>();let disposed=false;
 const valid=(identity:DamageOwnerIdentity,checkTarget=true):boolean=>{
  const row=records.get(identity);if(disposed||!row||identity.signal.aborted)return false;
  try {
   const current=deps.current();
   if(checkTarget&&!targetValid(targets.get(identity),identity.cwd)){revoke(identity);return false;}
   if(['session','taskToken','taskId','inputRevision'].some(k=>identity[k as keyof DamageOwnerAuthority]!==current[k as keyof DamageOwnerAuthority])||row.parent&&!valid(row.parent,checkTarget)||deps.admit(identity)!==true){revoke(identity);return false;}
   return true;
  } catch {revoke(identity);return false;}
 };
 function validateMutable(identity:DamageOwnerIdentity,tool:string,cwd:string){try{return valid(identity,false)&&!identity.signal.aborted&&identity.tools.includes(tool)&&identity.cwd===realpathSync(cwd)?identity:undefined;}catch{return undefined;}}
 function revoke(identity:DamageOwnerIdentity){const row=records.get(identity);if(!row||row.controller.signal.aborted)return;row.controller.abort();for(const [child,entry] of records)if(entry.parent===identity)revoke(child);}
 return {
  register(spec:DamageOwnerSpec,parent?:DamageOwnerIdentity,preparedTarget?:SessionRoots):DamageOwnerIdentity{
   const current=deps.current(),cwd=realpathSync(spec.cwd);
   const selected=parent?targets.get(parent):preparedTarget;
   if(preparedTarget && (parent || preparedTarget.mode!=='targeted' || binding?.mode==='targeted' || preparedTarget.targetId!==sessionRootsFromEnv()?.targetId || (binding && preparedTarget.workspaceRoot!==binding.workspaceRoot)))throw Error('damage_owner_target_mismatch');
   if(!targetValid(selected,cwd))throw Error('damage_owner_target_mismatch');
   if(disposed||!spec.owner||spec.owner==='hub'||!spec.tools.length||spec.tools.some(t=>!['bash','write','edit','read','filesystem'].includes(t))||Object.values(current).some(v=>typeof v!=='string'||!v))throw Error('damage_owner_authority_unavailable');
   if(parent&&(!valid(parent)||parent.cwd!==cwd||spec.tools.some(t=>!parent.tools.includes(t))))throw Error('damage_owner_scope_widening');
   const controller=new AbortController(),identity=Object.freeze({...current,owner:`${spec.owner}:${randomUUID()}`,attempt:randomUUID(),tools:Object.freeze([...new Set(spec.tools)]),cwd,signal:controller.signal});
   if(selected)targets.set(identity,selected);
   records.set(identity,{controller,parent});if(!valid(identity)){revoke(identity);records.delete(identity);throw Error('damage_owner_admission_denied');}return identity;
  },
  validate(identity:DamageOwnerIdentity,tool:string,cwd:string){try{return valid(identity)&&identity.tools.includes(tool)&&identity.cwd===realpathSync(cwd)?identity:undefined;}catch{return undefined;}},
  validateMutable,
  async validateAsync(identity:DamageOwnerIdentity,tool:string,cwd:string,signal?:AbortSignal){
   if(signal?.aborted||!records.has(identity)||identity.signal.aborted)return undefined;
   // Registration requires ancestors to share the exact checkout and cwd.
   let targetCurrent=false;try{targetCurrent=await targetValidAsync(targets.get(identity),identity.cwd,signal);}catch{/* fail closed */}
   if(signal?.aborted)return undefined; // request timeout/disconnect is not owner revocation
   if(!targetCurrent){revoke(identity);return undefined;}
   return validateMutable(identity,tool,cwd);
  },
  revoke,invalidate(){for(const identity of records.keys())if(!valid(identity))revoke(identity);},
  dispose(){disposed=true;for(const identity of records.keys())revoke(identity);records.clear();},
 };
}
