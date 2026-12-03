import test from 'node:test';
import assert from 'node:assert/strict';
import { compileConversationConnectedSong, planSectionsFromDraft, validateConversationDraft } from '../src/conversation-plan.mjs';
import { validateConversationProposalIntegrity } from '../src/conversation-proposal-integrity.mjs';
import { validateConnectedIdeaReferences } from '../src/coproducer-repository.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { bridgeConnectedSongToComposition } from '../src/connected-song-composition-bridge.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { stableJson } from '../src/domain.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const songId = '33333333-3333-4333-8333-333333333333';
const idSeed = '8d334522-96e4-4d4a-9d88-0bd312af4801';
const baseRevisionId = 'd5b6d819-3eab-4fa0-9316-48d38a1ec5b7';

function plannedFixture(options = {}) {
  const fixture = connectedSongFixture(options);
  const sections = planSectionsFromDraft(fixture.document.conversationDraft);
  fixture.document.sectionDefinitions = sections.definitions;
  fixture.document.sectionInstances = sections.instances;
  return fixture;
}

function compileFixture(options = {}) {
  const fixture = plannedFixture(options);
  const before = stableJson(fixture.document);
  const compiled = compileConversationConnectedSong({
    document: fixture.document,
    song: fixture.song,
    idSeed,
    availableIdeas: fixture.availableIdeas
  });
  compiled.afterDocument.schemaVersion = 2;
  compiled.afterDocument.composition = bridgeConnectedSongToComposition({
    document: fixture.document,
    planRevisionId: baseRevisionId,
    connectedSong: compiled.operation.connectedSong
  });
  compiled.afterDocument = validateSongPlanDocument(compiled.afterDocument);
  return { ...fixture, before, compiled, artifact: compiled.operation.connectedSong };
}

function findSection(artifact, sequenceId) {
  return artifact.sections.find(section => section.sequenceId.toLowerCase() === sequenceId.toLowerCase());
}

function noteEvents(artifact, phraseKey, sequenceId, firstBar, barCount) {
  return artifact.score.events
    .filter(event => event.kind === 'note'
      && event.sourcePhraseKey === phraseKey
      && event.sourceSequenceId.toLowerCase() === sequenceId.toLowerCase()
      && event.bar >= firstBar
      && event.bar < firstBar + barCount)
    .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
}

function phraseContour(events, firstBar) {
  return events.map(event => [event.bar - firstBar, event.start16th, event.duration16ths, event.midi]);
}

function threeNoteCells(events, ticksPerBar) {
  const cells = new Set();
  for (let i = 0; i + 2 < events.length; i += 1) {
    const [a, b, c] = events.slice(i, i + 3);
    const onset = event => (event.bar - 1) * ticksPerBar + event.start16th;
    cells.add(stableJson([
      b.midi - a.midi,
      c.midi - b.midi,
      a.duration16ths,
      b.duration16ths,
      onset(b) - onset(a),
      onset(c) - onset(b)
    ]));
  }
  return cells;
}

function fastWindowSignature(artifact, firstBar, barCount) {
  return stableJson(artifact.score.events
    .filter(event => event.bar >= firstBar && event.bar < firstBar + barCount)
    .map(event => [event.bar - firstBar, event.voiceId, event.start16th, event.duration16ths,
      event.kind, event.midi, event.drumName, event.symbol, event.voicingMidi])
    .sort((a, b) => a[0] - b[0] || a[2] - b[2] || String(a[1]).localeCompare(String(b[1]))));
}

test('connected Plan draft uses real hook, picked-link, handoff, and evolving full-span score events', () => {
  const { artifact } = compileFixture();
  const { openingSequenceId, pickedSequenceId, fastSequenceId, returnSequenceId } = artifact.sharedBrief;
  const opening = findSection(artifact, openingSequenceId);
  const picked = findSection(artifact, pickedSequenceId);
  const fast = findSection(artifact, fastSequenceId);
  const returned = findSection(artifact, returnSequenceId);

  assert.equal(artifact.reviewState, 'draft');
  assert.equal(artifact.userAccepted, false);
  assert.equal(artifact.score.barCount, artifact.barCount);
  assert.equal(artifact.barCount, artifact.sections.reduce((sum, section) => sum + section.barCount, 0));
  assert.deepEqual(
    phraseContour(noteEvents(artifact, artifact.sharedBrief.hookPhraseKey, openingSequenceId, opening.firstBar, 4), opening.firstBar),
    phraseContour(noteEvents(artifact, artifact.sharedBrief.hookPhraseKey, returnSequenceId, returned.firstBar, 4), returned.firstBar),
    'the same actual hook contour, rhythm, and pitches must return'
  );

  const hookCells = threeNoteCells(noteEvents(artifact, artifact.sharedBrief.hookPhraseKey, openingSequenceId, opening.firstBar, 4), artifact.score.ticksPerBar);
  const pickedNotes = artifact.score.events
    .filter(event => event.kind === 'note' && event.sourceSequenceId.toLowerCase() === pickedSequenceId.toLowerCase())
    .sort((a, b) => a.bar - b.bar || a.start16th - b.start16th);
  assert.ok([...threeNoteCells(pickedNotes, artifact.score.ticksPerBar)].some(cell => hookCells.has(cell)),
    'the picked section must carry an actual three-note hook rhythm and interval cell');

  assert.equal(artifact.transitions.length, artifact.sections.length - 1);
  for (const [index, transition] of artifact.transitions.entries()) {
    const authored = artifact.score.events.filter(event => event.sourceKind === 'transition'
      && event.bar >= transition.firstBar
      && event.bar < transition.firstBar + transition.barCount
      && event.kind !== 'rest');
    const sourceTransition = artifact.source.transitions[index];
    assert.ok(authored.some(event => event.bar < transition.firstBar + sourceTransition.fromBars),
      `transition ${index + 1} needs actual events before the boundary`);
    assert.ok(authored.some(event => event.bar >= transition.firstBar + sourceTransition.fromBars),
      `transition ${index + 1} needs actual events after the boundary`);
  }

  const fastEvents = artifact.score.events.filter(event => event.bar >= fast.firstBar && event.bar < fast.firstBar + fast.barCount);
  for (let bar = fast.firstBar; bar < fast.firstBar + fast.barCount; bar += 1) {
    assert.ok(fastEvents.some(event => event.bar === bar && event.kind !== 'rest'), `fast movement bar ${bar} is authored`);
  }
  for (let offset = 0; offset < fast.barCount; offset += 4) {
    const cell = fastEvents.filter(event => event.bar >= fast.firstBar + offset && event.bar < fast.firstBar + offset + 4);
    assert.ok(cell.some(event => event.kind === 'note'), `fast movement cell ${offset / 4 + 1} includes pitched development`);
  }
  assert.ok(fastEvents.some(event => event.kind === 'drum_hit' && event.bar === fast.firstBar && event.start16th === 0),
    'drums establish the quicker section on its first beat');
  assert.ok(fastEvents.some(event => event.kind === 'note' && event.bar >= fast.firstBar + 1),
    'guitar joins after the drum lead-in');
  if (fast.barCount >= 32 && fast.barCount % 2 === 0) {
    const half = fast.barCount / 2;
    assert.notEqual(
      fastWindowSignature(artifact, fast.firstBar, half),
      fastWindowSignature(artifact, fast.firstBar + half, half),
      'the second half must develop rather than replay an unchanged long block'
    );
  }
});

test('connected draft Apply reconstruction preserves the exact outline, material, and kept passage lineage', () => {
  const { document, before, compiled, artifact } = compileFixture({ includeKeptPassage: true });
  const passage = document.conversationDraft.passages[0];
  const result = validateConversationProposalIntegrity({
    beforeDocument: document,
    afterDocument: compiled.afterDocument,
    operations: [compiled.operation],
    baseRevisionId
  });
  assert.equal(validateStoredCompositionProposal({
    beforeDocument: document,
    afterDocument: compiled.afterDocument,
    operations: [compiled.operation],
    baseRevisionId
  }), true);

  assert.equal(result, undefined);
  assert.equal(stableJson(document), before, 'compilation must not mutate its input Plan');
  assert.deepEqual(compiled.afterDocument.sectionDefinitions, document.sectionDefinitions);
  assert.deepEqual(compiled.afterDocument.sectionInstances, document.sectionInstances);
  assert.deepEqual(compiled.afterDocument.conversationDraft.materials, document.conversationDraft.materials);
  assert.deepEqual(compiled.afterDocument.conversationDraft.pinnedRequirements, document.conversationDraft.pinnedRequirements);
  assert.deepEqual(compiled.afterDocument.conversationDraft.unresolvedChoices, document.conversationDraft.unresolvedChoices);
  assert.deepEqual(compiled.afterDocument.conversationDraft.passages, document.conversationDraft.passages);
  assert.deepEqual(artifact.source.preservedPassages, [{
    sequenceId: passage.sequenceId,
    firstBarOffset: 3,
    contentSha256: passage.contentSha256
  }]);

  const keptEvents = artifact.score.events.filter(event => event.sourceKind === 'kept_passage');
  const expectedEvents = [
    ...passage.tracks.flatMap(track => track.events),
    ...passage.harmony
  ];
  assert.deepEqual(keptEvents.map(event => event.eventId).sort(), expectedEvents.map(event => event.eventId).sort());
  for (const sourceEvent of expectedEvents) {
    const scoreEvent = keptEvents.find(event => event.eventId === sourceEvent.eventId);
    assert.ok(scoreEvent, `kept event ${sourceEvent.eventId} remains in the connected score`);
    assert.equal(scoreEvent.sourceSequenceId, passage.sequenceId);
    assert.equal(scoreEvent.start16th, sourceEvent.start16th);
    assert.equal(scoreEvent.duration16ths, sourceEvent.duration16ths);
    assert.equal(scoreEvent.kind, sourceEvent.kind === 'note' || sourceEvent.kind === 'rest' ? sourceEvent.kind : 'chord');
    if (sourceEvent.kind === 'note') assert.equal(scoreEvent.midi, sourceEvent.midi);
    if (sourceEvent.symbol) {
      assert.equal(scoreEvent.symbol, sourceEvent.symbol);
      assert.deepEqual(scoreEvent.voicingMidi, sourceEvent.voicingMidi);
    }
  }
  assert.deepEqual(validateConversationDraft(compiled.afterDocument.conversationDraft, compiled.afterDocument).connectedSong, artifact);
  assert.equal(compiled.afterDocument.composition.schemaVersion, 2);
  assert.equal(compiled.afterDocument.composition.score.events.length, artifact.score.events.length);
  assert.equal(compiled.afterDocument.composition.rendererExport.status, 'blocked');
});

test('Apply integrity rejects a changed canonical score and durable idea references require exact Song, proposal, section, and hash', () => {
  const { document, compiled } = compileFixture();
  const changedScore = structuredClone(compiled);
  const note = changedScore.operation.connectedSong.score.events.find(event => event.kind === 'note');
  note.midi += 1;
  changedScore.afterDocument.conversationDraft.connectedSong = changedScore.operation.connectedSong;
  assert.throws(() => validateConversationProposalIntegrity({
    beforeDocument: document,
    afterDocument: changedScore.afterDocument,
    operations: [changedScore.operation],
    baseRevisionId
  }), /canonical phrase placements/);

  const ref = compiled.operation.connectedSong.source.ideaUses[0];
  const exactRow = {
    SongId: songId,
    ProposalId: ref.proposalId,
    Status: 'proposed',
    OperationsJson: JSON.stringify([{
      type: 'create_passage',
      sequenceId: ref.sequenceId,
      passage: { sequenceId: ref.sequenceId, contentSha256: ref.contentSha256 }
    }])
  };
  assert.doesNotThrow(() => validateConnectedIdeaReferences({ songId, connectedSong: compiled.operation.connectedSong, proposals: [exactRow] }));
  for (const change of [
    { SongId: '44444444-4444-4444-8444-444444444444' },
    { Status: 'dismissed' },
    { OperationsJson: JSON.stringify([{ type: 'create_passage', sequenceId: ref.sequenceId, passage: { sequenceId: ref.sequenceId, contentSha256: 'b'.repeat(64) } }]) },
    { OperationsJson: JSON.stringify([{ type: 'create_passage', sequenceId: document.conversationDraft.sequence[0].id, passage: { sequenceId: document.conversationDraft.sequence[0].id, contentSha256: ref.contentSha256 } }]) }
  ]) {
    assert.throws(() => validateConnectedIdeaReferences({
      songId,
      connectedSong: compiled.operation.connectedSong,
      proposals: [{ ...exactRow, ...change }]
    }), error => error?.code === 'conversation_idea_reference_unavailable');
  }
});

test('a stale offered idea may inform a draft without applying, copying, or accepting the original passage', () => {
  const fixture = plannedFixture();
  fixture.availableIdeas[0].status = 'stale';
  fixture.song.ideaUses[0].use = 'optional_direction';
  const result = compileConversationConnectedSong({
    document: fixture.document,
    song: fixture.song,
    idSeed,
    availableIdeas: fixture.availableIdeas
  });
  const reference = result.operation.connectedSong.source.ideaUses[0];
  assert.equal(reference.proposalId, fixture.availableIdeas[0].proposalId);
  assert.equal(reference.contentSha256, fixture.availableIdeas[0].passage.contentSha256);
  assert.equal(fixture.availableIdeas[0].userAccepted, false);
  assert.equal(result.operation.connectedSong.userAccepted, false);
  assert.deepEqual(result.afterDocument.conversationDraft.passages, fixture.document.conversationDraft.passages);
});
