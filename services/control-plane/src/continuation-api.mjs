import { HttpError, requireUuid, sha256Hex } from './domain.mjs';
import { validateContinuationRequest, validateContinuationSource } from './continuation-contract.mjs';
import { compileContinuationConditioning } from './continuation-transcription.mjs';

const pattern = /^\/v1\/songs\/([^/]+)\/continuation-jobs(?:\/([^/]+))?(?:\/(cancel|recover|recovery-check))?$/;
/** Resolve only same-Song, server-owned source and completed transcription. The
 * caller never submits a prepared path, artifact manifest or trusted ABC prefix. */
export async function resolveContinuationAdmission(songId, request, deps) {
  const [asset, linked, take, references, attempt] = await Promise.all([
    deps.getAsset(request.sourceAssetId), deps.getSongAudioSource(songId, request.sourceAssetId),
    request.sourceTakeId ? deps.getSongTakeAudioSource(songId, request.sourceTakeId) : null,
    deps.listMusicReferences(songId), deps.readTranscriptionAttempt({ songId, requestId: request.transcriptionRequestId, observeExecution: false })
  ]);
  const source = validateContinuationSource({ songId, request, asset, source: linked, take });
  const reference = references.find(value => value.id?.toLowerCase() === request.transcriptionReferenceId);
  const conditioning = compileContinuationConditioning({ songId, source, reference, attempt, conditioning: request.conditioning, expected: request });
  return { source, conditioning };
}
export async function dispatchContinuationRoute({ method, pathname, body, query = {}, idempotencyKey, identity }, dependencies) {
  if (pathname !== '/v1/continuation-capabilities' && !pattern.test(pathname)) return null;
  const deps = dependencies ?? await (await import('./continuation-runtime.mjs')).configuredContinuationRuntime();
  if (pathname === '/v1/continuation-capabilities') return method === 'GET' ? { status: 200, body: await deps.jobs.capabilities() } : null;
  if (!identity?.subject && !deps.localDevelopment) throw new HttpError(401, 'authentication_required', 'Verified owner identity is required.');
  const ownerKey = sha256Hex(identity?.subject ?? 'local-continuation-development');
  const match = pathname.match(pattern), songId = requireUuid(match[1], 'songId'), history = match[2] === 'history', jobId = match[2] && !history ? requireUuid(match[2], 'jobId') : null;
  const song = await deps.getSong(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  const key = { ownerKey, songId, jobId };
  if (history) {
    if (method !== 'GET' || match[3]) return null;
    if (Object.keys(query).some(key => !['limit', 'cursor'].includes(key))) throw new HttpError(400, 'invalid_continuation_request', 'Use only a bounded history page size and cursor.');
    return { status: 200, body: await deps.jobs.history({ ownerKey, songId, limit: query.limit === undefined ? 25 : Number(query.limit), cursor: query.cursor ?? null }) };
  }
  async function withRecovery(job) {
    if (!job || !deps.recovery || !['failed', 'recovery_required', 'queued', 'running', 'completed'].includes(job.status)) return job;
    try {
      const savedResultRecovery = await deps.recovery.observe({ ownerKey, songId, jobId: job.id });
      return savedResultRecovery ? { ...job, savedResultRecovery } : job;
    } catch { return job; } // A missing recovery runtime must not hide saved history.
  }
  if (method === 'GET' && !match[3]) {
    if (jobId) return { status: 200, body: { job: await withRecovery(await deps.jobs.get(key)) } };
    const jobs = await deps.jobs.list({ ownerKey, songId, idempotencyKey: query.idempotencyKey });
    // Only the selected saved request probes its published metadata. General
    // job/history polling must not sweep every failed native result in storage.
    return { status: 200, body: { jobs: query.idempotencyKey ? await Promise.all(jobs.map(withRecovery)) : jobs } };
  }
  if (method !== 'POST') return null;
  if (['recover', 'recovery-check'].includes(match[3])) {
    if (!jobId || !deps.recovery) throw new HttpError(409, 'continuation_saved_result_unavailable', 'Saved-result revalidation is unavailable. No inference was started.');
    if (match[3] === 'recovery-check') return { status: 200, body: await deps.recovery.check(key, body) };
    const result = await deps.recovery.recover(key, body);
    return { status: result.reused ? 200 : 202, body: { ...result, job: await withRecovery(result.job) } };
  }
  if (match[3] === 'cancel') {
    if (body && Object.keys(body).length) throw new HttpError(400, 'invalid_continuation_request', 'Cancellation does not accept options.');
    return { status: 200, body: { job: await deps.jobs.cancel(key) } };
  }
  if (jobId) return null;
  const request = validateContinuationRequest(body);
  // Same-key lookup precedes source/capability reads. Lost acknowledgements and
  // retained jobs stay recoverable after source changes or dispatch shutdown.
  const existing = await deps.jobs.list({ ownerKey, songId, idempotencyKey });
  if (idempotencyKey && existing.length) return { status: 200, body: await deps.jobs.start({ ownerKey, songId, projectId: song.projectId, request, idempotencyKey }) };
  if (!(await deps.jobs.capabilities()).enabled) throw new HttpError(503, 'continuation_unavailable', 'A separately qualified continuation worker must be ready. Your original remains saved.');
  const [{ source, conditioning }, plan] = await Promise.all([resolveContinuationAdmission(songId, request, deps), deps.getSongPlan?.(songId)]);
  const result = await deps.jobs.start({ ownerKey, songId, projectId: song.projectId, request, source, conditioning, idempotencyKey, sourcePlanRevisionId: plan?.currentRevision?.id ?? null });
  return { status: result.reused ? 200 : 202, body: { ...result, statusUrl: `/control/v1/songs/${songId}/continuation-jobs/${result.job.id}` } };
}
