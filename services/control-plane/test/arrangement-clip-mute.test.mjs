import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stableUuid } from '../src/domain.mjs';
import { applyArrangementOperations, assertArrangementRevisionLocks } from '../src/arrangement.mjs';
import { compileArrangementRender, renderArrangementToFile } from '../src/arrangement-renderer.mjs';
import { dispatchSongPlanRoute } from '../src/song-plan-api.mjs';
import { blankSongPlan, validatePlanRevisionInput } from '../src/song-plan.mjs';

const id = value => stableUuid(`clip-mute-fixture:${value}`);
function fixture() {
  const clip = {
    id: id('clip-one'), trackId: id('track'),
    source: { assetId: id('source-one'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 4800 },
    timelineStartFrame: 0, muted: false, gainDb: 0, pan: 0,
    fadeInFrames: 0, fadeOutFrames: 0, playbackRate: 1, locks: []
  };
  return {
    schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 100 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' },
    tracks: [{ id: id('track'), name: 'Fixture audio', kind: 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [clip, { ...structuredClone(clip), id: id('clip-two'), source: { ...clip.source, assetId: id('source-two'), sha256: 'b'.repeat(64) } }]
  };
}
function setMute(arrangement, muted) {
  return applyArrangementOperations(arrangement, [{ id: id(`mute-${muted}`), type: 'set_clip', clipId: id('clip-two'), patch: { muted } }]);
}
function pcm16Wav(amplitude) {
  const frames = 4800, channels = 2, rate = 48000, dataBytes = frames * channels * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + dataBytes, 4); wav.write('WAVE', 8);
  wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * channels * 2, 28); wav.writeUInt16LE(channels * 2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(dataBytes, 40);
  for (let frame = 0; frame < frames; frame++) {
    wav.writeInt16LE(amplitude, 44 + frame * 4); wav.writeInt16LE(-amplitude, 46 + frame * 4);
  }
  return wav;
}
function pcmData(wav) {
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    if (wav.toString('ascii', offset, offset + 4) === 'data') return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + size % 2;
  }
  assert.fail('Rendered WAV has no PCM data.');
}

test('per-clip mute survives the Plan append validation path and reverses without changing source identity', async () => {
  const original = fixture();
  const muted = setMute(original, true);
  const restored = setMute(muted, false);
  assert.deepEqual(restored, original);
  assert.equal(original.clips[1].muted, false);
  assert.deepEqual(muted.clips[1].source, original.clips[1].source);
  const before = { ...blankSongPlan(), arrangement: original };
  const document = { ...blankSongPlan(), arrangement: muted };
  assert.equal(assertArrangementRevisionLocks(before, document), true);
  let received;
  const result = await dispatchSongPlanRoute({
    method: 'POST', pathname: `/v1/songs/${id('song')}/plan/revisions`,
    body: { baseRevisionId: id('base-revision'), document, origin: 'user_edit', summary: 'Mute one fixture clip' }
  }, {
    async getSong() { return { id: id('song') }; },
    async appendSongPlanRevision(input) {
      received = input;
      // This fake repository boundary records the validated document; it does
      // not claim to exercise SQL durability or any real Song.
      return { currentRevision: { id: id('next-revision'), document: input.document } };
    }
  });
  assert.equal(result.status, 201);
  assert.deepEqual(received.document.arrangement, muted);
  assert.equal(result.body.plan.currentRevision.document.arrangement.clips[1].muted, true);
  for (const invalid of ['true', 1, null, undefined]) {
    const bad = structuredClone(document); bad.arrangement.clips[1].muted = invalid;
    assert.throws(() => validatePlanRevisionInput({ baseRevisionId: id('base-revision'), document: bad, origin: 'user_edit' }), /muted.*boolean/);
  }
  const locked = structuredClone(before); locked.arrangement.clips[1].locks = ['muted'];
  assert.throws(() => setMute(locked.arrangement, true), error => error.code === 'arrangement_lock_violation');
  assert.throws(() => assertArrangementRevisionLocks(locked, document), error => error.code === 'arrangement_lock_violation');
});

test('rendered PCM excludes a muted overlapping clip and restores its audio when unmuted', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'service-road-clip-mute-'));
  try {
    const original = fixture();
    const muted = setMute(original, true);
    const restored = setMute(muted, false);
    const one = path.join(directory, 'one.wav'), two = path.join(directory, 'two.wav');
    await writeFile(one, pcm16Wav(1200)); await writeFile(two, pcm16Wav(3400));
    const allSources = new Map([[id('source-one'), one], [id('source-two'), two]]);
    const render = async (arrangement, label, sources) => {
      const outputPath = path.join(directory, `${label}.wav`);
      const result = await renderArrangementToFile({ arrangement, inputPathsByAssetId: sources, outputPath });
      assert.equal(result.decoded.sampleCount, 4800);
      return pcmData(await readFile(outputPath));
    };
    const beforePcm = await render(original, 'before', allSources);
    const compiledMuted = compileArrangementRender(muted);
    assert.equal(compiledMuted.activeClipCount, 1);
    assert.deepEqual(compiledMuted.inputAssetIds, [id('source-one')]);
    // The muted source path is deliberately absent: it must never be read.
    const mutedPcm = await render(muted, 'muted', new Map([[id('source-one'), one]]));
    const restoredPcm = await render(restored, 'restored', allSources);
    assert.equal(mutedPcm.length, 4800 * 4);
    for (let frame = 0; frame < 4800; frame++) {
      assert.equal(beforePcm.readInt16LE(frame * 4), 4600);
      assert.equal(beforePcm.readInt16LE(frame * 4 + 2), -4600);
      assert.equal(mutedPcm.readInt16LE(frame * 4), 1200);
      assert.equal(mutedPcm.readInt16LE(frame * 4 + 2), -1200);
    }
    assert.deepEqual(restoredPcm, beforePcm);
    assert.deepEqual(original, fixture(), 'fixture source document stays immutable');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
