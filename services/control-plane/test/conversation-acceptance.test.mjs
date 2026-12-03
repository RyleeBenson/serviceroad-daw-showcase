import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/domain.mjs';
import {
  canProposeConversationOutline,
  compileConversationOutline,
  isConversationOutlineReplaceable
} from '../src/conversation-plan.mjs';
import { dispatchCoproducerAndDrain as dispatchCoproducerRoute } from './helpers/coproducer-worker-fixture.mjs';
import { validateConversationPassage } from '../src/conversation-passage.mjs';
import { validateConversationProposalIntegrity } from '../src/conversation-proposal-integrity.mjs';

const songId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const planId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const threadId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const initialMessageId = '11111111-1111-4111-8111-111111111111';
const revisionMessageId = '22222222-2222-4222-8222-222222222222';

function blankPlan() {
  return {
    schemaVersion: 1,
    notes: '',
    sectionDefinitions: [],
    sectionInstances: []
  };
}

function outline() {
  return {
    style: 'Slow industrial metal',
    tempoBpm: 68,
    feltPulse: 'Heavy half-time',
    pinnedRequirements: ['Keep the delayed reveal.'],
    unresolvedChoices: ['Decide whether the bridge returns.'],
    sectionIdentities: [{
      key: 'verse',
      id: null,
      name: 'Verse',
      role: 'verse',
      lyricsState: 'unresolved',
      recurringIdeas: []
    }],
    sequence: [{
      key: 'verse-one',
      id: null,
      sectionKey: 'verse',
      order: 1,
      approximateBars: { min: 8, max: 12 },
      treatment: 'Leave room for the vocal to settle.'
    }]
  };
}

test('automatic outline replacement is blocked after a human writes section musical notes', () => {
  const first = compileConversationOutline({
    document: blankPlan(),
    outline: outline(),
    idSeed: initialMessageId
  });
  assert.equal(isConversationOutlineReplaceable(first.afterDocument), true);

  const humanEditedPlan = structuredClone(first.afterDocument);
  humanEditedPlan.sectionDefinitions[0].musicalNotes = 'Hold the unresolved chord for one extra bar.';

  assert.equal(isConversationOutlineReplaceable(humanEditedPlan), false);
  assert.throws(
    () => compileConversationOutline({
      document: humanEditedPlan,
      outline: outline(),
      idSeed: revisionMessageId
    }),
    error => error instanceof HttpError
      && error.status === 409
      && error.code === 'conversation_outline_not_replaceable'
  );
});

function outlineProposal(outline) {
  return {
    summary: 'A working song outline',
    rationale: 'The section map follows the stated direction.',
    assumptions: [],
    questions: [],
    warnings: [],
    operations: [{ type: 'set_outline', outline }]
  };
}

function firstOutline() {
  return {
    style: 'Slow industrial metal',
    tempoBpm: 68,
    feltPulse: 'Heavy half-time',
    pinnedRequirements: ['Keep the ending unresolved.'],
    unresolvedChoices: ['Decide whether the bridge returns.'],
    sectionIdentities: [
      { key: 'verse', id: null, name: 'Verse', role: 'verse', lyricsState: 'unresolved', recurringIdeas: [] },
      { key: 'chorus', id: null, name: 'Chorus A', role: 'refrain', lyricsState: 'unresolved', recurringIdeas: ['unresolved final chord'] },
      { key: 'outro', id: null, name: 'Outro', role: 'ending', lyricsState: 'intentionally_instrumental', recurringIdeas: [] }
    ],
    sequence: [
      { key: 'verse-one', id: null, sectionKey: 'verse', order: 1, approximateBars: { min: 8, max: 12 }, treatment: 'Leave room for the vocal to settle.' },
      { key: 'chorus-one', id: null, sectionKey: 'chorus', order: 2, approximateBars: { min: 8, max: 12 }, treatment: 'Let the first arrival stay restrained.' },
      { key: 'chorus-two', id: null, sectionKey: 'chorus', order: 3, approximateBars: { min: 8, max: 12 }, treatment: 'Widen the second return.' },
      { key: 'chorus-three', id: null, sectionKey: 'chorus', order: 4, approximateBars: { min: 8, max: 12 }, treatment: 'Hold the final reveal.' },
      { key: 'outro-one', id: null, sectionKey: 'outro', order: 5, approximateBars: { min: 4, max: 8 }, treatment: 'Let the ending remain unresolved.' }
    ]
  };
}

function revisedOutline(draft, { treatmentOrder = 3, treatment = 'Push the second chorus harder.' } = {}) {
  const sectionKeyById = new Map(draft.sectionIdentities.map(item => [item.id, item.role]));
  return {
    style: draft.style,
    tempoBpm: draft.tempoBpm,
    feltPulse: draft.feltPulse,
    pinnedRequirements: [],
    unresolvedChoices: ['Decide whether the bridge returns.'],
    sectionIdentities: draft.sectionIdentities.map(item => ({
      key: item.role,
      id: item.id,
      name: item.name,
      role: item.role,
      lyricsState: item.lyricsState,
      recurringIdeas: item.recurringIdeas
    })),
    sequence: draft.sequence.map((item, index) => ({
      key: `occurrence-${index + 1}`,
      id: item.id,
      sectionKey: sectionKeyById.get(item.sectionId),
      order: item.order,
      approximateBars: item.approximateBars,
      treatment: item.order === treatmentOrder ? treatment : item.treatment
    }))
  };
}

function passageFor(sequenceId) {
  return {
    type: 'create_passage',
    sequenceId,
    passage: {
      title: 'Chorus pulse study',
      key: 'Em',
      tempoBpm: 68,
      meter: { numerator: 4, denominator: 4 },
      barCount: 2,
      tracks: [{
        id: 'riff',
        name: 'Low guitar',
        role: 'riff',
        events: [
          { barOffset: 0, start16th: 0, duration16ths: 8, kind: 'note', midi: 36 },
          { barOffset: 0, start16th: 8, duration16ths: 8, kind: 'note', midi: 43 },
          { barOffset: 1, start16th: 0, duration16ths: 16, kind: 'note', midi: 36 }
        ]
      }],
      harmony: [
        { barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Em', voicingMidi: [40, 47, 52] },
        { barOffset: 1, start16th: 0, duration16ths: 16, symbol: 'Em', voicingMidi: [40, 47, 52] }
      ]
    }
  };
}

function inMemoryRepository() {
  const state = {
    song: { id: songId, projectId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Untitled working song' },
    thread: { id: threadId, songId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    revision: {
      id: planId,
      songPlanId: planId,
      revisionNumber: 1,
      parentRevisionId: null,
      schemaVersion: 1,
      document: blankPlan(),
      origin: 'fixture',
      summary: 'Blank working Plan',
      createdAt: new Date().toISOString()
    },
    messages: [],
    proposals: []
  };
  const makeMessage = ({ role, kind, content, proposalId = null, context = null }) => ({
    id: crypto.randomUUID(), threadId, role, kind, content, proposalId, context, createdAt: new Date().toISOString()
  });
  return {
    state,
    async getSong(id) { return id === songId ? state.song : null; },
    async beginCoproducerRequest({ baseRevisionId, message, context, materials }) {
      if (state.revision.id.toLowerCase() !== baseRevisionId.toLowerCase()) return { stale: true, currentRevision: state.revision };
      const persistedContext = { ...(context || {}), conversationMode: true, ...(materials ? { materials } : {}) };
      const userMessage = makeMessage({ role: 'user', kind: 'request', content: message, context: persistedContext });
      state.messages.push(userMessage);
      return {
        thread: state.thread,
        message: userMessage,
        source: {
          song: state.song,
          plan: { id: planId, currentRevision: state.revision },
          context: persistedContext,
          conversationMaterials: materials || state.revision.document.conversationDraft?.materials || null
        }
      };
    },
    async saveCoproducerProposal({ baseRevisionId, compiled, assistantContent, providerUsage, providerDeployment }) {
      if (state.revision.id.toLowerCase() !== baseRevisionId.toLowerCase()) return { stale: true, currentRevision: state.revision };
      const now = new Date().toISOString();
      const proposal = {
        id: crypto.randomUUID(), threadId, songId, baseRevisionId,
        baseRevisionNumber: state.revision.revisionNumber,
        status: 'proposed', ...structuredClone(compiled), providerUsage, providerDeployment,
        appliedRevisionId: null, appliedRevisionNumber: null, createdAt: now, updatedAt: now
      };
      const message = makeMessage({ role: 'assistant', kind: 'proposal', content: assistantContent, proposalId: proposal.id });
      state.proposals.push(proposal);
      state.messages.push(message);
      return { thread: state.thread, proposal, message };
    },
    async applyCoproducerProposal({ proposalId, baseRevisionId, workingDraft = false }) {
      const proposal = state.proposals.find(item => item.id === proposalId);
      if (!proposal) return { missing: true };
      if (proposal.baseRevisionId.toLowerCase() !== baseRevisionId.toLowerCase()) return { wrongBaseRevision: true, proposal };
      if (proposal.status !== 'proposed') return { notActionable: true, proposal };
      if (proposal.baseRevisionId.toLowerCase() !== state.revision.id.toLowerCase()) return { stale: true, currentRevision: state.revision, proposal };
      validateConversationProposalIntegrity({
        beforeDocument: proposal.beforeDocument,
        afterDocument: proposal.afterDocument,
        operations: proposal.operations
      });
      const previous = state.revision;
      const now = new Date().toISOString();
      state.revision = {
        id: crypto.randomUUID(),
        songPlanId: planId,
        revisionNumber: previous.revisionNumber + 1,
        parentRevisionId: previous.id,
        schemaVersion: proposal.afterDocument.schemaVersion,
        document: structuredClone(proposal.afterDocument),
        origin: 'future_ai_proposal',
        summary: proposal.summary,
        createdAt: now
      };
      proposal.status = 'applied';
      proposal.appliedRevisionId = state.revision.id;
      proposal.appliedRevisionNumber = state.revision.revisionNumber;
      proposal.updatedAt = now;
      const message = makeMessage({
        role: 'assistant',
        kind: 'disposition',
        content: workingDraft
          ? `Working outline saved automatically as Plan revision ${state.revision.revisionNumber}. The song is not fully composed; musical sketches still need review.`
          : `Proposal applied as Plan revision ${state.revision.revisionNumber}.`,
        proposalId
      });
      state.messages.push(message);
      const plan = {
        songPlanId: planId,
        songId,
        undoTarget: previous,
        currentRevision: structuredClone(state.revision)
      };
      return { proposal: structuredClone(proposal), plan, message };
    },
    async dismissCoproducerProposal({ proposalId }) {
      const proposal = state.proposals.find(item => item.id === proposalId);
      if (!proposal) return { missing: true };
      proposal.status = 'dismissed';
      return { proposal };
    },
    async recordCoproducerNotice({ content }) {
      const message = makeMessage({ role: 'assistant', kind: 'notice', content });
      state.messages.push(message);
      return { message };
    },
    async getSongPlan() { return { songId, currentRevision: structuredClone(state.revision) }; },
    async listConversationAudioRecords() { return []; },
    async getCoproducerHistory() {
      return {
        thread: structuredClone(state.thread),
        messages: structuredClone(state.messages),
        proposals: structuredClone(state.proposals)
      };
    }
  };
}

test('mock conversation route saves an outline, revises it, keeps one passage, and reloads history without retrying', async () => {
  const repository = inMemoryRepository();
  const userLyrics = 'Private lyric line, left exactly as supplied.\n';
  let providerCalls = 0;
  const propose = async ({ source }) => {
    providerCalls += 1;
    if (providerCalls === 1) return outlineProposal(firstOutline());
    if (providerCalls === 2) {
      return outlineProposal(revisedOutline(source.plan.currentRevision.document.conversationDraft));
    }
    if (providerCalls === 3) {
      const sequenceId = source.plan.currentRevision.document.conversationDraft.sequence[1].id;
      return {
        summary: 'A short composed passage',
        rationale: 'A bounded note sketch for one chorus.',
        assumptions: [],
        questions: [],
        warnings: [],
        operations: [passageFor(sequenceId)]
      };
    }
    if (providerCalls === 4) {
      return outlineProposal(revisedOutline(source.plan.currentRevision.document.conversationDraft, {
        treatmentOrder: 4,
        treatment: 'Let the final chorus open out, then leave the ending unresolved.'
      }));
    }
    throw new Error('Unexpected extra provider call.');
  };
  const submit = (message, { materials, baseRevisionId = repository.state.revision.id } = {}) => dispatchCoproducerRoute({
    method: 'POST',
    pathname: `/v1/songs/${songId}/coproducer/proposals`,
    body: {
      baseRevisionId,
      message,
      context: { kind: 'song', id: songId },
      mode: 'conversation',
      ...(materials ? { materials } : {})
    }
  }, repository, { propose });

  const initial = await submit('Make a slow, heavy half-time industrial metal song with three chorus returns and an unresolved ending.', {
    materials: { lyrics: userLyrics, referenceNotes: '' }
  });
  assert.equal(initial.body.draftSaved, true);
  assert.equal(initial.body.plan.currentRevision.revisionNumber, 2);
  const initialDraft = initial.body.plan.currentRevision.document.conversationDraft;
  assert.equal(initialDraft.materials.lyrics, userLyrics);
  assert.equal(initialDraft.sequence.filter(item => item.sectionId === initialDraft.sectionIdentities.find(identity => identity.name === 'Chorus A').id).length, 3);
  const firstChorusIds = initialDraft.sequence.filter(item => item.sectionId === initialDraft.sectionIdentities.find(identity => identity.name === 'Chorus A').id).map(item => item.id);

  const revised = await submit('Push the second chorus harder, but keep the last one restrained.', { baseRevisionId: initial.body.plan.currentRevision.id });
  assert.equal(revised.body.draftSaved, true);
  assert.equal(revised.body.plan.currentRevision.revisionNumber, 3);
  const revisedDraft = revised.body.plan.currentRevision.document.conversationDraft;
  assert.deepEqual(revisedDraft.sequence.filter(item => firstChorusIds.includes(item.id)).map(item => item.id), firstChorusIds);
  assert.equal(revisedDraft.sequence.find(item => item.id === firstChorusIds[1]).treatment, 'Push the second chorus harder.');
  assert.equal(revisedDraft.materials.lyrics, userLyrics);

  const passageProposal = await submit('Compose a playable short passage for the first chorus.', { baseRevisionId: revised.body.plan.currentRevision.id });
  assert.equal(passageProposal.body.draftSaved, undefined);
  assert.equal(passageProposal.body.proposal.status, 'proposed');
  assert.equal(repository.state.revision.document.conversationDraft.passages.length, 0);

  const applied = await dispatchCoproducerRoute({
    method: 'POST',
    pathname: `/v1/coproducer/proposals/${passageProposal.body.proposal.id}/apply`,
    body: { baseRevisionId: revised.body.plan.currentRevision.id }
  }, repository, { propose });
  assert.equal(applied.body.proposal.status, 'applied');
  assert.equal(applied.body.plan.currentRevision.revisionNumber, 4);
  const savedPassage = validateConversationPassage(applied.body.plan.currentRevision.document.conversationDraft.passages[0]);
  assert.equal(savedPassage.sequenceId, firstChorusIds[0]);
  assert.equal(savedPassage.abc.sha256.length, 64);
  assert.equal(applied.body.plan.currentRevision.document.conversationDraft.materials.lyrics, userLyrics);

  const documentWithMusic = repository.state.revision.document;
  assert.equal(canProposeConversationOutline(documentWithMusic), true);
  assert.equal(isConversationOutlineReplaceable(documentWithMusic), false);
  const outlineAfterMusic = await submit('Open the last chorus out, while keeping the saved passage intact.', {
    baseRevisionId: repository.state.revision.id
  });
  assert.equal(outlineAfterMusic.body.draftSaved, undefined);
  assert.equal(outlineAfterMusic.body.proposal.status, 'proposed');
  assert.equal(repository.state.revision.revisionNumber, 4);
  const pendingOutline = repository.state.proposals.find(item => item.id === outlineAfterMusic.body.proposal.id);
  const savedDraftBeforeOutline = documentWithMusic.conversationDraft;
  assert.deepEqual(pendingOutline.operations[0].draft.sequence.map(item => item.id), savedDraftBeforeOutline.sequence.map(item => item.id));
  assert.deepEqual(pendingOutline.operations[0].draft.passages, savedDraftBeforeOutline.passages);
  assert.equal(pendingOutline.operations[0].draft.sequence.find(item => item.id === savedDraftBeforeOutline.sequence[3].id).treatment,
    'Let the final chorus open out, then leave the ending unresolved.');

  const untamperedAfterDocument = structuredClone(pendingOutline.afterDocument);
  pendingOutline.afterDocument.conversationDraft.passages = [];
  await assert.rejects(
    () => dispatchCoproducerRoute({
      method: 'POST',
      pathname: `/v1/coproducer/proposals/${pendingOutline.id}/apply`,
      body: { baseRevisionId: repository.state.revision.id }
    }, repository, { propose }),
    error => error instanceof HttpError && error.code === 'coproducer_proposal_integrity_invalid'
  );
  assert.equal(repository.state.revision.revisionNumber, 4);
  pendingOutline.afterDocument = untamperedAfterDocument;

  const keptOutline = await dispatchCoproducerRoute({
    method: 'POST',
    pathname: `/v1/coproducer/proposals/${pendingOutline.id}/apply`,
    body: { baseRevisionId: repository.state.revision.id }
  }, repository, { propose });
  assert.equal(keptOutline.body.proposal.status, 'applied');
  assert.equal(keptOutline.body.plan.currentRevision.revisionNumber, 5);
  assert.deepEqual(keptOutline.body.plan.currentRevision.document.conversationDraft.passages, savedDraftBeforeOutline.passages);
  assert.equal(keptOutline.body.plan.currentRevision.document.conversationDraft.materials.lyrics, userLyrics);

  const history = await dispatchCoproducerRoute({
    method: 'GET',
    pathname: `/v1/songs/${songId}/coproducer/history`
  }, repository, { propose });
  assert.equal(history.body.messages.filter(message => message.role === 'user').length, 4);
  assert.equal(history.body.proposals.length, 4);
  assert.equal(history.body.proposals.filter(item => item.status === 'applied').length, 4);
  assert.equal(providerCalls, 4);
});
