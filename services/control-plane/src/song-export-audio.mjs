import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, sha256Hex } from './domain.mjs';
import { ARRANGEMENT_HEADROOM_POLICY, compileArrangementRender, renderArrangementToFile } from './arrangement-renderer.mjs';
import { compileSongEffectiveSchedule } from './song-effective-schedule.mjs';
import { convertAbsoluteFrame } from './composition-timing.mjs';
import { prepareProtectedRecordingProof, verifyProtectedRecordingProof } from './arrangement-recording-protection.mjs';
import { SONG_EXPORT_LIMITS, exportHash, inspectPcm16WavArtifact } from './song-export.mjs';

/** Existing saved audio only. No synthesizer, effect, model or semantic production execution. */
export function compileSongAudioExports(snapshot, request) {
  const document = snapshot.revision.document;
  if (!document.arrangement) throw new HttpError(409, 'song_export_audio_unavailable', 'Save an audio arrangement before exporting its master or tracks.');
  if (document.arrangement.clips.some(clip => clip.recordingProtection) && (request.range || request.families.includes('stems'))) throw new HttpError(409, 'song_export_protection_scope_unsupported', 'Exact-master recording protection currently qualifies the complete jointly rendered master. Range/stem protection needs its own proof and cannot inherit it.');
  if (document.rootDependencies?.dependencies?.some(item => item.kind === 'effect')) throw new HttpError(409, 'song_export_processing_unavailable', 'This export adapter does not execute saved effect dependencies; it cannot flatten them into a supposedly complete mix.');
  if (document.rootDependencies?.dependencies?.some(item => item.kind === 'processing_graph' && item.state === 'pinned' && (item.identity?.id !== 'saved-arrangement-linear-v1' || item.identity?.version !== '1' || item.identity?.sha256 !== exportHash(document.arrangement)))) throw new HttpError(409, 'song_export_processing_unavailable', 'The pinned processing graph is not the exact saved-arrangement adapter supported by this export.');
  const schedule = compileSongEffectiveSchedule({ songId: snapshot.songId, revision: snapshot.revision, scope: 'arrangement_only' });
  // Respect an explicitly pinned historical processing graph. New unpinned
  // exports bind the headroom policy into this export's retained graph.
  const pinnedLegacyGraph = document.rootDependencies?.dependencies?.some(item => item.kind === 'processing_graph' && item.state === 'pinned');
  const headroomPolicy = pinnedLegacyGraph ? null : ARRANGEMENT_HEADROOM_POLICY;
  const master = compileArrangementRender(document.arrangement, { headroomPolicy }), rate = master.sampleRateHz;
  const startFrame = request.range ? convertAbsoluteFrame(request.range.startFrame, request.range.sampleRateHz, rate) : 0;
  const endFrame = request.range ? convertAbsoluteFrame(request.range.endFrame, request.range.sampleRateHz, rate) : master.totalFrames;
  if (startFrame >= endFrame || startFrame < 0 || endFrame > master.totalFrames) throw new HttpError(422, 'song_export_range_unavailable', 'The selected range must map to nonempty frames inside the audible saved arrangement.');
  const activeTrackIds = [...new Set(schedule.sourcePlacements.filter(clip => clip.active).map(clip => clip.trackId.toLowerCase()))];
  if (!activeTrackIds.length || activeTrackIds.length > SONG_EXPORT_LIMITS.tracks) throw new HttpError(413, 'song_export_track_limit', 'This bounded export supports one to 32 audible tracks.');
  const nodes = [];
  const range = compiled => ({ ...compiled, filterGraph: compiled.filterGraph.replace(/\[master\]$/, '[exportmix]') + `;[exportmix]apad=whole_len=${master.totalFrames},atrim=start_sample=${startFrame}:end_sample=${endFrame},asetpts=PTS-STARTPTS[master]`, totalFrames: endFrame - startFrame, durationMs: (endFrame - startFrame) * 1000 / rate });
  if (request.families.includes('master')) nodes.push({ path: 'arrangement-master.wav', role: 'arrangement_master', track: null, compiled: range(master) });
  if (request.families.includes('stems')) for (const [index, trackId] of activeTrackIds.entries()) {
    const arrangement = structuredClone(document.arrangement);
    arrangement.clips.forEach(clip => { if (clip.trackId.toLowerCase() !== trackId) clip.muted = true; });
    nodes.push({ path: `track-${String(index + 1).padStart(2, '0')}.wav`, role: 'post_fader_track', track: arrangement.tracks.find(track => track.id.toLowerCase() === trackId), compiled: range(compileArrangementRender(arrangement, { headroomPolicy })) });
  }
  if (nodes.reduce((n, node) => n + node.compiled.totalFrames * 4 + 1024, 0) > SONG_EXPORT_LIMITS.fileBytes) throw new HttpError(413, 'song_export_too_large', 'The complete requested audio set exceeds 64 MiB; choose an explicit smaller range. No partial stem set was produced.');
  const graph = { adapter: headroomPolicy ? 'saved-arrangement-headroom-v2' : 'saved-arrangement-linear-v1', scheduleSha256: schedule.scheduleSha256, arrangementSha256: exportHash(document.arrangement), sampleRateHz: rate,
    startFrame, endFrame, totalFrames: master.totalFrames, audibleTrackIds: [...activeTrackIds].sort(), sourceTimeOriginFrame: 0, scope: 'saved_arrangement_only',
    policies: { gain: 'saved_track_plus_clip_db', pan: 'stereo_balance_no_crossfeed', fades: 'saved_clip_linear', muteSolo: 'saved_arrangement', automation: 'none', inserts: 'none', buses: 'none', sharedReturns: 'none', masterProcessing: headroomPolicy ? 'measured_attenuation_only_shared_with_stems' : 'none', latencyCompensation: 'none_required_for_current_graph', preRoll: 'render_from_original_frame_zero_then_crop', tail: 'no_added_effect_tail', silence: 'leading_and_trailing_track_alignment_within_declared_master_extent', normalization: headroomPolicy ?? 'none', dither: 'none', encoding: 'stereo_pcm16_wav', stemReconstructsMasterExactly: false },
    limitations: ['This exports the saved audio arrangement, not a fresh performance of editable score or an unexecuted producer proposal.', headroomPolicy ? 'Master and PCM16 tracks use the same measured attenuation. A cancellation-heavy track that still overloads is rejected, never independently normalized or clipped. Independent quantization prevents a bit-identical stem-sum promise.' : 'This pinned historical graph retains its original PCM16 behavior; clipping and rounding mean the track sum is not promised bit-identical to the master.', 'No instrument, generated effect, native plugin, sidechain, bus or parameter automation runtime is executed.'],
    omittedTracks: document.arrangement.tracks.filter(track => !activeTrackIds.includes(track.id.toLowerCase())).map(track => ({ id: track.id, name: track.name, reason: 'no_audible_clips_under_saved_mute_solo_policy' })),
    nodes: nodes.map(node => ({ path: node.path, role: node.role, trackId: node.track?.id ?? null, sourceAssetIds: node.compiled.inputAssetIds, filterGraphSha256: exportHash(node.compiled.filterGraph) })) };
  return { nodes, graph, ...(headroomPolicy ? { headroomReference: range(master) } : {}), inputAssetIds: [...new Set(nodes.flatMap(node => node.compiled.inputAssetIds))] };
}

export async function renderSongAudioExports({ compilation, inputPathsByAssetId, directory, beforeOutput }, { render = renderArrangementToFile } = {}) {
  const artifacts = [];
  const adapterSources = Object.fromEntries(await Promise.all(['song-export-audio.mjs', 'arrangement-renderer.mjs', 'arrangement-mix.mjs', 'audio-dsp.mjs', 'composition-timing.mjs', 'song-effective-schedule.mjs'].map(async name => [name, sha256Hex(await readFile(new URL(name, import.meta.url)))])));
  let headroomReference = null;
  const referencePath = path.join(directory, '.export-headroom-reference.wav');
  if (compilation.headroomReference) {
    await beforeOutput();
    headroomReference = await render({ compiled: compilation.headroomReference, inputPathsByAssetId, outputPath: referencePath, maxOutputBytes: SONG_EXPORT_LIMITS.fileBytes });
    if (!headroomReference.decoded?.headroom || headroomReference.decoded.headroom.version !== ARRANGEMENT_HEADROOM_POLICY || !Number.isFinite(headroomReference.decoded.headroom.appliedGainDb)) throw new HttpError(502, 'song_export_headroom_unconfirmed', 'The shared master gain has no measured receipt. No stems were published.');
    // Retain the measured master reference even for stems-only exports. Bind it
    // before hashing the graph into any artifact receipt.
    compilation.graph.headroomReference = structuredClone(headroomReference.decoded.headroom);
  }
  try {
  for (const node of compilation.nodes) {
    await beforeOutput();
    const outputPath = headroomReference && node.role === 'arrangement_master' ? referencePath : path.join(directory, node.path);
    const proof = await prepareProtectedRecordingProof({ arrangement: node.compiled.arrangement, inputPathsByAssetId });
    const rendered = headroomReference && node.role === 'arrangement_master' ? headroomReference : await render({ compiled: { ...node.compiled, ...(headroomReference ? { fixedHeadroomGainDb: headroomReference.decoded.headroom.appliedGainDb } : {}) }, inputPathsByAssetId, outputPath, maxOutputBytes: SONG_EXPORT_LIMITS.fileBytes });
    const bytes = await readFile(outputPath), decoded = inspectPcm16WavArtifact(bytes);
    const recordingProtection = await verifyProtectedRecordingProof({ proof, outputPath, outputSha256: sha256Hex(bytes) });
    if (decoded.sampleCount !== node.compiled.totalFrames || decoded.sampleRateHz !== node.compiled.sampleRateHz || rendered.decoded?.sampleCount !== decoded.sampleCount || rendered.decoded?.sampleRateHz !== decoded.sampleRateHz || rendered.decoded?.channels !== decoded.channels || typeof rendered.decoded.ffmpegVersion !== 'string' || !rendered.decoded.ffmpegVersion) throw new HttpError(502, 'song_export_decode_mismatch', 'An exported WAV did not independently decode to the complete declared frame range and identified runtime.');
    artifacts.push({ path: node.path, bytes, role: node.role, contentType: 'audio/wav', metadata: { startFrame: compilation.graph.startFrame, endFrame: compilation.graph.endFrame,
      decoded, track: node.track ? { id: node.track.id, name: node.track.name, kind: node.track.kind } : null,
      decoder: { name: 'ffmpeg', version: rendered.decoded.ffmpegVersion }, runtime: { node: process.version, adapterSources }, graphSha256: exportHash(compilation.graph),
      sourceAssetIds: node.compiled.inputAssetIds, recordingProtection, ...(rendered.decoded.headroom ? { headroom: rendered.decoded.headroom } : {}) } });
  }
  return artifacts;
  } finally { if (headroomReference) await rm(referencePath, { force: true }).catch(() => {}); }
}
