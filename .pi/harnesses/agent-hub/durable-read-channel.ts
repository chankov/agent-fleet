import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';

// An inherited IPC channel, not a named socket or persisted token. One child
// per submission: knowing the request id cannot create another connection.
export function serveSubmissionRead(child: ChildProcess, request: string, read: (path:string, expiresAt:number)=>Promise<string>, lifetime: AbortSignal) {
 let queue = Promise.resolve();
 const close = () => { child.off('message', receive); if (child.connected) child.disconnect(); };
 const receive = async (m:any) => {
  if (!m || m.type !== 'read' || m.request !== request || typeof m.id !== 'string' || typeof m.path !== 'string' || !Number.isSafeInteger(m.expiresAt) || lifetime.aborted) return;
  const expiresAt=Math.min(m.expiresAt, Date.now()+30000);
  queue = queue.then(async () => {
  if (!child.connected || lifetime.aborted) return;
  let text:string|undefined;
  try { if(Date.now()<expiresAt) text = await read(m.path,expiresAt); } catch { /* Return no paths, exception details or partial output. */ }
  if (child.connected && !lifetime.aborted) child.send({type:'receipt',request,id:m.id,text}, ()=>{});
  }).catch(() => {});
 };
 child.on('message', receive);
 lifetime.addEventListener('abort', close,{once:true});
 child.once('exit',()=>lifetime.removeEventListener('abort', close));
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
  process.send({type:'read',id,request,path,expiresAt:Date.now()+30000},error=>{if(error) gone();});
 });
}
