import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { getSong, getAsset, isSongAssetLinked } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { listMusicReferences } from './phase-a-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { exportCompositionMidi } from './composition-midi.mjs';
import { renderFullScoreAbc } from './composition-full-score-abc.mjs';
import { exportLegacyScoreAbc } from './composition-legacy-export.mjs';
import { validateSongExportRequest, songExportBinding, assertSongExportCurrent, createSongExportBundle, inspectMidiArtifact, SONG_EXPORT_LIMITS, exportHash } from './song-export.mjs';
import { compileSongAudioExports, renderSongAudioExports } from './song-export-audio.mjs';

const route = /^\/v1\/songs\/([^/]+)\/exports$/;
function referencedAssets(value, result = new Set()) {
  if (!value || typeof value !== 'object') return result;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'assetId' && child !== null) result.add(requireUuid(child, 'assetId'));
    else if (typeof child === 'object') referencedAssets(child, result);
  }
  return result;
}
function sourceClaims(value, result = new Map()) {
  if (!value || typeof value !== 'object') return result;
  if (typeof value.assetId === 'string' && typeof value.sha256 === 'string') {
    const id = requireUuid(value.assetId, 'assetId'), hashes = result.get(id) ?? new Set(); hashes.add(value.sha256.toLowerCase()); result.set(id, hashes);
  }
  for (const child of Object.values(value)) if (typeof child === 'object') sourceClaims(child, result);
  return result;
}

export async function loadSongExportSnapshot(songId, { song = getSong, plan = getSongPlan, references = listMusicReferences, asset = getAsset, linked = isSongAssetLinked } = {}) {
  if (!await song(songId)) throw new HttpError(404, 'not_found', 'Song was not found.');
  const current = await plan(songId);
  if (!current?.currentRevision) throw new HttpError(409, 'song_plan_not_created', 'Save a Song revision before exporting it.');
  const refs = JSON.parse(JSON.stringify(await references(songId))), ids = referencedAssets(current.currentRevision.document);
  referencedAssets(refs, ids);
  const claims = sourceClaims(current.currentRevision.document); sourceClaims(refs, claims);
  if (ids.size > 512) throw new HttpError(413, 'song_export_sources_limit', 'This snapshot exceeds the bounded source catalog. No dependencies were dropped.');
  const assets = [];
  for (const id of [...ids].sort()) {
    const value = await asset(id);
    if (!value || !await linked(songId, id) || !/^[a-f0-9]{64}$/i.test(value.sha256 ?? '') || !Number.isSafeInteger(value.byteCount) || value.byteCount < 1 || [...claims.get(id) ?? []].some(hash => hash !== value.sha256.toLowerCase())) throw new HttpError(409, 'song_export_source_unavailable', 'An exact source Asset is unavailable, changed, or no longer belongs to this Song.', { assetId: id });
    assets.push(value);
  }
  return { songId, revision: current.currentRevision, references: refs, assets,
    sources: assets.map(value => ({ id: value.id.toLowerCase(), sha256: value.sha256.toLowerCase(), byteCount: value.byteCount, contentType: value.contentType, sampleRateHz: value.sampleRateHz ?? null, channels: value.channels ?? null })) };
}

export function createSongExportService({ load = loadSongExportSnapshot, download = downloadBlob, decode = probeAndAnalyzeAudio, renderAudio = renderSongAudioExports } = {}) {
  let busy = false;
  return async ({ songId, body, signal }) => {
    const request = validateSongExportRequest(body);
    if (busy) throw new HttpError(409, 'song_export_busy', 'Another bounded export is running. Wait for it to finish.');
    busy = true; let directory;
    try {
      const snapshot = await load(songId), binding = songExportBinding(snapshot);
      if (binding.revisionId !== request.revisionId) throw new HttpError(409, 'song_export_stale', 'Select the current saved Song revision before export.');
      const current = async () => { signal?.throwIfAborted(); assertSongExportCurrent(binding, await load(songId)); };
      const document = snapshot.revision.document, artifacts = [];
      const dependencies = [
        ...snapshot.sources.map(source => ({ kind: 'source_asset', identity: source, resolution: 'exact_external_asset_required', bundled: false })),
        ...(document.rootDependencies?.dependencies ?? []).map(dependency => ({ kind: 'saved_runtime_dependency', declaration: dependency, resolution: dependency.state === 'pinned' ? 'exact_version_availability_unverified' : 'unresolved', bundled: false }))
      ];
      const project = { format: 'service-road-project-snapshot-v1', binding, document, references: snapshot.references ?? [], dependencies,
        history: { scope: 'selected_revision_only', revisionNumber: snapshot.revision.revisionNumber, parentRevisionId: snapshot.revision.parentRevisionId ?? null },
        portability: 'external_assets_and_runtime_versions_required_not_complete_portable_project' };
      if (request.families.includes('project')) artifacts.push({ path: 'project.json', role: 'project', contentType: 'application/json', bytes: Buffer.from(stableJson(project)), metadata: { completePortableProject: false } });
      const losses = ['Instrument audio and exact instrument/preset timbre are not contained in MIDI or notation.', 'Audio-authoritative edits, mixer processing, automation, fingering and unencoded expressive controls remain in the saved Song (and snapshot when selected); they are not promised in this symbolic file.'];
      if (request.families.includes('midi')) {
        if (![1, 2, 3].includes(document.composition?.schemaVersion)) throw new HttpError(409, 'song_export_midi_unavailable', 'This root has no supported editable composition for MIDI.');
        let bytes; try { bytes = exportCompositionMidi(document.composition, document); } catch (error) { throw new HttpError(422, 'song_export_midi_unrepresentable', error.message); }
        artifacts.push({ path: 'composition.mid', role: 'midi', contentType: 'audio/midi', bytes, metadata: { header: inspectMidiArtifact(bytes), compositionSha256: exportHash(document.composition), scope: 'complete_written_composition', losses } });
      }
      if (request.families.includes('score')) {
        if (![1, 3].includes(document.composition?.schemaVersion)) throw new HttpError(409, 'song_export_score_unavailable', 'Complete notation export requires a saved legacy voice/bar score or canonical rational composition.');
        let score; try { score = document.composition.schemaVersion === 1 ? exportLegacyScoreAbc(document.composition, document) : renderFullScoreAbc(document.composition); } catch (error) { throw new HttpError(422, 'song_export_score_unrepresentable', error.message); }
        artifacts.push({ path: 'composition.abc', role: 'score', contentType: 'text/vnd.abc', bytes: Buffer.from(score.text), metadata: { compositionSha256: exportHash(document.composition), scope: 'complete_written_composition', sourceSchemaVersion: document.composition.schemaVersion, representation: score.representation ?? 'rational-full-score-abc', lineage: score.lineage, tracks: score.tracks, percussionMappings: score.percussionMappings, interpretationWarnings: score.interpretationWarnings ?? [], losses } });
      }
      let graph = null;
      if (request.families.some(family => ['master', 'stems'].includes(family))) {
        const compilation = compileSongAudioExports(snapshot, request); graph = compilation.graph;
        const assets = compilation.inputAssetIds.map(id => snapshot.assets.find(asset => asset.id.toLowerCase() === id));
        if (assets.some(asset => !asset) || assets.reduce((n, asset) => n + asset.byteCount, 0) > SONG_EXPORT_LIMITS.inputBytes) throw new HttpError(413, 'song_export_sources_limit', 'Complete audio export sources exceed the 256 MiB local bound or are missing.');
        directory = await mkdtemp(path.join(tmpdir(), 'service-road-song-export-'));
        const paths = new Map();
        for (const asset of assets) {
          await current();
          const response = await download(asset.blobName), chunks = []; let size = 0;
          if (!response.readableStreamBody) throw new HttpError(502, 'song_export_source_unavailable', 'A source returned no byte stream.');
          for await (const chunk of response.readableStreamBody) { signal?.throwIfAborted(); size += chunk.length; if (size > asset.byteCount) throw new HttpError(502, 'song_export_source_changed', 'Source bytes exceeded their exact saved length.'); chunks.push(chunk); }
          const bytes = Buffer.concat(chunks);
          if (bytes.length !== asset.byteCount || sha256Hex(bytes) !== asset.sha256.toLowerCase()) throw new HttpError(502, 'song_export_source_changed', 'Source bytes differ from their exact saved hash and length.');
          const file = path.join(directory, `${asset.id}.source`); await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
          const decoded = await decode(file, { maxBins: 1 });
          const claims = document.arrangement.clips.filter(clip => clip.source.assetId.toLowerCase() === asset.id.toLowerCase());
          if (claims.some(clip => clip.source.sha256.toLowerCase() !== asset.sha256.toLowerCase() || clip.source.sampleRateHz !== decoded.sampleRateHz || clip.source.endSample > decoded.sampleCount)) throw new HttpError(409, 'song_export_source_changed', 'Source decode/hash no longer matches the saved clip windows.');
          paths.set(asset.id.toLowerCase(), file);
        }
        artifacts.push(...await renderAudio({ compilation, inputPathsByAssetId: paths, directory, beforeOutput: current }));
      }
      const bundle = createSongExportBundle({ binding, request, sources: snapshot.sources, dependencies, graph, artifacts });
      await current();
      return { status: 200, headers: { 'content-type': 'application/vnd.serviceroad.song-export+json', 'content-length': String(bundle.bytes.length), 'content-disposition': `attachment; filename="song-${songId}-revision-${request.revisionId}.srexport.json"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'x-content-sha256': bundle.sha256, 'x-export-manifest-sha256': bundle.manifestSha256, 'x-plan-revision-id': request.revisionId }, body: bundle.bytes };
    } finally { busy = false; if (directory) await rm(directory, { recursive: true, force: true }); }
  };
}

const service = createSongExportService();
export async function dispatchSongExportRoute({ method, pathname, body, signal }, { exportSong = service } = {}) {
  const match = pathname.match(route); if (!match || method !== 'POST') return null;
  return exportSong({ songId: requireUuid(match[1], 'songId'), body, signal });
}
