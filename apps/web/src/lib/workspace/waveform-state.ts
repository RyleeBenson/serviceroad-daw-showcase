import type { AudioLibraryAsset } from '../control-api';
import type { WaveformCapabilities, WaveformInput, WaveformJob, WaveformRegion } from '../waveform-api';
export type PendingWaveform = { key: string; input: WaveformInput; songId: string; rejectionCode?: string };
export const waveformPendingKey = (songId: string) => `service-road:waveform-reconstruction:${songId.toLowerCase()}`;
const sameId = (a: string, b: string) => a === b || (/^[0-9a-f-]{36}$/i.test(a) && a.toLowerCase() === b.toLowerCase());
export const terminalWaveform = (job: WaveformJob) => ['completed', 'failed', 'cancelled'].includes(job.status);
export function selectionMatches(job: WaveformJob, songId: string, source: AudioLibraryAsset, region: WaveformRegion): boolean {
  return sameId(job.songId, songId) && sameId(job.source.assetId, source.asset.id)
    && (job.source.sourceRole ?? 'source') === source.role
    && (job.source.sourceStemRole ?? null) === (source.role === 'estimated_stem' ? source.stemRole ?? null : null)
    && job.source.sha256 === source.asset.sha256 && job.source.region.startSample === region.startSample
    && job.source.region.endSample === region.endSample && job.source.region.sampleRateHz === region.sampleRateHz;
}
export function waveformInputError(source: AudioLibraryAsset | null, region: WaveformRegion | null, capabilities: WaveformCapabilities | null): string {
  if (!source) return 'Choose a saved recording or estimated stem first.';
  if (!['source', 'estimated_stem'].includes(source.role)) return 'Reconstruction accepts saved recordings and registered estimated stems, not transformed audio.';
  if (source.role === 'estimated_stem' && !['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(source.stemRole ?? '')) return 'Choose the named registered stem category before reconstructing its audio.';
  if (!/^[0-9a-f]{64}$/i.test(source.asset.sha256)) return 'The source has no verified SHA-256 identity. Refresh audio before continuing.';
  if (!Number.isSafeInteger(source.sampleCount) || source.sampleCount < 1) return 'The source sample count is unavailable. Refresh audio before continuing.';
  if (!region || !Number.isSafeInteger(region.startSample) || !Number.isSafeInteger(region.endSample) || region.startSample < 0 || region.endSample <= region.startSample || region.endSample > source.sampleCount) return 'Select a valid sample range in the selected recording.';
  if (!Number.isSafeInteger(region.sampleRateHz) || region.sampleRateHz !== source.decodeSampleRateHz || region.sampleRateHz <= 0) return 'The selected range must use this recording’s decoded sample grid.';
  if ((region.endSample - region.startSample) / region.sampleRateHz < 1) return 'Select at least one second for this engine.';
  if (capabilities && (!Number.isFinite(capabilities.maxSourceSeconds) || capabilities.maxSourceSeconds <= 0)) return 'The server did not report a valid source duration limit.';
  if (capabilities && (region.endSample - region.startSample) / region.sampleRateHz > capabilities.maxSourceSeconds) return `Select at most ${capabilities.maxSourceSeconds} seconds for this engine.`;
  return '';
}
export const reconstructionEnabled = (caps: WaveformCapabilities | null) => caps?.engine === 'yue2-waveform-v1' && caps.enabled === true && caps.modes?.reconstruction?.supported === true;
export function readPendingWaveform(raw: string | null, songId: string): PendingWaveform | null {
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('Saved reconstruction recovery data is unreadable. Check saved runs before continuing.'); }
  if (typeof data?.songId !== 'string' || !sameId(data.songId, songId) || typeof data.key !== 'string' || !data.key || data.input?.mode !== 'reconstruction' || !data.input.sourceAssetId || !data.input.sourceSha256 || !data.input.sourceRegion) throw new Error('Saved reconstruction recovery data is incomplete. Check saved runs before continuing.');
  return data;
}
/** Restrict media/downloads to the authenticated same-origin asset route. */
export function waveformAssetUrl(value: string, assetId: string): string {
  const path = `/v1/assets/${encodeURIComponent(assetId)}/content`;
  if (value !== path && value !== `/control${path}`) throw new Error('The returned audio URL does not match its saved asset identity.');
  return `/control${path}`;
}
export const waveformFilename = (name: string, region: WaveformRegion, hash: string) => `${name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0,90) || 'source'}-${region.startSample}-${region.endSample}-reconstruction-${hash.slice(0,12)}.wav`;

export const rejectedBeforeAdmission = (code: string | undefined) => !!code && ['body_too_large', 'invalid_waveform_request', 'waveform_mode_unavailable', 'waveform_source_changed', 'waveform_range_changed', 'waveform_source_too_large', 'waveform_source_role_changed', 'waveform_source_provenance_changed', 'waveform_source_provenance_ambiguous', 'waveform_source_provenance_bound', 'waveform_source_evidence_too_large', 'invalid_idempotency_key'].includes(code);

/** Serialize admissions across tabs; an unavailable lock must not risk duplicate paid work. */
export async function withWaveformAdmissionLock<T>(songId: string, action: () => Promise<T>, locks: Pick<LockManager, 'request'> | undefined = globalThis.navigator?.locks): Promise<T> {
  if (!locks?.request) throw new Error('This browser cannot safely coordinate reconstruction requests across tabs. Use a browser with Web Locks support; no request was submitted.');
  return locks.request(waveformPendingKey(songId), { mode: 'exclusive' }, action);
}


/** A refresh cannot silently replace an explicitly selected named estimate with
 * another alias or recording. Asset-only requests are explicit upload/open flows. */
export function waveformCatalogSource(sources: AudioLibraryAsset[], preferredAssetId = '', preferredSourceKey = ''): AudioLibraryAsset | null {
  const eligible = sources.filter(source => source.role === 'source' || source.role === 'estimated_stem');
  if (preferredSourceKey) return eligible.find(source => `${source.role}:${source.asset.id}:${source.stemRole ?? ''}` === preferredSourceKey) ?? null;
  if (preferredAssetId) return eligible.find(source => sameId(source.asset.id, preferredAssetId)) ?? null;
  return eligible[0] ?? null;
}
