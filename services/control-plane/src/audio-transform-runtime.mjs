import path from 'node:path';
import { access, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { HttpError, sha256Hex } from './domain.mjs';
import { hashFile, runStemTool } from './stem-runtime.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';
import { AUDIO_TRANSFORM_VERSION, AUDIO_TRANSFORM_LIMITS, audioTransformCapabilities, audioTransformHash, validateAudioTransformRequest } from './audio-transform-contract.mjs';

async function executable(name) {
  const paths = name.includes('/') ? [path.resolve(name)] : (process.env.PATH ?? '').split(path.delimiter).map(dir => path.join(dir, name));
  for (const file of paths) { try { await access(file, constants.X_OK); return await realpath(file); } catch {} }
  throw new Error('The configured FFmpeg executable is unavailable.');
}
export async function audioTransformRuntimeIdentity({ binary = process.env.SERVICE_ROAD_FFMPEG || 'ffmpeg', run = runStemTool } = {}) {
  const file = await executable(binary);
  const [version, help, linked] = await Promise.all([run(file, ['-version']), run(file, ['-hide_banner', '-h', 'filter=rubberband']), run('ldd', [file])]);
  if (!help.stdout.includes('formant') || !help.stdout.includes('together') || !version.stdout.includes('--enable-librubberband')) throw new Error('This FFmpeg build does not expose the required Rubber Band controls.');
  const library = linked.stdout.match(/librubberband[^\s]*\s+=>\s+(\/[^\s]+)/)?.[1];
  if (!library) throw new Error('The loaded Rubber Band library could not be fingerprinted.');
  return { processor: AUDIO_TRANSFORM_VERSION, binaryPath: file, binarySha256: await hashFile(file), version: version.stdout.trim(),
    filterPolicy: { pitchq: 'speed', phase: 'laminar', transients: 'crisp', channels: 'together', mapVersion: 1 },
    rubberbandLibrarySha256: await hashFile(library), filterOptionsSha256: sha256Hex(help.stdout),
    buildLicenseEvidence: { flags: version.stdout.split('\n').find(line => line.startsWith('configuration:')) ?? '', clearanceClaimed: false } };
}

export function inspectTransformWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.length > AUDIO_TRANSFORM_LIMITS.maxOutputBytes || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid bounded transform WAV.');
  let channels, sampleRateHz, bits, format, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4), start = offset + 8, name = bytes.toString('ascii', offset, offset + 4);
    if (start + size > bytes.length) throw new Error('Transform WAV chunk exceeds the file.');
    if (name === 'fmt ' && size >= 16) { format = bytes.readUInt16LE(start); channels = bytes.readUInt16LE(start + 2); sampleRateHz = bytes.readUInt32LE(start + 4); bits = bytes.readUInt16LE(start + 14); if (format === 65534 && size >= 40) format = bytes.readUInt16LE(start + 24); }
    if (name === 'data') { if (data) throw new Error('Multiple transform data chunks.'); data = bytes.subarray(start, start + size); }
    offset = start + size + (size & 1);
  }
  if (format !== 3 || bits !== 32 || ![44100, 48000].includes(sampleRateHz) || !Number.isInteger(channels) || channels < 1 || channels > 8 || !data?.length || data.length % (4 * channels)) throw new Error('Transform output must be finite float32 audio with the admitted channels and rate.');
  let peak = 0, sum = 0;
  for (let i = 0; i < data.length; i += 4) { const sample = data.readFloatLE(i); if (!Number.isFinite(sample)) throw new Error('Nonfinite transform samples.'); peak = Math.max(peak, Math.abs(sample)); sum += sample * sample; }
  return { sampleRateHz, channels, sampleCount: data.length / (4 * channels), byteCount: bytes.length, peak, rms: Math.sqrt(sum / (data.length / 4)), data };
}
export function encodeTransformWav(data, sampleRateHz, channels) {
  const out = Buffer.alloc(44 + data.length); out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(3, 20); out.writeUInt16LE(channels, 22); out.writeUInt32LE(sampleRateHz, 24); out.writeUInt32LE(sampleRateHz * channels * 4, 28); out.writeUInt16LE(channels * 4, 32); out.writeUInt16LE(32, 34); out.write('data', 36); out.writeUInt32LE(data.length, 40); data.copy(out, 44); return out;
}
function filterGraph(request) {
  const chains = request.sources.map((source, i) => `[${i}:a:0]atrim=start_sample=${source.startFrame}:end_sample=${source.endFrame},asetpts=PTS-STARTPTS[in${i}]`);
  const merged = request.sources.map((_, i) => `[in${i}]`).join('');
  chains.push(`${merged}${request.sources.length > 1 ? `amerge=inputs=${request.sources.length},` : ''}rubberband=tempo=${request.durationRatio.denominator / request.durationRatio.numerator}:pitch=${request.pitchRatio.numerator / request.pitchRatio.denominator}:formant=${request.formantMode}:channels=together:pitchq=speed:phase=laminar:transients=crisp[out]`);
  return chains.join(';');
}
async function render({ request, inputPaths, outputPath, runtime, signal, run = runStemTool }) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file,pipe'];
  for (const inputPath of inputPaths) args.push('-i', inputPath);
  const graph = filterGraph(request);
  args.push('-filter_complex', graph, '-map', '[out]', '-map_metadata', '-1', '-c:a', 'pcm_f32le', '-f', 'wav', outputPath);
  // No duration, trim, pad, async resample, or channel downmix is applied after DSP.
  await run(runtime.binaryPath, args, { timeoutMs: AUDIO_TRANSFORM_LIMITS.timeoutMs, signal });
  const info = await stat(outputPath); if (info.size > AUDIO_TRANSFORM_LIMITS.maxOutputBytes) throw new Error('Transform output exceeded its measured size bound.');
  const bytes = await readFile(outputPath), measured = inspectTransformWav(bytes);
  return { graph, bytes, measured };
}

function frequency(measured, channel = 0) {
  const start = Math.floor(measured.sampleCount * 0.2), end = Math.floor(measured.sampleCount * 0.8); let crossings = 0, first, last;
  for (let frame = start + 1; frame < end; frame++) if (measured.data.readFloatLE(((frame - 1) * measured.channels + channel) * 4) <= 0 && measured.data.readFloatLE((frame * measured.channels + channel) * 4) > 0) { first ??= frame; last = frame; crossings++; }
  return (crossings - 1) * measured.sampleRateHz / (last - first);
}
function fixture(frames, impulse = false) {
  const data = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i++) { const sample = impulse ? (i === 12000 || i === 48000 ? 0.5 : 0) : 0.3 * Math.sin(2 * Math.PI * 440 * i / 48000); data.writeFloatLE(sample, i * 8); data.writeFloatLE(sample, i * 8 + 4); }
  return encodeTransformWav(data, 48000, 2);
}
function impulsePeaks(measured) {
  const found = [];
  for (const expected of [18000, 72000]) { let at = 0, peak = 0; for (let frame = Math.max(0, expected - 4000); frame < Math.min(measured.sampleCount, expected + 4000); frame++) { const value = Math.abs(measured.data.readFloatLE(frame * measured.channels * 4)); if (value > peak) { peak = value; at = frame; } } found.push({ requestedFrame: expected, observedPeakFrame: at, deviationFrames: at - expected, peak }); }
  return found;
}

/** Runs actual local analytical fixtures. It does not enable dispatch or establish musical acceptance. */
export async function qualifyAudioTransformRuntime({ workDir, deploymentIdentity, binary, run = runStemTool }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(deploymentIdentity ?? '')) throw new Error('Qualification requires an explicit deployment identity.');
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const runtime = await audioTransformRuntimeIdentity({ binary, run });
  const sourcePath = path.join(workDir, 'tone.wav'); await writeFile(sourcePath, fixture(96037), { flag: 'wx', mode: 0o600 });
  const source = { assetId: '11111111-1111-4111-8111-111111111111', sha256: await hashFile(sourcePath), startFrame: 0, endFrame: 96037, sampleRateHz: 48000 };
  const common = { schemaVersion: 1, baseRevisionId: source.assetId, sources: [source], pitchRatio: { numerator: 1, denominator: 1 }, durationRatio: { numerator: 1, denominator: 1 }, formantMode: 'preserved', linkedPolicy: 'joint_channels_shared_map' };
  const measurements = [];
  for (const [name, changes, expectedHz, expectedFrames] of [
    ['pitch_only', { pitchRatio: { numerator: 3, denominator: 2 } }, 660, 96037],
    ['time_only', { durationRatio: { numerator: 3, denominator: 2 } }, 440, 144055.5],
    ['shifted_formant_mode', { pitchRatio: { numerator: 3, denominator: 2 }, formantMode: 'shifted' }, 660, 96037]
  ]) {
    const result = await render({ request: { ...common, ...changes }, inputPaths: [sourcePath], outputPath: path.join(workDir, `${name}.wav`), runtime, run });
    const observedHz = frequency(result.measured), frameDeviation = result.measured.sampleCount - expectedFrames;
    if (Math.abs(observedHz - expectedHz) > 4 || Math.abs(frameDeviation) > 2048) throw new Error(`Analytical ${name} fixture did not meet the declared frequency/duration bounds.`);
    measurements.push({ name, sourceSha256: source.sha256, outputSha256: sha256Hex(result.bytes), observedHz, expectedHz, actualFrames: result.measured.sampleCount, requestedFrames: expectedFrames, frameDeviation });
  }
  const impulsePath = path.join(workDir, 'impulse.wav'); await writeFile(impulsePath, fixture(96037, true), { flag: 'wx', mode: 0o600 });
  const impulse = await render({ request: { ...common, durationRatio: { numerator: 3, denominator: 2 } }, inputPaths: [impulsePath], outputPath: path.join(workDir, 'impulse-result.wav'), runtime, run });
  let stereoDifference = 0; for (let i = 0; i < impulse.measured.sampleCount; i++) stereoDifference = Math.max(stereoDifference, Math.abs(impulse.measured.data.readFloatLE(i * 8) - impulse.measured.data.readFloatLE(i * 8 + 4)));
  const peaks = impulsePeaks(impulse.measured);
  if (stereoDifference > 1e-6 || peaks.some(p => p.peak < 0.001 || Math.abs(p.deviationFrames) > 2048)) throw new Error('Joint impulse timing did not meet the declared local bound.');
  const linkedMeasurements = [];
  for (const count of [2, 3, 4]) {
    const linked = await render({ request: { ...common, sources: Array(count).fill(source), durationRatio: { numerator: 3, denominator: 2 } }, inputPaths: Array(count).fill(impulsePath), outputPath: path.join(workDir, `linked-${count}.wav`), runtime, run });
    if (linked.measured.channels !== count * 2) throw new Error('Joint channel processing did not preserve every source channel.');
    let maxDifference = 0;
    for (let frame = 0; frame < linked.measured.sampleCount; frame++) for (let channel = 1; channel < linked.measured.channels; channel++) maxDifference = Math.max(maxDifference, Math.abs(linked.measured.data.readFloatLE((frame * linked.measured.channels + channel) * 4) - linked.measured.data.readFloatLE(frame * linked.measured.channels * 4)));
    if (maxDifference > 1e-6) throw new Error('Identical linked impulse channels lost relative alignment.');
    linkedMeasurements.push({ sourceCount: count, channels: linked.measured.channels, actualFrames: linked.measured.sampleCount, outputSha256: sha256Hex(linked.bytes), maxIdenticalChannelDifference: maxDifference, peaks: impulsePeaks(linked.measured) });
  }
  return { schemaVersion: 1, processor: AUDIO_TRANSFORM_VERSION, deploymentIdentity, runtime, runtimeSha256: audioTransformHash(runtime), evidenceClass: 'local_analytical_audio',
    measurements, impulse: { sourceSha256: await hashFile(impulsePath), outputSha256: sha256Hex(impulse.bytes), actualFrames: impulse.measured.sampleCount, peaks, maxStereoDifference: stereoDifference },
    linkedMeasurements, qualified: { independentPitchTime: true, preservedAndShiftedModesExecute: true, impulseBoundFrames: 2048, sampleRatesHz: [48000], channels: [2, 4, 6, 8] },
    musicalListeningQualified: false, independentFormantShiftQualified: false, arbitraryPhaseCoherenceQualified: false };
}

export async function audioTransformCapability({ enabled = false, qualification, deploymentIdentity, binary } = {}) {
  if (!enabled) return audioTransformCapabilities({ diagnostic: 'Audio transformation is disabled until its measured runtime and deployment identity are configured.' });
  try {
    const runtime = await audioTransformRuntimeIdentity({ binary });
    if (!qualification || qualification.processor !== AUDIO_TRANSFORM_VERSION || qualification.runtimeSha256 !== audioTransformHash(runtime) || qualification.deploymentIdentity !== deploymentIdentity
        || !/^sha256:[a-f0-9]{64}$/.test(deploymentIdentity ?? '') || qualification.qualified?.independentPitchTime !== true || qualification.evidenceClass !== 'local_analytical_audio'
        || qualification.measurements?.length !== 3 || !qualification.impulse?.outputSha256) throw new Error('The configured runtime or deployment identity does not match the analytical qualification receipt.');
    return audioTransformCapabilities({ available: true, runtime: { ...runtime, qualificationSha256: audioTransformHash(qualification), deploymentIdentity, qualifiedSampleRatesHz: qualification.qualified.sampleRatesHz, qualifiedChannels: qualification.qualified.channels } });
  } catch (error) { return audioTransformCapabilities({ diagnostic: error.message }); }
}

export async function renderAudioTransform({ request: input, sources, workDir, qualification, deploymentIdentity, enabled = false, binary, signal }, { run = runStemTool } = {}) {
  const request = validateAudioTransformRequest(input);
  const capability = await audioTransformCapability({ enabled, qualification, deploymentIdentity, binary });
  if (!capability.available) throw new HttpError(503, 'audio_transform_unavailable', capability.diagnostic);
  if (request.sources[0].sampleRateHz !== 48000 || sources.length !== request.sources.length || sources.some(source => source.channels !== 2)) throw new HttpError(422, 'audio_transform_format_unqualified', 'This measured runtime is qualified only for aligned stereo 48 kHz sources.');
  const totalChannels = sources.reduce((sum, source) => sum + source.channels, 0);
  // Joint groups above stereo are not inferred from a two-channel fixture.
  if (!qualification.qualified.channels.includes(totalChannels)) throw new HttpError(422, 'audio_transform_linked_unqualified', 'This joint channel count has not been measured on the configured runtime.');
  for (let i = 0; i < sources.length; i++) {
    if ((await stat(sources[i].path)).size > AUDIO_TRANSFORM_LIMITS.maxInputBytes || await hashFile(sources[i].path) !== request.sources[i].sha256) throw new HttpError(409, 'audio_transform_source_changed', 'Downloaded source bytes do not match the saved source.');
    const decoded = await probeAndAnalyzeAudio(sources[i].path, { maxBins: 1 });
    if (decoded.sampleRateHz !== request.sources[i].sampleRateHz || decoded.channels !== sources[i].channels || decoded.sampleCount < request.sources[i].endFrame || (sources[i].decodedFrameCount !== undefined && decoded.sampleCount !== sources[i].decodedFrameCount)) throw new HttpError(409, 'audio_transform_decode_changed', 'Actual decoded source frames differ from the admitted source snapshot.');
  }
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const started = Date.now(), outputPath = path.join(workDir, 'joint-output.wav');
  const result = await render({ request, inputPaths: sources.map(source => source.path), outputPath, runtime: capability.runtime, signal, run });
  if (result.measured.channels !== totalChannels || result.measured.sampleRateHz !== request.sources[0].sampleRateHz) throw new Error('The processor changed the admitted channel count or sample rate.');
  for (let i = 0; i < sources.length; i++) if (await hashFile(sources[i].path) !== request.sources[i].sha256) throw new Error('Original source changed during processing.');
  const outputs = []; let channelOffset = 0;
  for (let index = 0; index < sources.length; index++) {
    const channels = sources[index].channels, data = Buffer.alloc(result.measured.sampleCount * channels * 4);
    for (let frame = 0; frame < result.measured.sampleCount; frame++) result.measured.data.copy(data, frame * channels * 4, (frame * totalChannels + channelOffset) * 4, (frame * totalChannels + channelOffset + channels) * 4);
    channelOffset += channels;
    const bytes = encodeTransformWav(data, result.measured.sampleRateHz, channels), file = path.join(workDir, `source-${index + 1}-transformed.wav`); await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    outputs.push({ path: file, sourceAssetId: request.sources[index].assetId, category: 'deterministic_dsp_derivative', sourceCategory: sources[index].category, sha256: sha256Hex(bytes), byteCount: bytes.length, sampleRateHz: result.measured.sampleRateHz, channels, sampleCount: result.measured.sampleCount });
  }
  const source = request.sources[0], inputFrames = source.endFrame - source.startFrame;
  const receipt = { schemaVersion: 1, processor: AUDIO_TRANSFORM_VERSION, request, runtime: capability.runtime, sourcePreserved: true,
    contribution: { kind: 'actual_selected_pcm', sourceHashes: request.sources.map(source => source.sha256), noSourceOverlay: true },
    processing: { filterGraph: result.graph, linkedPolicy: request.linkedPolicy, channelPolicy: 'merge_in_request_order_process_together_split_without_conversion', cropContext: { beforeFrames: 0, afterFrames: 0 }, paddingAdded: false, outputTrimmed: false, latencyFrames: null, tailFrames: null, latencyTailEvidence: 'not_independently_measured' },
    mapping: { kind: 'requested_affine_with_measured_output_extent', sourceAnchors: [source.startFrame, source.endFrame], requestedDestinationEnd: { numerator: inputFrames * request.durationRatio.numerator, denominator: request.durationRatio.denominator }, actualDestinationAnchors: [0, result.measured.sampleCount], interiorAnchorsVerified: false },
    outputs: outputs.map(({ path: ignored, ...output }) => output), wallMs: Date.now() - started, musicalListeningQualified: false, phaseCoherenceGuaranteed: false };
  await writeFile(path.join(workDir, 'transform-receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
  return { outputs, receipt };
}
