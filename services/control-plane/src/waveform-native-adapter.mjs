import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, stat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { HttpError, sha256Hex } from './domain.mjs';
import { WAVEFORM_ENGINE, WAVEFORM_LIMITS, validateWaveformSourceBinding } from './waveform-contract.mjs';

export async function hashWaveformFile(file) { const hash = createHash('sha256'); for await (const bytes of createReadStream(file)) hash.update(bytes); return hash.digest('hex'); }
export function inspectWaveformWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' || bytes.readUInt32LE(4) + 8 !== bytes.length) throw new Error('Malformed RIFF/WAVE artifact.');
  let offset = 12, fmt, data;
  while (offset + 8 <= bytes.length) {
    const name = bytes.toString('ascii', offset, offset + 4), length = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + length > bytes.length) throw new Error('Truncated WAVE chunk.');
    if (name === 'fmt ') { if (fmt || length < 16) throw new Error('Invalid WAVE format chunk.'); fmt = { format: bytes.readUInt16LE(start), channels: bytes.readUInt16LE(start + 2), sampleRateHz: bytes.readUInt32LE(start + 4), bits: bytes.readUInt16LE(start + 14), frameBytes: bytes.readUInt16LE(start + 12) }; }
    if (name === 'data') { if (data) throw new Error('Duplicate WAVE data.'); data = bytes.subarray(start, start + length); }
    offset = start + length + (length & 1);
  }
  if (!fmt || !data?.length || fmt.format !== 3 || fmt.bits !== 32 || fmt.channels < 1 || fmt.channels > 2 || fmt.frameBytes !== fmt.channels * 4 || data.length % fmt.frameBytes || fmt.sampleRateHz !== 48000) throw new Error('Expected canonical float32 48 kHz mono/stereo WAV.');
  let peakAbs = 0, overFullscaleCount = 0;
  for (let i = 0; i < data.length; i += 4) { const value = data.readFloatLE(i); if (!Number.isFinite(value)) throw new Error('Non-finite reconstructed audio.'); peakAbs = Math.max(peakAbs, Math.abs(value)); if (Math.abs(value) > 1) overFullscaleCount++; }
  return { sampleRateHz: 48000, channels: fmt.channels, sampleCount: data.length / fmt.frameBytes, peakAbs, overFullscaleCount, nonfiniteCount: 0, byteCount: bytes.length };
}
function floatWav(raw, channels = 2) {
  const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(raw.length + 36, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(48000, 24); header.writeUInt32LE(48000 * channels * 4, 28); header.writeUInt16LE(channels * 4, 32); header.writeUInt16LE(32, 34); header.write('data', 36); header.writeUInt32LE(raw.length, 40); return Buffer.concat([header, raw]);
}
export function runWaveformProcess(binary, args, { signal, timeoutMs = 120000, cwd, cancelFile } = {}) {
  return new Promise((resolve, reject) => {
    const command = localAudioCommand(binary, args, { timeoutMs });
    const child = spawn(command.binary, command.args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', aborted = false, killTimer;
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const abort = () => { aborted = true; if (cancelFile) void writeFile(cancelFile, 'cancel\n', { mode: 0o600 }).catch(() => {}); else kill(); killTimer ??= setTimeout(kill, 5000); };
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-65536); }); child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-65536); });
    function cleanup() { clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort); }
    child.once('error', error => { cleanup(); error.executionStopped = true; reject(error); });
    child.once('close', (code, reason) => {
      cleanup(); kill(); // also stop any orphaned native child in this job group
      if (aborted || code !== 0) { const error = (!aborted && localAudioExitError(code, { binary, diagnostic: stderr, signal: reason })) || new Error(aborted ? 'Waveform process was cancelled or timed out.' : `Waveform process exited ${code ?? reason}.`); error.executionStopped = true; error.diagnostic = stderr; reject(error); }
      else resolve({ stdout, stderr });
    });
  });
}
export async function verifyWaveformRuntime(config) {
  if (!config || config.qualified !== true || config.device !== 'cuda' || !/^[a-f0-9]{64}$/.test(config.engineSha256 ?? '') || !/^[a-f0-9]{64}$/.test(config.runnerSha256 ?? '')) throw new Error('A CUDA-qualified, hash-pinned waveform runtime is required.');
  for (const key of ['enginePath', 'runnerPath', 'modelsPath', 'workRoot', 'pythonPath', 'ffmpegPath']) if (!path.isAbsolute(config[key] ?? '')) throw new Error(`Absolute server-owned ${key} is required.`);
  if (await hashWaveformFile(config.enginePath) !== config.engineSha256 || await hashWaveformFile(config.runnerPath) !== config.runnerSha256) throw new Error('Waveform runtime executable identity changed.');
  for (const [file, hash] of Object.entries(WAVEFORM_ENGINE.models)) if (await hashWaveformFile(path.join(config.modelsPath, file)) !== hash) throw new Error(`Waveform model identity changed: ${file}`);
  return { backend: 'cuda', engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, qualified: true };
}
export async function prepareWaveformInput(job, { signal, onStage }, config, deps) {
  const workDir = path.join(config.workRoot, job.id);
  await mkdir(path.join(workDir, 'input'), { recursive: true, mode: 0o700 });
  const originalPath = path.join(workDir, 'input', 'original.audio');
  const [asset, source] = await Promise.all([deps.getAsset(job.source.assetId), (deps.getSongWaveformSource ?? deps.getSongAudioSource)(job.songId, job.source.assetId)]);
  validateWaveformSourceBinding(job, asset, source);
  const response = await deps.downloadBlob(asset.blobName, 0, asset.byteCount + 1);
  if (!response.readableStreamBody) throw new Error('Saved source download has no body.');
  const hash = createHash('sha256'); let count = 0;
  try {
    await pipeline(response.readableStreamBody, new Transform({ transform(chunk, encoding, callback) { count += chunk.length; if (count > asset.byteCount) return callback(new Error('Original audio exceeds saved size.')); hash.update(chunk); callback(null, chunk); } }), createWriteStream(originalPath, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]) });
    if (count !== asset.byteCount || hash.digest('hex') !== job.source.sha256) throw new Error('Original audio failed its saved hash and byte-count check.');
    const decoded = await deps.analyzeAudio(originalPath, { maxBins: 1 });
    if (decoded.sampleRateHz !== job.source.region.sampleRateHz || decoded.sampleCount !== job.source.decodedSampleCount || ![1, 2].includes(decoded.channels)) throw new Error('Original decoded frame evidence changed or channel layout is unsupported.');
    const raw = path.join(workDir, 'input', 'selection.f32'), canonical = path.join(workDir, 'input', 'source.wav');
    const r = job.source.region, channels = decoded.channels;
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file,pipe', '-i', originalPath, '-map', '0:a:0', '-vn', '-sn', '-dn', '-af', `aresample=${r.sampleRateHz},atrim=start_sample=${r.startSample}:end_sample=${r.endSample},asetpts=PTS-STARTPTS,aresample=48000`, '-ar', '48000', '-ac', String(channels), '-c:a', 'pcm_f32le', '-f', 'f32le', raw];
    await runWaveformProcess(config.ffmpegPath, args, { signal });
    const info = await stat(raw); if (info.size < channels * 4 * 48000 || info.size > WAVEFORM_LIMITS.maxSourceSeconds * 48000 * channels * 4 || info.size % (channels * 4)) throw new Error('Canonical source selection exceeds frame bounds.');
    const canonicalBytes = floatWav(await readFile(raw), channels); await writeFile(canonical, canonicalBytes, { flag: 'wx', mode: 0o600 });
    const canonicalMeta = inspectWaveformWav(canonicalBytes);
    const sourceOriginal = { assetId: job.source.assetId, sha256: job.source.sha256, region: job.source.region };
    const request = { schemaVersion: 'serviceroad.waveform.request.v1', jobId: job.id, mode: 'reconstruction',
      source: { path: 'input/source.wav', sha256: sha256Hex(canonicalBytes), region: { startSample: 0, endSample: canonicalMeta.sampleCount, sampleRateHz: 48000 } }, sourceOriginal,
      style: job.request.style, lyrics: job.request.lyrics, seed: job.request.seed, narSteps: job.request.narSteps };
    const requestBytes = Buffer.from(JSON.stringify(request, null, 2)); await writeFile(path.join(workDir, 'request.json'), requestBytes, { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(workDir, 'source-conversion.json'), JSON.stringify({ original: job.source, decoded: { sampleRateHz: decoded.sampleRateHz, channels, sampleCount: decoded.sampleCount, decoderVersion: decoded.ffmpegVersion }, canonical: { ...canonicalMeta, sha256: request.source.sha256 }, operation: 'Exact saved-frame crop, then 48 kHz float32 resampling; no normalization, pitch shift, source overlay or duration matching.', ffmpegArgs: args.map(x => x.startsWith(workDir) ? path.relative(workDir, x) : x) }, null, 2), { flag: 'wx', mode: 0o600 });
    return { workDir, request, requestSha256: sha256Hex(requestBytes), runtime: config };
  } catch (error) { error.executionStopped = true; throw error; }
}

export async function executeWaveformNative(job, options, config, deps) {
  const result = await prepareWaveformInput(job, options, config, deps);
  await options.onStage('tokenize');
  await runWaveformProcess(config.pythonPath, [config.runnerPath, '--request', path.join(result.workDir, 'request.json'), '--models', config.modelsPath, '--engine', config.enginePath, '--device', 'cuda'], { signal: options.signal, cwd: result.workDir, timeoutMs: WAVEFORM_LIMITS.executionTimeoutMs, cancelFile: path.join(result.workDir, 'cancel.request') });
  await options.onStage('persist');
  return result;
}

export async function readVerifiedWaveformArtifact(workDir, descriptor, maxBytes = 32 * 1024 * 1024) {
  if (!descriptor || typeof descriptor.path !== 'string' || path.isAbsolute(descriptor.path) || descriptor.path.split(/[\\/]/).some(x => x === '..') || !/^[a-f0-9]{64}$/.test(descriptor.sha256 ?? '') || !Number.isSafeInteger(descriptor.byteCount) || descriptor.byteCount < 1 || descriptor.byteCount > maxBytes) throw new Error('Invalid bounded waveform artifact descriptor.');
  const root = await realpath(workDir), file = await realpath(path.join(root, descriptor.path));
  if (!file.startsWith(`${root}${path.sep}`)) throw new Error('Waveform artifact escapes its job directory.');
  const info = await stat(file); if (!info.isFile() || info.size !== descriptor.byteCount) throw new Error('Waveform artifact byte count changed.');
  const bytes = await readFile(file); if (sha256Hex(bytes) !== descriptor.sha256) throw new Error('Waveform artifact hash changed.');
  return { bytes, file };
}

