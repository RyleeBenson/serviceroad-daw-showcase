import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { normalizeCompositionUnitRationals, expandCompositionPatterns } from '../src/composition-patterns.mjs';
import { compileCompositionEventIdentities } from '../src/composition-event-identities.mjs';
import { reorderCompositionUnitEntryVoiceV3 } from '../src/composition-entry-voice.mjs';
import { validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import {
  COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION,
  normalizeInteriorGapsToExplicitRests
} from '../src/composition-rest-normalization.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const punkAttemptPath = fileURLToPath(new URL(
  '../work/composition-provider-evidence/b8dabe89-be2c-43a8-a19d-e0401f2775d5/c564640b-c7e5-4ff0-8184-a782c8ed71b3/completed.json',
  import.meta.url
));

function plan({ occurrenceId = 'verse', durationBeats = { n: 2, d: 1 }, requiredPartIds = ['lead'] } = {}) {
  return {
    musicalPlan: {
      parts: [
        { id: 'lead', required: true },
        { id: 'second', required: false }
      ],
      occurrences: [{ id: occurrenceId, durationBeats, requiredPartIds }]
    }
  };
}

function note(id, voiceId, startBeat, durationBeats, extras = {}) {
  return {
    id,
    partId: 'lead',
    voiceId,
    kind: 'note',
    midi: 60,
    startBeat,
    durationBeats,
    ...extras
  };
}

function unit(events, voices = [{ id: 'verse:lead-voice', partId: 'lead' }]) {
  return { schemaVersion: 1, occurrenceId: 'verse', voices, events };
}

test('fills an exact interior rational silence without rewriting authored events', () => {
  const source = unit([
    note('verse:entry', 'verse:lead-voice', { n: 0, d: 1 }, { n: 1, d: 3 }),
    note('verse:finish', 'verse:lead-voice', { n: 5, d: 7 }, { n: 9, d: 7 })
  ]);
  const before = structuredClone(source);

  const result = normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan() });

  assert.deepEqual(source, before, 'the provider-owned input must remain unchanged');
  assert.equal(result.audit.version, COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION);
  assert.equal(result.audit.changed, true);
  assert.equal(result.audit.rawUnitSha256, hash(source));
  assert.equal(result.audit.canonicalUnitSha256, hash(result.unit));
  assert.deepEqual(result.audit.insertedRests, [{
    id: result.audit.insertedRests[0].id,
    partId: 'lead',
    voiceId: 'verse:lead-voice',
    startBeat: { n: 1, d: 3 },
    durationBeats: { n: 8, d: 21 }
  }]);
  assert.match(result.audit.insertedRests[0].id, /^verse:canonical-rest:[a-f0-9]{20}$/);
  assert.deepEqual(result.unit.events.slice(0, source.events.length), source.events);
  assert.equal(result.unit.events.at(-1).kind, 'rest');
  assert.equal(result.unit.events.at(-1).startBeat.n, 1);
  assert.equal(result.unit.events.at(-1).startBeat.d, 3);
  assert.equal(result.unit.events.at(-1).durationBeats.n, 8);
  assert.equal(result.unit.events.at(-1).durationBeats.d, 21);
});

test('returns the original unit and matching hashes when every required part is already covered', () => {
  const source = unit([
    note('verse:entry', 'verse:lead-voice', { n: 0, d: 1 }, { n: 1, d: 1 }),
    note('verse:finish', 'verse:lead-voice', { n: 1, d: 1 }, { n: 1, d: 1 })
  ]);

  const result = normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan() });

  assert.strictEqual(result.unit, source);
  assert.equal(result.audit.version, COMPOSITION_INTERIOR_REST_NORMALIZATION_VERSION);
  assert.equal(result.audit.changed, false);
  assert.equal(result.audit.rawUnitSha256, hash(source));
  assert.equal(result.audit.canonicalUnitSha256, hash(source));
  assert.deepEqual(result.audit.insertedRests, []);
});

test('uses a deterministic collision-safe rest ID without touching unrelated unit references', () => {
  const source = unit([
    note('verse:entry', 'verse:lead-voice', { n: 0, d: 1 }, { n: 1, d: 3 }),
    note('verse:finish', 'verse:lead-voice', { n: 5, d: 7 }, { n: 9, d: 7 })
  ]);
  const first = normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan() });
  const collision = { ...source, motif: { eventId: first.audit.insertedRests[0].id } };

  const second = normalizeInteriorGapsToExplicitRests({ unit: collision, planDocument: plan() });

  assert.equal(second.audit.insertedRests[0].id, `${first.audit.insertedRests[0].id}-1`);
  assert.equal(second.audit.insertedRests[0].partId, 'lead');
  assert.equal(second.audit.insertedRests[0].voiceId, 'verse:lead-voice');
  assert.equal(collision.motif.eventId, first.audit.insertedRests[0].id);
  assert.deepEqual(second.unit.events.slice(0, collision.events.length), collision.events);
});

test('refuses leading and trailing gaps instead of inventing voice onset or cutoff behavior', () => {
  const leading = unit([
    note('verse:late-entry', 'verse:lead-voice', { n: 1, d: 2 }, { n: 3, d: 2 })
  ]);
  const trailing = unit([
    note('verse:entry', 'verse:lead-voice', { n: 0, d: 1 }, { n: 1, d: 1 })
  ]);

  for (const source of [leading, trailing]) {
    assert.throws(
      () => normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan() }),
      error => error.code === 'composition_rest_normalization_unbracketed_gap'
    );
  }
});

test('rejects gaps with multiple same-part voices that could receive the rest', () => {
  const source = unit([
    note('verse:a-before', 'verse:voice-a', { n: 0, d: 1 }, { n: 1, d: 1 }),
    note('verse:b-before', 'verse:voice-b', { n: 0, d: 1 }, { n: 1, d: 1 }),
    note('verse:a-after', 'verse:voice-a', { n: 2, d: 1 }, { n: 1, d: 1 }),
    note('verse:b-after', 'verse:voice-b', { n: 2, d: 1 }, { n: 1, d: 1 })
  ], [
    { id: 'verse:voice-a', partId: 'lead' },
    { id: 'verse:voice-b', partId: 'lead' }
  ]);

  assert.throws(
    () => normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan({ durationBeats: { n: 3, d: 1 } }) }),
    error => error.code === 'composition_rest_normalization_ambiguous_voice'
  );
});

test('rejects malformed event timing and undeclared or cross-part voice references', () => {
  const invalidRational = unit([
    note('verse:entry', 'verse:lead-voice', { n: 0, d: 0 }, { n: 2, d: 1 })
  ]);
  const invalidVoice = unit([
    note('verse:entry', 'verse:missing-voice', { n: 0, d: 1 }, { n: 2, d: 1 })
  ]);

  assert.throws(
    () => normalizeInteriorGapsToExplicitRests({ unit: invalidRational, planDocument: plan() }),
    error => error.code === 'composition_rest_normalization_invalid_rational'
  );
  assert.throws(
    () => normalizeInteriorGapsToExplicitRests({ unit: invalidVoice, planDocument: plan() }),
    error => error.code === 'composition_rest_normalization_invalid_unit'
  );
});

test('requires authored patterns to be expanded before locating silent intervals', () => {
  const source = {
    ...unit([
      note('verse:entry', 'verse:lead-voice', { n: 0, d: 1 }, { n: 1, d: 3 }),
      note('verse:finish', 'verse:lead-voice', { n: 5, d: 7 }, { n: 9, d: 7 })
    ]),
    patterns: [{ id: 'verse:riff', repetitions: 2, events: [] }]
  };
  assert.throws(
    () => normalizeInteriorGapsToExplicitRests({ unit: source, planDocument: plan() }),
    error => error.code === 'composition_rest_normalization_unexpanded_patterns'
  );
});

test('Punk1 retained semantic response needs exactly two lead-vocal rests and then passes unit validation', async t => {
  let record;
  try { record = JSON.parse(await readFile(punkAttemptPath, 'utf8')); }
  catch { t.skip('the retained Punk1 completed provider receipt is unavailable in this checkout'); return; }

  assert.equal(record.eventType, 'completed');
  assert.equal(record.attemptId, 'c564640b-c7e5-4ff0-8184-a782c8ed71b3');
  const { evidence, output } = record.payload;
  const planDocument = evidence.input.approvedPlan;
  let prepared = expandCompositionPatterns(normalizeCompositionUnitRationals(output));
  prepared = compileCompositionEventIdentities({ unit: prepared, planDocument, priorUnits: [] }).unit;
  prepared = reorderCompositionUnitEntryVoiceV3(prepared).unit;
  const originalPrepared = structuredClone(prepared);

  assert.throws(
    () => validateCompositionUnitV3(prepared, {
      planDocument,
      planRevisionId: prepared.planRevisionId,
      planSha256: prepared.planSha256,
      runId: prepared.runId,
      occurrenceId: prepared.occurrenceId
    }),
    /required part lead_vocal has an uncovered span/
  );

  const result = normalizeInteriorGapsToExplicitRests({ unit: prepared, planDocument });
  const restContexts = result.audit.insertedRests.map(({ partId, voiceId, startBeat, durationBeats }) => ({
    partId, voiceId, startBeat, durationBeats
  }));

  assert.equal(result.audit.changed, true);
  assert.equal(result.audit.rawUnitSha256, hash(originalPrepared));
  assert.equal(result.audit.canonicalUnitSha256, hash(result.unit));
  assert.equal(prepared.events.length, 311);
  assert.equal(result.unit.events.length, 313);
  assert.deepEqual(restContexts, [
    { partId: 'lead_vocal', voiceId: 'chorus_1:lead_vocal', startBeat: { n: 25, d: 2 }, durationBeats: { n: 1, d: 2 } },
    { partId: 'lead_vocal', voiceId: 'chorus_1:lead_vocal', startBeat: { n: 57, d: 2 }, durationBeats: { n: 1, d: 2 } }
  ]);
  assert.deepEqual(result.unit.events.slice(0, originalPrepared.events.length), originalPrepared.events,
    'all authored pitched, percussion, and existing rest event records retain their exact IDs, pitches, times, and order');
  assert.deepEqual(prepared, originalPrepared, 'canonicalization must not mutate the saved provider candidate');

  const checked = validateCompositionUnitV3(result.unit, {
    planDocument,
    planRevisionId: result.unit.planRevisionId,
    planSha256: result.unit.planSha256,
    runId: result.unit.runId,
    occurrenceId: result.unit.occurrenceId
  });
  assert.equal(checked.events.length, 313);
  assert.equal(checked.voices.length, originalPrepared.voices.length);
  assert.deepEqual(checked.events.slice(0, originalPrepared.events.length).map(event => event.id),
    originalPrepared.events.map(event => event.id));
});
