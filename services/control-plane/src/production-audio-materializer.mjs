import { HttpError, stableJson, stableUuid } from './domain.mjs';
import { exactDecodedAudioSampleCount, getAsset, getSongTakeAudioSource } from './repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';
import { conversationAudioKeepIdentity } from './conversation-audio-keep.mjs';
import { audioDurationBoundary, observeDurationBoundaryEstimate } from './conversation-audio-duration.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';

const conflict = (code, message) => { throw new HttpError(409, code, message); };
const sameId = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;

/** Verify the exact existing durable child output, then add it to a staged Song.
 * This performs no Keep, append, registration, upload or generation. The parent
 * graph publishes the complete required closure using the canonical writer.
 * Keep these ownership/range checks aligned with conversation-audio-keep.
 */
export async function materializeProductionAudioChild(input, dependencies = {}) {
  const deps = { getAsset, getSongTakeAudioSource, getSongAudioRegionSource, ...dependencies };
  if (input.action.planScope) conflict('production_stage_plan_scope_unavailable', 'Keep this occurrence-bound audition through its exact Plan action. Mixed edits cannot silently rebind its selected section.');
  const expected = conversationAudioKeepIdentity(input), { songId, baseRevisionId } = expected;
  const asset = await deps.getAsset(expected.assetId);
  const sampleRateHz = Number(asset?.sampleRateHz);
  const stem = expected.sourceKind === 'estimated_stem' ? await deps.getSongAudioRegionSource(songId, expected.assetId) : null;
  const decodedSampleCount = stem ? Number(stem.sampleCount) : exactDecodedAudioSampleCount(asset?.metadata, sampleRateHz);
  if (expected.sourceKind === 'estimated_stem' && (!stem || stem.role !== 'estimated_stem' || stem.asset?.sha256 !== expected.sha256
      || stem.decodeSampleRateHz !== sampleRateHz || !Number.isSafeInteger(decodedSampleCount) || decodedSampleCount < 1
      || !sameId(asset?.provenance?.songId, songId) || !sameId(asset?.provenance?.sourceAssetId, expected.sourceAssetId)
      || !sameId(asset?.provenance?.jobId, expected.separationJobId))) conflict('conversation_audio_source_changed', 'The estimated stem must retain its exact same-Song source, separation and decoded frame evidence.');
  if (!asset || !sameId(asset.id, expected.assetId) || sha256(asset.sha256) !== expected.sha256
      || !['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'].includes(String(asset.contentType).toLowerCase())
      || asset.metadata?.role !== (expected.sourceKind === 'estimated_stem' ? 'estimated_stem' : 'generated_audio') || decodedSampleCount === null
      || !Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768000
      || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1
      || !Number.isSafeInteger(Number(asset.channels)) || Number(asset.channels) < 1) {
    conflict('conversation_audio_source_changed', 'The candidate needs its exact saved generated WAV and verified decoded frame count.');
  }
  const verified = { sampleRateHz, decodedSampleCount, byteCount: asset.byteCount, channels: Number(asset.channels) };
  if (audioDurationBoundary(input.action, verified)?.exceeded) conflict('conversation_audio_duration_exceeded', 'The raw candidate exceeds the requested maximum. Continue the saved action to create its bounded derivative before Keep.');
  if (expected.sourceKind === 'duration_bounded_derivative') {
    const boundary = input.output.durationBoundary, parent = boundary?.parent;
    const savedParent = parent && await deps.getSongAudioRegionSource(songId, parent.assetId);
    if (!boundary || boundary.actionId !== input.action.id || boundary.songId !== songId
        || boundary.baseRevisionId !== baseRevisionId || boundary.sourceDocumentSha256 !== input.action.sourceDocumentSha256
        || asset.provenance?.source !== 'requested-duration-boundary-v1'
        || asset.provenance.requestSha256 !== expected.durationBoundarySha256
        || !sameId(asset.provenance.parentAssetId, parent?.assetId) || asset.provenance.parentSha256 !== parent?.sha256
        || savedParent?.asset?.sha256 !== parent?.sha256 || savedParent?.sampleCount !== parent?.decodedSampleCount
        || boundary.boundary.maximumFrames !== decodedSampleCount || boundary.boundary.sampleRateHz !== sampleRateHz
        || boundary.parent.estimated !== expected.estimated || asset.metadata?.estimated !== expected.estimated) {
      conflict('conversation_audio_duration_provenance_changed', 'The bounded candidate must retain its exact request, raw parent, estimated-source category and frame receipt.');
    }
    const registered = await observeDurationBoundaryEstimate(input.action, { status: 'succeeded', output: input.output }, deps);
    if (!registered.output) conflict('conversation_audio_estimate_registration_required', 'Continue the saved child action to finish its exact estimated-source registration before Keep.');
  }
  for (const [key, value] of Object.entries(verified)) {
    if (input.output[key] !== undefined && input.output[key] !== value) {
      conflict('conversation_audio_source_changed', `The saved candidate ${key} no longer matches its audio asset.`);
    }
  }
  for (const takeId of expected.takeIds) {
    const take = await deps.getSongTakeAudioSource(songId, takeId);
    if (!take || !sameId(take.takeId, takeId) || !sameId(take.asset?.id, expected.assetId)
        || sha256(take.asset?.sha256) !== expected.sha256
        || exactDecodedAudioSampleCount(take.asset?.metadata, take.asset?.sampleRateHz) !== decodedSampleCount
        || Number(take.asset.sampleRateHz) !== sampleRateHz) {
      conflict('conversation_audio_take_changed', 'The saved take must resolve to this exact generated audio in the same Song.');
    }
  }

  const before = validateSongPlanDocument(input.document), document = structuredClone(before);
  document.arrangement ??= { schemaVersion: 1, id: stableUuid(`conversation-audio-arrangement:v1:${songId}`), renderSampleRateHz: sampleRateHz,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960,
      tempoMap: expected.tempoBpm === null ? [] : [{ tick: 0, bpm: expected.tempoBpm }], meterMap: [], alignmentState: 'planned' }, tracks: [], clips: [] };
  const arrangement = document.arrangement;
  const track = { id: expected.trackId, name: expected.label, kind: expected.sourceKind === 'estimated_stem' || expected.estimated ? 'estimated_stem' : 'native_track', role: expected.requestedRole,
    muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
  const clip = { id: expected.clipId, trackId: expected.trackId,
    source: { assetId: expected.assetId, sha256: expected.sha256, ...(expected.takeIds.length ? { takeId: expected.takeIds[0] } : {}), sampleRateHz, startSample: 0, endSample: decodedSampleCount },
    timelineStartFrame: Math.round(expected.timelineStartSeconds * arrangement.renderSampleRateHz),
    muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: ['source'] };
  const priorTrack = arrangement.tracks.find(item => sameId(item.id, track.id));
  const priorClip = arrangement.clips.find(item => sameId(item.id, clip.id));
  if (priorTrack || priorClip) {
    const matches = stableJson(priorTrack ?? null) === stableJson(track) && stableJson(priorClip ?? null) === stableJson(clip);
    conflict(matches ? 'conversation_audio_keep_receipt_missing' : 'conversation_audio_keep_identity_conflict',
      matches ? 'This exact part is already present without its Keep receipt. Recover its saved action; it cannot be added twice.'
        : 'This action identity already belongs to a different saved track or clip.');
  }
  arrangement.tracks.push(track);
  arrangement.clips.push(clip);
  supersedeAppliedProduction(before, document, { baseRevisionId });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  const candidate = validateSongPlanDocument(document);
  assertSongRevisionPreservation(before, candidate);
  return { document: candidate, asset: { assetId: expected.assetId, sha256: expected.sha256,
    takeIds: expected.takeIds, ...verified, ...(expected.sourceKind ? { sourceKind: expected.sourceKind,
      sourceAssetId: expected.sourceAssetId, separationJobId: expected.separationJobId } : {}) },
    trackId: expected.trackId, clipId: expected.clipId };
}
