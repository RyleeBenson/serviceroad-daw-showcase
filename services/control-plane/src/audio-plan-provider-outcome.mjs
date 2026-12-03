import { publicLunaRequestCapacity } from './model-request-budget.mjs';
import { sha256Hex, stableJson } from './domain.mjs';
import { audioPlanPlanningInputMatches } from './audio-plan-planning-input.mjs';
import { correctedAudioPlanPlanningContract } from './audio-plan-contract.mjs';
import { phaseAAudioPlanRequestBudget, inspectAudioPlanRequestBudgetRecovery } from './phase-a-provider.mjs';
import { retainedPhaseARateLimitFailure } from './phase-a-response-stream.mjs';

const hash = value => sha256Hex(stableJson(value));
const bounded = (value, limit = 160) => typeof value === 'string' ? value.slice(0, limit) : null;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

// A returned failure is distinct from a transport loss. Historical attempt
// status alone is not proof: retain and inspect its exact provider evidence.
export function audioPlanProviderOutcome(attempt) {
  if (!attempt) return 'not_started';
  if (attempt.status === 'completed') return 'completed';
  const evidence = attempt.failure?.evidence;
  if (timestamp(evidence?.completedAt) && timestamp(evidence?.dispatchedAt) && retainedPhaseARateLimitFailure(evidence)) return 'rejected';
  if (evidence?.outcome === 'unknown') return 'outcome_unknown';
  if (evidence?.outcome === 'not_dispatched' || evidence?.status === 'not_dispatched') return 'not_dispatched';
  if (timestamp(evidence?.completedAt) && timestamp(evidence?.dispatchedAt)) {
    if (attempt.failure?.code === 'composer_provider_rejected' && Number.isInteger(evidence.httpStatus)
        && evidence.httpStatus >= 400 && evidence.httpStatus <= 599) return 'rejected';
    if (attempt.failure?.code === 'composer_incomplete' && ['incomplete', 'failed', 'cancelled'].includes(evidence.status)) return 'incomplete';
    if (attempt.failure?.code === 'composer_invalid_json' && evidence.status === 'completed') return 'response_retained';
  }
  return ['armed', 'dispatched'].includes(attempt.status) ? attempt.status : 'outcome_unknown';
}

// Only an exact, known schema rejection may use the corrected wire schema.
// No unknown outcome, changed owner input or successful response is retried.
export function audioPlanSchemaRecovery(record, request) {
  const attempt = record.attempts?.planning, evidence = attempt?.failure?.evidence;
  if (record.phase !== 'planning' || record.plan !== null || record.planSha256 !== null
      || record.checkpoint !== null || record.activeStepId !== null || record.pendingPublication || record.pendingKeep
      || Object.keys(record.steps ?? {}).length || (record.publications ?? []).length
      || Object.keys(record.attempts ?? {}).length !== 1 || !record.error
      || record.error.code !== 'composer_provider_rejected' || audioPlanProviderOutcome(attempt) !== 'rejected'
      || evidence.httpStatus !== 400 || evidence.providerError?.code !== 'invalid_json_schema'
      || evidence.providerError?.param !== 'text.format.schema'
      || !bounded(evidence.correlationId) || !bounded(evidence.providerRequestId)
      || evidence.responseFormat?.type !== 'json_schema' || evidence.responseFormat?.strict !== true
      || !evidence.responseFormat?.schema || !attempt.request?.schema || !request.schema
      || attempt.requestSha256 !== hash(attempt.request)
      || hash(evidence.responseFormat.schema) !== hash(attempt.request.schema)
      || !evidence.input || hash(evidence.input) !== hash(attempt.request.input)
      || evidence.instructions !== attempt.request.instructions
      || !audioPlanPlanningInputMatches(record, attempt.request.input)
      || attempt.request.instructions !== request.instructions
      || hash(attempt.request.schema) === hash(request.schema)) return null;
  return { kind: 'corrected_rejected_schema', priorAttemptId: attempt.attemptId,
    priorAttemptSha256: hash(attempt), priorRequestSha256: attempt.requestSha256,
    priorSchemaSha256: hash(attempt.request.schema), correctedSchemaSha256: hash(request.schema) };
}

export function audioPlanPlanningDiagnostics(record, recoveryAvailable = false) {
  const attempt = record.attempts?.planning;
  if (!attempt) return null;
  const evidence = attempt.completion?.evidence ?? attempt.failure?.evidence ?? {};
  const error = evidence.providerError;
  return { attemptId: bounded(attempt.attemptId), status: audioPlanProviderOutcome(attempt),
    startedAt: timestamp(attempt.startedAt), dispatchedAt: timestamp(evidence.dispatchedAt) ?? timestamp(attempt.dispatchedAt),
    completedAt: timestamp(evidence.completedAt), httpStatus: Number.isInteger(evidence.httpStatus) ? evidence.httpStatus : null,
    correlationId: bounded(evidence.correlationId), providerRequestId: bounded(evidence.providerRequestId), responseId: bounded(evidence.responseId),
    failureCode: bounded(attempt.failure?.code), requestSha256: bounded(attempt.requestSha256),
    requestSchemaSha256: attempt.request?.schema ? hash(attempt.request.schema) : null,
    providerError: error && typeof error === 'object' ? { code: bounded(error.code), type: bounded(error.type), param: bounded(error.param), message: bounded(error.message, 1200) } : null,
    incompleteReason: bounded(evidence.incompleteDetails?.reason), reasoningEffort: bounded(evidence.reasoningEffort),
    maxOutputTokens: safeCount(evidence.maxOutputTokens),
    requestCapacity: publicLunaRequestCapacity(evidence.requestCapacity),
    requestBudget:evidence.requestBudget?{requestEnvelopeBytes:safeCount(evidence.requestBudget.requestEnvelopeBytes),estimatedReservation:null,estimateOnly:true}:null,
    usage: evidence.usage ? {inputTokens:safeCount(evidence.usage.input_tokens),outputTokens:safeCount(evidence.usage.output_tokens),reasoningTokens:safeCount(evidence.usage.output_tokens_details?.reasoning_tokens),totalTokens:safeCount(evidence.usage.total_tokens)} : null,
    recoveryAvailable };
}

// A prior local byte-envelope rejection never reached the provider. Reuse the
// same complete request under the versioned policy only with explicit Continue;
// the existing planner CAS archives the old attempt before arming its successor.
function audioPlanInputEnvelopeRecovery(record,request){
 try{
  const a=record.attempts?.planning;
  if(record.phase!=='planning'||record.plan!==null||record.planSha256!==null||record.checkpoint!==null||record.activeStepId!==null||record.pendingPublication||record.pendingKeep
   ||Object.keys(record.steps??{}).length||(record.publications??[]).length||Object.keys(record.attempts??{}).length!==1
   ||record.error?.code!=='composer_request_budget_exceeded'||a?.status!=='not_dispatched'||a.dispatchedAt||a.completion
   ||a.requestSha256!==hash(a.request)||hash(request)!==a.requestSha256||!audioPlanPlanningInputMatches(record,a.request.input))return null;
  const policy=inspectAudioPlanRequestBudgetRecovery({request:a.request,failure:a.failure});if(!policy)return null;
  return {kind:'corrected_planner_input_envelope',priorAttemptId:a.attemptId,priorAttemptSha256:hash(a),priorRequestSha256:a.requestSha256,
   correctedRequestSha256:a.requestSha256,priorWireRequestSha256:policy.wireRequestSha256,correctedWireRequestSha256:policy.wireRequestSha256,policy,policySha256:hash(policy)};
 }catch{return null;}
}

// One explicit corrected request for a proven legacy reservation rejection.
// A failed corrected request never manufactures another base-only authorization.
export function audioPlanBudgetRecovery(record, request) {
  const unsent=audioPlanInputEnvelopeRecovery(record,request);if(unsent)return unsent;
  const exhaustion=audioPlanOutputExhaustionRecovery(record,request);if(exhaustion)return exhaustion;
  try {
    const attempt=record.attempts?.planning,evidence=attempt?.failure?.evidence;
    if(record.phase!=='planning'||record.plan!==null||record.planSha256!==null||record.checkpoint!==null
      ||record.activeStepId!==null||record.pendingPublication||record.pendingKeep
      ||Object.keys(record.steps??{}).length||(record.publications??[]).length
      ||Object.keys(record.attempts??{}).length!==1||!record.error
      ||record.error.code!==attempt?.failure?.code
      ||!['composer_stream_failed','composer_incomplete'].includes(attempt?.failure?.code)
      ||attempt.request?.outputBudgetProfile!=null||!['audio-plan-v1','audio-plan-planning-v2'].includes(request.outputBudgetProfile)
      ||attempt.recovery?.kind==='corrected_planner_budget'
      ||(record.attemptHistory??[]).some(item=>item.recovery?.kind==='corrected_planner_budget')
      ||attempt.requestSha256!==hash(attempt.request)
      ||!audioPlanPlanningInputMatches(record,attempt.request.input)
      ||attempt.request.instructions!==request.instructions||hash(attempt.request.schema)!==hash(request.schema)
      ||hash(evidence?.input)!==hash(attempt.request.input)||evidence.instructions!==attempt.request.instructions
      ||evidence.responseFormat?.type!=='json_schema'||evidence.responseFormat.strict!==true
      ||hash(evidence.responseFormat.schema)!==hash(attempt.request.schema)
      ||!bounded(evidence.correlationId)||!bounded(evidence.providerRequestId)
      ||!timestamp(evidence.dispatchedAt)||!timestamp(evidence.completedAt)
      ||Date.parse(evidence.completedAt)<Date.parse(evidence.dispatchedAt)
      ||!bounded(evidence.deployment)||evidence.deployment!==evidence.deployment.trim()
      ||evidence.maxOutputTokens!==128000||evidence.responseStream!==true)return null;
    const terminal=retainedPhaseARateLimitFailure(evidence);if(!terminal)return null;
    const original=phaseAAudioPlanRequestBudget({...attempt.request,outputBudgetProfile:null},{deployment:evidence.deployment});
    if(original.requestSha256!==evidence.requestSha256)return null;
    const corrected=phaseAAudioPlanRequestBudget(request);
    if(!corrected.eligible||corrected.requestSha256===original.requestSha256)return null;
    return {kind:'corrected_planner_budget',priorAttemptId:attempt.attemptId,priorAttemptSha256:hash(attempt),
      priorRequestSha256:attempt.requestSha256,priorWireRequestSha256:original.requestSha256,
      correctedRequestSha256:hash(request),correctedWireRequestSha256:corrected.requestSha256,
      terminal,requestBudget:corrected};
  } catch {return null;}
}

const safeCount=value=>Number.isSafeInteger(value)&&value>=0?value:null;
// The stream parser publishes a terminal receipt only after complete EOF and
// consistent response identity. Partial output is retained, never compiled.
export function audioPlanOutputExhaustionRecovery(record,request){
 try{
  const a=record.attempts?.planning,e=a?.failure?.evidence,t=e?.stream;
  if(record.phase!=='planning'||record.plan!==null||record.planSha256!==null||record.checkpoint!==null||record.activeStepId!==null||record.pendingPublication||record.pendingKeep
   ||Object.keys(record.steps??{}).length||(record.publications??[]).length||Object.keys(record.attempts??{}).length!==1
   ||record.error?.code!=='composer_incomplete'||record.error.status!=='blocked'||record.error.canContinue!==false||a?.status!=='incomplete'||a?.failure?.code!=='composer_incomplete'||a.completion
   ||a.request?.outputBudgetProfile!=='audio-plan-v1'||request.outputBudgetProfile!=='audio-plan-planning-v2'
   ||(record.attemptHistory??[]).some(x=>x.recovery?.kind==='corrected_planner_output_budget')||a.recovery?.kind==='corrected_planner_output_budget'
   ||a.requestSha256!==hash(a.request)||!audioPlanPlanningInputMatches(record,a.request.input)
   ||hash({...a.request,...(correctedAudioPlanPlanningContract(a.request)??{}),outputBudgetProfile:'audio-plan-planning-v2'})!==hash(request)
   ||e?.httpStatus!==200||e.status!=='incomplete'||e.outcome!=='incomplete'||e.incompleteDetails?.reason!=='max_output_tokens'
   ||e.reasoningEffort!=='max'||e.maxOutputTokens!==32768||e.outputBudgetProfile!=='audio-plan-v1'||e.responseStream!==true
   ||!(e.model===e.deployment||/^gpt-6-luna(?:-|$)/.test(String(e.model)))||!/^gpt-6-luna(?:-|$)/.test(String(e.resolvedModel))
   ||!bounded(e.responseId)||t?.responseId!==e.responseId||t.terminalEventType!=='response.incomplete'
   ||!Number.isSafeInteger(t.eventCount)||t.eventCount<2||e.streamEventCount!==t.eventCount
   ||!Number.isSafeInteger(e.terminalSequenceNumber)||e.terminalSequenceNumber!==t.eventCount-1
   ||!Number.isSafeInteger(t.byteCount)||t.byteCount<=0||!/^([a-f0-9]{64})$/.test(t.sha256??'')||t.errorEvents?.length
   ||!Array.isArray(e.output)||e.providerError!=null||e.deployment!=='serviceroad-coproducer-luna'||!bounded(e.resolvedModelVersion)||!bounded(e.correlationId)||!bounded(e.providerRequestId)
   ||!timestamp(e.dispatchedAt)||!timestamp(e.completedAt)||Date.parse(e.completedAt)<Date.parse(e.dispatchedAt)
   ||e.usage?.output_tokens!==32768||safeCount(e.usage?.output_tokens_details?.reasoning_tokens)===null||e.usage.output_tokens_details.reasoning_tokens>32768
   ||safeCount(e.usage?.total_tokens)===null||e.usage.total_tokens<32768
   ||hash(e.input)!==hash(a.request.input)||e.instructions!==a.request.instructions||e.responseFormat?.strict!==true||e.responseFormat.type!=='json_schema'||hash(e.responseFormat.schema)!==hash(a.request.schema))return null;
  const original=phaseAAudioPlanRequestBudget(a.request,{deployment:e.deployment}),corrected=phaseAAudioPlanRequestBudget(request,{deployment:e.deployment});
  if(original.requestSha256!==e.requestSha256||!corrected.eligible||corrected.requestSha256===original.requestSha256)return null;
  return {kind:'corrected_planner_output_budget',priorAttemptId:a.attemptId,priorAttemptSha256:hash(a),priorRequestSha256:a.requestSha256,priorWireRequestSha256:original.requestSha256,
   correctedRequestSha256:hash(request),correctedWireRequestSha256:corrected.requestSha256,terminal:{responseId:e.responseId,streamSha256:t.sha256,terminalSequenceNumber:e.terminalSequenceNumber,evidenceSha256:hash(e),reason:'max_output_tokens'},requestBudget:corrected};
 }catch{return null;}
}
