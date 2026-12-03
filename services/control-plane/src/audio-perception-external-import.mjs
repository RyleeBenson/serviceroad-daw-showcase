import { fileURLToPath } from 'node:url';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { downloadBlob } from './blob.mjs';
import { getAsset, isSongAssetLinked } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import * as references from './phase-a-repository.mjs';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { validateAudioObservationSet } from './audio-perception-contract.mjs';
import { trustedAudioQualificationReceipts } from './audio-perception-qualification-registry.mjs';
import { qualificationFiles, qualificationBlobName, qualificationImportId, qualificationManifestHash, validateQualificationManifest, verifyQualificationFileBytes, verifyExternalQualification } from './audio-perception-external-verifier.mjs';

const fail = (status, code, message) => { throw new HttpError(status, code, message); };
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const clone = value => JSON.parse(stableJson(value));
const integrity = () => fail(409, 'external_receipt_integrity', 'Saved external listener evidence failed its source or integrity check.');
const rootDirectory = fileURLToPath(new URL('../work/perception-provider-evidence/', import.meta.url));
async function boundedBlob(name, expectedBytes) {
  const response = await downloadBlob(name, 0, expectedBytes + 1, { abortSignal: AbortSignal.timeout(120000) });
  const stream = response?.readableStreamBody, chunks = []; let size = 0;
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw new Error('Private evidence has no readable body.');
  try {
    for await (const chunk of stream) { size += chunk.length; if (size > expectedBytes) throw new Error('Private evidence exceeded its exact byte count.'); chunks.push(Buffer.from(chunk)); }
    if (size !== expectedBytes) throw new Error('Private evidence is incomplete.');
    return Buffer.concat(chunks);
  } finally { stream.destroy?.(); }
}
export const externalQualificationImportCapability = Object.freeze({ providerDispatchEnabled: false, generalListeningQualified: false, permitsClientEvidence: false, origin: 'external_qualification', maximumSelectedSeconds: 5 });

/** A retained-receipt bridge only. The reviewed registry is server-owned; neither
 * API callers nor model output can supply a registry entry, bytes, paths or flags.
 * Production storage remains the existing private immutable Blob backend.
 */
export function createExternalQualificationImporter({ trustRegistry = trustedAudioQualificationReceipts,
  readEvidence = (attemptId, name, expectedBytes) => boundedBlob(qualificationBlobName(attemptId, name), expectedBytes),
  readSource = asset => boundedBlob(asset.blobName, Number(asset.byteCount)), asset = getAsset, linked = isSongAssetLinked,
  plan = getSongPlan, repo = references, now = () => new Date().toISOString(),
  store = createCompositionEvidenceStore({ namespace: 'perception-provider-evidence', rootDirectory, historicalReader: null })
} = {}) {
  const registry = new Map();
  for (const entry of trustRegistry) {
    const manifest = validateQualificationManifest(entry), key = requireUuid(manifest.externalAttemptId, 'externalAttemptId');
    if (registry.has(key)) throw new TypeError('Duplicate server-owned qualification attempt.');
    registry.set(key, manifest);
  }
  const scope = (songId, receiptId) => ({ runId: requireUuid(songId, 'songId'), attemptId: requireUuid(receiptId, 'receiptId') });
  const event = async (songId, receiptId, eventType) => (await store.readEvent({ ...scope(songId, receiptId), eventType }))?.payload ?? null;
  function trusted(externalAttemptId, songId) {
    const manifest = registry.get(requireUuid(externalAttemptId, 'externalAttemptId'));
    if (!manifest || !same(manifest.source.songId, songId)) fail(403, 'external_receipt_untrusted', 'This external receipt has no reviewed server-side trust anchor for this Song.');
    return manifest;
  }
  async function load({ songId, receiptId }) {
    const started = await event(songId, receiptId, 'started');
    if (!started) return null;
    const manifest = trusted(started.identity?.externalAttemptId, songId), identity = started.identity;
    if (started.schemaVersion !== 1 || identity?.origin !== 'external_qualification' || !same(identity.songId, songId) || identity.receiptId !== receiptId || qualificationImportId(songId, manifest) !== receiptId || identity.trustedManifestHash !== qualificationManifestHash(manifest) || identity.providerDispatchOccurred !== false || started.snapshot?.id !== identity.sourceReferenceId || started.snapshot?.contentHash !== identity.sourceReferenceContentHash) integrity();
    requireUuid(identity.baseRevisionId, 'baseRevisionId');
    const { id: _id, contentHash: sourceHash, createdAt: _created, ...snapshot } = started.snapshot;
    if (sha256Hex(stableJson(snapshot)) !== sourceHash || !Number.isFinite(Date.parse(identity.importedAt))) integrity();
    const raw = await event(songId, receiptId, 'raw_response'), completed = await event(songId, receiptId, 'completed'), failed = await event(songId, receiptId, 'validation_failed'), admission = await event(songId, receiptId, 'admission');
    if (admission && !['apply', 'cancel'].includes(admission.action)) integrity();
    if (raw) {
      if (raw.trustedManifestHash !== identity.trustedManifestHash || !raw.files) integrity();
      verifyQualificationFileBytes(manifest, Object.fromEntries(qualificationFiles.map(name => [name, Buffer.from(raw.files[name] ?? '', 'base64')])));
    }
    if (completed) {
      if (!raw) integrity();
      const set = validateAudioObservationSet(completed.result?.observationSet, { snapshot: started.snapshot, receipt: completed.result?.receipt });
      const association = set.execution.importAssociation;
      if (set.execution.attemptId !== identity.externalAttemptId || set.execution.callReceiptHash !== manifest.files['call-receipt.json'].sha256 || set.execution.requestHash !== manifest.files['provider-request.json'].sha256 || set.execution.responseHash !== manifest.files['provider-response.raw.json'].sha256 || association.receiptId !== receiptId || association.importedAt !== identity.importedAt || association.baseRevisionId !== identity.baseRevisionId || association.trustedManifestHash !== identity.trustedManifestHash || association.sourceReferenceContentHash !== identity.sourceReferenceContentHash || set.execution.evidenceClass !== manifest.evidenceClass) integrity();
    }
    return { started, manifest, raw, completed, failed, admission };
  }
  function publicState(loaded) {
    if (!loaded) return { status: 'not_found' };
    const { started, completed, failed, raw, admission } = loaded;
    const cancelled = admission?.action === 'cancel';
    return { identity: clone(started.identity), status: cancelled ? 'cancelled' : failed ? 'validation_failed' : completed ? 'completed' : raw ? 'response_saved' : 'importing', hasRawResponse: Boolean(raw), eligibleForAdmission: !cancelled && !failed && Boolean(completed), providerDispatchOccurred: false,
      ...(completed ? { observationSet: completed.result.observationSet } : {}), ...(failed ? { failure: failed } : {}), ...(admission?.action === 'apply' ? { admissionStarted: true } : {}) };
  }
  const read = async args => publicState(await load(args));
  async function originalFor(snapshot, manifest) {
    const original = await asset(snapshot.assetId ?? snapshot.sourceAsset?.assetId), source = manifest.source;
    if (!original || !same(original.id, source.assetId) || !await linked(source.songId, original.id) || original.sha256 !== source.sha256 || Number(original.byteCount) !== source.byteCount || original.sampleRateHz !== source.sampleRateHz || original.channels !== source.channels) fail(409, 'external_source_changed', 'The original audio identity, metadata or Song linkage changed.');
    const bytes = await readSource(original);
    if (!(bytes instanceof Uint8Array) || bytes.length !== source.byteCount || sha256Hex(bytes) !== source.sha256) integrity();
    return bytes;
  }
  async function recover(args) {
    let loaded = await load(args);
    if (!loaded) fail(404, 'not_found', 'This Song has no saved external listener import.');
    if (loaded.failed || loaded.completed || loaded.admission?.action === 'cancel') return publicState(loaded);
    const { manifest, started } = loaded;
    let files;
    if (loaded.raw) files = Object.fromEntries(qualificationFiles.map(name => [name, Buffer.from(loaded.raw.files[name], 'base64')]));
    else {
      files = Object.fromEntries(await Promise.all(qualificationFiles.map(async name => [name, await readEvidence(manifest.externalAttemptId, name, manifest.files[name].byteCount)])));
      verifyQualificationFileBytes(manifest, files);
      // Hash-pinned raw bytes precede ANY JSON/schema parsing. Keep requests and
      // response bodies private; public import state contains only bounded facts.
      await store.append({ ...scope(args.songId, args.receiptId), eventType: 'raw_response', payload: { trustedManifestHash: started.identity.trustedManifestHash, files: Object.fromEntries(qualificationFiles.map(name => [name, Buffer.from(files[name]).toString('base64')])) } });
    }
    const originalBytes = await originalFor(started.snapshot, manifest);
    let result;
    try { result = verifyExternalQualification({ manifest, files, originalBytes, snapshot: started.snapshot, baseRevisionId: started.identity.baseRevisionId, importedAt: started.identity.importedAt }); }
    catch {
      await store.append({ ...scope(args.songId, args.receiptId), eventType: 'validation_failed', payload: { code: 'external_receipt_invalid', message: 'The retained external receipt is malformed, incomplete, refused, inconsistent or outside its approved bounds. No provider request was made during import.' } });
      return read(args);
    }
    await store.append({ ...scope(args.songId, args.receiptId), eventType: 'completed', payload: { result } });
    return read(args);
  }
  async function start({ songId, sourceReferenceId, contentHash, baseRevisionId, externalAttemptId }) {
    songId = requireUuid(songId, 'songId'); sourceReferenceId = requireUuid(sourceReferenceId, 'sourceReferenceId'); baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId');
    if (!/^[a-f0-9]{64}$/.test(contentHash ?? '')) fail(400, 'invalid_external_import', 'Use the exact saved reference content hash.');
    const manifest = trusted(externalAttemptId, songId), receiptId = qualificationImportId(songId, manifest), args = { songId, receiptId };
    const previous = await load(args);
    const verifyReplay = saved => { const identity = saved.started.identity; if (identity.sourceReferenceId !== sourceReferenceId || identity.sourceReferenceContentHash !== contentHash || identity.baseRevisionId !== baseRevisionId) fail(409, 'external_import_conflict', 'This external receipt is already associated with a different reference or revision.'); };
    if (previous) { verifyReplay(previous); return recover(args); }
    const current = await plan(songId);
    if (!same(current?.currentRevision?.id, baseRevisionId)) fail(409, 'stale_plan_revision', 'Reopen the current Song revision before importing retained listening evidence.');
    const snapshot = (await repo.listMusicReferences(songId)).find(value => same(value.id, sourceReferenceId));
    if (!snapshot || snapshot.contentHash !== contentHash) fail(409, 'stale_reference', 'Use the current immutable source reference.');
    if (snapshot.kind !== 'audio' || !same(snapshot.songId ?? snapshot.sourceAsset?.songId, songId)) fail(409, 'external_source_changed', 'The audio reference belongs to another Song.');
    const { id: _id, contentHash: _hash, createdAt: _created, ...unsigned } = snapshot;
    if (sha256Hex(stableJson(unsigned)) !== contentHash) integrity();
    const identity = { origin: 'external_qualification', songId, receiptId, externalAttemptId: manifest.externalAttemptId, sourceReferenceId, sourceReferenceContentHash: contentHash, baseRevisionId, importedAt: now(), trustedManifestHash: qualificationManifestHash(manifest), providerDispatchOccurred: false };
    try { await store.append({ ...scope(songId, receiptId), eventType: 'started', payload: { schemaVersion: 1, identity, snapshot } }); }
    catch (error) { const retained = await load(args); if (!retained) throw error; verifyReplay(retained); }
    return recover(args);
  }
  async function cancel(args) {
    if (!await load(args)) fail(404, 'not_found', 'This Song has no saved external listener import.');
    try { await store.append({ ...scope(args.songId, args.receiptId), eventType: 'admission', payload: { action: 'cancel' } }); }
    catch (error) { const retained = await load(args); if (retained?.admission?.action !== 'apply') throw error; return { ...publicState(retained), cancellationUnavailable: true, message: 'Attachment has already started. Its source findings remain saved and can be reviewed or corrected.' }; }
    return read(args);
  }
  async function attach(args) {
    const loaded = await load(args), state = publicState(loaded);
    if (!loaded) fail(404, 'not_found', 'This Song has no saved external listener import.');
    if (!state.eligibleForAdmission) return { status: 202, body: { importReceipt: state, applied: false } };
    const identity = state.identity, set = state.observationSet;
    const alreadyAttached = async () => {
      const reference = (await repo.listMusicReferences(identity.songId)).find(value => value.provenance?.externalQualificationImportId === identity.receiptId);
      if (!reference) return null;
      validateAudioObservationSet(reference.audioObservationSet, { snapshot: reference, sourceReferenceId: identity.sourceReferenceId });
      if (reference.audioObservationSet.contentHash !== set.contentHash) integrity();
      return reference;
    };
    const existing = await alreadyAttached(); if (existing) return { status: 200, body: { importReceipt: state, reference: existing, reused: true } };
    const stale = () => ({ status: 409, body: { importReceipt: state, stale: true, applied: false, message: 'The Song or source changed. Retained findings remain an unaccepted candidate on the import’s original revision.' } });
    const current = await plan(identity.songId), source = (await repo.listMusicReferences(identity.songId)).find(value => same(value.id, identity.sourceReferenceId));
    if (!same(current?.currentRevision?.id, identity.baseRevisionId) || !source || source.contentHash !== identity.sourceReferenceContentHash) return stale();
    await originalFor(source, loaded.manifest);
    validateAudioObservationSet(set, { snapshot: source, sourceReferenceId: identity.sourceReferenceId });
    try { await store.append({ ...scope(args.songId, args.receiptId), eventType: 'admission', payload: { action: 'apply' } }); }
    catch (error) { const retained = await load(args); if (retained?.admission?.action !== 'cancel') throw error; return { status: 202, body: { importReceipt: publicState(retained), applied: false } }; }
    const { id: _id, contentHash: _hash, createdAt: _created, ...snapshot } = clone(source); delete snapshot.review;
    snapshot.audioObservationSet = set; snapshot.reviewState = 'needs_review';
    snapshot.provenance = { ...snapshot.provenance, externalQualificationImportId: identity.receiptId, externalQualificationAttemptId: identity.externalAttemptId, perceptionSourceReferenceId: identity.sourceReferenceId };
    let saved;
    try { saved = await repo.replaceMusicReferenceAndRebindPlan({ songId: identity.songId, baseRevisionId: identity.baseRevisionId, supersedesReferenceId: identity.sourceReferenceId, expectedReferenceContentHash: identity.sourceReferenceContentHash, snapshot, summary: 'External listening receipt imported; source findings need review' }); }
    catch (error) { const retained = await alreadyAttached(); if (retained) return { status: 200, body: { importReceipt: state, reference: retained, reused: true } }; if (['stale_reference', 'production_source_changed'].includes(error.code)) return stale(); throw error; }
    if (saved.stale) { const retained = await alreadyAttached(); if (retained) return { status: 200, body: { importReceipt: state, reference: retained, reused: true } }; return stale(); }
    return { status: 201, body: { importReceipt: state, reference: saved.reference, ...(saved.plan ? { plan: saved.plan } : {}) } };
  }
  return Object.freeze({ enabled: registry.size > 0, start, read, recover, cancel, attach });
}
