import { HttpError, requireUuid, sha256Hex } from './domain.mjs';
import { validateWaveformRequest, validateSourceSnapshot } from './waveform-contract.mjs';

const pattern = /^\/v1\/songs\/([^/]+)\/waveform-jobs(?:\/([^/]+))?(?:\/(cancel))?$/;
export async function dispatchWaveformRoute({ method, pathname, body, query = {}, idempotencyKey, identity }, dependencies) {
  if (pathname !== '/v1/waveform-capabilities' && !pattern.test(pathname)) return null;
  const deps = dependencies ?? await (await import('./waveform-runtime.mjs')).configuredWaveformRuntime();
  if (pathname === '/v1/waveform-capabilities') return method === 'GET' ? { status: 200, body: await deps.jobs.capabilities() } : null;
  // The root API has already verified Access. Never accept an owner from JSON.
  if (!identity?.subject && !deps.localDevelopment) throw new HttpError(401, 'authentication_required', 'Verified owner identity is required.');
  const ownerKey = sha256Hex(identity?.subject ?? 'local-waveform-development');
  const match = pathname.match(pattern), songId = requireUuid(match[1], 'songId'), history = match[2] === 'history', jobId = match[2] && !history ? requireUuid(match[2], 'jobId') : null;
  const song = await deps.getSong(songId);
  if (!song) throw new HttpError(404, 'not_found', 'Song was not found.');
  const key = { ownerKey, songId, jobId };
  if (history) {
    if (method !== 'GET' || match[3]) return null;
    if (Object.keys(query).some(key => !['limit', 'cursor'].includes(key))) throw new HttpError(400, 'invalid_waveform_request', 'Use only a bounded history page size and cursor.');
    return { status: 200, body: await deps.jobs.history({ ownerKey, songId, limit: query.limit === undefined ? 25 : Number(query.limit), cursor: query.cursor ?? null }) };
  }
  if (method === 'GET' && !match[3]) return { status: 200, body: jobId ? { job: await deps.jobs.get(key) } : { jobs: await deps.jobs.list({ ownerKey, songId, idempotencyKey: query.idempotencyKey }) } };
  if (method !== 'POST') return null;
  if (match[3] === 'cancel') {
    if (body && Object.keys(body).length) throw new HttpError(400, 'invalid_waveform_request', 'Cancellation does not accept options.');
    return { status: 200, body: { job: await deps.jobs.cancel(key) } };
  }
  if (jobId) return null;
  const request = validateWaveformRequest(body);
  // Existing same-key jobs remain readable even after dispatch is disabled or a
  // source is removed. No repeated model request is needed to reconcile a POST.
  const existing = await deps.jobs.list({ ownerKey, songId, idempotencyKey });
  if (idempotencyKey && existing.length) {
    const result = await deps.jobs.start({ ownerKey, songId, projectId: song.projectId, request, idempotencyKey });
    return { status: 200, body: result };
  }
  const [asset, source, plan] = await Promise.all([deps.getAsset(request.sourceAssetId), (deps.getSongWaveformSource ?? deps.getSongAudioSource)(songId, request.sourceAssetId), deps.getSongPlan?.(songId)]);
  const snapshot = validateSourceSnapshot(request, asset, source);
  const result = await deps.jobs.start({ ownerKey, songId, projectId: song.projectId, request, source: snapshot, idempotencyKey, sourcePlanRevisionId: plan?.currentRevision?.id ?? null });
  return { status: result.reused ? 200 : 202, body: { ...result, statusUrl: `/control/v1/songs/${songId}/waveform-jobs/${result.job.id}` } };
}

