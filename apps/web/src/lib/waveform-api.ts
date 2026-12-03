/** Actual waveform reconstruction has its own contract. Never falls back to ABC or synthesis. */
export type WaveformRegion = { startSample: number; endSample: number; sampleRateHz: number };
export type WaveformInput = {
  sourceAssetId: string; sourceSha256: string; sourceRegion: WaveformRegion;
  sourceStemRole?: 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';
  mode: 'reconstruction'; style: string; lyrics: '[instrumental]'; seed: number; narSteps: number;
};
export type WaveformCapabilities = {
  engine: string; enabled: boolean; maxSourceSeconds: number;
  modes: { reconstruction?: { supported: boolean }; style_variation?: { supported: boolean }; continuation?: { supported: boolean } };
  reason?: string | null; conversionLosses?: string[]; audioConditioning?: string;
};
export type WaveformJob = {
  id: string; songId: string; idempotencyKey: string; mode: 'reconstruction';
  status: 'queued' | 'running' | 'recovery_required' | 'completed' | 'failed' | 'cancelled';
  stage: string; source: { assetId: string; sha256: string; region: WaveformRegion; sourceRole?: 'estimated_stem'; sourceStemRole?: 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano'; provenance?: Record<string, unknown> };
  createdAt: string; updatedAt: string; cancelRequested?: boolean; cancellationUnavailable?: string;
  error?: { code?: string; message: string };
  output: null | { assetId: string; takeId: string; receiptAssetId: string; sha256: string;
    contentUrl: string; receiptContentUrl: string; contentType: 'audio/wav'; byteCount: number;
    sampleRateHz: number; channels: number; sampleCount: number; durationMs: number };
};
export class WaveformApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status = 0, code?: string) { super(message); this.name = 'WaveformApiError'; this.status = status; this.code = code; }
}
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try { response = await fetch(`/control${path}`, { ...init, signal: init.signal ?? AbortSignal.timeout(30000) }); }
  catch { throw new WaveformApiError('Connection interrupted. Check saved reconstructions before starting another run.'); }
  let value;
  try { value = await response.json(); }
  catch { throw new WaveformApiError('The response could not be read. Check saved reconstructions before starting another run.', response.status); }
  if (!response.ok) throw new WaveformApiError(value?.error?.message || `Reconstruction request failed (${response.status}).`, response.status, value?.error?.code);
  return value;
}
const jobsPath = (songId: string) => `/v1/songs/${encodeURIComponent(songId)}/waveform-jobs`;
export const getWaveformCapabilities = () => call<WaveformCapabilities>('/v1/waveform-capabilities');
export const listWaveformJobs = (songId: string, key?: string) => call<{ jobs: WaveformJob[] }>(`${jobsPath(songId)}${key ? `?idempotencyKey=${encodeURIComponent(key)}` : ''}`);
export const getWaveformJob = (songId: string, jobId: string) => call<{ job: WaveformJob }>(`${jobsPath(songId)}/${encodeURIComponent(jobId)}`);
export const startWaveformJob = (songId: string, input: WaveformInput, key: string) => {
  if (!key.trim()) throw new Error('A reconstruction request identity is required.');
  return call<{ job: WaveformJob }>(jobsPath(songId), { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input) });
};
export const cancelWaveformJob = (songId: string, jobId: string) => call<{ job: WaveformJob }>(`${jobsPath(songId)}/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

