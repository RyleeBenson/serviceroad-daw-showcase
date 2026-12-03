import {dispatchContinuationRoute} from './continuation-api.mjs';
import { assertSourceUseDispatch, rebindPreparedSourceUseDispatch } from './source-use-obligations.mjs';
import { assertReinterpretationGeneration } from './conversation-reinterpretation-recording.mjs';
import { assertFullScoreReinterpretationExperiment } from './reinterpretation-full-score-experiment.mjs';
import {readConversationContinuationPreparation,startConversationContinuationPreparation} from './continuation-preparation.mjs';
import { audioPlanContinuationObservation } from './audio-plan-continuation-observation.mjs';
import { validateAuthoredVoiceProjections, identityGrooveProjection } from './native-score-projection.mjs';
import { observeAudioDurationBoundary, saveAudioDurationBoundary, observeDurationBoundaryEstimate, registerDurationBoundaryEstimate } from './conversation-audio-duration.mjs';
import { planAuditionState } from './plan-audition-state.mjs';
import { finalizePlanAudio } from './plan-audio-finalization.mjs';
import { HttpError, requireUuid, rendererRequest, sha256Hex, stableUuid, validateGenerationInput } from './domain.mjs';
import { observeConversationArrangementAction, executeConversationArrangementAction } from './conversation-arrangement-commands.mjs';
import { readConversationContextualPreparation, startConversationContextualPreparation } from './conversation-contextual-preparation.mjs';
import { readContextualPartAction, startContextualPartAction } from './contextual-part-realization.mjs';
import { readContextualPassageReplacement, startContextualPassageReplacement, keepContextualPassageReplacement } from './contextual-passage-replacement.mjs';
import { config } from './config.mjs';
import { assertProviderDispatchEnabled } from './provider-dispatch.mjs';
import { createGeneration, getGenerationResult, getJobForGeneration } from './repository.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { persistWithQueueWake } from './queue-wake.mjs';
import { dispatchWaveformRoute } from './waveform-api.mjs';
import { dispatchAudioTransformRoute } from './audio-transform-api.mjs';
import { conversationAudioHash } from './conversation-audio-contract.mjs';
import { conversationAudioKeepIdentity, keepConversationAudioCandidate, observeConversationAudioKeepPublication } from './conversation-audio-keep.mjs';

import {configuredProductionStages} from './production-stage-runtime.mjs';
import {conversationProductionStageState} from './conversation-production-stages.mjs';
import { publicConversationScoreCoverage } from './conversation-score-coverage.mjs';
import { validateScoreRealizationSnapshot } from './score-realization-snapshot.mjs';
import { NATIVE_SONG_STYLE_POLICY, RAW_STYLE_POLICY } from './request-style-policy.mjs';
import { retainedCoproducerTerminalFailure } from './coproducer-provider-outcome.mjs';
import { retainedAudioPlanAdmissionFailure } from './audio-plan-admission-outcome.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const route = /^\/v1\/songs\/([^/]+)\/coproducer\/actions(?:\/([^/]+))?(?:\/(execute|keep|timing-preview|timing-choice|bass-authoring-retry|source-candidate|source-choice|source-recheck|source-preview|source-preview-choice|source-preview-tail))?$/;
const unknownStates = new Set(['outcome_unknown', 'recovery_required', 'interrupted', 'cancel_requested']);
const actionMessageId = id => stableUuid(`conversation-audio-notice:${id}`);
const defaults = { getGenerationResult, getJobForGeneration, createGeneration, getSongPlan, getSongPlanPublication,
  dispatchContinuationRoute, readConversationContinuationPreparation, startConversationContinuationPreparation, dispatchWaveformRoute, dispatchAudioTransformRoute, keepConversationAudioCandidate, readContextualPartAction, startContextualPartAction, readConversationContextualPreparation, startConversationContextualPreparation, readContextualPassageReplacement, startContextualPassageReplacement, keepContextualPassageReplacement, config };

export function publicConversationAudioAction(action, state = {}) {
  const { input, sourceUseDispatch, sourceDocumentSha256, contentSha256, providerUsage, providerDeployment, realizationContext, scoreCoverage: rawCoverage, ...visible } = action;
  const scoreCoverage = publicConversationScoreCoverage(rawCoverage);
  return { ...visible, ...state, ...(scoreCoverage ? { scoreCoverage } : {}), statusUrl: `/control/v1/songs/${action.songId}/coproducer/actions/${action.id}` };
}
function generationStylePolicy(action) {
  assertReinterpretationGeneration(action);
  if (assertFullScoreReinterpretationExperiment(action)) return NATIVE_SONG_STYLE_POLICY;
  const input = action.input, projection = input?.compositionProjection;
  if (action.kind !== 'generate_score_recording' || input?.requestStylePolicy !== NATIVE_SONG_STYLE_POLICY
      || projection?.version !== 'shared-score-to-native-yue2-realization-v1'
      || projection.status !== 'ready' || projection.includedInRendererRequest !== true) return RAW_STYLE_POLICY;
  const snapshot = input.scoreRealizationSnapshot, coverage = input.scoreRealizationCoverage;
  const changed = () => { throw new HttpError(409, 'conversation_score_realization_changed', 'The compiled score input no longer matches its retained source and coverage. Nothing was submitted.'); };
  if (!snapshot || !coverage || coverage.version !== 'native-score-control-coverage-v1'
      || !Array.isArray(coverage.selectedPartIds) || !Array.isArray(projection.selectedPartIds)
      || !publicConversationScoreCoverage(action.scoreCoverage)) changed();
  const timeline = validateScoreRealizationSnapshot(snapshot);
  if (coverage.authoredVoiceProjections !== undefined) {
    validateAuthoredVoiceProjections(timeline, coverage.selectedPartIds, coverage.authoredVoiceProjections);
    if (!Array.isArray(projection.authoredVoiceProjections) || conversationAudioHash(coverage.authoredVoiceProjections) !== conversationAudioHash(projection.authoredVoiceProjections)) changed();
    const publicSelection = coverage.authoredVoiceProjections.map(item => ({ partId: item.partId, voiceIds: item.voiceIds, transmittedEventCount: item.eventIds.length, omittedEventCount: item.omittedEventIds.length, selectionSha256: item.sha256 }));
    if (!Array.isArray(action.scoreCoverage.voiceSelection) || conversationAudioHash(publicSelection) !== conversationAudioHash(action.scoreCoverage.voiceSelection)) changed();
  } else if (projection.authoredVoiceProjections !== undefined) changed();
  if (coverage.identityGrooveProjection !== undefined) {
    const exact = identityGrooveProjection(timeline.grooveMap);
    if (!exact || !projection.identityGrooveProjection || conversationAudioHash(exact) !== conversationAudioHash(coverage.identityGrooveProjection)
      || conversationAudioHash(exact) !== conversationAudioHash(projection.identityGrooveProjection)) changed();
  } else if (projection.identityGrooveProjection !== undefined) changed();
  const { coverageSha256, ...coverageContent } = coverage;
  const abc = input.body?.request?.options?.abc;
  if (coverageSha256 !== conversationAudioHash(coverageContent) || projection.coverageSha256 !== coverageSha256
      || coverage.snapshotSha256 !== snapshot.snapshotSha256
      || snapshot.source.documentSha256 !== (action.compiledDocumentSha256 ?? action.sourceDocumentSha256)
      || snapshot.sourceCompositionSha256 !== input.compiledCompositionSha256
      || projection.sourceCompositionSha256 !== snapshot.sourceCompositionSha256
      || coverage.sourceCompositionSha256 !== snapshot.sourceCompositionSha256
      || conversationAudioHash(coverage.selectedPartIds) !== conversationAudioHash(projection.selectedPartIds)
      || typeof abc !== 'string' || projection.candidateAbcSha256 !== sha256Hex(abc)) changed();
  return NATIVE_SONG_STYLE_POLICY;
}
// Read-only evidence: never rewrite the retained score/export snapshot after Keep.
function verifiedScoreRecordingReceipt(action, result, job) {
  if (action.kind !== 'generate_score_recording') return null;
  try {
    if (generationStylePolicy(action) !== NATIVE_SONG_STYLE_POLICY) return null;
    const normalized = validateGenerationInput(action.input.body, action.input.idempotencyKey, { stylePolicy: NATIVE_SONG_STYLE_POLICY });
    if (normalized.requestHash !== action.input.requestSha256) return null;
    const generation = result.generation, receipt = generation.effectiveReceipt;
    const projection = action.input.compositionProjection;
    const nativeAbcSha256 = projection.candidateAbcSha256;
    if (!same(generation.id, action.input.generationId) || !same(generation.songId, action.songId)
        || generation.status !== 'succeeded' || generation.requestHash !== action.input.requestSha256
        || !job?.id || !same(job.generationId, generation.id) || job.status !== 'succeeded'
        || !same(receipt?.client_generation_id, generation.id)
        || receipt.submitted_request_sha256 !== generation.submittedRequestHash
        || !/^[a-f0-9]{64}$/.test(generation.submittedRequestHash ?? '')
        || receipt.submitted_abc_sha256 !== nativeAbcSha256
        || typeof receipt.server_parsed_values?.parsed_abc !== 'string'
        || sha256Hex(receipt.server_parsed_values.parsed_abc) !== nativeAbcSha256) return null;
    const output = singleOutput(result, action);
    const takes = result.takes.filter(take => output.takeIds.some(id => same(id, take.id))
      && same(take.audio.id, output.assetId) && take.audio.sha256 === output.sha256);
    if (takes.length !== output.takeIds.length || takes.some(take => !take.receipt?.id
        || !/^[a-f0-9]{64}$/.test(take.receipt.sha256 ?? ''))) return null;
    return { version: 'score-recording-receipt-v1', songId: action.songId, actionId: action.id,
      sourceRevisionId: action.baseRevisionId, sourceCompositionSha256: projection.sourceCompositionSha256,
      nativeAbcSha256, generationId: generation.id, jobId: job.id,
      assetId: output.assetId, assetSha256: output.sha256,
      takes: takes.map(take => ({ takeId: take.id, receipt: take.receipt })),
      coverage: publicConversationScoreCoverage(action.scoreCoverage) };
  } catch { return null; } // Missing/older evidence is unknown, never evidence of “not sent”.
}
function bindKeptScoreRecordingReceipt(state, saved, expected) {
  const evidence = state.scoreRecordingReceipt;
  if (!evidence) return;
  const clip = saved.publishedRevision?.document?.arrangement?.clips?.find(item => same(item.id, expected.clipId));
  const take = evidence.takes.find(item => same(item.takeId, clip?.source?.takeId));
  if (!take || !same(clip?.source?.assetId, evidence.assetId) || clip.source.sha256 !== evidence.assetSha256
      || !same(expected.assetId, evidence.assetId) || expected.sha256 !== evidence.assetSha256) {
    delete state.scoreRecordingReceipt;
    return;
  }
  const currentClip = saved.currentRevision?.document?.arrangement?.clips?.find(item => same(item.id, expected.clipId));
  state.scoreRecordingReceipt = { ...evidence, keptRevisionId: saved.publishedRevision.id,
    keptTakeId: take.takeId, clipId: expected.clipId, presentInCurrentRevision: Boolean(currentClip
      && same(currentClip.source?.takeId, take.takeId) && same(currentClip.source?.assetId, evidence.assetId)
      && currentClip.source.sha256 === evidence.assetSha256) };
}
async function observedProductionStageState(candidate, deps, savedPlan = null) {
  const state = conversationProductionStageState(candidate);
  try {
  const nodes = candidate.graph.nodes.filter(node => node.action?.kind === 'generate_score_recording'
    && node.action.input?.type === 'generation' && candidate.nodes[node.operationId]?.status === 'verified');
  // The mixed graph admits at most four audio children. Never crawl action history.
  if (!nodes.length || nodes.length > 4) return state;
  let publication = savedPlan;
  if (state.status === 'kept') {
    const expected = createSongPlanPublication({ songId: candidate.songId, operationId: candidate.id,
      baseRevisionId: candidate.source.baseRevisionId, candidateManifestHash: candidate.candidate.candidateManifestHash,
      purpose: 'production_stages_keep' });
    publication ??= await deps.getSongPlanPublication({ songId: candidate.songId, publication: expected });
    if (!publication?.publishedRevision?.id || publication.publication?.publicationId !== expected.publicationId
        || conversationAudioHash(publication.publishedRevision.document) !== candidate.candidate.documentHash) return state;
  }
  const receipts = [];
  for (const node of nodes) {
    const child = node.action, output = candidate.nodes[node.operationId].output?.audio;
    const result = await deps.getGenerationResult(child.input.generationId);
    if (!result) continue;
    const job = await deps.getJobForGeneration(child.input.generationId);
    const evidence = verifiedScoreRecordingReceipt(child, result, job);
    if (!evidence || !same(output?.assetId, evidence.assetId) || output.sha256 !== evidence.assetSha256
        || conversationAudioHash([...(output.takeIds ?? [])].map(id => id.toLowerCase()).sort())
          !== conversationAudioHash(evidence.takes.map(take => take.takeId.toLowerCase()).sort())) continue;
    const childState = { scoreRecordingReceipt: evidence };
    if (state.status === 'kept') {
      const expected = conversationAudioKeepIdentity({ songId: candidate.songId, actionId: child.id,
        baseRevisionId: child.baseRevisionId, action: child, output });
      bindKeptScoreRecordingReceipt(childState, publication, expected);
    }
    if (childState.scoreRecordingReceipt) receipts.push({ ...childState.scoreRecordingReceipt,
      parentActionId: candidate.action.id, operationId: node.operationId });
  }
  return { ...state, ...(receipts.length ? { scoreRecordingReceipts: receipts } : {}) };
  } catch { return state; } // Optional evidence reads never downgrade a saved Keep.
}
function recordedAction(record) { return record?.context?.conversationAudio === true ? record.context.audioAction : null; }
function pendingRequest(record) {
  return { id: record.id, idempotencyKey: record.context.requestKey, baseRevisionId: record.context.baseRevisionId,
    createdAt: record.createdAt, status: 'outcome_unknown' };
}
export async function saveConversationAudioAction({ action, started, repository }) {
  return repository.recordCoproducerNotice({ songId: action.songId, threadId: started.thread.id,
    messageId: actionMessageId(action.id), content: action.kind === 'blocked' ? action.blocker : action.label,
    context: { conversationAudio: true, requestMessageId: started.message.id, audioAction: action } });
}
async function recordsFor(songId, repository) {
  return repository.listConversationAudioRecords(songId);
}
function stateFor(status, error) {
  if (unknownStates.has(status)) return { status: 'outcome_unknown', ...(error?.message ? { blocker: error.message } : {}) };
  if (['accepted', 'queued'].includes(status)) return { status: 'queued' };
  if (['running', 'starting_renderer', 'saving', 'finalizing'].includes(status)) return { status: 'running' };
  if (['failed', 'cancelled'].includes(status)) return { status, ...(error?.message ? { blocker: error.message } : {}) };
  if (['succeeded', 'completed'].includes(status)) return { status: 'succeeded' };
  return { status: 'outcome_unknown', blocker: 'The saved job has an unrecognized execution state. Its request has not been repeated.' };
}
function singleOutput(result, action) {
  if (!same(result?.generation?.songId, action.songId) || result?.generation?.status !== 'succeeded') {
    throw new HttpError(409, 'conversation_audio_result_changed', 'The recording is not a completed generation for this Song.');
  }
  // A model can return multiple different takes. Do not silently choose one or
  // call an incomplete set a single kept performance.
  const takes = result.takes ?? [];
  const identities = new Set(takes.map(take => `${take.audio?.id}:${take.audio?.sha256}`));
  if (!takes.length || identities.size !== 1) throw new HttpError(409, 'conversation_audio_selection_required', 'The result contains multiple recordings. Choose one exact saved Take before keeping it.');
  const audio = takes[0].audio;
  if (!audio || !/^[a-f0-9]{64}$/i.test(audio.sha256 ?? '') || !Number.isSafeInteger(audio.decodedSampleCount)
      || audio.decodedSampleCount < 1 || !Number.isSafeInteger(Number(audio.sampleRateHz)) || Number(audio.sampleRateHz) < 1) {
    throw new HttpError(409, 'conversation_audio_decode_unconfirmed', 'The saved recording has no verified exact decoded frame count yet.');
  }
  assertReinterpretationGeneration(action);
  assertFullScoreReinterpretationExperiment(action);
  return { assetId: audio.id, sha256: audio.sha256, takeIds: takes.map(take => take.id), contentUrl: audio.contentUrl,
    ...(action.reinterpretation ? { reinterpretation: structuredClone(action.reinterpretation) } : {}),
    sampleRateHz: Number(audio.sampleRateHz), decodedSampleCount: audio.decodedSampleCount, byteCount: audio.byteCount, channels: Number(audio.channels) };
}
async function observeExecution(action, identity, deps) {
  if(action.input?.type==='source_development')return (await import('./source-development-service.mjs')).observeSourceDevelopment({action},{...deps,identity});
  if(action.input?.type==='audio_plan')return (await import('./audio-plan-worker.mjs')).observeAudioPlan(action,{...deps,identity});
  if (action.input?.type === 'delegated_composition') {
    return (await import('./delegated-composition-worker.mjs')).observeDelegatedComposition(action, { ...deps, identity });
  }
  if (action.input?.type === 'production_stages') {
    const candidate = await (deps.productionStages ?? configuredProductionStages()).get(action.songId, action.input.candidateId);
    if (!candidate || candidate.graph.schemaVersion !== 3 || candidate.action.id !== action.id
        || candidate.source.baseRevisionId !== action.baseRevisionId || candidate.action.sourceDocumentSha256 !== action.sourceDocumentSha256) throw new HttpError(409, 'production_stage_integrity', 'The saved action does not match its exact mixed candidate.');
    return observedProductionStageState(candidate, deps);
  }
  if (action.input?.type === 'arrangement_edit') return observeConversationArrangementAction(action);
  if (action.kind === 'blocked') return { status: 'blocked', blocker: action.blocker };
  if (action.input?.type === 'recorded_passage_replacement') return deps.readContextualPassageReplacement({ action, identity });
  if (action.input?.type === 'continuation') {
    let effective = action;
    if (action.input.preparation) {
      const prepared = await deps.readConversationContinuationPreparation(action);
      if (!prepared.compiledAction) return prepared;
      effective = prepared.compiledAction;
    }
    const found = await deps.dispatchContinuationRoute({method:'GET',pathname:`/v1/songs/${action.songId}/continuation-jobs`,
      query:{idempotencyKey:effective.input.idempotencyKey},identity});
    const job = found?.body?.jobs?.[0];
    if (!job) return {status:'prepared'};
    const state = stateFor(job.status,job.error);
    const recovery=continuationResultRecoveryDescriptor(job.savedResultRecovery,job.id);
    if(recovery){
      state.continuationResultRecovery=recovery;
      if(['queued','running'].includes(recovery.status))Object.assign(state,{status:recovery.status,stage:'saving_saved_result',canContinue:false,
        blocker:'Finishing the saved extension from the same generated audio. No new generation is running.'});
      else if(job.status==='failed'||recovery.status==='paused')Object.assign(state,{status:'blocked',stage:'saved_result_recovery',canContinue:true,
        blocker:'The generated extension is saved. Continue to verify and finish saving that same audio. No new generation will run.'});
    }
    if (state.status==='succeeded') {
      if (!job.output?.generationId) return {status:'recovery_required',blocker:'The generated extension is retained but its saved Take needs reconciliation.'};
      state.output = {...singleOutput(await deps.getGenerationResult(job.output.generationId),effective),
        ...(job.output.continuation?{continuation:job.output.continuation}:{}),
        ...(job.output.fullOutput?{fullOutput:job.output.fullOutput}:{})};
    }
    return {...state,continuationJobId:job.id};
  }
  if (action.input?.type === 'contextual_part') {
    let effective = action;
    if (action.input.preparation) {
      const prepared = await deps.readConversationContextualPreparation(action);
      if (!prepared.compiledAction) return prepared;
      effective = prepared.compiledAction;
    }
    const state = await deps.readContextualPartAction({ action: effective, identity });
    return { ...state, ...(state.requiresAdvance ? { canContinue: true } : {}) };
  }
  if (action.input?.type === 'generation') {
    const result = await deps.getGenerationResult(action.input.generationId);
    if (!result) return { status: 'prepared' };
    if (!same(result.generation.songId, action.songId) || result.generation.requestHash !== action.input.requestSha256) {
      throw new HttpError(409, 'conversation_audio_request_changed', 'The saved generation identity belongs to different input.');
    }
    const job = await deps.getJobForGeneration(action.input.generationId);
    const state = stateFor(job?.status === 'outcome_unknown' ? job.status : result.generation.status,
      { message: result.generation.failureMessage || job?.error?.message });
    if (state.status === 'succeeded') {
      state.output = singleOutput(result, action);
      const receipt = verifiedScoreRecordingReceipt(action, result, job);
      if (receipt) state.scoreRecordingReceipt = receipt;
    }
    return state;
  }
  if (action.input?.type === 'waveform') {
    const found = await deps.dispatchWaveformRoute({ method: 'GET', pathname: `/v1/songs/${action.songId}/waveform-jobs`,
      query: { idempotencyKey: action.input.idempotencyKey }, identity });
    const job = found?.body?.jobs?.[0];
    if (!job) return { status: 'prepared' };
    const state = stateFor(job.status, job.error);
    if (state.status === 'succeeded') {
      if (!job.output?.generationId) return { status: 'outcome_unknown', blocker: 'The reconstruction has no confirmed saved Take yet.' };
      state.output = singleOutput(await deps.getGenerationResult(job.output.generationId), action);
    }
    return state;
  }
  if (action.input?.type === 'transform') {
    const jobId = stableUuid(`audio_transform:${action.songId}:${action.input.idempotencyKey}`);
    let found;
    try { found = await deps.dispatchAudioTransformRoute({ method: 'GET', pathname: `/v1/songs/${action.songId}/audio-transforms/${jobId}` }); }
    catch (error) { if (error.status === 404 || error.statusCode === 404) return { status: 'prepared' }; throw error; }
    const job = found?.body?.job;
    if (!job) return { status: 'prepared' };
    const state = stateFor(job.status, job.error);
    if (state.status === 'succeeded') {
      if (!job.output?.generationId) return { status: 'outcome_unknown', blocker: 'The transform has no confirmed saved Take yet.' };
      state.output = singleOutput(await deps.getGenerationResult(job.output.generationId), action);
    }
    return state;
  }
  throw new HttpError(409, 'conversation_audio_adapter_unavailable', 'This saved operation does not have an installed execution adapter.');
}

async function effectiveContinuationAction(action,deps){
  if(action.input?.type!=='continuation'||action.input.preparation!==true)return action;
  const prepared=await deps.readConversationContinuationPreparation(action);
  const effective=prepared?.compiledAction;
  if(!effective)return action;
  const {contentSha256,...body}=effective;
  if(effective.id!==action.id||effective.songId!==action.songId||effective.requestMessageId!==action.requestMessageId
      ||effective.input?.type!=='continuation'||effective.input.preparation!==false||contentSha256!==conversationAudioHash(body))
    throw new HttpError(409,'continuation_action_changed','The completed source preparation does not bind this exact saved continuation.');
  return rebindPreparedSourceUseDispatch(action,effective);
}

// The descriptor is execution authority only after the read-only full preflight.
// Keep its immutable job/result identity separate from a changing recovery status.
export function continuationResultRecoveryDescriptor(value,jobId=value?.jobId){
  if(!value||value.mode!=='saved_result_only'||value.inferenceWillNotRepeat!==true||!same(value.jobId,jobId)
      ||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).test(value.jobId??'')
      ||['requestHash','resultSha256','proofSha256'].some(key=>!(/^[a-f0-9]{64}$/).test(value[key]??''))
      ||value.status!==undefined&&!['queued','running','paused','completed'].includes(value.status))return null;
  return Object.fromEntries(['mode','jobId','requestHash','resultSha256','proofSha256','inferenceWillNotRepeat',...(value.status?['status']:[])].map(key=>[key,value[key]]));
}
function sameContinuationRecovery(a,b){
  const identity=value=>{const parsed=continuationResultRecoveryDescriptor(value);if(!parsed)return null;delete parsed.status;return parsed;};
  return Boolean(identity(a)&&identity(b)&&conversationAudioHash(identity(a))===conversationAudioHash(identity(b)));
}
export async function preflightConversationContinuationResultRecovery(action,expected,options={}){
  const deps={...defaults,...options};action=await effectiveContinuationAction(action,deps);
  if(action.input?.type!=='continuation'||!continuationResultRecoveryDescriptor(expected))
    throw new HttpError(409,'continuation_recovery_changed','The saved extension recovery is no longer available.',{notAdmitted:true});
  const observed=await observeConversationAudioAction(action,deps);
  if(!sameContinuationRecovery(expected,observed.continuationResultRecovery))
    throw new HttpError(409,'continuation_recovery_changed','The saved extension result changed. Refresh this same request.',{notAdmitted:true});
  const plan=await deps.getSongPlan(action.songId);
  if(!same(plan?.currentRevision?.id,action.baseRevisionId)||conversationAudioHash(plan.currentRevision.document)!==action.sourceDocumentSha256)
    throw new HttpError(409,'stale_plan_revision','The Song changed after this saved extension. Nothing was submitted.',{notAdmitted:true});
  const checked=await deps.dispatchContinuationRoute({method:'POST',pathname:`/v1/songs/${action.songId}/continuation-jobs/${expected.jobId}/recovery-check`,
    body:{proofSha256:expected.proofSha256},identity:options.identity});
  if(!sameContinuationRecovery(expected,checked?.body?.recovery))
    throw new HttpError(409,'continuation_recovery_changed','The verified extension result does not match the observed recovery.',{notAdmitted:true});
  return continuationResultRecoveryDescriptor(checked.body.recovery);
}

export async function observeConversationAudioAction(action, { identity, ...overrides } = {}) {
  const deps = { ...defaults, ...overrides };
  action=await effectiveContinuationAction(action,deps);
  const state = await observeExecution(action, identity, deps);
  if (action.input?.type === 'audio_plan') {
    const records = deps.audioPlanContinuationRecords ?? await (deps.records ?? (await import('./coproducer-repository.mjs')).listConversationAudioRecords)(action.songId);
    const continuation = audioPlanContinuationObservation({action, records, ownerSubject: identity?.subject});
    const terminalObservation = await (await import('./audio-plan-worker.mjs')).observeAudioPlanTerminalObservation(action, state,
      {...deps, identity, terminalObservationRecords: records, terminalObservationContinuation: continuation});
    const parkedSource = await (await import('./audio-plan-worker.mjs')).observeAudioPlanParkedSourceProjection(action, state,
      {...deps, identity, terminalObservationRecords: records, terminalObservationContinuation: continuation});
    return publicConversationAudioAction(action, {...(parkedSource?.state ?? state), audioPlanContinuation: continuation, ...(terminalObservation ? {terminalObservation} : {})});
  }
  if (action.input?.type === 'delegated_composition') return publicConversationAudioAction(action, state);
  if (state.output && !['recorded_passage_replacement', 'production_stages'].includes(action.input?.type)) {
    const expected = conversationAudioKeepIdentity({ songId: action.songId, actionId: action.id, baseRevisionId: action.baseRevisionId, action, output: state.output });
    const saved = await deps.getSongPlanPublication({ songId: action.songId, publication: expected.publication });
    if (saved) {
      if(expected.continuation){
        const receipt=observeConversationAudioKeepPublication(saved,expected,true);
        Object.assign(state,{status:'kept',keptRevisionId:receipt.keptRevisionId,keptClipId:receipt.clipId,
          keptTrackId:receipt.trackId,presentInCurrentRevision:receipt.presentInCurrentRevision,
          ...(receipt.originalClipId?{originalClipId:receipt.originalClipId}:{})});
      }else{
        const clip = saved.currentRevision?.document?.arrangement?.clips?.find(item => same(item.id, expected.clipId));
        state.status = 'kept'; state.keptRevisionId = saved.publishedRevision.id;
        state.keptClipId = expected.clipId; state.keptTrackId = expected.trackId;
        state.presentInCurrentRevision = Boolean(clip && same(clip.source?.assetId, expected.assetId) && clip.source.sha256 === expected.sha256);
        bindKeptScoreRecordingReceipt(state, saved, expected);
      }
    }
  }
  // Historical Keeps remain immutable. Only unaccepted new output is bounded.
  const bounded = state.status === 'kept' ? state : await observeAudioDurationBoundary(action, state, deps);
  if (bounded.output?.sourceKind === 'duration_bounded_derivative' || bounded.output?.derivationKind === 'duration_bounded_derivative') {
    const expected = conversationAudioKeepIdentity({ songId: action.songId, actionId: action.id, baseRevisionId: action.baseRevisionId, action, output: bounded.output });
    const saved = await deps.getSongPlanPublication({ songId: action.songId, publication: expected.publication });
    if (saved) {
      const clip = saved.currentRevision?.document?.arrangement?.clips?.find(item => same(item.id, expected.clipId));
      bounded.status = 'kept'; bounded.keptRevisionId = saved.publishedRevision.id;
      bounded.keptClipId = expected.clipId; bounded.keptTrackId = expected.trackId;
      bounded.presentInCurrentRevision = Boolean(clip && same(clip.source?.assetId, expected.assetId) && clip.source.sha256 === expected.sha256);
    }
  }
  if (bounded.scoreRecordingReceipt && (!same(bounded.output?.assetId, bounded.scoreRecordingReceipt.assetId)
      || bounded.output?.sha256 !== bounded.scoreRecordingReceipt.assetSha256)) delete bounded.scoreRecordingReceipt;
  return publicConversationAudioAction(action, await observeDurationBoundaryEstimate(action, bounded, deps));
}

export async function executeConversationAudioAction(action, options = {}) {
  const deps = { ...defaults, ...options }, { identity, notifyWorker = async () => ({ state: 'not_configured' }) } = options;
  action=await effectiveContinuationAction(action,deps);
  if(action.input?.type==='source_development'){
    const service=await import('./source-development-service.mjs'),state=await service.observeSourceDevelopment({action},{...deps,identity});
    if(state.status!=='prepared'&&state.requiresFinalization!==true)return publicConversationAudioAction(action,state);
    assertSourceUseDispatch(action);
    return publicConversationAudioAction(action,await service.startSourceDevelopment({action,finalizeOnly:state.status!=='prepared'},{...deps,identity}));
  }
  if(action.input?.type==='audio_plan'){
    const state=await (await import('./audio-plan-worker.mjs')).executeAudioPlan(action,{...deps,identity,notifyWorker});
    return publicConversationAudioAction(action,state);
  }
  if (action.input?.type === 'delegated_composition') {
    const state = await (await import('./delegated-composition-worker.mjs')).executeDelegatedComposition(action, { ...deps, identity, notifyWorker });
    return publicConversationAudioAction(action, state);
  }
  if (action.input?.type === 'production_stages') {
    const candidate = await (deps.productionStages ?? configuredProductionStages()).run(action.songId, action.input.candidateId, { identity, notifyWorker, signal: options.signal });
    return publicConversationAudioAction(action, await observedProductionStageState(candidate, deps));
  }
  let observed = await observeConversationAudioAction(action, deps);
  if(action.input?.type==='continuation'&&(observed.continuationResultRecovery||options.expectedContinuationResultRecovery)){
    const expected=options.expectedContinuationResultRecovery??observed.continuationResultRecovery;
    if(!sameContinuationRecovery(expected,observed.continuationResultRecovery))
      throw new HttpError(409,'continuation_recovery_changed','The saved extension recovery changed. Refresh this same request.',{notAdmitted:true});
    if(options.explicitContinue!==true||observed.canContinue!==true)return observed;
    const plan=await deps.getSongPlan(action.songId);
    if(!same(plan?.currentRevision?.id,action.baseRevisionId)||conversationAudioHash(plan.currentRevision.document)!==action.sourceDocumentSha256)
      throw new HttpError(409,'stale_plan_revision','The Song changed after this saved extension. Nothing was submitted.',{notAdmitted:true});
    const verified=continuationResultRecoveryDescriptor(expected);
    // /recover performs the full artifact verification before its first write.
    await deps.dispatchContinuationRoute({method:'POST',pathname:`/v1/songs/${action.songId}/continuation-jobs/${verified.jobId}/recover`,
      body:{proofSha256:verified.proofSha256},identity});
    return observeConversationAudioAction(action,deps);
  }
  if(action.input?.type==='continuation'&&action.input.preparation===true&&!action.audioPlanParentId
      &&observed.stage==='source_evidence_saved'&&observed.canContinue===true){
    const recovered=await deps.startConversationContinuationPreparation(action,{explicitContinue:true,sourceAttachmentRecoveryOnly:true});
    if(!recovered.compiledAction)return publicConversationAudioAction(action,recovered);
    action=await effectiveContinuationAction(action,deps);
    observed=await observeConversationAudioAction(action,deps);
  }
  if (observed.status !== 'prepared' && !(['contextual_part', 'recorded_passage_replacement','continuation'].includes(action.input?.type) && observed.canContinue === true)) return observed;
  assertSourceUseDispatch(action,{allowPreparation:true});
  const plan = await deps.getSongPlan(action.songId);
  if (!same(plan?.currentRevision?.id, action.baseRevisionId) || conversationAudioHash(plan.currentRevision.document) !== action.sourceDocumentSha256) {
    throw new HttpError(409, 'stale_plan_revision', 'The Song changed after this audio request was planned. The retained action cannot overwrite or silently rebase it.');
  }
  if (observed.stage === 'duration_boundary' && observed.retainedOutput) {
    let boundedOutput = null;
    try {
      boundedOutput = await saveAudioDurationBoundary(action, observed.retainedOutput, deps);
      await registerDurationBoundaryEstimate(action, boundedOutput, deps);
      return observeConversationAudioAction(action, deps);
    } catch (error) {
      if (boundedOutput?.estimated) return publicConversationAudioAction(action, { ...observed,
        status: 'outcome_unknown', stage: 'estimate_registration', canContinue: false, retainedOutput: boundedOutput,
        blocker: error.message, error: { code: error.code ?? 'audio_duration_registration_unconfirmed', message: error.message },
        recovery: 'The bounded estimate is saved. Recover this same action to reconcile its source registration; no model or separation replay is needed.' });
      return publicConversationAudioAction(action, { ...observed, status: 'blocked', canContinue: false,
        blocker: error.message, error: { code: error.code ?? 'audio_duration_save_unconfirmed', message: error.message },
        recovery: 'The original output is retained. Retry this same saved action after resolving the reported boundary-save problem; no provider replay is needed.' });
    }
  }
  if (observed.stage === 'estimate_registration' && observed.retainedOutput) {
    try {
      await registerDurationBoundaryEstimate(action, observed.retainedOutput, deps);
      return observeConversationAudioAction(action, deps);
    } catch (error) {
      return publicConversationAudioAction(action, { ...observed, status: 'outcome_unknown', canContinue: false,
        blocker: error.message, error: { code: error.code ?? 'audio_duration_registration_unconfirmed', message: error.message },
        recovery: 'The exact bounded audio remains saved. Recover this same action after resolving the source-registration problem; no model or separation replay is needed.' });
    }
  }
  if (action.input.type === 'arrangement_edit') {
    await executeConversationArrangementAction(action);
  } else if (action.input.type === 'recorded_passage_replacement') {
    await deps.startContextualPassageReplacement({ action, identity, notifyWorker, explicitContinue: options.explicitContinue === true });
  } else if (action.input.type === 'continuation') {
    let effective = action;
    // Do not spend on a new source transcription while no qualified continuation
    // artifact can consume it. Existing preparation may still be reconciled.
    if (action.input.preparation && observed.status==='prepared') {
      const capability=await deps.dispatchContinuationRoute({method:'GET',pathname:'/v1/continuation-capabilities',identity});
      if(capability?.body?.enabled!==true)return publicConversationAudioAction(action,{status:'blocked',canContinue:true,
        blocker:capability?.body?.reason??'The existing-engine continuation runtime is not qualified for dispatch yet.',
        error:{code:'continuation_unavailable'},sourcePreparationDispatched:false});
    }
    if (action.input.preparation) {
      const prepared = await deps.startConversationContinuationPreparation(action,{explicitContinue:options.explicitContinue===true});
      if (!prepared.compiledAction) return publicConversationAudioAction(action,prepared);
      effective=rebindPreparedSourceUseDispatch(action,prepared.compiledAction);
    }
    assertSourceUseDispatch(effective);
    await deps.dispatchContinuationRoute({method:'POST',pathname:`/v1/songs/${action.songId}/continuation-jobs`,
      body:effective.input.body,idempotencyKey:effective.input.idempotencyKey,identity});
  } else if (action.input.type === 'contextual_part') {
    let effective = action;
    if (action.input.preparation) {
      const prepared = await deps.startConversationContextualPreparation(action, { explicitContinue: options.explicitContinue === true });
      if (!prepared.compiledAction) return publicConversationAudioAction(action, prepared);
      effective = rebindPreparedSourceUseDispatch(action,prepared.compiledAction);
    }
    assertSourceUseDispatch(effective);
    await deps.startContextualPartAction({ action: effective, identity, notifyWorker, signal: options.signal });
  } else if (action.input.type === 'generation') {
    const sourceUseSubmission=assertSourceUseDispatch(action);
    assertProviderDispatchEnabled(deps.config);
    if (!deps.config.rendererUrl || !deps.config.rendererRevision || !deps.config.rendererImageDigest) throw new HttpError(503, 'renderer_not_configured', 'The pinned music renderer is not configured. Your request is saved.');
    const stylePolicy = generationStylePolicy(action);
    const input = validateGenerationInput(action.input.body, action.input.idempotencyKey, { stylePolicy });
    if (stylePolicy === NATIVE_SONG_STYLE_POLICY && input.requestHash !== action.input.requestSha256) {
      throw new HttpError(409, 'conversation_score_realization_changed', 'The native score request differs from its saved request hash. Nothing was submitted.');
    }
    const generationId = action.input.generationId;
    const payload = rendererRequest(generationId, input.request, deps.config.rendererModelId);
    const { result: saved } = await persistWithQueueWake(() => deps.createGeneration({ input, generationId, requestJson: input.request,
      submittedSettings: { model: deps.config.rendererModelId, client_generation_id: generationId, request: input.request, submitted_request_sha256: payload.submitted_request_sha256,
        ...(sourceUseSubmission?{source_use_submission:sourceUseSubmission}:{}),
        ...(stylePolicy === NATIVE_SONG_STYLE_POLICY ? { request_style_policy: stylePolicy,
          score_realization_snapshot_sha256: action.input.scoreRealizationSnapshot.snapshotSha256,
          score_realization_coverage_sha256: action.input.scoreRealizationCoverage.coverageSha256 } : {}) },
      renderer: { name: 'Service Road YuE2 conversational candidate', modelId: deps.config.rendererModelId, backend: 'cuda', revision: deps.config.rendererRevision,
        imageDigest: deps.config.rendererImageDigest, configuration: { adapter: 'POST /v1/tasks/run', scaleToZero: true } },
      submittedRequestSha256: payload.submitted_request_sha256, submittedAbcSha256: payload.submitted_abc_sha256 || null }), notifyWorker, deps.config);
    if (saved?.conflict) throw new HttpError(409, 'idempotency_conflict', 'This audio request identity already belongs to different input.');
    if (saved?.missingSong) throw new HttpError(404, 'not_found', 'Song does not belong to the selected project.');
  } else if (action.input.type === 'waveform') {
    assertSourceUseDispatch(action);
    await deps.dispatchWaveformRoute({ method: 'POST', pathname: `/v1/songs/${action.songId}/waveform-jobs`,
      body: action.input.body, idempotencyKey: action.input.idempotencyKey, identity });
  } else if (action.input.type === 'transform') {
    assertSourceUseDispatch(action);
    await deps.dispatchAudioTransformRoute({ method: 'POST', pathname: `/v1/songs/${action.songId}/audio-transforms`,
      body: action.input.body, idempotencyKey: action.input.idempotencyKey });
  }
  return observeConversationAudioAction(action, deps);
}

export async function replayConversationAudioRequest({ songId, started, repository, ...options }) {
  const records = await recordsFor(songId, repository);
  const notice = records.find(record => same(record.context?.requestMessageId, started.message.id) && recordedAction(record));
  if (notice) return { status: 200, body: { thread: { id: started.message.threadId, songId }, messages: [started.message, notice], proposal: null,
    action: await observeConversationAudioAction(recordedAction(notice), options), reused: true } };
  const reply = records.find(record => same(record.context?.requestMessageId, started.message.id) && record.proposalId);
  if (reply) {
    const history = await repository.getCoproducerHistory(songId);
    const proposal = history?.proposals?.find(item => same(item.id, reply.proposalId)) ?? null;
    return { status: 200, body: { thread: history?.thread, messages: [started.message, reply], proposal, reused: true } };
  }
  const terminal = retainedCoproducerTerminalFailure(records, started.message) ?? retainedAudioPlanAdmissionFailure(records, started.message);
  if (terminal) throw new HttpError(502, terminal.error.code, terminal.error.message,
    { ...terminal.error.details, terminal: true, terminalEvidenceSha256: terminal.evidenceSha256 });
  return { status: 202, body: { thread: { id: started.message.threadId, songId }, messages: [started.message], proposal: null,
    pendingRequest: pendingRequest(started.message), reused: true } };
}

// Page only the expensive observation work, never the membership/active-request
// journal. Every page rechecks the same owner, full journal and current revision.
// A cursor is read-position consistency, not authentication or execution authority.
const historyPageVersion='conversation-audio-history-page-v1';
function historySnapshot(songId,identity,records,plan){
  return conversationAudioHash({songId:songId.toLowerCase(),owner:sha256Hex(identity?.subject??''),
    records:records.map(record=>({...record,createdAt:record.createdAt instanceof Date?record.createdAt.toISOString():record.createdAt})),
    revision:plan?.currentRevision??null});
}
function historyPage(query,snapshot,total,now=Date.now()){
  if(query.page===undefined&&query.cursor===undefined)return null;
  const invalid=()=>{throw new HttpError(400,'conversation_audio_history_cursor_invalid','Refresh the complete saved music history. Its page cursor is invalid.');};
  if(query.page!=='1'||Object.keys(query).some(key=>!['page','cursor'].includes(key)))invalid();
  let offset=0,startedAt=now;
  if(query.cursor!==undefined){
    if(typeof query.cursor!=='string'||!query.cursor.length||query.cursor.length>1024||!/^[A-Za-z0-9_-]+$/.test(query.cursor))invalid();
    let cursor;try{cursor=JSON.parse(Buffer.from(query.cursor,'base64url').toString('utf8'));}catch{invalid();}
    if(!cursor||Object.keys(cursor).sort().join(',')!=='offset,snapshot,startedAt,version'||cursor.version!==historyPageVersion
      ||!Number.isSafeInteger(cursor.offset)||cursor.offset<1||cursor.offset>=total
      ||!Number.isSafeInteger(cursor.startedAt)||cursor.startedAt>now||now-cursor.startedAt>30*60*1000)invalid();
    if(cursor.snapshot!==snapshot)throw new HttpError(409,'conversation_audio_history_changed','Saved music changed while its complete history was loading. Refresh before continuing.');
    offset=cursor.offset;startedAt=cursor.startedAt;
  }
  const end=Math.min(offset+1,total);
  return {version:historyPageVersion,snapshotSha256:snapshot,offset,total,complete:end===total,
    nextCursor:end===total?null:Buffer.from(JSON.stringify({version:historyPageVersion,snapshot,offset:end,startedAt})).toString('base64url')};
}

export async function dispatchConversationAudioRoute({ method, pathname, body, identity, query={} }, repository, options = {}) {
  const match = pathname.match(route); if (!match) return null;
  const songId = requireUuid(match[1], 'songId');
  if (!await repository.getSong(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  if (match[2] === 'finalize' && !match[3]) {
    if (method !== 'POST') return null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['baseRevisionId', 'requestId'].includes(key))) throw new HttpError(400, 'invalid_plan_audio', 'Finalize requires the current Song revision and a stable request identity.');
    return { status: 200, body: await finalizePlanAudio({ songId, ...body }) };
  }
  const records = await recordsFor(songId, repository), notices = records.filter(recordedAction);
  const optionsWithIdentity = { ...options, identity, audioPlanContinuationRecords: records };
  if (!match[2]) {
    if (method !== 'GET') return null;
    const paged=query.page!==undefined||query.cursor!==undefined;
    const pagePlan=paged?await (options.getSongPlan??getSongPlan)(songId):null;
    const snapshot=paged?historySnapshot(songId,identity,records,pagePlan):null;
    const page=historyPage(query,snapshot,notices.length);
    const resolved = new Set(records.filter(record => recordedAction(record) || record.proposalId).map(record => record.context?.requestMessageId?.toLowerCase()).filter(Boolean));
    const actions = [];
    for (const notice of page?notices.slice(page.offset,page.offset+1):notices) actions.push(await observeConversationAudioAction(recordedAction(notice), optionsWithIdentity));
    // A retained invalid proposal is a known terminal planning failure, not
    // unknown audio admission. Explicit revision has its own tracked endpoint.
    for (const record of records) if (record.context?.failure?.stage === 'proposal_validation' && record.context.failure.messageId) resolved.add(record.context.failure.messageId.toLowerCase());
    const terminalRequests = [];
    for (const record of records.filter(item => item.role === 'user' && (item.context?.audioExecution === true || item.context?.audioExecution === false && ['score_only','planning_only'].includes(item.context?.compositionExecution)))) {
      const terminal = retainedCoproducerTerminalFailure(records, record) ?? retainedAudioPlanAdmissionFailure(records, record);
      if (!terminal) continue;
      resolved.add(record.id.toLowerCase());
      terminalRequests.push({ ...pendingRequest(record), status: 'blocked', error: terminal.error,
        terminalEvidenceSha256: terminal.evidenceSha256 });
    }
    const { listCoproducerProposalStatuses } = await import('./coproducer-proposal-worker.mjs');
    const proposalRequests = await listCoproducerProposalStatuses({ songId, history: { messages: records } }, { ...options, repository });
    for (const request of proposalRequests) resolved.add(request.id.toLowerCase());
    const pendingRequests = records.filter(record => record.role === 'user' && (record.context?.audioExecution === true || record.context?.audioExecution === false && ['score_only','planning_only'].includes(record.context?.compositionExecution)) && !resolved.has(record.id.toLowerCase())).map(pendingRequest);
    const plan = await (options.getSongPlan ?? getSongPlan)(songId);
    if(page&&historySnapshot(songId,identity,await recordsFor(songId,repository),plan)!==snapshot)
      throw new HttpError(409,'conversation_audio_history_changed','Saved music changed while its complete history was loading. Refresh before continuing.');
    return { status: 200, body: { actions, pendingRequests, terminalRequests, proposalRequests, planAuditions: planAuditionState(plan, actions),
      ...(page?{page:{...page,songId,actionIds:notices.map(notice=>recordedAction(notice).id)}}:{}) } };
  }
  const id = requireUuid(match[2], 'actionId'), notice = notices.find(item => same(recordedAction(item).id, id));
  if (!notice) throw new HttpError(404, 'not_found', 'Saved conversation audio action was not found.');
  let action = recordedAction(notice);
  if(method==='POST'&&match[3]==='keep')action=await effectiveContinuationAction(action,{...defaults,...optionsWithIdentity});
  if (method === 'GET' && !match[3]) return { status: 200, body: { action: await observeConversationAudioAction(action, optionsWithIdentity) } };
  if (method !== 'POST') return null;
  if(match[3]==='source-preview-tail'){
    const allowed=['baseRevisionId','previewId','requestId','explicitPreserveRelease'];
    const invalid=()=>{throw new HttpError(400,'audio_plan_source_preview_tail_invalid','Explicitly authorize the exact saved preview’s complete bounded release.',{notAdmitted:true});};
    if(action.input?.type!=='audio_plan'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k))||allowed.some(k=>!Object.hasOwn(body,k))||body.explicitPreserveRelease!==true)invalid();
    let input;try{input={...body,baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),previewId:requireUuid(body.previewId,'previewId'),requestId:requireUuid(body.requestId,'requestId')};}catch{invalid();}
    const worker=await import('./audio-plan-worker.mjs'),result=await worker.authorizeSourceReviewTail(action,input,repository,optionsWithIdentity);await options.notifyWorker?.();return {status:200,body:{action:publicConversationAudioAction(action,result.action)}};
  }
  if(['source-preview','source-preview-choice'].includes(match[3])){
    const choosing=match[3]==='source-preview-choice',allowed=choosing?['baseRevisionId','previewId','scopeStepIds','requestId','explicitChoice']:['baseRevisionId','failedStepId','candidateId','rejectionSha256','requestId','explicitPreview','sourceSelection','playbackMode'];
    const invalid=()=>{throw new HttpError(400,choosing?'audio_plan_source_preview_choice_invalid':'audio_plan_source_preview_invalid','Use the exact explicit saved-source preview request.',{notAdmitted:true});};
    if(action.input?.type!=='audio_plan'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k))||allowed.filter(k=>!['sourceSelection','playbackMode'].includes(k)).some(k=>!Object.hasOwn(body,k)))invalid();
    if(choosing?body.explicitChoice!==true||!Array.isArray(body.scopeStepIds)||!body.scopeStepIds.length||body.scopeStepIds.length>32||new Set(body.scopeStepIds).size!==body.scopeStepIds.length:body.explicitPreview!==true||typeof body.failedStepId!=='string'||!/^[a-f0-9]{64}$/.test(body.rejectionSha256??''))invalid();
    if(!choosing&&Object.hasOwn(body,'playbackMode')&&!['prepared','original'].includes(body.playbackMode))invalid();
    if(!choosing&&Object.hasOwn(body,'sourceSelection')){const x=body.sourceSelection,keys=['assetId','regionId','startSample','endSample','sampleRateHz','takeId','performanceJobId'];if(body.candidateId!==null||!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(x,k))||!Number.isSafeInteger(x.startSample)||x.startSample<0||!Number.isSafeInteger(x.endSample)||x.endSample<=x.startSample||!Number.isSafeInteger(x.sampleRateHz)||x.sampleRateHz<8000||x.sampleRateHz>96000)invalid();try{for(const k of ['assetId','regionId','takeId','performanceJobId'])if(x[k]!==null)requireUuid(x[k],k);}catch{invalid();}}
    let input;try{input={...body,baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),requestId:requireUuid(body.requestId,'requestId'),...(choosing?{previewId:requireUuid(body.previewId,'previewId')}:{candidateId:body.candidateId===null?null:requireUuid(body.candidateId,'candidateId')})};}catch{invalid();}
    const worker=await import('./audio-plan-worker.mjs'),result=await(choosing?worker.authorizeSourceReviewChoice:worker.authorizeSourceReviewPreview)(action,input,repository,optionsWithIdentity);await options.notifyWorker?.();return{status:200,body:{action:publicConversationAudioAction(action,result.action)}};
  }
  if (match[3] === 'source-recheck') {
    const allowed=['baseRevisionId','candidateId','rejectionSha256','requestId','explicitReevaluation'];
    const invalid=()=>{throw new HttpError(400,'audio_plan_sound_recheck_invalid','Explicitly request a check of this exact saved sound and rejection.',{notAdmitted:true});};
    if(action.input?.type!=='audio_plan'||!body||typeof body!=='object'||Array.isArray(body)
      ||Object.keys(body).some(k=>!allowed.includes(k))||allowed.some(k=>!Object.hasOwn(body,k))
      ||body.explicitReevaluation!==true||!/^[a-f0-9]{64}$/.test(body.rejectionSha256??''))invalid();
    let input;try{input={...body,baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),candidateId:requireUuid(body.candidateId,'candidateId'),requestId:requireUuid(body.requestId,'requestId')};}catch{invalid();}
    const worker=await import('./audio-plan-worker.mjs'),result=await worker.authorizeAudioPlanSourceReevaluation(action,input,repository,optionsWithIdentity);
    await options.notifyWorker?.();
    return {status:200,body:{action:publicConversationAudioAction(action,result.action)}};
  }
  if (['source-candidate', 'source-choice'].includes(match[3])) {
    const choosing = match[3] === 'source-choice';
    const allowed = choosing
      ? ['baseRevisionId', 'candidateId', 'rejectionSha256', 'scopeStepIds', 'explicitChoice']
      : ['baseRevisionId', 'failedStepId', 'rejectionSha256', 'requestId', 'explicitNewCandidate'];
    const invalid = () => { throw new HttpError(400, choosing ? 'audio_plan_sound_choice_invalid' : 'audio_plan_sound_candidate_invalid',
      choosing ? 'Explicitly choose the saved candidate and exact pending step scope.' : 'Explicitly request one new sound candidate for the exact saved rejection.', { notAdmitted: true }); };
    if (action.input?.type !== 'audio_plan' || !body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key))
      || typeof body.rejectionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.rejectionSha256)) invalid();
    const stepId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value);
    if (choosing) {
      if (body.explicitChoice !== true || !Array.isArray(body.scopeStepIds) || !body.scopeStepIds.length
        || body.scopeStepIds.length > 32 || new Set(body.scopeStepIds).size !== body.scopeStepIds.length
        || body.scopeStepIds.some(id => !stepId(id))) invalid();
    } else if (body.explicitNewCandidate !== true || !stepId(body.failedStepId)) invalid();
    let input;
    try {
      input = { ...body, baseRevisionId: requireUuid(body.baseRevisionId, 'baseRevisionId'),
        ...(choosing ? { candidateId: requireUuid(body.candidateId, 'candidateId'), scopeStepIds: [...body.scopeStepIds] }
          : { requestId: requireUuid(body.requestId, 'requestId') }) };
    } catch { invalid(); }
    const worker = await import('./audio-plan-worker.mjs');
    const chosen = choosing
      ? await worker.authorizeAudioPlanSourceChoice(action, input, repository, optionsWithIdentity)
      : await worker.authorizeAudioPlanSourceCandidate(action, input, repository, optionsWithIdentity);
    await options.notifyWorker?.();
    return { status: 200, body: { action: publicConversationAudioAction(action, chosen.action) } };
  }
  if(match[3]==='bass-authoring-retry'){
    const allowed=['baseRevisionId','childActionId','rejectionSha256','explicitNewAuthoring'];
    if(action.input?.type!=='audio_plan'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!allowed.includes(key))
      ||body.explicitNewAuthoring!==true||!/^[a-f0-9]{64}$/.test(body.rejectionSha256??''))throw new HttpError(400,'invalid_audio_plan_bass_request','Explicitly request a new proposal for the exact retained rejected bass step.');
    const input={...body,baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),childActionId:requireUuid(body.childActionId,'childActionId')};
    const worker=await import('./audio-plan-worker.mjs'),chosen=await worker.authorizeBassAuthoringRecovery(action,input,repository,optionsWithIdentity);
    if(chosen.reused){await options.notifyWorker?.();return {status:200,body:{action:publicConversationAudioAction(action,chosen.action)}};}
    const continued=await executeConversationAudioAction(action,{...optionsWithIdentity,explicitContinue:true});
    await options.notifyWorker?.();return {status:202,body:{action:continued}};
  }
  if (['timing-preview','timing-choice'].includes(match[3])) {
    const choosing=match[3]==='timing-choice',allowed=choosing?['baseRevisionId','previewSha256','explicitChoice','timingBasis','scopeStepIds']:['baseRevisionId'];
    if(action.input?.type!=='audio_plan'||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!allowed.includes(key)))throw new HttpError(400,'invalid_audio_plan_timing_request','Use the exact saved source timing preview.');
    const baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId'),worker=await import('./audio-plan-worker.mjs');
    if(!choosing){
      try{return {status:200,body:{preview:await worker.previewAudioPlanSourceTiming(action,{baseRevisionId},optionsWithIdentity)}};}
      catch(error){
        if(!['source_conditioning_grid_unrepresentable','contextual_part_context_budget_exceeded'].includes(error.code))throw error;
        return {status:200,body:{preview:null,blocked:{code:error.code,message:String(error.message).slice(0,1200),conditioningDiagnostics:error.details?.conditioningDiagnostics??error.details??null}}};
      }
    }
    if(!/^[a-f0-9]{64}$/.test(body.previewSha256??'')||body.explicitChoice!==true||body.timingBasis!=='fit_requested_tempo'||!Array.isArray(body.scopeStepIds)||!body.scopeStepIds.length||body.scopeStepIds.length>12||body.scopeStepIds.some(id=>typeof id!=='string'||id.length>100))throw new HttpError(400,'invalid_audio_plan_timing_request','Approve the exact displayed timing and named step scope.');
    const chosen=await worker.chooseAudioPlanSourceTiming(action,{...body,baseRevisionId},repository,optionsWithIdentity);
    if(chosen.reused){await options.notifyWorker?.();return {status:200,body:{action:publicConversationAudioAction(action,chosen.action)}};}
    const continued=await executeConversationAudioAction(action,{...optionsWithIdentity,explicitContinue:true});
    await options.notifyWorker?.();return {status:202,body:{action:continued}};
  }
  if (match[3] === 'execute') {
    if(action.input?.type==='audio_plan'){
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['baseRevisionId','audioPlanSelection'].includes(key)))throw new HttpError(400,'invalid_audio_plan_continue','Continue requires the exact saved checkpoint and optional draft selection.');
      const observed=await observeConversationAudioAction(action,optionsWithIdentity),baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId');
      if (['pending','unconfirmed'].includes(observed.audioPlanContinuation?.status)) {
        // Observation never re-arms the same outstanding owner grant.
        return {status:202,body:{action:observed}};
      }
      if(!same(baseRevisionId,observed.keepBaseRevisionId)){
        const selected=body.audioPlanSelection,step=observed.steps.find(item=>item.id===selected?.stepId);
        const prior=records.find(item=>item.context?.audioPlanSelection?.planId===action.id&&item.context.audioPlanSelection.stepId===selected?.stepId&&same(item.context.audioPlanSelection.baseRevisionId,baseRevisionId)&&item.context.audioPlanSelection.ownerKey===String(identity?.subject));
        if(prior&&step&&same(step.actionId,selected.actionId)&&step.selectedBy==='owner_choice')return {status:200,body:{action:observed}};
        throw new HttpError(409,'audio_plan_stale','The selected checkpoint changed. Refresh before continuing.',{notAdmitted:true});
      }
      // Validate every retained artifact before selection/owner notices or any
      // durable Plan continuation authority is written.
      if(observed.continuationResultRecovery)await (await import('./audio-plan-worker.mjs')).preflightAudioPlanContinuationResultRecovery(action,observed.continuationResultRecovery,optionsWithIdentity);
      if(observed.nativeResultRecovery)await (await import('./audio-plan-worker.mjs')).preflightAudioPlanNativeResultRecovery(action,observed.nativeResultRecovery,optionsWithIdentity);
      const selection=body.audioPlanSelection;
      let permission=null;
      if(selection){
        if(typeof selection!=='object'||Array.isArray(selection)||Object.keys(selection).some(key=>!['stepId','actionId'].includes(key))||typeof selection.stepId!=='string')throw new HttpError(400,'invalid_audio_plan_selection','Select one exact saved step and child action.');
        const step=observed.steps.find(item=>item.id===selection.stepId);
        if(!step||!same(requireUuid(selection.actionId,'selection.actionId'),step.actionId)||selection.stepId!==observed.activeStepId)throw new HttpError(409,'audio_plan_selection_changed','The selected draft does not match the waiting step.');
        if(!step.accepted)permission=await (await import('./audio-plan-worker.mjs')).authorizeAudioPlanDecision(action,{baseRevisionId,stepId:selection.stepId,kind:'selection',identity},repository,optionsWithIdentity);
      }
      if(observed.canContinue!==true&&!['running','prepared'].includes(observed.status))throw new HttpError(409,'audio_plan_continue_unavailable',observed.blocker??'This exact workflow does not currently permit continuation.',{notAdmitted:true});
      const continuationTarget=(await import('./audio-plan-worker.mjs')).audioPlanContinuationTarget(observed);
      if(observed.sourceReviewPreviewRecovery?.kind==='ending_wake'){
        const continued=await executeConversationAudioAction(action,{...optionsWithIdentity,explicitContinue:true,audioPlanOutcomeEpoch:null,audioPlanContinueTarget:continuationTarget,audioPlanSelection:selection,selectionNoticeId:permission?.noticeId});
        await options.notifyWorker?.();return {status:202,body:{action:continued}};
      }
      const continuationBody={version:'audio-plan-owner-continuation-v1',actionId:action.id,ownerKeySha256:sha256Hex(identity.subject),target:continuationTarget,selection:selection??null,selectionNoticeId:permission?.noticeId??null};
      const continuation={...continuationBody,continuationSha256:conversationAudioHash(continuationBody)};
      // The owner intent is durable before scheduling. Only the worker executes
      // this grant, so another process cannot park a non-explicit pre-CAS pass.
      const resumeNotice=await repository.recordCoproducerNotice({songId,threadId:notice.threadId,content:'Continuing the exact saved sound-making Plan recovery.',context:{conversationAudio:true,requestMessageId:action.requestMessageId,conversationAudioResume:{actionId:action.id,observedStatus:observed.status},audioPlanOwnerContinuation:continuation}});
      if(!resumeNotice?.message?.id)throw new HttpError(409,'audio_plan_continue_unconfirmed','The continuation scheduling receipt is not confirmed. Refresh the same saved work before continuing.');
      const continuationObservation=audioPlanContinuationObservation({action,records:[...records,resumeNotice.message],ownerSubject:identity.subject});
      await options.notifyWorker?.();return {status:202,body:{action:publicConversationAudioAction(action,{...observed,status:'queued',stage:'continuation_queued',canContinue:false,audioPlanContinuation:continuationObservation})}};
    }

    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new HttpError(400, 'invalid_conversation_audio_request', 'Continue uses the unchanged saved audio request.');
    const observed = await observeConversationAudioAction(action, optionsWithIdentity);
    if (!observed.continuationResultRecovery && (!['outcome_unknown', 'blocked', 'failed', 'cancelled'].includes(observed.status)
        || action.input?.type === 'delegated_composition' && observed.canContinue === true
        || ['contextual_part','recorded_passage_replacement'].includes(action.input?.type) && observed.canContinue === true && (observed.sourceDurationRecovery||observed.sourceReadyRecovery||observed.transcriptionReconnect||observed.bassValidationRecovery||observed.separationRecovery)) && repository.recordCoproducerNotice) {
      await repository.recordCoproducerNotice({ songId, threadId: notice.threadId, content: 'Continuing the reconciled saved audio request.',
        context: { conversationAudio: true, requestMessageId: action.requestMessageId, conversationAudioResume: { actionId: action.id, observedStatus: observed.status } } });
    }
    const continued = await executeConversationAudioAction(action, { ...optionsWithIdentity,
      ...(['delegated_composition', 'contextual_part', 'recorded_passage_replacement', 'continuation'].includes(action.input?.type) ? { explicitContinue: true } : {}) });
    if (['contextual_part', 'recorded_passage_replacement', 'production_stages', 'delegated_composition'].includes(action.input?.type)) await options.notifyWorker?.();
    return { status: 202, body: { action: continued } };
  }
  if (match[3] === 'keep') {
    if(action.input?.type==='audio_plan'){
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['baseRevisionId','audioPlanStepId'].includes(key))||typeof body.audioPlanStepId!=='string')throw new HttpError(400,'invalid_audio_plan_keep','Keep requires the exact saved step and checkpoint.');
      const worker=await import('./audio-plan-worker.mjs');
      const keepAuthorization=await worker.authorizeAudioPlanDecision(action,{baseRevisionId:requireUuid(body.baseRevisionId,'baseRevisionId'),stepId:body.audioPlanStepId,kind:'keep',identity},repository,optionsWithIdentity);
      const saved=await worker.keepAudioPlan(action,{...optionsWithIdentity,audioPlanStepId:body.audioPlanStepId,keepAuthorization});
      return {status:200,body:{plan:saved.plan,action:publicConversationAudioAction(action,saved.action)}};
    }

    if (action.input?.type === 'delegated_composition') {
      const observed = await observeConversationAudioAction(action, optionsWithIdentity);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'baseRevisionId')
          || !same(requireUuid(body.baseRevisionId, 'baseRevisionId'), observed.keepBaseRevisionId)) {
        throw new HttpError(400, 'invalid_conversation_audio_keep', 'Keep requires the exact published editable-draft checkpoint used by this recording.');
      }
      const saved = await (await import('./delegated-composition-worker.mjs')).keepDelegatedComposition(action, optionsWithIdentity);
      return { status: 200, body: { plan: saved.plan, action: publicConversationAudioAction(action, saved.action) } };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'baseRevisionId') || !same(requireUuid(body.baseRevisionId, 'baseRevisionId'), action.baseRevisionId)) {
      throw new HttpError(400, 'invalid_conversation_audio_keep', 'Keep requires the exact saved action base revision.');
    }
    if (action.input?.type === 'production_stages') {
      const saved = await (options.productionStages ?? configuredProductionStages()).keep(songId, action.input.candidateId);
      return { status: 200, body: { plan: saved.plan, action: publicConversationAudioAction(action, await observedProductionStageState(saved.candidate, { ...defaults, ...optionsWithIdentity }, saved.plan)) } };
    }
    const observed = await observeConversationAudioAction(action, optionsWithIdentity);
    if (!observed.output || !['succeeded', 'kept'].includes(observed.status)) throw new HttpError(409, 'conversation_audio_not_saved', 'The requested recording has not finished saving. Existing music is unchanged.');
    const saved = action.input?.type === 'recorded_passage_replacement'
      ? await (options.keepContextualPassageReplacement ?? keepContextualPassageReplacement)({ action })
      : await (options.keepConversationAudioCandidate ?? keepConversationAudioCandidate)({ songId, actionId: action.id, baseRevisionId: action.baseRevisionId, action, output: observed.output });
    const kept = { ...observed, status: 'kept', keptRevisionId: saved.keptRevisionId, presentInCurrentRevision: saved.presentInCurrentRevision,
      ...(saved.clipId ? { keptClipId: saved.clipId, keptTrackId: saved.trackId } : {}) };
    if (kept.scoreRecordingReceipt) bindKeptScoreRecordingReceipt(kept, saved.plan, conversationAudioKeepIdentity({ songId, actionId: action.id, baseRevisionId: action.baseRevisionId, action, output: observed.output }));
    return { status: 200, body: { plan: saved.plan, action: kept } };
  }
  return null;
}
