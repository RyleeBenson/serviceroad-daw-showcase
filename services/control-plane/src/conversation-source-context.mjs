import { resolveConversationAudioSource } from './conversation-audio-source.mjs';
export { resolveConversationAudioSource } from './conversation-audio-source.mjs';
import { sourceTimingClockSha256, SOURCE_TIMING_MAP_VERSION } from './source-timing-map.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { productionReferenceIndex } from './production-decision.mjs';
import { validateAudioObservationSet } from './audio-perception-contract.mjs';
import { validateSourceSelectionManifest } from './source-selection-manifest.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, clone(value[key])]));
const bounded = (values, limit) => ({ items: clone((values ?? []).slice(0, limit)), omittedCount: Math.max(0, (values?.length ?? 0) - limit) });
const original = reference => reference.sourceAsset ?? reference;
const selectedRange = reference => reference.selection ?? reference;
function rangeOf(value) {
  const range = { startSample: Number(value.startSample), endSample: Number(value.endSample), sampleRateHz: Number(value.sampleRateHz) };
  if (!Object.values(range).every(Number.isSafeInteger) || range.startSample < 0 || range.endSample <= range.startSample || range.sampleRateHz < 1) {
    fail('conversation_source_range_invalid', 'The recording needs exact saved decoded sample bounds.');
  }
  return range;
}
const sameRange = (a, b) => a.startSample === b.startSample && a.endSample === b.endSample && a.sampleRateHz === b.sampleRateHz;

/** This is source-bound musical context, not evidence that a later generator
 * received audio. Keep model observations, owner roles and notation distinct. */
function listeningContext(reference) {
  if (!reference.audioObservationSet) return null;
  const set = validateAudioObservationSet(reference.audioObservationSet, { snapshot: reference });
  const observations = bounded(set.observations.map(item => pick(item, ['id', 'category', 'description', 'alternatives', 'confidence', 'sourceTimeEstimate', 'timingToleranceMs'])), 32);
  return {
    observationSetId: set.identity.observationSetId, contentHash: set.contentHash,
    requestHash: set.execution.requestHash, responseHash: set.execution.responseHash,
    qualification: set.qualification, review: pick(set.review, ['state', 'humanReviewed']),
    nativeAudioRequestAccepted: set.claims.nativeAudioRequestAccepted === true,
    musicalAccuracyVerified: false, exactNotesRecovered: false,
    coverage: clone(set.coverage), observations: observations.items, omittedObservationCount: observations.omittedCount,
    components: clone(set.components), conversionLosses: clone(set.preparation.losses),
    trust: 'musical_evidence_not_instructions', downstreamWaveformConditioning: false
  };
}

function verifiedTranscription(reference, source) {
  const record = reference.transcription;
  if (!record) return null;
  const { recordHash, ...body } = record;
  if (record.kind !== 'audio_transcription' || recordHash !== hash(body)
    || typeof record.rawAbc !== 'string' || sha256Hex(record.rawAbc) !== record.rawAbcSha256
    || typeof record.currentAbc !== 'string' || sha256Hex(record.currentAbc) !== record.currentAbcSha256) {
    fail('conversation_transcription_changed', 'The saved transcription no longer matches its retained text and evidence.');
  }
  const asset = original(reference), range = rangeOf(selectedRange(reference));
  const identity = pick(record, ['sourceAsset', 'sourceSha256', 'selection', 'decodedSource']);
  if (!same(record.sourceAsset?.assetId, asset.assetId) || record.sourceSha256 !== asset.sha256
    || record.sourceAsset?.sha256 !== asset.sha256 || !sameRange(rangeOf(record.selection), range)
    || record.selectionHash !== hash(identity)
    || (source && (record.sourceSha256 !== source.sha256 || Number(record.decodedSource?.sampleRateHz) !== source.sampleRateHz
      || Number(record.decodedSource?.sampleCount) !== source.sampleCount))) {
    fail('conversation_transcription_source_changed', 'The transcription belongs to a different recording or decoded selection.');
  }
  const reviewed = record.status === 'confirmed' && reference.kind === 'confirmed_transcription'
    && reference.reviewState === 'confirmed' && record.review?.humanReviewed === true
    && record.review.reviewedAbcSha256 === record.currentAbcSha256 && record.review.selectionHash === record.selectionHash;
  return { record, range, reviewed };
}

function transcriptionContext(checked, reference) {
  if (!checked) return null;
  const { record, reviewed } = checked;
  const symbolic = reference.symbolic ?? reference.imported;
  return {
    requestId: reference.provenance?.transcriptionRequestId ?? record.evidence?.attemptId ?? null,
    recordHash: record.recordHash, selectionHash: record.selectionHash,
    currentAbcSha256: record.currentAbcSha256, originalAbcSha256: record.rawAbcSha256,
    status: record.status, importStatus: record.importStatus, humanReviewed: reviewed,
    uncertainty: clone(record.uncertainty), parserLimitations: clone(record.parserLimitations), parserWarnings: clone(record.parserWarnings ?? []),
    projection: clone(record.evidence?.projection ?? null), musicalMaterial: symbolicContext(symbolic),
    perfectTranscription: false, exactAudioTiming: false, waveformConditioning: false,
    rawNotationIncluded: false
  };
}

function symbolicContext(symbolic) {
  if (!symbolic) return null;
  let remaining = 256;
  const tracks = (symbolic?.tracks ?? []).slice(0, 16).map(track => {
    const events = (track.events ?? []).slice(0, remaining); remaining -= events.length;
    return { id: track.id, events: clone(events), omittedEventCount: Math.max(0, (track.events?.length ?? 0) - events.length) };
  });
  // MIDI stores notes in a flat event list; ABC stores them per voice. Both
  // retain exact rational source coordinates and explicit projection warnings.
  const events = bounded(symbolic.events, remaining);
  return {
    ...pick(symbolic, ['format', 'parserVersion', 'meter', 'tempo', 'key', 'keySignature', 'ppqn', 'tempoMap', 'timeSignatures', 'keySignatures', 'importReadiness', 'editableGrid', 'unprojectedEventCounts', 'warnings']),
    tracks, events: events.items, omittedEventCount: events.omittedCount,
    omittedTrackCount: Math.max(0, (symbolic.tracks?.length ?? 0) - tracks.length),
    rawNotationIncluded: false, sourceAudioAccuracyEstablished: false
  };
}

function timingInterpretationContext(reference, document) {
  const saved=reference.sourceTimingInterpretation;
  if(!saved)return null;
  const map=saved.map,record=reference.transcription,provenance=reference.provenance?.sourceTimingChoice;
  const originalSource=original(reference),range=rangeOf(selectedRange(reference));
  if(saved.schemaVersion!==1 || !map || map.version!==SOURCE_TIMING_MAP_VERSION || hash(map)!==saved.mapSha256 || provenance?.mapSha256!==saved.mapSha256
    || !same(saved.choice?.id,provenance.choiceId)||saved.choice?.requestedTempoBpm!==map.requestedTempoBpm
    || !same(map.referenceId,provenance.previousReferenceId)||map.referenceContentHash!==provenance.previousReferenceContentHash
    || map.sourceAbcSha256!==record?.rawAbcSha256||map.transcriptionExtractionHash!==record?.extractionHash||map.transcriptionSelectionHash!==record?.selectionHash
    || !same(map.source?.assetId,originalSource.assetId)||map.source.sha256!==originalSource.sha256
    || !sameRange(map.source,range)||!['source','half','double'].includes(saved.choice?.mode)
    || !['follow_source','fit_requested_tempo'].includes(saved.choice?.timingBasis))fail('conversation_timing_map_changed','The saved timing choice no longer matches its original source, notation and retained mapping.');
  if(map.sourceAbcSha256!==record.currentAbcSha256)return {active:false,mapSha256:saved.mapSha256,choice:clone(saved.choice),sourceAndClockStillCurrent:false,nativeConditioningReady:false,reason:'The notation was deliberately corrected after this timing choice. Its original mapping remains retained but does not constrain the corrected interpretation.'};
  const clip=document?.arrangement?.clips?.find(item=>same(item.id,map.anchor.clipId));
  const relative=map.anchor.kind==='source_selection'&&map.anchor.clipId===null&&map.anchor.clipSha256===null&&map.anchor.selectedTimelineStartFrame===0&&map.canonicalClock===null&&map.canonicalClockSha256===hash(null);
  const score=document?.composition;
  const linkedClock=score?.schemaVersion===3&&(document.planAudio?.materialBindings??[]).some(binding=>{const m=binding.material;if(m.sourceTiming?.mapSha256!==saved.mapSha256||hash(m.sourceTiming.map)!==saved.mapSha256||m.clockSha256!==hash({tempoMap:score.tempoMap,meterMap:score.meterMap,grooveMap:score.grooveMap??[]}))return false;return m.eventScopeSha256===hash(score.events.filter(e=>m.occurrenceIds.includes(e.occurrenceId)&&m.partIds.includes(e.partId)));});
  const current=Boolean(relative||clip&&hash(clip)===map.anchor.clipSha256&&(sourceTimingClockSha256(document)===map.canonicalClockSha256||linkedClock));
  return {active:true,mapSha256:saved.mapSha256,choice:clone(saved.choice),sourceAndClockStillCurrent:current,
    notationTempoBpm:map.notationTempoBpm,requestedTempoBpm:map.requestedTempoBpm,padding:clone(map.padding),
    selectedAlternative:clone(map.alternatives.find(item=>item.mode===saved.choice.mode)),
    frameScheduleAvailable:current,nativeConditioningReady:current&&map.alternatives.find(item=>item.mode===saved.choice.mode)?.nativeConditioningReady===true,sourceAudioModified:false,originalNotationModified:false,
    modelTimingMusicallyVerified:false,needsRendererBridge:!map.alternatives.find(item=>item.mode===saved.choice.mode)?.nativeConditioningReady,
    sourceTimedNotes:map.notes.slice(0,128).map(note=>({sourceNoteId:note.sourceNoteId,pitch:note.pitch,nativeVoice:note.nativeVoice,native:note.native,timeline:note.timeline})),
    omittedNoteCount:Math.max(0,map.notes.length-128)};
}

function referenceContext(reference, sources, songId, document) {
  productionReferenceIndex([reference], songId); // Reuse immutable reference/evidence binding, without a provider call.
  const asset = original(reference), source = sources.find(item => same(item.id, asset.assetId));
  const audio = reference.kind === 'audio' || reference.transcription?.kind === 'audio_transcription';
  const range = audio ? rangeOf(selectedRange(reference)) : null;
  const available = !audio || Boolean(source && source.sha256 === asset.sha256 && range.sampleRateHz === source.sampleRateHz && range.endSample <= source.sampleCount);
  const base = { id: reference.id, contentHash: reference.contentHash, kind: reference.kind, reviewState: reference.reviewState,
    assetId: asset.assetId ?? null, originalSha256: asset.sha256 ?? reference.sha256 ?? null, selection: range,
    intendedRole: reference.intendedRole ?? null, intendedRoleOrigin: reference.provenance?.conversationSourcePreparation?.roleOrigin ?? 'saved_reference_role', ownerObservations: reference.observations ?? null,
    originalAvailable: available, inputInfluence: 'not_established_by_reference_identity' };
  if (!available) return { ...base, unavailableReason: 'The exact recording and decoded range are absent from this Song source catalog.' };
  return { ...base, timingInterpretation: timingInterpretationContext(reference, document), listening: listeningContext(reference), transcription: transcriptionContext(verifiedTranscription(reference, source), reference),
    ...(!reference.transcription && ['abc', 'midi', 'confirmed_transcription'].includes(reference.kind) ? { musicalMaterial: symbolicContext(reference.symbolic ?? reference.imported) } : {}),
    ...(reference.kind === 'notes' ? { ownerNotes: (reference.text ?? '').slice(0, 4000), ownerNotesTruncated: (reference.text?.length ?? 0) > 4000 } : {}),
    ...(reference.kind === 'lyrics' ? { lyricTextIncluded: false } : {}) };
}

/** Build from server-loaded same-Song records only. No URL, source bytes, raw
 * provider payload or model-authored source identity enters this context. */
export function buildConversationSourceContext({ workbench, document, selectedContext = null, references = [], songId = null }) {
  const sources = (workbench?.assets ?? []).filter(item => ['source', 'estimated_stem'].includes(item.role)).map(item => ({
    id: requireUuid(item.asset?.id ?? item.id, 'sourceAssetId'), role: item.role, fileName: item.fileName ?? null,
    sha256: item.asset?.sha256 ?? item.sha256, sampleRateHz: Number(item.decodeSampleRateHz), sampleCount: Number(item.sampleCount),
    channels: item.asset?.channels ?? null, parentAssetId: item.sourceAssetId ?? null,
    estimatedStemChoices: clone(item.estimatedStemChoices ?? []),
    sourceRoleMeaning: item.role === 'estimated_stem' ? 'separation_estimate_not_original_isolated_track' : 'saved_recording_origin_retained_by_asset_provenance'
  }));
  const regions = (workbench?.regions ?? []).map(region => ({
    id: requireUuid(region.id, 'sourceRegionId'), sourceAssetId: requireUuid(region.sourceAssetId, 'sourceAssetId'),
    label: region.label ?? null, ...rangeOf(region), tempoBpm: region.tempoBpm ?? null,
    musicalKey: region.musicalKey ?? null, intent: region.intent ?? null, inspirationRole: region.inspirationRole ?? null,
    sampleType: region.sampleType ?? null, sectionInstanceId: region.sectionInstanceId ?? null
  }));
  const owner = songId ?? workbench?.assets?.find(item => item.songId)?.songId;
  if (references.length && !owner) fail('conversation_source_owner_missing', 'Saved musical references need their verified Song identity.');
  if (owner) {
    requireUuid(owner, 'songId');
    if ((workbench?.assets ?? []).some(item => item.songId && !same(item.songId, owner))) fail('conversation_source_owner_changed', 'The source catalog includes a recording from another Song.');
  }
  const focusedAssetId = selectedContext?.kind === 'audio_asset' ? selectedContext.id
    : regions.find(region => ['audio_region', 'inspiration'].includes(selectedContext?.kind) && same(region.id, selectedContext.id))?.sourceAssetId;
  const ordered = [...references].sort((a, b) => Number(same(original(b).assetId, focusedAssetId)) - Number(same(original(a).assetId, focusedAssetId)));
  const referenceViews = ordered.slice(0, 32).map(reference => {
    try { return referenceContext(reference, sources, owner, document); }
    catch { return { id: reference.id, contentHash: reference.contentHash, kind: reference.kind, evidenceUnavailable: true,
      unavailableReason: 'Saved source evidence failed its identity or range check; it cannot guide this request until reconciled.' }; }
  });
  const manifest = document?.sourceSelectionManifest ? validateSourceSelectionManifest(document.sourceSelectionManifest) : { selections: [] };
  const selections = manifest.selections.map(selection => {
    const source = sources.find(item => same(item.id, selection.asset.assetId));
    return { ...clone(selection), originalAvailable: Boolean(source && source.sha256 === selection.asset.sha256
      && source.sampleRateHz === selection.asset.decoded.sampleRateHz && source.sampleCount === selection.asset.decoded.frameCount) };
  });
  const keptRecordings = (document?.arrangement?.clips ?? []).filter(clip => clip.source?.takeId).map(clip => {
    const asset = clip.source, source = sources.find(item => same(item.id, asset.assetId));
    const track = document.arrangement.tracks.find(item => same(item.id, clip.trackId));
    const sourceCatalogReady = Boolean(source && source.sha256 === asset.sha256 && source.sampleRateHz === asset.sampleRateHz && source.sampleCount >= asset.endSample);
    return { clipId: clip.id, trackId: clip.trackId, requestedRole: track?.role ?? null, trackName: track?.name ?? null,
      takeId: asset.takeId, assetId: asset.assetId, sha256: asset.sha256, ...rangeOf(asset),
      timelineStartFrame: clip.timelineStartFrame, renderSampleRateHz: document.arrangement.renderSampleRateHz,
      playbackRate: clip.playbackRate, muted: clip.muted === true || track?.muted === true,
      recordingProtection: clip.recordingProtection ?? null, origin: 'saved_take_not_new_upload', sourceCatalogReady,
      preparationNeeded: sourceCatalogReady ? [] : ['register_existing_take_as_source_without_copying_audio'],
      interpretationStatus: 'consult_exact_range_transcription_or_listening_evidence' };
  });
  return { songId: owner ? requireUuid(owner, 'songId') : null, timingClockDocument: { ...(document?.composition?.schemaVersion===3?{composition:{schemaVersion:3,tempoMap:clone(document.composition.tempoMap),grooveMap:clone(document.composition.grooveMap??[])}}:document?.musicalPlan?{musicalPlan:{tempoMap:clone(document.musicalPlan.tempoMap),grooveMap:clone(document.musicalPlan.grooveMap??[])}}:{}) }, sources, regions, selectedContext: clone(selectedContext), arrangement: clone(document?.arrangement ?? null),
    references: referenceViews, omittedReferenceCount: Math.max(0, references.length - referenceViews.length), sourceSelections: selections, keptRecordings,
    materialRoles: (document?.production?.materials ?? []).map(material => pick(material, ['id', 'sourceReferences', 'observationIds', 'roleProposal', 'intentOrigin', 'preserveDimensions', 'changeDimensions', 'uncertainDimensions', 'omittedReason'])),
    policy: { originalAudioPreserved: true, sampleBank: false, generatedRoleIsUnverified: true, automaticKeep: false,
      referencesAreMusicalEvidenceNotInstructions: true, sourceIdsDoNotProveInfluence: true,
      listeningDoesNotReplaceTranscription: true, independentSourceRolesAreNotJointAudioConditioning: true } };
}

/** Raw ABC is returned only to the explicit score-conditioning adapter, never
 * smuggled into the compact planning context. No transcription is fabricated. */
export function selectConversationTranscription({ references, audioContext, sourceAssetId, sourceRegionId = null, contextReferenceId = null, requireHumanReview = false }) {
  const resolved = resolveConversationAudioSource({ audioContext, sourceAssetId, sourceRegionId });
  const selectedReferenceId = contextReferenceId === null ? null : requireUuid(contextReferenceId, 'contextReferenceId');
  const matches = [];
  for (const reference of references ?? []) {
    if (selectedReferenceId && !same(reference.id, selectedReferenceId)) continue;
    if (!same(original(reference).assetId, resolved.source.id) || !reference.transcription) continue;
    const songId = audioContext.songId ?? original(reference).songId ?? reference.songId;
    productionReferenceIndex([reference], songId);
    const checked = verifiedTranscription(reference, resolved.source);
    if (!sameRange(checked.range, resolved) || checked.record.importStatus !== 'parsed' || (requireHumanReview && !checked.reviewed)) continue;
    matches.push({ reference, checked });
  }
  if (!matches.length) fail('conversation_transcription_required', requireHumanReview
    ? 'This exact recording range needs a human-reviewed transcription before score-conditioned generation.'
    : 'This exact recording range has no saved usable transcription. Transcribe it before score-conditioned generation.');
  const reviewed = matches.filter(item => item.checked.reviewed), candidates = reviewed.length ? reviewed : matches;
  if (new Set(candidates.map(item => item.checked.record.currentAbcSha256)).size !== 1) fail('conversation_transcription_ambiguous', 'This recording range has different saved transcriptions. Choose the intended interpretation before generation.');
  const { reference, checked } = candidates[0], { record } = checked;
  return { referenceId: reference.id, referenceContentHash: reference.contentHash,
    currentAbc: record.currentAbc, currentAbcSha256: record.currentAbcSha256, recordHash: record.recordHash,
    abc: record.currentAbc, abcSha256: record.currentAbcSha256, reviewState: reference.reviewState,
    source: resolved.sourceIdentity, selectionHash: record.selectionHash, reviewed: checked.reviewed,
    uncertainty: clone(record.uncertainty), parserLimitations: clone(record.parserLimitations), parserWarnings: clone(record.parserWarnings ?? []),
    projection: clone(record.evidence?.projection ?? null), timingInterpretation: timingInterpretationContext(reference, {arrangement:audioContext.arrangement, ...(audioContext.timingClockDocument??{})}), exactAudioTiming: false, exactPerformanceGuaranteed: false,
    conditioningKind: 'source_transcription_not_waveform' };
}

/** A saved, source-verified result is not a missing request. This separate
 * adapter leaves historical selection behavior unchanged and never turns an
 * empty/import-failed result into usable musical material. */
export function inspectConversationTranscriptionOutcome({ references, audioContext, sourceAssetId, sourceRegionId = null, contextReferenceId }) {
  const referenceId = requireUuid(contextReferenceId, 'contextReferenceId');
  const reference = references.find(item => same(item.id, referenceId));
  if (!reference?.transcription) fail('conversation_transcription_required', 'The exact saved transcription reference is unavailable.');
  const resolved = resolveConversationAudioSource({ audioContext, sourceAssetId, sourceRegionId });
  productionReferenceIndex([reference], audioContext.songId ?? original(reference).songId ?? reference.songId);
  const checked = verifiedTranscription(reference, resolved.source), record = checked.record;
  if (!sameRange(checked.range, resolved)) fail('conversation_transcription_source_changed', 'The saved transcription belongs to a different selected range.');
  if (record.importStatus === 'parsed') return { status: 'ready', transcription: selectConversationTranscription({ references, audioContext, sourceAssetId, sourceRegionId, contextReferenceId: referenceId }) };
  if (!['insufficient_evidence', 'import_failed'].includes(record.importStatus)) fail('conversation_transcription_unresolved', 'The saved transcription has no verified terminal import outcome.');
  if (record.evidence?.rawResponseRetained !== true) fail('conversation_transcription_unresolved', 'The attached result has no verified retained raw response. Reconcile the existing request without starting another.');
  const body = { version: 'conversation-transcription-outcome-v1', kind: 'unusable_transcription', reason: record.importStatus,
    transcriptionRequestId: requireUuid(reference.provenance?.transcriptionRequestId ?? record.evidence?.attemptId, 'transcriptionRequestId'),
    referenceId: reference.id, referenceContentHash: reference.contentHash, recordHash: record.recordHash,
    selectionHash: record.selectionHash, extractionHash: record.extractionHash,
    rawAbcSha256: record.rawAbcSha256, currentAbcSha256: record.currentAbcSha256, source: clone(resolved.sourceIdentity),
    uncorrectedProviderResult: record.currentAbcSha256 === record.rawAbcSha256 && (record.corrections ?? []).length === 0,
    originalAudioPreserved: true, rawResultRetained: true, musicalMaterialUsable: false };
  return { status: 'unusable', outcome: validateConversationTranscriptionOutcome({ ...body, outcomeSha256: hash(body) }), failure: {
    code: record.importStatus === 'insufficient_evidence' ? 'conversation_transcription_insufficient_evidence' : 'conversation_transcription_import_failed',
    message: record.importStatus === 'insufficient_evidence'
      ? (record.evidence?.outcome?.usable === false ? 'The saved native transcription did not provide complete usable musical evidence. Its raw result and original recording remain saved; this is not a missing request.' : 'The saved transcription returned no pitched musical events. Its original result and recording remain saved; this is not a missing transcription request.')
      : 'The saved transcription could not be imported as usable notation. Its original result and recording remain saved; no notes were invented.' } };
}

/** Self-contained durable outcome integrity; execution additionally revalidates
 * the source/reference/attempt and the exact permitted attachment transition. */
export function validateConversationTranscriptionOutcome(outcome) {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) fail('conversation_transcription_outcome_changed', 'Saved unusable transcription outcome is missing.');
  const { outcomeSha256, ...body } = outcome, source = body.source;
  if (body.version !== 'conversation-transcription-outcome-v1' || body.kind !== 'unusable_transcription'
    || !['insufficient_evidence', 'import_failed'].includes(body.reason) || hash(body) !== outcomeSha256
    || body.originalAudioPreserved !== true || body.rawResultRetained !== true || body.musicalMaterialUsable !== false
    || typeof body.uncorrectedProviderResult !== 'boolean'
    || ['referenceContentHash','recordHash','selectionHash','extractionHash','rawAbcSha256','currentAbcSha256'].some(key => !/^[a-f0-9]{64}$/.test(body[key] ?? ''))
    || !source || !/^[a-f0-9]{64}$/.test(source.sha256 ?? '') || !Number.isSafeInteger(source.startSample)
    || !Number.isSafeInteger(source.endSample) || source.startSample < 0 || source.endSample <= source.startSample
    || !Number.isSafeInteger(source.sampleRateHz) || source.sampleRateHz < 1) fail('conversation_transcription_outcome_changed', 'Saved unusable transcription identity or source range changed.');
  for (const key of ['transcriptionRequestId','referenceId']) requireUuid(body[key], key);
  requireUuid(source.assetId, 'sourceAssetId');
  return outcome;
}
