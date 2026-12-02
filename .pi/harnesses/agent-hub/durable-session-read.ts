import { randomUUID } from 'node:crypto';
import { runToolCall } from '@earendil-works/pi-agent-core';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import type { DurableLocalRoleCall } from './durable-local-role-context.ts';

/** Private to a single UI submission. Only its owner can grant the handle;
 * abort the signal on UI detach, session replacement or request completion. */
export function createSubmissionRead(session: AgentSession, lifetime: AbortSignal) {
 return async (path: string) => {
  lifetime.throwIfAborted();
  const agent = session.agent;
  const tools = agent.state.tools.filter(tool => tool.name === 'read');
  if (!session.extensionRunner?.hasHandlers('tool_call') || session.resourceLoader.getExtensions().errors.length || tools.length !== 1 || !agent.beforeToolCall || !agent.afterToolCall) throw Error('Guarded read unavailable');
  const call = { type: 'toolCall' as const, id: randomUUID(), name: 'read', arguments: {path} };
  const outcome = await runToolCall(call, { tools, context: agent.state, signal: lifetime,
   assistantMessage: {role:'assistant',content:[call], api:agent.state.model.api, provider:agent.state.model.provider, model:agent.state.model.id, timestamp:Date.now(), stopReason:'toolUse', usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}},
   beforeToolCall: agent.beforeToolCall, afterToolCall: agent.afterToolCall });
  lifetime.throwIfAborted();
  if (outcome.isError) throw Error('Guarded read denied or unavailable');
  return outcome.result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
 };
}

export interface ResearchBudgetStop {
 reason: 'turn_timeout' | 'tool_timeout';
 dispatchId: string;
 terminationConfirmed: boolean;
}

/** Same live catalog and guards as read. Only the registered spawn_research tool is callable. */
export function createSubmissionResearch(session: AgentSession, lifetime: AbortSignal) {
 return async (args: Record<string, unknown>, owner: DurableLocalRoleCall) => {
  // The SDK entry and the Hub extension load through different module loaders.
  // Carry the owner explicitly across this boundary, not via a second ALS instance.
  if (!owner.admit()) throw Error('Guarded research unavailable');
  const signal = AbortSignal.any([lifetime, owner.signal]);
  signal.throwIfAborted();
  const agent = session.agent;
  const active = agent.state.tools.filter(tool => tool.name === 'spawn_research');
  if (!session.extensionRunner?.hasHandlers('tool_call') || session.resourceLoader.getExtensions().errors.length || active.length !== 1 || !agent.beforeToolCall || !agent.afterToolCall) throw Error('Guarded research unavailable');
  const tool = active[0];
  const tools = [{ ...tool, execute: (...callArgs: Parameters<typeof tool.execute>) => {
   // The SDK's original beforeToolCall hook may await I/O. Validate again
   // before invoking the same registered executor, not a separate route.
   signal.throwIfAborted();
   if (!owner.admit() || !agent.state.tools.includes(tool)) throw Error('Guarded research unavailable');
   return tool.execute(...callArgs);
  } }];
  const call = { type: 'toolCall' as const, id: owner.toolCallId, name: 'spawn_research', arguments: args as Record<string, string | string[]> };
  let budgetStop: ResearchBudgetStop | undefined;
  const outcome = await runToolCall(call, { tools, context: agent.state, signal,
   assistantMessage: {role:'assistant',content:[call], api:agent.state.model.api, provider:agent.state.model.provider, model:agent.state.model.id, timestamp:Date.now(), stopReason:'toolUse', usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}},
   beforeToolCall: agent.beforeToolCall,
   afterToolCall: async (event, hookSignal) => {
    // Read the structured Fleet executor result, not model text or a UI hook replacement.
    const details = event.result.details as { dispatchId?: unknown; exitCode?: unknown; termination?: { reason?: unknown; confirmed?: unknown } } | undefined;
    const reason = details?.termination?.reason;
    if ((reason === 'turn_timeout' || reason === 'tool_timeout') && details?.exitCode === 124 &&
      typeof details.dispatchId === 'string' && /^[0-9a-f-]{36}$/i.test(details.dispatchId) && typeof details.termination?.confirmed === 'boolean') {
     budgetStop = { reason, dispatchId: details.dispatchId, terminationConfirmed: details.termination.confirmed };
    }
    return agent.afterToolCall!(event, hookSignal);
   }, });
  signal.throwIfAborted();
  const text = outcome.result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
  if (outcome.isError && !text) throw Error('Guarded research denied or unavailable');
  return { text, budgetStop };
 };
}

/** Run the live registered dispatch with SDK validation and hooks, retaining its structured result. */
export function createSubmissionRoleResult(session: AgentSession, lifetime: AbortSignal, toolName: 'dispatch_agent' | 'spawn_research' | 'set_task_tier' = 'dispatch_agent') {
 return async (args: Record<string, unknown>, owner: DurableLocalRoleCall, preExecute?: () => boolean) => {
  if (!owner.admit()) throw Error('Guarded dispatch unavailable');
  const signal = AbortSignal.any([lifetime, owner.signal]);
  signal.throwIfAborted();
  const agent = session.agent;
  const active = agent.state.tools.filter(tool => tool.name === toolName);
  if (!session.extensionRunner?.hasHandlers('tool_call') || session.resourceLoader.getExtensions().errors.length || active.length !== 1 || !agent.beforeToolCall || !agent.afterToolCall) throw Error('Guarded dispatch unavailable');
  const tool = active[0];
  let evidence: Awaited<ReturnType<typeof tool.execute>> | undefined;
  const tools = [{ ...tool, execute: async (...callArgs: Parameters<typeof tool.execute>) => {
   signal.throwIfAborted();
   if (!owner.admit() || !agent.state.tools.includes(tool) || (preExecute && !preExecute())) throw Error('Guarded dispatch unavailable');
   const result = await tool.execute(...callArgs);
   if (owner.ingress === 'recovery') evidence = structuredClone(result);
   return result;
  } }];
  const call = { type: 'toolCall' as const, id: owner.toolCallId, name: toolName, arguments: args as Record<string, string | string[]> };
  const outcome = await runToolCall(call, { tools, context: agent.state, signal,
   assistantMessage: {role:'assistant',content:[call], api:agent.state.model.api, provider:agent.state.model.provider, model:agent.state.model.id, timestamp:Date.now(), stopReason:'toolUse', usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}},
   beforeToolCall: agent.beforeToolCall, afterToolCall: agent.afterToolCall });
  signal.throwIfAborted();
  if (owner.ingress === 'recovery') {
   if (outcome.isError || !evidence) throw Error(`Guarded ${toolName} did not return a verified result`);
   // Hooks still govern visibility. Recovery consumes only executor-owned
   // machine details, never a post-hook replacement for the runtime receipt.
   return { ...outcome, result: { ...outcome.result, details: evidence.details } };
  }
  return outcome;
 };
}

/** Host IPC still projects dispatch results to text. */
export function createSubmissionDispatch(session: AgentSession, lifetime: AbortSignal) {
 const dispatch = createSubmissionRoleResult(session, lifetime);
 const classify = createSubmissionRoleResult(session, lifetime, 'set_task_tier');
 return async (args: Record<string, unknown>, owner: DurableLocalRoleCall, tool: 'dispatch_agent' | 'set_task_tier' = 'dispatch_agent') => {
  const outcome = await (tool === 'set_task_tier' ? classify : dispatch)(args, owner);
  const text = outcome.result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
  if (outcome.isError && !text) throw Error('Guarded dispatch denied or unavailable');
  return text;
 };
}
