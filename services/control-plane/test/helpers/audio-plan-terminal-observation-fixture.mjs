import { sha256Hex, stableJson, stableUuid } from '../../src/domain.mjs';
import { buildPhaseARequest, phaseAAudioPlanRequestBudget } from '../../src/phase-a-request-budget.mjs';
const hash = value => sha256Hex(stableJson(value));
export const ids = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555'];
export const start='2026-10-24T21:51:09.006Z', complete='2026-10-24T21:57:14.951Z';
export function fixture() {
  const step={id:'death_metal_alternative',operation:{kind:'reinterpret_recording'}};
  const action={id:ids[0],songId:ids[1],requestMessageId:ids[2],kind:'audio_plan',input:{type:'audio_plan'}};
  const request={instructions:'Write the exact retained musical unit.',input:{currentStep:step,occurrenceId:'lurch_riff'},schema:{type:'object'},outputBudgetProfile:'audio-plan-authoring-v2'};
  const wire=phaseAAudioPlanRequestBudget(request), provider=buildPhaseARequest({...request,stream:true,maxOutputTokens:wire.maxOutputTokens},'serviceroad-coproducer-luna');
  const evidence={httpStatus:200,responseStream:true,startedAt:'2026-10-24T21:51:16.217Z',dispatchedAt:'2026-10-24T21:51:27.221Z',completedAt:complete,
    responseId:'resp_exact',status:'incomplete',outcome:'incomplete',incompleteDetails:{reason:'max_output_tokens'},providerError:null,
    correlationId:ids[3],providerRequestId:ids[4],deployment:'serviceroad-coproducer-luna',requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',model:'serviceroad-coproducer-luna',reasoningEffort:'max',
    instructions:request.instructions,input:structuredClone(request.input),outputBudgetProfile:request.outputBudgetProfile,maxOutputTokens:wire.maxOutputTokens,
    responseFormat:provider.text.format,requestSha256:wire.requestSha256,requestBudget:wire,requestCapacity:{requestSha256:wire.requestSha256},
    stream:{terminalEventType:'response.incomplete',responseId:'resp_exact',eventCount:251,byteCount:1243748,sha256:'a'.repeat(64)},streamEventCount:251,terminalSequenceNumber:250,
    output:[{content:[{type:'output_text',text:'partial and unusable score'}]}],usage:{input_tokens:217640,output_tokens:64000,total_tokens:281640}};
  const stage=`reinterpret:${step.id}:4715bea2633d6ecc:unit:lurch_riff`, failure={code:'composer_incomplete',message:'The composer did not finish this unit.',evidence};
  const attempt={stage,status:'outcome_unknown',request,requestSha256:hash(request),attemptId:stableUuid(`audio-plan-musical-stage:v1:${action.id}:${step.id}:${stage}:${hash(request)}`),failure,failureSha256:hash(failure),startedAt:start,dispatchedAt:'2026-10-24T21:51:25.781Z',observationDeadline:'2026-10-24T22:12:09.006Z'};
  const priorRequest={instructions:'earlier planning',input:{}};
  const priorCompletion={value:{plan:'saved'},evidence:{status:'completed',outcome:'completed',dispatchedAt:'2026-10-24T21:38:25.363Z',completedAt:'2026-10-24T21:42:23.197Z'}};
  const prior={status:'completed',request:priorRequest,requestSha256:hash(priorRequest),completion:priorCompletion,completionSha256:hash(priorCompletion),completedAt:'2026-10-24T21:42:23.197Z'};
  const music={version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,stage:'writing_reinterpretation',stageSha256:hash('writing_reinterpretation'),sourceContext:{transcription:{id:'saved'}},sourcePreparation:{status:'ready'},sourceListeningGate:{status:'ready',entries:[{status:'ready'}]},sourceListening:{receiptSha256:'c'.repeat(64)},attempts:{earlier:prior,[stage]:attempt}};
  for(const key of ['sourceContext','sourcePreparation','sourceListeningGate','sourceListening'])music[`${key}Sha256`]=hash(music[key]);
  const record={version:1,kind:'audio_plan',id:action.id,songId:action.songId,action,actionSha256:hash(action),immutable:{executionIdentity:{subject:'owner'}},plan:{steps:[step]},phase:'generating_step',activeStepId:step.id,error:{status:'outcome_unknown',canContinue:false,code:'composer_incomplete'},steps:{[step.id]:{status:'planned',music}},attempts:{planning:structuredClone(prior)},attemptHistory:[],financialBudget:{unchanged:true},financialReservations:{unknownHoldNanoUsd:'334200000'}};
  delete record.attempts.planning.completedAt;
  record.immutableSha256=hash(record.immutable);record.planSha256=hash(record.plan);
  const state={status:'outcome_unknown',canContinue:false,error:{code:'composer_incomplete'},activeStepId:step.id};
  const original={id:ids[3],threadId:ids[4],role:'assistant',kind:'notice',createdAt:'2026-10-24T21:32:52.568Z',context:{requestMessageId:action.requestMessageId,audioAction:action}};
  const outcome={id:stableUuid('outcome'),threadId:original.threadId,role:'assistant',kind:'notice',createdAt:'2026-10-24T21:57:18.407Z',context:{requestMessageId:action.requestMessageId,conversationAudioOutcome:{actionId:action.id,status:'outcome_unknown',outcomeEpoch:original.id,canContinue:false,error:{code:'composer_incomplete'},output:null}}};
  return {action,record,state,ownerSubject:'owner',records:[original,outcome],continuation:null,locallyActive:false,attempt,evidence,music,stage};
}
