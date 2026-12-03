import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const AUDIO_TRANSFORM_VERSION = 'serviceroad.ffmpeg-rubberband.offline.v1';
export const AUDIO_TRANSFORM_LIMITS = Object.freeze({ maxSources: 4, maxSourceSeconds: 30, maxInputBytes: 64 * 1024 * 1024, maxOutputBytes: 128 * 1024 * 1024, timeoutMs: 120000 });
export const audioTransformHash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(400, 'invalid_audio_transform', message); };
const fields = (value, names, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !names.includes(key))) fail(`Invalid ${label} fields.`);
};
function ratio(value, label) {
  fields(value, ['numerator', 'denominator'], label);
  if (![value.numerator, value.denominator].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 1000000)
      || value.numerator / value.denominator < 0.5 || value.numerator / value.denominator > 2) fail(`${label} must be an exact positive ratio between 1/2 and 2.`);
  return { numerator: value.numerator, denominator: value.denominator };
}
export function validateAudioTransformRequest(value) {
  fields(value, ['schemaVersion', 'baseRevisionId', 'sources', 'pitchRatio', 'durationRatio', 'formantMode', 'linkedPolicy'], 'transform');
  if (value.schemaVersion !== 1) fail('Use transform schema version 1.');
  const baseRevisionId = requireUuid(value.baseRevisionId, 'baseRevisionId');
  if (!Array.isArray(value.sources) || value.sources.length < 1 || value.sources.length > AUDIO_TRANSFORM_LIMITS.maxSources) fail('Choose one to four aligned sources.');
  const seen = new Set();
  const sources = value.sources.map(source => {
    fields(source, ['assetId', 'sha256', 'startFrame', 'endFrame', 'sampleRateHz'], 'source');
    const assetId = requireUuid(source.assetId, 'assetId');
    if (seen.has(assetId)) fail('A linked group cannot contain the same source twice.'); seen.add(assetId);
    if (!/^[a-f0-9]{64}$/.test(source.sha256 ?? '') || ![44100, 48000].includes(source.sampleRateHz)
        || !Number.isSafeInteger(source.startFrame) || source.startFrame < 0 || !Number.isSafeInteger(source.endFrame) || source.endFrame <= source.startFrame
        || source.endFrame - source.startFrame > source.sampleRateHz * AUDIO_TRANSFORM_LIMITS.maxSourceSeconds
        || source.endFrame - source.startFrame < source.sampleRateHz / 2) fail('Choose a half-open, measured 0.5–30 second source range at 44.1 or 48 kHz.');
    return { assetId, sha256: source.sha256, startFrame: source.startFrame, endFrame: source.endFrame, sampleRateHz: source.sampleRateHz };
  });
  if (sources.some(source => source.sampleRateHz !== sources[0].sampleRateHz || source.startFrame !== sources[0].startFrame || source.endFrame !== sources[0].endFrame)) fail('Linked sources must share exact source-rate start and end anchors.');
  if (value.linkedPolicy !== 'joint_channels_shared_map') fail('Use the joint channel shared map policy.');
  if (!['preserved', 'shifted'].includes(value.formantMode)) fail('Only pitch-coupled formant preservation or shifting is supported; independent formant shifts are unavailable.');
  return { schemaVersion: 1, baseRevisionId, sources, pitchRatio: ratio(value.pitchRatio, 'pitchRatio'), durationRatio: ratio(value.durationRatio, 'durationRatio'), formantMode: value.formantMode, linkedPolicy: value.linkedPolicy };
}

export function audioTransformCapabilities({ available = false, diagnostic = null, runtime = null } = {}) {
  return { available, diagnostic, runtime, version: AUDIO_TRANSFORM_VERSION, execution: 'local_deterministic_dsp', limits: AUDIO_TRANSFORM_LIMITS,
    independentPitchAndTime: true, formantModes: ['preserved', 'shifted'], independentFormantShift: false,
    transientQuantization: false, variableWarpMap: false, symbolicTransposition: false, tempoMapEdit: false,
    continuation: false, styleReinterpretation: false, neuralReplacement: false, musicalListeningQualified: false,
    sourcePreserved: true, linkedPolicy: 'joint_channels_shared_map', phaseCoherenceGuaranteed: false };
}

// Provenance categories are evidence, never a request to relabel estimated audio.
export function sourceAudioCategory(source, asset) {
  if (source?.role === 'estimated_stem') return 'estimated_separated_source';
  if (asset?.metadata?.kind === 'part_performance') return 'independently_rendered_part';
  if (asset?.provenance?.source === 'workstation_audio_upload') return 'uploaded_audio';
  return 'unclassified_saved_audio';
}

export function assertTransformSourceSnapshot(request, snapshots, document) {
  if (snapshots.length !== request.sources.length) fail('Every source requires a same-Song decoded snapshot.');
  for (let i = 0; i < snapshots.length; i++) {
    const { asset, source } = snapshots[i], selected = request.sources[i];
    if (!asset || !source || asset.id?.toLowerCase() !== selected.assetId || asset.sha256 !== selected.sha256
        || source.decodeSampleRateHz !== selected.sampleRateHz || source.sampleCount < selected.endFrame
        || !Number.isSafeInteger(source.sampleCount) || ![1, 2].includes(asset.channels)
        || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > AUDIO_TRANSFORM_LIMITS.maxInputBytes) {
      throw new HttpError(409, 'audio_transform_source_changed', 'The selected source identity, ownership, decoded range, or supported channel format changed.');
    }
    // Creating an alternate is safe; replacing a protected placement is not. This
    // conservative admission blocks any selected audio used by a locked clip.
    const clips = document?.arrangement?.clips ?? [];
    if (clips.some(clip => clip.source?.assetId?.toLowerCase() === selected.assetId && (clip.locks?.some(lock => lock === 'source' || lock.startsWith('source.') || lock === 'timelineStartFrame') || clip.recordingProtection === 'exact_master_pcm'))) {
      throw new HttpError(409, 'audio_transform_protected', 'Unlock the protected source placement in a separate Song edit before transforming it.');
    }
  }
  return snapshots.map(({ asset, source }, index) => ({ ...request.sources[index], decodedFrameCount: source.sampleCount, channels: asset.channels, category: sourceAudioCategory(source, asset) }));
}
