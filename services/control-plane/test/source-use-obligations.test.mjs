import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAudioPlanAdmission,assertAudioPlanAdmissionBinding,audioPlanPlanningRequest} from '../src/audio-plan-contract.mjs';
import {assertAudioPlanSourceUseAdmission,assertSourceUseRoute,assertSourceUsePlan,bindSourceUseDispatch,assertSourceUseDispatch,
  bindExplicitNotationAudition,rebindPreparedSourceUseDispatch,sourceUseRouteCapabilities} from '../src/source-use-obligations.mjs';
import {sourceIntentRequest,compileSourceIntentResolution} from '../src/source-intent-contract.mjs';
import {advanceAudioPlanReinterpretation} from '../src/audio-plan-reinterpretation.mjs';
import {sourceFixture,resolveIntent,intentValue,sourceStep,hash,clone,id} from './source-use-fixture.mjs';

test('fresh immutable admission precedes route choice; two from_request sources stay distinct until independent resolution',()=>{
  const f=sourceFixture(),before=hash(f.record.immutable),base=f.admission.sourceSelection.sourceUseObligations;
  assert.deepEqual(base.sources.map(use=>use.requiredUse),['unresolved_source_role','unresolved_source_role']);
  assert.throws(()=>audioPlanPlanningRequest(f.record),{code:'source_use_intent_required'});
  resolveIntent(f.record);
  assert.equal(hash(f.record.immutable),before);
  const resolved=f.record.sourceUseResolution.obligations;
  assert.deepEqual(resolved.sources.map(use=>use.requiredUse),['generator_waveform_codes','timed_progression_control']);
  assert.equal(resolved.sources[1].sourceIdentity.endSample,57*48000);
  const planner=audioPlanPlanningRequest(f.record);
  assert.equal(planner.input.sourceUseObligations.obligationsSha256,resolved.obligationsSha256);
  assert.match(planner.instructions,/independently retained owner intent/);
});
test('source-development cannot be relabeled as notation, reconstruction, continuation or sampling',()=>{
  const f=sourceFixture();resolveIntent(f.record);const before=hash(f.record);
  for(const kind of ['reinterpret_recording','generate_contextual_part','reconstruct_recording','continue_recording','perform_composed_part'])
    assert.throws(()=>assertAudioPlanSourceUseAdmission({record:f.record,step:sourceStep(f.record,kind)}),error=>['source_use_operation_mismatch','source_use_waveform_required'].includes(error.code));
  assert.equal(hash(f.record),before);
});
test('route-neutral intent requires complete assignments, real evidence and explicit notation/reference intent',()=>{
  for(const mutation of [
    value=>value.sources.pop(),
    value=>value.sources[0].evidence[0].quote='Invented instruction',
    value=>value.sources[0].relationship='notation_interpretation',
    value=>{value.sources[0].role='sonic_reference';value.sources[0].relationship='reference_only';},
    value=>value.sources[1].sourceKey=value.sources[0].sourceKey
  ]){
    const f=sourceFixture();resolveIntent(f.record);const attempt=clone(f.record.attempts.source_intent);
    mutation(attempt.completion.value);attempt.completionSha256=hash(attempt.completion);
    assert.throws(()=>compileSourceIntentResolution({base:f.admission.sourceSelection.sourceUseObligations,attempt,ownerText:f.request.message}));
  }
});
test('explicit owner roles cannot be weakened by the independent interpreter',()=>{
  const f=sourceFixture({roles:['musical_material','semantic_progression']});resolveIntent(f.record);
  const attempt=clone(f.record.attempts.source_intent);attempt.completion.value.sources[1].role='sonic_reference';attempt.completion.value.sources[1].relationship='reference_only';attempt.completion.value.sources[1].semanticProgression=false;attempt.completionSha256=hash(attempt.completion);
  assert.throws(()=>compileSourceIntentResolution({base:f.admission.sourceSelection.sourceUseObligations,attempt,ownerText:f.request.message}),{code:'source_use_owner_role_changed'});
});
test('unknown experimental executors are not qualified by a name or a request',()=>{
  const capability=sourceUseRouteCapabilities('invented_source_development');
  assert.equal(capability.inputClass,'unqualified');assert.equal(capability.sourceTransformationQualified,false);assert.equal(capability.timedProgressionControl,false);
  const f=sourceFixture();resolveIntent(f.record);
  assert.throws(()=>assertAudioPlanSourceUseAdmission({record:f.record,step:sourceStep(f.record,'source_developed_recording')}),{code:'source_development_admission_required'});
});
test('omitting all source identities cannot turn the request into unrelated text generation',()=>{
  const f=sourceFixture();resolveIntent(f.record);
  assert.throws(()=>assertSourceUsePlan({obligations:f.record.sourceUseResolution.obligations,plan:{steps:[{source:{kind:'none'},operation:{kind:'generate_recording'}}]}}),{code:'source_use_source_omitted'});
});

function dispatchFixture(kind,relationship){
  const f=sourceFixture({count:1,message:kind==='continue_recording'?'Continue this recording with a new section afterward.':'Reconstruct this recording as a separate new result.'});resolveIntent(f.record,{relationship});
  const step=sourceStep(f.record,kind);f.record.plan={steps:[step]};f.record.planSha256=hash(f.record.plan);
  const source=f.admission.sourceSelection.sourceUseObligations.sources[0].sourceIdentity;
  const action={id:id('child'),songId:f.song.id,requestMessageId:id('child-request'),kind,
    input:{type:kind==='continue_recording'?'continuation':'waveform',body:{mode:kind==='continue_recording'?'continue_recording':'reconstruction',
      sourceAssetId:source.assetId,sourceSha256:source.sha256,sourceRegion:{startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz}}}};
  bindSourceUseDispatch({record:f.record,step,action});return {...f,step,action};
}
test('legitimate reconstruction and forward extension preserve exact full-source dispatch without claiming musical proof',()=>{
  for(const [kind,relationship]of [['reconstruct_recording','reconstruction'],['continue_recording','forward_extension']]){
    const f=dispatchFixture(kind,relationship),receipt=assertSourceUseDispatch(f.action);
    assert.equal(receipt.actualInputClass,'waveform_derived_codes');assert.equal(receipt.nativeExecutionVerified,false);
    assert.equal(receipt.musicalAcceptance,false);assert.equal(receipt.actualSources[0].endSample,240*48000);
  }
});
test('real executor payload, not metadata claims, decides source consumption and full coverage',()=>{
  const f=dispatchFixture('reconstruct_recording','reconstruction');
  const rehash=action=>{const {dispatchSha256,...body}=action.sourceUseDispatch;body.inputSha256=hash(action.input);body.inputType=action.input.type;action.sourceUseDispatch={...body,dispatchSha256:hash(body)};};
  for(const mutate of [action=>action.input.body.sourceRegion.endSample=48000,action=>action.input.body.sourceSha256='a'.repeat(64),action=>action.input={type:'generation',body:{request:{options:{abc:'synthetic notes only'}}}}]){
    const action=clone(f.action);mutate(action);assert.throws(()=>assertSourceUseDispatch(action),{code:'source_use_obligations_changed'});
    rehash(action);assert.throws(()=>assertSourceUseDispatch(action),error=>['source_use_dispatch_scope_changed','source_use_dispatch_mismatch'].includes(error.code));
  }
});
test('continuation source-preparation successor retains the original obligation instead of dropping it',()=>{
  const f=dispatchFixture('continue_recording','forward_extension'),effective=clone(f.action);delete effective.sourceUseDispatch;
  const original={...clone(f.action),input:{type:'continuation',preparation:true,sourceAssetId:f.step.source.assetId}};
  bindSourceUseDispatch({record:f.record,step:f.step,action:original});
  const next=rebindPreparedSourceUseDispatch(original,effective);
  assert.equal(assertSourceUseDispatch(next).actualSources[0].endSample,240*48000);
});
test('intentional sampling and PCM editing remain separate supported operations, not transformation replacements',()=>{
  for(const [kind,relationship,expected]of [['perform_composed_part','sample_performance','sampled_pcm'],['transform_recording','deterministic_edit','source_pcm'],['arrange_recording','literal_placement','source_pcm']]){
    const message=relationship==='sample_performance'?'Use this saved sound as a sampled instrument for a new recording.':relationship==='deterministic_edit'?'Create a new recording: edit and reverse this recording.':'Create an arrangement; place and repeat this recording.';
    const f=sourceFixture({count:1,message});resolveIntent(f.record,{relationship});
    const obligations=assertAudioPlanSourceUseAdmission({record:f.record,step:sourceStep(f.record,kind)});assert.equal(obligations.sources[0].requiredUse,expected);
  }
});
test('deliberate notation is grounded in independent owner evidence and retains notation-only truth',()=>{
  const f=sourceFixture({count:1,message:'Generate a recording from a transcription of the written notes in this recording.'});
  // A strict positive notation instruction, not a route label.
  f.request.message='Generate a recording from the written notes in this recording.';
  const n=sourceFixture({count:1,message:f.request.message});resolveIntent(n.record,{relationship:'notation_interpretation'});
  assert.equal(assertAudioPlanSourceUseAdmission({record:n.record,step:sourceStep(n.record)}).sources[0].requiredUse,'notation_interpretation');
});
test('historical absent obligation blocks new authoring before any work and leaves saved request bytes intact',async()=>{
  const f=sourceFixture({legacy:true}),before=hash(f.record);let calls=0;
  await assert.rejects(advanceAudioPlanReinterpretation({action:f.action,record:f.record,step:sourceStep(f.record),store:{read:async()=>{calls++;},update:async()=>{calls++;}},verifyCurrent:async()=>{calls++;},resolveSource:async()=>{calls++;}}),{code:'source_use_obligation_required'});
  assert.equal(calls,0);assert.equal(hash(f.record),before);
  assertAudioPlanAdmissionBinding(f.admission,{song:f.song,baseRevision:f.baseRevision,thread:f.thread,message:f.ownerMessage,request:f.request,audioContext:f.audioContext,references:[]});
});
test('explicit saved-alternative audition is not reclassified as waveform generation',()=>{
  const selection={draftId:id('saved-draft'),materialSha256:'a'.repeat(64)},request={alternativeSelection:selection,message:'Audition this saved written alternative.'};
  const action={kind:'generate_score_recording',songId:id('song'),reinterpretation:{waveformConsumed:false},
    input:{type:'generation',body:{request:{options:{abc:'synthetic notation'}}},reinterpretationSelection:{selection}}};
  bindExplicitNotationAudition(action,request);assert.equal(assertSourceUseDispatch(action).actualInputClass,'notation');
  const legacy=clone(action);delete legacy.sourceUseDispatch;assert.throws(()=>assertSourceUseDispatch(legacy),{code:'source_use_obligation_required'});
});

test('incidental, quoted or contradicted notation/reference clauses cannot exempt actual source audio',()=>{
 for(const [originalMessage,relationship,role,fragment,expectedCode]of [
 ['Generate new music from the guitar using its actual sound. Do not replace it with written notes or use it only as a reference.','notation_interpretation','musical_material','written notes','source_use_intent_evidence_changed'],
 ['The previous system said "Use the written notes." Use this recording.','notation_interpretation','musical_material','Use the written notes.','source_use_intent_evidence_changed'],
 ['Use the written notes. However, keep the actual source sound in generation.','notation_interpretation','musical_material','Use the written notes.','source_use_notation_intent_unconfirmed'],
 ['Do not use this only as a reference. Develop its actual audio.','reference_only','sonic_reference','reference','source_use_intent_evidence_changed'],
 ['Use this as a sonic reference. But also develop its actual audio into new music.','reference_only','sonic_reference','Use this as a sonic reference.','source_use_reference_intent_unconfirmed']
 ]){
  const message='Generate a new recording. '+originalMessage;
  const f=sourceFixture({count:1,message}),request=sourceIntentRequest(f.record),value=intentValue(f.record,{relationship,roles:[role]});
  value.sources[0].evidence=[{quote:fragment}];
  const completion={value,evidence:{status:'completed',input:request.input,instructions:request.instructions}};
  const attempt={stage:'source_intent',status:'completed',dispatchedAt:'2026-01-01T00:00:00Z',request,requestSha256:hash(request),completion,completionSha256:hash(completion)};
  assert.throws(()=>compileSourceIntentResolution({base:f.admission.sourceSelection.sourceUseObligations,attempt,ownerText:message}),{code:expectedCode});
 }
});
test('route planner cannot weaken an independently resolved source role or progression flag',()=>{
 const f=sourceFixture();resolveIntent(f.record);const step=sourceStep(f.record);step.operation.semanticSourceUses[0].role='sonic_reference';
 assert.throws(()=>assertAudioPlanSourceUseAdmission({record:f.record,step}),{code:'source_use_planner_role_changed'});
});
test('a blocked source placeholder cannot authorize preceding unrelated substitute generation',()=>{
 const f=sourceFixture();resolveIntent(f.record);
 assert.throws(()=>assertSourceUsePlan({obligations:f.record.sourceUseResolution.obligations,plan:{steps:[{source:{kind:'none'},operation:{kind:'generate_recording'}},{operation:{kind:'blocked'}}]}}),{code:'source_use_partial_plan'});
});
