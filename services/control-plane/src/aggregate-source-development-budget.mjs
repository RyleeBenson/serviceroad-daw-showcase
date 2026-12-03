import {requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {aggregateFinancialContext,conservativeAggregateCarry,budgetPause} from './aggregate-stage-budget.mjs';
import {assertSourceUseDispatch} from './source-use-obligations.mjs';
import {assertSourceDevelopmentPricedStep,sourceDevelopmentSourceIdentitiesSha256} from './source-development-budget-policy.mjs';
const hash=value=>sha256Hex(stableJson(value));
const clone=value=>structuredClone(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fail=(reason,stage='source_development',budget=null)=>{throw budgetPause(reason,stage,budget);};
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const clock=options=>Number((options.aggregateBudgetNow??Date.now)());

function retainedNative(record,step,{requestUtf8,attemptId,jobId},policy) {
  assertSourceDevelopmentPricedStep(record,step,policy,fail);
  const saved=record.steps?.[step.id]?.music?.sourceDevelopment;
  if(record.activeStepId!==step.id||record.phase!=='generating_step'||record.error||record.cancelRequested
    ||!saved||saved.version!=='audio-plan-source-development-v1'||saved.stepSha256!==hash(step)
    ||saved.obligationsSha256!==step.operation.sourceUseObligationsSha256
    ||saved.sourceUseDispatchSha256!==hash(saved.sourceUseDispatch)
    ||sourceDevelopmentSourceIdentitiesSha256(saved.sourceIdentities)!==policy.sourceDevelopment.sourceIdentitiesSha256
    ||typeof requestUtf8!=='string'||Buffer.byteLength(requestUtf8)>4*1024*1024
    ||saved.nativeRequestUtf8!==requestUtf8||saved.nativeRequestSha256!==sha256Hex(requestUtf8)
    ||hash(saved.nativeRequest)!==hash(JSON.parse(requestUtf8)))fail('source_development_native_binding_changed',step.id);
  const child=record.steps[step.id].action;
  if(!child||record.steps[step.id].actionSha256!==hash(child)||hash(child.sourceUseDispatch)!==saved.sourceUseDispatchSha256)fail('source_development_child_binding_changed',step.id);
  assertSourceUseDispatch(child);
  const request=saved.nativeRequest,attempt=saved.nativeAttempt;
  const {sourceUseDispatch,...wireBody}=request;
  if(child.input?.type!=='source_development'||hash(child.input.body)!==hash(wireBody))fail('source_development_actual_input_changed',step.id);
  if(request.operation!=='source_developed_recording'||request.qualification!=='experimental_unqualified'
    ||!same(request.jobId,jobId)||!same(attempt?.jobId,jobId)||!same(attempt?.attemptId,attemptId)
    ||!['prepared','dispatch_armed'].includes(attempt.status)
    ||hash(request.sourceUseDispatch)!==saved.sourceUseDispatchSha256
    ||hash(request.runtime)!==hash(policy.sourceDevelopment.runtimeBinding)
    ||request.sourceUseDispatch?.authority?.requestSha256!==record.financialBudget.requestSha256
    ||request.sourceUseDispatch?.planSha256!==record.planSha256
    ||request.sourceUseDispatch?.stepId!==step.id)fail('source_development_native_binding_changed',step.id);
  requireUuid(attemptId,'attemptId');requireUuid(jobId,'jobId');
  return {saved,request,attempt};
}

async function verifyRuntime(route,options) {
  if(typeof options.verifySourceDevelopmentRuntime!=='function')fail('source_development_runtime_unverified');
  const proof=await options.verifySourceDevelopmentRuntime();
  const now=clock(options);
  if(!Number.isSafeInteger(now)||!proof||!Number.isSafeInteger(proof.checkedAt)||proof.checkedAt>now||now-proof.checkedAt>300000
    ||proof.jobResourceId!==route.jobResourceId||hash(proof.runtimeBinding)!==hash(route.runtimeBinding)
    ||proof.baseJobTemplateSha256!==route.baseJobTemplateSha256||proof.sharedJobReadbackSha256!==route.sharedJobReadbackSha256
    ||proof.artifactReviewSha256!==route.artifactReviewSha256||proof.hardJobTimeoutSeconds!==route.hardJobTimeoutSeconds
    ||proof.replicaRetryLimit!==0||proof.parallelism!==1||proof.replicaCompletionCount!==1)fail('source_development_runtime_changed');
  return proof;
}

/** The preparation receipt is not a launch token. Only this closure owns the
 * ledger's unexportable one-use dispatch capability, consumed before Start. */
export async function prepareAggregateSourceDevelopment({record,step,requestUtf8,attemptId,jobId,owner},options={}) {
  const context=await aggregateFinancialContext(record,options);
  if(!context||context.policy.schemaVersion!==3)fail('source_development_route_unpriced',step.id);
  const {policy,ledger}=context,route=policy.sourceDevelopment;
  const bound=retainedNative(record,step,{requestUtf8,attemptId,jobId},policy);
  const runtimeProof=await verifyRuntime(route,options);
  const stage=`source_development:${step.id}`;
  const identity={songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage,attemptId,
    requestSha256:hash({stepSha256:hash(step),jobId,sourceUseDispatchSha256:bound.saved.sourceUseDispatchSha256,runtimeBinding:route.runtimeBinding}),
    wireRequestSha256:sha256Hex(requestUtf8)};
  const carry=await conservativeAggregateCarry(policy,options),before=await ledger.read();
  // Preserve complete-output listening capacity rather than spending its still
  // unused earmarks on the GPU. Existing output reservations remain in ledger.
  const protectedOutput=BigInt(policy.sourceListener.outputSlots)*BigInt(policy.sourceListener.reservationNanoUsd);
  const available=BigInt(policy.ceilingNanoUsd)-BigInt(carry.externalCarryNanoUsd)-BigInt(before.budget.settledNanoUsd)-BigInt(before.budget.heldNanoUsd);
  if(before.budget.reason==='safety_fuse_open'||available<BigInt(route.reservationNanoUsd)+protectedOutput)fail('source_development_complete_output_allowance_unavailable',stage,before.budget);
  // Hold future listening together with this GPU attempt in the same CAS.
  // A check-then-reserve alone would let another worker consume that earmark.
  // Exact terminal GPU proof settles only its full reviewed GPU maximum and
  // releases the demonstrably unused listening earmark for the listener's own
  // later reservation. Unknown GPU outcomes retain the entire combined hold.
  const ledgerMaximumNanoUsd=Number(BigInt(route.reservationNanoUsd)+protectedOutput);
  const admitted=await ledger.reserve({identity,owner,maximumNanoUsd:ledgerMaximumNanoUsd,...carry});
  if(!admitted.allowed)fail(admitted.budget?.reason??'source_development_reservation_unconfirmed',stage,admitted.budget);
  const receipt={schemaVersion:'serviceroad.source-developed.financial-reservation.v1',taskId:policy.taskId,policySha256:hash(policy),identity,owner,
    jobId,maximumNanoUsd:route.reservationNanoUsd,ledgerMaximumNanoUsd,protectedOutputNanoUsd:Number(protectedOutput),reservationId:admitted.reservation.reservationId,reservationFingerprint:admitted.reservation.reservationFingerprint,
    sourceUseDispatchSha256:bound.saved.sourceUseDispatchSha256,runtimeProofSha256:hash(runtimeProof)};
  receipt.receiptSha256=hash(receipt);
  let used=false;
  const readParent=options.aggregateReadParent??(async binding=>(await import('./audio-plan-store.mjs')).configuredAudioPlanStore().find(binding.songId,binding.actionId));
  return {receipt,
    async beforeDispatch() {
      if(used)fail('source_development_dispatch_capability_consumed',stage);
      used=true;
      const current=await readParent(identity);
      if(!current||!same(current.id,record.id)||current.immutableSha256!==record.immutableSha256||current.financialBudget?.policySha256!==hash(policy))fail('source_development_parent_changed',stage);
      const currentStep=current.plan?.steps.find(value=>value.id===step.id);
      if(!currentStep||hash(currentStep)!==hash(step))fail('source_development_step_changed',stage);
      retainedNative(current,currentStep,{requestUtf8,attemptId,jobId},policy);
      await verifyRuntime(route,options);
      const marked=await ledger.markDispatched({reservation:admitted.reservation,owner,wireRequestSha256:identity.wireRequestSha256});
      if(!marked.dispatchAllowed)fail(marked.budget?.reason??'source_development_dispatch_unconfirmed',stage,marked.budget);
      const issuedAt=new Date(clock(options)).toISOString();
      return {schemaVersion:'serviceroad.source-developed.admission.v1',status:'dispatched',operation:'source_developed_recording',taskId:policy.taskId,
        policySha256:hash(policy),parentImmutableSha256:record.immutableSha256,parentRequestSha256:record.financialBudget.requestSha256,
        actionId:requireUuid(record.id,'actionId'),attemptId:requireUuid(attemptId,'attemptId'),jobId:requireUuid(jobId,'jobId'),nativeWireSha256:identity.wireRequestSha256,
        sourceUseDispatchSha256:bound.saved.sourceUseDispatchSha256,maximumNanoUsd:route.reservationNanoUsd,reservationId:admitted.reservation.reservationId,
        reservationFingerprint:admitted.reservation.reservationFingerprint,ledgerScopeId:stableUuid(`aggregate-stage-budget-scope:${policy.taskId}`),dispatchEvidenceSha256:hash(marked),
        issuedAt,notAfter:new Date(Date.parse(issuedAt)+(route.hardJobTimeoutSeconds+600)*1000).toISOString(),runtimeBinding:clone(route.runtimeBinding),
        hardJobTimeoutSeconds:route.hardJobTimeoutSeconds,allocationTailAllowanceSeconds:route.allocationTailAllowanceSeconds};
    },
    async settleConfirmedTerminal(evidence) {
      return settleSourceDevelopmentFinancial({policy,ledger,receipt,reservation:admitted.reservation,evidence});

    }
  };
}


async function settleSourceDevelopmentFinancial({policy,ledger,receipt,reservation,evidence}) {
  const route=policy.sourceDevelopment,identity=receipt.identity;
  if(!evidence||evidence.jobResourceId!==route.jobResourceId||!['Succeeded','Failed','Stopped'].includes(evidence.status)
    ||typeof evidence.executionName!=='string'||!/^[A-Za-z0-9_.()-]+$/.test(evidence.executionName)
    ||evidence.executionId!==`${route.jobResourceId}/executions/${evidence.executionName}`||evidence.nativeWireSha256!==identity.wireRequestSha256
    ||evidence.runtimeTemplateSha256!==route.runtimeBinding.templateSha256||!digest(evidence.armReadbackSha256)
    ||!Number.isFinite(Date.parse(evidence.startTime))||!Number.isFinite(Date.parse(evidence.endTime))||Date.parse(evidence.endTime)<Date.parse(evidence.startTime))return {held:true,reason:'native_execution_terminal_unconfirmed'};
  const seconds=Math.ceil((Date.parse(evidence.endTime)-Date.parse(evidence.startTime))/1000);
  const observedUpper=((BigInt(seconds)+BigInt(route.allocationTailAllowanceSeconds))*BigInt(route.rawNanoUsdPerReplicaSecond)*(10000n+BigInt(route.headroomBasisPoints))+9999n)/10000n;
  const overrun=observedUpper>BigInt(route.reservationNanoUsd);
  const charge=overrun?receipt.ledgerMaximumNanoUsd+1:route.reservationNanoUsd;
  return ledger.settle({reservation,owner:receipt.owner,settledNanoUsd:charge,
    evidenceSha256:hash({evidence,receiptSha256:receipt.receiptSha256,accounting:'full_reviewed_gpu_maximum_and_unused_listening_earmark_not_invoice',protectedOutputNanoUsd:receipt.protectedOutputNanoUsd,observedUpperNanoUsd:observedUpper.toString(),overrun,allocationTailAccepted:route.allocationTailAccepted})});
}

/** Read-only recovery of financial identity, never of a dispatch capability.
 * This works after restart and terminal parent states; it cannot reserve, mark,
 * upload, launch, or resurrect a historical provider request. */
async function retainedSourceDevelopmentFinancial({record,step,financialReceipt,admission},options={}) {
  const context=await aggregateFinancialContext(record,options,true);
  if(!context||context.policy.schemaVersion!==3)fail('source_development_route_unpriced',step.id);
  const {policy,ledger}=context,route=policy.sourceDevelopment,receipt=financialReceipt;
  const {receiptSha256,...body}=receipt??{};
  const protectedOutputNanoUsd=policy.sourceListener.outputSlots*policy.sourceListener.reservationNanoUsd;
  if(!receipt||receiptSha256!==hash(body)||receipt.schemaVersion!=='serviceroad.source-developed.financial-reservation.v1'
    ||receipt.taskId!==policy.taskId||receipt.policySha256!==hash(policy)||receipt.maximumNanoUsd!==route.reservationNanoUsd
    ||receipt.protectedOutputNanoUsd!==protectedOutputNanoUsd||receipt.ledgerMaximumNanoUsd!==route.reservationNanoUsd+protectedOutputNanoUsd
    ||!same(receipt.identity?.songId,record.songId)||!same(receipt.identity?.actionId,record.id)||receipt.identity?.immutableSha256!==record.immutableSha256
    ||receipt.identity.stage!==`source_development:${step.id}`||!record.plan?.steps.find(value=>value.id===step.id)||hash(record.plan.steps.find(value=>value.id===step.id))!==hash(step))fail('source_development_financial_receipt_changed',step.id);
  const saved=record.steps?.[step.id]?.music?.sourceDevelopment;
  if(!saved||saved.nativeRequestSha256!==receipt.identity.wireRequestSha256||sha256Hex(saved.nativeRequestUtf8)!==receipt.identity.wireRequestSha256
    ||saved.sourceUseDispatchSha256!==receipt.sourceUseDispatchSha256||!same(saved.nativeAttempt?.jobId,receipt.jobId)
    ||!same(saved.nativeAttempt?.attemptId,receipt.identity.attemptId))fail('source_development_terminal_binding_changed',step.id);
  if(!admission||admission.schemaVersion!=='serviceroad.source-developed.admission.v1'||admission.status!=='dispatched'
    ||admission.taskId!==policy.taskId||admission.policySha256!==hash(policy)||admission.parentImmutableSha256!==record.immutableSha256
    ||admission.parentRequestSha256!==record.financialBudget.requestSha256||!same(admission.actionId,record.id)||!same(admission.jobId,receipt.jobId)
    ||!same(admission.attemptId,receipt.identity.attemptId)||admission.nativeWireSha256!==receipt.identity.wireRequestSha256
    ||admission.sourceUseDispatchSha256!==receipt.sourceUseDispatchSha256||admission.reservationId!==receipt.reservationId
    ||admission.reservationFingerprint!==receipt.reservationFingerprint||admission.maximumNanoUsd!==route.reservationNanoUsd
    ||hash(admission.runtimeBinding)!==hash(route.runtimeBinding))fail('source_development_terminal_admission_changed',step.id);
  const retained=await ledger.readReservation(receipt.identity),reservation=retained.reservation;
  if(!reservation||reservation.owner!==receipt.owner||reservation.maximumNanoUsd!==receipt.ledgerMaximumNanoUsd
    ||reservation.reservationId!==receipt.reservationId||reservation.reservationFingerprint!==receipt.reservationFingerprint
    ||!['dispatched','settled','unsafe'].includes(reservation.state))fail('source_development_financial_reservation_missing',step.id);
  return {policy,ledger,receipt,reservation};
}

export async function settleAggregateSourceDevelopmentTerminal(input,options={}) {
  return settleSourceDevelopmentFinancial({...await retainedSourceDevelopmentFinancial(input,options),evidence:input.evidence});
}

/** Verify the original settled reservation only. This path cannot reserve,
 * mark, settle, change a hold or open a new task/policy. */
export async function observeSourceDevelopmentSettledReservation(input,options={}) {
  const {ledger,reservation}=await retainedSourceDevelopmentFinancial(input,options);
  const state=await ledger.read(),expected=input.accounting?.settlement;
  if(state.budget?.reason==='safety_fuse_open'||reservation.state!=='settled'
    ||expected?.state!=='settled'||reservation.reservationId!==expected.reservationId
    ||reservation.settledNanoUsd!==expected.settledNanoUsd
    ||reservation.settlementEvidenceSha256!==expected.settlementEvidenceSha256
    ||!Number.isSafeInteger(expected.settledNanoUsd)||expected.settledNanoUsd<0
    ||!digest(expected.settlementEvidenceSha256))fail('source_development_settled_result_changed',input.step.id);
  return {reservationId:reservation.reservationId,state:'settled',settledNanoUsd:reservation.settledNanoUsd,
    settlementEvidenceSha256:reservation.settlementEvidenceSha256};
}

