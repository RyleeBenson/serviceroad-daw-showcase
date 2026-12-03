import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { addSavedTakeAudioSource } from '../src/audio-api.mjs';
import { getSongTakeAudioSource } from '../src/repository.mjs';

const songId = '11111111-1111-4111-8111-111111111111';
const takeId = '22222222-2222-4222-8222-222222222222';
const assetId = '33333333-3333-4333-8333-333333333333';
const bytes = Buffer.from('test-only-take-audio-bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');

function takeFixture() {
  return {
    takeId, name: 'Main take',
    asset: { id: assetId, sha256, byteCount: bytes.byteLength, contentType: 'audio/wav', blobName: 'asset/test' }
  };
}

function dependencies({ existing = null, blobBytes = bytes } = {}) {
  const state = { downloaded: 0, analyzed: 0, savedPeaks: 0, registered: 0, sourceArgs: null };
  return {
    state,
    values: {
      getSongTakeAudioSource: async (song, take) => {
        assert.equal(song, songId); assert.equal(take, takeId);
        return takeFixture();
      },
      getSongAudioSource: async () => existing,
      requireBlobConfig: () => {},
      downloadBlob: async blobName => {
        assert.equal(blobName, 'asset/test'); state.downloaded++;
        return { readableStreamBody: Readable.from([blobBytes]) };
      },
      analyzeAudio: async filePath => {
        state.analyzed++;
        assert.match(filePath, /take\.audio$/);
        return { sampleRateHz: 48000, channels: 2, sampleCount: 4, durationMs: 0.083, waveformLevels: [{ samplesPerBin: 1, minMax: [0, 0] }], ffmpegVersion: 'test decoder' };
      },
      persistAsset: async input => {
        state.savedPeaks++;
        assert.equal(input.provenance.takeId, takeId);
        return { asset: { id: '44444444-4444-4444-8444-444444444444' } };
      },
      registerSourceAudio: async args => {
        state.registered++; state.sourceArgs = args;
        return { asset: { id: assetId }, fileName: args.fileName, role: 'source', decodeSampleRateHz: args.decodeSampleRateHz, sampleCount: args.sampleCount, peaksAssetId: args.peaksAssetId };
      }
    }
  };
}

test('saved Take source lookup is scoped to the exact Song and Take', async () => {
  const calls = [];
  class RequestStub {
    constructor(pool) { this.pool = pool; this.params = {}; }
    input(name, type, value) { this.params[name] = value; return this; }
    async query(text) { calls.push({ text, params: this.params }); return { recordset: [{
      TakeId: takeId, OutputName: 'Main take', AssetId: assetId, Sha256: Buffer.from(sha256, 'hex'),
      ContentType: 'audio/wav', ByteCount: bytes.byteLength, DurationMs: 1, SampleRateHz: 48000,
      Channels: 2, ContainerName: 'assets', BlobName: 'asset/test', MetadataJson: '{}', ProvenanceJson: '{}', CreatedAt: new Date(0)
    }] }; }
  }
  const row = await getSongTakeAudioSource(songId, takeId, {
    database: async operation => operation({}), RequestClass: RequestStub
  });
  assert.equal(row.takeId, takeId);
  assert.equal(row.asset.id, assetId);
  assert.equal(calls[0].params.song, songId);
  assert.equal(calls[0].params.take, takeId);
  assert.match(calls[0].text, /t\.SongId=@song AND t\.TakeId=@take/);
});

test('saved Take audio is hash-checked, fully measured, and linked as a same-Song source', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'service-road-take-source-test-'));
  try {
    const env = dependencies();
    const result = await addSavedTakeAudioSource({ songId, takeId }, { ...env.values, tempRoot: root });
    assert.equal(result.reused, false);
    assert.equal(result.source.asset.id, assetId);
    assert.equal(result.source.sampleCount, 4);
    assert.equal(result.source.decodeSampleRateHz, 48000);
    assert.equal(env.state.downloaded, 1);
    assert.equal(env.state.analyzed, 1);
    assert.equal(env.state.savedPeaks, 1);
    assert.equal(env.state.registered, 1);
    assert.equal(env.state.sourceArgs.songId, songId);
    assert.equal(env.state.sourceArgs.assetId, assetId);
    assert.equal(env.state.sourceArgs.sampleCount, 4);
    assert.match(env.state.sourceArgs.fileName, /^Take - Main take - 22222222\.wav$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('saved Take import blocks corrupt asset bytes and reuses an existing exact source without downloading again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'service-road-take-source-test-'));
  try {
    const corrupt = dependencies({ blobBytes: Buffer.from('different bytes') });
    await assert.rejects(addSavedTakeAudioSource({ songId, takeId }, { ...corrupt.values, tempRoot: root }), error => error.code === 'take_audio_asset_mismatch');
    assert.equal(corrupt.state.analyzed, 0);
    assert.equal(corrupt.state.registered, 0);

    const alreadyRegistered = { asset: { id: assetId }, fileName: 'Existing Take.wav', role: 'source', decodeSampleRateHz: 48000, sampleCount: 4 };
    const reused = dependencies({ existing: alreadyRegistered });
    const result = await addSavedTakeAudioSource({ songId, takeId }, { ...reused.values, tempRoot: root });
    assert.equal(result.reused, true);
    assert.equal(result.source, alreadyRegistered);
    assert.equal(reused.state.downloaded, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('saved Take lookup prevents cross-Song source linking', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'service-road-take-source-test-'));
  try {
    const env = dependencies();
    env.values.getSongTakeAudioSource = async () => null;
    await assert.rejects(addSavedTakeAudioSource({ songId, takeId }, { ...env.values, tempRoot: root }), error => error.status === 404);
    assert.equal(env.state.downloaded, 0);
    assert.equal(env.state.registered, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
