import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { WAVEFORM_ENGINE, waveformHash, validateWaveformSourceBinding } from './waveform-contract.mjs';
import { inspectWaveformWav, readVerifiedWaveformArtifact } from './waveform-native-adapter.mjs';

const check = (condition, message) => { if (!condition) throw new Error(message); };
export async function verifyWaveformResult(job, result) {
  check(job.enginePin === waveformHash(WAVEFORM_ENGINE), 'The admitted engine pins do not match this verifier.');
  const receiptPath = path.join(result.workDir, 'receipt.json');
  check((await stat(receiptPath)).size <= 1024 * 1024, 'Waveform receipt exceeds its limit.');
  const receiptBytes = await readFile(receiptPath), receipt = JSON.parse(receiptBytes);
  const requestBytes = await readFile(path.join(result.workDir, 'request.json'));
  check(requestBytes.length <= 32768 && sha256Hex(requestBytes) === result.requestSha256 && stableJson(JSON.parse(requestBytes)) === stableJson(result.request), 'Actual runner request bytes or parsed content changed.');
  const expectedOriginal = { assetId: job.source.assetId, sha256: job.source.sha256, region: job.source.region };
  check(stableJson(result.request.sourceOriginal) === stableJson(expectedOriginal), 'Runner source does not belong to the admitted original asset and range.');
  check(result.request.jobId === job.id && result.request.mode === job.mode && ['style', 'lyrics', 'seed', 'narSteps'].every(k => result.request[k] === job.request[k]), 'Runner conditioning changed from the admitted request.');
  if (job.source.sourceRole === 'estimated_stem') {
    const conversionPath = path.join(result.workDir, 'source-conversion.json');
    check((await stat(conversionPath)).size <= 32768, 'Selected stem conversion evidence exceeds its bound.');
    const conversion = JSON.parse(await readFile(conversionPath, 'utf8'));
    check(stableJson(conversion.original) === stableJson(job.source), 'Selected stem preparation lineage differs from the immutable job.');
  }
  const canonicalBytes = await readFile(path.join(result.workDir, 'input/source.wav'));
  check(canonicalBytes.length <= 32 * 1024 * 1024 && sha256Hex(canonicalBytes) === result.request.source.sha256, 'Actual canonical WAV hash does not match the request.');
  const canonical = inspectWaveformWav(canonicalBytes), region = result.request.source.region;
  check(region?.sampleRateHz === 48000 && region.startSample === 0 && region.endSample === canonical.sampleCount, 'Canonical source range is not the complete prepared selection.');
  const originalFrames = job.source.region.endSample - job.source.region.startSample;
  check(Math.abs(canonical.sampleCount - originalFrames * 48000 / job.source.region.sampleRateHz) <= 1, 'Prepared input does not preserve selected source duration.');
  const monoFrames = Math.floor(canonical.sampleCount / 2), expectedTokens = Math.round(monoFrames * 25 / 24000);
  check(receipt.schemaVersion === 'serviceroad.waveform.receipt.v1' && receipt.status === 'completed' && receipt.mode === 'reconstruction' && receipt.jobId === job.id, 'Waveform receipt identity does not match the job.');
  check(receipt.requestSha256 === result.requestSha256, 'Waveform receipt does not match the exact runner request bytes.');
  check(stableJson(receipt.sourceOriginal) === stableJson(result.request.sourceOriginal), 'Waveform receipt original source or selected range changed.');
  check(receipt.source?.sha256 === result.request.source.sha256, 'Waveform canonical input hash changed.');
  check(receipt.runtime?.engineCommit === WAVEFORM_ENGINE.engineCommit && receipt.runtime?.ggmlCommit === WAVEFORM_ENGINE.ggmlCommit, 'Waveform engine source pins changed.');
  check(receipt.runtime?.executableSha256 === result.runtime.engineSha256, 'Waveform executable hash changed.');
  for (const [file, hash] of Object.entries(WAVEFORM_ENGINE.models)) check(receipt.runtime?.modelFiles?.[file]?.sha256 === hash, `Unqualified waveform model: ${file}`);
  for (const [file, hash] of [['runtime-input-lifetime.patch', WAVEFORM_ENGINE.patches.narInputLifetime], ['semantic-tail-coverage.patch', WAVEFORM_ENGINE.patches.semanticTailCoverage]]) check(receipt.runtime?.patches?.[file] === hash, `Required waveform runtime patch changed: ${file}`);
  check(receipt.runtime.requestedDevices?.flow === 'cuda' && receipt.runtime.requestedDevices?.decode === 'cuda', 'GPU stages were not explicitly requested.');
  for (const name of ['tokenize', 'flow', 'decode']) {
    const stage = receipt.runtime.stages?.[name]; check(stage && stage.exitCode === 0 && Number.isFinite(stage.elapsedSeconds) && stage.elapsedSeconds >= 0, `Missing successful ${name} receipt.`);
    check(stage.logPath === `logs/${name}.log` && /^[a-f0-9]{64}$/.test(stage.logSha256 ?? ''), `Missing immutable ${name} log identity.`);
    const logInfo = await stat(path.join(result.workDir, stage.logPath));
    const log = await readVerifiedWaveformArtifact(result.workDir, { path: stage.logPath, sha256: stage.logSha256, byteCount: logInfo.size }, 1024 * 1024);
    const text = log.bytes.toString('utf8');
    if (name !== 'tokenize') check(/\[yue2\] backend: CUDA[^\r\n]*/.test(text) && stage.observedBackendLines?.some(line => /\[yue2\] backend: CUDA/.test(line) && text.includes(line)), `${name} has no verified observed CUDA backend.`);
    else {
      const coverage = text.match(/QUAL_AUDIO_COVERAGE_TOTAL original_samples=(\d+) covered_samples=(\d+) dropped_samples=(\d+) padded_samples=(\d+)/);
      check(coverage && Number(coverage[1]) === monoFrames && Number(coverage[2]) === monoFrames && Number(coverage[3]) === 0 && Number(coverage[4]) === 0, 'The complete selected waveform was not covered exactly once by the tokenizer.');
    }
  }
  const t = receipt.tokens;
  check(t && Number.isSafeInteger(t.count) && t.count === expectedTokens && t.count >= 25 && t.count <= 1500 && t.frameRateHz === 25 && t.min >= 0 && t.max <= 32767, 'Invalid waveform-derived semantic codes or selected-audio frame coverage.');
  const coverage = receipt.coverage;
  check(coverage && coverage.selectedFrames48k === canonical.sampleCount && coverage.monoSamples24k === monoFrames && coverage.expectedTokenCount === expectedTokens && coverage.observedTokenCount === expectedTokens && coverage.processedSamples24k === monoFrames && coverage.paddingSamples === 0 && coverage.droppedSamples === 0 && Array.isArray(coverage.windows), 'Waveform coverage receipt does not match selected source frames.');
  let covered = 0; for (const window of coverage.windows) { check(window.offset === covered && Number.isSafeInteger(window.count) && window.count >= 24000 && window.count < 31 * 24000, 'Tokenizer windows overlap, drop samples, or exceed the qualified tail-merge bound.'); covered += window.count; } check(covered === monoFrames, 'Tokenizer windows do not cover the complete input.');
  const { bytes: tokenBytes } = await readVerifiedWaveformArtifact(result.workDir, { ...t, byteCount: t.count * 4 }, 6000);
  let min = 32767, max = 0; for (let i = 0; i < tokenBytes.length; i += 4) { const id = tokenBytes.readInt32LE(i); check(id >= 0 && id <= 32767, 'Semantic code is outside the qualified codebook.'); min = Math.min(min, id); max = Math.max(max, id); }
  check(min === t.min && max === t.max, 'Semantic code receipt does not match saved IDs.');
  const outputFile = await readVerifiedWaveformArtifact(result.workDir, receipt.output);
  const measured = inspectWaveformWav(outputFile.bytes);
  check(measured.channels === 2 && measured.sampleCount === 1920 * t.count - 64, 'Reconstruction length does not match the native decoder frame law.');
  for (const key of ['sampleCount', 'sampleRateHz', 'channels', 'byteCount', 'nonfiniteCount', 'overFullscaleCount']) check(receipt.output[key] === measured[key], `Output ${key} does not match the actual WAV.`);
  check(receipt.output.encoding === 'pcm_f32le', 'Output was not preserved as raw float32 WAV.');
  check(Math.abs(receipt.output.durationSeconds - measured.sampleCount / 48000) < 1e-6, 'Output duration does not match its PCM frame count.');
  check(receipt.artifacts && Object.keys(receipt.artifacts).length <= 32, 'Invalid waveform sidecar manifest.');
  const files = new Map([[receipt.output.path, { descriptor: receipt.output, ...outputFile }]]);
  for (const descriptor of Object.values(receipt.artifacts)) { const artifact = await readVerifiedWaveformArtifact(result.workDir, descriptor); files.set(descriptor.path, { descriptor, ...artifact }); }
  for (const name of ['tokenize', 'flow', 'decode']) { const stage = receipt.runtime.stages[name], byteCount = (await stat(path.join(result.workDir, stage.logPath))).size, descriptor = { path: stage.logPath, sha256: stage.logSha256, byteCount }; files.set(stage.logPath, { descriptor, ...await readVerifiedWaveformArtifact(result.workDir, descriptor, 1024 * 1024) }); }
  for (const name of ['semantic.i32', 'conditioning-prefix.i32', 'noise.f32', 'latent.f32']) check([...files.keys()].some(file => path.basename(file) === name), `Missing retained waveform sidecar: ${name}`);
  const semanticFile = [...files.values()].find(x => path.basename(x.descriptor.path) === 'semantic.i32'); check(semanticFile.descriptor.sha256 === t.sha256, 'Retained semantic IDs do not match the decoded sequence.');
  const selectedFile = files.get('output/selected.wav');
  check(receipt.selection?.path === 'output/selected.wav' && receipt.selection.sha256 === result.request.source.sha256 && selectedFile?.descriptor.sha256 === result.request.source.sha256 && selectedFile.bytes.equals(canonicalBytes), 'Actual engine selection differs from the verified canonical source.');
  for (const [filename, expected] of [['style.txt', job.request.style], ['lyrics.txt', job.request.lyrics]]) { const artifact = [...files.values()].find(x => path.basename(x.descriptor.path) === filename); check(artifact && artifact.bytes.toString('utf8') === expected, `Actual ${filename} differs from the admitted conditioning.`); }
  const mono = [...files.values()].find(x => path.basename(x.descriptor.path) === 'tokenizer-input-mono24.f32'); check(mono?.bytes.length === monoFrames * 4, 'Saved mono24 input does not cover the complete source selection.');
  for (const name of ['noise.f32', 'latent.f32']) { const file = [...files.values()].find(x => path.basename(x.descriptor.path) === name); check(file.bytes.length === t.count * 64 * 4, `Invalid ${name} dimensions.`); for (let i = 0; i < file.bytes.length; i += 4) check(Number.isFinite(file.bytes.readFloatLE(i)), `Non-finite ${name}.`); }
  return { receipt, receiptBytes, files, measured };
}

export async function retainWaveformResult(job, result, { persistAsset }) {
  let verified;
  try { verified = await verifyWaveformResult(job, result); } catch (error) { error.invalidResult = true; throw error; }
  const assets = {}, common = { source: 'yue2_waveform_reconstruction', songId: job.songId, jobId: job.id, parentAssetId: job.source.assetId, sourceSha256: job.source.sha256, sourceRegion: job.source.region, sourcePlanRevisionId: job.sourcePlanRevisionId, ...(job.source.sourceRole === 'estimated_stem' ? { sourceRole: job.source.sourceRole, sourceStemRole: job.source.sourceStemRole, sourceProvenance: job.source.provenance } : {}) };
  // Validate the entire manifest before uploading any artifact. All retained
  // bytes stay in the existing private asset store with their immutable hashes.
  for (const [relative, file] of verified.files) {
    const audio = relative === verified.receipt.output.path;
    const saved = await persistAsset({ bytes: file.bytes, contentType: audio ? 'audio/wav' : 'application/octet-stream',
      ...(audio ? { durationMs: verified.measured.sampleCount / 48, sampleRateHz: 48000, channels: 2 } : {}),
      metadata: audio ? { role: 'generated_audio', kind: 'waveform_reconstruction', decodedSampleCount: verified.measured.sampleCount, decodeEvidence: { decoder: 'service-road-waveform-pcm-inspector', version: '1', sampleRateHz: 48000, channels: 2, sampleCount: verified.measured.sampleCount }, rawFloat32: true } : { kind: 'waveform_engine_sidecar', fileName: path.basename(relative) }, provenance: common });
    check(saved.asset.sha256 === file.descriptor.sha256 && saved.asset.byteCount === file.bytes.length, 'Saved engine artifact identity does not match the verified bytes.');
    assets[relative] = { assetId: saved.asset.id, sha256: file.descriptor.sha256, byteCount: file.bytes.length };
  }
  const inputs = {};
  for (const relative of ['request.json', 'source-conversion.json', 'input/source.wav']) {
    const file = path.join(result.workDir, relative), info = await stat(file); check(info.size < 32 * 1024 * 1024, 'Retained input exceeds its bound.');
    const bytes = await readFile(file), saved = await persistAsset({ bytes, contentType: relative.endsWith('.wav') ? 'audio/wav' : 'application/json', metadata: { kind: 'waveform_input_evidence', fileName: relative }, provenance: common });
    check(saved.asset.sha256 === sha256Hex(bytes) && saved.asset.byteCount === bytes.length, 'Saved input evidence identity changed.');
    inputs[relative] = { assetId: saved.asset.id, sha256: sha256Hex(bytes), byteCount: bytes.length };
  }
  const receipt = { ...verified.receipt, serviceRoad: { ...common, dispatchRuntime: { imageDigest: result.runtime.imageDigest, engineSha256: result.runtime.engineSha256, expectedRunnerSha256: result.runtime.runnerSha256, runnerHashEvidence: 'qualified-digest-pinned-image-and-immutable-dispatch' }, assetManifest: assets, inputAssets: inputs, sourcePreserved: true, outputDurationDifferenceSeconds: verified.measured.sampleCount / 48000 - (job.source.region.endSample - job.source.region.startSample) / job.source.region.sampleRateHz, noSourceOverlay: true, symbolicMode: 'off', arSampling: false } };
  const receiptContent = Buffer.from(JSON.stringify(receipt, null, 2));
  const savedReceipt = await persistAsset({ bytes: receiptContent, contentType: 'application/json', metadata: { kind: 'waveform_generation_receipt' }, provenance: common });
  check(savedReceipt.asset.sha256 === sha256Hex(receiptContent) && savedReceipt.asset.byteCount === receiptContent.length, 'Saved receipt asset identity changed.');
  const output = assets[verified.receipt.output.path];
  return { audioAssetId: output.assetId, receiptAssetId: savedReceipt.asset.id, receiptSha256: savedReceipt.asset.sha256, otherAssetIds: [...new Set([...Object.values(assets), ...Object.values(inputs)].map(x => x.assetId).filter(id => id !== output.assetId))],
    receipt, measured: verified.measured, outputSha256: output.sha256, completedAt: new Date().toISOString(), runtime: { imageDigest: result.runtime.imageDigest, engineSha256: result.runtime.engineSha256 } };
}

export async function finalizeWaveformResult(job, retained, { importCompletedGeneration, getGenerationResult, getAsset, getSongAudioSource, getSongWaveformSource }) {
  const source = await (getSongWaveformSource ?? getSongAudioSource)(job.songId, job.source.assetId);
  const sourceAsset = await getAsset(job.source.assetId);
  check(source && sourceAsset?.sha256 === job.source.sha256, 'The original source is no longer linked to this Song. Saved reconstruction evidence remains recoverable.');
  if (job.source.sourceRole === 'estimated_stem') {
    validateWaveformSourceBinding(job, sourceAsset, source);
    check(retained.receipt.serviceRoad?.sourceRole === job.source.sourceRole && retained.receipt.serviceRoad.sourceStemRole === job.source.sourceStemRole
      && stableJson(retained.receipt.serviceRoad.sourceProvenance) === stableJson(job.source.provenance), 'Saved reconstruction receipt lost its selected stem lineage.');
  } else check(!source.role || source.role === 'source', 'The original source was reclassified after submission. Saved reconstruction evidence remains recoverable.');
  const generationId = stableUuid(`waveform-generation:${job.id}`), takeId = stableUuid(`waveform-take:${job.id}`);
  check(/^sha256:[a-f0-9]{64}$/.test(retained.runtime.imageDigest ?? ''), 'The GPU deployment image digest must be retained before registering a Take.');
  const audioDurationMs = retained.measured.sampleCount / 48;
  const wallMs = Object.values(retained.receipt.runtime.stages).reduce((sum, stage) => sum + stage.elapsedSeconds * 1000, 0);
  const requestHash = waveformHash({ request: job.request, source: job.source, receiptSha256: retained.receiptSha256, outputSha256: retained.outputSha256 });
  const imported = await importCompletedGeneration({ generationId, projectId: job.projectId, songId: job.songId, idempotencyKey: `waveform:${job.id}`, requestHash, requestJson: { ...job.request, source: job.source, sourcePlanRevisionId: job.sourcePlanRevisionId },
    submittedRequestSha256: retained.receipt.requestSha256, submittedAbcSha256: null, submittedSettings: { mode: 'reconstruction', symbolicMode: 'off', arSampling: false, engine: WAVEFORM_ENGINE },
    renderer: { name: 'YuE2 actual-audio reconstruction', modelId: 'yue2-waveform-v1', backend: 'cuda', revision: WAVEFORM_ENGINE.engineCommit, imageDigest: retained.runtime.imageDigest, configuration: { ...WAVEFORM_ENGINE, executableSha256: retained.runtime.engineSha256 } },
    receipt: retained.receipt, evidenceClass: 'waveform_generation_receipt', submittedAt: new Date(job.createdAt), startedAt: new Date(job.startedAt), completedAt: new Date(retained.completedAt), wallMs, audioDurationMs, rtf: wallMs / audioDurationMs,
    takes: [{ takeId, takeName: 'Audio reconstruction', audioAssetId: retained.audioAssetId, scoreAssetId: null, receiptAssetId: retained.receiptAssetId, createdAt: new Date(retained.completedAt), createdAtSource: 'source_completed' }], otherAssetIds: retained.otherAssetIds });
  check(imported?.generationId?.toLowerCase() === generationId, 'The imported generation does not match the saved waveform job.');
  const readback = await getGenerationResult(generationId), take = readback?.takes?.find(t => t.id.toLowerCase() === takeId);
  check(readback?.generation?.id?.toLowerCase() === generationId && readback.generation.songId?.toLowerCase() === job.songId && readback.generation.status === 'succeeded' && readback.generation.requestHash === requestHash && readback.takes.length === 1 && take?.audio?.id?.toLowerCase() === retained.audioAssetId.toLowerCase() && take.audio.sha256 === retained.outputSha256 && take.audio.byteCount === retained.measured.byteCount && take.receipt?.id?.toLowerCase() === retained.receiptAssetId.toLowerCase() && take.receipt.sha256 === retained.receiptSha256 && take.score === null, 'Saved generation, Take, audio or receipt readback does not match the verified output.');
  return { assetId: retained.audioAssetId, generationId, takeId, receiptAssetId: retained.receiptAssetId, sha256: retained.outputSha256,
    contentType: 'audio/wav', byteCount: retained.measured.byteCount, sampleRateHz: 48000, channels: 2, sampleCount: retained.measured.sampleCount, durationMs: audioDurationMs,
    contentUrl: `/control/v1/assets/${retained.audioAssetId}/content`, receiptContentUrl: `/control/v1/assets/${retained.receiptAssetId}/content` };
}

