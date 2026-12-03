import { HttpError, requireUuid, stableJson } from './domain.mjs';
import { convertAbsoluteFrame } from './composition-timing.mjs';

const MAX_TRACKS = 128;
const MAX_CLIPS = 4096;
const MAX_OPERATIONS = 128;
const MAX_SECONDS = 86400;
const trackKinds = new Set(['mix', 'native_track', 'estimated_stem', 'sample']);
const clipLockPaths = new Set(['source', 'source.assetId', 'source.sha256', 'source.startSample', 'source.endSample', 'source.sampleRateHz', 'trackId', 'timelineStartFrame', 'sectionInstanceId', 'musicalAnchor', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames']);
const trackLockPaths = new Set(['name', 'muted', 'solo', 'gainDb', 'pan']);

function invalid(path, message) { throw new HttpError(400, 'invalid_arrangement', `${path}: ${message}`); }
function object(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) invalid(path, `contains unknown fields: ${unknown.join(', ')}.`);
  return value;
}
function uuid(value, path) { try { return requireUuid(value, path); } catch { invalid(path, 'must be a stable caller-supplied UUID.'); } }
function integer(value, path, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(path, `must be an integer in [${min}, ${max}].`);
  return value;
}
function number(value, path, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) invalid(path, `must be a finite number in [${min}, ${max}].`);
}
function text(value, path, max, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) invalid(path, `must be plain text of at most ${max} characters.`);
}
function boolean(value, path) { if (typeof value !== 'boolean') invalid(path, 'must be a boolean.'); }
function optionalUuid(value, key, path) { if (value[key] !== undefined) uuid(value[key], `${path}.${key}`); }
function locks(value, path, allowed) {
  if (!Array.isArray(value) || value.length > allowed.size || new Set(value).size !== value.length || value.some(item => !allowed.has(item))) invalid(path, 'must contain unique supported protected properties.');
}
function frameAtSourceSample(sample, outputRate, sourceRate) {
  try { return convertAbsoluteFrame(sample, sourceRate, outputRate); }
  catch { invalid('source', 'frame conversion exceeds exact integer bounds.'); }
}

// Quantize absolute endpoints, rather than independently rounding durations.
// Adjacent source ranges then partition precisely the same output-frame span.
export function arrangementClipDurationFrames(clip, renderSampleRateHz) {
  integer(renderSampleRateHz, 'renderSampleRateHz', 1, 768000);
  const source = clip?.source;
  if (!source) invalid('clip.source', 'is required.');
  integer(source.sampleRateHz, 'source.sampleRateHz', 1, 768000);
  integer(source.startSample, 'source.startSample');
  integer(source.endSample, 'source.endSample', source.startSample + 1);
  return frameAtSourceSample(source.endSample, renderSampleRateHz, source.sampleRateHz)
    - frameAtSourceSample(source.startSample, renderSampleRateHz, source.sampleRateHz);
}

function validateGrid(grid) {
  object(grid, 'grid', ['sourceCompositionRevisionId', 'ticksPerQuarter', 'tempoMap', 'meterMap', 'alignmentState']);
  if (grid.sourceCompositionRevisionId !== null) uuid(grid.sourceCompositionRevisionId, 'grid.sourceCompositionRevisionId');
  integer(grid.ticksPerQuarter, 'grid.ticksPerQuarter', 1, 15360);
  if (grid.alignmentState !== 'planned') invalid('grid.alignmentState', 'must be planned; version 1 does not claim measured audio alignment.');
  for (const [field, allowed] of [['tempoMap', ['tick', 'bpm']], ['meterMap', ['tick', 'numerator', 'denominator']]]) {
    const entries = grid[field];
    if (!Array.isArray(entries) || entries.length > 512) invalid(`grid.${field}`, 'must be an array of at most 512 changes.');
    let prior = -1;
    entries.forEach((entry, index) => {
      const path = `grid.${field}[${index}]`;
      object(entry, path, allowed);
      integer(entry.tick, `${path}.tick`);
      if (entry.tick <= prior || (index === 0 && entry.tick !== 0)) invalid(`${path}.tick`, 'must start at zero and increase strictly.');
      prior = entry.tick;
      if (field === 'tempoMap') number(entry.bpm, `${path}.bpm`, 1, 1000);
      else {
        integer(entry.numerator, `${path}.numerator`, 1, 32);
        if (![1, 2, 4, 8, 16, 32].includes(entry.denominator)) invalid(`${path}.denominator`, 'must be a supported power of two.');
      }
    });
  }
}

function validateTrack(track, path) {
  object(track, path, ['id', 'name', 'kind', 'role', 'muted', 'solo', 'gainDb', 'pan', 'locks']);
  uuid(track.id, `${path}.id`);
  text(track.name, `${path}.name`, 160);
  if (!trackKinds.has(track.kind)) invalid(`${path}.kind`, 'must identify mix, native_track, estimated_stem or sample.');
  if (track.role !== null) text(track.role, `${path}.role`, 160);
  boolean(track.muted, `${path}.muted`); boolean(track.solo, `${path}.solo`);
  number(track.gainDb, `${path}.gainDb`, -120, 24); number(track.pan, `${path}.pan`, -1, 1);
  locks(track.locks, `${path}.locks`, trackLockPaths);
}

function validateClip(clip, path, rate, trackIds) {
  object(clip, path, ['id', 'trackId', 'source', 'timelineStartFrame', 'sectionInstanceId', 'musicalAnchor', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames', 'playbackRate', 'locks', 'recordingProtection']);
  uuid(clip.id, `${path}.id`);
  const trackId = uuid(clip.trackId, `${path}.trackId`);
  if (!trackIds.has(trackId)) invalid(`${path}.trackId`, 'must resolve to a track in this arrangement.');
  const source = object(clip.source, `${path}.source`, ['assetId', 'sha256', 'sampleRateHz', 'startSample', 'endSample', 'takeId', 'audioRegionId', 'flipCandidateId', 'previewCandidateId', 'performanceJobId']);
  uuid(source.assetId, `${path}.source.assetId`);
  if (typeof source.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(source.sha256)) invalid(`${path}.source.sha256`, 'must be the immutable asset SHA-256.');
  for (const key of ['takeId', 'audioRegionId', 'flipCandidateId', 'previewCandidateId', 'performanceJobId']) optionalUuid(source, key, `${path}.source`);
  const duration = arrangementClipDurationFrames(clip, rate);
  if (duration < 1 || duration > MAX_SECONDS * rate) invalid(`${path}.source`, 'must yield a positive bounded timeline-frame interval.');
  integer(clip.timelineStartFrame, `${path}.timelineStartFrame`, 0, MAX_SECONDS * rate);
  if (clip.timelineStartFrame + duration > MAX_SECONDS * rate) invalid(path, 'extends beyond the 24-hour arrangement bound.');
  optionalUuid(clip, 'sectionInstanceId', path);
  if (clip.musicalAnchor !== undefined) {
    object(clip.musicalAnchor, `${path}.musicalAnchor`, ['tick', 'basis']);
    integer(clip.musicalAnchor.tick, `${path}.musicalAnchor.tick`);
    if (clip.musicalAnchor.basis !== 'planned') invalid(`${path}.musicalAnchor.basis`, 'must be planned; section intent is not measured audio alignment.');
  }
  if (clip.playbackRate !== 1) invalid(`${path}.playbackRate`, 'must be exactly 1; time/pitch changes require explicit derivative assets.');
  boolean(clip.muted, `${path}.muted`);
  number(clip.gainDb, `${path}.gainDb`, -120, 24); number(clip.pan, `${path}.pan`, -1, 1);
  integer(clip.fadeInFrames, `${path}.fadeInFrames`, 0, duration);
  integer(clip.fadeOutFrames, `${path}.fadeOutFrames`, 0, duration);
  if (clip.fadeInFrames + clip.fadeOutFrames > duration) invalid(path, 'fade ranges must not overlap.');
  locks(clip.locks, `${path}.locks`, clipLockPaths);
  if (clip.recordingProtection !== undefined && clip.recordingProtection !== 'exact_master_pcm') invalid(`${path}.recordingProtection`, 'must be exact_master_pcm when explicitly protecting the final master region.');
}

// Structural validation only. The repository must additionally verify ownership,
// decoded frame bounds, hashes, occurrence IDs and provenance against saved data.
export function validateArrangementDocument(value) {
  object(value, 'arrangement', ['schemaVersion', 'id', 'renderSampleRateHz', 'grid', 'tracks', 'clips']);
  if (value.schemaVersion !== 1) invalid('arrangement.schemaVersion', 'must be 1.');
  uuid(value.id, 'arrangement.id');
  integer(value.renderSampleRateHz, 'arrangement.renderSampleRateHz', 1, 768000);
  validateGrid(value.grid);
  if (!Array.isArray(value.tracks) || value.tracks.length > MAX_TRACKS) invalid('tracks', `must contain at most ${MAX_TRACKS} tracks.`);
  if (!Array.isArray(value.clips) || value.clips.length > MAX_CLIPS) invalid('clips', `must contain at most ${MAX_CLIPS} clips.`);
  const ids = new Set([value.id.toLowerCase()]);
  const trackIds = new Set();
  value.tracks.forEach((track, index) => {
    validateTrack(track, `tracks[${index}]`);
    const id = track.id.toLowerCase();
    if (ids.has(id)) invalid(`tracks[${index}].id`, 'must be unique.');
    ids.add(id); trackIds.add(id);
  });
  value.clips.forEach((clip, index) => {
    validateClip(clip, `clips[${index}]`, value.renderSampleRateHz, trackIds);
    const id = clip.id.toLowerCase();
    if (ids.has(id)) invalid(`clips[${index}].id`, 'must be unique.');
    ids.add(id);
  });
  assertExactRecordingLayout(value);
  return structuredClone(value);
}

// This opt-in promise concerns the exported master samples. Existing property
// locks continue to protect source identity without promising an unchanged mix.
export function assertExactRecordingLayout(arrangement) {
  const tracks = new Map(arrangement.tracks.map(track => [track.id.toLowerCase(), track]));
  const solo = arrangement.tracks.some(track => track.solo);
  const audible = clip => { const track = tracks.get(clip.trackId.toLowerCase()); return !clip.muted && !track.muted && (!solo || track.solo); };
  for (const clip of arrangement.clips.filter(clip => clip.recordingProtection === 'exact_master_pcm')) {
    const track = tracks.get(clip.trackId.toLowerCase());
    const fail = reason => { throw new HttpError(409, 'arrangement_recording_protection_conflict', 'Exact master PCM protection requires the original-rate, audible, unprocessed recording with no overlapping audible clips. Preserve this setting, or explicitly remove protection in an otherwise unchanged revision first.', { clipId: clip.id, reason }); };
    if (!audible(clip)) fail('protected_recording_inaudible');
    if (clip.source.sampleRateHz !== arrangement.renderSampleRateHz) fail('resampling_required');
    if (clip.gainDb !== 0 || track.gainDb !== 0 || clip.pan !== 0 || track.pan !== 0 || clip.fadeInFrames !== 0 || clip.fadeOutFrames !== 0) fail('processing_required');
    const end = clip.timelineStartFrame + arrangementClipDurationFrames(clip, arrangement.renderSampleRateHz);
    if (arrangement.clips.some(other => other !== clip && audible(other) && other.timelineStartFrame < end && other.timelineStartFrame + arrangementClipDurationFrames(other, arrangement.renderSampleRateHz) > clip.timelineStartFrame)) fail('audible_overlap');
  }
}

const atPath = (value, path) => path.split('.').reduce((current, key) => current?.[key], value);
function assertLocked(before, after) {
  for (const path of before.locks) {
    if (!after || stableJson(atPath(before, path)) !== stableJson(atPath(after, path))) {
      throw new HttpError(409, 'arrangement_lock_violation', `The edit changes protected property ${path}.`, { id: before.id, property: path });
    }
  }
}

/** Enforce immutable arrangement locks across a full Plan-document revision save. */
export function assertArrangementRevisionLocks(beforeDocument, afterDocument) {
  const before = beforeDocument?.arrangement;
  if (!before) return true;
  const after = afterDocument?.arrangement;
  const findById = (items, id) => items?.find(item => item.id.toLowerCase() === id.toLowerCase());
  for (const track of before.tracks) assertLocked(track, findById(after?.tracks, track.id));
  let stillProtected;
  for (const clip of before.clips) {
    const next = findById(after?.clips, clip.id);
    assertLocked(clip, next);
    if (clip.recordingProtection === 'exact_master_pcm') {
      // Protection can be removed only in its own revision, with the protected
      // recording and its audible placement still unchanged.
      for (const property of ['source', 'trackId', 'timelineStartFrame', 'playbackRate', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames']) {
        if (!next || stableJson(clip[property]) !== stableJson(next[property])) throw new HttpError(409, 'arrangement_recording_protection_violation', 'The revision changes an exactly protected recording. Remove protection in a separate unchanged revision first.', { clipId: clip.id, property });
      }
      if (!after || before.renderSampleRateHz !== after.renderSampleRateHz) throw new HttpError(409, 'arrangement_recording_protection_violation', 'The revision changes the protected recording sample rate.', { clipId: clip.id });
      // Even an unlock revision must not simultaneously alter the master mix.
      stillProtected ??= structuredClone(after);
      findById(stillProtected.clips, clip.id).recordingProtection = 'exact_master_pcm';
    }
  }
  if (stillProtected) assertExactRecordingLayout(stillProtected);
  return true;
}

function find(items, id, path) {
  const normalized = uuid(id, path);
  const item = items.find(item => item.id.toLowerCase() === normalized);
  if (!item) invalid(path, 'does not resolve in this arrangement.');
  return item;
}
function patch(value, path, keys) {
  object(value, path, keys);
  if (!Object.keys(value).length) invalid(path, 'must change at least one explicit property.');
  return structuredClone(value);
}

export function applyArrangementOperations(value, operations) {
  let next = validateArrangementDocument(value);
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > MAX_OPERATIONS) invalid('operations', `must contain 1–${MAX_OPERATIONS} operations.`);
  const seen = new Set();
  for (const [index, op] of operations.entries()) {
    const path = `operations[${index}]`;
    if (!op || typeof op !== 'object' || Array.isArray(op)) invalid(path, 'must be an object.');
    const operationId = uuid(op.id, `${path}.id`);
    if (seen.has(operationId)) invalid(`${path}.id`, 'must be unique within the batch.');
    seen.add(operationId);
    const before = structuredClone(next);
    if (op.type === 'add_track') {
      object(op, path, ['id', 'type', 'track']); next.tracks.push(structuredClone(op.track));
    } else if (op.type === 'add_clip' || op.type === 'place_clip') {
      object(op, path, ['id', 'type', 'clip']); next.clips.push(structuredClone(op.clip));
    } else if (op.type === 'set_track') {
      object(op, path, ['id', 'type', 'trackId', 'patch']);
      Object.assign(find(next.tracks, op.trackId, `${path}.trackId`), patch(op.patch, `${path}.patch`, ['name', 'muted', 'solo', 'gainDb', 'pan']));
    } else {
      const clip = find(next.clips, op.clipId, `${path}.clipId`);
      if (op.type === 'move_clip') {
        object(op, path, ['id', 'type', 'clipId', 'timelineStartFrame', 'trackId']);
        clip.timelineStartFrame = op.timelineStartFrame;
        if (op.trackId !== undefined) clip.trackId = op.trackId;
        // A moved waveform does not retain a now-stale planned position label.
        delete clip.musicalAnchor;
      } else if (op.type === 'trim_clip') {
        object(op, path, ['id', 'type', 'clipId', 'startSample', 'endSample', 'timelineStartFrame', 'fadeInFrames', 'fadeOutFrames']);
        clip.source.startSample = op.startSample; clip.source.endSample = op.endSample;
        if (op.timelineStartFrame !== undefined) clip.timelineStartFrame = op.timelineStartFrame;
        if (op.fadeInFrames !== undefined) clip.fadeInFrames = op.fadeInFrames;
        if (op.fadeOutFrames !== undefined) clip.fadeOutFrames = op.fadeOutFrames;
      } else if (op.type === 'split_clip') {
        object(op, path, ['id', 'type', 'clipId', 'splitSample', 'leftClipId', 'rightClipId']);
        uuid(op.leftClipId, `${path}.leftClipId`); uuid(op.rightClipId, `${path}.rightClipId`);
        if ([op.leftClipId, op.rightClipId].some(id => id.toLowerCase() === clip.id.toLowerCase())) invalid(path, 'split results require new caller-supplied clip IDs.');
        integer(op.splitSample, `${path}.splitSample`, clip.source.startSample + 1, clip.source.endSample - 1);
        if (clip.locks.length) throw new HttpError(409, 'arrangement_lock_violation', 'Splitting requires an unlocked clip.', { id: clip.id });
        const left = structuredClone(clip); const right = structuredClone(clip);
        left.id = op.leftClipId; right.id = op.rightClipId;
        left.source.endSample = op.splitSample; right.source.startSample = op.splitSample;
        const leftDuration = arrangementClipDurationFrames(left, next.renderSampleRateHz);
        const rightDuration = arrangementClipDurationFrames(right, next.renderSampleRateHz);
        if (left.fadeInFrames > leftDuration || right.fadeOutFrames > rightDuration) invalid(path, 'cannot split through a fade; shorten it explicitly first.');
        left.fadeOutFrames = 0; right.fadeInFrames = 0;
        right.timelineStartFrame = clip.timelineStartFrame + leftDuration;
        delete right.musicalAnchor;
        next.clips.splice(next.clips.indexOf(clip), 1, left, right);
      } else if (op.type === 'duplicate_clip') {
        object(op, path, ['id', 'type', 'clipId', 'newClipId', 'timelineStartFrame', 'trackId']);
        uuid(op.newClipId, `${path}.newClipId`);
        const duplicate = structuredClone(clip);
        duplicate.id = op.newClipId; duplicate.timelineStartFrame = op.timelineStartFrame;
        if (op.trackId !== undefined) duplicate.trackId = op.trackId;
        delete duplicate.musicalAnchor;
        next.clips.push(duplicate);
      } else if (op.type === 'set_clip') {
        object(op, path, ['id', 'type', 'clipId', 'patch']);
        Object.assign(clip, patch(op.patch, `${path}.patch`, ['muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames']));
      } else if (op.type === 'remove_clip') {
        object(op, path, ['id', 'type', 'clipId']); next.clips.splice(next.clips.indexOf(clip), 1);
      } else invalid(`${path}.type`, 'is an unsupported arrangement operation.');
    }
    assertArrangementRevisionLocks({ arrangement: before }, { arrangement: next });
    next = validateArrangementDocument(next);
  }
  return next;
}
