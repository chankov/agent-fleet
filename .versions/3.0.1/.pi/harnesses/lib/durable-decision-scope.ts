import { AsyncLocalStorage } from 'node:async_hooks';
import { processShared } from './process-shared.ts';
/** Correlates the existing guard dialog, never grants permission. */
export const decisionScope = processShared('fleet.durable.guard-wait.v1', () => new AsyncLocalStorage<{begin:(id:string)=>()=>void; valid:()=>boolean}>());
