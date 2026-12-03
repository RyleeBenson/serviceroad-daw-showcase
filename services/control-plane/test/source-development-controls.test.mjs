import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionSourceDevelopmentEvidence,SOURCE_DEVELOPMENT_MAX_NEW_CODES} from '../src/source-development-controls.mjs';
import {hash,clone} from './source-use-fixture.mjs';
const observation=(id,start,end,description)=>({citationId:id,category:'energy',description,alternatives:[],confidence:{value:null,calibrated:false},sourceTimeEstimate:{startSeconds:start,endSeconds:end,origin:'source',precision:'model_estimate'},timingToleranceMs:2000});
const fixture=()=>({originalSource:{sampleCount:60*48000,sampleRateHz:48000},coverage:{completeOriginalSelection:true},observations:[observation('early',0,25,'A restrained low-density opening; exact pulse is unclear.'),observation('overlap',15,50,'Uneven attacks become more prominent; this is not a measured tempo.'),observation('late',40,59.99,'Relative intensity rises and falls toward the end, with uncertain boundaries.')]});
const direction={durationSeconds:120,style:'Instrumental acoustic guitar music.',instrumental:true};
test('complete source estimates, overlaps, gaps and conflicting descriptions remain bound in distinct controls',()=>{
 const input=fixture(),before=hash(input),result=partitionSourceDevelopmentEvidence(input,direction);
 assert.equal(hash(input),before);assert.ok(result.sections.length>1&&result.sections.length<=6);assert.equal(result.newCodes,3000);
 let cursor=0;for(const group of result.observations){assert.equal(group.startSample,cursor);cursor=group.endSample;assert.match(group.uncertainty,/not measured beats/);}assert.equal(cursor,input.originalSource.sampleCount);
 for(const observation of input.observations){assert.ok(result.observations.some(group=>group.evidenceExcerpt.includes(observation.citationId)));assert.ok(result.sections.some(section=>section.nativeStyle.includes(observation.description)));}
 assert.ok(result.observations.some(group=>group.evidenceExcerpt.includes('"noLocalizedObservation":true')));
 assert.ok(result.sections.every(section=>Buffer.byteLength(section.nativeStyle)<=4096));assert.ok(result.sections.at(-1).nativeStyle.includes('editorial musical ending'));
 assert.ok(result.sections.at(-1).endCode-result.sections.at(-1).startCode>1);
});
test('global prose cannot masquerade as a source-specific temporal progression',()=>{
 const input=fixture();for(const end of [60,59.99]){input.observations=[observation('global',0,end,'An energetic texture overall.')];
 assert.throws(()=>partitionSourceDevelopmentEvidence(input,direction),{code:'source_development_progression_unresolved'});}
});
test('true output artifact ceiling rejects instead of shortening, including one code above 4369',()=>{
 assert.equal(SOURCE_DEVELOPMENT_MAX_NEW_CODES,4369);
 assert.equal(partitionSourceDevelopmentEvidence(fixture(),{...direction,durationSeconds:4369/25}).newCodes,4369);
 assert.throws(()=>partitionSourceDevelopmentEvidence(fixture(),{...direction,durationSeconds:4370/25}),{code:'source_development_output_budget_exceeded'});
});
test('large complete evidence rejects with no truncated description or modified source',()=>{
 const input=fixture();input.observations[0].description='x'.repeat(20000);const before=hash(input);
 assert.throws(()=>partitionSourceDevelopmentEvidence(input,direction),{code:'source_development_control_budget_exceeded'});assert.equal(hash(input),before);
});

test('supplemental uncertainty preserves only exact admitted same-Song real-provider sets without changing cache authority',async()=>{
 const {retainedEvidenceFixture}=await import('./source-development-evidence-fixture.mjs');
 const {retainWholeSourceObservationAlternatives}=await import('../src/source-development-controls.mjs');
 const f=retainedEvidenceFixture(),other=retainedEvidenceFixture('new-unadmitted'),before=hash(f.reference);
 const result=retainWholeSourceObservationAlternatives(f.source,[f.reference,other.reference],{admittedReferences:[f.reference],songId:f.songId});
 assert.equal(result.observations.length,1);assert.equal(result.retainedAlternativeObservationSets.length,1);assert.equal(result.retainedAlternativeObservationSets[0].contextualAdmission,false);assert.equal(result.observations[0].contextualAdmission,false);assert.equal(hash(f.reference),before);assert.match(result.observations[0].description,/pulse is unclear/);
 for(const mutate of [r=>r.songId='foreign-song',r=>r.audioObservationSet.execution.evidenceClass='synthetic_fixture',r=>r.audioObservationSet.source=null]){
  const excluded=clone(f.reference);mutate(excluded);assert.equal(retainWholeSourceObservationAlternatives(f.source,[excluded],{admittedReferences:[excluded],songId:f.songId}).observations.length,0);
 }
 const changed=clone(f.reference);changed.contentHash='c'.repeat(64);assert.throws(()=>retainWholeSourceObservationAlternatives(f.source,[changed],{admittedReferences:[f.reference],songId:f.songId}),{code:'source_development_evidence_changed'});
});
