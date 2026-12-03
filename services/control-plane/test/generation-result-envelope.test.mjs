import test from 'node:test';
import assert from 'node:assert/strict';
import { generationResultEnvelope, splitGenerationResultEnvelope } from '../src/repository.mjs';

test('stored generation outcome evidence remains separate from the raw renderer receipt', () => {
  const rendererReceipt = {
    renderer_revision: 'test-revision',
    effective_yue2_settings: { semantic_max_tokens: 2048 }
  };
  const outcomeEvidence = {
    jobExecutionSucceeded: true,
    audioReturned: true,
    generatedAbcTruncated: false,
    semanticTruncated: null,
    musicalCompletion: 'unavailable'
  };

  const restored = splitGenerationResultEnvelope(generationResultEnvelope(rendererReceipt, outcomeEvidence));
  assert.deepEqual(restored, { effectiveReceipt: rendererReceipt, outcomeEvidence });
  assert.deepEqual(restored.effectiveReceipt, rendererReceipt);
});

test('legacy and imported receipts retain their existing effectiveReceipt shape', () => {
  const rendererReceipt = { renderer_revision: 'legacy-revision', imported: true };
  assert.deepEqual(splitGenerationResultEnvelope(rendererReceipt), {
    effectiveReceipt: rendererReceipt,
    outcomeEvidence: null
  });
  assert.deepEqual(splitGenerationResultEnvelope(null), {
    effectiveReceipt: null,
    outcomeEvidence: null
  });
});
