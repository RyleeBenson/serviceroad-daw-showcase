import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { convertAbsoluteFrame } from './composition-timing.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';

export const SONG_EXPORT_FORMAT = 'service-road-song-export-v2';
export const LEGACY_SONG_EXPORT_FORMAT = 'service-road-song-export-v1';
export const SONG_EXPORT_LIMITS = Object.freeze({ fileBytes: 64 * 1024**2, packageBytes: 96 * 1024**2, inputBytes: 256 * 1024**2, files: 40, tracks: 32 });
export const exportHash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(400, 'invalid_song_export', message); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

const HEADROOM_POLICY = 'attenuate_only_peak_headroom_v1';
const HEADROOM_GAIN_TOLERANCE = 1e-9;
function validateExportHeadroom(receipt, { sharedGain, reference = null } = {}) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
      || receipt.version !== HEADROOM_POLICY || !Number.isFinite(receipt.inputPeak) || receipt.inputPeak < 0
      || !Number.isFinite(receipt.outputPeak) || receipt.outputPeak < 0 || receipt.outputPeak > 1
      || !Number.isFinite(receipt.appliedGainDb) || receipt.appliedGainDb > 0
      || receipt.targetPeakDbfs !== -1 || typeof receipt.preserveExactPcm !== 'boolean' || receipt.sharedGain !== sharedGain
      || receipt.clippedBeforeEncoding !== false || receipt.sourceAssetsModified !== false
      || receipt.relativeBalancePreserved !== true || receipt.musicalAcceptance !== 'unreviewed') fail('Audio export headroom receipt is invalid.');
  const gain = 10 ** (receipt.appliedGainDb / 20), measuredPeak = receipt.inputPeak * gain;
  if (!Number.isFinite(gain) || gain <= 0 || measuredPeak > 1 + 1e-12 || receipt.outputPeak > measuredPeak + 1 / 32768 + 1e-7) fail('Audio export headroom peak bound differs.');
  if (sharedGain) {
    if (!reference || receipt.preserveExactPcm || Math.abs(receipt.appliedGainDb - reference.appliedGainDb) > HEADROOM_GAIN_TOLERANCE) fail('Audio export stems do not share the measured master gain.');
  } else {
    const expectedGain = receipt.preserveExactPcm || receipt.inputPeak <= 10 ** (-1 / 20) ? 0 : 20 * Math.log10(10 ** (-1 / 20) / receipt.inputPeak);
    if (Math.abs(receipt.appliedGainDb - expectedGain) > HEADROOM_GAIN_TOLERANCE) fail('Audio export reference gain differs from its measured peak.');
  }
}

export function validateSongExportRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['revisionId', 'families', 'range'].includes(key))) fail('Provide only revisionId, families and an optional frame range.');
  const revisionId = requireUuid(value.revisionId, 'revisionId'), families = value.families;
  if (!Array.isArray(families) || !families.length || new Set(families).size !== families.length || families.some(family => !['project', 'midi', 'score', 'master', 'stems'].includes(family))) fail('Select distinct project, MIDI, score, saved-arrangement master or track-stem families.');
  const range = value.range ?? null;
  if (range && (!exact(range, ['startFrame', 'endFrame', 'sampleRateHz']) || !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 || !Number.isSafeInteger(range.endFrame) || range.endFrame <= range.startFrame || !Number.isSafeInteger(range.sampleRateHz) || range.sampleRateHz < 1 || range.sampleRateHz > 192000)) fail('Export ranges require nonempty exact frame boundaries at their declared clock.');
  if (range && !families.some(family => ['master', 'stems'].includes(family))) fail('A frame range applies to audio exports; MIDI and score retain the complete written composition.');
  return { revisionId, families: [...families].sort(), range };
}

export function songExportBinding(snapshot) {
  const songId = requireUuid(snapshot.songId, 'songId'), revisionId = requireUuid(snapshot.revision.id, 'revisionId');
  validateSongPlanDocument(snapshot.revision.document);
  return { songId, revisionId, documentSha256: exportHash(snapshot.revision.document),
    sourceSetSha256: exportHash(snapshot.sources), referenceSetSha256: exportHash(snapshot.references ?? []) };
}

export function assertSongExportCurrent(expected, actual) {
  if (stableJson(expected) !== stableJson(songExportBinding(actual))) throw new HttpError(409, 'song_export_stale', 'The Song root or original source identities changed during export. No completed export was delivered.');
}

export function inspectMidiArtifact(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 14 || bytes.toString('ascii', 0, 4) !== 'MThd' || bytes.readUInt32BE(4) !== 6 || ![0, 1].includes(bytes.readUInt16BE(8))) fail('The MIDI artifact has an invalid standard header.');
  const tracks = bytes.readUInt16BE(10), ticksPerQuarter = bytes.readUInt16BE(12);
  if (!tracks || !ticksPerQuarter || ticksPerQuarter & 0x8000) fail('MIDI needs explicit positive PPQ and tracks.');
  let offset = 14;
  for (let index = 0; index < tracks; index++) {
    if (offset + 8 > bytes.length || bytes.toString('ascii', offset, offset + 4) !== 'MTrk') fail('MIDI track chunk is missing.');
    const length = bytes.readUInt32BE(offset + 4); offset += 8;
    if (length < 4 || offset + length > bytes.length || bytes.subarray(offset + length - 3, offset + length).toString('hex') !== 'ff2f00') fail('MIDI track is truncated or has no terminal event.');
    offset += length;
  }
  if (offset !== bytes.length) fail('MIDI includes unaccounted trailing bytes.');
  return { format: bytes.readUInt16BE(8), tracks, ticksPerQuarter };
}

export function inspectPcm16WavArtifact(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) fail('The WAV artifact is not a complete RIFF/WAVE file.');
  let offset = 12, format, data;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) fail('Truncated WAV chunk.');
    const kind = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) fail('Truncated WAV payload.');
    if (kind === 'fmt ') {
      if (format || size < 16) fail('Invalid repeated WAV format.');
      format = { code: bytes.readUInt16LE(start), channels: bytes.readUInt16LE(start + 2), sampleRateHz: bytes.readUInt32LE(start + 4), byteRate: bytes.readUInt32LE(start + 8), blockAlign: bytes.readUInt16LE(start + 12), bits: bytes.readUInt16LE(start + 14) };
    }
    if (kind === 'data') { if (data !== undefined) fail('Repeated WAV data.'); data = size; }
    offset = start + size + size % 2;
  }
  if (offset !== bytes.length || !format || format.code !== 1 || format.channels !== 2 || format.bits !== 16 || format.blockAlign !== 4 || format.byteRate !== format.sampleRateHz * 4 || !format.sampleRateHz || !data || data % 4) fail('Expected exact stereo PCM16 WAV frames.');
  return { sampleRateHz: format.sampleRateHz, channels: 2, sampleCount: data / 4, bitDepth: 16, container: 'wav' };
}

/** A self-contained download envelope, not proof of project portability or authenticity. */
export function createSongExportBundle({ binding, request, sources, dependencies, graph, artifacts }) {
  if (!Array.isArray(artifacts) || !artifacts.length || artifacts.length > SONG_EXPORT_LIMITS.files) fail('Export artifact count exceeds its bound.');
  const files = artifacts.map(({ path, bytes, contentType, role, metadata = {} }) => ({ path, sha256: sha256Hex(bytes), byteCount: bytes.length, contentType, role, metadata }));
  const manifest = { format: SONG_EXPORT_FORMAT, binding, request, sources, dependencies, graph, files,
    portability: { status: 'snapshot_with_external_dependencies', complete: false, historyScope: 'selected_revision_only', assetRedistribution: 'no_original_or_runtime_assets_bundled' } };
  const bytes = Buffer.from(stableJson({ format: SONG_EXPORT_FORMAT, manifest, manifestSha256: exportHash(manifest), files: artifacts.map(({ path, bytes }) => ({ path, base64: bytes.toString('base64') })) }));
  const opened = openSongExportBundle(bytes, { expectedSha256: sha256Hex(bytes), expectedBinding: binding });
  return { bytes, sha256: sha256Hex(bytes), manifestSha256: exportHash(manifest), manifest: opened.manifest };
}

/** Readback validates exact bytes before exposing a document; it never applies or executes it. */
export function openSongExportBundle(bytes, { expectedSha256, expectedBinding } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > SONG_EXPORT_LIMITS.packageBytes || expectedSha256 && sha256Hex(bytes) !== expectedSha256) fail('Export byte count or expected digest does not match.');
  let value; try { value = JSON.parse(bytes.toString('utf8')); } catch { fail('Export JSON is invalid.'); }
  if (!exact(value, ['format', 'manifest', 'manifestSha256', 'files']) || ![SONG_EXPORT_FORMAT, LEGACY_SONG_EXPORT_FORMAT].includes(value.format) || value.manifest?.format !== value.format || exportHash(value.manifest) !== value.manifestSha256) fail('Export manifest identity is invalid.');
  const manifest = value.manifest, legacy = value.format === LEGACY_SONG_EXPORT_FORMAT;
  if (!exact(manifest, ['format', 'binding', 'request', 'sources', 'dependencies', 'graph', 'files', 'portability']) || !Array.isArray(manifest.sources) || !Array.isArray(manifest.dependencies) || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > SONG_EXPORT_LIMITS.files || !Array.isArray(value.files) || value.files.length !== manifest.files.length) fail('Export manifest shape is invalid.');
  if (expectedBinding && stableJson(manifest.binding) !== stableJson(expectedBinding)) fail('Export is bound to another Song root.');
  if (stableJson(validateSongExportRequest(manifest.request)) !== stableJson(manifest.request) || manifest.request.revisionId !== manifest.binding.revisionId || exportHash(manifest.sources) !== manifest.binding.sourceSetSha256) fail('Export request/source binding differs.');
  if (stableJson(manifest.portability) !== stableJson({ status: 'snapshot_with_external_dependencies', complete: false, historyScope: 'selected_revision_only', assetRedistribution: 'no_original_or_runtime_assets_bundled' })) fail('This format cannot claim complete portable-project qualification.');
  const files = new Map(); let total = 0;
  for (const [index, descriptor] of manifest.files.entries()) {
    const file = value.files[index];
    if (!exact(descriptor, ['path', 'sha256', 'byteCount', 'contentType', 'role', 'metadata']) || !['project', 'midi', 'score', 'arrangement_master', 'post_fader_track'].includes(descriptor.role) || !exact(file, ['path', 'base64']) || file.path !== descriptor.path || !/^[a-z0-9][a-z0-9._-]{0,120}$/.test(file.path) || files.has(file.path) || typeof file.base64 !== 'string' || !Number.isSafeInteger(descriptor.byteCount) || descriptor.byteCount < 1) fail('Export file identity/path is invalid.');
    const payload = Buffer.from(file.base64, 'base64'); total += payload.length;
    if (descriptor.contentType !== ({ project: 'application/json', midi: 'audio/midi', score: 'text/vnd.abc', arrangement_master: 'audio/wav', post_fader_track: 'audio/wav' })[descriptor.role]) fail('Export file type differs from its declared role.');
    if (payload.toString('base64') !== file.base64 || payload.length !== descriptor.byteCount || sha256Hex(payload) !== descriptor.sha256 || total > SONG_EXPORT_LIMITS.fileBytes) fail('Export file bytes differ from the manifest or exceed the bound.');
    if (descriptor.role === 'midi' && stableJson(inspectMidiArtifact(payload)) !== stableJson(descriptor.metadata.header)) fail('MIDI header differs from its receipt.');
    if (['arrangement_master', 'post_fader_track'].includes(descriptor.role)) {
      const decoded = inspectPcm16WavArtifact(payload);
      if (stableJson(decoded) !== stableJson(descriptor.metadata.decoded) || descriptor.metadata.endFrame - descriptor.metadata.startFrame !== decoded.sampleCount) fail('WAV frames differ from the declared range.');
    }
    if (descriptor.role === 'score' && !['X:', 'T:', 'M:', 'L:', 'Q:', 'K:', 'V:'].every(header => payload.toString('utf8').split('\n').some(line => line.startsWith(header)))) fail('ABC score has incomplete standard headers.');
    files.set(file.path, payload);
  }
  for (const [family, role] of [['midi', 'midi'], ['score', 'score'], ['master', 'arrangement_master']]) {
    if (manifest.files.filter(file => file.role === role).length !== Number(manifest.request.families.includes(family))) fail('A requested export family is missing or an unrequested artifact was substituted.');
  }
  const audio = manifest.files.filter(file => ['arrangement_master', 'post_fader_track'].includes(file.role));
  const stems = audio.filter(file => file.role === 'post_fader_track');
  if (Boolean(stems.length) !== manifest.request.families.includes('stems')) fail('Requested stems are incomplete or unrequested.');
  if (audio.length) {
    const graph = manifest.graph;
    if (!graph || !['saved-arrangement-linear-v1', 'saved-arrangement-headroom-v2'].includes(graph.adapter) || !Array.isArray(graph.nodes) || graph.nodes.length !== audio.length || graph.scope !== 'saved_arrangement_only' || graph.policies?.stemReconstructsMasterExactly !== false) fail('Audio export graph is incomplete.');
    const headroom = graph.adapter === 'saved-arrangement-headroom-v2';
    if (graph.policies.normalization !== (headroom ? HEADROOM_POLICY : 'none') || graph.policies.masterProcessing !== (headroom ? 'measured_attenuation_only_shared_with_stems' : 'none')) fail('Audio export adapter policies differ.');
    if (headroom) validateExportHeadroom(graph.headroomReference, { sharedGain: false });
    else if (Object.hasOwn(graph, 'headroomReference')) fail('Legacy audio export cannot claim measured headroom.');
    if (!legacy) {
      const ids = graph.audibleTrackIds;
      if (!Array.isArray(ids) || !ids.length || ids.length > SONG_EXPORT_LIMITS.tracks || new Set(ids).size !== ids.length || ids.some(id => requireUuid(id, 'trackId') !== id) || !Number.isSafeInteger(graph.totalFrames) || graph.totalFrames < 1) fail('Audio export track catalog is incomplete.');
      const range = manifest.request.range;
      if (graph.startFrame !== (range ? convertAbsoluteFrame(range.startFrame, range.sampleRateHz, graph.sampleRateHz) : 0) || graph.endFrame !== (range ? convertAbsoluteFrame(range.endFrame, range.sampleRateHz, graph.sampleRateHz) : graph.totalFrames) || graph.endFrame > graph.totalFrames) fail('Audio export range differs from the selected range.');
      if (manifest.request.families.includes('stems') && stableJson(stems.map(file => file.metadata.track?.id?.toLowerCase()).sort()) !== stableJson([...ids].sort())) fail('The requested stem set is incomplete.');
    }
    for (const file of audio) {
      if (headroom) {
        const sharedGain = file.role === 'post_fader_track';
        validateExportHeadroom(file.metadata.headroom, { sharedGain, reference: graph.headroomReference });
        if (!sharedGain && stableJson(file.metadata.headroom) !== stableJson(graph.headroomReference)) fail('Audio export master differs from its measured reference.');
      } else if (Object.hasOwn(file.metadata, 'headroom')) fail('Legacy audio export cannot claim measured headroom.');
      const nodes = graph.nodes.filter(node => node.path === file.path && node.role === file.role && node.trackId === (file.metadata.track?.id ?? null));
      if (nodes.length !== 1 || file.metadata.startFrame !== graph.startFrame || file.metadata.endFrame !== graph.endFrame || file.metadata.decoded.sampleRateHz !== graph.sampleRateHz || file.metadata.graphSha256 !== exportHash(graph) || stableJson(file.metadata.sourceAssetIds) !== stableJson(nodes[0].sourceAssetIds)) fail('Audio family alignment or graph identity differs.');
    }
  } else if (manifest.graph !== null) fail('Non-audio export cannot claim an executed audio graph.');
  const projectDescriptor = manifest.files.filter(file => file.role === 'project');
  if (projectDescriptor.length !== (legacy ? 1 : Number(manifest.request.families.includes('project')))) fail('Project snapshot selection differs from the requested export families.');
  let project = null;
  if (projectDescriptor.length) {
   try { project = JSON.parse(files.get(projectDescriptor[0].path)); } catch { fail('Project snapshot JSON is invalid.'); }
  validateSongPlanDocument(project.document);
  if (stableJson(project.binding) !== stableJson(manifest.binding) || exportHash(project.document) !== manifest.binding.documentSha256 || exportHash(project.references) !== manifest.binding.referenceSetSha256 || stableJson(project.dependencies) !== stableJson(manifest.dependencies)) fail('Project snapshot root/dependencies differ from the manifest.');
  }
  if (audio.length && project) {
    const arrangement = project.document.arrangement;
    if (!arrangement || exportHash(arrangement) !== manifest.graph.arrangementSha256 || arrangement.renderSampleRateHz !== manifest.graph.sampleRateHz) fail('Audio graph is not the exact saved arrangement.');
    const anySolo = arrangement.tracks.some(track => track.solo);
    const audibleTracks = arrangement.tracks.filter(track => !track.muted && (!anySolo || track.solo) && arrangement.clips.some(clip => clip.trackId.toLowerCase() === track.id.toLowerCase() && !clip.muted)).map(track => track.id.toLowerCase()).sort();
    if (manifest.request.families.includes('stems') && stableJson(stems.map(file => file.metadata.track?.id?.toLowerCase()).sort()) !== stableJson(audibleTracks)) fail('The requested stem set does not contain every audible saved track.');
  }
  return { manifest, files, document: project ? structuredClone(project.document) : null, dependencies: structuredClone(manifest.dependencies), applied: false };
}
