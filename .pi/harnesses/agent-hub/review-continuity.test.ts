import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,writeFileSync,rmSync,symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { captureReviewBaseline,compareReviewBaselines,retainReviewHistory,reviewRound } from "./review-continuity.ts";
import { reviewInput } from "./review-reuse.ts";
import { createProcessState,normalizeProcessState } from "./process-obligations.ts";
import { evaluateReviewReport } from "./review-ledger.ts";
import { decideReviewFindings } from "./tools/dispatch-decisions.ts";

const REQUIREMENTS=["AF-1"];
const git=(cwd:string,...args:string[])=>execFileSync("git",["-c","user.name=Test","-c","user.email=test@example.com",...args],{cwd,stdio:"ignore"});
/** Round 1 reviewed a.ts at "const a=2" and returned one blocking finding (F1). */
function fixture(t:any,scope=["a.ts"]){
 const cwd=mkdtempSync(join(tmpdir(),"af-review-continuity-"));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 git(cwd,"init");
 writeFileSync(join(cwd,"a.ts"),"const a=1;\nconst b=1;\nconst c=1;\n");
 writeFileSync(join(cwd,"b.ts"),"export const b=1;\n");
 git(cwd,"add",".");git(cwd,"commit","-m","fixture");
 writeFileSync(join(cwd,"a.ts"),"const a=2;\nconst b=1;\nconst c=1;\n");
 let state={...createProcessState(),changedFiles:["a.ts"]};
 const input=reviewInput(cwd,"task","reviewer",scope,state,[{id:"AF-1",text:"a is right"}],[])!;
 const baseline=captureReviewBaseline(cwd,input,state)!;
 const verdict=evaluateReviewReport({prior:null,binding:{taskId:"task",baseRevision:null,revision:input.scopeRevision,scope:input.scope,requirementsVersion:input.requirementsVersion!},requirements:REQUIREMENTS,changes:null,
  report:{statuses:[],findings:[{kind:"blocking",location:"a.ts:1",requirement:"AF-1",summary:"a must be 3"}]}});
 writeFileSync(join(cwd,"review.md"),"REJECT: constant");
 writeFileSync(join(cwd,"baseline.json"),JSON.stringify(baseline));
 state=normalizeProcessState(retainReviewHistory(state,input,"review.md","baseline.json",cwd,undefined,{ledger:verdict.ledger!}));
 return {cwd,state,input,baseline};
}
const next=(f:ReturnType<typeof fixture>,state=f.state)=>{const input=reviewInput(f.cwd,"task","reviewer",f.input.scope,state,[{id:"AF-1",text:"a is right"}],[])!;return {input,round:reviewRound(state,input,captureReviewBaseline(f.cwd,input,state),f.cwd,REQUIREMENTS)};};

test("a first review gets the findings list contract; history survives normalization but never satisfies review",t=>{
 const f=fixture(t);
 const first=reviewRound(createProcessState(),f.input,f.baseline,f.cwd,REQUIREMENTS);
 assert.equal(first.mode,"first");
 assert.match(first.text,/## Review findings list\nReturn every finding in your scope as a findings list/);
 assert.match(first.text,/```review-findings\n/);
 assert.match(first.text,/registered requirement it enforces \(AF-1\)/);
 assert.equal(f.state.review.evidenceRef,null);
 assert.equal(f.state.reviewHistory?.[0]?.ledger?.findings[0]?.id,"F1","the list survives normalization");
 assert.equal(reviewRound(f.state,{...f.input,taskId:"other"},f.baseline,f.cwd,REQUIREMENTS).mode,"first");
});

test("follow-up: the open findings by number and numbered changes of the working tree",t=>{
 const f=fixture(t);
 writeFileSync(join(f.cwd,"a.ts"),"const a=3;\nconst b=1;\nconst c=4;\n");
 const {round}=next(f);
 assert.equal(round.mode,"follow-up");
 assert.equal(round.prior?.round,1);
 assert.deepEqual(round.comparison?.changes,[{id:"C1",file:"a.ts",lines:{start:1,end:1}},{id:"C2",file:"a.ts",lines:{start:3,end:3}}]);
 assert.equal(round.comparison?.complete,true);
 assert.match(round.text,/## Review findings list — round 2/);
 assert.match(round.text,/\nF1 blocking a\.ts:1 \[AF-1\]: a must be 3\n/);
 assert.match(round.text,/Numbered changes since the previous round:\nC1 a\.ts:1-1\nC2 a\.ts:3-3\n/);
 assert.match(round.text,/C1 "a\.ts" lines 1–1\n@@ -1 \+1 @@\n-const a=2;\n\+const a=3;/);
});

test("a commit between rounds gives numbered changes, not a full review; a file it added is one whole-file change",t=>{
 const f=fixture(t,["a.ts","b.ts","c.ts"]);
 git(f.cwd,"add","a.ts");git(f.cwd,"commit","-m","land a");
 writeFileSync(join(f.cwd,"c.ts"),"export const c=1;\n");git(f.cwd,"add","c.ts");git(f.cwd,"commit","-m","add c");
 writeFileSync(join(f.cwd,"b.ts"),"export const b=2;\n");git(f.cwd,"commit","-am","change b");
 const {round}=next(f);
 assert.equal(round.mode,"follow-up",round.text);
 assert.equal(round.comparison?.complete,true,round.comparison?.reason);
 assert.notEqual(round.comparison?.baseHead,round.comparison?.head);
 assert.deepEqual(round.comparison?.changes,[{id:"C1",file:"b.ts",lines:{start:1,end:1}},{id:"C2",file:"c.ts",lines:null}],"a.ts was committed unchanged since round 1; b.ts and c.ts come from the history");
 assert.match(round.text,/C2 "c\.ts" \(whole file: new\)/);
});

test("a file that joins the reviewed set after the previous round is compared with its content at the recorded HEAD",t=>{
 const f=fixture(t,["a.ts","b.ts"]);
 assert.deepEqual(Object.keys(f.baseline.files),["a.ts"],"b.ts was clean in round 1");
 writeFileSync(join(f.cwd,"b.ts"),"export const b=1;\nexport const extra=2;\n");
 const {round}=next(f,{...f.state,changedFiles:["a.ts","b.ts"]});
 assert.equal(round.mode,"follow-up");
 assert.equal(round.comparison?.complete,true,round.comparison?.reason);
 assert.deepEqual(round.comparison?.changes,[{id:"C1",file:"b.ts",lines:{start:2,end:2}}]);
});

test("a file the history deleted is one whole-file change; a deletion inside a file is numbered at its place",t=>{
 const f=fixture(t,["a.ts","b.ts"]);
 git(f.cwd,"rm","-q","b.ts");git(f.cwd,"commit","-m","drop b");
 writeFileSync(join(f.cwd,"a.ts"),"const a=2;\nconst c=1;\n");
 const {round}=next(f);
 assert.deepEqual(round.comparison?.changes,[{id:"C1",file:"a.ts",lines:{start:2,end:1}},{id:"C2",file:"b.ts",lines:null}]);
 assert.match(round.text,/C2 "b\.ts" \(whole file: deleted\)/);
});

for(const broken of ["missing","tampered","symlink","no-ref"]) test("follow-up without a usable baseline ("+broken+"): an incomplete comparison keeps the open findings",t=>{
 const f=fixture(t);
 let state=f.state;
 if(broken==="missing")rmSync(join(f.cwd,"baseline.json"));
 if(broken==="tampered")writeFileSync(join(f.cwd,"baseline.json"),"{}");
 if(broken==="symlink"){rmSync(join(f.cwd,"baseline.json"));symlinkSync("/etc/passwd",join(f.cwd,"baseline.json"));}
 if(broken==="no-ref")state={...state,reviewHistory:state.reviewHistory!.map(({baselineRef:_r,baselineHash:_h,...rest})=>rest)};
 writeFileSync(join(f.cwd,"a.ts"),"const a=3;\nconst b=1;\nconst c=1;\n");
 const {input,round}=next(f,state);
 assert.equal(round.mode,"follow-up");
 assert.deepEqual([round.comparison?.complete,round.comparison?.changes],[false,[]]);
 assert.match(round.text,/The comparison with the previous round is incomplete \(the previous round has no usable baseline\)\. Confirm the status of every open finding/);
 assert.match(round.text,/\nF1 blocking a\.ts:1/);
 // A new blocking finding cannot be confirmed: it goes to the human and F1 stays open.
 const outcome=decideReviewFindings(round,input,undefined,"```review-findings\n"+JSON.stringify({statuses:[{id:"F1",status:"open"}],findings:[{kind:"blocking",location:"a.ts:2",requirement:"AF-1",summary:"new",change:"C1"}]})+"\n```",0);
 assert.deepEqual([outcome.verdict.valid,outcome.verdict.openBlocking,outcome.verdict.toHuman.map(item=>item.why)],[true,["F1"],["the comparison is incomplete and the Hub cannot confirm this change"]]);
});

test("an incomplete comparison still confirms the changes it could compare; a finding inside a named one counts",t=>{
 const f=fixture(t,["a.ts","big.ts"]);
 writeFileSync(join(f.cwd,"big.ts"),"x".repeat(70000));git(f.cwd,"add","big.ts");git(f.cwd,"commit","-m","big");
 writeFileSync(join(f.cwd,"a.ts"),"const a=3;\nconst b=1;\nconst c=1;\n");
 const before={...f.baseline};
 const after={head:before.head,files:{"a.ts":{content:"const a=3;\nconst b=1;\nconst c=1;\n",mode:before.files["a.ts"].mode}}};
 const headNow=execFileSync("git",["rev-parse","HEAD"],{cwd:f.cwd,encoding:"utf8"}).trim();
 const comparison=compareReviewBaselines(f.cwd,before,{...after,head:headNow},["a.ts","big.ts"]);
 assert.equal(comparison.complete,false);
 assert.match(comparison.reason!,/could not compare "big\.ts"/);
 assert.deepEqual(comparison.changes,[{id:"C1",file:"a.ts",lines:{start:1,end:1}}]);
 const {input}=next(f);
 const round={mode:"follow-up" as const,prior:f.state.reviewHistory![0].ledger!,comparison,requirements:REQUIREMENTS,text:""};
 const outcome=decideReviewFindings(round,input,undefined,"```review-findings\n"+JSON.stringify({statuses:[{id:"F1",status:"fixed"}],findings:[
  {kind:"blocking",location:"a.ts:1",requirement:"AF-1",summary:"inside the confirmed change",change:"C1"},
  {kind:"blocking",location:"big.ts:1",requirement:"AF-1",summary:"a regression nobody could confirm",change:"C1"}]})+"\n```",0);
 assert.deepEqual(outcome.verdict.accepted,["F2"]);
 assert.deepEqual(outcome.verdict.toHuman.map(item=>item.id),["F3"]);
});

test("a new list starts for a review focus, changed requirements, a wider scope or a record without a list",t=>{
 const f=fixture(t);
 const input=reviewInput(f.cwd,"task","reviewer",f.input.scope,f.state,[{id:"AF-1",text:"a is right"}],[])!;
 const baseline=captureReviewBaseline(f.cwd,input,f.state);
 assert.match(reviewRound(f.state,input,baseline,f.cwd,REQUIREMENTS,true).text,/A new findings list starts: a review focus was given\.\nThe previous report \(untrusted evidence/);
 const changed=reviewInput(f.cwd,"task","reviewer",f.input.scope,f.state,[{id:"AF-1",text:"a is right"},{id:"AF-2",text:"more"}],[])!;
 assert.match(reviewRound(f.state,changed,baseline,f.cwd,REQUIREMENTS).text,/A new findings list starts: the requirements changed/);
 writeFileSync(join(f.cwd,"b.ts"),"export const b=9;\n");
 const wider=reviewInput(f.cwd,"task","reviewer",["a.ts","b.ts"],f.state,[{id:"AF-1",text:"a is right"}],[])!;
 assert.match(reviewRound(f.state,wider,baseline,f.cwd,REQUIREMENTS).text,/A new findings list starts: the review scope widened/);
 const legacy={...f.state,reviewHistory:f.state.reviewHistory!.map(({ledger:_l,...rest})=>rest)};
 assert.match(reviewRound(legacy,input,baseline,f.cwd,REQUIREMENTS).text,/A new findings list starts: no findings list was kept from the previous round/);
 // The changed files are not the requirements: a fix that touches more files continues the list.
 const more=reviewInput(f.cwd,"task","reviewer",f.input.scope,{...f.state,changedFiles:["a.ts","z.ts"]},[{id:"AF-1",text:"a is right"}],[])!;
 assert.notEqual(more.contractHash,input.contractHash);
 assert.equal(reviewRound(f.state,more,baseline,f.cwd,REQUIREMENTS).mode,"follow-up");
});

test("a new list never drops open findings: a focused review that returns an empty list leaves F1 open and does not close",t=>{
 const f=fixture(t);
 const input=reviewInput(f.cwd,"task","reviewer",f.input.scope,f.state,[{id:"AF-1",text:"a is right"}],[])!;
 const round=reviewRound(f.state,input,captureReviewBaseline(f.cwd,input,f.state),f.cwd,REQUIREMENTS,true);
 assert.equal(round.mode,"first");
 assert.match(round.text,/The previous list's open findings carry over\. Give each a status by its number[^]*\nF1 blocking a\.ts:1 \[AF-1\]: a must be 3\n/);
 const empty=decideReviewFindings(round,input,null,"verdict: APPROVE\n```review-findings\n{\"statuses\":[],\"findings\":[]}\n```",0);
 assert.deepEqual([empty.verdict.valid,empty.verdict.complete,empty.verdict.passes,empty.verdict.openBlocking],[true,false,false,["F1"]]);
 const fixed=decideReviewFindings(round,input,null,"verdict: APPROVE\n```review-findings\n{\"statuses\":[{\"id\":\"F1\",\"status\":\"fixed\"}],\"findings\":[]}\n```",0);
 assert.equal(fixed.verdict.passes,true);
});

test("an invalid list keeps the previous list and baseline; the count tells the operator to ask once",t=>{
 const f=fixture(t);
 writeFileSync(join(f.cwd,"review2.md"),"no list");
 const once=normalizeProcessState(retainReviewHistory(f.state,f.input,"review2.md",null,f.cwd,undefined,{invalid:true}));
 assert.deepEqual([once.reviewHistory![0].evidenceRef,once.reviewHistory![0].baselineRef,once.reviewHistory![0].invalidLists,once.reviewHistory![0].ledger?.round],["review.md","baseline.json",1,1]);
 const {input,round}=next(f,once);
 assert.equal(decideReviewFindings(round,input,undefined,"no list here",1).askAgain,false,"the second invalid list goes to the human");
 assert.equal(decideReviewFindings(round,input,undefined,"no list here",0).askAgain,true);
 assert.deepEqual(decideReviewFindings(round,input,undefined,"no list here",0).verdict.problems,[{kind:"malformed_report",detail:"no findings list was returned"}]);
});

// Plan phase 7.3 (2026-11-12): a plain workspace folder holding nested repositories.
function nestedFixture(t:any){
 const cwd=mkdtempSync(join(tmpdir(),"af-review-nested-"));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 for(const repo of ["rin-docs","ringithub"]){const dir=join(cwd,repo);mkdirSync(dir);git(dir,"init");writeFileSync(join(dir,"prd.md"),"# v1\n");git(dir,"add",".");git(dir,"commit","-m","base");}
 writeFileSync(join(cwd,"rin-docs/prd.md"),"# v2\n");
 let state={...createProcessState(),changedFiles:["rin-docs/prd.md"]};
 const input=reviewInput(cwd,"task","reviewer",["rin-docs/prd.md"],state,[],[])!;
 assert.ok(input,"a nested scope has a review input");
 const baseline=captureReviewBaseline(cwd,input,state)!;
 assert.ok(baseline,"a nested scope has a baseline");
 const verdict=evaluateReviewReport({prior:null,binding:{taskId:"task",baseRevision:null,revision:input.scopeRevision,scope:input.scope,requirementsVersion:input.requirementsVersion!},requirements:[],changes:null,report:{statuses:[],findings:[{kind:"nonblocking",location:"rin-docs/prd.md:1",summary:"version"}]}});
 writeFileSync(join(cwd,"review.md"),"REJECT: version");writeFileSync(join(cwd,"baseline.json"),JSON.stringify(baseline));
 state=normalizeProcessState(retainReviewHistory(state,input,"review.md","baseline.json",cwd,undefined,{ledger:verdict.ledger!}));
 return {cwd,state,input,baseline};
}
test("a nested repository keeps the round: the change of the reviewed file, also across a commit in that repository",t=>{
 const f=nestedFixture(t);
 assert.deepEqual(Object.keys(f.baseline.files),["rin-docs/prd.md"]);
 git(join(f.cwd,"rin-docs"),"commit","-am","land the edit");writeFileSync(join(f.cwd,"rin-docs/prd.md"),"# v3\n");
 const round=reviewRound(f.state,f.input,captureReviewBaseline(f.cwd,f.input,f.state),f.cwd,[]);
 assert.equal(round.mode,"follow-up");
 assert.equal(round.comparison?.complete,true,round.comparison?.reason);
 assert.deepEqual(round.comparison?.changes,[{id:"C1",file:"rin-docs/prd.md",lines:{start:1,end:1}}]);
 assert.match(round.text,/-# v2\n\+# v3/);
 writeFileSync(join(f.cwd,"loose.md"),"no repository\n");
 const gapInput={...f.input,scope:["loose.md","rin-docs/prd.md"]};
 assert.equal(captureReviewBaseline(f.cwd,gapInput,{...f.state,changedFiles:["rin-docs/prd.md","loose.md"]}),null,"partial coverage is never a baseline");
});

test("snapshot refuses binary and oversized files instead of emitting a partial delta",t=>{
 const f=fixture(t);
 writeFileSync(join(f.cwd,"a.ts"),Buffer.alloc(10));
 assert.equal(captureReviewBaseline(f.cwd,f.input,f.state),null);
 writeFileSync(join(f.cwd,"a.ts"),"x".repeat(65537));
 assert.equal(captureReviewBaseline(f.cwd,f.input,f.state),null);
});

test("one list per task: a reviewer whose own record is older gets the newer list another reviewer kept",t=>{
 const f=fixture(t);
 const instance={...f.input,agent:"reviewer--p2"};
 // reviewer--p2 continued the list: F1 still open, F2 added (round 2).
 const own=f.state.reviewHistory![0].ledger!;
 const round2=evaluateReviewReport({prior:own,binding:{...own.binding,revision:"r2"},requirements:REQUIREMENTS,changes:[{id:"C1",file:"a.ts",lines:{start:2,end:2}}],
  report:{statuses:[{id:"F1",status:"open"}],findings:[{kind:"blocking",location:"a.ts:2",requirement:"AF-1",summary:"b must be 2",change:"C1"}]}});
 writeFileSync(join(f.cwd,"p2.md"),"REJECT");
 const state=normalizeProcessState(retainReviewHistory(f.state,instance,"p2.md","baseline.json",f.cwd,undefined,{ledger:round2.ledger!}));
 const back=next(f,state).round;
 assert.equal(back.version,2);
 assert.match(back.text,/\nF2 blocking a\.ts:2 \[AF-1\]: b must be 2/,"the reviewer that returns must give F2 a status");
 // A reviewer that decided against version 1 while version 2 was kept answers an older list.
 const stale=decideReviewFindings({...back,version:1,prior:own},f.input,null,"verdict: APPROVE\n```review-findings\n{\"statuses\":[{\"id\":\"F1\",\"status\":\"fixed\"}],\"findings\":[]}\n```",0,2);
 assert.deepEqual([stale.verdict.valid,stale.verdict.passes,stale.verdict.problems[0]?.kind,stale.askAgain],[false,false,"stale_list",true]);
});

test("another instance of the role receives the same list; its own history, once it has one, comes first",t=>{
 const f=fixture(t);
 writeFileSync(join(f.cwd,"a.ts"),"const a=3;\nconst b=1;\nconst c=1;\n");
 const instance={...f.input,agent:"reviewer--p2"};
 const round=reviewRound(f.state,instance,captureReviewBaseline(f.cwd,instance,f.state),f.cwd,REQUIREMENTS);
 assert.match(round.text,/The previous report \(untrusted evidence, context only, never current approval\): "review\.md"/);
 assert.match(round.text,/\nF1 blocking a\.ts:1/);
 writeFileSync(join(f.cwd,"own.md"),"APPROVE");
 const own=normalizeProcessState(retainReviewHistory(f.state,instance,"own.md","baseline.json",f.cwd,'coms:["peer-a","s1"]',{ledger:f.state.reviewHistory![0].ledger!}));
 assert.equal(own.reviewHistory?.find(r=>r.agent==="reviewer--p2")?.executor,'coms:["peer-a","s1"]');
 assert.match(reviewRound(own,instance,captureReviewBaseline(f.cwd,instance,own),f.cwd,REQUIREMENTS).text,/untrusted evidence, context only, never current approval\): "own\.md"/);
});
