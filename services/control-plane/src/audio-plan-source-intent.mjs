import {randomUUID} from 'node:crypto';
import {HttpError,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {sourceIntentRequest,compileSourceIntentResolution,SOURCE_INTENT_LEGACY_OUTPUT_PROFILE,SOURCE_INTENT_INPUT_VERSION} from './source-intent-contract.mjs';
import {prepareAggregateComposerStage,settleAggregateComposerCompletion} from './aggregate-stage-budget.mjs';
import {invokePhaseALuna} from './phase-a-provider.mjs';
import {assertComposerDispatchEnabled} from './provider-dispatch.mjs';
import {phaseAAudioPlanRequestBudget} from './phase-a-request-budget.mjs';
import {musicalAttemptFailureStatus} from './phase-a-terminal-outcome.mjs';
const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const fail=(code,message)=>{throw new HttpError(409,code,message,{notAdmitted:true});};
const stage='source_intent';

/** One small route-neutral interpretation precedes the route planner. It is
 * part of the SAME durable parent/financial ledger, not a second provider path.
 * Completion is journaled before validation; unknown/terminal calls never replay.
 */
export async function ensureAudioPlanSourceIntent(args,options={}){
  const fence={expected:hash(args.record.attempts?.[stage]??null)};
  try{return await ensureSourceIntentWithFence(args,options,fence);}
  catch(error){
    if(fence.expected!==null){
      const current=(await args.store.read(args.action)).value;
      if(hash(current.attempts?.[stage]??null)!==fence.expected)
        fail('audio_plan_in_progress','Another worker advanced source intent; its active request is not an unknown failure.');
      error.sourceIntentAttemptSha256=fence.expected;
    }
    throw error;
  }
}
async function ensureSourceIntentWithFence({action,record,store,verifyCurrent},options,fence){
  const base=record.immutable?.admission?.sourceSelection?.sourceUseObligations;
  if(!base?.sources.length||base.intentBasis==='owner_selected_notation')return record;
  if(record.attempts?.planning&&!record.attempts?.[stage])return record; // historical immutable wire
  const request=sourceIntentRequest(record),requestSha256=hash(request);
  if(phaseAAudioPlanRequestBudget(request).requestEnvelopeBytes>65536)
    fail('source_use_intent_request_budget_exceeded','The complete source-intent request exceeds its bounded envelope. No owner text, source or scope was truncated and nothing was sent.');
  let prior=record.attempts?.[stage];
  if(prior){
    if(prior.requestSha256!==requestSha256||hash(prior.request)!==requestSha256)
      fail('source_use_intent_binding_changed','The retained source-intent request changed; its original attempt remains untouched.');
    if(prior.status==='completed'){
      await settleAggregateComposerCompletion({record,receipt:prior.financialReservation,completion:prior.completion},options);
      const resolution=compileSourceIntentResolution({base,attempt:prior,ownerText:record.immutable.request.message});
      if(record.sourceUseResolution){if(hash(record.sourceUseResolution)!==hash(resolution))fail('source_use_intent_binding_changed','The saved source-use resolution changed.');return record;}
      return store.update(action,value=>{if(hash(value.attempts?.[stage])!==hash(prior)||value.attempts?.planning)fail('audio_plan_in_progress','The source-intent checkpoint advanced concurrently.');value.sourceUseResolution=resolution;});
    }
    if(['armed','dispatched'].includes(prior.status)&&Date.now()<Date.parse(prior.startedAt)+21*60*1000)
      fail('audio_plan_in_progress','The exact source-intent request is still running; no second request was started.');
    if(prior.status!=='not_dispatched'||options.explicitContinue!==true)
      fail(['armed','dispatched','outcome_unknown'].includes(prior.status)?'source_use_intent_outcome_unknown':'source_use_intent_terminal',
        'The earlier source-intent attempt has no reusable completion. Its exact response or uncertain outcome is retained; it has not been repeated.');
    if(prior.request.outputBudgetProfile===SOURCE_INTENT_LEGACY_OUTPUT_PROFILE)
      fail('source_use_intent_output_profile_retired','The earlier unsent source-intent request retains its original output allowance. Start a separate fresh request to use the corrected profile; this saved attempt was not changed or sent.');
    if(prior.request.input.version!==SOURCE_INTENT_INPUT_VERSION)
      fail('source_use_intent_input_contract_retired','The earlier unsent source-intent request retains its original interpretation contract. Start a separate fresh request to use exact quote-bound evidence; this saved attempt was not changed or sent.');
  }
  await verifyCurrent(record);assertComposerDispatchEnabled();
  const owner=randomUUID(),attemptId=stableUuid(`audio-plan-source-intent:v1:${action.id}:${requestSha256}:${(record.attemptHistory??[]).length+(prior?1:0)}`);
  const financial=await prepareAggregateComposerStage({record,stage,request,attemptId,owner},options),expected=hash(record);
  record=await store.update(action,value=>{
    if(hash(value)!==expected||value.attempts?.planning)fail('audio_plan_in_progress','Another worker owns this source-intent admission.');
    if(prior){value.attemptHistory.push(clone(prior));value.error=null;}
    value.phase='planning'; // source_intent is a durable substage of active planning, including task-bound finance.
    value.attempts[stage]={stage,attemptId,owner,status:'armed',request:clone(request),requestSha256,
      startedAt:new Date().toISOString(),...(financial?{financialReservation:clone(financial.receipt)}:{})};
  });
  fence.expected=null;
  let completion;
  try{
    completion=await (options.invokeSourceIntent??options.invoke??invokePhaseALuna)({...request,signal:options.signal,beforeDispatch:async observed=>{
      const current=(await store.read(action)).value;await verifyCurrent(current);
      if(current.attempts?.[stage]?.owner!==owner||current.attempts[stage].status!=='armed'||current.attempts.planning)
        fail('audio_plan_fence_lost','The source-intent stage no longer owns dispatch.');
      if(financial)await financial.beforeDispatch(observed);
      await store.update(action,value=>{const attempt=value.attempts[stage];if(attempt.owner!==owner||attempt.status!=='armed'||value.attempts.planning)fail('audio_plan_fence_lost','Source intent cannot dispatch after its ownership changed.');attempt.status='dispatched';attempt.dispatchedAt=new Date().toISOString();});
    }});
  }catch(error){
    await store.update(action,value=>{const attempt=value.attempts?.[stage];if(attempt?.owner!==owner||attempt.status==='completed')return false;
      attempt.status=musicalAttemptFailureStatus(error);attempt.failure={code:error.code??'source_use_intent_failed',message:String(error.message).slice(0,1200),evidence:error.details?.evidence??null};attempt.failureSha256=hash(attempt.failure);});
    throw error;
  }
  record=await store.update(action,value=>{const attempt=value.attempts?.[stage];if(attempt?.owner!==owner||!['armed','dispatched'].includes(attempt.status))fail('audio_plan_fence_lost','The source-intent completion belongs to another attempt.');attempt.completion=clone(completion);attempt.completionSha256=hash(completion);attempt.status='completed';attempt.completedAt=new Date().toISOString();});
  if(financial)await financial.settle(completion);
  const completed=record.attempts[stage],resolution=compileSourceIntentResolution({base,attempt:completed,ownerText:record.immutable.request.message});
  return store.update(action,value=>{if(hash(value.attempts?.[stage])!==hash(completed)||value.attempts.planning)fail('audio_plan_in_progress','Another worker advanced source-intent resolution.');value.sourceUseResolution=resolution;});
}
