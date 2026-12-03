import {advanceAudioPlanSourceDevelopment,reconcileAudioPlanSourceDevelopmentTerminal} from './audio-plan-source-development.mjs';
import { inspectAudioPlanTerminalObservation } from './audio-plan-terminal-observation.mjs';
import { ensureAggregateBudgetBinding, prepareAggregateComposerStage, settleAggregateComposerCompletion, ensureAggregatePricedOperation } from './aggregate-stage-budget.mjs';
import { observeAudioPlanTerminalListenerFailure } from './audio-plan-source-listening.mjs';
import { inspectSourcePreservationRecovery, SOURCE_PRESERVATION_RECOVERY_KIND } from './audio-plan-source-preservation.mjs';
import { advanceAudioPlanSemanticComparison, semanticAudioComparisonSummary } from './audio-plan-semantic-comparison.mjs';
import { assertAudioPlanSourceUseAdmission, bindSourceUseDispatch } from './source-use-obligations.mjs';
import { ensureAudioPlanSourceIntent } from './audio-plan-source-intent.mjs';
import { publicConversationScoreCoverage } from './conversation-score-coverage.mjs';
import { advanceAudioPlanReinterpretation, observeAudioPlanReinterpretationRecovery, adoptAudioPlanReinterpretationRecovery } from './audio-plan-reinterpretation.mjs';
import { AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND, audioPlanAuthoringFailureDisplay, inspectAudioPlanAuthoringRateLimitRecovery, adoptAudioPlanAuthoringRateLimitRecovery } from './audio-plan-authoring-rate-limit-recovery.mjs';
import { preparationRecoveryExecution } from './audio-perception-preparation-recovery.mjs';
import { sourcePreparationMessages } from './source-render-preparation.mjs';
import { GENERATED_SOURCE_STYLE_BUDGET_VERSION, validateGeneratedSourcePlanStyles } from './generated-source-contract.mjs';
import {sourceReviewProjection,admitSourceReviewTail,admitSourceReviewPreview,advanceSourceReviewPreview,admitSourceReviewChoice,commitSourceReviewChoice,observeSourceReviewRecovery,observeSourceReviewChoice} from './audio-plan-source-review.mjs';
import {sourceSoundProjection,observeSourceSoundCandidateRecovery,observeSourceSoundChoice,admitSourceSoundCandidate,admitSourceSoundReevaluation,advanceSourceSoundCandidate,admitSourceSoundChoice,commitSourceSoundChoice} from './audio-plan-sound-replacement.mjs';
import {advanceAudioPlanComposedPart,observeAudioPlanMusicalPublication,adoptAudioPlanMusicalPublication,observeAudioPlanComposedRecovery,observeAudioPlanMusicalSourceTransition,adoptAudioPlanMusicalSource} from './audio-plan-composed-part.mjs';
import { buildAudioPlanTimingPreview } from './audio-plan-source-timing.mjs';
import { randomUUID } from 'node:crypto';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { configuredAudioPlanStore } from './audio-plan-store.mjs';
import { audioPlanStepChildActionId } from './audio-plan-output-identity.mjs';
import { assertAudioPlanAdmissionBinding, audioPlanPlanningRequest, correctedAudioPlanPlanningContract, validateAudioPlanProposal, compileAudioPlanReinterpretationSources, assertAudioPlanResponseVersion, buildAudioPlanChildRequest } from './audio-plan-contract.mjs';
import { audioPlanPlanningInputMatches } from './audio-plan-planning-input.mjs';
import { audioPlanBudgetRecovery, audioPlanProviderOutcome, audioPlanSchemaRecovery, audioPlanPlanningDiagnostics } from './audio-plan-provider-outcome.mjs';
import { invokePhaseALuna } from './phase-a-provider.mjs';
import { assertComposerDispatchEnabled } from './provider-dispatch.mjs';
import { checkpointReconciliationPublication, buildAudioPlanCheckpointReconciliation, createAudioPlanCheckpointReconciliationHistory } from './audio-plan-checkpoint-reconciliation.mjs';
import { getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { listConversationAudioRecords } from './coproducer-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { listAudioWorkbench, getSongAudioRegionSource } from './audio-repository.mjs';
import { conversationAudioContext, compileConversationAudioAction } from './conversation-audio-contract.mjs';
import { createArrangementRenderService } from './arrangement-render-jobs.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code,message) => { throw new HttpError(409,code,message); };
const clone = value => structuredClone(value);
function recoverableLocalFailure(error,record){
  const code=String(error.code??''),status=Number(error.status??error.statusCode);
  const pendingPublication=record.pendingPublication??(record.plan?.steps.find(step=>step.id===record.activeStepId)?.operation.kind==='reinterpret_recording'?record.steps?.[record.activeStepId]?.music?.pendingPublication:null);
  if(/(?:invalid|changed|stale|unsupported|scope|required|missing|mismatch|integrity|contract)/i.test(code))return false;
  if(code==='audio_plan_checkpoint_unconfirmed')return Boolean(pendingPublication);
  if(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','EPIPE','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(code))return true;
  if(status===503)return true;
  return Boolean(pendingPublication)&&!code&&!Number.isFinite(status);
}
const inflight = new Map();
const settledExecutions = new Map();
const maxSettledExecutions = 256;
const executionObservation = Symbol('audioPlanExecutionObservation');
const continuationScope = Symbol('audioPlanContinuationScope');
const durableOwnerContinuation = Symbol('audioPlanDurableOwnerContinuation');
const unknown = new Set(['outcome_unknown','recovery_required','reconciliation_required','interrupted']);
let mixService;
const storeFor = options => options.audioPlanStore ?? configuredAudioPlanStore();
const readPlan = (songId,options) => (options.getSongPlan ?? getSongPlan)(songId);

export function audioPlanAction({song,started,request,admission}) {
  const action = {schemaVersion:1,id:admission.actionId,songId:song.id,requestMessageId:started.message.id,
    idempotencyKey:admission.authority.requestKey,baseRevisionId:admission.authority.baseRevisionId,
    sourceDocumentSha256:admission.authority.baseDocumentSha256,kind:'audio_plan',label:'Make music step by step',
    plan:['Save the sound-making steps.','Generate and retain actual audio for each requested step.','Audition, choose and arrange saved sounds in this Song.'],
    requestedRole:'requested audio',tempoBpm:null,timelineStartSeconds:0,status:'prepared',accepted:false,
    createdAt:new Date(started.message.createdAt).toISOString(),limitations:['Draft selection is reversible and is not owner Keep or proof of listening.'],
    input:{type:'audio_plan',runId:admission.actionId,admissionSha256:hash(admission)}};
  return {...action,contentSha256:hash(action)};
}
export async function admitAudioPlan({action,admission,song,started,request,audioContext,identity},options={}) {
  return storeFor(options).create(action,{admission,song,request,thread:started.thread,message:started.message,
    baseRevision:started.source.plan.currentRevision,audioContext,
    executionIdentity:identity?.subject?{subject:String(identity.subject)}:null});
}
async function verifyAuthority(record,options) {
  const immutable=record.immutable, messages=await (options.records??listConversationAudioRecords)(record.songId);
  const message=messages.find(item=>same(item.id,immutable.admission.authority.requestMessageId));
  assertAudioPlanAdmissionBinding(immutable.admission,{song:immutable.song,baseRevision:immutable.baseRevision,
    thread:immutable.thread,message,request:immutable.request,audioContext:immutable.audioContext,references:immutable.admission.references});
}
function expectedRevision(record) {
  return record.checkpoint?.plan?.currentRevision ?? record.immutable.baseRevision;
}
const staleCheckpointCodes=new Set(['audio_plan_stale','audio_plan_checkpoint_stale','stale_plan_revision']);
function checkpointProgressHash(record){const {error,updatedAt,...progress}=record;return hash(progress);}
function checkpointFailureSnapshot(record){const expected=expectedRevision(record);return {version:'audio-plan-checkpoint-failure-v1',recordSha256:hash(record),expectedRevisionId:expected.id,expectedDocumentSha256:hash(expected.document),pendingPublicationSha256:record.pendingPublication?.inputSha256??null};}
function bindCheckpointFailure(error,record){if(staleCheckpointCodes.has(error?.code)&&!error.audioPlanCheckpointFailure)error.audioPlanCheckpointFailure=checkpointFailureSnapshot(record);return error;}
async function verifiedPendingCheckpoint(record,options){
  try{
    const pending=record.pendingPublication;if(!pending||record.pendingKeep||record.error?.status!=='blocked'||!staleCheckpointCodes.has(record.error.code)||pending.inputSha256!==hash({expectedRevision:pending.expectedRevision,stepUpdate:pending.stepUpdate,previousTransition:pending.previousTransition}))return null;
    await verifyAuthority(record,options);
    const tools=await import('./plan-audio-step-publication.mjs');
    const publication=await tools.publishAudioPlanCheckpoint({action:record.action,admission:record.immutable.admission,sourceUseResolution:record.sourceUseResolution,plan:record.plan,expectedRevision:pending.expectedRevision,stepUpdate:pending.stepUpdate,previousTransition:pending.previousTransition},{getSongPlanPublication:options.getSongPlanPublication??getSongPlanPublication,appendSongPlanRevision:async()=>{fail('audio_plan_checkpoint_unconfirmed','No exact committed checkpoint receipt is available. Observation cannot publish a revision.');}});
    const current=await readPlan(record.songId,options);
    if(!publication.currentMatchesCheckpoint||!same(current?.currentRevision?.id,publication.publishedRevisionId)||hash(current.currentRevision.document)!==publication.transition.publishedDocumentSha256)return null;
    return {recordSha256:hash(record),pendingPublicationSha256:pending.inputSha256,publication};
  }catch{return null;}
}
async function verifiedCheckpointReconciliation(record,options){
  try{
    const publication=checkpointReconciliationPublication(record);if(!publication)return null;
    await verifyAuthority(record,options);
    const receipt=await (options.getSongPlanPublication??getSongPlanPublication)({songId:record.songId,publication});
    const current=await readPlan(record.songId,options);
    return buildAudioPlanCheckpointReconciliation({record,currentRevision:current?.currentRevision,publicationReceipt:receipt});
  }catch{return null;}
}
async function reconcileCheckpointError(action,record,options,authorization='explicit_continue'){
  const proof=await verifiedCheckpointReconciliation(record,options);if(!proof)return record;
  // Recheck the live exact checkpoint immediately before the durable error CAS.
  await verifyCurrent(record,options);
  return storeFor(options).update(action,value=>{
    if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','Another worker changed this exact checkpoint. Observe its saved result.');
    const entry=createAudioPlanCheckpointReconciliationHistory({record:value,proof,authorization,createdAt:new Date().toISOString()});
    (value.checkpointReconciliations??=[]).push(entry);
    value.error=null;
  });
}
async function verifyCurrent(record,options) {
  await verifyAuthority(record,options);
  const current=await readPlan(record.songId,options), expected=expectedRevision(record);
  if(!same(current?.currentRevision?.id,expected.id)||hash(current.currentRevision.document)!==hash(expected.document))throw bindCheckpointFailure(new HttpError(409,'audio_plan_stale','The Song changed after this saved sound step. Its audio remains available; the Plan was not rebased over your edits or Undo.'),record);
  return current.currentRevision;
}
function untouchedAdmissionBindingFailure(record) {
  const emptyObject = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0;
  return record.phase === 'admitted' && record.error?.status === 'blocked'
    && record.error.code === 'audio_plan_contract_invalid'
    && record.error.message === 'The retained audio Plan admission no longer matches its original owner request and source.'
    && record.error.canContinue === false && record.plan === null && record.planSha256 === null
    && emptyObject(record.attempts) && Array.isArray(record.attemptHistory) && record.attemptHistory.length === 0
    && emptyObject(record.steps) && Array.isArray(record.publications) && record.publications.length === 0
    && record.checkpoint === null && record.activeStepId === null && !record.pendingPublication && !record.pendingKeep;
}
async function verifiedAdmissionBindingRecovery(record, options) {
  if (!untouchedAdmissionBindingFailure(record)) return false;
  // Existing durable phase and empty attempt journal prove this exact parent
  // never armed a planner. Missing records alone are not retry authorization.
  try { await verifyCurrent(record, options); return true; } catch { return false; }
}
function planningRequest(record) {
  const proposed=audioPlanPlanningRequest(record);
  const prior=record.attempts?.planning;
  const exhaustionCandidate=prior?.request?.outputBudgetProfile==='audio-plan-v1'&&prior.failure?.code==='composer_incomplete'&&prior.failure.evidence?.incompleteDetails?.reason==='max_output_tokens';
  const profile=!prior||exhaustionCandidate?'audio-plan-planning-v2':prior.request.outputBudgetProfile??'audio-plan-v1';
  const corrected=exhaustionCandidate?correctedAudioPlanPlanningContract(prior.request):null;
  return {instructions:corrected?.instructions??proposed.instructions,input:proposed.input,schema:corrected?.schema??proposed.responseSchema,outputBudgetProfile:profile,
    ...(!prior ? {sourceStyleBudgetVersion:GENERATED_SOURCE_STYLE_BUDGET_VERSION} : prior.request.sourceStyleBudgetVersion ? {sourceStyleBudgetVersion:prior.request.sourceStyleBudgetVersion} : {})};
}
async function verifiedSchemaRecovery(record,options) {
  if(!record.attempts?.planning)return null;
  const recovery=audioPlanSchemaRecovery(record,planningRequest(record));
  if(!recovery)return null;
  try { await verifyCurrent(record,options); return recovery; } catch { return null; }
}
async function verifiedBudgetRecovery(record,options) {
  if(!record.attempts?.planning)return null;
  const recovery=audioPlanBudgetRecovery(record,planningRequest(record));if(!recovery)return null;
  try {await verifyCurrent(record,options);return recovery;} catch {return null;}
}
// Reuse only a complete, bound response rejected by the old machine-role gate.
// This path never enters provider dispatch or edits the retained completion.
function retainedRoleValidationRecovery(record) {
  const attempt=record.attempts?.planning,evidence=attempt?.completion?.evidence;
  if(record.phase!=='planning'||record.plan!==null||record.planSha256!==null||record.checkpoint!==null
      ||record.activeStepId!==null||record.pendingPublication||record.pendingKeep
      ||Object.keys(record.steps??{}).length||(record.publications??[]).length
      ||Object.keys(record.attempts??{}).length!==1||record.error?.code!=='audio_plan_contract_invalid'
      ||record.error.message!=='The current contextual part path supports drums or independent bass only.'
      ||attempt?.status!=='completed'||evidence?.status!=='completed'||evidence.outcome==='unknown'
      ||evidence.httpStatus!==200||!evidence.responseId||!evidence.correlationId||!evidence.providerRequestId
      ||!Number.isFinite(Date.parse(evidence.dispatchedAt))||!Number.isFinite(Date.parse(evidence.completedAt))
      ||Date.parse(evidence.completedAt)<Date.parse(evidence.dispatchedAt)
      ||evidence.responseFormat?.type!=='json_schema'||evidence.responseFormat.strict!==true
      ||!evidence.responseFormat.schema||!attempt.request?.schema
      ||hash(evidence.responseFormat.schema)!==hash(attempt.request.schema)
      ||attempt.requestSha256!==hash(attempt.request)||attempt.completionSha256!==hash(attempt.completion)
      ||!audioPlanPlanningInputMatches(record,attempt.request.input)
      ||!evidence.input||hash(evidence.input)!==hash(attempt.request.input)
      ||evidence.instructions!==attempt.request.instructions)return null;
  let plan;
  try {
    const responseText=(evidence.output??[]).flatMap(item=>item.content??[]).filter(item=>item.type==='output_text').map(item=>item.text).join('');
    if(hash(JSON.parse(responseText))!==hash(attempt.completion.value))return null;
    assertAudioPlanResponseVersion(attempt.completion.value,attempt.request);
    plan=validateAudioPlanProposal(attempt.completion.value,{admission:record.immutable.admission,
    sourceDocument:record.immutable.admission.sourceDocument,audioContext:record.immutable.audioContext}); } catch { return null; }
  const raw=clone(attempt.completion.value),roles=[];
  for(let index=0;index<plan.steps.length;index++){
    const prior=raw.steps[index],next=plan.steps[index];
    if(prior.operation.requestedRole===next.operation.requestedRole)continue;
    if(prior.operation.kind!=='generate_contextual_part'||next.operation.kind!==prior.operation.kind
        ||!['drums','bass'].includes(next.operation.requestedRole))return null;
    roles.push({stepId:next.id,originalRole:prior.operation.requestedRole,canonicalRole:next.operation.requestedRole});
    prior.operation.requestedRole=next.operation.requestedRole;
  }
  if(!roles.length||hash(raw)!==hash(plan))return null;
  return {plan,receipt:{version:1,kind:'retained_contextual_role_validation',attemptId:attempt.attemptId,
    attemptSha256:hash(attempt),completionSha256:attempt.completionSha256,priorError:clone(record.error),
    planSha256:hash(plan),roleInterpretations:roles}};
}
async function verifiedRoleValidationRecovery(record,options) {
  const recovery=retainedRoleValidationRecovery(record);if(!recovery)return null;
  try { await verifyCurrent(record,options);return recovery; } catch { return null; }
}
async function verifiedSourcePreservationRecovery(record,options) {
  const proof=inspectSourcePreservationRecovery(record);if(!proof)return null;
  try { await verifyAuthority(record,options);await verifyCurrent(record,options);return proof; } catch { return null; }
}
async function verifiedAuthoringRateLimitRecovery(record,options) {
  const proof=inspectAudioPlanAuthoringRateLimitRecovery(record);if(!proof)return null;
  try {
    await verifyAuthority(record,options);
    const revision=await verifyCurrent(record,options);
    if(!same(revision.id,proof.revisionId)||hash(revision.document)!==proof.documentSha256)return null;
    return proof;
  } catch { return null; }
}
// Only an entirely absent redundant V4 source tuple is compiled. The exact
// selected source already exists in the retained proposal and owner admission;
// no musical value, raw response, request, schema or provider attempt changes.
function retainedSourceBindingRecovery(record) {
  const attempt=record.attempts?.planning,evidence=attempt?.completion?.evidence;
  if(record.phase!=='planning'||record.plan!==null||record.planSha256!==null||record.checkpoint!==null
      ||record.activeStepId!==null||record.pendingPublication||record.pendingKeep
      ||Object.keys(record.steps??{}).length||(record.publications??[]).length
      ||Object.keys(record.attempts??{}).length!==1||record.error?.code!=='audio_plan_contract_invalid'
      ||record.error.status!=='blocked'
      ||record.error.message!=='Operation source must equal its declared saved source.'
      ||attempt?.status!=='completed'||evidence?.status!=='completed'||evidence.outcome==='unknown'
      ||evidence.httpStatus!==200||!evidence.responseId||!evidence.correlationId||!evidence.providerRequestId
      ||!Number.isFinite(Date.parse(evidence.dispatchedAt))||!Number.isFinite(Date.parse(evidence.completedAt))
      ||Date.parse(evidence.completedAt)<Date.parse(evidence.dispatchedAt)
      ||evidence.responseFormat?.type!=='json_schema'||evidence.responseFormat.strict!==true
      ||!evidence.responseFormat.schema||!attempt.request?.schema
      ||hash(evidence.responseFormat.schema)!==hash(attempt.request.schema)
      ||attempt.requestSha256!==hash(attempt.request)||attempt.completionSha256!==hash(attempt.completion)
      ||!audioPlanPlanningInputMatches(record,attempt.request.input)
      ||!evidence.input||hash(evidence.input)!==hash(attempt.request.input)
      ||evidence.instructions!==attempt.request.instructions)return null;
  try {
    const responseText=(evidence.output??[]).flatMap(item=>item.content??[]).filter(item=>item.type==='output_text').map(item=>item.text).join('');
    if(hash(JSON.parse(responseText))!==hash(attempt.completion.value))return null;
    assertAudioPlanResponseVersion(attempt.completion.value,attempt.request);
    const options={admission:record.immutable.admission,sourceDocument:record.immutable.admission.sourceDocument,audioContext:record.immutable.audioContext};
    const compiled=compileAudioPlanReinterpretationSources(attempt.completion.value,options);
    if(!compiled.bindings.length)return null;
    const plan=validateAudioPlanProposal(attempt.completion.value,options);
    if(hash(compiled.proposal)!==hash(plan))return null; // No unrelated normalization.
    const sourceStyleBudgets=attempt.request.sourceStyleBudgetVersion===GENERATED_SOURCE_STYLE_BUDGET_VERSION?validateGeneratedSourcePlanStyles(plan):{};
    return {plan,sourceStyleBudgets,receipt:{version:1,kind:'retained_reinterpretation_source_binding',attemptId:attempt.attemptId,
      attemptSha256:hash(attempt),completionSha256:attempt.completionSha256,priorError:clone(record.error),
      authoritySha256:record.immutable.admission.authority.authoritySha256,
      sourceContextSha256:record.immutable.admission.authority.sourceContextSha256,
      planSha256:hash(plan),sourceBindings:compiled.bindings}};
  } catch { return null; }
}
async function verifiedSourceBindingRecovery(record,options) {
  const recovery=retainedSourceBindingRecovery(record);if(!recovery)return null;
  try {await verifyCurrent(record,options);return recovery;} catch {return null;}
}
async function planAttempt(action,options) {
  const fence={expected:null};
  try { return await planAttemptWithFence(action,options,fence); }
  catch(error) {
    // A pre-arm failure belongs only to the exact attempt this worker read.
    // Another process may have advanced while authority/revision reads awaited.
    if(fence.expected!==null)error.planningAttemptSha256=fence.expected;
    throw error;
  }
}
async function planAttemptWithFence(action,options,fence) {
  const store=storeFor(options);let record=(await store.read(action)).value;
  fence.expected=hash(record.attempts.planning??null);
  const request=planningRequest(record);
  let schemaRecovery=null,budgetRecovery=null;
  let attempt=record.attempts.planning;
  if(attempt){
    if(!audioPlanPlanningInputMatches(record,attempt.request.input))fail('audio_plan_request_changed','The retained planning inputs changed.');
    if(attempt.status==='completed'){await settleAggregateComposerCompletion({record,receipt:attempt.financialReservation,completion:attempt.completion},options);return attempt;}
    schemaRecovery=options.explicitContinue===true?await verifiedSchemaRecovery(record,options):null;
    budgetRecovery=options.explicitContinue===true?await verifiedBudgetRecovery(record,options):null;
    if(attempt.failure?.code==='composer_request_budget_exceeded'&&!budgetRecovery)fail('composer_request_budget_exceeded','The complete saved request exceeds the planning budget; no unchanged request was repeated.');
    if((attempt.status!=='not_dispatched'&&!schemaRecovery&&!budgetRecovery)||options.explicitContinue!==true){
      if(['armed','dispatched'].includes(attempt.status)&&Date.now()<Date.parse(attempt.startedAt)+21*60*1000)fail('audio_plan_in_progress','The exact sound-plan request is still running.');
      fail('audio_plan_outcome_unknown','The earlier planning outcome is not confirmed; no request was repeated.');
    }
  }
  await verifyCurrent(record,options);assertComposerDispatchEnabled();
  const owner=randomUUID(),attemptId=stableUuid(`audio-plan-planning:${action.id}:${record.attemptHistory.length+(attempt?1:0)}`);
  const financial=await prepareAggregateComposerStage({record,stage:'planning',request,attemptId,owner},options);
  record=await store.update(action,value=>{
    if(attempt){
      const retained=value.attempts.planning;
      if(!retained||hash(retained)!==hash(attempt))fail('audio_plan_in_progress','Another worker advanced this planning attempt; observe its saved result.');
      if(budgetRecovery?hash(audioPlanBudgetRecovery(value,request))!==hash(budgetRecovery):schemaRecovery?hash(audioPlanSchemaRecovery(value,request))!==hash(schemaRecovery):retained.status!=='not_dispatched')fail('audio_plan_in_progress','Planning continuation changed; observe its saved result.');
      // Preserve the entire rejected/unsent attempt and arm its replacement in
      // one CAS. A restart never sees a missing attempt between these actions.
      value.attemptHistory.push(retained);value.error=null;
    }else if(value.attempts.planning)return false;
    value.phase='planning';value.attempts.planning={attemptId,owner,status:'armed',...(financial?{financialReservation:clone(financial.receipt)}:{}),request:clone(request),requestSha256:hash(request),startedAt:new Date().toISOString(),
      ...((budgetRecovery??schemaRecovery)?{recovery:{...(budgetRecovery??schemaRecovery),authorization:'explicit_continue'}}:{})};
  });
  if(record.attempts.planning.owner!==owner)fail('audio_plan_in_progress','Another worker owns this exact planning attempt.');
  // From this point provider failures use the existing owner fence below.
  fence.expected=null;
  let generated;
  try{
    generated=await (options.invoke??invokePhaseALuna)({...request,beforeDispatch:async observed=>{
      const current=(await store.read(action)).value;await verifyCurrent(current,options);
      if(financial)await financial.beforeDispatch(observed);
      await store.update(action,value=>{const attempt=value.attempts.planning;if(attempt.owner!==owner||attempt.status!=='armed')fail('audio_plan_fence_lost','Planning no longer owns dispatch.');attempt.status='dispatched';attempt.dispatchedAt=new Date().toISOString();});
    }});
  }catch(error){
    const evidence=error.details?.evidence??null;
    await store.update(action,value=>{const attempt=value.attempts.planning;if(attempt.owner!==owner||attempt.status==='completed')return false;
      attempt.failure={code:error.code??'planning_failed',message:String(error.message).slice(0,1200),evidence};
      const outcome=audioPlanProviderOutcome(attempt),notSent=outcome==='not_dispatched',known=['rejected','incomplete','response_retained'].includes(outcome);
      attempt.status=notSent||known?outcome:'outcome_unknown';
      value.error={status:notSent||known?'blocked':'outcome_unknown',canContinue:notSent&&attempt.failure.code!=='composer_request_budget_exceeded',code:attempt.failure.code,
        message:attempt.failure.code==='composer_request_budget_exceeded'?attempt.failure.message:notSent?'Planning was confirmed not sent. Continue to resume this same request.':known?'The planner returned a confirmed failure. Its response evidence is saved; the request was not repeated.':'Planning has no confirmed completion. Its original attempt is retained and will not be repeated.'};
    });throw error;
  }
  record=await store.update(action,value=>{const attempt=value.attempts.planning;if(attempt.owner!==owner||!['armed','dispatched'].includes(attempt.status))fail('audio_plan_fence_lost','The planning completion belongs to a different attempt.');attempt.completion=clone(generated);attempt.completionSha256=hash(generated);attempt.status='completed';});
  if(financial)await financial.settle(generated);
  return record.attempts.planning;
}
function parentOptions(record,options){return {...options,identity:options.identity??record.immutable.executionIdentity};}
function stepSourceSummary(step,saved){return {...clone(step.source),purpose:step.purpose,...(saved?.inputSource?{assetId:saved.inputSource.assetId,sha256:saved.inputSource.sha256,startSample:saved.inputSource.startSample,endSample:saved.inputSource.endSample,sampleRateHz:saved.inputSource.sampleRateHz}: {})};}
// Diagnostic reads only: no public generation endpoint (which can wake a
// queued job), action advancement, provider call or persistence is used here.
async function observeActiveChildExecution(record,options) {
  const child=record.steps?.[record.activeStepId]?.action;
  if(child?.input?.type!=='generation')return null;
  const identity={childActionId:child.id,generationId:child.input.generationId};
  const code=value=>typeof value==='string'&&/^[A-Za-z0-9_.-]{1,80}$/.test(value)?value:null;
  const time=value=>value!=null&&Number.isFinite(new Date(value).getTime())?new Date(value).toISOString():null;
  try {
    const repository=await import('./repository.mjs');
    const [generation,job]=await Promise.all([
      (options.getGenerationById??repository.getGenerationById)(child.input.generationId),
      (options.getJobForGeneration??repository.getJobForGeneration)(child.input.generationId)
    ]);
    if(!generation)return {...identity,observation:'not_found'};
    if(!same(generation.id,child.input.generationId)||!same(generation.songId,record.songId)
        ||generation.requestHash!==child.input.requestSha256||job&&!same(job.generationId,child.input.generationId))
      return {...identity,observation:'unavailable',errorCode:'audio_plan_child_binding_changed'};
    return {...identity,observation:'available',generationStatus:code(generation.status),failureCode:code(generation.failureCode),
      submittedAt:time(generation.submittedAt),startedAt:time(generation.startedAt),completedAt:time(generation.completedAt),
      jobId:job?.id??null,jobStatus:code(job?.status),attemptCount:Number.isSafeInteger(job?.attemptCount)&&job.attemptCount>=0?job.attemptCount:null,
      jobQueuedAt:time(job?.queuedAt),jobStartedAt:time(job?.startedAt),jobCompletedAt:time(job?.completedAt)};
  } catch { return {...identity,observation:'unavailable',errorCode:'audio_plan_child_observation_unavailable'}; }
}
async function verifiedChildDurationRecovery(record, options) {
  if(record.phase!=='generating_step')return null;
  const saved=record.steps?.[record.activeStepId],child=saved?.action;
  try{
    if(saved?.mixRequest){
      const request=saved.mixRequest,service=options.audioPlanMixService??(mixService??=createArrangementRenderService());
      const state=await service.status({ownerKey:request.ownerKey,songId:request.songId,attemptId:request.attemptId});
      if(!state||(!['completed','admission_pending'].includes(state.status)&&!(state.technicalStatus==='output_saved'&&state.retainedOutput?.assetId&&same(state.retainedOutput.planRevisionId,request.planRevisionId)&&!['unaccepted','cancelled'].includes(state.status)&&!state.cancelRequested))||!same(state.songId,record.songId)||!same(state.attemptId,request.attemptId)
        ||state.baseRevisionId&&!same(state.baseRevisionId,request.planRevisionId)||state.requestKey&&state.requestKey!==request.idempotencyKey)return null;
      if(state.status==='completed'&&(!state.render?.asset?.id||!same(state.render.planRevisionId,request.planRevisionId)))return null;
      return {kind:'mix_receipt',childId:request.attemptId,recordSha256:hash(record),receipt:{status:state.status,requestSha256:hash(request),stateSha256:hash(state)}};
    }
    if(!child||child.input?.type!=='contextual_part')return null;
    const read=options.observeConversationAudioAction??(await import('./conversation-audio-api.mjs')).observeConversationAudioAction;
    const observed=await read(child,options);
    if(record.error&&!observed.separationRecovery&&['succeeded','kept','completed'].includes(observed.status)&&observed.output)return {kind:'contextual_receipt',childId:child.id,childSha256:hash(child),recordSha256:hash(record),receipt:{status:observed.status,outputSha256:hash(observed.output)}};
    if(record.error&&observed.status==='prepared'&&child.input.preparation){
      const retained=await (options.readConversationContextualPreparation??(await import('./conversation-contextual-preparation.mjs')).readConversationContextualPreparation)(child);
      if(retained.compiledAction)return {kind:'contextual_receipt',childId:child.id,childSha256:hash(child),recordSha256:hash(record),receipt:{status:'prepared',compiledActionSha256:hash(retained.compiledAction)}};
    }
    const receipt=observed.sourceReadyRecovery??observed.separationRecovery??observed.transcriptionReconnect??observed.bassValidationRecovery??observed.sourceDurationRecovery;
    return ['blocked','succeeded'].includes(observed.status)&&observed.canContinue===true&&receipt
      ? {kind:observed.sourceReadyRecovery?'ready_source':observed.separationRecovery?'separation_receipt':observed.transcriptionReconnect?'transcription_reconnect':observed.bassValidationRecovery?'bass_validation':'source_duration',childId:child.id,childSha256:hash(child),recordSha256:hash(record),receipt} : null;
  }catch{return null;}
}
// Read-only projection of the current retained continuation child. A terminal
// parent error does not hide a persistence-only result saved by that same job.
async function verifiedContinuationChildRecovery(record,options){
  if(record.phase!=='generating_step'||record.error?.status!=='blocked'||record.pendingPublication||record.pendingKeep)return null;
  const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps[step.id],child=saved?.action;
  if(!child||step.operation.kind!=='continue_recording'||child.input?.type!=='continuation'||saved.output||saved.status==='outcome_unknown'
      ||!same(child.audioPlanParentId,record.id)||child.audioPlanStepId!==step.id||!same(child.songId,record.songId)
      ||saved.actionSha256!==hash(child)||!same(saved.childActionId,child.id))return null;
  try{
    await verifyCurrent(record,options);
    const api=await import('./conversation-audio-api.mjs');
    const observed=await api.observeConversationAudioAction(child,parentOptions(record,options));
    const recovery=api.continuationResultRecoveryDescriptor(observed.continuationResultRecovery);
    if(!recovery||!same(observed.baseRevisionId,expectedRevision(record).id)||!['blocked','queued','running','succeeded','kept'].includes(observed.status))return null;
    return {...recovery,stepId:step.id,childActionId:child.id,childActionSha256:hash(child),recordSha256:hash(record),
      baseRevisionId:expectedRevision(record).id,checkpointSha256:hash(record.checkpoint),childStatus:observed.status};
  }catch{return null;}
}
export async function preflightAudioPlanContinuationResultRecovery(action,expected,options={}){
  const record=(await storeFor(options).read(action))?.value;
  if(!record||!options.identity?.subject||record.immutable.executionIdentity?.subject!==options.identity.subject)
    fail('audio_plan_continue_owner_required','Continue requires the authenticated owner of this exact saved Plan.');
  const recovery=await verifiedContinuationChildRecovery(record,options);
  if(!recovery||hash(recovery)!==hash(expected))fail('audio_plan_continue_changed','The exact saved extension or Plan checkpoint changed. Refresh this same request.');
  const child=record.steps[recovery.stepId].action,api=await import('./conversation-audio-api.mjs');
  await api.preflightConversationContinuationResultRecovery(child,recovery,options);
  // Recheck the parent after the potentially long read-only artifact validation.
  const current=(await storeFor(options).read(action))?.value;
  if(!current||hash(current)!==recovery.recordSha256)fail('audio_plan_continue_changed','The Plan advanced while its saved extension was checked. Refresh this same request.');
  await verifyCurrent(current,options);
  return recovery;
}
// This is deliberately a separate retained-result lane, not a change to the
// generic Invalid* retry policy. Its grant can only save this exact native Take.
async function verifiedNativeResultRecovery(record,options){
  const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps?.[step.id],child=saved?.action;
  if(record.phase!=='generating_step'||record.error?.code!=='InvalidRange'||record.error.status!=='blocked'||record.error.canContinue!==false
    ||record.cancelRequested||record.pendingPublication||record.pendingKeep||record.pendingSoundSelection||record.pendingSourceReviewChoice
    ||record.nativeResultRecovery||!child||step.operation.kind!=='source_developed_recording'||saved.output
    ||child.kind!=='source_developed_recording'||child.input?.type!=='source_development'
    ||record.planSha256!==hash(record.plan)||record.immutableSha256!==hash(record.immutable)||record.actionSha256!==hash(record.action)
    ||saved.actionSha256!==hash(child)||saved.music?.sourceDevelopment?.nativeAttempt?.status!=='terminal'
    ||typeof options.identity?.subject!=='string'||record.immutable.executionIdentity?.subject!==options.identity.subject)return null;
  try{
    await verifyCurrent(record,options);
    const service=await import('./source-development-service.mjs');
    const retainedResult=await (options.observeSourceDevelopmentResultRecovery??service.observeSourceDevelopmentResultRecovery)
      ({action:child,parentAction:record.action,stepId:step.id},options);
    const fresh=(await storeFor(options).read(record.action))?.value;
    if(!fresh||hash(fresh)!==hash(record))return null;
    await verifyCurrent(fresh,options);
    return {kind:'source_development_retained_result',stepId:step.id,childActionId:child.id,recordSha256:hash(record),
      baseRevisionId:expectedRevision(record).id,checkpointSha256:hash(record.checkpoint),priorErrorSha256:hash(record.error),retainedResult};
  }catch{return null;}
}
export async function preflightAudioPlanNativeResultRecovery(action,expected,options={}){
  const record=(await storeFor(options).read(action))?.value;
  if(!record||typeof options.identity?.subject!=='string'||record.immutable.executionIdentity?.subject!==options.identity.subject)
    fail('audio_plan_continue_owner_required','Continue requires the authenticated owner of this exact saved Plan.');
  const proof=await verifiedNativeResultRecovery(record,options);
  if(!proof||hash(proof)!==hash(expected))fail('audio_plan_continue_changed','The retained native result or Song checkpoint changed. Refresh this same request.');
  return proof;
}
function assertPendingNativeResultRecovery(record,{savedHistory=false}={}){
  const pending=record.nativeResultRecovery,proof=pending?.receipt,step=record.plan?.steps.find(item=>item.id===proof?.stepId),saved=step&&record.steps?.[step.id];
  if(!pending||!proof||!proof.retainedResult||!step||!saved||record.nativeResultRecoverySha256!==hash(pending)||pending.version!=='audio-plan-native-result-recovery-v1'||pending.status!==(savedHistory?'saved':'saving')
    ||record.planSha256!==hash(record.plan)||record.actionSha256!==hash(record.action)||record.immutableSha256!==hash(record.immutable)
    ||proof.retainedResult.planSha256!==record.planSha256||proof.retainedResult.parentActionSha256!==record.actionSha256||proof.retainedResult.immutableSha256!==record.immutableSha256
    ||pending.authorization!=='explicit_continue'||pending.ownerKeySha256!==sha256Hex(record.immutable.executionIdentity?.subject??'')
    ||pending.priorError?.code!=='InvalidRange'||pending.priorError.status!=='blocked'||pending.priorError.canContinue!==false
    ||pending.priorErrorSha256!==hash(pending.priorError)||pending.priorErrorSha256!==proof.priorErrorSha256
    ||proof.retainedResult.parentActionId!==record.id||!savedHistory&&record.activeStepId!==step.id||step.operation.kind!=='source_developed_recording'
    ||saved.actionSha256!==proof.retainedResult.childActionSha256||hash(saved.action)!==saved.actionSha256
    ||saved.action.baseRevisionId!==proof.retainedResult.baseRevisionId||saved.action.sourceDocumentSha256!==proof.retainedResult.sourceDocumentSha256
    ||saved.music?.sourceDevelopmentSha256!==hash(saved.music?.sourceDevelopment)
    ||saved.music?.sourceDevelopment?.nativeRequestSha256!==proof.retainedResult.nativeWireSha256
    ||saved.music.sourceDevelopment.nativeAttempt.status!=='terminal'||saved.music.sourceDevelopment.nativeAttempt.jobId!==proof.retainedResult.jobId
    ||saved.music.sourceDevelopment.nativeAttempt.attemptId!==proof.retainedResult.attemptId
    ||hash(saved.music.sourceDevelopment.nativeAttempt.terminalAccounting)!==proof.retainedResult.terminalAccountingSha256
    ||pending.stateSha256!==hash(pending.state)||pending.state.status!=='succeeded'
    ||pending.state.output?.receiptSha256!==proof.retainedResult.nativeReceiptSha256
    ||pending.state.output.sha256!==proof.retainedResult.audio.sha256||pending.state.output.sourceDevelopment?.stepSha256!==hash(step)
    ||saved.output&&(saved.rawOutputSha256!==hash(saved.rawOutput)||hash(saved.rawOutput)!==hash(pending.state.output)||saved.output.sha256!==pending.state.output.sha256)
    ||pending.state.sourceDevelopmentReceipt?.nativeExecutionVerified!==true||pending.state.sourceDevelopmentReceipt.musicalAcceptance!==false
    ||saved.music.sourceDevelopment.nativeReceiptSha256!==hash(pending.state.sourceDevelopmentReceipt)
    ||hash(saved.music.sourceDevelopment.nativeReceipt)!==saved.music.sourceDevelopment.nativeReceiptSha256)
    fail('audio_plan_native_result_recovery_changed','The same saved native-result recovery checkpoint changed.');
  if(savedHistory){
    const publication=record.publications?.find(item=>same(item.publishedRevisionId,pending.publishedRevisionId));
    const transition=publication?.transition;
    if(!['draft_saved','kept'].includes(saved.status)||!saved.output||!transition
      ||transition.version!=='audio-plan-checkpoint-v1'||!same(transition.actionId,record.id)||!same(transition.planId,record.id)
      ||transition.stepId!==step.id||!same(transition.publishedRevisionId,pending.publishedRevisionId)
      ||!/^[a-f0-9]{64}$/.test(transition.publishedDocumentSha256??''))
      fail('audio_plan_native_result_recovery_changed','The recovered recording has no exact successful publication history.');
  }
  return {pending,step,saved};
}

function nativeResultRecoveryProjection(record){
  const pending=record.nativeResultRecovery;if(!pending)return {};
  try{
    if(pending.status==='saving')assertPendingNativeResultRecovery(record);
    else if(pending.status==='saved')assertPendingNativeResultRecovery(record,{savedHistory:true});
    else fail('audio_plan_native_result_recovery_changed','The retained recovery summary changed.');
    return {nativeResultRecoveryState:{status:pending.status,stepId:pending.receipt.stepId,
      receiptSha256:hash(pending.receipt),priorErrorSha256:pending.priorErrorSha256}};
  }catch{return {nativeResultRecoveryIntegrity:'unverified',status:'blocked',canContinue:false,
    blocker:'The saved recording recovery needs an integrity check. Its original error and recordings remain unchanged; no new recovery or generation was authorized.'};}
}
async function readBassAuthoringRejection(record,options,{verify=false}={}){
  const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps[step.id],child=saved?.action;
  if(!child?.input?.preparation||child.requestedRole!=='bass'||saved.output)return null;
  const module=await import('./conversation-contextual-preparation.mjs');
  const retained=await (options.readConversationContextualPreparationReceipt??module.readConversationContextualPreparationReceipt)(child);
  const {retainedContextualBassRejection}=await import('./contextual-bass-rejection.mjs');
  const rejection=retainedContextualBassRejection(child,retained);if(!rejection)return null;
  let eligible=Number.isFinite(rejection.targetTempoBpm)&&rejection.targetTempoBpm>0&&rejection.canRequestNewAuthoring&&(record.bassAuthoringRecoveries?.length??0)<4;
  if(verify&&eligible){
    await verifyCurrent(record,options);
    const source=await (options.getSongAudioRegionSource??getSongAudioRegionSource)(record.songId,rejection.sourceAssetId);
    const reference=(await (options.references??listMusicReferences)(record.songId)).find(item=>same(item.id,rejection.referenceId));
    const generation=await (options.getGenerationById??(await import('./repository.mjs')).getGenerationById)(stableUuid(`contextual-part-generation:${child.id}`));
    if(generation)eligible=false;
    const expectedHash=child.input.timingConditioning?.proof.referenceContentHash??retained.authoringContract?.input.binding.referenceContentHash??retained.preparation.referenceContentHash??retained.preparation.revisionTransition?.referenceContentHash;
    if(!source||source.asset.sha256!==rejection.source.sha256||source.decodeSampleRateHz!==rejection.source.sampleRateHz||source.sampleCount<rejection.source.endSample
      ||!reference||!expectedHash||reference.contentHash!==expectedHash)eligible=false;
    if(child.input.timingConditioning&&(record.sourceTimingDecision?.decisionSha256!==child.input.timingConditioning.decisionSha256
      ||!record.sourceTimingDecision.proof.scope.some(item=>item.stepId===step.id&&item.role==='bass'&&item.operationSha256===hash(step.operation))))eligible=false;
  }
  return {rejection:{...rejection,stepId:step.id,baseRevisionId:expectedRevision(record).id,canRequestNewAuthoring:eligible,
    message:rejection.status==='declined'?'The author explicitly declined this exact bass task. The response is saved; no different recording was substituted.':'The completed authoring response was rejected before bass generation. A new explicitly authorized proposal can address only this saved bass step.'},retained,child,recordSha256:hash(record)};
}
function sourceReviewDetails(record,grant){const binding=expectedRevision(record).document.planAudio?.materialBindings?.find(b=>b.id===grant.bindingId),hyp=binding?.sourceProfile?.review?.rootHypothesis;return {state:'artist_selected_review',rootHypothesis:hyp?Object.fromEntries(['midiNearest','cents','method','confirmed'].map(k=>[k,hyp[k]])):null,isolationVerified:false,acousticAlignmentVerified:false};}
function allSavedStepsComplete(record){
  return Boolean(record.plan?.steps.length&&record.checkpoint&&!record.pendingPublication&&!record.pendingKeep&&!record.error
    &&record.plan.steps.every(step=>{const saved=record.steps[step.id];return saved&&['draft_saved','kept'].includes(saved.status)
      &&(!saved.output||saved.selection||saved.acceptance)&&(step.operation.kind!=='arrange_recording'||saved.arrangementResult);}));
}
function visibleSavedStepOutput(saved){
  if(!saved.output)return null;
  const raw=saved.rawOutput;
  if(raw?.continuation?.mode==='continue_recording'&&raw.assetId===saved.output.assetId&&raw.sha256===saved.output.sha256
      &&raw.fullOutput?.sha256===raw.continuation.fullOutputSha256&&raw.sha256===raw.continuation.suffixSha256)
    return {...saved.output,continuation:clone(raw.continuation),fullOutput:clone(raw.fullOutput)};
  return saved.output;
}
function semanticDevelopmentSummary(saved){
  const music=saved.music,receipt=music?.sourceListening,prepared=music?.preparedMaterial;
  const mapping=prepared?.generationView?.document?.musicalPlan?.semanticSourceMapping;
  const comparison=semanticAudioComparisonSummary(music?.semanticComparison);
  return {stage:comparison?.status==='pending'?'comparing_saved_audio':music?.stage??'preparing_source',
    ...(receipt?{sourceUnderstanding:{status:'retained',sources:receipt.sources.map(item=>({sourceKey:item.use.sourceKey,role:item.use.role,
      referenceId:item.referenceId,coverage:clone(item.coverage)})),fallible:true}}:{}),
    ...(mapping?{semanticMapping:{contentHash:mapping.contentHash,stageCount:mapping.stages.length,timingMode:mapping.timingMode,exact:false,
      scoreStatus:prepared.semanticScoreConformance?.scoreStatus??'not_evaluated',audioStatus:comparison?.status??'not_evaluated'}}:{}),
    ...(comparison?{audioComparison:comparison}:{})};
}
/** This list/get projection cannot execute or settle the retained attempt. */
export async function observeAudioPlanTerminalObservation(action,state,options={}) {
  if(state?.status!=='outcome_unknown'||state.canContinue!==false||state.error?.code!=='composer_incomplete'||inflight.has(action.id))return null;
  try {
    const record=(await storeFor(options).read(action))?.value;
    const context={action,record,state,ownerSubject:options.identity?.subject,
      records:options.terminalObservationRecords,continuation:options.terminalObservationContinuation,locallyActive:inflight.has(action.id)};
    if(!inspectAudioPlanTerminalObservation(context))return null;
    // Resume/wake epochs can change in SQL without touching the parent blob.
    // Re-read that scheduler evidence too; an older parked epoch cannot prove
    // the absence of a newer cross-process worker or owner continuation.
    const records=await (options.records??listConversationAudioRecords)(action.songId);
    const observation=inspectAudioPlanTerminalObservation({...context,records,locallyActive:inflight.has(action.id)});
    if(!observation)return null;
    const current=(await storeFor(options).read(action))?.value;
    return current&&!inflight.has(action.id)&&hash(current)===observation.recordSha256?observation:null;
  } catch { return null; } // Optional evidence is omitted when any read is uncertain.
}
/** Read-only correction for an exact terminal source job parked before authoring. */
export async function observeAudioPlanParkedSourceProjection(action,state,options={}) {
  if(state?.status==='outcome_unknown'&&state.error?.code==='aggregate_budget_paused'){
    const {observeAudioPlanNativeTerminalStep}=await import('./audio-plan-native-terminal-observation.mjs');
    return observeAudioPlanNativeTerminalStep({action,state,ownerSubject:options.identity?.subject,
      records:options.terminalObservationRecords,continuation:options.terminalObservationContinuation,
      readRecord:async()=>(await storeFor(options).read(action))?.value,
      readRecords:()=>(options.records??listConversationAudioRecords)(action.songId),
      isLocallyActive:()=>inflight.has(action.id),readNativeFailure:options.readNativeTerminalFailure,serviceOptions:options});
  }
  const { observeAudioPlanParkedSourceStep } = await import('./audio-plan-parked-source-observation.mjs');
  return observeAudioPlanParkedSourceStep({action,state,ownerSubject:options.identity?.subject,
    records:options.terminalObservationRecords,continuation:options.terminalObservationContinuation,
    readRecord:async()=>(await storeFor(options).read(action))?.value,
    readRecords:()=>(options.records??listConversationAudioRecords)(action.songId),
    isLocallyActive:()=>inflight.has(action.id),readSourceAttempt:options.readParkedSourceAttempt});
}
export async function observeAudioPlan(action,options={}) {
  const record=(await storeFor(options).read(action))?.value;if(!record)fail('audio_plan_missing','The saved sound-making request is unavailable.');
  options[executionObservation]?.(hash(record));
  const steps=(record.plan?.steps??[]).map(step=>{const saved=record.steps[step.id]??{};return {id:step.id,label:step.label,purpose:step.purpose,outputKind:step.outputKind,
    operationKind:step.operation.kind,...([2,3,4,5,6].includes(record.plan.schemaVersion)?{generationPurpose:step.generationPurpose}:{}),...(saved.sourceStyleBudget?{sourceStyleBudget:clone(saved.sourceStyleBudget)}:{}),...(saved.sourceReviewSelection?{sourceReviewSelection:clone(saved.sourceReviewSelection),sourceReviewDetails:sourceReviewDetails(record,saved.sourceReviewSelection)}:{}),...(step.operation.sampleIntent?.kind?{sampleIntentKind:step.operation.sampleIntent.kind}:{}),...(saved.soundSourceSelection?{soundSourceSelection:clone(saved.soundSourceSelection)}:{}),...(saved.materialResult?{materialResult:clone(saved.materialResult)}:{}),...(step.operation.soundSource?{soundSource:clone(step.operation.soundSource)}:{}),...(step.operation.kind==='source_developed_recording'?{sourceDevelopment:{stage:saved.music?.stage??'planned',qualification:'experimental_unqualified',nativeExecutionVerified:saved.music?.sourceDevelopment?.nativeReceipt?.nativeExecutionVerified===true,musicalAcceptance:false}}:{}),...(saved.music&&!['reinterpret_recording','source_developed_recording'].includes(step.operation.kind)?{musicalDevelopment:{stage:saved.music.stage??'linking_music',materialMode:saved.music.preparedMaterial?.binding?.materialMode??(step.operation.scope==='perform_written_part'?'retained_written_part':undefined),musicalContext:saved.music.sources?.musicalSources??[],soundSource:saved.music.sources?.soundSource??null,partId:saved.materialResult?.partId,profileId:saved.materialResult?.profileId,compositionSha256:saved.materialResult?.compositionSha256}}:{}),...(step.operation.kind==='reinterpret_recording'?{reinterpretationDevelopment:semanticDevelopmentSummary(saved),...(saved.action?.scoreCoverage?{scoreCoverage:publicConversationScoreCoverage(saved.action.scoreCoverage)}:{}),...(saved.reinterpretationResult?{reinterpretationResult:clone(saved.reinterpretationResult)}:{})}:{}),limitations:[...(saved.action?.limitations??[]),...sourcePreparationMessages(saved.music?.profile?.constraints?.renderPreparation)],status:saved.acceptance?'kept':saved.status??'planned',actionId:audioPlanStepChildActionId(saved),
    output:visibleSavedStepOutput(saved),arrangementResult:saved.arrangementResult??null,source:stepSourceSummary(step,saved),selectedBy:saved.selection?.selectedBy??null,accepted:Boolean(saved.acceptance),...(saved.acceptance?.clipId?{keptClipId:saved.acceptance.clipId}:{}),blocker:saved.blocker??null};});
  const outputs=steps.filter(step=>step.output).map(step=>({...step.output,operationId:step.id,label:step.label}));
  const finished=record.phase==='completed'||allSavedStepsComplete(record),paused=!finished&&record.phase==='awaiting_choice';
  const continuationSaving=!record.error&&!record.steps?.[record.activeStepId]?.output&&record.continuationResultRecoveries?.some(entry=>entry.receipt.stepId===record.activeStepId);
  const timingAdmittedPending=Boolean(record.sourceTimingDecision&&!record.error&&record.activeStepId&&!record.steps[record.activeStepId]?.action&&!record.steps[record.activeStepId]?.output);
  let status=record.error?.status??(paused?'blocked':finished?'succeeded':record.phase==='admitted'||timingAdmittedPending?'prepared':'running');
  const live=steps.find(step=>step.id===record.activeStepId);
  if(live?.status==='outcome_unknown')status='outcome_unknown';
  const revision=expectedRevision(record), admissionRecovery=await verifiedAdmissionBindingRecovery(record,options),schemaRecovery=await verifiedSchemaRecovery(record,options),budgetRecovery=await verifiedBudgetRecovery(record,options),roleRecovery=await verifiedRoleValidationRecovery(record,options),sourceBindingRecovery=await verifiedSourceBindingRecovery(record,options);
  const planningDiagnostics=audioPlanPlanningDiagnostics(record,Boolean(schemaRecovery||budgetRecovery||roleRecovery||sourceBindingRecovery));
  const childExecution=await observeActiveChildExecution(record,options);
  const durationRecovery=await verifiedChildDurationRecovery(record,options);
  const continuationRecovery=await verifiedContinuationChildRecovery(record,options);
  const nativeResultRecovery=await verifiedNativeResultRecovery(record,options);
  const savedSourceRecovery=await verifiedSavedSourceRecovery(record,options);
  const checkpointReconciliation=await verifiedCheckpointReconciliation(record,options)??await verifiedPendingCheckpoint(record,options);
  const musicalSourceTransition=await observeAudioPlanMusicalSourceTransition(record,options);
  const musicalPublication=await observeAudioPlanMusicalPublication(record,options);
  const reinterpretationRecovery=await observeAudioPlanReinterpretationRecovery(record,options);
  const authoringRateLimitRecovery=await verifiedAuthoringRateLimitRecovery(record,options);
  const musicalRecovery=await observeAudioPlanComposedRecovery(record,{...options,verifyCurrent:r=>verifyCurrent(r,options)})??await verifiedSourcePreservationRecovery(record,options);
  let childTiming=null;
  const activeChild=record.steps?.[record.activeStepId]?.action;
  if(!finished&&!record.pendingKeep&&!record.steps?.[record.activeStepId]?.output&&activeChild?.input?.preparation&&activeChild.input.type==='contextual_part'){
    try{const read=options.readConversationContextualPreparation??(await import('./conversation-contextual-preparation.mjs')).readConversationContextualPreparation;
      const observed=await read(activeChild);childTiming=observed;}catch{}
  }
  // A saved child can finish after this parent's last durable observation.
  // Project that exact current child receipt without mutating either record or
  // granting continuation authority from a status label.
  const childNeedsAttention=Boolean(!finished&&childTiming&&['blocked','failed','cancelled','outcome_unknown'].includes(childTiming.status));
  if(childNeedsAttention){status=childTiming.status==='outcome_unknown'?'outcome_unknown':'blocked';if(live){live.status=status==='outcome_unknown'?'outcome_unknown':'blocked';live.blocker=childTiming.blocker??null;}}
  let bass=null;try{bass=await readBassAuthoringRejection(record,options,{verify:true});}catch{}
  if(bass){status='blocked';if(live)live.status='blocked';}
  let bassAdmittedPending=false;
  if(!record.error&&activeChild&&record.steps[record.activeStepId]?.status==='planned'&&record.bassAuthoringRecoveries?.some(item=>same(item.receipt.newChildId,activeChild.id))){
    try{const read=options.readConversationContextualPreparationReceipt??(await import('./conversation-contextual-preparation.mjs')).readConversationContextualPreparationReceipt;
      bassAdmittedPending=!(await read(activeChild));}catch{}
  }
  if(bassAdmittedPending)status='prepared';
  const rateLimitedPlanning=planningDiagnostics?.providerError?.code==='rate_limit_exceeded'&&planningDiagnostics.status==='rejected';
  const knownPlanningFailure=Boolean(record.error&&['rejected','incomplete','response_retained'].includes(planningDiagnostics?.status));
  if(nativeResultRecovery||reinterpretationRecovery||authoringRateLimitRecovery||continuationRecovery||musicalSourceTransition||musicalRecovery||musicalPublication||savedSourceRecovery||checkpointReconciliation||knownPlanningFailure||durationRecovery||childTiming?.sourceAttachmentRecovery||childTiming?.status==='blocked'&&(childTiming.error?.code==='coproducer_invalid_proposal'||childTiming.transcriptionObservation)){status='blocked';if(live&&childTiming?.error?.code==='coproducer_invalid_proposal')live.status='blocked';}
  const reviewChoice=await observeSourceReviewChoice(record,options),reviewProjection=await sourceReviewProjection(record,{...options,verifyCurrent:r=>verifyCurrent(r,options)}),reviewRecovery=await observeSourceReviewRecovery(record,{...options,verifyCurrent:r=>verifyCurrent(r,options)});
  const soundProjection=sourceSoundProjection(record),soundCandidate=soundProjection.sourceSoundRecovery?.candidate,soundChoice=await observeSourceSoundChoice(record,options),soundRecovery=await observeSourceSoundCandidateRecovery(record,{...options,verifyCurrent:r=>verifyCurrent(r,options)});
  if(soundChoice?.currentMatchesCheckpoint===true){const s=record.pendingSoundSelection.selection;soundProjection.sourceSoundChoices.push({candidateId:s.candidateId,rejectionSha256:s.authorization.rejectionSha256,baseRevisionId:s.baseRevisionId,scopeStepIds:clone(s.scopeStepIds),choiceSha256:s.selectionSha256,publishedRevisionId:soundChoice.publishedRevisionId});}
  if(record.pendingSoundSelection&&soundChoice?.currentMatchesCheckpoint!==false||soundCandidate&&['prepared','running'].includes(soundCandidate.status))status='running';
  if(soundCandidate?.status==='outcome_unknown')status='outcome_unknown';
  if(soundRecovery)status='blocked';
  if(soundChoice?.currentMatchesCheckpoint===false||record.sourceSoundCandidates?.at(-1)?.revisionBlocker)status='blocked';
  if(reviewChoice?.currentMatchesCheckpoint===true){const c=record.pendingSourceReviewChoice.explicitChoice;reviewProjection.sourceSoundPreviewChoices.push({requestId:c.requestId,previewId:c.previewId,baseRevisionId:c.baseRevisionId,scopeStepIds:clone(c.scopeStepIds),choiceSha256:c.choiceSha256,publishedRevisionId:reviewChoice.publishedRevisionId});}
  const reviewPreview=reviewProjection.sourceSoundReview?.preview;
  if(reviewPreview&&!soundCandidate?.status?.match(/^(prepared|running|outcome_unknown)$/))status=['prepared','running'].includes(reviewPreview.status)?'running':reviewPreview.status==='outcome_unknown'?'outcome_unknown':'blocked';
  if(reviewRecovery||reviewChoice?.currentMatchesCheckpoint===false)status='blocked';
  if(record.pendingSourceReviewChoice&&reviewChoice?.currentMatchesCheckpoint!==false)status=reviewRecovery?'blocked':'running';
  const {confirmSourceSoundWakeReceipts}=await import('./audio-plan-sound-replacement.mjs');await confirmSourceSoundWakeReceipts(record,reviewProjection,options);await confirmSourceSoundWakeReceipts(record,soundProjection,options);
  const terminalListenerFailure = status === 'outcome_unknown' ? await observeAudioPlanTerminalListenerFailure(record, {
    ...options, verifyAuthority: value => verifyAuthority(value, options), readRecord: async () => (await storeFor(options).read(action))?.value,
    isLocallyActive: () => inflight.has(action.id)
  }) : null;
  const terminalListenerMessage = 'This saved source-listening attempt ended before its native audio request was sent. Earlier completed work and all evidence are retained. This request cannot continue or retry; you can submit a separate new request.';
  if (terminalListenerFailure) { status = 'blocked'; if (live) { live.status = 'blocked'; live.blocker = terminalListenerMessage; } }
  return {...reviewProjection,...(reviewRecovery?{sourceReviewPreviewRecovery:reviewRecovery}:{}),...soundProjection,...(soundRecovery?{sourceSoundCandidateRecovery:soundRecovery}:{}),audioPlanId:action.id,executionPolicy:record.immutable.admission.executionPolicy,stage:finished?'completed':reinterpretationRecovery?'reinterpretation_checkpoint_reconciliation':musicalSourceTransition?'musical_source_reconciliation':musicalPublication?'musical_checkpoint_reconciliation':checkpointReconciliation?'checkpoint_reconciliation':continuationSaving?'saving_step':record.phase,status,steps,activeStepId:finished?null:record.activeStepId,
    completedSteps:steps.filter(step=>['draft_saved','kept'].includes(step.status)).length,totalSteps:steps.length,
    materialRevisionId:(reinterpretationRecovery?.publication?.publishedRevisionId??reinterpretationRecovery?.checkpoint?.publishedRevisionId)??(reviewChoice?.currentMatchesCheckpoint===true?reviewChoice.publishedRevisionId:null)??(soundChoice?.currentMatchesCheckpoint===true?soundChoice.publishedRevisionId:null)??musicalSourceTransition?.publishedRevisionId??musicalPublication?.publication?.publishedRevisionId??checkpointReconciliation?.publication?.publishedRevisionId??(childTiming?.sourceAttachmentRecovery?childTiming.revisionTransition.afterRevisionId:record.checkpoint?revision.id:null),keepBaseRevisionId:(reinterpretationRecovery?.publication?.publishedRevisionId??reinterpretationRecovery?.checkpoint?.publishedRevisionId)??(reviewChoice?.currentMatchesCheckpoint===true?reviewChoice.publishedRevisionId:null)??(soundChoice?.currentMatchesCheckpoint===true?soundChoice.publishedRevisionId:null)??musicalSourceTransition?.publishedRevisionId??musicalPublication?.publication?.publishedRevisionId??checkpointReconciliation?.publication?.publishedRevisionId??(childTiming?.sourceAttachmentRecovery?childTiming.revisionTransition.afterRevisionId:revision.id),
    canContinue:Boolean(reviewRecovery)||!reviewPreview&&(Boolean(soundRecovery)||!record.pendingSoundSelection&&!soundProjection.sourceSoundRecovery&&!finished&&!bass&&!record.pendingKeep&&(!record.error&&(paused||record.phase==='admitted'||timingAdmittedPending||bassAdmittedPending)||record.error?.canContinue===true||admissionRecovery||Boolean(nativeResultRecovery||reinterpretationRecovery||authoringRateLimitRecovery||continuationRecovery||schemaRecovery||budgetRecovery||roleRecovery||sourceBindingRecovery||durationRecovery||savedSourceRecovery||checkpointReconciliation||musicalPublication||musicalRecovery||musicalSourceTransition||childTiming?.sourceAttachmentRecovery))),
    ...(childNeedsAttention&&childTiming.error?{error:clone(childTiming.error)}:record.error?{error:{code:record.error.code,message:record.error.message}}:{}),
    ...(planningDiagnostics?{planningDiagnostics}:{}),
    ...(record.error?.sourceStyleBudget?{sourceStyleBudget:clone(record.error.sourceStyleBudget)}:{}),
    ...(bass?{bassAuthoringRejection:bass.rejection}:{}),
    bassAuthoringRecoveries:(record.bassAuthoringRecoveries??[]).map(item=>item.receipt),
    ...(record.bassAuthoringRecoveries?.length?{bassAuthoringRecovery:record.bassAuthoringRecoveries.at(-1).receipt}:{}),
    ...(childExecution?{childExecution}:{}),...(musicalRecovery?{musicalRecovery}:{}),
    ...(authoringRateLimitRecovery?{authoringRateLimitRecovery}:{}),
    ...(continuationRecovery?{continuationResultRecovery:continuationRecovery}:{}),
    ...(nativeResultRecovery?{nativeResultRecovery}:{}),
    ...(record.sourceTimingDecision?{sourceTimingChoice:{baseRevisionId:record.sourceTimingDecision.proof.baseRevisionId,previewSha256:record.sourceTimingDecision.proof.previewSha256,timingBasis:'fit_requested_tempo',scopeStepIds:record.sourceTimingDecision.proof.scope.map(item=>item.stepId),accepted:true}}:{}),
    ...(record.error?.conditioningDiagnostics?{conditioningDiagnostics:record.error.conditioningDiagnostics}:{}),
    ...(childTiming?{transcriptionObservation:childTiming.transcriptionObservation,sourceEvidence:childTiming.sourceEvidence,tempoConflict:childTiming.tempoConflict,conditioningDiagnostics:childTiming.conditioningDiagnostics??record.error?.conditioningDiagnostics,
      sourceTimingAvailable:childTiming.status==='blocked'&&childTiming.partGenerationDispatchedByPreparation===false&&['contextual_part_tempo_changed','contextual_part_timing_mapping_required'].includes(childTiming.error?.code)}:{}),
    blocker:nativeResultRecovery?'The generated recording is saved. Continue to verify and finish saving that exact audio in this Song. No new generation or financial settlement will run.':musicalRecovery?.kind===SOURCE_PRESERVATION_RECOVERY_KIND?'The original recording remains protected. Continue to use the same saved musical plan with its preservation statement kept as advisory guidance, not a claim of exact source notes. Source interpretation and completed planning will not repeat.':sourceBindingRecovery?'The completed planner response is saved. Continue to bind its declared recording and exact region to the same saved step, without asking the planner again. Then the original audition can proceed.':authoringRateLimitRecovery?.kind===AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND?'The composer hit its token rate limit. The complete source analysis and failed attempt are saved. After capacity is available, Continue can send one new financially admitted attempt with the same full musical request.':authoringRateLimitRecovery?'The previous authoring request received a complete rate-limit failure. Continue once to send a smaller, reference-projected successor under fresh financial admission. The failed attempt and source evidence remain saved.':reinterpretationRecovery?'The exact source interpretation or alternative is saved. Continue to adopt that checkpoint and resume the same step.':continuationRecovery?'The generated extension is saved. Continue to verify and finish saving that same audio in this Plan. No new generation will run.':musicalRecovery?.kind==='predecessor_preparation'?'Listening stopped during audio preparation before a request was sent. Continue to prepare the same source and send its first listening request under the existing allowance.':musicalRecovery?.kind==='predecessor_listening'?'The same predecessor listening evidence is retained. Continue to reconcile that exact response and resume this saved step; no listening request is repeated.':reviewRecovery?.kind==='performance_admission'||musicalRecovery?.kind==='performance_admission'?'The written part is saved. Continue creates its first recording with the chosen sound and uses rendering resources. Earlier recordings and completed writing stay saved.':reviewRecovery?.motifMetadataCorrection||musicalRecovery?.receipt?.version==='audio-plan-motif-metadata-recovery-v1'?'The written notes and source responses are saved. Continue to make one bounded composer request to correct recurring-idea labels, then validate the same music before performance.':soundRecovery?'The same replacement sound has a saved outcome. Continue to reconcile that exact candidate without generating another.':soundChoice?.currentMatchesCheckpoint===false?'The selected sound was saved in an earlier revision. A newer Song edit is preserved; this choice cannot be rebased automatically.':record.pendingSoundSelection?'The explicit sound choice is being saved and reconciled against its exact Song revision.':musicalSourceTransition?'The exact existing source interpretation is saved. Continue to connect that checkpoint to this same musical step.':musicalRecovery?.receipt?.version==='audio-plan-request-budget-recovery-v1'?'The complete musical request was stopped locally before dispatch. Continue once to send that same request under the corrected input policy; completed musical stages stay saved.':musicalRecovery?'The same saved musical work has a retained result to reconcile. Continue without replacing its authoring, source analysis or recording.':musicalPublication?'The shared musical material is saved. Continue to adopt that exact checkpoint and perform the written part with its chosen sound.':savedSourceRecovery?'The full saved recording and requested placement range are verified. Continue this saved Plan using that exact source; its existing excerpt and recordings remain unchanged.':checkpointReconciliation?'This arrangement checkpoint is already saved and still matches the current Song. Continue to reconcile its older stale warning and advance the saved Plan; no placement or recording is repeated.':durationRecovery?.kind==='ready_source'?'The exact source interpretation is saved and authoring has not started. Continue the saved step without another transcription.':durationRecovery?.kind==='contextual_receipt'?'The exact saved contextual step has a confirmed prepared or completed receipt. Continue to adopt that same work; no authoring is repeated.':durationRecovery?.kind==='mix_receipt'?'The exact saved mix request can be reconciled. Continue to adopt its retained result or finish its original admission; no replacement render is submitted.':durationRecovery?.kind==='separation_receipt'?'The exact extracted-part receipt is saved. Continue to recover that same audio and release its completed job; no separation is repeated.':childTiming?.sourceAttachmentRecovery?childTiming.blocker:durationRecovery?.kind==='transcription_reconnect'&&['failed','cancelled'].includes(durationRecovery.receipt.status)?'The saved source-analysis job ended without usable notation. Continue only to reconcile its terminal receipt; no inference is repeated.':durationRecovery?.kind==='transcription_reconnect'?'The existing source-analysis attempt is available. Continue to reconnect to that same job or saved result; no new transcription is started.':durationRecovery?.kind==='bass_validation'?'The completed bass response passes the exact source, notation and content checks. Continue to use this same saved response and generate the bass; no new composer request is needed.':durationRecovery?'The exact source exceeded the former duration policy before transcription started. Continue to prepare the same saved source under the corrected bound; no recording is regenerated.':roleRecovery?'The completed planner response is saved. Its drum and bass descriptions now match the supported machine roles. Continue to reuse that response without asking the planner again.':budgetRecovery?.kind==='corrected_planner_input_envelope'?'The complete planning request was stopped locally before it was sent. Continue once with that exact unchanged request under the corrected input policy. The original rejection remains saved.':budgetRecovery?.kind==='corrected_planner_output_budget'?'The planner exhausted its output budget before finishing the Plan. Continue once with the same complete request and a larger output budget and the same maximum reasoning setting. The original response remains saved.':budgetRecovery?'The planning service rejected the earlier token reservation at its rate limit before creating a Plan. Continue once to send the corrected, bounded planning request. The original rejection stays saved.':schemaRecovery?'The planner rejected the earlier response format before creating a plan. A corrected format is available. Continue the same saved request to make one new planning attempt.':rateLimitedPlanning?'The planner returned a confirmed token-rate rejection. This saved attempt is blocked; no further planning request is authorized by repeating Continue.':knownPlanningFailure?'The planner returned a confirmed failure. Its saved support details identify the response; no request was repeated.':admissionRecovery?'The original saved request and unchanged Song are verified. Planning has not started. Continue to resume this same request.':(childNeedsAttention?childTiming.blocker:null)??record.error?.message??(paused?'This draft is saved. Listen, then use it to continue, or keep it explicitly.':null),
    ...(outputs.length?{outputs,output:outputs.at(-1)}:{}),accepted:false,
    ...nativeResultRecoveryProjection(record),
    ...(terminalListenerFailure ? { canContinue: false, blocker: terminalListenerMessage, nativeListenerOutcome: 'not_dispatched', terminalListenerFailure } : {})};
}
async function publishCheckpoint(action,record,options,stepUpdate=null) {
  try{return await publishCheckpointOwned(action,record,options,stepUpdate);}catch(error){throw bindCheckpointFailure(error,record);}
}
async function publishCheckpointOwned(action,record,options,stepUpdate=null) {
  const store=storeFor(options),tools=await import('./plan-audio-step-publication.mjs');
  const proposed={expectedRevision:expectedRevision(record),stepUpdate:clone(stepUpdate),previousTransition:record.checkpoint?.transition??null};
  if(!record.pendingPublication)record=await store.update(action,value=>{
    if(hash(value)!==hash(record))fail('audio_plan_in_progress','The checkpoint changed before publication admission.');
    if(value.pendingPublication)fail('audio_plan_in_progress','Another worker already armed this checkpoint. Observe its result.');
    if(hash(expectedRevision(value))!==hash(proposed.expectedRevision))fail('audio_plan_checkpoint_changed','Another step changed the checkpoint.');
    value.pendingPublication={...proposed,inputSha256:hash(proposed)};
  });
  const pending=record.pendingPublication;
  if(pending.inputSha256!==hash({expectedRevision:pending.expectedRevision,stepUpdate:pending.stepUpdate,previousTransition:pending.previousTransition}))fail('audio_plan_checkpoint_changed','The pending checkpoint inputs changed.');
  let publication,reconciliationRecordSha256=null;
  if(options.reconcileCheckpointOnly===true){const proof=await verifiedPendingCheckpoint(record,options);if(!proof)fail('audio_plan_in_progress','The committed checkpoint needs a fresh exact observation.');publication=proof.publication;reconciliationRecordSha256=proof.recordSha256;}
  try{publication??=await (options.publishAudioPlanCheckpoint??tools.publishAudioPlanCheckpoint)({action,admission:record.immutable.admission,sourceUseResolution:record.sourceUseResolution,plan:record.plan,
    expectedRevision:pending.expectedRevision,stepUpdate:pending.stepUpdate,previousTransition:pending.previousTransition});
    if(publication.currentMatchesCheckpoint===false)fail('audio_plan_checkpoint_stale','This exact sound checkpoint is in history; a newer edit was not overwritten.');
  }catch(error){throw bindCheckpointFailure(error,record);}
  const adopted=await store.update(action,value=>{
    if(checkpointProgressHash(value)!==checkpointProgressHash(record))fail('audio_plan_in_progress','The pending checkpoint progress changed during publication.');
    if(reconciliationRecordSha256&&hash(value)!==reconciliationRecordSha256)fail('audio_plan_in_progress','The exact pending checkpoint changed during reconciliation.');
    if(!value.pendingPublication){if(same(value.checkpoint?.publishedRevisionId,publication.publishedRevisionId))fail('audio_plan_in_progress','Another worker already adopted this checkpoint. Observe its result.');fail('audio_plan_checkpoint_changed','The pending publication disappeared.');}
    if(value.pendingPublication.inputSha256!==pending.inputSha256)fail('audio_plan_checkpoint_changed','Another checkpoint owns publication.');
    value.publications.push({publishedRevisionId:publication.publishedRevisionId,transition:clone(publication.transition)});value.checkpoint=clone(publication);
    const update=pending.stepUpdate;
    if(update){const canonical=publication.plan.publishedRevision.document.audioPlan.stepStates.find(item=>item.stepId===update.stepId),saved=value.steps[update.stepId];
      saved.status=canonical.status;if(update.keepAuthorization)saved.keepAuthorization=clone(update.keepAuthorization);saved.selection=clone(canonical.selection);saved.acceptance=clone(canonical.acceptance);
      if(canonical.arrangementResult)saved.arrangementResult=clone(canonical.arrangementResult);
    }
    delete value.pendingPublication;
  });
  const failure=adopted.error?.checkpointFailure;
  if(staleCheckpointCodes.has(adopted.error?.code)&&failure?.pendingPublicationSha256===pending.inputSha256
    &&same(failure.expectedRevisionId,pending.expectedRevision.id)&&failure.expectedDocumentSha256===hash(pending.expectedRevision.document))
    return reconcileCheckpointError(action,adopted,options,'completed_publication_observation');
  return adopted;
}
async function resolveSource(record,step,options){
  if(step.source.kind==='none')return null;
  if(step.source.kind==='step_output'){
    const saved=record.steps[step.source.stepId];if(!saved?.output||!saved.selection||!saved.sourceBinding)fail('audio_plan_dependency_pending','The requested source step has no selected saved audio yet.');
    return clone(saved.sourceBinding);
  }
  let source=await (options.getSongAudioRegionSource??getSongAudioRegionSource)(record.songId,step.source.assetId);
  const admitted=record.immutable.audioContext,kept=(admitted?.keptRecordings??[]).find(item=>same(item.assetId,step.source.assetId));
  const fullSource=(admitted?.sources??[]).find(item=>same(item.id,step.source.assetId));
  if(!source&&!fullSource&&kept?.takeId&&!options.sourceObservationOnly){
    await (options.addSavedTakeAudioSource??(await import('./audio-api.mjs')).addSavedTakeAudioSource)({songId:record.songId,takeId:kept.takeId});
    source=await (options.getSongAudioRegionSource??getSongAudioRegionSource)(record.songId,step.source.assetId);
  }
  if(!source?.asset?.sha256)fail('audio_plan_source_missing','The requested recording is not registered to this Song.');
  const workbench=await (options.listAudioWorkbench??listAudioWorkbench)(record.songId);
  const region=step.source.regionId?(workbench.regions??[]).find(item=>same(item.id,step.source.regionId)&&same(item.sourceAssetId,step.source.assetId)):null;
  if(step.source.regionId&&!region)fail('audio_plan_source_changed','The exact selected audio region is unavailable.');
  const bound=fullSource??(kept?{sha256:kept.sha256,sampleRateHz:kept.sampleRateHz,sampleCount:null}:null);
  const boundRegion=step.source.regionId?(admitted?.regions??[]).find(item=>same(item.id,step.source.regionId)):null;
  if(!bound||bound.sha256!==source.asset.sha256||bound.sampleRateHz!==source.decodeSampleRateHz||bound.sampleCount!==null&&bound.sampleCount!==source.sampleCount
      ||step.source.regionId&&(!boundRegion||hash({startSample:region.startSample,endSample:region.endSample,sampleRateHz:region.sampleRateHz})!==hash({startSample:boundRegion.startSample,endSample:boundRegion.endSample,sampleRateHz:boundRegion.sampleRateHz})))fail('audio_plan_source_changed','The saved input no longer matches its admitted hash and decoded selection.');
  const asset=await (options.getAsset??(await import('./repository.mjs')).getAsset)(step.source.assetId);
  if(!asset||asset.sha256!==source.asset.sha256)fail('audio_plan_source_changed','The source asset provenance no longer matches its registered bytes.');
  if(!fullSource&&kept&&!region&&(kept.startSample!==0||kept.endSample!==source.sampleCount))fail('audio_plan_source_range_required','Select the exact kept excerpt as an audio region before using it; its range will not expand silently.');
  return {assetId:step.source.assetId,sha256:source.asset.sha256,sampleRateHz:source.decodeSampleRateHz,sampleCount:source.sampleCount,
    startSample:region?.startSample??0,endSample:region?.endSample??source.sampleCount,takeId:fullSource?null:kept?.takeId??null,regionId:region?.id??null,sourceKind:source.role==='estimated_stem'?'estimated_stem':asset.metadata?.role==='generated_audio'||!fullSource&&kept?.takeId?'generated_audio':'source'};
}
// This exact historical collision is a local pre-placement rejection. The
// current full catalog identity and explicit editorial range are verified again;
// no planner, child job, source registration or publication is invoked by GET.
async function verifiedSavedSourceRecovery(record,options) {
  try {
    const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=record.steps?.[record.activeStepId];
    if(record.error?.code!=='audio_plan_source_range_required'||record.error.status!=='blocked'||record.error.canContinue!==false
      ||record.phase!=='generating_step'||record.pendingPublication||record.pendingKeep
      ||step?.operation.kind!=='arrange_recording'||step.operation.command!=='place'
      ||step.source.kind!=='saved_audio'||step.source.regionId!==null
      ||saved?.status!=='planned'||Object.keys(saved).some(key=>key!=='status'))return null;
    const context=record.immutable.audioContext,full=(context?.sources??[]).find(item=>same(item.id,step.source.assetId));
    const kept=(context?.keptRecordings??[]).filter(item=>same(item.assetId,step.source.assetId));
    if(!full||!kept.length||kept[0].startSample===0&&kept[0].endSample===full.sampleCount)return null;
    validateAudioPlanProposal(record.plan,{admission:record.immutable.admission,sourceUseResolution:record.sourceUseResolution,sourceDocument:record.immutable.admission.sourceDocument,audioContext:context});
    const revision=await verifyCurrent(record,options),source=await resolveSource(record,step,{...options,sourceObservationOnly:true});
    const {compileAudioPlanArrangementStep}=await import('./audio-plan-arrangement.mjs');
    const compiled=compileAudioPlanArrangementStep({step,actionId:record.id,revision,resolvedSource:source});
    return {version:'audio-plan-saved-source-recovery-v1',recordSha256:hash(record),planId:record.id,planSha256:record.planSha256,
      actionSha256:record.actionSha256,stepId:step.id,stepSha256:hash(step),priorStep:clone(saved),priorError:clone(record.error),
      revisionId:revision.id,documentSha256:hash(revision.document),fullSource:clone(full),keptEvidenceSha256:hash(kept),
      resolvedSource:source,compiledOperationsSha256:hash(compiled.operations),providerDispatchAllowed:false};
  } catch {return null;}
}
async function retainOutput(action,record,step,output,options){
  const tools=await import('./audio-plan-source.mjs');
  const saved=record.steps[step.id];
  // Performed audio already carries its exact stable output identity, including
  // selected source previews. Never replace it with an unrelated action ID.
  output={...clone(output),childActionId:output.sourceKind==='performed_audio'?output.childActionId:audioPlanStepChildActionId(saved)??output.childActionId};
  audioPlanStepChildActionId({...saved,output});
  const rawOutput=clone(output);
  const retained=await (options.retainAudioPlanSource??tools.retainAudioPlanSource)({songId:record.songId,planId:action.id,output,step});
  const source=retained.resolvedSource;
  output={...output,...retained.output};
  return storeFor(options).update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The output checkpoint advanced concurrently.');const saved=value.steps[step.id];if(saved.output){if(hash(saved.output)!==hash(output)||hash(saved.sourceBinding)!==hash(source))fail('audio_plan_output_changed','The sound step already contains a different saved output.');return false;}if(hash(value)!==hash(record))fail('audio_plan_in_progress','The output checkpoint advanced concurrently.');
    saved.rawOutput=rawOutput;saved.rawOutputSha256=hash(rawOutput);saved.output=clone(output);saved.outputSha256=hash(output);saved.childActionId=output.childActionId;saved.sourceBinding=clone(source);saved.sourceBindingSha256=hash(source);saved.status='audition_ready';});
}

async function prepareChild(action,record,step,options){
  const revision=await verifyCurrent(record,options),source=await resolveSource(record,step,options);
  const [workbench,references]=await Promise.all([(options.listAudioWorkbench??listAudioWorkbench)(record.songId),(options.references??listMusicReferences)(record.songId)]);
  const raw={...clone(step.operation),...(source?{sourceAssetId:source.assetId,sourceRegionId:source.regionId}: {})};
  const timing=record.sourceTimingDecision?.proof.scope.some(item=>item.stepId===step.id)?record.sourceTimingDecision:null;
  if(timing)raw.contextReferenceId=timing.proof.referenceId;
  if(timing&&(timing.proof.planId!==record.id||timing.proof.planSha256!==record.planSha256))fail('audio_plan_timing_scope_changed','The saved timing decision belongs to a different Plan.');
  if(timing&&timing.proof.scope.find(item=>item.stepId===step.id)?.operationSha256!==hash(step.operation))fail('audio_plan_timing_scope_changed','The timing decision does not authorize a changed operation.');
  const childId=timing?stableUuid(`audio-plan-timing-child:${timing.proof.childId}:${step.id}:${timing.decisionSha256}`):stableUuid(`audio-plan-child-request:${action.id}:${record.planSha256}:${step.id}:${revision.id.toLowerCase()}`);
  const childRequest=buildAudioPlanChildRequest({step,request:record.immutable.request,source,songId:record.songId,baseRevisionId:revision.id,childId});
  const context=childRequest.context;
  const child=compileConversationAudioAction({raw,song:record.immutable.song,revision,request:childRequest,requestMessageId:childId,
    audioContext:conversationAudioContext(workbench,revision.document,context,references,record.songId),references,
    scoreRealizationContext:null,
    timingConditioning:timing?{proof:timing.proof,derived:timing.derived,decisionSha256:timing.decisionSha256,stepId:step.id}:null,
    audioPlanStepContext:{plan:record.plan,planId:action.id,stepId:step.id,planSha256:record.planSha256,authoritySha256:record.immutable.admission.authority.authoritySha256,operationSha256:hash(step.operation),originalRequest:clone(record.immutable.request)}});
  child.audioPlanParentId=action.id;child.audioPlanStepId=step.id;child.createdAt=action.createdAt;
  bindSourceUseDispatch({record,step,action:child});
  delete child.contentSha256;child.contentSha256=hash(child);
  return storeFor(options).update(action,value=>{
    if(hash(value)!==hash(record))fail('audio_plan_in_progress','The child checkpoint advanced concurrently.');
    if((value.sourceTimingDecision?.decisionSha256??null)!==(record.sourceTimingDecision?.decisionSha256??null)||hash(value.bassAuthoringRecoveries??[])!==hash(record.bassAuthoringRecoveries??[]))fail('audio_plan_in_progress','A newer timing decision owns this child.');
    const saved=value.steps[step.id]??={};
    if(saved.action){if(hash(saved.action)!==hash(child))fail('audio_plan_child_changed','This step already has different exact audio inputs.');return false;}
    saved.action=child;saved.actionSha256=hash(child);saved.childActionId=child.id;saved.status='running';
    if(source){saved.inputSource=source;saved.inputSourceSha256=hash(source);}value.phase='generating_step';value.activeStepId=step.id;});
}
async function runMix(action,record,step,options){
  const store=storeFor(options),service=options.audioPlanMixService??(mixService??=createArrangementRenderService());
  let saved=record.steps[step.id];
  if(!saved.mixRequest){
    const revision=await verifyCurrent(record,options),ownerKey=record.immutable.executionIdentity?.subject;
    if(!ownerKey)fail('audio_plan_identity_missing','The original authenticated owner identity is required to render this saved mix.');
    const idempotencyKey=`audio-plan-mix:${action.id}:${step.id}:${record.planSha256}`;
    const attemptId=stableUuid(`arrangement-render:${ownerKey}:${record.songId}:${idempotencyKey}`);
    record=await store.update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The mix checkpoint advanced concurrently.');const current=value.steps[step.id];if(current.mixRequest)fail('audio_plan_in_progress','Another worker already admitted this saved mix.');
      current.childActionId=attemptId;current.mixRequest={ownerKey,songId:record.songId,planRevisionId:revision.id,idempotencyKey,attemptId,arrangementSha256:hash(revision.document.arrangement)};current.status='running';value.phase='generating_step';});
    saved=record.steps[step.id];
  }
  const {arrangementSha256,...request}=saved.mixRequest,key={ownerKey:request.ownerKey,songId:request.songId,attemptId:request.attemptId};
  let observed=await service.status(key);
  if(!observed){await verifyCurrent(record,options);observed=await service.admit(request);}
  if(observed?.status==='admission_pending'){if(options.explicitContinue){await verifyCurrent(record,options);observed=await service.recover(key);}else return {record,state:{...observed,status:'blocked',canContinue:true,error:{code:'audio_plan_mix_admission_pending'},blocker:'The saved mix admission needs reconciliation. Continue the same render identity; no replacement render will be submitted.'}};}
  if(observed?.status!=='completed'&&!['unaccepted','cancelled'].includes(observed?.status)&&!observed?.cancelRequested&&observed?.technicalStatus==='output_saved'&&observed.retainedOutput?.assetId&&same(observed.retainedOutput.planRevisionId,request.planRevisionId)){
    if(options.explicitContinue){await verifyCurrent(record,options);observed=await service.recover(key);}
    else return {record,state:{...observed,status:'blocked',canContinue:true,error:{code:'audio_plan_mix_output_saved'},blocker:'The exact mix output is saved. Continue to recover its registration and publication; the render will not be repeated.'}};
  }
  if(observed?.status!=='completed')return {record,state:observed?.technicalStatus==='outcome_unknown'?{...observed,status:'outcome_unknown',blocker:'The saved mix job has an uncertain execution outcome; no render was repeated.'}:observed?.status==='unaccepted'?{...observed,status:'blocked',canContinue:false,blocker:'The mix artifact is retained but did not pass its publication checks.'}:observed};
  const render=observed.render,asset=render?.asset;
  if(!asset?.id||!asset.sha256||!same(render.planRevisionId,request.planRevisionId)||!Number.isSafeInteger(render.decodedSampleCount))fail('audio_plan_mix_unconfirmed','The mix has no matching registered audio receipt yet.');
  const output={sourceKind:'arrangement_mix',assetId:asset.id,sha256:asset.sha256,takeIds:[],contentUrl:asset.contentUrl??`/control/v1/assets/${asset.id}/content`,
    sampleRateHz:render.sampleRateHz,decodedSampleCount:render.decodedSampleCount,channels:render.channels,byteCount:asset.byteCount,
    render:{id:render.id??render.arrangementRenderId,planRevisionId:render.planRevisionId,arrangementId:render.arrangementId,arrangementSha256}};
  record=await retainOutput(action,record,step,output,options);return {record,state:{status:'succeeded',output}};
}
async function reconcileSourceAttachment(action,record,options){
  try{return await reconcileSourceAttachmentOwned(action,record,options);}catch(error){throw bindCheckpointFailure(error,record);}
}
async function reconcileSourceAttachmentOwned(action,record,options){
  const step=record.plan?.steps.find(item=>item.id===record.activeStepId),saved=step&&record.steps[step.id];
  if(!saved?.action?.input?.preparation)return record;
  const isContinuation=saved.action.input.type==='continuation';
  const readPreparation=isContinuation
    ? options.readConversationContinuationPreparation??(await import('./continuation-preparation.mjs')).readConversationContinuationPreparation
    : options.readConversationContextualPreparation??(await import('./conversation-contextual-preparation.mjs')).readConversationContextualPreparation;
  let preparation=await readPreparation(saved.action);
  if(preparation?.stage!=='source_evidence_saved')return record;
  if(preparation.terminalReconciliationRequired){
    if(!options.explicitContinue)return record;
    const dispatch=options.dispatchAudioTranscriptionRoute??(await import('./audio-transcription-api.mjs')).dispatchAudioTranscriptionRoute;
    await dispatch({method:'POST',pathname:`/v1/songs/${record.songId}/audio-transcriptions/${preparation.transcriptionRequestId}/recover`,body:{}});
    preparation=await readPreparation(saved.action);
    if(preparation?.stage!=='source_evidence_saved'||preparation.terminalReconciliationRequired)return record;
  }

  const current=await readPlan(record.songId,options),{adoptAudioPlanSourceTransition}=await import('./plan-audio-step-publication.mjs');
  const transition=await adoptAudioPlanSourceTransition({action,admission:record.immutable.admission,previousTransition:record.checkpoint.transition,
    expectedRevision:current.currentRevision,childAction:saved.action,preparation});
  const old=saved.action, revision=current.currentRevision;
  const requestId=stableUuid(`audio-plan-prepared-child:${action.id}:${step.id}:${revision.id.toLowerCase()}`);
  const successor={...clone(old),id:stableUuid(`conversation-audio-action:${requestId}`),requestMessageId:requestId,
    idempotencyKey:`audio-plan-prepared:${requestId}`,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),
    input:{...clone(old.input),ownerRequest:{...clone(old.input.ownerRequest),baseRevisionId:revision.id,requestKey:`audio-plan-prepared:${requestId}`}}};
  if(successor.input.type==='continuation'&&successor.source){
    const {resolveContinuationPlacement}=await import('./continuation-placement.mjs');
    const placement=resolveContinuationPlacement({songId:record.songId,revision,source:successor.source,
      selectedClipId:old.continuationPlacement?.status==='ready'?old.continuationPlacement.clipId:null});
    if(placement.status==='ambiguous')fail('continuation_anchor_ambiguous',placement.reason);
    successor.continuationPlacement=placement;
    if(placement.status==='ready')successor.timelineStartSeconds=placement.timelineStartSeconds;
  }
  delete successor.contentSha256;successor.contentSha256=hash(successor);
  return storeFor(options).update(action,value=>{
    if(hash(value)!==hash(record))fail('audio_plan_in_progress','The source-attachment checkpoint advanced concurrently.');
    const state=value.steps[step.id];if(state.action.id!==old.id){if(state.action.id===successor.id)return false;fail('audio_plan_child_changed','Source preparation changed concurrently.');}
    if(hash(value.checkpoint.transition)!==hash(record.checkpoint.transition))fail('audio_plan_checkpoint_changed','The source checkpoint changed concurrently.');
    if(value.error){const receipt={childId:old.id,priorError:clone(value.error),priorErrorSha256:hash(value.error),previousTransitionSha256:hash(value.checkpoint.transition),adoptedTransitionSha256:hash(transition)};(value.sourceAttachmentRecoveries??=[]).push({...receipt,sha256:hash(receipt)});}
    (state.childHistory??=[]).push({action:clone(old),actionSha256:hash(old),preparation:clone(preparation),preparationSha256:hash(preparation)});
    state.action=successor;state.actionSha256=hash(successor);state.childActionId=successor.id;state.status='running';state.blocker=null;
    value.checkpoint={plan:{...clone(current),publishedRevision:clone(revision)},publishedRevisionId:revision.id,transition,currentMatchesCheckpoint:true};
    value.error=null;value.phase='generating_step';
  });
}
async function advance(action,options){
  const store=storeFor(options);let record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved sound-making request is missing.');
  record=await ensureAggregateBudgetBinding(action,record,store,options);
  options[executionObservation]?.(hash(record));
  // A queued owner continuation belongs to the checkpoint it actually observed,
  // never whichever step or preview an earlier pass happened to reach later.
  if(options[continuationScope]&&audioPlanContinuationScope(record)!==options[continuationScope])return observeAudioPlan(action,options);
  options=parentOptions(record,options);
  if(options.explicitContinue===true){
    const recovery=await verifiedContinuationChildRecovery(record,options);
    if(recovery){
      // Keep this outside the generic failure journal: rejected validation must
      // not clear/archive an error or write any replacement Plan checkpoint.
      if(recovery.childStatus==='blocked'){
        // /recover validates before CAS; no parent write precedes that call.
        if(record.immutable.executionIdentity?.subject!==options.identity?.subject)
          fail('audio_plan_continue_owner_required','Continue requires the authenticated owner of this exact saved Plan.');
        await verifyCurrent(record,options);
      }else{
        // An already admitted child is only observed, so validate its retained
        // result here before adopting it into the parent error history.
        await preflightAudioPlanContinuationResultRecovery(action,recovery,options);
      }
      const api=await import('./conversation-audio-api.mjs'),child=record.steps[recovery.stepId].action;
      const state=await api.executeConversationAudioAction(child,{...options,explicitContinue:true,expectedContinuationResultRecovery:recovery});
      if(!['queued','running','succeeded','kept'].includes(state.status))return observeAudioPlan(action,options);
      record=await store.update(action,value=>{
        if(hash(value)!==recovery.recordSha256)fail('audio_plan_in_progress','The exact saved extension checkpoint advanced concurrently.');
        const entry={version:'audio-plan-continuation-result-recovery-v1',receipt:clone(recovery),priorError:clone(value.error),priorErrorSha256:hash(value.error),authorization:'explicit_continue',createdAt:new Date().toISOString()};
        (value.continuationResultRecoveries??=[]).push({...entry,sha256:hash(entry)});
        value.error=null;value.steps[recovery.stepId].status='running';value.steps[recovery.stepId].blocker=null;
      });
      // A normal observation wake adopts the existing saved output. This owner
      // grant cannot spill into preparation or new inference for a later step.
      return observeAudioPlan(action,options);
    }
  }
  // A first-dispatch recovery grant belongs only to this advance invocation.
  delete options[preparationRecoveryExecution];
  const timingEpoch=record.sourceTimingDecision?.decisionSha256??null;
  const authoringEpoch=hash((record.bassAuthoringRecoveries??[]).map(item=>item.receipt.authorizationSha256));
  const assertTimingEpoch=value=>{if((value.sourceTimingDecision?.decisionSha256??null)!==timingEpoch||hash((value.bassAuthoringRecoveries??[]).map(item=>item.receipt.authorizationSha256))!==authoringEpoch)fail('audio_plan_in_progress','A newer explicit timing decision owns this step.');};
  // Fence authority/recovery reads before the planning helper is entered too.
  let planningPreambleFence=record.plan?null:hash(record.attempts.planning??null);
  let planningAdoptionPending=false;
  let sourceRecoveryFence=record.error&&record.plan?hash(record):null;
  if(record.phase==='completed'||record.pendingKeep)return observeAudioPlan(action,options);
  try{
    await verifyAuthority(record,options);
    if(record.nativeResultRecovery&&nativeResultRecoveryProjection(record).nativeResultRecoveryIntegrity==='unverified')return observeAudioPlan(action,options);
    // An admitted retained-result import is a persistence-only lane. It is
    // checked before any generic recovery or future paid-step admission.
    if(options.explicitContinue===true&&!record.nativeResultRecovery){
      const proof=await verifiedNativeResultRecovery(record,options);
      if(proof){
        await preflightAudioPlanNativeResultRecovery(action,proof,options);
        const service=await import('./source-development-service.mjs'),child=record.steps[proof.stepId].action;
        const state=await (options.finalizeSourceDevelopmentResultRecovery??service.finalizeSourceDevelopmentResultRecovery)
          ({action:child,parentAction:action,stepId:proof.stepId,finalizeOnly:true,expectedRecovery:proof.retainedResult},
           {...options,verifySourceDevelopmentResultRecoveryCurrent:async current=>{
             if(hash(current)!==proof.recordSha256)fail('audio_plan_continue_changed','The retained result parent advanced before import.');
             const fresh=(await store.read(action))?.value;
             if(!fresh||hash(fresh)!==proof.recordSha256)fail('audio_plan_continue_changed','The retained result parent advanced before import.');
             await verifyCurrent(fresh,options);
           }});
        if(state?.status!=='succeeded'||state.output?.sha256!==proof.retainedResult.audio.sha256
          ||state.output.receiptSha256!==proof.retainedResult.nativeReceiptSha256
          ||state.sourceDevelopmentReceipt?.nativeWireSha256!==proof.retainedResult.nativeWireSha256)
          fail('audio_plan_native_result_recovery_changed','The imported result differs from its verified retained native output.');
        await verifyCurrent(record,options);
        record=await store.update(action,value=>{
          if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','Another worker advanced the exact native-result checkpoint.');
          const recovery={version:'audio-plan-native-result-recovery-v1',status:'saving',receipt:clone(proof),
            priorError:clone(value.error),priorErrorSha256:hash(value.error),authorization:'explicit_continue',
            ownerKeySha256:sha256Hex(options.identity.subject),continuationTarget:clone(options.audioPlanContinueTarget??{activeStepId:proof.stepId,baseRevisionId:proof.baseRevisionId,retainedRecoverySha256:hash(proof)}),
            resumeEpoch:executionEpoch(options),state:clone(state),stateSha256:hash(state),createdAt:new Date().toISOString()};
          value.nativeResultRecovery=recovery;value.nativeResultRecoverySha256=hash(recovery);
          const saved=value.steps[proof.stepId],work=saved.music.sourceDevelopment;
          work.nativeReceipt=clone(state.sourceDevelopmentReceipt);work.nativeReceiptSha256=hash(work.nativeReceipt);
          saved.music.sourceDevelopmentSha256=hash(work);saved.status='running';saved.blocker=null;value.error=null;
        });
        sourceRecoveryFence=null;
      }
    }
    if(record.nativeResultRecovery?.status==='saving'){
      const {step,pending}=assertPendingNativeResultRecovery(record);
      if(record.cancelRequested) return observeAudioPlan(action,options);
      if(record.error){
        if(!options.explicitContinue)return observeAudioPlan(action,options);
        // A lost publication ACK may already own the current revision. Only
        // that exact readback can replace the ordinary current-root check.
        if(record.pendingPublication){
          const publication=record.pendingPublication;
          if(publication.stepUpdate?.stepId!==step.id||hash(publication.stepUpdate.output)!==hash(record.steps[step.id].output)
            ||publication.inputSha256!==hash({expectedRevision:publication.expectedRevision,stepUpdate:publication.stepUpdate,previousTransition:publication.previousTransition}))
            fail('audio_plan_native_result_recovery_changed','The retained result does not own this exact pending publication.');
          // The canonical publisher reconciles its first exact receipt before
          // attempting any append, and refuses a newer Song edit in either case.
        }else await verifyCurrent(record,options);
        const expected=hash(record);record=await store.update(action,value=>{
          if(hash(value)!==expected)fail('audio_plan_in_progress','The native-result persistence checkpoint advanced.');
          (value.nativeResultRecoveryErrors??=[]).push({error:clone(value.error),errorSha256:hash(value.error),authorization:'explicit_continue'});
          value.error=null;
        });sourceRecoveryFence=null;
      }
      if(record.pendingPublication)record=await publishCheckpoint(action,record,options);
      else{
        await verifyCurrent(record,options);
        if(!record.steps[step.id].output)record=await retainOutput(action,record,step,pending.state.output,options);
        const saved=record.steps[step.id];
        if(!['draft_saved','kept'].includes(saved.status)){
          const pause=record.immutable.admission.executionPolicy==='collaborative'||step.pauseAfter;
          record=await publishCheckpoint(action,record,options,{stepId:step.id,status:'draft_saved',output:saved.output,
            selection:pause?null:{selectedBy:'delegated_request',requestMessageId:record.immutable.message.id}});
        }
      }
      const expected=hash(record);record=await store.update(action,value=>{
        if(hash(value)!==expected)fail('audio_plan_in_progress','The saved native-result publication advanced concurrently.');
        assertPendingNativeResultRecovery(value);
        value.nativeResultRecovery.status='saved';value.nativeResultRecovery.publishedRevisionId=expectedRevision(value).id;
        value.nativeResultRecoverySha256=hash(value.nativeResultRecovery);
        if(allSavedStepsComplete(value)){value.phase='completed';value.activeStepId=null;}
        else value.phase='awaiting_choice';
      });
      // Never spend this owner grant on preparation, another step, or another
      // native execution. Any later choice needs its own current target.
      return observeAudioPlan(action,options);
    }
    record=await reconcileAudioPlanSourceDevelopmentTerminal({action,record,store},options);
    if(record.pendingSourceReviewChoice)record=await commitSourceReviewChoice({action,record,store},options);
    const reviewCandidate=record.sourceSoundCandidates?.at(-1);
    if(record.sourceSoundPreviews?.length&&reviewCandidate&&['prepared','running','outcome_unknown'].includes(reviewCandidate.status)){const result=await advanceSourceSoundCandidate({action,record,store,verifyCurrent:r=>verifyCurrent(r,options)},options);record=result.record;return observeAudioPlan(action,options);}
    const preview=record.sourceSoundPreviews?.at(-1);
    if(preview&&preview.authority.stepId===record.activeStepId&&!record.steps[record.activeStepId]?.sourceReviewSelection&&!record.steps[record.activeStepId]?.output){const result=await advanceSourceReviewPreview({action,record,store,verifyCurrent:r=>verifyCurrent(r,options),resolveSource},options);record=result.record;return observeAudioPlan(action,options);}
    if(record.pendingSoundSelection){record=await commitSourceSoundChoice({action,record,store},options);}
    const sound=sourceSoundProjection(record);
    if(sound.sourceSoundRecovery?.candidate){
      const result=await advanceSourceSoundCandidate({action,record,store,verifyCurrent:r=>verifyCurrent(r,options)},options);record=result.record;
      return observeAudioPlan(action,options);
    }
    const beforeMusicalAdoption=hash(record);
    record=await adoptAudioPlanReinterpretationRecovery({action,record,store},options);
    record=await adoptAudioPlanMusicalSource({action,record,store},options);
    record=await adoptAudioPlanMusicalPublication({action,record,store},options);
    if(hash(record)!==beforeMusicalAdoption)sourceRecoveryFence=record.error?hash(record):null;
    if(record.error&&options.explicitContinue){
      const previous=record;
      record=await adoptAudioPlanAuthoringRateLimitRecovery({action,record,store,explicitContinue:true,
        verifyAuthority:value=>verifyAuthority(value,options),verifyCurrent:value=>verifyCurrent(value,options)});
      if(hash(record)!==hash(previous))sourceRecoveryFence=null;
    }
    if(options.explicitContinue){const previous=record;record=await reconcileSourceAttachment(action,record,options);if(record!==previous&&hash(record)!==hash(previous))sourceRecoveryFence=null;}
    if(allSavedStepsComplete(record)){const fingerprint=hash(record);await store.update(action,value=>{if(hash(value)!==fingerprint)fail('audio_plan_in_progress','The completed checkpoint changed.');value.phase='completed';value.activeStepId=null;});return observeAudioPlan(action,options);}
    if(record.error&&record.pendingPublication&&options.explicitContinue){const proof=await verifiedPendingCheckpoint(record,options);if(proof){record=await publishCheckpoint(action,record,{...options,reconcileCheckpointOnly:true});sourceRecoveryFence=record.error?hash(record):null;}}
    if(record.error&&options.explicitContinue){const previous=record;record=await reconcileCheckpointError(action,record,options);if(record!==previous&&hash(record)!==hash(previous))sourceRecoveryFence=null;}
    if(record.error&&options.explicitContinue){
      const recovery=await verifiedSavedSourceRecovery(record,options);
      if(recovery){record=await store.update(action,value=>{
        if(hash(value)!==recovery.recordSha256)fail('audio_plan_in_progress','Another worker advanced the saved source checkpoint.');
        const entry={proof:clone(recovery),authorization:'explicit_continue',createdAt:new Date().toISOString()};
        (value.savedSourceRecoveries??=[]).push({...entry,sha256:hash(entry)});value.error=null;
      });sourceRecoveryFence=null;}
    }
    if(record.error&&options.explicitContinue){
      const proof=await observeAudioPlanComposedRecovery(record,{...options,verifyCurrent:r=>verifyCurrent(r,options)})??await verifiedSourcePreservationRecovery(record,options);
      if(proof){record=await store.update(action,value=>{if(hash(value)!==proof.recordSha256)fail('audio_plan_in_progress','The retained musical work changed.');const body={proof,priorError:clone(value.error),authorization:'explicit_continue'};(value.musicalRecoveries??=[]).push({...body,sha256:hash(body)});if(proof.kind==='source_profile'){const receipt={stage:'profile_saved',profileId:proof.receipt.profileId,definitionSha256:proof.receipt.definitionSha256,sourceProfileAssetId:proof.receipt.sourceProfileAssetId};value.steps[proof.stepId].music.profilePreparation=receipt;value.steps[proof.stepId].music.profilePreparationSha256=hash(receipt);}value.error=null;});sourceRecoveryFence=null;if(proof.kind==='predecessor_preparation')options[preparationRecoveryExecution]=proof.receiptSha256;}
    }
    if(record.error){
      if(!options.explicitContinue)return observeAudioPlan(action,options);
      const admissionRecovery=await verifiedAdmissionBindingRecovery(record,options),schemaRecovery=await verifiedSchemaRecovery(record,options),budgetRecovery=await verifiedBudgetRecovery(record,options),roleRecovery=await verifiedRoleValidationRecovery(record,options),sourceBindingRecovery=await verifiedSourceBindingRecovery(record,options),durationRecovery=await verifiedChildDurationRecovery(record,options);
      if(!record.error.canContinue&&!admissionRecovery&&!schemaRecovery&&!budgetRecovery&&!roleRecovery&&!sourceBindingRecovery&&!durationRecovery)return observeAudioPlan(action,options);
      if(durationRecovery){
        await verifyCurrent(record,options);
        record=await store.update(action,value=>{
          if(hash(value)!==durationRecovery.recordSha256)fail('audio_plan_in_progress','Another worker changed this exact source checkpoint; observe it before continuing.');
          (value[durationRecovery.kind==='ready_source'?'sourceReadyRecoveries':['mix_receipt','separation_receipt','contextual_receipt'].includes(durationRecovery.kind)?'retainedExecutionRecoveries':durationRecovery.kind==='transcription_reconnect'?'transcriptionReconnects':durationRecovery.kind==='bass_validation'?'bassValidationRecoveries':'sourceDurationRecoveries']??=[]).push({receipt:clone(durationRecovery),priorError:clone(value.error),authorization:'explicit_continue',createdAt:new Date().toISOString()});
          value.error=null;
          value.steps[value.activeStepId].status='blocked';
        });
        sourceRecoveryFence=null;
      }
      if(roleRecovery){
        record=await store.update(action,value=>{
          const current=retainedRoleValidationRecovery(value);
          if(!current||hash(current.receipt)!==hash(roleRecovery.receipt))fail('audio_plan_in_progress','Another worker advanced this retained response; observe its saved result.');
          value.planningValidationRecovery={...clone(current.receipt),authorization:'explicit_continue',createdAt:new Date().toISOString()};
          value.planningValidationRecoverySha256=hash(value.planningValidationRecovery);
          value.plan=clone(current.plan);value.planSha256=current.receipt.planSha256;
          for(const step of current.plan.steps)value.steps[step.id]={status:'planned'};
          value.phase='saving_step';value.error=null;
        });
        planningPreambleFence=null;
      }
      if(sourceBindingRecovery){
        record=await store.update(action,value=>{
          const current=retainedSourceBindingRecovery(value);
          if(!current||hash(current.receipt)!==hash(sourceBindingRecovery.receipt))fail('audio_plan_in_progress','Another worker advanced this retained source binding; observe its saved result.');
          value.planningValidationRecovery={...clone(current.receipt),authorization:'explicit_continue',createdAt:new Date().toISOString()};
          value.planningValidationRecoverySha256=hash(value.planningValidationRecovery);
          value.plan=clone(current.plan);value.planSha256=current.receipt.planSha256;
          for(const step of current.plan.steps)value.steps[step.id]={status:'planned',...(current.sourceStyleBudgets[step.id]?{sourceStyleBudget:clone(current.sourceStyleBudgets[step.id]),sourceStyleBudgetSha256:hash(current.sourceStyleBudgets[step.id])}:{})};
          value.phase='saving_step';value.error=null;
        });
        planningPreambleFence=null;
      }
      // Schema recovery keeps its exact failure until planAttempt atomically archives it.
      if(!schemaRecovery&&!budgetRecovery&&!roleRecovery&&!sourceBindingRecovery&&!durationRecovery){
        record=await store.update(action,value=>{
          if(admissionRecovery?!untouchedAdmissionBindingFailure(value):!value.error?.canContinue)fail('audio_plan_recovery_changed','This step no longer permits continuation.');
          value.error=null;
        });
        // Fence later failures against our own committed error-clear transition,
        // not its prior snapshot; concurrent subsequent changes still win.
        if(sourceRecoveryFence)sourceRecoveryFence=hash(record);
      }
    }
    if(!record.plan){
      record=await ensureAudioPlanSourceIntent({action,record,store,verifyCurrent:r=>verifyCurrent(r,options)},options);
      planningAdoptionPending=true;
      const attempt=await planAttempt(action,options);
      planningPreambleFence=hash(attempt);
      if(attempt.completion?.evidence?.status!=='completed'||attempt.completion?.evidence?.outcome==='unknown')fail('audio_plan_outcome_unknown','The plan response has no complete provider evidence.');
      assertAudioPlanResponseVersion(attempt.completion.value,attempt.request);
      record=(await store.read(action)).value;
      const plan=validateAudioPlanProposal(attempt.completion.value,{compile:true,planningRequest:attempt.request,admission:record.immutable.admission,sourceUseResolution:record.sourceUseResolution,sourceDocument:record.immutable.admission.sourceDocument,audioContext:record.immutable.audioContext});
      const sourceStyleBudgets=attempt.request.sourceStyleBudgetVersion===GENERATED_SOURCE_STYLE_BUDGET_VERSION?validateGeneratedSourcePlanStyles(plan):{};
      record=await store.update(action,value=>{
        if(hash(value.attempts.planning??null)!==hash(attempt))fail('audio_plan_in_progress','Another worker advanced this completed response; observe its saved result.');
        if(value.plan){if(hash(value.plan)!==hash(plan))fail('audio_plan_in_progress','Another validated Plan is already saved; observe its result.');return false;}
        value.plan=plan;value.planSha256=hash(plan);for(const step of plan.steps)value.steps[step.id]={status:'planned',...(sourceStyleBudgets[step.id]?{sourceStyleBudget:sourceStyleBudgets[step.id],sourceStyleBudgetSha256:hash(sourceStyleBudgets[step.id])}:{})};value.phase='saving_step';});
      planningAdoptionPending=false;planningPreambleFence=null;
    }
    if(record.pendingPublication)record=await publishCheckpoint(action,record,options);
    if(!record.checkpoint)record=await publishCheckpoint(action,record,options);
    record=await reconcileSourceAttachment(action,record,options);
    if(record.phase==='awaiting_choice'){
      const chosen=record.steps[record.activeStepId];
      if(!options.explicitContinue&&!(chosen?.status==='draft_saved'&&chosen.selection?.selectedBy==='owner_choice'))return observeAudioPlan(action,options);
      const step=record.plan.steps.find(item=>item.id===record.activeStepId),saved=record.steps[step.id],selection=options.audioPlanSelection;
      if(saved.output&&!saved.selection){if(!selection||selection.stepId!==step.id||!same(selection.actionId,audioPlanStepChildActionId(saved)))fail('audio_plan_selection_required','Choose the exact saved draft for this step before continuing.');
        if(saved.status!=='kept')record=await publishCheckpoint(action,record,options,{stepId:step.id,status:'draft_saved',output:saved.output,
          selection:{selectedBy:'owner_choice',requestMessageId:options.selectionNoticeId}});}
      record=await store.update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The selected checkpoint advanced concurrently.');value.phase='step_ready';});
    }
    for(const step of record.plan.steps){
      let saved=record.steps[step.id];
      if(saved.status==='draft_saved'&&saved.output&&!saved.selection){await store.update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The audition checkpoint advanced concurrently.');value.phase='awaiting_choice';value.activeStepId=step.id;});return observeAudioPlan(action,options);}
      if(['draft_saved','kept'].includes(saved.status)&&(!saved.output||saved.selection))continue;
      if(step.dependsOn.some(id=>!['draft_saved','kept'].includes(record.steps[id]?.status)))fail('audio_plan_dependency_pending','A required earlier sound step has not finished saving.');
      if(!saved.output)assertAudioPlanSourceUseAdmission({record,step});
      record=await ensureAggregatePricedOperation(action,record,step,store,options);
      await verifyCurrent(record,options);
      if(record.activeStepId!==step.id||record.phase!=='generating_step')record=await store.update(action,value=>{assertTimingEpoch(value);if(hash(value)!==hash(record))fail('audio_plan_in_progress','The next-step checkpoint advanced concurrently.');value.activeStepId=step.id;value.phase='generating_step';});saved=record.steps[step.id];
      if(step.operation.kind==='blocked')fail('audio_plan_step_unsupported',step.operation.blocker);
      if(step.operation.kind==='arrange_recording'){
        const source=await resolveSource(record,step,options),revision=expectedRevision(record),target=step.operation.targetStepId?record.steps[step.operation.targetStepId]?.arrangementResult?.outputBinding?.clipId:null;
        const {compileAudioPlanArrangementStep}=await import('./audio-plan-arrangement.mjs');
        if(source)record=await store.update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The arrangement checkpoint advanced concurrently.');value.steps[step.id].inputSource=clone(source);value.steps[step.id].inputSourceSha256=hash(source);});
        const compiled=compileAudioPlanArrangementStep({step,actionId:action.id,revision,resolvedSource:source,resolvedTargetClipId:target});
        record=await publishCheckpoint(action,record,options,{stepId:step.id,status:'draft_saved',output:null,selection:null,arrangementOperations:compiled.operations,arrangementInput:{resolvedSource:source,resolvedTargetClipId:target}});

      }else{
        let state;
        // Resume a retained output at publication, without revisiting generation
        // or admitting a performance after a lost checkpoint acknowledgement.
        if(saved.output)state={status:'succeeded',output:saved.output};
        else if(step.operation.kind==='render_arrangement')({record,state}=await runMix(action,record,step,options));
        else if(step.operation.kind==='source_developed_recording')({record,state}=await advanceAudioPlanSourceDevelopment({action,record,step,store,verifyCurrent:r=>verifyCurrent(r,options)},options));
        else if(step.operation.kind==='reinterpret_recording')({record,state}=await advanceAudioPlanReinterpretation({action,record,step,store,verifyCurrent:r=>verifyCurrent(r,options),resolveSource},options));
        else if(step.operation.kind==='perform_composed_part')({record,state}=await advanceAudioPlanComposedPart({action,record,step,store,verifyCurrent:r=>verifyCurrent(r,options),resolveSource},options));
        else{
          if(!saved.action)record=await prepareChild(action,record,step,options);
          saved=record.steps[step.id];const api=await import('./conversation-audio-api.mjs');
          state=await api.observeConversationAudioAction(saved.action,options);
          if(state.status==='prepared'||state.canContinue===true&&!unknown.has(state.status))state=await api.executeConversationAudioAction(saved.action,options);
        }
        if(state?.stage==='source_evidence_saved'){await reconcileSourceAttachment(action,record,options);return observeAudioPlan(action,options);}
        if(!['succeeded','kept','completed'].includes(state?.status)||!state.output){
          const terminal=['blocked','failed','cancelled'].includes(state?.status)||unknown.has(state?.status);
          record=await store.update(action,value=>{assertTimingEpoch(value);if(hash(value)!==hash(record))fail('audio_plan_in_progress','The observed child checkpoint advanced concurrently.');if(value.steps[step.id]?.action?.id!==record.steps[step.id]?.action?.id)fail('audio_plan_in_progress','Another child owns this step.');const saved=value.steps[step.id];saved.status=unknown.has(state?.status)?'outcome_unknown':terminal?'blocked':'running';saved.blocker=state?.blocker??null;
            if(terminal)value.error={status:unknown.has(state.status)?'outcome_unknown':'blocked',canContinue:state.canContinue===true&&!unknown.has(state.status),code:state.error?.code??'audio_plan_step_pending',message:state.blocker??'This sound step needs attention. Its saved work remains available.'};});
          return observeAudioPlan(action,options);
        }
        saved=record.steps[step.id];if(!saved.output)record=await retainOutput(action,record,step,state.output,options);
        // Retained audio remains playable while its semantic correspondence is
        // checked. A comparison failure never repeats generation or grants Keep.
        if(step.operation.kind==='reinterpret_recording'){
          const comparison=await advanceAudioPlanSemanticComparison({action,record,step,store,verifyCurrent:r=>verifyCurrent(r,options)},options);
          record=comparison.record;
          if(!comparison.terminal)return observeAudioPlan(action,options);
        }
        const pause=record.immutable.admission.executionPolicy==='collaborative'||step.pauseAfter;
        record=await publishCheckpoint(action,record,options,{stepId:step.id,status:'draft_saved',output:record.steps[step.id].output,
          selection:pause?null:{selectedBy:'delegated_request',requestMessageId:record.immutable.message.id}});
      }
      if(allSavedStepsComplete(record)){record=await store.update(action,value=>{assertTimingEpoch(value);if(!allSavedStepsComplete(value))fail('audio_plan_in_progress','Another checkpoint needs observation.');value.phase='completed';value.activeStepId=null;});return observeAudioPlan(action,options);}
      if(record.immutable.admission.executionPolicy==='collaborative'||step.pauseAfter){record=await store.update(action,value=>{if(hash(value)!==hash(record))fail('audio_plan_in_progress','The saved checkpoint advanced concurrently.');value.phase='awaiting_choice';});return observeAudioPlan(action,options);}
    }
    await store.update(action,value=>{if(hash(value)!==hash(record)||!allSavedStepsComplete(value))fail('audio_plan_in_progress','Another checkpoint still needs observation.');value.phase='completed';value.activeStepId=null;});return observeAudioPlan(action,options);
  }catch(error){
    if(['audio_plan_in_progress','audio_plan_busy','source_qualification_in_progress'].includes(error.code))return observeAudioPlan(action,options);
    const candidateBefore=record.sourceSoundCandidates?.at(-1);
    if(candidateBefore?.status==='prepared'&&!candidateBefore.child){
      const observationFailure={code:error.code??'source_candidate_observation_failed',message:String(error.message).slice(0,1200)};
      await store.update(action,value=>{
        const candidate=value.sourceSoundCandidates?.at(-1);
        if(!candidate||candidate.id!==candidateBefore.id||hash(candidate)!==hash(candidateBefore)||candidate.child||candidate.status!=='prepared')return false;
        if(hash(candidate.observationFailure??null)===hash(observationFailure))return false;
        candidate.observationFailure=observationFailure;candidate.observationFailureSha256=hash(observationFailure);
      });
      return observeAudioPlan(action,options);
    }
    const checkpointFailure=staleCheckpointCodes.has(error.code)?error.audioPlanCheckpointFailure??checkpointFailureSnapshot(record):null;
    await store.update(action,value=>{
      if(error.sourceIntentAttemptSha256&&hash(value.attempts?.source_intent??null)!==error.sourceIntentAttemptSha256)return false;
      if(error.sourceDevelopmentAttemptSha256&&hash(value.steps?.[error.sourceDevelopmentStepId]?.music?.sourceDevelopment?.nativeAttempt??null)!==error.sourceDevelopmentAttemptSha256)return false;
      if(checkpointFailure&&hash(value)!==checkpointFailure.recordSha256)return false;
      if((value.sourceTimingDecision?.decisionSha256??null)!==timingEpoch||hash((value.bassAuthoringRecoveries??[]).map(item=>item.receipt.authorizationSha256))!==authoringEpoch)return false;
      if(sourceRecoveryFence&&hash(value)!==sourceRecoveryFence)return false;
      if((planningAdoptionPending||planningPreambleFence)&&value.plan)return false;
      const failureFence=error.planningAttemptSha256??planningPreambleFence;
      if(failureFence&&hash(value.attempts.planning??null)!==failureFence)return false;
      if(value.error)return false;const uncertain=error.executionOutcomeUnknown===true||['audio_plan_outcome_unknown','audio_plan_music_outcome_unknown','source_qualification_outcome_unknown','audio_plan_listening_outcome_unknown','audio_plan_listening_attachment_unknown','audio_plan_listening_persistence_unknown'].includes(error.code)||Object.values(value.steps??{}).some(s=>['dispatch_armed','dispatched','outcome_unknown'].includes(s.music?.sourceDevelopment?.nativeAttempt?.status)||Object.values(s.music?.attempts??{}).some(a=>['armed','dispatched','outcome_unknown'].includes(a.status)))||Object.values(value.attempts).some(item=>['armed','dispatched','outcome_unknown'].includes(item.status));
      if (error.code === 'source_sample_gate_inaudible' && !uncertain && value.activeStepId && value.steps[value.activeStepId]) { value.steps[value.activeStepId].status = 'blocked'; value.steps[value.activeStepId].blocker = String(error.message).slice(0,1200); }
       const failureDisplay=audioPlanAuthoringFailureDisplay(error);
       value.error={status:uncertain?'outcome_unknown':'blocked',canContinue:!uncertain&&recoverableLocalFailure(error,value),
         code:failureDisplay.code,message:failureDisplay.message,
        ...(error.details?.aggregateBudget?{aggregateBudget:clone(error.details.aggregateBudget)}:{}),
        ...(checkpointFailure?{checkpointFailure:clone(checkpointFailure)}:{}),
        ...(error.sourceSampleRecovery?{sourceSampleRecovery:clone(error.sourceSampleRecovery)}:{}),
        ...(error.sourceStyleBudget?{sourceStyleBudget:clone(error.sourceStyleBudget)}:{}),
        ...(error.code==='contextual_part_context_budget_exceeded'&&error.details?.conditioningDiagnostics?{conditioningDiagnostics:clone(error.details.conditioningDiagnostics)}:{})};});return observeAudioPlan(action,options);
  }
}
function audioPlanContinuationScope(record){
  const saved=record.steps?.[record.activeStepId],preview=record.sourceSoundPreviews?.at(-1),candidate=record.sourceSoundCandidates?.at(-1);
  return hash({planSha256:record.planSha256,phase:record.phase,activeStepId:record.activeStepId,revision:expectedRevision(record),
    saved:saved??null,error:record.error??null,planningAttempt:record.attempts?.planning??null,
    preview:preview??null,candidate:candidate??null,
    sourceTimingDecision:record.sourceTimingDecision??null,bassAuthoringRecoveries:record.bassAuthoringRecoveries??[],
    pendingKeep:record.pendingKeep??null,pendingSoundSelection:record.pendingSoundSelection??null,
    pendingSourceReviewChoice:record.pendingSourceReviewChoice??null});
}
function continuationIntent(options){
  if(typeof options.identity?.subject!=='string'||!options.identity.subject)fail('audio_plan_continue_owner_required','Continue requires the authenticated owner of this exact saved Plan.');
  return hash({owner:options.identity.subject,selection:options.audioPlanSelection??null,selectionNoticeId:options.selectionNoticeId??null,
    target:options.audioPlanContinueTarget??null});
}
export function audioPlanContinuationTarget(observed){
  const recoveryKeys=['status','stage','canContinue','error','steps','materialRevisionId','sourceSoundReview','sourceSoundRecovery',
    'sourceReviewPreviewRecovery','sourceSoundCandidateRecovery','musicalRecovery','authoringRateLimitRecovery','planningDiagnostics','bassAuthoringRejection',
    'sourceTimingChoice','transcriptionObservation','sourceEvidence','conditioningDiagnostics','continuationResultRecovery','nativeResultRecovery','nativeResultRecoveryState'];
  return {activeStepId:observed.activeStepId??null,baseRevisionId:observed.keepBaseRevisionId,
    previewId:observed.sourceSoundReview?.preview?.id??null,candidateId:observed.sourceSoundRecovery?.candidate?.id??null,
    recoverySha256:hash(Object.fromEntries(recoveryKeys.map(key=>[key,observed[key]??null])))};
}
async function resolveAudioPlanOwnerContinuation(action,options){
  const supplied=options.audioPlanOwnerContinuation;
  if(supplied==null)return options;
  const normal={...options,explicitContinue:false};
  for(const key of ['audioPlanContinueTarget','audioPlanSelection','selectionNoticeId',durableOwnerContinuation,continuationScope])delete normal[key];
  const exact=(value,keys)=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)
    &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key)));
  const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  const step=value=>typeof value==='string'&&value.length>0&&value.length<=100;
  const invalid=()=>fail('audio_plan_continue_grant_invalid','The saved owner continuation does not match its exact Plan authority.');
  if(!exact(supplied,['resumeId','grant'])||!uuid(supplied.resumeId))invalid();
  const grant=supplied.grant;
  if(!exact(grant,['version','actionId','ownerKeySha256','target','selection','selectionNoticeId','continuationSha256'])
      ||grant.version!=='audio-plan-owner-continuation-v1'||!uuid(grant.actionId)||!same(grant.actionId,action.id)
      ||!digest(grant.ownerKeySha256)||!digest(grant.continuationSha256))invalid();
  const {continuationSha256,...body}=grant,target=grant.target,selection=grant.selection;
  if(hash(body)!==continuationSha256||!exact(target,['activeStepId','baseRevisionId','previewId','candidateId','recoverySha256'])
      ||target.activeStepId!==null&&!step(target.activeStepId)||!uuid(target.baseRevisionId)
      ||target.previewId!==null&&!uuid(target.previewId)||target.candidateId!==null&&!uuid(target.candidateId)
      ||!digest(target.recoverySha256)||selection!==null&&(!exact(selection,['stepId','actionId'])||!step(selection.stepId)
        ||selection.stepId!==target.activeStepId||!uuid(selection.actionId))
      ||grant.selectionNoticeId!==null&&!uuid(grant.selectionNoticeId)||selection===null&&grant.selectionNoticeId!==null)invalid();
  const record=(await storeFor(options).read(action))?.value;if(!record)fail('audio_plan_missing','The saved sound-making request is missing.');
  const owner=record.immutable.executionIdentity?.subject;
  if(typeof owner!=='string'||!owner||sha256Hex(owner)!==grant.ownerKeySha256
      ||options.identity?.subject!=null&&options.identity.subject!==owner)invalid();
  // A child-observation wake is not an owner Continue. Even a valid retained
  // grant supplies no explicit authority under a different SQL outcome epoch.
  if(executionEpoch(options)!==supplied.resumeId.toLowerCase())return normal;
  let observedRecordSha256;
  // The supervisor has no HTTP identity. Only after the durable grant's owner
  // and exact resume epoch match may its retained owner scope the read-only
  // recovery projection used to compare this same public continuation target.
  const observed=await observeAudioPlan(action,{...normal,identity:clone(record.immutable.executionIdentity),[executionObservation]:value=>{observedRecordSha256=value;}});
  if(observedRecordSha256!==hash(record)||hash(target)!==hash(audioPlanContinuationTarget(observed)))return normal;
  if(selection){const selected=observed.steps?.find(item=>item.id===selection.stepId);if(!selected||!same(selected.actionId,selection.actionId))invalid();}
  return {...normal,explicitContinue:true,identity:clone(record.immutable.executionIdentity),
    audioPlanContinueTarget:clone(target),audioPlanSelection:clone(selection),selectionNoticeId:grant.selectionNoticeId,
    [durableOwnerContinuation]:true,[continuationScope]:audioPlanContinuationScope(record)};
}
async function captureContinuationScope(action,options){
  const record=(await storeFor(options).read(action))?.value;if(!record)fail('audio_plan_missing','The saved sound-making request is missing.');
  if(record.immutable.executionIdentity?.subject!==options.identity?.subject)fail('audio_plan_continue_owner_required','Continue requires the authenticated owner of this exact saved Plan.');
  const target=options.audioPlanContinueTarget;
  if(target){
    // Recovery can truthfully project an already committed checkpoint which
    // this parent has not adopted yet. Compare the same public target rather
    // than incorrectly requiring that older local checkpoint as the HTTP base.
    let observedRecordSha256;
    const observed=await observeAudioPlan(action,{...options,[executionObservation]:value=>{observedRecordSha256=value;}});
    if(observedRecordSha256!==hash(record)||hash(target)!==hash(audioPlanContinuationTarget(observed)))
      fail('audio_plan_continue_changed','The exact observed step or sound preview changed before continuation. Refresh its saved result.');
  }
  return audioPlanContinuationScope(record);
}
const executionEpoch=options=>typeof options.audioPlanOutcomeEpoch==='string'?options.audioPlanOutcomeEpoch.toLowerCase():null;
const pendingExecution=action=>({audioPlanId:action.id,status:'running',stage:'advancing',canContinue:false,accepted:false});
async function runAudioPlanExecution(action,entry,options){
  let state,error,recordSha256=null,effective=options;
  const run=async (next,scope)=>{
    effective=next;recordSha256=null;error=null;
    try{state=await advance(action,{...next,...(scope?{[continuationScope]:scope}:{}),[executionObservation]:value=>{recordSha256=value;}});}
    catch(failure){error=failure;}
  };
  try{
    const initial=(await storeFor(options).read(action))?.value;if(!initial)fail('audio_plan_missing','The saved sound-making request is missing.');
    recordSha256=hash(initial);
    entry.initialScope=audioPlanContinuationScope(initial);
    const scope=options[durableOwnerContinuation]?options[continuationScope]:options.explicitContinue===true?await captureContinuationScope(action,options):null;
    await run(options,scope);
    const queued=entry.continuation;
    if(queued){
      // Set the active intent before awaiting its capture: duplicate clicks can
      // join this pass, but cannot queue another explicit replay behind it.
      entry.explicitContinue=true;entry.intent=queued.intent;entry.continuation=null;
      effective=queued.options;
      const queuedScope=await queued.scope;
      if(queuedScope===entry.initialScope)await run(queued.options,queuedScope);
      else{
        // The first pass already changed relevant recovery scope. Observe
        // instead of lending old permission to a newly reached failure/step.
        error=null;recordSha256=null;
        state=await observeAudioPlan(action,{...queued.options,[executionObservation]:value=>{recordSha256=value;}});
      }
    }
  }catch(failure){error=failure;}
  finally{
    // Only the entry which owns this slot may publish its one-use completion or
    // remove it. A newer execution must never be erased by an older finalizer.
    if(inflight.get(action.id)===entry){
      settledExecutions.set(action.id,{state,error,recordSha256,epoch:executionEpoch(effective)});
      // HTTP and supervised execution may live in separate processes. Bound
      // unconsumed local receipts; eviction permits a fresh guarded pass only.
      while(settledExecutions.size>maxSettledExecutions)settledExecutions.delete(settledExecutions.keys().next().value);
      inflight.delete(action.id);
      void Promise.resolve().then(()=>effective.notifyWorker?.()).catch(()=>{});
    }
  }
}
export async function executeAudioPlan(action,options={}){
  options=await resolveAudioPlanOwnerContinuation(action,options);
  const explicitContinue=options.explicitContinue===true,intent=explicitContinue?continuationIntent(options):null;
  const prior=inflight.get(action.id);
  if(prior){
    if(explicitContinue){
      if(prior.explicitContinue){if(prior.intent!==intent)fail('audio_plan_busy','A different exact owner continuation is still being reconciled.');}
      else if(prior.continuation){if(prior.continuation.intent!==intent)fail('audio_plan_busy','A different exact owner continuation is already queued.');}
      else{
        const scope=options[durableOwnerContinuation]?Promise.resolve(options[continuationScope]):captureContinuationScope(action,options);void scope.catch(()=>{});
        prior.continuation={intent,options:{...options},scope};
      }
    }
    return pendingExecution(action);
  }
  const settled=settledExecutions.get(action.id);
  if(settled&&(!explicitContinue||options[durableOwnerContinuation])){
    // SQL resume epochs can change without changing the audio record. Neither
    // that newer epoch nor a changed checkpoint may consume an old blocked pass.
    if(settled.epoch===executionEpoch(options)){
      const record=(await storeFor(options).read(action))?.value;
      if(inflight.has(action.id)||settledExecutions.get(action.id)!==settled)return executeAudioPlan(action,options);
      settledExecutions.delete(action.id);
      if(record&&settled.recordSha256===hash(record)){
        if(settled.error)throw settled.error;
        return settled.state;
      }
    }else settledExecutions.delete(action.id);
  }else if(settled)settledExecutions.delete(action.id);
  const entry={explicitContinue,intent,initialScope:null,continuation:null};
  inflight.set(action.id,entry);
  // The pending projection is scheduler-only. GET still reads actual durable
  // state, while the next matching scheduler pass consumes the settled result.
  entry.work=runAudioPlanExecution(action,entry,options);void entry.work.catch(()=>{});
  return pendingExecution(action);
}
async function verifyCanonicalSavedOutput(saved,canonical){
  if(!canonical)fail('audio_plan_output_missing','This output has not finished saving into the Plan.');
  const {bindAudioPlanOutput}=await import('./plan-audio-steps.mjs');
  if(!same(audioPlanStepChildActionId(saved),canonical.childActionId)||hash(bindAudioPlanOutput(saved.output))!==hash(canonical))
    fail('audio_plan_output_changed','Choose the exact saved output from this Song checkpoint.');
  return canonical;
}
export async function authorizeAudioPlanDecision(action,{baseRevisionId,stepId,kind,identity},repository,options={}){
  const record=(await storeFor(options).read(action))?.value;
  if(!record||!['selection','keep'].includes(kind)||!identity?.subject)fail('audio_plan_decision_invalid','Use an authenticated exact saved-step decision.');
  await verifyAuthority(record,options);
  const saved=record.steps[stepId];
  if(kind==='keep'&&saved?.acceptance&&saved.keepAuthorization&&same(saved.keepAuthorization.baseRevisionId,baseRevisionId)&&saved.keepAuthorization.ownerKey===String(identity.subject))return clone(saved.keepAuthorization);
  const pending=kind==='keep'?record.pendingKeep:null;
  if(pending){if(pending.stepId!==stepId||!same(pending.authorization.baseRevisionId,baseRevisionId)||pending.authorization.ownerKey!==String(identity.subject))fail('audio_plan_keep_pending','Reconcile the exact pending Keep before another decision.');return pending.authorization;}
  const revision=await verifyCurrent(record,options);
  if(!same(baseRevisionId,revision.id)||!saved?.output)fail('audio_plan_decision_stale','Choose this saved step against the current exact checkpoint.');
  if(inflight.has(action.id))fail('audio_plan_busy','Wait for the active sound step to finish before choosing or keeping a draft.');
  const canonical=await verifyCanonicalSavedOutput(saved,revision.document.audioPlan?.stepStates.find(item=>item.stepId===stepId)?.output);
  const tuple={planId:action.id,stepId,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),outputSha256:hash(canonical),ownerKey:String(identity.subject)};
  const noticeId=stableUuid(`audio-plan-${kind}-authority:${hash(tuple)}`);
  const notice=await repository.recordCoproducerNotice({songId:action.songId,threadId:record.immutable.thread.id,messageId:noticeId,
    content:kind==='keep'?'Keep this exact saved recording.':'Use this saved draft and continue.',
    context:{conversationAudio:true,requestMessageId:action.requestMessageId,[kind==='keep'?'audioPlanKeep':'audioPlanSelection']:tuple}});
  if(!same(notice?.message?.id,noticeId))fail('audio_plan_decision_unconfirmed','The exact decision has no durable receipt yet.');
  return {noticeId,...tuple};
}
export async function keepAudioPlan(action,options={}){
  const store=storeFor(options);let record=(await store.read(action))?.value;
  if(!record)fail('audio_plan_missing','The sound plan is unavailable.');
  const step=record.plan.steps.find(item=>item.id===options.audioPlanStepId),saved=step&&record.steps[step.id];
  if(!saved?.output)fail('audio_plan_output_missing','Choose an actual saved recording to keep.');
  if(saved.acceptance)return {plan:record.checkpoint.plan,action:await observeAudioPlan(action,options)};
  if(!record.pendingKeep){
    if(inflight.has(action.id)||!['awaiting_choice','completed'].includes(record.phase)&&!record.error)fail('audio_plan_busy','Wait for the active sound step before keeping a saved draft.');
    const revision=await verifyCurrent(record,options),permission=options.keepAuthorization;
    await verifyCanonicalSavedOutput(saved,revision.document.audioPlan?.stepStates.find(item=>item.stepId===step.id)?.output);
    if(saved.output.sourceKind==='performed_audio'){
      const binding=revision.document.planAudio?.materialBindings?.find(item=>same(item.output?.assetId,saved.output.assetId)&&item.output.sha256===saved.output.sha256);
      if(!saved.selection||!binding?.placement)fail('audio_plan_performance_selection_required','Use this saved part in the Song first, then Keep its exact placed recording.');
    }
    if(!permission||permission.stepId!==step.id||!same(permission.baseRevisionId,revision.id)||permission.sourceDocumentSha256!==hash(revision.document))fail('audio_plan_keep_invalid','Keep requires its exact authenticated checkpoint decision.');
    const placementId=stableUuid(`audio-plan-keep:${action.id}:${step.id}:${revision.id.toLowerCase()}`);
    const placement={...(saved.action??action),id:placementId,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),
      kind:'audio_plan_keep',label:saved.action?.label??action.label,requestedRole:step.operation.requestedRole??step.label,timelineStartSeconds:saved.action?.timelineStartSeconds??0,input:{type:'audio_plan_keep',parentActionId:action.id,stepId:step.id}};
    delete placement.contentSha256;placement.contentSha256=hash(placement);
    record=await store.update(action,value=>{if(value.pendingKeep)return false;if(hash(expectedRevision(value))!==hash(revision)||value.phase!==record.phase||Boolean(value.error)!==Boolean(record.error))fail('audio_plan_keep_changed','The step changed before Keep was fenced.');value.pendingKeep={stepId:step.id,authorization:clone(permission),placement,placementSha256:hash(placement),checkpoint:clone(value.checkpoint)};});
  }
  const pending=record.pendingKeep;
  if(pending.stepId!==step.id||pending.placementSha256!==hash(pending.placement))fail('audio_plan_keep_changed','The retained Keep identity changed.');
  await verifyAuthority(record,options);
  let expected=pending.checkpoint.plan.currentRevision,keepPublication=null;
  if(!['arrangement_mix','performed_audio'].includes(saved.output.sourceKind)){
    const {keepConversationAudioCandidate}=await import('./conversation-audio-keep.mjs');
    const kept=await (options.keepConversationAudioCandidate??keepConversationAudioCandidate)({songId:action.songId,actionId:pending.placement.id,baseRevisionId:pending.placement.baseRevisionId,action:pending.placement,output:saved.rawOutput??saved.output},{audioPlanOrigin:{originalAction:saved.action,originalOutput:saved.rawOutput??saved.output}});
    expected=kept.plan.publishedRevision;keepPublication=Object.fromEntries(['schemaVersion','publicationId','songId','operationId','baseRevisionId','candidateManifestHash','purpose'].map(key=>[key,kept.publication[key]]));
  }
  const update={stepId:step.id,status:'kept',keepAuthorization:pending.authorization,...(keepPublication?{keepPublication}:{}),
    selection:saved.selection??{selectedBy:'owner_choice',requestMessageId:pending.authorization.noticeId}};
  // Save the exact post-Keep candidate before checkpoint publication; restart
  // recovers the placement first and never creates a second clip.
  record=await store.update(action,value=>{if(value.pendingPublication)return false;const input={expectedRevision:expected,stepUpdate:update,previousTransition:pending.checkpoint.transition};value.pendingPublication={...clone(input),inputSha256:hash(input)};});
  record=await publishCheckpoint(action,record,options);
  await store.update(action,value=>{if(value.steps[step.id].acceptance)delete value.pendingKeep;});
  return {plan:record.checkpoint.plan,action:await observeAudioPlan(action,options)};
}

/** An explicit preview/decision is independent of ordinary Continue. A decision
 * archives the exact rejected child before any successor can be armed. */
export async function previewAudioPlanSourceTiming(action,{baseRevisionId},options={}){
  const record=(await storeFor(options).read(action))?.value;
  if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');
  const revision=await verifyCurrent(record,options);
  if(!same(baseRevisionId,revision.id))fail('audio_plan_timing_stale','Inspect the current checkpoint before choosing timing.');
  return (await buildAudioPlanTimingPreview(record,revision,options)).preview;
}
export async function chooseAudioPlanSourceTiming(action,input,repository,options={}){
  const store=storeFor(options),record=(await store.read(action))?.value,ownerKey=options.identity?.subject??options.executionIdentity?.subject;
  if(!record||!ownerKey||input.explicitChoice!==true||input.timingBasis!=='fit_requested_tempo')fail('audio_plan_timing_choice_invalid','An authenticated explicit timing decision is required.');
  const wake=decisionSha256=>repository.recordCoproducerNotice({songId:action.songId,threadId:record.immutable.thread.id,messageId:stableUuid(`audio-plan-timing-resume:${decisionSha256}`),content:'Continue the saved Plan with its explicit reviewed timing decision.',context:{conversationAudio:true,requestMessageId:action.requestMessageId,conversationAudioResume:{actionId:action.id,observedStatus:'blocked'},audioPlanTimingDecisionSha256:decisionSha256}});
  const prior=record.sourceTimingDecision;
  if(prior){
    if(prior.proof.previewSha256===input.previewSha256&&same(prior.proof.baseRevisionId,input.baseRevisionId)&&prior.ownerKey===String(ownerKey)
      &&hash(prior.proof.scope.map(item=>item.stepId))===hash(input.scopeStepIds)){await wake(prior.decisionSha256);return {action:await observeAudioPlan(action,options),reused:true};}
    fail('audio_plan_timing_choice_conflict','A different exact timing decision is already retained.');
  }
  if(inflight.has(action.id))fail('audio_plan_busy','Wait for the current saved step before choosing its timing.');
  const revision=await verifyCurrent(record,options);
  if(!same(revision.id,input.baseRevisionId))fail('audio_plan_timing_stale','The Song changed after this timing preview.');
  const built=await buildAudioPlanTimingPreview(record,revision,options);
  if(built.preview.previewSha256!==input.previewSha256||hash(built.proof.scope.map(item=>item.stepId))!==hash(input.scopeStepIds))fail('audio_plan_timing_preview_changed','The source timing or exact scope changed. Review the fresh preview.');
  const proof={...built.proof,previewSha256:built.preview.previewSha256};
  const decision={proof,derived:built.derived,ownerKey:String(ownerKey),authorization:'explicit_lossy_requested_tempo_conditioning'};
  const decisionSha256=hash(decision),noticeId=stableUuid(`audio-plan-timing-authority:${action.id}:${decisionSha256}`);
  const notice=await repository.recordCoproducerNotice({songId:action.songId,threadId:record.immutable.thread.id,messageId:noticeId,
    content:`Use the reviewed approximate ${proof.targetTempoBpm} BPM conditioning for ${proof.scope.map(item=>item.role).join(' and ')}; original recording unchanged.`,
    context:{conversationAudio:true,requestMessageId:action.requestMessageId,audioPlanTiming:{planId:action.id,decisionSha256,previewSha256:input.previewSha256,scopeStepIds:input.scopeStepIds,ownerKey:String(ownerKey)}}});
  if(!same(notice?.message?.id,noticeId))fail('audio_plan_timing_choice_unconfirmed','The timing authority receipt is not confirmed.');
  await verifyCurrent(record,options);
  const fresh=await buildAudioPlanTimingPreview(record,revision,options);
  if(fresh.preview.previewSha256!==input.previewSha256)fail('audio_plan_timing_preview_changed','Source evidence changed before timing admission.');
  await store.update(action,value=>{
    if(value.sourceTimingDecision?.decisionSha256===decisionSha256)return false;
    if(hash(value)!==built.recordSha256)fail('audio_plan_in_progress','Another worker changed this checkpoint. Observe its saved result.');
    const saved=value.steps[value.activeStepId];
    const priorStep=clone(saved);
    (saved.childHistory??=[]).push({action:clone(saved.action),actionSha256:hash(saved.action),preparation:clone(built.retained),preparationSha256:hash(built.retained)});
    (value.sourceTimingHistory??=[]).push({stepId:value.activeStepId,step:priorStep,stepSha256:hash(priorStep),error:clone(value.error),errorSha256:hash(value.error)});
    value.sourceTimingDecision={...decision,decisionSha256,noticeId};
    delete saved.action;delete saved.actionSha256;delete saved.childActionId;
    saved.status='planned';saved.blocker=null;value.error=null;
  });
  await wake(decisionSha256);
  return {action:await observeAudioPlan(action,options),reused:false};
}

export async function authorizeBassAuthoringRecovery(action,input,repository,options={}){
  const store=storeFor(options),record=(await store.read(action))?.value,ownerKey=options.identity?.subject;
  if(!record||!ownerKey||input.explicitNewAuthoring!==true)fail('audio_plan_bass_authority_invalid','Explicit authenticated new bass authoring is required.');
  const matches=item=>same(item.receipt.originalChildId,input.childActionId)&&item.receipt.rejectionSha256===input.rejectionSha256&&same(item.receipt.baseRevisionId,input.baseRevisionId)&&item.ownerKey===String(ownerKey);
  const prior=record.bassAuthoringRecoveries?.find(matches);
  const wake=receipt=>repository.recordCoproducerNotice({songId:action.songId,threadId:record.immutable.thread.id,messageId:stableUuid(`audio-plan-bass-resume:${receipt.authorizationSha256}`),content:'Continue only the saved bass step using its explicitly authorized new authoring attempt.',context:{conversationAudio:true,requestMessageId:action.requestMessageId,conversationAudioResume:{actionId:action.id,observedStatus:'blocked'},bassAuthoringAuthorizationSha256:receipt.authorizationSha256}});
  if(prior){await wake(prior.receipt);return {action:await observeAudioPlan(action,options),reused:true};}
  if(inflight.has(action.id))fail('audio_plan_busy','Wait for this saved child observation before requesting a new authoring attempt.');
  const verifyRecoveryCurrent=async()=>{try{return await verifyCurrent(record,options);}catch(error){if(error instanceof HttpError&&error.status>=400&&error.status<500)fail('audio_plan_bass_recovery_stale','The saved bass checkpoint changed before new-authoring admission. Review its current state.');throw error;}};
  const readRecovery=async()=>{try{return await readBassAuthoringRejection(record,options,{verify:true});}catch(error){if(error instanceof HttpError&&error.status>=400&&error.status<500)fail('audio_plan_bass_recovery_stale','The saved source or bass authority changed before admission. Review its current state.');throw error;}};
  const revision=await verifyRecoveryCurrent(),checked=await readRecovery();
  if(!same(revision.id,input.baseRevisionId)||!checked?.rejection.canRequestNewAuthoring||!same(checked.child.id,input.childActionId)||checked.rejection.rejectionSha256!==input.rejectionSha256)fail('audio_plan_bass_recovery_stale','The exact rejected bass response, source or checkpoint changed. Review the current saved state.');
  const tuple={planId:record.id,planSha256:record.planSha256,stepId:record.activeStepId,baseRevisionId:revision.id,documentSha256:hash(revision.document),
    originalChildId:checked.child.id,rejectionSha256:input.rejectionSha256,source:checked.rejection.source,decisionSha256:checked.rejection.decisionSha256,ownerKey:String(ownerKey)};
  const authorizationSha256=hash(tuple),requestId=stableUuid(`audio-plan-bass-authoring:${authorizationSha256}`);
  const child={...clone(checked.child),id:stableUuid(`conversation-audio-action:${requestId}`),requestMessageId:requestId,idempotencyKey:`audio-plan-bass:${requestId}`,
    input:{...clone(checked.child.input),bassAuthoringAuthorization:tuple,ownerRequest:{...clone(checked.child.input.ownerRequest),requestKey:`audio-plan-bass:${requestId}`}}};
  delete child.contentSha256;child.contentSha256=hash(child);
  const receipt={accepted:true,baseRevisionId:revision.id,originalChildId:checked.child.id,rejectionSha256:input.rejectionSha256,newChildId:child.id,authorizationSha256};
  const noticeId=stableUuid(`audio-plan-bass-authority:${authorizationSha256}`);
  const notice=await repository.recordCoproducerNotice({songId:action.songId,threadId:record.immutable.thread.id,messageId:noticeId,content:'Request one new source-bound independent bass proposal for the saved bass step; keep the rejected response and existing recordings.',context:{conversationAudio:true,requestMessageId:action.requestMessageId,audioPlanBassAuthoring:tuple}});
  if(!same(notice?.message?.id,noticeId))fail('audio_plan_bass_authority_unconfirmed','The exact new-authoring authority receipt is not confirmed.');
  await verifyRecoveryCurrent();const fresh=await readRecovery();
  if(!fresh?.rejection.canRequestNewAuthoring||fresh.rejection.rejectionSha256!==input.rejectionSha256)fail('audio_plan_bass_recovery_stale','The saved rejection changed before new-authoring admission.');
  await store.update(action,value=>{
    if(value.bassAuthoringRecoveries?.some(item=>item.receipt.authorizationSha256===authorizationSha256))return false;
    if(hash(value)!==checked.recordSha256)fail('audio_plan_in_progress','Another worker changed the exact bass checkpoint; observe its saved state.');
    const saved=value.steps[value.activeStepId],originalStep=clone(saved),originalError=clone(value.error);
    (saved.childHistory??=[]).push({action:clone(saved.action),actionSha256:hash(saved.action),preparation:clone(checked.retained),preparationSha256:hash(checked.retained)});
    (value.bassAuthoringRecoveries??=[]).push({receipt,ownerKey:String(ownerKey),authorization:tuple,noticeId,originalStep,originalStepSha256:hash(originalStep),originalError,originalErrorSha256:hash(originalError)});
    saved.action=child;saved.actionSha256=hash(child);saved.childActionId=child.id;saved.status='planned';saved.blocker=null;value.error=null;
  });
  await wake(receipt);return {action:await observeAudioPlan(action,options),reused:false};
}

export async function authorizeAudioPlanSourceCandidate(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');
 await verifyAuthority(record,options);
 await admitSourceSoundCandidate({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);
 return {action:await observeAudioPlan(action,options)};
}
export async function authorizeAudioPlanSourceChoice(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');
 await verifyAuthority(record,options);
 await admitSourceSoundChoice({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);
 return {action:await observeAudioPlan(action,options)};
}

export async function authorizeAudioPlanSourceReevaluation(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');
 await verifyAuthority(record,options);
 await admitSourceSoundReevaluation({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);
 return {action:await observeAudioPlan(action,options)};
}

export async function authorizeSourceReviewPreview(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');await verifyAuthority(record,options);await admitSourceReviewPreview({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);return {action:await observeAudioPlan(action,options)};
}
export async function authorizeSourceReviewChoice(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');await verifyAuthority(record,options);await admitSourceReviewChoice({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);return {action:await observeAudioPlan(action,options)};
}

export async function authorizeSourceReviewTail(action,input,repository,options={}){
 const store=storeFor(options),record=(await store.read(action))?.value;if(!record)fail('audio_plan_missing','The saved Plan is unavailable.');await verifyAuthority(record,options);await admitSourceReviewTail({action,record,input,store,verifyCurrent:r=>verifyCurrent(r,options)},options);return {action:await observeAudioPlan(action,options)};
}
