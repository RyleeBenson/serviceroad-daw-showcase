// Offline CPU-image acceptance: synthetic media only, no providers or storage.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeMusicReference } from '../src/music-reference-analysis.mjs';
import { probeAndAnalyzeAudio } from '../src/audio-dsp.mjs';

const execFileAsync = promisify(execFile);
const ffmpeg = process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg';
const pythonBinary = process.env.CONTROL_REFERENCE_ANALYSIS_PYTHON;
assert.ok(pythonBinary, 'Explicit reference-analysis Python runtime required');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = await mkdtemp(path.join(tmpdir(), 'sr-reference-runtime-smoke-'));
const encode = args => execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', ...args], { timeout: 60_000, maxBuffer: 1024 * 1024 });

try {
  const rate = 48_000, frames = rate * 4, bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    const phase = frame % (rate / 2);
    const amplitude = phase < rate * 0.24 ? 0.55 : 0.03;
    bytes.writeInt16LE(Math.round(32767 * amplitude * Math.sin(2 * Math.PI * 110 * frame / rate)), 44 + frame * 2);
  }
  const wav = path.join(directory, 'synthetic.wav');
  await writeFile(wav, bytes, { mode: 0o600 });
  await encode(['-i', wav, '-c:a', 'libmp3lame', '-b:a', '192k', path.join(directory, 'synthetic.mp3')]);
  await encode(['-i', wav, '-c:a', 'aac', '-b:a', '192k', path.join(directory, 'synthetic.m4a')]);

  async function analyze(extension, contentType) {
    const source = path.join(directory, `synthetic.${extension}`);
    const original = await readFile(source), originalSha = sha(original);
    const decoded = await probeAndAnalyzeAudio(source, { maxBins: 1 });
    const selection = { startSample: '4096', endSample: String(decoded.sampleCount - 4096), sampleRateHz: decoded.sampleRateHz };
    const result = await analyzeMusicReference({
      bytes: original,
      snapshot: { kind: 'audio', contentType, sha256: originalSha, selection }
    }, { pythonBinary, ffmpegBinary: ffmpeg });
    assert.equal(sha(original), originalSha);
    assert.equal(result.sourceSha256, originalSha);
    assert.equal(result.analysis.sourceSha256, originalSha);
    assert.deepEqual(result.selection, selection);
    assert.equal(result.analysis.library.version, '1.0.0');
    assert.equal(result.evidence.originalDecodedSource.sampleCount, String(decoded.sampleCount));
    assert.equal(result.analysis.analysisInputSha256, result.evidence.decodedSliceSha256);
    assert.equal(result.analysis.analysisAudio.sampleCount, Number(result.evidence.decodedSlice.sampleCount));
    assert.equal(result.analysis.analysisAudio.sampleRateHz, 22050);
    assert.equal(result.reviewState, 'needs_review');
    for (const feature of ['tempoGuidance', 'onsetGuidance', 'chromaGuidance', 'energyGuidance']) assert.ok(result.analysis[feature]);
    const selected = path.join(directory, `expected-${extension}.wav`);
    await encode([
      '-i', source, '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', `atrim=start_sample=${selection.startSample}:end_sample=${selection.endSample},asetpts=PTS-STARTPTS`,
      '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'wav', selected
    ]);
    assert.equal(sha(await readFile(selected)), result.evidence.decodedSliceSha256, `${extension}: exact decoded sample slice must match`);
    console.log(`CPU ${extension} analysis, exact sample selection, and source/slice hashes passed`);
  }

  // Cold parallel compilation exposed a shared Numba gufunc cache crash;
  // a subsequent call must also work without loading those shared artifacts.
  const concurrent = await Promise.allSettled([analyze('wav', 'audio/wav'), analyze('mp3', 'audio/mpeg')]);
  for (const result of concurrent) if (result.status === 'rejected') throw result.reason;
  await analyze('m4a', 'audio/mp4');
} finally {
  await rm(directory, { recursive: true, force: true });
}
