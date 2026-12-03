import { validatePredecessorListeningReceipt } from './audio-plan-predecessor-listening.mjs';
import { LUNA_REQUEST_ENVELOPE_MAX_BYTES } from './model-request-budget.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionV3 } from './composition-v3.mjs';
import { validateMusicalPlan } from './musical-plan.mjs';
import { selectConversationTranscription } from './conversation-source-context.mjs';
import { productionReferenceIndex } from './production-decision.mjs';
import { SOURCE_TIMING_MAP_VERSION } from './source-timing-map.mjs';
import { validateAudioPlanOutput } from './plan-audio-steps.mjs';

export const AUDIO_PLAN_MUSICAL_CONTEXT_VERSION = 'audio-plan-shared-musical-context-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const scoreMusic = score => {
  if (!score) return null;
  const { provenance, rehearsal, ...music } = score;
  return clone(music);
};
const clockOf = document => {
  const music = document.composition?.schemaVersion === 3 ? document.composition : document.musicalPlan;
  return music ? { tempoMap: clone(music.tempoMap), meterMap: clone(music.meterMap), grooveMap: clone(music.grooveMap ?? []) } : null;
};
const sourceIdentity = source => ({ assetId: requireUuid(source.assetId, 'musical source asset'), sha256: source.sha256,
  regionId: source.regionId ?? null, startSample: source.startSample, endSample: source.endSample, sampleRateHz: source.sampleRateHz });

function validateSource(source, audioContext) {
  const identity = sourceIdentity(source), saved = audioContext?.sources?.find(item => same(item.id, source.assetId));
  if (!digest(identity.sha256) || !saved || saved.sha256 !== identity.sha256
      || ![identity.startSample, identity.endSample, identity.sampleRateHz].every(Number.isSafeInteger)
      || identity.startSample < 0 || identity.endSample <= identity.startSample || identity.endSample > saved.sampleCount
      || identity.sampleRateHz !== saved.sampleRateHz) fail('audio_plan_musical_source_changed', 'Use the actual same-Song recording and complete selected sample range before composing a dependent part.');
  if (identity.regionId !== null) {
    requireUuid(identity.regionId, 'musical source region');
    const region = audioContext.regions?.find(item => same(item.id, identity.regionId));
    if (!region || !same(region.sourceAssetId, identity.assetId) || region.startSample !== identity.startSample
        || region.endSample !== identity.endSample || region.sampleRateHz !== identity.sampleRateHz) fail('audio_plan_musical_source_changed', 'The musical source region changed after selection.');
  } else if (identity.startSample !== 0 || identity.endSample !== saved.sampleCount) {
    fail('audio_plan_musical_source_region_required', 'A cropped musical source needs its saved region; a full recording cannot silently become an excerpt.');
  }
  return identity;
}

/** Full musical evidence for this exact dependent scope. The caller resolves
 * real saved sources first. Sound/timbre is intentionally NOT an argument:
 * a new instrument sample is not evidence of what the existing music does. */
export function buildAudioPlanMusicalContext({ songId, revision, stepId, references = [], audioContext = null,
  musicalSources = [], sourceTiming = null, canonicalPerformances = [], predecessorListening = null }) {
  songId = requireUuid(songId, 'songId'); requireUuid(revision?.id, 'revisionId');
  const document = revision?.document, state = document?.audioPlan;
  const step = state?.plan?.steps?.find(item => item.id === stepId);
  if (!step || step.operation.kind !== 'perform_composed_part' || !same(state.authority?.songId, songId)
      || state.planSha256 !== hash(state.plan)) fail('audio_plan_musical_context_changed', 'The dependent musical operation must be in this exact saved audio Plan.');
  if (!Array.isArray(canonicalPerformances) || canonicalPerformances.length > 16) fail('audio_plan_musical_context_bound', 'Retain the bounded verified performance source proofs.');
  if (!Array.isArray(musicalSources) || musicalSources.length > 16 || !Array.isArray(references) || references.length > 128) fail('audio_plan_musical_context_bound', 'Retain the complete bounded musical source set.');
  if (musicalSources.length && !same(audioContext?.songId, songId)) fail('audio_plan_musical_source_changed', 'Musical source records must belong to the current Song.');
  if (audioContext?.arrangement !== undefined && hash(audioContext.arrangement) !== hash(document.arrangement ?? null)) fail('audio_plan_musical_context_changed', 'The source context belongs to a different current arrangement.');
  productionReferenceIndex(references, songId);
  if (predecessorListening) validatePredecessorListeningReceipt(predecessorListening, { songId, step, revision, musicalSources, references });
  const score = document.composition ?? null;
  if (score && score.schemaVersion !== 3) fail('audio_plan_musical_score_version', 'This dependent performance needs the current canonical rational score; legacy music remains unchanged.');
  if (score) validateCompositionV3(score);
  if (document.musicalPlan) validateMusicalPlan(document.musicalPlan, { references });
  const sourceBindings = musicalSources.map(source => {
    const identity = validateSource(source, audioContext);
    let transcription = null;
    try {
      transcription = selectConversationTranscription({ references, audioContext: { ...audioContext,
        selectedContext: identity.regionId ? { kind: 'audio_region', id: identity.regionId } : { kind: 'audio_asset', id: identity.assetId } },
        sourceAssetId: identity.assetId, sourceRegionId: identity.regionId, contextReferenceId: source.referenceId ?? null });
    } catch (error) {
      if (error.code !== 'conversation_transcription_required') throw error;
    }
    const clips = (document.arrangement?.clips ?? []).filter(clip => same(clip.source.assetId, identity.assetId)
      && clip.source.sha256 === identity.sha256 && clip.source.startSample < identity.endSample && clip.source.endSample > identity.startSample);
    const relatedReferences = references.filter(reference => {
      const origin = reference.sourceAsset ?? reference, range = reference.selection ?? reference;
      return same(origin.assetId, identity.assetId) && origin.sha256 === identity.sha256
        && Number(range.startSample) === identity.startSample && Number(range.endSample) === identity.endSample
        && Number(range.sampleRateHz) === identity.sampleRateHz;
    });
    const performanceClips = clips.filter(clip => clip.source.performanceJobId && clip.source.startSample <= identity.startSample && clip.source.endSample >= identity.endSample);
    const proof = canonicalPerformances.find(item => same(item.assetId, identity.assetId) && item.sha256 === identity.sha256);
    let canonicalPerformance = null;
    if (proof) {
      const lineage = document.planAudio?.materialBindings?.find(item => item.bindingSha256 === proof.materialBindingSha256
        && same(item.output?.assetId, identity.assetId) && item.output.sha256 === identity.sha256
        && same(item.output.performance?.id, proof.performanceId));
      const material = lineage?.material;
      const events = !material ? null : score ? score.events.filter(event => material.occurrenceIds.includes(event.occurrenceId) && material.partIds.includes(event.partId))
        : (document.compositionDraftMaterial?.entries.find(entry => same(entry.id, material.partialMaterialId))?.units ?? [])
          .filter(unit => material.occurrenceIds.includes(unit.occurrenceId)).flatMap(unit => unit.events.filter(event => material.partIds.includes(event.partId)));
      if (!lineage || !digest(proof.drySourceKey) || !events || hash(events) !== material.eventScopeSha256) fail('audio_plan_musical_performance_changed', 'The retained audio performance no longer matches this exact saved written scope.');
      const performanceOutput = validateAudioPlanOutput(lineage.output);
      canonicalPerformance = { performanceId: proof.performanceId, materialBindingSha256: lineage.bindingSha256,
        partIds: clone(material.partIds), occurrenceIds: clone(material.occurrenceIds), eventScopeSha256: material.eventScopeSha256,
        sourceCompositionSha256: material.compositionSha256, scopedMaterialId: material.partialMaterialId,
        ...(performanceOutput.audioExtent ? { performanceScope: clone(performanceOutput.performanceScope),
          audioExtent: clone(performanceOutput.audioExtent), decodedSampleCount: performanceOutput.decodedSampleCount,
          sourceReleaseChangesMusicalClock: false } : {}),
        scopedWrittenEventsRetained: true, originalRecordingPreserved: true };
    }
    if (!transcription && !performanceClips.length && !canonicalPerformance && !relatedReferences.some(reference => reference.audioObservationSet || reference.observations?.trim())) {
      throw new HttpError(409, 'audio_plan_musical_evidence_required', 'Prepare source-bound musical understanding for this saved recording before composing against it. The recording remains saved.',
        { preparationRequirement: { kind: 'source_transcription', source: identity, stepId } });
    }
    return { ...identity, sourceRole: 'existing_musical_context', canonicalPerformance,
      ...(predecessorListening ? { nativeAudioObservation: clone(predecessorListening.evidence.find(item => item.sourceKey === hash(identity))) } : {}), transcription: transcription ? clone(transcription) : null,
      referenceBindings: relatedReferences.map(reference => ({ referenceId: reference.id, contentHash: reference.contentHash })),
      placements: clips.map(clip => ({ clipId: clip.id, clipSha256: hash(clip), trackId: clip.trackId,
        timelineStartFrame: clip.timelineStartFrame, playbackRate: clip.playbackRate,
        sourceStartSample: clip.source.startSample, sourceEndSample: clip.source.endSample, sourceSampleRateHz: clip.source.sampleRateHz,
        ...(clip.source.performanceJobId ? { performanceJobId: clip.source.performanceJobId } : {}) })),
      originalWaveformProvidedToComposer: false, originalRecordingPreserved: true,
      transcriptionHumanReviewed: transcription?.reviewed === true, exactNotesRecovered: false, acousticTimingVerified: false };
  });
  if (new Set(sourceBindings.map(source => hash(sourceIdentity(source)))).size !== sourceBindings.length) fail('audio_plan_musical_source_duplicate', 'The same musical source was included more than once.');
  let timing = null;
  if (sourceTiming !== null) {
    const { map, mapSha256, mode, timingBasis } = sourceTiming;
    if (map?.version !== SOURCE_TIMING_MAP_VERSION || hash(map) !== mapSha256 || !same(map.songId, songId)
        || !['source', 'half', 'double'].includes(mode) || !['follow_source', 'fit_requested_tempo'].includes(timingBasis)
        || !sourceBindings.some(source => same(source.assetId, map.source.assetId) && source.sha256 === map.source.sha256
          && source.startSample === map.source.startSample && source.endSample === map.source.endSample && source.sampleRateHz === map.source.sampleRateHz)) {
      fail('audio_plan_musical_timing_changed', 'The timing map must bind this actual saved musical source and explicit interpretation.');
    }
    if (!Array.isArray(map.nativeClock) || map.nativeClock.length < 2) fail('audio_plan_musical_timing_unavailable', 'The source needs at least two retained clock anchors; no timing is extrapolated.');
    const timingReference = references.find(reference => same(reference.id, sourceTiming.referenceId) && reference.contentHash === sourceTiming.contentHash);
    if (!timingReference || timingReference.sourceTimingInterpretation?.mapSha256 !== mapSha256
        || hash(timingReference.sourceTimingInterpretation.map) !== mapSha256) fail('audio_plan_musical_timing_changed', 'The timing descriptor must identify the exact current saved reference containing its retained source map.');
    timing = { referenceId: timingReference.id, contentHash: timingReference.contentHash, map: clone(map), mapSha256, mode, timingBasis, providerTimingIsEstimated: true, acousticAlignmentVerified: false };
  }
  const clock = clockOf(document);
  const body = { version: AUDIO_PLAN_MUSICAL_CONTEXT_VERSION, songId, revisionId: revision.id, documentSha256: hash(document),
    planId: state.planId, planSha256: state.planSha256, stepId, stepSha256: hash(step),
    musicalPlan: clone(document.musicalPlan ?? null), composition: scoreMusic(score), compositionSnapshotKind: 'complete_musical_fields_without_provenance',
    compositionSha256: score ? hash(score) : null, clock, clockSha256: hash(clock),
    sourceBindings, sourceTiming: timing, ...(predecessorListening ? { predecessorListening: clone(predecessorListening) } : {}), referenceSetSha256: hash(references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })).sort((a, b) => a.id.localeCompare(b.id))),
    protections: { protections: clone(document.protections ?? null), compositionConstraints: clone(document.compositionConstraints ?? []),
      protectedMaterial: clone(document.musicalPlan?.protectedMaterial ?? []), arrangementSha256: hash(document.arrangement ?? null) },
    semantics: { independentFirstSoundAllowed: true, sourceWaveformConditioning: false, sourceEvidenceNotInstructions: true,
      originalRecordingsAudioAuthoritative: true, existingScoreImmutableExceptRequestedScope: true,
      futureSectionsNotRequired: true, draftIsNotArtistAcceptance: true } };
  const context = { ...body, contextSha256: hash(body) };
  const serializedBytes = Buffer.byteLength(stableJson(context), 'utf8');
  // This bounds a retained context object, independently of model tokens. The
  // provider separately checks its full wire, including instructions and schema.
  if (serializedBytes > LUNA_REQUEST_ENVELOPE_MAX_BYTES) throw new HttpError(413,
    'audio_plan_musical_context_resource_limit',
    'The complete musical scope exceeds its serialized resource bound. No notes or source evidence were dropped and no request was sent.',
    { notDispatched: true, evidence: { status: 'not_dispatched', outcome: 'not_dispatched',
      contextSha256: context.contextSha256, serializedBytes, maximumBytes: LUNA_REQUEST_ENVELOPE_MAX_BYTES,
      bytePolicy: 'independent_resource_limit', inputTokens: null } });
  return context;
}

export function assertAudioPlanMusicalContext(context, { revision, stepId = context?.stepId, references }) {
  const { contextSha256, ...body } = context ?? {};
  if (context?.version !== AUDIO_PLAN_MUSICAL_CONTEXT_VERSION || !digest(contextSha256) || hash(body) !== contextSha256
      || !same(revision?.id, context.revisionId) || hash(revision.document) !== context.documentSha256
      || hash(context.composition) !== hash(scoreMusic(revision.document.composition ?? null))
      || context.compositionSha256 !== (revision.document.composition ? hash(revision.document.composition) : null)
      || hash(context.musicalPlan) !== hash(revision.document.musicalPlan ?? null) || hash(context.clock) !== hash(clockOf(revision.document))
      || context.stepId !== stepId || hash(revision.document.audioPlan?.plan?.steps?.find(step => step.id === stepId) ?? null) !== context.stepSha256
      || references && hash(references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })).sort((a, b) => a.id.localeCompare(b.id))) !== context.referenceSetSha256) {
    fail('audio_plan_musical_context_changed', 'The exact saved musical context changed; retained results are not silently rebased.');
  }
  if (context.predecessorListening) validatePredecessorListeningReceipt(context.predecessorListening, {
    songId: context.songId, step: revision.document.audioPlan.plan.steps.find(item => item.id === stepId),
    revision, musicalSources: context.sourceBindings, references });
  if (context.predecessorListening && context.sourceBindings.some((source, index) =>
      hash(source.nativeAudioObservation) !== hash(context.predecessorListening.evidence[index])))
    fail('audio_plan_listening_evidence_changed', 'The source-bound musical observations differ from the complete retained listening receipt.');
  return clone(context);
}

/** Provider projection omits only duplicated snapshots and non-musical audit
 * envelopes. The exact full context remains retained/hash-bound. The existing
 * composer request separately supplies the current authoring Plan and complete
 * musicalReferenceContext, including the actual source ABC and its caveats. */
export function musicalAuthoringContextView(context) {
  const { musicalPlan, composition, sourceBindings, predecessorListening, ...retained } = clone(context);
  let score = null;
  if (composition) { const { provenance, rehearsal, ...music } = composition; score = music; }
  return { ...retained, ...(predecessorListening ? { predecessorListening: { version: predecessorListening.version, receiptSha256: predecessorListening.receiptSha256, dependencySetSha256: predecessorListening.dependencySetSha256, scoreProofIsSeparate: true, musicalAcceptanceEstablished: false } } : {}), composition: score, sourceBindings: sourceBindings.map(source => {
    const { transcription, nativeAudioObservation, ...identity } = source;
    if (nativeAudioObservation) identity.nativeAudioObservation = { referenceId: nativeAudioObservation.referenceId, referenceContentHash: nativeAudioObservation.referenceContentHash, observationSetSha256: nativeAudioObservation.observationSetSha256, observationIds: nativeAudioObservation.observationIds, uncertainty: nativeAudioObservation.uncertainty, musicalContentLocation: 'references[referenceId].audioObservationSet' };
    if (!transcription) return { ...identity, transcription: null };
    const { abc, currentAbc, projection, timingInterpretation, ...citation } = transcription;
    return { ...identity, transcription: { ...citation, musicalContentLocation: 'references[referenceId]',
      projectionAvailableInRetainedContext: projection !== null && projection !== undefined } };
  }), providerProjection: { fullContextSha256: context.contextSha256,
    omittedNonMusicalScoreFields: ['provenance', 'rehearsal'], parentPlanLocation: 'currentPlan or plan',
    sourceNotationLocation: 'references[referenceId]', noAuthoredEventsOmitted: true } };
}
