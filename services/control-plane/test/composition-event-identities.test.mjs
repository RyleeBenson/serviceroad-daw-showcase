import test from 'node:test';
import assert from 'node:assert/strict';
import { compileCompositionEventIdentities } from '../src/composition-event-identities.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));

function event(id, extras = {}) {
  return { id, kind: 'note', partId: 'bass', voiceId: 'verse:bass', startBeat: { n: 0, d: 1 }, durationBeats: { n: 1, d: 2 }, midi: 33, ...extras };
}

function unit(events) {
  return { schemaVersion: 1, occurrenceId: 'verse', events };
}

test('renames only later duplicate IDs, preserves event order, and leaves input immutable', () => {
  const source = unit([
    event('verse:entry', { startBeat: { n: 0, d: 1 } }),
    event('verse:b15', { startBeat: { n: 3, d: 2 }, midi: 33 }),
    event('verse:middle', { startBeat: { n: 2, d: 1 }, midi: 36 }),
    event('verse:b15', { startBeat: { n: 15, d: 1 }, midi: 38 }),
    event('verse:b25', { startBeat: { n: 5, d: 2 }, midi: 33 }),
    event('verse:b25', { startBeat: { n: 25, d: 1 }, midi: 40 })
  ]);
  const before = structuredClone(source);

  const result = compileCompositionEventIdentities({ unit: source });

  assert.deepEqual(source, before);
  assert.notEqual(result.unit, source);
  assert.deepEqual(result.unit.events.map(item => item.id), [
    'verse:entry', 'verse:b15', 'verse:middle', 'verse:b15:identity_fix_3', 'verse:b25', 'verse:b25:identity_fix_5'
  ]);
  assert.deepEqual(result.unit.events.map(({ id, ...rest }) => rest), source.events.map(({ id, ...rest }) => rest));
  assert.deepEqual(result.audit, {
    originalSha256: hash(source),
    resultSha256: hash(result.unit),
    changed: true,
    renames: [
      { index: 3, originalId: 'verse:b15', resultId: 'verse:b15:identity_fix_3' },
      { index: 5, originalId: 'verse:b25', resultId: 'verse:b25:identity_fix_5' }
    ]
  });
});

test('a unit without repeated IDs is an identity operation with matching hashes', () => {
  const source = unit([event('verse:entry'), event('verse:next', { startBeat: { n: 1, d: 2 } })]);
  const result = compileCompositionEventIdentities({ unit: source });
  assert.deepEqual(result.unit, source);
  assert.strictEqual(result.unit, source);
  assert.deepEqual(result.audit, { originalSha256: hash(source), resultSha256: hash(source), changed: false, renames: [] });
});

test('generated IDs avoid collisions with existing IDs in the unit, prior units, and Plan', () => {
  const source = unit([
    event('verse:entry'),
    event('verse:riff'),
    event('verse:riff'),
    event('verse:riff:identity_fix_2')
  ]);
  const priorUnits = [{ events: [event('verse:riff:identity_fix_2_1')] }];
  const planDocument = { musicalPlan: { motifs: [{ id: 'verse:riff:identity_fix_2_2' }] } };

  const result = compileCompositionEventIdentities({ unit: source, planDocument, priorUnits });

  assert.equal(result.unit.events[2].id, 'verse:riff:identity_fix_2_3');
  assert.equal(new Set(result.unit.events.map(item => item.id)).size, result.unit.events.length);
});

test('rejects duplicate entry IDs rather than moving the required entry identity', () => {
  const source = unit([event('verse:entry'), event('verse:entry')]);
  assert.throws(
    () => compileCompositionEventIdentities({ unit: source }),
    error => error.code === 'composition_entry_identity_duplicate'
  );
});

test('rejects duplicate IDs referenced by eventId or eventIds in unit, prior units, or Plan', () => {
  const references = [
    { unit: unit([event('verse:entry'), event('verse:riff'), event('verse:riff', { eventId: 'verse:riff' })]) },
    { priorUnits: [{ motifs: [{ eventIds: ['verse:riff'] }] }] },
    { planDocument: { musicalPlan: { occurrences: [{ transitionIntent: { eventId: 'verse:riff' } }] } } },
    { planDocument: { musicalPlan: { motifs: [{ eventIds: ['verse:riff'] }] } } }
  ];
  for (const context of references) {
    const source = context.unit || unit([event('verse:entry'), event('verse:riff'), event('verse:riff')]);
    assert.throws(
      () => compileCompositionEventIdentities({ unit: source, priorUnits: context.priorUnits || [], planDocument: context.planDocument || null }),
      error => error.code === 'composition_event_identity_ambiguous'
    );
  }
});

test('namespaced IDs remain safe and within 192 characters for maximum-length source IDs', () => {
  const longId = `verse:${'x'.repeat(186)}`;
  assert.equal(longId.length, 192);
  const source = unit([event('verse:entry'), event(longId), event(longId)]);

  const result = compileCompositionEventIdentities({ unit: source });
  const renamed = result.unit.events[2].id;

  assert(renamed.length <= 192);
  assert.match(renamed, /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/);
  assert.notEqual(renamed, longId);
  assert.equal(result.unit.events[1].id, longId);
});

test('rejects unsafe source event IDs rather than returning a partly normalized unit', () => {
  for (const invalidId of ['bad id', 'x'.repeat(193), '@verse:event']) {
    assert.throws(
      () => compileCompositionEventIdentities({ unit: unit([event('verse:entry'), event(invalidId)]) }),
      error => error.code === 'invalid_composition_event_identity'
    );
  }
});
