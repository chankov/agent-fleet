import {createHash} from 'node:crypto';
import type {ConversationKey,TargetEpoch} from './fleet-codex-allowlist.ts';
import {InstructionLedger,targetKey} from './fleet-codex-instruction-store.ts';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Local, atomic claims for the current chat. Stores digests only, never source text. */
export class FleetPresentation {
 readonly #ledger:InstructionLedger;

 constructor(root:string){
  this.#ledger=new InstructionLedger(root);
 }

 #key(chat:ConversationKey,target:TargetEpoch,reference:string){
  const digest=hash([targetKey(target),reference]);
  // Split the ledger's per-namespace capacity across shards.
  const namespace={...chat,threadId:chat.threadId+'/'+digest.slice(0,2)};
  return {namespace,digest};
 }

 has(chat:ConversationKey,target:TargetEpoch,reference:string){
  const {namespace,digest}=this.#key(chat,target,reference);
  return this.#ledger.lookup(namespace,digest)!==null;
 }

 claim(chat:ConversationKey,target:TargetEpoch,reference:string){
  const {namespace,digest}=this.#key(chat,target,reference);
  return this.#ledger.reserve(namespace,{requestId:digest,target,digest}).created;
 }
}
