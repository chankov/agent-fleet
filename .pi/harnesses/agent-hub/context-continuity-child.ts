import { createCompactionMonitor } from "./context-compaction-monitor.ts";
import { COMPACTION_MIN_PERCENT, COMPACTION_EARLY_PERCENT, COMPACTION_TARGET_PERCENT, COMPACTION_MAX_PERCENT, compactionRearmed, compactionShortOfTarget } from "../lib/context-compaction-policy.js";
import { watchParent } from "./child-parent-watch.ts";
import type {ExtensionAPI,ExtensionContext} from "@earendil-works/pi-coding-agent";
import {createHash,randomUUID} from "node:crypto";
import {SettingsManager,buildSessionContext} from "@earendil-works/pi-coding-agent";
import {currentPiRuntimeVersion,contextContinuityCompatibility} from "./context-continuity-compat.ts";
import {ContextContinuityCoordinator} from "./context-continuity.ts";
import {CONTEXT_CHANNEL_ENV,parseContextChannel,contextChannelCall} from "./context-continuity-client.ts";
import type {ContextOwnerStatus} from "./context-continuity-owners.ts";
import {estimatePromptTokens} from "./context-window.js";
import {compactionResponseReserve} from "./context-compaction-runtime.ts";
import {contextAssessmentMetadata} from "./context-compaction.ts";
/** Sent once before an automatic compaction of a stopped run. Assistant text reaches the summary in full. */
export const CHECKPOINT_PROMPT = "Context checkpoint before compaction. Do not call tools and do not finish the task in this reply. Write down, as short lines, everything you found or decided so far that the task needs: exact values, lines and names with the file or source each came from, which parts are done and which remain, and your next step. The run continues after the compaction.";

/** Added to a tool result once a run passes 50% and again 60% of its window. */
export const CHECKPOINT_NOTE = "\n\n[Fleet context checkpoint] This run will be compacted soon. In the same reply as your next tool call, also write one short line for every value found or decided so far that the task needs (the exact value with its source): what you write yourself is kept in full. This is not the end of the task: do not stop to report, keep working.";

// Pi 1.10 keeps a fixed 4096-token margin when its ratio margin no longer fits.
// Reserve one modest tool call, capped by the model's own output limit. This
// decision is local to Fleet and never changes the provider's request settings.
const PI_INPUT_MARGIN = 4096;
const TOOL_RESPONSE_ROOM = 1024;
function shortOfOutputRoom(usage:ReturnType<ExtensionContext["getContextUsage"]>, maxTokens?:number) {
 if(usage?.tokens==null || !usage.contextWindow || !maxTokens || maxTokens<0)return false;
 return usage.contextWindow-usage.tokens-PI_INPUT_MARGIN < Math.min(maxTokens,TOOL_RESPONSE_ROOM);
}

/** Trusted common physical-attempt adapter. Never receives System1 credentials. */
export default function contextContinuityChild(pi:ExtensionAPI) {
 watchParent(); // Before any return: it does not depend on context continuity.
 const channel=parseContextChannel(process.env[CONTEXT_CHANNEL_ENV]);
 if(!contextContinuityCompatibility(currentPiRuntimeVersion()).supported)return;
 const assignment=channel??{socket:"",owner:createHash("sha256").update(randomUUID()).digest("hex"),attempt:randomUUID(),token:""};
 const monitor=createCompactionMonitor(event=>{try{pi.appendEntry("agent-fleet-compaction-monitor",event);}catch{}});
 let ctx:ExtensionContext, pending=false,interrupted=false,restored=false,cancelled=false,running=false,armed=true,task="",turn=0;
 // A compaction summary sees each tool result only in its first 2000 characters, so before compacting a
 // run it stopped, the adapter asks for one checkpoint turn in which the model writes its findings down.
 let deferred=false;
 let checkpoint: { tools:string[]; requested:boolean; stopping:boolean } | undefined;
 const finishCheckpoint=()=>{
  if(!checkpoint)return;
  pi.setActiveTools(checkpoint.tools);
  checkpoint=undefined;
 };
 const stopCheckpoint=(context:ExtensionContext)=>{
  if(!checkpoint || checkpoint.stopping)return;
  checkpoint.stopping=true;
  context.abort();
 };
 // An undeclared tool call can still arrive. Never run it, even in a parallel batch.
 pi.on("tool_call",(_event,context)=>{
  if(!checkpoint)return;
  stopCheckpoint(context);
  return {block:true,terminate:true,reason:"Checkpoint accepts text only."};
 });
 // Earlier still, while there is room: past 50% and again past 60% of the window, a note on the tool
 // result asks the model to write its findings down. Results of one step are counted together, since
 // parallel calls can carry a run far past the target before the adapter can stop it.
 const notedLevels=new Set<number>();let stepResultTokens=0;
 // The summary is all the continued run knows of what it already did: keep the findings verbatim.
 let instructions="Preserve the task, every finding, value and line the task asks to report (verbatim, with the file or source it came from), which parts of the work are done and which remain, decisions, scope, permissions and the next allowed step. Do not repeat side effects.";
 // First measured usage after the last compaction: Pi reports none until the next response.
 let compacted:number|null=null,awaitingCompacted=false,ceilingNoticed=false;
 let waitingUser=false;
 const measure=(tokens:number|null|undefined,window:number|null|undefined)=>{
  if(tokens==null || !window)return;
  if(awaitingCompacted){compacted=tokens;awaitingCompacted=false;}
  if(!armed && compactionRearmed(compacted,tokens,window))armed=true;
 };
 const status:ContextOwnerStatus={phase:"running",episode:0,tokens:null,window:null,cacheRead:null,cacheWrite:null,input:null,output:null};
 const publish=async(phase:ContextOwnerStatus["phase"],usage=ctx?.getContextUsage())=>{status.phase=phase;status.tokens=usage?.tokens??null;status.window=usage?.contextWindow??ctx?.model?.contextWindow??null;if(!channel)return {status:"unavailable"};return await contextChannelCall(channel,"context_status",status);};
 const coordinator=new ContextContinuityCoordinator({
  identity:()=>({session:ctx.sessionManager.getSessionId(),task:assignment.owner,revision:1,owner:assignment.owner,attempt:1}),
  eligibility:()=>({active:interrupted,cancelled,completed:!interrupted,waitingUser,budgetBlocked:false}),
  compact:customInstructions=>new Promise<void>((resolve,reject)=>{monitor.record("started",ctx.getContextUsage());ctx.compact({customInstructions,onComplete:()=>resolve(),onError:reject});}),
  restore:async()=>{return restored;},
  replayUser:()=>false,
  continueTask:()=>{monitor.record("continuation_requested",ctx.getContextUsage());status.phase="continued";pi.sendMessage({customType:"agent-fleet-context-continuation",content:"Continue the same authorized physical attempt after compaction. The values you wrote down before it are in the summary: use them without checking them again. Do not repeat completed effects or open a new task.",display:false},{triggerTurn:true});},
 });
 pi.on("session_start",async(_event,context)=>{ctx=context;await publish("running");});
 pi.on("input",event=>{
  if(event.source==="extension")return;
  task=event.text;
  waitingUser=false;
  // A standalone session can receive new human work after a cancelled attempt.
  // Never let an extension continuation clear the cancellation fence.
  if(cancelled && !running){
   cancelled=false;
   interrupted=false;
   pending=false;
   deferred=false;
  }
 });
 pi.on("tool_execution_start",(event:any)=>{if(event.toolName==="ask_user")waitingUser=true;});
 pi.on("tool_result",(event:any)=>{if(event.toolName==="ask_user" && !event.isError)waitingUser=false;});
 pi.on("tool_result",(event:any,context:ExtensionContext)=>{
  ctx=context;if(checkpoint)return;
  const usage=ctx.getContextUsage();const window=usage?.contextWindow??ctx.model?.contextWindow;
  if(usage?.tokens==null || !window)return;
  stepResultTokens+=estimatePromptTokens(JSON.stringify(event.content??[]));
  const percent=(usage.tokens+stepResultTokens)/window*100;
  const level=percent>=COMPACTION_EARLY_PERCENT?COMPACTION_EARLY_PERCENT:percent>=COMPACTION_MIN_PERCENT?COMPACTION_MIN_PERCENT:0;
  if(!level || notedLevels.has(level))return;
  notedLevels.add(COMPACTION_MIN_PERCENT);notedLevels.add(level);monitor.record("checkpoint_note",usage);
  return {content:[...(Array.isArray(event.content)?event.content:[]),{type:"text",text:CHECKPOINT_NOTE}]};
 });
 pi.on("message_end",async(event,context)=>{
  ctx=context;
  if(event.message.role==="assistant"){
   if(checkpoint && event.message.content.some(block=>block.type==="toolCall"))stopCheckpoint(ctx);
   stepResultTokens=0;
   const usage=event.message.usage;
   if(usage){
    status.input=usage.input;status.output=usage.output;
    status.cacheRead=usage.cacheRead;status.cacheWrite=usage.cacheWrite;
   }
   return;
  }
  if(event.message.role!=="toolResult" || checkpoint || cancelled)return;
  const usage=ctx.getContextUsage();const window=usage?.contextWindow??ctx.model?.contextWindow;
  if(usage?.tokens==null || !window)return;
  const projected=usage.tokens+estimatePromptTokens(JSON.stringify(event.message.content));
  measure(usage.tokens,window);
  if(projected/window<COMPACTION_EARLY_PERCENT/100)armed=true;
  if(armed && projected/window>=COMPACTION_TARGET_PERCENT/100){pending=true;interrupted=true;await publish("pending");ctx.abort();}
 });
 pi.on("context",(_event,context)=>{ctx=context;
  if(cancelled || (interrupted && restored && !pending)){ctx.abort();return;}
  const usage=ctx.getContextUsage();
  const lowRoom=shortOfOutputRoom(usage,ctx.model?.maxTokens);
  if(checkpoint){
   if(checkpoint.requested || lowRoom || (usage?.percent??0)>=COMPACTION_MAX_PERCENT)stopCheckpoint(ctx);
   checkpoint.requested=true;
   return;
  }
  if(lowRoom && !running){
   measure(usage?.tokens,usage?.contextWindow);
   if(!armed){
    // Compacting the same retained history again cannot buy a useful reply.
    monitor.record("ceiling_blocked",usage);
    ctx.abort();
    return;
   }
   pending=true;
  }
  if((usage?.percent??0)>=COMPACTION_MAX_PERCENT && !pending && !running){
   const window=usage?.contextWindow??ctx.model?.contextWindow;measure(usage?.tokens,window);
   if(armed)pending=true;
   // A compacted baseline between target and ceiling re-arms by growth instead.
   else if(compactionShortOfTarget(compacted,window)){if(!ceilingNoticed){ceilingNoticed=true;monitor.record("ceiling_exceeded",usage);}}
   else {monitor.record("ceiling_blocked",usage);ctx.abort();return;}
  }
  if(pending){interrupted=true;ctx.abort();}});
 // Give Fleet one opportunity to summarize at settle. A second threshold or any
 // overflow belongs to Pi. Only a session_compact event proves the history changed.
 pi.on("session_before_compact",(event)=>{
  if(event.reason!=="threshold" || !pending || !interrupted || running || cancelled || waitingUser || deferred)return;
  deferred=true;
  monitor.record("native_deferred",ctx.getContextUsage());
  return {cancel:true};
 });
 pi.on("session_compact",async(_event,context)=>{
  ctx=context;
  finishCheckpoint();
  deferred=false;
  notedLevels.clear();
  stepResultTokens=0;
  restored=true;
  monitor.record("restored",ctx.getContextUsage());
  armed=false;pending=false;compacted=null;awaitingCompacted=true;ceilingNoticed=false;
  await publish("recovered");
 });
 pi.on("turn_end",async(_event,context)=>{
  ctx=context;turn++;const usage=ctx.getContextUsage();monitor.observe(usage);const tokens=usage?.tokens??null,window=usage?.contextWindow??ctx.model?.contextWindow??null;
  measure(tokens,window);
  if(tokens!==null && window && tokens/window>=COMPACTION_TARGET_PERCENT/100 && armed)pending=true;
  const result=await publish(pending?"pending":"running",usage);
  const directive=result?.directive;
  if(directive?.type==="compact" && directive.owner===assignment.owner && directive.attempt===assignment.attempt && directive.episode===status.episode && status.phase==="pending" && !cancelled)pending=true;
  if(!channel || waitingUser || pending || tokens===null || window===null || tokens/window<COMPACTION_MIN_PERCENT/100 || tokens/window>=COMPACTION_TARGET_PERCENT/100 || cancelled)return;
  const settings=SettingsManager.create(ctx.cwd).getCompactionSettings(ctx.model),keep=settings.keepRecentTokens;
  const responseTokens=compactionResponseReserve(settings,ctx.model?.maxTokens);
  if(compacted!==null && tokens<=compacted+keep)return;
  const reply=await contextChannelCall(channel,"context_assessment",{identity:ctx.sessionManager.getSessionId(),task:"Continue the owned task; task bodies, artifacts and tool output are not exported by the child adapter.",revision:1,turn,tokens,window,historyTokens:estimatePromptTokens(JSON.stringify(buildSessionContext(ctx.sessionManager.getBranch()).messages)),keepRecentTokens:keep,responseTokens,unsafe:false});
  try{pi.appendEntry("agent-fleet-context-assessment",contextAssessmentMetadata(reply.assessment,{tokens,window,responseTokens,turn}));}catch{}
  if(reply.owner===assignment.owner && reply.attempt===assignment.attempt && reply.assessment?.compact===true && typeof reply.assessment.instructions==="string" && reply.assessment.instructions.length<2048){pending=true;instructions=reply.assessment.instructions;}
 });
 pi.on("agent_settled",async(event,context)=>{
  ctx=context;
  if(event.aborted && (!interrupted || (checkpoint && !checkpoint.stopping))){
   finishCheckpoint();
   pending=false;
   cancelled=true;
   interrupted=false;
   coordinator.fence();
   await publish("cancelled");
   return;
  }
  // Pi compacted the history on its own after this adapter stopped the run for compaction (its
  // threshold can fall right behind ours): the history is compacted already, so only the
  // continuation is missing. Without it a print-mode child ends on the aborted request.
  if(interrupted && restored && !pending && !running && !cancelled){
   const capsule=coordinator.request("Continue current permitted step without replaying effects");status.episode=capsule.episode;
   monitor.record("native_compaction",ctx.getContextUsage());
   const ok=await coordinator.nativeCompacted();if(!ok)monitor.record("failed",ctx.getContextUsage());
   await publish(ok?"continued":"failed");interrupted=false;return;
  }
  if(!pending || running || cancelled)return;
  // The checkpoint turn: the model writes down what the summary would otherwise lose, then compaction runs.
  // A checkpoint turn needs room: past the ceiling (parallel tool results can jump far beyond the
  // target in one step) the history is compacted at once.
  const usage=ctx.getContextUsage();
  const roomForCheckpoint=usage?.percent!=null && usage.percent<COMPACTION_MAX_PERCENT
   && !shortOfOutputRoom(usage,ctx.model?.maxTokens);
  if(interrupted && !checkpoint && !roomForCheckpoint)monitor.record("checkpoint_skipped",ctx.getContextUsage());
  if(interrupted && !checkpoint && roomForCheckpoint){
   checkpoint={tools:pi.getActiveTools(),requested:false,stopping:false};
   try {
    pi.setActiveTools([]);
    monitor.record("checkpoint_requested",usage);
    pi.sendMessage({customType:"agent-fleet-context-checkpoint",content:CHECKPOINT_PROMPT,display:false},{triggerTurn:true});
    return;
   } catch {
    // Don't leave the child without its tools if scheduling the checkpoint failed.
    monitor.record("checkpoint_skipped",usage);
   }
  }
  finishCheckpoint();
  running=true;pending=false;restored=false;armed=false;
  const capsule=coordinator.request("Continue current permitted step without replaying effects");status.episode=capsule.episode;
  await publish("compacting");
  const ok=await coordinator.run(instructions);
  running=false;
  if(!ok){
   cancelled=true;
   monitor.record("failed",ctx.getContextUsage());
   coordinator.fence();
  }
  await publish(ok?(interrupted?"continued":"recovered"):"failed");
  interrupted=false;
 });
}
