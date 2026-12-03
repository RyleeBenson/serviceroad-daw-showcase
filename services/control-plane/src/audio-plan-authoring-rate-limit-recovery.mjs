import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { phaseAAudioPlanRequestBudget } from './phase-a-request-budget.mjs';
import { retainedPhaseARateLimitFailure } from './phase-a-response-stream.mjs';
import { composerOutputLimitDisplay } from './phase-a-terminal-outcome.mjs';
import { AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION, projectRetainedAudioPlanPlanningRequest, isAuthoringReferenceProjectionOnlyChange } from './audio-plan-authoring-reference-context.mjs';

const hash = value => sha256Hex(stableJson(value));
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (a,b) => typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
export const AUTHORING_RATE_LIMIT_RECOVERY_KIND = 'terminal_rate_limit_reference_projection';
export const AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND = 'terminal_rate_limit_exact_projected_request';
export const AUTHORING_RATE_LIMIT_RECOVERY_VERSION = 'audio-plan-authoring-rate-limit-successor-v1';
export function audioPlanAuthoringFailureDisplay(error) {
  const terminalRateLimit=error?.code==='composer_incomplete'&&retainedPhaseARateLimitFailure(error.details?.evidence);
  return terminalRateLimit
    ?{code:'composer_rate_limited',message:'The composer deployment rejected this request at its token rate limit.'}
    :(composerOutputLimitDisplay(error)
      ??{code:error?.code??'audio_plan_failed',message:String(error?.message).slice(0,1200)});
}
const successorStage = ({planId,stepId,priorStage,priorAttemptSha256}) =>
  `reinterpret-authoring-recovery:${hash({planId,stepId,priorStage,priorAttemptSha256}).slice(0,32)}:planning`;

// A complete, returned provider failure is not an uncertain transport outcome.
// The parser validates all three original SSE frames, EOF, checksums and the
// common response identity. No partial stream or output qualifies.
function terminalAttempt(attempt) {
  try {
    const evidence=attempt?.failure?.evidence,request=attempt?.request;
    if(attempt?.status!=='failed'||!['composer_incomplete','composer_rate_limited'].includes(attempt.failure?.code)||attempt.completion
      ||attempt.requestSha256!==hash(request)||!timestamp(attempt.dispatchedAt)
      ||!timestamp(evidence?.dispatchedAt)||!timestamp(evidence?.completedAt)
      ||Date.parse(evidence.completedAt)<Date.parse(evidence.dispatchedAt)
      ||evidence.httpStatus!==200||evidence.status!=='failed'||evidence.outcome!=='failed'
      ||evidence.responseStream!==true||evidence.usage!=null||!Array.isArray(evidence.output)||evidence.output.length
      ||evidence.providerError?.code!=='rate_limit_exceeded'
      ||evidence.instructions!==request.instructions||hash(evidence.input)!==hash(request.input)
      ||evidence.responseFormat?.type!=='json_schema'||evidence.responseFormat.strict!==true
      ||hash(evidence.responseFormat.schema)!==hash(request.schema))return null;
    const terminal=retainedPhaseARateLimitFailure(evidence);
    if(!terminal||terminal.responseId!==evidence.responseId||terminal.providerErrorCode!=='rate_limit_exceeded'
      ||evidence.stream?.terminalEventType!=='response.failed'||evidence.stream?.eventCount!==3
      ||evidence.stream?.errorEvents?.length!==1)return null;
    const priorWire=phaseAAudioPlanRequestBudget(request,{deployment:evidence.deployment});
    if(priorWire.requestSha256!==evidence.requestSha256||priorWire.maxOutputTokens!==evidence.maxOutputTokens
      ||priorWire.outputBudgetProfile!==request.outputBudgetProfile)return null;
    return terminal;
  } catch { return null; }
}

function successorFor(request) {
  if(request?.input?.referenceProjectionVersion===AUDIO_PLAN_AUTHORING_REFERENCE_PROJECTION_VERSION){
    const selected=request.input.musicalContext?.sourceTranscription;
    const binding=selected?.notationReference;
    const reference=request.input.references?.filter(item=>item.id===binding?.referenceId&&item.contentHash===binding?.referenceContentHash);
    if(binding?.field!=='transcription.currentAbc'||binding.completeSelectedNotation!==true
      ||selected.referenceId!==binding.referenceId||selected.referenceContentHash!==binding.referenceContentHash
      ||selected?.currentAbc!==undefined||selected?.abc!==undefined||reference?.length!==1
      ||typeof reference[0]?.transcription?.currentAbc!=='string'
      ||sha256Hex(reference[0].transcription.currentAbc)!==reference[0].transcription.currentAbcSha256)return null;
    return {kind:AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND,request:structuredClone(request)};
  }
  const projected=projectRetainedAudioPlanPlanningRequest(request);
  return isAuthoringReferenceProjectionOnlyChange(request,projected)
    ?{kind:AUTHORING_RATE_LIMIT_RECOVERY_KIND,request:projected}:null;
}

function sourceCheckpoint(record,stepId) {
  const step=record.plan?.steps.find(item=>item.id===stepId),saved=record.steps?.[stepId],music=saved?.music;
  if(step?.operation.kind!=='reinterpret_recording'||!saved||!music?.sourceContext
    ||!music.admissionReferences||music.sourcePreparation?.status!=='ready'
    ||music.preparedMaterial||music.pendingPublication||saved.reinterpretationResult||saved.action||saved.output)return null;
  const revision=record.checkpoint?.plan?.currentRevision??record.immutable?.baseRevision;
  if(!revision?.id||!revision.document)return null;
  return {step,saved,music,revision};
}

/** Read-only, one-use eligibility. Only an explicit Continue may persist this
 * proof, and the ordinary financial ledger must admit a distinct new stage. */
export function inspectAudioPlanAuthoringRateLimitRecovery(record) {
  try {
    const stepId=record.activeStepId,source=sourceCheckpoint(record,stepId);
    if(record.phase!=='generating_step'||record.error?.status!=='blocked'
       ||record.error.canContinue!==false||!['composer_incomplete','composer_rate_limited'].includes(record.error.code)
      ||record.pendingPublication||record.pendingKeep||!source
      ||(record.authoringRateLimitRecoveries??[]).some(entry=>entry.proof?.stepId===stepId))return null;
    const {step,music,revision}=source;
    const matches=Object.entries(music.attempts??{}).filter(([stage])=>stage.startsWith(`reinterpret:${stepId}:`)&&stage.endsWith(':planning'));
    if(matches.length!==1||Object.keys(music.attempts).some(stage=>stage.startsWith(`reinterpret:${stepId}:`)&&!stage.endsWith(':planning')))return null;
    const [priorStage,attempt]=matches[0],terminal=terminalAttempt(attempt);
    if(Object.entries(music.attempts).some(([stage,prior])=>stage!==priorStage&&prior.status!=='completed'))return null;
    if(!terminal||attempt.stage!==priorStage)return null;
    const successor=successorFor(attempt.request);if(!successor)return null;
    const oldWire=phaseAAudioPlanRequestBudget(attempt.request,{deployment:attempt.failure.evidence.deployment});
    const newWire=phaseAAudioPlanRequestBudget(successor.request,{deployment:attempt.failure.evidence.deployment});
    if(!newWire.eligible||successor.kind===AUTHORING_RATE_LIMIT_RECOVERY_KIND
      &&(newWire.requestEnvelopeBytes>=oldWire.requestEnvelopeBytes||newWire.requestSha256===oldWire.requestSha256)
      ||successor.kind===AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND
      &&(newWire.requestEnvelopeBytes!==oldWire.requestEnvelopeBytes||newWire.requestSha256!==oldWire.requestSha256))return null;
    const priorAttemptSha256=hash(attempt),priorRequestSha256=attempt.requestSha256;
    const proof={version:AUTHORING_RATE_LIMIT_RECOVERY_VERSION,kind:successor.kind,
      recordSha256:hash(record),planId:record.id,planSha256:record.planSha256,actionSha256:record.actionSha256,
      stepId,stepSha256:hash(step),priorStage,priorAttemptId:attempt.attemptId,priorAttemptSha256,priorRequestSha256,
      successorStage:successorStage({planId:record.id,stepId,priorStage,priorAttemptSha256}),
      successorRequestSha256:hash(successor.request),terminal,terminalSha256:hash(terminal),priorErrorSha256:hash(record.error),
      revisionId:revision.id,documentSha256:hash(revision.document),sourceContextSha256:hash(music.sourceContext),
      admissionReferencesSha256:hash(music.admissionReferences)};
    return proof;
  } catch { return null; }
}

/** A saved authority remains immutable after the parent advances. The failed
 * provider attempt and source inputs, not mutable status prose, anchor it. */
export function assertAudioPlanAuthoringRateLimitRecovery(record,entry) {
  const proof=entry?.proof,attempt=record.steps?.[proof?.stepId]?.music?.attempts?.[proof?.priorStage];
  const step=record.plan?.steps.find(item=>item.id===proof?.stepId),music=record.steps?.[proof?.stepId]?.music;
  const {sha256,...body}=entry??{},terminal=terminalAttempt(attempt);
  const candidate=attempt?.request?successorFor(attempt.request):null;
  if(sha256!==hash(body)||entry.authorization!=='explicit_continue'||!proof
    ||proof.version!==AUTHORING_RATE_LIMIT_RECOVERY_VERSION||proof.kind!==candidate?.kind
    ||proof.planId!==record.id||proof.planSha256!==record.planSha256||proof.actionSha256!==record.actionSha256
    ||proof.stepSha256!==hash(step)||step?.operation.kind!=='reinterpret_recording'
    ||!proof.priorStage?.startsWith(`reinterpret:${proof.stepId}:`)||!proof.priorStage.endsWith(':planning')
    ||!hex(proof.recordSha256)||proof.priorAttemptId!==attempt?.attemptId
    ||proof.priorAttemptSha256!==hash(attempt)||proof.priorRequestSha256!==attempt?.requestSha256
    ||proof.priorErrorSha256!==hash(entry.priorError)||!['composer_incomplete','composer_rate_limited'].includes(entry.priorError?.code)
    ||entry.priorError?.status!=='blocked'||entry.priorError.canContinue!==false
    ||!terminal||proof.terminalSha256!==hash(terminal)||hash(proof.terminal)!==proof.terminalSha256
    ||proof.successorStage!==successorStage({planId:record.id,stepId:proof.stepId,priorStage:proof.priorStage,priorAttemptSha256:proof.priorAttemptSha256})
    ||!candidate||proof.successorRequestSha256!==hash(candidate.request)
    ||proof.sourceContextSha256!==hash(music?.sourceContext)
    ||proof.admissionReferencesSha256!==hash(music?.admissionReferences)
    ||!hex(proof.documentSha256)||typeof proof.revisionId!=='string')
    throw Object.assign(new Error('The original terminal authoring failure or its one-use successor authority changed.'),{code:'audio_plan_authoring_recovery_changed'});
  const successor=music.attempts[proof.successorStage];
  if(successor&&(successor.stage!==proof.successorStage||successor.requestSha256!==proof.successorRequestSha256
    ||hash(successor.request)!==proof.successorRequestSha256
    ||successor.attemptId!==stableUuid(`audio-plan-musical-stage:v1:${record.id}:${proof.stepId}:${proof.successorStage}:${proof.successorRequestSha256}`)))
    throw Object.assign(new Error('The rate-limit successor attempt changed.'),{code:'audio_plan_authoring_recovery_changed'});
  return proof;
}

export function authorizedAudioPlanAuthoringSuccessor(record,stepId,stage,request) {
  const entries=(record.authoringRateLimitRecoveries??[]).filter(entry=>entry.proof?.stepId===stepId&&entry.proof?.successorStage===stage);
  if(entries.length!==1)return false;
  const proof=assertAudioPlanAuthoringRateLimitRecovery(record,entries[0]);
  return proof.successorRequestSha256===hash(request);
}

/** Called by the parent only for an explicit, fenced Continue. Verification is
 * injected so the pure journal CAS can be tested without a provider or Song
 * writer. The successor still gets its own ordinary financial admission. */
export async function adoptAudioPlanAuthoringRateLimitRecovery({
  action,record,store,explicitContinue,verifyAuthority,verifyCurrent
}){
  if(!explicitContinue||!record.error)return record;
  const proof=inspectAudioPlanAuthoringRateLimitRecovery(record);
  if(!proof)return record;
  await verifyAuthority(record);
  const revision=await verifyCurrent(record);
  if(!same(revision.id,proof.revisionId)||hash(revision.document)!==proof.documentSha256)return record;
  return store.update(action,value=>{
    if(hash(value)!==proof.recordSha256||hash(value.error)!==proof.priorErrorSha256)
      throw new HttpError(409,'audio_plan_in_progress','The exact failed authoring attempt changed before its successor was admitted.');
    const entry={proof:structuredClone(proof),priorError:structuredClone(value.error),authorization:'explicit_continue'};
    (value.authoringRateLimitRecoveries??=[]).push({...entry,sha256:hash(entry)});
    value.error=null;
  });
}
