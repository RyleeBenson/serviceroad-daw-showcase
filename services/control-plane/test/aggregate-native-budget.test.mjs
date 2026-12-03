// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {classifyAggregateNativeIdentity,prepareAggregateNativeListening,settleAggregateNativeListening} from '../src/aggregate-native-budget.mjs';
import {aggregateBudgetBinding,aggregateFinancialContext,configuredAggregateTaskContext,conservativeAggregateCarry,maximumAggregateCarry,validateAggregateStageBudgetPolicy} from '../src/aggregate-stage-budget.mjs';
import {createGeneralAudioPerceptionBudget} from '../src/audio-perception-general-policy.mjs';

const stable=value=>Array.isArray(value)?`[${value.map(stable).join(',')}]`:value&&typeof value==='object'?`{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`:JSON.stringify(value);
const hash=value=>createHash('sha256').update(stable(value)).digest('hex');
const rawHash=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value),id=value=>`${String(value).padStart(8,'0')}-1111-4111-8111-111111111111`;
const H='a'.repeat(64),H2='b'.repeat(64),H3='c'.repeat(64),NOW=Date.parse('2026-10-21T20:00:00.000Z'),EXPIRY='2026-10-22T20:00:00.000Z';
// This synthetic V1 fixture has an intentionally finite 2026-10-22 expiry.
// Keep both the native and aggregate clocks at its declared NOW; never extend
// production authorization or silently make this test depend on wall time.
mock.timers.enable({apis:['Date'],now:NOW});
const RESERVE=4939200000,PRIOR=505951200,FIXED=18000000000,SOURCE_CARRY=FIXED+PRIOR+5*RESERVE;
const NATIVE={schemaVersion:1,id:'synthetic-native',authorizationId:'synthetic-eight-partitioned-slots',authorizationEvidenceSha256:H,expiresAt:EXPIRY,maxWindowSeconds:120,maxWindowsPerAttempt:1,maximumRequests:8,ceilingNanoUsd:PRIOR+8*RESERVE,priorSettledNanoUsd:PRIOR,reservationNanoUsd:RESERVE,contextTokens:128000,maximumOutputTokens:2000};
const immutable={request:'Use the entire admitted sources and verify the complete output.',executionIdentity:{subject:'synthetic-owner'}};
const sourceIdentity={assetId:id(4),sha256:H2,startSample:0,endSample:48000,sampleRateHz:48000};
const POLICY={schemaVersion:1,taskId:id(3),authorizationEvidenceSha256:H,ceilingNanoUsd:60000000000,expiresAt:EXPIRY,requestBinding:{songId:id(2),requestSha256:hash(immutable.request),ownerSubjectSha256:rawHash('synthetic-owner')},fixedCarry:{nanoUsd:FIXED,evidenceSha256:H,coveredThrough:EXPIRY},sourceListener:{policySha256:hash(NATIVE),ceilingNanoUsd:NATIVE.ceilingNanoUsd,sourceSlots:5,outputSlots:3,reservationNanoUsd:RESERVE,priorSettledNanoUsd:PRIOR},primaryTranscription:{sourceIdentitySha256:hash(sourceIdentity),evidenceSha256:H,includedInFixedCarry:true},composerRateCard:null,renderer:null};
const env=policy=>({CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true',CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)});
const reason=value=>value?.details?.aggregateBudget?.reason;
const denied=expected=>error=>error?.code==='aggregate_budget_paused'&&(!expected||reason(error)===expected);

function storage(){
 let row=null,version=0,nextFailure=null;
 return {
  async readVersioned(){return row?{etag:String(version),value:clone(row)}:null;},
  async compareAndSwap(scope,task,etag,value){
   const failure=nextFailure;nextFailure=null;
   if(failure==='before')throw new Error('Synthetic write unavailable.');
   if(etag!==(row?String(version):null))return false;
   row=clone(value);version++;
   if(failure==='after')throw new Error('Synthetic acknowledgement lost.');
   return true;
  },
  loseNextAck(){nextFailure='after';},failNextWrite(){nextFailure='before';},snapshot:()=>clone(row),
 };
}
function nativeIdentity(kind,index=0){
 const asset={assetId:kind==='source'?sourceIdentity.assetId:id(5),sha256:kind==='source'?H2:H3};
 const wire={model:'synthetic-native',modalities:['text'],window:{kind,index},audio:'synthetic-bytes-only'};
 return {songId:id(2),attemptId:id((kind==='source'?100:200)+index),originalSha256:asset.sha256,requestHash:hash(wire),bindingHash:hash({kind,stepId:'step-1'}),
  analysisContract:{schemaVersion:1,cacheKey:hash({kind,index,cache:'unchanged'}),selection:{asset,range:{startFrame:index*48000,endFrame:(index+1)*48000}},promptContractSha256:H,runtimeSha256:H2},
  preparationHash:hash({kind,index,preparation:'unchanged'}),providerIdentityHash:H,baseRevisionId:id(8)};
}
function gateFor(kind,identities){
 const binding={kind,stepId:'step-1'},prepared=identities.map(identity=>({preparationHash:identity.preparationHash,requestHash:identity.requestHash,analysisContract:clone(identity.analysisContract)}));
 const gate={binding,bindingSha256:hash(binding),entries:identities.map((identity,index)=>({attemptId:identity.attemptId,status:'dispatch_armed',prepared:prepared[index]}))};
 if(kind==='source'){const binding={prepared};gate.completeSourcePreflight={binding,bindingSha256:hash(binding),admissionCapacity:{requiredNewRequests:identities.length}};}
 return gate;
}
function rehashGate(record,key){const music=record.steps['step-1'].music;music[`${key}Sha256`]=hash(music[key]);}
async function setup({pin=true,policy=POLICY,sourceCount=5,outputCount=3}={}){
 const store=storage(),sources=Array.from({length:sourceCount},(_,i)=>nativeIdentity('source',i)),outputs=Array.from({length:outputCount},(_,i)=>nativeIdentity('output',i));
 const record={id:id(1),songId:id(2),immutable:clone(immutable),immutableSha256:hash(immutable),activeStepId:'step-1',plan:{steps:[{id:'step-1',operation:{kind:'reinterpret_recording',semanticSourceUses:[{transcription:'required',binding:{sourceIdentity:clone(sourceIdentity)}}]}}]},steps:{'step-1':{output:{assetId:id(5),sha256:H3},music:{sourceListeningGate:gateFor('source',sources),semanticOutputListening:gateFor('output',outputs)}}}};
 record.financialBudget=aggregateBudgetBinding({id:record.id,songId:record.songId},record.immutable,env(policy));
 for(const key of ['sourceListeningGate','semanticOutputListening'])rehashGate(record,key);
 const slots=Array.from({length:8},()=>({reservation:null,settlement:null})),parentReads=[];
 const options={aggregateBudgetEnv:env(policy),aggregateBudgetNow:()=>NOW,aggregateBudgetStorage:store,aggregateListenerLedger:{policy:NATIVE,read:async()=>({slots:clone(slots)})},aggregateReadParent:async binding=>{parentReads.push(clone(binding));return clone(record);}};
 const context=await aggregateFinancialContext(record,options);
 if(pin){const carry=await conservativeAggregateCarry(policy,options);const admitted=await context.ledger.reserve({identity:{songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage:'parent_admission',attemptId:'parent_admission',requestSha256:H,wireRequestSha256:H},owner:'synthetic-parent-owner',maximumNanoUsd:0,...carry});assert.equal(admitted.allowed,true);}
 return {record,store,slots,options,ledger:context.ledger,policy,sources,outputs,parentReads};
}
function prepare(s,identity=s.sources[0],overrides={}){return prepareAggregateNativeListening({policy:NATIVE,identity,songId:identity.songId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey,...overrides},s.options);}
function nativeReservation(financial,identity,slot){
 const stored={schemaVersion:1,policyHash:hash(NATIVE),policy:clone(NATIVE),songId:identity.songId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey,slot,reservationNanoUsd:RESERVE,claimNonce:'synthetic-native-owner',financialReservation:clone(financial.receipt)};
 return {...stored,reservationHash:hash(stored),evidenceScope:{runId:id(9),attemptId:id(10)}};
}
function usage(){return {prompt_tokens:100,completion_tokens:10,total_tokens:110,prompt_tokens_details:{audio_tokens:80,text_tokens:20},completion_tokens_details:{text_tokens:10,audio_tokens:0}};}
function nativeSettlement(reservation,{unknown=false}={}){
 const value=unknown?null:usage();
 return {schemaVersion:1,reservationHash:reservation.reservationHash,usage:value,usageHash:hash(value),conservativeNanoUsd:unknown?RESERVE:3960000,accounting:unknown?'reservation_held_usage_unknown':'conservative_usage_including_20_percent_headroom',rateCard:{inputNanoUsdPerToken:32000,outputNanoUsdPerToken:10000,headroomPercent:20},responseHash:H,status:200,dispatchSlotReusable:false};
}
function retainNative(s,reservation,settlement=null){const {reservationHash,evidenceScope,...stored}=reservation;s.slots[reservation.slot]={reservation:stored,settlement};}
function settle(s,reservation,settlement=nativeSettlement(reservation)){return settleAggregateNativeListening({reservation,settlement,policy:NATIVE},s.options);}
function generalBudget(s){
 const events=new Map();let failAppend=null;
 const key=request=>`${request.runId}/${request.attemptId}/${request.eventType}`;
 const evidence={
  async readEvent(request){return events.has(key(request))?{payload:clone(events.get(key(request)))}:null;},
  async append(request){const k=key(request),prior=events.get(k);if(prior&&!assertSame(prior,request.payload))throw new Error('Immutable fixture event conflicts.');events.set(k,clone(request.payload));if(failAppend?.eventType===request.eventType&&--failAppend.remaining===0){failAppend=null;throw new Error('Synthetic immutable append acknowledgement lost.');}},
  loseNextAppend(eventType,remaining=1){failAppend={eventType,remaining};},
 };
 const budget=createGeneralAudioPerceptionBudget({store:evidence,policy:NATIVE,aggregateBudgetOptions:s.options});
 s.options.aggregateListenerLedger={policy:NATIVE,read:budget.read};
 const reserve=identity=>budget.reserve({songId:identity.songId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey,identity});
 return {budget,evidence,reserve};
}
const assertSame=(left,right)=>stable(left)===stable(right);

test('six-field policy pins an explicit five-source / three-output native partition',()=>{
 const policy=validateAggregateStageBudgetPolicy(POLICY);assert.equal(policy.sourceListener.sourceSlots,5);assert.equal(policy.sourceListener.outputSlots,3);
 assert.equal(maximumAggregateCarry(policy),SOURCE_CARRY);assert.notEqual(maximumAggregateCarry(policy),FIXED+NATIVE.ceilingNanoUsd);
 for(const mutate of [p=>{delete p.sourceListener.sourceSlots;},p=>{p.sourceListener.outputSlots=0;},p=>{p.sourceListener.sourceSlots=17;},p=>{p.sourceListener.reservationNanoUsd=1;},p=>{p.sourceListener.ceilingNanoUsd--;}]){const bad=clone(POLICY);mutate(bad);assert.throws(()=>validateAggregateStageBudgetPolicy(bad));}
});

test('unclaimed output slots do not create an eight-slot blanket hold',async()=>{
 const s=await setup(),carry=await conservativeAggregateCarry(s.policy,s.options),snapshot=await s.ledger.read();
 assert.equal(carry.externalCarryNanoUsd,SOURCE_CARRY);assert.equal(snapshot.budget.heldNanoUsd,0);assert.equal(snapshot.budget.availableNanoUsd,POLICY.ceilingNanoUsd-SOURCE_CARRY);
});

test('native task lookup uses the durable first parent, without configured actionId',async()=>{
 const s=await setup(),context=await configuredAggregateTaskContext(s.options);
 assert.equal(context.record.id,id(1));assert.deepEqual(s.parentReads[0],{songId:id(2),actionId:id(1),immutableSha256:s.record.immutableSha256});
 assert.equal(Object.hasOwn(POLICY.requestBinding,'actionId'),false);
 const foreign={...s.record,id:id(20)};s.options.aggregateReadParent=async()=>foreign;
 await assert.rejects(prepare(s),denied('parent_binding_unavailable'));
});

test('a missing durable parent cannot be guessed from a native request',async()=>{
 const s=await setup({pin:false});await assert.rejects(prepare(s),denied('parent_not_bound'));assert.equal(s.store.snapshot(),null);
});

test('source dispatch reserves zero additional dollars and only slots zero through four',async()=>{
 const s=await setup(),before=clone(s.sources[0]),financial=await prepare(s);
 assert.equal(financial.receipt.maximumNanoUsd,0);assert.equal(financial.receipt.kind,'source');assert.deepEqual(financial.allowedSlots,[0,1,2,3,4]);
 assert.equal(financial.receipt.identity.wireRequestSha256,before.requestHash);assert.equal(financial.receipt.nativeIdentitySha256,hash(before));assert.deepEqual(s.sources[0],before);
 await financial.beforeDispatch();const snapshot=await s.ledger.read();assert.equal(snapshot.budget.heldNanoUsd,0);assert.equal(snapshot.budget.externalCarryNanoUsd,SOURCE_CARRY);
});

test('output dispatch reserves its full maximum in the same ledger, with only slots five through seven',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);
 assert.equal(financial.receipt.maximumNanoUsd,RESERVE);assert.deepEqual(financial.allowedSlots,[5,6,7]);await financial.beforeDispatch();
 const snapshot=await s.ledger.read();assert.equal(snapshot.budget.heldNanoUsd,RESERVE);assert.equal(snapshot.budget.externalCarryNanoUsd,SOURCE_CARRY);assert.equal(snapshot.budget.availableNanoUsd,POLICY.ceilingNanoUsd-SOURCE_CARRY-RESERVE);
});

test('three complete output windows fit only when the shared budget covers all three maxima',async()=>{
 const s=await setup();for(const identity of s.outputs){const financial=await prepare(s,identity);await financial.beforeDispatch();}
 const snapshot=await s.ledger.read();assert.equal(snapshot.budget.heldNanoUsd,3*RESERVE);assert.equal(snapshot.budget.availableNanoUsd,POLICY.ceilingNanoUsd-SOURCE_CARRY-3*RESERVE);
 const tight=clone(POLICY);tight.ceilingNanoUsd=SOURCE_CARRY+2*RESERVE;
 const other=await setup({policy:tight});await prepare(other,other.outputs[0]);await prepare(other,other.outputs[1]);await assert.rejects(prepare(other,other.outputs[2]),denied('insufficient_budget'));
});

test('retained source settlement releases its source placeholder once and is not double charged',async()=>{
 const s=await setup(),financial=await prepare(s);await financial.beforeDispatch();
 const reservation=nativeReservation(financial,s.sources[0],0),settlement=nativeSettlement(reservation);retainNative(s,reservation,settlement);
 assert.equal((await settle(s,reservation,settlement)).allowed,true);
 const carry=await conservativeAggregateCarry(s.policy,s.options);assert.equal(carry.externalCarryNanoUsd,SOURCE_CARRY-RESERVE+3960000);
 const output=await prepare(s,s.outputs[0]);assert.equal(output.receipt.maximumNanoUsd,RESERVE);
 const snapshot=await s.ledger.read();assert.equal(snapshot.budget.settledNanoUsd,0);assert.equal(snapshot.budget.externalCarryNanoUsd,SOURCE_CARRY-RESERVE+3960000);
 assert.equal((await settle(s,reservation,settlement)).allowed,true);assert.equal((await conservativeAggregateCarry(s.policy,s.options)).externalCarryNanoUsd,carry.externalCarryNanoUsd);
});

test('retained output settlement reduces its shared hold once without entering source carry',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);await financial.beforeDispatch();
 const reservation=nativeReservation(financial,s.outputs[0],5),settlement=nativeSettlement(reservation);retainNative(s,reservation,settlement);
 const result=await settle(s,reservation,settlement);assert.equal(result.allowed,true);assert.equal(result.budget.settledNanoUsd,3960000);assert.equal(result.budget.heldNanoUsd,0);
 assert.equal((await conservativeAggregateCarry(s.policy,s.options)).externalCarryNanoUsd,SOURCE_CARRY);
 assert.equal((await settle(s,reservation,settlement)).budget.settledNanoUsd,3960000);
});

for(const kind of ['source','output'])test(`${kind} unknown usage retains the entire original funding coverage`,async()=>{
 const s=await setup(),identity=kind==='source'?s.sources[0]:s.outputs[0],financial=await prepare(s,identity);await financial.beforeDispatch();
 const reservation=nativeReservation(financial,identity,kind==='source'?0:5),settlement=nativeSettlement(reservation,{unknown:true});retainNative(s,reservation,settlement);
 assert.equal((await settle(s,reservation,settlement)).held,true);
 const snapshot=await s.ledger.read();assert.equal(snapshot.budget.heldNanoUsd,kind==='source'?0:RESERVE);assert.equal(snapshot.budget.externalCarryNanoUsd,SOURCE_CARRY);
});

test('lost aggregate native reserve acknowledgement leaves full output hold and no retry authority',async()=>{
 const s=await setup();s.store.loseNextAck();await assert.rejects(prepare(s,s.outputs[0]),denied('reservation_acknowledgement_unknown'));
 assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);await assert.rejects(prepare(s,s.outputs[0]),denied('reservation_owner_conflict'));
});

test('lost aggregate native dispatch acknowledgement cannot dispatch or retry',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);s.store.loseNextAck();let syntheticProviderCalls=0;
 await assert.rejects((async()=>{await financial.beforeDispatch();syntheticProviderCalls++;})(),denied('dispatch_acknowledgement_unknown'));
 await assert.rejects(financial.beforeDispatch(),denied('dispatch_capability_unavailable'));
 assert.equal(syntheticProviderCalls,0);assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('lost native settlement acknowledgement reconciles the exact same retained proof',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);await financial.beforeDispatch();const reservation=nativeReservation(financial,s.outputs[0],5);s.store.loseNextAck();
 const result=await settle(s,reservation);assert.equal(result.allowed,true);assert.equal(result.dispatchAllowed,false);assert.equal(result.budget.settledNanoUsd,3960000);assert.equal((await settle(s,reservation)).budget.settledNanoUsd,3960000);
});

test('sixth uncached source or fourth output window is denied before a financial admission',async()=>{
 for(const options of [{sourceCount:6},{outputCount:4}]){
  const s=await setup(options),before=Object.keys(s.store.snapshot().reservations).length,identity=options.sourceCount?s.sources[0]:s.outputs[0];
  await assert.rejects(prepare(s,identity),denied(options.sourceCount?'complete_source_allowance_exceeded':'complete_output_allowance_exceeded'));
  assert.equal(Object.keys(s.store.snapshot().reservations).length,before);
 }
});

for(const [name,mutate] of Object.entries({
 wrongSong:i=>{i.songId=id(50);},directApi:i=>{delete i.bindingHash;},wrongAttempt:i=>{i.attemptId=id(51);},wrongRequest:i=>{i.requestHash=H;},wrongCache:i=>{i.analysisContract.cacheKey=H;},wrongAnalysis:i=>{i.analysisContract.runtimeSha256=H3;},wrongAsset:i=>{i.analysisContract.selection.asset.assetId=id(52);},wrongOriginal:i=>{i.originalSha256=H;}
}))test(`native classification rejects ${name} outside the exact retained parent request`,async()=>{
 const s=await setup(),identity=clone(s.sources[0]);mutate(identity);await assert.rejects(prepare(s,identity),denied());assert.equal(Object.keys(s.store.snapshot().reservations).length,1);
});

test('classification requires authentic current journal, active arming, complete source preflight, and saved output',async()=>{
 for(const mutate of [s=>{s.record.steps['step-1'].music.sourceListeningGateSha256=H;},s=>{s.record.steps['step-1'].music.sourceListeningGate.entries[0].status='completed';rehashGate(s.record,'sourceListeningGate');},s=>{delete s.record.steps['step-1'].music.sourceListeningGate.completeSourcePreflight;rehashGate(s.record,'sourceListeningGate');},s=>{s.record.steps['step-1'].music.sourceListeningGate.completeSourcePreflight.bindingSha256=H;rehashGate(s.record,'sourceListeningGate');}]){
  const s=await setup();mutate(s);await assert.rejects(prepare(s),denied());
 }
 const s=await setup();s.record.steps['step-1'].output.sha256=H;await assert.rejects(prepare(s,s.outputs[0]),denied('native_output_identity_not_covered'));
});

test('parent revalidation at final dispatch blocks changed retained state without freeing hold',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);s.record.steps['step-1'].music.semanticOutputListening.entries[0].status='completed';rehashGate(s.record,'semanticOutputListening');
 await assert.rejects(financial.beforeDispatch(),denied());assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('native policy changes, request wrapper mismatch, and missing required policy fail closed',async()=>{
 const s=await setup();await assert.rejects(prepare(s,s.sources[0],{policy:{...NATIVE,maximumRequests:9}}),denied('native_policy_or_identity_not_covered'));
 await assert.rejects(prepare(s,s.sources[0],{requestHash:H}),denied('native_policy_or_identity_not_covered'));
 s.options.aggregateBudgetEnv={CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true'};await assert.rejects(prepare(s),denied('policy_unavailable'));
});

test('native reservation, settlement, receipt, and policy hashes are mandatory',async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);await financial.beforeDispatch();
 for(const mutate of [r=>{r.reservationHash=H;},r=>{r.financialReservation.receiptSha256=H;},r=>{r.requestHash=H;}]){
  const reservation=nativeReservation(financial,s.outputs[0],5);mutate(reservation);await assert.rejects(settle(s,reservation),denied());
 }
 const reservation=nativeReservation(financial,s.outputs[0],5),settlement=nativeSettlement(reservation);settlement.usageHash=H;await assert.rejects(settle(s,reservation,settlement),denied());
 assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

for(const [name,mutate] of Object.entries({song:r=>{r.songId=id(71);},attempt:r=>{r.attemptId=id(72);},request:r=>{r.requestHash=H;},nativePolicy:r=>{r.policyHash=H;},sourceSlot:r=>{r.slot=0;},outOfRangeSlot:r=>{r.slot=8;}}))test(`self-consistent native ${name} substitution cannot settle a different financial reservation`,async()=>{
 const s=await setup(),financial=await prepare(s,s.outputs[0]);await financial.beforeDispatch();
 const original=nativeReservation(financial,s.outputs[0],5),{reservationHash,evidenceScope,...stored}=original;mutate(stored);
 const substituted={...stored,reservationHash:hash(stored),evidenceScope};
 await assert.rejects(settle(s,substituted),denied());assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('native identity and native analysis contract remain byte-for-byte unchanged by classification and settlement',async()=>{
 const s=await setup(),identity=s.outputs[0],before=stable(identity),financial=await prepare(s,identity);
 assert.equal(classifyAggregateNativeIdentity(s.record,identity,s.policy).kind,'output');await financial.beforeDispatch();const reservation=nativeReservation(financial,identity,5);await settle(s,reservation);
 assert.equal(stable(identity),before);assert.equal(financial.receipt.identity.wireRequestSha256,identity.requestHash);assert.equal(financial.receipt.identity.requestSha256,hash(identity));
});

test('actual native immutable budget allocates source and output reservations to disjoint partitions',async()=>{
 const s=await setup(),native=generalBudget(s);
 const source=await native.reserve(s.sources[0]),output=await native.reserve(s.outputs[0]);
 assert.equal(source.slot,0);assert.equal(output.slot,5);assert.equal(source.financialReservation.maximumNanoUsd,0);assert.equal(output.financialReservation.maximumNanoUsd,RESERVE);
 assert.equal((await native.budget.read()).slots.filter(slot=>slot.reservation).length,2);
 await native.budget.beforeDispatch(source);await native.budget.beforeDispatch(output);
 await assert.rejects(native.budget.beforeDispatch(output),error=>error.code==='aggregate_budget_paused');
 assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('sixth source cannot borrow the three unused physical output slots',async()=>{
 const s=await setup(),native=generalBudget(s);for(const identity of s.sources)await native.reserve(identity);
 const extra=nativeIdentity('source',5);s.record.steps['step-1'].music.sourceListeningGate=gateFor('source',[extra]);rehashGate(s.record,'sourceListeningGate');
 await assert.rejects(native.reserve(extra),error=>error.code==='perception_budget_reserved');
 const snapshot=await native.budget.read();assert.equal(snapshot.slots.slice(0,5).filter(slot=>slot.reservation).length,5);assert.ok(snapshot.slots.slice(5).every(slot=>!slot.reservation));
});

test('fourth output cannot borrow unused physical source slots even with sufficient shared dollars',async()=>{
 const policy=clone(POLICY);policy.fixedCarry.nanoUsd=0;const s=await setup({policy}),native=generalBudget(s);
 for(const identity of s.outputs)await native.reserve(identity);
 const extra=nativeIdentity('output',3);s.record.steps['step-1'].music.semanticOutputListening=gateFor('output',[extra]);rehashGate(s.record,'semanticOutputListening');
 await assert.rejects(native.reserve(extra),error=>error.code==='perception_budget_reserved');
 const snapshot=await native.budget.read();assert.ok(snapshot.slots.slice(0,5).every(slot=>!slot.reservation));assert.equal(snapshot.slots.slice(5).filter(slot=>slot.reservation).length,3);
});

test('actual native general-budget direct and foreign-song requests cannot claim any immutable slot',async()=>{
 const s=await setup(),native=generalBudget(s),identity=s.sources[0];
 await assert.rejects(native.budget.reserve({songId:identity.songId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey}),denied());
 await assert.rejects(native.reserve({...identity,songId:id(80)}),denied());assert.ok((await native.budget.read()).slots.every(slot=>!slot.reservation));
});

test('actual native slot settlement retains full immutable evidence and releases shared output cost only once',async()=>{
 const s=await setup(),native=generalBudget(s),reservation=await native.reserve(s.outputs[0]);await native.budget.beforeDispatch(reservation);
 const rawResponseText=JSON.stringify({usage:usage(),choices:[{message:{content:'synthetic only'}}]});
 const settlement=await native.budget.settle({reservation,rawResponseText,status:200});
 assert.equal(settlement.conservativeNanoUsd,3960000);assert.equal((await s.ledger.read()).budget.settledNanoUsd,3960000);
 assert.equal((await native.budget.read()).slots[5].settlement.reservationHash,reservation.reservationHash);
 await native.budget.settle({reservation,rawResponseText,status:200});assert.equal((await s.ledger.read()).budget.settledNanoUsd,3960000);
});

test('lost native immutable-claim acknowledgement cannot obtain a shared dispatch capability',async()=>{
 const s=await setup(),native=generalBudget(s);native.evidence.loseNextAppend('started');
 await assert.rejects(native.reserve(s.outputs[0]),error=>error.code==='perception_analysis_claim_uncertain');
 assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
 await assert.rejects(native.reserve(s.outputs[0]),error=>error.code==='perception_evidence_already_retained');
 assert.ok((await native.budget.read()).slots.every(slot=>!slot.reservation));
});

test('cloned, reloaded, or foreign-instance native reservations cannot reconstruct dispatch capability',async()=>{
 const s=await setup(),native=generalBudget(s),reservation=await native.reserve(s.outputs[0]);
 const durable=(await native.budget.read()).slots[5].reservation;
 const another=createGeneralAudioPerceptionBudget({store:native.evidence,policy:NATIVE,aggregateBudgetOptions:s.options});
 assert.equal(Object.values(s.store.snapshot().reservations).find(r=>r.identity.stage.startsWith('native_output:')).state,'reserved');
 await assert.rejects(native.budget.beforeDispatch(clone(reservation)),error=>error.code==='aggregate_budget_paused');
 await assert.rejects(native.budget.beforeDispatch(durable),error=>error.code==='aggregate_budget_paused');
 await assert.rejects(another.beforeDispatch(reservation),error=>error.code==='aggregate_budget_paused');
 await native.budget.beforeDispatch(reservation);
 assert.equal(Object.values(s.store.snapshot().reservations).find(r=>r.identity.stage.startsWith('native_output:')).state,'dispatched');
 await assert.rejects(native.budget.beforeDispatch(reservation),error=>error.code==='aggregate_budget_paused');
});

test('two native budget instances cannot race past the same aggregate output headroom',async()=>{
 const policy=clone(POLICY);policy.ceilingNanoUsd=SOURCE_CARRY+RESERVE;const s=await setup({policy}),native=generalBudget(s);
 const another=createGeneralAudioPerceptionBudget({store:native.evidence,policy:NATIVE,aggregateBudgetOptions:s.options});
 const identity=s.outputs[1],results=await Promise.allSettled([native.reserve(s.outputs[0]),another.reserve({songId:identity.songId,attemptId:identity.attemptId,requestHash:identity.requestHash,analysisKey:identity.analysisContract.cacheKey,identity})]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
 assert.equal(reason(results.find(result=>result.status==='rejected').reason),'insufficient_budget');
 assert.equal((await native.budget.read()).slots.filter(slot=>slot.reservation).length,1);assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('lost immutable native slot ACK preserves both holds but cannot arm the retained reservation',async()=>{
 const s=await setup(),native=generalBudget(s);native.evidence.loseNextAppend('started',2);
 await assert.rejects(native.reserve(s.outputs[0]),error=>error.code==='perception_budget_reserved');
 const retained=(await native.budget.read()).slots[5].reservation;assert.ok(retained?.financialReservation);assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
 await assert.rejects(native.budget.beforeDispatch(retained),error=>error.code==='aggregate_budget_paused');
 await assert.rejects(native.reserve(s.outputs[0]),error=>error.code==='perception_evidence_already_retained');
});

test('lost final aggregate-dispatch ACK through the native bridge cannot reach synthetic transport',async()=>{
 const s=await setup(),native=generalBudget(s),reservation=await native.reserve(s.outputs[0]);s.store.loseNextAck();let calls=0;
 await assert.rejects((async()=>{await native.budget.beforeDispatch(reservation);calls++;})(),denied('dispatch_acknowledgement_unknown'));
 await assert.rejects(native.budget.beforeDispatch(reservation),error=>error.code==='aggregate_budget_paused');assert.equal(calls,0);assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
});

test('native completion lost ACK remains held until exact retained settlement reconciliation',async()=>{
 const s=await setup(),native=generalBudget(s),reservation=await native.reserve(s.outputs[0]);await native.budget.beforeDispatch(reservation);
 const rawResponseText=JSON.stringify({usage:usage(),choices:[{message:{content:'synthetic only'}}]});native.evidence.loseNextAppend('completed');
 await assert.rejects(native.budget.settle({reservation,rawResponseText,status:200}));assert.equal((await s.ledger.read()).budget.heldNanoUsd,RESERVE);
 assert.ok((await native.budget.read()).slots[5].settlement);
 await native.budget.settle({reservation,rawResponseText,status:200});assert.equal((await s.ledger.read()).budget.settledNanoUsd,3960000);
 await assert.rejects(native.budget.beforeDispatch(reservation),error=>error.code==='aggregate_budget_paused');
});
