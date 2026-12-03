import { HttpError, requireUuid, sha256Hex } from './domain.mjs';
import { getAsset, getSong } from './repository.mjs';
import { getSongAudioSource } from './audio-repository.mjs';
import { persistAsset } from './asset-store.mjs';
import { downloadBlob } from './blob.mjs';
import { getRecordingBaseRevision, getRecordingCapture, listRecordingCaptures, registerRecordingCapture } from './recording-capture-repository.mjs';
import { validateRecordingCapture, assertRecordingSourceIdentity, verifyRecordingEncodedStream, recordingManifestBytes, RECORDING_MANIFEST_CONTENT_TYPE } from './recording-capture.mjs';

const verification = { encodedBytes: 'verified', chunkSequence: 'verified', decodedIdentity: 'matches_registered_source', completion: 'client_encoder_claim_only', timing: 'unqualified' };
const fail = (status, code, message) => { throw new HttpError(status, code, message); };
const pending = () => fail(503, 'recording_capture_readback_pending', 'The recording is retained, but its exact saved receipt could not be confirmed. Check this same capture again.');
const conflict = () => fail(409, 'recording_capture_conflict', 'This capture identity already belongs to a different immutable manifest.');
const defaults = { song: getSong, source: getSongAudioSource, revision: getRecordingBaseRevision, asset: getAsset, persist: persistAsset,
  download: downloadBlob, read: getRecordingCapture, list: listRecordingCaptures, register: registerRecordingCapture };

async function readManifestBytes(asset, deps) {
  if (!asset || asset.byteCount < 1 || asset.byteCount > 1024 * 1024 || asset.contentType !== RECORDING_MANIFEST_CONTENT_TYPE) pending();
  const downloaded = await deps.download(asset.blobName);
  if (!downloaded?.readableStreamBody?.[Symbol.asyncIterator]) pending();
  const chunks = []; let count = 0;
  for await (const chunk of downloaded.readableStreamBody) {
    if (!(chunk instanceof Uint8Array)) pending();
    count += chunk.length; if (count > asset.byteCount || count > 1024 * 1024) pending(); chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  if (count !== asset.byteCount || sha256Hex(bytes) !== asset.sha256) pending();
  return bytes;
}

/** Readback is from the immutable typed SQL association plus exact canonical
 * Blob bytes. Generic SongAssets links and client metadata are never a receipt.
 * Original encoded chunks were verified before that association was committed. */
export async function readVerifiedRecordingCapture(binding, deps = defaults, expectedHash = null) {
  if (!binding?.linked || binding.manifestSha256 !== binding.manifestAsset?.sha256) pending();
  if (expectedHash && expectedHash !== binding.manifestSha256) conflict();
  const bytes = await readManifestBytes(binding.manifestAsset, deps);
  let manifest;
  try { manifest = validateRecordingCapture(JSON.parse(bytes.toString('utf8')), binding.songId); }
  catch { pending(); }
  if (!recordingManifestBytes(manifest).equals(bytes) || manifest.session.id !== binding.captureId || manifest.session.baseRevisionId !== binding.baseRevisionId
      || manifest.sourceAssetId !== binding.sourceAssetId || manifest.encodedSha256 !== binding.encodedSha256 || manifest.session.byteCount !== binding.encodedByteCount) pending();
  const [source, revision] = await Promise.all([deps.source(binding.songId, binding.sourceAssetId), deps.revision(binding.songId, binding.baseRevisionId)]);
  if (!revision || revision.planId.toLowerCase() !== binding.planId.toLowerCase()) pending();
  assertRecordingSourceIdentity(manifest, source);
  return { captureId: binding.captureId, songId: binding.songId, baseRevisionId: binding.baseRevisionId, sourceAssetId: binding.sourceAssetId,
    label: manifest.session.label, createdAt: manifest.session.createdAt,
    manifestAsset: { id: binding.manifestAsset.id, sha256: binding.manifestAsset.sha256, byteCount: binding.manifestAsset.byteCount, contentUrl: `/control/v1/assets/${binding.manifestAsset.id}/content` },
    encodedSha256: binding.encodedSha256, encodedByteCount: binding.encodedByteCount, completeCapture: manifest.completeCapture, verification: { ...verification } };
}

export async function dispatchRecordingCaptureRoute({ method, pathname, body, query = {} }, dependencies = {}) {
  const match = pathname.match(/^\/v1\/songs\/([^/]+)\/recordings$/);
  if (!match || !['GET', 'POST'].includes(method)) return null;
  const deps = { ...defaults, ...dependencies }, songId = requireUuid(match[1], 'songId');
  try {
    if (!await deps.song(songId)) fail(404, 'not_found', 'Song was not found.');
    if (method === 'GET') {
      if (Object.keys(query).some(key => key !== 'cursor')) fail(400, 'invalid_recording_capture', 'Use the saved recording continuation cursor only.');
      const cursor = query.cursor ? requireUuid(query.cursor, 'cursor') : null;
      const page = await deps.list(songId, cursor);
      // A failed read is not an empty/shortened history page.
      const recordings = [];
      for (const item of page.recordings) recordings.push(await readVerifiedRecordingCapture(item, deps));
      return { status: 200, body: { recordings, cursor: page.cursor } };
    }
    const manifest = validateRecordingCapture(body, songId), bytes = recordingManifestBytes(manifest), manifestHash = sha256Hex(bytes);
    const existing = await deps.read(songId, manifest.session.id);
    if (existing) return { status: 200, body: { recording: await readVerifiedRecordingCapture(existing, deps, manifestHash), reused: true } };
    const [source, revision] = await Promise.all([deps.source(songId, manifest.sourceAssetId), deps.revision(songId, manifest.session.baseRevisionId)]);
    if (!revision) fail(409, 'recording_capture_revision_mismatch', 'The original capture revision does not belong to this Song.');
    assertRecordingSourceIdentity(manifest, source);
    const original = await deps.asset(manifest.sourceAssetId);
    if (!original || original.sha256 !== manifest.encodedSha256 || original.byteCount !== manifest.session.byteCount) fail(409, 'recording_capture_identity_mismatch', 'The registered original changed before capture verification.');
    await verifyRecordingEncodedStream(manifest, (await deps.download(original.blobName))?.readableStreamBody);
    const saved = await deps.persist({ bytes, contentType: RECORDING_MANIFEST_CONTENT_TYPE, metadata: { kind: 'verified_recording_capture', captureId: manifest.session.id },
      provenance: { source: 'recording_capture_verification_v1', songId, baseRevisionId: manifest.session.baseRevisionId, sourceAssetId: manifest.sourceAssetId } });
    if (saved.asset.sha256 !== manifestHash || saved.asset.byteCount !== bytes.length || !(await readManifestBytes(saved.asset, deps)).equals(bytes)) pending();
    let admission;
    try { admission = await deps.register({ songId, manifest, manifestAsset: saved.asset }); }
    catch (error) {
      // A commit acknowledgement can be lost. Never replace the identity or
      // delete retained bytes; an exact independent read is the only success.
      const recovered = await deps.read(songId, manifest.session.id);
      if (recovered) return { status: 200, body: { recording: await readVerifiedRecordingCapture(recovered, deps, manifestHash), reused: true } };
      if (error instanceof HttpError) throw error;
      pending();
    }
    const committed = await deps.read(songId, manifest.session.id);
    if (!committed) pending();
    return { status: admission.reused ? 200 : 201, body: { recording: await readVerifiedRecordingCapture(committed, deps, manifestHash), reused: admission.reused } };
  } catch (error) {
    if (error?.number === 208 || error?.originalError?.info?.number === 208)
      fail(503, 'recording_capture_storage_unavailable', 'Verified recording history is unavailable until recording capture migration 018 is installed. Original audio upload remains available.');
    throw error;
  }
}
