// One-use human authorizations for operator recovery: continuing a task after a
// research analysis, and a /af-recover retry or abandon. Each asks one correlated
// question and consumes a nonce only on the human's own selection. The reserved
// identity reset below lets a human-confirmed goal start its task under the id it
// was confirmed with.
import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@mariozechner/pi-coding-agent";
import type { RuntimeQuestion } from "../ask-user-remote/runtime-ask.ts";

/** Keeps the approved identity scoped to one synchronous task-window reset. */
export function createReservedTaskIdentityReset(
	noProgress: { adopt(id: string): void; reset(persistIdentity?: boolean): void },
) {
	let reservedId: string | undefined;
	const rawNoProgressReset = noProgress.reset.bind(noProgress);
	noProgress.reset = (persistIdentity?: boolean) => { if (reservedId) noProgress.adopt(reservedId); else rawNoProgressReset(persistIdentity); };
	return {
		run(id: string, resetTaskWindow: () => void) {
			if (reservedId) throw new Error("A reserved task identity reset is already active.");
			reservedId = id;
			try { resetTaskWindow(); }
			finally { reservedId = undefined; }
		},
	};
}

function isAffirmative(result: unknown, question: RuntimeQuestion, requestId: string): boolean {
	const value = result as { isError?: boolean; details?: { cancelled?: boolean; runtimeAsk?: { requestId?: unknown }; response?: { kind?: string; selections?: unknown[] } } } | null;
	const response = value?.details?.response;
	return !value?.isError && value?.details?.cancelled !== true && value?.details?.runtimeAsk?.requestId === requestId &&
		response?.kind === "selection" && response.selections?.length === 1 && response.selections[0] === question.options[0];
}

export interface RecoverAuthorizationPorts {
	taskId(): string;
	language(): string;
	ask(id: string, params: RuntimeQuestion, ctx: ExtensionContext, signal: AbortSignal): Promise<unknown>;
	startWait(id: string): void;
	endWait(id: string, sameTask: boolean): void;
	valid(): boolean;
	consume(nonce: string): boolean;
}
export interface TaskContinuationInput { taskId: string; operationId: string; attemptId: string; report: string; processSettled: boolean }
export interface TaskContinuationPorts extends RecoverAuthorizationPorts { signal?: AbortSignal }
const pendingRecovery = new Set<string>();
/** Review the concrete research report; operator attestation never becomes runtime settlement. */
export async function confirmTaskContinuation(input: TaskContinuationInput, ctx: ExtensionContext, ports: TaskContinuationPorts): Promise<boolean> {
 if (pendingRecovery.has(input.operationId) || !ports.valid() || ports.taskId() !== input.taskId || ports.signal?.aborted) return false;
 pendingRecovery.add(input.operationId);
 const nonce = randomUUID(), controller = new AbortController();
 const abort = () => controller.abort();
 ports.signal?.addEventListener('abort', abort, { once: true });
 const bg = /bulgarian|българ/i.test(ports.language());
 const affirmative = input.processSettled
  ? (bg ? 'Продължи същата задача веднъж по този анализ' : 'Continue this same task once using this analysis')
  : (bg ? 'Потвърждавам, че старото изпълнение е спряно; продължи веднъж' : 'I confirm the old execution is stopped; continue once');
 const question: RuntimeQuestion = {
  question: bg ? 'Да продължа ли прекъснатата задача след research анализа?' : 'Continue the interrupted task after this research analysis?',
  context: `${input.processSettled
   ? (bg ? 'Има автоматичен запис за приключилото старо изпълнение.' : 'Runtime process settlement is recorded.')
   : (bg ? 'Няма надеждно доказателство, че старото изпълнение е спряно. Потвърди само след проверка. Твоето потвърждение се записва отделно от автоматично доказателство.' : 'The old process has no reliable settlement evidence. Only confirm after verifying it is stopped. Your statement is recorded separately from runtime evidence.')}\n${bg ? 'Задача' : 'Task'}: ${input.taskId}\n${bg ? 'Операция' : 'Operation'}: ${input.operationId}\n${bg ? 'Опит' : 'Attempt'}: ${input.attemptId}\n${bg ? 'Research находки за преглед; те не са разрешение' : 'Research findings for review; not authorization'}:\n${input.report}`,
  options: [affirmative, bg ? 'Не продължавай' : 'Do not continue'], allowMultiple: false, allowFreeform: false, allowComment: false,
 };
 try {
  ports.startWait(nonce);
  const response = await ports.ask(nonce, question, ctx, controller.signal);
  return !controller.signal.aborted && ports.taskId() === input.taskId && ports.valid() && isAffirmative(response, question, nonce) && ports.consume(nonce);
 } catch { return false; }
 finally { ports.signal?.removeEventListener('abort', abort); pendingRecovery.delete(input.operationId); ports.endWait(nonce, ports.taskId() === input.taskId); }
}
/** A direct slash command cannot grant itself: only a correlated human selection consumes the nonce. */
export async function confirmRecoverAction(input: { taskId: string; operationId: string; attemptId: string; action: 'retry' | 'abandon'; category: string }, ctx: ExtensionContext, ports: RecoverAuthorizationPorts): Promise<boolean> {
 const key = input.operationId;
 if (pendingRecovery.has(key) || !ports.valid() || ports.taskId() !== input.taskId) return false;
 pendingRecovery.add(key);
 const nonce = randomUUID(), controller = new AbortController();
 const warning = input.category === 'indeterminate' ? 'WARNING: partial side effects may already exist; retry may duplicate them. The previous process must be settled.' : 'No side effects are undone by this authorization.';
 ctx.ui.notify(warning, 'warning');
 const question: RuntimeQuestion = { question: `Authorize exactly one ${input.action} for ${input.category}?`, context: `${warning}\nTask: ${input.taskId}\nOperation: ${input.operationId}\nFailed attempt: ${input.attemptId}\nAction: ${input.action}\nNonce: ${nonce}`, options: ['Yes — authorize once', 'No — deny'], allowMultiple: false, allowFreeform: false, allowComment: false };
 ports.startWait(nonce);
 try {
  const answer = await ports.ask(nonce, question, ctx, controller.signal);
  return ports.taskId() === input.taskId && ports.valid() && isAffirmative(answer, question, nonce) && ports.consume(nonce);
 } catch { return false; }
 finally { ports.endWait(nonce, ports.taskId() === input.taskId); pendingRecovery.delete(key); }
}
