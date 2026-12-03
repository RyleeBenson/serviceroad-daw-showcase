import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { conversationProposalIsCovered } from '../src/lib/workspace/conversation-proposal-policy.ts';

const identityId = '11111111-1111-4111-8111-111111111111';
const firstInstanceId = '22222222-2222-4222-8222-222222222222';
const secondInstanceId = '33333333-3333-4333-8333-333333333333';

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const compositionHash = composition => createHash('sha256').update(stableJson(composition)).digest('hex');

function proposal() {
  const draft = {
    schemaVersion: 1,
    style: 'Slow industrial metal',
    tempoBpm: 68,
    feltPulse: 'Heavy half-time',
    materials: { lyrics: '', referenceNotes: '' },
    pinnedRequirements: ['Keep the delayed reveal.'],
    unresolvedChoices: ['Decide whether the bridge returns.'],
    sectionIdentities: [{
      id: identityId,
      name: 'Chorus A',
      role: 'refrain',
      lyricsState: 'unresolved',
      recurringIdeas: ['unresolved final chord']
    }],
    sequence: [
      { id: firstInstanceId, sectionId: identityId, order: 1, approximateBars: { min: 8, max: 12 }, treatment: 'Small first arrival.' },
      { id: secondInstanceId, sectionId: identityId, order: 2, approximateBars: { min: 8, max: 12 }, treatment: 'Heavier return.' }
    ],
    passages: []
  };
  const beforeDocument = {
    schemaVersion: 1,
    notes: 'Keep the band in half-time.',
    sectionDefinitions: [],
    sectionInstances: []
  };
  const afterDocument = {
    ...beforeDocument,
    sectionDefinitions: [{
      id: identityId,
      name: 'Chorus A',
      kind: 'refrain',
      status: 'open',
      lyricsState: 'unresolved',
      musicalNotes: 'Recurring ideas: unresolved final chord',
      preserveState: 'open',
      abc: { state: 'none' },
      style: 'Slow industrial metal',
      tempoBpm: 68,
      feltPulse: 'Heavy half-time'
    }],
    sectionInstances: [
      { id: firstInstanceId, sectionDefinitionId: identityId, order: 1, occurrence: 1, treatment: 'Small first arrival.' },
      { id: secondInstanceId, sectionDefinitionId: identityId, order: 2, occurrence: 2, treatment: 'Heavier return.' }
    ],
    conversationDraft: draft
  };
  return {
    operations: [{ type: 'set_outline', draft }],
    beforeDocument,
    afterDocument
  };
}

function connectedProposal() {
  const outline = proposal();
  const beforeDocument = structuredClone(outline.afterDocument);
  const baseRevisionId = '55555555-5555-4555-8555-555555555555';
  const sourceEvent = {
    eventId: '66666666-6666-4666-8666-666666666666', voiceId: 'guitar', bar: 1, start16th: 0,
    duration16ths: 4, kind: 'note', midi: 64, drumName: null, symbol: null, voicingMidi: null,
    sourceKind: 'phrase', sourceSequenceId: firstInstanceId, sourcePhraseKey: 'hook', sourceEventIndex: 0
  };
  const music = {
    id: '77777777-7777-4777-8777-777777777777', contentSha256: 'a'.repeat(64), reviewState: 'draft', userAccepted: false,
    barCount: 2, abc: { text: 'X:1\n[V:guitar] C4 z4 | C4 z4 |', sha256: 'b'.repeat(64) },
    score: { format: 'connected-song-event-grid-v1', barCount: 2, ticksPerBar: 16, tracks: [{ id: 'guitar', name: 'Guitar', role: 'guitar' }], events: [sourceEvent] },
    sections: beforeDocument.conversationDraft.sequence.map((item, index) => ({
      sequenceId: item.id, title: 'Chorus A', firstBar: index + 1, barCount: 1, tempoBpm: 68, status: 'composed',
      abc: { text: `X:1\nT:Chorus ${index + 1}\n`, sha256: 'c'.repeat(64) }
    })),
    transitions: []
  };
  const event = { ...sourceEvent, sectionInstanceId: firstInstanceId, partId: '88888888-8888-4888-8888-888888888888', phraseId: '99999999-9999-4999-8999-999999999999', placementId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', transitionId: null, preservedPassageId: null, sourceEventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const composition = {
    schemaVersion: 2, reviewState: 'draft', userAccepted: false, sourcePlanRevisionId: baseRevisionId,
    sourceIntegrity: { planRevisionId: baseRevisionId, canonicalDocumentSha256: 'd'.repeat(64) },
    importReceipt: { basePlanRevisionId: baseRevisionId, sourceArtifactId: music.id, sourceArtifactSha256: music.contentSha256, disposition: 'unaccepted_working_draft' },
    sections: music.sections.map(section => ({ sectionInstanceId: section.sequenceId, name: section.title, firstBar: section.firstBar, barCount: section.barCount })),
    score: { format: 'service-road-event-grid-v2', tracks: [{ id: 'guitar', name: 'Guitar', role: 'guitar', partId: event.partId }], events: [event] },
    rehearsal: { abc: music.abc.text, sha256: music.abc.sha256, sectionTunes: music.sections.map(section => ({ sectionInstanceId: section.sequenceId, abc: section.abc.text, sha256: section.abc.sha256 })) },
    rendererExport: { status: 'blocked', abc: null }
  };
  const afterDocument = {
    ...beforeDocument,
    schemaVersion: 2,
    conversationDraft: { ...beforeDocument.conversationDraft, connectedSong: music },
    composition
  };
  return { baseRevisionId, beforeDocument, afterDocument, operations: [{ type: 'develop_connected_song', connectedSong: music }] };
}

function connectedPitchEditProposal() {
  const baseRevisionId = '55555555-5555-4555-8555-555555555555';
  const sectionInstanceId = '22222222-2222-4222-8222-222222222222';
  const partId = '88888888-8888-4888-8888-888888888888';
  const otherPartId = '99999999-9999-4999-8999-999999999999';
  const eventId = '66666666-6666-4666-8666-666666666666';
  const otherEventId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const requestMessageId = '44444444-4444-4444-8444-444444444444';
  const events = [
    { eventId, kind: 'note', midi: 64, partId, sectionInstanceId, bar: 1, start16th: 0, duration16ths: 4 },
    { eventId: otherEventId, kind: 'note', midi: 48, partId: otherPartId, sectionInstanceId, bar: 1, start16th: 4, duration16ths: 4 }
  ];
  const receipt = {
    type: 'edit_connected_song_pitches', basePlanRevisionId: baseRevisionId,
    baseCompositionSha256: 'a'.repeat(64), sectionInstanceId, partId, firstBar: 1, barCount: 1,
    changes: [{ eventId, beforeMidi: 64, afterMidi: 65 }], eventIds: [eventId], requestMessageId,
    explanation: 'Raise the held note by a semitone.', authorship: 'model_assisted',
    applicationState: 'proposal', proposalId: null, appliedPlanRevisionId: null
  };
  const composition = {
    schemaVersion: 2, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: 'Connected composition',
    reviewState: 'draft', userAccepted: false,
    sections: [{ sectionInstanceId, name: 'Chorus', firstBar: 1, barCount: 1, partIds: [partId, otherPartId] }],
    parts: [
      { id: partId, trackId: 'guitar', name: 'Lead guitar', role: 'lead' },
      { id: otherPartId, trackId: 'bass', name: 'Bass', role: 'bass' }
    ],
    score: { format: 'service-road-event-grid-v2', barCount: 1, ticksPerBar: 16, tracks: [{ id: 'guitar', partId }, { id: 'bass', partId: otherPartId }], events, editProvenance: [] },
    rehearsal: { abc: 'X:1\nC |', sha256: 'b'.repeat(64), sectionTunes: [{ sectionInstanceId, abc: 'X:1\nC |', sha256: 'c'.repeat(64) }], transitions: [] },
    rendererExport: { status: 'blocked', abc: null },
    importReceipt: { scoreSha256: 'd'.repeat(64) }
  };
  const beforeDocument = { schemaVersion: 2, notes: '', sectionDefinitions: [], sectionInstances: [], composition };
  const afterComposition = structuredClone(composition);
  afterComposition.reviewState = 'review_required';
  afterComposition.score.events[0].midi = 65;
  afterComposition.score.editProvenance = [receipt];
  afterComposition.rehearsal = {
    abc: 'X:1\n^C |', sha256: 'e'.repeat(64),
    sectionTunes: [{ sectionInstanceId, abc: 'X:1\n^C |', sha256: 'f'.repeat(64) }], transitions: []
  };
  const afterDocument = { ...structuredClone(beforeDocument), composition: afterComposition };
  return { baseRevisionId, beforeDocument, afterDocument, operations: [{ ...receipt }] };
}

test('outline proposal is covered only when generated definitions and instances match the draft exactly', () => {
  const item = proposal();
  assert.equal(conversationProposalIsCovered(item), true);

  const manualNoteChange = structuredClone(item);
  manualNoteChange.afterDocument.sectionDefinitions[0].musicalNotes = 'A different section note.';
  assert.equal(conversationProposalIsCovered(manualNoteChange), false);

  const occurrenceChange = structuredClone(item);
  occurrenceChange.afterDocument.sectionInstances[1].treatment = 'Unreviewed treatment.';
  assert.equal(conversationProposalIsCovered(occurrenceChange), false);

  const protectedPlanChange = structuredClone(item);
  protectedPlanChange.afterDocument.notes = 'An unproposed plan change.';
  assert.equal(conversationProposalIsCovered(protectedPlanChange), false);
});

test('a later outline proposal is safe only when it preserves a previously kept passage exactly', () => {
  const first = proposal();
  const beforeDocument = structuredClone(first.afterDocument);
  const savedPassage = {
    schemaVersion: 1,
    id: '44444444-4444-4444-8444-444444444444',
    sequenceId: firstInstanceId,
    title: 'Kept chorus pulse',
    key: 'Em',
    tempoBpm: 68,
    meter: { numerator: 4, denominator: 4 },
    barCount: 2,
    tracks: [],
    harmony: [],
    abc: { format: 'abcjs-conversation-passage-v1', text: 'X:1\n', sha256: 'a'.repeat(64) },
    contentSha256: 'b'.repeat(64)
  };
  beforeDocument.conversationDraft = {
    ...beforeDocument.conversationDraft,
    passages: [savedPassage]
  };

  const nextDraft = structuredClone(beforeDocument.conversationDraft);
  nextDraft.sequence[1].treatment = 'Open the second return wider.';
  const afterDocument = structuredClone(beforeDocument);
  afterDocument.sectionInstances[1].treatment = nextDraft.sequence[1].treatment;
  afterDocument.conversationDraft = nextDraft;
  const item = {
    ...first,
    beforeDocument,
    afterDocument,
    operations: [{ type: 'set_outline', draft: nextDraft }]
  };

  assert.equal(conversationProposalIsCovered(item), true);

  const droppedPassage = structuredClone(item);
  droppedPassage.afterDocument.conversationDraft.passages = [];
  assert.equal(conversationProposalIsCovered(droppedPassage), false);

  const alteredPassage = structuredClone(item);
  alteredPassage.operations[0].draft.passages[0].abc.text = 'X:1\nT:changed';
  alteredPassage.afterDocument.conversationDraft.passages[0].abc.text = 'X:1\nT:changed';
  assert.equal(conversationProposalIsCovered(alteredPassage), false);
});

test('connected-song proposal coverage requires one exact unaccepted v2 composition import', () => {
  const item = connectedProposal();
  assert.equal(conversationProposalIsCovered(item), true);

  const missingComposition = structuredClone(item);
  delete missingComposition.afterDocument.composition;
  assert.equal(conversationProposalIsCovered(missingComposition), false);

  const lostEvent = structuredClone(item);
  lostEvent.afterDocument.composition.score.events[0].midi = 65;
  assert.equal(conversationProposalIsCovered(lostEvent), false);

  const wrongRevision = structuredClone(item);
  wrongRevision.afterDocument.composition.importReceipt.basePlanRevisionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  assert.equal(conversationProposalIsCovered(wrongRevision), false);

  const extraPlanChange = structuredClone(item);
  extraPlanChange.afterDocument.notes = 'Unproposed change.';
  assert.equal(conversationProposalIsCovered(extraPlanChange), false);
});

test('connected-song pitch proposal coverage permits only the selected existing note pitches', () => {
  const item = connectedPitchEditProposal();
  assert.equal(conversationProposalIsCovered(item), true);

  const changedOtherPart = structuredClone(item);
  changedOtherPart.afterDocument.composition.score.events[1].midi = 49;
  assert.equal(conversationProposalIsCovered(changedOtherPart), false);

  const staleProposal = structuredClone(item);
  staleProposal.operations[0].basePlanRevisionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  assert.equal(conversationProposalIsCovered(staleProposal), false);

  const wrongPart = structuredClone(item);
  wrongPart.operations[0].partId = '99999999-9999-4999-8999-999999999999';
  assert.equal(conversationProposalIsCovered(wrongPart), false);

  const approvedRenderer = structuredClone(item);
  approvedRenderer.afterDocument.composition.rendererExport.status = 'ready';
  approvedRenderer.afterDocument.composition.rendererExport.abc = 'X:1\nC |';
  assert.equal(conversationProposalIsCovered(approvedRenderer), false);

  const unrelatedPlanChange = structuredClone(item);
  unrelatedPlanChange.afterDocument.notes = 'Unproposed plan edit';
  assert.equal(conversationProposalIsCovered(unrelatedPlanChange), false);
});

test('connected-song rhythm edit is covered only when exact selected event timing changes replay from beforeDocument', () => {
  const pitch = connectedPitchEditProposal();
  const item = structuredClone(pitch);
  const pitchReceipt = item.operations[0];
  const base = item.beforeDocument.composition;
  const event = base.score.events[0];
  pitchReceipt.baseCompositionSha256 = compositionHash(base);
  const rhythmReceipt = {
    type: 'edit_connected_song_rhythm', basePlanRevisionId: pitchReceipt.basePlanRevisionId,
    baseCompositionSha256: pitchReceipt.baseCompositionSha256, sectionInstanceId: pitchReceipt.sectionInstanceId,
    partId: pitchReceipt.partId, firstBar: 1, barCount: 1,
    changes: [{ eventId: event.eventId, beforeStart16th: 0, beforeDuration16ths: 4, afterStart16th: 2, afterDuration16ths: 3 }],
    eventIds: [event.eventId], requestMessageId: pitchReceipt.requestMessageId, explanation: 'Move the note later and shorten it.',
    authorship: 'model_assisted', applicationState: 'proposal', proposalId: null, appliedPlanRevisionId: null
  };
  const after = structuredClone(base);
  after.reviewState = 'review_required';
  after.score.events[0].start16th = 2;
  after.score.events[0].duration16ths = 3;
  after.score.editProvenance = [rhythmReceipt];
  after.rehearsal = { abc: 'X:1\nC2 D2 |', sha256: 'e'.repeat(64), sectionTunes: [{ sectionInstanceId: event.sectionInstanceId, abc: 'X:1\nC2 D2 |', sha256: 'f'.repeat(64) }], transitions: [] };
  item.afterDocument = { ...item.beforeDocument, composition: after };
  item.operations = [rhythmReceipt];
  assert.equal(conversationProposalIsCovered(item), true);

  const wrongIdentity = structuredClone(item);
  wrongIdentity.afterDocument.composition.score.events[0].eventId = 'abababab-abab-4bab-8bab-abababababab';
  assert.equal(conversationProposalIsCovered(wrongIdentity), false);

  const changedPitch = structuredClone(item);
  changedPitch.afterDocument.composition.score.events[0].midi++;
  assert.equal(conversationProposalIsCovered(changedPitch), false);

  const wrongBefore = structuredClone(item);
  wrongBefore.operations[0].changes[0].beforeStart16th = 1;
  assert.equal(conversationProposalIsCovered(wrongBefore), false);

  const extraEvent = structuredClone(item);
  extraEvent.operations[0].eventIds.push(extraEvent.beforeDocument.composition.score.events[1].eventId);
  assert.equal(conversationProposalIsCovered(extraEvent), false);

  const unrelatedPlanEdit = structuredClone(item);
  unrelatedPlanEdit.afterDocument.notes = 'Unproposed Plan change';
  assert.equal(conversationProposalIsCovered(unrelatedPlanEdit), false);

  const restTimingEdit = structuredClone(item);
  restTimingEdit.beforeDocument.composition.score.events[0].kind = 'rest';
  restTimingEdit.beforeDocument.composition.score.events[0].midi = null;
  restTimingEdit.afterDocument.composition.score.events[0].kind = 'rest';
  restTimingEdit.afterDocument.composition.score.events[0].midi = null;
  const restHash = compositionHash(restTimingEdit.beforeDocument.composition);
  restTimingEdit.operations[0].baseCompositionSha256 = restHash;
  restTimingEdit.afterDocument.composition.score.editProvenance[0].baseCompositionSha256 = restHash;
  assert.equal(conversationProposalIsCovered(restTimingEdit), true);

  const unsupportedKind = structuredClone(restTimingEdit);
  unsupportedKind.beforeDocument.composition.score.events[0].kind = 'drum';
  unsupportedKind.afterDocument.composition.score.events[0].kind = 'drum';
  const unsupportedHash = compositionHash(unsupportedKind.beforeDocument.composition);
  unsupportedKind.operations[0].baseCompositionSha256 = unsupportedHash;
  unsupportedKind.afterDocument.composition.score.editProvenance[0].baseCompositionSha256 = unsupportedHash;
  assert.equal(conversationProposalIsCovered(unsupportedKind), false);

  const wrongHash = structuredClone(item);
  wrongHash.operations[0].baseCompositionSha256 = 'c'.repeat(64);
  wrongHash.afterDocument.composition.score.editProvenance[0].baseCompositionSha256 = 'c'.repeat(64);
  assert.equal(conversationProposalIsCovered(wrongHash), false);

  const overlap = structuredClone(item);
  overlap.beforeDocument.composition.score.events[1].partId = event.partId;
  overlap.afterDocument.composition.score.events[1].partId = event.partId;
  const overlapHash = compositionHash(overlap.beforeDocument.composition);
  overlap.operations[0].baseCompositionSha256 = overlapHash;
  overlap.afterDocument.composition.score.editProvenance[0].baseCompositionSha256 = overlapHash;
  assert.equal(conversationProposalIsCovered(overlap), false);

  const outsideGrid = structuredClone(item);
  outsideGrid.operations[0].changes[0].afterStart16th = 15;
  outsideGrid.operations[0].changes[0].afterDuration16ths = 2;
  outsideGrid.afterDocument.composition.score.events[0].start16th = 15;
  outsideGrid.afterDocument.composition.score.events[0].duration16ths = 2;
  outsideGrid.afterDocument.composition.score.editProvenance[0].changes = structuredClone(outsideGrid.operations[0].changes);
  assert.equal(conversationProposalIsCovered(outsideGrid), false);
});
