import {reviewPacket} from './review-packet.mjs';
import {previewBrief,approveBrief,localDraft,elementsFor,describeElement,describeReasonCheck,countRuledOut} from './core.mjs';
const $=id=>document.getElementById(id);
let preview=null,draft=null;
const elt=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
function hideMeasurement(){$('measurementPlan').hidden=true;$('measurementPlan').open=false;$('measurementFields').replaceChildren();}
function showMeasurement(m){
 const rows=[['Primary metric',m.primaryMetric],['Primary numerator',m.numerator],['Secondary metric',m.secondaryMetric],['Secondary numerator',m.secondaryNumerator],['Secondary metric use',m.secondaryUse],['Denominator',m.denominator],['Comparability',m.comparability],['Exposure',m.exposure],['Attribution window',m.window],['Guardrails',m.guardrails],['Instrumentation QA',m.qa],['Context check',m.contextCheck],['Decision plan',m.decision],['Checking the reason',m.reasonCheck],['Multiple hypotheses',m.multiplicity]];
 $('measurementFields').replaceChildren(...rows.flatMap(([label,value])=>[elt('dt',label),elt('dd',value)]));
 $('measurementPlan').hidden=false;
}
function ideaCard(idea){
 const card=document.createElement('article');card.className='result';
 const heading=elt('h3',idea.priority.order+'. '+idea.title);heading.id='idea-'+idea.id;card.setAttribute('aria-labelledby',heading.id);
 const list=document.createElement('dl');list.className='facts';
 const rows=[['Variant',idea.variant],['Control',idea.control],['Metrics',idea.primaryMetric+' (primary), '+idea.secondaryMetric+' (diagnostic)'],['Estimated effort',idea.effort],
  ['Confirm first',idea.experiment.prerequisite],...(idea.attribution.elements.length?[['On the page',idea.attribution.elements.map(e=>e.name+' ('+(e.status==='stated-by-author'?'you said it is there':'not confirmed')+')').join(', ')]]:[]),['Check the reason',describeReasonCheck(idea.experiment.reasonCheck)+'. Proposed and not verified.'],['Guardrail',idea.experiment.guardrail],['Next step',idea.experiment.nextStep],
  ['Based on','Template '+idea.attribution.templateId+' and the friction you selected. The rationale is an assumption. Not observed: '+idea.attribution.notObserved.join(', ')+'.']];
 list.append(...rows.flatMap(([label,value])=>[elt('dt',label),elt('dd',value)]));
 card.append(heading,elt('p',idea.hypothesis),list,elt('p',idea.evidence+' '+idea.limitations));
 return card;
}
function invalidate(){
 hideMeasurement();preview=null;draft=null;$('approved').checked=false;$('approved').disabled=true;$('generate').disabled=true;$('export').disabled=true;$('exportReview').disabled=true;
 $('previewOutput').textContent='Preview the selected brief first.';$('ideas').replaceChildren();$('status').textContent='';
}
const chosen=()=>({context:$('context').value,goal:$('goal').value,friction:$('friction').value,evidence:$('evidence').value});
const elementId=key=>'element-'+key;
// Ask only about elements that matter for this brief, and keep answers that still apply.
function showElements(){
 const kept=Object.fromEntries([...$('elementFields').querySelectorAll('select')].map(s=>[s.id,s.value]));
 $('elementFields').replaceChildren(...elementsFor(chosen()).map(key=>{
  const row=document.createElement('div'),label=elt('label',describeElement(key)),select=document.createElement('select');
  select.id=label.htmlFor=elementId(key);
  for(const [value,text] of [['unknown','Not sure'],['present','Yes, it is there'],['absent','No, it is missing']]){const option=elt('option',text);option.value=value;select.append(option);}
  select.value=kept[select.id]??'unknown';row.append(label,select);return row;
 }));
}
// A browser may restore native select values without a change event after Back.
function syncRestoredBrief(){
 const keys=elementsFor(chosen()).map(elementId);
 const present=[...$('elementFields').querySelectorAll('select')].map(s=>s.id);
 const differs=JSON.stringify(keys)!==JSON.stringify(present);
 if(differs)showElements();
 const current={...chosen(),elements:Object.fromEntries(elementsFor(chosen()).map(key=>[key,$(elementId(key)).value]))};
 if(differs||(preview&&JSON.stringify(preview.brief)!==JSON.stringify(current)))invalidate();
}
addEventListener('pageshow',()=>{syncRestoredBrief();setTimeout(syncRestoredBrief,0);});
$('brief').addEventListener('change',e=>{if(e.target.id==='approved')return;if(['context','goal','friction'].includes(e.target.id))showElements();invalidate();});
$('preview').addEventListener('click',()=>{invalidate();try{syncRestoredBrief();
 const brief=chosen();
 preview=previewBrief({...brief,elements:Object.fromEntries(elementsFor(brief).map(key=>[key,$(elementId(key)).value]))});
 $('previewOutput').textContent=JSON.stringify(preview,null,2);$('approved').disabled=false;$('status').textContent='Only these synthetic choices will be used; nothing is transmitted.';
 }catch{$('status').textContent='Choose a valid synthetic brief.';}});
$('approved').addEventListener('change',()=>{$('generate').disabled=!preview||!$('approved').checked;draft=null;hideMeasurement();$('ideas').replaceChildren();$('export').disabled=true;$('exportReview').disabled=true;});
$('brief').addEventListener('submit',e=>{e.preventDefault();try{syncRestoredBrief();
 draft=localDraft(approveBrief(preview,$('approved').checked));$('ideas').replaceChildren();showMeasurement(draft.measurement);
 for(const idea of draft.ideas)$('ideas').append(ideaCard(idea));
 const n=draft.ideas.length,out=countRuledOut(draft.brief);$('status').textContent=n+(n===1?' template hypothesis':' template hypotheses')+' generated locally, ordered by estimated effort; no AI call.'+(out?' '+out+(out===1?' template was':' templates were')+' left out because of what is missing.':'');$('export').disabled=false;$('exportReview').disabled=false;
 }catch(error){draft=null;hideMeasurement();$('ideas').replaceChildren();$('export').disabled=true;$('exportReview').disabled=true;$('status').textContent=error.message==='NO_APPLICABLE_TEMPLATE'?'No template fits, because every idea needs something you marked as missing. Try another friction.':'Preview and approve valid synthetic inputs before generating.';}});
$('export').addEventListener('click',()=>{if(!draft)return;const file=new Blob([JSON.stringify(draft,null,2)],{type:'application/json'});const url=URL.createObjectURL(file);const link=document.createElement('a');link.href=url;link.download='liftharrier-draft.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('status').textContent='JSON export prepared.';});
$('exportReview').addEventListener('click',()=>{if(!draft)return;const file=new Blob([reviewPacket(draft)],{type:'text/markdown;charset=utf-8'});const url=URL.createObjectURL(file);const link=document.createElement('a');link.href=url;link.download='liftharrier-review.md';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('status').textContent='Unreviewed practitioner packet prepared.';});
showElements();
invalidate();
