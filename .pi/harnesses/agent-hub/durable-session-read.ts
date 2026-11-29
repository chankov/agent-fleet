import { randomUUID } from 'node:crypto';
import { runToolCall } from '@earendil-works/pi-agent-core';
import type { AgentSession } from '@earendil-works/pi-coding-agent';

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
