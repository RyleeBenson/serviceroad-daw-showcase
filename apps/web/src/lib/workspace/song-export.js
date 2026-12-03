const MAX_PACKAGE = 96 * 1024 ** 2, MAX_FILES = 64 * 1024 ** 2;
/** @param {string} message @returns {never} */
const fail = message => { throw new Error(message); };
/** @param {any} value @returns {string} */
function stable(value) { return Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}` : JSON.stringify(value); }
/** @param {Uint8Array} bytes */
async function hash(bytes) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer)), value => value.toString(16).padStart(2, '0')).join(''); }
const encoder = new TextEncoder();
/** @param {unknown} value */
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;

// Keep receipt invariants aligned with the server bundle readback.
const HEADROOM_POLICY = 'attenuate_only_peak_headroom_v1';
const HEADROOM_GAIN_TOLERANCE = 1e-9;
/** @param {any} receipt @param {{sharedGain:boolean,reference?:any}} options */
function validateExportHeadroom(receipt, { sharedGain, reference = null }) {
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

/** Verify package and every extracted file before creating any downloadable Blob.
 * This does not install dependencies, apply music, or establish portable playback.
 * @param {Response} response @param {{songId:string,revisionId:string,families?:string[],range?:{startFrame:number,endFrame:number,sampleRateHz:number}|null}} expected */
export async function verifySongExportResponse(response, expected) {
  if (!response.ok) { const value = await response.json().catch(() => null); fail(value?.error?.message || `Export failed (HTTP ${response.status}).`); }
  const songId = uuid(expected.songId), revisionId = uuid(expected.revisionId);
  if (!songId || !revisionId || response.headers.get('content-type')?.split(';')[0] !== 'application/vnd.serviceroad.song-export+json' || uuid(response.headers.get('x-plan-revision-id')) !== revisionId) fail('The export belongs to a different saved Song revision.');
  const count = Number(response.headers.get('content-length')), digest = response.headers.get('x-content-sha256'), manifestDigest = response.headers.get('x-export-manifest-sha256');
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_PACKAGE || !/^[a-f0-9]{64}$/.test(digest || '') || !/^[a-f0-9]{64}$/.test(manifestDigest || '')) fail('The export has no complete byte receipt.');
  const reader = response.body?.getReader(); if (!reader) fail('The export has no content.');
  /** @type {Uint8Array[]} */ const chunks = []; let total = 0;
  try { while (true) { const item = await reader.read(); if (item.done) break; total += item.value.length; if (total > count) fail('The export exceeds its declared byte count.'); chunks.push(item.value); } }
  catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (total !== count || await hash(bytes) !== digest) fail('The export bytes do not match their receipt.');
  let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { fail('The export package is unreadable.'); }
  const manifest = value.manifest;
  if (!['service-road-song-export-v1', 'service-road-song-export-v2'].includes(value.format) || manifest?.format !== value.format || value.manifestSha256 !== manifestDigest || await hash(encoder.encode(stable(manifest))) !== manifestDigest || uuid(manifest.binding?.songId) !== songId || uuid(manifest.binding?.revisionId) !== revisionId || uuid(manifest.request?.revisionId) !== revisionId) fail('The export manifest does not match the selected Song.');
  if (manifest.portability?.complete !== false || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 40 || !Array.isArray(value.files) || value.files.length !== manifest.files.length) fail('The package makes unsupported completeness claims or has missing files.');
  const families = manifest.request?.families;
  if (!Array.isArray(families) || !families.length || new Set(families).size !== families.length || families.some(family => !['project', 'midi', 'score', 'master', 'stems'].includes(family))) fail('The export selection is invalid.');
  if (expected.families && (stable([...families].sort()) !== stable([...expected.families].sort()) || stable(manifest.request.range ?? null) !== stable(expected.range ?? null))) fail('The export differs from the requested files or frame range.');
  /** @type {{path:string,role:string,blob:Blob,sha256:string,metadata:any}[]} */ const files = []; const seen = new Set(); let extracted = 0;
  for (let index = 0; index < manifest.files.length; index++) {
    const descriptor = manifest.files[index], file = value.files[index];
    if (!/^[a-z0-9][a-z0-9._-]{0,120}$/.test(file?.path || '') || file.path !== descriptor.path || seen.has(file.path) || typeof file.base64 !== 'string' || file.base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.base64)) fail('The package contains an unsafe or duplicate filename.');
    seen.add(file.path);
    const data = Uint8Array.from(atob(file.base64), character => character.charCodeAt(0)); extracted += data.length;
    if (extracted > MAX_FILES || data.length !== descriptor.byteCount || await hash(data) !== descriptor.sha256) fail('A packaged file does not match its receipt.');
    if (!['project', 'midi', 'score', 'arrangement_master', 'post_fader_track'].includes(descriptor.role)) fail('The package contains an unsupported file type.');
    if (descriptor.role === 'project') {
      const project = JSON.parse(new TextDecoder().decode(data));
      if (stable(project.binding) !== stable(manifest.binding) || await hash(encoder.encode(stable(project.document))) !== manifest.binding.documentSha256) fail('The saved project snapshot differs from the selected Song.');
    }
    files.push({ path: file.path, role: descriptor.role, blob: new Blob([data], { type: descriptor.contentType }), sha256: descriptor.sha256, metadata: descriptor.metadata });
  }
  for (const [family, role] of [['project', 'project'], ['midi', 'midi'], ['score', 'score'], ['master', 'arrangement_master']]) {
    // Legacy packages contain an implicit snapshot. They remain readable, but a
    // new request must never deliver a snapshot the artist deselected.
    const count = family === 'project' && value.format === 'service-road-song-export-v1' && !expected.families ? 1 : Number(families.includes(family));
    if (files.filter(file => file.role === role).length !== count) fail('A selected file is missing or an unrequested file was included.');
  }
  const stems = files.filter(file => file.role === 'post_fader_track');
  if (Boolean(stems.length) !== families.includes('stems')) fail('Selected audio tracks are missing or unrequested.');
  const audio = files.filter(file => ['arrangement_master', 'post_fader_track'].includes(file.role));
  if (audio.length) {
    const graph = manifest.graph;
    if (!graph || !['saved-arrangement-linear-v1', 'saved-arrangement-headroom-v2'].includes(graph.adapter) || graph.scope !== 'saved_arrangement_only' || !Array.isArray(graph.nodes) || graph.nodes.length !== audio.length || graph.policies?.stemReconstructsMasterExactly !== false) fail('The audio export graph is incomplete.');
    const headroom = graph.adapter === 'saved-arrangement-headroom-v2';
    if (graph.policies.normalization !== (headroom ? HEADROOM_POLICY : 'none') || graph.policies.masterProcessing !== (headroom ? 'measured_attenuation_only_shared_with_stems' : 'none')) fail('Audio export adapter policies differ.');
    if (headroom) validateExportHeadroom(graph.headroomReference, { sharedGain: false });
    else if (Object.hasOwn(graph, 'headroomReference')) fail('Legacy audio export cannot claim measured headroom.');
    const graphHash = await hash(encoder.encode(stable(graph)));
    for (const file of audio) {
      if (headroom) {
        const sharedGain = file.role === 'post_fader_track';
        validateExportHeadroom(file.metadata?.headroom, { sharedGain, reference: graph.headroomReference });
        if (!sharedGain && stable(file.metadata.headroom) !== stable(graph.headroomReference)) fail('Audio export master differs from its measured reference.');
      } else if (Object.hasOwn(file.metadata ?? {}, 'headroom')) fail('Legacy audio export cannot claim measured headroom.');
      const nodes = graph.nodes.filter((/** @type {any} */ node) => node.path === file.path && node.role === file.role && node.trackId === (file.metadata?.track?.id ?? null));
      if (file.metadata?.graphSha256 !== graphHash || file.metadata.startFrame !== graph.startFrame || file.metadata.endFrame !== graph.endFrame || file.metadata.decoded?.sampleRateHz !== graph.sampleRateHz || nodes.length !== 1 || stable(file.metadata.sourceAssetIds) !== stable(nodes[0].sourceAssetIds)) fail('The audio files differ from their saved export graph.');
    }
    if (value.format === 'service-road-song-export-v2') {
      if (!Number.isSafeInteger(graph.sampleRateHz) || graph.sampleRateHz < 1 || graph.sampleRateHz > 192000 || !Number.isSafeInteger(graph.totalFrames) || graph.totalFrames < 1 || !Number.isSafeInteger(graph.startFrame) || !Number.isSafeInteger(graph.endFrame) || graph.startFrame < 0 || graph.endFrame <= graph.startFrame || graph.endFrame > graph.totalFrames) fail('The audio export extent is invalid.');
      const range = manifest.request.range;
      if (range && (!Number.isSafeInteger(range.startFrame) || range.startFrame < 0 || !Number.isSafeInteger(range.endFrame) || range.endFrame <= range.startFrame || !Number.isSafeInteger(range.sampleRateHz) || range.sampleRateHz < 1 || range.sampleRateHz > 192000)) fail('The selected audio range is invalid.');
      /** @param {number} frame */
      const convert = frame => { const n = BigInt(frame) * BigInt(graph.sampleRateHz), d = BigInt(range.sampleRateHz); return Number((2n * n + d) / (2n * d)); };
      if (graph.startFrame !== (range ? convert(range.startFrame) : 0) || graph.endFrame !== (range ? convert(range.endFrame) : graph.totalFrames)) fail('The audio export differs from the selected frame range.');
      const ids = graph.audibleTrackIds;
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some(id => uuid(id) !== id) || (families.includes('stems') && stable(stems.map(file => uuid(file.metadata.track?.id)).sort()) !== stable([...ids].sort()))) fail('The selected audio track set is incomplete.');
    }
  } else if (manifest.graph !== null) fail('Unexpected audio export graph.');
  return { manifest, files, blob: new Blob([bytes], { type: 'application/vnd.serviceroad.song-export+json' }), sha256: digest };
}
