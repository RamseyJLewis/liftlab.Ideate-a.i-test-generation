import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockService } from '../server/ideate-service.ts';
import { approveBrief, previewBrief, assembleProposals, templateProposals, validateBrief, MAX_REQUEST_BYTES, localDraft, validateLocalDraft } from '../demo/core.mjs';
const brief={context:'saas',goal:'lead',friction:'clarity',evidence:'none'};
const approved=approveBrief(previewBrief(brief),true);
// This is ONLY the synthetic test authentication stub, not production authentication.
const auth=request=>request.headers.get('authorization')==='fixture-a'?'a':request.headers.get('authorization')==='fixture-b'?'b':null;
const request=(body=JSON.stringify(approved),authorization='fixture-a',extra={})=>new Request('https://mock.invalid/ideas',{method:'POST',headers:{authorization,'content-type':'application/json'},body,...extra});
const service=(opts={})=>createMockService({ authorize: () => true,authenticate:auth,...opts});
const code=async(res,status,error)=>{assert.equal(res.status,status);assert.deepEqual(await res.json(),{error});assert.equal(res.headers.get('cache-control'),'no-store');};
test('authorized mock returns only validated structured text, not evidence or live AI',async()=>{
 const result=await service()(request());assert.equal(result.status,200);const body=await result.json();
 assert.equal(body.schema,'harrier-ideate-draft/6');assert.equal(body.mode,'server-mock');assert.deepEqual(body.brief,validateBrief(brief));assert.deepEqual(body.ideas,assembleProposals(templateProposals(brief),brief));assert.deepEqual(body.measurement,localDraft(approved).measurement);
 assert.equal(result.headers.get('cache-control'),'no-store');
});
test('auth, method, content type and approved schema fail closed before mock invocation',async()=>{
 let calls=0;const handle=service({mock:()=>{calls++;return [];}});
 await code(await handle(request(undefined,'bad')),401,'UNAUTHORIZED');
 await code(await handle(new Request('https://mock.invalid',{method:'GET'})),405,'METHOD_NOT_ALLOWED');
 await code(await handle(request('a','fixture-a',{headers:{authorization:'fixture-a','content-type':'text/plain'}})),415,'UNSUPPORTED_MEDIA');
 await code(await handle(request(JSON.stringify({...approved,principal:'b'}))),400,'INVALID_REQUEST');
 await code(await handle(request(JSON.stringify({...approved,approved:false}))),400,'INVALID_REQUEST');
 await code(await handle(request('{')),400,'INVALID_REQUEST');assert.equal(calls,0);
});
test('content length and streamed actual body bytes are independently bounded',async()=>{
 let calls=0;const handle=service({mock:()=>{calls++;return [];}});
 await code(await handle(request('a','fixture-a',{headers:{authorization:'fixture-a','content-type':'application/json','content-length':String(MAX_REQUEST_BYTES+1)}})),413,'BODY_TOO_LARGE');
 await code(await handle(request('x'.repeat(MAX_REQUEST_BYTES+1))),413,'BODY_TOO_LARGE');assert.equal(calls,0);
});
test('per-principal and global rate limits use a bounded window; body cannot set identity',async()=>{
 let now=1000;const handle=service({now:()=>now,userLimit:1,globalLimit:2});
 assert.equal((await handle(request())).status,200);await code(await handle(request()),429,'RATE_LIMITED');
 assert.equal((await handle(request(undefined,'fixture-b'))).status,200);await code(await handle(request(undefined,'fixture-b')),429,'RATE_LIMITED');
 now+=60_000;assert.equal((await handle(request())).status,200);
 const bounded=service({principalLimit:1});assert.equal((await bounded(request())).status,200);await code(await bounded(request(undefined,'fixture-b')),429,'RATE_LIMITED');
});
test('provider exceptions and invalid output return sanitized codes',async()=>{
 await code(await service({mock:()=>{throw Error('private credential');}})(request()),502,'MOCK_FAILED');
 await code(await service({mock:()=>[{title:'private raw output'}]})(request()),502,'INVALID_MOCK_OUTPUT');
});
test('timeout holds concurrency slot until uncooperative mock actually settles',async()=>{
 let finish;let started;const entered=new Promise(r=>{started=r;});let signal;
 const handle=service({timeoutMs:20,concurrentLimit:1,mock:(b,s)=>{signal=s;started();return new Promise(r=>{finish=()=>r(templateProposals(b));});}});
 const first=handle(request());await entered;
 await code(await handle(request(undefined,'fixture-b')),503,'BUSY');await code(await first,504,'TIMEOUT');assert.equal(signal.aborted,true);
 await code(await handle(request(undefined,'fixture-b')),503,'BUSY');finish();await new Promise(r=>setImmediate(r));
 const next=handle(request(undefined,'fixture-b'));await new Promise(r=>setImmediate(r));finish();assert.equal((await next).status,200);
});
test('slow body is cancelled at deadline, without invoking a mock',async()=>{
 let cancelled=false,calls=0;const stream=new ReadableStream({pull(){},cancel(){cancelled=true;}});
 const handle=service({timeoutMs:15,mock:()=>{calls++;return [];}});
 await code(await handle(request(stream,'fixture-a',{duplex:'half'})),504,'TIMEOUT');
 assert.equal(cancelled,true);assert.equal(calls,0);
});


test('all 27 mock briefs align with local v3 without impersonating local mode',async()=>{
 const handle=service({globalLimit:40,userLimit:40});
 for(const context of ['ecommerce','saas','content'])for(const goal of ['conversion','engagement','lead'])for(const friction of ['clarity','trust','effort']){
  const input=approveBrief(previewBrief({context,goal,friction,evidence:'none'}),true);
  const r=await handle(request(JSON.stringify(input)));assert.equal(r.status,200);
  const remote=await r.json(),local=localDraft(input);
  // Server text comes from outside the template code, so it must not claim template authorship.
  assert.ok(remote.ideas.every(x=>x.attribution.authoredBy==='external-proposal'&&x.attribution.templateId===null));
  const unattributed=d=>({...d,mode:'',ideas:d.ideas.map(x=>({...x,attribution:null}))});
  assert.deepEqual(unattributed(remote),unattributed(local));
  assert.equal(remote.measurement.status,'proposed-unverified');
  assert.throws(()=>validateLocalDraft(remote));
 }
});
test('mock cannot override measurement/evidence and clock failure is sanitized',async()=>{
 await code(await service({mock:b=>({ideas:templateProposals(b),measurement:{status:'verified'}})})(request()),502,'INVALID_MOCK_OUTPUT');
 await code(await service({now:()=>{throw Error('private clock failure');}})(request()),503,'BUSY');
});

test('authenticated account still needs the named capability, with no quota or mock work if refused', async () => {
 let took = 0, calls = 0;
 for (const authorize of [() => false, () => 'true', () => { throw Error('private store failure'); }]) {
  const handle=service({authorize,quota:{take:async()=>{took++;return true;}},mock:b=>{calls++;return templateProposals(b);}});
  await code(await handle(request()),403,'FORBIDDEN');
 }
 assert.equal(took,0);assert.equal(calls,0);
 assert.throws(()=>createMockService({authenticate:auth}),/INVALID_SERVICE_CONFIG/);
});
test('revocation after quota reservation prevents mock dispatch even for a previously authorized principal', async () => {
 let allowed=true, calls=0;const seen=[];
 const handle=service({authorize:async(p,f)=>{seen.push([p,f]);return allowed;},
  quota:{take:async()=>{allowed=false;return true;}}, mock:b=>{calls++;return templateProposals(b);}});
 await code(await handle(request()),403,'FORBIDDEN');
 assert.deepEqual(seen,[['a','liftharrier.ai-drafts'],['a','liftharrier.ai-drafts']]);assert.equal(calls,0);
});
