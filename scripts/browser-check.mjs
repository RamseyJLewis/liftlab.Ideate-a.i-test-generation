import assert from 'node:assert/strict';
import {runBrowserChecks} from './browser-harness.mjs';
await runBrowserChecks(async b=>{
 assert.ok(await b.evaluate('return document.images.length > 0 && [...document.images].every(i=>i.complete && i.naturalWidth>0 && i.getAttribute("alt")==="")'));
 assert.ok(await b.evaluate('return document.querySelector("link[rel=icon]")?.getAttribute("href")?.endsWith(".png") === true'));
 assert.equal(await b.evaluate('return getComputedStyle(document.body).backgroundColor'),'rgb(16, 24, 32)');
 assert.equal(await b.evaluate('return getComputedStyle(document.querySelector(".primary")).backgroundColor'),'rgb(223, 191, 136)');
 assert.equal(await b.evaluate('return getComputedStyle(document.querySelector(".primary")).color'),'rgb(16, 24, 32)');
 assert.equal(await b.disabled('#approved'),true);assert.equal(await b.disabled('#generate'),true);assert.equal(await b.disabled('#export'),true);assert.equal(await b.hidden('#measurementPlan'),true);
 await b.accessible('start, desktop');
 await b.focus('#preview');await b.keyboard('\uE007');assert.equal(await b.disabled('#approved'),false);assert.equal(await b.disabled('#generate'),true);
 const preview=JSON.parse(await b.read('#previewOutput'));assert.equal(preview.schema,'harrier-ideate-brief/3');assert.equal(preview.source,'synthetic-fixture');assert.equal(Object.keys(preview.brief).length,5);assert.deepEqual(preview.brief.elements,{cta:'unknown',options:'unknown'});
 await b.focus('#approved');await b.keyboard(' ');assert.equal(await b.disabled('#generate'),false);
 await b.click('#generate');assert.equal(await b.count('#ideas article'),3);assert.match(await b.read('#status'),/no AI call/);
 const draft=JSON.parse(await b.download('#export','liftharrier-draft.json'));assert.equal(draft.schema,'harrier-ideate-draft/6');assert.equal(draft.mode,'offline-template');assert.equal(draft.ideas.length,3);assert.equal(draft.measurement.status,'proposed-unverified');assert.match(draft.measurement.denominator,/randomized participants/);assert.equal(await b.hidden('#measurementPlan'),false);
 const packet=await b.download('#exportReview','liftharrier-review.md');assert.match(packet,/UNREVIEWED/);assert.doesNotMatch(packet,/\bundefined\b/i);assert.match(packet,/Proposed measurement contract/);assert.equal((packet.match(/- \[ \]/g)||[]).length,18);
 assert.equal(draft.ideas[0].attribution.evidence.level,'none');assert.match(await b.read('#ideas'),/Collect authorized evidence/);assert.equal((await b.read('#ideas')).match(/\(expected to (?:rise|fall)\)/g).length,3);
 await b.set('#evidence','analytics');assert.equal(await b.disabled('#approved'),true);assert.equal(await b.count('#ideas article'),0);
 await b.set('#goal','lead');assert.equal(await b.disabled('#approved'),true);assert.equal(await b.disabled('#generate'),true);assert.equal(await b.disabled('#export'),true);assert.equal(await b.disabled('#exportReview'),true);assert.equal(await b.count('#ideas article'),0);assert.equal(await b.hidden('#measurementPlan'),true);
 await b.click('#preview');await b.click('#approved');await b.click('#generate');assert.match(await b.read('#ideas'),/Lead completion rate/);assert.match(await b.read('#ideas'),/analytics show where/);assert.match(await b.read('#measurementFields'),/successful lead submission/);await b.click('#measurementPlan summary');assert.equal(await b.evaluate('return document.querySelector("#measurementPlan").open'),true);
 await b.accessible('results, desktop');await b.screenshot('ideate-desktop');await b.evaluate('document.querySelector("#measurementPlan").scrollIntoView({block:"center"})');await b.screenshot('ideate-detail');await b.evaluate('document.querySelector("#ideas").scrollIntoView({block:"start"})');await b.screenshot('ideate-cards');await b.viewport(390,844,true);await b.layout(390);await b.accessible('results, mobile');await b.viewport(320,844,true);await b.layout(320);await b.accessible('results, 320 px');await b.viewport(390,844,true);await b.screenshot('ideate-mobile');await b.evaluate('document.querySelector("#ideas").scrollIntoView({block:"start"})');await b.screenshot('ideate-cards-mobile');
 await b.click('#approved');assert.equal(await b.disabled('#generate'),true);assert.equal(await b.disabled('#export'),true);
 // Page elements change with the brief, rule ideas out, and can rule out every idea.
 await b.viewport(1280,900);await b.set('#context','content');await b.set('#goal','lead');await b.set('#friction','effort');
 assert.equal(await b.count('#elementFields select'),1);await b.set('#element-form','absent');
 await b.click('#preview');await b.click('#approved');await b.click('#generate');assert.equal(await b.count('#ideas article'),1);assert.match(await b.read('#status'),/1 template hypothesis .*2 templates were left out/);await b.accessible('one idea');await b.screenshot('ideate-elements');
 await b.set('#goal','engagement');await b.set('#friction','trust');assert.equal(await b.count('#elementFields select'),2);
 for(const id of ['authorship','commercial'])await b.set('#element-'+id,'absent');
 await b.click('#preview');await b.click('#approved');await b.click('#generate');assert.equal(await b.count('#ideas article'),0);assert.match(await b.read('#status'),/No template fits/);assert.equal(await b.disabled('#export'),true);
 // Browser history may restore native select values without firing change.
 await b.evaluate('document.querySelector("#context").value="saas";document.querySelector("#goal").value="lead";window.dispatchEvent(new PageTransitionEvent("pageshow"));');
 assert.equal(await b.count('#elementFields select'),4);assert.equal(await b.disabled('#generate'),true);
 await b.click('#preview');const restored=JSON.parse(await b.read('#previewOutput'));assert.equal(restored.brief.context,'saas');assert.equal(restored.brief.goal,'lead');assert.equal(await b.disabled('#approved'),false);
 console.log('Ideate: explicit approval, keyboard controls, three templates, JSON download, edit/revoke invalidation, mobile layout.');
});
