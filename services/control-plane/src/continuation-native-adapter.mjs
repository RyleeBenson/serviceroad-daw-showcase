import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { sha256Hex, stableJson } from './domain.mjs';
import { CONTINUATION_ENGINE, CONTINUATION_LIMITS, validateContinuationSource, validateContinuationControls } from './continuation-contract.mjs';
import { assertContinuationQualification, continuationRuntimeQualified } from './continuation-worker-config.mjs';
import { compileContinuationConditioning } from './continuation-transcription.mjs';
import { hashWaveformFile, inspectWaveformWav, runWaveformProcess } from './waveform-native-adapter.mjs';

export async function verifyContinuationRuntime(config) {
  assertContinuationQualification(config);
  if (!config || config.protocol !== CONTINUATION_ENGINE.protocol || config.qualification?.operation !== 'continue_recording'
      || !['cpu', 'cuda'].includes(config.device) || !/^[a-f0-9]{64}$/.test(config.engineSha256 ?? '') || !/^[a-f0-9]{64}$/.test(config.runnerSha256 ?? '')) throw new Error('A separately qualified, hash-pinned continuation runtime is required.');
  for (const key of ['enginePath', 'runnerPath', 'modelsPath', 'workRoot', 'pythonPath', 'ffmpegPath']) if (!path.isAbsolute(config[key] ?? '')) throw new Error(`Absolute server-owned ${key} is required.`);
  if (await hashWaveformFile(config.enginePath) !== config.engineSha256 || await hashWaveformFile(config.runnerPath) !== config.runnerSha256) throw new Error('Continuation executable identity changed.');
  for (const [file, hash] of Object.entries(CONTINUATION_ENGINE.models)) if (await hashWaveformFile(path.join(config.modelsPath, file)) !== hash) throw new Error(`Continuation model identity changed: ${file}`);
  return { backend: config.device, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256, qualified: continuationRuntimeQualified(config), artifactVerified: true, executionMode: config.executionMode, protocol: CONTINUATION_ENGINE.protocol };
}
function floatWav(raw, channels) {
  const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(raw.length + 36, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(48000, 24); header.writeUInt32LE(48000 * channels * 4, 28); header.writeUInt16LE(channels * 4, 32); header.writeUInt16LE(32, 34); header.write('data', 36); header.writeUInt32LE(raw.length, 40); return Buffer.concat([header, raw]);
}
async function prepareContinuationInputUnchecked(job, options = {}, config, deps) {
  const { signal } = options;
  const workDir = path.join(config.workRoot, job.id), inputDir = path.join(workDir, 'input');
  await mkdir(inputDir, { recursive: true, mode: 0o700 });
  const originalPath = path.join(inputDir, 'original.audio');
  const [asset, source, take] = await Promise.all([deps.getAsset(job.source.assetId), deps.getSongAudioSource(job.songId, job.source.assetId),
    job.source.takeId ? deps.getSongTakeAudioSource(job.songId, job.source.takeId) : null]);
  const verified = validateContinuationSource({ songId: job.songId, request: job.request, asset, source, take });
  if (stableJson(verified) !== stableJson(job.source)) throw new Error('Continuation source changed after admission.');
  if (job.conditioning?.source && stableJson(job.conditioning.source) !== stableJson(job.source)) throw new Error('Continuation notation is for a different source.');
  if (typeof job.conditioning?.abc !== 'string' || sha256Hex(job.conditioning.abc) !== job.conditioning.sha256) throw new Error('Authenticated continuation notation changed.');
  if (typeof deps.listMusicReferences !== 'function' || !deps.attempts?.read) throw new Error('Continuation preparation requires retained reference and attempt rereads.');
  const references = await deps.listMusicReferences(job.songId);
  const reference = references.find(item => item.id.toLowerCase() === job.request.transcriptionReferenceId);
  const attempt = await deps.attempts.read({ songId: job.songId, requestId: job.request.transcriptionRequestId, observeExecution: false });
  const conditioning = compileContinuationConditioning({ songId: job.songId, source: job.source, reference, attempt, conditioning: job.request.conditioning, expected: job.request });
  if (stableJson(conditioning) !== stableJson(job.conditioning)) throw new Error('Continuation source/transcription conditioning changed after admission.');
  const maxSourceBytes = config.maxSourceBytes ?? CONTINUATION_LIMITS.maxSourceBytes;
  if (asset.byteCount > maxSourceBytes) throw new Error('Original audio exceeds the configured continuation staging byte policy.');
  const response = await deps.downloadBlob(asset.blobName, 0, asset.byteCount + 1);
  if (!response.readableStreamBody) throw new Error('Saved source download has no body.');
  const digest = createHash('sha256'); let size = 0;
  try {
    await pipeline(response.readableStreamBody, new Transform({ transform(chunk, encoding, callback) {
      size += chunk.length; if (size > asset.byteCount) return callback(new Error('Original audio exceeds saved size.')); digest.update(chunk); callback(null, chunk);
    } }), createWriteStream(originalPath, { flags: 'wx', mode: 0o600 }), { ...(signal ? { signal } : {}) });
    if (size !== asset.byteCount || digest.digest('hex') !== job.source.sha256) throw new Error('Original audio failed saved hash and byte-count verification.');
    const decoded = await deps.analyzeAudio(originalPath, { maxBins: 1 }), r = job.source.region;
    if (decoded.sampleRateHz !== r.sampleRateHz || decoded.sampleCount !== job.source.decodedSampleCount || ![1, 2].includes(decoded.channels)) throw new Error('Original decoded source metadata changed or layout is unsupported.');
    const raw = path.join(inputDir, 'selection.f32');
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file,pipe', '-i', originalPath, '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', `atrim=start_sample=${r.startSample}:end_sample=${r.endSample},asetpts=PTS-STARTPTS,aresample=48000`, '-ar', '48000', '-ac', String(decoded.channels), '-c:a', 'pcm_f32le', '-f', 'f32le', raw];
    await (deps.runProcess ?? runWaveformProcess)(config.ffmpegPath, args, { signal, timeoutMs: config.preparationTimeoutMs ?? 120000 });
    const info = await stat(raw), frames = info.size / (decoded.channels * 4);
    if (!Number.isSafeInteger(frames) || frames < 48000 || Math.abs(frames - (r.endSample - r.startSample) * 48000 / r.sampleRateHz) > 1
        || Math.round(Math.floor(frames / 2) * 25 / 24000) >= CONTINUATION_ENGINE.contextLength) throw new Error('Selected input violates native minimum/context or exact duration mapping; source was not truncated.');
    const selected = floatWav(await readFile(raw), decoded.channels), measured = inspectWaveformWav(selected);
    await writeFile(path.join(inputDir, 'selected.wav'), selected, { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(inputDir, 'conditioning.abc'), job.conditioning.abc, { flag: 'wx', mode: 0o600 });
    const settings = continuationNativeSettings(job.request, config);
    const request = { schemaVersion: CONTINUATION_ENGINE.nativeRequest, mode: 'continue_recording', jobId: job.id,
      source: { sha256: sha256Hex(selected), selectedFrames: measured.sampleCount, sampleRateHz: 48000, channels: measured.channels },
      conditioning: { mode: job.conditioning.mode, sha256: job.conditioning.sha256, symbolicMode: job.conditioning.symbolicMode,
        totalScoreConfirmed: job.conditioning.mode === 'complete_abc' }, style: job.request.style, lyrics: job.request.lyrics, seed: job.request.seed, ...settings };
    const requestBytes = Buffer.from(JSON.stringify(request, null, 2));
    const conversion = { schemaVersion: 1, original: job.source, canonical: { ...measured, sha256: request.source.sha256 },
      decoded: { sampleRateHz: decoded.sampleRateHz, channels: decoded.channels, sampleCount: decoded.sampleCount, decoderVersion: decoded.ffmpegVersion ?? null },
      operation: 'exact-original-frame-crop-then-48k-float-resample', originalPreserved: true, sourceTimeOrigin: 'relative-to-exact-source-selection',
      noStretch: true, noCrossfade: true, ffmpegArgs: args.map(arg => arg.startsWith(workDir) ? path.relative(workDir, arg) : arg) };
    await writeFile(path.join(workDir, 'source-conversion.json'), JSON.stringify(conversion, null, 2), { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(workDir, 'conditioning-evidence.json'), JSON.stringify(job.conditioning, null, 2), { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(workDir, 'request.json'), requestBytes, { flag: 'wx', mode: 0o600 });
    return { workDir, request, requestSha256: sha256Hex(requestBytes), runtime: config };
  } catch (error) { error.executionStopped = true; throw error; }
}

export async function prepareContinuationInput(job, options = {}, config, deps) {
  try { return await prepareContinuationInputUnchecked(job, options, config, deps); }
  catch (error) { error.executionStopped = true; throw error; }
}

export function continuationNativeSettings(request, config) {
  validateContinuationControls(request);
  // Native defaults are explicitly retained rather than promoted to claims of
  // waveform/score adherence. Request controls never supply paths or devices.
  const abc = { temperature: 0.7, topP: 0.9, topK: 30, repetitionPenalty: 1.005, penaltyWindow: 100, minTokens: 32, maxTokens: 16384 };
  const semantic = { temperature: 1, topP: 0.95, topK: 100, repetitionPenalty: 1.2, penaltyWindow: 50, minTokens: 200, maxTokens: 9000 };
  const generation = { abc, semantic, semanticBudgetExplicit: false, guidanceScale: 1, ...request.generation,
    abc: { ...abc, ...request.generation?.abc }, semantic: { ...semantic, ...request.generation?.semantic } };
  const { durationSeconds, ...extensionOptions } = request.extension ?? {};
  const extension = { naturalMaxSeconds: durationSeconds ?? 180, targetBars: 0, endingMode: 'natural', outroBars: 4, planningOverrun: 2, planningLoopBars: 16, ...extensionOptions };
  const runtime = { device: config.device, tokenizerDevice: 'cpu', attention: config.attention ?? 'eager', threads: config.threads ?? 8,
    contextLength: CONTINUATION_ENGINE.contextLength, keepModels: config.keepModels ?? false, nar: { odeSteps: config.narSteps ?? 32 }, vaeTiled: true };
  return { generation, extension, runtime };
}
export async function executeContinuationNative(job, options, config, deps) {
  let result;
  try {
    await verifyContinuationRuntime(config);
    result = await prepareContinuationInput(job, options, config, deps);
    if (typeof options.beforeDispatch !== 'function') throw new Error('Continuation native launch requires its durable dispatch fence.');
    await options.beforeDispatch(); options.signal?.throwIfAborted();
  } catch (error) { error.executionStopped = true; throw error; }
  await options.onStage('continue');
  await runWaveformProcess(config.pythonPath, [config.runnerPath, '--request', path.join(result.workDir, 'request.json'), '--models', config.modelsPath,
    '--engine', config.enginePath, '--timeout-seconds', String((config.executionTimeoutMs ?? CONTINUATION_LIMITS.executionTimeoutMs) / 1000)],
    { signal: options.signal, cwd: result.workDir, timeoutMs: config.executionTimeoutMs ?? CONTINUATION_LIMITS.executionTimeoutMs, cancelFile: path.join(result.workDir, 'cancel.request') });
  await options.onStage('persist'); return result;
}
