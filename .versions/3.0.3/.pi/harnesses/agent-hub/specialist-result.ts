import { BOUND_ASSERTION_IDS_ENV, decodeBoundAssertionIds, validateBoundAssertionIds } from "./return-contract.js";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { safeSourceRead } from "../lib/safe-source-read.js";

import { SPECIALIST_EVIDENCE_FILE_ENV } from "./specialist-result-receipt.ts";

const text=Type.String({minLength:1,maxLength:4000});
const strings=Type.Array(text,{maxItems:100});
/** A reviewer's findings list (review-ledger.ts). The Hub decides what it means; the schema bounds each entry, never their number (the Hub bounds the whole list by size). */
const reviewList=Type.Object({
 statuses:Type.Array(Type.Object({id:Type.String({pattern:"^F[1-9][0-9]{0,5}$"}),status:Type.Union([Type.Literal("open"),Type.Literal("fixed"),Type.Literal("withdrawn")]),reason:Type.Optional(text)},{additionalProperties:false})),
 findings:Type.Array(Type.Object({kind:Type.Union([Type.Literal("blocking"),Type.Literal("nonblocking")]),location:Type.String({minLength:1,maxLength:500}),requirement:Type.Optional(Type.String({minLength:1,maxLength:100})),summary:Type.String({minLength:1,maxLength:2000}),change:Type.Optional(Type.String({pattern:"^C[1-9][0-9]{0,5}$"}))},{additionalProperties:false})),
},{additionalProperties:false});
export function specialistResultSchema(boundIds?: readonly string[]) {
 const ids=validateBoundAssertionIds(boundIds);
 const id=ids===undefined?Type.String({pattern:"^A[0-9]+$"}):ids.length?Type.Union(ids.map(value=>Type.Literal(value))):Type.Never();
 const assertion=Type.Object({id,note:Type.Optional(text),evidence:Type.Optional(text),reason:Type.Optional(text)},{additionalProperties:false});
return Type.Object({
 status:Type.Union([Type.Literal("completed"),Type.Literal("partial"),Type.Literal("blocked")]),
 summary:text,
 changed_files:strings,
 assertions_proven:Type.Array(assertion,{maxItems:100}),
 assertions_unproven:Type.Array(assertion,{maxItems:100}),
 assertions_failed:Type.Array(assertion,{maxItems:100}),
 tests_run:strings,
 open_risks:strings,
 requires_user_decision:strings,
 evidence:Type.Array(Type.Object({path:text},{additionalProperties:false}),{maxItems:50}),
 review:Type.Optional(reviewList),
},{additionalProperties:false});
}
export const SpecialistResultSchema=specialistResultSchema();

export interface SpecialistResult {
 status:"completed"|"partial"|"blocked"; summary:string;
 changed_files:string[]; assertions_proven:any[]; assertions_unproven:any[]; assertions_failed:any[];
 tests_run:string[]; open_risks:string[]; requires_user_decision:string[];
 evidence:{path:string;sha256:string;bytes:number}[];
 /** A reviewer's findings list; absent for other roles. */
 review?:{statuses:{id:string;status:"open"|"fixed"|"withdrawn";reason?:string}[];findings:{kind:"blocking"|"nonblocking";location:string;requirement?:string;summary:string;change?:string}[]};
}
export function validateSpecialistResult(input:unknown,cwd:string,boundIds?:readonly string[],assignedEvidence?:string):SpecialistResult {
 const schema=specialistResultSchema(boundIds);
 if(!Value.Check(schema,input))throw new Error("Invalid submit_result fields: "+[...Value.Errors(schema,input)].slice(0,5).map(e=>e.path+": "+e.message).join("; "));
 if(Buffer.byteLength(JSON.stringify(input))>65536)throw new Error("submit_result exceeds 64 KiB; use evidence references");
 const root=realpathSync(cwd);
 let totalBytes=0;
 const evidence=input.evidence.map((ref,index)=>{
  // A linked checkout and its parent-owned session artifacts have different roots.
  // Bind the one dispatch-specific document, never the entire parent workspace.
  if (assignedEvidence && (ref.path === assignedEvidence || ref.path === `artifacts/evidence/${basename(assignedEvidence)}`)) {
   const bytes = safeSourceRead(dirname(assignedEvidence), assignedEvidence, Math.min(8 * 1024 * 1024, 16 * 1024 * 1024 - totalBytes));
   totalBytes += bytes.length;
   return {path:ref.path, sha256:createHash("sha256").update(bytes).digest("hex"), bytes:bytes.length};
  }
  const recovery = assignedEvidence ? ` Submit the parent report as a single evidence reference: ${assignedEvidence}. Use that same path for assertions supported by the report.` : "";
  let path:string;
  try { path=realpathSync(resolve(root,ref.path)); }
  catch (error) {
   if (!assignedEvidence) throw error;
   throw new Error(`Evidence entry ${index+1} (${ref.path}) could not be resolved.${recovery}`);
  }
  const rel=relative(root,path);
  if(rel===".."||rel.startsWith(".."+sep)||isAbsolute(rel))throw new Error(`Evidence entry ${index+1} (${ref.path}) is outside the workspace.${recovery}`);
  const stat=statSync(path);
  totalBytes+=stat.size;
  if(totalBytes>16*1024*1024)throw new Error("Evidence exceeds 16 MiB aggregate limit");
  if(!stat.isFile()||stat.size>8*1024*1024)throw new Error("Evidence must be a regular file at most 8 MiB");
  return {path:ref.path,sha256:createHash("sha256").update(readFileSync(path)).digest("hex"),bytes:stat.size};
 });
 const ids=new Set<string>();
 for(const entry of [...input.assertions_proven,...input.assertions_unproven,...input.assertions_failed]){
  if(ids.has(entry.id))throw new Error("Duplicate assertion id: "+entry.id);
  ids.add(entry.id);
 }
 for(const entry of input.assertions_proven){
  if(!entry.evidence||!evidence.some(ref=>ref.path===entry.evidence))throw new Error("Proven assertion must reference an evidence path in this submission: "+entry.id);
 }
 return {...input,evidence} as SpecialistResult;
}

export const PILOT_SPECIALIST_RESULT_DESCRIPTION = 'Hand off a structured result. Evidence paths must already have been read through the guarded descriptor in this attempt. This tool does not open files.';

export interface PilotAdmittedEvidence {
 path: string;
 sha256: string;
 bytes: number;
}

/**
 * Pilot submit_result binding. Reuses the specialist schema and assertion-id
 * rules, but never opens a model-chosen path. Evidence metadata must already
 * have been captured from this attempt's guarded descriptor read.
 */
export function bindResolvedEvidenceResult(input: unknown, boundIds: readonly string[] | undefined, resolveEvidence: (path: string) => PilotAdmittedEvidence | undefined): SpecialistResult {
 const schema = specialistResultSchema(boundIds);
 if (!Value.Check(schema, input)) throw new Error("Invalid submit_result fields: " + [...Value.Errors(schema, input)].slice(0, 5).map(e => e.path + ": " + e.message).join("; "));
 if (Buffer.byteLength(JSON.stringify(input)) > 65536) throw new Error("submit_result exceeds 64 KiB; use evidence references");
 const ids = new Set<string>();
 for (const entry of [...input.assertions_proven, ...input.assertions_unproven, ...input.assertions_failed]) {
  if (ids.has(entry.id)) throw new Error("Duplicate assertion id: " + entry.id);
  ids.add(entry.id);
 }
 let totalBytes = 0;
 const evidence = input.evidence.map((ref, index) => {
  const hit = resolveEvidence(ref.path);
  if (!hit || hit.path !== ref.path || !/^[a-f0-9]{64}$/.test(hit.sha256) || !Number.isSafeInteger(hit.bytes) || hit.bytes < 0 || hit.bytes > 8 * 1024 * 1024) {
   throw new Error(`Evidence entry ${index + 1} (${ref.path}) is not backed by a guarded read in this attempt`);
  }
  totalBytes += hit.bytes;
  if (totalBytes > 16 * 1024 * 1024) throw new Error('Evidence exceeds 16 MiB aggregate limit');
  return { path: ref.path, sha256: hit.sha256, bytes: hit.bytes };
 });
 for (const entry of input.assertions_proven) {
  if (!entry.evidence || !evidence.some(ref => ref.path === entry.evidence)) throw new Error("Proven assertion must reference an evidence path in this submission: " + entry.id);
 }
 return { ...input, evidence } as SpecialistResult;
}

export function bindPilotEvidenceResult(input: unknown, boundIds: readonly string[] | undefined, admitted: readonly PilotAdmittedEvidence[]): SpecialistResult {
 return bindResolvedEvidenceResult(input, boundIds, path => admitted.find(item => item.path === path));
}

const SPECIALIST_RESULT_TEXT = "Specialist report received; whole-task acceptance remains with the runtime.";

/** Canonical submit_result definition. A resolver is trusted in-process metadata
 * from a prior pinned descriptor snapshot. It never opens a path. Omitting it
 * keeps the Legacy workspace read. */
export function specialistResultTool(options?: {
 boundIds?: readonly string[];
 assignedEvidence?: string;
 resolveEvidence?: (path: string) => PilotAdmittedEvidence | undefined;
 description?: string;
}) {
 const ids = validateBoundAssertionIds(options?.boundIds);
 const assignedEvidence = options?.assignedEvidence;
 const resolveEvidence = options?.resolveEvidence;
 return {
  name: "submit_result" as const,
  label: "Submit specialist result",
  description: options?.description ?? ("Hand off your structured result using existing workspace files." + (assignedEvidence ? ` You may also cite your assigned evidence file directly: ${assignedEvidence}. Keep it at that location.` : "") + " The parent decides acceptance. Report blocked or partial work honestly."),
  parameters: specialistResultSchema(ids),
  async execute(_id: string, input: unknown, signal?: AbortSignal, _update?: unknown, ctx?: { cwd?: string }) {
   if (signal?.aborted) throw new Error("Submission cancelled");
   const result = resolveEvidence
    ? bindResolvedEvidenceResult(input, ids, resolveEvidence)
    : validateSpecialistResult(input, ctx?.cwd ?? "", ids, assignedEvidence);
   return { content: [{ type: "text" as const, text: SPECIALIST_RESULT_TEXT }], details: { specialistResult: result } };
  },
 };
}

export { resultFromToolEvent } from "./specialist-result-receipt.ts";

export default function specialistResultExtension(pi:any) {
 const ids=decodeBoundAssertionIds(process.env[BOUND_ASSERTION_IDS_ENV]);
 const assignedEvidence = process.env[SPECIALIST_EVIDENCE_FILE_ENV];
 pi.registerTool(specialistResultTool({ boundIds: ids, assignedEvidence }));
}
export const SPECIALIST_RESULT_INSTRUCTION = "Before your final answer, call submit_result with status, summary, changed_files, assertions_proven/unproven/failed, tests_run, open_risks, requires_user_decision and evidence (a reviewer also gives its findings list in review). Use empty arrays where appropriate. Each proven assertion evidence must name a local file path from evidence; listed commands and file presence are not proof of passing. Correct validation errors directly. Report blocked/partial honestly. The parent decides whole-task acceptance. Keep a short final answer with any ASK_USER/NEEDS_RESEARCH markers and review verdict/findings.";
