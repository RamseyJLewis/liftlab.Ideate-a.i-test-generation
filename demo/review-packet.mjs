// A local human-review artifact, not an automated evidence/quality score.
import {validateLocalDraft,describeEvidence,describeFriction,describeElement,describeReasonCheck} from './core.mjs';
import {RUBRIC,RUBRIC_VERSION} from './rubric.mjs';
export {RUBRIC,RUBRIC_VERSION};
const md=s=>String(s).replace(/[\\`*_{}\[\]<>#|!]/g,'\\$&');
export function reviewPacket(draft){
 const {brief,ideas,measurement}=validateLocalDraft(draft);
 return [
 '# LiftHarrier — Experiment review packet',
 '',
 'Status: UNREVIEWED — synthetic template hypotheses, not AI-generated or measured results.',
 'Rubric: '+RUBRIC_VERSION,
 '',
 '## Synthetic brief',
 '- Page type: '+md(brief.context),
 '- Goal: '+md(brief.goal),
 '- Suspected friction: '+md(describeFriction(brief.friction)),
 '- Evidence held by the author (self-reported, not inspected): '+md(describeEvidence(brief.evidence)),
 ...Object.entries(brief.elements).map(([k,v])=>'- '+md(describeElement(k))+': '+{unknown:'not confirmed',present:'stated as present, not inspected',absent:'stated as missing'}[v]),
 '',
 '## Proposed measurement contract (unverified)',
 '- Primary metric: '+md(measurement.primaryMetric),
 '- Primary numerator: '+md(measurement.numerator),
 '- Secondary metric: '+md(measurement.secondaryMetric),
 '- Secondary numerator: '+md(measurement.secondaryNumerator),
 '- Secondary metric use: '+md(measurement.secondaryUse),
 '- Denominator: '+md(measurement.denominator),
 '- Comparability: '+md(measurement.comparability),
 '- Exposure: '+md(measurement.exposure),
 '- Attribution window: '+md(measurement.window),
 '- Guardrails: '+md(measurement.guardrails),
 '- Instrumentation QA: '+md(measurement.qa),
 '- Context check: '+md(measurement.contextCheck),
 '- Decision plan: '+md(measurement.decision),
 '- Checking the reason: '+md(measurement.reasonCheck),
 '- Multiple hypotheses: '+md(measurement.multiplicity),
 '',
 '## How to review',
 'Tick a question only when the idea fully meets it:',
 ...RUBRIC.map(x=>'- '+md(x.question)+' '+md(x.anchors[2])),
 '',
 ...ideas.flatMap(idea=>[
  '## '+md(idea.title),'',
  '**Hypothesis:** '+md(idea.hypothesis),
  '**Control:** '+md(idea.control),
  '**Variant:** '+md(idea.variant),
  '**Primary / secondary metric:** '+md(idea.primaryMetric)+' / '+md(idea.secondaryMetric),
  '**Effort estimate:** '+md(idea.effort),
  '**Rationale (assumption):** '+md(idea.rationale),
  '**Check the reason:** '+md(describeReasonCheck(idea.experiment.reasonCheck))+'. Proposed and not verified.',
  '**Source:** template '+md(idea.attribution.templateId)+'; friction selected in the brief',
  '**Not observed:** '+md(idea.attribution.notObserved.join(', ')),
  '**Confirm first:** '+md(idea.experiment.prerequisite),
  ...(idea.attribution.elements.length?['**Page elements:** '+md(idea.attribution.elements.map(e=>e.name+' ('+(e.status==='stated-by-author'?'stated by the author':'not confirmed')+')').join(', '))]:[]),
  '**Guardrail for this change:** '+md(idea.experiment.guardrail),
  '**Suggested next step:** '+md(idea.experiment.nextStep),
  '**If not supported:** '+md(idea.experiment.ifNotSupported),
  '**Order:** '+idea.priority.order+'. '+md(idea.priority.basis),
  '**Evidence / limits:** '+md(idea.evidence)+' '+md(idea.limitations),'',
  '### Practitioner review',
  ...RUBRIC.map(x=>'- [ ] '+md(x.question)),
  '',
  'Decision: pending (accept / revise / reject)',''
 ]),
 'Do not launch an experiment until the responsible practitioner has reviewed the brief, plan, and decision rule.',''
 ].join('\n');
}
