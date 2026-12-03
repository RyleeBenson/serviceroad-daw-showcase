import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { HttpError, stableJson } from './domain.mjs';
import { validateStemSourceRegion } from './stem-region.mjs';
import { wavMetadata, wavMetadataFromFile } from './wav.mjs';
import { createStemRemoteJob, stemRemoteConfig } from './stem-remote-job.mjs';

import { STEM_NAMES, STEM_MODEL, STEM_NATIVE_SOURCE_COMMIT, STEM_SIX_PATCH_SHA256, normalizeStemModelName, stemModelSpec, exactStemNames } from './stem-models.mjs';
export { STEM_NAMES, STEM_MODEL } from './stem-models.mjs';
export const STEM_LIMITS = Object.freeze({ maxDurationSeconds: 600, maxInputBytes: 256 * 1024 * 1024, timeoutMs: 20 * 60 * 1000, concurrentJobs: 1 });
export const STEM_CATEGORIES = Object.freeze({ original_multitrack: 'Supplied original isolated recordings; not inferred by separation.', independently_rendered_part: 'A separately rendered authored part; not a recovered recording.', estimated_separated_source: 'A model estimate from a mixed recording; leakage and missing content may remain.' });
export const stemAppRoot = process.env.CONTROL_STEM_WORK_ROOT || path.join(homedir(), '.config', 'serviceroad-music', 'stem-separation');
export const stemSixRuntimePath = process.env.CONTROL_STEM_SIX_RUNTIME_PATH || path.join(stemAppRoot, 'runtime-six.json');
export const stemRuntimePath = process.env.CONTROL_STEM_RUNTIME_PATH || path.join(stemAppRoot, 'runtime.json');
if (!path.isAbsolute(stemAppRoot) || !path.isAbsolute(stemRuntimePath) || !path.isAbsolute(stemSixRuntimePath)) throw new Error('Separator runtime and work paths must be trusted absolute paths.');
const activeTools = new Set();
// Normal API shutdown must not leave native tools running. SIGKILL/host loss
// cannot run this handler; the retained spool lock then requires reconciliation.
process.once('exit', () => { for (const child of activeTools) child.kill('SIGKILL'); });

export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// No shell, implicit downloads, cloud inference, or unbounded process output.
export function runStemTool(binary, args, { timeoutMs = 60000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('Audio processing cancelled.')); return; }
    const command = localAudioCommand(binary, args, { timeoutMs });
    const child = spawn(command.binary, command.args, { stdio: ['ignore', 'pipe', 'pipe'] });
    activeTools.add(child);
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-65536); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-65536); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    const abort = () => child.kill('SIGKILL'); signal?.addEventListener('abort', abort, { once: true });
    child.once('error', error => { clearTimeout(timer); signal?.removeEventListener('abort', abort); activeTools.delete(child); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      // The request abort listener is removed by the close callback below.
      activeTools.delete(child);
      if (timedOut || code !== 0) {
        const error = (!timedOut && localAudioExitError(code, { binary, diagnostic: stderr, signal })) || new HttpError(timedOut ? 504 : 422, timedOut ? 'stem_timeout' : 'stem_tool_failed',
          timedOut ? 'Local stem separation exceeded its processing time limit.' : `Local stem tool exited ${code ?? signal}.`);
        error.diagnostic = stderr.slice(-12000);
        reject(error);
      } else resolve({ stdout, stderr });
    });
    child.once('close', () => signal?.removeEventListener('abort', abort));
  });
}

export async function stemCapability({ configPath, modelName, sixEnabled = process.env.CONTROL_STEM_SIX_ENABLED === 'true' } = {}) {
  modelName = normalizeStemModelName(modelName);
  const spec = stemModelSpec(modelName);
  configPath ??= modelName ? stemSixRuntimePath : stemRuntimePath;
  const base = { family: spec.nativeFamily, ...(modelName ? { modelName } : {}), estimated: true, stemNames: [...spec.names], limits: STEM_LIMITS,
    model: spec.model, execution: 'local', automaticDownloads: false, category: 'estimated_separated_source', categoryDefinitions: STEM_CATEGORIES,
    targetPlusRemainder: false, arbitraryInstrumentTargets: false, recoveredOriginalRecordings: false };
  if (spec.remote) {
    // The T4 job holds the model; this container only needs FFmpeg for normalization and checks.
    let remote; try { remote = stemRemoteConfig(); } catch (error) { return { ...base, execution: 'remote_t4', available: false, state: 'unavailable', diagnostic: String(error.message) }; }
    if (!remote) return { ...base, execution: 'remote_t4', available: false, state: 'disabled', diagnostic: 'The T4 stems job is not configured (CONTROL_STEM_REMOTE_JSON).' };
    return { ...base, execution: 'remote_t4', available: true, state: 'provisional_audition',
      runtime: { version: 'audio-separator-0.48.0', backend: 'cuda-t4', imageDigest: remote.imageDigest, jobResourceId: remote.jobResourceId },
      // Admission hashes model + runtime + qualification; every field must be defined JSON.
      qualification: { state: 'remote_provisional', policy: 'serviceroad-stem-remote-t4-v1', inferenceExecuted: true, firstExecution: 'sr-stems-t4-261m3eu' } };
  }
  if (modelName && !sixEnabled) return { ...base, available: false, state: 'disabled', diagnostic: 'The six-stem runtime is not enabled. Four-stem requests and retained results are unchanged.' };
  try {
    const runtime = JSON.parse(await readFile(configPath, 'utf8'));
    const historicalQualification = !modelName && runtime.qualification?.syntheticOnly === true && runtime.qualification?.allFourStemsValid === true;
    const legacyPackage = !modelName && runtime.qualification?.state === 'packaged_provisional' && runtime.qualification?.policy === 'serviceroad-stem-provisional-v1'
      && runtime.qualification?.runtimeIdentityVerified === true && runtime.qualification?.sharedLibrariesResolved === true
      && runtime.qualification?.inferenceExecuted === false && runtime.sourceCommit === STEM_NATIVE_SOURCE_COMMIT;
    const extendedPackage = runtime.qualification?.state === 'packaged_provisional' && runtime.qualification?.policy === 'serviceroad-stem-variants-provisional-v2'
      && runtime.qualification?.runtimeIdentityVerified === true && runtime.qualification?.sharedLibrariesResolved === true && runtime.qualification?.inferenceExecuted === false
      && runtime.sourceCommit === STEM_NATIVE_SOURCE_COMMIT && /^[a-f0-9]{64}$/.test(STEM_SIX_PATCH_SHA256) && runtime.sourcePatchSha256 === STEM_SIX_PATCH_SHA256
      && runtime.modelName === spec.modelName && runtime.nativeFamily === spec.nativeFamily && exactStemNames(runtime.stemNames, modelName)
      && stableJson(runtime.model) === stableJson(spec.model);
    const provisionalPackage = legacyPackage || extendedPackage;
    if (!['cpu', 'metal'].includes(runtime.backend) || !path.isAbsolute(runtime.cliPath || '') || !path.isAbsolute(runtime.modelPath || '')
        || !path.isAbsolute(runtime.ffmpegPath || '') || !path.isAbsolute(runtime.ffprobePath || '')
        || !/^[a-f0-9]{64}$/.test(runtime.cliSha256 || '') || (!historicalQualification && !provisionalPackage)) {
      throw new Error('Local runtime identity and declared qualification/admission policy are incomplete.');
    }
    const [cliHash, modelHash, modelInfo] = await Promise.all([hashFile(runtime.cliPath), hashFile(runtime.modelPath), stat(runtime.modelPath)]);
    if (cliHash !== runtime.cliSha256) throw new Error('Local audio.cpp executable changed; qualification must be repeated.');
    if (modelHash !== spec.model.sha256 || modelInfo.size !== spec.model.bytes) throw new Error('HTDemucs model hash or size does not match the pinned package.');
    await Promise.all([stat(runtime.ffmpegPath), stat(runtime.ffprobePath)]);
    if (provisionalPackage) for (const name of ['ffmpeg', 'ffprobe']) {
      const tool = runtime.toolIdentity?.[name];
      if (!tool || tool.path !== runtime[`${name}Path`] || !/^[a-f0-9]{64}$/.test(tool.sha256 ?? '') || await hashFile(tool.path) !== tool.sha256) throw new Error('Packaged audio tool identity changed.');
    }
    return { ...base, available: true, state: provisionalPackage ? 'provisional_audition' : 'ready', runtime: { version: runtime.version, sha256: runtime.cliSha256, backend: runtime.backend, ...(extendedPackage ? { sourceCommit: runtime.sourceCommit, sourcePatchSha256: runtime.sourcePatchSha256, nativeFamily: spec.nativeFamily } : {}) }, qualification: runtime.qualification };
  } catch (error) {
    return { ...base, available: false, state: 'unavailable', diagnostic: error.code === 'ENOENT' ? 'The local HTDemucs runtime, model, or audio tools are not installed at their configured paths.' : String(error.message) };
  }
}

export async function stemCapabilities() {
  const [four, six, sw] = await Promise.all([stemCapability(), stemCapability({ modelName: 'htdemucs_6s' }), stemCapability({ modelName: 'bs_roformer_sw' })]);
  return { ...four, variants: [{ ...four, modelName: 'htdemucs' }, six, sw] };
}

export function inspectStemWav(bytes) {
  const metadata = wavMetadata(bytes);
  if (metadata.sampleRateHz !== 44100 || metadata.channels !== 2) throw new Error('Estimated stems must be 44.1 kHz stereo WAV.');
  let offset = 12, data, format, bits;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    // WAVE_FORMAT_EXTENSIBLE (ffmpeg's float32 header) carries the real format in its subformat GUID.
    if (id === 'fmt ' && size >= 16) { format = bytes.readUInt16LE(start); bits = bytes.readUInt16LE(start + 14); if (format === 65534 && size >= 40) format = bytes.readUInt16LE(start + 24); }
    if (id === 'data') data = bytes.subarray(start, start + size);
    offset = start + size + (size & 1);
  }
  if (format !== 3 || bits !== 32 || !data?.length || data.length % 8) throw new Error('Estimated stem must contain float32 stereo samples.');
  let peak = 0, sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const sample = data.readFloatLE(i);
    if (!Number.isFinite(sample)) throw new Error('Estimated stem contains non-finite samples.');
    peak = Math.max(peak, Math.abs(sample)); sum += sample * sample;
  }
  return { ...metadata, sampleCount: data.length / 8, peak, rms: Math.sqrt(sum / (data.length / 4)) };
}

function normalizedFrames(bytes) {
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) throw new Error('Normalized source WAV is truncated.');
    if (bytes.toString('ascii', offset, offset + 4) === 'data') { if (size % 4) throw new Error('Normalized stereo PCM16 is incomplete.'); return size / 4; }
    offset = start + size + (size & 1);
  }
  throw new Error('Normalized source has no PCM frame evidence.');
}

// Inspect crop frames without reading a high-rate decoded excerpt into memory.
async function cropFrameCount(file, bytesPerFrame) {
  const handle = await open(file, 'r');
  try {
    const { size: fileSize } = await handle.stat(), header = Buffer.alloc(8);
    for (let offset = 12; offset + 8 <= fileSize;) {
      if ((await handle.read(header, 0, 8, offset)).bytesRead !== 8) break;
      const size = header.readUInt32LE(4);
      if (offset + 8 + size > fileSize) throw new Error('Source crop WAV is truncated.');
      if (header.toString('ascii', 0, 4) === 'data') {
        if (!size || size % bytesPerFrame) throw new Error('Source crop PCM frames are incomplete.');
        return size / bytesPerFrame;
      }
      offset += 8 + size + (size & 1);
    }
    throw new Error('Source crop has no PCM frame evidence.');
  } finally { await handle.close(); }
}

export async function measureStemReconstruction({ normalizedPath, stemPaths, sampleCount, ffmpegPath, modelName }, { run = runStemTool } = {}) {
  const spec = stemModelSpec(modelName);
  if (stemPaths.length !== spec.names.length) throw new Error('Reconstruction measurement requires every model-declared estimated stem.');
  const args = ['-hide_banner', '-loglevel', 'info', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', normalizedPath];
  for (const file of stemPaths) args.push('-i', file);
  args.push('-filter_complex', `${stemPaths.map((_, index) => `[${index + 1}:a:0]`).join('')}amix=inputs=${stemPaths.length}:normalize=0:duration=longest[sum];[0:a:0]volume=-1[inverted];[sum][inverted]amix=inputs=2:normalize=0:duration=longest,astats=metadata=0:reset=0[out]`, '-map', '[out]', '-f', 'null', '-');
  const result = await run(ffmpegPath, args, { timeoutMs: 120000 });
  const overall = result.stderr.slice(result.stderr.lastIndexOf('Overall'));
  const value = label => { const token = overall.match(new RegExp(`${label}:\\s+(-?inf|[-+0-9.e]+)`, 'i'))?.[1]; if (!token) throw new Error(`Missing measured stem reconstruction ${label}.`); return token === '-inf' ? -Infinity : Number(token); };
  const rmsDb = value('RMS level dB'), peakDb = value('Peak level dB'), frames = value('Number of samples');
  if (frames !== sampleCount || [rmsDb, peakDb].some(n => Number.isNaN(n) || n === Infinity)) throw new Error('Stem reconstruction measurement did not cover the exact normalized source extent.');
  return { reference: 'actual_normalized_pcm16_source', frames, rateHz: 44100, sumPolicy: spec.sumPolicy, rmsError: rmsDb === -Infinity ? 0 : 10 ** (rmsDb / 20), peakError: peakDb === -Infinity ? 0 : 10 ** (peakDb / 20), sourceLeakage: null, sourceLeakageEvidence: 'isolated_ground_truth_unavailable', acceptedMusically: false };
}

export async function separateLocalStems({ inputPath, workDir, sourceSha256, sourceRegion, modelName, configPath }, { run = runStemTool, capability: readCapability = stemCapability, remoteJob } = {}) {
  modelName = normalizeStemModelName(modelName);
  const spec = stemModelSpec(modelName);
  configPath ??= modelName ? stemSixRuntimePath : stemRuntimePath;
  const capability = await readCapability({ configPath, ...(modelName ? { modelName } : {}) });
  if (!capability.available) throw new HttpError(503, 'stem_unavailable', capability.diagnostic);
  const runtime = JSON.parse(await readFile(configPath, 'utf8'));
  const inputInfo = await stat(inputPath);
  if (inputInfo.size > STEM_LIMITS.maxInputBytes || inputInfo.size < 1) throw new HttpError(413, 'stem_source_too_large', 'Stem source exceeds the local input limit.');
  sourceRegion = validateStemSourceRegion(sourceRegion);
  if (sourceRegion && !/^[a-f0-9]{64}$/.test(sourceSha256 ?? '')) throw new HttpError(400, 'invalid_source_hash', 'An excerpt requires the original saved source SHA-256.');
  const actualHash = await hashFile(inputPath);
  if (sourceSha256 && actualHash !== sourceSha256) throw new HttpError(422, 'stem_source_hash_mismatch', 'Downloaded stem source does not match its saved asset hash.');
  const probe = await run(runtime.ffprobePath, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration:stream=codec_type,sample_rate,channels', '-of', 'json', inputPath]);
  const decoded = JSON.parse(probe.stdout), audio = decoded.streams?.find(value => value.codec_type === 'audio');
  const duration = Number(decoded.format?.duration);
  if (!audio || !Number.isFinite(duration) || duration <= 0 || duration > STEM_LIMITS.maxDurationSeconds) throw new HttpError(422, 'stem_duration_limit', 'Choose audio between zero and ten minutes for local stem separation.');
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const normalized = path.join(workDir, 'input-44100.wav'), outputDir = path.join(workDir, 'stems');
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  if ((await readdir(outputDir)).length) throw new HttpError(409, 'stem_output_exists', 'Stem output directory must be empty.');
  // Crop only after verifying the complete original blob hash. Sample-index
  // atrim is applied before resampling; no timestamp seek or uploaded substitute.
  let normalizationInput = inputPath, regionEvidence;
  if (sourceRegion) {
    if (Number(audio.sample_rate) !== sourceRegion.sampleRateHz || (sourceRegion.endSample - sourceRegion.startSample) / sourceRegion.sampleRateHz > STEM_LIMITS.maxDurationSeconds) throw new HttpError(422, 'stem_source_region_out_of_bounds', 'The selected region no longer matches the decoded source clock or duration limit.');
    normalizationInput = path.join(workDir, 'source-region.wav');
    await run(runtime.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', inputPath, '-map', '0:a:0', '-vn',
      '-af', `atrim=start_sample=${sourceRegion.startSample}:end_sample=${sourceRegion.endSample},asetpts=PTS-STARTPTS`, '-c:a', 'pcm_f32le', normalizationInput], { timeoutMs: 60000 });
    const metadata = await wavMetadataFromFile(normalizationInput);
    const sampleCount = await cropFrameCount(normalizationInput, metadata.channels * 4);
    if (metadata.sampleRateHz !== sourceRegion.sampleRateHz || metadata.channels !== Number(audio.channels) || sampleCount !== sourceRegion.endSample - sourceRegion.startSample) throw new HttpError(422, 'stem_source_region_out_of_bounds', 'Decoded source crop did not contain every requested original sample; no padding or whole-source fallback was used.');
    regionEvidence = { sourceRegion, sampleCount, sha256: await hashFile(normalizationInput), format: 'original_rate_channels_float32_pcm', originalSourceHashVerified: true };
  }
  await run(runtime.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', normalizationInput, '-map', '0:a:0', '-vn', '-t', String(STEM_LIMITS.maxDurationSeconds + 1), '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', normalized], { timeoutMs: 60000 });
  const normalizedBytes = await readFile(normalized), normalizedMeta = wavMetadata(normalizedBytes), normalizedSampleCount = normalizedFrames(normalizedBytes);
  if (normalizedMeta.durationMs > STEM_LIMITS.maxDurationSeconds * 1000) throw new HttpError(422, 'stem_duration_limit', 'Decoded audio exceeds the local duration limit.');
  if (sourceRegion && Math.abs(normalizedSampleCount / 44100 - (sourceRegion.endSample - sourceRegion.startSample) / sourceRegion.sampleRateHz) > 1 / 44100 + 1e-9) throw new HttpError(422, 'stem_source_region_alignment', 'Normalized audio does not cover the exact selected source duration.');
  const started = Date.now();
  try {
    if (spec.remote) {
      // The GPU job writes outputs at the input's bit depth, so it gets a float32
      // copy of exactly the normalized frames.
      const floatInput = path.join(workDir, 'input-44100-f32.wav');
      await run(runtime.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', normalized, '-c:a', 'pcm_f32le', floatInput], { timeoutMs: 60000 });
      const remote = await (remoteJob ?? createStemRemoteJob(stemRemoteConfig())).separate({ inputPath: floatInput, outputDir, names: spec.names });
      // The T4 job writes 32-bit integer PCM (subformat 1). The stem contract is
      // float32, so each verified download is converted before inspection.
      for (const name of spec.names) {
        const file = path.join(outputDir, `${name}.wav`), float = path.join(workDir, `${name}-f32.wav`);
        await run(runtime.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', file, '-c:a', 'pcm_f32le', float], { timeoutMs: 60000 });
        await rename(float, file);
      }
      await writeFile(path.join(workDir, 'runtime.log'), JSON.stringify(remote, null, 2), { mode: 0o600 });
    } else {
      const result = await run(runtime.cliPath, ['--task', 'sep', '--family', spec.nativeFamily, '--model', runtime.modelPath,
        '--backend', runtime.backend, '--threads', '4', '--audio', normalized, '--out-dir', outputDir, '--out-format', 'float32'], { timeoutMs: STEM_LIMITS.timeoutMs });
      await writeFile(path.join(workDir, 'runtime.log'), result.stderr, { mode: 0o600 });
    }
  } catch (error) {
    await writeFile(path.join(workDir, 'runtime.log'), error.diagnostic || error.message, { mode: 0o600 });
    error.partialEvidence = { completed: false, sourceSha256: actualHash, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), producedFiles: (await readdir(outputDir)).filter(name => spec.names.some(stem => name === `${stem}.wav`)), reason: 'native_separator_failed' };
    throw error;
  }
  const names = (await readdir(outputDir)).sort();
  if (names.join(',') !== spec.names.map(value => `${value}.wav`).sort().join(',')) {
    const error = new HttpError(422, 'stem_output_invalid', `HTDemucs did not return exactly the admitted ${spec.names.join(', ')} targets.`);
    error.partialEvidence = { completed: false, sourceSha256: actualHash, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), producedFiles: names.filter(name => spec.names.some(stem => name === `${stem}.wav`)), reason: 'incomplete_output_set' }; throw error;
  }
  const stems = [];
  try {
  for (const name of spec.names) {
    const file = path.join(outputDir, `${name}.wav`), info = await stat(file);
    if (info.size > STEM_LIMITS.maxDurationSeconds * 44100 * 8 + 4096) throw new HttpError(422, 'stem_output_invalid', 'Stem output exceeds the expected file size.');
    const bytes = await readFile(file), metadata = inspectStemWav(bytes);
    if (metadata.sampleCount !== normalizedSampleCount) {
      const error = new HttpError(422, 'stem_output_invalid', 'Estimated stem frame count does not match the normalized source; no trim or pad was applied.');
      error.partialEvidence = { completed: false, sourceSha256: actualHash, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), producedFiles: names, verifiedStems: stems.map(({ path: ignored, ...stem }) => stem), reason: 'frame_alignment_mismatch', expectedFrames: normalizedSampleCount, observedFrames: metadata.sampleCount }; throw error;
    }
    stems.push({ ...(sourceRegion ? { sourceRegion } : {}), name, label: `${name[0].toUpperCase()}${name.slice(1)} (estimated)`, estimated: true, category: 'estimated_separated_source', path: file, sha256: createHash('sha256').update(bytes).digest('hex'), byteCount: bytes.length, ...metadata });
  }
  const reconstruction = await measureStemReconstruction({ normalizedPath: normalized, stemPaths: stems.map(stem => stem.path), sampleCount: normalizedSampleCount, ffmpegPath: runtime.ffmpegPath, ...(modelName ? { modelName } : {}) }, { run });
  if (sourceRegion) { reconstruction.reference = 'actual_normalized_pcm16_source_region'; reconstruction.sourceRegion = sourceRegion; }
  const receipt = { version: 1, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), family: spec.nativeFamily, estimated: true, sourceSha256: actualHash, model: spec.model,
    runtime: capability.runtime, processing: { originalSampleRateHz: Number(audio.sample_rate), originalChannels: Number(audio.channels), sampleRateHz: 44100, channels: 2,
      ...(regionEvidence ? { regionEvidence } : {}), normalization: 'FFmpeg resample to 44100 Hz stereo PCM16; source retained unchanged', normalizedSha256: createHash('sha256').update(normalizedBytes).digest('hex') },
    separationManifest: { schemaVersion: 1, ...(sourceRegion ? { sourceRegion } : {}), complete: true, category: 'estimated_separated_source', categoryDefinitions: STEM_CATEGORIES, targets: [...spec.names], targetPlusRemainder: false,
      alignment: { policy: sourceRegion ? 'original_source_region_to_output_zero' : 'shared_normalized_source_frame_zero', ...(sourceRegion ? { originalSourceRegion: sourceRegion } : {}), sourceStartFrame: 0, destinationStartFrame: 0, sampleRateHz: 44100, sampleCount: normalizedSampleCount, allOutputFramesEqual: true, noTrimOrPad: true, relativeTransientAlignmentMeasured: false, phaseCoherenceGuaranteed: false }, reconstruction },
    wallMs: Date.now() - started, createdAt: new Date().toISOString(), stems: stems.map(({ path: ignored, ...value }) => value) };
  await writeFile(path.join(workDir, 'receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
  return { stems, receipt };
  } catch (error) {
    error.partialEvidence ??= { completed: false, sourceSha256: actualHash, ...(modelName ? { modelName } : {}), ...(sourceRegion ? { sourceRegion } : {}), producedFiles: names.filter(name => spec.names.some(stem => name === `${stem}.wav`)), verifiedStems: stems.map(({ path: ignored, ...stem }) => stem), reason: 'output_verification_failed' };
    throw error;
  }
}

