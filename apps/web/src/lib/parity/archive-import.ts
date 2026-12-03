import type { Track } from './types';
import type { createProject, createSong, importLocalGeneration, uploadAsset, ControlSong } from '../control-api';

export const BROWSER_IMPORT_PROJECT_KEY = 'browser-idb:service-road-library:v2';
export type ArchiveImportApi = { createProject: typeof createProject; createSong: typeof createSong; importLocalGeneration: typeof importLocalGeneration; uploadAsset: typeof uploadAsset };
type StoredOutputArtifact = { id: string; kind: string; payloadBase64: string; meta?: Record<string, unknown>; sha256?: string | null };

  function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> {
    const encoded = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  async function sha256Hex(value: string): Promise<string> {
    const bytes = new TextEncoder().encode(value);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function safeName(track: Track) { return track.title?.trim().slice(0, 200) || 'Imported local take'; }
  function parseArtifacts(track: Track): StoredOutputArtifact[] {
    const value = track.metadata?.outputArtifacts;
    return Array.isArray(value) ? value.filter((item): item is StoredOutputArtifact => Boolean(item && typeof item === 'object' && typeof (item as StoredOutputArtifact).payloadBase64 === 'string')) : [];
  }
  function receiptClaimFor(track: Track) {
    const value = track.metadata?.generationReceipt;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  }
  function localRequest(track: Track) {
    const saved = track.metadata?.submittedRequest;
    if (saved && typeof saved === 'object') return saved as Record<string, unknown>;
    const storedOptions = track.metadata?.options;
    const options = storedOptions && typeof storedOptions === 'object' ? { ...(storedOptions as Record<string, unknown>) } : {};
    if (typeof options.style !== 'string' || !options.style.trim()) options.style = track.style;
    return {
      model: track.metadata?.submittedModelId ?? track.modelId,
      request: {
        lyrics: track.lyrics,
        seed: track.metadata?.seed ?? null,
        options
      }
    };
  }
  function artifactBytes(artifact: StoredOutputArtifact) {
    return new Blob([bytesFromBase64(artifact.payloadBase64)], {
      type: typeof artifact.meta?.mime === 'string' ? artifact.meta.mime : artifact.meta?.format === 'abc' ? 'text/x-abc; charset=utf-8' : 'application/octet-stream'
    });
  }
  function manifestFor(track: Track) {
    const { outputArtifacts: _artifacts, generationReceipt: _receipt, submittedRequest: _request, ...metadata } = track.metadata || {};
    return {
      source: 'service-road-library-local-track-manifest-v1',
      localTrackId: track.id,
      title: track.title,
      style: track.style,
      modelId: track.modelId,
      createdAt: track.createdAt,
      metadata
    };
  }
  function sourceGenerationIdFor(track: Track) {
    const metadataId = track.metadata?.clientGenerationId;
    if (typeof metadataId === 'string' && metadataId) return metadataId;
    const submitted = track.metadata?.submittedRequest;
    const submittedId = submitted && typeof submitted === 'object' ? (submitted as Record<string, unknown>).client_generation_id : null;
    return typeof submittedId === 'string' && submittedId ? submittedId : null;
  }
  export function generationGroupKey(track: Track) {
    const sourceGenerationId = sourceGenerationIdFor(track);
    return typeof sourceGenerationId === 'string' && sourceGenerationId ? `generation:${sourceGenerationId}` : `track:${track.id}`;
  }
  async function uploadTrack(track: Track, songId: string, api: ArchiveImportApi) {
    const audioResponse = await api.uploadAsset(songId, 'legacy_audio', track.audio, `${safeName(track)}.wav`, {
      source: 'service-road-library', localTrackId: track.id,
      durationMs: Number(track.metadata?.duration) > 0 ? Number(track.metadata.duration) * 1000 : null,
      sampleRateHz: Number(track.metadata?.sampleRate) || null,
      channels: Number(track.metadata?.channels) || null
    });
    let scoreAssetId: string | null = null;
    let receiptAssetId: string | null = null;
    const otherAssetIds: string[] = [];
    const artifacts = parseArtifacts(track);
    for (const artifact of artifacts) {
      const format = String(artifact.meta?.format || '');
      const blob = artifactBytes(artifact);
      const artifactRole = artifact.id === 'score' || format === 'abc' ? 'legacy_score'
        : artifact.id === 'generation_receipt' || format === 'service-road-generation-receipt+json' ? 'legacy_receipt' : 'legacy_artifact';
      const uploaded = await api.uploadAsset(songId, artifactRole, blob, `${safeName(track)}-${artifact.id}`, {
        source: 'service-road-library', localTrackId: track.id, artifactId: artifact.id, format: format || null
      });
      if (artifactRole === 'legacy_score') scoreAssetId ||= uploaded.asset.id;
      else if (artifactRole === 'legacy_receipt') receiptAssetId ||= uploaded.asset.id;
      else if (!otherAssetIds.includes(uploaded.asset.id)) otherAssetIds.push(uploaded.asset.id);
    }
    const receipt = receiptClaimFor(track);
    if (!receiptAssetId && receipt) {
      const bytes = new Blob([JSON.stringify(receipt)], { type: 'application/json' });
      receiptAssetId = (await api.uploadAsset(songId, 'legacy_receipt', bytes, `${safeName(track)}-receipt.json`, { source: 'service-road-library', localTrackId: track.id })).asset.id;
    }
    if (!receiptAssetId) {
      const bytes = new Blob([JSON.stringify(manifestFor(track))], { type: 'application/json' });
      receiptAssetId = (await api.uploadAsset(songId, 'legacy_manifest', bytes, `${safeName(track)}-manifest.json`, { source: 'service-road-library', localTrackId: track.id })).asset.id;
    }
    const submitted = localRequest(track);
    const submittedRequest = submitted.request && typeof submitted.request === 'object' ? submitted.request as Record<string, unknown> : null;
    const metadata = track.metadata || {};
    const timing = metadata.returnedTiming && typeof metadata.returnedTiming === 'object' ? metadata.returnedTiming as Record<string, unknown> : {};
    return {
      externalTrackId: track.id,
      title: safeName(track),
      createdAt: track.createdAt,
      sourceGenerationId: typeof metadata.clientGenerationId === 'string' ? metadata.clientGenerationId
        : typeof submitted.client_generation_id === 'string' ? submitted.client_generation_id : null,
      modelId: track.modelId,
      sourceLyrics: track.lyrics,
      sourceOptions: metadata.options && typeof metadata.options === 'object' ? metadata.options : null,
      sourceSeed: metadata.seed ?? null,
      sourceModelId: metadata.submittedModelId ?? track.modelId ?? null,
      backend: metadata.backend ?? null,
      submittedRequest: submitted,
      submittedRequestObserved: Boolean(metadata.submittedRequest && typeof metadata.submittedRequest === 'object' && submittedRequest),
      submittedRequestSha256: metadata.submittedRequestSha256 ?? submitted.submitted_request_sha256 ?? null,
      submittedAbcSha256: metadata.submittedAbcSha256 ?? submitted.submitted_abc_sha256 ?? null,
      generationReceiptClaim: receipt,
      timing,
      metadataSnapshot: manifestFor(track),
      audioAssetId: audioResponse.asset.id,
      scoreAssetId,
      receiptAssetId,
      otherAssetIds
    };
  }

/** Copies only explicitly selected historical recordings. Never changes browser storage. */
export async function importBrowserTracks(tracks: Track[], api: ArchiveImportApi, options: { projectId?: string; onProgress?: (count: number) => void } = {}) {
  if (!tracks.length) return { projectId: options.projectId || '', songs: [] as ControlSong[], importedTrackCount: 0 };
  const projectId = options.projectId || (await api.createProject('Imported browser Library', BROWSER_IMPORT_PROJECT_KEY)).project.id;
  const groups = new Map<string, Track[]>();
  for (const track of tracks) {
    const key = generationGroupKey(track);
    groups.set(key, [...(groups.get(key) || []), track]);
  }
  const songs: ControlSong[] = [];
  let importedTrackCount = 0;
  for (const [groupKey, groupTracks] of groups) {
    const sourceGenerationId = sourceGenerationIdFor(groupTracks[0]);
    const externalKey = `${BROWSER_IMPORT_PROJECT_KEY}:generation:${await sha256Hex(groupKey)}`;
    const song = (await api.createSong(projectId, safeName(groupTracks[0]), externalKey)).song;
    const payloads = [];
    for (const track of groupTracks) payloads.push(await uploadTrack(track, song.id, api));
    await api.importLocalGeneration({ projectId, songId: song.id, sourceGenerationId, tracks: payloads });
    songs.push(song);
    importedTrackCount += groupTracks.length;
    options.onProgress?.(importedTrackCount);
  }
  return { projectId, songs, importedTrackCount };
}
