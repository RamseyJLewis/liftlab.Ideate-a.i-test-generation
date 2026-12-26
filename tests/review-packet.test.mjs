import test from 'node:test';
import assert from 'node:assert/strict';
import {approveBrief,previewBrief,localDraft} from '../demo/core.mjs';
import {reviewPacket,RUBRIC,RUBRIC_VERSION} from '../demo/review-packet.mjs';
test('all 27 synthetic briefs create unreviewed practitioner packets with three full checklists',()=>{
 for(const context of ['ecommerce','saas','content'])for(const goal of ['conversion','engagement','lead'])for(const friction of ['clarity','trust','effort']){
  const d=localDraft(approveBrief(previewBrief({context,goal,friction,evidence:'none'}),true)),r=reviewPacket(d);
  assert.match(r,/Status: UNREVIEWED/);assert.doesNotMatch(r,/\bundefined\b/i);assert.ok(r.includes(RUBRIC_VERSION));assert.equal((r.match(/- \[ \]/g)||[]).length,3*RUBRIC.length);
  for(const idea of d.ideas){assert.ok(r.includes(idea.title));assert.ok(r.includes(idea.primaryMetric));}
  assert.ok(r.includes('Decision: pending'));assert.doesNotMatch(r,/- \[x\]/i);
 }
});
test('unapproved, unsupported modes or malformed drafts cannot become a review packet',()=>{
 const d=localDraft(approveBrief(previewBrief({context:'saas',goal:'lead',friction:'effort',evidence:'none'}),true));
 assert.throws(()=>reviewPacket({...d,mode:'server-mock'}));assert.throws(()=>reviewPacket({...d,ideas:[]}));
 assert.throws(()=>reviewPacket(null));assert.throws(()=>reviewPacket(previewBrief(d.brief)));
});
