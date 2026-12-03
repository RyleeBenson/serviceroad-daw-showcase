import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { encodeCompositionEventTable } from '../src/composition-event-table.mjs';
import { decodeApprovedPlanPrompt, encodeApprovedPlanPrompt } from '../src/approved-plan-prompt-encoding.mjs';
import { buildCompositionPlanConformanceRequest } from '../src/composition-plan-conformance.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const retainedRunPath = fileURLToPath(new URL('../work/phase-a/qualification-v1/style-metal-2/run.json', import.meta.url));
const retainedDraftPath = fileURLToPath(new URL('../work/phase-a/metal-2-plan-clarification-draft.json', import.meta.url));

function repeatedEvents(prefix, occurrenceId, count, start = 0) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}:event-${String(index).padStart(3, '0')}`,
    occurrenceId,
    partId: 'guitar',
    voiceId: `${occurrenceId}:guitar`,
    startBeat: { n: start + index, d: 2 },
    durationBeats: { n: 1, d: 2 },
    kind: 'note',
    midi: 41 + (index % 5)
  }));
}

function eventRepresentation(events) {
  const packed = encodeCompositionEventTable(events);
  if (packed) return { scoreEvents: { eventTable: packed.eventTable }, eventEncoding: packed.proof };
  return {
    scoreEvents: { events: structuredClone(events) },
    eventEncoding: { encoding: 'raw_events', eventsSha256: hash(events), eventCount: events.length }
  };
}

function makeFixture({ oldComposition = false } = {}) {
  const events = repeatedEvents('current', 'verse', 48);
  const { scoreEvents, eventEncoding } = eventRepresentation(events);
  const priorApprovedPlan = {
    schemaVersion: 2,
    musicalPlan: { style: 'doom metal', brief: 'Keep the original arrangement source.' },
    composition: { events: repeatedEvents('older-source', 'older', 3) }
  };
  const shared = {
    schemaVersion: 3,
    title: 'Low-tuned arrangement',
    reviewState: 'complete',
    sourcePlanRevisionId: 'revision-001',
    sourceIntegrity: { canonicalDocumentSha256: 'a'.repeat(64) },
    durationBeats: { n: 24, d: 1 },
    durationSeconds: { n: 12, d: 1 },
    parts: [{ id: 'guitar', name: 'Low-tuned guitar', role: 'Low riff and chord strikes.' }],
    occurrences: [{ id: 'verse', startBeat: { n: 0, d: 1 }, durationBeats: { n: 24, d: 1 } }],
    voices: [{ id: 'verse:guitar', partId: 'guitar', kind: 'pitched', name: 'Guitar' }],
    ...scoreEvents,
    harmony: [{ id: 'harmony-1', startBeat: { n: 0, d: 1 }, durationBeats: { n: 24, d: 1 }, symbol: 'F5' }],
    motifPlacements: [{ motifId: 'f-pedal', occurrenceId: 'verse', eventIds: events.slice(0, 4).map(event => event.id), startBeat: { n: 0, d: 1 }, durationBeats: { n: 4, d: 1 } }],
    transitions: [],
    lyrics: [],
    ending: { occurrenceId: 'verse', intent: 'Cut off together.', eventIds: events.slice(-1).map(event => event.id) },
    tempoMap: [{ atBeat: { n: 0, d: 1 }, bpm: 120 }],
    meterMap: [{ atBeat: { n: 0, d: 1 }, numerator: 6, denominator: 8 }],
    grooveMap: [],
    provenance: { runId: 'run-001', planReviewId: 'review-001', referenceSetSha256: 'b'.repeat(64) }
  };
  const composition = {
    ...structuredClone(shared),
    events: structuredClone(events),
    provenance: { ...structuredClone(shared.provenance), approvedPlanDocument: priorApprovedPlan }
  };
  if (oldComposition) {
    composition.events = repeatedEvents('old-score', 'verse', 2);
    composition.lyrics = [{ id: 'old-lyric-source', text: 'Keep this older source line.' }];
  }
  const document = {
    schemaVersion: 2,
    notes: 'Retain approved decisions exactly.',
    musicalPlan: { schemaVersion: 1, style: 'Doom metal', brief: 'Original Plan text.', parts: [], occurrences: [], motifs: [] },
    sectionDefinitions: [{ id: 'verse', name: 'Verse', bars: 8 }],
    sectionInstances: [{ id: 'verse-1', definitionId: 'verse' }],
    composition,
    customApproval: { userDecision: 'preserve', nested: { exact: true } }
  };
  const score = {
    ...structuredClone(shared),
    provenance: structuredClone(shared.provenance)
  };
  return { document, score, eventEncoding, priorApprovedPlan, events };
}

test('same-score composition fields use typed references and decode to the exact original document', () => {
  const fixture = makeFixture();
  const original = structuredClone(fixture.document);
  const encoded = encodeApprovedPlanPrompt({
    planDocument: fixture.document, score: fixture.score, eventEncoding: fixture.eventEncoding
  });
  assert.notEqual(stableJson(encoded.approvedPlan), stableJson(fixture.document));
  assert.equal(encoded.approvedPlanEncoding.originalDocumentSha256, hash(fixture.document));
  assert.equal(encoded.approvedPlanEncoding.originalCompositionSha256, hash(fixture.document.composition));
  assert.equal(encoded.approvedPlanEncoding.scoreSha256, hash(fixture.score));
  assert.ok(encoded.approvedPlanEncoding.replacements.some(item => item.path.join('.') === 'composition.events'));
  assert.ok(encoded.approvedPlanEncoding.replacements.length > 10);
  assert.equal(fixture.document.composition.events.length, 48, 'encoding does not mutate the source Plan');
  assert.deepEqual(encoded.approvedPlan.composition.provenance.approvedPlanDocument, fixture.priorApprovedPlan,
    'the nested prior approved Plan and its old score remain raw and intact');
  assert.equal(stableJson(decodeApprovedPlanPrompt({
    ...encoded, score: fixture.score, eventEncoding: fixture.eventEncoding
  })), stableJson(original));
});

test('older composition values are retained when the supplied current score cannot reconstruct them', () => {
  const fixture = makeFixture({ oldComposition: true });
  const original = structuredClone(fixture.document);
  const encoded = encodeApprovedPlanPrompt({
    planDocument: fixture.document, score: fixture.score, eventEncoding: fixture.eventEncoding
  });
  const eventReplacement = encoded.approvedPlanEncoding.replacements.find(item => item.path.join('.') === 'composition.events');
  const lyricsReplacement = encoded.approvedPlanEncoding.replacements.find(item => item.path.join('.') === 'composition.lyrics');
  assert.equal(eventReplacement, undefined, 'old event content is never assumed equal to the current score');
  assert.equal(lyricsReplacement, undefined, 'unmatched lyric content stays embedded and exact');
  assert.deepEqual(encoded.approvedPlan.composition.events, original.composition.events);
  assert.deepEqual(encoded.approvedPlan.composition.lyrics, original.composition.lyrics);
  assert.equal(stableJson(decodeApprovedPlanPrompt({
    ...encoded, score: fixture.score, eventEncoding: fixture.eventEncoding
  })), stableJson(original));
});

test('reserved marker collisions and changed score, encoding, or wrapper fail closed', () => {
  const fixture = makeFixture();
  const collision = structuredClone(fixture.document);
  collision.customApproval.$serviceRoadApprovedPlanScoreRef = { userContent: true };
  assert.throws(() => encodeApprovedPlanPrompt({
    planDocument: collision, score: fixture.score, eventEncoding: fixture.eventEncoding
  }), error => error.code === 'approved_plan_prompt_encoding_invalid');

  const encoded = encodeApprovedPlanPrompt({
    planDocument: fixture.document, score: fixture.score, eventEncoding: fixture.eventEncoding
  });
  const changedScore = structuredClone(fixture.score);
  changedScore.title = 'Different score';
  assert.throws(() => decodeApprovedPlanPrompt({ ...encoded, score: changedScore, eventEncoding: fixture.eventEncoding }),
    error => error.code === 'approved_plan_prompt_encoding_invalid');

  const changedWrapper = structuredClone(encoded.approvedPlan);
  changedWrapper.composition.title.$serviceRoadApprovedPlanScoreRef.valueSha256 = '0'.repeat(64);
  assert.throws(() => decodeApprovedPlanPrompt({
    approvedPlan: changedWrapper, approvedPlanEncoding: encoded.approvedPlanEncoding,
    score: fixture.score, eventEncoding: fixture.eventEncoding
  }), error => error.code === 'approved_plan_prompt_encoding_invalid');
});

test('actual Metal continuation Plan round-trips while avoiding duplicate score bodies', async t => {
  let sourceRun, sourceDraft;
  try {
    [sourceRun, sourceDraft] = await Promise.all([
      readFile(retainedRunPath, 'utf8').then(JSON.parse),
      readFile(retainedDraftPath, 'utf8').then(JSON.parse)
    ]);
  } catch {
    t.skip('the retained Metal continuation artifacts are unavailable in this checkout');
    return;
  }
  const request = buildCompositionPlanConformanceRequest({
    planDocument: sourceRun.state.planDocument,
    composition: sourceRun.state.composition
  });
  const planDocument = sourceDraft.document;
  assert.equal(stableJson(planDocument.composition), stableJson(sourceRun.state.composition));
  const originalBytes = Buffer.byteLength(stableJson(planDocument));
  const encoded = encodeApprovedPlanPrompt({
    planDocument,
    score: request.input.composition,
    eventEncoding: request.input.eventEncoding
  });
  const compactBytes = Buffer.byteLength(stableJson(encoded.approvedPlan));
  assert.ok(compactBytes < originalBytes * 0.5, `${originalBytes} -> ${compactBytes} bytes`);
  assert.equal(stableJson(decodeApprovedPlanPrompt({
    ...encoded,
    score: request.input.composition,
    eventEncoding: request.input.eventEncoding
  })), stableJson(planDocument));
  assert.equal(encoded.approvedPlanEncoding.originalDocumentSha256, hash(planDocument));
  assert.equal(encoded.approvedPlanEncoding.originalCompositionSha256, hash(planDocument.composition));
});
