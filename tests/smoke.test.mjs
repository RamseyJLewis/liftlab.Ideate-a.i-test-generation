import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIdeas, previewBrief, approveBrief, validateApprovedBrief, localDraft } from '../demo/core.mjs';
import { readFileSync } from 'node:fs';
const brief={context:'ecommerce',goal:'conversion',friction:'trust',evidence:'none'};
const approval=()=>approveBrief(previewBrief(brief),true);
test('three valid stable reviewable drafts for all 27 supported briefs',()=>{
 for(const context of ['ecommerce','saas','content'])for(const goal of ['conversion','engagement','lead'])for(const friction of ['clarity','trust','effort']){
  const b={context,goal,friction,evidence:'none'}, a=generateIdeas(b);
  assert.equal(a.length,3);assert.deepEqual(a,generateIdeas(b));
  assert.ok(a.every(x=>x.hypothesis.includes('may improve')&&x.evidence.includes('Hypothesis only')));
 }
});
test('strict synthetic input rejects extra fields, inherited names, arbitrary text, accessors and missing fields',()=>{
 for(const x of [null,'unknown','constructor','__proto__'])assert.throws(()=>generateIdeas({...brief,context:x}));
 for(const b of [{...brief,url:'https://example.test'}, {...brief,friction:'private text'}, {...brief,evidence:'proven'}, {context:'saas',goal:'lead',friction:'trust'}, {context:brief.context}, Object.create(brief)])assert.throws(()=>previewBrief(b));
 let called=false;const accessor={...brief};Object.defineProperty(accessor,'context',{enumerable:true,get(){called=true;return 'ecommerce';}});assert.throws(()=>previewBrief(accessor));assert.equal(called,false);
});
test('preview does not authorize generation, explicit approval and exact schema required',()=>{
 const p=previewBrief(brief);assert.equal(p.source,'synthetic-fixture');assert.throws(()=>localDraft(p));assert.throws(()=>approveBrief(p,false));
 assert.throws(()=>validateApprovedBrief({...approval(),approved:'true'}));assert.throws(()=>validateApprovedBrief({...approval(),source:'captured-page'}));
 assert.throws(()=>validateApprovedBrief({...approval(),secret:'example'}));assert.equal(localDraft(approval()).mode,'offline-template');
});
test('preview UI preserves explicit approval and no-network CSP; result rendering uses textContent',()=>{
 const html=readFileSync(new URL('../demo/index.html',import.meta.url),'utf8');
 for(const id of ['preview','previewOutput','approved','generate','export'])assert.ok(html.includes('id="'+id+'"'));
 assert.match(html,/connect-src 'none'/);assert.match(html,/id="approved" type="checkbox" disabled/);assert.match(html,/id="generate"[^>]+disabled/);
 const js=readFileSync(new URL('../demo/app.mjs',import.meta.url),'utf8');assert.match(js,/textContent/);assert.doesNotMatch(js,/innerHTML|fetch\(/);
});
test('the page calls itself a development preview and claims no practitioner review',()=>{
 const html=readFileSync(new URL('../demo/index.html',import.meta.url),'utf8');
 assert.match(html,/LiftHarrier · Development preview/);assert.match(html,/This development preview uses predefined inputs/);
 assert.doesNotMatch(html,/local demonstration|offline demonstration|practitioner[- ](?:validated|approved|reviewed)|(?:validated|reviewed|approved) by/i);
});
