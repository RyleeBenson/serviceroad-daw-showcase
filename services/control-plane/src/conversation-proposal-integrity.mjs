import { HttpError, stableJson } from './domain.mjs';
import { canProposeConversationOutline, planSectionsFromDraft, validateConversationDraft } from './conversation-plan.mjs';
import { validateConnectedSong } from './connected-song.mjs';
import { validateConversationPassage } from './conversation-passage.mjs';
import { bridgeConnectedSongToComposition } from './connected-song-composition-bridge.mjs';

/** Reconstruct the exact allowed document at Apply, from the saved operation. */
export function validateConversationProposalIntegrity({ beforeDocument, afterDocument, operations, baseRevisionId }) {
  if (!operations.some(operation => ['set_outline', 'create_passage', 'revise_passage', 'develop_connected_song'].includes(operation.type))) return;
  const reject = () => { throw new HttpError(409, 'coproducer_proposal_integrity_invalid', 'The saved musical suggestion does not match its operation. Nothing was changed.'); };
  if (operations.length !== 1) reject();
  const operation = operations[0];
  const expected = structuredClone(beforeDocument);
  if (operation.type === 'set_outline') {
    if (!canProposeConversationOutline(beforeDocument)) reject();
    const draft = validateConversationDraft(operation.draft);
    const originalDraft = beforeDocument.conversationDraft;
    if (stableJson(draft.passages) !== stableJson(originalDraft?.passages || [])
        || stableJson(draft.connectedSong ?? null) !== stableJson(originalDraft?.connectedSong ?? null)) reject();
    if (originalDraft) {
      if (originalDraft.sectionIdentities.some(item => !draft.sectionIdentities.some(next => next.id === item.id))) reject();
      if (originalDraft.sequence.some(item => !draft.sequence.some(next => next.id === item.id))) reject();
      for (const passage of originalDraft.passages) {
        const previous = originalDraft.sequence.find(item => item.id === passage.sequenceId);
        const next = draft.sequence.find(item => item.id === passage.sequenceId);
        if (!next || next.sectionId !== previous?.sectionId || (next.approximateBars ? next.approximateBars.max < passage.barCount : previous?.approximateBars !== null)) reject();
      }
    }
    const { definitions, instances } = planSectionsFromDraft(draft);
    expected.sectionDefinitions = definitions; expected.sectionInstances = instances; expected.conversationDraft = draft;
  } else if (operation.type === 'develop_connected_song') {
    if (!canProposeConversationOutline(beforeDocument)) reject();
    if (!baseRevisionId) reject();
    const draft = validateConversationDraft(beforeDocument.conversationDraft, beforeDocument);
    const connectedSong = validateConnectedSong(operation.connectedSong, { draft });
    if (connectedSong.reviewState !== 'draft' || connectedSong.userAccepted !== false) reject();
    expected.conversationDraft = { ...draft, connectedSong };
    expected.schemaVersion = 2;
    expected.composition = bridgeConnectedSongToComposition({
      document: beforeDocument,
      planRevisionId: baseRevisionId,
      connectedSong
    });
  } else {
    const draft = validateConversationDraft(beforeDocument.conversationDraft, beforeDocument);
    const passage = validateConversationPassage(operation.passage, { allowedSequenceIds: draft.sequence.map(section => section.id) });
    if (operation.sequenceId !== passage.sequenceId) reject();
    const current = draft.passages.find(item => item.sequenceId === operation.sequenceId);
    if (operation.type === 'create_passage' ? !!current : !current || operation.baseContentSha256 !== current.contentSha256) reject();
    expected.conversationDraft = { ...draft, passages: current
      ? draft.passages.map(item => item.sequenceId === operation.sequenceId ? passage : item)
      : [...draft.passages, passage] };
  }
  if (stableJson(expected) !== stableJson(afterDocument)) reject();
}
