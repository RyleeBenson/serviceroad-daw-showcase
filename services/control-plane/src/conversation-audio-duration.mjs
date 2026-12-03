import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { getAsset, getSong, getGenerationResult, importCompletedGeneration } from './repository.mjs';
import { getSongAudioRegionSource, registerEstimatedAudioDerivative } from './audio-repository.mjs';
import { addSavedTakeAudioSource } from './audio-api.mjs';
import { persistAsset } from './asset-store.mjs';
import { downloadBlob } from './blob.mjs';
import { inspectTransformWav, encodeTransformWav } from './audio-transform-runtime.mjs';

const hash = value => sha256Hex(stableJson(value));
const version = 'requested-duration-boundary-v1';
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export function requestedAudioMaximum(action) {
  // An authored extent is not automatically an owner hard maximum. This source-
  // derived route retains full decoded output unless the saved owner scope set
  // an explicit maximum; the transcription's estimated clock never sets it.
  if(action.reinterpretation){const value=action.reinterpretation.maximumDurationSeconds;return typeof value==='number'&&Number.isFinite(value)&&value>0?value:null;}
  // Legacy preparation actions retain the original request even when their
  // compiled child replaced durationSeconds with the transcription extent.
  const value = action.maximumDurationSeconds ?? (action.input?.preparation ? action.input.raw?.durationSeconds : ['generate_recording', 'generate_score_recording'].includes(action.kind) ? action.durationSeconds : null);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
export function audioDurationBoundary(action, output) {
  const maximumSeconds = requestedAudioMaximum(action);
  if (maximumSeconds === null) return null;
  const rate = output?.sampleRateHz, frames = output?.decodedSampleCount;
  if (!Number.isSafeInteger(rate) || rate < 1 || !Number.isSafeInteger(frames) || frames < 1) throw new HttpError(409, 'audio_duration_decode_missing', 'The requested maximum needs verified decoded audio frames.');
  const maximumFrames = Math.floor(maximumSeconds * rate);
  if (!Number.isSafeInteger(maximumFrames) || maximumFrames < 1) throw new HttpError(409, 'audio_duration_limit_invalid', 'The requested maximum is outside the decoded frame range.');
  return { maximumSeconds, maximumFrames, sampleRateHz: rate, actualFrames: frames, exceeded: frames > maximumFrames };
}
function binding(action, output) {
  const boundary = audioDurationBoundary(action, output);
  const receipt = { schemaVersion: 1, processor: version, actionId: action.id, songId: action.songId,
    baseRevisionId: action.baseRevisionId, sourceDocumentSha256: action.sourceDocumentSha256,
    originalRequestSha256: hash({ input: action.input, maximumDurationSeconds: boundary.maximumSeconds }),
    parent: { assetId: output.assetId, sha256: output.sha256, sampleRateHz: output.sampleRateHz,
      decodedSampleCount: output.decodedSampleCount, byteCount: output.byteCount, channels: output.channels,
      takeIds: output.takeIds, separationJobId: output.separationJobId ?? null, originGenerationId: output.originGenerationId ?? action.input?.generationId ?? null,
      sourceKind: output.sourceKind ?? 'generated_audio', estimated: output.estimated === true, category: output.category ?? null },
    boundary, selectedFrames: [0, boundary.maximumFrames], endingPolicy: { kind: 'linear_fade_to_zero_inside_requested_boundary',
      fadeFrames: Math.min(boundary.maximumFrames, Math.max(2, Math.floor(output.sampleRateHz * 0.01))), durationSeconds: 0.01,
      musicalCadenceVerified: false, paddingAdded: false, timeStretch: false },
    musicalContext: { realizationContextSha256: output.realizationContextSha256 ?? null, timing: output.timing ?? null,
      ...(output.reinterpretation?{reinterpretation:structuredClone(output.reinterpretation)}:{}) },
    sourceRecordingPreserved: output.sourceRecordingPreserved ?? null, rawOutputPreserved: true, providerReplay: false, ownerAccepted: false };
  const requestHash = hash(receipt), generationId = stableUuid(`${version}:${action.id}:${requestHash}`);
  return { receipt, requestHash, generationId };
}
const defaults = { getAsset, getSong, getGenerationResult, importCompletedGeneration, getSongAudioRegionSource,
  addSavedTakeAudioSource, persistAsset, downloadBlob, registerEstimatedAudioDerivative };
function outputFromSaved(saved, bound) {
  if (!saved) return null;
  const { receipt, requestHash, generationId } = bound;
  const take = saved.takes?.[0], audio = take?.audio;
  if (!same(saved.generation?.id, generationId) || !same(saved.generation?.songId, receipt.songId)
      || saved.generation.requestHash !== requestHash || saved.generation.status !== 'succeeded' || saved.takes?.length !== 1
      || audio?.decodedSampleCount !== receipt.boundary.maximumFrames || audio?.sampleRateHz !== receipt.boundary.sampleRateHz
      || Number(audio?.channels) !== receipt.parent.channels || !take?.receipt?.id) {
    throw new HttpError(409, 'audio_duration_recovery_changed', 'The saved bounded candidate does not match its original request, source or decoded boundary.');
  }
  const expectedReceipt = { ...receipt, requestSha256: requestHash, output: { sha256: audio.sha256, byteCount: audio.byteCount, sampleRateHz: audio.sampleRateHz, decodedSampleCount: audio.decodedSampleCount, channels: Number(audio.channels) } };
  if (take.receipt.sha256 !== hash(expectedReceipt)) throw new HttpError(409, 'audio_duration_receipt_changed', 'The duration-boundary receipt hash no longer describes this exact saved derivative.');
  return { assetId: audio.id, sha256: audio.sha256, takeIds: [take.id], contentUrl: audio.contentUrl,
    ...(receipt.musicalContext.reinterpretation?{reinterpretation:{...structuredClone(receipt.musicalContext.reinterpretation),outputDerivation:{generationId,boundaryRequestSha256:requestHash}}}:{}),
    sampleRateHz: audio.sampleRateHz, decodedSampleCount: audio.decodedSampleCount, byteCount: audio.byteCount, channels: Number(audio.channels),
    sourceKind: receipt.parent.estimated ? 'estimated_stem' : 'duration_bounded_derivative', derivationKind: 'duration_bounded_derivative', estimated: receipt.parent.estimated, category: receipt.parent.estimated ? 'bounded_estimated_separated_source' : 'bounded_generated_audio',
    timing: { ...(receipt.musicalContext.timing ?? {}), actualDurationSeconds: audio.decodedSampleCount / audio.sampleRateHz,
      durationBoundaryAppliedToNewCandidateOnly: true, acousticBeatAlignmentVerified: false },
    realizationContextSha256: receipt.musicalContext.realizationContextSha256,
    durationBoundary: receipt, receiptAssetId: take.receipt.id, originGenerationId: receipt.parent.originGenerationId,
    sourceRecordingPreserved: receipt.sourceRecordingPreserved };
}
export async function observeAudioDurationBoundary(action, state, dependencies = {}) {
  if (!state.output || !audioDurationBoundary(action, state.output)?.exceeded) return state;
  const deps = { ...defaults, ...dependencies }, bound = binding(action, state.output);
  const output = outputFromSaved(await deps.getGenerationResult(bound.generationId), bound);
  if (output) return { ...state, output, stage: 'bounded_candidate_saved', limitations: [...(state.limitations ?? action.limitations ?? []),
    'A separate duration-bounded derivative ends with a 10 ms fade. The full raw output and original recording remain saved. Musical ending and fit require listening.'] };
  const { output: raw, ...rest } = state;
  return { ...rest, status: 'prepared', stage: 'duration_boundary', canContinue: true, retainedOutput: raw,
    durationBoundary: bound.receipt, blocker: 'The raw output exceeds the requested maximum. Continue saves a bounded derivative with a short end fade from these exact saved bytes; it does not rerun the model or replace existing music.' };
}
export async function saveAudioDurationBoundary(action, raw, dependencies = {}) {
  const startedAt = new Date();
  const deps = { ...defaults, ...dependencies }, bound = binding(action, raw);
  const recovered = outputFromSaved(await deps.getGenerationResult(bound.generationId), bound);
  if (recovered) return recovered;
  const asset = await deps.getAsset(raw.assetId);
  if (!asset || asset.sha256 !== raw.sha256 || asset.byteCount !== raw.byteCount || asset.byteCount > 128 * 1024 * 1024) throw new HttpError(409, 'audio_duration_parent_changed', 'The retained source bytes differ from the duration-boundary request.');
  let source = await deps.getSongAudioRegionSource(action.songId, raw.assetId);
  if (!source && raw.takeIds?.length) {
    await deps.addSavedTakeAudioSource({ songId: action.songId, takeId: raw.takeIds[0] });
    source = await deps.getSongAudioRegionSource(action.songId, raw.assetId);
  }
  if (!source || source.asset.sha256 !== raw.sha256 || source.sampleCount !== raw.decodedSampleCount || source.decodeSampleRateHz !== raw.sampleRateHz) throw new HttpError(409, 'audio_duration_parent_changed', 'The duration-boundary source must retain exact same-Song decoded ownership.');
  const blob = await deps.downloadBlob(asset.blobName), stream = blob.readableStreamBody;
  if (!stream) throw new HttpError(409, 'audio_duration_source_unavailable', 'The saved raw output is unavailable for duration recovery.');
  const chunks = []; let size = 0;
  try { for await (const chunk of stream) { size += chunk.length; if (size > asset.byteCount) throw new Error('Duration source exceeded its saved byte count.'); chunks.push(chunk); } }
  finally { stream.destroy?.(); }
  const original = Buffer.concat(chunks);
  if (size !== asset.byteCount || sha256Hex(original) !== raw.sha256) throw new HttpError(409, 'audio_duration_source_changed', 'The saved raw output hash changed.');
  let decoded;
  try { decoded = inspectTransformWav(original); }
  catch { throw new HttpError(409, 'audio_duration_format_unsupported', 'Automatic boundary recovery requires a verified float32 WAV at 44.1 or 48 kHz. The raw audio remains saved; export it for an explicit duration edit. No model retry was started.'); }
  if (decoded.sampleCount !== raw.decodedSampleCount || decoded.sampleRateHz !== raw.sampleRateHz || decoded.channels !== raw.channels) throw new HttpError(409, 'audio_duration_decode_changed', 'Decoded raw frames disagree with their retained receipt.');
  const frames = bound.receipt.boundary.maximumFrames, fade = bound.receipt.endingPolicy.fadeFrames;
  const pcm = Buffer.from(decoded.data.subarray(0, frames * decoded.channels * 4));
  for (let frame = frames - fade; frame < frames; frame++) for (let channel = 0; channel < decoded.channels; channel++) {
    const offset = (frame * decoded.channels + channel) * 4;
    pcm.writeFloatLE(pcm.readFloatLE(offset) * (frames - 1 - frame) / Math.max(1, fade - 1), offset);
  }
  // A standard ignorable RIFF chunk binds even byte-identical performances to
  // their exact request, preventing global hash-dedup from changing provenance.
  const wav = encodeTransformWav(pcm, decoded.sampleRateHz, decoded.channels), marker = Buffer.from(bound.requestHash);
  const chunk = Buffer.alloc(8 + marker.length); chunk.write('srdr'); chunk.writeUInt32LE(marker.length, 4); marker.copy(chunk, 8);
  const bytes = Buffer.concat([wav, chunk]); bytes.writeUInt32LE(bytes.length - 8, 4);
  const verified = inspectTransformWav(bytes);
  if (verified.sampleCount !== frames) throw new Error('Bounded output did not retain its exact frame limit.');
  const receipt = { ...bound.receipt, requestSha256: bound.requestHash,
    output: { sha256: sha256Hex(bytes), byteCount: bytes.length, sampleRateHz: verified.sampleRateHz, decodedSampleCount: frames, channels: verified.channels } };
  const saved = await deps.persistAsset({ bytes, contentType: 'audio/wav', durationMs: frames * 1000 / verified.sampleRateHz,
    sampleRateHz: verified.sampleRateHz, channels: verified.channels,
    metadata: { role: 'generated_audio', kind: version, estimated: raw.estimated === true, decodedSampleCount: frames,
      decodeEvidence: { decoder: 'service-road-float32-wav-inspector', version: '1', sampleRateHz: verified.sampleRateHz, channels: verified.channels, sampleCount: frames } },
    provenance: { source: version, songId: action.songId, actionId: action.id, parentAssetId: raw.assetId, parentSha256: raw.sha256, requestSha256: bound.requestHash } });
  const receiptAsset = await deps.persistAsset({ bytes: Buffer.from(stableJson(receipt)), contentType: 'application/json', metadata: { kind: version }, provenance: { songId: action.songId, actionId: action.id, requestSha256: bound.requestHash } });
  const song = await deps.getSong(action.songId), now = new Date();
  await deps.importCompletedGeneration({ generationId: bound.generationId, projectId: song.projectId, songId: action.songId,
    idempotencyKey: `${version}:${bound.generationId}`, requestHash: bound.requestHash, requestJson: bound.receipt,
    submittedRequestSha256: bound.requestHash, submittedAbcSha256: null, submittedSettings: { mode: 'deterministic_duration_boundary', processor: version },
    renderer: { name: 'Requested audio boundary derivative', modelId: version, backend: 'cpu', revision: version, imageDigest: 'not_applicable_in_process_dsp', configuration: bound.receipt.endingPolicy },
    receipt, evidenceClass: 'exact_frame_duration_boundary', submittedAt: startedAt, startedAt, completedAt: now, wallMs: now - startedAt,
    audioDurationMs: frames * 1000 / verified.sampleRateHz, rtf: (now - startedAt) / (frames * 1000 / verified.sampleRateHz),
    expectedSongPlan: { revisionId: action.baseRevisionId, documentSha256: action.sourceDocumentSha256 },
    expectedSourceAssets: [{ assetId: raw.assetId, sha256: raw.sha256, decodeSampleRateHz: raw.sampleRateHz, sampleCount: raw.decodedSampleCount }],
    takes: [{ takeId: stableUuid(`${version}:take:${bound.generationId}`), takeName: 'Duration-bounded candidate', audioAssetId: saved.asset.id,
      scoreAssetId: null, receiptAssetId: receiptAsset.asset.id, createdAt: now, createdAtSource: 'source_completed' }], otherAssetIds: [] });
  const output = outputFromSaved(await deps.getGenerationResult(bound.generationId), bound);
  if (!output) throw new HttpError(409, 'audio_duration_save_unconfirmed', 'The bounded candidate save needs reconciliation; continue this same saved request rather than generating again.');
  return output;
}

/** Read-only registration recovery. A completed bounded estimate remains a
 * candidate until its exact estimated-source category and decode are durable.
 * Never register sources from a GET or from the mixed graph's materializer. */
export async function observeDurationBoundaryEstimate(action, state, dependencies = {}) {
  const output = state.output;
  if (state.status === 'kept' || !output?.estimated || output.derivationKind !== 'duration_bounded_derivative') return state;
  const deps = { ...defaults, ...dependencies };
  const registered = await deps.getSongAudioRegionSource(action.songId, output.assetId);
  if (registered) {
    if (registered.role !== 'estimated_stem' || !same(registered.asset?.id, output.assetId)
        || registered.asset.sha256 !== output.sha256 || registered.asset.byteCount !== output.byteCount
        || registered.decodeSampleRateHz !== output.sampleRateHz || registered.sampleCount !== output.decodedSampleCount
        || Number(registered.asset.channels) !== output.channels || !registered.peaksAssetId) {
      throw new HttpError(409, 'audio_duration_registration_changed', 'The bounded estimate registration differs from its exact saved audio or estimated-source category. Nothing was replaced.');
    }
    return state;
  }
  const { output: retainedOutput, ...rest } = state;
  return { ...rest, status: 'prepared', stage: 'estimate_registration', canContinue: true, retainedOutput,
    blocker: 'The bounded estimate is saved. Continue registers these exact saved bytes as an editable estimate in this Song; no generation or separation is repeated.' };
}

/** Register the already saved derivative for Arrange without modifying its
 * audio, rerunning its boundary operation, or claiming another separation. */
export async function registerDurationBoundaryEstimate(action, output, dependencies = {}) {
  if (!output.estimated || !output.durationBoundary?.parent?.estimated) return;
  const deps = { ...defaults, ...dependencies }, receipt = output.durationBoundary, requestSha256 = hash(receipt);
  const asset = await deps.getAsset(output.assetId);
  if (!asset || asset.sha256 !== output.sha256 || asset.byteCount !== output.byteCount || asset.byteCount > 128 * 1024 * 1024
      || asset.provenance?.requestSha256 !== requestSha256 || receipt.actionId !== action.id || receipt.songId !== action.songId)
    throw new HttpError(409, 'audio_duration_registration_changed', 'The estimated derivative no longer matches its original saved request.');
  const stream = (await deps.downloadBlob(asset.blobName)).readableStreamBody;
  if (!stream) throw new HttpError(409, 'audio_duration_source_unavailable', 'The saved derivative could not be read for source registration.');
  const chunks = []; let size = 0;
  try { for await (const chunk of stream) { size += chunk.length; if (size > asset.byteCount) throw new Error('Derivative source exceeded its saved byte count.'); chunks.push(chunk); } }
  finally { stream.destroy?.(); }
  const bytes = Buffer.concat(chunks);
  if (size !== asset.byteCount || sha256Hex(bytes) !== output.sha256) throw new HttpError(409, 'audio_duration_registration_changed', 'The derivative bytes differ from their saved hash.');
  const decoded = inspectTransformWav(bytes);
  if (decoded.sampleCount !== output.decodedSampleCount || decoded.sampleRateHz !== output.sampleRateHz || decoded.channels !== output.channels)
    throw new HttpError(409, 'audio_duration_decode_changed', 'The derivative decoded frames differ from their immutable receipt.');
  // Same min/max pyramid format used by the existing waveform reader. Values
  // come from the final faded derivative, never from its longer raw parent.
  let width = Math.max(1, Math.ceil(decoded.sampleCount / 65536)), bins = [];
  for (let start = 0; start < decoded.sampleCount; start += width) {
    const values = Array(decoded.channels * 2).fill(0);
    for (let channel = 0; channel < decoded.channels; channel++) {
      let min = Infinity, max = -Infinity;
      for (let frame = start; frame < Math.min(start + width, decoded.sampleCount); frame++) {
        const sample = decoded.data.readFloatLE((frame * decoded.channels + channel) * 4);
        min = Math.min(min, sample); max = Math.max(max, sample);
      }
      values[channel * 2] = min; values[channel * 2 + 1] = max;
    }
    bins.push(values);
  }
  const waveformLevels = [];
  while (true) {
    waveformLevels.push({ samplesPerBin: width, minMax: bins.flat() });
    if (bins.length <= 1) break;
    const next = [];
    for (let i = 0; i < bins.length; i += 2) next.push(bins[i].map((value, channel) =>
      !bins[i + 1] ? value : channel % 2 ? Math.max(value, bins[i + 1][channel]) : Math.min(value, bins[i + 1][channel])));
    bins = next; width *= 2;
  }
  const peaks = await deps.persistAsset({ bytes: Buffer.from(stableJson({ schemaVersion: 1, sampleRateHz: decoded.sampleRateHz,
    channels: decoded.channels, sampleCount: decoded.sampleCount, waveformLevels, decoder: 'service-road-float32-wav-inspector' })),
    contentType: 'application/vnd.serviceroad.waveform+json', metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
    provenance: { source: 'duration_boundary_waveform_analysis', audioAssetId: asset.id, audioSha256: asset.sha256 } });
  const savedReceipt = { ...receipt, requestSha256, output: { sha256: output.sha256, byteCount: output.byteCount,
    sampleRateHz: output.sampleRateHz, decodedSampleCount: output.decodedSampleCount, channels: output.channels } };
  await deps.registerEstimatedAudioDerivative({ songId: action.songId, assetId: output.assetId, sourceAssetId: receipt.parent.assetId,
    sourceSha256: receipt.parent.sha256, sourceSampleCount: receipt.parent.decodedSampleCount, sha256: output.sha256,
    takeId: output.takeIds[0], requestSha256, receiptAssetId: output.receiptAssetId, receiptSha256: hash(savedReceipt),
    peaksAssetId: peaks.asset.id, peaksSha256: peaks.asset.sha256, decodeSampleRateHz: decoded.sampleRateHz,
    sampleCount: decoded.sampleCount, channels: decoded.channels, fileName: `${action.label} - duration-bounded estimate.wav`.slice(0, 240) });
}
