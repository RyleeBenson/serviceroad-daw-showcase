import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { arrangementClipDurationFrames } from './arrangement.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

/** Pure placement proof, never an ownership lookup or arrangement mutation.
 * The caller supplies the exact same-Song source snapshot already checked by
 * source registration and the source/region resolver. No generated prefix is
 * placed. An unplaced source needs an explicit additive placement through the existing
 * arrangement writer; this result does not prevent generation.
 * Arrangement v1 permits playbackRate=1 only; preserve its absolute-endpoint
 * frame conversion rather than introducing a different timing clock here. */
export function resolveContinuationPlacement({ songId, revision, source, selectedClipId = null }) {
  songId = requireUuid(songId, 'songId');
  const baseRevisionId = requireUuid(revision?.id, 'baseRevisionId');
  if (!source || !same(source.songId, songId) || revision.songId != null && !same(revision.songId, songId))
    fail('continuation_source_song_changed', 'The continuation source and revision must belong to the same saved Song.');
  const assetId = requireUuid(source.assetId, 'sourceAssetId');
  const regionId = source.regionId == null ? null : requireUuid(source.regionId, 'sourceRegionId');
  const takeId = source.takeId == null ? null : requireUuid(source.takeId, 'takeId');
  if (!/^[a-f0-9]{64}$/.test(source.sha256 ?? '') || !integer(source.sampleRateHz, 8000) || source.sampleRateHz > 768000
      || !integer(source.startSample) || !integer(source.endSample, source.startSample + 1)
      || source.sampleCount != null && (!integer(source.sampleCount, 1) || source.endSample > source.sampleCount))
    fail('continuation_source_range_changed', 'Continuation requires the exact saved hash and decoded selected sample interval.');
  if (!revision.document || typeof revision.document !== 'object' || Array.isArray(revision.document))
    fail('continuation_revision_missing', 'The exact source Song document is required before continuation placement.');
  const selection = { songId, assetId, sha256: source.sha256, startSample: source.startSample, endSample: source.endSample,
    sampleRateHz: source.sampleRateHz, regionId, takeId };
  const base = { version: 'continuation-placement-v1', songId, baseRevisionId, sourceDocumentSha256: hash(revision.document),
    source: selection, sourceSelectionSha256: hash(selection), sourcePreserved: true, acousticSeamVerified: false };
  const arrangement = revision.document.arrangement;
  const selected = selectedClipId == null ? null : requireUuid(selectedClipId, 'selectedClipId');
  const clips = arrangement?.clips ?? [];
  if (!Array.isArray(clips) || arrangement && (!integer(arrangement.renderSampleRateHz, 8000) || arrangement.renderSampleRateHz > 768000))
    fail('continuation_arrangement_changed', 'The saved arrangement has no valid exact frame clock.');
  const exact = clip => same(clip.source?.assetId, assetId) && clip.source.sha256 === source.sha256
    && clip.source.startSample === source.startSample && clip.source.endSample === source.endSample
    && clip.source.sampleRateHz === source.sampleRateHz
    // The source resolver authenticates the requested region. Distinct saved
    // region aliases may describe the same exact PCM interval, so they do not
    // make an already placed original into an unplaced recording.
    && (!takeId || same(clip.source.takeId, takeId));
  let candidates;
  if (selected) {
    const clip = clips.find(item => same(item.id, selected));
    if (!clip || !exact(clip)) fail('continuation_anchor_changed', 'The selected clip no longer contains this exact saved source interval.');
    candidates = [clip];
  } else candidates = clips.filter(exact);
  if (!candidates.length) return { ...base, status: 'anchor_required',
    reason: 'The unplaced original selection and its extension need one explicit additive placement; generation can retain this proposal without changing the Song.',
    requiredOperation: 'arrange_recording', command: 'place', existingRecordingChanged: false };
  if (candidates.length > 1) return { ...base, status: 'ambiguous',
    reason: 'This exact recording selection has multiple saved placements. Choose the intended clip endpoint.',
    candidateClipIds: candidates.map(item => requireUuid(item.id, 'clipId')).sort(), existingRecordingChanged: false };
  const clip = candidates[0], track = arrangement.tracks?.find(item => same(item.id, clip.trackId));
  if (!track || !integer(clip.timelineStartFrame) || clip.playbackRate !== 1)
    fail('continuation_anchor_changed', 'Continuation requires an exact saved clip at normal playback rate; retiming needs a separate derivative.');
  const durationFrames = arrangementClipDurationFrames(clip, arrangement.renderSampleRateHz);
  const timelineStartFrame = clip.timelineStartFrame + durationFrames;
  if (!integer(durationFrames, 1) || !integer(timelineStartFrame) || timelineStartFrame >= arrangement.renderSampleRateHz * 86400)
    fail('continuation_anchor_out_of_range', 'The source clip endpoint exceeds the existing arrangement frame limits.');
  const body = { ...base, status: 'ready', clipId: requireUuid(clip.id, 'clipId'), trackId: requireUuid(clip.trackId, 'trackId'),
    sourceClipSha256: hash(clip), sourceTrackSha256: hash(track), renderSampleRateHz: arrangement.renderSampleRateHz,
    timelineStartFrame, timelineStartSeconds: timelineStartFrame / arrangement.renderSampleRateHz,
    sourceTimelineStartFrame: clip.timelineStartFrame, sourceDurationFrames: durationFrames,
    endpointMapping: 'canonical_absolute_source_endpoints', playbackRate: 1,
    sourceAudible: clip.muted !== true && track.muted !== true && (!arrangement.tracks.some(item => item.solo === true) || track.solo === true),
    generatedPrefixPlacement: false, existingRecordingChanged: false };
  return { ...body, placementSha256: hash(body) };
}
