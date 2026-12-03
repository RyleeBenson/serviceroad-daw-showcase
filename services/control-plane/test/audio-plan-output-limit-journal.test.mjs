import test from 'node:test';
import assert from 'node:assert/strict';
import { runAudioPlanMusicalStage, assertAudioPlanMusicalWork } from '../src/audio-plan-musical-stage.mjs';
import { HttpError } from '../src/domain.mjs';

const action={id:'11111111-1111-4111-8111-111111111111',songId:'22222222-2222-4222-8222-222222222222'};
const stepId='test-step',stage='lurch_riff';
const request={instructions:'Write the exact unit.',input:{unit:'lurch_riff'},outputBudgetProfile:'audio-plan-authoring-v2'};

function fixture() {
  let record={plan:{steps:[{id:stepId,operation:{kind:'perform_composed_part',scope:'perform_written_part',musicalContextSources:[]},source:{kind:'none'}}]},
    planSha256:'test-plan-sha',activeStepId:stepId,steps:{[stepId]:{}}};
  return {store:{async read(){return {value:structuredClone(record)};},async update(_action,change){
    const changed=change(record);if(changed!==false)record=structuredClone(record);return structuredClone(record);
  }},saved:()=>record};
}

const terminal=() => ({httpStatus:200,responseStream:true,terminalResponseComplete:true,
  dispatchedAt:'2026-10-24T21:00:00.000Z',completedAt:'2026-10-24T21:10:00.000Z',
  responseId:'resp_exact',status:'incomplete',outcome:'incomplete',incompleteDetails:{reason:'max_output_tokens'},
  providerError:null,stream:{terminalEventType:'response.incomplete',responseId:'resp_exact'},
  usage:{input_tokens:217640,output_tokens:64000,output_tokens_details:{reasoning_tokens:64000}},
  output:[{content:[{type:'output_text',text:'partial score'}]}],terminalFailureCode:'composer_output_limit'});

async function run(evidence,code='composer_incomplete') {
  const f=fixture();let calls=0;
  const invoke=async ({beforeDispatch})=>{calls++;await beforeDispatch({});throw new HttpError(502,code,'The composer did not finish this unit.',{evidence});};
  await assert.rejects(runAudioPlanMusicalStage({action,stepId,stage,request,store:f.store,
    verifyCurrent:async()=>({id:'33333333-3333-4333-8333-333333333333',document:{}}),invoke}),error=>error.code===code);
  const attempt=f.saved().steps[stepId].music.attempts[stage];
  assert.equal(calls,1);assert.equal(attempt.completion,undefined);
  assertAudioPlanMusicalWork(f.saved().steps[stepId]);
  return {attempt,fixture:f,invoke,calls:()=>calls};
}

test('authenticated full output-limit terminal is retained as failed, never as a score',async()=>{
  const {attempt,fixture:f,invoke,calls}=await run(terminal());
  assert.equal(attempt.status,'failed');
  assert.equal(attempt.failure.evidence.status,'incomplete');
  assert.equal(attempt.failure.evidence.output[0].content[0].text,'partial score');
  await assert.rejects(runAudioPlanMusicalStage({action,stepId,stage,request,store:f.store,
    verifyCurrent:async()=>({id:'33333333-3333-4333-8333-333333333333',document:{}}),invoke}),error=>error.code==='composer_incomplete' && error.details.evidence.outcome==='incomplete');
  assert.equal(calls(),1,'A retained terminal failure must never dispatch again');
});

test('partial and contradictory terminal evidence remains outcome_unknown',async()=>{
  for(const evidence of [
    {...terminal(),terminalResponseComplete:false},
    {...terminal(),stream:{terminalEventType:'response.completed',responseId:'resp_exact'}},
    {...terminal(),outcome:'unknown'},
    {...terminal(),incompleteDetails:{reason:'content_filter'}}
  ]){
    const {attempt}=await run(evidence);
    assert.equal(attempt.status,'outcome_unknown');
  }
});

test('complete JSON output-limit terminal retains the same failed journal semantics',async()=>{
 const {attempt}=await run({...terminal(),responseStream:false,stream:undefined});
 assert.equal(attempt.status,'failed');assert.equal(attempt.failure.evidence.outcome,'incomplete');
});

test('successful completion still replays its exact retained score without dispatch',async()=>{
 const f=fixture();let calls=0;
 const completion={value:{score:'complete fixture'},evidence:{status:'completed',outcome:'complete'}};
 const args={action,stepId,stage,request,store:f.store,
  verifyCurrent:async()=>({id:'33333333-3333-4333-8333-333333333333',document:{}}),
  invoke:async({beforeDispatch})=>{calls++;await beforeDispatch({});return structuredClone(completion);}};
 const first=await runAudioPlanMusicalStage(args),replay=await runAudioPlanMusicalStage(args);
 assert.equal(first.status,'completed');assert.deepEqual(first.completion,completion);
 assert.deepEqual(replay,first);assert.equal(calls,1);assertAudioPlanMusicalWork(f.saved().steps[stepId]);
});
