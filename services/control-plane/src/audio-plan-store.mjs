import { aggregateBudgetBinding, assertAggregateBudgetBinding } from './aggregate-stage-budget.mjs';
import { assertSourcePreservationRecovery } from './audio-plan-source-preservation.mjs';
import {assertSourceSoundHistory} from './audio-plan-sound-replacement.mjs';
import {assertAudioPlanMusicalWork} from './audio-plan-musical-stage.mjs';
import {assertAudioPlanAuthoringRateLimitRecovery} from './audio-plan-authoring-rate-limit-recovery.mjs';
import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { audioPlanAdmissionDiagnostics, logAudioPlanAdmissionFailure } from './audio-plan-admission-outcome.mjs';
import { assertAudioPlanCheckpointReconciliationHistory } from './audio-plan-checkpoint-reconciliation.mjs';
import { audioPlanStepChildActionId } from './audio-plan-output-identity.mjs';
import { compileAudioPlanReinterpretationSources, validateAudioPlan } from './audio-plan-contract.mjs';
import { effectiveSourceUseObligations } from './source-intent-contract.mjs';

const hash = value => sha256Hex(stableJson(value));
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const fail = message => { throw new HttpError(409, 'audio_plan_integrity_changed', message); };
export function createAudioPlanStore(storage) {
  function validateRejection(record, songId, actionId) {
    const evidence = record?.evidence;
    if (record?.version !== 1 || record?.kind !== 'audio_plan_pre_admission_rejection'
        || !sameId(record.id, actionId) || !sameId(record.songId, songId)
        || !evidence || record.evidenceSha256 !== hash(evidence)
        || evidence?.schemaVersion !== 1 || evidence?.reason !== 'parent_absent_and_request_not_covered'
        || !sameId(evidence.actionId, actionId) || !sameId(evidence.songId, songId)
        || !uuid(evidence.songId) || !uuid(evidence.actionId) || !uuid(evidence.requestMessageId)
        || !uuid(evidence.baseRevisionId) || !uuid(evidence.policyTaskId)
        || !sameId(evidence.actionId, stableUuid(`conversation-audio-action:${evidence.requestMessageId?.toLowerCase()}`))
        || typeof evidence.requestKey !== 'string' || !/^[\x21-\x7e]{8,160}$/.test(evidence.requestKey)
        || !/^[a-f0-9]{64}$/.test(evidence.requestSha256 ?? '')
        || !/^[a-f0-9]{64}$/.test(evidence.policySha256 ?? '')
        || !/^[a-f0-9]{64}$/.test(evidence.policyRequestSha256 ?? '')
        || !/^[a-f0-9]{64}$/.test(evidence.ownerSubjectSha256 ?? '')
        || evidence.requestSha256 === evidence.policyRequestSha256) fail('The saved pre-admission rejection changed.');
    return record;
  }
  async function findRejection(songId, actionId) {
    const found = await storage.readVersioned(songId, actionId);
    return found?.value?.kind === 'audio_plan_pre_admission_rejection'
      ? validateRejection(found.value, songId, actionId) : null;
  }
  async function rejectIfAbsent(songId, actionId, evidence) {
    const rejection = { version: 1, kind: 'audio_plan_pre_admission_rejection', id: actionId, songId,
      evidence: structuredClone(evidence), evidenceSha256: hash(evidence) };
    validateRejection(rejection, songId, actionId);
    const existing = await storage.readVersioned(songId, actionId);
    if (!existing && await storage.compareAndSwap(songId, actionId, null, rejection)) {
      const confirmed = await storage.readVersioned(songId, actionId);
      if (confirmed?.value?.kind !== 'audio_plan_pre_admission_rejection'
          || validateRejection(confirmed.value, songId, actionId).evidenceSha256 !== rejection.evidenceSha256)
        throw new HttpError(503, 'audio_plan_rejection_unconfirmed', 'The durable rejection was not confirmed. Check saved progress before another request.');
      return confirmed.value;
    }
    const observed = existing ?? await storage.readVersioned(songId, actionId);
    if (observed?.value?.kind === 'audio_plan_pre_admission_rejection') {
      const retained = validateRejection(observed.value, songId, actionId);
      if (retained.evidenceSha256 === rejection.evidenceSha256) return retained;
      fail('The saved pre-admission rejection belongs to different evidence.');
    }
    if (observed) throw new HttpError(409, 'audio_plan_parent_present', 'A durable sound-making parent already occupies this request. No rejection was recorded.');
    throw new HttpError(503, 'audio_plan_rejection_unconfirmed', 'The sound-making parent or its rejection could not be confirmed. Check saved progress before another request.');
  }
  function validate(record, action) {
    if (!record || record.version !== 1 || record.kind !== 'audio_plan' || record.id !== action.id || record.songId !== action.songId
        || record.actionSha256 !== hash(action) || record.actionSha256 !== hash(record.action)
        || record.immutableSha256 !== hash(record.immutable)) fail('This sound-making plan no longer matches its exact admitted request.');
    assertAggregateBudgetBinding(record);
    if(record.sourceUseResolution){
      if(hash(record.attempts?.source_intent)!==hash(record.sourceUseResolution.attempt))fail('The source-use resolution lost its original completed intent attempt.');
      effectiveSourceUseObligations({base:record.immutable.admission.sourceSelection?.sourceUseObligations,resolution:record.sourceUseResolution,ownerText:record.immutable.request.message});
    }
    for (const attempt of [...Object.values(record.attempts ?? {}),...(record.attemptHistory??[])]) {
      if (attempt.requestSha256 !== hash(attempt.request) || attempt.completion && attempt.completionSha256 !== hash(attempt.completion)) fail('A retained sound-plan request or response changed.');
    }
    if (record.plan && record.planSha256 !== hash(record.plan)) fail('The retained sound-making steps changed.');
    assertAudioPlanCheckpointReconciliationHistory(record);
    assertSourceSoundHistory(record);
    for(const entry of record.savedSourceRecoveries??[]){
      const {sha256,...body}=entry,proof=entry.proof;
      if(sha256!==hash(body)||entry.authorization!=='explicit_continue'||proof?.version!=='audio-plan-saved-source-recovery-v1'
        ||proof.planId!==record.id||proof.planSha256!==record.planSha256||proof.actionSha256!==record.actionSha256
        ||proof.stepSha256!==hash(record.plan?.steps.find(step=>step.id===proof.stepId))
        ||proof.priorError?.code!=='audio_plan_source_range_required'||proof.providerDispatchAllowed!==false)
        fail('The saved source-reconciliation authority or original rejection changed.');
    }
    for(const entry of record.continuationResultRecoveries??[]){
      const {sha256,...body}=entry,receipt=entry.receipt,step=record.steps?.[receipt?.stepId];
      if(sha256!==hash(body)||entry.version!=='audio-plan-continuation-result-recovery-v1'||entry.authorization!=='explicit_continue'
        ||entry.priorErrorSha256!==hash(entry.priorError)||entry.priorError?.status!=='blocked'
        ||receipt?.mode!=='saved_result_only'||receipt.inferenceWillNotRepeat!==true||!sameId(receipt.childActionId,step?.action?.id)
        ||receipt.childActionSha256!==hash(step.action)||step.action?.input?.type!=='continuation'
        ||['recordSha256','checkpointSha256','requestHash','resultSha256','proofSha256'].some(key=>!(/^[a-f0-9]{64}$/).test(receipt[key]??'')))
        fail('The saved extension recovery or its original parent failure changed.');
    }
    for(const entry of record.reinterpretationRecoveries??[]){const {sha256,...body}=entry;if(sha256!==hash(body)||entry.version!=='audio-plan-reinterpretation-recovery-v1'||entry.authorization!=='committed_checkpoint_observation'||!['publication','source_attachment'].includes(entry.kind)||record.plan?.steps.find(step=>step.id===entry.stepId)?.operation.kind!=='reinterpret_recording'||entry.priorErrorSha256!==hash(entry.priorError)||!(/^[a-f0-9]{64}$/).test(entry.proofSha256??''))fail('The derivative checkpoint recovery history changed.');}
    for(const entry of record.authoringRateLimitRecoveries??[])assertAudioPlanAuthoringRateLimitRecovery(record,entry);
    for(const entry of record.musicalSourceAdoptions??[]){const {sha256,...body}=entry;if(sha256!==hash(body)||entry.version!=='audio-plan-musical-source-adoption-v1')fail('Musical source adoption history changed.');}
    for(const entry of record.musicalRecoveries??[]){const {sha256,...body}=entry;if(sha256!==hash(body)||entry.authorization!=='explicit_continue'||entry.proof?.providerDispatchAllowed!==false)fail('Musical recovery authority changed.');assertSourcePreservationRecovery(record,entry);}
    for(const entry of record.musicalPublicationRecoveries??[]){const {sha256,...body}=entry;if(sha256!==hash(body)||entry.authorization!=='committed_publication_observation')fail('Musical checkpoint recovery history changed.');}
    for(const prior of record.sourceTimingHistory??[])if(prior.stepSha256!==hash(prior.step)||prior.errorSha256!==hash(prior.error))fail('The original timing rejection changed.');
    for(const item of record.bassAuthoringRecoveries??[]){
      const receipt=item.receipt,auth=item.authorization;
      if(!receipt?.accepted||receipt.newChildId!==stableUuid(`conversation-audio-action:${stableUuid(`audio-plan-bass-authoring:${receipt.authorizationSha256}`)}`)||receipt.authorizationSha256!==hash(auth)||item.ownerKey!==auth.ownerKey
        ||auth.planId!==record.id||auth.planSha256!==record.planSha256||receipt.originalChildId!==auth.originalChildId
        ||receipt.rejectionSha256!==auth.rejectionSha256||receipt.baseRevisionId!==auth.baseRevisionId
        ||item.originalStepSha256!==hash(item.originalStep)||item.originalErrorSha256!==hash(item.originalError)
        ||item.originalStep.action?.id!==receipt.originalChildId)fail('The explicit bass-authoring authority or original rejection changed.');
      const step=record.steps[auth.stepId],child=[step?.action,...(step?.childHistory??[]).map(entry=>entry.action)].find(value=>value?.id===receipt.newChildId);
      if(!child||hash(child.input?.bassAuthoringAuthorization)!==hash(auth))fail('The authorized successor bass action changed.');
      const {contentSha256,...content}=child;if(contentSha256!==hash(content))fail('The authorized successor bass content changed.');
    }
    for(const entry of record.sourceAttachmentRecoveries??[]){const {sha256,...receipt}=entry;if(sha256!==hash(receipt)||entry.priorErrorSha256!==hash(entry.priorError))fail('The original source-attachment blocker changed.');}
    const timing=record.sourceTimingDecision;
    if(timing){const {decisionSha256,noticeId,...receipt}=timing;if(decisionSha256!==hash(receipt)||timing.derived.receiptSha256!==hash(timing.derived.receipt)||timing.derived.abcSha256!==sha256Hex(timing.derived.abc))fail('The exact source timing decision changed.');}
    const recovery=record.planningValidationRecovery;
    if(recovery&&(record.planningValidationRecoverySha256!==hash(recovery)||recovery.planSha256!==record.planSha256
        ||recovery.attemptId!==record.attempts.planning?.attemptId||recovery.attemptSha256!==hash(record.attempts.planning)
        ||recovery.completionSha256!==record.attempts.planning?.completionSha256))fail('The retained response recovery binding changed.');
    if(recovery?.kind==='retained_reinterpretation_source_binding'){
      const options={admission:record.immutable.admission,sourceDocument:record.immutable.admission.sourceDocument,audioContext:record.immutable.audioContext};
      const compiled=compileAudioPlanReinterpretationSources(record.attempts.planning.completion.value,options);
      if(recovery.version!==1||recovery.authorization!=='explicit_continue'
          ||recovery.priorError?.status!=='blocked'||recovery.priorError.code!=='audio_plan_contract_invalid'||recovery.priorError.message!=='Operation source must equal its declared saved source.'
          ||recovery.authoritySha256!==options.admission.authority.authoritySha256
          ||recovery.sourceContextSha256!==options.admission.authority.sourceContextSha256
          ||!compiled.bindings.length||hash(compiled.bindings)!==hash(recovery.sourceBindings)
          ||hash(compiled.proposal)!==record.planSha256)fail('The retained source-binding compilation changed.');
      validateAudioPlan(compiled.proposal,options);
    }
    for (const [stepId,step] of Object.entries(record.steps ?? {})) {
      assertAudioPlanMusicalWork(step);
      if(step.sourceStyleBudget&&(step.sourceStyleBudgetSha256!==hash(step.sourceStyleBudget)||step.sourceStyleBudget.sourceStepId!==stepId))fail('The exact admitted source style budget changed.');
      if(step.music&&(step.music.planId!==record.id||step.music.stepId!==stepId))fail('The musical work belongs to another step.');
      for(const child of step.childHistory??[])if(child.actionSha256!==hash(child.action)||child.preparationSha256!==hash(child.preparation))fail('A retained source-preparation child changed.');
      if (step.action && step.actionSha256 !== hash(step.action) || step.output && step.outputSha256 !== hash(step.output)
          || step.rawOutput && step.rawOutputSha256 !== hash(step.rawOutput) || step.inputSource && step.inputSourceSha256 !== hash(step.inputSource)
          || step.sourceBinding && step.sourceBindingSha256 !== hash(step.sourceBinding)) fail('A sound step lost its exact action, source or output binding.');
      audioPlanStepChildActionId(step);
    }
    return record;
  }
  async function read(action) {
    const found = await storage.readVersioned(action.songId, action.id);
    if (found?.value?.kind === 'audio_plan_pre_admission_rejection') {
      validateRejection(found.value, action.songId, action.id);
      throw new HttpError(409, 'audio_plan_not_dispatched', 'This saved request was conclusively stopped before sound-making admission. Submit a fresh request if desired.');
    }
    if (found) validate(found.value, action);
    return found;
  }
  async function create(action, immutable) {
    const prior = await read(action);
    if (prior) { if (prior.value.immutableSha256 !== hash(immutable)) fail('This sound-plan request already has different inputs.'); return prior.value; }
    const record = { version: 1, kind: 'audio_plan', id: action.id, songId: action.songId,
      action: structuredClone(action), actionSha256: hash(action), immutable: structuredClone(immutable), immutableSha256: hash(immutable),
      attempts: {}, attemptHistory: [], plan: null, planSha256: null, steps: {}, publications: [], checkpoint: null,
      phase: 'admitted', activeStepId: null, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const financialBudget=aggregateBudgetBinding(action,immutable);
    if(financialBudget)record.financialBudget=financialBudget;
    validate(record, action);
    if (await storage.compareAndSwap(action.songId, action.id, null, record)) return record;
    const raced = await read(action);
    if (!raced || raced.value.immutableSha256 !== record.immutableSha256) fail('Concurrent sound-plan admission has different inputs.');
    return raced.value;
  }
  async function update(action, change) {
    for (let count = 0; count < 32; count++) {
      const previous = await read(action); if (!previous) fail('The saved sound-making request is missing.');
      const next = structuredClone(previous.value);
      if (change(next) === false) return previous.value;
      if (next.immutableSha256 !== previous.value.immutableSha256 || next.actionSha256 !== previous.value.actionSha256) fail('A progress update cannot change the original sound request.');
      next.updatedAt = new Date().toISOString(); validate(next, action);
      if (await storage.compareAndSwap(action.songId, action.id, previous.etag, next)) return next;
    }
    throw new HttpError(409, 'audio_plan_busy', 'Another worker is saving this same sound plan. Nothing was repeated.');
  }
  async function find(songId,actionId) {
    const found=await storage.readVersioned(songId,actionId);
    if(!found)return null;
    if(found.value?.kind==='audio_plan_pre_admission_rejection'){
      validateRejection(found.value,songId,actionId);
      return null;
    }
    if(!sameId(found.value.songId,songId)||!sameId(found.value.id,actionId))fail('Audio Plan lookup escaped its exact Song.');
    return validate(found.value,found.value.action);
  }
  return { read, create, update, find, findRejection, rejectIfAbsent };
}
let configured;
export function configuredAudioPlanStore() {
  if (configured) return configured;
  try {
    // Static configuration only. This does not assert Blob connectivity, access
    // rights or a successful write; runtime persistence remains authoritative.
    if (config.production && (!/^[a-z0-9]{3,24}$/.test(config.storageAccount ?? '')
        || !/^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.storageContainer ?? ''))) {
      throw Object.assign(new Error('Audio Plan storage configuration is invalid.'), { code: 'audio_plan_storage_configuration_invalid' });
    }
    configured = createAudioPlanStore(createProductionStageStore({ production: config.production,
      rootDirectory: path.resolve(process.env.CONTROL_AUDIO_PLAN_SPOOL ?? 'work/audio-plan'), namespace: 'audio-plan-stages',
      storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential() }));
    return configured;
  } catch (error) {
    const admissionDiagnostics = audioPlanAdmissionDiagnostics(error, 'store_configuration');
    logAudioPlanAdmissionFailure(admissionDiagnostics);
    throw new HttpError(503, 'audio_plan_store_unavailable', 'Audio Plan storage is not configured correctly. Saved requests have not been repeated. The service configuration needs repair.', { admissionDiagnostics });
  }
}
