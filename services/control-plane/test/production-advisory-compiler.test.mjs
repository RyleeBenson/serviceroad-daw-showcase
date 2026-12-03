import test from 'node:test';import assert from 'node:assert/strict';
import {compileSongCommit} from '../src/commit.mjs';
import {productionHash} from '../src/production-decision.mjs';
import {referenceSetHash} from '../src/musical-plan.mjs';
import {stableUuid} from '../src/domain.mjs';
import {musicalReferenceContext} from '../src/music-reference-context.mjs';
import {productionFixture,observedReference,addAdvisory,ids,runtime,operation} from './fixtures/production-fixture.mjs';
import {audioPerceptionFixture} from './fixtures/audio-perception-fixtures.mjs';
function compile(f,{review=true}={}){const document={...f.source.document,production:f.decision},planReview=review?{id:stableUuid('plan-advisory-review').toUpperCase(),songId:ids.song.toUpperCase(),planRevisionId:ids.base.toUpperCase(),planSha256:productionHash(document),referenceSetSha256:referenceSetHash(f.source.references)}:null;return compileSongCommit({song:{id:ids.song,projectId:ids.project},plan:{songPlanId:ids.song,currentRevision:{id:ids.base,parentRevisionId:null,revisionNumber:1,createdAt:'2026-10-01T00:00:00Z',document}},envelope:f.envelope,renderer:runtime,productionReferences:f.source.references,productionPlanReview:planReview});}
test('one exact Plan approval permits uncertain advisory audition without confirming source facts or uncertainty issues',async()=>{
 const reference=await observedReference(),before=structuredClone(reference),f=productionFixture([reference]);addAdvisory(f,reference);f.decision.openIssues.push({id:'uncertain-pitch',kind:'uncertainty',message:'Exact pitch is unresolved; only the general articulation guides this audition.',operationIds:[]});
 assert.equal(compile(f,{review:false}).productionCompilation.status,'review_required');const result=compile(f);assert.equal(result.productionCompilation.status,'executable',JSON.stringify(result.productionCompilation.unsatisfiedRequirements));
 assert.ok(result.productionCompilation.binding.planReviewHash);assert.ok(result.productionCompilation.operations.some(op=>op.validationChecks.some(check=>check.authority==='plan_advisory_review'&&check.passed)));
 assert.deepEqual(reference,before);assert.equal(reference.reviewState,'needs_review');assert.equal(reference.audioObservationSet.claims.exactNotesRecovered,false);
 f.decision.intent.hardRequirements.push({id:'exact',capability:'exact_score_adherence',description:'Require exact notes in the waveform'});assert.equal(compile(f).productionCompilation.status,'capability_blocked');
});
test('exact saved manual source guidance reaches advisory controls without inventing a native listening attempt',()=>{
 const raw=audioPerceptionFixture('hum',{flat:true,songId:ids.song}),{id,contentHash,...snapshot}=raw.snapshot;
 const fields={...snapshot,observations:'Use my sustained recording as a gently entering texture; exact pitch is not required.',intendedRole:'soft entering texture'};
 const reference={...fields,id,contentHash:productionHash(fields)},f=productionFixture([reference]),citation=`${id}:owner_observations`,materialId='manual-guidance';
 f.decision.materials=[{id:materialId,sourceReferences:[{referenceId:id,contentHash:reference.contentHash}],observationIds:[citation],roleProposal:'Develop the owner-described soft texture.',intentOrigin:'inference',preserveDimensions:[],changeDimensions:['energy'],uncertainDimensions:['pitch_contour']}];
 f.decision.operations.push(operation('use_reference_traits',{materialIds:[materialId],parameters:{acknowledgedAdvisory:true,traits:[{materialId,dimension:'energy',description:fields.observations,observationIds:[citation]}]},evidenceIds:[citation]}));
 const result=compile(f);assert.equal(result.productionCompilation.status,'executable',JSON.stringify(result.productionCompilation.unsatisfiedRequirements));const traits=result.productionCompilation.operations.find(op=>op.kind==='use_reference_traits');assert.deepEqual(traits.evidenceKinds,['owner_supplied_guidance']);assert.equal(traits.listeningClaim,false);assert.equal(traits.consumedSourceHashes[0].observationSetHash,null);assert.ok(result.request.options.style.includes(fields.observations));
 const context=musicalReferenceContext([reference])[0];assert.equal(context.audioObservationSet,undefined);assert.equal(context.ownerGuidanceEvidence[0].id,citation);assert.equal(context.ownerGuidanceEvidence[0].text,fields.observations);
});
