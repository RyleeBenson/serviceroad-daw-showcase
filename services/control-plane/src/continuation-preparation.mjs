import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { HttpError, stableUuid, stableJson, sha256Hex } from './domain.mjs';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { advanceConversationSourcePreparation, readConversationSourceAttachment, expectedAttachmentDocument } from './conversation-source-preparation.mjs';
import { validateContinuationRequest } from './continuation-contract.mjs';
import { resolveContinuationPlacement } from './continuation-placement.mjs';
import { resolveContinuationAdmission } from './continuation-api.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const active = new Map(), leaseMs = 120000, observationMs = 45 * 60 * 1000;
const lazy = (file, name) => async (...args) => (await import(file))[name](...args);
const defaults = {
  dispatchAudioTranscriptionRoute: lazy('./audio-transcription-api.mjs', 'dispatchAudioTranscriptionRoute'),
  getSongPlan: lazy('./song-plan-repository.mjs', 'getSongPlan'),
  readAudioPlanRevision: lazy('./plan-audio-step-publication.mjs', 'readAudioPlanRevision'),
  getAsset: lazy('./repository.mjs', 'getAsset'),
  getSongTakeAudioSource: lazy('./repository.mjs', 'getSongTakeAudioSource'),
  getSongAudioSource: lazy('./audio-repository.mjs', 'getSongAudioSource'),
  addSavedTakeAudioSource: lazy('./audio-api.mjs', 'addSavedTakeAudioSource'),
  getAudioRegion: lazy('./audio-repository.mjs', 'getAudioRegion'),
  saveAudioRegion: lazy('./audio-repository.mjs', 'saveAudioRegion'),
  listMusicReferences: lazy('./phase-a-repository.mjs', 'listMusicReferences'),
  readTranscriptionAttempt: async request => (await import('./audio-transcription-attempts.mjs')).createAudioTranscriptionAttempts().read(request),
  advanceConversationSourcePreparation, readConversationSourceAttachment, resolveContinuationAdmission,
  now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};
let configured;
const defaultStore = () => configured ??= createProductionStageStore({ production: config.production,
  rootDirectory: path.resolve(process.env.CONTROL_CONTINUATION_PREPARATION_SPOOL ?? 'work/continuation-preparation'),
  storageAccount: config.storageAccount, storageContainer: config.storageContainer,
  credential: azureCredential(), namespace: 'continuation-source-preparation' });
const binding = action => hash(action);
const conflict = message => { throw new HttpError(409, 'continuation_preparation_changed', message); };
function verify(record, action) {
  if (!record) return null;
  const state = record.value;
  if (state?.schemaVersion !== 1 || state.songId !== action.songId || state.actionId !== action.id
      || state.bindingSha256 !== binding(action) || !Number.isFinite(Date.parse(state.deadline))
      || state.preparation && state.preparationSha256 !== hash(state.preparation)
      || state.result && state.resultSha256 !== hash(state.result)
      || state.adoption && (state.adoptionSha256 !== hash(state.adoption) || state.adoption.originalBindingSha256 !== binding(action) || state.adoption.originalActionSha256 !== hash(action))) conflict('Saved continuation preparation differs from its exact admitted action.');
  return state;
}
function sourceInput(action, state) {
  return { songId: action.songId, actionId: action.id, baseRevisionId: action.baseRevisionId,
    sourceAssetId: action.input.sourceAssetId, sourceRegionId: action.input.sourceRegionId,
    takeId: action.input.takeId, contextReferenceId: action.input.contextReferenceId,
    expectedSourceSha256: action.input.expectedSourceSha256, requestedRole: 'audio-prefix continuation', state };
}
function observed(record, action, now = Date.now) {
  const state = verify(record, action);
  if (!state) return { status: 'prepared', stage: 'source_preparation', canContinue: true };
  if (state.result) return structuredClone(state.result);
  return { status: state.ownerLeaseUntil > now() ? 'running' : 'blocked',
    stage: state.preparation?.stage ?? 'source_preparation', canContinue: state.ownerLeaseUntil <= now(),
    ...(state.ownerLeaseUntil <= now() ? { blocker: 'The saved source preparation can reconnect to its original attempt. No continuation inference has started.' } : {}),
    ...(state.preparation?.attemptStatus ? { transcriptionObservation: { status: state.preparation.attemptStatus,
      preparationStage: state.preparation.stage, requestId: state.preparation.requestId,
      execution: state.preparation.execution ?? null, observationPending: state.preparation.observationPending === true } } : {}) };
}
const terminalAdmissionFailure = state => state?.result?.status === 'blocked' && state.result.stage === 'continuation_admission';
const attachmentState = prepared => ({ status: 'blocked', stage: 'source_evidence_saved', canContinue: false,
  sourceAttachmentRecovery: true, revisionTransition: prepared.revisionTransition,
  terminalReconciliationRequired: prepared.terminalReconciliationRequired === true,
  transcriptionRequestId: prepared.transcriptionRequestId ?? prepared.state?.requestId,
  preparation: structuredClone(prepared.state),
  sourceEvidence: { status: 'ready', referenceId: prepared.reference?.id ?? prepared.state?.attachedReferenceId,
    referenceContentHash: prepared.reference?.contentHash, transcriptionRequestId: prepared.transcriptionRequestId ?? prepared.state?.requestId,
    source: structuredClone(prepared.state?.source ?? null) },
  blocker: 'The source interpretation is saved. Its exact source-evidence revision must be adopted before continuation; the original recording is unchanged.' });

/** Register an already-saved selected Take without widening its protected clip
 * range. The original Asset is never copied, relabelled or overwritten. */
async function registerKeptSelection(action, deps, update) {
  const selection = action.input.keptSourceSelection;
  if (!selection) return;
  const regionId = stableUuid(`continuation-source-region:${action.id}:${hash(selection)}`);
  if (regionId !== action.input.sourceRegionId || !same(selection.assetId, action.input.sourceAssetId)
      || selection.sha256 !== action.input.expectedSourceSha256 || !same(selection.takeId, action.input.takeId)) conflict('Saved Take selection differs from its exact continuation action.');
  const current = (await deps.getSongPlan(action.songId))?.currentRevision;
  if (!same(current?.id, action.baseRevisionId) || hash(current.document) !== action.sourceDocumentSha256) conflict('The Song changed before registering its selected saved Take.');
  const clip = current.document.arrangement?.clips?.find(item => same(item.id, selection.clipId));
  if (!clip || hash(clip) !== selection.clipSha256 || !same(clip.source?.assetId, selection.assetId)
      || !same(clip.source?.takeId, selection.takeId) || clip.source.sha256 !== selection.sha256
      || ['startSample', 'endSample', 'sampleRateHz'].some(key => clip.source[key] !== selection[key])) conflict('The exact selected kept clip changed before registration.');
  const take = await deps.getSongTakeAudioSource(action.songId, selection.takeId);
  if (!take || !same(take.asset?.id, selection.assetId) || take.asset.sha256 !== selection.sha256) conflict('The original Take is not this exact same-Song recording.');
  const registration = { selection: structuredClone(selection), selectionSha256: hash(selection), regionId, stage: 'registering_source' };
  await update({ registration });
  let source = await deps.getSongAudioSource(action.songId, selection.assetId);
  if (!source) { await deps.addSavedTakeAudioSource({ songId: action.songId, takeId: selection.takeId }); source = await deps.getSongAudioSource(action.songId, selection.assetId); }
  if (!source || !same(source.asset?.id, selection.assetId) || source.asset.sha256 !== selection.sha256
      || source.decodeSampleRateHz !== selection.sampleRateHz || !Number.isSafeInteger(source.sampleCount) || source.sampleCount < selection.endSample) conflict('Saved Take registration did not retain its exact decoded source.');
  await update({ registration: { ...registration, stage: 'registering_region' } });
  let region = await deps.getAudioRegion(action.songId, regionId);
  if (!region) {
    const result = await deps.saveAudioRegion({ songId: action.songId, sourceAssetId: selection.assetId,
      startSample: selection.startSample, endSample: selection.endSample, sampleRateHz: selection.sampleRateHz,
      label: 'Continuation source selection', intent: 'inspiration', inspirationRole: 'general',
      sampleType: null, tempoBpm: null, musicalKey: null, planRevisionId: null, sectionInstanceId: null }, { createRegionId: regionId });
    if (!result || result.invalidSource || result.invalidPlan) conflict('Exact selected source region could not be registered.');
    region = await deps.getAudioRegion(action.songId, regionId);
  }
  if (!region || !same(region.id, regionId) || !same(region.sourceAssetId, selection.assetId)
      || ['startSample', 'endSample', 'sampleRateHz'].some(key => region[key] !== selection[key])) conflict('Registered source region differs from the original selected clip.');
  await update({ registration: { ...registration, stage: 'ready' } });
}

async function adoptDirectSourceAttachment(action, prepared, deps, update) {
  const verified = await deps.readConversationSourceAttachment(sourceInput(action, prepared.state), deps);
  const transition = verified.revisionTransition, beforeDocument = prepared.state?.attachment?.beforeDocument;
  if (!transition || verified.terminalReconciliationRequired || !beforeDocument
      || transition.purpose !== 'source_transcription_attachment' || transition.onlySourceEvidenceRebound !== true || transition.recordingsChanged !== false
      || !same(transition.beforeRevisionId, action.baseRevisionId) || transition.beforeDocumentHash !== action.sourceDocumentSha256
      || hash(beforeDocument) !== action.sourceDocumentSha256 || hash(transition) !== hash(prepared.revisionTransition)) conflict('The exact source-only attachment is not ready for direct continuation adoption.');
  const [before, after, currentPlan] = await Promise.all([deps.readAudioPlanRevision(action.songId, transition.beforeRevisionId),
    deps.readAudioPlanRevision(action.songId, transition.afterRevisionId), deps.getSongPlan(action.songId)]);
  const current = currentPlan?.currentRevision;
  if (!before || !after || hash(before.document) !== transition.beforeDocumentHash || hash(after.document) !== transition.afterDocumentHash
      || !same(current?.id, after.id) || hash(current.document) !== transition.afterDocumentHash
      || !same(after.id, before.id) && !same(after.parentRevisionId, before.id)) conflict('The Song changed beyond its exact source attachment.');
  const expected = expectedAttachmentDocument(beforeDocument, transition.previousReferenceId, transition.referenceId, transition.beforeRevisionId);
  if (hash(expected) !== transition.afterDocumentHash || hash(beforeDocument.arrangement ?? null) !== hash(after.document.arrangement ?? null)
      || hash(beforeDocument.audioPlan ?? null) !== hash(after.document.audioPlan ?? null)) conflict('Source adoption cannot change recordings, arrangement or musical work.');
  if (!action.source || !same(action.source.assetId, transition.source?.assetId) || action.source.sha256 !== transition.source.sha256
      || ['startSample', 'endSample', 'sampleRateHz'].some(key => action.source[key] !== transition.source[key])) conflict('Source adoption changed the admitted recording selection.');
  const placement = resolveContinuationPlacement({ songId: action.songId, revision: after, source: action.source,
    selectedClipId: action.continuationPlacement?.clipId ?? null });
  if (placement.status !== action.continuationPlacement?.status || placement.status === 'ready' && placement.timelineStartSeconds !== action.timelineStartSeconds) conflict('Source adoption changed continuation placement.');
  const adoption = { version: 'continuation-source-adoption-v1', originalBindingSha256: binding(action), originalActionSha256: hash(action),
    transition: structuredClone(transition), transitionSha256: hash(transition), originalActionId: action.id,
    sameOriginalRequest: true, recordingsChanged: false, beforeRevisionId: before.id, afterRevisionId: after.id,
    beforeDocumentSha256: hash(before.document), afterDocumentSha256: hash(after.document), placement: structuredClone(placement) };
  await update({ adoption, adoptionSha256: hash(adoption) });
  return { ...structuredClone(action), baseRevisionId: after.id, sourceDocumentSha256: hash(after.document),
    continuationPlacement: placement, continuationSourceAdoption: adoption };
}

/** Read-only observation never starts a transcription or a continuation job. */
export async function readConversationContinuationPreparation(action, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = deps.store ?? defaultStore();
  const record = await store.readVersioned(action.songId, action.id), state = verify(record, action);
  if (terminalAdmissionFailure(state)) return observed(record, action, deps.now);
  if (state?.preparation?.attachment && (action.audioPlanParentId || state.ownerLeaseUntil <= deps.now() || state.result) && !state.result?.compiledAction) {
    try {
      const prepared = await deps.readConversationSourceAttachment(sourceInput(action, state.preparation), deps);
      const result = attachmentState(prepared);
      return action.audioPlanParentId ? result : { ...result, canContinue: true };
    } catch (error) {
      if (state.result?.stage === 'source_evidence_saved') return { status: 'blocked', stage: 'source_attachment_unverified', canContinue: false,
        blocker: 'The saved source attachment no longer matches the current Song. Its original evidence remains retained.', error: { code: error.code ?? 'continuation_source_attachment_unverified' } };
    }
  }
  return observed(record, action, deps.now);
}

/** One existing conversation poll owns this preparation; the CAS record is the
 * restart authority. Source preparation keeps the original deterministic
 * transcription request and must save every stage before its external action. */
export async function startConversationContinuationPreparation(action, dependencies = {}) {
  const deps = { ...defaults, ...dependencies }, store = deps.store ?? defaultStore();
  if (action.input?.type !== 'continuation' || action.input.preparation !== true) conflict('Use the exact saved continuation preparation action.');
  const prior = await store.readVersioned(action.songId, action.id), previous = verify(prior, action);
  if (terminalAdmissionFailure(previous)) return observed(prior, action, deps.now);
  if (deps.sourceAttachmentRecoveryOnly === true && (!previous?.preparation?.attachment || action.audioPlanParentId)) conflict('Direct source attachment recovery requires its exact retained attachment.');
  if (active.has(action.id) || previous?.ownerLeaseUntil > deps.now()) return observed(prior, action, deps.now);
  if (previous?.result && !(deps.sourceAttachmentRecoveryOnly === true || previous.result.status === 'outcome_unknown' && deps.explicitContinue === true || previous.result.stage === 'source_evidence_saved' && !action.audioPlanParentId)) return readConversationContinuationPreparation(action, deps);
  if (previous && deps.now() >= Date.parse(previous.deadline) && deps.explicitContinue !== true) return observed(prior, action, deps.now);
  const ownerId = randomUUID(), startedAt = deps.now();
  let state = { ...(previous ? structuredClone(previous) : { schemaVersion: 1, songId: action.songId, actionId: action.id,
    bindingSha256: binding(action), createdAt: new Date(startedAt).toISOString(), preparation: null, preparationSha256: null }),
    ownerId, ownerLeaseUntil: startedAt + leaseMs, result: null, resultSha256: null,
    deadline: previous?.deadline ?? new Date(startedAt + observationMs).toISOString(),
    // A restart may read/recover the same original provider execution. It may
    // never infer a missing start response as permission to submit another.
    reconnectOnly: Boolean(previous?.preparation?.requestId && previous?.preparation?.referenceId) };
  if (!await store.compareAndSwap(action.songId, action.id, prior?.etag ?? null, state)) return readConversationContinuationPreparation(action, deps);
  let updates = Promise.resolve(), lost = false;
  const update = patch => {
    const nextUpdate = updates.then(async () => {
      const current = await store.readVersioned(action.songId, action.id), saved = verify(current, action);
      if (!saved || saved.ownerId !== ownerId || saved.ownerLeaseUntil <= deps.now() || saved.result || lost) conflict('Continuation preparation lost its durable owner.');
      const next = { ...saved, ...structuredClone(patch), ownerLeaseUntil: patch.result ? 0 : deps.now() + leaseMs };
      next.preparationSha256 = next.preparation ? hash(next.preparation) : null;
      next.resultSha256 = next.result ? hash(next.result) : null;
      if (!await store.compareAndSwap(action.songId, action.id, current.etag, next)) conflict('Continuation preparation checkpoint changed concurrently.');
      const readback = await store.readVersioned(action.songId, action.id);
      if (!readback || stableJson(readback.value) !== stableJson(next)) conflict('Continuation preparation checkpoint readback differs.');
      state = next;
    });
    updates = nextUpdate.catch(() => { lost = true; }); return nextUpdate;
  };
  const work = Promise.resolve().then(async () => {
    // Refreshing ownership has no provider effect and does not extend the
    // external observation deadline. Failures fence future preparation writes.
    const timer = setInterval(() => { if (!lost && !state.result) void update({}).catch(() => {}); }, 20000);
    timer.unref?.();
    let continuationAdmission = false;
    try {
      if (!state.preparation?.attachment && deps.sourceAttachmentRecoveryOnly !== true) await registerKeptSelection(action, deps, update);
      let prepared;
      do {
        if (lost) conflict('Continuation preparation lost its owner before the next source action.');
        prepared = deps.sourceAttachmentRecoveryOnly === true
          ? await deps.readConversationSourceAttachment(sourceInput(action, state.preparation), deps)
          : await deps.advanceConversationSourcePreparation({ ...sourceInput(action, state.preparation), observationOnly: state.reconnectOnly },
            { ...deps, persistState: preparation => update({ preparation }) });
        if (prepared.status === 'pending') {
          if (deps.now() > Date.parse(state.deadline)) return { status: 'outcome_unknown', stage: 'source_preparation', canContinue: true,
            blocker: 'Source observation reached its bound. The original transcription attempt remains saved and can be reconciled without repeating inference.' };
          await deps.sleep(3000);
        }
      } while (prepared.status === 'pending');
      if (prepared.status !== 'ready') return { status: ['failed', 'cancelled'].includes(prepared.status) ? prepared.status : 'outcome_unknown',
        stage: 'source_preparation', canContinue: false, blocker: prepared.failure?.message ?? 'Source transcription requires reconciliation before continuation.' };
      if (prepared.terminalReconciliationRequired === true) {
        if (action.audioPlanParentId) return attachmentState(prepared);
        // Only an authenticated retained attachment can authorize processing-only
        // recovery of its original attempt. This endpoint never starts inference.
        prepared = await deps.readConversationSourceAttachment(sourceInput(action, state.preparation), deps);
        if (prepared.terminalReconciliationRequired === true) {
          const requestId = state.preparation?.requestId, requestPath = `/v1/songs/${action.songId}/audio-transcriptions/${requestId}`;
          const before = (await deps.dispatchAudioTranscriptionRoute({ method: 'GET', pathname: requestPath })).body?.attempt;
          const identity = before?.identity, source = state.preparation.source;
          if (!identity || !same(identity.requestId, requestId) || !same(identity.songId, action.songId)
              || !same(identity.baseRevisionId, action.baseRevisionId) || !same(identity.refId, state.preparation.referenceId)
              || identity.referenceSha256 !== state.preparation.referenceContentHash || identity.sourceSha256 !== source.sha256
              || ['startSample', 'endSample', 'sampleRateHz'].some(key => identity.selection?.[key] !== source[key])
              || identity.options?.transport !== 'azure-containerapps-job-blob-v1') conflict('Retained terminal recovery does not match the exact original transcription.');
          await update({ terminalRecovery: { requestId, identitySha256: hash(identity), stage: 'reconciling_existing_terminal' } });
          const recovered = (await deps.dispatchAudioTranscriptionRoute({ method: 'POST', pathname: `${requestPath}/recover`, body: {} })).body?.attempt;
          if (!recovered?.identity || hash(recovered.identity) !== hash(identity)) conflict('Terminal recovery changed the original transcription identity.');
          prepared = await deps.readConversationSourceAttachment(sourceInput(action, state.preparation), deps);
          if (prepared.terminalReconciliationRequired === true) return { ...attachmentState(prepared), canContinue: true };
          await update({ terminalRecovery: { requestId, identitySha256: hash(identity), stage: 'terminal_reconciled' } });
        }
      }
      const revision = prepared.currentRevision;
      let effectiveAction = action;
      if (!same(revision?.id, action.baseRevisionId) || hash(revision.document) !== action.sourceDocumentSha256) {
        if (!prepared.revisionTransition) conflict('The Song changed independently of this source preparation.');
        if (action.audioPlanParentId) return attachmentState(prepared);
        effectiveAction = await adoptDirectSourceAttachment(action, prepared, deps, update);
      }
      // After exact source preparation/adoption, a known request rejection is
      // a terminal admission finding, not an unfinished attachment to retry.
      continuationAdmission = true;
      const source = prepared.state.source, reference = prepared.reference;
      const raw = action.input.raw ?? {}, durationSeconds = raw.durationSeconds ?? 30;
      if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new HttpError(400, 'invalid_continuation_duration', 'Continuation duration means positive new extension seconds.');
      const request = validateContinuationRequest({ mode: 'continue_recording', sourceAssetId: source.assetId, sourceSha256: source.sha256,
        sourceRegion: { startSample: source.startSample, endSample: source.endSample, sampleRateHz: source.sampleRateHz },
        sourceTakeId: action.input.takeId ?? source.takeId ?? null, transcriptionReferenceId: reference.id,
        transcriptionContentHash: reference.contentHash, transcriptionRequestId: reference.provenance?.transcriptionRequestId,
        style: raw.style, lyrics: raw.lyrics ?? '[instrumental]', seed: raw.seed,
        conditioning: raw.conditioning ?? { mode: 'abc_prefix' }, extension: raw.extension ?? { durationSeconds }, generation: raw.generation ?? {} });
      // Read/recompile retained provider/source evidence before publishing a
      // callable action. Actual admission repeats these authoritative checks.
      const admission = await deps.resolveContinuationAdmission(action.songId, request, deps);
      const compiledAction = structuredClone(effectiveAction);
      compiledAction.input = { ...compiledAction.input, preparation: false, body: request,
        sourceEvidence: { referenceId: reference.id, referenceContentHash: reference.contentHash,
          transcriptionRequestId: request.transcriptionRequestId, conditioningSha256: hash(admission.conditioning) },
        idempotencyKey: action.input.idempotencyKey ?? action.idempotencyKey ?? `conversation-continuation:${action.id}` };
      delete compiledAction.contentSha256; compiledAction.contentSha256 = hash(compiledAction);
      return { status: 'prepared', stage: 'continuation_ready', canContinue: true, compiledAction,
        sourceEvidence: { status: 'ready', source: admission.source, ...compiledAction.input.sourceEvidence } };
    } catch (error) {
      return { status: error instanceof HttpError && error.status < 500 ? 'blocked' : 'outcome_unknown', stage: continuationAdmission ? 'continuation_admission' : 'source_preparation', canContinue: false,
        blocker: String(error.message).slice(0, 1000), error: { code: error.code ?? 'continuation_preparation_interrupted' }, continuationDispatched: false };
    } finally { clearInterval(timer); }
  }).then(result => update({ result, completedAt: new Date(deps.now()).toISOString(), ownerLeaseUntil: 0 }))
    .finally(() => { if (active.get(action.id) === work) active.delete(action.id); });
  active.set(action.id, work);
  work.catch(() => process.stderr.write('continuation_preparation_retention_unconfirmed=1\n'));
  return observed({ value: state }, action, deps.now);
}
