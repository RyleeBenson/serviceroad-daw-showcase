import { validateStoredAlternativeConversationProposal } from './reinterpretation-conversation-edit.mjs';
import {validateStoredPerformerAssignments} from './performer-assignment.mjs';
import {validateStoredRationalAlternatives} from './rational-composition-alternatives.mjs';
import {validateStoredRationalEdit} from './rational-composition-proposal.mjs';
import { HttpError, stableJson, sha256Hex } from './domain.mjs';
import { planContentHash } from './musical-plan.mjs';
import {
  buildCompositionSelectionContext,
  isBoundedCompositionOperation,
  normalizeCompositionSelection,
  validateBoundedCompositionReceipts,
  validateInitialCompositionProposal
} from './composition-edit-operations.mjs';
import { bridgeConnectedSongToComposition } from './connected-song-composition-bridge.mjs';
import { validateStoredConnectedSongPitchEdit, validateStoredConnectedSongRhythmEdit } from './connected-song-composition-edits.mjs';
import {materializeReviewedCompositionRoot} from './composition-reviewed-root.mjs';

/** Recheck composition proposal receipts at the persisted-proposal Apply boundary. */
export function validateStoredCompositionProposal({ beforeDocument, afterDocument, operations, baseRevisionId }) {
  if(validateStoredAlternativeConversationProposal({beforeDocument,afterDocument,operations,baseRevisionId}))return true;
  if(validateStoredPerformerAssignments({beforeDocument,afterDocument,operations,baseRevisionId}))return true;
  if(operations.some(op=>op.type==='rational_composition_alternatives'))return validateStoredRationalAlternatives({beforeDocument,afterDocument,operations,baseRevisionId});
  if(operations.some(op=>['edit_rational_composition','replace_rational_phrase'].includes(op.type)))return validateStoredRationalEdit({beforeDocument,afterDocument,operations,baseRevisionId});
  const reviewed = operations.filter(operation => operation.type === 'compose_reviewed_plan');
  if (reviewed.length) {
    const operation = reviewed[0];
    const expected = materializeReviewedCompositionRoot({beforeDocument,composition:operation.composition,baseRevisionId});
    if (reviewed.length !== 1 || operations.length !== 1
        || !operation.runId || !operation.reviewId || !baseRevisionId
        || operation.planSha256 !== planContentHash(beforeDocument)
        || operation.composition?.schemaVersion !== 3
        || operation.compositionSha256 !== sha256Hex(stableJson(operation.composition))
        || stableJson(expected) !== stableJson(afterDocument)) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'This composition does not match its reviewed plan and completed run.');
    }
    return true;
  }
  const connectedSong = operations.filter(operation => operation.type === 'develop_connected_song');
  if (connectedSong.length) {
    if (connectedSong.length !== 1 || operations.length !== 1 || !baseRevisionId) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'A connected-song composition import must be a single operation bound to its base Plan revision.');
    }
    const expected = bridgeConnectedSongToComposition({
      document: beforeDocument,
      planRevisionId: baseRevisionId,
      connectedSong: connectedSong[0].connectedSong
    });
    if (afterDocument?.schemaVersion !== 2 || stableJson(afterDocument.composition) !== stableJson(expected)) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'The saved connected-song composition does not replay from its exact source Plan and operation.');
    }
    return true;
  }
  const connectedSongPitches = operations.filter(operation => operation.type === 'edit_connected_song_pitches');
  if (connectedSongPitches.length) {
    if (connectedSongPitches.length !== 1 || operations.length !== 1) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'A connected-song pitch edit must be one atomic proposal bound to its exact Plan revision.');
    }
    validateStoredConnectedSongPitchEdit({ beforeDocument, afterDocument, operation: connectedSongPitches[0], baseRevisionId });
    return true;
  }
  const connectedSongRhythm = operations.filter(operation => operation.type === 'edit_connected_song_rhythm');
  if (connectedSongRhythm.length) {
    if (connectedSongRhythm.length !== 1 || operations.length !== 1) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'A connected-song rhythm edit must be one atomic proposal bound to its exact Plan revision.');
    }
    validateStoredConnectedSongRhythmEdit({ beforeDocument, afterDocument, operation: connectedSongRhythm[0], baseRevisionId });
    return true;
  }
  const initial = operations.filter(operation => operation.type === 'draft_song_composition');
  if (initial.length) {
    if (initial.length !== 1 || operations.length !== 1) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'An initial composition proposal must contain exactly one whole-Song operation.');
    }
    validateInitialCompositionProposal(beforeDocument, afterDocument, initial[0], {
      kind: 'song',
      basePlanRevisionId: baseRevisionId
    });
    return true;
  }

  const bounded = operations.filter(operation => isBoundedCompositionOperation(operation.type));
  if (!bounded.length) {
    if (stableJson(beforeDocument?.composition ?? null) !== stableJson(afterDocument?.composition ?? null)) {
      throw new HttpError(409, 'coproducer_invalid_proposal', 'A saved proposal changed the canonical composition without a recognized composition operation receipt.');
    }
    return false;
  }
  if (bounded.length !== operations.length) {
    throw new HttpError(409, 'coproducer_invalid_proposal', 'Bounded composition edits must remain an atomic musical proposal.');
  }
  const frozenSelections = bounded.map(operation => operation.compositionSelection);
  if (frozenSelections.some(selection => !selection)
      || frozenSelections.some(selection => stableJson(selection) !== stableJson(frozenSelections[0]))) {
    throw new HttpError(409, 'coproducer_invalid_proposal', 'The saved composition edits do not share one frozen selection.');
  }
  const selection = normalizeCompositionSelection(frozenSelections[0], frozenSelections[0].sectionInstanceId);
  const compositionContext = buildCompositionSelectionContext(beforeDocument, baseRevisionId, selection);
  validateBoundedCompositionReceipts(beforeDocument.composition, afterDocument.composition, bounded, {
    kind: 'section_instance',
    id: selection.sectionInstanceId,
    basePlanRevisionId: baseRevisionId,
    compositionSelection: selection,
    compositionContext
  });
  return true;
}
