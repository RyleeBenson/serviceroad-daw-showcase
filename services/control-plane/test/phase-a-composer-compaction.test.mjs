import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { executeCompositionRun as executeCompositionRunWithConformance, startCompositionRun } from '../src/phase-a-composer.mjs';
import { appendCompositionEvidence, recoverCompositionEvidence } from '../src/composition-evidence-store.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat=n=>({n,d:1});
const uuid=()=>crypto.randomUUID();
const wireUnit=unit=>({...unit,requiredMotifPlacements:{}});

function exactUnit(occurrenceId,extra={}){
  return {occurrenceId,voices:[{id:`${occurrenceId}:voice`,partId:'keys',name:'Electric piano',kind:'pitched'}],events:[{id:`${occurrenceId}:entry`,partId:'keys',voiceId:`${occurrenceId}:voice`,startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],...extra};
}
function fixture(){
  const first=exactUnit('a',{events:[{id:'a:entry',partId:'keys',voiceId:'a:voice',startBeat:beat(0),durationBeats:beat(2),kind:'chord',pitchesMidi:[48,55,60],customEvidence:{keep:[1,2,3]}}],motifs:[{motifId:'a:idea',startBeat:beat(0),durationBeats:beat(2),relation:'introduce',eventIds:['a:entry']}]});
  const musicalPlan={referenceUses:[],parts:[{id:'keys',kind:'pitched'}],motifs:[],ending:{intent:'Final resolved chord'},occurrences:[{id:'a',startBeat:beat(0),transitionIntent:'Carry the harmony'},{id:'b',startBeat:beat(4),transitionIntent:''}]};
  return {id:uuid(),songId:uuid(),reviewId:uuid(),leaseToken:'lease-one',first,state:{baseRevisionId:uuid(),planSha256:'plan-sha',referenceSetSha256:'refs-sha',planDocument:{musicalPlan},references:[],palette:{motifs:[{id:'theme',pitchesMidi:[60,62,64]}]},units:[first],attempts:[],failure:null}};
}
function localStore(rootDirectory){
  const events=[];
  return {events,append:async input=>{events.push(structuredClone(input));await appendCompositionEvidence({...input,rootDirectory});},recover:input=>recoverCompositionEvidence({...input,rootDirectory})};
}
function optionsFor({evidenceStore,repo={},invoke,validateUnit=value=>value,save,recorded=[]}){
  const snapshots=[];
  return {snapshots,recorded,evidenceStore,repo:{checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async input=>{recorded.push(structuredClone(input));return{id:`event-${recorded.length}`};},...repo},invoke:async request=>{const response=await invoke(request);return request.input?.occurrenceId?{...response,value:wireUnit(response.value)}:response;},validateUnit,assemble:({units})=>({schemaVersion:3,events:[],units:structuredClone(units)}),begin:async()=>({thread:{id:'thread'},message:{id:'request'}}),save:save|| (async()=>({proposal:{id:'proposal'}}))};
}
function succeededEvidence(){
  return {correlationId:'corr-1',requestSha256:'a'.repeat(64),requestedModel:'gpt-6-luna',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',responseStream:true,streamEventCount:12,terminalSequenceNumber:11,maxOutputTokens:128000,startedAt:'2026-09-29T00:00:00.000Z',dispatchedAt:'2026-09-29T00:00:01.000Z',completedAt:'2026-09-29T00:00:02.000Z',httpStatus:200,providerRequestId:'apim-1',responseId:'resp-1',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna',resolvedModelVersion:'2026-09-22',deploymentVerifiedAt:'2026-09-29T00:00:00.500Z',status:'completed',usage:{input_tokens:12345,output_tokens:6789,total_tokens:19134,input_tokens_details:{cached_tokens:2345},output_tokens_details:{reasoning_tokens:4444}},input:{longApprovedPrompt:'Approved plan context '.repeat(3000),references:['reference content '.repeat(1000)]},instructions:'Provider instructions '.repeat(2500),output:[{type:'output_text',text:'The retained provider response '.repeat(2500)}]};
}

test('successful units compact run state while exact provider evidence stays recoverable',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-compaction-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),unit=exactUnit('b',{events:[{id:'b:entry',partId:'keys',voiceId:'b:voice',startBeat:beat(0),durationBeats:beat(1),kind:'chord',pitchesMidi:[50,57,62],source:{exact:true}}],motifs:[{motifId:'b:theme',startBeat:beat(0),durationBeats:beat(1),relation:'return',eventIds:['b:entry']}]});
  const evidence=succeededEvidence(),saved=[];const options=optionsFor({evidenceStore:store,invoke:async()=>({value:unit,evidence}),save:async input=>{saved.push(input);return{proposal:{id:'proposal'}};}});
  const result=await executeCompositionRun(run,options);
  assert.equal(result.proposal.id,'proposal');
  const final=options.snapshots.at(-1).state,attempt=final.attempts.find(item=>item.stage==='occurrence:b');
  assert.deepEqual(final.units,[run.first,unit],'saved units remain byte-for-byte equivalent in their structured content');
  assert.equal(attempt.status,'completed');assert.equal(attempt.output,undefined);assert.equal(attempt.evidence,undefined);
  assert.equal(attempt.outputSha256,sha256Hex(stableJson(wireUnit(unit))));assert.equal(attempt.evidenceSummary.providerRequestId,'apim-1');assert.equal(attempt.evidenceSummary.responseStream,true);assert.equal(attempt.evidenceSummary.streamEventCount,12);assert.equal(attempt.evidenceSummary.terminalSequenceNumber,11);
  assert.equal(attempt.evidenceSummary.usage.inputTokens,12345);assert.equal(attempt.evidenceSummary.usage.cachedInputTokens,2345);assert.equal(attempt.evidenceSummary.usage.reasoningTokens,4444);assert.equal(attempt.evidenceRef.attemptId,attempt.id);
  const completedReceipt=store.events.find(event=>event.attemptId===attempt.id&&event.eventType==='completed');
  assert.deepEqual(completedReceipt.payload.output,wireUnit(unit));assert.deepEqual(completedReceipt.payload.evidence,evidence);
  const recovered=await store.recover({runId:run.id,attemptId:attempt.id});assert.deepEqual(recovered,{output:wireUnit(unit),evidence});
  const sqlReceipt=options.recorded.find(event=>event.attemptId===attempt.id&&event.eventType==='completed');
  assert.deepEqual(sqlReceipt.payload.output,wireUnit(unit));assert.deepEqual(sqlReceipt.payload.evidence,evidence);
  assert.deepEqual(saved[0].providerUsage.attempts[0].evidence,attempt.evidenceSummary);
  assert.equal(JSON.stringify(saved[0].providerUsage).includes('longApprovedPrompt'),false,'proposal usage contains the summary and evidence pointer rather than the repeated request body');

  const fullState=structuredClone(final),fullAttempt=fullState.attempts.find(item=>item.id===attempt.id);fullAttempt.output=unit;fullAttempt.evidence=evidence;
  const beforeBytes=Buffer.byteLength(JSON.stringify(fullState)),afterBytes=Buffer.byteLength(JSON.stringify(final)),reductionPercent=Math.round((1-afterBytes/beforeBytes)*10000)/100;
  assert(afterBytes<beforeBytes*0.5,`compacted state should be materially smaller (${beforeBytes} -> ${afterBytes})`);
  t.diagnostic(JSON.stringify({fixture:'completed occurrence with repeated provider request/response',beforeBytes,afterBytes,reductionPercent}));
});

test('a completed local receipt recovers a unit after the run checkpoint window without another provider call',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-receipt-window-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),unit=exactUnit('b',{events:[{id:'b:entry',partId:'keys',voiceId:'b:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:67,velocity:81}]});
  const evidence=succeededEvidence();let providerCalls=0,persistedStartedState=null;
  const interrupted=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;return{value:unit,evidence};},repo:{checkpointCompositionRun:async input=>{
    if(!persistedStartedState&&input.state.attempts.some(attempt=>attempt.stage==='occurrence:b'&&attempt.status==='started'))persistedStartedState=structuredClone(input.state);
    if(input.state.attempts.some(attempt=>attempt.stage==='occurrence:b'&&attempt.status==='completed'))throw new Error('Simulated process loss before the completed stage and unit attach were checkpointed.');
    return true;
  }}});
  await assert.rejects(executeCompositionRun(run,interrupted),/Simulated process loss/);
  assert(persistedStartedState);const attemptId=persistedStartedState.attempts.find(attempt=>attempt.stage==='occurrence:b').id;
  assert.deepEqual(await store.recover({runId:run.id,attemptId}),{output:wireUnit(unit),evidence});
  const resumed={...run,leaseToken:'lease-two',state:persistedStartedState};
  const options=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('The completed local receipt must be reused.');}});
  const result=await executeCompositionRun(resumed,options);
  assert.equal(result.proposal.id,'proposal');assert.equal(providerCalls,1);
  assert.deepEqual(options.snapshots.at(-1).state.units,[run.first,unit]);
  const recoveredAttempt=options.snapshots.at(-1).state.attempts.find(attempt=>attempt.id===attemptId);
  assert.equal(recoveredAttempt.recoveredFromLocalReceipt,true);assert.equal(recoveredAttempt.output,undefined);assert.equal(recoveredAttempt.evidence,undefined);
});

test('validation-failed output remains available for deliberate revalidation and targeted repair',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-validation-retention-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),failedOutput=exactUnit('b',{marker:'candidate rejected by the former contract'}),evidence=succeededEvidence();
  const priorId=uuid();run.state.attempts=[{id:priorId,stage:'occurrence:b',attempt:0,status:'failed',validationFailed:true,output:failedOutput,evidence}];
  await store.append({runId:run.id,attemptId:priorId,eventType:'completed',payload:{output:failedOutput,evidence}});
  await store.append({runId:run.id,attemptId:priorId,eventType:'validation_failed',payload:{error:{message:'Former validator rejected the candidate.'},output:failedOutput,evidence}});
  assert.equal(await store.recover({runId:run.id,attemptId:priorId}),null,'ordinary completed receipt recovery still refuses a validation-failed attempt');
  let providerCalls=0,seen;
  const options=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('Updated validation should accept the retained output.');},validateUnit:value=>{seen=structuredClone(value);if(value.marker!=='candidate rejected by the former contract')throw new Error('Unexpected candidate.');return value;}});
  const result=await executeCompositionRun(run,options);
  assert.equal(result.proposal.id,'proposal');assert.equal(providerCalls,0);assert.deepEqual(seen,failedOutput);
  const state=options.snapshots.at(-1).state,attempt=state.attempts.find(item=>item.id===priorId);
  assert.deepEqual(state.units,[run.first,failedOutput]);assert.equal(attempt.revalidatedRetainedOutput,true);
  assert.equal(attempt.output,undefined);assert.equal(attempt.outputSha256,sha256Hex(stableJson(failedOutput)));
  assert.equal(attempt.evidence,undefined);assert.equal(attempt.evidenceSummary.providerRequestId,'apim-1');
});

test('legacy resumes compact only attached completed attempts after reconciling full receipts',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-legacy-compaction-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),second=exactUnit('b',{events:[{id:'b:entry',partId:'keys',voiceId:'b:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:64}]});
  run.state.units=[run.first,second];const evidence=succeededEvidence();
  const attached=[
    {id:uuid(),stage:'shared_palette',attempt:0,status:'completed',output:run.state.palette,evidence},
    {id:uuid(),stage:'occurrence:a',attempt:0,status:'completed',output:run.first,evidence},
    {id:uuid(),stage:'occurrence:b',attempt:0,status:'completed',output:second,evidence}
  ];
  const unresolvedOutput=exactUnit('a',{marker:'must remain until a successful retry'});
  const unresolved={id:uuid(),stage:'occurrence:a',attempt:1,status:'failed',validationFailed:true,output:unresolvedOutput,evidence};
  const unknownOutput={legacyOutputWithoutEvidence:true};
  const unknown={id:uuid(),stage:'occurrence:b',attempt:0,status:'completed',output:unknownOutput};
  run.state.attempts=[...attached,unresolved,unknown];
  await store.append({runId:run.id,attemptId:attached[1].id,eventType:'completed',payload:{output:attached[1].output,evidence:attached[1].evidence}});
  let providerCalls=0;
  const options=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('Already attached stages must not call the provider.');}});
  const result=await executeCompositionRun(run,options);
  assert.equal(result.proposal.id,'proposal');assert.equal(providerCalls,0);
  const final=options.snapshots.at(-1).state;
  assert.deepEqual(final.units,[run.first,second]);assert.deepEqual(final.palette,run.state.palette);
  for(const original of attached){
    const compacted=final.attempts.find(attempt=>attempt.id===original.id);
    assert.equal(compacted.output,undefined);assert.equal(compacted.evidence,undefined);assert(compacted.evidenceSummary);
    assert.deepEqual(await store.recover({runId:run.id,attemptId:original.id}),{output:original.output,evidence});
    const sql=options.recorded.find(event=>event.attemptId===original.id&&event.eventType==='completed');
    assert.deepEqual(sql.payload,{evidence,output:original.output});
  }
  const stillUnresolved=final.attempts.find(attempt=>attempt.id===unresolved.id);
  assert.deepEqual(stillUnresolved.output,unresolvedOutput);assert.deepEqual(stillUnresolved.evidence,evidence);
  assert.deepEqual(final.attempts.find(attempt=>attempt.id===unknown.id).output,unknownOutput,'unknown legacy output stays available when its full evidence cannot be verified');
});

test('a local completion receipt backfills a missing SQL completed event before compaction on resume',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-sql-backfill-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),unit=exactUnit('b',{events:[{id:'b:entry',partId:'keys',voiceId:'b:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:71}]});
  const evidence=succeededEvidence();let providerCalls=0,failCompletedInsert=true;const sqlEvents=[];
  const first=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;return{value:unit,evidence};},repo:{recordCompositionProviderAttempt:async input=>{
    if(input.eventType==='completed'&&failCompletedInsert){failCompletedInsert=false;throw new Error('Simulated SQL completed-event outage.');}
    sqlEvents.push(structuredClone(input));return{id:`sql-${sqlEvents.length}`};
  }}});
  const failed=await executeCompositionRun(run,first);assert.match(failed.failure.message,/SQL completed-event outage/);assert.equal(providerCalls,1);
  const interruptedState=first.snapshots.at(-1).state,interruptedAttempt=interruptedState.attempts.find(attempt=>attempt.stage==='occurrence:b');
  assert.equal(interruptedAttempt.output,undefined);assert.equal(interruptedAttempt.evidence,undefined);
  assert.deepEqual(await store.recover({runId:run.id,attemptId:interruptedAttempt.id}),{output:wireUnit(unit),evidence});
  assert.equal(sqlEvents.some(event=>event.eventType==='completed'&&event.attemptId===interruptedAttempt.id),false);

  const resumed={...run,leaseToken:'lease-after-sql-recovery',state:interruptedState};
  const second=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('The local completion should be reused.');},repo:{recordCompositionProviderAttempt:async input=>{sqlEvents.push(structuredClone(input));return{id:`sql-${sqlEvents.length}`};}}});
  const result=await executeCompositionRun(resumed,second);assert.equal(result.proposal.id,'proposal');assert.equal(providerCalls,1);
  const completed=sqlEvents.find(event=>event.eventType==='completed'&&event.attemptId===interruptedAttempt.id);
  assert.deepEqual(completed.payload,{evidence,output:wireUnit(unit)});
  const finalAttempt=second.snapshots.at(-1).state.attempts.find(attempt=>attempt.id===interruptedAttempt.id);
  assert.equal(finalAttempt.output,undefined);assert.equal(finalAttempt.evidence,undefined);assert.equal(finalAttempt.evidenceDurablyReconciled,true);
});

test('direct revalidation preserves the original validation-failed tombstone and reconciles its exact completion payload',async t=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-phase-a-direct-revalidation-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const run=fixture(),store=localStore(rootDirectory),candidate=exactUnit('b',{marker:'original validated receipt'}),evidence=succeededEvidence(),attemptId=uuid();
  run.state.attempts=[{id:attemptId,stage:'occurrence:b',attempt:0,status:'failed',validationFailed:true,output:candidate,evidence}];
  await store.append({runId:run.id,attemptId,eventType:'completed',payload:{evidence,output:candidate}});
  await store.append({runId:run.id,attemptId,eventType:'validation_failed',payload:{error:{message:'Original validator rejection.'},evidence,output:candidate}});
  const resultSql=[];let providerCalls=0;
  const options=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('Retained output should pass current validation.');},repo:{recordCompositionProviderAttempt:async input=>{resultSql.push(structuredClone(input));return{id:`sql-${resultSql.length}`};}},validateUnit:value=>value});
  const result=await executeCompositionRun(run,options);assert.equal(result.proposal.id,'proposal');assert.equal(providerCalls,0);
  assert.equal(await store.recover({runId:run.id,attemptId}),null,'the original validation-failed tombstone continues to block ordinary receipt recovery');
  assert(store.events.some(event=>event.attemptId===attemptId&&event.eventType==='validation_failed'),'the original failure event remains in the evidence store');
  assert.deepEqual(resultSql.find(event=>event.attemptId===attemptId&&event.eventType==='completed').payload,{evidence,output:candidate});
  const compacted=options.snapshots.at(-1).state.attempts.find(attempt=>attempt.id===attemptId);
  assert.equal(compacted.evidenceDurablyReconciled,true);assert.equal(compacted.output,undefined);assert.equal(compacted.evidence,undefined);
});

test('start wrapper never checkpoints its original run snapshot after an inner checkpoint failure',async()=>{
  const run=fixture(),unit=exactUnit('b',{events:[{id:'b:entry',partId:'keys',voiceId:'b:voice',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:69}]});
  const calls=[],durable=[];let providerCalls=0;
  const options=optionsFor({evidenceStore:{append:async()=>{},recover:async()=>null},invoke:async()=>{providerCalls++;return{value:unit,evidence:{requestedModel:'gpt-6-luna',status:'completed',input:{full:'evidence'}}};},repo:{checkpointCompositionRun:async input=>{
    calls.push(structuredClone(input));
    if(input.state.composition||input.status==='review_required')throw Object.assign(new Error('Simulated final checkpoint outage.'),{code:'simulated_checkpoint_outage'});
    durable.push(structuredClone(input.state));return true;
  }}});
  const result=await startCompositionRun(run,options);
  assert.equal(result.failure.code,'simulated_checkpoint_outage');assert.equal(providerCalls,1);
  assert.equal(durable.at(-1).units.some(saved=>saved.occurrenceId==='b'),true,'the last successful checkpoint includes the exact newly attached unit');
  const durableAttempt=durable.at(-1).attempts.find(attempt=>attempt.stage==='occurrence:b');assert(durableAttempt?.id);assert.equal(durableAttempt.output,undefined);
  const finalCall=calls.at(-1);assert(finalCall.state.units.some(saved=>saved.occurrenceId==='b'),'the failed terminal write still carries the latest state');
  assert.equal(finalCall.state.attempts.some(attempt=>attempt.id===durableAttempt.id),true,'no fallback checkpoint replaces the new attempt with the original empty attempt list');
  assert.equal(calls.length,4,'start wrapper does not issue a fifth write using run.state');
  assert.deepEqual(run.state.units,[run.first],'the immutable caller snapshot itself was not mutated');
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});
