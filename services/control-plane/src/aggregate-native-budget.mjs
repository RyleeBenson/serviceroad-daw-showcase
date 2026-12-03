import {assertAudioPlanSourceUseAdmission} from './source-use-obligations.mjs';
import { randomUUID } from 'node:crypto';
import { sha256Hex, stableJson } from './domain.mjs';
import { budgetPause, configuredAggregateTaskContext, conservativeAggregateCarry } from './aggregate-stage-budget.mjs';
import { nativeAudioUsageConsistent } from './audio-perception-usage.mjs';
const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const integer=value=>Number.isSafeInteger(value)&&value>=0;

/** Native wire bytes and cache identity are unchanged. These checks consume
 * only already-retained parent preparation metadata at the final paid seam. */
export function classifyAggregateNativeIdentity(record,identity,policy) {
  if(!same(record.songId,identity?.songId)||identity.requestHash==null||!identity.analysisContract?.cacheKey)throw budgetPause('native_parent_binding_unavailable','listening');
  const step=record.plan?.steps.find(step=>step.id===record.activeStepId),saved=record.steps?.[record.activeStepId];
  const development=step?.operation?.kind==='source_developed_recording';
  if(!['reinterpret_recording','source_developed_recording'].includes(step?.operation?.kind)||!saved?.music)throw budgetPause('native_stage_not_covered','listening');
  if(development){
    const work=saved.music.sourceDevelopment,obligations=assertAudioPlanSourceUseAdmission({record,step});
    if(policy.schemaVersion!==3||!policy.sourceDevelopment||step.operation.admissionMode!=='private_audition_candidate'
      ||work?.version!=='audio-plan-source-development-v1'||saved.music.sourceDevelopmentSha256!==hash(work)
      ||work.stepSha256!==hash(step)||work.obligationsSha256!==obligations.obligationsSha256
      ||hash(work.sourceIdentities)!==hash(obligations.sources.map(use=>use.sourceIdentity)))throw budgetPause('source_development_stage_not_covered','listening');
  }
  for(const [kind,key]of [['source','sourceListeningGate'],['output','semanticOutputListening']]) {
    if(development&&kind==='output')throw budgetPause('source_development_output_listening_not_admitted','output_listening');
    const gate=saved.music[key];
    if(!gate||saved.music[`${key}Sha256`]!==hash(gate)||gate.bindingSha256!==identity.bindingHash)continue;
    const entry=gate.entries?.find(entry=>same(entry.attemptId,identity.attemptId));
    if(!entry||entry.status!=='dispatch_armed'||entry.prepared?.requestHash!==identity.requestHash||hash(entry.prepared.analysisContract)!==hash(identity.analysisContract))continue;
    const asset=identity.analysisContract.selection?.asset;
    if(kind==='source') {
      const sources=(step.operation.semanticSourceUses??[]).filter(use=>!development||use.role==='semantic_progression'&&use.semanticProgression===true);
      if(!sources.some(use=>same(use.binding?.sourceIdentity?.assetId,asset?.assetId)&&use.binding.sourceIdentity.sha256===identity.originalSha256))throw budgetPause('native_source_identity_not_covered','source_listening');
      const preflight=gate.completeSourcePreflight;
      if(!preflight||preflight.bindingSha256!==hash(preflight.binding)||!integer(preflight.admissionCapacity?.requiredNewRequests)||preflight.admissionCapacity.requiredNewRequests>policy.sourceListener.sourceSlots)throw budgetPause('complete_source_allowance_exceeded','source_listening');
    }else {
      if(!same(saved.output?.assetId,asset?.assetId)||saved.output?.sha256!==identity.originalSha256||saved.output?.sha256!==asset?.sha256)throw budgetPause('native_output_identity_not_covered','output_listening');
      if(!Array.isArray(gate.entries)||gate.entries.length>policy.sourceListener.outputSlots)throw budgetPause('complete_output_allowance_exceeded','output_listening');
    }
    return {kind,stepId:step.id,journalKey:key,bindingSha256:gate.bindingSha256};
  }
  throw budgetPause('native_request_not_retained_by_parent','listening');
}

export async function prepareAggregateNativeListening({policy:nativePolicy,identity,songId,attemptId,requestHash,analysisKey},options={}) {
  const context=await configuredAggregateTaskContext(options);if(!context)return null;
  const {policy,record,ledger}=context;
  if(hash(nativePolicy)!==policy.sourceListener.policySha256||!same(songId,record.songId)||!same(attemptId,identity?.attemptId)||requestHash!==identity?.requestHash||analysisKey!==identity?.analysisContract?.cacheKey)throw budgetPause('native_policy_or_identity_not_covered','listening');
  const classified=classifyAggregateNativeIdentity(record,identity,policy),source=classified.kind==='source';
  const stage=`native_${classified.kind}:${classified.stepId}`,owner=randomUUID();
  const financialIdentity={songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage,attemptId,requestSha256:hash(identity),wireRequestSha256:requestHash};
  const maximumNanoUsd=source?0:policy.sourceListener.reservationNanoUsd;
  const carry=await conservativeAggregateCarry(policy,options);
  const admitted=await ledger.reserve({identity:financialIdentity,owner,maximumNanoUsd,...carry});
  if(!admitted.allowed)throw budgetPause(admitted.budget?.reason??'insufficient_headroom',stage,admitted.budget);
  const receipt={schemaVersion:1,taskId:policy.taskId,policySha256:hash(policy),identity:financialIdentity,nativeIdentitySha256:hash(identity),owner,maximumNanoUsd,kind:classified.kind};receipt.receiptSha256=hash(receipt);
  return {receipt,allowedSlots:source?Array.from({length:policy.sourceListener.sourceSlots},(_,i)=>i):Array.from({length:policy.sourceListener.outputSlots},(_,i)=>i+policy.sourceListener.sourceSlots),
    async beforeDispatch(){
      const current=await configuredAggregateTaskContext(options);
      if(!current||current.record.financialBudget.bindingSha256!==record.financialBudget.bindingSha256||hash(classifyAggregateNativeIdentity(current.record,identity,policy))!==hash(classified))throw budgetPause('native_parent_changed',stage);
      const marked=await ledger.markDispatched({reservation:admitted.reservation,owner,wireRequestSha256:requestHash});
      if(!marked.dispatchAllowed)throw budgetPause(marked.budget?.reason??'native_dispatch_unconfirmed',stage,marked.budget);
    }
  };
}

export async function settleAggregateNativeListening({reservation,settlement,policy:nativePolicy},options={}) {
  const receipt=reservation?.financialReservation;if(!receipt)return null;
  const {receiptSha256,...body}=receipt;
  if(receiptSha256!==hash(body))throw budgetPause('native_financial_receipt_changed','listening');
  const context=await configuredAggregateTaskContext(options,true);
  if(!context||receipt.taskId!==context.policy.taskId||receipt.policySha256!==hash(context.policy)||hash(nativePolicy)!==context.policy.sourceListener.policySha256)throw budgetPause('native_financial_policy_changed','listening');
  const listener=context.policy.sourceListener;
  const source=receipt.kind==='source',output=receipt.kind==='output';
  if(!same(reservation.songId,receipt.identity.songId)||!same(reservation.attemptId,receipt.identity.attemptId)||reservation.requestHash!==receipt.identity.wireRequestSha256
    ||reservation.policyHash!==hash(nativePolicy)||hash(reservation.policy)!==hash(nativePolicy)||!integer(reservation.slot)||!source&&!output
    ||source&&reservation.slot>=listener.sourceSlots||output&&(reservation.slot<listener.sourceSlots||reservation.slot>=listener.sourceSlots+listener.outputSlots)
    ||receipt.maximumNanoUsd!==(source?0:listener.reservationNanoUsd)||reservation.reservationNanoUsd!==listener.reservationNanoUsd)throw budgetPause('native_settlement_binding_changed','listening');
  const retained=await context.ledger.readReservation(receipt.identity);
  if(!retained.reservation)throw budgetPause('native_financial_reservation_missing','listening');
  const {reservationHash,evidenceScope,...stored}=reservation;
  if(reservationHash!==hash(stored)||settlement.reservationHash!==reservationHash||settlement.usageHash!==hash(settlement.usage))throw budgetPause('native_settlement_changed','listening');
  const usage=settlement.usage;
  if(settlement.accounting!=='conservative_usage_including_20_percent_headroom'||!nativeAudioUsageConsistent(usage,nativePolicy))return {held:true,reason:'usage_unconfirmed'};
  const cost=Math.ceil((usage.prompt_tokens*32000+usage.completion_tokens*10000)*1.2);
  if(cost!==settlement.conservativeNanoUsd||cost>nativePolicy.reservationNanoUsd)return {held:true,reason:'usage_unconfirmed'};
  // Source cost remains in the native-carry replacement, never charged twice.
  return context.ledger.settle({reservation:retained.reservation,owner:receipt.owner,settledNanoUsd:receipt.kind==='source'?0:cost,evidenceSha256:hash({settlement,receiptSha256,accounting:'native_source_carry_or_output_conservative_upper'})});
}
