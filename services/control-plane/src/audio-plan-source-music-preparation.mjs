import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import { advanceConversationSourcePreparation, expectedAttachmentDocument, readConversationSourceAttachment } from './conversation-source-preparation.mjs';
import { buildConversationSourceContext } from './conversation-source-context.mjs';
import { buildSourceTimingMap } from './source-timing-map.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const lazy = (module, name) => async (...args) => (await import(module))[name](...args);
const defaults = {
  getSongPlan: lazy('./song-plan-repository.mjs', 'getSongPlan'),
  getSongAudioRegionSource: lazy('./audio-repository.mjs', 'getSongAudioRegionSource'),
  getAudioRegion: lazy('./audio-repository.mjs', 'getAudioRegion'),
  listAudioWorkbench: lazy('./audio-repository.mjs', 'listAudioWorkbench'),
  listMusicReferences: lazy('./phase-a-repository.mjs', 'listMusicReferences'),
  replaceMusicReferenceAndRebindPlan: lazy('./phase-a-repository.mjs', 'replaceMusicReferenceAndRebindPlan'),
  advanceConversationSourcePreparation, buildSourceTimingMap
};

function explicitOwnerTempo(text) {
  const values = [];
  for (const match of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:bpm|beats\s+per\s+minute)\b/gi)) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    if (/\b(?:not|avoid|instead of|rather than)\s*$/i.test(before)) continue;
    const value = Number(match[1]);
    if (value < 30 || value > 300) fail('source_music_tempo_unsupported', 'The explicitly requested tempo is outside this current source-clock adapter’s supported range.');
    if (!values.includes(value)) values.push(value);
  }
  if (values.length > 1) fail('source_music_tempo_scope_required', 'The owner request names multiple tempos. Bind this musical passage to its actual requested tempo before source-following.');
  return values[0] ?? null;
}

function validateSource(source) {
  if (!source || typeof source !== 'object') fail('source_music_source_missing', 'The dependent part needs its actual saved musical source.');
  const result = { assetId: requireUuid(source.assetId, 'source.assetId'), sha256: source.sha256,
    regionId: source.regionId == null ? null : requireUuid(source.regionId, 'source.regionId'),
    startSample: source.startSample, endSample: source.endSample, sampleRateHz: source.sampleRateHz,
    takeId: source.takeId == null ? null : requireUuid(source.takeId, 'source.takeId') };
  if (!/^[a-f0-9]{64}$/.test(result.sha256 ?? '') || ![result.startSample, result.endSample, result.sampleRateHz].every(Number.isSafeInteger)
      || result.startSample < 0 || result.endSample <= result.startSample || result.sampleRateHz < 1 || result.sampleRateHz > 768000) fail('source_music_source_invalid', 'Musical context requires an immutable recording and exact decoded selection.');
  return result;
}

function exactSource(left, right) {
  return same(left?.assetId, right?.assetId) && left.sha256 === right.sha256
    && left.startSample === right.startSample && left.endSample === right.endSample && left.sampleRateHz === right.sampleRateHz;
}

/** One nested stage of the existing durable audio Plan. The parent owns its
 * lease, spend authorization, cancellation, provider observation cadence and
 * checkpoint adoption. This helper has no timers and never invents a UI choice.
 * Musical context and the independently selected instrument sound remain
 * separate inputs throughout the connected workflow. */
export async function prepareAudioPlanSourceMusic(input, dependencies = {}) {
  const deps = { ...defaults, ...dependencies };
  if (typeof deps.persistState !== 'function') throw new TypeError('The parent audio Plan must supply its fenced durable persistState callback.');
  const songId = requireUuid(input.songId, 'songId'), actionId = requireUuid(input.actionId, 'actionId');
  const baseRevisionId = requireUuid(input.baseRevisionId, 'baseRevisionId'), planId = requireUuid(input.planId, 'planId');
  if (typeof input.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(input.stepId)) fail('source_music_step_invalid', 'Use the exact retained parent step.');
  const authority = validateAudioPlanAuthority(input.authority);
  const requestText = typeof input.ownerRequest === 'string' ? input.ownerRequest : input.ownerRequest?.message ?? input.ownerRequest?.requestText;
  if (!same(authority.songId, songId) || !same(authority.actionId, planId) || requestText !== authority.requestText) fail('source_music_authority_changed', 'Source-following must cite the real retained parent owner request.');
  const source = validateSource(input.source);
  const renderSampleRateHz = input.renderSampleRateHz ?? 48000;
  if (![44100, 48000, 88200, 96000].includes(renderSampleRateHz)) fail('source_music_render_rate_unsupported', 'Use the Song’s supported render sample rate without changing the original source-frame coordinates.');
  const binding = { songId, actionId, baseRevisionId, planId, stepId: input.stepId, authoritySha256: authority.authoritySha256,
    source, requestedTempoBpm: input.requestedTempoBpm ?? null, renderSampleRateHz };
  const bindingSha256 = hash(binding);
  let state = input.state ? clone(input.state) : { version: 'audio-plan-source-music-v1', binding, bindingSha256,
    status: 'pending', stage: 'created', sourcePreparation: null, timingAttachment: null, sourceTiming: null, revisionTransitions: [] };
  if (state.version !== 'audio-plan-source-music-v1' || state.bindingSha256 !== bindingSha256 || hash(state.binding) !== bindingSha256) fail('source_music_preparation_changed', 'This retained musical-source stage belongs to different source, tempo, revision or owner inputs.');
  const save = async (stage, patch = {}) => {
    const next = { ...state, ...clone(patch), stage, updatedAt: new Date().toISOString() };
    await deps.persistState(next); state = next; return state;
  };
  const appendTransition = transition => {
    const transitions = [...(state.revisionTransitions ?? [])];
    if (transition && !transitions.some(item => hash(item) === hash(transition))) transitions.push(clone(transition));
    return transitions;
  };
  const block = async (code, message, extra = {}) => {
    await save('blocked', { status: 'blocked', blocker: { code, message } });
    return { status: 'blocked', state, blocker: { code, message }, revisionTransitions: clone(state.revisionTransitions), ...extra };
  };

  const readCurrent = async () => {
    const [plan, references, workbench] = await Promise.all([deps.getSongPlan(songId), deps.listMusicReferences(songId), deps.listAudioWorkbench(songId)]);
    if (!plan?.currentRevision) fail('source_music_plan_missing', 'The saved Song revision is unavailable.');
    return { plan, references, workbench };
  };
  const reconcileTiming = async () => {
    const pending = state.timingAttachment;
    if (!pending || pending.receiptSha256 !== hash(Object.fromEntries(Object.entries(pending).filter(([key]) => key !== 'receiptSha256')))) fail('source_music_timing_receipt_changed', 'The pending source-timing attachment receipt changed.');
    if (pending.map?.anchor?.renderSampleRateHz !== renderSampleRateHz) fail('source_music_render_rate_changed', 'The retained source timing belongs to a different render sample rate.');
    const { plan, references, workbench } = await readCurrent();
    const reference = references.find(ref => same(ref.provenance?.sourceTimingChoice?.choiceId, pending.choiceId));
    if (!reference) return null;
    if (reference.provenance.sourceTimingChoice.requestSha256 !== pending.requestSha256 || reference.contentHash !== hash(pending.snapshot)
        || reference.sourceTimingInterpretation?.mapSha256 !== pending.mapSha256) fail('source_music_timing_attachment_changed', 'This timing choice was attached with different retained inputs.');
    const expected = expectedAttachmentDocument(pending.beforeDocument, pending.previousReferenceId, reference.id, pending.beforeRevisionId);
    if (hash(expected) !== hash(plan.currentRevision.document)) fail('source_music_attachment_stale', 'The Song changed beyond the exact source-timing attachment; no rebase or replacement was performed.');
    assertSongRevisionPreservation(pending.beforeDocument, plan.currentRevision.document);
    const transition = { purpose: 'source_timing_attachment', beforeRevisionId: pending.beforeRevisionId, afterRevisionId: plan.currentRevision.id,
      beforeDocumentHash: hash(pending.beforeDocument), afterDocumentHash: hash(expected), source: clone(source),
      previousReferenceId: pending.previousReferenceId, referenceId: reference.id, referenceContentHash: reference.contentHash,
      onlySourceEvidenceRebound: true, recordingsChanged: false, choiceId: pending.choiceId, mapSha256: pending.mapSha256,
      authoritySha256: authority.authoritySha256, planId, stepId: input.stepId };
    const sourceTiming = { map: clone(pending.map), mapSha256: pending.mapSha256, mode: pending.mode,
      timingBasis: 'follow_source', referenceId: reference.id, contentHash: reference.contentHash };
    const audioContext = buildConversationSourceContext({ songId, document: plan.currentRevision.document, references, workbench,
      selectedContext: source.regionId ? { kind: 'audio_region', id: source.regionId } : { kind: 'audio_asset', id: source.assetId } });
    await save('ready', { status: 'ready', sourceTiming, revisionTransitions: appendTransition(transition), blocker: null });
    return { status: 'ready', state, sourceTiming, currentRevision: plan.currentRevision, reference, audioContext,
      revisionTransition: transition, revisionTransitions: clone(state.revisionTransitions) };
  };

  if (state.timingAttachment) {
    const reconciled = await reconcileTiming();
    if (reconciled) return reconciled;
    // A missing readback is not permission to regenerate source evidence. Retry
    // only the exact metadata attachment, still against its saved old revision.
    const pending = state.timingAttachment, current = await deps.getSongPlan(songId);
    if (!same(current?.currentRevision?.id, pending.beforeRevisionId) || hash(current.currentRevision.document) !== hash(pending.beforeDocument)) return block('source_music_timing_attachment_unconfirmed', 'The saved timing attachment is unconfirmed and the Song changed. Reconcile its original receipt before proceeding.');
    const saved = await deps.replaceMusicReferenceAndRebindPlan({ songId, baseRevisionId: pending.beforeRevisionId, snapshot: pending.snapshot,
      supersedesReferenceId: pending.previousReferenceId, expectedReferenceContentHash: pending.previousReferenceContentHash,
      summary: 'Bound the next part to its saved recording under the original request' });
    if (saved.stale) return block('stale_plan_revision', 'The Song changed before the retained source-timing attachment could be saved.');
    return await reconcileTiming() ?? block('source_music_timing_attachment_unconfirmed', 'The exact saved timing attachment is awaiting readback.');
  }

  let explicitTempo;
  try { explicitTempo = explicitOwnerTempo(requestText); }
  catch (error) { return block(error.code, error.message); }
  if (input.requestedTempoBpm != null && (!Number.isFinite(input.requestedTempoBpm) || input.requestedTempoBpm < 30 || input.requestedTempoBpm > 300)) return block('source_music_tempo_invalid', 'The proposed tempo is outside this source-clock adapter’s supported bounds.');
  const registered = await deps.getSongAudioRegionSource(songId, source.assetId);
  if (!registered || registered.asset.sha256 !== source.sha256 || registered.decodeSampleRateHz !== source.sampleRateHz || registered.sampleCount < source.endSample) return block('source_music_source_unavailable', 'The actual retained musical source is not registered with matching bytes and decoded bounds.');
  if (source.regionId) {
    const region = await deps.getAudioRegion(songId, source.regionId);
    if (!region || !same(region.sourceAssetId, source.assetId) || region.startSample !== source.startSample || region.endSample !== source.endSample || region.sampleRateHz !== source.sampleRateHz) return block('source_music_region_changed', 'The saved musical-source region changed before transcription.');
  } else if (source.startSample !== 0 || source.endSample !== registered.sampleCount) return block('source_music_region_required', 'Retain the selected excerpt as its exact source region before transcription; the recording will not be broadened silently.');

  let prepared;
  try {
    prepared = await deps.advanceConversationSourcePreparation({ songId, actionId, baseRevisionId, sourceAssetId: source.assetId,
      sourceRegionId: source.regionId, expectedSourceSha256: source.sha256, takeId: source.takeId, requestedRole: 'musical context for the next independently authored part',
      state: state.sourcePreparation }, { ...deps, persistState: async next => save('preparing_source', { status: 'pending', sourcePreparation: next }) });
  } catch (error) {
    // Preserve the lower layer's exact attempt/attachment state. Parent explicit
    // recovery can observe it; this helper never creates a replacement identity.
    if (error instanceof HttpError) return block(error.code, error.message);
    throw error;
  }
  if (prepared.revisionTransition) await save('source_evidence_saved', { sourcePreparation: prepared.state,
    revisionTransitions: appendTransition(prepared.revisionTransition) });
  if (prepared.revisionTransition && !same(prepared.revisionTransition.beforeRevisionId, prepared.revisionTransition.afterRevisionId)
      && !same(input.adoptedRevisionId, prepared.revisionTransition.afterRevisionId)) {
    return { status: 'pending', state, stage: 'source_evidence_saved', currentRevision: prepared.currentRevision,
      reference: prepared.reference, revisionTransition: prepared.revisionTransition, revisionTransitions: clone(state.revisionTransitions),
      parentCheckpointAdoptionRequired: true };
  }
  if (prepared.status !== 'ready') {
    if (['failed', 'cancelled', 'outcome_unknown', 'recovery_required'].includes(prepared.status)) return block(`source_music_${prepared.status}`, 'The retained source-understanding attempt is not ready. Reconcile that same attempt; no replacement inference was started.', { currentRevision: prepared.currentRevision, reference: prepared.reference });
    return { status: 'pending', state, currentRevision: prepared.currentRevision, reference: prepared.reference,
      attemptStatus: prepared.attemptStatus, revisionTransition: prepared.revisionTransition ?? null, revisionTransitions: clone(state.revisionTransitions) };
  }
  if (!exactSource(prepared.transcription?.source, source)) return block('source_music_transcription_changed', 'The retained transcription is not for this exact selected musical source.');
  if (prepared.terminalReconciliationRequired === true) return { status: 'pending', state, currentRevision: prepared.currentRevision, reference: prepared.reference, revisionTransitions: clone(state.revisionTransitions) };

  const reference = prepared.reference, revision = prepared.currentRevision;
  const notation = validateNativeYue2Abc(reference.transcription.rawAbc);
  if (notation.status !== 'validated') return block('source_music_notation_unsupported', notation.reason, { currentRevision: revision, reference });
  const requestId = requireUuid(reference.provenance?.transcriptionRequestId, 'transcriptionRequestId');
  const attempts = deps.attempts ?? createAudioTranscriptionAttempts();
  const attempt = await attempts.read({ songId, requestId, observeExecution: false });
  const clips = (revision.document.arrangement?.clips ?? []).filter(clip => same(clip.source.assetId, source.assetId)
    && clip.source.sha256 === source.sha256 && clip.source.sampleRateHz === source.sampleRateHz
    && clip.source.startSample <= source.startSample && clip.source.endSample >= source.endSample && clip.playbackRate === 1);
  if (clips.length > 1) return block('source_music_anchor_ambiguous', 'The retained recording has multiple placements. Bind this dependent passage to one actual placement before authoring its part.', { currentRevision: revision, reference });
  const targetTempoBpm = explicitTempo ?? input.requestedTempoBpm ?? notation.initialBpm;
  let mapped;
  try { mapped = deps.buildSourceTimingMap({ songId, revision, reference, attempt, clipId: clips[0]?.id ?? null,
    targetTempoBpm, sourceRelative: clips.length === 0, renderSampleRateHz }); }
  catch (error) { if (error instanceof HttpError) return block(error.code, error.message, { currentRevision: revision, reference }); throw error; }
  if (mapped.status !== 'mapped') return block('source_music_anchor_required', mapped.message ?? 'A supported source clock is unavailable for this exact passage.', { currentRevision: revision, reference });
  if (mapped.map.anchor?.renderSampleRateHz !== renderSampleRateHz) return block('source_music_render_rate_changed', 'The actual arrangement clock differs from this retained musical step’s render rate. Preserve both clocks and reconcile the Song policy before performance.', { currentRevision: revision, reference });
  const existing = reference.sourceTimingInterpretation;
  const currentView = prepared.audioContext?.references?.find(item => same(item.id, reference.id));
  if (existing && existing.map?.anchor?.renderSampleRateHz === renderSampleRateHz
      && currentView?.timingInterpretation?.active && currentView.timingInterpretation.sourceAndClockStillCurrent) {
    if (explicitTempo !== null && existing.choice.requestedTempoBpm !== explicitTempo) return block('source_music_tempo_conflict', 'The saved source timing choice conflicts with the tempo explicitly named in this owner request.', { currentRevision: revision, reference });
    const sourceTiming = { map: clone(existing.map), mapSha256: existing.mapSha256, mode: existing.choice.mode,
      timingBasis: existing.choice.timingBasis, referenceId: reference.id, contentHash: reference.contentHash };
    await save('ready', { status: 'ready', sourceTiming, blocker: null });
    return { status: 'ready', state, sourceTiming, currentRevision: revision, reference, audioContext: prepared.audioContext,
      revisionTransition: prepared.revisionTransition ?? null, revisionTransitions: clone(state.revisionTransitions) };
  }
  let mode = 'source';
  if (explicitTempo !== null) {
    const equivalent = mapped.map.alternatives.filter(item => item.tempoExactlyMatches);
    if (!equivalent.length) return block('source_music_tempo_conflict', `The retained source notation estimates ${mapped.map.notationTempoBpm} BPM, which does not match the owner’s explicit ${explicitTempo} BPM even under the supported half/double interpretations. The original recording and request remain unchanged.`, { currentRevision: revision, reference });
    mode = equivalent.find(item => item.mode === 'source')?.mode ?? equivalent[0].mode;
  }
  const choiceId = stableUuid(`audio-plan-source-timing:v1:${planId}:${input.stepId}:${actionId}:${mapped.mapSha256}`);
  const requestSha256 = hash({ bindingSha256, choiceId, mapSha256: mapped.mapSha256, mode, timingBasis: 'follow_source' });
  const snapshot = clone(reference); for (const key of ['id', 'contentHash', 'createdAt']) delete snapshot[key];
  const alternative = mapped.map.alternatives.find(item => item.mode === mode);
  snapshot.sourceTimingInterpretation = { schemaVersion: 1, map: clone(mapped.map), mapSha256: mapped.mapSha256,
    choice: { id: choiceId, mode, timingBasis: 'follow_source', requestedTempoBpm: mapped.map.requestedTempoBpm,
      selectedNominalNotationBpm: alternative.nominalNotationBpm, source: 'delegated_owner_request', selectedAt: new Date().toISOString(),
      authoritySha256: authority.authoritySha256, requestMessageId: authority.requestMessageId, planId, stepId: input.stepId },
    scope: 'timing_intent_and_evidence_only', nativeConditioningReady: alternative.nativeConditioningReady,
    sourceAudioModified: false, originalNotationModified: false, musicalTimingConfirmed: false, newPerformanceStarted: false };
  snapshot.provenance = { ...(snapshot.provenance ?? {}), sourceTimingChoice: { choiceId, requestSha256,
    previousReferenceId: reference.id, previousReferenceContentHash: reference.contentHash, mapSha256: mapped.mapSha256,
    authoritySha256: authority.authoritySha256, requestMessageId: authority.requestMessageId, planId, stepId: input.stepId,
    source: 'delegated_owner_request', explicitOwnerTempoBpm: explicitTempo, proposedTempoBpm: input.requestedTempoBpm ?? null } };
  const receipt = { beforeRevisionId: revision.id, beforeDocument: clone(revision.document), previousReferenceId: reference.id,
    previousReferenceContentHash: reference.contentHash, snapshot, choiceId, requestSha256, map: clone(mapped.map), mapSha256: mapped.mapSha256, mode };
  await save('attaching_timing', { status: 'pending', timingAttachment: { ...receipt, receiptSha256: hash(receipt) } });
  const saved = await deps.replaceMusicReferenceAndRebindPlan({ songId, baseRevisionId: revision.id, snapshot,
    supersedesReferenceId: reference.id, expectedReferenceContentHash: reference.contentHash,
    summary: 'Bound the next part to its saved recording under the original request' });
  if (saved.stale) return block('stale_plan_revision', 'The Song changed before source-following timing could attach.');
  return await reconcileTiming() ?? block('source_music_timing_attachment_unconfirmed', 'The exact source-timing receipt is retained and awaiting readback.');
}

/** Read-only proof for the parent canonical checkpoint writer. It never calls
 * inference, saves a reference, changes a timing choice, or persists local state.
 * The writer separately checks binding.authoritySha256/planId/stepId against its
 * actual current parent action before adopting this narrowly scoped transition. */
export async function readAudioPlanSourceMusicAttachment({ songId, state, purpose }, dependencies = {}) {
  const deps = { ...defaults, ...dependencies };
  songId = requireUuid(songId, 'songId');
  if (state?.version !== 'audio-plan-source-music-v1' || !same(state.binding?.songId, songId)
      || hash(state.binding) !== state.bindingSha256) fail('source_music_preparation_changed', 'The retained musical-source binding changed before checkpoint adoption.');
  const binding = state.binding;
  if (purpose === 'source_transcription_attachment') {
    const found = await readConversationSourceAttachment({ songId, actionId: binding.actionId, baseRevisionId: binding.baseRevisionId,
      sourceAssetId: binding.source.assetId, sourceRegionId: binding.source.regionId, expectedSourceSha256: binding.source.sha256,
      takeId: binding.source.takeId, state: state.sourcePreparation }, deps);
    if (!found.revisionTransition) fail('source_music_attachment_unconfirmed', 'The original transcription has no verified attachment transition.');
    return { transition: found.revisionTransition, currentRevision: found.currentRevision, reference: found.reference,
      sourcePreparation: found.state, binding: clone(binding), bindingSha256: state.bindingSha256 };
  }
  if (purpose !== 'source_timing_attachment') fail('source_music_attachment_invalid', 'Choose the exact retained source-evidence transition.');
  const pending = state.timingAttachment;
  if (!pending || pending.receiptSha256 !== hash(Object.fromEntries(Object.entries(pending).filter(([key]) => key !== 'receiptSha256')))) fail('source_music_timing_receipt_changed', 'The source-timing attachment receipt changed.');
  if (pending.map?.anchor?.renderSampleRateHz !== binding.renderSampleRateHz) fail('source_music_render_rate_changed', 'The source timing attachment changed its retained render sample rate.');
  const [plan, references] = await Promise.all([deps.getSongPlan(songId), deps.listMusicReferences(songId)]);
  const reference = references.find(ref => same(ref.provenance?.sourceTimingChoice?.choiceId, pending.choiceId));
  if (!reference || reference.provenance.sourceTimingChoice.requestSha256 !== pending.requestSha256
      || reference.contentHash !== hash(pending.snapshot) || reference.sourceTimingInterpretation?.mapSha256 !== pending.mapSha256) fail('source_music_timing_attachment_unconfirmed', 'The exact source-timing reference has no matching current readback.');
  const expected = expectedAttachmentDocument(pending.beforeDocument, pending.previousReferenceId, reference.id, pending.beforeRevisionId);
  if (!plan?.currentRevision || hash(plan.currentRevision.document) !== hash(expected)) fail('source_music_attachment_stale', 'The current Song contains changes beyond this exact timing attachment.');
  assertSongRevisionPreservation(pending.beforeDocument, plan.currentRevision.document);
  const transition = { purpose, beforeRevisionId: pending.beforeRevisionId, afterRevisionId: plan.currentRevision.id,
    beforeDocumentHash: hash(pending.beforeDocument), afterDocumentHash: hash(expected), source: clone(binding.source),
    previousReferenceId: pending.previousReferenceId, referenceId: reference.id, referenceContentHash: reference.contentHash,
    onlySourceEvidenceRebound: true, recordingsChanged: false, choiceId: pending.choiceId, mapSha256: pending.mapSha256,
    authoritySha256: binding.authoritySha256, planId: binding.planId, stepId: binding.stepId };
  // The before-write receipt plus actual reference/document readback also
  // recovers a lost acknowledgement before the ready transition was persisted.
  if (state.status === 'ready' && !state.revisionTransitions?.some(item => hash(item) === hash(transition))) fail('source_music_attachment_changed', 'The ready timing attachment differs from its retained transition.');
  return { transition, currentRevision: plan.currentRevision, reference, binding: clone(binding), bindingSha256: state.bindingSha256 };
}
