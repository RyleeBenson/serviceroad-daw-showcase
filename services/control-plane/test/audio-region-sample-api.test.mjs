import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/domain.mjs';
import { resolveAudioRegionPatch, validateRegionInput } from '../src/audio-api.mjs';

const sourceAssetId = '33333333-3333-4333-8333-333333333333';

function regionInput(overrides = {}) {
  return {
    sourceAssetId,
    startSample: 120,
    endSample: 4800,
    sampleRateHz: 48000,
    label: 'Test sample',
    intent: 'literal_sample',
    ...overrides
  };
}

function assertHttpError(action, code) {
  assert.throws(action, error => error instanceof HttpError && error.code === code);
}

test('literal sample metadata validates and legacy literal sample inputs default to unclassified', () => {
  const legacy = validateRegionInput(regionInput());
  assert.equal(legacy.sampleType, null);
  assert.equal(legacy.tempoBpm, null);
  assert.equal(legacy.musicalKey, null);

  const declared = validateRegionInput(regionInput({ sampleType: 'loop', tempoBpm: 96.5, musicalKey: '  F#m  ' }));
  assert.equal(declared.sampleType, 'loop');
  assert.equal(declared.tempoBpm, 96.5);
  assert.equal(declared.musicalKey, 'F#m');
});

test('sample metadata cannot be attached to Flip or Inspiration regions', () => {
  for (const intent of ['flip', 'inspiration']) {
    const inspirationRole = intent === 'inspiration' ? 'general' : undefined;
    assertHttpError(() => validateRegionInput(regionInput({ intent, inspirationRole, sampleType: 'one_shot' })), 'invalid_sample_metadata');
    assertHttpError(() => validateRegionInput(regionInput({ intent, inspirationRole, tempoBpm: 120 })), 'invalid_sample_metadata');
    assertHttpError(() => validateRegionInput(regionInput({ intent, inspirationRole, musicalKey: 'C minor' })), 'invalid_sample_metadata');
  }
});

test('sample type, BPM, and owner-entered key labels reject unsupported values', () => {
  assertHttpError(() => validateRegionInput(regionInput({ sampleType: 'phrase' })), 'invalid_sample_type');
  for (const tempoBpm of [0, 1000, 12.345, '120']) {
    assertHttpError(() => validateRegionInput(regionInput({ tempoBpm })), 'invalid_sample_tempo');
  }
  assertHttpError(() => validateRegionInput(regionInput({ musicalKey: 'K'.repeat(33) })), 'invalid_sample_key');
  assertHttpError(() => validateRegionInput(regionInput({ musicalKey: 'C\nminor' })), 'invalid_sample_key');
  assertHttpError(() => validateRegionInput(regionInput({ musicalKey: 7 })), 'invalid_sample_key');
});

test('metadata-only region patches retain the original source and exact sample range', () => {
  const current = {
    ...regionInput({ sampleType: 'one_shot', tempoBpm: 120, musicalKey: 'D minor' }),
    id: '44444444-4444-4444-8444-444444444444',
    sectionInstanceId: null,
    planRevisionId: null
  };
  const updated = resolveAudioRegionPatch(current, { tempoBpm: 123.25, musicalKey: 'C# minor' });
  assert.deepEqual([updated.sourceAssetId, updated.startSample, updated.endSample, updated.sampleRateHz],
    [sourceAssetId, 120, 4800, 48000]);
  assert.equal(updated.sampleType, 'one_shot');
  assert.equal(updated.tempoBpm, 123.25);
  assert.equal(updated.musicalKey, 'C# minor');
});

test('changing a literal sample to Flip or Inspiration clears sample metadata', () => {
  const current = {
    ...regionInput({ sampleType: 'loop', tempoBpm: 96, musicalKey: 'F#m' }),
    id: '44444444-4444-4444-8444-444444444444',
    sectionInstanceId: null,
    planRevisionId: null,
    inspirationRole: null
  };
  for (const [intent, extra] of [['flip', {}], ['inspiration', { inspirationRole: 'general' }]]) {
    const updated = resolveAudioRegionPatch(current, { intent, ...extra });
    assert.equal(updated.sampleType, null);
    assert.equal(updated.tempoBpm, null);
    assert.equal(updated.musicalKey, null);
    assert.deepEqual([updated.sourceAssetId, updated.startSample, updated.endSample], [sourceAssetId, 120, 4800]);
  }
  assertHttpError(() => resolveAudioRegionPatch(current, { intent: 'flip', sampleType: 'loop' }), 'invalid_sample_metadata');
  assertHttpError(() => resolveAudioRegionPatch(current, { futureField: true }), 'unsupported_option');
});
