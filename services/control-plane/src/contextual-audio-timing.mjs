import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getAsset } from './repository.mjs';
import { downloadBlob } from './blob.mjs';
import { runStemTool, stemRuntimePath } from './stem-runtime.mjs';

const RATE = 2000, HOP = 20, ENVELOPE_HZ = RATE / HOP;
async function materialize(asset, target) {
  if (!Number.isSafeInteger(asset?.byteCount) || asset.byteCount < 1 || asset.byteCount > 256 * 1024 * 1024) throw new Error('Timing source exceeds its bounded byte extent.');
  const blob = await downloadBlob(asset.blobName), digest = createHash('sha256'); let bytes = 0;
  if (!blob.readableStreamBody) throw new Error('Timing source bytes are unavailable.');
  await pipeline(blob.readableStreamBody, new Transform({ transform(chunk, _, next) {
    bytes += chunk.length; digest.update(chunk);
    next(bytes > asset.byteCount ? new Error('Timing source exceeded its saved byte count.') : null, chunk);
  } }), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.timeout(120000) });
  if (bytes !== asset.byteCount || digest.digest('hex') !== asset.sha256) throw new Error('Timing source bytes do not match the immutable saved recording.');
}
async function onsetEnvelope({ asset, range, directory, name, runtime }) {
  const input = path.join(directory, `${name}.audio`), output = path.join(directory, `${name}.f32`);
  await materialize(asset, input);
  const filters = range ? [`atrim=start_sample=${range.startSample}:end_sample=${range.endSample}`, 'asetpts=PTS-STARTPTS'] : [];
  filters.push(`aresample=${RATE}`, 'aformat=channel_layouts=mono');
  // This 65-second analysis window never changes a saved or auditioned WAV.
  await runStemTool(runtime.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file,pipe',
    '-i', input, '-map', '0:a:0', '-af', filters.join(','), '-t', '65', '-ar', String(RATE), '-ac', '1', '-f', 'f32le', output], { timeoutMs: 120000 });
  const bytes = await readFile(output);
  if (!bytes.length || bytes.length > 65 * RATE * 4 || bytes.length % 4) throw new Error('The bounded timing analysis decoded an invalid sample extent.');
  const envelope = []; let previous = 0, peak = 0;
  for (let frame = 0; frame < bytes.length / 4; frame += HOP) {
    let energy = 0, count = 0;
    for (let i = frame; i < Math.min(frame + HOP, bytes.length / 4); i++) {
      const sample = bytes.readFloatLE(i * 4); if (!Number.isFinite(sample)) throw new Error('Timing analysis encountered nonfinite PCM.');
      energy += sample * sample; count++;
    }
    const rms = Math.sqrt(energy / count), attack = Math.max(0, rms - previous);
    envelope.push(attack); previous = rms; peak = Math.max(peak, attack);
  }
  return { envelope, peak, frames: bytes.length / 4, assetSha256: asset.sha256 };
}
function periodicity(values, tempoBpm) {
  const expected = 60 * ENVELOPE_HZ / tempoBpm;
  if (!Number.isFinite(expected) || expected < 1 || values.length < expected * 4) return null;
  let best = null;
  for (let lag = Math.max(1, Math.floor(expected * 0.75)); lag <= Math.ceil(expected * 1.25); lag++) {
    let product = 0, left = 0, right = 0;
    for (let i = lag; i < values.length; i++) { product += values[i] * values[i - lag]; left += values[i] ** 2; right += values[i - lag] ** 2; }
    const score = left && right ? product / Math.sqrt(left * right) : 0;
    if (!best || score > best.correlation) best = { lagEnvelopeFrames: lag, estimatedPulseBpm: 60 * ENVELOPE_HZ / lag, correlation: score };
  }
  return best;
}
function compareOnsets(source, context) {
  if (source.length < 200 || context.length < 200) return { available: false, reason: 'The overlap is too short for this onset estimate.' };
  const length = Math.min(source.length, context.length), windows = [];
  for (let section = 0; section < 3; section++) {
    const begin = Math.floor(section * length / 3), end = Math.floor((section + 1) * length / 3); let best = null;
    for (let lag = -200; lag <= 200; lag++) {
      let product = 0, a = 0, b = 0, count = 0;
      for (let i = begin; i < end; i++) {
        const j = i + lag; if (j < 0 || j >= context.length) continue;
        product += source[i] * context[j]; a += source[i] ** 2; b += context[j] ** 2; count++;
      }
      const score = a && b && count >= 100 ? product / Math.sqrt(a * b) : 0;
      if (!best || score > best.correlation) best = { sourceWindowSeconds: [begin / ENVELOPE_HZ, end / ENVELOPE_HZ],
        generatedContextDelaySeconds: lag / ENVELOPE_HZ, correlation: score, overlappingEnvelopeFrames: count };
    }
    windows.push(best);
  }
  return { available: true, windows, maximumLagVariationSeconds: Math.max(...windows.map(w => w.generatedContextDelaySeconds)) - Math.min(...windows.map(w => w.generatedContextDelaySeconds)),
    acousticBeatAlignmentVerified: false, interpretation: 'Onset-envelope similarity is a noisy musical timing diagnostic, not an automatic alignment or exact note-adherence proof.' };
}

/** Measure actual audio without trimming, respeeding or replacing any asset.
 * A weak/failed musical estimate is retained as uncertainty, never a quality gate.
 */
export async function measureContextualAudioTiming({ action, job }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'service-road-contextual-timing-'));
  try {
    const runtime = JSON.parse(await readFile(stemRuntimePath, 'utf8'));
    const targetStem = job.stems.find(stem => stem.name === action.requestedRole);
    const targetAsset = await getAsset(targetStem.assetId);
    if (targetAsset?.sha256 !== targetStem.sha256) throw new Error('The target estimate changed before timing analysis.');
    const target = await onsetEnvelope({ asset: targetAsset, directory, name: 'target', runtime });
    const result = { method: 'positive_rms_onset_envelope_v1', analysisRateHz: RATE, envelopeRateHz: ENVELOPE_HZ,
      targetAssetId: targetStem.assetId, targetAssetSha256: target.assetSha256, decodedAnalysisFrames: target.frames,
      requestedTempoBpm: action.tempoBpm, estimatedPulse: periodicity(target.envelope, action.tempoBpm),
      sourceComparison: null, acousticBeatAlignmentVerified: false, audioModified: false,
      limitations: ['Pulse autocorrelation can select rhythmic subdivisions or miss sparse/nonpercussive phrases.', 'No beat grid is asserted from these estimates and no automatic timing correction is applied.'] };
    if (action.requestedRole === 'drums') {
      const original = await getAsset(action.source.assetId), otherStem = job.stems.find(stem => stem.name === 'other'), other = await getAsset(otherStem.assetId);
      if (original?.sha256 !== action.source.sha256 || other?.sha256 !== otherStem.sha256) throw new Error('The source/context identity changed before onset comparison.');
      const source = await onsetEnvelope({ asset: original, range: action.source, directory, name: 'source', runtime });
      const context = await onsetEnvelope({ asset: other, directory, name: 'context', runtime });
      result.sourceComparison = { sourceAssetSha256: original.sha256, estimatedOtherSha256: other.sha256, ...compareOnsets(source.envelope, context.envelope) };
      result.limitations.push('The separated other channel is an estimate of regenerated accompaniment context, not the original guitar. Similarity does not prove source isolation.');
    }
    return result;
  } finally { await rm(directory, { recursive: true, force: true }); }
}
