import test from 'node:test';
import assert from 'node:assert/strict';
import { reorderCompositionUnitEntryVoiceV3 } from '../src/composition-entry-voice.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = n => ({ n, d: 1 });
const voice = (occurrenceId, suffix, partId, name, kind = 'pitched') => ({
  id: `${occurrenceId}:${suffix}`, partId, name, kind
});

function unitFixture({ order = ['vocal', 'piano', 'guitar'] } = {}) {
  const declarations = {
    vocal: voice('break', 'lead', 'voice', 'Lead vocal', 'vocal'),
    piano: voice('break', 'piano-figure', 'piano', 'Piano figure'),
    guitar: voice('break', 'guitar-pick', 'guitar', 'Picked guitar')
  };
  return {
    schemaVersion: 1,
    runId: 'run-1',
    occurrenceId: 'break',
    voices: order.map(key => declarations[key]),
    events: [
      { id: 'break:entry', partId: 'piano', voiceId: 'break:piano-figure', startBeat: beat(0), durationBeats: { n: 1, d: 2 }, kind: 'note', midi: 67, motifId: 'city_step' },
      { id: 'break:lead-rest', partId: 'voice', voiceId: 'break:lead', startBeat: beat(0), durationBeats: beat(8), kind: 'rest' },
      { id: 'break:piano-next', partId: 'piano', voiceId: 'break:piano-figure', startBeat: { n: 1, d: 2 }, durationBeats: { n: 1, d: 2 }, kind: 'note', midi: 71, motifId: 'city_step' }
    ],
    harmony: [{ id: 'break:harmony-1', startBeat: beat(0), durationBeats: beat(3), symbol: 'Cadd9' }],
    motifs: [{ motifId: 'city_step', startBeat: beat(0), durationBeats: beat(3), relation: 'introduce', eventIds: ['break:entry', 'break:piano-next'] }],
    grooveMap: [{ startBeat: beat(0), subdivisionBeats: { n: 1, d: 2 }, longShortRatio: beat(1) }]
  };
}

test('reorders only existing voice declarations to put the exact entry voice first', () => {
  const unit = unitFixture();
  const original = structuredClone(unit);
  const result = reorderCompositionUnitEntryVoiceV3(unit);

  assert.equal(result.audit.changed, true);
  assert.deepEqual(result.unit.voices.map(item => item.id), ['break:piano-figure', 'break:lead', 'break:guitar-pick']);
  assert.deepEqual(result.unit.events, original.events);
  assert.deepEqual(result.unit.harmony, original.harmony);
  assert.deepEqual(result.unit.motifs, original.motifs);
  assert.deepEqual(result.unit.grooveMap, original.grooveMap);
  assert.deepEqual(unit, original, 'the source unit remains unchanged');
  assert.equal(result.audit.originalSha256, sha256Hex(stableJson(original)));
  assert.equal(result.audit.resultSha256, sha256Hex(stableJson(result.unit)));
  assert.notEqual(result.audit.originalSha256, result.audit.resultSha256);
  assert.equal(result.audit.occurrenceId, 'break');
  assert.equal(result.audit.entryEventId, 'break:entry');
  assert.equal(result.audit.leadingVoiceId, 'break:piano-figure');
});

test('returns an unchanged input by identity when the entry voice is already leading', () => {
  const unit = unitFixture({ order: ['piano', 'vocal', 'guitar'] });
  const result = reorderCompositionUnitEntryVoiceV3(unit);

  assert.equal(result.unit, unit);
  assert.equal(result.audit.changed, false);
  assert.equal(result.audit.originalSha256, result.audit.resultSha256);
  assert.equal(result.audit.originalSha256, sha256Hex(stableJson(unit)));
});

test('locates the unique exact entry without changing the event array order', () => {
  const wrongId = unitFixture();
  wrongId.events[0].id = 'break:lead-rest';
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(wrongId), /exact occurrenceId:entry/);

  const laterEntry = unitFixture();
  [laterEntry.events[0], laterEntry.events[1]] = [laterEntry.events[1], laterEntry.events[0]];
  const originalEvents = structuredClone(laterEntry.events);
  const result = reorderCompositionUnitEntryVoiceV3(laterEntry);
  assert.equal(result.audit.changed, true);
  assert.deepEqual(result.unit.events, originalEvents, 'voice ordering does not reorder events');

  const duplicateEntry = unitFixture();
  duplicateEntry.events.push(structuredClone(duplicateEntry.events[0]));
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(duplicateEntry), /exactly one exact occurrenceId:entry/);

  const displaced = unitFixture();
  displaced.events[0].startBeat = { n: 1, d: 2 };
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(displaced), /canonical rational beat zero/);

  const noncanonicalZero = unitFixture();
  noncanonicalZero.events[0].startBeat = { n: 0, d: 2 };
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(noncanonicalZero), /canonical rational beat zero/);
});

test('fails closed when entry voice declarations are missing, mismatched, or duplicated', () => {
  const missing = unitFixture();
  missing.voices = missing.voices.filter(item => item.id !== 'break:piano-figure');
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(missing), /entry voice .* is not declared/);

  const wrongPart = unitFixture();
  wrongPart.voices.find(item => item.id === 'break:piano-figure').partId = 'guitar';
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(wrongPart), /partId does not match/);

  const duplicate = unitFixture();
  duplicate.voices.push(structuredClone(duplicate.voices[1]));
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(duplicate), /declared more than once/);

  const invalidNamespace = unitFixture();
  invalidNamespace.voices[1].id = 'piano-figure';
  invalidNamespace.events[0].voiceId = 'piano-figure';
  assert.throws(() => reorderCompositionUnitEntryVoiceV3(invalidNamespace), /must be namespaced/);
});
