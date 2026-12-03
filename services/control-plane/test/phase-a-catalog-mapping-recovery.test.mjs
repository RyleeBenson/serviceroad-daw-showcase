import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverCatalogMappingReceipt } from '../src/phase-a-catalog-mapping-recovery.mjs';

const mappingHash = 'a'.repeat(64);
const sourceHash = 'b'.repeat(64);
const otherMappingHash = 'c'.repeat(64);
const otherSourceHash = 'd'.repeat(64);
const pins = () => ({ mappingRequestSha256: mappingHash, sourceReviewRequestSha256: sourceHash });
const sourceEvidence = (requestSha256 = sourceHash) => ({ requestSha256, status: 'completed', output: [{ content: [{ type: 'output_text', text: 'source review' }] }] });
const mappingEvidence = (requestSha256 = mappingHash, extra = {}) => ({
  requestSha256,
  status: 'completed',
  httpStatus: 200,
  requestedModel: 'gpt-6-luna',
  reasoningEffort: 'max',
  output: [{ type: 'message', status: 'completed', content: [
    { type: 'output_text', text: '{"assignments":[' },
    { type: 'output_text', text: '{"assessmentPosition":0,"criterionIndex":1}]}' }
  ] }],
  ...extra
});
const failure = (evidence, reviewRepairEvidence) => ({ evidence, reviewRepairEvidence });

test('recovers the latest exact pinned completed mapping from retained output text without mutating evidence', () => {
  const preparedRepair = pins();
  const source = sourceEvidence();
  const older = mappingEvidence(mappingHash, { output: [{ content: [{ type: 'output_text', text: '{"old":true}' }] }] });
  const latest = mappingEvidence(mappingHash, { value: { shouldNotBeUsed: true } });
  const failures = [
    failure(sourceEvidence(otherSourceHash), mappingEvidence()),
    failure(sourceEvidence(), mappingEvidence(otherMappingHash)),
    failure(sourceEvidence(), { ...mappingEvidence(), completedAt: undefined }),
    failure(sourceEvidence(), older),
    failure(sourceEvidence(), latest)
  ];
  const before = structuredClone({ preparedRepair, source, failures });

  const recovered = recoverCatalogMappingReceipt({ preparedRepair, sourceReviewEvidence: source, failures });

  assert.deepEqual(recovered, {
    mappingRequestSha256: mappingHash,
    sourceReviewRequestSha256: sourceHash,
    response: {
      value: { assignments: [{ assessmentPosition: 0, criterionIndex: 1 }] },
      evidence: latest
    }
  });
  assert.deepEqual({ preparedRepair, source, failures }, before, 'recovery must not mutate prepared pins, source, or failure receipts');
  assert.notEqual(recovered.response.evidence, latest, 'return an isolated evidence copy for downstream validation');
});

test('returns null when there is no matching completed HTTP 200 receipt', () => {
  const preparedRepair = pins();
  const source = sourceEvidence();
  const candidates = [
    failure(sourceEvidence(otherSourceHash), mappingEvidence()),
    failure(sourceEvidence(), mappingEvidence(otherMappingHash)),
    failure(sourceEvidence(), mappingEvidence(mappingHash, { status: 'failed' })),
    failure(sourceEvidence(), mappingEvidence(mappingHash, { httpStatus: 503 })),
    { evidence: sourceEvidence(), reviewRepairEvidence: null },
    failure(sourceEvidence(), { ...mappingEvidence(), requestSha256: undefined })
  ];
  for (const item of candidates) {
    assert.equal(recoverCatalogMappingReceipt({ preparedRepair, sourceReviewEvidence: source, failures: [item] }), null);
  }
  assert.equal(recoverCatalogMappingReceipt({ preparedRepair, sourceReviewEvidence: source, failures: [] }), null);
});

test('does not reuse a prepared mapping whose source review pin is stale', () => {
  assert.equal(recoverCatalogMappingReceipt({
    preparedRepair: pins(),
    sourceReviewEvidence: sourceEvidence(otherSourceHash),
    failures: [failure(sourceEvidence(), mappingEvidence())]
  }), null);
});

test('rejects malformed JSON in the latest exact matching completed receipt', () => {
  const malformed = mappingEvidence(mappingHash, {
    output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: '{not json' }] }]
  });
  assert.throws(() => recoverCatalogMappingReceipt({
    preparedRepair: pins(),
    sourceReviewEvidence: sourceEvidence(),
    failures: [
      failure(sourceEvidence(), mappingEvidence(mappingHash, { output: [{ content: [{ type: 'output_text', text: '{"older":true}' }] }] })),
      failure(sourceEvidence(), malformed)
    ]
  }), /malformed output_text JSON/);
});

test('validates request hash pins before searching failures', () => {
  assert.throws(() => recoverCatalogMappingReceipt({
    preparedRepair: { ...pins(), mappingRequestSha256: 'not-a-hash' },
    sourceReviewEvidence: sourceEvidence(),
    failures: []
  }), /mapping request pin/);
  assert.throws(() => recoverCatalogMappingReceipt({
    preparedRepair: pins(),
    sourceReviewEvidence: sourceEvidence('not-a-hash'),
    failures: []
  }), /source review evidence request hash/);
});
