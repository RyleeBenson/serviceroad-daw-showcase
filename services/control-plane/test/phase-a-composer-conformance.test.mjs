import test from 'node:test';
import assert from 'node:assert/strict';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {buildCompositionPlanConformanceRequest} from '../src/composition-plan-conformance.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {selectCompositionCurrentReview,compositionCurrentReviewStage} from '../src/composition-review-current.mjs';
const hash=value=>sha256Hex(stableJson(value)),beat=n=>({n,d:1});
function fixture(){
  const planDocument={schemaVersion:2,musicalPlan:{schemaVersion:1,style:'Instrumental piano',brief:'Hold C to the end.',durationSeconds:0.5,parts:[{id:'keys',name:'Piano',role:'Held piano note',kind:'pitched',required:true}],occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(1),requiredPartIds:['keys'],harmonicIntent:'C major',recurringIdeaIds:[],transitionIntent:''}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:1,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'ending',intent:'Hold C to the end.'},openChoices:[]}};
  const run={id:crypto.randomUUID(),songId:crypto.randomUUID(),reviewId:crypto.randomUUID(),leaseToken:crypto.randomUUID(),state:{baseRevisionId:crypto.randomUUID(),planSha256:hash(planDocument),referenceSetSha256:hash([]),planDocument,references:[],palette:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Hold.'},attempts:[],failure:null}};
  run.state.units=[{schemaVersion:1,runId:run.id,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,occurrenceId:'ending',voices:[{id:'ending:keys',partId:'keys',name:'Piano',kind:'pitched'}],events:[{id:'ending:entry',partId:'keys',voiceId:'ending:keys',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],ending:{intent:'Hold C to the end.',eventIds:['ending:entry']}}];
  return run;
}
function harness({fails=false}={}){
  const receipts=new Map(),snapshots=[],calls=[],saves=[];
  const options={repo:{checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async()=>({id:crypto.randomUUID()})},evidenceStore:{append:async e=>{if(e.eventType==='completed')receipts.set(e.attemptId,structuredClone(e.payload));},recover:async({attemptId})=>receipts.get(attemptId)||null,readCompleted:async({attemptId})=>receipts.get(attemptId)||null},begin:async()=>({thread:{id:'thread'},message:{id:'message'}}),save:async request=>{saves.push(request);return{proposal:{id:'proposal'}};},invoke:async request=>{
    calls.push(request);
    assert.equal(request.input.compositionSha256,hash(snapshots.at(-1).state.composition));
    const prepared=buildCompositionPlanConformanceRequest({planDocument:snapshots.at(-1).state.planDocument,composition:snapshots.at(-1).state.composition,promptEncodingVersion:request.input.promptEncodingVersion??1});
    const value={status:fails?'review_required':'pass',requirementAssessments:prepared.requirements.map((r,i)=>({requirementId:r.requirementId,status:fails&&i===0?'fail':'pass',eventIds:['ending:entry'],reason:fails&&i===0?'The required held note is missing.':'The cited saved events fulfill this exact symbolic commitment.'})),issues:fails?['Correct the held note.']:[]};
    return{value,evidence:{requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,status:'completed',responseId:crypto.randomUUID(),completedAt:new Date().toISOString(),requestSha256:prepared.providerRequestSha256,instructions:request.instructions,input:request.input,responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]}};
  }};
  return{options,receipts,snapshots,calls,saves,seedReceipt(attemptId,payload){receipts.set(attemptId,structuredClone(payload));},setFails(value){fails=value;}};
}
function currentReviewFixture(){
  const run=fixture();run.status='review_required';
  run.state.planDocument.musicalPlan.vocalTreatment='Instrumental; no vocals or lyrics.';
  run.state.planDocument.musicalPlan.occurrences[0].transitionIntent='End after this held note.';
  run.state.planSha256=hash(run.state.planDocument);run.state.units[0].planSha256=run.state.planSha256;
  run.state.composition=assembleCompositionV3({planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,units:run.state.units});
  run.state.compositionSha256=hash(run.state.composition);
  run.state=selectCompositionCurrentReview({run,expectedStateSha256:hash(run.state),reason:'Engineering decision: review this saved arrangement.',selectedAt:'2026-09-30T08:00:00.000Z'});
  return run;
}
test('current arrangement review calls only its new V5 review and preserves every saved musical unit',async()=>{
  const run=currentReviewFixture(),units=stableJson(run.state.units),palette=stableJson(run.state.palette),score=run.state.compositionSha256,h=harness({fails:true});
  run.state.semanticRepairIntents=[{occurrenceId:'ending',sourceCompositionSha256:score}];
  const result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure.code,'composition_plan_conformance_required');
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].input.promptEncodingVersion,5);
  const state=h.snapshots.at(-1).state;
  assert.equal(state.attempts[0].stage,compositionCurrentReviewStage(score));
  assert.equal(stableJson(state.units),units);assert.equal(stableJson(state.palette),palette);
  assert.equal(state.compositionSha256,score);assert.equal(h.saves.length,0);
  await executeCompositionRun({...run,state},h.options);
  assert.equal(h.calls.length,1);assert.equal(h.saves.length,0);
});
test('an uncertain current arrangement review cannot dispatch another request on restart',async()=>{
  const run=currentReviewFixture(),h=harness();
  run.state.attempts.push({id:crypto.randomUUID(),stage:compositionCurrentReviewStage(run.state.compositionSha256),attempt:0,status:'started'});
  const result=await executeCompositionRun(run,h.options);
  assert.ok(result.failure);assert.equal(h.calls.length,0);assert.equal(h.saves.length,0);
  assert.equal(stableJson(h.snapshots.at(-1).state.units),stableJson(run.state.units));
});
test('complete score passes a separately pinned review before proposal publication',async()=>{
  const run=fixture(),h=harness(),result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result));assert.equal(h.calls.length,1);assert.equal(h.saves.length,1);
  const state=h.snapshots.at(-1).state;assert.equal(state.planConformance.status,'pass');assert.equal(state.planConformance.promptEncodingVersion,5);assert.equal(h.calls[0].input.promptEncodingVersion,5);assert.equal(h.calls[0].input.authoredPartDirectionFacts.length,1);assert.equal(h.calls[0].input.authoredPartDirectionFacts[0].exactTextMatch,true);assert.equal(state.planConformance.compositionSha256,state.compositionSha256);assert.equal(state.requiresPlanConformance,true);assert.equal(state.attempts[0].stage,`plan_conformance:${state.compositionSha256}`);
});
test('a retained completed v3 review is revalidated with its historical request version',async()=>{
  const run=fixture(),state=run.state;
  state.palette={motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Hold.'};
  state.referenceSetSha256=hash([]);
  const composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units});
  const compositionSha256=hash(composition);
  state.composition=composition;state.compositionSha256=compositionSha256;
  const request=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition,promptEncodingVersion:3});
  const value={status:'pass',requirementAssessments:request.requirements.map(requirement=>({requirementId:requirement.requirementId,status:'pass',eventIds:['ending:entry'],reason:'The cited written score events support this requirement.'})),issues:[]};
  const evidence={requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,
    httpStatus:200,status:'completed',responseId:'retained-v3-response',completedAt:'2026-09-29T15:00:02.000Z',requestSha256:request.providerRequestSha256,instructions:request.instructions,input:request.input,
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]};
  const attemptId='retained-v3-attempt';
  state.attempts=[{id:attemptId,stage:`plan_conformance:${compositionSha256}`,attempt:0,status:'completed',output:value,evidence,evidenceDurablyReconciled:true}];
  const h=harness();h.seedReceipt(attemptId,{output:value,evidence});
  const result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result));
  assert.equal(h.calls.length,0);
  assert.equal(h.snapshots.at(-1).state.planConformance.promptEncodingVersion,3);
  assert.equal(h.saves.length,1);
});

test('a retained completed v4 review is revalidated with its historical request version after fresh reviews move to v5',async()=>{
  const run=fixture(),state=run.state;
  state.palette={motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Hold.'};
  state.referenceSetSha256=hash([]);
  const composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units});
  const compositionSha256=hash(composition);
  state.composition=composition;state.compositionSha256=compositionSha256;
  const request=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition,promptEncodingVersion:4});
  const value={status:'pass',requirementAssessments:request.requirements.map(requirement=>({requirementId:requirement.requirementId,status:'pass',eventIds:['ending:entry'],reason:'The cited written score events support this requirement.'})),issues:[]};
  const evidence={requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,
    httpStatus:200,status:'completed',responseId:'retained-v4-response',completedAt:'2026-09-29T15:00:02.000Z',requestSha256:request.providerRequestSha256,instructions:request.instructions,input:request.input,
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]};
  const attemptId='retained-v4-attempt';
  state.attempts=[{id:attemptId,stage:`plan_conformance:${compositionSha256}`,attempt:0,status:'completed',output:value,evidence,evidenceDurablyReconciled:true}];
  const h=harness();h.seedReceipt(attemptId,{output:value,evidence});
  const result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result));
  assert.equal(h.calls.length,0);
  assert.equal(h.snapshots.at(-1).state.planConformance.promptEncodingVersion,4);
  assert.equal(h.saves.length,1);
});
test('negative review preserves the whole score and cannot publish or be retried unchanged on restart',async()=>{
  const run=fixture(),h=harness({fails:true}),result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure.code,'composition_plan_conformance_required');assert.equal(h.saves.length,0);assert.equal(h.snapshots.at(-1).status,'review_required');
  const state=h.snapshots.at(-1).state;assert.equal(state.units.length,1);assert.deepEqual(state.planConformance.failedOccurrenceIds,['ending']);
  const resumed=await executeCompositionRun({...run,state,leaseToken:crypto.randomUUID()},h.options);
  assert.equal(resumed.failure.code,'composition_plan_conformance_required');assert.equal(h.calls.length,1);assert.equal(h.saves.length,0);
});
test('changed score requires a new content-bound review and never reuses a positive assessment for another score',async()=>{
  const run=fixture(),h=harness();await executeCompositionRun(run,h.options);
  const state=structuredClone(h.snapshots.at(-1).state),beforeHash=state.compositionSha256;state.units[0].events[0].midi=72;
  h.setFails(true);const result=await executeCompositionRun({...run,state,leaseToken:crypto.randomUUID()},h.options);
  assert.equal(result.failure.code,'composition_plan_conformance_required');assert.equal(h.calls.length,2);assert.equal(h.saves.length,1);assert.notEqual(h.snapshots.at(-1).state.planConformance.compositionSha256,beforeHash);
});

test('a reviewed percussion-only tacet remains valid without invented pitched harmony or sounded notes',async()=>{
  const run=fixture(),plan=run.state.planDocument.musicalPlan;
  plan.style='Percussion-only silence';plan.parts[0].kind='percussion';plan.parts[0].role='An intentional silent bar';plan.occurrences[0].harmonicIntent='No pitched harmony; a silent bar';plan.ending.intent='End after one silent bar.';
  run.state.planSha256=hash(run.state.planDocument);const unit=run.state.units[0];unit.planSha256=run.state.planSha256;unit.voices[0].kind='percussion';unit.events[0].kind='rest';delete unit.events[0].midi;unit.ending.intent=plan.ending.intent;
  const h=harness(),result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result));assert.equal(h.snapshots.at(-1).state.planConformance.status,'pass');
});
