import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { assertRendererReceipt, rendererRequest, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { persistAsset } from './asset-store.mjs';
import { ensureProjectAndSong, findGenerationByKey, importCompletedGeneration } from './repository.mjs';
import { wavMetadata } from './wav.mjs';

if (!config.acceptanceDir) throw new Error('Set CONTROL_ACCEPTANCE_DIR to the preserved T4 acceptance package.');

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

const root = config.acceptanceDir;
const projectId = stableUuid('service-road:acceptance-2026-09-24:project');
const songId = stableUuid('service-road:acceptance-2026-09-24:song');
const projectName = 'T4 Renderer Acceptance — 2026-09-24';
const songName = 'NAR 8 / NAR 32 Acceptance Comparison';
const runs = [
  { index: 1, expectedSteps: 8, takeName: 'T4 NAR 8 accepted run' },
  { index: 2, expectedSteps: 32, takeName: 'T4 NAR 32 accepted run' }
];
const manifestPath = path.join(root, 'final-evidence-manifest.sha256');
const manifestBytes = await readFile(manifestPath);
const manifestSha256 = sha256Hex(manifestBytes);
const manifestRecords = new Map();
for (const line of manifestBytes.toString('utf8').split(/\r?\n/)) {
  if (!line.trim()) continue;
  const match = line.match(/^([0-9a-f]{64})  ([^\0]+)$/i);
  ensure(match, 'Final evidence manifest contains a malformed line.');
  ensure(path.basename(match[2]) === match[2], 'Final evidence manifest contains a non-local path.');
  ensure(!manifestRecords.has(match[2]), `Final evidence manifest repeats ${match[2]}.`);
  manifestRecords.set(match[2], match[1].toLowerCase());
}
function verifyManifestFile(name, bytes) {
  const expected = manifestRecords.get(name);
  ensure(expected, `${name} is not pinned by the final evidence manifest.`);
  const actual = sha256Hex(bytes);
  ensure(expected === actual, `${name} SHA-256 differs from the final evidence manifest.`);
  return actual;
}
const scoreFiles = await Promise.all([1, 2].map(index => readFile(path.join(root, `generation-${index}-score.abc`))));
const scoreBytes = scoreFiles[0];
const scoreSha = sha256Hex(scoreFiles[0]);
verifyManifestFile('generation-1-score.abc', scoreFiles[0]);
verifyManifestFile('generation-2-score.abc', scoreFiles[1]);
ensure(sha256Hex(scoreFiles[1]) === scoreSha, 'The two accepted generations do not contain identical ABC score artifacts.');
const prepared = [];

// Verify every local source before making any SQL or Blob call.
for (const run of runs) {
  const prefix = `generation-${run.index}`;
  const receiptPath = path.join(root, `${prefix}-receipt.json`);
  const audioPath = path.join(root, `${prefix}.wav`);
  const submitPath = path.join(root, `${prefix}-ui-submit-start-utc.txt`);
  const [receiptBytes, audioBytes, submitBytes] = await Promise.all([
    readFile(receiptPath), readFile(audioPath), readFile(submitPath)
  ]);
  const submitText = submitBytes.toString('utf8');
  const wrapper = JSON.parse(receiptBytes.toString('utf8'));
  const accepted = wrapper.accepted_request;
  const receipt = wrapper.server_receipt;
  const result = wrapper.result;
  ensure(accepted?.model === 'yue2-q4', `${prefix} was not submitted to yue2-q4.`);
  ensure(receipt?.backend === 'cuda' && receipt?.model === 'yue2-q4', `${prefix} lacks a CUDA YuE2 receipt.`);
  ensure(Number(receipt.effective_yue2_settings?.num_inference_steps) === run.expectedSteps, `${prefix} has the wrong effective NAR-step count.`);
  ensure(receipt.renderer_revision === 'ca-serviceroad-yue2-gpu--receipt0924', `${prefix} renderer revision differs from the accepted revision.`);
  ensure(receipt.image_digest === 'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65', `${prefix} image digest differs from the accepted image.`);
  ensure(receipt.submitted_request_sha256 === accepted.submitted_request_sha256, `${prefix} submitted hash does not match the server receipt.`);
  ensure(result.audio_sha256 === sha256Hex(audioBytes), `${prefix} WAV SHA-256 does not match its receipt.`);
  ensure(Number(result.audio_bytes) === audioBytes.length, `${prefix} WAV byte count does not match its receipt.`);
  verifyManifestFile(`${prefix}-receipt.json`, receiptBytes);
  verifyManifestFile(`${prefix}.wav`, audioBytes);
  const submitTimestampName = `${prefix}-ui-submit-start-utc.txt`;
  const pinnedSubmitTimestampSha = manifestRecords.get(submitTimestampName);
  if (pinnedSubmitTimestampSha) ensure(pinnedSubmitTimestampSha === sha256Hex(submitBytes), `${submitTimestampName} SHA-256 differs from the final evidence manifest.`);
  const submitTimestampSha = sha256Hex(submitBytes);
  const scoreDescriptor = result.returned_artifacts?.find(item => item.id === 'score' && item.format === 'abc');
  ensure(scoreDescriptor?.sha256 === scoreSha, `${prefix} returned ABC hash does not match the preserved score.`);
  const expectedRequest = rendererRequest(accepted.client_generation_id, accepted.request, accepted.model);
  ensure(expectedRequest.submitted_request_sha256 === accepted.submitted_request_sha256, `${prefix} accepted request hash is not reproducible from the preserved request.`);
  assertRendererReceipt(receipt, accepted.submitted_request_sha256, accepted.model, 'ca-serviceroad-yue2-gpu--receipt0924', 'sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65', accepted.request, accepted.client_generation_id);
  const audioMetadata = wavMetadata(audioBytes);
  ensure(audioMetadata.sampleRateHz === Number(result.audio_format?.sample_rate_hz), `${prefix} sample rate does not match its receipt.`);
  ensure(audioMetadata.channels === Number(result.audio_format?.channels), `${prefix} channel count does not match its receipt.`);
  const submittedAt = new Date(submitText.trim());
  ensure(Number.isFinite(submittedAt.getTime()), `${prefix} submit timestamp is invalid.`);
  ensure(Number(result.wall_ms) > 0 && Number(result.audio_duration_ms) > 0, `${prefix} is missing timing evidence.`);
  const importKey = `acceptance:2026-09-24:t4:nar${run.expectedSteps}`;
  const generationId = stableUuid(`service-road:${importKey}`);
  const requestHash = sha256Hex(stableJson({
    projectId, songId, model: accepted.model, request: accepted.request,
    evidence: {
      manifestSha256,
      receiptSha256: sha256Hex(receiptBytes),
      audioSha256: result.audio_sha256,
      scoreSha256: scoreSha,
      submitTimestampSha256: submitTimestampSha,
      submittedAt: submittedAt.toISOString()
    }
  }));
  const requestSubmittedAbcHash = accepted.request?.options?.abc ? sha256Hex(accepted.request.options.abc) : null;
  prepared.push({
    run, prefix, receiptBytes, audioBytes, submitBytes, wrapper, accepted, receipt, result,
    audioMetadata, submittedAt, importKey, generationId, requestHash,
    requestSubmittedAbcHash, receiptPath, audioPath, submitTimestampSha,
    submitTimestampManifestPinned: Boolean(pinnedSubmitTimestampSha)
  });
}

if (!process.argv.includes('--apply')) {
  process.stdout.write(JSON.stringify({
      mode: 'dry-run',
      project: projectName,
      song: songName,
      evidenceManifestSha256: manifestSha256,
    score: { sha256: scoreSha, byteCount: scoreBytes.length, deduplicatedAcrossRuns: true },
    runs: prepared.map(({ run, prefix, accepted, receipt, result, audioMetadata, submittedAt }) => ({
      prefix,
      steps: run.expectedSteps,
      model: accepted.model,
      backend: receipt.backend,
      revision: receipt.renderer_revision,
      imageDigest: receipt.image_digest,
      submittedRequestSha256: accepted.submitted_request_sha256,
      audioSha256: result.audio_sha256,
      audioBytes: Number(result.audio_bytes),
      scoreSha256: scoreSha,
      submittedAt: submittedAt.toISOString(),
      wallMs: Number(result.wall_ms),
      durationMs: audioMetadata.durationMs,
      rtf: Number(result.rtf_displayed)
    }))
  }, null, 2) + '\nDry-run complete. Re-run with --apply after SQL and private Blob are reviewed.\n');
  process.exit(0);
}

await ensureProjectAndSong({ projectId, songId, projectName, songName });
const imported = [];
let manifestAsset;
for (const item of prepared) {
    const { run, prefix, receiptBytes, audioBytes, submitBytes, accepted, receipt, result, audioMetadata, submittedAt, importKey, generationId, requestHash, requestSubmittedAbcHash, submitTimestampSha, submitTimestampManifestPinned } = item;
  const existing = await findGenerationByKey(importKey);
  if (existing) {
    ensure(existing.requestHash === requestHash, `${prefix} import key is already bound to different source evidence.`);
    imported.push({ steps: run.expectedSteps, generationId: existing.id, reused: true });
    continue;
  }
  const provenanceBase = {
    source: 'preserved_t4_acceptance_package',
    packageId: 'live-truthfulness-acceptance-20260924T1928Z',
    evidenceManifestSha256: manifestSha256,
    submitTimestampFileSha256: submitTimestampSha,
    submitTimestampIncludedInFinalManifest: submitTimestampManifestPinned,
    importedAt: new Date().toISOString(),
    submittedAt: submittedAt.toISOString(),
    generationId,
    originalReceiptSha256: sha256Hex(receiptBytes)
  };
  manifestAsset ||= await persistAsset({
    bytes: manifestBytes,
    contentType: 'text/plain; charset=utf-8',
    metadata: { role: 'acceptance_evidence_manifest', originalFile: 'final-evidence-manifest.sha256' },
    provenance: { source: 'preserved_t4_acceptance_package', packageId: provenanceBase.packageId, sourceFile: 'final-evidence-manifest.sha256', sourceSha256: manifestSha256 }
  });
  const audio = await persistAsset({
    bytes: audioBytes,
    contentType: 'audio/wav',
    durationMs: audioMetadata.durationMs,
    sampleRateHz: audioMetadata.sampleRateHz,
    channels: audioMetadata.channels,
    metadata: { role: 'generated_audio', originalFile: `${prefix}.wav`, sampleWidthBits: Number(result.audio_format?.sample_width_bits || 16) },
    provenance: { ...provenanceBase, sourceFile: `${prefix}.wav`, sourceSha256: result.audio_sha256 }
  });
  const score = await persistAsset({
    bytes: scoreBytes,
    contentType: 'text/x-abc; charset=utf-8',
    metadata: { role: 'generated_score', format: 'abc', originalFile: 'generation-1-score.abc' },
    provenance: { ...provenanceBase, sourceFile: 'generation-1-score.abc', sourceSha256: scoreSha }
  });
  const rawReceipt = await persistAsset({
    bytes: receiptBytes,
    contentType: 'application/json',
    metadata: { role: 'original_acceptance_receipt', schemaVersion: 1, originalFile: `${prefix}-receipt.json` },
    provenance: { ...provenanceBase, sourceFile: `${prefix}-receipt.json` }
  });
  const timestampEvidence = await persistAsset({
    bytes: submitBytes,
    contentType: 'text/plain; charset=utf-8',
    metadata: { role: 'submission_timestamp_evidence', originalFile: `${prefix}-ui-submit-start-utc.txt`, includedInFinalManifest: submitTimestampManifestPinned },
    provenance: { ...provenanceBase, sourceFile: `${prefix}-ui-submit-start-utc.txt`, sourceSha256: submitTimestampSha, finalManifestCoverage: submitTimestampManifestPinned ? 'included' : 'not-included' }
  });
  const completionEstimate = new Date(submittedAt.getTime() + Number(result.wall_ms));
  const displayedRtf = Number(result.rtf_displayed);
  const resultRecord = await importCompletedGeneration({
    generationId,
    projectId,
    songId,
    idempotencyKey: importKey,
    requestHash,
    requestJson: accepted.request,
    submittedSettings: { acceptedRequest: accepted, serverReceipt: receipt, originalReceiptAssetId: rawReceipt.asset.id, timestampEvidenceAssetId: timestampEvidence.asset.id, evidenceManifestAssetId: manifestAsset.asset.id, evidenceManifestSha256: manifestSha256, submitTimestampFileSha256: submitTimestampSha, submitTimestampIncludedInFinalManifest: submitTimestampManifestPinned, timestampFidelity: { submittedAt: 'exact sidecar timestamp; sidecar not covered by the final manifest', completedAt: 'unknown', completionEstimate: { value: completionEstimate.toISOString(), method: 'submittedAt plus renderer wall_ms; approximate only' } } },
    submittedRequestSha256: accepted.submitted_request_sha256,
    submittedAbcSha256: requestSubmittedAbcHash,
    renderer: {
      name: 'Accepted Service Road T4 YuE2 renderer',
      modelId: receipt.model,
      backend: receipt.backend,
      revision: receipt.renderer_revision,
      imageDigest: receipt.image_digest,
      configuration: { source: 'acceptance receipt', settings: receipt.effective_yue2_settings }
    },
    receipt,
    submittedAt,
    completedAt: null,
    wallMs: Number(result.wall_ms),
    audioDurationMs: audioMetadata.durationMs,
    rtf: Number.isFinite(displayedRtf) ? displayedRtf : Number((Number(result.wall_ms) / audioMetadata.durationMs).toFixed(6)),
    takeId: stableUuid(`service-road:${importKey}:take`),
    takeName: run.takeName,
    audioAssetId: audio.asset.id,
    scoreAssetId: score.asset.id,
    receiptAssetId: rawReceipt.asset.id,
    otherAssetIds: [timestampEvidence.asset.id, manifestAsset.asset.id]
  });
  imported.push({ steps: run.expectedSteps, generationId: resultRecord.generationId, reused: resultRecord.reused });
}

process.stdout.write(JSON.stringify({ mode: 'applied', imported }, null, 2) + '\n');
