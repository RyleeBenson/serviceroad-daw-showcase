import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { expandCompositionPatterns, normalizeCompositionUnitRationals } from '../src/composition-patterns.mjs';
import { validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionUnitContext } from '../src/composition-unit-context.mjs';

const beat = (n, d = 1) => ({ n, d });

function fixture({ patternId = 'ending:loop', repetitions = 7, patternStart = beat(1), patternDuration = beat(1) } = {}) {
  const planDocument = {
    schemaVersion: 2,
    musicalPlan: {
      style: 'percussion',
      brief: 'A short, fully authored percussion line.',
      parts: [{ id: 'drums', name: 'Drums', role: 'Unpitched kit', kind: 'percussion', required: true }],
      occurrences: [{
        id: 'ending', name: 'Ending', startBeat: beat(0), durationBeats: beat(8),
        requiredPartIds: ['drums'], recurringIdeaIds: [], harmonicIntent: '', transitionIntent: ''
      }],
      tempoMap: [{ atBeat: beat(0), bpm: 116 }],
      meterMap: [{ atBeat: beat(0), numerator: 4, denominator: 4 }],
      motifs: [],
      lyrics: [],
      ending: { occurrenceId: 'ending', intent: 'Stop cleanly after the final hit.' },
      openChoices: []
    }
  };
  const runId = 'run-context-1';
  const planRevisionId = 'revision-context-1';
  const planSha256 = sha256Hex(stableJson(planDocument));
  const voiceId = 'ending:voice:drums';
  const rawOutput = {
    schemaVersion: 1,
    runId,
    planRevisionId,
    planSha256,
    occurrenceId: 'ending',
    voices: [{ id: voiceId, partId: 'drums', name: 'Kit', kind: 'percussion' }],
    events: [{
      id: 'ending:entry', partId: 'drums', voiceId, startBeat: beat(0), durationBeats: beat(1),
      kind: 'percussion', hitName: 'kick'
    }],
    patterns: [{
      id: patternId,
      repeatEveryBeats: beat(2, 2),
      repetitions,
      events: [{
        id: 'hit', partId: 'drums', voiceId, startBeat: patternStart, durationBeats: patternDuration,
        kind: 'percussion', hitName: 'kick'
      }]
    }],
    harmony: [],
    motifs: [],
    grooveMap: [],
    ending: { intent: 'Stop cleanly after the final hit.', eventIds: [`${patternId}:r${repetitions - 1}:hit`] }
  };
  const validationContext = { planDocument, planRevisionId, planSha256, runId, occurrenceId: 'ending' };
  const retainedUnit = validateCompositionUnitV3(
    expandCompositionPatterns(normalizeCompositionUnitRationals(rawOutput)),
    validationContext
  );
  return { rawOutput, retainedUnit, validationContext };
}

test('uses smaller pattern form only when normalized expansion hashes to the retained unit', () => {
  const { rawOutput, retainedUnit, validationContext } = fixture();
  const beforeRaw = structuredClone(rawOutput);
  const beforeRetained = structuredClone(retainedUnit);

  const { unit, proof } = buildCompositionUnitContext({ retainedUnit, rawOutput, validationContext });

  assert.equal(proof.encoding, 'provider_patterns');
  assert.equal(proof.retainedUnitSha256, sha256Hex(stableJson(retainedUnit)));
  assert.equal(proof.rawOutputSha256, sha256Hex(stableJson(rawOutput)));
  assert.equal(proof.rawCanonicalSha256, proof.retainedUnitSha256);
  assert.ok(proof.rawJsonBytes < proof.retainedJsonBytes);
  assert.equal(proof.savedBytes, proof.retainedJsonBytes - proof.rawJsonBytes);
  assert.equal(unit.patterns.length, 1);
  assert.deepEqual(
    validateCompositionUnitV3(expandCompositionPatterns(unit), validationContext),
    retainedUnit
  );
  assert.deepEqual(rawOutput, beforeRaw, 'normalizing provider output does not mutate the immutable receipt value');
  assert.deepEqual(retainedUnit, beforeRetained, 'context construction does not mutate the saved unit');
  assert.equal(Object.hasOwn(proof, 'evidence'), false, 'the proof does not copy provider audit evidence');
});

test('canonicalizes raw entry voice metadata before comparing patterns while preserving events and the original receipt hash', () => {
  const { rawOutput, validationContext } = fixture();
  const wrongOrder = structuredClone(rawOutput);
  const secondaryVoice = { id: 'ending:voice:sparse-lane', partId: 'drums', name: 'Sparse lane', kind: 'percussion' };
  wrongOrder.voices.unshift(secondaryVoice);
  wrongOrder.events.push({
    id: 'ending:sparse-lane-rest', partId: 'drums', voiceId: secondaryVoice.id,
    startBeat: beat(0), durationBeats: beat(8), kind: 'rest'
  });
  const sourceEvents = structuredClone(wrongOrder.events);
  const canonicalOrder = structuredClone(wrongOrder);
  canonicalOrder.voices = [canonicalOrder.voices[1], canonicalOrder.voices[0]];
  const retainedUnit = validateCompositionUnitV3(
    expandCompositionPatterns(normalizeCompositionUnitRationals(canonicalOrder)),
    validationContext
  );

  const result = buildCompositionUnitContext({ retainedUnit, rawOutput: wrongOrder, validationContext });

  assert.equal(result.proof.encoding, 'provider_patterns');
  assert.equal(result.proof.rawOutputSha256, sha256Hex(stableJson(wrongOrder)), 'the receipt hash pins the original unmodified provider value');
  assert.equal(result.proof.rawCanonicalSha256, result.proof.retainedUnitSha256);
  assert.equal(result.proof.entryVoiceCompilation.changed, true);
  assert.equal(result.proof.entryVoiceCompilation.leadingVoiceId, 'ending:voice:drums');
  assert.notEqual(result.proof.entryVoiceCompilation.originalSha256, result.proof.entryVoiceCompilation.resultSha256);
  assert.deepEqual(result.unit.events, sourceEvents, 'metadata ordering does not reorder, retime, or rewrite events');
  assert.equal(result.unit.voices[0].id, 'ending:voice:drums');
  assert.deepEqual(validateCompositionUnitV3(expandCompositionPatterns(result.unit), validationContext), retainedUnit);
  assert.deepEqual(wrongOrder.events, sourceEvents, 'the immutable raw receipt remains unchanged');
  assert.equal(Object.hasOwn(result.proof, 'evidence'), false);
});

test('falls back to retained expanded form when the provider pattern output changes any canonical music', () => {
  const { rawOutput, retainedUnit, validationContext } = fixture();
  const changed = structuredClone(rawOutput);
  changed.patterns[0].events[0].hitName = 'snare';

  const result = buildCompositionUnitContext({ retainedUnit, rawOutput: changed, validationContext });

  assert.equal(result.proof.encoding, 'retained_expanded');
  assert.equal(result.proof.fallbackReason, 'canonical_mismatch');
  assert.notEqual(result.proof.rawCanonicalSha256, result.proof.retainedUnitSha256);
  assert.deepEqual(result.unit, retainedUnit);
});

test('falls back when receipt output is invalid or has no patterns', () => {
  const { rawOutput, retainedUnit, validationContext } = fixture();
  const invalid = structuredClone(rawOutput);
  invalid.patterns[0].repeatEveryBeats = beat(0);
  const invalidResult = buildCompositionUnitContext({ retainedUnit, rawOutput: invalid, validationContext });
  assert.equal(invalidResult.proof.fallbackReason, 'invalid_raw_output');
  assert.deepEqual(invalidResult.unit, retainedUnit);

  const oversized = structuredClone(rawOutput);
  oversized.patterns[0].repeatEveryBeats = beat(2_000_000_000, 2_000_000_000);
  const oversizedResult = buildCompositionUnitContext({ retainedUnit, rawOutput: oversized, validationContext });
  assert.equal(oversizedResult.proof.fallbackReason, 'invalid_raw_output', 'expansion must not erase invalid source timing bounds');
  assert.deepEqual(oversizedResult.unit, retainedUnit);

  const directOnly = structuredClone(retainedUnit);
  const directResult = buildCompositionUnitContext({ retainedUnit, rawOutput: directOnly, validationContext });
  assert.equal(directResult.proof.fallbackReason, 'no_patterns');
  assert.deepEqual(directResult.unit, retainedUnit);
});

test('falls back when the verified pattern representation is not smaller', () => {
  const patternId = `ending:${'x'.repeat(150)}`;
  const { rawOutput, retainedUnit, validationContext } = fixture({
    patternId,
    repetitions: 1,
    patternStart: beat(1),
    patternDuration: beat(7)
  });

  const result = buildCompositionUnitContext({ retainedUnit, rawOutput, validationContext });

  assert.equal(result.proof.encoding, 'retained_expanded');
  assert.equal(result.proof.fallbackReason, 'not_smaller');
  assert.ok(result.proof.rawJsonBytes >= result.proof.retainedJsonBytes);
  assert.deepEqual(result.unit, retainedUnit);
});

test('retains an exact valid older representation instead of normalizing it for compression', () => {
  const {retainedUnit,rawOutput,validationContext}=fixture();
  const older=structuredClone(retainedUnit);
  delete older.grooveMap;
  const result=buildCompositionUnitContext({retainedUnit:older,rawOutput,validationContext});
  assert.equal(result.proof.encoding,'retained_expanded');
  assert.equal(result.proof.fallbackReason,'noncanonical_retained_representation');
  assert.equal(result.proof.retainedUnitSha256,sha256Hex(stableJson(older)));
  assert.deepEqual(result.unit,older);
  assert.equal(Object.hasOwn(result.unit,'grooveMap'),false);
});

test('normalizes nested rational pairs exactly and rejects invalid retained rational timing', () => {
  const raw = { startBeat: beat(6, 8), nested: [{ durationBeats: beat(10, 5) }] };
  const normalized = normalizeCompositionUnitRationals(raw);
  assert.deepEqual(normalized, { startBeat: beat(3, 4), nested: [{ durationBeats: beat(2) }] });
  assert.deepEqual(raw, { startBeat: beat(6, 8), nested: [{ durationBeats: beat(10, 5) }] });

  const invalidPairs = normalizeCompositionUnitRationals({
    zeroDenominator: beat(1, 0),
    oversized: beat(2_000_000_000, 2_000_000_000),
    extraField: { n: 2, d: 2, source: 'untrusted' }
  });
  assert.deepEqual(invalidPairs, {
    zeroDenominator: beat(1, 0),
    oversized: beat(2_000_000_000, 2_000_000_000),
    extraField: { n: 2, d: 2, source: 'untrusted' }
  }, 'invalid types, bounds, and extra fields remain visible to strict validation');

  const { retainedUnit, validationContext } = fixture();
  const noncanonical = structuredClone(retainedUnit);
  noncanonical.events[0].startBeat = beat(0, 2);
  assert.throws(
    () => buildCompositionUnitContext({ retainedUnit: noncanonical, validationContext }),
    /reduced to lowest terms/
  );
});
