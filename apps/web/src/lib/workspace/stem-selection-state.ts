import type { EstimatedStemRole, StemSeparationJob, StemSourceRegion } from '../control-api';

/** Whole-source keys and jobs retain their historical identity. A saved region
 * is an immutable input snapshot, never a request to replace the parent file. */
export function sameStemRegion(a?: StemSourceRegion | null, b?: StemSourceRegion | null): boolean {
  if (!a || !b) return !a && !b;
  return a.startSample === b.startSample && a.endSample === b.endSample && a.sampleRateHz === b.sampleRateHz;
}

export function stemJobMatchesSelection(job: Pick<StemSeparationJob, 'sourceAssetId' | 'sourceRegion' | 'modelName'>, assetId: string, region?: StemSourceRegion | null, modelName?: 'htdemucs_6s'): boolean {
  return job.sourceAssetId.toLowerCase() === assetId.toLowerCase() && sameStemRegion(job.sourceRegion, region) && job.modelName === modelName;
}

export async function stemSeparationKey(songId: string, assetId: string, sha256: string, region?: StemSourceRegion | null, modelName?: 'htdemucs_6s'): Promise<string> {
  if (!region && !modelName) return `stem-${songId.toLowerCase()}-${assetId.toLowerCase()}-${sha256.toLowerCase()}`;
  const bytes = new TextEncoder().encode(JSON.stringify({ songId: songId.toLowerCase(), assetId: assetId.toLowerCase(), sha256: sha256.toLowerCase(),
    ...(region ? { sourceRegion: { startSample: region.startSample, endSample: region.endSample, sampleRateHz: region.sampleRateHz } } : {}), ...(modelName ? { modelName } : {}) }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${modelName ? 'stem-six' : 'stem-region'}-${songId.toLowerCase()}-${hash}`;
}

export function stemRegionError(source: { decodeSampleRateHz: number; sampleCount: number } | null | undefined, region?: StemSourceRegion | null): string {
  if (!region) return '';
  if (!source || region.sampleRateHz !== source.decodeSampleRateHz || !Number.isSafeInteger(region.startSample) || !Number.isSafeInteger(region.endSample)
    || region.startSample < 0 || region.endSample <= region.startSample || region.endSample > source.sampleCount) return 'The saved excerpt no longer matches this recording’s exact decoded sample grid. Refresh or save the selection again; the whole recording was not substituted.';
  return '';
}

export function stemJobRoles(job: Pick<StemSeparationJob, 'modelName'>): EstimatedStemRole[] {
  if (job.modelName === 'htdemucs_6s' || job.modelName === 'bs_roformer_sw') return ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
  return job.modelName === undefined ? ['drums', 'bass', 'other', 'vocals'] : [];
}
