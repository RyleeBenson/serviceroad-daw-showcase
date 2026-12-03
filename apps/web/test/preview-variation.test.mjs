import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreviewCandidateMutations,
  defaultPreviewSummary,
  defaultPreviewTreatments,
  previewCandidateDescriptionMaxLength,
  previewRequestBlockers,
  previewVariationAxes
} from '../src/lib/workspace/preview-variation.mjs';

function readyPreviewRequest(overrides = {}) {
  return {
    hasSong: true,
    planReady: true,
    hasSection: true,
    instrumentalOnly: true,
    instrumentalAllowed: true,
    sectionIntentionallyInstrumental: true,
    lyricsPresent: false,
    lyricsCodeUnits: 14,
    maxLyricsCodeUnits: 40000,
    stylePresent: true,
    styleCodeUnits: 103,
    maxStyleCodeUnits: 600,
    validTempo: true,
    allowedAxisCount: 3,
    candidateMutationsValid: true,
    busy: false,
    semanticMinTokens: 0,
    semanticMaxTokens: 448,
    maxSemanticTokens: 1024,
    guidanceScale: 1,
    inferenceSteps: 8,
    hasLinkedAbc: false,
    cot: 'off',
    ...overrides
  };
}

test('supported variation vocabulary has distinct editable defaults for every candidate', () => {
  const maps = Object.fromEntries(['A', 'B', 'C'].map((slot) => [
    slot,
    defaultPreviewTreatments(slot, previewVariationAxes)
  ]));
  const candidates = buildPreviewCandidateMutations(previewVariationAxes, maps);
  assert.deepEqual(Object.keys(candidates.A.changes), previewVariationAxes);
  assert.equal(new Set(['A', 'B', 'C'].map((slot) => JSON.stringify(candidates[slot].changes))).size, 3);
  for (const slot of ['A', 'B', 'C']) {
    assert.ok(candidates[slot].description.length > 0);
    assert.ok(candidates[slot].description.length <= previewCandidateDescriptionMaxLength);
    for (const axis of previewVariationAxes) assert.ok(candidates[slot].changes[axis].trim());
  }
});

test('candidate maps keep each axis treatment specific and trim submitted values', () => {
  const axes = ['groove', 'texture'];
  const candidates = buildPreviewCandidateMutations(axes, {
    A: { groove: ' A pulse ', texture: ' A space ' },
    B: { groove: ' B pulse ', texture: ' B space ' },
    C: { groove: ' C pulse ', texture: ' C space ' }
  });
  assert.deepEqual(candidates.B.changes, { groove: 'B pulse', texture: 'B space' });
  assert.equal(candidates.C.description, defaultPreviewSummary('C'));
  assert.equal(candidates.C.changes.groove, 'C pulse');
  assert.equal(candidates.C.changes.texture, 'C space');
});

test('all non-lyric UI axes retain distinct complete maps and bounded candidate summaries', () => {
  const axes = previewVariationAxes.filter((axis) => !/lyric/i.test(axis));
  const maps = Object.fromEntries(['A', 'B', 'C'].map((slot) => [slot, defaultPreviewTreatments(slot, axes)]));
  const candidates = buildPreviewCandidateMutations(axes, maps);
  const descriptions = ['A', 'B', 'C'].map((slot) => candidates[slot].description);
  assert.equal(new Set(descriptions).size, 3);
  for (const slot of ['A', 'B', 'C']) {
    assert.ok(candidates[slot].description.length <= 240);
    assert.deepEqual(Object.keys(candidates[slot].changes), axes);
  }
  assert.equal(axes.length, 10);
});

test('builder rejects empty axes, missing or empty treatments, and identical candidate maps', () => {
  assert.throws(() => buildPreviewCandidateMutations([], {}), /at least one/i);
  assert.throws(() => buildPreviewCandidateMutations(['groove'], {
    A: { groove: 'A' }, B: {}, C: { groove: 'C' }
  }), /Preview B needs a non-empty treatment/);
  assert.throws(() => buildPreviewCandidateMutations(['groove'], {
    A: { groove: ' ' }, B: { groove: 'B' }, C: { groove: 'C' }
  }), /Preview A needs a non-empty treatment/);
  assert.throws(() => buildPreviewCandidateMutations(['groove'], {
    A: { groove: 'same' }, B: { groove: 'same' }, C: { groove: 'different' }
  }), /distinct complete treatment maps/);
  assert.throws(() => buildPreviewCandidateMutations(['groove'], {
    A: { groove: 'A' }, B: { groove: 'B' }, C: { groove: 'C' }
  }, { A: 'ok', B: ' ', C: 'ok' }), /Preview B needs a non-empty candidate summary/);
  assert.throws(() => buildPreviewCandidateMutations(['groove'], {
    A: { groove: 'A' }, B: { groove: 'B' }, C: { groove: 'C' }
  }, { A: 'x'.repeat(241), B: 'ok', C: 'ok' }), /exceeds 240 characters/);
});

test('default builder rejects unknown candidate slots', () => {
  assert.throws(() => defaultPreviewTreatments('D', ['groove']), /Unknown Preview slot/);
});

test('Preview readiness accepts an explicitly instrumental, bounded A/B/C request', () => {
  assert.deepEqual(previewRequestBlockers(readyPreviewRequest()), []);
});

test('Preview readiness names the exact conditions that keep submission disabled', () => {
  const blockers = previewRequestBlockers(readyPreviewRequest({
    instrumentalOnly: false,
    lyricsPresent: false,
    stylePresent: false,
    allowedAxisCount: 0,
    candidateMutationsValid: false,
    busy: true,
    guidanceScale: 0,
    inferenceSteps: 101,
    hasLinkedAbc: true,
    cot: 'off'
  }));
  assert.ok(blockers.some((item) => /exact lyrics or select Instrumental only/i.test(item)));
  assert.ok(blockers.some((item) => /style direction/i.test(item)));
  assert.ok(blockers.some((item) => /variation axis/i.test(item)));
  assert.ok(blockers.some((item) => /distinct treatments/i.test(item)));
  assert.ok(blockers.some((item) => /current Preview read/i.test(item)));
  assert.ok(blockers.some((item) => /guidance/i.test(item)));
  assert.ok(blockers.some((item) => /NAR step count/i.test(item)));
  assert.ok(blockers.some((item) => /COT/i.test(item)));
});
