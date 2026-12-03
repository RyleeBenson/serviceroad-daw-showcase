import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';

const ALGORITHM_VERSION = 'service-road-local-flips-v1';
const CONTENT_TYPE = 'audio/wav';
const MAX_CHANNELS = 32;
const MAX_WAVEFORM_BINS = 262_144;
const STDERR_LIMIT_BYTES = 64 * 1024;
const PROBE_STDOUT_LIMIT_BYTES = 1024 * 1024;
const TOOL_TIMEOUT_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 60 * 1000;

const ffmpegBinary = process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg';
const ffprobeBinary = process.env.SERVICE_ROAD_FFPROBE || 'ffprobe';
let ffmpegVersionPromise;

function commandLabel(binary) {
  return path.basename(binary);
}

function boundedText(chunks, length) {
  if (!length) return '';
  const text = Buffer.concat(chunks, length).toString('utf8').trim();
  return text.length > 2400 ? `${text.slice(0, 2400)}… [truncated]` : text;
}

function commandError(binary, { code, signal, stderr, timedOut, cause, detail, timeoutMs = TOOL_TIMEOUT_MS }) {
  const capacityError = !timedOut && !cause && !detail && localAudioExitError(code, { binary, diagnostic: boundedText(stderr.chunks, stderr.length), signal });
  if (capacityError) return capacityError;
  const label = commandLabel(binary);
  const message = timedOut
    ? `${label} exceeded its ${timeoutMs / 1000}s timeout.`
    : detail || `${label} ${code == null ? `ended (${signal || 'unknown signal'})` : `exited with code ${code}`}.`;
  const diagnostic = boundedText(stderr.chunks, stderr.length);
  const error = new Error(diagnostic ? `${message} ${diagnostic}` : message, cause ? { cause } : undefined);
  error.code = timedOut ? 'AUDIO_TOOL_TIMEOUT' : 'AUDIO_TOOL_FAILED';
  error.tool = label;
  return error;
}

function appendBounded(target, chunk, limit) {
  const available = Math.max(0, limit - target.length);
  if (available > 0) {
    const saved = chunk.subarray(0, available);
    target.chunks.push(saved);
    target.length += saved.length;
  }
}

function spawnCaptured(binary, args, { timeoutMs, stdoutLimitBytes = PROBE_STDOUT_LIMIT_BYTES, signal: abortSignal } = {}) {
  abortSignal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let child;
    try {
      const command = localAudioCommand(binary, args, { timeoutMs });
      child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(commandError(binary, { cause: error, stderr: { chunks: [], length: 0 }, detail: `${commandLabel(binary)} could not start.` }));
      return;
    }

    const abort = () => child.kill('SIGKILL');
    abortSignal?.addEventListener('abort', abort, { once: true });
    if (abortSignal?.aborted) abort();
    const stdout = { chunks: [], length: 0 };
    const stderr = { chunks: [], length: 0 };
    let spawnError = null;
    let streamError = null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', chunk => {
      if (stdout.length + chunk.length > stdoutLimitBytes) {
        streamError = new Error(`${commandLabel(binary)} output exceeded the ${stdoutLimitBytes}-byte limit.`);
        child.kill('SIGKILL');
        return;
      }
      appendBounded(stdout, chunk, stdoutLimitBytes);
    });
    child.stdout.on('error', error => { streamError = error; child.kill('SIGKILL'); });
    child.stderr.on('data', chunk => appendBounded(stderr, chunk, STDERR_LIMIT_BYTES));
    child.stderr.on('error', error => { streamError ||= error; child.kill('SIGKILL'); });
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', abort);
      if (abortSignal?.aborted) { reject(abortSignal.reason); return; }
      if (spawnError || streamError || timedOut || code !== 0) {
        const error = commandError(binary, {
          code,
          signal,
          stderr,
          timedOut,
          cause: spawnError || streamError,
          timeoutMs,
          detail: streamError?.message
        });
        reject(error);
        return;
      }
      resolve(Buffer.concat(stdout.chunks, stdout.length).toString('utf8'));
    });
  });
}

function streamProcess(binary, args, onStdout, timeoutMs = TOOL_TIMEOUT_MS, abortSignal) {
  abortSignal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let child;
    try {
      const command = localAudioCommand(binary, args, { timeoutMs });
      child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(commandError(binary, { cause: error, stderr: { chunks: [], length: 0 }, detail: `${commandLabel(binary)} could not start.` }));
      return;
    }

    const abort = () => child.kill('SIGKILL');
    abortSignal?.addEventListener('abort', abort, { once: true });
    if (abortSignal?.aborted) abort();
    const stderr = { chunks: [], length: 0 };
    let spawnError = null;
    let streamError = null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', chunk => {
      if (streamError) return;
      try {
        onStdout(chunk);
      } catch (error) {
        streamError = error;
        child.kill('SIGKILL');
      }
    });
    child.stdout.on('error', error => { streamError ||= error; child.kill('SIGKILL'); });
    child.stderr.on('data', chunk => appendBounded(stderr, chunk, STDERR_LIMIT_BYTES));
    child.stderr.on('error', error => { streamError ||= error; child.kill('SIGKILL'); });
    child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', abort);
      if (abortSignal?.aborted) { reject(abortSignal.reason); return; }
      if (spawnError || streamError || timedOut || code !== 0) {
        reject(commandError(binary, {
          code,
          signal,
          stderr,
          timedOut,
          cause: spawnError || streamError,
          timeoutMs,
          detail: streamError?.message
        }));
        return;
      }
      resolve();
    });
  });
}

async function probeAudio(pathname, { signal } = {}) {
  const raw = await spawnCaptured(ffprobeBinary, [
    '-hide_banner', '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name,sample_rate,channels,duration,duration_ts,time_base:format=format_name,duration',
    '-of', 'json', pathname
  ], { timeoutMs: PROBE_TIMEOUT_MS, signal });

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error('ffprobe returned invalid JSON for the audio file.', { cause });
  }
  const stream = parsed.streams?.[0];
  if (!stream) throw new Error('The file has no decodable audio stream.');
  const sampleRateHz = Number(stream.sample_rate);
  const channels = Number(stream.channels);
  if (!Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768_000) {
    throw new Error('ffprobe did not return a valid audio sample rate.');
  }
  if (!Number.isSafeInteger(channels) || channels < 1 || channels > MAX_CHANNELS) {
    throw new Error(`Audio channel count must be between 1 and ${MAX_CHANNELS}.`);
  }

  const durationSeconds = [
    Number(stream.duration),
    Number.isFinite(Number(stream.duration_ts)) && /^\d+\/\d+$/.test(String(stream.time_base || ''))
      ? Number(stream.duration_ts) * Number(stream.time_base.split('/')[0]) / Number(stream.time_base.split('/')[1])
      : NaN,
    Number(parsed.format?.duration)
  ].find(value => Number.isFinite(value) && value > 0) || null;

  return {
    sampleRateHz,
    channels,
    durationSeconds,
    codecName: typeof stream.codec_name === 'string' ? stream.codec_name : null,
    formatName: typeof parsed.format?.format_name === 'string' ? parsed.format.format_name : null
  };
}

/** Read the real decoded format without changing the source. */
export async function probeAudioFormat(pathname, options) { return probeAudio(pathname, options); }

/** Hash exact decoded values, not a quantized PCM16 conversion of a source.
 * f64 is exact for every signed PCM16 sample and keeps comparisons streaming. */
export async function hashDecodedAudioRange(pathname, { startFrame, endFrame, sampleRateHz, channels, signal }) {
  if (!Number.isSafeInteger(startFrame) || startFrame < 0 || !Number.isSafeInteger(endFrame) || endFrame <= startFrame) throw new TypeError('A positive exact decoded frame range is required.');
  const format = await probeAudio(pathname, { signal });
  if (format.sampleRateHz !== sampleRateHz || format.channels !== channels) throw new Error('Decoded PCM format changed before exact comparison.');
  const hash = createHash('sha256');
  const expectedBytes = (endFrame - startFrame) * channels * 8;
  if (!Number.isSafeInteger(expectedBytes)) throw new TypeError('Decoded comparison exceeds exact byte-count bounds.');
  let byteCount = 0;
  await streamProcess(ffmpegBinary, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', pathname,
    '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-af', `atrim=start_sample=${startFrame}:end_sample=${endFrame},asetpts=PTS-STARTPTS`,
    '-c:a', 'pcm_f64le', '-f', 'f64le', 'pipe:1'
  ], chunk => {
    byteCount += chunk.length;
    if (byteCount > expectedBytes) throw new Error('Decoded comparison exceeded its exact frame range.');
    hash.update(chunk);
  }, TOOL_TIMEOUT_MS, signal);
  if (byteCount !== expectedBytes) throw new Error('Decoded comparison ended before its exact frame range.');
  return { sha256: hash.digest('hex'), byteCount, frameCount: endFrame - startFrame };
}

async function getFfmpegVersion(signal) {
  signal?.throwIfAborted();
  if (signal) return (await spawnCaptured(ffmpegBinary, ['-version'], { timeoutMs: PROBE_TIMEOUT_MS, stdoutLimitBytes: 32 * 1024, signal })).split(/\r?\n/).slice(0, 3).join('\n').slice(0, 1800);
  if (!ffmpegVersionPromise) {
    ffmpegVersionPromise = spawnCaptured(ffmpegBinary, ['-version'], {
      timeoutMs: PROBE_TIMEOUT_MS,
      stdoutLimitBytes: 32 * 1024
    }).then(output => output.split(/\r?\n/).slice(0, 3).join('\n').slice(0, 1800))
      .catch(error => {
        ffmpegVersionPromise = undefined;
        throw error;
      });
  }
  return ffmpegVersionPromise;
}

function emptyBin(channels) {
  const values = new Float32Array(channels * 2);
  for (let channel = 0; channel < channels; channel += 1) {
    values[channel * 2] = Infinity;
    values[channel * 2 + 1] = -Infinity;
  }
  return values;
}

function mergeBins(left, right) {
  const merged = new Float32Array(left.length);
  for (let index = 0; index < left.length; index += 2) {
    merged[index] = Math.min(left[index], right[index]);
    merged[index + 1] = Math.max(left[index + 1], right[index + 1]);
  }
  return merged;
}

class WaveformAccumulator {
  constructor(channels, maxBins, estimatedSamples) {
    this.channels = channels;
    this.maxBins = maxBins;
    this.samplesPerBin = estimatedSamples > 0 ? Math.max(1, Math.ceil(estimatedSamples / maxBins)) : 1;
    this.bins = [];
    this.current = emptyBin(channels);
    this.currentFrames = 0;
    this.sampleCount = 0;
  }

  addInterleaved(buffer, start, end) {
    const bytesPerFrame = this.channels * 4;
    for (let offset = start; offset < end; offset += bytesPerFrame) {
      for (let channel = 0; channel < this.channels; channel += 1) {
        const value = buffer.readFloatLE(offset + channel * 4);
        if (!Number.isFinite(value)) throw new Error('Decoded audio contains a non-finite PCM sample.');
        const pairOffset = channel * 2;
        if (value < this.current[pairOffset]) this.current[pairOffset] = value;
        if (value > this.current[pairOffset + 1]) this.current[pairOffset + 1] = value;
      }
      this.currentFrames += 1;
      this.sampleCount += 1;
      if (this.currentFrames === this.samplesPerBin) {
        this.bins.push({ values: this.current, frames: this.currentFrames });
        this.current = emptyBin(this.channels);
        this.currentFrames = 0;
        if (this.bins.length > this.maxBins) this.coarsen();
      }
    }
  }

  coarsen() {
    const targetFrames = this.samplesPerBin * 2;
    const items = this.bins;
    if (this.currentFrames > 0) items.push({ values: this.current, frames: this.currentFrames });
    const coarser = [];
    let partial = null;
    let partialFrames = 0;
    for (const item of items) {
      partial = partial ? mergeBins(partial, item.values) : item.values;
      partialFrames += item.frames;
      if (partialFrames >= targetFrames) {
        coarser.push({ values: partial, frames: partialFrames });
        partial = null;
        partialFrames = 0;
      }
    }
    this.bins = coarser;
    this.samplesPerBin = targetFrames;
    this.current = partial || emptyBin(this.channels);
    this.currentFrames = partialFrames;
  }

  finish() {
    while (this.currentFrames > 0) {
      this.bins.push({ values: this.current, frames: this.currentFrames });
      this.current = emptyBin(this.channels);
      this.currentFrames = 0;
      if (this.bins.length > this.maxBins) this.coarsen();
    }
    if (!this.sampleCount || !this.bins.length) throw new Error('The audio stream decoded to zero samples.');

    const levels = [];
    let width = this.samplesPerBin;
    let bins = this.bins.map(bin => bin.values);
    while (true) {
      const minMax = new Array(bins.length * this.channels * 2);
      let write = 0;
      for (const bin of bins) {
        for (let index = 0; index < bin.length; index += 1) minMax[write++] = bin[index];
      }
      levels.push({ samplesPerBin: width, minMax });
      if (bins.length <= 1) break;

      const next = [];
      for (let index = 0; index < bins.length; index += 2) {
        next.push(index + 1 < bins.length ? mergeBins(bins[index], bins[index + 1]) : bins[index]);
      }
      bins = next;
      width *= 2;
    }
    return levels;
  }
}

function validateMaxBins(maxBins) {
  if (!Number.isSafeInteger(maxBins) || maxBins < 1 || maxBins > MAX_WAVEFORM_BINS) {
    throw new RangeError(`maxBins must be an integer from 1 to ${MAX_WAVEFORM_BINS}.`);
  }
}

async function analyze(pathname, { maxBins = 65_536, signal } = {}) {
  validateMaxBins(maxBins);
  const metadata = await probeAudio(pathname, { signal });
  const ffmpegVersion = await getFfmpegVersion(signal);
  const estimatedSamples = metadata.durationSeconds ? metadata.durationSeconds * metadata.sampleRateHz : 0;
  const accumulator = new WaveformAccumulator(metadata.channels, maxBins, estimatedSamples);
  const frameBytes = metadata.channels * 4;
  let remainder = Buffer.alloc(0);

  await streamProcess(ffmpegBinary, [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-i', pathname,
    '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-ar', String(metadata.sampleRateHz), '-ac', String(metadata.channels),
    '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'
  ], chunk => {
    const complete = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
    const alignedBytes = complete.length - (complete.length % frameBytes);
    accumulator.addInterleaved(complete, 0, alignedBytes);
    remainder = alignedBytes < complete.length ? Buffer.from(complete.subarray(alignedBytes)) : Buffer.alloc(0);
  }, TOOL_TIMEOUT_MS, signal);

  if (remainder.length) throw new Error('FFmpeg output ended in the middle of a PCM audio frame.');
  const waveformLevels = accumulator.finish();
  const durationMs = Number((accumulator.sampleCount * 1000 / metadata.sampleRateHz).toFixed(3));
  return {
    result: {
      sampleRateHz: metadata.sampleRateHz,
      channels: metadata.channels,
      sampleCount: accumulator.sampleCount,
      durationMs,
      waveformLevels,
      ffmpegVersion
    },
    metadata
  };
}

/**
 * Probe an audio file and stream-decode it to obtain an exact decoded-frame count
 * plus a per-channel waveform pyramid. Each bin stores interleaved [min,max]
 * pairs in channel order: [ch0Min,ch0Max,ch1Min,ch1Max,...].
 */
export async function probeAndAnalyzeAudio(pathname, { maxBins = 65_536, signal } = {}) {
  const { result } = await analyze(pathname, { maxBins, signal });
  return result;
}

function numberText(value) {
  return String(Number(value.toPrecision(12)));
}

function splitFrames(totalFrames, count) {
  const boundaries = [];
  for (let index = 0; index < count; index += 1) {
    boundaries.push({
      start: Math.floor(index * totalFrames / count),
      end: Math.floor((index + 1) * totalFrames / count)
    });
  }
  return boundaries;
}

function fadeFilter(frames, sampleRateHz, maxFadeMs) {
  const maxFadeFrames = Math.max(1, Math.round(sampleRateHz * maxFadeMs / 1000));
  const fadeFrames = Math.min(maxFadeFrames, Math.floor(frames / 3));
  if (fadeFrames < 1) return '';
  return `,afade=t=in:ss=0:ns=${fadeFrames},afade=t=out:ss=${frames - fadeFrames}:ns=${fadeFrames}`;
}

function fragmentGraph({ frames, sampleRateHz, count, order, reverseOrdinals, fadeMs, prefix }) {
  const segments = splitFrames(frames, count);
  const filters = [`[region]asplit=${count}${segments.map((_, index) => `[${prefix}in${index}]`).join('')}`];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const length = segment.end - segment.start;
    if (length < 1) throw new Error(`The selected region is too short for a ${count}-chop recipe.`);
    let filter = `[${prefix}in${index}]atrim=start_sample=${segment.start}:end_sample=${segment.end},asetpts=PTS-STARTPTS`;
    if (reverseOrdinals.has(index)) filter += ',areverse';
    filter += fadeFilter(length, sampleRateHz, fadeMs);
    filter += `[${prefix}part${index}]`;
    filters.push(filter);
  }
  const orderedInputs = order.map(index => `[${prefix}part${index}]`).join('');
  filters.push(`${orderedInputs}concat=n=${count}:v=0:a=1[output]`);
  return filters.join(';');
}

function buildRecipe({ slot, metadata, sampleRateHz, startSample, endSample, filterGraph, specifics, inputOptions, outputOptions }) {
  return {
    algorithmVersion: ALGORITHM_VERSION,
    slot,
    sourceCodec: metadata.codecName,
    sourceContainer: metadata.formatName,
    sampleRateHz,
    channels: metadata.channels,
    sourceRange: { startSample, endSample, convention: 'half-open' },
    inputOptions,
    filterGraph,
    outputOptions,
    ffmpegVersion: specifics.ffmpegVersion,
    ...specifics.details
  };
}

function outputArgs(sourcePath, filterGraph, outputPath, sampleRateHz, channels) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
    '-i', sourcePath,
    '-filter_complex', filterGraph,
    '-map', '[output]', '-map_metadata', '-1',
    '-ar', String(sampleRateHz), '-ac', String(channels),
    '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact',
    '-f', 'wav', outputPath
  ];
}

async function runRender({ sourcePath, outputPath, filterGraph, sampleRateHz, channels }) {
  const args = outputArgs(sourcePath, filterGraph, outputPath, sampleRateHz, channels);
  await streamProcess(ffmpegBinary, args, () => {});
  const output = await probeAudio(outputPath);
  if (output.sampleRateHz !== sampleRateHz || output.channels !== channels) {
    throw new Error('Rendered WAV metadata did not preserve the requested sample rate and channel count.');
  }
  if (!output.durationSeconds || !Number.isFinite(output.durationSeconds)) {
    throw new Error('ffprobe could not determine the rendered WAV duration.');
  }
  return Number((output.durationSeconds * 1000).toFixed(3));
}

/** Render a bounded filter graph to a PCM WAV and verify its decoded format/frame count. */
export async function renderArrangementAudio({ inputPaths, filterGraph, outputPath, sampleRateHz, expectedFrames, headroomPolicy = null, preserveExactPcm = false, fixedHeadroomGainDb = null, signal }) {
  signal?.throwIfAborted();
  if (!Array.isArray(inputPaths) || inputPaths.length < 1 || inputPaths.length > 128
      || inputPaths.some(value => typeof value !== 'string' || !value)) {
    throw new TypeError('inputPaths must contain one to 128 local audio paths.');
  }
  if (typeof filterGraph !== 'string' || !filterGraph || filterGraph.length > 4 * 1024 * 1024) {
    throw new TypeError('filterGraph must be a non-empty bounded FFmpeg filter graph.');
  }
  if (typeof outputPath !== 'string' || !outputPath) throw new TypeError('outputPath must be a local path.');
  if (!Number.isInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 96000) throw new TypeError('sampleRateHz must be an integer in [1, 96000].');
  if (!Number.isSafeInteger(expectedFrames) || expectedFrames < 1) throw new TypeError('expectedFrames must be a positive exact integer.');
  if (headroomPolicy !== null && headroomPolicy !== 'attenuate_only_peak_headroom_v1') throw new TypeError('Unsupported explicit arrangement headroom policy.');
  if (headroomPolicy && fixedHeadroomGainDb !== null && (!Number.isFinite(fixedHeadroomGainDb) || fixedHeadroomGainDb > 0 || fixedHeadroomGainDb < -120)) throw new TypeError('Shared headroom gain must be finite attenuation.');
  const floatPath = headroomPolicy ? `${outputPath}.unclipped-float.wav` : null;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n'];
  for (const inputPath of inputPaths) args.push('-i', inputPath);
  args.push(
    '-filter_complex', filterGraph,
    '-map', '[master]', '-map_metadata', '-1',
    '-ar', String(sampleRateHz), '-ac', '2',
    '-c:a', headroomPolicy ? 'pcm_f32le' : 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact',
    '-f', 'wav', floatPath ?? outputPath
  );
  if (headroomPolicy) {
    try {
      await streamProcess(ffmpegBinary, args, () => {}, TOOL_TIMEOUT_MS, signal);
      const floating = await probeAndAnalyzeAudio(floatPath, { maxBins: 1, signal });
      if (floating.sampleRateHz !== sampleRateHz || floating.channels !== 2 || floating.sampleCount !== expectedFrames) throw new Error('Unclipped arrangement changed its exact frame contract.');
      const inputPeak = Math.max(...floating.waveformLevels[0].minMax.map(Math.abs));
      const ceiling = 10 ** (-1 / 20);
      const gain = preserveExactPcm ? 1 : fixedHeadroomGainDb !== null ? 10 ** (fixedHeadroomGainDb / 20) : inputPeak > ceiling ? ceiling / inputPeak : 1;
      if (!Number.isFinite(inputPeak) || !Number.isFinite(gain) || gain <= 0 || inputPeak * gain > 1) {
        const error = new Error(preserveExactPcm ? 'This mix would clip, but exact master PCM protection forbids attenuation. Lower only unprotected levels or revise the protection deliberately.' : 'A track exceeds the shared master headroom after cancellation in the mix. Lower its saved level before exporting PCM16 stems.');
        error.code = 'ARRANGEMENT_HEADROOM_REQUIRED'; throw error;
      }
      await streamProcess(ffmpegBinary, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-i', floatPath, '-map', '0:a:0', '-map_metadata', '-1', '-af', `volume=${gain}:precision=double`, '-ar', String(sampleRateHz), '-ac', '2', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'wav', outputPath], () => {}, TOOL_TIMEOUT_MS, signal);
      const decoded = await probeAndAnalyzeAudio(outputPath, { maxBins: 1, signal });
      if (decoded.sampleRateHz !== sampleRateHz || decoded.channels !== 2 || decoded.sampleCount !== expectedFrames) throw new Error('Headroom encoding changed the exact arrangement frames.');
      const outputPeak = Math.max(...decoded.waveformLevels[0].minMax.map(Math.abs));
      if (outputPeak > inputPeak * gain + 1 / 32768 + 1e-7) throw new Error('Encoded arrangement exceeds its measured headroom bound.');
      return { ...decoded, headroom: { version: headroomPolicy, inputPeak, outputPeak, appliedGainDb: 20 * Math.log10(gain), targetPeakDbfs: -1, preserveExactPcm, sharedGain: fixedHeadroomGainDb !== null, clippedBeforeEncoding: false, sourceAssetsModified: false, relativeBalancePreserved: true, musicalAcceptance: 'unreviewed' } };
    } finally { await rm(floatPath, { force: true }).catch(() => {}); }
  }
  await streamProcess(ffmpegBinary, args, () => {}, TOOL_TIMEOUT_MS, signal);
  signal?.throwIfAborted();
  const decoded = await probeAndAnalyzeAudio(outputPath, { maxBins: 1, signal });
  if (decoded.sampleRateHz !== sampleRateHz || decoded.channels !== 2 || decoded.sampleCount !== expectedFrames) {
    throw new Error(`Rendered WAV decoded as ${decoded.sampleCount} frames at ${decoded.sampleRateHz} Hz/${decoded.channels} channels; expected ${expectedFrames} frames at ${sampleRateHz} Hz/stereo.`);
  }
  return decoded;
}

/**
 * Render three deterministic local DSP alternatives from an exact source-frame
 * region. The original source is never modified and no inference service is used.
 */
export async function renderFlipSet({ sourcePath, startSample, endSample, sampleRateHz, outputDirectory }) {
  if (!sourcePath || typeof sourcePath !== 'string') throw new TypeError('sourcePath must be a file path.');
  if (!outputDirectory || typeof outputDirectory !== 'string') throw new TypeError('outputDirectory must be a directory path.');
  if (!Number.isSafeInteger(startSample) || startSample < 0) throw new RangeError('startSample must be a non-negative safe integer.');
  if (!Number.isSafeInteger(endSample) || endSample <= startSample) throw new RangeError('endSample must be a safe integer greater than startSample.');
  if (!Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768_000) throw new RangeError('sampleRateHz must be a valid positive sample rate.');

  // This check gives the frame bounds a server-decoded timeline and rejects
  // out-of-range selections before creating candidate files.
  const { result: source, metadata } = await analyze(sourcePath, { maxBins: 1 });
  if (source.sampleRateHz !== sampleRateHz) {
    throw new RangeError(`sampleRateHz (${sampleRateHz}) must match the probed source rate (${source.sampleRateHz}) so the stored frame bounds remain exact.`);
  }
  if (endSample > source.sampleCount) {
    throw new RangeError(`endSample (${endSample}) exceeds the decoded source frame count (${source.sampleCount}).`);
  }
  const regionFrames = endSample - startSample;
  if (regionFrames < 8) throw new RangeError('The selected region must contain at least eight decoded samples.');
  const ffmpegVersion = source.ffmpegVersion;
  const channels = source.channels;
  const commonPrefix = `[0:a:0]aresample=${sampleRateHz},atrim=start_sample=${startSample}:end_sample=${endSample},asetpts=PTS-STARTPTS[region]`;
  const inputOptions = ['-hide_banner', '-loglevel error', '-nostdin', '-n', '-i <source asset>'];
  const outputOptions = [
    '-map [output]', '-map_metadata -1', `-ar ${sampleRateHz}`, `-ac ${channels}`,
    '-c:a pcm_s16le', '-fflags +bitexact', '-flags:a +bitexact', '-f wav'
  ];
  const destination = path.resolve(outputDirectory);
  await mkdir(destination, { recursive: true, mode: 0o700 });

  const definitions = [
    {
      slot: 'A',
      outputName: 'flip-A.wav',
      graph: (() => {
        const pieces = fragmentGraph({
          frames: regionFrames,
          sampleRateHz,
          count: 8,
          order: [0, 2, 1, 3, 4, 6, 5, 7],
          reverseOrdinals: new Set(),
          fadeMs: 5,
          prefix: 'a'
        });
        return `${commonPrefix};${pieces.replace('[region]', '[region]')}`;
      })(),
      details: {
        operation: 'mild_chop_resequence',
        chunkCount: 8,
        order: [0, 2, 1, 3, 4, 6, 5, 7],
        maximumEdgeFadeMs: 5,
        limitations: 'Equal sample-frame chops alter groove slightly; short edge fades can soften attacks.'
      }
    },
    {
      slot: 'B',
      outputName: 'flip-B.wav',
      graph: (() => {
        const ratio = 2 ** (2 / 12);
        const shiftedRateHz = Math.round(sampleRateHz * ratio);
        const effectiveRatio = shiftedRateHz / sampleRateHz;
        const tempoFactor = 1 / effectiveRatio;
        const fadeFrames = Math.max(1, Math.min(Math.round(sampleRateHz * 0.005), Math.floor(regionFrames / 3)));
        const tailStartSeconds = Math.max(0, regionFrames / sampleRateHz - fadeFrames / sampleRateHz);
        return `${commonPrefix};[region]asetrate=${shiftedRateHz},aresample=${sampleRateHz},atempo=${numberText(tempoFactor)},afade=t=in:ss=0:ns=${Math.max(1, fadeFrames)},afade=t=out:st=${numberText(tailStartSeconds)}:d=${numberText(fadeFrames / sampleRateHz)}[output]`;
      })(),
      details: {
        operation: 'pitch_up_with_tempo_compensation',
        pitchSemitonesRequested: 2,
        method: 'integer asetrate, aresample to source rate, then atempo to compensate duration',
        limitations: 'This is a light FFmpeg resampling plus atempo shift, not a high-quality phase-vocoder. Transients may smear and the rounded integer asetrate makes the pitch shift microscopically approximate.'
      }
    },
    {
      slot: 'C',
      outputName: 'flip-C.wav',
      graph: (() => {
        const count = 8;
        const order = Array.from({ length: count }, (_, index) => count - index - 1);
        const reverseOrdinals = new Set([1, 3, 5, 7]);
        const pieces = fragmentGraph({
          frames: regionFrames,
          sampleRateHz,
          count,
          order,
          reverseOrdinals,
          fadeMs: 4,
          prefix: 'c'
        });
        return `${commonPrefix};${pieces}`;
      })(),
      details: {
        operation: 'reverse_fragment_resequence',
        chunkCount: 8,
        order: [7, 6, 5, 4, 3, 2, 1, 0],
        reversedOutputOrdinals: [1, 3, 5, 7],
        maximumEdgeFadeMs: 4,
        limitations: 'Short reverse fragments are intentionally conspicuous and can disrupt transients.'
      }
    }
  ];

  const rendered = [];
  for (const definition of definitions) {
    const outputPath = path.join(destination, definition.outputName);
    const durationMs = await runRender({
      sourcePath,
      outputPath,
      filterGraph: definition.graph,
      sampleRateHz,
      channels
    });
    rendered.push({
      slot: definition.slot,
      path: outputPath,
      contentType: CONTENT_TYPE,
      durationMs,
      recipe: buildRecipe({
        slot: definition.slot,
        metadata,
        sampleRateHz,
        startSample,
        endSample,
        filterGraph: definition.graph,
        specifics: { ffmpegVersion, details: definition.details },
        inputOptions,
        outputOptions
      })
    });
  }
  return rendered;
}
