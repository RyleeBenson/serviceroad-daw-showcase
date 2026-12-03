import { HttpError, requireUuid, sha256Hex, stableUuid, stableJson } from './domain.mjs';
import { getSong, getAsset, isSongAssetLinked } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import * as references from './phase-a-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { configuredAudioPerceptionAttempts } from './audio-perception-native.mjs';

const pathPattern = /^\/v1\/songs\/([^/]+)\/references\/([^/]+)\/perception(?:\/([^/]+)(?:\/(cancel|recover))?)?$/;
const fail = (status, code, message, details) => { throw new HttpError(status, code, message, details); };
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const perceptionBinding = (planValue, refs) => sha256Hex(stableJson({ revisionId: String(planValue?.currentRevision?.id ?? '').toLowerCase(), document: planValue?.currentRevision?.document ?? null, references: refs.map(item => ({ id: item.id.toLowerCase(), contentHash: item.contentHash })).sort((a,b)=>a.id.localeCompare(b.id)) }));
async function sourceBytes(asset) {
  const response = await downloadBlob(asset.blobName), chunks = [];
  let size = 0;
  for await (const chunk of response.readableStreamBody) {
    size += chunk.length;
    if (size > 128 * 1024 * 1024) fail(413, 'perception_source_too_large', 'Select a supported bounded source before listening.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (sha256Hex(bytes) !== asset.sha256) fail(409, 'perception_source_changed', 'The original audio no longer matches its saved hash.');
  return bytes;
}

/** Perception never accepts model output from the client. New dispatch defaults off; the explicitly configured pilot uses its separate native admission and budget boundary. */
export async function dispatchAudioPerceptionRoute({ method, pathname, body, idempotencyKey }, {
  song = getSong, plan = getSongPlan, asset = getAsset, linked = isSongAssetLinked,
  repo = references, readSource = sourceBytes, attempts = configuredAudioPerceptionAttempts()
} = {}) {
  const match = pathname.match(pathPattern);
  if (!match) return null;
  const songId = requireUuid(match[1], 'songId'), referenceId = requireUuid(match[2], 'referenceId');
  const attemptId = match[3] ? requireUuid(match[3], 'attemptId') : null, action = match[4];
  if (!await song(songId)) fail(404, 'not_found', 'Song was not found.');
  if (!attempts) fail(503, 'audio_perception_unqualified', 'Native audio listening is disabled until the provider, source sharing, costs and musical qualification are approved. Original audio and manual reference notes remain available.');
  async function attachCompleted(attempt, reused = false) {
    if (attempt.status !== 'completed' || attempt.eligibleForAdmission !== true) return { status: 202, body: { attempt, ...(reused ? { reused: true } : {}) } };
    const binding = attempt.identity;
    if (!same(binding?.songId, songId) || !same(binding?.sourceReferenceId, referenceId)) fail(409, 'perception_identity_mismatch', 'Saved evidence belongs to a different Song or source reference.');
    const observationSet = attempt.result?.observationSet ?? attempt.observationSet;
    if (!observationSet) fail(502, 'perception_result_missing', 'The saved listening attempt has no validated observations.');
    const { validateAudioObservationSet } = await import('./audio-perception-contract.mjs');
    const alreadyAttached = async () => {
      const reference = (await repo.listMusicReferences(songId)).find(item => item.provenance?.perceptionAttemptId === binding.attemptId);
      if (!reference) return null;
      validateAudioObservationSet(observationSet, { snapshot: reference, sourceReferenceId: referenceId });
      if (reference.audioObservationSet?.contentHash !== observationSet.contentHash) fail(409, 'perception_attachment_changed', 'The attached observation set differs from this retained response.');
      return reference;
    };
    const attached = await alreadyAttached();
    if (attached) return { status: 200, body: { attempt, reference: attached, reused: true } };
    const current = await plan(songId);
    if (!same(current?.currentRevision?.id, binding.baseRevisionId)) return { status: 409, body: { attempt, stale: true, message: 'The Song changed while listening. Findings are retained on the original revision and were not accepted.' } };
    const currentReferences = await repo.listMusicReferences(songId);
    if (binding.bindingHash && perceptionBinding(current,currentReferences) !== binding.bindingHash) return {status:409,body:{attempt,stale:true,message:'The bound Song or reference set changed. Findings remain an unaccepted candidate.'}};
    const source = currentReferences.find(item => same(item.id, referenceId));
    if (!source || source.contentHash !== binding.sourceReferenceContentHash) fail(409, 'stale_reference', 'The source changed before retained findings could be attached.');
    const original = await asset(source.assetId ?? source.sourceAsset?.assetId);
    if (!original || !same(original.id, source.assetId ?? source.sourceAsset?.assetId) || !await linked(songId, original.id) || original.sha256 !== (source.sourceAsset?.sha256 ?? source.sha256)) fail(409, 'perception_source_changed', 'The original source identity or Song linkage changed.');
    validateAudioObservationSet(observationSet, { snapshot: source, sourceReferenceId: referenceId });
    const { id: _id, contentHash: _hash, createdAt: _created, ...snapshot } = structuredClone(source);
    delete snapshot.review;
    snapshot.audioObservationSet = observationSet;
    snapshot.reviewState = 'needs_review';
    snapshot.provenance = { ...snapshot.provenance, perceptionAttemptId: binding.attemptId, perceptionSourceReferenceId: referenceId };
    if (attempts.admitAttachment) {
      const admission = await attempts.admitAttachment({songId,attemptId:binding.attemptId});
      if (!admission.admitted || admission.attempt.eligibleForAdmission !== true) return {status:202,body:{attempt:admission.attempt}};
    }
    let saved;
    try { saved = await repo.replaceMusicReferenceAndRebindPlan({ songId, baseRevisionId: binding.baseRevisionId, supersedesReferenceId: referenceId, expectedReferenceContentHash: binding.sourceReferenceContentHash, expectedPerceptionBindingHash: binding.bindingHash, snapshot, summary: 'Source listening evidence saved for review' }); }
    catch (error) {
      // A lost commit acknowledgement or concurrent identical attachment is not permission for another inference.
      const retained = await alreadyAttached();
      if (retained) return { status: 200, body: { attempt, reference: retained, reused: true } };
      throw error;
    }
    if (saved.stale) {
      const retained = await alreadyAttached();
      if (retained) return { status: 200, body: { attempt, reference: retained, reused: true } };
      return { status: 409, body: { attempt, stale: true, message: 'The Song changed while listening. Findings are retained on the original revision and were not accepted.' } };
    }
    return { status: 201, body: { attempt, reference: saved.reference, ...(reused ? { reused: true } : {}), ...(saved.plan ? { plan: saved.plan } : {}) } };
  }
  if (attemptId) {
    const prior = await attempts.read({ songId, attemptId });
    if (prior.status === 'not_found') fail(404, 'not_found', 'This Song has no saved listening attempt with that identity.');
    if (!same(prior.identity?.sourceReferenceId, referenceId)) fail(409, 'perception_identity_mismatch', 'The listening attempt belongs to a different source reference.');
    if (method === 'GET' && !action) return { status: 200, body: { attempt: prior } };
    if (method === 'POST' && action === 'cancel') return { status: 200, body: { attempt: await attempts.cancel({ songId, attemptId }) } };
    if (method === 'POST' && action === 'recover') return attachCompleted(await attempts.recoverResponse({ songId, attemptId }), true);
    return null;
  }
  if (method === 'GET') {
    const source=(await repo.listMusicReferences(songId)).find(item=>same(item.id,referenceId));
    if(!source)fail(404,'not_found','This active source reference was not found.');
    const capability=attempts.capability?await attempts.capability(source,{isDescendant:ancestorReferenceId=>repo.isMusicReferenceDescendant?repo.isMusicReferenceDescendant({songId,referenceId:source.id,ancestorReferenceId}):Promise.resolve(false)}):{enabled:false,canStart:false,reasonCode:'disabled',message:'New listening is unavailable; saved findings remain available.',sourceReferenceId:source.id,sourceReferenceContentHash:source.contentHash};
    return {status:200,body:{capability}};
  }
  if (method !== 'POST') return null;
  if (!body || Object.keys(body).some(key => !['baseRevisionId', 'contentHash'].includes(key))) fail(400, 'invalid_perception_request', 'Supply only the current revision and reference content hash.');
  const baseRevisionId = requireUuid(body.baseRevisionId, 'baseRevisionId');
  if (!/^[a-f0-9]{64}$/.test(body.contentHash ?? '')) fail(400, 'invalid_perception_request', 'Use the exact saved reference content hash.');
  const key = String(idempotencyKey ?? '');
  if (key.length < 8 || key.length > 200) fail(400, 'invalid_perception_request', 'Idempotency-Key must contain 8–200 characters.');
  const identity = stableUuid(`audio-perception:${songId}:${key}`);
  const prior = await attempts.read({ songId, attemptId: identity });
  // Replay is handled before current-state checks. An uncertain request never
  // dispatches again merely because the browser missed its response.
  if (prior.status !== 'not_found') {
    if (!same(prior.identity?.sourceReferenceId, referenceId) || !same(prior.identity?.baseRevisionId, baseRevisionId)
      || prior.identity?.sourceReferenceContentHash !== body.contentHash) fail(409, 'perception_idempotency_conflict', 'This key belongs to a different listening request.');
    return attachCompleted(prior, true);
  }
  let enteringAttempt=false;
  try {
  if (attempts.dispatchEnabled === false) fail(503,'audio_perception_disabled','New listening is disabled. Existing receipts, cancellation and saved-response recovery remain available.');
  const current = await plan(songId);
  if (!same(current?.currentRevision?.id, baseRevisionId)) fail(409, 'stale_plan_revision', 'The Song changed. Reopen its current revision before listening.');
  const initialReferences = await repo.listMusicReferences(songId);
  const source = initialReferences.find(reference => same(reference.id, referenceId));
  if (!source || source.contentHash !== body.contentHash) fail(409, 'stale_reference', 'The source findings changed. Reopen the current reference.');
  if (!same(source.songId ?? source.sourceAsset?.songId, songId)) fail(409, 'perception_source_changed', 'The source reference belongs to a different Song.');
  if (source.kind !== 'audio') fail(400, 'invalid_perception_source', 'Listening requires an original audio reference.');
  const original = await asset(source.assetId ?? source.sourceAsset?.assetId);
  if (!original || !same(original.id, source.assetId ?? source.sourceAsset?.assetId) || !await linked(songId, original.id) || original.sha256 !== (source.sourceAsset?.sha256 ?? source.sha256)) fail(409, 'perception_source_changed', 'Use an unchanged original audio asset attached to this Song.');
  const bind = perceptionBinding;
  const bindingHash = bind(current, initialReferences);
  const beforeDispatch = async () => {
    const latest = await plan(songId), refs = await repo.listMusicReferences(songId);
    if (!same(latest?.currentRevision?.id, baseRevisionId) || bind(latest,refs) !== bindingHash) fail(409,'perception_inputs_changed','The Song, protection state or references changed before listening.');
    const saved = refs.find(item => same(item.id,referenceId));
    if (!saved || saved.contentHash !== body.contentHash) fail(409,'stale_reference','The original reference changed before listening.');
    const latestAsset = await asset(original.id);
    if (!latestAsset || !same(latestAsset.id,original.id) || latestAsset.sha256 !== original.sha256 || String(latestAsset.byteCount ?? '') !== String(original.byteCount ?? '') || !await linked(songId,original.id)) fail(409,'perception_source_changed','The original asset or Song linkage changed before listening.');
    if (repo.assertAudioPerceptionAdmission) await repo.assertAudioPerceptionAdmission({songId,baseRevisionId,planDocumentHash:sha256Hex(stableJson(current.currentRevision.document ?? null)),referenceIdentities:initialReferences.map(item=>({id:item.id,contentHash:item.contentHash})),referenceId,contentHash:body.contentHash});
    else if (bind(await plan(songId),await repo.listMusicReferences(songId)) !== bindingHash) fail(409,'perception_inputs_changed','The Song or references changed during source checks.');
  };
  enteringAttempt=true;
  const attempt = await attempts.start({ snapshot: source, bytes: await readSource(original), sourceReferenceId: referenceId, attemptId: identity, baseRevisionId, bindingHash, beforeDispatch });
  if(attempt.retainedCompatibleAttempt){
    return {status:202,body:{attempt,reused:false,retainedCompatibleAttempt:true,attached:false,retainedSourceReferenceId:attempt.identity.sourceReferenceId,message:'An earlier listening attempt for this source is unresolved or unaccepted. Its original identity is retained for review; no completed evidence was reused and no new request was sent.'}};
  }
  if(attempt.reusedCompatibleEvidence && attempt.status === 'completed' && attempt.eligibleForAdmission === true){
    // Retain the original observation/attempt identity. A role correction or
    // different wrapper never rewrites what the earlier provider observed.
    return {status:200,body:{attempt,reused:true,attached:false,retainedSourceReferenceId:attempt.identity.sourceReferenceId,message:'Compatible source evidence is retained on its original reference. Review or derive a corrected snapshot from that evidence; no new listening request was sent.'}};
  }
  return attachCompleted(attempt);
  } catch (error) {
    if(!enteringAttempt && error instanceof HttpError) error.details={...(error.details??{}),admission:'not_started'};
    throw error;
  }
}
