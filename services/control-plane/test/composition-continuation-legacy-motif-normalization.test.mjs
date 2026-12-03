import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { buildLegacyMotifOccurrenceNormalizationProof, normalizeLegacyMotifOccurrenceIds } from '../src/composition-continuation-legacy-motif-normalization.mjs';

const beat = (n, d = 1) => ({ n, d });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));

function fixture() {
  return {
    schemaVersion: 1,
    runId: 'source-run',
    planRevisionId: 'source-revision',
    planSha256: 'source-plan-hash',
    occurrenceId: 'chorus_1',
    voices: [{ id: 'chorus_1:lead', partId: 'lead', name: 'Lead', kind: 'pitched' }],
    events: [{ id: 'chorus_1:hook-1', occurrenceId: 'chorus_1', partId: 'lead', voiceId: 'chorus_1:lead',
      startBeat: beat(0), durationBeats: beat(1), kind: 'note', midi: 72 }],
    motifs: [
      { occurrenceId: 'chorus_1', motifId: 'signal_hook', startBeat: beat(0), durationBeats: beat(1), relation: 'introduce', eventIds: ['chorus_1:hook-1'] },
      { motifId: 'signal_hook', startBeat: beat(8), durationBeats: beat(1), relation: 'repeat', eventIds: ['chorus_1:hook-1'] },
      { motifId: 'signal_hook', startBeat: beat(24), durationBeats: beat(1), relation: 'repeat', eventIds: ['chorus_1:hook-1'] }
    ],
    harmony: [],
    grooveMap: []
  };
}

test('accepts only the addition of enclosing occurrenceId to legacy motif placements', () => {
  const rawUnit = fixture();
  const original = clone(rawUnit);
  const canonicalUnit = clone(rawUnit);
  canonicalUnit.motifs[1].occurrenceId = 'chorus_1';
  canonicalUnit.motifs[2].occurrenceId = 'chorus_1';

  const result = normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit, occurrenceId: 'chorus_1' });

  assert.equal(result.changed, true);
  assert.deepEqual(result.addedPlacementIndexes, [1, 2]);
  assert.deepEqual(result.unit, canonicalUnit);
  assert.notEqual(result.originalUnitSha256, result.canonicalUnitSha256);
  assert.deepEqual(rawUnit, original, 'the raw saved unit remains unchanged');
});

test('retains an already canonical unit byte-for-byte as a no-op', () => {
  const rawUnit = fixture();
  rawUnit.motifs.forEach(placement => { placement.occurrenceId = 'chorus_1'; });

  const result = normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit: clone(rawUnit), occurrenceId: 'chorus_1' });

  assert.equal(result.changed, false);
  assert.deepEqual(result.addedPlacementIndexes, []);
  assert.deepEqual(result.unit, rawUnit);
  assert.equal(result.originalUnitSha256, result.canonicalUnitSha256);
});

test('rejects validator changes to event data, placement values, or unrelated fields', () => {
  const rawUnit = fixture();
  const changedEvent = clone(rawUnit);
  changedEvent.events[0].midi = 73;
  changedEvent.motifs[1].occurrenceId = 'chorus_1';
  changedEvent.motifs[2].occurrenceId = 'chorus_1';
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit: changedEvent, occurrenceId: 'chorus_1' }), /beyond adding its enclosing occurrenceId|beyond omitted motif placement occurrenceIds/);

  const changedRelation = clone(rawUnit);
  changedRelation.motifs[1].relation = 'develop';
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit: changedRelation, occurrenceId: 'chorus_1' }), /beyond adding its enclosing occurrenceId/);

  const extraField = { ...clone(rawUnit), unexpected: true };
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit: extraField, occurrenceId: 'chorus_1' }), /unit-level fields/);
});

test('rejects conflicting present occurrence IDs and mismatched enclosing identity', () => {
  const rawUnit = fixture();
  rawUnit.motifs[1].occurrenceId = 'verse_1';
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit: clone(rawUnit), occurrenceId: 'chorus_1' }), /changed existing motif placement/);

  const mismatched = fixture();
  mismatched.occurrenceId = 'verse_1';
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit: mismatched, canonicalUnit: clone(mismatched), occurrenceId: 'chorus_1' }), /match the requested occurrence identity/);
});

test('rejects a missing motif identity if the validator does not fill exactly the expected occurrence', () => {
  const rawUnit = fixture();
  const canonicalUnit = clone(rawUnit);
  canonicalUnit.motifs[1].occurrenceId = 'verse_1';
  assert.throws(() => normalizeLegacyMotifOccurrenceIds({ rawUnit, canonicalUnit, occurrenceId: 'chorus_1' }), /beyond adding its enclosing occurrenceId/);
});

test('normalization sidecar binds the untouched source state and every raw/canonical unit hash', () => {
  const firstRaw = fixture();
  const secondRaw = { ...fixture(), occurrenceId: 'verse_1' };
  secondRaw.motifs = secondRaw.motifs.map(placement => ({ ...placement, occurrenceId: 'verse_1' }));
  const firstCanonical = clone(firstRaw);
  firstCanonical.motifs[1].occurrenceId = 'chorus_1';
  firstCanonical.motifs[2].occurrenceId = 'chorus_1';
  const results = [
    normalizeLegacyMotifOccurrenceIds({ rawUnit: firstRaw, canonicalUnit: firstCanonical, occurrenceId: 'chorus_1' }),
    normalizeLegacyMotifOccurrenceIds({ rawUnit: secondRaw, canonicalUnit: clone(secondRaw), occurrenceId: 'verse_1' })
  ];
  const proof = buildLegacyMotifOccurrenceNormalizationProof({
    sourceRunId: 'source-run',
    sourceRunStateSha256: 'a'.repeat(64),
    rawUnits: [firstRaw, secondRaw],
    normalizationResults: results
  });

  assert.equal(proof.kind, 'legacy_motif_placement_occurrence_id_backfill');
  assert.equal(proof.sourceRunStateSha256, 'a'.repeat(64));
  assert.equal(proof.rawUnitsSha256, hash([firstRaw, secondRaw]));
  assert.equal(proof.canonicalUnitsSha256, hash(results.map(result => result.unit)));
  assert.deepEqual(proof.units.map(unit => unit.unitIndex), [0, 1]);
  assert.deepEqual(proof.units[0].addedPlacementIndexes, [1, 2]);
  assert.deepEqual(proof.units[1].addedPlacementIndexes, []);
  assert.notEqual(proof.units[0].originalUnitSha256, proof.units[0].canonicalUnitSha256);
  assert.equal(proof.units[1].originalUnitSha256, proof.units[1].canonicalUnitSha256);
  assert.equal(proof.proofSha256.length, 64);
});
