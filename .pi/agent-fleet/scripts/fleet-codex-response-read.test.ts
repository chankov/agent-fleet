import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {makeResponseFixture,responseOwner,responseThread} from './fixtures/response-fixture.ts';
import {encodeQuestionReference} from '../../harnesses/lib/fleet-question-reference.ts';
import {responseHash} from '../../harnesses/lib/coms-response-read.ts';
import {McpProtocol,TOOLS} from './lib/fleet-codex-local-mcp.ts';
test('actual MCP protocol reconstructs full response over real Unix socket without retaining response text',async t=>{
 const f=await makeResponseFixture(t),p=new McpProtocol(f.service());t.after(()=>p.close());await p.handle({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}}});await p.handle({jsonrpc:'2.0',method:'notifications/initialized'});
 const policyFiles=await readdir(f.policyRoot),before=await Promise.all(policyFiles.map(n=>readFile(join(f.policyRoot,n),'utf8')));let cursor:string|undefined,text='',id=10,offset=0;
 do{const r:any=await p.handle({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:'fleet_response_read',arguments:{...f.args,...(cursor?{cursor}:{})},_meta:f.meta}});assert.equal(r.result.isError,false,JSON.stringify(r));const page=JSON.parse(r.result.content[0].text);assert.equal(page.offsetBytes,offset);offset=page.nextOffsetBytes;text+=page.text;cursor=page.nextCursor??undefined;if(!cursor){assert.equal(page.sourceSha256,responseHash(f.text));assert.equal(page.totalBytes,Buffer.byteLength(f.text));assert.equal(page.taskCompletion,'not_established');}}while(cursor);
 assert.equal(text,f.text);assert.deepEqual(await Promise.all(policyFiles.map(n=>readFile(join(f.policyRoot,n),'utf8'))),before);p.close();await new Promise(resolve=>setTimeout(resolve,20));const directories=(await readdir(f.root)).sort();assert.deepEqual(directories.filter(name=>name!=='policy.presence'),['policy','policy.presentation','registry']);const markers=await readdir(f.policyRoot+'.presentation');for(const filename of markers){const saved=await readFile(join(f.policyRoot+'.presentation',filename),'utf8');assert.equal(saved.includes('END_MARK'),false);assert.equal(saved.includes(f.reference),false);}if(directories.includes('policy.presence'))assert.deepEqual(await readdir(f.policyRoot+'.presence'),[],'owned observation metadata is cleaned; no response content is retained');assert.equal(TOOLS.at(-1)?.name,'fleet_response_read');assert.equal(TOOLS.at(-1)?.annotations.readOnlyHint,false);
});
test('argument and identity spoofing is rejected before receiver I/O',async t=>{
 const f=await makeResponseFixture(t);for(const patch of [{path:'/etc/passwd'},{threadId:responseThread},{reference:'../../secret'},{cursor:'bad'},{cursor:null}])await assert.rejects(()=>f.call('fleet_response_read',{...f.args,...patch}));assert.equal(f.reads(),0);
 await assert.rejects(()=>f.call('fleet_response_read',f.args,{threadId:'22222222-2222-4222-8222-222222222222',sessionId:'host'}));assert.equal(f.reads(),0);
});

test('only a contiguous full read suppresses an automatic ready-response, including after MCP restart',async t=>{
 const f=await makeResponseFixture(t);
 const notificationDeadline=Date.parse(responseOwner.startedAt)+30000;
 const call=(args:object={})=>f.call('fleet_response_read',{...f.args,...args});
 const first=await call();
 assert.equal(first.eof,false);
 const automatic=await call({notificationDeadline});
 assert.equal(automatic.offsetBytes,0,'a partial manual read must not suppress delivery');
 let cursor=first.nextCursor;
 while(cursor)cursor=(await call({cursor})).nextCursor;
 f.restart();
 const reads=f.reads();
 assert.equal((await call({notificationDeadline})).status,'already_read');
 assert.equal(f.reads(),reads);
 assert.equal((await call()).offsetBytes,0,'an explicit reread remains available');
});

test('an expired ready-response notification returns no page and does no receiver I/O',async t=>{
 const f=await makeResponseFixture(t);
 const result=await f.call('fleet_response_read',{...f.args,notificationDeadline:Date.parse(responseOwner.startedAt)});
 assert.equal(result.status,'expired');
 assert.equal(result.text,undefined);
 assert.equal(f.reads(),0);
});

test('normal and machine question presentation share one exact durable claim; raw observation is still available',async t=>{
 const at=responseOwner.startedAt;
 const question=(id:string,toolCallId:string,expiresAt:string|null=null)=>({id,toolCallId,owner:responseOwner,question:'Same question text',state:'pending',createdAt:at,expiresAt,options:[],allowMultiple:false,allowFreeform:true,allowComment:false});
 const f=await makeResponseFixture(t,'fixture',{observationReader:async target=>({
  target,observedAt:at,transcript:{status:'available',partial:false,reasons:[],entries:[]},
  questionState:{status:'available',partial:false,reasons:[],questions:[question('first','call|one'),question('second','call|two'),question('expired','call|expired',at)],resolved:[],nextCursor:null},
 })});
 const claim=(reference:string,target=responseOwner)=>f.call('fleet_observe',{...f.selectors,presentQuestion:{reference,target}});
 const first=encodeQuestionReference('first','call|one'),second=encodeQuestionReference('second','call|two');
 assert.equal((await claim(encodeQuestionReference('expired','call|expired'))).status,'expired');
 await assert.rejects(()=>claim(first,{...responseOwner,sessionId:'old-epoch'}),{code:'TARGET_CHANGED'});
 assert.equal((await claim(encodeQuestionReference('first','call|wrong'))).status,'not_pending');
 const pair=await Promise.all([claim(first),claim(first)]);
 assert.deepEqual(pair.map(r=>r.status).sort(),['already_presented','present']);
 assert.equal(pair.find(r=>r.status==='present')?.question.id,'first');
 assert.equal(pair.find(r=>r.status==='already_presented')?.question,undefined);
 f.restart();
 assert.equal((await claim(first)).status,'already_presented');
 assert.equal((await claim(second)).question.id,'second');
 assert.equal((await f.call('fleet_observe',f.selectors)).questionState.questions.length,3);
});
