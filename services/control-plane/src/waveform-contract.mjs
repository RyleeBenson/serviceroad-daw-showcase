import { isSixStemModel } from './stem-models.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';

export const WAVEFORM_LIMITS = Object.freeze({ maxSourceSeconds: 60, maxSourceBytes: 128 * 1024 * 1024, maxPending: 4, maxJobs: 100, leaseMs: 120000, executionTimeoutMs: 2700000 });
export const WAVEFORM_ENGINE = Object.freeze({
  protocol: 'service-road-yue2-waveform-v1', mode: 'reconstruction',
  engineCommit: '5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f', ggmlCommit: '60f49e09ce67df544831a357b654318ec2722fb0',
  modelRepository: 'thepatch/YuE2-3B-GGUF', modelRevision: '0d62af46c4945fe04ea241fa83db0c53f80f6cfc',
  patches: { narInputLifetime: '0cc6de87e22b4ebc1712de99b60098aabc21ad43c755566df476db3457a4a026', semanticTailCoverage: '5618a0b76987d6f1b37fc78288bdfe60bc85aa6bf021e13c910555e20a65a5c1' },
  models: {
    'yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf': 'e0005d6ea838e444c83561609624f85a0c0f6fc703bade2e477eb034a327a0cc',
    'yue2-3.6B-v1.0-Q8_0.gguf': 'db3fa40df040288a41802f2af6df62e63a7e985b026ea60d1e0cdfc36469ad79',
    'yue2-realaudio-nar-v9-v1.0-F16-LoRA.gguf': '4b7bad23fd1e52b9a9540dde568b6226afc37229b756a4c2024f551be8a2557c',
    'yue2-vae-v1.0-F16.gguf': 'b6d8d30e69ce997b50f25dbbdd610e9ac7e118bbda91af336550862a6d1aab1f',
    'yue2-qwen.tiktoken': 'b2b1b8dfb5cc5f024bafc373121c6aba3f66f9a5a0269e243470a1de16a33186'
  }
});
export const waveformHash = value => sha256Hex(stableJson(value));
export function waveformCapabilities(enabled = false, detail = {}) {
  return { engine: 'yue2-waveform-v1', enabled, modes: { reconstruction: { supported: true }, style_variation: { supported: false }, continuation: { supported: false } },
    maxSourceSeconds: WAVEFORM_LIMITS.maxSourceSeconds, sourcePreserved: true, audioConditioning: 'waveform-derived-semantic-codes',
    conversionLosses: ['Stereo source is downmixed to mono at 24 kHz for semantic encoding.', 'Reconstruction creates a new stereo recording; exact source timbre is not preserved.', 'Q8/F16 native inference differs numerically from reference precision.'], ...detail };
}
export function validateWaveformRequest(body) {
  const fail = message => { throw new HttpError(400, 'invalid_waveform_request', message); };
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('A waveform request object is required.');
  if (Object.keys(body).some(k => !['sourceAssetId', 'sourceSha256', 'sourceRegion', 'sourceStemRole', 'mode', 'style', 'lyrics', 'seed', 'narSteps'].includes(k))) fail('Unknown waveform request field.');
  if (body.mode !== 'reconstruction') throw new HttpError(422, 'waveform_mode_unavailable', 'Only reconstruction is qualified. Style variation and continuation are not implemented.');
  const sourceAssetId = requireUuid(body.sourceAssetId, 'sourceAssetId');
  if (typeof body.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(body.sourceSha256)) fail('sourceSha256 must be the saved original audio SHA-256.');
  if (body.sourceStemRole !== undefined && !['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(body.sourceStemRole)) fail('sourceStemRole must be a registered estimated stem category.');
  const r = body.sourceRegion;
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join(',') !== 'endSample,sampleRateHz,startSample') fail('sourceRegion must contain exact startSample, endSample and sampleRateHz.');
  if (!Number.isSafeInteger(r.startSample) || r.startSample < 0 || !Number.isSafeInteger(r.endSample) || r.endSample <= r.startSample || !Number.isSafeInteger(r.sampleRateHz) || r.sampleRateHz < 8000 || r.sampleRateHz > 192000) fail('Invalid half-open source sample range.');
  const seconds = (r.endSample - r.startSample) / r.sampleRateHz;
  if (seconds < 1 || seconds > WAVEFORM_LIMITS.maxSourceSeconds) fail('Select between 1 and 60 seconds of original audio.');
  if (typeof body.style !== 'string' || !body.style.trim() || Buffer.byteLength(body.style) > 4096 || body.style.includes('\u0000')) fail('A bounded style condition is required.');
  if ((body.lyrics ?? '[instrumental]') !== '[instrumental]') fail('This initial private reconstruction release is instrumental only.');
  const seed = body.seed ?? 831006, narSteps = body.narSteps ?? 32;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647 || narSteps !== 32) fail('Use a nonnegative 31-bit seed and the qualified 32 NAR steps.');
  return { sourceAssetId, sourceSha256: body.sourceSha256.toLowerCase(), ...(body.sourceStemRole !== undefined ? { sourceStemRole: body.sourceStemRole } : {}), sourceRegion: { startSample: r.startSample, endSample: r.endSample, sampleRateHz: r.sampleRateHz }, mode: 'reconstruction', style: body.style, lyrics: '[instrumental]', seed, narSteps };
}
export function validateSourceSnapshot(request, asset, source) {
  if (!asset || !source || asset.id?.toLowerCase() !== request.sourceAssetId || asset.sha256?.toLowerCase() !== request.sourceSha256
      || source.asset && (source.asset.id?.toLowerCase() !== request.sourceAssetId || source.asset.sha256?.toLowerCase() !== request.sourceSha256 || source.asset.byteCount !== asset.byteCount)
      || source.role !== undefined && !['source', 'estimated_stem'].includes(source.role)) throw new HttpError(409, 'waveform_source_changed', 'Original audio is no longer linked to this Song with the requested hash.');
  if (!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > WAVEFORM_LIMITS.maxSourceBytes) throw new HttpError(413, 'waveform_source_too_large', 'Original audio exceeds the bounded input limit.');
  if (source.decodeSampleRateHz !== request.sourceRegion.sampleRateHz || !Number.isSafeInteger(source.sampleCount) || request.sourceRegion.endSample > source.sampleCount) throw new HttpError(409, 'waveform_range_changed', 'The selected sample range does not match the saved decoded source.');
  const snapshot = { assetId: request.sourceAssetId, sha256: request.sourceSha256, byteCount: asset.byteCount, region: structuredClone(request.sourceRegion), decodedSampleCount: source.sampleCount };
  if (source.role !== 'estimated_stem') {
    if (request.sourceStemRole !== undefined) throw new HttpError(409, 'waveform_source_role_changed', 'A source recording cannot be submitted as an estimated stem.');
    return snapshot; // Preserve old source-job identities and recovery bytes.
  }
  const provenance = source.waveformProvenance, roles = provenance?.stemRoles;
  const sourceStemRole = request.sourceStemRole ?? (roles?.length === 1 ? roles[0] : null);
  if (provenance?.schemaVersion !== 'serviceroad.waveform.estimated-source.v1' || provenance.category !== 'estimated_separated_source' || provenance.estimated !== true
      || source.sourceAssetId?.toLowerCase() !== provenance.parentAssetId || !/^[a-f0-9]{64}$/.test(provenance.parentSha256 ?? '')
      || !Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length || roles.some(role => !['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].includes(role))
      || !roles.includes(sourceStemRole) || provenance.derivation?.type !== 'htdemucs_estimated_stem' || provenance.derivation.outputSha256 !== request.sourceSha256
      || !/^[a-f0-9]{64}$/.test(provenance.derivation.detailsSha256 ?? '') || !Array.isArray(provenance.receipts)
      || ['guitar', 'piano'].includes(sourceStemRole) && !provenance.receipts.some(receipt => isSixStemModel(receipt?.modelName)
        && Array.isArray(receipt.outputRoles) && receipt.outputRoles.every(output => output && typeof output === 'object')
        && receipt.outputRoles.map(output => output.name).sort().join(',') === 'bass,drums,guitar,other,piano,vocals'
        && receipt.outputRoles.some(output => output.name === sourceStemRole && output.assetId === request.sourceAssetId && output.sha256 === request.sourceSha256)))
    throw new HttpError(409, 'waveform_source_provenance_changed', 'Select a verified estimated stem category with its unchanged same-Song separation lineage.');
  const selected = { ...snapshot, sourceRole: 'estimated_stem', sourceStemRole, provenance: structuredClone(provenance) };
  // This evidence is embedded in source-conversion.json (32 KiB verifier cap).
  // Bound it before queuing/dispatch, with room for conversion metadata, rather
  // than discovering an honest large history only after native inference.
  if (Buffer.byteLength(JSON.stringify(selected, null, 2)) > 16 * 1024) throw new HttpError(413, 'waveform_source_evidence_too_large', 'The selected stem lineage exceeds the bounded reconstruction evidence limit. Existing saved jobs were not changed.');
  return selected;
}

export function validateWaveformSourceBinding(job, asset, source) {
  const current = validateSourceSnapshot(job.request, asset, source);
  if (stableJson(current) !== stableJson(job.source)) throw new HttpError(409, 'waveform_source_provenance_changed', 'The selected audio or its registered provenance changed after submission. Saved reconstruction evidence remains recoverable.');
  return current;
}

