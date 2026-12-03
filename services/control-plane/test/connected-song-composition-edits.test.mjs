import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeConnectedSongToComposition, validateConnectedSongComposition } from '../src/connected-song-composition-bridge.mjs';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { validateConversationProposalIntegrity } from '../src/conversation-proposal-integrity.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { compileConnectedSongPitchEdit, compileConnectedSongRhythmEdit, markConnectedSongEditApplied } from '../src/connected-song-composition-edits.mjs';
import { compileCoproducerProposal } from '../src/coproducer.mjs';
import { normalizeCompositionSelection, resolveCompositionSelection } from '../src/composition-edit-operations.mjs';
import { validateSongPlanDocument } from '../src/song-plan.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { stableJson, stableUuid } from '../src/domain.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const baseRevisionId = '2fdaf663-070c-49d1-9d12-f03eaf000001';
const requestMessageId = '2fdaf663-070c-49d1-9d12-f03eaf000002';

function fixture() {
  const value = connectedSongFixture({ includeKeptPassage: true });
  const { definitions, instances } = planSectionsFromDraft(value.document.conversationDraft);
  value.document.sectionDefinitions = definitions;
  value.document.sectionInstances = instances;
  const connectedSong = compileConnectedSong(value.song, { draft: value.document.conversationDraft, availableIdeas: value.availableIdeas });
  const baseDocument = structuredClone(value.document);
  const composition = bridgeConnectedSongToComposition({ document: baseDocument, planRevisionId: baseRevisionId, connectedSong });
  const document = structuredClone(baseDocument);
  document.schemaVersion = 2;
  document.conversationDraft.connectedSong = connectedSong;
  document.composition = composition;
  return { baseDocument, document: validateSongPlanDocument(document), connectedSong };
}

function selectedSection(document, sectionIndex = 0) {
  const section = document.composition.sections[sectionIndex];
  const instance = document.sectionInstances.find(item => item.id === section.sectionInstanceId);
  const selection = normalizeCompositionSelection({
    targetKind: 'section', sectionInstanceId: section.sectionInstanceId, occurrence: instance.occurrence,
    firstBar: section.firstBar, barCount: section.barCount,
    partId: null, role: null, eventIds: [], phraseIds: []
  }, section.sectionInstanceId);
  return { section, instance, ...resolveCompositionSelection(document, baseRevisionId, selection) };
}

function response(operations) {
  return { summary: 'A bounded pitch suggestion.', rationale: 'The event change stays in one score part.', assumptions: [], questions: [], warnings: [], keep: [], noChange: [], operations };
}

function proposePitchEdit(state, { event = null, partId = null, midi = null, sectionIndex = 0 } = {}) {
  const target = selectedSection(state.document, sectionIndex);
  const candidate = event ?? state.document.composition.score.events.find(item => item.sectionInstanceId === target.section.sectionInstanceId && item.kind === 'note');
  const targetPart = partId ?? candidate.partId;
  const nextMidi = midi ?? Math.min(96, candidate.midi + 1);
  const result = compileCoproducerProposal({
    document: state.document,
    response: response([{
      type: 'edit_connected_song_pitches',
      sectionInstanceId: target.section.sectionInstanceId,
      partId: targetPart,
      firstBar: target.section.firstBar,
      barCount: target.section.barCount,
      changes: [{ eventId: candidate.eventId, midi: nextMidi }],
      explanation: 'Open a proposal for the selected note pitch.'
    }]),
    idSeed: requestMessageId,
    baseRevisionId,
    requestMode: 'conversation',
    requestMessage: 'Change this selected note pitch in the current section.',
    context: {
      kind: 'section_instance', id: target.instance.id, section: target.instance,
      basePlanRevisionId: baseRevisionId,
      compositionSelection: target.selection,
      compositionContext: target.compositionContext
    }
  });
  return { ...result, target, candidate, nextMidi };
}

test('connected-song event pitch edits are exact proposal-first changes with regenerated full and local auditions', () => {
  const state = fixture();
  const before = stableJson(state.document);
  const result = proposePitchEdit(state);
  const operation = result.operations[0];
  const changed = result.afterDocument.composition.score.events.filter((event, index) =>
    event.midi !== state.document.composition.score.events[index].midi);
  assert.equal(operation.type, 'edit_connected_song_pitches');
  assert.deepEqual(operation.changes, [{ eventId: result.candidate.eventId.toLowerCase(), beforeMidi: result.candidate.midi, afterMidi: result.nextMidi }]);
  assert.equal(changed.length, 1);
  assert.equal(result.afterDocument.composition.reviewState, 'review_required');
  assert.equal(result.afterDocument.composition.userAccepted, false);
  assert.equal(result.afterDocument.composition.rendererExport.status, 'blocked');
  assert.equal(result.afterDocument.composition.rendererExport.abc, null);
  assert.equal(result.afterDocument.composition.score.events.find(event => event.eventId === result.candidate.eventId).midi, result.nextMidi);
  assert.notEqual(result.afterDocument.composition.rehearsal.sha256, state.document.composition.rehearsal.sha256);
  assert.notEqual(result.afterDocument.composition.rehearsal.sectionTunes[0].sha256, state.document.composition.rehearsal.sectionTunes[0].sha256);
  assert.deepEqual(result.afterDocument.composition.score.tracks, state.document.composition.score.tracks);
  assert.deepEqual(result.afterDocument.composition.sections, state.document.composition.sections);
  assert.deepEqual(result.afterDocument.composition.placements, state.document.composition.placements);
  assert.equal(stableJson(state.document), before);
  assert.equal(validateStoredCompositionProposal({ ...result, baseRevisionId }), true);
  validateConversationProposalIntegrity({ ...result, baseRevisionId });
  assert.equal(validateSongPlanDocument(result.afterDocument).composition.score.editProvenance.length, 1);
});

test('pitch edit cannot change a different part, occurrence, event kind, stale revision, or pitch receipt', () => {
  const state = fixture();
  const result = proposePitchEdit(state);
  const operation = result.operations[0];
  const wrongPart = structuredClone(result);
  wrongPart.operations[0].partId = stableUuid('wrong-connected-part');
  assert.throws(() => validateStoredCompositionProposal({ ...wrongPart, baseRevisionId }), /part|occurrence/i);

  const tamperedPitch = structuredClone(result);
  tamperedPitch.afterDocument.composition.score.events.find(event => event.eventId === operation.changes[0].eventId).midi += 1;
  assert.throws(() => validateStoredCompositionProposal({ ...tamperedPitch, baseRevisionId }), /replay exactly/i);

  const tamperedCache = structuredClone(result);
  tamperedCache.afterDocument.composition.rehearsal.sectionTunes[0].abc += '\n% extra';
  assert.throws(() => validateSongPlanDocument(tamperedCache.afterDocument), /replay|invalid|cache/i);

  const nonNote = state.document.composition.score.events.find(event => event.sectionInstanceId === result.target.section.sectionInstanceId && event.kind !== 'note');
  assert.ok(nonNote);
  assert.throws(() => proposePitchEdit(state, { event: nonNote }), /existing pitched note|note event/i);

  assert.throws(() => validateStoredCompositionProposal({ ...result, baseRevisionId: stableUuid('wrong-connected-base') }), /base Plan revision/i);
  const current = structuredClone(result.afterDocument);
  markConnectedSongEditApplied(current, operation, stableUuid('prior-connected-pitch-proposal'), stableUuid('prior-connected-pitch-revision'));
  const validCurrent = validateSongPlanDocument(current);
  const changedEvent = validCurrent.composition.score.events.find(event => event.eventId === operation.changes[0].eventId);
  assert.throws(() => compileConnectedSongPitchEdit(validCurrent, {
    type: 'edit_connected_song_pitches', sectionInstanceId: result.target.section.sectionInstanceId,
    partId: changedEvent.partId, firstBar: result.target.section.firstBar, barCount: result.target.section.barCount,
    changes: [{ eventId: changedEvent.eventId, midi: changedEvent.midi + 1 }], explanation: 'A stale selection must be rejected.'
  }, {
    kind: 'section_instance', id: result.target.instance.id, basePlanRevisionId: stableUuid('later-connected-plan-revision'),
    compositionSelection: result.target.selection, compositionContext: result.target.compositionContext
  }, stableUuid('later-connected-pitch-message')), /stale|revision/i);
});

test('applied connected-song edit remains replayable with its durable proposal and Plan-revision receipt', () => {
  const state = fixture();
  const proposal = proposePitchEdit(state);
  const saved = structuredClone(proposal.afterDocument);
  const proposalId = '2fdaf663-070c-49d1-9d12-f03eaf000003';
  const appliedRevisionId = '2fdaf663-070c-49d1-9d12-f03eaf000004';
  markConnectedSongEditApplied(saved, proposal.operations[0], proposalId, appliedRevisionId);
  const normalized = validateSongPlanDocument(saved);
  assert.equal(normalized.composition.score.editProvenance[0].applicationState, 'applied');
  assert.equal(normalized.composition.score.editProvenance[0].proposalId, proposalId);
  assert.equal(normalized.composition.score.editProvenance[0].appliedPlanRevisionId, appliedRevisionId);
  assert.equal(validateConnectedSongComposition(normalized.composition, normalized, {
    sourceDocument: state.baseDocument,
    planRevisionId: baseRevisionId,
    connectedSong: state.connectedSong
  }).score.events.find(event => event.eventId === proposal.operations[0].changes[0].eventId).midi,
  proposal.operations[0].changes[0].afterMidi);
});

function proposeRhythmEdit(state, changeOverride = null, sectionIndex = 0) {
  const target = selectedSection(state.document, sectionIndex);
  const section = target.section;
  const ticksPerBar = state.document.composition.score.ticksPerBar;
  const events = state.document.composition.score.events.filter(event => event.sectionInstanceId === section.sectionInstanceId && event.kind === 'note');
  const candidate = events.find(event => {
    const nextStart = event.start16th + 1;
    const peers = state.document.composition.score.events.filter(other => other.partId === event.partId && other.sectionInstanceId === event.sectionInstanceId && other.bar === event.bar && other.eventId !== event.eventId);
    return nextStart + event.duration16ths <= ticksPerBar && peers.every(other => nextStart + event.duration16ths <= other.start16th || other.start16th + other.duration16ths <= nextStart);
  });
  assert.ok(candidate, 'fixture needs one safely shiftable note');
  const selectedEvent = !Array.isArray(changeOverride) && changeOverride?.eventId
    ? state.document.composition.score.events.find(event => event.eventId === changeOverride.eventId)
    : candidate;
  const nextStart = candidate.start16th + 1;
  return compileCoproducerProposal({
    document: state.document,
    response: response([{ type: 'edit_connected_song_rhythm', sectionInstanceId: section.sectionInstanceId,
      partId: selectedEvent.partId, firstBar: section.firstBar, barCount: section.barCount,
      changes: changeOverride ? (Array.isArray(changeOverride) ? changeOverride : [changeOverride]) : [{ eventId: candidate.eventId, start16th: nextStart, duration16ths: candidate.duration16ths }],
      explanation: 'Shift this event later by one 16th.' }]),
    idSeed: requestMessageId, baseRevisionId, requestMode: 'conversation',
    requestMessage: 'Shift this selected note or rest later by one 16th in the current section.',
    context: { kind: 'section_instance', id: target.instance.id, section: target.instance,
      basePlanRevisionId: baseRevisionId, compositionSelection: target.selection, compositionContext: target.compositionContext }
  });
}

test('connected-song rhythm edits persist exact before/after timing, preserve identities, and rebuild proposal caches', () => {
  const state = fixture();
  const before = stableJson(state.document);
  const result = proposeRhythmEdit(state);
  const operation = result.operations[0];
  const changed = result.afterDocument.composition.score.events.filter((event, index) =>
    event.start16th !== state.document.composition.score.events[index].start16th
      || event.duration16ths !== state.document.composition.score.events[index].duration16ths);
  assert.equal(operation.type, 'edit_connected_song_rhythm');
  assert.equal(operation.authorship, 'model_assisted');
  assert.equal(operation.applicationState, 'proposal');
  assert.equal(operation.basePlanRevisionId, baseRevisionId);
  assert.match(operation.baseCompositionSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(operation.changes[0]).sort(), ['afterDuration16ths', 'afterStart16th', 'beforeDuration16ths', 'beforeStart16th', 'eventId'].sort());
  assert.equal(changed.length, 1);
  assert.equal(changed[0].eventId, operation.changes[0].eventId);
  assert.equal(changed[0].partId, operation.partId);
  assert.equal(changed[0].sectionInstanceId, operation.sectionInstanceId);
  assert.equal(changed[0].kind, 'note');
  assert.equal(result.afterDocument.composition.reviewState, 'review_required');
  assert.equal(result.afterDocument.composition.rendererExport.status, 'blocked');
  assert.equal(result.afterDocument.composition.rendererExport.abc, null);
  assert.notEqual(result.afterDocument.composition.rehearsal.sha256, state.document.composition.rehearsal.sha256);
  assert.notEqual(result.afterDocument.composition.rehearsal.sectionTunes[0].sha256, state.document.composition.rehearsal.sectionTunes[0].sha256);
  assert.equal(stableJson(state.document), before);
  assert.equal(validateStoredCompositionProposal({ ...result, baseRevisionId }), true);
  validateConversationProposalIntegrity({ ...result, baseRevisionId });
  assert.equal(validateSongPlanDocument(result.afterDocument).composition.score.editProvenance.length, 1);
});

test('connected-song rhythm edit accepts a real rest while preserving its identity and review gates', () => {
  const state = fixture();
  const target = selectedSection(state.document, 1);
  const restChoice = state.document.composition.score.events.filter(event => event.sectionInstanceId === target.section.sectionInstanceId && event.kind === 'rest' && event.duration16ths > 1)
    .map(event => ({ event, duration16ths: event.duration16ths - 1 }))
    .find(item => state.document.composition.score.events.filter(other => other.partId === item.event.partId && other.sectionInstanceId === item.event.sectionInstanceId && other.bar === item.event.bar && other.eventId !== item.event.eventId)
      .every(other => item.event.start16th + item.duration16ths <= other.start16th || other.start16th + other.duration16ths <= item.event.start16th));
  assert.ok(restChoice, 'fixture needs one rest with a legal alternate duration');
  const { event: rest } = restChoice;
  const result = proposeRhythmEdit(state, { eventId: rest.eventId, start16th: rest.start16th, duration16ths: restChoice.duration16ths }, 1);
  const edited = result.afterDocument.composition.score.events.find(event => event.eventId === rest.eventId);
  assert.equal(edited.kind, 'rest');
  assert.equal(edited.eventId, rest.eventId);
  assert.equal(edited.partId, rest.partId);
  assert.equal(edited.sectionInstanceId, rest.sectionInstanceId);
  assert.equal(edited.start16th, rest.start16th);
  assert.equal(edited.duration16ths, restChoice.duration16ths);
  assert.equal(result.afterDocument.composition.reviewState, 'review_required');
  assert.equal(result.afterDocument.composition.rendererExport.status, 'blocked');
  assert.equal(result.afterDocument.composition.rendererExport.abc, null);
  assert.notEqual(result.afterDocument.composition.rehearsal.sha256, state.document.composition.rehearsal.sha256);
  assert.equal(validateStoredCompositionProposal({ ...result, baseRevisionId }), true);
});

test('connected-song rhythm edit rejects duplicate, out-of-bar, overlap, and stale receipts and remains replayable on Apply', () => {
  const state = fixture();
  const proposal = proposeRhythmEdit(state);
  const operation = proposal.operations[0];
  const change = operation.changes[0];
  assert.equal(state.document.composition.meter.numerator, 4);
  assert.equal(state.document.composition.meter.denominator, 4);
  assert.equal(state.document.composition.score.ticksPerBar, 16);
  assert.throws(() => proposeRhythmEdit(state, [
    { eventId: change.eventId, start16th: change.afterStart16th, duration16ths: change.afterDuration16ths },
    { eventId: change.eventId, start16th: change.afterStart16th + 1, duration16ths: change.afterDuration16ths }
  ]), /only one operation|duplicates|once/i);
  assert.throws(() => proposeRhythmEdit(state, { eventId: change.eventId, start16th: 16, duration16ths: 1 }), /meter grid|within/i);
  const outOfBarReceipt = structuredClone(proposal);
  outOfBarReceipt.operations[0].changes[0].afterStart16th = 16;
  assert.throws(() => validateStoredCompositionProposal({ ...outOfBarReceipt, baseRevisionId }), /meter grid/i);
  const source = state.document.composition.score.events.find(event => event.eventId === change.eventId);
  const grid = state.document.composition.score.ticksPerBar;
  const overlappingStart = Array.from({ length: grid }, (_, start) => start).find(start => start !== source.start16th
    && state.document.composition.score.events.some(other => other.partId === source.partId && other.sectionInstanceId === source.sectionInstanceId
      && other.bar === source.bar && other.eventId !== source.eventId
      && start < other.start16th + other.duration16ths && other.start16th < start + source.duration16ths));
  assert.notEqual(overlappingStart, undefined, 'fixture needs an overlap-producing timing position');
  assert.throws(() => proposeRhythmEdit(state, { eventId: source.eventId, start16th: overlappingStart, duration16ths: source.duration16ths }), /overlapping events/i);
  assert.throws(() => validateStoredCompositionProposal({ ...proposal, baseRevisionId: stableUuid('wrong-connected-rhythm-base') }), /base Plan revision/i);
  const tampered = structuredClone(proposal);
  tampered.afterDocument.composition.score.events.find(event => event.eventId === change.eventId).start16th += 1;
  assert.throws(() => validateStoredCompositionProposal({ ...tampered, baseRevisionId }), /replay exactly/i);
  const saved = structuredClone(proposal.afterDocument);
  const proposalId = stableUuid('connected-rhythm-proposal');
  const appliedRevisionId = stableUuid('connected-rhythm-revision');
  markConnectedSongEditApplied(saved, operation, proposalId, appliedRevisionId);
  const normalized = validateSongPlanDocument(saved);
  assert.equal(normalized.composition.score.editProvenance[0].applicationState, 'applied');
  assert.equal(normalized.composition.score.editProvenance[0].proposalId, proposalId);
  assert.equal(normalized.composition.score.editProvenance[0].appliedPlanRevisionId, appliedRevisionId);
});
