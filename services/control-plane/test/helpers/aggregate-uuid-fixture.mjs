import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
export const api = await import('../../src/aggregate-stage-budget.mjs');
export const native = await import('../../src/aggregate-native-budget.mjs');
export const general = await import('../../src/audio-perception-general-policy.mjs');
export const stable = value => Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}` : JSON.stringify(value);
export const hash = value => createHash('sha256').update(stable(value)).digest('hex');
export const rawHash = value => createHash('sha256').update(value).digest('hex');
export const clone = value => structuredClone(value);
export const SONG = '8cabc123-45de-4fab-8cde-123456789abc';
export const ACTION = 'ab12cd34-56ef-4abc-8def-123456789abc';
export const TASK = 'de12ab34-56cd-4ef0-9abc-123456789abc';
export const ASSET = 'fa12bc34-56de-4fab-8cde-123456789abc';
export const OUTPUT = 'ba12bc34-56de-4fab-8cde-123456789abc';
export const H = 'a'.repeat(64), H2 = 'b'.repeat(64), H3 = 'c'.repeat(64);
const NOW = Date.parse('2026-10-21T20:00:00.000Z'), EXPIRY = '2099-12-01T00:00:00.000Z';
const RESERVE = 4939200000, PRIOR = 505951200, FIXED = 18000000000;
export const NATIVE = {schemaVersion:1,id:'synthetic-native-case-test',authorizationId:'synthetic-case-test-eight-slots',authorizationEvidenceSha256:H,expiresAt:EXPIRY,maxWindowSeconds:120,maxWindowsPerAttempt:1,maximumRequests:8,ceilingNanoUsd:PRIOR+8*RESERVE,priorSettledNanoUsd:PRIOR,reservationNanoUsd:RESERVE,contextTokens:128000,maximumOutputTokens:2000};
const immutable = {request:{message:'Synthetic local UUID binding regression only.'},executionIdentity:{subject:'synthetic-case-sensitive-owner'}};
const sourceIdentity = {assetId:ASSET,sha256:H2,startSample:0,endSample:48000,sampleRateHz:48000};
export const POLICY = {schemaVersion:1,taskId:TASK,authorizationEvidenceSha256:H,ceilingNanoUsd:60000000000,expiresAt:EXPIRY,requestBinding:{songId:SONG,requestSha256:hash(immutable.request),ownerSubjectSha256:rawHash(immutable.executionIdentity.subject)},fixedCarry:{nanoUsd:FIXED,evidenceSha256:H,coveredThrough:EXPIRY},sourceListener:{policySha256:hash(NATIVE),ceilingNanoUsd:NATIVE.ceilingNanoUsd,sourceSlots:5,outputSlots:3,reservationNanoUsd:RESERVE,priorSettledNanoUsd:PRIOR},primaryTranscription:{sourceIdentitySha256:hash(sourceIdentity),evidenceSha256:H,includedInFixedCarry:true},composerRateCard:null,renderer:null};
export const env = policy => ({CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true',CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)});
export const reason = error => error?.details?.aggregateBudget?.reason;
export const denied = expected => error => error?.code === 'aggregate_budget_paused' && reason(error) === expected;

function storage() {
  let row = null, version = 0;
  return {
    async readVersioned() { return row ? {etag:String(version),value:clone(row)} : null; },
    async compareAndSwap(_scope,_task,etag,value) { if (etag !== (row ? String(version) : null)) return false; row=clone(value); version++; return true; },
    snapshot() { return clone(row); },
    mutate(change) { change(row); },
  };
}
export function identity(kind = 'source', index = 0) {
  const asset = {assetId:kind === 'source' ? ASSET : OUTPUT,sha256:kind === 'source' ? H2 : H3};
  return {songId:SONG,attemptId:`ca12bc34-56de-4fab-8cde-${String(index+1).padStart(12,'0')}`,originalSha256:asset.sha256,requestHash:hash({kind,index,wire:'synthetic'}),bindingHash:hash({kind,stepId:'step-1'}),analysisContract:{schemaVersion:1,cacheKey:hash({kind,index,cache:'synthetic'}),selection:{asset,range:{startFrame:index*48000,endFrame:(index+1)*48000}},promptContractSha256:H,runtimeSha256:H2},preparationHash:hash({kind,index,preparation:'synthetic'}),providerIdentityHash:H,baseRevisionId:'ca12bc34-56de-4fab-8cde-123456789abc'};
}
function gate(kind,ids) {
  const binding={kind,stepId:'step-1'},prepared=ids.map(value=>({preparationHash:value.preparationHash,requestHash:value.requestHash,analysisContract:clone(value.analysisContract)}));
  const value={binding,bindingSha256:hash(binding),entries:ids.map((value,index)=>({attemptId:value.attemptId,status:'dispatch_armed',prepared:prepared[index]}))};
  if (kind==='source') { const binding={prepared}; value.completeSourcePreflight={binding,bindingSha256:hash(binding),admissionCapacity:{requiredNewRequests:ids.length}}; }
  return value;
}
export async function setup({songId=SONG,actionId=ACTION}={}) {
  const store=storage(),sources=[identity()],outputs=[identity('output',1)],policy=clone(POLICY);
  const record={id:actionId,songId,immutable:clone(immutable),immutableSha256:hash(immutable),activeStepId:'step-1',plan:{steps:[{id:'step-1',operation:{kind:'reinterpret_recording',semanticSourceUses:[{transcription:'required',binding:{sourceIdentity:clone(sourceIdentity)}}]}}]},steps:{'step-1':{output:{assetId:OUTPUT,sha256:H3},music:{sourceListeningGate:gate('source',sources),semanticOutputListening:gate('output',outputs)}}}};
  record.financialBudget=api.aggregateBudgetBinding({id:record.id,songId:record.songId},record.immutable,env(policy));
  for(const key of ['sourceListeningGate','semanticOutputListening']) record.steps['step-1'].music[`${key}Sha256`]=hash(record.steps['step-1'].music[key]);
  const slots=Array.from({length:8},()=>({reservation:null,settlement:null})),parentReads=[];
  const options={aggregateBudgetEnv:env(policy),aggregateBudgetNow:()=>NOW,aggregateBudgetStorage:store,aggregateListenerLedger:{policy:NATIVE,read:async()=>({slots:clone(slots)})},aggregateReadParent:async binding=>{
    parentReads.push(clone(binding));
    // Injected I/O boundary mirrors createAudioPlanStore.find: UUID lookup is
    // case-insensitive and returns the original stored spelling unchanged.
    assert.equal(binding.songId,SONG); assert.equal(binding.actionId,ACTION);
    return clone(record);
  }};
  const {ledger}=await api.aggregateFinancialContext(record,options),carry=await api.conservativeAggregateCarry(policy,options);
  const admitted=await ledger.reserve({identity:{songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage:'parent_admission',attemptId:'parent_admission',requestSha256:H,wireRequestSha256:H},owner:'synthetic-case-test-owner',maximumNanoUsd:0,...carry});
  assert.equal(admitted.allowed,true);
  return {record,store,slots,options,ledger,policy,sources,outputs,parentReads};
}
export const prepare = (s,value=s.sources[0]) => native.prepareAggregateNativeListening({policy:NATIVE,identity:value,songId:value.songId,attemptId:value.attemptId,requestHash:value.requestHash,analysisKey:value.analysisContract.cacheKey},s.options);
