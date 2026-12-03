import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { applyArrangementOperations, arrangementClipDurationFrames } from './arrangement.mjs';
import { convertAbsoluteFrame } from './composition-timing.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { getSongPlan, getSongPlanPublication, appendSongPlanRevision } from './song-plan-repository.mjs';
import { getAsset } from './repository.mjs';
import { getSongAudioRegionSource } from './audio-repository.mjs';

export const RECORDED_PASSAGE_VERSION = 'contextual-recorded-passage-replacement-v1';
export const recordedPassageSchema = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false,
  properties: { clipId: { type: 'string' }, sourceStartSample: { type: 'integer' }, sourceEndSample: { type: 'integer' } },
  required: ['clipId', 'sourceStartSample', 'sourceEndSample'] }] };
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
const frame = (sample, from, to) => convertAbsoluteFrame(sample, from, to);

/** Exact source-sample scope. No model-produced time is silently treated as a
 * measured musical boundary. A saved region, when selected, must match exactly. */
export function compileRecordedPassageScope({ replacement, revision, audioContext, requestedRole }) {
  if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)
      || Object.keys(replacement).some(key => !['clipId', 'sourceStartSample', 'sourceEndSample'].includes(key))) fail('recorded_passage_scope_required', 'Choose one exact saved recording passage to replace.');
  const clipId = requireUuid(replacement.clipId, 'replacement.clipId');
  const before = validateSongPlanDocument(revision.document), arrangement = before.arrangement;
  const clip = arrangement?.clips.find(item => same(item.id, clipId)), track = arrangement?.tracks.find(item => same(item.id, clip?.trackId));
  if (!clip || !track) fail('recorded_passage_target_missing', 'The selected recording clip is not in this saved Song.');
  const startSample = replacement.sourceStartSample, endSample = replacement.sourceEndSample;
  if (!Number.isSafeInteger(startSample) || !Number.isSafeInteger(endSample) || startSample < clip.source.startSample
      || endSample > clip.source.endSample || endSample <= startSample) fail('recorded_passage_range_invalid', 'The replacement must be a nonempty exact source range within this clip.');
  const addedClips = 1 + Number(startSample > clip.source.startSample) + Number(endSample < clip.source.endSample);
  if (arrangement.clips.length + addedClips > 4096 || (track.kind !== 'estimated_stem' && arrangement.tracks.length >= 128)) fail('recorded_passage_arrangement_limit', 'The scoped replacement would exceed the existing arrangement clip or track bound. No generation was submitted.');
  if (clip.playbackRate !== 1) fail('recorded_passage_retimed_target', 'This path requires an unretimed saved clip. Preserve its explicit derivative or resolve timing first.');
  if (clip.recordingProtection === 'exact_master_pcm' || clip.locks.includes('muted')) fail('recorded_passage_protected', 'This recording explicitly protects its audible placement. Save a deliberate separate protection change before replacing its performance.');
  if (clip.muted || track.muted || (arrangement.tracks.some(item => item.solo) && !track.solo)) fail('recorded_passage_target_inaudible', 'Select an audible saved part before replacing its performance.');
  if (track.kind === 'mix') fail('recorded_passage_mixed_target_unsupported', 'Select a separately saved part. This path cannot replace only drums or bass inside a mixed recording while preserving its other instruments.');
  if (track.role?.trim().toLowerCase() !== requestedRole) fail('recorded_passage_role_changed', 'The new part must have the same saved instrument role as the selected recording. Instrument conversion is a different operation.');
  const rate = arrangement.renderSampleRateHz, sourceRate = clip.source.sampleRateHz;
  const sourceZero = frame(clip.source.startSample, sourceRate, rate);
  const relativeStartFrame = frame(startSample, sourceRate, rate) - sourceZero;
  const relativeEndFrame = frame(endSample, sourceRate, rate) - sourceZero;
  const clipFrames = arrangementClipDurationFrames(clip, rate);
  if (relativeEndFrame <= relativeStartFrame) fail('recorded_passage_frame_range_empty', 'The source selection does not occupy a positive output-frame range.');
  // No fade is duplicated at a cut, moved onto preserved audio or silently
  // shortened. An interval intersecting either existing fade must be resolved.
  if (relativeStartFrame < clip.fadeInFrames || relativeEndFrame > clipFrames - clip.fadeOutFrames) fail('recorded_passage_fade_intersection', 'The selected passage intersects an existing fade. Adjust that fade in a separate explicit edit before replacement; it is not silently changed.');
  const selected = audioContext?.selectedContext;
  if (selected?.kind === 'audio_asset' && !same(selected.id, clip.source.assetId)) fail('recorded_passage_selection_changed', 'The replacement would change a different recording from the current selection.');
  if (['audio_region', 'inspiration'].includes(selected?.kind)) {
    const region = audioContext.regions.find(item => same(item.id, selected.id));
    if (!region || !same(region.sourceAssetId, clip.source.assetId) || region.sampleRateHz !== sourceRate
        || region.startSample !== startSample || region.endSample !== endSample) fail('recorded_passage_selection_changed', 'The replacement must match the selected recording region exactly.');
  }
  return { schemaVersion: 1, clipId: clip.id, trackId: track.id, originalClip: clone(clip), originalTrack: clone(track),
    sourceStartSample: startSample, sourceEndSample: endSample, sourceAssetId: clip.source.assetId, sourceSha256: clip.source.sha256,
    renderSampleRateHz: rate, timelineStartFrame: clip.timelineStartFrame + relativeStartFrame,
    timelineEndFrame: clip.timelineStartFrame + relativeEndFrame,
    preservedPrefix: { startSample: clip.source.startSample, endSample: startSample },
    preservedSuffix: { startSample: endSample, endSample: clip.source.endSample },
    boundaryBasis: selected?.kind === 'audio_region' ? 'saved_audio_region_source_samples' : 'explicit_source_sample_interval_not_measured_bars' };
}

function checkAction(action) {
  if (action?.kind !== 'replace_recorded_passage' || action.input?.type !== 'recorded_passage_replacement'
      || action.input.version !== RECORDED_PASSAGE_VERSION || !action.input.scope || !action.input.beforeDocument
      || hash(action.input.scope) !== action.input.scopeSha256
      || hash(action.input.beforeDocument) !== action.sourceDocumentSha256) fail('recorded_passage_action_changed', 'The replacement must use its unchanged saved Song and interval.');
  requireUuid(action.id, 'actionId'); requireUuid(action.songId, 'songId'); requireUuid(action.baseRevisionId, 'baseRevisionId');
  return action.input.scope;
}

/** Retain the old clip unchanged except its own mute. Original prefix/suffix
 * reuse the same immutable source and exact old processing. The new excerpt is
 * the only audible replacement in the selected interval; it never layers over
 * the old selected passage or mutes the entire original track. */
export function buildRecordedPassageCandidate({ action, childAction, output }, { linkPlanAudition = null } = {}) {
  const scope = checkAction(action), before = validateSongPlanDocument(action.input.beforeDocument);
  const original = before.arrangement.clips.find(item => same(item.id, scope.clipId));
  const originalTrack = before.arrangement.tracks.find(item => same(item.id, scope.trackId));
  if (stableJson(original) !== stableJson(scope.originalClip) || stableJson(originalTrack) !== stableJson(scope.originalTrack)) fail('recorded_passage_target_changed', 'The retained target clip or its processing changed.');
  if (!output || output.sourceKind !== 'estimated_stem' || !same(childAction.songId, action.songId)
      || !same(childAction.baseRevisionId, action.baseRevisionId) || childAction.sourceDocumentSha256 !== action.sourceDocumentSha256
      || childAction.requestedRole !== action.requestedRole || !Number.isSafeInteger(output.sampleRateHz) || output.sampleRateHz < 1
      || !Number.isSafeInteger(output.decodedSampleCount) || output.decodedSampleCount < 1
      || !/^[a-f0-9]{64}$/.test(output.sha256 ?? '')) fail('recorded_passage_candidate_changed', 'The saved contextual part does not belong to this exact replacement request.');
  if (output.sha256 === original.source.sha256) fail('recorded_passage_no_new_performance', 'The retained candidate is byte-identical to the original recording. It cannot be reported as a new performance.');
  requireUuid(output.assetId, 'output.assetId'); requireUuid(output.sourceAssetId, 'output.sourceAssetId'); requireUuid(output.separationJobId, 'output.separationJobId');
  const rate = scope.renderSampleRateHz, childAnchorFrame = Math.round(childAction.timelineStartSeconds * rate);
  const relativeStartFrame = scope.timelineStartFrame - childAnchorFrame, relativeEndFrame = scope.timelineEndFrame - childAnchorFrame;
  if (relativeStartFrame < 0) fail('recorded_passage_context_does_not_cover', 'The new contextual part begins after the selected passage. No unrelated interval was substituted.');
  const startSample = frame(relativeStartFrame, rate, output.sampleRateHz), endSample = frame(relativeEndFrame, rate, output.sampleRateHz);
  if (endSample > output.decodedSampleCount || endSample <= startSample) fail('recorded_passage_candidate_too_short', 'The retained new part does not cover the entire chosen passage. Its audio remains available; the Song has not been changed or padded.');
  if (frame(endSample, output.sampleRateHz, rate) - frame(startSample, output.sampleRateHz, rate) !== scope.timelineEndFrame - scope.timelineStartFrame) fail('recorded_passage_sample_grid_mismatch', 'The exact selected frame extent cannot be represented by this candidate at its native rate. No hidden trim, pad or retiming was applied.');
  const id = name => stableUuid(`recorded-passage:${action.id}:${name}`);
  const operations = [{ id: id('mute-operation'), type: 'set_clip', clipId: original.id, patch: { muted: true } }];
  const preserved = [];
  if (scope.preservedPrefix.endSample > scope.preservedPrefix.startSample) {
    const prefix = { ...clone(original), id: id('prefix'), source: { ...clone(original.source), endSample: scope.sourceStartSample }, fadeOutFrames: 0 };
    operations.push({ id: id('prefix-operation'), type: 'add_clip', clip: prefix }); preserved.push(prefix);
  }
  if (scope.preservedSuffix.endSample > scope.preservedSuffix.startSample) {
    const suffix = { ...clone(original), id: id('suffix'), source: { ...clone(original.source), startSample: scope.sourceEndSample },
      timelineStartFrame: scope.timelineEndFrame, fadeInFrames: 0 };
    delete suffix.musicalAnchor;
    operations.push({ id: id('suffix-operation'), type: 'add_clip', clip: suffix }); preserved.push(suffix);
  }
  // The current repository requires estimated sources on estimated tracks.
  // Reuse an estimated-part track directly. A native-track target needs a new
  // estimated track with identical levels/solo state; existing tracks never change.
  const reuseTrack = originalTrack.kind === 'estimated_stem';
  const track = reuseTrack ? clone(originalTrack) : { ...clone(originalTrack), id: id('track'), name: `${originalTrack.name} - replacement`.slice(0, 160), kind: 'estimated_stem', locks: [] };
  const replacement = { id: id('replacement'), trackId: track.id,
    source: { assetId: output.assetId, sha256: output.sha256, sampleRateHz: output.sampleRateHz, startSample, endSample },
    timelineStartFrame: scope.timelineStartFrame, muted: original.muted, gainDb: original.gainDb, pan: original.pan,
    fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: ['source'] };
  if (!reuseTrack) operations.push({ id: id('track-operation'), type: 'add_track', track });
  operations.push({ id: id('replacement-operation'), type: 'add_clip', clip: replacement });
  const document = clone(before);
  document.arrangement = applyArrangementOperations(before.arrangement, operations);
  // Keep unaffected clips in their old relative mixer-input order. The audible
  // fragments occupy the old target slot instead of moving to the end of mix.
  const fragmentIds = new Set([...preserved.map(clip => clip.id), replacement.id]);
  const clips = document.arrangement.clips.filter(clip => !fragmentIds.has(clip.id));
  const fragments = [...preserved, replacement].sort((a, b) => a.timelineStartFrame - b.timelineStartFrame);
  clips.splice(clips.findIndex(clip => same(clip.id, original.id)) + 1, 0, ...fragments);
  document.arrangement.clips = clips;
  if (action.planScope || before.planAudio) {
    if (typeof linkPlanAudition !== 'function') fail('recorded_passage_plan_link_unavailable', 'The scoped Plan-to-recording link must be connected before publishing this replacement. Existing Plan bindings were not discarded.');
    linkPlanAudition(document, action, replacement);
  }
  supersedeAppliedProduction(before, document, { baseRevisionId: action.baseRevisionId });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  validateSongPlanDocument(document); assertSongRevisionPreservation(before, document);
  for (const clip of before.arrangement.clips) {
    const after = document.arrangement.clips.find(item => same(item.id, clip.id));
    const expected = same(clip.id, original.id) ? { ...clone(clip), muted: true } : clip;
    if (stableJson(after) !== stableJson(expected)) fail('recorded_passage_preservation_failed', 'An existing recording changed outside the single explicit target mute.');
  }
  for (const priorTrack of before.arrangement.tracks) if (stableJson(document.arrangement.tracks.find(item => same(item.id, priorTrack.id))) !== stableJson(priorTrack)) fail('recorded_passage_preservation_failed', 'An existing track changed during passage replacement.');
  const receipt = { schemaVersion: 1, version: RECORDED_PASSAGE_VERSION, actionId: action.id, songId: action.songId, baseRevisionId: action.baseRevisionId,
    sourceDocumentSha256: action.sourceDocumentSha256, target: clone(scope), childActionId: childAction.id,
    childContextSha256: hash(childAction.realizationContext), generatedCandidate: { assetId: output.assetId, sha256: output.sha256,
      sampleRateHz: output.sampleRateHz, decodedSampleCount: output.decodedSampleCount, sourceAssetId: output.sourceAssetId, separationJobId: output.separationJobId,
      generationId: output.originGenerationId ?? childAction.input.generationId, generationRequestSha256: childAction.input.requestSha256,
      receiptAssetId: output.receiptAssetId ?? null },
    selectedCandidateExcerpt: { startSample, endSample, unusedPrefixSamples: startSample, unusedSuffixSamples: output.decodedSampleCount - endSample,
      policy: 'disclosed_arrangement_excerpt_whole_generated_asset_retained', excerptSelectionApplied: true, sourceFileModified: false,
      timeStretchApplied: false, paddingApplied: false, durationAdherenceInferredFromExcerpt: false, phraseEndingAdherenceVerified: false },
    preservedClips: preserved.map(clip => ({ id: clip.id, source: clone(clip.source), timelineStartFrame: clip.timelineStartFrame,
      gainDb: clip.gainDb, pan: clip.pan, fadeInFrames: clip.fadeInFrames, fadeOutFrames: clip.fadeOutFrames })),
    replacementClip: clone(replacement), replacementTrack: clone(track), replacementTrackDisposition: reuseTrack ? 'existing_estimated_track' : 'new_estimated_track_matching_levels', originalClipRetainedMuted: original.id,
    outsideSelection: { sourceAssetsAndRangesPreserved: true, originalAssetBytesModified: false, otherClipsChanged: false,
      existingTracksChanged: false, duplicateInternalFades: false, sameLinearProcessing: true, unaffectedClipMixOrderPreserved: true, renderedPcmCompared: false,
      finalMasterPcmGuarantee: false },
    musicalAdherence: 'unreviewed', ownerAccepted: false };
  const publication = createSongPlanPublication({ songId: action.songId, operationId: action.id, baseRevisionId: action.baseRevisionId,
    candidateManifestHash: hash({ document, receipt }), purpose: 'recorded_passage_replacement' });
  return { document, receipt, publication, replacementClip: replacement };
}

async function verifyCandidateAsset(action, candidate, deps) {
  const expected = candidate.receipt.generatedCandidate;
  const source = await deps.getSongAudioRegionSource(action.songId, expected.assetId), asset = await deps.getAsset(expected.assetId);
  if (!source || source.role !== 'estimated_stem' || !asset || asset.sha256 !== expected.sha256 || source.asset.sha256 !== expected.sha256
      || source.sampleCount !== expected.decodedSampleCount || source.decodeSampleRateHz !== expected.sampleRateHz
      || asset.metadata?.stemName !== action.requestedRole || !same(asset.provenance?.songId, action.songId)
      || !same(asset.provenance?.sourceAssetId, expected.sourceAssetId) || !same(asset.provenance?.jobId, expected.separationJobId)) fail('recorded_passage_asset_changed', 'The exact same-Song estimated replacement or its source/target lineage changed.');
}
function confirmed(saved, candidate) {
  if (!saved?.publishedRevision?.id || hash(saved.publishedRevision.document) !== hash(candidate.document)) fail('recorded_passage_publication_unconfirmed', 'The saved replacement revision does not match its exact candidate.');
  const current = saved.currentRevision?.document?.arrangement;
  const clip = current?.clips.find(item => same(item.id, candidate.replacementClip.id));
  return { status: 'kept', keptRevisionId: saved.publishedRevision.id,
    presentInCurrentRevision: Boolean(clip && stableJson(clip) === stableJson(candidate.replacementClip)), plan: saved };
}
export async function observeRecordedPassagePublication({ action, candidate }, dependencies = {}) {
  const deps = { getSongPlanPublication, ...dependencies };
  const saved = await deps.getSongPlanPublication({ songId: action.songId, publication: candidate.publication });
  return saved ? confirmed(saved, candidate) : null;
}
export async function keepRecordedPassageCandidate({ action, candidate }, dependencies = {}) {
  const deps = { getSongPlanPublication, getSongPlan, appendSongPlanRevision, getAsset, getSongAudioRegionSource, ...dependencies };
  checkAction(action);
  const prior = await observeRecordedPassagePublication({ action, candidate }, deps);
  if (prior) return prior;
  const current = (await deps.getSongPlan(action.songId))?.currentRevision;
  if (!same(current?.id, action.baseRevisionId) || hash(current.document) !== action.sourceDocumentSha256) fail('stale_plan_revision', 'The Song changed after this replacement was prepared. The new part remains saved, but cannot silently replace newer work.');
  await verifyCandidateAsset(action, candidate, deps);
  const saved = await deps.appendSongPlanRevision({ songId: action.songId, baseRevisionId: action.baseRevisionId, document: candidate.document,
    origin: 'user_edit', summary: action.label, restoreFromRevisionId: null }, { publication: candidate.publication });
  if (saved?.stale) {
    const recovered = await observeRecordedPassagePublication({ action, candidate }, deps);
    if (recovered) return recovered;
    fail('stale_plan_revision', 'The Song changed before the exact replacement could be saved.');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('recorded_passage_source_unavailable', 'A recording or saved reference failed canonical ownership validation; the replacement was not published.');
  return confirmed(saved, candidate);
}
