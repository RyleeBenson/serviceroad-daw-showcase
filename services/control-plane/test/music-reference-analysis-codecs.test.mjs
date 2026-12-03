import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeMusicReference } from '../src/music-reference-analysis.mjs';
import { probeAndAnalyzeAudio } from '../src/audio-dsp.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ffmpeg = process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg';
const python = process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON || path.join(repoRoot, 'work/reference-analysis-venv/bin/python');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixtureWav() {
  const rate = 48_000, frames = rate * 4, wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF', 0, 'ascii'); wav.writeUInt32LE(36 + frames * 2, 4); wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii'); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii'); wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    const pulseFrame = frame % (rate / 2);
    const transient = pulseFrame < 600 ? 0.55 * Math.exp(-pulseFrame / 130) : 0;
    const sample = Math.max(-1, Math.min(1, 0.22 * Math.sin(2 * Math.PI * 110 * frame / rate) + 0.15 * Math.sin(2 * Math.PI * 220 * frame / rate) + transient));
    wav.writeInt16LE(Math.round(sample * 32767), 44 + frame * 2);
  }
  return wav;
}

async function analyzeEncodedReference(t, { extension, codec, contentType, codecArgs }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), `sr-reference-${extension}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const wavPath = path.join(directory, 'fixture.wav'), sourcePath = path.join(directory, `fixture.${extension}`);
  const selectedPath = path.join(directory, 'expected-selection.wav');
  const wavBytes = fixtureWav();
  await writeFile(wavPath, wavBytes, { mode: 0o600 });
  await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', wavPath, '-map', '0:a:0', '-vn', '-sn', '-dn', ...codecArgs, sourcePath], { timeout: 60_000, maxBuffer: 1024 * 1024 });

  const originalBytes = await readFile(sourcePath), originalSha256 = sha(originalBytes);
  const decodedSource = await probeAndAnalyzeAudio(sourcePath, { maxBins: 1 });
  const startSample = 4096, endSample = decodedSource.sampleCount - 4096;
  assert.ok(endSample > startSample);
  const snapshot = {
    kind: 'audio', songId: '9ecbf29f-5a07-4d4a-bac0-ec266e473fdc',
    assetId: '135c832c-3f72-49aa-a466-c4396c80d246', sha256: originalSha256,
    contentType, fileName: `fixture.${extension}`, intendedRole: 'rhythmic and tonal feel guidance',
    startSample: String(startSample), endSample: String(endSample), sampleRateHz: decodedSource.sampleRateHz
  };

  const result = await analyzeMusicReference({ snapshot, bytes: originalBytes }, { ffmpegBinary: ffmpeg, pythonBinary: python });
  assert.equal(sha(originalBytes), originalSha256, 'analysis leaves the original encoded bytes unchanged');
  assert.equal(result.source.sha256, originalSha256);
  assert.equal(result.sourceSha256, originalSha256);
  assert.deepEqual(result.selection, { startSample: String(startSample), endSample: String(endSample), sampleRateHz: decodedSource.sampleRateHz });
  assert.equal(result.evidence.originalDecodedSource.sampleCount, String(decodedSource.sampleCount));
  assert.equal(result.evidence.originalDecodedSource.sampleRateHz, decodedSource.sampleRateHz);
  assert.equal(result.evidence.output.library.version, '1.0.0');
  assert.equal(result.evidence.output.sourceSha256, originalSha256);
  assert.ok(result.evidence.output.tempoGuidance);
  assert.ok(result.evidence.output.onsetGuidance);
  assert.ok(result.evidence.output.chromaGuidance);
  assert.ok(result.evidence.output.energyGuidance);
  assert.equal(result.evidence.output.sourceSelection.startSample, startSample);
  assert.equal(result.evidence.output.sourceSelection.endSample, endSample);
  assert.equal(result.evidence.output.analysisInputSha256, result.evidence.decodedSliceSha256);
  assert.equal(result.evidence.output.analysisAudio.sampleCount, Number(result.evidence.decodedSlice.sampleCount));
  assert.equal(result.reviewState, 'needs_review');
  assert.equal(result.evidence.output.reviewState, 'needs_review');
  assert.equal(result.evidence.output.claims.transcribedNotes, false);
  assert.equal(result.evidence.output.claims.transcribedLyrics, false);
  assert.equal(result.evidence.output.claims.inferredKey, false);

  await execFileAsync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-i', sourcePath,
    '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-af', `atrim=start_sample=${startSample}:end_sample=${endSample},asetpts=PTS-STARTPTS`,
    '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'wav', selectedPath
  ], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const expectedSlice = await readFile(selectedPath);
  assert.equal(sha(expectedSlice), result.evidence.decodedSliceSha256, 'the analyzer sliced precisely the selected decoded frames before downsampling');
  const expectedDecoded = await probeAndAnalyzeAudio(selectedPath, { maxBins: 1 });
  assert.equal(String(expectedDecoded.sampleCount), result.evidence.decodedSlice.sampleCount);
  assert.equal(result.evidence.decodedSlice.channels, 1);
  assert.match(result.evidence.originalDecodedSource.ffmpegVersion, /ffmpeg version/i);
  assert.equal(result.evidence.output.analysisAudio.sampleRateHz, 22050);
}

for (const format of [
  { extension: 'mp3', codec: 'libmp3lame', contentType: 'audio/mpeg', codecArgs: ['-c:a', 'libmp3lame', '-b:a', '192k'] },
  { extension: 'm4a', codec: 'aac', contentType: 'audio/mp4', codecArgs: ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'] }
]) {
  test(`local ${format.extension} reference analysis preserves encoded source hash and exact selected decoded frames`, async t => {
    const ffmpegProbe = spawnSync(ffmpeg, ['-version'], { encoding: 'utf8' });
    if (ffmpegProbe.status !== 0) { t.skip(`FFmpeg is unavailable: ${ffmpegProbe.error?.message || ffmpegProbe.stderr}`); return; }
    const pythonProbe = spawnSync(python, ['-c', 'import librosa; print(librosa.__version__)'], { encoding: 'utf8' });
    if (process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON) {
      assert.equal(pythonProbe.status, 0, `Configured Python must run pinned librosa: ${pythonProbe.stderr || pythonProbe.error || pythonProbe.signal}`);
      assert.equal(pythonProbe.stdout?.trim(), '1.0.0');
    }
    if (pythonProbe.status !== 0 || pythonProbe.stdout?.trim() !== '1.0.0') { t.skip(`Pinned librosa 1.0.0 is unavailable: ${pythonProbe.stderr?.trim() || pythonProbe.error?.message || 'unknown error'}`); return; }
    await analyzeEncodedReference(t, format);
  });
}
