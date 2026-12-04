import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import type {SubmissionToolOutcome} from './durable-session-read.ts';

// An inherited IPC channel, not a named socket or persisted token. One child
// per submission: knowing the request id cannot create another connection.
const researchKeys = ['parallel','task','practices','persona','model','artifacts','read_scope','goal','expected_result'] as const;
function researchArguments(value: unknown): Record<string, unknown> | undefined {
 if (!value || typeof value !== 'object' || Array.isArray(value)) return;
 const source = value as Record<string, unknown>;
 if (Object.keys(source).some(key => !researchKeys.includes(key as typeof researchKeys[number])) || typeof source.task !== 'string' || !source.task) return;
 const args: Record<string, unknown> = { task: source.task };
 if (source.parallel !== undefined) {
  if (typeof source.parallel !== 'boolean') return;
  args.parallel = source.parallel;
 }
 for (const key of ['persona','model','goal','expected_result'] as const) if (source[key] !== undefined) {
  if (typeof source[key] !== 'string') return; args[key] = source[key];
 }
 for (const key of ['practices','artifacts','read_scope'] as const) if (source[key] !== undefined) {
  if (!Array.isArray(source[key]) || source[key].some(item => typeof item !== 'string' || !item)) return; args[key] = source[key];
 }
 return args;
}
const peerArguments = { coms_list: [], coms_send: ['target','prompt'], coms_get: ['msg_id'] } as const;
export type SubmissionDispatchTool = 'dispatch_agent' | 'set_risk_scope' | keyof typeof peerArguments;
export interface ResearchRequestOwner { task: unknown; worktreeIdentity: string; ownerPid: number }
/** How long one forwarded Fleet call may run per model attempt. Specialists have no turn deadline
 * (silence-clock.ts); this bounds only the Durable transport lease. */
export const DURABLE_FLEET_CALL_MS = 30 * 60_000;
// Fleet may run a primary model and one fallback, each with its own deadline.
// Leave time for startup and cleanup before expiring this transport lease.
function researchLeaseMs(fleetRunMs: number): number {
 if (!Number.isSafeInteger(fleetRunMs) || fleetRunMs <= 0 || 2 * fleetRunMs + 60_000 > 0x7fff_ffff) throw Error('Invalid Fleet research deadline');
 return 2 * fleetRunMs + 60_000;
}
/** An operator tool forwarded by name to the attached session. Only names admitted for this request are served. */
export type SubmissionToolCall = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<SubmissionToolOutcome>;
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
/** A guard refused the call; `refusal` is the tool's own model-facing text. */
export class SubmissionRefusal extends Error {
 readonly refusal: string;
 constructor(refusal: string, message = 'Guarded read denied') { super(message); this.refusal = refusal; }
}
// Why a research or dispatch call returned nothing, as the operator reads it. Fixed texts only:
// an exception's own message never crosses this channel.
const NOT_CURRENT = 'it was stopped or cancelled, or the Hub session, task or checkout changed';
/** The call never started. */
export const requestNotCurrent = (what: string) => `This Durable request is no longer current (${NOT_CURRENT}), so ${what} was not started.`;
/** The call started and was stopped with its request. */
export const requestEndedMeanwhile = (what: string) => `This Durable request stopped being current while ${what} worked (${NOT_CURRENT}). It was stopped and its output is not returned.`;
export const RUN_ALLOWANCE_ENDED = 'The Fleet run allowance of this request ended before the call finished, so its result is not returned.';
/** A fixed refusal that is also the error's message, for a call that reports its error text. */
export const refused = (text: string) => new SubmissionRefusal(text, text);
export function serveSubmissionRead(child: ChildProcess, request: string, read: (path:string, expiresAt:number)=>Promise<string>, lifetime: AbortSignal, research?: (args:Record<string, unknown>, expiresAt:number, meta:ResearchRequestOwner, signal:AbortSignal)=>Promise<string>, fleetRunMs?: number, dispatch?: (args:Record<string, unknown>, expiresAt:number, meta:ResearchRequestOwner, signal:AbortSignal, tool:SubmissionDispatchTool)=>Promise<string>, tool?: { names: ReadonlySet<string>; call: SubmissionToolCall; waits?: ReadonlySet<string> }) {
 const researchCap = research && fleetRunMs !== undefined ? researchLeaseMs(fleetRunMs) : undefined;
 let queue = Promise.resolve();
 // Only dispatches explicitly opted into Fleet's parallel admission may overlap.
 // Ordinary calls remain barriers (including guarded reads and human decisions).
 const parallel = new Set<Promise<void>>();
 // The connection is unique to one live submission. Never re-execute an ID,
 // including a lost receipt or a duplicate with conflicting arguments.
 const researchIds = new Set<string>();
 const dispatchIds = new Set<string>();
 const toolIds = new Set<string>();
 const connection = new AbortController();
 const active = AbortSignal.any([lifetime, connection.signal]);
 const disconnected = () => { connection.abort(); child.off('message', receive); lifetime.removeEventListener('abort', close); };
 const close = () => { disconnected(); if (child.connected) child.disconnect(); };
 const receive = async (m:any) => {
  if (!m || m.request !== request || typeof m.id !== 'string' || (m.expiresAt !== undefined && !Number.isSafeInteger(m.expiresAt)) || active.aborted) return;
  if (m.type === 'tool') { serveTool(m); return; }
  const researchCall = m.type === 'spawn_research';
  const classify = m.type === 'set_risk_scope';
  const peerCall = Object.hasOwn(peerArguments, m.type);
  const dispatchCall = m.type === 'dispatch_agent' || classify || peerCall;
  const args = researchCall ? researchArguments(m.arguments) : dispatchCall && m.arguments && typeof m.arguments === 'object' && !Array.isArray(m.arguments) ? m.arguments as Record<string, unknown> : undefined;
  if (m.type !== 'read' && !researchCall && !dispatchCall) return;
  if (m.type === 'read' && (typeof m.path !== 'string' || m.expiresAt === undefined)) return;
  const { id, path } = m;
  const meta = { task: m.task, worktreeIdentity: m.worktreeIdentity, ownerPid: m.ownerPid };
  if (researchCall || dispatchCall) {
   const seen = researchCall ? researchIds : dispatchIds;
   if (!researchCap || !args || !/^[0-9a-f-]{36}$/i.test(id) || typeof meta.worktreeIdentity !== 'string' || !Number.isSafeInteger(meta.ownerPid) || !('task' in m) || seen.has(id) || (dispatchCall && !dispatch)) return;
   seen.add(id);
  }
  const requestedExpiry = m.expiresAt ?? Infinity;
  const receivedAt = Date.now();
  const concurrent = (researchCall || m.type === 'dispatch_agent') && args?.parallel === true && !args.after;
  const previous = !concurrent && parallel.size ? Promise.all([queue, ...parallel]) : queue;
  const completed = previous.then(async () => {
   if (!child.connected || active.aborted) return;
   // A previous queued tool cannot spend this run's Fleet allowance. An
   // explicit earlier expiry still applies while queued as well as running.
   const expiresAt = Math.min(requestedExpiry, researchCall || dispatchCall ? Date.now()+researchCap! : receivedAt+30_000);
   let text:string|undefined;
   let refusal:string|undefined;
   try {
    const remaining = expiresAt - Date.now();
    if (remaining > 0) {
     if (researchCall || dispatchCall) {
      const signal = AbortSignal.any([active, AbortSignal.timeout(remaining)]);
      if (peerCall && Object.keys(args!).some(key => !(peerArguments[m.type as keyof typeof peerArguments] as readonly string[]).includes(key))) throw Error('Unexpected peer tool parameter');
      if (classify && Object.keys(args!).some(key => !['risk', 'reason'].includes(key))) throw Error('Durable classification cannot change task or scope');
      text = dispatchCall ? await dispatch!(args!, expiresAt, meta, signal, m.type) : await research!(args!, expiresAt, meta, signal);
      if (signal.aborted || Date.now() >= expiresAt) { text = undefined; if (Date.now() >= expiresAt) refusal = RUN_ALLOWANCE_ENDED; }
     } else text = await read(path, expiresAt);
    } else if (researchCall || dispatchCall) refusal = RUN_ALLOWANCE_ENDED;
   } catch (error) {
    // Only a guard's model-facing refusal is returned; no exception details or partial output.
    // Checked by shape: the SDK entry and the Hub load this module through different loaders.
    const text = (error as {refusal?: unknown} | null)?.refusal;
    if (typeof text === 'string' && text) refusal = text.slice(0, 2000);
   }
   if (child.connected && !active.aborted) {
    // Do not retry a possibly settled effect. A failed research reply ends
    // this live channel so the host can reject its pending request.
    if (!researchCall && !dispatchCall) child.send({type:'receipt',request,id,text,refusal}, ()=>{});
    else await new Promise<void>(resolve => {
     const sent = (error?: Error | null) => {
      try { if (error) close(); } finally { resolve(); }
     };
     try { child.send({type:'receipt',request,id,text,...(refusal ? {refusal} : {})}, sent); }
     catch { sent(Error('Research receipt unavailable')); }
    });
   }
  }).catch(() => {});
  if (concurrent) {
   parallel.add(completed);
   void completed.then(() => parallel.delete(completed));
  } else queue = completed;
 };
 // Operator tools are ordinary barriers in the same queue. Their result, refusal included,
 // is the tool's own model-facing output; an exception returns no details.
 // A wait only observes (a peer reply): it runs at once, neither behind the queue nor
 // holding it, so one slow peer cannot keep back another peer's finished answer.
 const serveTool = (m:any) => {
  const args = m.arguments && typeof m.arguments === 'object' && !Array.isArray(m.arguments) ? m.arguments as Record<string, unknown> : undefined;
  if (!tool || typeof m.name !== 'string' || !TOOL_NAME.test(m.name) || !tool.names.has(m.name) || !args || !/^[0-9a-f-]{36}$/i.test(m.id) || toolIds.has(m.id)) return;
  toolIds.add(m.id);
  const wait = tool.waits?.has(m.name) === true;
  const previous: Promise<unknown> = wait ? Promise.resolve() : parallel.size ? Promise.all([queue, ...parallel]) : queue;
  const completed = previous.then(async () => {
   if (!child.connected || active.aborted) return;
   let result: SubmissionToolOutcome | undefined;
   try { result = await tool.call(m.name, args, active); } catch { /* No exception details. */ }
   if (child.connected && !active.aborted) await new Promise<void>(resolve => {
    try { child.send({type:'receipt',request,id:m.id,result}, () => resolve()); } catch { resolve(); }
   });
  }).catch(() => {});
  if (!wait) queue = completed;
 };
 child.on('message', receive);
 child.once('disconnect', disconnected);
 child.once('exit', disconnected);
 lifetime.addEventListener('abort', close,{once:true});
 if (lifetime.aborted) close();
}
export function requestSubmissionRead(request:string,path:string):Promise<string> {
 return new Promise((resolve,reject)=>{
  if (!process.connected || !process.send) return reject(Error('No attached read authority'));
  const id=randomUUID();
  const end = (text?:string, refusal?:unknown) => { clearTimeout(timer);process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error(typeof refusal==='string' && refusal ? refusal : 'Guarded read unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text, m.refusal);};
  const gone=()=>end(); const timer=setTimeout(gone,30000);
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:'read',id,request,path,expiresAt:Date.now()+30000},(error: Error | null)=>{if(error) gone();});
 });
}
export function requestSubmissionResearch(request:string, args:Record<string, unknown>, meta:{task:unknown, worktreeIdentity:string, ownerPid:number}):Promise<string> {
 return new Promise((resolve,reject)=>{
  if (!process.connected || !process.send) return reject(Error('No attached research authority'));
  const id=randomUUID();
  const end = (text?:string, refusal?:unknown) => { process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error(typeof refusal==='string' && refusal ? refusal : 'Guarded research unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text, m.refusal);};
  const gone=()=>end();
  // The attached Fleet UI owns the budget. The model host has no separate timer.
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:'spawn_research',id,request,arguments:args,...meta},(error: Error | null)=>{if(error) gone();});
 });
}
export function requestSubmissionDispatch(request:string, args:Record<string, unknown>, meta:{task:unknown, worktreeIdentity:string, ownerPid:number}, tool:SubmissionDispatchTool = 'dispatch_agent'):Promise<string> {
 return new Promise((resolve,reject)=>{
  if (!process.connected || !process.send) return reject(Error('No attached dispatch authority'));
  const id=randomUUID();
  const end = (text?:string, refusal?:unknown) => { process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error(typeof refusal==='string' && refusal ? refusal : 'Guarded dispatch unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text, m.refusal);};
  const gone=()=>end();
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:tool,id,request,arguments:args,...meta},(error: Error | null)=>{if(error) gone();});
 });
}
export function requestSubmissionTool(request:string, name:string, args:Record<string, unknown>):Promise<SubmissionToolOutcome> {
 return new Promise((resolve,reject)=>{
  if (!process.connected || !process.send) return reject(Error('No attached tool authority'));
  const id=randomUUID();
  const end = (result?:SubmissionToolOutcome) => { process.off('message', receive);process.off('disconnect', gone); if(result && Array.isArray(result.content)) resolve(result);else reject(Error('Guarded tool unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.result);};
  const gone=()=>end();
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:'tool',id,request,name,arguments:args},(error: Error | null)=>{if(error) gone();});
 });
}
