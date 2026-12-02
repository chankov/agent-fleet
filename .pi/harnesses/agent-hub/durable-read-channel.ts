import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';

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
export type SubmissionDispatchTool = 'dispatch_agent' | 'set_task_tier' | keyof typeof peerArguments;
export interface ResearchRequestOwner { task: unknown; worktreeIdentity: string; ownerPid: number }
// Fleet may run a primary model and one fallback, each with its own deadline.
// Leave time for startup and cleanup before expiring this transport lease.
function researchLeaseMs(fleetRunMs: number): number {
 if (!Number.isSafeInteger(fleetRunMs) || fleetRunMs <= 0 || 2 * fleetRunMs + 60_000 > 0x7fff_ffff) throw Error('Invalid Fleet research deadline');
 return 2 * fleetRunMs + 60_000;
}
export function serveSubmissionRead(child: ChildProcess, request: string, read: (path:string, expiresAt:number)=>Promise<string>, lifetime: AbortSignal, research?: (args:Record<string, unknown>, expiresAt:number, meta:ResearchRequestOwner, signal:AbortSignal)=>Promise<string>, fleetRunMs?: number, dispatch?: (args:Record<string, unknown>, expiresAt:number, meta:ResearchRequestOwner, signal:AbortSignal, tool:SubmissionDispatchTool)=>Promise<string>) {
 const researchCap = research && fleetRunMs !== undefined ? researchLeaseMs(fleetRunMs) : undefined;
 let queue = Promise.resolve();
 // Only dispatches explicitly opted into Fleet's parallel admission may overlap.
 // Ordinary calls remain barriers (including guarded reads and human decisions).
 const parallel = new Set<Promise<void>>();
 // The connection is unique to one live submission. Never re-execute an ID,
 // including a lost receipt or a duplicate with conflicting arguments.
 const researchIds = new Set<string>();
 const dispatchIds = new Set<string>();
 const connection = new AbortController();
 const active = AbortSignal.any([lifetime, connection.signal]);
 const disconnected = () => { connection.abort(); child.off('message', receive); lifetime.removeEventListener('abort', close); };
 const close = () => { disconnected(); if (child.connected) child.disconnect(); };
 const receive = async (m:any) => {
  if (!m || m.request !== request || typeof m.id !== 'string' || (m.expiresAt !== undefined && !Number.isSafeInteger(m.expiresAt)) || active.aborted) return;
  const researchCall = m.type === 'spawn_research';
  const classify = m.type === 'set_task_tier';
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
   try {
    const remaining = expiresAt - Date.now();
    if (remaining > 0) {
     if (researchCall || dispatchCall) {
      const signal = AbortSignal.any([active, AbortSignal.timeout(remaining)]);
      if (peerCall && Object.keys(args!).some(key => !(peerArguments[m.type as keyof typeof peerArguments] as readonly string[]).includes(key))) throw Error('Unexpected peer tool parameter');
      if (classify && Object.keys(args!).some(key => !['tier', 'risk', 'reason'].includes(key))) throw Error('Durable classification cannot change task or scope');
      text = dispatchCall ? await dispatch!(args!, expiresAt, meta, signal, m.type) : await research!(args!, expiresAt, meta, signal);
      if (signal.aborted || Date.now() >= expiresAt) text = undefined;
     } else text = await read(path, expiresAt);
    }
   } catch { /* Return no paths, exception details or partial output. */ }
   if (child.connected && !active.aborted) {
    // Do not retry a possibly settled effect. A failed research reply ends
    // this live channel so the host can reject its pending request.
    if (!researchCall && !dispatchCall) child.send({type:'receipt',request,id,text}, ()=>{});
    else await new Promise<void>(resolve => {
     const sent = (error?: Error | null) => {
      try { if (error) close(); } finally { resolve(); }
     };
     try { child.send({type:'receipt',request,id,text}, sent); }
     catch { sent(Error('Research receipt unavailable')); }
    });
   }
  }).catch(() => {});
  if (concurrent) {
   parallel.add(completed);
   void completed.then(() => parallel.delete(completed));
  } else queue = completed;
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
  const end = (text?:string) => { clearTimeout(timer);process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error('Guarded read unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text);};
  const gone=()=>end(); const timer=setTimeout(gone,30000);
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:'read',id,request,path,expiresAt:Date.now()+30000},(error: Error | null)=>{if(error) gone();});
 });
}
export function requestSubmissionResearch(request:string, args:Record<string, unknown>, meta:{task:unknown, worktreeIdentity:string, ownerPid:number}):Promise<string> {
 return new Promise((resolve,reject)=>{
  if (!process.connected || !process.send) return reject(Error('No attached research authority'));
  const id=randomUUID();
  const end = (text?:string) => { process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error('Guarded research unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text);};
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
  const end = (text?:string) => { process.off('message', receive);process.off('disconnect', gone); if(typeof text==='string') resolve(text);else reject(Error('Guarded dispatch unavailable')); };
  const receive=(m:any)=>{if(m?.type==='receipt' && m.id===id && m.request===request) end(m.text);};
  const gone=()=>end();
  process.on('message',receive);process.once('disconnect',gone);
  process.send({type:tool,id,request,arguments:args,...meta},(error: Error | null)=>{if(error) gone();});
 });
}
