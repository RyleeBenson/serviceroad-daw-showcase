import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { stableUuid, sha256Hex } from '../../src/domain.mjs';
import { audioTransformHash, assertTransformSourceSnapshot } from '../../src/audio-transform-contract.mjs';
import { encodeTransformWav } from '../../src/audio-transform-runtime.mjs';
import { createAudioTransformPerformer, finalizeAudioTransform } from '../../src/audio-transform-api.mjs';
import { createStemJobs } from '../../src/stem-jobs.mjs';

const id = text => stableUuid(`retention-regression:${text}`);
export async function fixture(t, { count = 1, mode = '' } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'transform-retention-')); t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = encodeTransformWav(Buffer.alloc(24000 * 8), 48000, 2), hash = sha256Hex(bytes), songId = id('song'), revisionId = id('revision');
  const source = assetId => ({ asset: { id: assetId, sha256: hash, byteCount: bytes.length, channels: 2, blobName: 'fixture' }, source: { role: 'source', sampleCount: 24000, decodeSampleRateHz: 48000 } });
  const request = { schemaVersion: 1, baseRevisionId: revisionId, sources: Array.from({ length: count }, (_, i) => ({ assetId: id(`source${i}`), sha256: hash, startFrame: 0, endFrame: 24000, sampleRateHz: 48000 })), pitchRatio: { numerator: 1, denominator: 1 }, durationRatio: { numerator: 1, denominator: 1 }, formantMode: 'preserved', linkedPolicy: 'joint_channels_shared_map' };
  const context = { projectId: id('project'), documentSha256: audioTransformHash({}), sourceSnapshots: assertTransformSourceSnapshot(request, request.sources.map(s => source(s.assetId)), {}), qualificationSha256: audioTransformHash({}), deploymentIdentity: `sha256:${'a'.repeat(64)}` };
  let renderCalls = 0, imports = 0, saves = 0, savedResult, reached; const barrier = new Promise(resolve => { reached = resolve; }); let release; const held = new Promise(resolve => { release = resolve; });
  const assets = new Map();
  const save = async (value, hooks, kind) => {
    const ordinal = ++saves, sha256 = value.sha256 ?? sha256Hex(value.bytes), identity = { id: id(`saved${ordinal}`), sha256, blobName: `fixture/${ordinal}`, byteCount: value.byteCount ?? value.bytes.length };
    await hooks?.beforeUpload?.(identity);
    if (mode === `${kind}_held`) { reached(); await held; }
    if (mode === `${kind}_lost`) { const error = new Error('Synthetic asset acknowledgement lost'); error.assetRecovery = { ...identity, state: 'insert_outcome_unconfirmed_bytes_retained' }; throw error; }
    const asset = { ...identity }; assets.set(asset.id, asset); return { asset };
  };
  const deps = {
    getSongPlan: async () => ({ currentRevision: { id: revisionId, document: {} } }), getAsset: async asset => source(asset).asset, getSongAudioRegionSource: async (_song, asset) => source(asset).source,
    configuration: async () => ({ qualification: {}, deploymentIdentity: context.deploymentIdentity }), downloadBlob: async () => ({ readableStreamBody: Readable.from([bytes]) }),
    renderAudioTransform: async ({ workDir, signal }) => {
      renderCalls++; if (mode === 'render_held') { reached(); await held; }
      if (signal.aborted) throw signal.reason;
      const outputs = [];
      for (const [i, selected] of request.sources.entries()) { const file = path.join(workDir, `fixture${i}.wav`); await writeFile(file, bytes); outputs.push({ path: file, sourceAssetId: selected.assetId, sha256: hash, byteCount: bytes.length, sampleRateHz: 48000, channels: 2, sampleCount: 24000 }); }
      return { outputs, receipt: { outputs: outputs.map(({ path, ...output }) => output), runtime: { binarySha256: 'b'.repeat(64) }, wallMs: 1 } };
    },
    persistFileAsset: (value, _store, hooks) => save(value, hooks, 'audio'), persistAsset: (value, _store, hooks) => save(value, hooks, 'receipt'),
    getGenerationResult: async () => savedResult,
    importCompletedGeneration: async input => { imports++; savedResult = { generation: { songId, status: 'succeeded', requestHash: input.requestHash }, takes: input.takes.map(take => ({ id: take.takeId, audio: assets.get(take.audioAssetId), receipt: assets.get(take.receiptAssetId) })) }; if (mode === 'import_held') { reached(); await held; } if (mode === 'import_lost') throw new Error('Synthetic import ACK lost'); }
  };
  const jobs = createStemJobs({ root, jobKind: 'audio_transform', capability: async () => ({ available: true }), perform: createAudioTransformPerformer(deps) });
  const input = { songId, sourceAssetId: request.sources[0].assetId, sourceSha256: hash, idempotencyKey: 'retention-test-request', request, context };
  return { root, jobs, deps, input, barrier, release, get imports() { return imports; }, get renderCalls() { return renderCalls; }, get saves() { return saves; }, reopen: () => createStemJobs({ root, jobKind: 'audio_transform', capability: async () => ({ available: false }), perform: async () => assert.fail('No rerender') }) };
}
