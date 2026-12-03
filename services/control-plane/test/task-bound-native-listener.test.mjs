// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sha256Hex,stableJson,stableUuid} from '../src/domain.mjs';
import {audioPerceptionPilot} from '../src/audio-perception-settings.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {createNativeAudioPerceptionAttempts} from '../src/audio-perception-native.mjs';
import {validateGeneralAudioPerceptionPolicy,isGeneralAudioPerceptionAuthorizationCurrent,assertGeneralAudioPerceptionWindow,generalAudioAnalysisContract,createGeneralAudioPerceptionBudget} from '../src/audio-perception-general-policy.mjs';
import {aggregateBudgetBinding,aggregateFinancialContext,conservativeAggregateCarry} from '../src/aggregate-stage-budget.mjs';
import {audioPerceptionFixture} from './fixtures/audio-perception-fixtures.mjs';
import {prepareAudioPerceptionInput} from '../src/audio-perception-input.mjs';

const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value),id=value=>stableUuid(`task-bound-listener-test:${value}`);
const H='a'.repeat(64),RESERVE=4939200000,PRIOR=505951200,NOW=Date.parse('2026-10-22T22:00:00.000Z');
const RAW_NATIVE={schemaVersion:1,id:'offline-task-bound-native-v1',authorizationId:'offline-task-bound-native-occupied',authorizationEvidenceSha256:H,expiresAt:'2000-01-01T00:00:00.000Z',maxWindowSeconds:2,maxWindowsPerAttempt:1,maximumRequests:3,ceilingNanoUsd:PRIOR+3*RESERVE,priorSettledNanoUsd:PRIOR,reservationNanoUsd:RESERVE};
const NATIVE=validateGeneralAudioPerceptionPolicy(RAW_NATIVE,audioPerceptionPilot);
const immutable={request:{message:'Use exactly this saved source and verify the complete output.'},executionIdentity:{subject:'offline-authenticated-owner'}};
const sourceIdentity={assetId:id('original-source'),sha256:H,startSample:0,endSample:16000,sampleRateHz:16000};
function policy(){return {schemaVersion:2,authorizationMode:'task_completion',taskId:id('task'),authorizationEvidenceSha256:H,ceilingNanoUsd:80000000000,expiresAt:null,requestBinding:{songId:id('song'),requestSha256:hash(immutable.request),ownerSubjectSha256:sha256Hex(immutable.executionIdentity.subject)},fixedCarry:{nanoUsd:20000000000,evidenceSha256:H,coveredThrough:'2026-10-22T22:00:00.000Z'},standingCostAccrual:{from:'2026-10-22T22:00:00.000Z',upperNanoUsdPerSecond:100,inFlightAllowanceSeconds:1800,evidenceSha256:H},sourceListener:{policySha256:hash(NATIVE),ceilingNanoUsd:NATIVE.ceilingNanoUsd,sourceSlots:1,outputSlots:2,reservationNanoUsd:RESERVE,priorSettledNanoUsd:PRIOR},primaryTranscription:{sourceIdentitySha256:hash(sourceIdentity),evidenceSha256:H,includedInFixedCarry:true},composerRateCard:null,renderer:null};}
const env=p=>({CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true',CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(p)});
function storage(){let row=null,version=0,onWrite=null;return {async readVersioned(){return row?{etag:String(version),value:clone(row)}:null;},async compareAndSwap(_scope,_task,etag,value){if(etag!==(row?String(version):null))return false;row=clone(value);version++;await onWrite?.(clone(row));return true;},snapshot:()=>clone(row),afterWrite(fn){onWrite=fn;}};}
const usage={prompt_tokens:30,completion_tokens:50,total_tokens:80,prompt_tokens_details:{audio_tokens:10,text_tokens:20},completion_tokens_details:{audio_tokens:0,text_tokens:50}};
const sourceScope={runId:stableUuid(`audio-perception-general-budget:${NATIVE.authorizationId}`),attemptId:stableUuid(`audio-perception-general-slot:${NATIVE.authorizationId}:0`)};
async function fixture(t,{bind=true}={}){
 const directory=await mkdtemp(join(tmpdir(),'task-bound-listener-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const evidence=createCompositionEvidenceStore({rootDirectory:directory,namespace:'perception-provider-evidence',production:false,historicalReader:null});
 const originalSource={schemaVersion:1,policyId:NATIVE.id,policy:clone(NATIVE),policyHash:hash(NATIVE),songId:id('song'),attemptId:id('occupied-source'),requestHash:hash('original-wire'),analysisKey:hash('original-cache'),claimNonce:'original-immutable-source-claim',slot:0,reservationNanoUsd:RESERVE,createdAt:'2026-10-21T22:00:00.000Z'};
 await evidence.append({...sourceScope,eventType:'started',payload:originalSource});
 const originalSettlement={schemaVersion:1,reservationHash:hash(originalSource),usage,usageHash:hash(usage),conservativeNanoUsd:1752000,accounting:'conservative_usage_including_20_percent_headroom',rateCard:{inputNanoUsdPerToken:32000,outputNanoUsdPerToken:10000,headroomPercent:20}};
 await evidence.append({...sourceScope,eventType:'completed',payload:originalSettlement});
 const financialStorage=storage(),aggregatePolicy=policy(),aggregateEnv=env(aggregatePolicy),audio=audioPerceptionFixture('hum',{flat:true,songId:id('song')});
 const options={aggregateBudgetEnv:aggregateEnv,aggregateBudgetNow:()=>NOW,aggregateBudgetStorage:financialStorage};
 const budget=createGeneralAudioPerceptionBudget({store:evidence,policy:NATIVE,aggregateBudgetOptions:options});
 options.aggregateListenerLedger={policy:NATIVE,read:budget.read};
 const record={version:1,kind:'audio_plan',id:id('action'),songId:id('song'),phase:'generating_step',immutable:clone(immutable),immutableSha256:hash(immutable),activeStepId:'step-1',plan:{steps:[{id:'step-1',operation:{kind:'reinterpret_recording',semanticSourceUses:[{transcription:'required',binding:{sourceIdentity:clone(sourceIdentity)}}]}}]},steps:{'step-1':{status:'planned',output:{assetId:audio.snapshot.assetId,sha256:audio.snapshot.sha256},music:{}}}};
 record.action={id:record.id,songId:record.songId};record.actionSha256=hash(record.action);record.planSha256=hash(record.plan);
 record.financialBudget=aggregateBudgetBinding(record.action,record.immutable,aggregateEnv);
 options.aggregateReadParent=async()=>clone(record);
 const settings={production:false,audioPerceptionEnabled:true,audioPerceptionPolicyMode:'general_sources_v1',audioPerceptionGeneralPolicy:NATIVE,audioPerceptionEndpoint:NATIVE.endpoint,audioPerceptionDeployment:NATIVE.deployment,audioPerceptionModelVersion:NATIVE.modelVersion};
 let calls=0,tokens=0;
 const attempts=createNativeAudioPerceptionAttempts({settings,store:evidence,aggregateBudgetOptions:options,credential:{getToken:async()=>{tokens++;return {token:'synthetic-only',expiresOnTimestamp:Date.now()+60000};}},verify:async()=>({model:'gpt-audio-1.5',modelVersion:audioPerceptionPilot.modelVersion}),fetchImpl:async()=>{calls++;return new Response(JSON.stringify({model:'gpt-audio-1.5',choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(audio.providerOutput)}}],usage}),{status:200});}});
 const input=await prepareAudioPerceptionInput({snapshot:audio.snapshot,bytes:audio.bytes,sourceReferenceId:audio.sourceReferenceId});
 const binding={kind:'output',stepId:'step-1'},args={snapshot:audio.snapshot,bytes:audio.bytes,preparedInput:input,sourceReferenceId:audio.sourceReferenceId,attemptId:id(t.name),baseRevisionId:id('base'),bindingHash:hash(binding),beforeDispatch:async()=>{}};
 const prepared=await attempts.inspectPreparedAnalysis(args);
 const gate={binding,bindingSha256:hash(binding),entries:[{attemptId:args.attemptId,status:'dispatch_armed',prepared:clone(prepared)}]};
 record.steps['step-1'].music.semanticOutputListening=gate;record.steps['step-1'].music.semanticOutputListeningSha256=hash(gate);
 const context=await aggregateFinancialContext(record,options);
 if(bind){const carry=await conservativeAggregateCarry(aggregatePolicy,options);const admitted=await context.ledger.reserve({identity:{songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage:'parent_admission',attemptId:'parent_admission',requestSha256:H,wireRequestSha256:H},owner:'offline-original-parent-owner',maximumNanoUsd:0,...carry});assert.equal(admitted.allowed,true);}
 return {attempts,args,options,record,budget,evidence,financialStorage,aggregatePolicy,aggregateEnv,input,prepared,originalSource,originalSettlement,get calls(){return calls;},get tokens(){return tokens;}};
}

test('expired immutable native policy needs strict required task-completion config and exact native/song pins',()=>{
 const p=policy(),options={aggregateBudgetEnv:env(p)},check=opts=>isGeneralAudioPerceptionAuthorizationCurrent(NATIVE,{aggregateBudgetOptions:opts,songId:id('song')});
 assert.equal(check(options),true);assert.equal(check({aggregateBudgetEnv:{}}),false);
 for(const required of [undefined,'false','TRUE'])assert.equal(check({aggregateBudgetEnv:{...env(p),CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:required}}),false);
 assert.equal(isGeneralAudioPerceptionAuthorizationCurrent(NATIVE,{aggregateBudgetOptions:options,songId:id('other-song')}),false);
 assert.equal(isGeneralAudioPerceptionAuthorizationCurrent({...NATIVE,authorizationId:'replacement-not-authorized'},{aggregateBudgetOptions:options,songId:id('song')}),false);
 for(const mutate of [x=>{x.sourceListener.policySha256='b'.repeat(64);},x=>{x.sourceListener.reservationNanoUsd++;},x=>{x.authorizationMode='always';},x=>{x.expiresAt='2099-01-01T00:00:00Z';},x=>{x.extra=true;}]){const bad=clone(p);mutate(bad);assert.equal(check({aggregateBudgetEnv:env(bad)}),false);}
 assert.equal(isGeneralAudioPerceptionAuthorizationCurrent(NATIVE,{now:Date.parse('1999-01-01T00:00:00Z'),aggregateBudgetOptions:{aggregateBudgetEnv:{}}}),true);
});

test('window, cache identity and capability accept only task-pinned expired authority without rewriting native bytes',async t=>{
 const f=await fixture(t),nativeBefore=stableJson(NATIVE);
 assert.equal(assertGeneralAudioPerceptionWindow(f.input,NATIVE,{aggregateBudgetOptions:f.options}),true);
 assert.throws(()=>assertGeneralAudioPerceptionWindow(f.input,NATIVE,{aggregateBudgetOptions:{aggregateBudgetEnv:{}}}),error=>error.code==='audio_perception_authorization_expired');
 assert.equal((await f.attempts.capability(f.args.snapshot)).canStart,true);
 assert.equal((await f.attempts.capability({...f.args.snapshot,songId:id('other-song')})).canStart,false);
 const args={promptContractSha256:f.prepared.analysisContract.promptContractSha256,runtimeSha256:f.prepared.analysisContract.runtimeSha256};
 const actual=generalAudioAnalysisContract(f.input,NATIVE,{...args,aggregateBudgetOptions:f.options}),oldNow=Date.now;
 try{Date.now=()=>Date.parse('1999-01-01T00:00:00Z');assert.deepEqual(generalAudioAnalysisContract(f.input,NATIVE,{...args,aggregateBudgetOptions:{aggregateBudgetEnv:{}}}),actual);}finally{Date.now=oldNow;}
 assert.equal(stableJson(NATIVE),nativeBefore);assert.equal(f.calls,0);assert.equal(f.tokens,0);
});

test('exact retained output dispatches once after native expiry and preserves occupied source evidence',async t=>{
 const f=await fixture(t),result=await f.attempts.start(f.args);
 assert.equal(result.status,'completed');assert.equal(f.calls,1);
 const slots=(await f.budget.read()).slots;assert.deepEqual(slots[0],{reservation:f.originalSource,settlement:f.originalSettlement});
 assert.equal(slots[1].reservation.policyHash,hash(NATIVE));assert.deepEqual(slots[1].reservation.policy,NATIVE);assert.equal(slots[2].reservation,null);
 f.record.phase='completed'; // Completed task can still read exact retained evidence, never spend again.
 const reused=await f.attempts.start({...f.args,attemptId:id('new-key-same-cache')});assert.equal(reused.reusedCompatibleEvidence,true);assert.equal(f.calls,1);
 assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,2);
});

test('valid task config without a bound parent cannot spend through a manual native start',async t=>{
 const f=await fixture(t,{bind:false}),result=await f.attempts.start(f.args);
 assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,1);
});

for(const change of ['request','owner','terminal','gate'])test(`native task guard rejects ${change} drift before any output slot or provider dispatch`,async t=>{
 const f=await fixture(t);
 if(change==='request')f.record.immutable.request={message:'different request'};
 if(change==='owner')f.record.immutable.executionIdentity.subject='different-owner';
 if(change==='terminal')f.record.phase='completed';
 if(change==='gate'){f.record.steps['step-1'].music.semanticOutputListening.entries[0].prepared.requestHash=hash('different wire');f.record.steps['step-1'].music.semanticOutputListeningSha256=hash(f.record.steps['step-1'].music.semanticOutputListening);}
 const result=await f.attempts.start(f.args);assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,1);
});

for(const change of ['required','removed','parent-terminal'])test(`final native barrier holds reservations and prevents send when ${change} changes`,async t=>{
 const f=await fixture(t);let barriers=0;
 const result=await f.attempts.start({...f.args,beforeDispatch:async()=>{if(++barriers===2){if(change==='required')f.aggregateEnv.CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED='false';if(change==='removed')delete f.aggregateEnv.CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON;if(change==='parent-terminal')f.record.phase='completed';}}});
 assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,2);
 assert.equal(Object.values(f.financialStorage.snapshot().reservations).find(r=>r.identity.stage.startsWith('native_output:')).state,'reserved');
});


test('config removal during an awaited cache read cannot downgrade expired reserve to unguarded native mode',async t=>{
 const f=await fixture(t),store={...f.evidence,async readEvent(request){const result=await f.evidence.readEvent(request);delete f.aggregateEnv.CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON;f.aggregateEnv.CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED='false';return result;}};
 const budget=createGeneralAudioPerceptionBudget({store,policy:NATIVE,aggregateBudgetOptions:f.options});
 await assert.rejects(budget.reserve({songId:id('song'),attemptId:id('direct-attempt'),requestHash:hash('direct-wire'),analysisKey:hash('direct-cache'),identity:{}}),error=>error.code==='audio_perception_authorization_expired');
 assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,1);assert.equal(f.calls,0);
});

test('expired direct dispatch cannot reconstruct authority from a historical nonfinancial reservation',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.budget.beforeDispatch(f.originalSource),error=>error.code==='audio_perception_authorization_expired');
 assert.deepEqual((await f.budget.read()).slots[0],{reservation:f.originalSource,settlement:f.originalSettlement});assert.equal(f.calls,0);
});


for(const change of ['required','parent-terminal'])test(`change during the awaited aggregate dispatch write cannot cross the final native send barrier: ${change}`,async t=>{
 const f=await fixture(t);
 f.financialStorage.afterWrite(async row=>{if(Object.values(row.reservations).some(r=>r.identity.stage.startsWith('native_output:')&&r.state==='dispatched')){if(change==='required')f.aggregateEnv.CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED='false';else f.record.phase='completed';}});
 const result=await f.attempts.start(f.args);assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);
 assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,2);
 assert.equal(Object.values(f.financialStorage.snapshot().reservations).find(r=>r.identity.stage.startsWith('native_output:')).state,'dispatched');
});


test('same-song manual frontend attempt lacks the exact parent gate binding and cannot consume output slots',async t=>{
 const f=await fixture(t),result=await f.attempts.start({...f.args,bindingHash:undefined});
 assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await f.budget.read()).slots.filter(slot=>slot.reservation).length,1);
});

test('the two remaining output slots are finite and do not reset the already consumed source slot',async t=>{
 const f=await fixture(t);assert.equal((await f.attempts.start(f.args)).status,'completed');
 const snapshot={...clone(f.args.snapshot),startSample:'3200',contentHash:hash('second-window-same-output')};
 const preparedInput=await prepareAudioPerceptionInput({snapshot,bytes:f.args.bytes,sourceReferenceId:f.args.sourceReferenceId});
 const args={...f.args,snapshot,preparedInput,attemptId:id('second-output-window')};
 const prepared=await f.attempts.inspectPreparedAnalysis(args),music=f.record.steps['step-1'].music;
 music.semanticOutputListening.entries.push({attemptId:args.attemptId,status:'dispatch_armed',prepared});music.semanticOutputListeningSha256=hash(music.semanticOutputListening);
 assert.equal((await f.attempts.start(args)).status,'validation_failed'); // Fixture observation range intentionally remains the first window; accounting still closes.
 assert.equal(f.calls,2);const slots=(await f.budget.read()).slots;assert.equal(slots.filter(slot=>slot.reservation).length,3);assert.deepEqual(slots[0],{reservation:f.originalSource,settlement:f.originalSettlement});
 const thirdSnapshot={...snapshot,startSample:'4800',contentHash:hash('third-window-no-slot')};
 const thirdInput=await prepareAudioPerceptionInput({snapshot:thirdSnapshot,bytes:f.args.bytes,sourceReferenceId:f.args.sourceReferenceId});
 await assert.rejects(f.attempts.start({...args,snapshot:thirdSnapshot,preparedInput:thirdInput,attemptId:id('third-output-window')}),error=>error.code==='perception_budget_reserved');assert.equal(f.calls,2);
});
