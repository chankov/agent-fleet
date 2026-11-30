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
},{additionalProperties:false});
}
export const SpecialistResultSchema=specialistResultSchema();

export interface SpecialistResult {
 status:"completed"|"partial"|"blocked"; summary:string;
 changed_files:string[]; assertions_proven:any[]; assertions_unproven:any[]; assertions_failed:any[];
 tests_run:string[]; open_risks:string[]; requires_user_decision:string[];
 evidence:{path:string;sha256:string;bytes:number}[];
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

export { resultFromToolEvent } from "./specialist-result-receipt.ts";

export default function specialistResultExtension(pi:any) {
 const ids=decodeBoundAssertionIds(process.env[BOUND_ASSERTION_IDS_ENV]);
 const assignedEvidence = process.env[SPECIALIST_EVIDENCE_FILE_ENV];
 const schema=specialistResultSchema(ids);
 pi.registerTool({
  name:"submit_result",label:"Submit specialist result",
  description: "Hand off your structured result using existing workspace files." + (assignedEvidence ? ` You may also cite your assigned evidence file directly: ${assignedEvidence}. Keep it at that location.` : "") + " The parent decides acceptance. Report blocked or partial work honestly.",
  parameters:schema,
  async execute(_id:string,input:unknown,_signal:any,_update:any,ctx:any){
   if(_signal?.aborted)throw new Error("Submission cancelled");
   const result=validateSpecialistResult(input,ctx.cwd,ids,assignedEvidence);
   return {content:[{type:"text",text:"Specialist report received; whole-task acceptance remains with the runtime."}],details:{specialistResult:result}};
  },
 });
}
export const SPECIALIST_RESULT_INSTRUCTION = "Before your final answer, call submit_result with status, summary, changed_files, assertions_proven/unproven/failed, tests_run, open_risks, requires_user_decision and evidence. Use empty arrays where appropriate. Each proven assertion evidence must name a local file path from evidence; listed commands and file presence are not proof of passing. Correct validation errors directly. Report blocked/partial honestly. The parent decides whole-task acceptance. Keep a short final answer with any ASK_USER/NEEDS_RESEARCH markers and review verdict/findings.";
