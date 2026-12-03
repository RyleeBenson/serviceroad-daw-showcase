import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { CONTINUATION_ENGINE, CONTINUATION_LIMITS, continuationHash } from './continuation-contract.mjs';
import { continuationNativeSettings } from './continuation-native-adapter.mjs';
import { inspectContinuationScoreTiming } from './continuation-transcription.mjs';
import { inspectWaveformWav, readVerifiedWaveformArtifact } from './waveform-native-adapter.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';

const check = (condition, message) => { if (!condition) throw new Error(message); };
const sameSetting = (observed, expected) => typeof observed === 'number' && typeof expected === 'number' && (observed === expected || observed === Math.fround(expected));
const eq = (a, b) => stableJson(a) === stableJson(b);
async function boundedRead(file, maxBytes) {
  const info = await stat(file); check(info.isFile() && info.size <= maxBytes, 'Continuation evidence exceeds its explicit resource bound.'); return readFile(file);
}
function pcm(bytes) { for (let at = 12; at + 8 <= bytes.length;) { const size = bytes.readUInt32LE(at + 4); if (bytes.toString('ascii', at, at + 4) === 'data') return bytes.subarray(at + 8, at + 8 + size); at += 8 + size + (size & 1); } throw new Error('WAV has no PCM data.'); }
function semantic(bytes) {
  check(bytes.length > 0 && bytes.length % 4 === 0, 'Semantic IDs have malformed dimensions.');
  for (let at = 0; at < bytes.length; at += 4) check(bytes.readInt32LE(at) >= 0 && bytes.readInt32LE(at) <= 32767, 'Semantic code is outside the pinned tokenizer vocabulary.');
}

/** Independent artifact verification. Mechanical decoder coordinates are not
 * evidence that a seam is click-free, isolated or musically successful. */
export async function verifyContinuationResult(job, result) {
  check(job.enginePin === continuationHash(CONTINUATION_ENGINE), 'Admitted continuation engine pins differ from this verifier.');
  const receiptBytes = await boundedRead(path.join(result.workDir, 'result.json'), 4 * 1024 ** 2), receipt = JSON.parse(receiptBytes);
  const requestBytes = await boundedRead(path.join(result.workDir, 'request.json'), 4 * 1024 ** 2);
  check(sha256Hex(requestBytes) === result.requestSha256 && eq(JSON.parse(requestBytes), result.request), 'Actual continuation request bytes changed.');
  const request = result.request;
  check(request.schemaVersion === CONTINUATION_ENGINE.nativeRequest && request.mode === 'continue_recording' && request.jobId === job.id
    && ['style', 'lyrics', 'seed'].every(key => request[key] === job.request[key]), 'Native continuation request differs from the admitted job.');
  const settings = continuationNativeSettings(job.request, result.runtime);
  check(['generation', 'extension', 'runtime'].every(key => eq(request[key], settings[key])), 'Native settings changed after admission.');
  const conditioningEvidenceBytes = await boundedRead(path.join(result.workDir, 'conditioning-evidence.json'), 16 * 1024 ** 2);
  check(eq(JSON.parse(conditioningEvidenceBytes), job.conditioning), 'Retained conditioning differs from authenticated source transcription.');
  const inputAbc = await boundedRead(path.join(result.workDir, 'input/conditioning.abc'), 1024 ** 2);
  check(inputAbc.toString('utf8') === job.conditioning.abc && sha256Hex(inputAbc) === request.conditioning.sha256
    && request.conditioning.mode === job.conditioning.mode && request.conditioning.symbolicMode === job.conditioning.symbolicMode
    && request.conditioning.totalScoreConfirmed === (job.conditioning.mode === 'complete_abc'), 'Native input ABC lost its authenticated source/total-score binding.');
  const selectedBytes = await boundedRead(path.join(result.workDir, 'input/selected.wav'), CONTINUATION_LIMITS.maxArtifactBytes);
  const selected = inspectWaveformWav(selectedBytes), original = job.source.region;
  check(sha256Hex(selectedBytes) === request.source.sha256 && selected.sampleCount === request.source.selectedFrames
    && selected.sampleRateHz === request.source.sampleRateHz && selected.channels === request.source.channels, 'Canonical source input identity changed.');
  check(Math.abs(selected.sampleCount - (original.endSample - original.startSample) * 48000 / original.sampleRateHz) <= 1, 'Canonical source does not preserve the exact selected original duration.');
  const conversionBytes = await boundedRead(path.join(result.workDir, 'source-conversion.json'), 1024 ** 2), conversion = JSON.parse(conversionBytes);
  check(eq(conversion.original, job.source) && conversion.originalPreserved === true && conversion.noStretch === true
    && conversion.canonical.sha256 === request.source.sha256, 'Original-rate source conversion evidence changed.');
  check(receipt.schemaVersion === 'serviceroad.continuation.result.v1' && receipt.status === 'completed' && receipt.mode === 'continue_recording'
    && receipt.jobId === job.id && receipt.requestSha256 === result.requestSha256 && eq(receipt.request, request)
    && eq(receipt.source, request.source) && eq(receipt.conditioning, request.conditioning), 'Continuation receipt identity differs from the actual request.');
  const runtime = receipt.runtime;
  check(runtime?.engineCommit === CONTINUATION_ENGINE.engineCommit && runtime.ggmlCommit === CONTINUATION_ENGINE.ggmlCommit
    && runtime.executableSha256 === result.runtime.engineSha256 && runtime.runnerSha256 === result.runtime.runnerSha256, 'Continuation runtime identities changed.');
  for (const [file, hash] of Object.entries(CONTINUATION_ENGINE.models)) check(runtime.modelFiles?.[file]?.sha256 === hash, `Continuation model identity changed: ${file}`);
  for (const [file, hash] of [['runtime-input-lifetime.patch', CONTINUATION_ENGINE.patches.narInputLifetime], ['semantic-tail-coverage.patch', CONTINUATION_ENGINE.patches.semanticTailCoverage], ['continuation-prefix-budget.patch.json', CONTINUATION_ENGINE.patches.continuationPrefixBudget]]) check(runtime.patches?.[file] === hash, `Continuation runtime patch changed: ${file}`);
  check(runtime.requestedDevice === request.runtime.device && runtime.attention === request.runtime.attention && runtime.threads === request.runtime.threads, 'Effective continuation device/attention/thread request changed.');
  const manifest = receipt.artifacts;
  const paths = { sourceSemantic: 'output/source-semantic.i32', abcTokens: 'output/abc-tokens.i32', semantic: 'output/semantic.i32', latents: 'output/latent.f32', abc: 'output/conditioning.abc', full: 'output/full.wav', suffix: 'output/suffix.wav', tokenizerInput: 'output/tokenizer-input-mono24.f32', nativeResult: 'output/native-result.json', log: 'logs/continue.log' };
  check(manifest && Object.keys(manifest).length === Object.keys(paths).length, 'Continuation result must retain its complete artifact set.');
  const files = new Map(), artifacts = {};
  for (const [key, expectedPath] of Object.entries(paths)) {
    check(manifest[key]?.path === expectedPath, `Continuation artifact path changed: ${key}`);
    const artifact = await readVerifiedWaveformArtifact(result.workDir, manifest[key], CONTINUATION_LIMITS.maxArtifactBytes);
    artifacts[key] = { descriptor: manifest[key], ...artifact }; files.set(expectedPath, artifacts[key]);
  }
  const native = receipt.nativeResult;
  check(eq(JSON.parse(artifacts.nativeResult.bytes), native) && native?.schemaVersion === CONTINUATION_ENGINE.nativeResult && native.mode === 'continue_recording' && native.jobId === job.id, 'Native result differs from retained artifact.');
  const P = native.sourcePrefixFrames, N = native.totalSemanticFrames;
  const monoSamples = Math.floor(selected.sampleCount / 2), expectedP = Math.round(monoSamples * 25 / 24000);
  check(Number.isSafeInteger(P) && P === expectedP && P >= 25 && Number.isSafeInteger(N) && N > P && N < CONTINUATION_ENGINE.contextLength
    && native.newSemanticFrames === N - P && native.prefixCodeEquality === true, 'Continuation must preserve real source tokens and append at least one new semantic frame.');
  semantic(artifacts.sourceSemantic.bytes); semantic(artifacts.semantic.bytes);
  check(artifacts.sourceSemantic.bytes.length === P * 4 && artifacts.semantic.bytes.length === N * 4
    && artifacts.semantic.bytes.subarray(0, P * 4).equals(artifacts.sourceSemantic.bytes), 'Saved combined semantic IDs do not preserve the exact original prefix.');
  check(artifacts.tokenizerInput.bytes.length === monoSamples * 4, 'Tokenizer input does not cover actual selected PCM.');
  for (const entry of [artifacts.tokenizerInput, artifacts.latents]) for (let at = 0; at < entry.bytes.length; at += 4) check(Number.isFinite(entry.bytes.readFloatLE(at)), 'Non-finite native input/latent evidence.');
  check(native.latentFloats === N * 64 && artifacts.latents.bytes.length === N * 64 * 4, 'Native combined latent dimensions changed.');
  const coverage = receipt.coverage;
  check(coverage && coverage.selectedFrames48k === selected.sampleCount && coverage.monoSamples24k === monoSamples
    && coverage.expectedTokenCount === P && coverage.observedTokenCount === P && coverage.processedSamples24k === monoSamples
    && coverage.paddingSamples === 0 && coverage.droppedSamples === 0 && Array.isArray(coverage.windows), 'Continuation tokenizer coverage changed.');
  let covered = 0;
  for (const window of coverage.windows) {
    const remaining = monoSamples - covered, mergedTail = remaining > 30 * 24000 && remaining < 31 * 24000;
    check(window.offset === covered && Number.isSafeInteger(window.count) && window.count >= 24000 && window.count < 31 * 24000
      && window.count === (mergedTail ? remaining : Math.min(30 * 24000, remaining)) && window.mergedTail === mergedTail
      && window.paddingSamples === 0 && Number.isSafeInteger(window.featureFrames) && window.featureFrames > 0, 'Tokenizer source windows omit, overlap or drop the semantic tail.'); covered += window.count;
  }
  check(covered === monoSamples, 'Tokenizer did not cover the complete selected PCM.');
  const stage = runtime.stages?.find(item => item.stage === 'continue'), log = artifacts.log.bytes.toString('utf8');
  check(runtime.stages.length === 1 && stage?.exitCode === 0 && stage.logPath === paths.log && stage.logSha256 === artifacts.log.descriptor.sha256, 'Missing successful immutable native continuation log.');
  if (request.runtime.device === 'cuda') check((log.match(/\[yue2\] backend: CUDA/g) ?? []).length >= 2 && stage.observedBackendLines?.filter(line => /\[yue2\] backend: CUDA/.test(line) && log.includes(line)).length >= 2, 'Continuation has no observed CUDA backend evidence.');
  check(/^CONTINUATION_PROGRESS complete 1 1$/m.test(log), 'Native continuation completion was not observed.');
  const loggedWindows = [...log.matchAll(/^QUAL_AUDIO_COVERAGE offset_samples=(\d+) count_samples=(\d+) padded_samples=(\d+) merged_tail=([01]) feature_frames=(\d+)$/gm)].map(match => ({ offset: Number(match[1]), count: Number(match[2]), paddingSamples: Number(match[3]), mergedTail: match[4] === '1', featureFrames: Number(match[5]) }));
  check(eq(loggedWindows, coverage.windows), 'Tokenizer coverage windows differ from immutable log.');
  check((log.match(/^QUAL_AUDIO_COVERAGE_TOTAL /gm) ?? []).length === 1, 'Native coverage total must be unique.');
  const coverageLine = log.match(/QUAL_AUDIO_COVERAGE_TOTAL original_samples=(\d+) covered_samples=(\d+) dropped_samples=(\d+) padded_samples=(\d+)/);
  check(coverageLine && Number(coverageLine[1]) === monoSamples && Number(coverageLine[2]) === monoSamples && Number(coverageLine[3]) === 0 && Number(coverageLine[4]) === 0, 'Native tokenizer log lacks full source coverage.');
  const full = inspectWaveformWav(artifacts.full.bytes), suffix = inspectWaveformWav(artifacts.suffix.bytes);
  const start = 1920 * P, end = 1920 * N - 64;
  check(full.channels === 2 && suffix.channels === 2 && full.sampleCount === end && suffix.sampleCount === end - start
    && native.full.sampleCount === end && native.full.sampleRateHz === 48000 && native.full.channels === 2
    && eq(native.suffix, { sampleRateHz: 48000, channels: 2, startFrame: start, endFrame: end, sampleCount: end - start }), 'Continuation suffix uses the wrong decoder lattice interval.');
  check(pcm(artifacts.suffix.bytes).equals(pcm(artifacts.full.bytes).subarray(start * 8, end * 8)), 'Suffix PCM is not the exact half-open full-output derivative.');
  check(artifacts.full.descriptor.sha256 !== artifacts.suffix.descriptor.sha256, 'Full generated output and extension suffix need distinct immutable identities.');
  const abc = artifacts.abc.bytes.toString('utf8'), nativeAbc = validateNativeYue2Abc(abc);
  check(nativeAbc.status === 'validated', 'Actual generated ABC is not compatible native notation.');
  const generatedTiming = inspectContinuationScoreTiming(abc);
  check(native.abc?.scoreBars === nativeAbc.barCount && Number.isFinite(native.abc.scoreDurationSeconds)
    && Math.abs(native.abc.scoreDurationSeconds - generatedTiming.nativeScoreDurationSeconds) < 1e-6, 'Actual ABC score extent contradicts native evidence.');
  check(artifacts.abcTokens.bytes.length > 0 && artifacts.abcTokens.bytes.length % 4 === 0, 'Actual ABC token evidence is missing.');
  for (let at = 0; at < artifacts.abcTokens.bytes.length; at += 4) check(artifacts.abcTokens.bytes.readInt32LE(at) >= 0, 'Invalid actual ABC token ID.');
  check(typeof native.abc?.truncated === 'boolean' && typeof native.abc.repaired === 'boolean' && typeof native.semantic?.truncated === 'boolean'
    && Number.isSafeInteger(native.semantic.budget) && native.semantic.budget >= N - P, 'Native generation outcome flags or semantic budget are missing.');
  const inputTiming = inspectContinuationScoreTiming(inputAbc.toString('utf8'));
  check(native.abc.inputPrefixBytePreserved === abc.startsWith(inputAbc.toString('utf8')) && native.abc.transformationsPossible === true
    && native.abc.inputScoreBars === inputTiming.barCount && Math.abs(native.abc.inputScoreDurationSeconds - inputTiming.nativeScoreDurationSeconds) < 1e-6, 'Symbolic prefix preservation or input score extent contradicts retained notation.');
  check(native.context?.limit === CONTINUATION_ENGINE.contextLength && native.context.sourcePrefixFrames === P
    && Number.isSafeInteger(native.context.positivePrefixTokens) && native.context.positivePrefixTokens + P + native.semantic.budget <= native.context.limit
    && Number.isSafeInteger(native.context.negativePrefixTokens) && (Math.fround(request.generation.guidanceScale) === 1 || native.context.negativePrefixTokens + P + native.semantic.budget <= native.context.limit), 'Actual native prompt/semantic budget exceeds shared context.');
  check(eq(native.effective?.runtime, request.runtime) && eq(native.effective.extension, request.extension) && native.effective.seed === request.seed
    && Object.keys(request.generation.abc).every(key => ['temperature', 'topP', 'repetitionPenalty'].includes(key) ? sameSetting(native.effective.generation?.abc?.[key], request.generation.abc[key]) : native.effective.generation?.abc?.[key] === request.generation.abc[key])
    && ['temperature', 'topP', 'repetitionPenalty'].every(key => sameSetting(native.effective.generation?.semantic?.[key], request.generation.semantic[key]))
    && ['topK', 'penaltyWindow'].every(key => native.effective.generation?.semantic?.[key] === request.generation.semantic[key])
    && sameSetting(native.effective.generation.guidanceScale, request.generation.guidanceScale), 'Effective native continuation settings differ from admitted settings.');
  const explicitBudget = request.generation.semanticBudgetExplicit;
  let minimum, budgetBasis;
  if (explicitBudget) {
    minimum = request.generation.semantic.minTokens;
    budgetBasis = 'explicit-semantic-budget-v1';
  } else if (request.conditioning.mode === 'abc_prefix') {
    const addedBars = generatedTiming.barCount - inputTiming.barCount;
    check(addedBars > 0, 'Actual ABC prefix continuation does not add score bars.');
    // Both extents above are checked against retained notation. The native
    // final meter/tempo clock governs only added bars; padded transcription
    // duration and the real-audio prefix length are different coordinates.
    minimum = Math.max(1, Math.ceil(addedBars * generatedTiming.nativeSecondsPerBar * 25));
    budgetBasis = 'abc-prefix-added-bars-final-clock-v1';
  } else {
    check(Math.ceil(generatedTiming.nativeScoreDurationSeconds * 25) > P, 'Actual fitted complete ABC does not extend beyond the source prefix.');
    minimum = Math.max(1, Math.ceil(generatedTiming.nativeScoreDurationSeconds * 25) - P);
    budgetBasis = 'complete-total-score-v1';
  }
  check(native.effective.generation.semanticBudgetExplicit === request.generation.semanticBudgetExplicit
    && native.effective.generation.semantic.maxTokens === native.semantic.budget && native.effective.generation.semantic.minTokens === minimum
    && native.semantic.minimum === minimum && native.semantic.budgetBasis === budgetBasis
    && N - P >= minimum && (explicitBudget || native.semantic.budget <= minimum + 50)
    && native.contextBudgetAdjusted === (explicitBudget && native.semantic.budget !== request.generation.semantic.maxTokens), 'Effective new semantic frame floor/budget changed.');
  check(Number.isSafeInteger(native.context.planningPrefixTokens) && native.context.planningPrefixTokens >= 0
    && (request.conditioning.mode === 'complete_abc' ? native.context.planningPrefixTokens === 0 : native.context.planningPrefixTokens + request.generation.abc.maxTokens <= native.context.limit)
    && native.context.flowChunkFrames === Math.floor((native.context.limit - native.context.positivePrefixTokens - 3) / 2), 'Actual ABC planning or NAR chunk context is invalid.');
  return { receipt, receiptBytes, files, artifacts, measured: suffix, fullMeasured: full, selected,
    scoreTiming: { input: inputTiming, generated: generatedTiming },
    inputs: new Map([['request.json', requestBytes], ['source-conversion.json', conversionBytes], ['conditioning-evidence.json', conditioningEvidenceBytes], ['input/selected.wav', selectedBytes], ['input/conditioning.abc', inputAbc]]) };
}

export async function retainContinuationResult(job, result, { persistAsset }) {
  let verified; try { verified = await verifyContinuationResult(job, result); } catch (error) { error.invalidResult = true; throw error; }
  const common = { source: 'yue2_forward_continuation', songId: job.songId, jobId: job.id, parentAssetId: job.source.assetId,
    sourceTakeId: job.source.takeId, sourceSha256: job.source.sha256, sourceRegion: job.source.region, sourcePlanRevisionId: job.sourcePlanRevisionId,
    transcriptionReferenceId: job.conditioning.referenceId, transcriptionExtractionHash: job.conditioning.extractionHash };
  const assets = {}, inputs = {};
  async function save(bytes, metadata, audio = null, provenance = common) {
    const saved = await persistAsset({ bytes, contentType: audio ? 'audio/wav' : 'application/octet-stream', metadata,
      ...(audio ? { durationMs: audio.sampleCount / 48, sampleRateHz: 48000, channels: 2 } : {}), provenance });
    check(saved.asset.sha256 === sha256Hex(bytes) && saved.asset.byteCount === bytes.length, 'Saved continuation artifact differs from verified bytes.');
    return { assetId: saved.asset.id, sha256: saved.asset.sha256, byteCount: bytes.length };
  }
  for (const [relative, file] of verified.files) {
    const full = relative === verified.artifacts.full.descriptor.path, suffix = relative === verified.artifacts.suffix.descriptor.path;
    const audio = full ? verified.fullMeasured : suffix ? verified.measured : null;
    const metadata = audio ? { role: 'generated_audio', kind: full ? 'forward_continuation_full' : 'forward_continuation_suffix', decodedSampleCount: audio.sampleCount,
      decodeEvidence: { decoder: 'service-road-continuation-pcm-inspector', version: '1', sampleRateHz: 48000, channels: 2, sampleCount: audio.sampleCount }, rawFloat32: true }
      : { kind: 'continuation_engine_sidecar', fileName: path.basename(relative) };
    const provenance = suffix ? { ...common, derivation: { fullOutputSha256: verified.artifacts.full.descriptor.sha256,
      sourceStartFrame: verified.receipt.nativeResult.suffix.startFrame, sourceEndFrame: verified.receipt.nativeResult.suffix.endFrame,
      sampleRateHz: 48000, channels: 2, operation: 'exact-pcm-frame-crop', decoderMapping: 'start=1920*P,end=1920*N-64' } } : common;
    assets[relative] = await save(file.bytes, metadata, audio, provenance);
  }
  for (const [relative, bytes] of verified.inputs) inputs[relative] = await save(bytes, { kind: 'continuation_input_evidence', fileName: relative });
  const full = assets[verified.artifacts.full.descriptor.path], suffix = assets[verified.artifacts.suffix.descriptor.path];
  check(full.assetId !== suffix.assetId, 'Full and suffix must remain distinct saved Assets.');
  const receipt = { ...verified.receipt, serviceRoad: { ...common, assetManifest: assets, inputAssets: inputs,
    sourcePreserved: true, fullOutputIsRegeneratedPrefixAndExtension: true, selectedOutput: 'forward-suffix', noSourceOverlay: true, arSampling: true,
    decoderLattice: verified.receipt.nativeResult.suffix, sourceDurationSeconds: job.conditioning.sourceDurationSeconds,
    semanticPrefixDurationSeconds: verified.receipt.nativeResult.sourcePrefixFrames / 25,
    sourceSemanticDurationDifferenceSeconds: verified.receipt.nativeResult.sourcePrefixFrames / 25 - job.conditioning.sourceDurationSeconds,
    scoreTiming: verified.scoreTiming,
    durationPolicy: { ...job.conditioning.durationPolicy, actualSuffixDurationSeconds: verified.measured.sampleCount / 48000,
      exactRenderedDuration: false, semanticFrameRateHz: 25, decoderEndDeficitFrames: 64, noPosthocTrim: true },
    musicalAcceptance: false, acousticSeamVerified: false, dispatchRuntime: { imageDigest: result.runtime.imageDigest, engineSha256: result.runtime.engineSha256, runnerSha256: result.runtime.runnerSha256 } } };
  const savedReceipt = await save(Buffer.from(JSON.stringify(receipt, null, 2)), { kind: 'continuation_generation_receipt' });
  return { audioAssetId: suffix.assetId, fullAudioAssetId: full.assetId, outputSha256: suffix.sha256, fullOutputSha256: full.sha256,
    receiptAssetId: savedReceipt.assetId, receiptSha256: savedReceipt.sha256, receipt, measured: verified.measured, fullMeasured: verified.fullMeasured,
    otherAssetIds: [...new Set([...Object.values(assets), ...Object.values(inputs)].map(item => item.assetId).filter(id => ![suffix.assetId, full.assetId].includes(id)))],
    completedAt: new Date().toISOString(), runtime: { imageDigest: result.runtime.imageDigest, engineSha256: result.runtime.engineSha256, backend: result.runtime.device } };
}

export async function finalizeContinuationResult(job, retained, { importCompletedGeneration, getGenerationResult, getAsset, getSongAudioSource }) {
  check(job.enginePin === continuationHash(CONTINUATION_ENGINE), 'Historical continuation results cannot be registered under this engine.');
  const [source, original] = await Promise.all([getSongAudioSource(job.songId, job.source.assetId), getAsset(job.source.assetId)]);
  check(source && original?.sha256 === job.source.sha256, 'Original source is no longer linked to this Song; retained continuation remains recoverable.');
  check(/^sha256:[a-f0-9]{64}$/.test(retained.runtime.imageDigest ?? ''), 'Continuation image digest must be retained before Take registration.');
  const wallMs = Date.parse(retained.receipt.finishedAt) - Date.parse(retained.receipt.startedAt);
  check(Number.isFinite(wallMs) && wallMs >= 0, 'Continuation execution timestamps are invalid.');
  const outputs = {};
  // Separate single-Take generations preserve the existing audio Plan's exact
  // one-output identity contract. Repeating finalization reuses both stable keys.
  for (const kind of ['full', 'suffix']) {
    const full = kind === 'full', measured = full ? retained.fullMeasured : retained.measured;
    const assetId = full ? retained.fullAudioAssetId : retained.audioAssetId;
    const sha256 = full ? retained.fullOutputSha256 : retained.outputSha256;
    const generationId = stableUuid(`continuation-${kind}-generation:${job.id}`), takeId = stableUuid(`continuation-${kind}-take:${job.id}`);
    const requestHash = continuationHash({ kind, request: job.request, source: job.source, conditioning: job.conditioning,
      receiptSha256: retained.receiptSha256, outputSha256: sha256 });
    const audioDurationMs = measured.sampleCount / 48;
    const imported = await importCompletedGeneration({ generationId, projectId: job.projectId, songId: job.songId, idempotencyKey: `continuation:${job.id}:${kind}`, requestHash,
      requestJson: { ...job.request, outputKind: kind, source: job.source, sourcePlanRevisionId: job.sourcePlanRevisionId, conditioningEvidence: job.conditioning },
      submittedRequestSha256: retained.receipt.requestSha256, submittedAbcSha256: job.conditioning.sha256,
      submittedSettings: { mode: 'continue_recording', outputKind: kind, symbolicMode: job.conditioning.symbolicMode, arSampling: true, engine: CONTINUATION_ENGINE },
      renderer: { name: 'YuE2 actual-audio forward continuation', modelId: 'yue2-continuation-v1', backend: retained.runtime.backend, revision: CONTINUATION_ENGINE.engineCommit,
        imageDigest: retained.runtime.imageDigest, configuration: { ...CONTINUATION_ENGINE, executableSha256: retained.runtime.engineSha256 } },
      receipt: retained.receipt, evidenceClass: 'waveform_generation_receipt', submittedAt: new Date(job.createdAt), startedAt: new Date(job.startedAt),
      completedAt: new Date(retained.completedAt), wallMs, audioDurationMs, rtf: wallMs / audioDurationMs,
      takes: [{ takeId, takeName: full ? 'Full generated continuation (includes regenerated prefix)' : 'Forward continuation suffix', audioAssetId: assetId,
        scoreAssetId: null, receiptAssetId: retained.receiptAssetId, createdAt: new Date(retained.completedAt), createdAtSource: 'source_completed' }],
      otherAssetIds: [...retained.otherAssetIds, full ? retained.audioAssetId : retained.fullAudioAssetId] });
    check(imported?.generationId?.toLowerCase() === generationId, 'Imported continuation generation identity changed.');
    const readback = await getGenerationResult(generationId), take = readback?.takes?.[0];
    check(readback?.generation?.id?.toLowerCase() === generationId && readback.generation.songId?.toLowerCase() === job.songId
      && readback.generation.status === 'succeeded' && readback.generation.requestHash === requestHash && readback.takes?.length === 1
      && take.id?.toLowerCase() === takeId && take.audio?.id?.toLowerCase() === assetId.toLowerCase() && take.audio.sha256 === sha256
      && take.audio.byteCount === measured.byteCount && take.receipt?.id?.toLowerCase() === retained.receiptAssetId.toLowerCase()
      && take.receipt.sha256 === retained.receiptSha256 && take.score === null, 'Continuation generation/Take/audio/receipt readback changed.');
    outputs[kind] = { assetId, generationId, takeId, receiptAssetId: retained.receiptAssetId, sha256, contentType: 'audio/wav', byteCount: measured.byteCount,
      sampleRateHz: 48000, channels: 2, sampleCount: measured.sampleCount, durationMs: audioDurationMs,
      contentUrl: `/control/v1/assets/${assetId}/content`, receiptContentUrl: `/control/v1/assets/${retained.receiptAssetId}/content` };
  }
  return { ...outputs.suffix, fullOutput: outputs.full, continuation: { mode: 'continue_recording', source: job.source,
    fullOutputSha256: retained.fullOutputSha256, suffixSha256: retained.outputSha256, receiptAssetId: retained.receiptAssetId,
    receiptSha256: retained.receiptSha256, decoderLattice: retained.receipt.nativeResult.suffix,
    sourcePrefixFrames: retained.receipt.nativeResult.sourcePrefixFrames, totalSemanticFrames: retained.receipt.nativeResult.totalSemanticFrames,
    sourcePreserved: true, acousticSeamVerified: false, musicalAcceptance: false,
    durationPolicy: retained.receipt.serviceRoad.durationPolicy,
    scoreTiming: retained.receipt.serviceRoad.scoreTiming,
    generationOutcome: { abcTruncated: retained.receipt.nativeResult.abc.truncated, abcRepaired: retained.receipt.nativeResult.abc.repaired, semanticTruncated: retained.receipt.nativeResult.semantic.truncated,
      sourceSymbolicPrefixBytePreserved: retained.receipt.nativeResult.abc.inputPrefixBytePreserved ?? false } } };
}
