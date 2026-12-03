import test from 'node:test';
import assert from 'node:assert/strict';
import { assertRendererReceipt, localImportRequestHash, parseRendererResponse, rendererRequest, resolveImportSourceGenerationId, sha256Hex, stableJson, stableUuid, validateGenerationInput } from '../src/domain.mjs';
import { wavMetadata } from '../src/wav.mjs';

const projectId = 'dbba1d81-7ff4-4708-b5e5-a28ca66854de';
const songId = '90b0ca7a-8554-4e17-92ae-92ff2c644577';
const sampleInput = () => ({
  projectId,
  songId,
  request: {
    lyrics: 'test lyric',
    seed: 1234,
    options: {
      style: 'dark rock',
      cot: 'full',
      guidance_scale: 1,
      num_inference_steps: 8,
      semantic_min_tokens: 0,
      semantic_max_tokens: 2048
    }
  }
});

function wavFixture() {
  const data = Buffer.alloc(192);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(192000, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('stable JSON and generated import IDs are deterministic', () => {
  assert.equal(stableJson({ b: 1, a: { y: 2, x: 3 } }), '{"a":{"x":3,"y":2},"b":1}');
  assert.equal(stableUuid('service-road:import'), stableUuid('service-road:import'));
  assert.notEqual(stableUuid('a'), stableUuid('b'));
});

test('local import generation identity derives from tracks and rejects mixed source generations', () => {
  assert.equal(resolveImportSourceGenerationId(null, ['gen-a', 'gen-a']), 'gen-a');
  assert.equal(resolveImportSourceGenerationId('gen-a', ['', 'gen-a']), 'gen-a');
  assert.equal(resolveImportSourceGenerationId(null, ['', '']), null);
  assert.throws(() => resolveImportSourceGenerationId(null, ['gen-a', 'gen-b']), /same source generation/);
  assert.throws(() => resolveImportSourceGenerationId('gen-a', ['gen-b']), /same source generation/);
  assert.throws(() => resolveImportSourceGenerationId('gen-a', ['gen-a', 'gen-b']), /same source generation/);
  assert.throws(() => resolveImportSourceGenerationId('x'.repeat(201), []), /too long/);
});

test('local import evidence hash binds timestamps and timing so retries cannot rewrite provenance', () => {
  const evidence = {
    projectId,
    songId,
    sourceGenerationId: 'source-generation-1',
    requestJson: { request: { seed: 5 } },
    submittedRequestSha256: 'a'.repeat(64),
    receiptClaimHash: 'b'.repeat(64),
    sourceTimestamps: { submittedAt: '2026-09-24T20:00:00.000Z', completedAt: null },
    timingEvidence: [{ trackId: 'track-1', timing: { wall_ms: 1200 } }],
    sourceTrackClaims: [{ trackId: 'track-1', lyrics: 'source lyric', submittedRequestObserved: false, submittedRequest: null }],
    takes: [{ trackId: 'track-1', audioSha256: 'c'.repeat(64) }]
  };
  const original = localImportRequestHash(evidence);
  assert.equal(localImportRequestHash(structuredClone(evidence)), original);
  assert.notEqual(localImportRequestHash({ ...evidence, sourceTimestamps: { ...evidence.sourceTimestamps, submittedAt: '2026-09-24T20:01:00.000Z' } }), original);
  assert.notEqual(localImportRequestHash({ ...evidence, timingEvidence: [{ trackId: 'track-1', timing: { wall_ms: 2400 } }] }), original);
  assert.notEqual(localImportRequestHash({ ...evidence, sourceTrackClaims: [{ ...evidence.sourceTrackClaims[0], lyrics: 'edited lyric' }] }), original);
});

test('generation admission validates the supported YuE2 controls and canonical idempotency input', () => {
  const left = validateGenerationInput(sampleInput(), 'idempotency-key-0001');
  const right = validateGenerationInput(sampleInput(), 'idempotency-key-0001');
  assert.equal(left.requestHash, right.requestHash);
  assert.equal(left.request.seed, 1234);
  assert.equal(left.idempotencyKey, 'idempotency-key-0001');
  assert.throws(() => validateGenerationInput({ ...sampleInput(), request: { ...sampleInput().request, options: { ...sampleInput().request.options, typo_guidance: 1 } } }, 'idempotency-key-0001'), /Unknown YuE2 request option/);
  assert.throws(() => validateGenerationInput({ ...sampleInput(), request: { ...sampleInput().request, options: { ...sampleInput().request.options, semantic_min_tokens: 3000 } } }, 'idempotency-key-0001'), /semantic token bounds/);
  assert.throws(() => validateGenerationInput({ ...sampleInput(), request: { ...sampleInput().request, options: { ...sampleInput().request.options, cot: 'off', abc: 'X:1\nK:C\n' } } }, 'idempotency-key-0001'), /requires cot to be melody or full/);
});

test('renderer request hash binds generation id and exact request', () => {
  const input = validateGenerationInput(sampleInput(), 'idempotency-key-0001');
  const a = rendererRequest('b5ab8c5c-7b0a-45f9-900c-c26234ea8f37', input.request);
  const b = rendererRequest('B5AB8C5C-7B0A-45F9-900C-C26234EA8F37', input.request);
  const c = rendererRequest('295f266f-9921-4dd6-a294-9d5d49b65fd5', input.request);
  assert.equal(a.submitted_request_sha256, b.submitted_request_sha256);
  assert.equal(b.client_generation_id, a.client_generation_id);
  assert.notEqual(a.submitted_request_sha256, c.submitted_request_sha256);
  assert.equal(a.submitted_request_sha256, sha256Hex(JSON.stringify({ model: 'yue2-q4', client_generation_id: a.client_generation_id, request: input.request })));
});

test('WAV metadata comes from the container header and data chunk', () => {
  assert.deepEqual(wavMetadata(wavFixture()), { sampleRateHz: 48000, channels: 2, durationMs: 1 });
});

test('renderer output requires a matching receipt and WAV while preserving an optional ABC score', () => {
  const input = validateGenerationInput(sampleInput(), 'idempotency-key-0001');
  const submitted = rendererRequest('b5ab8c5c-7b0a-45f9-900c-c26234ea8f37', input.request);
  const audio = wavFixture();
  const score = Buffer.from('X:1\nT: test\nK:C\n', 'utf8');
  const receipt = {
    submitted_request_sha256: submitted.submitted_request_sha256,
    client_generation_id: submitted.client_generation_id,
    model: 'yue2-q4',
    backend: 'cuda',
    renderer_revision: 'accepted-revision',
    image_digest: 'sha256:accepted',
    server_parsed_values: {
      seed: '1234', cot_mode: 'full', guidance_scale: 1,
      num_inference_steps: 8, semantic_min_tokens: 0,
      semantic_max_tokens: 2048, abc_present: false, abc_byte_length: 0
    },
    effective_yue2_settings: {
      seed: '1234', cot_mode: 'full', guidance_scale: 1,
      num_inference_steps: 8, semantic_min_tokens: 0,
      semantic_max_tokens: 2048, abc_present: false, abc_byte_length: 0,
      semantic_sampling: { min_tokens: 0, max_tokens: 2048 }
    }
  };
  assertRendererReceipt(receipt, submitted.submitted_request_sha256, 'yue2-q4', 'accepted-revision', 'sha256:accepted', input.request, submitted.client_generation_id);
  const uppercaseReceipt = structuredClone(receipt);
  uppercaseReceipt.client_generation_id = uppercaseReceipt.client_generation_id.toUpperCase();
  assertRendererReceipt(uppercaseReceipt, submitted.submitted_request_sha256, 'yue2-q4', 'accepted-revision', 'sha256:accepted', input.request, submitted.client_generation_id);
  const result = parseRendererResponse({
    audio: audio.toString('base64'),
    audio_sha256: sha256Hex(audio),
    audio_bytes: audio.length,
    sample_rate: 48000,
    channels: 2,
    timing: { wall_ms: 1000 },
    artifacts: [
      { id: 'score', payload: score.toString('base64'), meta: { format: 'abc', truncated: 'true' } },
      { id: 'generation_receipt', payload: Buffer.from(JSON.stringify(receipt)).toString('base64'), meta: { format: 'service-road-generation-receipt+json' } }
    ]
  }, { submittedRequestSha256: submitted.submitted_request_sha256, modelId: 'yue2-q4', revision: 'accepted-revision', digest: 'sha256:accepted', request: input.request, generationId: submitted.client_generation_id });
  assert.equal(result.audioOutputs[0].bytes.length, audio.length);
  assert.equal(result.scoreBytes.toString('utf8'), score.toString('utf8'));
  assert.equal(result.generatedAbcTruncated, true);
  const untruncated = parseRendererResponse({
    audio: audio.toString('base64'),
    audio_sha256: sha256Hex(audio),
    audio_bytes: audio.length,
    sample_rate: 48000,
    channels: 2,
    artifacts: [
      { id: 'score', payload: score.toString('base64'), meta: { format: 'abc', truncated: false } },
      { id: 'generation_receipt', payload: Buffer.from(JSON.stringify(receipt)).toString('base64'), meta: { format: 'service-road-generation-receipt+json' } }
    ]
  }, { submittedRequestSha256: submitted.submitted_request_sha256, modelId: 'yue2-q4', revision: 'accepted-revision', digest: 'sha256:accepted', request: input.request, generationId: submitted.client_generation_id });
  assert.equal(untruncated.generatedAbcTruncated, false);
  const scoreless = parseRendererResponse({
    audio: audio.toString('base64'),
    audio_sha256: sha256Hex(audio),
    audio_bytes: audio.length,
    sample_rate: 48000,
    channels: 2,
    timing: { wall_ms: 1000 },
    artifacts: [
      { id: 'generation_receipt', payload: Buffer.from(JSON.stringify(receipt)).toString('base64'), meta: { format: 'service-road-generation-receipt+json' } }
    ]
  }, { submittedRequestSha256: submitted.submitted_request_sha256, modelId: 'yue2-q4', revision: 'accepted-revision', digest: 'sha256:accepted', request: input.request, generationId: submitted.client_generation_id });
  assert.equal(scoreless.scoreBytes, null);
  assert.equal(scoreless.generatedAbcTruncated, null);
  assert.equal(scoreless.audioOutputs[0].bytes.length, audio.length);
  assert.throws(() => parseRendererResponse({ audio: audio.toString('base64'), artifacts: [] }, { submittedRequestSha256: submitted.submitted_request_sha256 }), /server generation receipt/);
  assert.throws(() => parseRendererResponse({
    audio: audio.toString('base64'), audio_sha256: '0'.repeat(64),
    artifacts: [
      { id: 'score', payload: score.toString('base64'), meta: { format: 'abc' } },
      { id: 'generation_receipt', payload: Buffer.from(JSON.stringify(receipt)).toString('base64'), meta: { format: 'service-road-generation-receipt+json' } }
    ]
  }, { submittedRequestSha256: submitted.submitted_request_sha256, modelId: 'yue2-q4', request: input.request }), /SHA-256 claim/);
  const mismatched = structuredClone(receipt);
  mismatched.effective_yue2_settings.num_inference_steps = 32;
  assert.throws(() => assertRendererReceipt(mismatched, submitted.submitted_request_sha256, 'yue2-q4', 'accepted-revision', 'sha256:accepted', input.request), /differs from the submitted request/);
});
