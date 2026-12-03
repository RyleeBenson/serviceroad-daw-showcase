import { createHash } from 'node:crypto';
import { assetBlobName, downloadBlob } from './blob.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { createArrangementOperations } from './arrangement-api.mjs';
import { recordingProtectionCapabilities } from './arrangement-recording-protection.mjs';
import { ARRANGEMENT_HEADROOM_POLICY, compileArrangementRender } from './arrangement-renderer.mjs';
import { findArrangementRender, registerArrangementRender, retainArrangementProductionCandidate } from './arrangement-repository.mjs';
import { findAssetByHash, insertAssetRecord } from './repository.mjs';
import { PRODUCTION_JOB_LIMITS, productionResponseBinding, verifyProductionResponseReceipt } from './production-jobs.mjs';
import { arrangementRenderEvidence, configuredArrangementRenderJobs, arrangementRenderEnabled } from './arrangement-render-runtime.mjs';

const jsonValue = value => JSON.parse(JSON.stringify(value));
const hash = value => sha256Hex(stableJson(jsonValue(value)));
const fail = (status, code, message) => { throw new HttpError(status, code, message); };
const scope = job => ({ runId: job.songId, attemptId: job.attemptId });
const sourceFailure = value => {
  if (value?.missingRevision) fail(404, 'not_found', 'The saved Song revision was not found.');
  if (value?.arrangementMissing || !value?.arrangement) fail(409, 'arrangement_not_saved', 'Save an arrangement before rendering.');
  if (value.invalidPlan || value.invalidPlanAsset) fail(409, 'arrangement_source_changed', 'The saved arrangement sources could not be verified.');
};
function sourceBinding(saved, producer) {
  const compiled = compileArrangementRender(saved.arrangement), ids = new Set(compiled.inputAssetIds);
  const assets = saved.assets.filter(asset => ids.has(asset.id.toLowerCase())).map(asset => ({ id: asset.id.toLowerCase(), sha256: asset.sha256, byteCount: asset.byteCount, blobName: asset.blobName, sampleRateHz: asset.sampleRateHz ?? null, channels: asset.channels ?? null })).sort((a, b) => a.id.localeCompare(b.id));
  if (assets.length !== ids.size) fail(409, 'arrangement_source_changed', 'An audible source is missing from this Song.');
  return { planRevisionId: saved.planRevisionId, documentHash: hash(saved.document ?? { arrangement: saved.arrangement }), arrangementHash: hash(saved.arrangement), assets,
    ...(producer ? { currentRevisionId: saved.currentRevisionId, referenceHash: hash(saved.references ?? []), reviewHash: hash(saved.planReview ?? null) } : {}) };
}
function publicOutput(output) {
  return output ? { assetId: output.asset.id, sha256: output.asset.sha256, planRevisionId: output.planRevisionId, contentUrl: `/control/v1/assets/${output.asset.id}/content`, automaticallyAccepted: false } : null;
}
function matchesRender(render, artifact) {
  return render && render.asset?.id?.toLowerCase() === artifact.asset.id.toLowerCase() && render.asset.sha256 === artifact.asset.sha256 &&
    render.planRevisionId.toLowerCase() === artifact.planRevisionId.toLowerCase() && render.arrangementId.toLowerCase() === artifact.arrangementId.toLowerCase() &&
    Number(render.asset.byteCount) === Number(artifact.asset.byteCount) && render.sampleRateHz === artifact.sampleRateHz && render.decodedSampleCount === artifact.decodedSampleCount && render.channels === artifact.channels &&
    render.activeClipCount === artifact.activeClipCount && render.durationMs === artifact.durationMs &&
    hash((render.sourceAssetIds ?? []).map(id => id.toLowerCase()).sort()) === hash(artifact.sourceAssetIds.map(id => id.toLowerCase()).sort()) &&
    (!artifact.headroom || hash(render.headroom ?? null) === hash(artifact.headroom)) &&
    (render.productionDisposition || hash(render.recordingProtection ?? null) === hash(artifact.recordingProtection ?? null)) &&
    (!artifact.productionCompilation || hash(render.productionCompilation ?? null) === hash(artifact.productionCompilation));
}

// Recovery of a verified upload is explicit. A committed SQL asset is checked
// cheaply by every replacement worker; unregistered large blobs are read only
// when the artist requests recovery of that same attempt.
async function recoverUploadedAsset({ rendered, upload }) {
  if (!upload || upload.sha256 !== rendered.output.sha256 || upload.byteCount !== rendered.output.byteCount || upload.blobName !== assetBlobName(requireUuid(upload.id, 'assetId'), upload.sha256)) throw new Error('Saved arrangement upload identity failed verification.');
  let result;
  try { result = await downloadBlob(upload.blobName); }
  catch (error) { if (error.statusCode === 404 && error.code === 'BlobNotFound') return null; throw error; }
  if (!result.readableStreamBody) throw new Error('Saved upload has no readable content.');
  const digest = createHash('sha256'); let bytes = 0;
  try { for await (const chunk of result.readableStreamBody) { bytes += chunk.length; if (bytes > rendered.output.byteCount) throw new Error('Saved upload exceeds its exact byte count.'); digest.update(chunk); } }
  finally { result.readableStreamBody.destroy?.(); }
  if (bytes !== rendered.output.byteCount || digest.digest('hex') !== rendered.output.sha256) throw new Error('Saved upload does not match the retained rendered WAV.');
  const input = { id: upload.id, sha256: upload.sha256, byteCount: upload.byteCount, blobName: upload.blobName, contentType: 'audio/wav', durationMs: rendered.durationMs, sampleRateHz: rendered.sampleRateHz, channels: rendered.channels,
    metadata: { role: 'arrangement_render', ...(rendered.headroom ? { headroom: rendered.headroom } : {}), planRevisionId: rendered.planRevisionId, arrangementId: rendered.arrangementId, decodedSampleCount: rendered.decodedSampleCount, ...(rendered.recordingProtection ? { recordingProtection: rendered.recordingProtection } : {}) },
    provenance: { source: 'service_road_arrangement_render', recoveredUpload: true, songId: rendered.songId, planRevisionId: rendered.planRevisionId, arrangementId: rendered.arrangementId, sourceAssetIds: rendered.sourceAssetIds }, createdAt: new Date() };
  try { return (await insertAssetRecord(input)).asset; }
  catch (error) { const saved = await findAssetByHash(input.sha256); if (saved) return saved; throw error; }
}

export function createArrangementRenderService({ operations = createArrangementOperations(), jobs = configuredArrangementRenderJobs(), evidence = arrangementRenderEvidence,
  findRender = findArrangementRender, registerRender = registerArrangementRender, retainCandidate = retainArrangementProductionCandidate,
  findAsset = findAssetByHash, recoverUpload = recoverUploadedAsset, limits = PRODUCTION_JOB_LIMITS, productionRuntime = {}, enabled = arrangementRenderEnabled(), coordinatorReady = null } = {}) {
  let lastWorkerId = null;
  const ready = () => coordinatorReady ? coordinatorReady() : jobs.coordinatorReady('cpu_arrangement');
  async function reportCoordinator({ workerId = lastWorkerId, ready: available = true } = {}) { if (workerId) await jobs.reportWorker({ workerId, kind: 'cpu_arrangement', ready: available }); }
  async function capabilities() { const available = enabled && await ready(); return { enabled, available, durable: true, execution: 'cpu', reason: !enabled ? 'Durable CPU rendering is disabled.' : available ? null : 'A live durable CPU coordinator is not reporting ready.' }; }
  const read = (job, eventType) => evidence.readEvent({ ...scope(job), eventType });
  const verified = async (job, eventType) => verifyProductionResponseReceipt(job, await read(job, 'started'), await read(job, eventType));
  async function retain(job, eventType, value) {
    const payload = { responseBinding: productionResponseBinding(job), value: jsonValue(value) };
    try { await evidence.append({ ...scope(job), eventType, payload }); }
    catch (error) { const saved = await verified(job, eventType); if (!saved || hash(saved.payload) !== hash(payload)) throw error; }
    const saved = await verified(job, eventType);
    if (!saved || hash(saved.payload) !== hash(payload)) throw new Error('Arrangement artifact readback failed.');
    return saved;
  }
  async function preflight(job, started) {
    const saved = await operations.getSavedSource(job.songId, job.baseRevisionId, { production: true }); sourceFailure(saved);
    if (hash(sourceBinding(saved, Boolean(started.payload.compilationHash))) !== started.payload.sourceHash) fail(409, 'arrangement_snapshot_changed', 'The Song root, exact sources, or protection evidence changed after admission.');
    if (started.payload.compilationHash) await operations.validateProducerAdmission(job.songId, job.baseRevisionId, started.payload.compilationHash);
  }
  async function status(key) {
    const started = await read(key, 'started');
    if (!started || started.payload.ownerKey !== key.ownerKey || started.payload.songId !== key.songId) return null;
    const internal = await jobs.find(key), job = internal ? await jobs.get(key) : { attemptId: key.attemptId, songId: key.songId, baseRevisionId: started.payload.baseRevisionId, status: 'admission_pending' };
    if (!internal) { const gate = await read(key, 'admission'); return { ...job, ...(gate?.payload?.action === 'cancel' ? { status: 'cancelled', cancelRequested: true } : {}), requestKey: started.payload.requestKey }; }
    const raw = await verified(internal, 'raw_response'), completed = await verified(internal, 'completed');
    return { ...job, requestKey: started.payload.requestKey, kind: 'arrangement_render',
      technicalStatus: raw ? 'output_saved' : job.provider?.status === 'unknown' ? 'outcome_unknown' : job.status,
      retainedOutput: publicOutput(raw?.payload.value),
      ...(completed ? { status: completed.payload.value.status, ...completed.payload.value } : {}) };
  }
  async function admit({ ownerKey, songId, planRevisionId, compilationHash = null, idempotencyKey }) {
    requireUuid(songId, 'songId'); requireUuid(planRevisionId, 'planRevisionId');
    if (compilationHash !== null && !/^[a-f0-9]{64}$/.test(compilationHash)) fail(400, 'invalid_production_compilation_hash', 'Use the exact saved producer compilation hash.');
    const requestKey = idempotencyKey ?? `revision:${planRevisionId}:${compilationHash ?? 'arrangement'}`;
    if (typeof requestKey !== 'string' || !/^[\x21-\x7e]{8,200}$/.test(requestKey)) fail(400, 'invalid_idempotency_key', 'Use an Idempotency-Key of 8–200 printable characters.');
    const attemptId = stableUuid(`arrangement-render:${ownerKey}:${songId}:${requestKey}`), key = { ownerKey, songId, attemptId };
    let started = await read(key, 'started');
    const firstAdmission = !started;
    if (started) {
      const value = started.payload;
      if (value.ownerKey !== ownerKey || value.songId !== songId || value.baseRevisionId !== planRevisionId || value.compilationHash !== compilationHash) fail(409, 'arrangement_idempotency_conflict', 'This render key belongs to another immutable request.');
    } else {
      if (!enabled) fail(503, 'arrangement_worker_disabled', 'Durable CPU arrangement rendering is not enabled on this server.');
      if (!await ready()) fail(503, 'arrangement_worker_unavailable', 'A live durable CPU coordinator must be ready before a new render can be admitted.');
      const saved = await operations.getSavedSource(songId, planRevisionId, { production: true }); sourceFailure(saved);
      if (compilationHash) await operations.validateProducerAdmission(songId, planRevisionId, compilationHash);
      const binding = sourceBinding(saved, Boolean(compilationHash));
      const payload = { schemaVersion: 1, responseEvidenceVersion: 1, ownerKey, songId, baseRevisionId: planRevisionId, requestKey, compilationHash, sourceHash: hash(binding), binding, snapshot: { ...jsonValue(saved), renderHeadroomPolicy: ARRANGEMENT_HEADROOM_POLICY } };
      // The complete scoped Song snapshot precedes admission. A lost ACK is
      // recovered by the same key, without rereading a newer root as its input.
      try { await evidence.append({ ...scope(key), eventType: 'started', payload }); }
      catch (error) { started = await read(key, 'started'); if (!started || hash(started.payload) !== hash(payload)) throw error; }
      started ??= await read(key, 'started');
      if (!started || hash(started.payload) !== hash(payload)) throw new Error('Arrangement admission readback failed.');
    }
    const result = await jobs.admit({ ...key, baseRevisionId: planRevisionId, requestHash: hash(started.payload), requestReceiptHash: started.payloadSha256, requiredWorkerKind: firstAdmission && !coordinatorReady ? 'cpu_arrangement' : null });
    return { ...await status(key), reused: result.reused };
  }
  async function reconcilePrepared(job, { allowUploadRecovery = false } = {}) {
    if (await verified(job, 'raw_response')) return true;
    const rendered = await verified(job, 'expanded_candidate');
    if (!rendered) return false;
    const value = rendered.payload.value;
    let asset = await findAsset(value.output.sha256);
    if (!asset && allowUploadRecovery) { const upload = await verified(job, 'attachment'); if (upload) asset = await recoverUpload({ rendered: value, upload: upload.payload.value }); }
    if (!asset) return false; // Unconfirmed upload/insert stays unknown; no rerender.
    if (asset.sha256 !== value.output.sha256 || Number(asset.byteCount) !== value.output.byteCount) throw new Error('Recovered arrangement asset identity differs from its immutable output.');
    const { output, ...prepared } = value;
    await retain(job, 'raw_response', { ...prepared, asset: { ...asset, decodedSampleCount: value.decodedSampleCount, contentUrl: `/control/v1/assets/${asset.id}/content` } });
    return true;
  }
  async function recover(key) {
    const current = await status(key); if (!current) fail(404, 'not_found', 'The arrangement render request was not found.');
    if (current.status === 'admission_pending') {
      const started = await read(key, 'started');
      return admit({ ...key, planRevisionId: started.payload.baseRevisionId, compilationHash: started.payload.compilationHash, idempotencyKey: started.payload.requestKey });
    }
    const job = await jobs.find(key);
    if (!job) return current; // A concurrent cancellation may retain only its start/cancel tombstone.
    await reconcilePrepared(job, { allowUploadRecovery: true }); await jobs.reconcileResponse(key); await jobs.requestRecovery(key);
    if (!enabled) await runNext({ workerId: 'arrangement-retained-recovery', recoveryOnly: true, attemptId: key.attemptId });
    return status(key);
  }
  async function list({ ownerKey, songId, cursor = null, limit = 25 }) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail(400, 'invalid_arrangement_history_limit', 'Use a history page size between 1 and 50.');
    const binding = { namespace: 'arrangement-render-history', ownerKey, songId, limit };
    let position = cursor ? await jobs.cursor(cursor, binding) : { evidenceCursor: null };
    if (!position || position.evidenceCursor !== null && typeof position.evidenceCursor !== 'string') fail(400, 'invalid_arrangement_history_cursor', 'Invalid saved render history cursor.');
    const found = new Map(), active = await jobs.active({ ownerKey, songId });
    for (const item of active) found.set(item.attemptId, await status({ ownerKey, songId, attemptId: item.attemptId }));
    let scans = 0, more = true, count = 0;
    do {
      const page = await evidence.listStarts({ runId: songId, cursor: position.evidenceCursor, limit: Math.max(1, limit - count) });
      if (!Array.isArray(page.attemptIds) || page.attemptIds.length > limit - count || page.cursor && page.cursor === position.evidenceCursor) throw new Error('Arrangement history cursor did not advance within its bound.');
      for (const attemptId of page.attemptIds) { const item = await status({ ownerKey, songId, attemptId }); if (item) { found.set(attemptId, item); count++; } }
      position = { evidenceCursor: page.cursor ?? null }; more = Boolean(page.cursor);
    } while (more && count < limit && ++scans < 4);
    return { jobs: [...found.values()].filter(Boolean), cursor: more ? await jobs.cursor(position, binding) : null, partial: more && count < limit };
  }
  async function publish(job, artifact, fence) {
    const lookup = () => findRender(job.songId, job.baseRevisionId, artifact.arrangementId, artifact.asset.id);
    let existing = await lookup();
    if (existing && matchesRender(existing, artifact)) return { status: existing.productionDisposition ? 'unaccepted' : 'completed', render: existing };
    await fence();
    await jobs.beginPublication(job.attemptId, job.leaseToken, { artifactHash: hash(artifact), assetId: artifact.asset.id, planRevisionId: job.baseRevisionId });
    try {
      const result = await registerRender({ songId: job.songId, planRevisionId: job.baseRevisionId, assetId: artifact.asset.id, sourceAssetIds: artifact.sourceAssetIds, arrangementId: artifact.arrangementId,
        sampleRateHz: artifact.sampleRateHz, sampleCount: artifact.decodedSampleCount, durationMs: artifact.durationMs, channels: artifact.channels, activeClipCount: artifact.activeClipCount,
        decoder: artifact.decoder, decoderVersion: artifact.decoderVersion, recordingProtection: artifact.recordingProtection ?? null, headroom: artifact.headroom ?? null, productionCompilation: artifact.productionCompilation ?? null, productionRuntime });
      if (!result?.registered || !result.arrangementRenderId) throw new Error('Arrangement registration acknowledgement was incomplete.');
      existing = await lookup();
      if (!matchesRender(existing, artifact)) throw new Error('Arrangement registration committed but exact readback is pending.');
      return { status: existing.productionDisposition ? 'unaccepted' : 'completed', render: existing };
    } catch (error) {
      // SQL may commit before the connection loses its acknowledgement. Always
      // read the exact asset tuple before calling anything a failed candidate.
      existing = await lookup();
      if (matchesRender(existing, artifact)) return { status: existing.productionDisposition ? 'unaccepted' : 'completed', render: existing };
      if (artifact.productionCompilation && ['production_compilation_stale', 'production_source_changed', 'production_compilation_changed'].includes(error.code)) {
        const candidate = await retainCandidate({ songId: job.songId, planRevisionId: job.baseRevisionId, assetId: artifact.asset.id, sha256: artifact.asset.sha256, byteCount: artifact.asset.byteCount, productionCompilation: artifact.productionCompilation,
          failureCode: error.code, sampleRateHz: artifact.sampleRateHz, sampleCount: artifact.decodedSampleCount, durationMs: artifact.durationMs, channels: artifact.channels, activeClipCount: artifact.activeClipCount, decoderVersion: artifact.decoderVersion, sourceAssetIds: artifact.sourceAssetIds, headroom: artifact.headroom ?? null });
        const retained = await lookup();
        if (!matchesRender(retained, artifact) || !retained.productionDisposition || !candidate?.contentHash || retained.candidateReceiptHash !== candidate.contentHash) throw new Error('Unaccepted arrangement candidate readback is not yet confirmed.');
        return { status: 'unaccepted', candidate, render: retained };
      }
      throw error;
    }
  }
  async function runNext({ workerId, signal, recoveryOnly = false, attemptId = null } = {}) {
    lastWorkerId = workerId;
    if (signal?.aborted) { await reportCoordinator({ ready: false }); return null; }
    let claim;
    try {
      claim = await jobs.claim(workerId, { enabled, recoveryOnly, attemptId, reconcile: reconcilePrepared });
      if (enabled) await reportCoordinator({ workerId, ready: true });
    } catch (error) { await reportCoordinator({ workerId, ready: false }).catch(() => {}); throw error; }
    if (!claim) return null;
    const controller = new AbortController(), id = claim.attemptId, token = claim.leaseToken;
    let job = claim, lost = false, pulsePending = Promise.resolve(), phase = 'load';
    const interrupted = () => controller.abort(signal.reason ?? new Error('Arrangement worker interrupted.'));
    if (signal?.aborted) interrupted(); else signal?.addEventListener('abort', interrupted, { once: true });
    const pulse = () => { pulsePending = pulsePending.then(async () => { if (lost) return; try { job = await jobs.heartbeat(id, token); if (enabled) await reportCoordinator({ workerId, ready: true }); if (job.cancelRequested && job.arbitration !== 'apply') controller.abort(new HttpError(409, 'arrangement_cancelled', 'Arrangement rendering was cancelled.')); } catch (error) { lost = true; controller.abort(error); } }); };
    const timer = setInterval(pulse, Math.max(10, Math.floor(limits.leaseMs / 3))); timer.unref?.();
    const deadline = setTimeout(() => controller.abort(new Error('Arrangement worker deadline expired.')), limits.timeoutMs); deadline.unref?.();
    const fence = async () => { controller.signal.throwIfAborted(); job = await jobs.assertFence(id, token); if (job.cancelRequested && job.arbitration !== 'apply') fail(409, 'arrangement_cancelled', 'Cancellation won before saving the render.'); return job; };
    try {
      const started = await read(job, 'started'); verifyProductionResponseReceipt(job, started, null);
      let raw = await verified(job, 'raw_response');
      if (!raw) {
        phase = 'preflight'; await fence(); await preflight(job, started);
        job = await jobs.reserve(id, token, { sourceHash: started.payload.sourceHash, kind: 'cpu_arrangement' });
        phase = 'render'; await fence();
        const result = await operations.executeRender({ songId: job.songId, planRevisionId: job.baseRevisionId, productionHashHeader: started.payload.compilationHash ?? undefined, snapshot: started.payload.snapshot,
          signal: controller.signal, prepareOnly: true,
          onRendered: value => retain(job, 'expanded_candidate', value), beforeUpload: value => retain(job, 'attachment', value) });
        // Returned output belongs to the immutable attempt even after lease loss
        // or cancellation. Keep it before testing publication authority.
        raw = await retain(job, 'raw_response', result.body.prepared);
      }
      phase = 'publication'; await fence();
      job = await jobs.record(id, token, { provider: { status: 'response_retained', responseHash: raw.payloadSha256 }, evidence: { ...job.evidence, rawResponse: true } });
      const outcome = await publish(job, raw.payload.value, fence);
      await retain(job, 'completed', outcome);
      await jobs.finish(id, token, 'settled', { candidate: { status: outcome.status === 'completed' ? 'valid' : 'retained_unaccepted' }, publication: { status: outcome.status === 'completed' ? 'saved' : 'stale', assetId: raw.payload.value.asset.id } });
      return outcome;
    } catch (error) {
      // A saved asset can outlive both upload/insert ACKs. Reconcile its exact
      // output hash; never repeat FFmpeg to guess what the earlier worker did.
      try { if (phase === 'render') await reconcilePrepared(job); } catch {}
      try {
        job = await jobs.assertFence(id, token);
        const raw = await verified(job, 'raw_response'), cancelled = job.cancelRequested && job.arbitration !== 'apply';
        const staged = await verified(job, 'expanded_candidate');
        const unknown = !raw && Boolean(staged);
        const rejected = !raw && !unknown && job.provider.status !== 'not_dispatched';
        await jobs.finish(id, token, cancelled ? 'cancelled' : unknown || raw ? 'reconciliation_required' : 'failed', {
          provider: { ...job.provider, status: raw ? 'response_retained' : unknown ? 'unknown' : rejected ? 'rejected' : 'not_dispatched' }, evidence: { ...job.evidence, rawResponse: Boolean(raw) },
          ...(raw && !cancelled ? { publication: { ...job.publication, status: 'reconciliation_required' } } : {}),
          error: { code: error.code ?? 'arrangement_render_interrupted', message: String(error.message ?? error).slice(0, 1000) }
        });
      } catch { lost = true; }
      return { status: lost ? 'reconciliation_required' : 'interrupted', error };
    } finally { clearInterval(timer); clearTimeout(deadline); signal?.removeEventListener('abort', interrupted); await pulsePending; }
  }
  async function cancel(key) {
    const current = await status(key); if (!current) fail(404, 'not_found', 'The arrangement render request was not found.');
    if (await jobs.find(key)) await jobs.cancel(key);
    else {
      try { await evidence.append({ ...scope(key), eventType: 'admission', payload: { action: 'cancel' } }); }
      catch (error) { const retained = await read(key, 'admission'); if (retained?.payload?.action !== 'cancel') throw error; }
    }
    return status(key);
  }
  return { admit, status, list, recover, runNext, jobs, cancel, capabilities, reportCoordinator };
}

function json(response, status, body) { const bytes = Buffer.from(JSON.stringify(body)); response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); response.end(bytes); }
async function body(request) {
  let size = 0; const chunks = [];
  for await (const chunk of request) { size += chunk.length; if (size > 16384) fail(413, 'body_too_large', 'Arrangement request exceeds its bound.'); chunks.push(Buffer.from(chunk)); }
  try { return JSON.parse(Buffer.concat(chunks)); } catch { fail(400, 'invalid_json', 'Use a JSON request object.'); }
}
export function createDurableArrangementDispatcher({ operations = createArrangementOperations(), service = createArrangementRenderService({ operations }) } = {}) {
  return async input => {
    const { request, response, url } = input;
    const capability = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/capabilities$/);
    if (capability && request.method === 'GET') { requireUuid(capability[1], 'songId'); json(response, 200, { recordingProtection: recordingProtectionCapabilities, rendering: await service.capabilities() }); return true; }
    const match = url.pathname.match(/^\/v1\/songs\/([^/]+)\/arrangement\/(render|render-jobs)(?:\/([^/]+)(?:\/(cancel|recover))?)?$/);
    if (!match) return operations.dispatch(input);
    const songId = requireUuid(match[1], 'songId'), ownerKey = sha256Hex(request.identity?.subject ?? 'local-arrangement-development');
    const requestedKey = url.searchParams.get('key');
    if (requestedKey !== null && !/^[\x21-\x7e]{8,200}$/.test(requestedKey)) fail(400, 'invalid_idempotency_key', 'Invalid render discovery key.');
    const attemptId = match[3] ? requireUuid(match[3], 'attemptId') : requestedKey ? stableUuid(`arrangement-render:${ownerKey}:${songId}:${requestedKey}`) : null, key = { ownerKey, songId, attemptId };
    if (request.method === 'GET') {
      const result = attemptId ? await service.status(key) : await service.list({ ownerKey, songId, cursor: url.searchParams.get('cursor'), limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 25 });
      if (!result) fail(404, 'not_found', 'The arrangement render request was not found.');
      json(response, 200, attemptId ? { job: result } : result); return true;
    }
    if (request.method !== 'POST') return false;
    const value = await body(request);
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'invalid_arrangement_request', 'Use an arrangement request object.');
    if (attemptId) {
      if (Object.keys(value).length || !match[4]) fail(400, 'invalid_arrangement_request', 'Cancellation and recovery accept an empty object.');
      const result = await service[match[4]](key); json(response, 200, { job: result }); return true;
    }
    if (Object.keys(value).some(key => key !== 'planRevisionId')) fail(400, 'invalid_arrangement_request', 'Provide only planRevisionId.');
    const result = await service.admit({ ownerKey, songId, planRevisionId: requireUuid(value.planRevisionId, 'planRevisionId'), compilationHash: request.headers?.['x-production-compilation-sha256'] ?? null, idempotencyKey: request.headers?.['idempotency-key'] });
    json(response, result.reused ? 200 : 202, { job: result, statusUrl: `/control/v1/songs/${songId}/arrangement/render-jobs/${result.attemptId}` }); return true;
  };
}
