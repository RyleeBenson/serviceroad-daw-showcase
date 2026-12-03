import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCoproducerAndDrain as dispatchCoproducerRoute } from './helpers/coproducer-worker-fixture.mjs';
import { bridgeConnectedSongToComposition } from '../src/connected-song-composition-bridge.mjs';
import { compileConnectedSong } from '../src/connected-song.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { markConnectedSongEditApplied } from '../src/connected-song-composition-edits.mjs';
import { normalizeCompositionSelection, resolveCompositionSelection } from '../src/composition-edit-operations.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { stableJson } from '../src/domain.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const songId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const baseRevisionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const threadId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const userMessageId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const proposalId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const appliedRevisionId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function makeFixture() {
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

  const section = document.composition.sections[0];
  const instance = document.sectionInstances.find(item => item.id === section.sectionInstanceId);
  const firstNote = document.composition.score.events.find(event => event.sectionInstanceId === section.sectionInstanceId && event.kind === 'note');
  const part = document.composition.score.tracks.find(item => item.partId === firstNote.partId);
  const selectedEvents = document.composition.score.events.filter(event =>
    event.sectionInstanceId === section.sectionInstanceId && event.partId === part.partId && event.kind === 'note');
  const requestedSelection = normalizeCompositionSelection({
    targetKind: 'part', sectionInstanceId: section.sectionInstanceId, occurrence: instance.occurrence,
    firstBar: section.firstBar, barCount: section.barCount,
    partId: part.partId, role: part.role, eventIds: selectedEvents.map(event => event.eventId), phraseIds: []
  }, section.sectionInstanceId);
  const { selection: compositionSelection, compositionContext } = resolveCompositionSelection(document, baseRevisionId, requestedSelection);
  return { document, section, instance, part, event: selectedEvents[0], compositionSelection, compositionContext };
}

function harness() {
  const state = makeFixture();
  const originalDocument = stableJson(state.document);
  const counts = { provider: 0, save: 0, apply: 0, network: 0 };
  const proposalRef = { value: null };
  let currentRevisionId = baseRevisionId;
  let currentDocument = structuredClone(state.document);
  const source = {
    song: { id: songId },
    plan: { currentRevision: { id: baseRevisionId, document: state.document } },
    context: {
      kind: 'section_instance', id: state.instance.id, section: state.instance,
      basePlanRevisionId: baseRevisionId,
      compositionSelection: state.compositionSelection,
      compositionContext: state.compositionContext
    }
  };
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest() {
      return { thread: { id: threadId, songId }, message: { id: userMessageId, role: 'user' }, source };
    },
    async recordCoproducerNotice() { return { message: { id: proposalId } }; },
    async saveCoproducerProposal(input) {
      counts.save += 1;
      proposalRef.value = {
        id: proposalId, songId, status: 'proposed', baseRevisionId: input.baseRevisionId,
        ...structuredClone(input.compiled)
      };
      return { thread: { id: threadId, songId }, message: { id: proposalId, role: 'assistant' }, proposal: proposalRef.value };
    },
    async applyCoproducerProposal({ proposalId: requestedId, baseRevisionId: requestedBase }) {
      counts.apply += 1;
      const proposal = proposalRef.value;
      if (!proposal || proposal.id !== requestedId) return { missing: true };
      if (proposal.status !== 'proposed') return { notActionable: true, proposal };
      if (proposal.baseRevisionId !== requestedBase) return { wrongBaseRevision: true, proposal };
      if (currentRevisionId !== requestedBase) return { stale: true, currentRevision: { id: currentRevisionId }, proposal };
      validateStoredCompositionProposal(proposal);
      const nextDocument = structuredClone(proposal.afterDocument);
      markConnectedSongEditApplied(nextDocument, proposal.operations[0], proposal.id, appliedRevisionId);
      proposalRef.value = { ...proposal, status: 'applied' };
      currentDocument = nextDocument;
      currentRevisionId = appliedRevisionId;
      return {
        proposal: proposalRef.value,
        plan: { songId, currentRevision: { id: appliedRevisionId, revisionNumber: 5, parentRevisionId: baseRevisionId, document: nextDocument } },
        message: { kind: 'disposition', content: 'Applied to a working Plan revision.' }
      };
    }
  };
  const request = {
    method: 'POST', pathname: `/v1/songs/${songId}/coproducer/proposals`,
    body: {
      baseRevisionId, mode: 'conversation',
      message: 'Raise the selected picked guitar note by one semitone.',
      context: { kind: 'section_instance', id: state.instance.id, compositionSelection: state.compositionSelection }
    }
  };
  let observedProviderContext;
  const propose = async ({ request: providerRequest, source: providerSource }) => {
    counts.provider += 1;
    observedProviderContext = { request: providerRequest.context, source: providerSource.context };
    const changed = state.event;
    return {
      summary: 'One picked guitar pitch change.', rationale: 'Keep the note change bounded to the selected part.',
      assumptions: [], questions: [], warnings: [], keep: [], noChange: [],
      operations: [{
        type: 'edit_connected_song_pitches', sectionInstanceId: state.section.sectionInstanceId,
        partId: state.part.partId, firstBar: state.section.firstBar, barCount: state.section.barCount,
        changes: [{ eventId: changed.eventId, midi: changed.midi + 1 }],
        explanation: 'Raise the selected note by one semitone.'
      }]
    };
  };
  return { state, originalDocument, counts, proposalRef, repository, request, propose, getProviderContext: () => observedProviderContext, getCurrent: () => ({ currentRevisionId, currentDocument }), markStale: () => { currentRevisionId = '11111111-1111-4111-8111-111111111111'; } };
}

test('Coproducer route creates a proposal-first exact connected-song pitch edit from stable selected-part context', async () => {
  const h = harness();
  const result = await dispatchCoproducerRoute(h.request, h.repository, { propose: h.propose });
  assert.equal(result.status, 200);
  assert.equal(result.body.proposal.status, 'proposed');
  assert.equal(h.getProviderContext().request.compositionSelection.partId, h.state.part.partId);
  assert.deepEqual(h.getProviderContext().request.compositionSelection.eventIds, h.state.compositionSelection.eventIds);
  assert.deepEqual(h.getProviderContext().source.compositionContext, h.state.compositionContext);
  assert.equal(result.body.proposal.operations[0].type, 'edit_connected_song_pitches');
  assert.equal(h.counts.apply, 0, 'creating the proposal must not apply it');
  assert.deepEqual(h.counts, { provider: 1, save: 1, apply: 0, network: 0 });

  const operation = result.body.proposal.operations[0];
  assert.deepEqual(operation.changes, [{ eventId: h.state.event.eventId, beforeMidi: h.state.event.midi, afterMidi: h.state.event.midi + 1 }]);
  const beforeEvents = h.state.document.composition.score.events;
  const afterEvents = result.body.proposal.afterDocument.composition.score.events;
  const changed = afterEvents.filter((event, index) => event.midi !== beforeEvents[index].midi);
  assert.deepEqual(changed.map(event => event.eventId), [h.state.event.eventId]);
  assert.equal(result.body.proposal.afterDocument.composition.reviewState, 'review_required');
  assert.equal(result.body.proposal.afterDocument.composition.userAccepted, false);
  assert.equal(result.body.proposal.afterDocument.composition.rendererExport.status, 'blocked');
  assert.equal(result.body.proposal.afterDocument.composition.rendererExport.abc, null);
  assert.equal(stableJson(h.state.document), h.originalDocument, 'proposal compilation must not mutate the source document');
});

test('Apply validates the stored proposal, records connected-song application provenance, and rejects stale or tampered replay', async () => {
  const h = harness();
  const created = await dispatchCoproducerRoute(h.request, h.repository, { propose: h.propose });
  const applyRequest = { method: 'POST', pathname: `/v1/coproducer/proposals/${proposalId}/apply`, body: { baseRevisionId } };
  const applied = await dispatchCoproducerRoute(applyRequest, h.repository);
  assert.equal(applied.status, 200);
  assert.equal(applied.body.proposal.status, 'applied');
  const receipt = applied.body.plan.currentRevision.document.composition.score.editProvenance[0];
  assert.equal(receipt.applicationState, 'applied');
  assert.equal(receipt.proposalId, proposalId);
  assert.equal(receipt.appliedPlanRevisionId, appliedRevisionId);
  assert.equal(applied.body.plan.currentRevision.document.composition.userAccepted, false);
  assert.equal(applied.body.plan.currentRevision.document.composition.rendererExport.status, 'blocked');
  assert.equal(h.getCurrent().currentRevisionId, appliedRevisionId);
  await assert.rejects(dispatchCoproducerRoute(applyRequest, h.repository), error => error.status === 409 && error.code === 'proposal_not_actionable');

  // Exercise the store-integrity boundary independently: the route delegates Apply to the repository,
  // while this test repository verifies exact stored-operation replay without a SQL dependency.
  const invalid = structuredClone(created.body.proposal);
  invalid.afterDocument.composition.score.events.find(event => event.eventId === invalid.operations[0].changes[0].eventId).midi += 1;
  assert.throws(() => validateStoredCompositionProposal(invalid), /replay exactly/i);
  assert.deepEqual(h.counts, { provider: 1, save: 1, apply: 2, network: 0 });
});

test('stale base revision prevents Apply before a Plan revision is written', async () => {
  const h = harness();
  await dispatchCoproducerRoute(h.request, h.repository, { propose: h.propose });
  h.markStale();
  await assert.rejects(
    dispatchCoproducerRoute({ method: 'POST', pathname: `/v1/coproducer/proposals/${proposalId}/apply`, body: { baseRevisionId } }, h.repository),
    error => error.status === 409 && error.code === 'stale_plan_revision'
  );
  assert.equal(h.getCurrent().currentRevisionId, '11111111-1111-4111-8111-111111111111');
  assert.equal(h.counts.apply, 1);
  assert.equal(h.counts.network, 0);
});
