import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSongPlan, validateSongPlanDocument } from '../src/song-plan.mjs';
import { stableUuid } from '../src/domain.mjs';
import { harmonyVoicingIncludesDefiningTones } from '../src/composition-harmony.mjs';
import {
  assertScoredOccurrenceReorderSupported,
  buildCompositionSelectionContext,
  harmonyVoicingMatchesSymbol,
  normalizeCompositionSelection,
  resolveCompositionSelection
} from '../src/composition-edit-operations.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import {
  compileCoproducerProposal,
  invokeFoundryCoproducer,
  validateCoproducerRequest
} from '../src/coproducer.mjs';
import { resolveCoproducerContext } from '../src/coproducer-repository.mjs';
import { deriveCompositionRehearsal } from '../src/composition-score.mjs';
import { describeCompositionProjection } from '../src/composition-projection.mjs';
import { compileSongCommit, validateCommitEnvelope } from '../src/commit.mjs';

const songId = 'd982e609-5b80-4d90-beb3-e1e9accc0ef0';
const planId = '8cf4b300-57a5-45e9-8f83-8463218c6194';
const revisionId = '761b92f5-94a0-4d37-a812-408199fa1f50';
const messageId = 'f2c1c80c-bef9-46e0-bd9c-f11bb404f8a1';

const harmonyVoicingCases = [
  { name: 'maj9 accepts its major seventh', symbol: 'Cmaj9', voicingMidi: [48, 52, 55, 59, 62], bassMidi: 36, expected: true },
  { name: 'maj9 rejects a minor seventh', symbol: 'Cmaj9', voicingMidi: [48, 52, 55, 58, 62], bassMidi: 36, expected: false },
  { name: 'maj9 rejects a triad without its defining extension tones', symbol: 'Cmaj9', voicingMidi: [48, 52, 55], bassMidi: 36, expected: false },
  { name: 'maj11 accepts its major seventh', symbol: 'Cmaj11', voicingMidi: [48, 52, 55, 59, 62, 65], bassMidi: 36, expected: true },
  { name: 'maj11 rejects a minor seventh', symbol: 'Cmaj11', voicingMidi: [48, 52, 55, 58, 62, 65], bassMidi: 36, expected: false },
  { name: 'maj13 accepts its major seventh', symbol: 'Cmaj13', voicingMidi: [48, 52, 55, 59, 62, 69], bassMidi: 36, expected: true },
  { name: 'maj13 rejects a minor seventh', symbol: 'Cmaj13', voicingMidi: [48, 52, 55, 58, 62, 69], bassMidi: 36, expected: false },
  { name: 'half diminished accepts a minor seventh', symbol: 'Cm7b5', voicingMidi: [48, 51, 54, 58], bassMidi: 36, expected: true },
  { name: 'half diminished rejects a diminished seventh', symbol: 'Cm7b5', voicingMidi: [48, 51, 54, 57], bassMidi: 36, expected: false },
  { name: 'diminished seventh accepts its diminished seventh', symbol: 'Cdim7', voicingMidi: [48, 51, 54, 57], bassMidi: 36, expected: true },
  { name: 'diminished seventh rejects a minor seventh', symbol: 'Cdim7', voicingMidi: [48, 51, 54, 58], bassMidi: 36, expected: false },
  { name: 'dominant seventh rejects a major triad without its seventh', symbol: 'C7', voicingMidi: [48, 52, 55], bassMidi: 36, expected: false },
  { name: 'suspended fourth requires the fourth', symbol: 'Csus4', voicingMidi: [48, 55], bassMidi: 36, expected: false },
  { name: 'altered fifth accepts the declared flat fifth', symbol: 'C7b5', voicingMidi: [48, 52, 54, 58], bassMidi: 36, expected: true },
  { name: 'altered fifth rejects the replaced natural fifth', symbol: 'C7b5', voicingMidi: [48, 52, 55, 58], bassMidi: 36, expected: false },
  { name: 'altered fifth rejects a voicing that also retains the natural fifth', symbol: 'C7b5', voicingMidi: [48, 52, 54, 55, 58], bassMidi: 36, expected: false },
  { name: 'sus4 rejects an unrelated added third and seventh', symbol: 'Csus4', voicingMidi: [48, 52, 53, 55, 59], bassMidi: 36, expected: false },
  { name: 'voicings reject repeated MIDI pitches', symbol: 'C', voicingMidi: [48, 52, 52], bassMidi: 36, expected: false },
  { name: 'voicings reject descending MIDI pitches', symbol: 'C', voicingMidi: [52, 48], bassMidi: 36, expected: false },
  { name: 'slash chord accepts its explicit inversion bass', symbol: 'C/E', voicingMidi: [48, 52, 55], bassMidi: 40, expected: true },
  { name: 'slash chord rejects the root as explicit bass', symbol: 'C/E', voicingMidi: [48, 52, 55], bassMidi: 36, expected: false },
  { name: 'slash chord accepts the lowest voiced pitch as implicit bass', symbol: 'C/E', voicingMidi: [52, 55, 60], bassMidi: null, expected: true },
  { name: 'slash chord rejects an incorrect lowest voiced pitch', symbol: 'C/E', voicingMidi: [48, 52, 55], bassMidi: null, expected: false }
];

for (const { name, symbol, voicingMidi, bassMidi, expected } of harmonyVoicingCases) {
  test(`harmony symbol validation: ${name}`, () => {
    assert.equal(harmonyVoicingMatchesSymbol(symbol, voicingMidi, bassMidi), expected,
      `${symbol}, voicing ${JSON.stringify(voicingMidi)}, bass ${bassMidi}`);
  });
}

test('legacy aggregate harmony may include upper tensions while strict harmony edits require chord-only voicings', () => {
  const aggregate = [48, 53, 61, 65, 68, 72];
  assert.equal(harmonyVoicingIncludesDefiningTones('Fm/C', aggregate, 48), true);
  assert.equal(harmonyVoicingMatchesSymbol('Fm/C', aggregate, 48), false);
});

function initialCompositionOperation(overrides = {}) {
  const tracks = Array.from({ length: 8 }, (_, index) => ({
    bar: index + 1,
    start16th: 0,
    duration16ths: 8,
    kind: 'note',
    midi: 60 + (index % 3)
  })).flatMap(note => [note, {
    bar: note.bar,
    start16th: 8,
    duration16ths: 8,
    kind: 'rest',
    midi: null
  }]);
  return {
    type: 'draft_song_composition',
    title: 'Synthetic open draft',
    key: 'C',
    meter: { numerator: 4, denominator: 4 },
    tempoMap: [{ bar: 1, bpm: 120, feltPulse: 'steady quarter-note pulse' }],
    sections: [
      { name: 'A', kind: 'opening', purpose: 'Introduce the supplied musical idea.', barCount: 4, roles: ['guitar'] },
      { name: 'B', kind: 'continuation', purpose: 'Develop the supplied musical idea.', barCount: 4, roles: ['guitar'] }
    ],
    tracks: [{ id: 'guitar', name: 'Guitar', role: 'guitar', behavior: 'A compact repeated note-and-rest phrase.', events: tracks }],
    harmony: Array.from({ length: 8 }, (_, index) => ({
      bar: index + 1,
      start16th: 0,
      duration16ths: 16,
      symbol: 'C',
      bassMidi: 36,
      voicingMidi: [48, 52, 55]
    })),
    explanation: 'A synthetic test response based only on the supplied brief.',
    ...overrides
  };
}

function response(operations) {
  return {
    summary: 'A bounded synthetic proposal.',
    rationale: 'The test checks that the compiler persists real symbolic events as an open draft.',
    assumptions: [],
    questions: [],
    warnings: [],
    keep: [],
    noChange: [],
    operations
  };
}

function compileInitialDraft(operation = initialCompositionOperation(), overrides = {}) {
  return compileCoproducerProposal({
    document: blankSongPlan(),
    response: response([operation]),
    idSeed: messageId,
    requestMode: 'conversation',
    requestMessage: 'Use my brief to compose a short symbolic draft.',
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId, ...overrides }
  });
}

function withAuthoredHarmony(document) {
  const result = structuredClone(document);
  const composition = result.composition;
  const authoredTrack = {
    id: 'harmony', declaration: 'V:harmony name="Authored harmony"',
    bars: Array.from({ length: composition.barCount }, () => '[=C,=E,=G,]16')
  };
  const existingIndex = composition.score.tracks.findIndex(track => track.id === authoredTrack.id);
  if (existingIndex >= 0) composition.score.tracks[existingIndex] = authoredTrack;
  else composition.score.tracks.push(authoredTrack);
  composition.rehearsal = deriveCompositionRehearsal(composition, composition.score);
  return validateSongPlanDocument(result);
}

function voicingProposal(document, changeOverrides = {}, { messageSeed = 'effective-voicing-regression' } = {}) {
  const instance = document.sectionInstances[0];
  const selection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [], phraseIds: []
  }, instance.id);
  const compositionContext = buildCompositionSelectionContext(document, revisionId, selection);
  return compileCoproducerProposal({
    document,
    response: response([{
      type: 'change_composition_voicing', sectionInstanceId: instance.id, firstBar: 1, barCount: 1,
      changes: [{ eventId: compositionContext.harmony[0].eventId, symbol: null, bassMidi: 36, voicingMidi: [48, 52, 60], ...changeOverrides }],
      explanation: 'Change the exact authored chord voicing while preserving timing and other parts.'
    }]),
    idSeed: stableUuid(messageSeed),
    context: { kind: 'section_instance', id: instance.id, section: instance, basePlanRevisionId: revisionId, compositionSelection: selection, compositionContext },
    requestMessage: 'Change the chord voicing while preserving its symbol and independent bass.'
  });
}

function scoredReorderFixture() {
  const initial = initialCompositionOperation();
  return compileInitialDraft({
    ...initial,
    tempoMap: [
      { bar: 1, bpm: 120, feltPulse: 'Opening pulse' },
      { bar: 5, bpm: 90, feltPulse: 'Slower continuation pulse' }
    ],
    tracks: initial.tracks.map(track => ({
      ...track,
      events: track.events.map(event => event.kind === 'note'
        ? { ...event, midi: event.bar <= 4 ? 60 : 67 }
        : event)
    }))
  });
}

test('scored reorder guard preserves distinct section notes, tempo changes, and stable occurrence anchors', () => {
  const proposal = scoredReorderFixture();
  const document = proposal.afterDocument;
  const before = structuredClone(document);
  const bars = document.composition.score.tracks[0].bars;
  assert.notEqual(bars[0], bars[4]);
  assert.match(bars[0], /\[Q:1\/4=120\]/);
  assert.match(bars[4], /\[Q:1\/4=90\]/);
  assert.deepEqual(document.composition.sections.map(section => section.sectionInstanceId),
    document.sectionInstances.map(instance => instance.id));

  assert.throws(() => assertScoredOccurrenceReorderSupported(document), error =>
    error.status === 409 && error.code === 'composition_form_edit_unsupported'
      && /notes, harmony, tempo changes, and section anchors together/.test(error.message));
  assert.deepEqual(document, before);
});

test('rejected scored reorder leaves the source revision receipt valid and rejects a different base revision', () => {
  const proposal = scoredReorderFixture();
  assert.throws(() => assertScoredOccurrenceReorderSupported(proposal.afterDocument),
    error => error.code === 'composition_form_edit_unsupported');
  const saved = {
    beforeDocument: proposal.beforeDocument,
    afterDocument: proposal.afterDocument,
    operations: proposal.operations,
    baseRevisionId: revisionId
  };
  assert.equal(validateStoredCompositionProposal(saved), true);
  assert.throws(() => validateStoredCompositionProposal({
    ...saved, baseRevisionId: stableUuid('wrong-base-after-rejected-scored-reorder')
  }), error => error.status === 409);
});

test('proposal compiler rejects occurrence-only reordering of a saved score atomically', () => {
  const document = scoredReorderFixture().afterDocument;
  const before = structuredClone(document);
  assert.throws(() => compileCoproducerProposal({
    document,
    response: response([{ type: 'reorder_occurrence', instanceId: document.sectionInstances[0].id, toOrder: 2 }]),
    idSeed: stableUuid('scored-reorder-compiler-regression'),
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId },
    requestMessage: 'Move the opening section after the continuation.'
  }), error => error.status === 409 && error.code === 'composition_form_edit_unsupported');
  assert.deepEqual(document, before);
});

test('unscored occurrence reorder remains supported with its original stable identities', () => {
  const document = scoredReorderFixture().afterDocument;
  delete document.composition;
  document.schemaVersion = 1;
  const ids = document.sectionInstances.map(instance => instance.id);
  assert.doesNotThrow(() => assertScoredOccurrenceReorderSupported(document));
  const proposal = compileCoproducerProposal({
    document,
    response: response([{ type: 'reorder_occurrence', instanceId: ids[0], toOrder: 2 }]),
    idSeed: stableUuid('unscored-reorder-regression'),
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId },
    requestMessage: 'Move the opening section after the continuation.'
  });
  assert.deepEqual(proposal.afterDocument.sectionInstances.map(instance => instance.id), [...ids].reverse());
  assert.deepEqual(proposal.beforeDocument.sectionInstances.map(instance => instance.id), ids);
  assert.deepEqual(document.sectionInstances.map(instance => instance.id), ids);
});

function mockRequest(operation = initialCompositionOperation()) {
  return {
    baseRevisionId: revisionId,
    mode: 'conversation',
    message: 'Use my brief to compose a short symbolic draft.',
    context: { kind: 'song', id: songId },
    materials: { lyrics: '', referenceNotes: 'Synthetic test brief; no saved Song material.' }
  };
}

const foundryOptions = {
  endpoint: 'https://<ai-resource>.services.ai.azure.com/openai/v1',
  deployment: 'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},
  credential: { async getToken() { return { token: 'synthetic-test-token' }; } },
  timeoutSignal: () => new AbortController().signal
};

function proposalSource(document = blankSongPlan()) {
  return {
    song: { id: songId, name: 'Synthetic Song' },
    plan: { id: planId, currentRevision: { id: revisionId, revisionNumber: 1, document } },
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId },
    conversationHistory: [],
    conversationIdeas: []
  };
}

function selectedPartContext(document) {
  const section = document.composition.sections[0];
  const instance = document.sectionInstances.find(item => item.id === section.sectionInstanceId);
  const preliminarySelection = normalizeCompositionSelection({
    targetKind: 'part', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: section.firstBar, barCount: section.barCount, partId: 'guitar', role: 'guitar', eventIds: [], phraseIds: [section.motifIds[0]]
  }, instance.id);
  const preliminary = buildCompositionSelectionContext(document, revisionId, preliminarySelection);
  const eventIds = preliminary.events.filter(event => event.partId === 'guitar').map(event => event.eventId);
  const selection = normalizeCompositionSelection({ ...preliminarySelection, eventIds }, instance.id);
  return {
    context: {
      kind: 'section_instance', id: instance.id, section: instance, basePlanRevisionId: revisionId,
      compositionSelection: selection,
      compositionContext: buildCompositionSelectionContext(document, revisionId, selection)
    },
    section,
    instance,
    selection,
    eventIds
  };
}

test('blank whole-Song compilation creates canonical timed events and harmony with open, unapproved provenance', () => {
  const proposal = compileInitialDraft();
  const operation = proposal.operations[0];
  const document = validateSongPlanDocument(proposal.afterDocument);

  assert.equal(document.schemaVersion, 2);
  assert.equal(document.composition.barCount, 8);
  assert.equal(document.composition.reviewState, 'review_required');
  assert.equal(document.composition.motifs.length, 2);
  assert.equal(document.composition.harmony.length, 8);
  assert.equal(document.composition.score.tracks[0].bars.length, 8);
  assert.ok(document.composition.score.tracks.some(track => track.id === 'harmony'));
  assert.match(document.composition.score.tracks.find(track => track.id === 'harmony').bars[0], /\[.*\]16$/);
  assert.equal(operation.type, 'draft_song_composition');
  assert.equal(operation.basePlanRevisionId, revisionId);
  assert.equal(operation.disposition, 'proposal_open');
  assert.ok(document.composition.motifs.every(motif => motif.sourceStatus === 'draft_choice'));
  assert.ok(document.composition.harmony.every(chord => chord.sourceStatus === 'draft_choice'));
  assert.ok(document.sectionDefinitions.every(section => section.status === 'open' && section.preserveState === 'open'));
  assert.match(proposal.noChange[0], /open and unapproved/);
});

test('initial composition rejects mismatched chord voicing, nonblank Plans, and missing exact Song revision', () => {
  const mismatched = initialCompositionOperation({ harmony: initialCompositionOperation().harmony.map((chord, index) => index ? chord : { ...chord, symbol: 'F' }) });
  assert.throws(() => compileInitialDraft(mismatched), error => error.code === 'coproducer_response_invalid');

  const existingPlan = blankSongPlan();
  existingPlan.notes = 'Existing content';
  assert.throws(() => compileCoproducerProposal({
    document: existingPlan,
    response: response([initialCompositionOperation()]),
    idSeed: messageId,
    context: { kind: 'song', id: songId, basePlanRevisionId: revisionId }
  }), error => error.code === 'coproducer_response_invalid');

  assert.throws(() => compileCoproducerProposal({
    document: blankSongPlan(),
    response: response([initialCompositionOperation()]),
    idSeed: messageId,
    context: { kind: 'song', id: songId }
  }), error => error.status === 409);
});

test('frozen selection resolves canonical roles, parts, harmony, adjacent context, locks, and exact revision without lyrics', async () => {
  const compiled = compileInitialDraft();
  const source = structuredClone(compiled.afterDocument);
  source.sectionDefinitions[0].lyricsText = 'PRIVATE SELECTED TEST LYRIC';
  source.sectionDefinitions[1].lyricsText = 'UNRELATED PRIVATE TEST LYRIC';
  const current = validateSongPlanDocument(source);
  const section = current.composition.sections[0];
  const instance = current.sectionInstances[0];
  const selection = normalizeCompositionSelection({
    targetKind: 'part',
    sectionInstanceId: instance.id,
    occurrence: instance.occurrence,
    firstBar: section.firstBar,
    barCount: section.barCount,
    partId: null,
    role: 'guitar',
    eventIds: [],
    phraseIds: [section.motifIds[0]]
  }, instance.id);
  const resolved = await resolveCoproducerContext({}, {
    songId,
    baseRevisionId: revisionId,
    context: { kind: 'section_instance', id: instance.id, compositionSelection: selection },
    document: current,
    message: 'Replace the selected guitar phrase.'
  });

  assert.equal(resolved.basePlanRevisionId, revisionId);
  assert.equal(resolved.compositionContext.basePlanRevisionId, revisionId);
  assert.equal(resolved.compositionContext.selection.targetKind, 'part');
  assert.equal(resolved.compositionContext.parts[0].partId, 'guitar');
  assert.equal(resolved.compositionSelection.partId, 'guitar');
  assert.ok(resolved.compositionSelection.eventIds.length > 0);
  assert.ok(resolved.compositionContext.selectedEvents.every(event => event.partId === 'guitar'));
  assert.equal(resolved.compositionContext.instrumentRoles[0].state, 'composed');
  assert.equal(resolved.compositionContext.harmony.length, 4);
  assert.ok(resolved.compositionContext.adjacent.next.events.length > 0);
  assert.equal(resolved.compositionContext.locks.preserveState, 'open');
  assert.equal(resolved.compositionContext.lyricsContext.text, null);
  assert.equal(resolved.compositionContext.lyricsContext.privateContentOmitted, true);
  assert.equal(JSON.stringify(resolved.compositionContext).includes('PRIVATE'), false);

  const sectionWide = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [], phraseIds: []
  }, instance.id);
  const selected = buildCompositionSelectionContext(current, revisionId, sectionWide);
  assert.equal(selected.selection.targetKind, 'section');
  assert.ok(selected.events.length > 0);
  assert.ok(selected.contextSha256);
});

test('user-facing part roles bind to one score part and freeze exact in-range event IDs', () => {
  const seed = initialCompositionOperation();
  const pianoEvents = seed.tracks[0].events;
  const pianoDraft = initialCompositionOperation({
    sections: seed.sections.map(section => ({
      ...section,
      roles: ['slow bass pulse', 'ambient upper-register piano', 'harmony']
    })),
    tracks: [
      { id: 'piano_bass', name: 'Piano Bass Pulse', role: 'slow bass pulse', behavior: 'A slow bass pulse.', events: pianoEvents },
      { id: 'piano_upper', name: 'Piano Upper Tones', role: 'ambient upper-register piano', behavior: 'Ambient upper piano.', events: pianoEvents }
    ]
  });
  const document = compileInitialDraft(pianoDraft).afterDocument;
  const section = document.composition.sections[0];
  const instance = document.sectionInstances.find(item => item.id === section.sectionInstanceId);
  const raw = normalizeCompositionSelection({
    targetKind: 'part', sectionInstanceId: instance.id, occurrence: instance.occurrence,
    firstBar: section.firstBar, barCount: section.barCount, partId: null,
    role: 'ambient upper-register piano', eventIds: [], phraseIds: []
  }, instance.id);

  const resolved = resolveCompositionSelection(document, revisionId, raw);
  assert.equal(resolved.selection.partId, 'piano_upper');
  assert.equal(resolved.selection.eventIds.length, 8);
  assert.ok(resolved.compositionContext.selectedEvents.every(event => event.partId === 'piano_upper'));

  const unsupported = normalizeCompositionSelection({
    ...raw, role: 'harmony'
  }, instance.id);
  const resolvedHarmony = resolveCompositionSelection(document, revisionId, unsupported);
  assert.equal(resolvedHarmony.selection.partId, 'harmony');
  assert.ok(resolvedHarmony.compositionContext.selectedEvents.every(event => event.partId === 'harmony'));
});

test('bounded phrase replacement and rhythm edits preserve event identities and voicing edits preserve chord symbols', () => {
  const base = withAuthoredHarmony(compileInitialDraft().afterDocument);
  const partTarget = selectedPartContext(base);
  const partEvents = partTarget.context.compositionContext.events.filter(event => event.partId === 'guitar');
  const phraseOperation = {
    type: 'replace_composition_phrase',
    sectionInstanceId: partTarget.instance.id,
    firstBar: partTarget.section.firstBar,
    barCount: partTarget.section.barCount,
    phraseId: partTarget.section.motifIds[0],
    partId: 'guitar',
    role: 'guitar',
    eventIds: partTarget.eventIds,
    events: partEvents.map(event => ({
      sourceEventId: event.eventId,
      bar: event.globalBar,
      start16th: event.start16th,
      duration16ths: event.duration16ths,
      kind: event.kind,
      midi: event.kind === 'note' ? event.midi + 5 : null
    })),
    explanation: 'Synthetic pitch replacement for compiler coverage.'
  };
  const phrase = compileCoproducerProposal({
    document: base,
    response: response([phraseOperation]),
    idSeed: stableUuid('synthetic-phrase-proposal'),
    context: partTarget.context,
    requestMessage: 'Replace the guitar phrase with changed notes.'
  });
  assert.ok(phrase.operations[0].changedEventIds.length > 0);
  assert.equal(phrase.operations[0].basePlanRevisionId, revisionId);
  assert.equal(validateSongPlanDocument(phrase.afterDocument).composition.reviewState, 'review_required');

  const rhythmOperation = {
    ...phraseOperation,
    type: 'change_composition_rhythm',
    events: partEvents.map(event => ({
      sourceEventId: event.eventId,
      bar: event.globalBar,
      start16th: event.kind === 'note' ? 0 : 4,
      duration16ths: event.kind === 'note' ? 4 : 12,
      kind: event.kind,
      midi: event.kind === 'note' ? event.midi : null
    })),
    explanation: 'Synthetic timing-only change for compiler coverage.'
  };
  const rhythm = compileCoproducerProposal({
    document: base,
    response: response([rhythmOperation]),
    idSeed: stableUuid('synthetic-rhythm-proposal'),
    context: partTarget.context,
    requestMessage: 'Change the rhythm of the guitar phrase.'
  });
  assert.equal(rhythm.operations[0].type, 'change_composition_rhythm');
  assert.equal(rhythm.operations[0].changedEventIds.length, partTarget.eventIds.length);
  assert.ok(rhythm.operations[0].changes.every(event => event.sourceEventId));

  const harmonyBase = withAuthoredHarmony(base);
  const firstChord = buildCompositionSelectionContext(harmonyBase, revisionId, normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: partTarget.instance.id, occurrence: 1,
    firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [], phraseIds: []
  }, partTarget.instance.id)).harmony[0];
  const harmonySelection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: partTarget.instance.id, occurrence: 1,
    firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [firstChord.eventId], phraseIds: []
  }, partTarget.instance.id);
  const harmonyContext = {
    kind: 'section_instance', id: partTarget.instance.id, section: partTarget.instance, basePlanRevisionId: revisionId,
    compositionSelection: harmonySelection,
    compositionContext: buildCompositionSelectionContext(harmonyBase, revisionId, harmonySelection)
  };
  const voicing = compileCoproducerProposal({
    document: harmonyBase,
    response: response([{
      type: 'change_composition_voicing', sectionInstanceId: partTarget.instance.id,
      firstBar: 1, barCount: 1,
      changes: [{ eventId: firstChord.eventId, symbol: null, bassMidi: 36, voicingMidi: [48, 52, 60] }],
      explanation: 'Synthetic voicing-only change for compiler coverage.'
    }]),
    idSeed: stableUuid('synthetic-voicing-proposal'),
    context: harmonyContext,
    requestMessage: 'Change the chord voicing while keeping its chord symbol.'
  });
  assert.equal(voicing.operations[0].type, 'change_composition_voicing');
  assert.equal(voicing.afterDocument.composition.harmony[0].symbol, 'C');
  assert.deepEqual(voicing.afterDocument.composition.harmony[0].voicingMidi, [48, 52, 60]);

  const reharmonized = compileCoproducerProposal({
    document: harmonyBase,
    response: response([{
      type: 'change_composition_harmony', sectionInstanceId: partTarget.instance.id,
      firstBar: 1, barCount: 1,
      changes: [{ eventId: firstChord.eventId, symbol: 'F/C', bassMidi: 36, voicingMidi: [48, 53, 57] }],
      explanation: 'Synthetic chord-symbol change for compiler coverage.'
    }]),
    idSeed: stableUuid('synthetic-harmony-proposal'),
    context: harmonyContext,
    requestMessage: 'Reharmonize the first chord.'
  });
  assert.equal(reharmonized.operations[0].type, 'change_composition_harmony');
  assert.equal(reharmonized.afterDocument.composition.harmony[0].symbol, 'F/C');
  assert.deepEqual(reharmonized.afterDocument.composition.harmony[0].voicingMidi, [48, 53, 57]);
  assert.notEqual(reharmonized.afterDocument.composition.score.tracks[1].bars[0], harmonyBase.composition.score.tracks[1].bars[0]);
  assert.notEqual(reharmonized.afterDocument.composition.rehearsal.abc, harmonyBase.composition.rehearsal.abc);
  assert.notEqual(reharmonized.afterDocument.composition.rehearsal.sha256, harmonyBase.composition.rehearsal.sha256);
  assert.notEqual(reharmonized.afterDocument.composition.rehearsal.sectionTunes[0].sha256,
    harmonyBase.composition.rehearsal.sectionTunes[0].sha256);
  const beforeProjection = describeCompositionProjection(harmonyBase.composition, revisionId, { selected: true });
  const afterProjection = describeCompositionProjection(reharmonized.afterDocument.composition, revisionId, { selected: true });
  assert.equal(beforeProjection.status, 'ready');
  assert.equal(afterProjection.status, 'ready');
  assert.notEqual(afterProjection.candidateAbcSha256, beforeProjection.candidateAbcSha256);
  const compileCommit = (document, currentRevisionId) => compileSongCommit({
    song: { id: songId, projectId: stableUuid('reharmony-commit-project') },
    plan: { songPlanId: planId, currentRevision: { id: currentRevisionId, revisionNumber: 1, document } },
    renderer: { modelId: 'yue2-q4', backend: 'cuda', revision: 'synthetic-revision', imageDigest: `sha256:${'a'.repeat(64)}`, configured: true },
    envelope: validateCommitEnvelope({
      planRevisionId: currentRevisionId, commitId: stableUuid(`reharmony-commit:${currentRevisionId}`),
      clientGenerationId: stableUuid(`reharmony-generation:${currentRevisionId}`),
      idempotencyKey: `reharmony-regression:${currentRevisionId}`, createdAt: '2026-09-28T12:00:00.000Z',
      settings: { seed: 1234, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0,
        semantic_max_tokens: 2048, unresolvedAsInstrumental: true, useCompositionProjection: true }
    })
  });
  const originalCommit = compileCommit(harmonyBase, revisionId);
  const reharmonizedCommit = compileCommit(reharmonized.afterDocument, stableUuid('reharmonized-result-revision'));
  assert.equal(originalCommit.readiness.ready, false, JSON.stringify(originalCommit.readiness.items));
  assert.equal(reharmonizedCommit.readiness.ready, false, JSON.stringify(reharmonizedCommit.readiness.items));
  assert.equal(originalCommit.request.options.abc, undefined);
  assert.equal(reharmonizedCommit.request.options.abc, undefined);
  assert.notEqual(reharmonizedCommit.compositionProjection.candidateAbcSha256, originalCommit.compositionProjection.candidateAbcSha256);
  assert.notEqual(reharmonizedCommit.manifestSha256, originalCommit.manifestSha256);
  assert.equal(validateStoredCompositionProposal({
    beforeDocument: reharmonized.beforeDocument,
    afterDocument: reharmonized.afterDocument,
    operations: reharmonized.operations,
    baseRevisionId: revisionId
  }), true);
  const shiftedRange = structuredClone(reharmonized);
  shiftedRange.operations[0].firstBar = 2;
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: shiftedRange.beforeDocument,
    afterDocument: shiftedRange.afterDocument,
    operations: shiftedRange.operations,
    baseRevisionId: revisionId
  }), /does not contain the exact base chord event/);
  const falsifiedChordBar = structuredClone(reharmonized);
  falsifiedChordBar.operations[0].harmonyChanges[0].firstBar = 4;
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: falsifiedChordBar.beforeDocument,
    afterDocument: falsifiedChordBar.afterDocument,
    operations: falsifiedChordBar.operations,
    baseRevisionId: revisionId
  }), /does not contain the exact base chord event/);
});

test('canonical validation binds explicit harmony metadata to its exact authored score events', () => {
  const document = withAuthoredHarmony(compileInitialDraft().afterDocument);
  assert.doesNotThrow(() => validateSongPlanDocument(document));
  const tampered = structuredClone(document);
  tampered.composition.score.tracks.find(track => track.id === 'harmony').bars[0] = '[=C,=F,=G,]16';
  tampered.composition.rehearsal = deriveCompositionRehearsal(tampered.composition, tampered.composition.score);
  assert.throws(() => validateSongPlanDocument(tampered), /pitches disagree with the persisted harmony voicing/);

  const extraHarmonyNote = structuredClone(document);
  extraHarmonyNote.composition.harmony[0].duration16ths = 8;
  extraHarmonyNote.composition.score.tracks.find(track => track.id === 'harmony').bars[0] = '[=C,=E,=G,]8 =D8';
  extraHarmonyNote.composition.rehearsal = deriveCompositionRehearsal(extraHarmonyNote.composition, extraHarmonyNote.composition.score);
  assert.throws(() => validateSongPlanDocument(extraHarmonyNote), /contains an unmapped single-note event/);
});

test('authored voicing edits change retained export and Commit candidate hash without dispatching legacy notation', () => {
  const base = withAuthoredHarmony(compileInitialDraft().afterDocument);
  const before = structuredClone(base);
  const proposal = voicingProposal(base);
  const after = proposal.afterDocument;
  const original = base.composition;
  const edited = after.composition;
  assert.equal(edited.harmony[0].symbol, original.harmony[0].symbol);
  assert.equal(edited.harmony[0].bassMidi, original.harmony[0].bassMidi);
  assert.deepEqual(edited.harmony[0].voicingMidi, [48, 52, 60]);
  assert.deepEqual(edited.score.tracks[0], original.score.tracks[0]);
  assert.deepEqual(edited.score.tracks[1].bars.slice(1), original.score.tracks[1].bars.slice(1));
  assert.notEqual(edited.score.tracks[1].bars[0], original.score.tracks[1].bars[0]);
  assert.notEqual(edited.rehearsal.abc, original.rehearsal.abc);
  assert.notEqual(edited.rehearsal.sha256, original.rehearsal.sha256);
  assert.notEqual(edited.rehearsal.sectionTunes[0].sha256, original.rehearsal.sectionTunes[0].sha256);
  assert.deepEqual(edited.rehearsal.sectionTunes.slice(1), original.rehearsal.sectionTunes.slice(1));
  const selection = proposal.operations[0].compositionSelection;
  const beforeContext = buildCompositionSelectionContext(base, revisionId, selection);
  const afterContext = buildCompositionSelectionContext(after, revisionId, selection);
  assert.deepEqual(afterContext.events.map(event => event.eventId), beforeContext.events.map(event => event.eventId));
  assert.deepEqual(afterContext.harmony.map(event => event.eventId), beforeContext.harmony.map(event => event.eventId));
  const beforeProjection = describeCompositionProjection(original, revisionId, { selected: true });
  const afterProjection = describeCompositionProjection(edited, revisionId, { selected: true });
  assert.equal(beforeProjection.status, 'ready');
  assert.equal(afterProjection.status, 'ready');
  assert.notEqual(afterProjection.candidateAbcSha256, beforeProjection.candidateAbcSha256);
  const compile = (document, currentRevisionId) => compileSongCommit({
    song: { id: songId, projectId: stableUuid('voicing-commit-project') },
    plan: { songPlanId: planId, currentRevision: { id: currentRevisionId, revisionNumber: 1, document } },
    envelope: validateCommitEnvelope({
      planRevisionId: currentRevisionId, commitId: stableUuid(`voicing-commit:${currentRevisionId}`),
      clientGenerationId: stableUuid(`voicing-generation:${currentRevisionId}`),
      idempotencyKey: `voicing-regression:${currentRevisionId}`, createdAt: '2026-09-28T12:00:00.000Z',
      settings: { seed: 1234, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0,
        semantic_max_tokens: 2048, unresolvedAsInstrumental: true, useCompositionProjection: true }
    }),
    renderer: { modelId: 'yue2-q4', backend: 'cuda', revision: 'synthetic-revision', imageDigest: `sha256:${'a'.repeat(64)}`, configured: true }
  });
  const originalCommit = compile(base, revisionId);
  const editedCommit = compile(after, stableUuid('voicing-result-revision'));
  assert.equal(originalCommit.readiness.ready, false, JSON.stringify(originalCommit.readiness.items));
  assert.equal(editedCommit.readiness.ready, false, JSON.stringify(editedCommit.readiness.items));
  assert.equal(originalCommit.request.options.abc, undefined);
  assert.equal(editedCommit.request.options.abc, undefined);
  assert.notEqual(originalCommit.compositionProjection.candidateAbcSha256, editedCommit.compositionProjection.candidateAbcSha256);
  assert.notEqual(originalCommit.manifestSha256, editedCommit.manifestSha256);
  assert.deepEqual(base, before);
});

test('voicing proposals reject missing, mismatched, ambiguous, tied, and independent-bass mappings without source changes', () => {
  const mismatchedScore = withAuthoredHarmony(compileInitialDraft().afterDocument);
  mismatchedScore.composition.score.tracks.find(track => track.id === 'harmony').bars[0] = '[=C,=F,=G,]16';
  mismatchedScore.composition.rehearsal = deriveCompositionRehearsal(mismatchedScore.composition, mismatchedScore.composition.score);
  assert.throws(() => validateSongPlanDocument(mismatchedScore), /pitches disagree with the persisted harmony voicing/);

  const ambiguousBinding = withAuthoredHarmony(compileInitialDraft().afterDocument);
  ambiguousBinding.composition.harmony.push(structuredClone(ambiguousBinding.composition.harmony[0]));
  assert.throws(() => validateSongPlanDocument(ambiguousBinding), /Multiple harmony metadata events bind to the same score chord/);

  const cases = [
    { name: 'metadata only', source: () => {
      const document = compileInitialDraft().afterDocument;
      document.composition.score.tracks = document.composition.score.tracks.filter(track => track.id !== 'harmony');
      document.composition.rehearsal = deriveCompositionRehearsal(document.composition, document.composition.score);
      return document;
    }, change: {} },
    { name: 'tied chord', mutate: document => {
      document.composition.score.tracks.find(track => track.id === 'harmony').bars[0] += '-';
    }, change: {} },
    { name: 'independent bass change', change: { bassMidi: 48 } },
    { name: 'bass-only no-op score', change: { bassMidi: 48, voicingMidi: [48, 52, 55] } }
  ];
  for (const item of cases) {
    const document = item.source ? item.source() : withAuthoredHarmony(compileInitialDraft().afterDocument);
    item.mutate?.(document);
    document.composition.rehearsal = deriveCompositionRehearsal(document.composition, document.composition.score);
    const before = structuredClone(document);
    assert.throws(() => voicingProposal(document, item.change), error =>
      error.status === 409 && error.code === 'composition_voicing_unsupported', item.name);
    assert.deepEqual(document, before, item.name);
  }
});

test('voicing Apply replay rejects unchanged score, unrelated part changes, and stale base revision', () => {
  const proposal = voicingProposal(withAuthoredHarmony(compileInitialDraft().afterDocument));
  const saved = { beforeDocument: proposal.beforeDocument, afterDocument: proposal.afterDocument,
    operations: proposal.operations, baseRevisionId: revisionId };
  assert.equal(validateStoredCompositionProposal(saved), true);
  const unchangedScore = structuredClone(proposal.afterDocument);
  unchangedScore.composition.score.tracks = structuredClone(proposal.beforeDocument.composition.score.tracks);
  unchangedScore.composition.rehearsal = deriveCompositionRehearsal(unchangedScore.composition, unchangedScore.composition.score);
  assert.throws(() => validateStoredCompositionProposal({ ...saved, afterDocument: unchangedScore }), /does not reproduce its exact authored score changes/);
  const unrelatedPart = structuredClone(proposal.afterDocument);
  unrelatedPart.composition.score.tracks[0].bars[0] = '=D8 z8';
  unrelatedPart.composition.rehearsal = deriveCompositionRehearsal(unrelatedPart.composition, unrelatedPart.composition.score);
  assert.throws(() => validateStoredCompositionProposal({ ...saved, afterDocument: unrelatedPart }), /outside its selected part\/range/);
  assert.throws(() => validateStoredCompositionProposal({ ...saved, baseRevisionId: stableUuid('stale-voicing-base') }), /frozen selection and base revision/);
});

test('saved composition proposals replay their receipts before Apply', () => {
  const initial = compileInitialDraft();
  assert.equal(validateStoredCompositionProposal({
    beforeDocument: initial.beforeDocument,
    afterDocument: initial.afterDocument,
    operations: initial.operations,
    baseRevisionId: revisionId
  }), true);
  const tamperedInitial = structuredClone(initial.afterDocument);
  tamperedInitial.composition.harmony[0].symbol = 'F';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: initial.beforeDocument,
    afterDocument: tamperedInitial,
    operations: initial.operations,
    baseRevisionId: revisionId
  }), /initial composition output does not match its open-draft receipt/);

  const base = withAuthoredHarmony(initial.afterDocument);
  const target = selectedPartContext(base);
  const events = target.context.compositionContext.events.filter(event => event.partId === 'guitar');
  const bounded = compileCoproducerProposal({
    document: base,
    response: response([{
      type: 'replace_composition_phrase',
      sectionInstanceId: target.instance.id,
      firstBar: target.section.firstBar,
      barCount: target.section.barCount,
      phraseId: target.section.motifIds[0],
      partId: 'guitar', role: 'guitar', eventIds: target.eventIds,
      events: events.map(event => ({ sourceEventId: event.eventId, bar: event.globalBar, start16th: event.start16th,
        duration16ths: event.duration16ths, kind: event.kind, midi: event.kind === 'note' ? event.midi + 5 : null })),
      explanation: 'Synthetic edit for persisted proposal receipt verification.'
    }]),
    idSeed: stableUuid('synthetic-stored-composition-proposal'),
    context: target.context,
    requestMessage: 'Replace the selected guitar phrase.'
  });
  assert.equal(validateStoredCompositionProposal({
    beforeDocument: bounded.beforeDocument,
    afterDocument: bounded.afterDocument,
    operations: bounded.operations,
    baseRevisionId: revisionId
  }), true);
  assert.deepEqual(bounded.operations[0].compositionSelection, target.context.compositionSelection);

  const mislabeledRhythm = structuredClone(bounded);
  mislabeledRhythm.operations[0].type = 'change_composition_rhythm';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: mislabeledRhythm.beforeDocument,
    afterDocument: mislabeledRhythm.afterDocument,
    operations: mislabeledRhythm.operations,
    baseRevisionId: revisionId
  }), /timing only; pitch, rests, and event count must remain fixed/);

  const mislabeledRoleOperation = structuredClone(bounded);
  mislabeledRoleOperation.operations[0].type = 'replace_instrument_role_phrase';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: mislabeledRoleOperation.beforeDocument,
    afterDocument: mislabeledRoleOperation.afterDocument,
    operations: mislabeledRoleOperation.operations,
    baseRevisionId: revisionId
  }), /provenance does not match the frozen proposal/);

  const unknownType = structuredClone(bounded);
  unknownType.operations[0].type = 'set_field';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: unknownType.beforeDocument,
    afterDocument: unknownType.afterDocument,
    operations: unknownType.operations,
    baseRevisionId: revisionId
  }), /without a recognized composition operation receipt/);

  const escapedSection = structuredClone(bounded);
  escapedSection.operations[0].sectionInstanceId = initial.afterDocument.sectionInstances[1].id;
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: escapedSection.beforeDocument,
    afterDocument: escapedSection.afterDocument,
    operations: escapedSection.operations,
    baseRevisionId: revisionId
  }), /escaped its frozen section occurrence or bar range/);

  const escapedRange = structuredClone(bounded);
  escapedRange.operations[0].barCount = target.section.barCount + 1;
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: escapedRange.beforeDocument,
    afterDocument: escapedRange.afterDocument,
    operations: escapedRange.operations,
    baseRevisionId: revisionId
  }), /escaped its frozen section occurrence or bar range/);

  const tamperedBounded = structuredClone(bounded.afterDocument);
  tamperedBounded.composition.score.tracks[0].bars[7] = 'z16';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: bounded.beforeDocument,
    afterDocument: tamperedBounded,
    operations: bounded.operations,
    baseRevisionId: revisionId
  }), /changed guitar outside its selected part\/range/);

  const sectionSelection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: target.instance.id, occurrence: target.instance.occurrence,
    firstBar: target.section.firstBar, barCount: target.section.barCount,
    partId: null, role: null, eventIds: [], phraseIds: []
  }, target.instance.id);
  const chord = buildCompositionSelectionContext(base, revisionId, sectionSelection).harmony[0];
  const chordSelection = normalizeCompositionSelection({
    ...sectionSelection, eventIds: [chord.eventId]
  }, target.instance.id);
  const chordContext = {
    kind: 'section_instance', id: target.instance.id, section: target.instance, basePlanRevisionId: revisionId,
    compositionSelection: chordSelection,
    compositionContext: buildCompositionSelectionContext(base, revisionId, chordSelection)
  };
  const voicing = compileCoproducerProposal({
    document: base,
    response: response([{
      type: 'change_composition_voicing', sectionInstanceId: target.instance.id,
      firstBar: chord.firstBar, barCount: chord.barCount,
      changes: [{ eventId: chord.eventId, symbol: null, bassMidi: 36, voicingMidi: [48, 52, 60] }],
      explanation: 'Synthetic voicing edit for Apply replay validation.'
    }]),
    idSeed: stableUuid('synthetic-persisted-voicing'),
    context: chordContext,
    requestMessage: 'Change the selected voicing.'
  });
  assert.equal(validateStoredCompositionProposal({
    beforeDocument: voicing.beforeDocument,
    afterDocument: voicing.afterDocument,
    operations: voicing.operations,
    baseRevisionId: revisionId
  }), true);

  const mislabeledHarmony = structuredClone(voicing);
  mislabeledHarmony.operations[0].type = 'change_composition_harmony';
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: mislabeledHarmony.beforeDocument,
    afterDocument: mislabeledHarmony.afterDocument,
    operations: mislabeledHarmony.operations,
    baseRevisionId: revisionId
  }), /reharmonization must change the chord symbol/);

  const partOnlyHarmony = structuredClone(voicing);
  const partSelection = normalizeCompositionSelection({
    ...sectionSelection, targetKind: 'part', partId: 'guitar', role: 'guitar', eventIds: [], phraseIds: []
  }, target.instance.id);
  const partContext = buildCompositionSelectionContext(base, revisionId, partSelection);
  partOnlyHarmony.operations[0].compositionSelection = partSelection;
  partOnlyHarmony.operations[0].selectionSha256 = partContext.selectionSha256;
  assert.throws(() => validateStoredCompositionProposal({
    beforeDocument: partOnlyHarmony.beforeDocument,
    afterDocument: partOnlyHarmony.afterDocument,
    operations: partOnlyHarmony.operations,
    baseRevisionId: revisionId
  }), /section or phrase chord-event selection/);
});

test('request normalization pins stable selection identities and rejects incomplete part targets', () => {
  const valid = validateCoproducerRequest({
    baseRevisionId: revisionId,
    message: 'Replace the selected guitar phrase.',
    context: {
      kind: 'section_instance',
      id: 'a7d0906a-d991-44f5-8d5e-3fd1cb7782e6',
      compositionSelection: {
        targetKind: 'part',
        sectionInstanceId: 'a7d0906a-d991-44f5-8d5e-3fd1cb7782e6',
        occurrence: 1, firstBar: 1, barCount: 4, partId: 'guitar', role: 'guitar', eventIds: [], phraseIds: []
      }
    }
  });
  assert.equal(valid.context.compositionSelection.targetKind, 'part');
  assert.equal(valid.context.compositionSelection.sectionInstanceId, valid.context.id);
  assert.throws(() => validateCoproducerRequest({
    baseRevisionId: revisionId,
    message: 'Replace the selected guitar phrase.',
    context: {
      kind: 'section_instance', id: 'a7d0906a-d991-44f5-8d5e-3fd1cb7782e6',
      compositionSelection: { targetKind: 'part', sectionInstanceId: 'a7d0906a-d991-44f5-8d5e-3fd1cb7782e6', occurrence: 1, firstBar: 1, barCount: 4, partId: null, role: null, eventIds: [], phraseIds: [] }
    }
  }), /requires a part ID or instrument role/);
});

test('conversation provider uses deterministic mock responses for initial-draft schema, malformed output, and provider failure', async () => {
  const rawProposal = response([initialCompositionOperation()]);
  let requestBody;
  const result = await invokeFoundryCoproducer({ request: mockRequest(), source: proposalSource(), diagnostic: { messageId } }, {
    ...foundryOptions,
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        status: 'completed', model: 'gpt-6-luna-2026-09-22',
        output_text: JSON.stringify(rawProposal),
        usage: { input_tokens: 200, output_tokens: 400, total_tokens: 600 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  const operationSchemas = requestBody.text.format.schema.properties.operations.anyOf;
  assert.ok(operationSchemas.some(schema => schema.properties?.type?.enum?.includes('draft_song_composition')));
  assert.match(requestBody.instructions, /short 8–16-bar score from the supplied user brief/);
  assert.equal(requestBody.store, false);
  assert.equal(result.structuredProposal.operations[0].type, 'draft_song_composition');

  await assert.rejects(invokeFoundryCoproducer({ request: mockRequest(), source: proposalSource() }, {
    ...foundryOptions,
    fetchImpl: async () => new Response(JSON.stringify({ status: 'completed', model: 'gpt-6-luna-2026-09-22', output_text: '{bad json' }), { status: 200 })
  }), error => error.code === 'coproducer_invalid_response');

  await assert.rejects(invokeFoundryCoproducer({ request: mockRequest(), source: proposalSource() }, {
    ...foundryOptions,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'synthetic provider failure' } }), { status: 503 })
  }), error => error.code === 'coproducer_provider_failure');
});
