import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { renderedSeconds, midiAdd, midiSub, midiRational, midiBeatNumber } from './composition-timing.mjs';
import { validateSourceReviewPreviewAuthority } from './source-review-authority.mjs';
import { validateAudioPlanOutput } from './plan-audio-steps.mjs';
import { PITCHED_SOURCE_SELECTION_VERSION, PITCHED_SOURCE_GATE_POLICY, validateSourceSampleSelection } from './source-sample-profile.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const invalid = message => { throw new HttpError(400, 'invalid_plan_audio', message); };
const boundedId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid('Plan audio metadata has unsupported fields.');
}

/** Timing intent uses the same rational clock as score/export. It is not a
 * promise that a generated recording follows these notes or has this length. */
export function bindPlanAuditionScope(document, occurrenceId) {
  if (occurrenceId == null) return null;
  if (!boundedId(occurrenceId)) invalid('Choose a saved Plan occurrence.');
  const plan = document.musicalPlan;
  const occurrence = plan?.occurrences.find(item => item.id === occurrenceId);
  if (!occurrence) throw new HttpError(409, 'plan_audition_scope_changed', 'The selected section is no longer in this saved Plan. Select a current section before making an audition.');
  const score = document.composition?.schemaVersion === 3 ? document.composition : null;
  const scoreOccurrence = score?.occurrences.find(item => item.id === occurrenceId);
  const clock = scoreOccurrence && stableJson(scoreOccurrence.startBeat) === stableJson(occurrence.startBeat)
    && stableJson(scoreOccurrence.durationBeats) === stableJson(occurrence.durationBeats) ? score : plan;
  const end = midiAdd(midiRational(occurrence.startBeat), midiRational(occurrence.durationBeats));
  // renderedSeconds returns an exact rational, not a JavaScript number. Keep
  // the clock arithmetic exact, then convert once at this playback/API edge.
  const startTime = midiRational(renderedSeconds(clock, occurrence.startBeat));
  const endTime = midiRational(renderedSeconds(clock, end));
  const startSeconds = midiBeatNumber(startTime), durationSeconds = midiBeatNumber(midiSub(endTime, startTime));
  if (!Number.isFinite(startSeconds) || startSeconds < 0 || !Number.isFinite(durationSeconds) || durationSeconds <= 0) invalid('The selected section needs finite positive playback timing.');
  const scope = { occurrence, parts: plan.parts.filter(part => occurrence.requiredPartIds.includes(part.id)),
    tempoMap: clock.tempoMap, meterMap: clock.meterMap, grooveMap: clock.grooveMap ?? [],
    lyrics: (plan.lyrics ?? []).filter(item => item.placements?.some(placement => placement.occurrenceId === occurrenceId)).map(item => ({ ...item, placements: item.placements.filter(placement => placement.occurrenceId === occurrenceId) })),
    referenceUses: (plan.referenceUses ?? []).filter(item => item.placements?.some(placement => placement.occurrenceId === occurrenceId)),
    protectedMaterial: plan.protectedMaterial ?? [],
    scoreOccurrence: scoreOccurrence ?? null, events: score?.events.filter(event => event.occurrenceId === occurrenceId) ?? [],
    ...((document.compositionDraftMaterial?.entries ?? []).some(entry => entry.units?.some(unit => unit.occurrenceId === occurrenceId)) ? {
      partialMaterial: document.compositionDraftMaterial.entries.filter(entry => entry.units?.some(unit => unit.occurrenceId === occurrenceId))
        .map(entry => ({ id: entry.id, materialSha256: entry.materialSha256, scopeProofSha256: entry.scopeProof?.sha256 ?? null }))
    } : {}) };
  return { kind: 'musical_occurrence', occurrenceId, name: occurrence.name,
    startBeat: structuredClone(occurrence.startBeat), durationBeats: structuredClone(occurrence.durationBeats),
    startSeconds, durationSeconds, scopeSha256: hash(scope) };
}

export function planAuditionLyrics(document, occurrenceId) {
  if (!occurrenceId) return null;
  const spans = (document.musicalPlan?.lyrics ?? []).flatMap(lyric => (lyric.placements ?? [])
    .filter(placement => placement.occurrenceId === occurrenceId)
    .map(placement => ({referenceId:lyric.referenceId,sha256:lyric.sha256,startBeat:placement.startBeat,textStart:placement.textStart,textEnd:placement.textEnd,
      text:lyric.text.slice(placement.textStart,placement.textEnd)})))
    .sort((a,b) => a.startBeat.n/a.startBeat.d - b.startBeat.n/b.startBeat.d);
  if (!spans.length) return null;
  // Exact repeated placements remain repeated; simultaneous doubles of the same
  // words do not invent an extra lyric repeat for a single generated recording.
  const unique = spans.filter((span,index) => spans.findIndex(other => other.referenceId===span.referenceId && other.textStart===span.textStart
    && other.textEnd===span.textEnd && stableJson(other.startBeat)===stableJson(span.startBeat))===index);
  return {text:unique.map(span=>span.text).join('\n'),spans:unique.map(({text,...span})=>span),joinPolicy:'exact_saved_spans_separated_by_newline'};
}

/** Immutable musical/source lineage survives replacement of the active audio
 * Plan. A realized recording is a separate one-time attachment, never Keep. */
export function validatePlanAudioMaterialBinding(value) {
  object(value, ['version', 'id', 'requestMessageId', 'material', 'performance', 'sourceProfile', 'sourceProfileAssetSha256', 'bindingSha256', 'output', 'placement', 'reviewPreview', 'reviewSelection', 'reviewSourceGrant']);
  if (value.version !== 'audio-plan-part-material-binding-v1') invalid('Unknown musical material binding.');
  requireUuid(value.id, 'material binding id'); requireUuid(value.requestMessageId, 'material requestMessageId');
  const material = value.material;
  object(material, ['version', 'planId', 'stepId', 'sourceRevisionId', 'sourceDocumentSha256', 'materialSha256', 'compositionSha256',
    'partialMaterialId', 'occurrenceIds', 'partIds', 'authoredPartIds', 'materialMode', 'soundBounds', 'eventScopeSha256', 'clockSha256', 'contextSha256', 'sourceBindings', 'sourceTiming',
    'performerConstraintsSha256', 'authoringReceipts', 'existingRecordingsUnchanged', 'soundSourceIsMusicalContext', 'realizationRequired', 'artistAccepted', 'bindingSha256']);
  if (material.version !== 'audio-plan-musical-material-v1' || !boundedId(material.stepId)) invalid('Retain the exact musical Plan step.');
  for (const key of ['planId', 'sourceRevisionId']) requireUuid(material[key], `material.${key}`);
  if (material.partialMaterialId !== null) requireUuid(material.partialMaterialId, 'material.partialMaterialId');
  for (const key of ['sourceDocumentSha256', 'materialSha256', 'eventScopeSha256', 'clockSha256', 'contextSha256', 'performerConstraintsSha256', 'bindingSha256']) {
    if (!digest(material[key])) invalid('Musical lineage needs exact content hashes.');
  }
  if (material.compositionSha256 !== null && !digest(material.compositionSha256)) invalid('The complete composition hash is invalid.');
  for (const key of ['occurrenceIds', 'partIds']) if (!Array.isArray(material[key]) || material[key].length !== 1 || !boundedId(material[key][0])) invalid('This musical step has one exact passage and independent part.');
  if (!Array.isArray(material.sourceBindings) || material.sourceBindings.length > 16 || !Array.isArray(material.authoringReceipts)
    || material.authoringReceipts.length > 16
    || !['authored_part', 'retained_written_part'].includes(material.materialMode)
    || (material.materialMode === 'authored_part' ? !material.authoringReceipts.length : material.authoringReceipts.length !== 0)
    || !Array.isArray(material.authoredPartIds) || material.authoredPartIds.length > 64
    || material.authoredPartIds.some(id => !boundedId(id)) || new Set(material.authoredPartIds).size !== material.authoredPartIds.length
    || (material.materialMode === 'retained_written_part' && material.authoredPartIds.length !== 0) || material.existingRecordingsUnchanged !== true
    || material.soundSourceIsMusicalContext !== false || material.realizationRequired !== true || material.artistAccepted !== false) invalid('Material lineage cannot manufacture sound, source context or artist acceptance.');
  const { bindingSha256: materialHash, ...materialBody } = material;
  if (hash(materialBody) !== materialHash) invalid('The authored material relationship changed.');
  if (material.soundBounds?.kind === 'review_only_sound_bounds_unadmitted') {
    const bounds = material.soundBounds;
    object(bounds, ['kind', 'eventScopeSha256', 'performerConstraintsSha256', 'sourceTimingSha256', 'renderSampleRateHz', 'rejection', 'acousticAlignmentVerified']);
    object(bounds.rejection, ['code', 'message']);
    const selectedTail = value.reviewSourceGrant !== undefined && bounds.rejection?.code === 'audio_plan_musical_sound_tail';
    if ((!value.reviewPreview && !selectedTail) || value.reviewSourceGrant !== undefined && !selectedTail
      || bounds.eventScopeSha256 !== material.eventScopeSha256
      || bounds.performerConstraintsSha256 !== material.performerConstraintsSha256
      || bounds.sourceTimingSha256 !== hash(material.sourceTiming)
      || bounds.renderSampleRateHz !== value.performance?.sampleRateHz
      || ![44100, 48000, 88200, 96000].includes(bounds.renderSampleRateHz)
      || bounds.acousticAlignmentVerified !== false
      || !['source_sample_gate_inaudible', 'audio_plan_musical_sound_duration', 'audio_plan_musical_sound_tail', 'audio_plan_musical_sound_range'].includes(bounds.rejection.code)
      || typeof bounds.rejection.message !== 'string' || !bounds.rejection.message.trim() || bounds.rejection.message.length > 2048
      || /[\u0000-\u001f\u007f]/.test(bounds.rejection.message))
      invalid('Only an explicitly authorized preview, or a selected source with an authorized release tail, may retain these exact written notes pending performer admission.');
    // This receipt saves writing, not audio admission. The renderer must admit
    // every retained event against each new profile before enqueueing it. An
    // adopted binding preserves this original receipt alongside its actual
    // completed performance, never rewriting a failed bound into a success.
  }
  if(material.soundBounds?.kind==='source_prepared_body_gate_unadmitted_v1'){
    const bounds=material.soundBounds,preparation=value.sourceProfile?.constraints?.renderPreparation;
    object(bounds,['kind','preparationSha256','eventScopeSha256','performerConstraintsSha256','sourceTimingSha256','renderSampleRateHz','rejection','acousticAlignmentVerified']);object(bounds.rejection,['code','message']);
    const {preparationSha256,...preparationBody}=preparation??{};
    if(!digest(bounds.preparationSha256)||!value.reviewPreview?.originBindingId&&(!preparation||preparation.version!=='source-render-preparation-v1'||preparationSha256!==hash(preparationBody)||bounds.preparationSha256!==preparationSha256)
      ||bounds.eventScopeSha256!==material.eventScopeSha256||bounds.performerConstraintsSha256!==material.performerConstraintsSha256
      ||bounds.sourceTimingSha256!==hash(material.sourceTiming)||bounds.renderSampleRateHz!==value.performance?.sampleRateHz
      ||bounds.acousticAlignmentVerified!==false||bounds.rejection.code!=='source_sample_gate_inaudible'
      ||typeof bounds.rejection.message!=='string'||!bounds.rejection.message.trim()||bounds.rejection.message.length>2048||/[\u0000-\u001f\u007f]/.test(bounds.rejection.message))
      invalid('A blocked prepared-source receipt must retain its exact writing and measured body-gate evidence.');
  }
  const performance = value.performance;
  object(performance, ['sampleRateHz', 'binding']);
  if (![44100, 48000, 88200, 96000].includes(performance.sampleRateHz)) invalid('The source performer needs a supported sample rate.');
  const assignment = performance.binding;
  object(assignment, ['partId', 'profileId', 'profileSha256', 'sampleManifestSha256', 'engineId', 'engineVersion', 'parameters']);
  if (assignment.partId !== material.partIds[0] || !boundedId(assignment.profileId) || !assignment.profileId.startsWith('source.sample.')
    || !boundedId(assignment.engineId) || !boundedId(assignment.engineVersion) || !digest(assignment.profileSha256)
    || !digest(assignment.sampleManifestSha256) || stableJson(assignment.parameters) !== '{}') invalid('Pin this part to its exact source-owned instrument.');
  const sourceProfile = value.sourceProfile;
  object(sourceProfile, ['version', 'songId', 'profileId', 'definitionSha256', 'ownerKeySha256', 'source', 'sample',
    'sourceProfileAssetId', 'sourceProfileReceiptSha256', 'analysisAsset', 'constraints', 'runtimeQualificationSha256',
    'qualificationAssetId', 'resourceLimits', 'renderSampleRateHz', 'sampleRatePolicy', 'review']);
  requireUuid(sourceProfile.songId, 'sourceProfile.songId');
  requireUuid(assignment.profileId.slice('source.sample.'.length), 'sourceProfile.assetId');
  requireUuid(sourceProfile.sourceProfileAssetId, 'sourceProfile.sourceProfileAssetId');
  requireUuid(sourceProfile.qualificationAssetId, 'sourceProfile.qualificationAssetId');
  if (sourceProfile.version !== 'source-sample-performance-binding-v1' || sourceProfile.profileId !== assignment.profileId
    || !digest(sourceProfile.definitionSha256) || !digest(sourceProfile.ownerKeySha256) || !digest(sourceProfile.runtimeQualificationSha256)
    || !digest(value.sourceProfileAssetSha256) || !value.reviewPreview?.originBindingId && hash(sourceProfile.constraints) !== material.performerConstraintsSha256
    || !same(sourceProfile.sourceProfileAssetId, assignment.profileId.slice('source.sample.'.length))
    || sourceProfile.sourceProfileReceiptSha256 !== value.sourceProfileAssetSha256
    || sourceProfile.renderSampleRateHz !== performance.sampleRateHz || sourceProfile.sampleRatePolicy !== 'sfizz_native_sample_rate_conversion_v1'
    || stableJson(sourceProfile.resourceLimits) !== stableJson({ memoryBytes: 536870912, cpuSeconds: 120, maxOutputSeconds: 300, maxIsolatedLanes: 2 })
    || !Number.isSafeInteger(sourceProfile.sample?.sampleRateHz) || sourceProfile.sample.sampleRateHz < 8000 || sourceProfile.sample.sampleRateHz > 192000
    || !Number.isSafeInteger(sourceProfile.sample?.sampleCount) || sourceProfile.sample.sampleCount <= 0) invalid('The selected sound or measured performer identity changed.');
  for (const identity of [sourceProfile.source, { ...sourceProfile.sample, assetId: sourceProfile.sample?.id }, { ...sourceProfile.analysisAsset, assetId: sourceProfile.analysisAsset?.id }]) {
    requireUuid(identity?.assetId, 'sourceProfile dependency');
    if (!digest(identity.sha256)) invalid('Source instrument dependencies need immutable asset hashes.');
  }
  if (sourceProfile.sample.selection !== undefined) {
    const selection = validateSourceSampleSelection(sourceProfile.sample.selection, sourceProfile.source);
    // Versioned gated sources retain captured PCM, not a claim that an active
    // recording ended naturally. Legacy quiet-bounded bindings stay unchanged.
    if (selection.algorithmVersion === PITCHED_SOURCE_SELECTION_VERSION) {
      const c = sourceProfile.constraints, sample = sourceProfile.sample;
      if (c?.kind !== 'pitched' || c.gateDurationPolicy !== PITCHED_SOURCE_GATE_POLICY
        || c.releaseGuardFrames !== 1 || c.releaseSeconds !== 0.005 || c.noLoop !== true
        || c.naturalEndingVerified !== false || c.naturalTailFrames !== null
        || c.isolationVerified !== false || c.acousticAttackAlignmentVerified !== false || c.musicalAcceptance !== 'unreviewed' || c.multisample !== false
        || c.sampleRateHz !== sample.sampleRateHz || c.usableFrames !== sample.sampleCount
        || !Number.isSafeInteger(c.attackOffsetFrames) || c.attackOffsetFrames < 0 || c.attackOffsetFrames >= sample.sampleCount
        || c.capturedTailFrames !== sample.sampleCount - c.attackOffsetFrames
        || !Number.isSafeInteger(c.lastActiveFrame) || c.lastActiveFrame <= c.attackOffsetFrames || c.lastActiveFrame > sample.sampleCount)
        invalid('The gated source must retain its captured frames and bounded note-release policy without claiming a natural ending.');
    }
  }
  if (value.reviewPreview !== undefined) {
    object(value.reviewPreview, ['authority', 'originBindingId']);
    const authority = validateSourceReviewPreviewAuthority(value.reviewPreview.authority);
    if (!same(authority.actionId, material.planId) || authority.stepId !== material.stepId
      || authority.sourceSha256 !== hash(sourceProfile.source) || authority.ownerKeySha256 !== sourceProfile.ownerKeySha256)
      invalid('A review binding must retain its exact preview source and parent step.');
    if (value.reviewPreview.originBindingId !== null) requireUuid(value.reviewPreview.originBindingId, 'review origin binding');
    if (sourceProfile.review === undefined) invalid('A provisional binding needs its actual source review receipt.');
    {
      object(sourceProfile.review, ['state', 'authority', 'rootHypothesis', 'analysisAsset']);
      if (sourceProfile.review.state !== 'review_required' || hash(sourceProfile.review.authority) !== hash(authority)
        || hash(sourceProfile.review.analysisAsset) !== hash(sourceProfile.analysisAsset)
        || (sourceProfile.constraints.kind === 'one_shot' ? sourceProfile.review.rootHypothesis !== null
          : sourceProfile.review.rootHypothesis?.confirmed !== false)) invalid('The review profile must retain its actual measured evidence without inventing a pitch root.');
    }
    if (value.reviewPreview.originBindingId !== null && value.reviewSelection === undefined)
      invalid('An alternative binding requires the exact explicit choice of its retained preview.');
  } else if (value.reviewSourceGrant !== undefined) {
    const grant = value.reviewSourceGrant;
    object(grant, ['bindingId', 'selectionSha256', 'source', 'previewAuthoritySha256', 'profileId', 'definitionSha256', 'scopeStepIds', 'originStepId']);
    requireUuid(grant.bindingId, 'reviewSourceGrant.bindingId');
    if (!digest(grant.selectionSha256) || !digest(grant.previewAuthoritySha256) || !digest(grant.definitionSha256)
      || grant.profileId !== assignment.profileId || grant.definitionSha256 !== sourceProfile.definitionSha256
      || hash(grant.source) !== hash(sourceProfile.source) || !Array.isArray(grant.scopeStepIds)
      || !grant.scopeStepIds.includes(material.stepId) || !grant.scopeStepIds.includes(grant.originStepId)
      || grant.previewAuthoritySha256 !== sourceProfile.review?.authority?.authoritySha256
      || sourceProfile.review?.state !== 'review_required') invalid('The dependent part must retain its exact selected review grant.');
  } else if (sourceProfile.review !== undefined || value.reviewSelection !== undefined) invalid('Review-only sound requires its bounded preview authority.');
  if (value.reviewPreview !== undefined && value.reviewSourceGrant !== undefined) invalid('A review binding cannot combine independent preview and downstream grants.');
  if (value.reviewSelection !== undefined && value.reviewPreview === undefined) invalid('An explicit preview choice needs its exact preview authority.');
  if (value.reviewSelection !== undefined) {
    const selected = value.reviewSelection;
    object(selected, ['previewId', 'previewAuthoritySha256', 'selectionSha256', 'scopeStepIds', 'sourceAssetId', 'sourceSha256']);
    for (const key of ['previewId', 'sourceAssetId']) requireUuid(selected[key], `reviewSelection.${key}`);
    for (const key of ['previewAuthoritySha256', 'selectionSha256', 'sourceSha256']) if (!digest(selected[key])) invalid('The selected review receipt changed.');
    if (!same(selected.previewId, value.reviewPreview.authority.previewId)
      || selected.previewAuthoritySha256 !== value.reviewPreview.authority.authoritySha256
      || !same(selected.sourceAssetId, sourceProfile.source.assetId) || selected.sourceSha256 !== sourceProfile.source.sha256
      || !Array.isArray(selected.scopeStepIds) || !selected.scopeStepIds.length || selected.scopeStepIds.length > 32
      || selected.scopeStepIds.some(id => !boundedId(id)) || !selected.scopeStepIds.includes(material.stepId)
      || new Set(selected.scopeStepIds).size !== selected.scopeStepIds.length || value.output === null)
      invalid('The selected sound must identify this exact saved preview and explicit dependent scope.');
  }
  const { bindingSha256, output, placement, ...body } = value;
  if (!digest(bindingSha256) || hash(body) !== bindingSha256) invalid('The saved part, source and performer relationship changed.');
  if (output !== null) {
    validateAudioPlanOutput(output);
    const proof = output.performance;
    if (output.sourceKind !== 'performed_audio' || output.sampleRateHz !== performance.sampleRateHz || !proof || proof.partId !== assignment.partId
      || output.performanceScope?.partId !== assignment.partId || output.performanceScope?.occurrenceId !== material.occurrenceIds[0]
      || output.performanceScope?.sampleRateHz !== performance.sampleRateHz
      || proof.compositionSha256 !== material.compositionSha256 || proof.profileId !== assignment.profileId
      || proof.profileSha256 !== assignment.profileSha256 || proof.sampleManifestSha256 !== assignment.sampleManifestSha256
      || output.audioExtent !== undefined && output.audioExtent.definitionSha256 !== sourceProfile.definitionSha256) invalid('The recording must realize this exact saved part and source instrument.');
  }
  if (placement !== undefined) {
    object(placement, ['version', 'clipId', 'trackId', 'performanceId', 'sourceRevisionId', 'sourceDocumentSha256', 'occurrenceId', 'partId',
      'startFrame', 'endFrame', 'scoreEndFrame', 'audioExtentSha256', 'sampleRateHz', 'commandsSha256', 'scopeEventsSha256', 'originalRecordingsUnchanged', 'musicalTimingVerified', 'acousticAttackAlignmentVerified', 'placementSha256']);
    for (const field of ['clipId', 'trackId', 'performanceId', 'sourceRevisionId']) requireUuid(placement[field], `placement.${field}`);
    const { placementSha256, ...placementBody } = placement;
    if (placement.version !== 'audio-plan-part-placement-v1' || hash(placementBody) !== placementSha256
      || !digest(placement.sourceDocumentSha256) || !digest(placement.commandsSha256) || !digest(placement.scopeEventsSha256)
      || !output || !same(placement.performanceId, output.performance.id) || placement.commandsSha256 !== output.performance.commandsSha256
      || placement.partId !== assignment.partId || placement.occurrenceId !== material.occurrenceIds[0]
      || !Number.isSafeInteger(placement.startFrame) || !Number.isSafeInteger(placement.endFrame) || placement.startFrame < 0
      || placement.endFrame <= placement.startFrame || placement.endFrame > output.decodedSampleCount
      || placement.startFrame !== output.performanceScope.startFrame
      || placement.endFrame !== (output.audioExtent?.outputEndFrame ?? output.performanceScope.endFrame)
      || (output.audioExtent ? placement.scoreEndFrame !== output.performanceScope.endFrame
        || placement.audioExtentSha256 !== output.audioExtent.extentSha256
        : placement.scoreEndFrame !== undefined || placement.audioExtentSha256 !== undefined)
      || placement.sampleRateHz !== output.sampleRateHz || placement.originalRecordingsUnchanged !== true
      || placement.musicalTimingVerified !== false || placement.acousticAttackAlignmentVerified !== false) invalid('The recording placement must retain its exact authored passage and truthful timing claims.');
  }
  if (Buffer.byteLength(stableJson(value), 'utf8') > 1024 * 1024) invalid('Musical lineage exceeds its saved bound.');
  return structuredClone(value);
}

export function validatePlanAudioState(value) {
  object(value, ['schemaVersion', 'bindings', 'checkpoint', 'materialBindings']);
  if (![1, 2].includes(value.schemaVersion) || !Array.isArray(value.bindings) || value.bindings.length > 4096) invalid('Plan audio metadata requires a bounded binding list.');
  if (value.schemaVersion === 1 && value.materialBindings !== undefined
    || value.schemaVersion === 2 && (!Array.isArray(value.materialBindings) || value.materialBindings.length > 4096)) invalid('Use the versioned musical lineage list.');
  const materialIds = new Set();
  for (const binding of value.materialBindings ?? []) {
    validatePlanAudioMaterialBinding(binding);
    if (materialIds.has(binding.id.toLowerCase())) invalid('Each musical material binding has one immutable identity.');
    materialIds.add(binding.id.toLowerCase());
    if (binding.reviewSourceGrant) {
      const grant = binding.reviewSourceGrant, selected = value.materialBindings.find(item => same(item.id, grant.bindingId));
      if (!selected?.reviewSelection || selected.reviewSelection.selectionSha256 !== grant.selectionSha256
        || selected.reviewSelection.previewAuthoritySha256 !== grant.previewAuthoritySha256
        || hash(selected.reviewSelection.scopeStepIds) !== hash(grant.scopeStepIds)
        || hash(selected.sourceProfile) !== hash(binding.sourceProfile)
        || selected.material.stepId !== grant.originStepId || !same(selected.material.planId, binding.material.planId))
        invalid('A dependent part must retain its actual selected same-Plan source review.');
      if (binding.material.soundBounds?.kind === 'review_only_sound_bounds_unadmitted'
        && (binding.material.soundBounds.rejection.code !== 'audio_plan_musical_sound_tail'
          || selected.output?.audioExtent?.endingPolicy !== 'preserve_source_release_v1'))
        invalid('A dependent tail deferral requires its exact selected source’s preserved-release recording.');
    }
    if (binding.reviewPreview?.originBindingId) {
      const origin = value.materialBindings.find(item => same(item.id, binding.reviewPreview.originBindingId));
      const ordinaryBlockedOrigin=origin&&!origin.reviewPreview&&!origin.reviewSourceGrant&&origin.material.soundBounds?.kind==='source_prepared_body_gate_unadmitted_v1'&&origin.material.soundBounds.rejection?.code==='source_sample_gate_inaudible';
      if (!origin || !ordinaryBlockedOrigin&&origin.reviewPreview?.originBindingId !== null || origin.reviewSelection !== undefined
        || hash(origin.material) !== hash(binding.material)) invalid('A selected review must preserve the exact original musical material lineage.');
    }
  }
  const ids = new Set();
  for (const item of value.bindings) {
    object(item, ['actionId', 'occurrenceId', 'scopeSha256', 'clipId', 'assetId', 'sha256', 'createdFromRevisionId']);
    for (const field of ['actionId', 'clipId', 'assetId', 'createdFromRevisionId']) requireUuid(item[field], `planAudio.${field}`);
    if (!boundedId(item.occurrenceId) || !digest(item.scopeSha256) || !digest(item.sha256) || ids.has(item.actionId.toLowerCase())) invalid('Each Plan audio binding needs a unique action and exact section/source evidence.');
    ids.add(item.actionId.toLowerCase());
  }
  if (value.checkpoint != null) {
    const item = value.checkpoint;
    object(item, ['id', 'sourceRevisionId', 'arrangementSha256', 'planSha256', 'savedAt', 'unrecordedOccurrenceIds', 'openChoiceCount', 'clipCount']);
    requireUuid(item.id, 'planAudio.checkpoint.id'); requireUuid(item.sourceRevisionId, 'planAudio.checkpoint.sourceRevisionId');
    if (!digest(item.arrangementSha256) || !digest(item.planSha256) || typeof item.savedAt !== 'string' || !Number.isFinite(Date.parse(item.savedAt))
      || !Array.isArray(item.unrecordedOccurrenceIds) || item.unrecordedOccurrenceIds.length > 512 || item.unrecordedOccurrenceIds.some(id => !boundedId(id))
      || !Number.isSafeInteger(item.openChoiceCount) || item.openChoiceCount < 0 || !Number.isSafeInteger(item.clipCount) || item.clipCount < 1) invalid('The saved arrangement checkpoint is incomplete.');
  }
  return structuredClone(value);
}

export function linkKeptPlanAudition(document, action, clip) {
  if (!action.planScope) return;
  const scope = bindPlanAuditionScope(document, action.planScope.occurrenceId);
  if (scope.scopeSha256 !== action.planScope.scopeSha256) throw new HttpError(409, 'plan_audition_scope_changed', 'The section changed after this audition. Its recording is saved, but cannot silently replace the new section.');
  document.planAudio ??= { schemaVersion: 1, bindings: [], checkpoint: null };
  document.planAudio.bindings.push({ actionId: action.id, occurrenceId: scope.occurrenceId, scopeSha256: scope.scopeSha256,
    clipId: clip.id, assetId: clip.source.assetId, sha256: clip.source.sha256, createdFromRevisionId: action.baseRevisionId });
}

/** Only the current revision's exact step output can project a material draft.
 * Later live action progress must not leak into a reopened or restored Song. */
function savedMaterialAuditionOccurrences(document) {
  const saved = document.audioPlan, materials = document.planAudio?.materialBindings ?? [];
  const occurrences = new Set();
  for (const step of saved?.stepStates ?? []) {
    const result = step.materialResult, output = step.output;
    if (!result || !output || output.sourceKind !== 'performed_audio' || !['draft_saved', 'kept'].includes(step.status)) continue;
    const binding = materials.find(item => same(item.id, result.bindingId) && item.bindingSha256 === result.bindingSha256
      && same(item.material.planId, saved.planId) && item.material.stepId === step.stepId);
    if (!binding?.output || hash(binding.output) !== hash(output)) continue;
    const occurrenceId = output.performanceScope?.occurrenceId;
    if (binding.material.occurrenceIds.includes(occurrenceId) && result.occurrenceIds.includes(occurrenceId)) occurrences.add(occurrenceId);
  }
  return occurrences;
}

/** Candidate history remains the existing saved action journal. Material drafts
 * link to their real parent Plan; only explicit Keep bindings choose a clip. */
export function planAuditionState(plan, actions = []) {
  if (!plan?.currentRevision) return null;
  const document = plan.currentRevision.document, bindings = document.planAudio?.bindings ?? [], clips = document.arrangement?.clips ?? [];
  const materialAuditions = savedMaterialAuditionOccurrences(document);
  const materialActionId = actions.find(action => action.kind === 'audio_plan' && same(action.id, document.audioPlan?.planId))?.id ?? document.audioPlan?.planId;
  const sections = (document.musicalPlan?.occurrences ?? []).map(occurrence => {
    const scope = bindPlanAuditionScope(document, occurrence.id);
    const candidates = actions.filter(action => action.planScope?.occurrenceId === occurrence.id);
    const actionIds = candidates.map(action => action.id), hasMaterialAudition = materialAuditions.has(occurrence.id);
    if (hasMaterialAudition && !actionIds.some(id => same(id, materialActionId))) actionIds.push(materialActionId);
    const kept = bindings.filter(binding => binding.occurrenceId === occurrence.id && clips.some(clip => same(clip.id, binding.clipId) && !clip.muted
      && same(clip.source.assetId, binding.assetId) && same(clip.source.sha256, binding.sha256)));
    return { occurrenceId: occurrence.id, name: occurrence.name, actionIds,
      keptActionIds: kept.map(binding => binding.actionId), keptClipIds: kept.map(binding => binding.clipId),
      state: kept.length ? 'kept' : hasMaterialAudition || candidates.some(action => action.output) ? 'audition_saved' : 'planned',
      scopeChanged: kept.some(binding => binding.scopeSha256 !== scope.scopeSha256) || candidates.some(action => action.planScope.scopeSha256 !== scope.scopeSha256) };
  });
  const checkpoint = document.planAudio?.checkpoint;
  return { revisionId: plan.currentRevision.id, sections, checkpoint: checkpoint ? { ...checkpoint,
    status: checkpoint.arrangementSha256 === hash(document.arrangement ?? null) && checkpoint.planSha256 === hash(document.musicalPlan ?? null) ? 'current' : 'changed' } : null };
}

export function makePlanAudioCheckpoint(plan, requestId, now = new Date().toISOString()) {
  const document = plan.currentRevision.document, arrangement = document.arrangement;
  const tracks = new Map((arrangement?.tracks ?? []).map(track => [track.id.toLowerCase(), track]));
  const hasSolo = Boolean(arrangement?.tracks.some(track => track.solo));
  const active = (arrangement?.clips ?? []).filter(clip => { const track = tracks.get(clip.trackId.toLowerCase()); return !clip.muted && track && !track.muted && (!hasSolo || track.solo); });
  if (!active.length) throw new HttpError(409, 'plan_audio_no_kept_recordings', 'Keep at least one audible recording before finalizing the saved arrangement.');
  const state = planAuditionState(plan);
  return { id: requireUuid(requestId, 'requestId'), sourceRevisionId: plan.currentRevision.id,
    arrangementSha256: hash(arrangement), planSha256: hash(document.musicalPlan ?? null), savedAt: now,
    unrecordedOccurrenceIds: state.sections.filter(section => !section.keptClipIds.some(id => active.some(clip => same(clip.id, id)))).map(section => section.occurrenceId),
    openChoiceCount: document.musicalPlan?.openChoices?.length ?? 0, clipCount: active.length };
}
