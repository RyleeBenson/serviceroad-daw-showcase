import { SOURCE_RENDER_PREPARATION_POLICY, PREPARED_SOURCE_PROFILE_VERSION, deriveSourceRenderPreparation, sourceMinimumBodyGateFrames } from './source-render-preparation.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import {EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING,validatePerformanceAudioExtent} from './performance-audio-extent.mjs';

export const SOURCE_SAMPLE_PROFILE_VERSION = 'source-sample-profile-v1';
export const SOURCE_SAMPLE_PROFILE_PREFIX = 'source.sample.';
export const SOURCE_SAMPLE_ANALYSIS_VERSION = 'bounded-pcm-source-sample-v1';
export const LEGACY_SOURCE_SELECTION_VERSION = 'quiet-bounded-source-event-v1';
export const PITCHED_SOURCE_SELECTION_VERSION = 'pitched-gated-source-event-v2';
export const PITCHED_SOURCE_GATE_POLICY = 'transposed_sample_gate_release_v1';
export const SOURCE_SAMPLE_REVIEW_POLICY = 'source-sample-review-v3';
export const SOURCE_SAMPLE_REVIEW_PROFILE_VERSION = 'source-sample-profile-v2';
export const SOURCE_SAMPLE_REVIEW_ANALYSIS_VERSION = 'source-sample-review-analysis-v1';
const renderRates = [44100, 48000, 88200, 96000];
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const fail = message => { throw new HttpError(409, 'source_sample_profile_invalid', message); };
const digest = (value, label) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(`${label} needs an exact SHA-256.`); return value; };
const integer = (value, label, lo, hi) => { if (!Number.isSafeInteger(value) || value < lo || value > hi) fail(`${label} exceeds its supported bounds.`); return value; };
const finite = (value, label, lo, hi) => { if (!Number.isFinite(value) || value < lo || value > hi) fail(`${label} exceeds its supported bounds.`); return value; };
const object = (value, label) => { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`); };
const same = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();

export function sourceSampleProfileAssetId(profileId) {
  if (typeof profileId !== 'string' || !profileId.startsWith(SOURCE_SAMPLE_PROFILE_PREFIX)) fail('Choose an actual saved source-sample profile.');
  return requireUuid(profileId.slice(SOURCE_SAMPLE_PROFILE_PREFIX.length), 'sourceProfileAssetId');
}

export function validateSourceSampleMapping(value) {
  object(value, 'Sample mapping');
  if (value.kind === 'pitched') {
    if (Object.keys(value).some(key => !['kind', 'supportedMidiNotes', 'maxTransposeSemitones'].includes(key))) fail('The pitched mapping contains unsupported controls.');
    if (!Array.isArray(value.supportedMidiNotes) || !value.supportedMidiNotes.length || value.supportedMidiNotes.length > 128) fail('Declare the bounded notes this source sound will perform.');
    for (const note of value.supportedMidiNotes) integer(note, 'Requested pitch', 0, 127);
    if (new Set(value.supportedMidiNotes).size !== value.supportedMidiNotes.length) fail('Requested pitches must be unique.');
    integer(value.maxTransposeSemitones, 'Declared transposition limit', 0, 12);
    return { kind: 'pitched', supportedMidiNotes: [...value.supportedMidiNotes].sort((a, b) => a - b), maxTransposeSemitones: value.maxTransposeSemitones };
  }
  if (value.kind !== 'one_shot' || Object.keys(value).some(key => !['kind', 'hitName', 'hitMidi'].includes(key))) fail('Choose a bounded pitched source or one-shot hit mapping.');
  if (typeof value.hitName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_ .:-]{0,79}$/.test(value.hitName) || ['__proto__', 'prototype', 'constructor'].includes(value.hitName)) fail('Use a plain, explicit hit name.');
  integer(value.hitMidi, 'Hit input key', 0, 127);
  return { kind: 'one_shot', hitName: value.hitName, hitMidi: value.hitMidi };
}

function validateSource(source) {
  object(source, 'Original sound source');
  requireUuid(source.assetId, 'source.assetId'); digest(source.sha256, 'Original source');
  integer(source.byteCount, 'Original bytes', 1, 1024 ** 3);
  integer(source.sampleRateHz, 'Source sample rate', 8000, 96000);
  integer(source.sampleCount, 'Source frames', 1, Number.MAX_SAFE_INTEGER);
  integer(source.startSample, 'Selected start', 0, source.sampleCount - 1);
  integer(source.endSample, 'Selected end', source.startSample + 1, source.sampleCount);
  if ((source.endSample - source.startSample) / source.sampleRateHz > 30) fail('A source-instrument sample is limited to a selected 30-second region; the original is not shortened.');
  integer(source.channels, 'Source channels', 1, 2);
  if (!['source', 'generated_audio', 'estimated_stem', 'performed_audio', 'arrangement_mix', 'duration_bounded_derivative'].includes(source.sourceKind)) fail('The actual source category must be retained.');
  for (const key of ['regionId', 'takeId', 'performanceJobId']) if (source[key] !== null) requireUuid(source[key], `source.${key}`);
  if (source.sourceKind === 'generated_audio' && !source.takeId) fail('A generated sound needs its real saved Take identity.');
  if (source.sourceKind === 'performed_audio' && !source.performanceJobId) fail('A performed source needs its real performance job.');
  return source;
}

/** Validate retained selection identity without loading audio or accepting it. */
export function validateSourceSampleSelection(selected, source) {
  object(selected, 'Automatic sample selection');
  const gated = selected.algorithmVersion === PITCHED_SOURCE_SELECTION_VERSION;
  if (source.sourceKind !== 'generated_audio' || source.regionId !== null || !source.takeId
      || !(gated ? selected.kind === 'automatic_generated_pitched_gate'
        : selected.algorithmVersion === LEGACY_SOURCE_SELECTION_VERSION && selected.kind === 'automatic_generated_single_event')
      || !same(selected.sourceAssetId, source.assetId) || selected.sourceSha256 !== source.sha256
      || selected.sampleRateHz !== source.sampleRateHz) fail('Only an unsliced generated sound may receive an automatic exact-contained sample region.');
  requireUuid(selected.regionId, 'sample.selection.regionId'); requireUuid(selected.evidenceAssetId, 'sample.selection.evidenceAssetId');
  digest(selected.evidenceSha256, 'Selection evidence');
  integer(selected.startSample, 'Sample origin start', source.startSample, source.endSample - 1);
  integer(selected.endSample, 'Sample origin end', selected.startSample + 1, source.endSample);
  if (gated && (source.startSample !== 0 || source.endSample !== source.sampleCount
      || !['quiet_closed', 'active_eof'].includes(selected.endBoundary)
      || selected.endBoundary === 'active_eof' && selected.endSample !== source.endSample))
    fail('The pitched gate must retain its measured original ending boundary.');
  return selected;
}

/** New-policy integer-frame limits. Legacy and explicit-region definitions keep
 * their original admission semantics. No envelope may run into source EOF. */
export function sourceSampleGateFrameLimit(constraints, midi, sampleRateHz) {
  if (constraints?.gateDurationPolicy !== PITCHED_SOURCE_GATE_POLICY) return null;
  if (constraints.kind !== 'pitched' || constraints.noLoop !== true || constraints.releaseSeconds !== 0.005
      || constraints.releaseGuardFrames !== 1 || !constraints.supportedMidiNotes?.includes(midi)) fail('The pitched gate policy or note mapping changed.');
  integer(sampleRateHz, 'Gate render sample rate', 8000, 192000);
  integer(constraints.usableFrames, 'Captured source frames', 1, Number.MAX_SAFE_INTEGER);
  integer(constraints.lastActiveFrame, 'Last active source frame', 1, constraints.usableFrames);
  integer(constraints.sampleRateHz, 'Captured source rate', 8000, 96000);
  integer(midi, 'Written pitch', 0, 127); integer(constraints.rootMidi, 'Source root', 0, 127); finite(constraints.tuneCents, 'Source tuning', -50.01, 50.01);
  const ratio = 2 ** ((midi - constraints.rootMidi + constraints.tuneCents / 100) / 12);
  const availableFrames = Math.floor(constraints.usableFrames * sampleRateHz / constraints.sampleRateHz / ratio);
  const activeFrames = Math.floor(constraints.lastActiveFrame * sampleRateHz / constraints.sampleRateHz / ratio);
  const releaseFrames = Math.ceil(constraints.releaseSeconds * sampleRateHz);
  const maximumGateFrames = Math.min(activeFrames, availableFrames - releaseFrames - constraints.releaseGuardFrames);
  if (!Number.isSafeInteger(maximumGateFrames) || maximumGateFrames < 1) fail('The captured pitched sound has no positive gate with a complete release before its EOF.');
  return { maximumGateFrames, releaseFrames, availableFrames, guardFrames: constraints.releaseGuardFrames };
}

function validateAnalysis(analysis, sample, source) {
  object(analysis, 'PCM evidence');
  if (analysis.version !== SOURCE_SAMPLE_ANALYSIS_VERSION || analysis.analysisInputSha256 !== sample.sha256) fail('The PCM evidence does not bind this exact derived sample.');
  digest(analysis.decodedInputSha256, 'Decoded selected input');
  if (analysis.sampleRateHz !== sample.sampleRateHz || analysis.sampleCount !== sample.sampleCount || analysis.channels !== sample.channels) fail('The PCM evidence changed its decoded format.');
  integer(analysis.selectedFrameCount, 'Selected decoded frames', 1, source.endSample - source.startSample);
  if (analysis.selectedFrameCount !== source.endSample - source.startSample) fail('The PCM evidence must account for the complete chosen range.');
  let selectedFrames = analysis.selectedFrameCount;
  if (sample.selection !== undefined) {
    const selected = sample.selection, evidence = analysis.selectionEvidence;
    validateSourceSampleSelection(selected, source);
    if (analysis.cropStartFrame !== selected.startSample - source.startSample || analysis.cropEndFrame !== selected.endSample - source.startSample
        || evidence?.version !== selected.algorithmVersion || evidence.status !== 'selected'
        || evidence.sourceFrameCount !== analysis.selectedFrameCount || evidence.sampleRateHz !== source.sampleRateHz
        || evidence.chosen?.startFrame !== analysis.cropStartFrame || evidence.chosen?.endFrame !== analysis.cropEndFrame
        || evidence.isolationVerified !== false || evidence.musicalAcceptance !== 'unreviewed'
        || !evidence.candidates?.some(candidate => candidate.eligible === true && candidate.startFrame === analysis.cropStartFrame
          && candidate.endFrame === analysis.cropEndFrame && Array.isArray(candidate.reasons) && candidate.reasons.length === 0))
      fail('The selected sample is not bound to its actual versioned candidate evidence.');
    if (selected.algorithmVersion === PITCHED_SOURCE_SELECTION_VERSION
        && (evidence.policy !== 'automatic_generated_pitched_gate' || evidence.playbackMode !== 'pitched_gate_no_loop'
          || evidence.releaseSeconds !== 0.005 || evidence.originalOnsetPreserved !== true || evidence.naturalEndingVerified !== false
          || evidence.chosen.endBoundary !== selected.endBoundary
          || !evidence.candidates.some(candidate => candidate.eligible === true && candidate.startFrame === analysis.cropStartFrame
            && candidate.endFrame === analysis.cropEndFrame && candidate.endBoundary === selected.endBoundary && candidate.reasons.length === 0)
          || selected.endBoundary === 'active_eof' && (evidence.incompleteFinalEvent !== true || analysis.cropEndFrame !== analysis.selectedFrameCount)))
      fail('The pitched interval does not retain its original onset, measured boundary and note-gated playback policy.');
    selectedFrames = selected.endSample - selected.startSample;
  } else if (analysis.selectionEvidence !== undefined || analysis.cropStartFrame !== undefined || analysis.cropEndFrame !== undefined)
    fail('Automatic cropping requires its retained exact source region and evidence.');
  integer(analysis.trimStartFrame, 'Leading silence trim', 0, selectedFrames - 1);
  if (sample.sampleCount !== selectedFrames - analysis.trimStartFrame) fail('A source sample may only remove disclosed leading silence from its selected event; the complete selected tail is retained.');
  finite(analysis.peak, 'PCM peak', 0, 1.0001); finite(analysis.rms, 'PCM RMS', 0, 1.0001);
  if (analysis.peak <= 0 || analysis.rms < 0.00001) fail('The selected sample is empty or too close to digital silence to audition.');
  integer(analysis.attackCountEstimate, 'Estimated attacks', 0, 10000);
  integer(analysis.attackOffsetFrames, 'Attack offset', 0, sample.sampleCount - 1);
  integer(analysis.lastActiveFrame, 'Last active frame', analysis.attackOffsetFrames + 1, sample.sampleCount);
  if (analysis.isolationVerified !== false || analysis.musicalAcceptance !== 'unreviewed') fail('PCM feature estimates cannot certify isolation or artist acceptance.');
}

/** Pure compiler for server-resolved evidence. This function does not establish
 * ownership, load native code, qualify an engine, or accept client-authored SFZ.
 * It is deliberately a single-source tool, not automatic multisample extraction. */
export function compileSourceSampleDefinition(input) {
  if (input?.renderPreparationPolicy !== undefined || input?.version === PREPARED_SOURCE_PROFILE_VERSION) return compilePreparedSourceSampleDefinition(input);
  if (input?.selectionPolicy === SOURCE_SAMPLE_REVIEW_POLICY || input?.version === SOURCE_SAMPLE_REVIEW_PROFILE_VERSION) return compileSourceSampleReviewDefinition(input);
  const { songId: inputSongId, ownerKeySha256, source: inputSource, sample: inputSample, analysisAsset: inputAnalysisAsset, analysis, mapping: inputMapping } = input;
  let songId = inputSongId, source = inputSource, sample = inputSample, analysisAsset = inputAnalysisAsset, mapping = inputMapping;
  songId = requireUuid(songId, 'songId'); digest(ownerKeySha256, 'Owner scope'); validateSource(source);
  source = clone(source); source.assetId = requireUuid(source.assetId, 'source.assetId');
  for (const key of ['regionId', 'takeId', 'performanceJobId']) if (source[key] !== null) source[key] = requireUuid(source[key], `source.${key}`);
  object(sample, 'Derived sample'); requireUuid(sample.id, 'sample.id'); digest(sample.sha256, 'Derived sample');
  sample = { ...clone(sample), id: requireUuid(sample.id, 'sample.id') };
  integer(sample.byteCount, 'Derived sample bytes', 1, 32 * 1024 * 1024);
  if (sample.sampleRateHz !== source.sampleRateHz || sample.channels !== source.channels) fail('This initial source sampler does not silently downmix or resample its source.');
  integer(sample.sampleCount, 'Derived sample frames', 1, source.endSample - source.startSample);
  object(analysisAsset, 'Analysis receipt'); requireUuid(analysisAsset.id, 'analysisAsset.id'); digest(analysisAsset.sha256, 'Analysis receipt');
  analysisAsset = { ...clone(analysisAsset), id: requireUuid(analysisAsset.id, 'analysisAsset.id') };
  if (analysisAsset.sha256 !== hash(analysis)) fail('The durable analysis receipt differs from the supplied evidence.');
  validateAnalysis(analysis, sample, source);
  mapping = validateSourceSampleMapping(mapping);
  const gated = sample.selection?.algorithmVersion === PITCHED_SOURCE_SELECTION_VERSION;
  if (gated && mapping.kind !== 'pitched') fail('A pitched-gated source cannot replace the complete-tail percussion policy.');
  if (analysis.attackCountEstimate > 1) fail('This selected sound has multiple estimated attacks. Keep the recording and choose a bounded single-event region rather than declaring it an isolated instrument.');
  if (sample.selection && analysis.attackCountEstimate !== 1) fail('The automatically selected sound must retain exactly one measured attack.');
  const samplePath = `samples/${sample.sha256}.wav`;
  const base = `<control>\nhint_ram_based=1\n<global>\nampeg_attack=0\nampeg_release=0.005\n`;
  let sfz, constraints;
  if (mapping.kind === 'pitched') {
    const pitch = analysis.pitch;
    if (pitch?.status === 'estimated') {
      finite(pitch.confidence, 'Pitch-estimate confidence', 0, 1);
      finite(pitch.voicedFraction, 'Pitch-estimate voiced fraction', 0, 1);
      finite(pitch.spreadCents, 'Pitch-estimate spread', 0, 12000);
    }
    if (!pitch || pitch.status !== 'estimated' || pitch.confidence < 0.75 || pitch.voicedFraction < 0.6 || pitch.spreadCents > 45) fail('The selected sound has no sufficiently stable single-pitch estimate for this bounded source sampler. A mixed riff is not an instrument profile.');
    if (sample.selection && (analysis.attackCountEstimate !== 1 || !Number.isFinite(pitch.minimumConfidence) || pitch.minimumConfidence < 0.85
        || pitch.voicedFraction < 0.9 || !Number.isFinite(pitch.maximumDeviationCents) || pitch.maximumDeviationCents > 35))
      fail('The automatic source event no longer meets its conservative whole-event pitch admission.');
    integer(pitch.midiNearest, 'Estimated sample root', 0, 127);
    finite(pitch.cents, 'Estimated tuning offset', -50.01, 50.01);
    for (const note of mapping.supportedMidiNotes) if (Math.abs(note - pitch.midiNearest) > mapping.maxTransposeSemitones) fail('A requested note exceeds the explicitly bounded transposition of this actual sample.');
    const tuneCents = Math.round(-pitch.cents * 1000) / 1000;
    sfz = base + mapping.supportedMidiNotes.map(note => `<region> sample=${samplePath} lokey=${note} hikey=${note} pitch_keycenter=${pitch.midiNearest} tune=${tuneCents} loop_mode=no_loop`).join('\n') + '\n';
    constraints = { kind: 'pitched', supportedMidiNotes: clone(mapping.supportedMidiNotes), rootMidi: pitch.midiNearest, tuneCents,
      maxTransposeSemitones: mapping.maxTransposeSemitones,
      maxNoteDurationByMidi: Object.fromEntries(mapping.supportedMidiNotes.map(note => [String(note), analysis.lastActiveFrame / sample.sampleRateHz / (2 ** ((note - pitch.midiNearest + tuneCents / 100) / 12))])),
      percussionMap: null, percussionMidiMap: null };
  } else {
    sfz = base + `<region> sample=${samplePath} key=${mapping.hitMidi} pitch_keycenter=${mapping.hitMidi} pitch_keytrack=0 loop_mode=one_shot\n`;
    constraints = { kind: 'one_shot', supportedMidiNotes: [], rootMidi: null, tuneCents: 0, maxTransposeSemitones: 0,
      maxNoteDurationByMidi: {}, percussionMap: { [mapping.hitName]: mapping.hitMidi }, percussionMidiMap: { [String(mapping.hitMidi)]: mapping.hitMidi } };
  }
  Object.assign(constraints, { sampleRateHz: sample.sampleRateHz, usableFrames: sample.sampleCount, attackOffsetFrames: analysis.attackOffsetFrames,
    naturalTailFrames: sample.sampleCount - analysis.attackOffsetFrames, noLoop: true, releaseSeconds: mapping.kind === 'pitched' ? 0.005 : null,
    isolationVerified: false, acousticAttackAlignmentVerified: false, musicalAcceptance: 'unreviewed', multisample: false });
  if (gated) {
    Object.assign(constraints, { gateDurationPolicy: PITCHED_SOURCE_GATE_POLICY, releaseGuardFrames: 1,
      lastActiveFrame: analysis.lastActiveFrame, naturalTailFrames: null, capturedTailFrames: sample.sampleCount - analysis.attackOffsetFrames,
      naturalEndingVerified: false });
    constraints.maxNoteDurationByMidi = Object.fromEntries(mapping.supportedMidiNotes.map(note => [String(note),
      Math.min(...renderRates.map(rate => sourceSampleGateFrameLimit(constraints, note, rate).maximumGateFrames / rate))]));
  }
  const sampleManifest = { schemaVersion: 1, scope: SOURCE_SAMPLE_PROFILE_VERSION, files: [{ path: samplePath, bytes: sample.byteCount, sha256: sample.sha256 }] };
  const definition = { version: SOURCE_SAMPLE_PROFILE_VERSION, songId, ownerKeySha256, source: clone(source), sample: clone(sample),
    ...(gated ? { selectionPolicy: PITCHED_SOURCE_SELECTION_VERSION } : {}),
    analysisAsset: clone(analysisAsset), analysis: clone(analysis), mapping, constraints, sfz, sampleManifest,
    states: { sourceIntegrity: 'verified_bytes_and_decoded_bounds', sampleSuitability: 'heuristic_candidate', engineQualification: 'not_checked', musicalAcceptance: 'unreviewed' } };
  return { ...definition, definitionSha256: hash(definition) };
}

export function validateSourceSampleDefinition(definition) {
  object(definition, 'Source sample definition');
  if (![SOURCE_SAMPLE_PROFILE_VERSION, SOURCE_SAMPLE_REVIEW_PROFILE_VERSION, PREPARED_SOURCE_PROFILE_VERSION].includes(definition.version)) fail('Unsupported source-sample definition.');
  const { definitionSha256, ...body } = definition;
  if (definitionSha256 !== hash(body)) fail('The source-sample definition digest changed.');
  const rebuilt = compileSourceSampleDefinition(definition);
  if (stableJson(rebuilt) !== stableJson(definition)) fail('The source-sample mapping or compiler output does not reproduce from its retained evidence.');
  return clone(definition);
}

/** Called in addition to canonical score and engine admission. It cannot make
 * this profile available and never substitutes for runtime qualification. */
export function admitSourceSampleEvents({ definition, part, outputEndFrame = null, endingPolicy = EXACT_PERFORMANCE_ENDING, audioExtent = null }) {
  const verified = validateSourceSampleDefinition(definition), c = verified.constraints;
  if (!part || !Array.isArray(part.events) || !Number.isSafeInteger(part.sampleRateHz)) fail('Use the saved canonical part schedule.');
  if ((c.kind === 'pitched' && part.part?.kind !== 'pitched') || (c.kind === 'one_shot' && part.part?.kind !== 'percussion')) fail('The authored part and selected source sound have different supported kinds.');
  if(endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING){
    validatePerformanceAudioExtent({audioExtent,endingPolicy,sourceRoot:{songEndFrame:part.performanceScope?.endFrame,performanceScope:part.performanceScope},performanceScope:part.performanceScope,
      profileId:audioExtent?.profileId,profileSha256:audioExtent?.profileSha256,definitionSha256:verified.definitionSha256,sampleCount:outputEndFrame});
  }else if(endingPolicy!==EXACT_PERFORMANCE_ENDING||audioExtent!==null)fail('Use an explicit supported source ending and its exact audio extent.');
  const groups = new Map();
  for (const entry of part.events) {
    const e = entry.event;
    if (e?.kind === 'rest') continue;
    if (!e || !Number.isSafeInteger(entry.startFrame) || !Number.isSafeInteger(entry.endFrame) || entry.endFrame <= entry.startFrame) fail('A source-sample event has no positive exact-frame gate.');
    if (c.kind === 'one_shot') {
      if (e.kind !== 'percussion' || (e.hitName != null ? !Object.hasOwn(c.percussionMap, e.hitName) : !Object.hasOwn(c.percussionMidiMap, e.hitMidi))) fail('The written hit has no mapping to this retained sound.');
      if (verified.review || c.renderPreparation) {
        const limit = outputEndFrame ?? part.performanceScope?.endFrame;
        if (!Number.isSafeInteger(limit) || limit < 1) fail('The full recorded hit needs an exact output-frame boundary.');
        const capturedFrames = Math.ceil(verified.sample.sampleCount * part.sampleRateHz / verified.sample.sampleRateHz);
        if (entry.startFrame + capturedFrames > limit) fail('The full recorded hit outlasts this written passage. Preserve the notes and choose a shorter sound or explicitly extend the ending.');
      }
      continue;
    }
    if (!['note', 'chord'].includes(e.kind)) fail('This source profile can only perform written pitched notes.');
    const pitches = e.kind === 'note' ? [e.midi] : e.pitchesMidi;
    if (!Array.isArray(pitches) || pitches.some(note => !c.supportedMidiNotes.includes(note))) fail('A written pitch is outside this source profile’s exact declared notes.');
    const key = e.tieGroupId ? `tie:${e.tieGroupId}` : `event:${e.id}`;
    const prior = groups.get(key);
    const startFrame = Math.min(prior?.startFrame ?? entry.startFrame, entry.startFrame), endFrame = Math.max(prior?.endFrame ?? entry.endFrame, entry.endFrame);
    groups.set(key, { startFrame, endFrame, pitches: [...new Set([...(prior?.pitches ?? []), ...pitches])] });
  }
  for (const gate of groups.values()) for (const note of gate.pitches) {
    if (verified.review) {
      const boundary = outputEndFrame ?? part.performanceScope?.endFrame;
      if (!Number.isSafeInteger(boundary) || gate.endFrame + Math.ceil(c.releaseSeconds * part.sampleRateHz) > boundary)
        fail('The sound’s release crosses the exact written ending. Preserve the notes and explicitly leave ending room; no cutoff was authorized by the preview.');
    }
    const minimum = sourceMinimumBodyGateFrames(c, note, part.sampleRateHz);
    if (minimum !== null && gate.endFrame - gate.startFrame < minimum) throw new HttpError(409, 'source_sample_gate_inaudible', 'This chosen sound reaches its measured body after the written note ends. Keep the notes and choose a faster-attack source or a deliberately selected region; the attack and score were not cut or rewritten.', { requiredGateFrames: minimum, writtenGateFrames: gate.endFrame - gate.startFrame, sampleRateHz: part.sampleRateHz, midi: note, preparationSha256: c.renderPreparation.preparationSha256 });
    const limit = sourceSampleGateFrameLimit(c, note, part.sampleRateHz);
    if (limit && gate.endFrame - gate.startFrame > limit.maximumGateFrames) fail('The written gate and its release reach the captured source EOF after transposition. Preserve the note and choose a longer sound.');
    if ((gate.endFrame - gate.startFrame) / part.sampleRateHz > c.maxNoteDurationByMidi[String(note)]) fail('A written sustained gate outlasts this actual no-loop sample. Preserve the note and choose a longer sound; no sustain loop was invented.');
  }
  return { definitionSha256: verified.definitionSha256, sourceAssetId: verified.source.assetId, sampleAssetId: verified.sample.id,
    admission: verified.review ? 'bounded_review_source_events' : 'bounded_source_events', noLoop: true, musicalAcceptance: 'unreviewed', isolationVerified: false,
    ...(audioExtent ? { endingPolicy, audioExtentSha256:audioExtent.extentSha256, scoreEndFrame:audioExtent.scoreEndFrame, outputEndFrame:audioExtent.outputEndFrame } : {}),
    ...(verified.review ? { sourceReviewState: 'review_required', previewAuthoritySha256: verified.review.authority.authoritySha256, rootHypothesisSha256: hash(verified.review.rootHypothesis) } : {}) };
}

export function assertSourceSampleScope(definition, { songId, ownerKeySha256, definitionSha256 }) {
  const checked = validateSourceSampleDefinition(definition);
  if (!same(checked.songId, songId) || checked.ownerKeySha256 !== ownerKeySha256 || (definitionSha256 !== undefined && checked.definitionSha256 !== definitionSha256)) fail('The source sound belongs to another owner, Song, or immutable definition.');
  return checked;
}

/** A scoped request to hear an uncertain source, never an assertion of suitability. */
export function validateSourceSampleReviewAuthority(value) {
  object(value, 'Source preview authority');
  const keys = ['version', 'actionId', 'stepId', 'requestId', 'previewId', 'baseRevisionId',
    'sourceDocumentSha256', 'sourceSha256', 'mappingSha256', 'ownerKeySha256', 'purpose', 'authoritySha256',
    ...(value.version === 'source-sample-preview-authority-v2' ? ['renderPreparationPolicy'] : [])];
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))
      || !['source-sample-preview-authority-v1', 'source-sample-preview-authority-v2'].includes(value.version)
      || value.version === 'source-sample-preview-authority-v2' && ![null, SOURCE_RENDER_PREPARATION_POLICY].includes(value.renderPreparationPolicy) || value.purpose !== 'preview_only'
      || typeof value.stepId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value.stepId))
    fail('Use the exact explicit source-preview authority.');
  for (const field of ['actionId', 'requestId', 'previewId', 'baseRevisionId'])
    requireUuid(value[field], `reviewAuthority.${field}`); // Validate identity; preserve the exact hash-bound spelling.
  for (const field of ['sourceDocumentSha256', 'sourceSha256', 'mappingSha256', 'ownerKeySha256', 'authoritySha256']) digest(value[field], field);
  const { authoritySha256, ...body } = value;
  if (hash(body) !== authoritySha256) fail('Source preview authority changed.');
  return clone(value);
}

function validateReviewAnalysis(analysis, sample, source, kind) {
  object(analysis, 'Source review observations');
  if (analysis.version !== SOURCE_SAMPLE_REVIEW_ANALYSIS_VERSION || analysis.status !== 'analysis_uncertain' || analysis.kind !== kind
      || analysis.analysisInputSha256 !== sample.sha256 || analysis.decodedInputSha256 !== sample.sha256
      || analysis.sampleRateHz !== sample.sampleRateHz || analysis.channels !== sample.channels
      || analysis.sampleCount !== sample.sampleCount || analysis.selectedFrameCount !== sample.sampleCount
      || sample.sampleCount !== source.endSample - source.startSample || analysis.trimStartFrame !== 0
      || analysis.attackOffsetFrames !== 0 || analysis.attackOffsetMeaning !== 'unchanged_selected_playback_origin_not_acoustic_attack'
      || analysis.isolationVerified !== false || analysis.acousticAttackAlignmentVerified !== false
      || analysis.musicalAcceptance !== 'unreviewed' || analysis.naturalEndingVerified !== false
      || sample.selection !== undefined || analysis.selectionEvidence !== undefined)
    fail('An uncertain-source audition must preserve the complete selected PCM and its honest observation state.');
  digest(analysis.algorithmSha256, 'Observation algorithm');
  finite(analysis.peak, 'Source peak', 0, 1.0001); finite(analysis.rms, 'Source RMS', 0, 1.0001);
  if (analysis.peak <= 0 || analysis.rms < 0.00001) fail('The selected source is silent or too close to digital silence.');
  integer(analysis.lastActiveFrame, 'Observed active end', 1, sample.sampleCount);
  integer(analysis.firstActiveFrame, 'Observed active start', 0, analysis.lastActiveFrame - 1);
  if (analysis.library?.name !== 'librosa' || analysis.library.version !== '1.0.0') fail('The source review needs its pinned library identity.');
  const rate = sample.sampleRateHz, hop = Math.floor((rate + 50) / 100), frame = Math.max(1024, 2 ** Math.ceil(Math.log2(2.5 * rate / 32)));
  const expected = { fmin: 32, fmax: 2000, sr: rate, frame_length: frame, hop_length: hop, n_thresholds: 100,
    beta_parameters: [2, 18], boltzmann_parameter: 2, resolution: .1, max_transition_rate: 35.92,
    switch_prob: .01, no_trough_prob: .01, center: false, pad_mode: 'constant', transition_min_prob: .0001,
    fill_na: 'NaN serialized as null' };
  if (stableJson(analysis.parameters?.pyin) !== stableJson(expected)) fail('The review must retain full-range observations without a requested-root constraint.');
  const channels = analysis.observations?.channels, values = [];
  if (!Array.isArray(channels) || channels.length !== sample.channels) fail('Retain the observations for every original source channel.');
  const count = kind !== 'pitched' || sample.sampleCount < frame ? 0 : 1 + Math.floor((sample.sampleCount - frame) / hop);
  for (let channel = 0; channel < channels.length; channel++) {
    const observed = channels[channel];
    if (observed.channelIndex !== channel || !Array.isArray(observed.pitchFrames) || observed.pitchFrames.length !== count)
      fail('Source pitch observations have changed their complete frame coverage.');
    for (let i = 0; i < count; i++) {
      const row = observed.pitchFrames[i];
      if (!Array.isArray(row) || row.length !== 6 || row[0] !== i * hop || row[1] !== i * hop + frame || typeof row[4] !== 'boolean')
        fail('Source pitch observations have invalid exact frame bounds.');
      finite(row[5], 'Frame voicing probability', 0, 1);
      if (row[4]) {
        finite(row[2], 'Observed F0', 31, 2100); finite(row[3], 'Observed MIDI', 0, 127);
        if (Math.abs(row[3] - (69 + 12 * Math.log2(row[2] / 440))) > 1e-8) fail('Observed pitch was altered or octave-folded.');
        values.push(row[3]);
      } else if (row[2] !== null || row[3] !== null) fail('Unvoiced observations cannot masquerade as measured pitches.');
    }
  }
  const root = analysis.rootHypothesis;
  const rms = analysis.observations?.rmsEnvelope, quiet = analysis.quietClosure;
  if (!Array.isArray(rms) || rms.length !== Math.ceil(sample.sampleCount / hop)) fail('The complete quiet-tail observation is missing.');
  let maximum = 0;
  for (let i = 0; i < rms.length; i++) {
    const row = rms[i];
    if (!Array.isArray(row) || row.length !== 3 || row[0] !== i * hop || row[1] !== Math.min(sample.sampleCount, (i + 1) * hop)) fail('Quiet-tail frames changed.');
    finite(row[2], 'Block RMS', 0, 1.0001); maximum = Math.max(maximum, row[2]);
  }
  const threshold = Math.max(2 / 32768, maximum * .01); let quietFrames = 0;
  for (let i = rms.length - 1; i >= 0 && rms[i][2] <= threshold; i--) quietFrames += rms[i][1] - rms[i][0];
  if (quiet?.hopFrames !== hop || quiet.minimumQuietFrames !== 8 * hop || quiet.threshold !== threshold
      || quiet.quietFramesAtEnd !== quietFrames || quiet.complete !== (quietFrames >= 8 * hop)) fail('Quiet-tail observations are inconsistent.');
  if (kind === 'one_shot') {
    if (root !== null) fail('A one-shot review cannot invent a pitched root.');
    return null;
  }
  if (!values.length || !root) fail('The source has no detected pitch hypothesis for this audition. Choose a pitched source or review a selected region.');
  finite(root.hz, 'Hypothesized frequency', 31, 2100);
  finite(root.cents, 'Hypothesized tuning', -50.01, 50.01);
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2), median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  if (root.method !== 'librosa_pyin_v1' || root.aggregation !== 'median_all_voiced_frames_all_channels'
      || root.confirmed !== false || root.midiNearest !== Math.floor(median + .5)
      || Math.abs(root.cents - (median - root.midiNearest) * 100) > 1e-8
      || Math.abs(root.hz - 440 * 2 ** ((median - 69) / 12)) > 1e-8)
    fail('The audition root must remain the explicit, unconfirmed hypothesis from the full measured track.');
  return root;
}

function compileSourceSampleReviewDefinition(input) {
  const songId = requireUuid(input.songId, 'songId'), ownerKeySha256 = digest(input.ownerKeySha256, 'Owner scope');
  const source = clone(validateSource(input.source)), sample = clone(input.sample), analysis = clone(input.analysis);
  object(sample, 'Full selected source sample'); requireUuid(sample.id, 'sample.id'); digest(sample.sha256, 'Sample');
  integer(sample.byteCount, 'Sample bytes', 1, 32 * 1024 * 1024);
  integer(sample.sampleCount, 'Sample frames', 1, source.endSample - source.startSample);
  if (sample.sampleRateHz !== source.sampleRateHz || sample.channels !== source.channels) fail('Review cannot silently resample or downmix the chosen source.');
  const analysisAsset = clone(input.analysisAsset);
  object(analysisAsset, 'Review evidence asset'); requireUuid(analysisAsset.id, 'analysisAsset.id');
  if (digest(analysisAsset.sha256, 'Review evidence') !== hash(analysis)) fail('Review observations differ from their exact immutable asset.');
  const mapping = validateSourceSampleMapping(input.mapping);
  const authority = validateSourceSampleReviewAuthority(input.reviewAuthority ?? input.review?.authority);
  if (authority.ownerKeySha256 !== ownerKeySha256 || authority.sourceSha256 !== hash(source) || authority.mappingSha256 !== hash(mapping))
    fail('The preview authority differs from this exact owner, selected source or mapping.');
  const root = validateReviewAnalysis(analysis, sample, source, mapping.kind);
  const pitched = mapping.kind === 'pitched';
  if (pitched) { integer(root.midiNearest, 'Hypothesized sample root', 0, 127); finite(root.cents, 'Hypothesized tuning', -50.01, 50.01); }
  for (const midi of mapping.supportedMidiNotes ?? []) if (Math.abs(midi - root.midiNearest) > mapping.maxTransposeSemitones)
    fail('The planned note exceeds this audition’s bounded transposition from the detected root hypothesis.');
  const rootHypothesis = pitched ? { ...clone(root), analysisAssetId: analysisAsset.id, analysisSha256: analysisAsset.sha256 } : null;
  const review = { state: 'review_required', authority, rootHypothesis, analysisAsset: clone(analysisAsset) };
  const tuneCents = pitched ? Math.round(-root.cents * 1000) / 1000 : 0;
  const constraints = { kind: mapping.kind, supportedMidiNotes: pitched ? clone(mapping.supportedMidiNotes) : [], rootMidi: pitched ? root.midiNearest : null, tuneCents,
    maxTransposeSemitones: pitched ? mapping.maxTransposeSemitones : 0, maxNoteDurationByMidi: {},
    percussionMap: pitched ? null : { [mapping.hitName]: mapping.hitMidi }, percussionMidiMap: pitched ? null : { [String(mapping.hitMidi)]: mapping.hitMidi },
    sampleRateHz: sample.sampleRateHz, usableFrames: sample.sampleCount, attackOffsetFrames: 0,
    playbackOriginFrames: 0, observedActiveStartFrame: analysis.firstActiveFrame, lastActiveFrame: analysis.lastActiveFrame,
    naturalTailFrames: null, capturedTailFrames: sample.sampleCount, naturalEndingVerified: false,
    noLoop: true, releaseSeconds: pitched ? .005 : null,
    ...(pitched ? { gateDurationPolicy: PITCHED_SOURCE_GATE_POLICY, releaseGuardFrames: 1, minimumEndingRestSeconds: .005 } : { observedQuietTailFrames: analysis.quietClosure.quietFramesAtEnd, quietBoundaryObserved: analysis.quietClosure.complete,
      oneShotPlaybackPolicy: 'full_captured_sample_v1', minimumEndingRestSeconds: sample.sampleCount / sample.sampleRateHz }),
    isolationVerified: false, acousticAttackAlignmentVerified: false, musicalAcceptance: 'unreviewed', multisample: false,
    pitchMappingVerified: false, measuredStableSustainFrames: null, sourceReviewState: 'review_required' };
  if (pitched) constraints.maxNoteDurationByMidi = Object.fromEntries(mapping.supportedMidiNotes.map(midi => [String(midi),
    Math.min(...renderRates.map(rate => sourceSampleGateFrameLimit(constraints, midi, rate).maximumGateFrames / rate))]));
  const samplePath = `samples/${sample.sha256}.wav`;
  const sfz = '<control>\nhint_ram_based=1\n<global>\nampeg_attack=0\nampeg_release=0.005\n'
    + (pitched ? mapping.supportedMidiNotes.map(midi => `<region> sample=${samplePath} lokey=${midi} hikey=${midi} pitch_keycenter=${root.midiNearest} tune=${tuneCents} loop_mode=no_loop`).join('\n')
      : `<region> sample=${samplePath} key=${mapping.hitMidi} pitch_keycenter=${mapping.hitMidi} pitch_keytrack=0 loop_mode=one_shot`) + '\n';
  const sampleManifest = { schemaVersion: 1, scope: SOURCE_SAMPLE_REVIEW_PROFILE_VERSION,
    files: [{ path: samplePath, bytes: sample.byteCount, sha256: sample.sha256 }] };
  const body = { version: SOURCE_SAMPLE_REVIEW_PROFILE_VERSION, songId, ownerKeySha256, source, sample,
    selectionPolicy: SOURCE_SAMPLE_REVIEW_POLICY, analysisAsset, analysis, mapping, review, constraints, sfz, sampleManifest,
    states: { sourceIntegrity: 'verified_bytes_and_decoded_bounds', sampleSuitability: 'review_required',
      engineQualification: 'not_checked', musicalAcceptance: 'unreviewed' } };
  return { ...body, definitionSha256: hash(body) };
}

/** Versioned playback preparation wraps the unchanged historical compiler.
 * Same source/sample PCM, mapping and notes; one disclosed SFZ gain only. */
function compilePreparedSourceSampleDefinition(input) {
  if (input.renderPreparationPolicy !== SOURCE_RENDER_PREPARATION_POLICY) fail('Choose an explicit versioned source playback preparation.');
  const baseVersion = input.selectionPolicy === SOURCE_SAMPLE_REVIEW_POLICY ? SOURCE_SAMPLE_REVIEW_PROFILE_VERSION : SOURCE_SAMPLE_PROFILE_VERSION;
  if (input.baseProfileVersion !== undefined && input.baseProfileVersion !== baseVersion) fail('The original source profile policy changed.');
  if (baseVersion === SOURCE_SAMPLE_REVIEW_PROFILE_VERSION && (input.reviewAuthority ?? input.review?.authority)?.renderPreparationPolicy !== SOURCE_RENDER_PREPARATION_POLICY) fail('Prepared review playback needs its exact versioned preview authority.');
  const original = { ...input, version: baseVersion };
  delete original.renderPreparationPolicy; delete original.baseProfileVersion; delete original.preparation;
  const base = compileSourceSampleDefinition(original);
  const preparation = deriveSourceRenderPreparation(base);
  const { definitionSha256, ...body } = base;
  body.version = PREPARED_SOURCE_PROFILE_VERSION; body.baseProfileVersion = baseVersion;
  body.renderPreparationPolicy = SOURCE_RENDER_PREPARATION_POLICY; body.preparation = preparation;
  body.sfz = base.sfz.replace('<global>\n', `<global>\nvolume=${preparation.gainDb}\n`);
  body.constraints = { ...base.constraints, renderPreparation: preparation };
  if (base.constraints.kind === 'pitched') {
    body.constraints.minimumBodyGateSecondsByMidi = Object.fromEntries(base.constraints.supportedMidiNotes.map(midi => [String(midi),
      Math.max(...renderRates.map(rate => sourceMinimumBodyGateFrames(body.constraints, midi, rate) / rate))]));
  }
  return { ...body, definitionSha256: hash(body) };
}
