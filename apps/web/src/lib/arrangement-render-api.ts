import type { ArrangementRenderReceipt } from './control-api';

export type ArrangementRenderJob = {
  attemptId: string; songId: string; baseRevisionId: string; requestKey: string;
  status: string; technicalStatus?: string; cancelRequested?: boolean; cancellationUnavailable?: boolean;
  workflow?: { status: string }; publication?: { status: string }; error?: { code: string; message: string };
  render?: ArrangementRenderReceipt; retainedOutput?: { assetId: string; sha256: string; planRevisionId: string; contentUrl: string; automaticallyAccepted: false } | null;
};
const liveRenderJob = (job: ArrangementRenderJob) => ['queued', 'active', 'reconciliation_required', 'admission_pending'].includes(job.workflow?.status ?? job.status) || job.status === 'running' || job.technicalStatus === 'outcome_unknown';
function boundRenderHistory(values: ArrangementRenderJob[], limit: number) {
  const active = values.filter(liveRenderJob).slice(-limit), room = Math.max(0, limit - active.length);
  return [...active, ...(room ? values.filter(job => !liveRenderJob(job)).slice(-room) : [])];
}
export function mergeArrangementRenderHistory(previous: ArrangementRenderJob[], incoming: ArrangementRenderJob[], limit = 100): ArrangementRenderJob[] {
  const incomingIds = new Set(incoming.map(job => job.attemptId));
  // Every page includes current ledger-active attempts. Retained admission gaps
  // are separate immutable evidence and survive until an exact status resolves.
  const merged = new Map(previous.filter(job => job.status === 'admission_pending' || !liveRenderJob(job) || incomingIds.has(job.attemptId)).map(job => [job.attemptId, job]));
  for (const job of incoming) { merged.delete(job.attemptId); merged.set(job.attemptId, job); }
  return boundRenderHistory([...merged.values()], limit);
}
export function mergeArrangementRenderAction(previous: ArrangementRenderJob[], updated: ArrangementRenderJob[], limit = 100): ArrangementRenderJob[] {
  // A partial action response does not make claims about other active attempts.
  const merged = new Map(previous.map(job => [job.attemptId, job]));
  for (const job of updated) { merged.delete(job.attemptId); merged.set(job.attemptId, job); }
  return boundRenderHistory([...merged.values()], limit);
}

const path = (songId: string) => `/control/v1/songs/${encodeURIComponent(songId)}/arrangement/render-jobs`;
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init), value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value?.error?.message || 'The saved render request could not be read.'), { code: value?.error?.code, status: response.status });
  return value as T;
}
export const listArrangementRenderJobs = (songId: string, cursor?: string) => request<{ jobs: ArrangementRenderJob[]; cursor: string | null; partial: boolean }>(`${path(songId)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
export const readArrangementRenderJob = (songId: string, attemptId: string, signal?: AbortSignal) => request<{ job: ArrangementRenderJob }>(`${path(songId)}/${encodeURIComponent(attemptId)}`, { signal });
export const discoverArrangementRenderJob = (songId: string, key: string, signal?: AbortSignal) => request<{ job: ArrangementRenderJob }>(`${path(songId)}?key=${encodeURIComponent(key)}`, { signal });
export const cancelArrangementRenderJob = (songId: string, attemptId: string) => request<{ job: ArrangementRenderJob }>(`${path(songId)}/${encodeURIComponent(attemptId)}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
export const recoverArrangementRenderJob = (songId: string, attemptId: string) => request<{ job: ArrangementRenderJob }>(`${path(songId)}/${encodeURIComponent(attemptId)}/recover`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
export function arrangementRenderKey(revisionId: string, compilationHash?: string) { return `revision:${revisionId}:${compilationHash ?? 'arrangement'}`; }

export async function renderArrangementDurably(songId: string, planRevisionId: string, options: { compilationHash?: string; signal?: AbortSignal; onStatus?: (job: ArrangementRenderJob) => void; pollMs?: number; retryFailed?: boolean } = {}): Promise<{ render: ArrangementRenderReceipt }> {
  const defaultKey = arrangementRenderKey(planRevisionId, options.compilationHash), storageKey = `service-road-arrangement:${songId}:${defaultKey}`;
  let key = defaultKey;
  try { const saved = localStorage.getItem(storageKey); if (saved && /^[\x21-\x7e]{8,200}$/.test(saved)) key = saved; } catch {}
  if (options.retryFailed) {
    let prior: ArrangementRenderJob | null = null;
    try { prior = (await discoverArrangementRenderJob(songId, key, options.signal)).job; } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
    if (prior && ['cancelled', 'failed'].includes(prior.workflow?.status ?? '') && prior.technicalStatus !== 'outcome_unknown' && !prior.retainedOutput && !['pending', 'committed_readback_pending', 'reconciliation_required'].includes(prior.publication?.status ?? '')) key = `render:${crypto.randomUUID()}`;
  }
  // Save the chosen identity before transmission. Reload and lost-ACK recovery
  // keep this key; only the explicit terminal-failure retry above replaces it.
  try { localStorage.setItem(storageKey, key); } catch { if (key !== defaultKey) throw new Error('This browser cannot retain a safe retry identity. Keep this attempt and try again when local storage is available.'); }

  let job: ArrangementRenderJob;
  try {
    ({ job } = await request<{ job: ArrangementRenderJob }>(path(songId), { method: 'POST', signal: options.signal,
      headers: { 'content-type': 'application/json', 'idempotency-key': key, ...(options.compilationHash ? { 'x-production-compilation-sha256': options.compilationHash } : {}) }, body: JSON.stringify({ planRevisionId }) }));
  } catch (error) {
    if (options.signal?.aborted) throw error;
    // A lost POST ACK is observation-only recovery by the same immutable key.
    // Never send a second request or claim no work was admitted from a timeout.
    try { ({ job } = await discoverArrangementRenderJob(songId, key, options.signal)); } catch { throw error; }
  }
  for (;;) {
    options.signal?.throwIfAborted();
    if (job.songId.toLowerCase() !== songId.toLowerCase() || job.baseRevisionId.toLowerCase() !== planRevisionId.toLowerCase() || job.requestKey !== key) throw new Error('The saved render status belongs to another Song, revision or request.');
    options.onStatus?.(job);
    if (job.status === 'completed' && job.render && !job.render.productionDisposition) return { render: job.render };
    if (['cancelled', 'unaccepted', 'failed', 'rejected', 'outcome_unknown', 'validation_failed', 'admission_pending'].includes(job.status) || job.workflow?.status === 'failed') {
      throw Object.assign(new Error(job.error?.message || (job.status === 'cancelled' ? 'Rendering was cancelled. Any returned output remains unaccepted.' : 'This render needs review or recovery. Its saved attempt will not be rendered again.')), { job });
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(options.signal?.reason); };
      const timer = setTimeout(() => { options.signal?.removeEventListener('abort', abort); resolve(); }, options.pollMs ?? 1500);
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
    });
    ({ job } = await readArrangementRenderJob(songId, job.attemptId, options.signal));
  }
}
