import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { decodeApprovedPlanPrompt, encodeApprovedPlanPrompt } from '../src/approved-plan-prompt-encoding.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const marker = '$serviceRoadApprovedPlanScoreRef';
const retainedMetalPlanPath = fileURLToPath(new URL('../work/phase-a/metal-2-plan-clarification-draft.json', import.meta.url));
const retainedMetalRunPath = fileURLToPath(new URL('../work/phase-a/metal-2-completed-source-for-continuation.json', import.meta.url));

function makeEvent(id, midi, duration = { n: 1, d: 2 }) {
  return {
    id,
    occurrenceId: 'resolved_coda',
    partId: 'low_tuned_guitar',
    voiceId: 'resolved_coda:low_tuned_guitar',
    startBeat: { n: 0, d: 1 },
    durationBeats: structuredClone(duration),
    kind: 'note',
    midi
  };
}

function fixture(oldEvents, scoreEvents) {
  const score = { schemaVersion: 3, title: 'Metal continuation', events: structuredClone(scoreEvents) };
  const eventEncoding = { encoding: 'raw_events', eventCount: scoreEvents.length, eventsSha256: hash(scoreEvents) };
  const planDocument = {
    schemaVersion: 2,
    musicalPlan: { schemaVersion: 1, style: 'doom metal', brief: 'Preserve the continuation Plan.' },
    composition: { events: structuredClone(oldEvents), sourceNote: 'Keep the original score source.' },
    customApproval: { preserve: true }
  };
  return { planDocument, score, eventEncoding };
}

test('v2 event records reference each exact score event once and inline only changed or absent source events', () => {
  const current = [makeEvent('current-a', 40), makeEvent('current-b', 43), makeEvent('current-c', 47)];
  const changedB = { ...structuredClone(current[1]), durationBeats: { n: 3, d: 4 } };
  const duplicateA = structuredClone(current[0]);
  const absent = makeEvent('old-only', 51);
  const originalEvents = [current[2], changedB, current[0], absent, duplicateA];
  const input = fixture(originalEvents, current);
  const before = stableJson(input.planDocument);
  const encoded = encodeApprovedPlanPrompt({ ...input, encodingVersion: 2 });
  const eventRef = encoded.approvedPlan.composition.events[marker];
  assert.deepEqual(eventRef.records, [
    { ref: 2 },
    { inline: changedB },
    { ref: 0 },
    { inline: absent },
    { inline: duplicateA }
  ]);
  assert.equal(encoded.approvedPlanEncoding.schemaVersion, 2);
  assert.equal(stableJson(input.planDocument), before, 'encoding leaves the source Plan untouched');
  assert.equal(stableJson(decodeApprovedPlanPrompt({ ...encoded, score: input.score, eventEncoding: input.eventEncoding })), before);
});

test('v2 exact duplicates use separate score indexes instead of reusing one event record', () => {
  const event = makeEvent('same', 42);
  const scoreOnly = makeEvent('score-only', 55);
  const input = fixture([event, event], [event, event, scoreOnly]);
  const encoded = encodeApprovedPlanPrompt({ ...input, encodingVersion: 2 });
  assert.deepEqual(encoded.approvedPlan.composition.events[marker].records, [{ ref: 0 }, { ref: 1 }]);
  assert.deepEqual(decodeApprovedPlanPrompt({ ...encoded, score: input.score, eventEncoding: input.eventEncoding }).composition.events, [event, event]);
});

test('tampered, reused, out-of-range, or malformed event references fail closed', () => {
  const events = [makeEvent('a', 40), makeEvent('b', 43), makeEvent('c', 47)];
  const input = fixture([events[0], events[1], events[2]], [...events, makeEvent('score-only', 52)]);
  const encoded = encodeApprovedPlanPrompt({ ...input, encodingVersion: 2 });
  const decode = value => decodeApprovedPlanPrompt({ ...value, score: input.score, eventEncoding: input.eventEncoding });

  const staleDigest = structuredClone(encoded);
  staleDigest.approvedPlan.composition.events[marker].records[0].ref = 1;
  assert.throws(() => decode(staleDigest), error => error.code === 'approved_plan_prompt_encoding_invalid');

  const reusedIndex = structuredClone(encoded);
  reusedIndex.approvedPlan.composition.events[marker].records[1].ref = 0;
  reusedIndex.approvedPlanEncoding.encodedApprovedPlanSha256 = hash(reusedIndex.approvedPlan);
  assert.throws(() => decode(reusedIndex), error => error.code === 'approved_plan_prompt_encoding_invalid');

  const outOfRange = structuredClone(encoded);
  outOfRange.approvedPlan.composition.events[marker].records[1].ref = events.length;
  outOfRange.approvedPlanEncoding.encodedApprovedPlanSha256 = hash(outOfRange.approvedPlan);
  assert.throws(() => decode(outOfRange), error => error.code === 'approved_plan_prompt_encoding_invalid');

  const malformedRecord = structuredClone(encoded);
  malformedRecord.approvedPlan.composition.events[marker].records[1].extra = true;
  malformedRecord.approvedPlanEncoding.encodedApprovedPlanSha256 = hash(malformedRecord.approvedPlan);
  assert.throws(() => decode(malformedRecord), error => error.code === 'approved_plan_prompt_encoding_invalid');
});

test('v2 inline and marker collisions cannot alter old source content', () => {
  const current = [makeEvent('current', 40)];
  const oldOnly = makeEvent('old', 43);
  const input = fixture([oldOnly], current);
  const encoded = encodeApprovedPlanPrompt({ ...input, encodingVersion: 2 });
  const alteredInline = structuredClone(encoded);
  alteredInline.approvedPlan.composition.events[marker].records[0].inline.midi = 44;
  alteredInline.approvedPlanEncoding.encodedApprovedPlanSha256 = hash(alteredInline.approvedPlan);
  assert.throws(() => decodeApprovedPlanPrompt({ ...alteredInline, score: input.score, eventEncoding: input.eventEncoding }),
    error => error.code === 'approved_plan_prompt_encoding_invalid');

  const collision = structuredClone(input.planDocument);
  collision.customApproval[marker] = { userAuthored: true };
  assert.throws(() => encodeApprovedPlanPrompt({ planDocument: collision, score: input.score, eventEncoding: input.eventEncoding, encodingVersion: 2 }),
    error => error.code === 'approved_plan_prompt_encoding_invalid');
});

test('default and explicit v1 codec output remain byte-identical', () => {
  const events = [makeEvent('a', 40), makeEvent('b', 43)];
  const input = fixture(events, events);
  const legacy = encodeApprovedPlanPrompt(input);
  const explicit = encodeApprovedPlanPrompt({ ...input, encodingVersion: 1 });
  assert.equal(stableJson(legacy), stableJson(explicit));
  assert.equal(legacy.approvedPlanEncoding.schemaVersion, 1);
});

test('changed-score Metal continuation reconstructs the exact old Plan compactly', async t => {
  let retainedPlan, retainedRun;
  try {
    [retainedPlan, retainedRun] = await Promise.all([
      readFile(retainedMetalPlanPath, 'utf8').then(JSON.parse),
      readFile(retainedMetalRunPath, 'utf8').then(JSON.parse)
    ]);
  } catch {
    t.skip('the retained Metal continuation artifacts are unavailable in this checkout');
    return;
  }
  const planDocument = retainedPlan.document;
  const score = structuredClone(retainedRun.state.composition);
  assert.equal(planDocument.composition.events.length, 1131);
  assert.equal(score.events.length, 1131);
  const changed = score.events.find(event => event.durationBeats);
  assert.ok(changed);
  const originalDuration = structuredClone(changed.durationBeats);
  const nextNumerator = BigInt(originalDuration.n) * 4n + BigInt(originalDuration.d);
  const nextDenominator = BigInt(originalDuration.d) * 4n;
  changed.durationBeats = { n: Number(nextNumerator), d: Number(nextDenominator) };

  const scoreEventIds = new Map(score.events.map(event => [event.id, event]));
  const changedCount = planDocument.composition.events.filter(event => stableJson(event) !== stableJson(scoreEventIds.get(event.id))).length;
  assert.equal(changedCount, 1, 'the fixture changes exactly one score event duration');
  const eventEncoding = { encoding: 'raw_events', eventCount: score.events.length, eventsSha256: hash(score.events) };
  const encoded = encodeApprovedPlanPrompt({ planDocument, score, eventEncoding, encodingVersion: 2 });
  const records = encoded.approvedPlan.composition.events[marker].records;
  assert.equal(records.length, 1131);
  assert.equal(records.filter(record => Object.hasOwn(record, 'ref')).length, 1130);
  assert.equal(records.filter(record => Object.hasOwn(record, 'inline')).length, 1);
  const compactBytes = Buffer.byteLength(stableJson({ approvedPlan: encoded.approvedPlan, approvedPlanEncoding: encoded.approvedPlanEncoding }));
  assert.ok(compactBytes < 40_000, `compact Plan refs should remain below 40 KB, got ${compactBytes}`);
  assert.equal(stableJson(decodeApprovedPlanPrompt({ ...encoded, score, eventEncoding })), stableJson(planDocument));
  assert.equal(encoded.approvedPlanEncoding.originalDocumentSha256, hash(planDocument));
  assert.equal(encoded.approvedPlanEncoding.originalCompositionSha256, hash(planDocument.composition));
  assert.notEqual(changed.durationBeats.n * originalDuration.d, originalDuration.n * changed.durationBeats.d);
});
