import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';

export function controlDeadlineTimers(t:TestContext,source:'broker'|'broker-client'|'owners',delays:readonly number[]){
 const schedule=globalThis.setTimeout;
 const timers=new Map<number,{handle:ReturnType<typeof setTimeout>;fire:()=>void}>();
 // Keep socket and worker startup on real time. Only the selected deadline
 // callbacks are held until the fixture has reached the phase being tested.
 const replacement=((fn:(...args:any[])=>void,delay?:number,...args:any[])=>{
  if(delay===undefined||!delays.includes(delay)||!new Error().stack?.includes(`/file-discovery/${source}.ts:`)){
   return schedule(fn,delay,...args);
  }
  assert.ok(!timers.has(delay),`Unexpected second ${source} timer at ${delay} ms`);
  const handle=schedule(()=>{},delay).unref();
  timers.set(delay,{handle,fire:()=>fn(...args)});
  return handle;
 }) as typeof setTimeout;
 const mock=t.mock.method(globalThis,'setTimeout',replacement);
 return {
  expire(delay:number){
   const timer=timers.get(delay);
   assert.ok(timer,`Missing ${source} timer at ${delay} ms`);
   timers.delete(delay);
   clearTimeout(timer.handle);
   timer.fire();
  },
  restore(){
   mock.mock.restore();
   for(const timer of timers.values())clearTimeout(timer.handle);
  },
 };
}
