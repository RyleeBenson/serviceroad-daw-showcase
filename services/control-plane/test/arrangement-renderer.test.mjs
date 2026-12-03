import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stableUuid } from '../src/domain.mjs';
import { probeAndAnalyzeAudio } from '../src/audio-dsp.mjs';
import { compileArrangementRender, renderArrangementToFile } from '../src/arrangement-renderer.mjs';

const id = value => stableUuid(`arrangement-render-test:${value}`);

function wavDataOffset(wav) {
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    if (wav.toString('ascii', offset, offset + 4) === 'data') return offset + 8;
    offset += 8 + size + (size % 2);
  }
  assert.fail('WAV data chunk is missing.');
}

function fixture() {
  const assetId = id('asset');
  const trackId = id('track');
  return {
    schemaVersion: 1,
    id: id('arrangement'),
    renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [{ tick: 0, bpm: 100 }], meterMap: [{ tick: 0, numerator: 4, denominator: 4 }], alignmentState: 'planned' },
    tracks: [{ id: trackId, name: 'Audio', kind: 'native_track', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] }],
    clips: [{
      id: id('clip'), trackId,
      source: { assetId, sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 0, endSample: 4800 },
      timelineStartFrame: 2400, playbackRate: 1, muted: false, gainDb: 0, pan: 0,
      fadeInFrames: 0, fadeOutFrames: 0, locks: []
    }]
  };
}

function pcm16Wav(sampleRateHz = 48000, frames = 4800) {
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

test('arrangement mixer compiles source ranges, exact offsets, fades, gains and bounded duration', () => {
  const arrangement = fixture();
  arrangement.clips[0].fadeInFrames = 400;
  arrangement.clips[0].fadeOutFrames = 500;
  arrangement.clips[0].gainDb = -3;
  const compiled = compileArrangementRender(arrangement);
  assert.equal(compiled.totalFrames, 7200);
  assert.equal(compiled.durationMs, 150);
  assert.match(compiled.filterGraph, /atrim=start_sample=0:end_sample=4800/);
  assert.match(compiled.filterGraph, /adelay=2400S:all=1/);
  assert.match(compiled.filterGraph, /afade=t=in/);
  assert.match(compiled.filterGraph, /afade=t=out:ss=4300:ns=500/);
  assert.match(compiled.filterGraph, /volume=-3dB/);
  const muted = structuredClone(arrangement); muted.clips[0].muted = true;
  assert.throws(() => compileArrangementRender(muted), error => error.code === 'arrangement_has_no_audible_clips');
  const mutedSolo = structuredClone(arrangement);
  const otherTrackId = id('other-track');
  mutedSolo.tracks.push({ id: otherTrackId, name: 'Other', kind: 'mix', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] });
  mutedSolo.clips.push({ ...structuredClone(mutedSolo.clips[0]), id: id('other-clip'), trackId: otherTrackId });
  mutedSolo.tracks[0].solo = true;
  mutedSolo.tracks[0].muted = true;
  assert.throws(() => compileArrangementRender(mutedSolo), error => error.code === 'arrangement_has_no_audible_clips');
});

test('local renderer assembles a timeline gap and validates the saved WAV decoded frame count', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-test-'));
  try {
    const source = path.join(directory, 'source.wav');
    const output = path.join(directory, 'arrangement.wav');
    await writeFile(source, pcm16Wav());
    const arrangement = fixture();
    const compiled = compileArrangementRender(arrangement);
    const rendered = await renderArrangementToFile({
      arrangement,
      inputPathsByAssetId: new Map([[id('asset'), source]]),
      outputPath: output
    });
    assert.equal(rendered.decoded.sampleRateHz, 48000);
    assert.equal(rendered.decoded.channels, 2);
    assert.equal(rendered.decoded.sampleCount, compiled.totalFrames);
    const independentlyDecoded = await probeAndAnalyzeAudio(output, { maxBins: 1 });
    assert.equal(independentlyDecoded.sampleCount, 7200);
    assert.equal(rendered.estimatedWavUpperBoundBytes, compiled.totalFrames * 4 + 1024);
    await assert.rejects(
      renderArrangementToFile({ arrangement, inputPathsByAssetId: new Map(), outputPath: output, maxOutputBytes: 100 }),
      error => error.code === 'arrangement_render_too_large'
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('resampled nonzero source ranges contribute through their final expected timeline frame', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'service-road-arrangement-resample-test-'));
  try {
    const source = path.join(directory, 'source-44100.wav');
    const output = path.join(directory, 'arrangement-48000.wav');
    await writeFile(source, pcm16Wav(44100, 4410));
    const arrangement = fixture();
    arrangement.clips[0].source.sampleRateHz = 44100;
    arrangement.clips[0].source.startSample = 1;
    arrangement.clips[0].source.endSample = 4409;
    arrangement.clips[0].timelineStartFrame = 321;
    const compiled = compileArrangementRender(arrangement);
    const rendered = await renderArrangementToFile({
      arrangement,
      inputPathsByAssetId: new Map([[id('asset'), source]]),
      outputPath: output
    });
    const wav = await import('node:fs/promises').then(fs => fs.readFile(output));
    assert.equal(rendered.decoded.sampleCount, compiled.totalFrames);
    assert.equal(compiled.totalFrames, 321 + 4798);
    const dataOffset = wavDataOffset(wav);
    const sampleAtFrame = frame => wav.readInt16LE(dataOffset + frame * 4);
    assert.equal(sampleAtFrame(320), 0, 'timeline space before the clip should stay silent');
    assert.ok(Math.abs(sampleAtFrame(321)) > 100, 'the clip should begin at its requested timeline frame');
    assert.ok(Math.abs(sampleAtFrame(compiled.totalFrames - 1)) > 100, 'the clip tail should contain resampled source audio, not global padding silence');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
