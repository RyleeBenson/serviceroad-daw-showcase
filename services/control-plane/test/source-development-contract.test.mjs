import test from 'node:test';
import assert from 'node:assert/strict';
import {audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {sourceUseRouteCapabilities} from '../src/source-use-obligations.mjs';
import {audioPlanSourceListeningScope} from '../src/audio-plan-source-listening.mjs';
import {createPlanAudioState,validatePlanAudioSteps} from '../src/plan-audio-steps.mjs';
import {sourceFixture,resolveIntent,hash,clone} from './source-use-fixture.mjs';
import {sourceDevelopmentFixture as fixture} from './source-development-fixture.mjs';
test('fresh V6 compiles every independent source role and full range with no notation prerequisite',()=>{
 const f=fixture(),before=hash(f.raw),plan=validateAudioPlanProposal(f.raw,f.options),op=plan.steps[0].operation;
 assert.equal(hash(f.raw),before);assert.equal(op.kind,'source_developed_recording');assert.equal(op.semanticSourceUses.length,2);
 assert.deepEqual(op.semanticSourceUses.map(use=>[use.role,use.transcription]),[['musical_material','not_required'],['semantic_progression','not_required']]);
 assert.deepEqual(op.semanticSourceUses.map(use=>use.binding.sourceIdentity.endSample),[240*48000,57*48000]);
 const scope=audioPlanSourceListeningScope(plan.steps[0]);assert.equal(scope.sources.length,1);assert.equal(scope.sources[0].use.role,'semantic_progression');assert.equal(scope.sources[0].windows.length,1);assert.equal(scope.sources[0].originalSource.endSample,57*48000);
 const state=createPlanAudioState({action:f.action,admission:f.admission,plan,sourceUseResolution:f.record.sourceUseResolution});
 assert.equal(validatePlanAudioSteps(state).sourceUseResolution.resolutionSha256,f.record.sourceUseResolution.resolutionSha256);
});
test('new candidate rejects planner-written bindings and arbitrary primary substitution',()=>{
 for(const mutation of [raw=>raw.steps[0].operation.semanticSourceUses=[],raw=>raw.steps[0].source.assetId=raw.steps[0].source.assetId.replace(/^./,raw.steps[0].source.assetId[0]==='a'?'b':'a')]){
  const f=fixture();mutation(f.raw);assert.throws(()=>validateAudioPlanProposal(f.raw,f.options));
 }
});
test('private audition capability is structural and never claims source transformation or rhythm qualification',()=>{
 const c=sourceUseRouteCapabilities('source_developed_recording');assert.equal(c.privateAuditionOnly,true);assert.equal(c.sourceTransformationQualified,false);assert.equal(c.timedProgressionControl,false);assert.equal(c.experimentalTimedProgressionControl,true);
});

test('experimental adapter rejects vocals and oversized duration before listening or preparation',()=>{
 for(const change of [{instrumental:false},{durationSeconds:174.8}]){
  const f=fixture();Object.assign(f.raw.steps[0].operation,change);assert.throws(()=>validateAudioPlanProposal(f.raw,f.options),{code:'source_development_contract_invalid'});
 }
});
test('published source-developed output retains exact native lineage and cannot become an unrelated generated Take',()=>{
 const f=fixture(),plan=validateAudioPlanProposal(f.raw,f.options),step=plan.steps[0];
 const state=createPlanAudioState({action:f.action,admission:f.admission,plan,sourceUseResolution:f.record.sourceUseResolution});
 const uuid=f.action.id,proof={version:'source-development-output-lineage-v1',nativeWireSha256:'1'.repeat(64),sourceUseDispatchSha256:'2'.repeat(64),obligationsSha256:step.operation.sourceUseObligationsSha256,stepSha256:hash(step),nativeReceiptSha256:'3'.repeat(64),receiptAssetId:uuid,generationId:uuid,nativeExecutionVerified:true,qualification:'experimental_unqualified',musicalAcceptance:false,originalsUnchanged:true,separateRecording:true};
 const output={childActionId:uuid,assetId:uuid,sha256:'4'.repeat(64),takeIds:[uuid],sampleRateHz:48000,channels:2,decodedSampleCount:48000,byteCount:384044,sourceKind:'generated_audio',resultSha256:'5'.repeat(64),sourceDevelopment:proof};
 state.stepStates[0]={...state.stepStates[0],status:'draft_saved',output};
 assert.equal(validatePlanAudioSteps(state).stepStates[0].output.sourceDevelopment.nativeReceiptSha256,proof.nativeReceiptSha256);
 for(const mutation of [s=>delete s.stepStates[0].output.sourceDevelopment,s=>s.stepStates[0].output.sourceDevelopment.stepSha256='a'.repeat(64),s=>s.stepStates[0].output.sourceDevelopment.musicalAcceptance=true]){
  const changed=clone(state);mutation(changed);assert.throws(()=>validatePlanAudioSteps(changed),{code:'audio_plan_state_invalid'});
 }
});

test('original admitted owner reference, not an earlier UUID analysis attachment, owns listening context',async()=>{
 const {selectSourceDevelopmentReference}=await import('../src/source-development-contract.mjs');
 const entries=[{referenceId:'a-analysis',sourceKey:'wrong'},{referenceId:'z-original',sourceKey:'right'}];
 const refs=[{id:'a-analysis',intendedRole:'general',audioObservationSet:{},provenance:{perceptionAttemptId:'synthetic'}},{id:'z-original',intendedRole:'changing intensity over time',provenance:{source:'workstation_audio_upload'}}];
 assert.equal(selectSourceDevelopmentReference(entries,refs).sourceKey,'right');assert.equal(refs[0].intendedRole,'general');
 assert.throws(()=>selectSourceDevelopmentReference([entries[0]],refs),{code:'source_development_reference_ambiguous'});
 assert.throws(()=>selectSourceDevelopmentReference([...entries,{referenceId:'other-owner',sourceKey:'other'}],[...refs,{id:'other-owner',intendedRole:'different owner role',provenance:{source:'owner_intake'}}]),{code:'source_development_reference_ambiguous'});
 assert.throws(()=>selectSourceDevelopmentReference([...entries,{referenceId:'another',sourceKey:'also-original'}],[...refs,{id:'another',provenance:{source:'workstation_audio_upload'}}]),{code:'source_development_reference_ambiguous'});
});

test('long primary remains wholly native material without inheriting five extra provider-listening windows',()=>{
 const f=fixture({primarySeconds:600}),plan=validateAudioPlanProposal(f.raw,f.options),step=plan.steps[0],scope=audioPlanSourceListeningScope(step);
 assert.equal(step.operation.semanticSourceUses.find(use=>use.role==='musical_material').binding.sourceIdentity.endSample,600*48000);
 assert.equal(scope.sources.length,1);assert.equal(scope.sources[0].use.role,'semantic_progression');assert.equal(scope.sources[0].windows.length,1);assert.equal(scope.sources[0].windows[0].source.startSample,0);assert.equal(scope.sources[0].windows[0].source.endSample,57*48000);
});
