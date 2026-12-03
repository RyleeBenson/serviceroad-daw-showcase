import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { stableUuid } from '../src/domain.mjs';
import { createArrangementApi, createArrangementOperations } from '../src/arrangement-api.mjs';

const id = value => stableUuid(`arrangement-api-test:${value}`);

function pcm16Wav(frames = 4800) {
  const sampleRateHz = 48000;
  const channels = 2;
  const dataBytes = frames * channels * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + dataBytes, 4); wav.write('WAVE', 8);
  wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22); wav.writeUInt32LE(sampleRateHz, 24);
  wav.writeUInt32LE(sampleRateHz * channels * 2, 28); wav.writeUInt16LE(channels * 2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(dataBytes, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    wav.writeInt16LE(1200, 44 + frame * 4);
    wav.writeInt16LE(-1200, 46 + frame * 4);
  }
  return wav;
}

function savedFixture(sourceBytes) {
  const songId = id('song');
  const planRevisionId = id('revision');
  const sourceAssetId = id('source');
  const trackId = id('track');
  const arrangementId = id('arrangement');
  const clip = {
    id: id('clip'), trackId,
    source: { assetId: sourceAssetId, sha256: createHash('sha256').update(sourceBytes).digest('hex'), sampleRateHz: 48000, startSample: 0, endSample: 4800 },
    timelineStartFrame: 2400, playbackRate: 1, muted: false, gainDb: 0, pan: 0,
    fadeInFrames: 0, fadeOutFrames: 0, locks: []
  };
  const inactiveAssetId = id('muted-source');
  const inactive = structuredClone(clip);
  inactive.id = id('muted-clip');
  inactive.source.assetId = inactiveAssetId;
  inactive.source.sha256 = 'b'.repeat(64);
  inactive.muted = true;
  const arrangement = {
    schemaVersion: 1, id: arrangementId, renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 100 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' },
    tracks: [{ id: trackId, name: 'Audio', kind: 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [clip, inactive]
  };
  const assets = [
    { id: sourceAssetId, blobName: 'source-blob', sha256: clip.source.sha256, byteCount: sourceBytes.length },
    { id: inactiveAssetId, blobName: 'muted-blob', sha256: inactive.source.sha256, byteCount: sourceBytes.length }
  ];
  return { songId, planRevisionId, sourceAssetId, inactiveAssetId, arrangementId, arrangement, assets };
}

function responseStub() {
  return {
    status: null,
    headers: null,
    body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(payload) { this.body = Buffer.from(payload); }
  };
}

test('saved arrangement render route downloads only audible sources and returns a durable decoded receipt', async () => {
  const sourceBytes = pcm16Wav();
  const saved = savedFixture(sourceBytes);
  const parent = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-api-test-'));
  const downloaded = [];
  let registered;
  let storedOutput;
  let savedReceipt = null;
  try {
    const dispatch = createArrangementApi({
      tempRoot: path.join(parent, 'renders'),
      async getValidatedArrangementSource(songId, planRevisionId) {
        assert.equal(songId, saved.songId);
        assert.equal(planRevisionId, saved.planRevisionId);
        return { planRevisionId, arrangement: saved.arrangement, assets: saved.assets };
      },
      async findArrangementRender() { return savedReceipt; },
      async downloadBlob(blobName) {
        downloaded.push(blobName);
        if (blobName === 'muted-blob') throw new Error('Muted source should not be fetched.');
        return { readableStreamBody: Readable.from([sourceBytes]) };
      },
      async persistFileAsset(input) {
        const bytes = await readFile(input.path);
        storedOutput = { ...input, bytes };
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return { inserted: true, asset: { id: id('output'), sha256, contentType: input.contentType, byteCount: bytes.length, durationMs: input.durationMs, sampleRateHz: input.sampleRateHz, channels: input.channels } };
      },
      async registerArrangementRender(input) {
        registered = input;
        return { registered: true, arrangementRenderId: id('render-receipt') };
      }
    });
    const response = responseStub();
    const request = Readable.from([Buffer.from(JSON.stringify({ planRevisionId: saved.planRevisionId }))]);
    request.method = 'POST';
    const handled = await dispatch({ request, response, url: new URL(`http://localhost/v1/songs/${saved.songId}/arrangement/render`) });
    const payload = JSON.parse(response.body.toString('utf8'));
    assert.equal(handled, true);
    assert.equal(response.status, 201);
    assert.deepEqual(downloaded, ['source-blob']);
    assert.equal(storedOutput.contentType, 'audio/wav');
    assert.equal(payload.render.id, id('render-receipt'));
    assert.equal(payload.render.timelineFrames, 7200);
    assert.equal(payload.render.decodedSampleCount, 7200);
    assert.equal(payload.render.sampleRateHz, 48000);
    assert.equal(payload.render.asset.sha256, storedOutput.sha256);
    assert.deepEqual(registered.sourceAssetIds, [saved.sourceAssetId]);
    assert.equal(registered.activeClipCount, 1);
    assert.equal(registered.sampleCount, 7200);
    // Reuse only the actual measured receipt produced above, never upgrade a
    // historical receipt by adding current-policy evidence in a fixture.
    savedReceipt = structuredClone(payload.render);
    const receiptBefore = structuredClone(savedReceipt);
    const replay = Readable.from([Buffer.from(JSON.stringify({ planRevisionId: saved.planRevisionId }))]);
    replay.method = 'POST';
    const replayResponse = responseStub();
    await dispatch({ request: replay, response: replayResponse, url: new URL(`http://localhost/v1/songs/${saved.songId}/arrangement/render`) });
    assert.equal(replayResponse.status, 200);
    assert.deepEqual(JSON.parse(replayResponse.body.toString('utf8')).render, receiptBefore);
    assert.deepEqual(savedReceipt, receiptBefore);
    assert.deepEqual(downloaded, ['source-blob'], 'same-policy receipt reuse must not download or render again');

  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('saved arrangement render route rejects a source stream whose bytes disagree with the durable Asset', async () => {
  const sourceBytes = pcm16Wav();
  const saved = savedFixture(sourceBytes);
  const parent = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-api-test-'));
  let stored = false;
  try {
    const dispatch = createArrangementApi({
      tempRoot: path.join(parent, 'renders'),
      async getValidatedArrangementSource() { return { planRevisionId: saved.planRevisionId, arrangement: saved.arrangement, assets: saved.assets }; },
      async findArrangementRender() { return null; },
      async downloadBlob() { return { readableStreamBody: Readable.from([sourceBytes.subarray(0, sourceBytes.length - 2)]) }; },
      async persistFileAsset() { stored = true; throw new Error('Must not persist an invalid render.'); }
    });
    const request = Readable.from([Buffer.from(JSON.stringify({ planRevisionId: saved.planRevisionId }))]);
    request.method = 'POST';
    await assert.rejects(
      dispatch({ request, response: responseStub(), url: new URL(`http://localhost/v1/songs/${saved.songId}/arrangement/render`) }),
      error => error.code === 'arrangement_source_size_mismatch'
    );
    assert.equal(stored, false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('new policy render request does not reuse or rewrite an unmeasured historical receipt', async () => {
  const sourceBytes = pcm16Wav();
  const saved = savedFixture(sourceBytes);
  const parent = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-api-test-'));
  const existingRender = {
    id: id('existing-render'), planRevisionId: saved.planRevisionId, arrangementId: saved.arrangementId,
    activeClipCount: 1, timelineFrames: 7200, durationMs: 150, decodedSampleCount: 7200,
    sampleRateHz: 48000, channels: 2, decoder: 'ffmpeg', decoderVersion: 'test', sourceAssetIds: [saved.sourceAssetId],
    asset: { id: id('existing-render-asset'), contentUrl: `/control/v1/assets/${id('existing-render-asset')}/content` }
  };
  let rendered = false;
  try {
    const dispatch = createArrangementApi({
      tempRoot: path.join(parent, 'renders'),
      async getValidatedArrangementSource() { return { planRevisionId: saved.planRevisionId, arrangement: saved.arrangement, assets: saved.assets }; },
      async findArrangementRender(songId, planRevisionId, arrangementId) {
        assert.equal(songId, saved.songId);
        assert.equal(planRevisionId, saved.planRevisionId);
        assert.equal(arrangementId, saved.arrangementId);
        return existingRender;
      },
      async downloadBlob() { throw new Error('fixture_new_policy_render_requires_source'); },
      async renderArrangementToFile() { rendered = true; throw new Error('A saved render should not run FFmpeg again.'); }
    });
    const response = responseStub();
    const request = Readable.from([Buffer.from(JSON.stringify({ planRevisionId: saved.planRevisionId }))]);
    request.method = 'POST';
    const before = structuredClone(existingRender);
    await assert.rejects(dispatch({ request, response, url: new URL(`http://localhost/v1/songs/${saved.songId}/arrangement/render`) }), /fixture_new_policy_render_requires_source/);
    assert.equal(response.status, null);
    assert.deepEqual(existingRender, before);
    assert.equal('headroom' in existingRender, false);
    assert.equal(rendered, false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('saved arrangement render history route lists receipts and distinguishes a missing Song', async () => {
  const songId = id('song');
  const history = [{ id: id('history-item'), planRevisionId: id('history-revision') }];
  const dispatch = createArrangementApi({
    async listArrangementRenders(requestedSongId) {
      assert.equal(requestedSongId, songId);
      return history;
    }
  });
  const response = responseStub();
  const handled = await dispatch({
    request: { method: 'GET' }, response,
    url: new URL(`http://localhost/v1/songs/${songId}/arrangement/renders`)
  });
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body.toString('utf8')), { renders: history });

  const missingDispatch = createArrangementApi({ async listArrangementRenders() { return null; } });
  await assert.rejects(
    missingDispatch({
      request: { method: 'GET' }, response: responseStub(),
      url: new URL(`http://localhost/v1/songs/${songId}/arrangement/renders`)
    }),
    error => error.status === 404 && error.code === 'not_found'
  );
});

test('historical admitted snapshot reuses original unmeasured receipt without upgrading or redownloading', async () => {
  const sourceBytes = pcm16Wav();
  const saved = savedFixture(sourceBytes);
  const parent = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-api-test-'));
  const existingRender = {
    id: id('existing-render'), planRevisionId: saved.planRevisionId, arrangementId: saved.arrangementId,
    activeClipCount: 1, timelineFrames: 7200, durationMs: 150, decodedSampleCount: 7200,
    sampleRateHz: 48000, channels: 2, decoder: 'ffmpeg', decoderVersion: 'test', sourceAssetIds: [saved.sourceAssetId],
    asset: { id: id('existing-render-asset'), contentUrl: `/control/v1/assets/${id('existing-render-asset')}/content` }
  };
  let rendered = false;
  try {
    const operations = createArrangementOperations({
      tempRoot: path.join(parent, 'renders'),
      async getValidatedArrangementSource() { return { planRevisionId: saved.planRevisionId, arrangement: saved.arrangement, assets: saved.assets }; },
      async findArrangementRender(songId, planRevisionId, arrangementId) {
        assert.equal(songId, saved.songId);
        assert.equal(planRevisionId, saved.planRevisionId);
        assert.equal(arrangementId, saved.arrangementId);
        return existingRender;
      },
      async downloadBlob() { throw new Error('A saved render should be reused without another download.'); },
      async renderArrangementToFile() { rendered = true; throw new Error('A saved render should not run FFmpeg again.'); }
    });
    const before = structuredClone(existingRender);
    const result = await operations.executeRender({ songId: saved.songId, planRevisionId: saved.planRevisionId,
      snapshot: { planRevisionId: saved.planRevisionId, arrangement: saved.arrangement, assets: saved.assets } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.render, before);
    assert.deepEqual(existingRender, before);
    assert.equal('headroom' in result.body.render, false);
    assert.equal(rendered, false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

