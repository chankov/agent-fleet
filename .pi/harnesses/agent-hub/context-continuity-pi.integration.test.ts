import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {spawnPiAgent} from "./spawn.ts";
import {chmodSync} from "node:fs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
import {resolvePiTestRuntime} from '../../../bin/test/helpers/pi-runtime.js';
const runtimeInfo=resolvePiTestRuntime({root});
const runtime=runtimeInfo.root;
// Pi 1.1 resumes the existing agent run; the later verified contract emits
// before_agent_start for the continuation as well. Effects/restore/replay
// assertions below remain identical for both lifecycle variants.
// Pi 1.1.0 starts custom-message runs (the checkpoint, the continuation) without before_agent_start.
const expectedAgentStarts=(userRuns:number,customRuns=1)=>userRuns+(runtimeInfo.version==='1.1.0'?0:customRuns);

// Real CLI, real compaction implementation, fake inference only. No custom summary
// hook: the fake provider must also service Pi's actual summary request.
const fixture = String.raw`
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
const record = (x: any) => appendFileSync(process.env.D7_EVENTS!, JSON.stringify(x) + "\n");
let calls = 0, episodes = 0, taskStep = 0;
let pressureAbort = false;
let recoveryContext: any;
const hub = process.env.D7_HUB === "1";
const explicit = process.env.D7_EXPLICIT === "1";
const native = process.env.D7_NATIVE === "1";
const readOnly = process.env.D7_READ_ONLY === "1";
const taskReset = process.env.D7_TASK_RESET === "1";
const semantic = process.env.D7_SEMANTIC === "1";
export default function(pi: any) {
  pi.on("session_compact", (e: any) => { record({event:"restored", result:e.compactionEntry}); });
  pi.on("before_agent_start", () => record({event:"before_agent_start"}));
  pi.on("message_end", (e:any)=>{if(e.message.role==="assistant")record({event:"assistant_end",stop:e.message.stopReason});});
  pi.on("session_before_compact", (_event: any, ctx: any) => {
    if (process.env.D7_CANCEL === "2") { record({event:"cancelled_during_compact"}); ctx.abort(); return {cancel:true}; }
  });
  pi.on("tool_result", (e: any) => record({event:"tool_result", name:e.toolName, error:e.isError,...(taskReset?{status:e.details?.status,reason:e.details?.reason}: {})}));
  pi.on("turn_end", (_event: any, ctx: any) => {
    if (!hub && !native && calls === 2 && !pressureAbort) { pressureAbort = true; record({event:"pressure_abort"}); ctx.abort(); }
  });
  pi.on("agent_settled", async (event: any, ctx: any) => {
    record({event:"settled", aborted:event.aborted});
    if (hub || native || episodes++ || (event.aborted && !pressureAbort)) return;
    if (process.env.D7_CANCEL === "1") { record({event:"cancelled"}); return; }
    recoveryContext = ctx;
    record({event:"compact_start"});
    const ok = await new Promise<boolean>(resolve => ctx.compact({
      customInstructions: "Preserve the write-once result and next allowed step.",
      onComplete: () => {record({event:"compact_complete"}); resolve(true);},
      onError: (e: any) => {record({event:"compact_error", error:String(e)}); resolve(false);}
    }));
    if (!ok) return;
    record({event:"continuation"});
    pi.sendMessage({customType:"d7-continuation",content:"Continue the same permitted task; do not repeat the write.",display:false}, {triggerTurn:true});
  });
  pi.registerProvider("d7-fixture", {
    name:"d7-fixture", baseUrl:"http://127.0.0.1", apiKey:"fixture", api:"d7-api",
    models:[{id:"m",name:"m",reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:semantic?272000:64000,maxTokens:semantic?128000:2000}],
    streamSimple(model: any, ctx: any, options: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const inbound = JSON.stringify(ctx.messages);
        // Pi can emit session_before_compact even when another listener cancels it.
        const summary = ctx.messages[0]?.role === "system" && ctx.messages[0].content.startsWith("You are a context summarization assistant");
        if(taskReset && !summary)taskStep++;
        record({event:"provider", call:++calls, summary, active:pi.getActiveTools(), hasCheckpoint:inbound.includes("Checkpoint fact 157"), hasResult:inbound.includes("write-once"), compactionToolAvailable:pi.getActiveTools().includes("request_compaction"), continuation:inbound.includes("Continue the same permitted task") || inbound.includes("Continue the same authorized task") || inbound.includes("Continue the same authorized physical attempt")});
        const msg: any = {role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,usage:{input:semantic?166000:hub || native ? (explicit?1000:Number(process.env.D7_PRESSURE_TOKENS??45000)):20000,output:20,cacheRead:0,cacheWrite:0,totalTokens:semantic?166020:hub || native ? (explicit?1020:Number(process.env.D7_PRESSURE_TOKENS??45000)+20):20020,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:Date.now()};
        stream.push({type:"start",partial:msg});
        if (summary && process.env.D7_CANCEL === "3") {
          record({event:"cancelled_inflight"});
          recoveryContext.abort();
          msg.stopReason="aborted"; msg.errorMessage="operator cancellation fixture";
          stream.push({type:"aborted",reason:"aborted",error:msg}); stream.end(); return;
        }
        if(process.env.D7_BAD_CHECKPOINT==="1" && !summary && calls===2){
          const text="Checkpoint fact 157";
          msg.content.push({type:"text",text});
          stream.push({type:"text_start",contentIndex:0,partial:msg});
          stream.push({type:"text_delta",contentIndex:0,delta:text,partial:msg});
          stream.push({type:"text_end",contentIndex:0,content:text,partial:msg});
          const tc={type:"toolCall",id:"forbidden",name:"bash",arguments:{command:"echo duplicate >> effect.txt"}};
          msg.content.push(tc);msg.stopReason="toolUse";
          stream.push({type:"toolcall_start",contentIndex:1,partial:msg});
          stream.push({type:"toolcall_end",contentIndex:1,toolCall:tc,partial:msg});
        } else if(semantic && !summary && calls<=2){
          const tc={type:"toolCall",id:"semantic-read-"+calls,name:"read",arguments:{path:calls===1?"large-a.md":"large-b.md",offset:1,limit:1000}};
          msg.content.push(tc);msg.stopReason="toolUse";stream.push({type:"toolcall_start",contentIndex:0,partial:msg});stream.push({type:"toolcall_end",contentIndex:0,toolCall:tc,partial:msg});
        } else if (taskReset && !summary && [1,3,4,5,6].includes(taskStep)) {
          const tc = taskStep === 3 ? {type:"toolCall",id:"reset-task",name:"set_risk_scope",arguments:{risk:"low",scope:"read-only",reason:"User switched from preliminary read to explicit compaction smoke test"}}
            : taskStep === 5 ? {type:"toolCall",id:"reset-compact",name:"request_compaction",arguments:{reason:"Current user requested compact",continuationPrompt:"Read package.json then return D7_TASK_RESET_FINISHED. Do not repeat reads."}}
            : {type:"toolCall",id:"reset-read-"+taskStep,name:"read",arguments:{path:taskStep===6?"package.json":"README.md"}};
          msg.content.push(tc);msg.stopReason="toolUse";
          stream.push({type:"toolcall_start",contentIndex:0,partial:msg});stream.push({type:"toolcall_end",contentIndex:0,toolCall:tc,partial:msg});
        } else if (calls === 1 || (explicit && calls === 2 && !summary && !taskReset)) {
          const tc = calls === 1 ? (readOnly ? {type:"toolCall",id:"read-once",name:"read",arguments:{path:"large.txt"}} : {type:"toolCall",id:"write-once",name:"bash",arguments:{command:"printf 'write-once\\n' >> effect.txt; printf '%05000d\\n' 0"}}) : {type:"toolCall",id:"explicit-compact",name:"request_compaction",arguments:{reason:"Operator requested compact",continuationPrompt:"Return D7_FINAL without repeating the effect."}};
          msg.content.push(tc); msg.stopReason="toolUse";
          stream.push({type:"toolcall_start",contentIndex:0,partial:msg});
          stream.push({type:"toolcall_end",contentIndex:0,toolCall:tc,partial:msg});
        } else {
          const text = taskReset && !summary ? (taskStep===2?"D7_TASK_A_FINISHED":"D7_TASK_RESET_FINISHED") : summary ? "## Goal\nComplete fixture task.\n## Progress\nwrite-once tool result persisted; do not repeat it.\n## Next Steps\nReturn D7_FINAL." : calls === 2 ? "D7_BOUNDARY " + "history ".repeat(4000) : "D7_FINAL";
          msg.content.push({type:"text",text});
          stream.push({type:"text_start",contentIndex:0,partial:msg});
          stream.push({type:"text_delta",contentIndex:0,delta:text,partial:msg});
          stream.push({type:"text_end",contentIndex:0,content:text,partial:msg});
        }
        stream.push({type:"done",reason:msg.stopReason,message:msg}); stream.end();
      }); return stream;
    }
  });
}
`;

async function run(cancel: boolean | "during" | "inflight", hub=false, explicit=false, native=false, readOnly=false, localOnly=false, smallSession=false, semantic=false, pressureTokens=45000, checkpointCase?: "tool-attempt" | "threshold") {
  assert.ok(existsSync(join(runtime, "dist/cli.js")), `Pi runtime missing: ${runtime}`);
  assert.equal(JSON.parse(readFileSync(join(runtime, "package.json"), "utf8")).version, runtimeInfo.version, 'SDK metadata must stay unchanged during the fixture');
  const dir = mkdtempSync(join(tmpdir(), "d7-contract-"));
  try {
    mkdirSync(join(dir, "agent"));
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    writeFileSync(join(dir, "probe.ts"), fixture);
    if(semantic){
      mkdirSync(join(dir,".ai"));writeFileSync(join(dir,".ai/agent-fleet.json"),JSON.stringify({features:{system1:true}}));
      writeFileSync(join(dir,".ai/system1.json"),JSON.stringify({version:2,mode:"auto",provider:"typesafe",model:"jev-1.13.0",apiKeyEnv:"TYPESAFE_API_KEY",consumers:{contextCompaction:{mode:"automatic",remoteContextApproved:true,earlyOpportunityPercent:60,limits:{timeoutMs:1000,maxStateBytes:8192}}}}));
    }
    if(semantic){writeFileSync(join(dir,"large-a.md"),"Architecture and allowed runtime recovery.\n".repeat(1200));writeFileSync(join(dir,"large-b.md"),"Evidence, permissions and context continuity.\n".repeat(1100));}
    writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({compaction:{enabled:checkpointCase==="threshold",...(smallSession || semantic?{}:{keepRecentTokens:100,reserveTokens:checkpointCase==="threshold"?18000:2000})}}));
    // Exercise the npm-bin symlink to the same bundled entry used by `pi`,
    // not only the direct unbundled CLI path that hid the compatibility bug.
    const bundled=join(runtime,"dist/bundle/cli.js");assert.ok(existsSync(bundled));
    const launcher=join(dir,"pi");symlinkSync(bundled,launcher);
    const result = spawnSync(launcher, [ "--mode","json","-p","--no-extensions",...(hub ? ["-e",join(root,".pi/harnesses/agent-hub/index.ts"),"--solo"] : []),...(explicit ? ["-e",join(root,".pi/extensions/compact-and-continue/index.ts")] : []),...(localOnly ? ["-e",join(root,".pi/harnesses/agent-hub/context-continuity-child.ts")] : []),"--session-dir",join(dir,"sessions"),"-e",join(dir,"probe.ts"),"--model","d7-fixture/m",explicit ? "Complete write-once fixture, then use request_compaction and continue." : "Complete write-once fixture."], {
      cwd:dir, timeout:20000, encoding:"utf8", maxBuffer:4*1024*1024,
      env:{PATH:process.env.PATH!, TMPDIR:tmpdir(), HOME:dir, PI_CODING_AGENT_DIR:join(dir,"agent"), PI_OFFLINE:"1", AGENT_SKILLS_NO_UPDATE_CHECK:"1", D7_EVENTS:join(dir,"events.jsonl"), D7_PRESSURE_TOKENS:String(pressureTokens), D7_HUB:hub?"1":"0",D7_SEMANTIC:semantic?"1":"0",...(semantic?{TYPESAFE_API_KEY:"synthetic-offline-only",AGENT_HUB_TASK_TRIAGE_FAKE:"context-safe",AGENT_HUB_CONTEXT_FAKE_DELAY_MS:"100",AGENT_HUB_TASK_TRIAGE_FAKE_RECORD:join(dir,"fake-calls.jsonl")} : {}), D7_NATIVE:localOnly?"1":"0", D7_EXPLICIT:explicit?"1":"0", D7_CANCEL:cancel === "inflight" ? "3" : cancel === "during" ? "2" : cancel?"1":"0", NODE_OPTIONS:`--import=${join(root,"bin/test/helpers/system1-no-network.js")}`},
    });
    let effectiveResult=result;
    if(native) {
     mkdirSync(join(dir,"bin"));writeFileSync(join(dir,"bin/pi"),`#!/bin/sh\nexec ${JSON.stringify(launcher)} -e ${JSON.stringify(join(dir,"probe.ts"))} "$@"\n`);chmodSync(join(dir,"bin/pi"),0o700);
     // Reset first probe effects; native physical spawn owns the actual acceptance run.
     rmSync(join(dir,"events.jsonl"),{force:true});rmSync(join(dir,"effect.txt"),{force:true});
     if(readOnly)writeFileSync(join(dir,"large.txt"),"write-once ".repeat(500));
     const nativeResult=await spawnPiAgent({model:"d7-fixture/m",tools:readOnly?"read":"bash",thinking:"off",sessionFile:join(dir,"native.jsonl"),prompt:"Complete write-once fixture.",cwd:dir,turnDeadlineMs:20000,env:{PATH:`${join(dir,"bin")}:${process.env.PATH}`,TMPDIR:tmpdir(),HOME:dir,PI_CODING_AGENT_DIR:join(dir,"agent"),PI_OFFLINE:"1",D7_EVENTS:join(dir,"events.jsonl"),D7_PRESSURE_TOKENS:String(pressureTokens),D7_NATIVE:"1",D7_BAD_CHECKPOINT:checkpointCase==="tool-attempt"?"1":"0",D7_READ_ONLY:readOnly?"1":"0",D7_CANCEL:"0",NODE_OPTIONS:`--import=${join(root,"bin/test/helpers/system1-no-network.js")}`}});
     effectiveResult={...result,stdout:nativeResult.output,stderr:nativeResult.stderr,status:nativeResult.exitCode,error:nativeResult.assistantError?new Error(nativeResult.assistantError):undefined};
    }
    const events = existsSync(join(dir,"events.jsonl")) ? readFileSync(join(dir,"events.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)) : [];
    const effect = existsSync(join(dir,"effect.txt")) ? readFileSync(join(dir,"effect.txt"),"utf8") : "";
    const runtimeEntries=existsSync(join(dir,"sessions")) ? (await import("node:fs")).readdirSync(join(dir,"sessions")).filter(name=>name.endsWith(".jsonl")).flatMap(name=>readFileSync(join(dir,"sessions",name),"utf8").trim().split("\n").map(line=>JSON.parse(line))) : [];
    const fakeCalls=existsSync(join(dir,"fake-calls.jsonl"))?readFileSync(join(dir,"fake-calls.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)):[];
    return {result:effectiveResult, events, effect, runtimeEntries, fakeCalls};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

test("Project Pi real -p CLI compacts, restores and continues exactly once", async () => {
  const {result,events,effect} = await run(false);
  assert.equal(result.error, undefined, JSON.stringify({events,stderr:result.stderr,error:String(result.error)}));
  assert.equal(result.status,0,result.stderr);
  assert.equal(effect,"write-once\n");
  assert.equal(events.filter(e=>e.event==="tool_result" && !e.error).length,1);
  assert.equal(events.filter(e=>e.event==="compact_complete").length,1,JSON.stringify(events));
  assert.equal(events.filter(e=>e.event==="restored").length,1);
  assert.equal(events.filter(e=>e.event==="provider" && e.summary).length,1,JSON.stringify(events));
  assert.equal(events.filter(e=>e.event==="continuation").length,1);
  assert.equal(events.filter(e=>e.event==="provider" && e.continuation).length,1);
  assert.equal(events.filter(e=>e.event==="provider" && e.continuation && e.hasResult).length,1);
  assert.match(result.stdout,/D7_FINAL/);
});

test("operator cancellation during real summary inference never continues", async () => {
  const {result,events,effect} = await run("inflight");
  assert.equal(result.error,undefined,JSON.stringify({events,error:String(result.error),stderr:result.stderr}));
  assert.equal(effect,"write-once\n");
  assert.equal(events.filter(e=>e.event==="cancelled_inflight").length,1);
  assert.equal(events.filter(e=>e.event==="compact_complete").length,0,JSON.stringify(events));
  assert.equal(events.filter(e=>e.event==="continuation").length,0);
});

test("cancellation at real compaction boundary never continues", async () => {
  const {result,events,effect} = await run("during");
  assert.equal(result.error,undefined,JSON.stringify({events,error:String(result.error),stderr:result.stderr}));
  assert.equal(effect,"write-once\n");
  assert.equal(events.filter(e=>e.event==="cancelled_during_compact").length,1);
  assert.equal(events.filter(e=>e.event==="compact_complete").length,0);
  assert.equal(events.filter(e=>e.event==="continuation").length,0);
});

test("cancelled eligibility never sends a continuation", async () => {
  const {result,events,effect} = await run(true);
  assert.equal(result.error,undefined,result.stderr);
  assert.equal(result.status,0,result.stderr);
  assert.equal(effect,"write-once\n");
  assert.equal(events.filter(e=>e.event==="continuation").length,0);
  assert.equal(events.filter(e=>e.event==="cancelled").length,1);
});

test("native physical spawn adapter compacts and continues write-once in the same attempt", async()=>{
 const {result,events,effect}=await run(false,false,false,true);
 assert.equal(result.error,undefined,JSON.stringify({events,error:String(result.error),stderr:result.stderr}));
 assert.equal(result.status,0,result.stderr);assert.equal(effect,"write-once\n");
 assert.equal(events.filter(e=>e.event==="restored").length,1,JSON.stringify(events));
 assert.equal(events.filter(e=>e.event==="provider" && e.continuation).length,1,JSON.stringify(events));
 // One checkpoint turn before the compaction, one continuation after it.
 assert.equal(events.filter(e=>e.event==="before_agent_start").length,expectedAgentStarts(1,2));
 assert.match(result.stdout,/D7_FINAL/);
});

test("read-only research/nested physical surface uses shared adapter and own model window", async()=>{
 const {result,events,effect}=await run(false,false,false,true,true);
 assert.equal(result.error,undefined,JSON.stringify({events,error:String(result.error),stderr:result.stderr}));
 assert.equal(result.status,0,result.stderr);assert.equal(effect,"");
 assert.equal(events.filter(e=>e.event==="tool_result" && e.name==="read").length,1);
 assert.equal(events.filter(e=>e.event==="restored").length,1);
 assert.equal(events.filter(e=>e.event==="provider" && e.continuation).length,1);
 assert.match(result.stdout,/D7_FINAL/);
});

test("local deterministic child recovery works with no parent context channel or System1", async()=>{
 const {result,events,effect}=await run(false,false,false,false,false,true);
 assert.equal(result.error,undefined,JSON.stringify({events,error:String(result.error),stderr:result.stderr}));
 assert.equal(result.status,0,result.stderr);assert.equal(effect,"write-once\n");
 assert.equal(events.filter(e=>e.event==="restored").length,1);
 assert.equal(events.filter(e=>e.event==="provider" && e.continuation).length,1);
 assert.match(result.stdout,/D7_FINAL/);
});

// The Hub never compacts its own Pi transcript (Durable compacts the request history), so only a child is checked.
for(const owner of ["child"])test(`real ${owner} cancellation at compaction boundary never auto-continues`,async()=>{
 const {result,events,effect}=await run("during",owner==="hub",false,false,false,owner==="child");
 assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stderr);
 assert.equal(effect,"write-once\n");
 assert.equal(events.filter(e=>e.event==="restored").length,0);
 assert.equal(events.filter(e=>e.event==="provider" && e.continuation).length,0);
 assert.equal(events.filter(e=>e.event==="cancelled_during_compact").length,1);
});

test("native checkpoint with text and a forbidden call compacts once before resuming with the same tools", async () => {
 const {result,events,effect}=await run(false,false,false,true,false,false,false,false,45000,"tool-attempt");
 const requests=events.filter(e=>e.event==="provider");
 assert.equal(result.status,0,JSON.stringify({events,stderr:result.stderr}));
 assert.equal(effect,"write-once\n");
 assert.deepEqual(requests.map(e=>e.summary),[false,false,true,false],JSON.stringify(requests));
 assert.deepEqual(requests[1].active,[]);
 assert.ok(requests[2].hasCheckpoint || requests[3].hasCheckpoint, "checkpoint text reaches the summary or the retained history");
 assert.deepEqual(requests[3].active,requests[0].active);
 assert.equal(requests[3].continuation,true);
 assert.equal(events.filter(e=>e.event==="restored").length,1);
 assert.match(result.stdout,/D7_FINAL/);
});

test("Pi threshold competing with Fleet recovery yields one summary and one continuation", async () => {
 const {result,events,effect}=await run(false,false,false,true,false,false,false,false,45000,"threshold");
 const requests=events.filter(e=>e.event==="provider");
 assert.equal(result.status,0,JSON.stringify({events,stderr:result.stderr}));
 assert.equal(effect,"write-once\n");
 const restored=events.filter(e=>e.event==="restored");
 assert.equal(restored.length,1);
 // A split turn can require separate history and turn-prefix inference for one saved summary.
 const split=restored[0].result.summary.includes("**Turn Context (split turn):**");
 const summaries=requests.filter(e=>e.summary).length;
 assert.ok(summaries===1 || (split && summaries===2),JSON.stringify(requests));
 assert.equal(requests.filter(e=>e.continuation).length,1);
 assert.deepEqual(requests.at(-1).active,requests[0].active);
 assert.match(result.stdout,/D7_FINAL/);
});
