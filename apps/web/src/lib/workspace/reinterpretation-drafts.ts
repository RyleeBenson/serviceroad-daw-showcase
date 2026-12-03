import type { ReinterpretationDraftSelection, SongPlanDocument, SourceDerivedAlternative } from '../control-api';

/** Display only. The server revalidates the exact draft and its source authority. */
export function savedReinterpretationDrafts(document: SongPlanDocument): SourceDerivedAlternative[] {
  if (document.compositionDraftMaterial?.schemaVersion !== 2) return [];
  const drafts = document.compositionDraftMaterial.alternatives ?? [];
  return drafts.filter(draft => ['source-derived-canonical-alternative-v1', 'source-derived-canonical-alternative-edit-v1'].includes(draft.version)
    && draft.state === 'alternative' && typeof draft.id === 'string' && !!draft.id
    && /^[a-f0-9]{64}$/.test(draft.materialSha256) && draft.composition?.schemaVersion === 3
    && !!draft.sourcePlanDocument?.musicalPlan);
}

export function selectedReinterpretationDraft(document: SongPlanDocument, selection: ReinterpretationDraftSelection | null): SourceDerivedAlternative | null {
  if (!selection) return null;
  const matches = savedReinterpretationDrafts(document).filter(draft => draft.id.toLowerCase() === selection.draftId.toLowerCase()
    && draft.materialSha256 === selection.materialSha256);
  return matches.length === 1 ? matches[0] : null;
}

/** No fields from the parent's active score/arrangement become alternative inputs. */
export function reinterpretationGenerationView(document: SongPlanDocument, selection: ReinterpretationDraftSelection) {
  const draft = selectedReinterpretationDraft(document, selection);
  if (!draft) throw new Error('This saved alternative changed. Select its current version before continuing.');
  return { musicalPlan: structuredClone(draft.sourcePlanDocument.musicalPlan), composition: structuredClone(draft.composition) };
}

export function reinterpretationGenerationRequest(document: SongPlanDocument, baseRevisionId: string, selection: ReinterpretationDraftSelection, message: string, alternativeAuditionMode?: 'complete_score_experiment') {
  if (alternativeAuditionMode !== undefined && alternativeAuditionMode !== 'complete_score_experiment') throw new Error('Choose a supported audition mode.');
  const draft = selectedReinterpretationDraft(document, selection);
  if (!draft) throw new Error('This saved alternative changed. Select its current version before generating.');
  return {baseRevisionId, alternativeSelection: {draftId: draft.id, materialSha256: draft.materialSha256},
    ...(alternativeAuditionMode !== undefined ? {alternativeAuditionMode} : {}),
    message: message.trim() || 'Generate a recording from this selected saved alternative, using its written music and style.',
    audioIntent: 'audition' as const, executionPolicy: 'delegated' as const};
}

/** Equal notes alone cannot prove that this request saved a successor. */
export function recoveredReinterpretationEdit(document: SongPlanDocument, pending: {
  baseRevisionId: string; selection: ReinterpretationDraftSelection; baseCompositionSha256: string; compositionSha256: string
}): SourceDerivedAlternative | null {
  const matching = savedReinterpretationDrafts(document).filter(draft => {
    const source = draft.editSource;
    return draft.version === 'source-derived-canonical-alternative-edit-v1' && source
      && [source.draftId, source.materialSha256, source.baseCompositionSha256, source.submittedCompositionSha256, source.baseRevisionId].every(value => typeof value === 'string')
      && draft.id.toLowerCase() !== pending.selection.draftId.toLowerCase()
      && source.draftId.toLowerCase() === pending.selection.draftId.toLowerCase()
      && source.materialSha256 === pending.selection.materialSha256
      && source.baseRevisionId.toLowerCase() === pending.baseRevisionId.toLowerCase()
      && source.baseCompositionSha256 === pending.baseCompositionSha256
      && source.submittedCompositionSha256 === pending.compositionSha256;
  });
  return matching.length === 1 ? matching[0] : null;
}
