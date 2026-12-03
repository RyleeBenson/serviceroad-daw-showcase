import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRendererCapabilities, assessRendererOutcomeEvidence, RENDERER_CAPABILITY_POLICY } from '../src/renderer-snapshot.mjs';

test('renderer capability preflight separates Service Road budgets from source evidence', () => {
  const request = {
    lyrics: 'Exact lyric text',
    seed: 42,
    options: {
      style: 'Industrial metal',
      cot: 'full',
      guidance_scale: 1,
      num_inference_steps: 8,
      semantic_min_tokens: 0,
      semantic_max_tokens: 2048
    }
  };
  const report = assessRendererCapabilities(request, { targetDurationSeconds: 206.35 });

  assert.deepEqual(report.transport.envelopeFields, [
    'model', 'client_generation_id', 'request', 'submitted_request_sha256', 'submitted_abc_sha256?'
  ]);
  assert.equal(report.applicationLimits.compiledStyleMaxUtf16CodeUnits, 1000);
  assert.equal(report.applicationLimits.generationSemanticMaxTokens, 32768);
  assert.equal(report.applicationLimits.commitPanelSemanticMaxTokens, 32768);
  assert.equal(report.rendererEvidence.contextTokens, 24576);
  assert.equal(report.submittedSettings.semanticMaxTokens, 2048);
  assert.ok(report.textBudget.lyrics.estimatedTokens > 0);
  assert.ok(report.textBudget.style.estimatedTokens > 0);
  assert.equal(report.textBudget.abc.present, false);
  assert.equal(report.outputBudget.estimatedAbcPlannerReserveTokens, 4096);
  assert.equal(report.outputBudget.nominalMaxAudioSeconds, 81.92);
  assert.equal(report.outputBudget.targetDurationSeconds, 206.35);
  assert.equal(report.outputBudget.requiredSemanticTokensForTarget, 5159);
  assert.equal(report.outputBudget.nominalAllowanceCoversTarget, false);
  assert.equal(report.limitations.find(item => item.code === 'duration_exceeds_output_allowance')?.classification, 'unsupported');
  assert.equal(report.requirements.find(item => item.id === 'source-audio-conditioning')?.classification, 'unsupported');
  assert.equal(report.requirements.find(item => item.id === 'section-directions-and-locks')?.classification, 'advisory');
  assert.equal(report.requirements.find(item => item.id === 'musical-completion')?.classification, 'deferred');
  assert.equal(RENDERER_CAPABILITY_POLICY.renderer.contextTokens, 24576);
});

test('explicit ABC is measured without inventing a request byte cap or planner reserve', () => {
  const request = {
    lyrics: 'A line',
    seed: 7,
    options: {
      style: 'Short style',
      cot: 'melody',
      guidance_scale: 1,
      num_inference_steps: 8,
      semantic_min_tokens: 0,
      semantic_max_tokens: 512,
      abc: 'X:1\nT:Short\nK:C\nC D E F |'
    }
  };
  const report = assessRendererCapabilities(request);
  assert.equal(report.textBudget.abc.present, true);
  assert.equal(report.textBudget.abc.genericRequestByteLimit, null);
  assert.equal(report.outputBudget.estimatedAbcPlannerReserveTokens, 0);
  assert.equal(report.requirements.find(item => item.id === 'abc')?.classification, 'conditioned');
});

test('renderer outcome evidence preserves unknown values and separates success from completion', () => {
  const unknown = assessRendererOutcomeEvidence();
  assert.equal(unknown.jobExecutionSucceeded, null);
  assert.equal(unknown.audioReturned, null);
  assert.equal(unknown.audioOutputCount, null);
  assert.equal(unknown.generatedAbcTruncated, null);
  assert.equal(unknown.semanticTruncated, null);
  assert.equal(unknown.musicalCompletion, 'unavailable');

  const observed = assessRendererOutcomeEvidence({
    jobStatus: 'succeeded',
    audioOutputCount: 1,
    audioDurationMs: 81900,
    generatedAbcTruncated: true,
    semanticTruncated: null
  });
  assert.equal(observed.jobExecutionSucceeded, true);
  assert.equal(observed.audioReturned, true);
  assert.equal(observed.audioDurationMs, 81900);
  assert.equal(observed.generatedAbcTruncated, true);
  assert.equal(observed.semanticTruncated, null);
  assert.equal(observed.musicalCompletion, 'unavailable');
});

test('rational duration uses exact integer frame ceiling rather than floating point boundary rounding', () => {
  const report = assessRendererCapabilities({ lyrics: 'Exact', options: { semantic_max_tokens: 2048 } }, { targetDurationSeconds: 2048 / 25, targetDurationRational: { n: 2048, d: 25 } });
  assert.equal(report.outputBudget.requiredSemanticTokensForTarget, 2048);
  assert.equal(report.outputBudget.nominalAllowanceCoversTarget, true);
});
