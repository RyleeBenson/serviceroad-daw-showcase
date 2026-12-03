import test from 'node:test';import assert from 'node:assert/strict';
import {validateMusicalPlan} from '../src/musical-plan.mjs';
import {observedReference} from './fixtures/production-fixture.mjs';
const beat=n=>({n,d:1});
function plan(reference){return{schemaVersion:1,brief:'Develop the source gesture into a reversible instrumental idea.',style:'Open texture with space',durationSeconds:4,parts:[{id:'lead',name:'Gesture',role:'Develop a musical idea',kind:'pitched',required:true}],occurrences:[{id:'a',name:'Idea',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['lead'],harmonicIntent:'Unresolved source pitches may be reinterpreted',recurringIdeaIds:[],transitionIntent:'Finish the phrase'}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],vocalTreatment:'Instrumental',lyrics:[],referenceUses:reference?[{referenceId:reference.id,role:'Advisory phrase shape only',exact:false}]:[],protectedMaterial:[],ending:{occurrenceId:'a',intent:'Finish'},openChoices:[]};}
test('one Plan approval can authorize advisory estimates without changing any reference facts',async()=>{
 const reference=await observedReference('mouth-guitar'),before=structuredClone(reference),musical=plan(reference);
 assert.doesNotThrow(()=>validateMusicalPlan(musical,{references:[reference],forApproval:true}));assert.deepEqual(reference,before);assert.equal(reference.reviewState,'needs_review');assert.equal(reference.audioObservationSet.claims.exactNotesRecovered,false);assert.equal(reference.audioObservationSet.review.state,'needs_review');
});
test('Plan-level advisory approval never promotes uncertain audio to exact notes or preservation locks',async()=>{
 const reference=await observedReference(),musical=plan(reference);musical.referenceUses[0].exact=true;
 assert.throws(()=>validateMusicalPlan(musical,{references:[reference],forApproval:true}),/exact notes|exact reference/);
 musical.referenceUses[0].exact=false;musical.protectedMaterial=[{referenceId:reference.id,description:'Lock every exact note'}];assert.throws(()=>validateMusicalPlan(musical,{references:[reference],forApproval:true}),/exact reviewed/);
});
test('manual audio guidance and idea-only planning remain available without invented listening evidence',()=>{
 const reference={id:'owner-audio-reference',kind:'audio',reviewState:'needs_review',observations:'Use this rhythm as loose phrase guidance; pitch remains unknown.'};assert.doesNotThrow(()=>validateMusicalPlan(plan(reference),{references:[reference],forApproval:true}));
 assert.doesNotThrow(()=>validateMusicalPlan(plan(null),{references:[],forApproval:true}));
 const empty={...reference,observations:''};assert.throws(()=>validateMusicalPlan(plan(empty),{references:[empty],forApproval:true}),/needs analyzed findings/);
});
