// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureAudioPlanSourceIntent} from '../src/audio-plan-source-intent.mjs';
import {sourceIntentRequest,sourceIntentInput,sourceIntentInstructions,sourceIntentLegacyInstructions,sourceIntentSpanSchema,compileSourceIntentResolution,SOURCE_INTENT_LEGACY_OUTPUT_PROFILE,SOURCE_INTENT_LEGACY_INPUT_VERSION} from '../src/source-intent-contract.mjs';
import {phaseAOutputBudget,buildPhaseARequest} from '../src/phase-a-request-budget.mjs';
import {audioPlanPlanningRequest} from '../src/audio-plan-contract.mjs';
import {sourceFixture,intentValue,memoryStore,hash,clone} from './source-use-fixture.mjs';

const complete=async(request,record)=>{await request.beforeDispatch();return {value:intentValue(record),evidence:{status:'completed',outcome:'complete',input:clone(request.input),instructions:request.instructions}};};
test('fresh intent profile permits128000 output including reasoning without changing max effort or truncating context',()=>{
  const f=sourceFixture(),request=sourceIntentRequest(f.record);
  assert.equal(request.outputBudgetProfile,'audio-plan-source-intent-v2');
  assert.equal(phaseAOutputBudget(request.outputBudgetProfile),128000);
  const wire=buildPhaseARequest({...request,maxOutputTokens:phaseAOutputBudget(request.outputBudgetProfile),reasoningEffort:'max'},'serviceroad-coproducer-luna');
  assert.equal(wire.reasoning.effort,'max');assert.equal(wire.max_output_tokens,128000);assert.equal(wire.truncation,undefined);
  assert.equal((922000*250+128000*750)*1.2,391800000);
  const legacy={...request,outputBudgetProfile:SOURCE_INTENT_LEGACY_OUTPUT_PROFILE};
  const oldWire=buildPhaseARequest({...legacy,maxOutputTokens:phaseAOutputBudget(legacy.outputBudgetProfile),reasoningEffort:'max'},'serviceroad-coproducer-luna');
  assert.equal(oldWire.max_output_tokens,16384);
  assert.deepEqual({...wire,max_output_tokens:16384},oldWire);
  assert.equal((922000*250+phaseAOutputBudget(legacy.outputBudgetProfile)*750)*1.2,291345600);
  assert.equal(phaseAOutputBudget('audio-plan-planning-v2'),64000);
  assert.equal(phaseAOutputBudget('audio-plan-authoring-v2'),64000);
});
test('intent input retains exact owner text and source scopes but excludes listening/score bodies and capability menus',()=>{
  const f=sourceFixture();f.record.immutable.baseRevision.document={privateHugeScore:'x'.repeat(200000)};
  f.record.immutable.admission.references=[{hugeListening:'x'.repeat(200000)}];f.record.immutableSha256=hash(f.record.immutable);
  const request=sourceIntentRequest(f.record),serialized=JSON.stringify(request.input);
  assert.equal(request.input.ownerText,f.request.message);assert.equal(request.input.sources.length,2);
  assert.equal(serialized.includes('hugeListening'),false);assert.equal(serialized.includes('privateHugeScore'),false);
  assert.equal(serialized.includes('renderer'),false);assert.equal(serialized.includes('reinterpret_recording'),false);
});
test('normal from_request inputs resolve exactly once before planner and completed response is reused',async()=>{
  const f=sourceFixture(),store=memoryStore(f.record),before=hash(f.record.immutable);let calls=0;
  const options={invokeSourceIntent:async request=>{calls++;assert.equal(store.value.attempts.source_intent.status,'armed');return complete(request,f.record);}};
  const first=await ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},options);
  assert.equal(calls,1);assert.equal(first.attempts.source_intent.status,'completed');assert.ok(first.sourceUseResolution);
  assert.equal(hash(first.immutable),before);assert.ok(audioPlanPlanningRequest(first).input.sourceUseObligations);
  const second=await ensureAudioPlanSourceIntent({action:f.action,record:first,store,verifyCurrent:async()=>{}},options);
  assert.equal(calls,1);assert.deepEqual(second.sourceUseResolution,first.sourceUseResolution);
});
test('uncertain provider outcome is retained and cannot replay even on explicit Continue',async()=>{
  const f=sourceFixture(),store=memoryStore(f.record);let calls=0;
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},
    {invokeSourceIntent:async request=>{calls++;await request.beforeDispatch();throw new Error('synthetic lost provider acknowledgement');}}),/lost provider acknowledgement/);
  assert.equal(store.value.attempts.source_intent.status,'outcome_unknown');
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:store.value,store,verifyCurrent:async()=>{}},
    {explicitContinue:true,invokeSourceIntent:async()=>{calls++;}}),{code:'source_use_intent_outcome_unknown'});
  assert.equal(calls,1);assert.ok(store.value.attempts.source_intent.failure);
});
test('invalid source-role response remains completed evidence and does not repeat inference',async()=>{
  const f=sourceFixture(),store=memoryStore(f.record);let calls=0;
  const invokeSourceIntent=async request=>{calls++;const completion=await complete(request,f.record);completion.value.sources.pop();return completion;};
  for(let i=0;i<2;i++)await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:store.value,store,verifyCurrent:async()=>{}},{invokeSourceIntent}),{code:'source_use_intent_invalid'});
  assert.equal(calls,1);assert.equal(store.value.attempts.source_intent.status,'completed');assert.equal(store.value.sourceUseResolution,undefined);
});
test('a semantic ambiguity remains an explicit musical uncertainty, not invented source choice',async()=>{
  const f=sourceFixture(),store=memoryStore(f.record);
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},{invokeSourceIntent:async request=>{
    const completion=await complete(request,f.record);completion.value.status='ambiguous';completion.value.ambiguity='The brief does not distinguish the two identically named recordings.';
    completion.value.sources[0].role='unknown';completion.value.sources[0].relationship='unknown';return completion;
  }}),{code:'source_use_intent_ambiguous'});
  assert.equal(store.value.attempts.source_intent.status,'completed');assert.equal(store.value.plan,null);
});
test('over-budget complete input rejects before financial admission, journal writes or provider invocation',async()=>{
  const f=sourceFixture();f.record.immutable.request.message='Develop this recording. '+ 'x'.repeat(70000);
  f.record.immutable.admission.sourceSelection.sourceUseObligations.requestSha256=hash(f.record.immutable.request);
  f.record.immutableSha256=hash(f.record.immutable);const store=memoryStore(f.record);let calls=0;
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},
    {invokeSourceIntent:async()=>{calls++;}}),{code:'source_use_intent_request_budget_exceeded'});
  assert.equal(calls,0);assert.equal(store.writes,0);
});
test('historical planning request is not migrated and receives no newly inserted provider stage',async()=>{
  const f=sourceFixture({legacy:true}),request={instructions:'Retained predecessor',input:{unchanged:true},schema:{version:'old'}};
  f.record.attempts.planning={request,requestSha256:hash(request),status:'completed'};const before=hash(f.record),store=memoryStore(f.record);let calls=0;
  const result=await ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},{invokeSourceIntent:async()=>{calls++;}});
  assert.equal(hash(result),before);assert.equal(calls,0);assert.equal(store.writes,0);
});
test('intent beforeDispatch verifies ownership and prevents a second worker from sending',async()=>{
  const f=sourceFixture(),store=memoryStore(f.record);let sent=0;
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},{invokeSourceIntent:async request=>{
    await store.update(f.action,record=>{record.attempts.source_intent.owner='different-owner';});
    await request.beforeDispatch();sent++;return {};
  }}),{code:'audio_plan_fence_lost'});
  assert.equal(sent,0);assert.equal(store.value.attempts.source_intent.owner,'different-owner');
});

test('completed intent without beforeDispatch is retained but cannot become source authority',async()=>{
 const f=sourceFixture(),store=memoryStore(f.record);let calls=0;
 const options={invokeSourceIntent:async request=>{calls++;return {value:intentValue(f.record),evidence:{status:'completed',input:clone(request.input),instructions:request.instructions}};}};
 for(let i=0;i<2;i++)await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:store.value,store,verifyCurrent:async()=>{}},options),{code:'source_use_intent_binding_changed'});
 assert.equal(calls,1);assert.equal(store.value.attempts.source_intent.status,'completed');assert.equal(store.value.sourceUseResolution,undefined);
});
test('a second worker observes active source intent without declaring unknown or dispatching again',async()=>{
 const f=sourceFixture(),store=memoryStore(f.record);let armed;const entered=new Promise(resolve=>{armed=resolve;});let release;const resume=new Promise(resolve=>{release=resolve;});let calls=0;
 const first=ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},{invokeSourceIntent:async request=>{calls++;await request.beforeDispatch();armed();await resume;return {value:intentValue(f.record),evidence:{status:'completed',input:clone(request.input),instructions:request.instructions}};}});
 await entered;const before=hash(store.value);
 await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:store.value,store,verifyCurrent:async()=>{}},{invokeSourceIntent:async()=>{calls++;}}),{code:'audio_plan_in_progress'});
 assert.equal(hash(store.value),before);assert.equal(calls,1);release();await first;
});
test('confirmed unsent intent retry receives a new financial identity while preserving the old hold and attempt',async()=>{
 const {intentBudgetFixture}=await import('./source-use-budget-fixture.mjs');
 const f=sourceFixture(),budget=intentBudgetFixture(f),store=memoryStore(f.record);let calls=0;
 const options={...budget.options,aggregateReadParent:async()=>store.value,invokeSourceIntent:async()=>{calls++;const error=new Error('Synthetic confirmed not sent.');error.details={evidence:{status:'not_dispatched',outcome:'not_dispatched'}};throw error;}};
 await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},options),/Synthetic confirmed/);
 const first=clone(store.value.attempts.source_intent);
 await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:store.value,store,verifyCurrent:async()=>{}},{...options,explicitContinue:true}),/Synthetic confirmed/);
 assert.equal(calls,2);assert.notEqual(store.value.attempts.source_intent.attemptId,first.attemptId);assert.deepEqual(store.value.attemptHistory,[first]);
 const reservations=Object.values(budget.ledgerStorage.value.reservations);assert.equal(reservations.length,2);assert.ok(reservations.every(item=>item.state==='reserved'&&item.maximumNanoUsd===391800000));
});

function retainedLegacyAttempt(f,status){
 const request={...sourceIntentRequest(f.record),input:sourceIntentInput(f.record,{version:SOURCE_INTENT_LEGACY_INPUT_VERSION}),instructions:sourceIntentLegacyInstructions,schema:sourceIntentSpanSchema,outputBudgetProfile:SOURCE_INTENT_LEGACY_OUTPUT_PROFILE};
 const completion={value:intentValue(f.record,{request}),evidence:{status:'completed',outcome:'complete',input:clone(request.input),instructions:request.instructions}};
 const attempt={stage:'source_intent',attemptId:'legacy-intent-attempt',owner:'legacy-owner',status,
   request,requestSha256:hash(request),startedAt:new Date().toISOString(),dispatchedAt:'2026-01-01T00:00:00Z'};
 if(status==='completed')Object.assign(attempt,{completion,completionSha256:hash(completion)});
 else {attempt.failure={code:'synthetic_retained_outcome',message:'Retained synthetic evidence.',evidence:{status:status==='failed'?'incomplete':status}};attempt.failureSha256=hash(attempt.failure);}
 f.record.attempts.source_intent=attempt;return attempt;
}
test('freshv2 provider wire matches the exact391800000 financial reservation before dispatch',async()=>{
 const {intentBudgetFixture}=await import('./source-use-budget-fixture.mjs');
 const f=sourceFixture(),budget=intentBudgetFixture(f),store=memoryStore(f.record);let calls=0;
 const result=await ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{}},
  {...budget.options,aggregateReadParent:async()=>store.value,invokeSourceIntent:async request=>{
   calls++;const observed=budget.observation(request);
   assert.equal(observed.request.max_output_tokens,128000);assert.equal(observed.request.reasoning.effort,'max');
   await request.beforeDispatch(observed);
   return {value:intentValue(f.record),evidence:budget.evidence(request)};
  }});
 assert.equal(calls,1);assert.equal(result.attempts.source_intent.financialReservation.maximumNanoUsd,391800000);
 assert.equal(result.attempts.source_intent.financialReservation.maxOutputTokens,128000);
 assert.equal(result.attempts.source_intent.status,'completed');assert.ok(result.sourceUseResolution);
 const reservations=Object.values(budget.ledgerStorage.value.reservations);assert.equal(reservations.length,1);assert.equal(reservations[0].state,'settled');
});
test('completed legacyv1 intent and exact resolution remain reusable with no request migration or provider call',async()=>{
 const f=sourceFixture(),attempt=retainedLegacyAttempt(f,'completed');
 f.record.sourceUseResolution=compileSourceIntentResolution({base:f.record.immutable.admission.sourceSelection.sourceUseObligations,attempt,ownerText:f.request.message});
 const before=hash(f.record),store=memoryStore(f.record);let calls=0;
 const result=await ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},
   {explicitContinue:true,invokeSourceIntent:async()=>{calls++;}});
 assert.equal(hash(result),before);assert.equal(store.writes,0);assert.equal(calls,0);
 assert.equal(sourceIntentRequest(result).outputBudgetProfile,SOURCE_INTENT_LEGACY_OUTPUT_PROFILE);
});
for(const [status,code] of [['failed','source_use_intent_terminal'],['outcome_unknown','source_use_intent_outcome_unknown'],['armed','audio_plan_in_progress'],['dispatched','audio_plan_in_progress'],['not_dispatched','source_use_intent_output_profile_retired']]){
 test(`legacyv1 ${status} cannot silently upgrade or dispatch a replacement`,async()=>{
  const f=sourceFixture();retainedLegacyAttempt(f,status);const before=hash(f.record),store=memoryStore(f.record);let calls=0;
  await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},
    {explicitContinue:true,invokeSourceIntent:async()=>{calls++;}}),{code});
  assert.equal(hash(store.value),before);assert.equal(store.writes,0);assert.equal(calls,0);
 });
}
test('unrecognized retained output profile fails closed before mutation or provider invocation',async()=>{
 const f=sourceFixture(),attempt=retainedLegacyAttempt(f,'not_dispatched');attempt.request.outputBudgetProfile='unreviewed-intent-profile';attempt.requestSha256=hash(attempt.request);
 const before=hash(f.record),store=memoryStore(f.record);let calls=0;
 await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},
   {explicitContinue:true,invokeSourceIntent:async()=>{calls++;}}),{code:'source_use_intent_binding_changed'});
 assert.equal(hash(store.value),before);assert.equal(store.writes,0);assert.equal(calls,0);
});

function retainedCompletedIntent(f){
 const request=sourceIntentRequest(f.record),completion={value:intentValue(f.record),evidence:{status:'completed',outcome:'complete',input:clone(request.input),instructions:request.instructions}};
 const attempt={stage:'source_intent',attemptId:'saved-completed-intent',owner:'saved-owner',status:'completed',dispatchedAt:'2026-01-01T00:00:00.000Z',
  request,requestSha256:hash(request),completion,completionSha256:hash(completion)};
 f.record.attempts.source_intent=attempt;return attempt;
}
function compileRetained(f,attempt){return compileSourceIntentResolution({base:f.record.immutable.admission.sourceSelection.sourceUseObligations,attempt,ownerText:f.request.message});}
function rehashRetainedRequest(attempt){
 attempt.requestSha256=hash(attempt.request);attempt.completion.evidence.input=clone(attempt.request.input);attempt.completionSha256=hash(attempt.completion);
}
for(const form of ['upper','mixed'])test(`SQL ${form}-case Song UUID reuses exact completed intent without provider or request changes`,async()=>{
 const f=sourceFixture(),base=f.record.immutable.admission.sourceSelection.sourceUseObligations;
 f.record.songId=form==='upper'?f.record.songId.toUpperCase():f.record.songId.replace(/[a-f]/g,(c,i)=>i%2?c.toUpperCase():c);
 const attempt=retainedCompletedIntent(f),saved=clone(attempt),immutableHash=hash(f.record.immutable),store=memoryStore(f.record);let calls=0;
 const options={invokeSourceIntent:async()=>{calls++;throw new Error('Completed intent must never replay.');}};
 const result=await ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{calls++;}},options);
 assert.equal(calls,0);assert.deepEqual(result.attempts.source_intent,saved);assert.equal(hash(result.immutable),immutableHash);
 assert.equal(result.sourceUseResolution.obligations.songId,base.songId);assert.deepEqual(result.sourceUseResolution.attempt,saved);
 assert.deepEqual(result.sourceUseResolution.obligations.sources.map(x=>x.sourceIdentity),base.sources.map(x=>x.sourceIdentity));
 assert.deepEqual(sourceIntentRequest(result),saved.request);assert.equal(phaseAOutputBudget(saved.request.outputBudgetProfile),128000);
 assert.ok(audioPlanPlanningRequest(result).input.sourceUseObligations);
 const writes=store.writes;await ensureAudioPlanSourceIntent({action:f.action,record:result,store,verifyCurrent:async()=>{calls++;}},options);
 assert.equal(calls,0);assert.equal(store.writes,writes);
});
test('a different valid Song UUID cannot reuse another authenticated scope',()=>{
 const f=sourceFixture();f.record.songId='dca8fb4e-0f0b-4c85-a67d-4269a21305fa';const attempt=retainedCompletedIntent(f),before=hash(attempt);
 assert.throws(()=>compileRetained(f,attempt),{code:'source_use_intent_binding_changed'});assert.equal(hash(attempt),before);
});
for(const malformed of [null,7,'','not-a-uuid',' 7f3ea541-8498-4ed5-8bcf-ef17090237af','7f3ea541-8498-4ed5-8bcf-ef17090237af\n','7f3ea541-8498-0ed5-8bcf-ef17090237af','7f3ea541-8498-4ed5-0bcf-ef17090237af']){
 test(`malformed Song identity ${JSON.stringify(malformed)} cannot pass even when both values match`,()=>{
  const f=sourceFixture(),base=f.record.immutable.admission.sourceSelection.sourceUseObligations;f.record.songId=base.songId=malformed;
  const {obligationsSha256,...body}=base;base.obligationsSha256=hash(body);f.record.immutableSha256=hash(f.record.immutable);
  const attempt=retainedCompletedIntent(f),before=hash(attempt);
  assert.throws(()=>compileRetained(f,attempt),{code:'source_use_intent_binding_changed'});assert.equal(hash(attempt),before);
 });
}
for(const field of ['assetId','sha256','startSample','endSample','sampleCount','sampleRateHz','channels','regionId']){
 test(`case-equivalent Song UUID does not weaken authenticated source ${field}`,()=>{
  const f=sourceFixture();f.record.songId=f.record.songId.toUpperCase();const attempt=retainedCompletedIntent(f);
  const source=attempt.request.input.sources[0],identity=source.sourceIdentity;
  if(field==='assetId')identity[field]=identity[field].toUpperCase();
  else if(field==='sha256')identity[field]='0'.repeat(64);
  else if(field==='regionId')identity[field]='dca8fb4e-0f0b-4c85-a67d-4269a21305fa';
  else identity[field]+=1;
  source.sourceKey=`source_${hash(identity)}`;rehashRetainedRequest(attempt);const before=hash(attempt);
  assert.throws(()=>compileRetained(f,attempt),{code:'source_use_intent_binding_changed'});assert.equal(hash(attempt),before);
 });
}
