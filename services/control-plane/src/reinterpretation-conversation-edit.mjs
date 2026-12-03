import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { selectReinterpretationDraft, createEditedReinterpretationDraft, appendReinterpretationDraft, assertAdditiveReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { normalizeRationalSelection, rationalCompositionContext, compileRationalCompositionEdit, validateStoredRationalEdit } from './rational-composition-proposal.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const reject = message => { throw new HttpError(409, 'reinterpretation_conversation_selection_changed', message); };
export function normalizeAlternativeEditSelection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['draftId', 'materialSha256'].includes(key))
      || !/^[a-f0-9]{64}$/.test(value.materialSha256 ?? '')) reject('Select the exact saved alternative and content hash for this edit.');
  return { draftId: requireUuid(value.draftId, 'alternativeEditSelection.draftId'), materialSha256: value.materialSha256 };
}

/** An ephemeral editor/provider view of the same Song. Never publish this view
 * as the Song document: only the append-only successor below is publishable. */
export function alternativeConversationContext({ document, baseRevisionId, selection, context }) {
  baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId');
  const predecessorSelection = normalizeAlternativeEditSelection(selection);
  const selected = selectReinterpretationDraft(document, predecessorSelection);
  if (context?.kind !== 'song' || !context.rationalSelection || context.rationalSelection.alternatives) reject('Choose a section and part of this saved alternative before requesting a score edit.');
  const rationalSelection = normalizeRationalSelection(context.rationalSelection);
  const rationalContext = rationalCompositionContext(selected.document, rationalSelection);
  return { selected, predecessorSelection, context: { ...clone(context), basePlanRevisionId: baseRevisionId,
    alternativeEditSelection: predecessorSelection, rationalSelection, rationalContext },
    target: { version: 1, kind: 'saved_alternative_score', baseRevisionId, baseDocumentSha256: hash(document),
      ...predecessorSelection, baseCompositionSha256: rationalContext.baseCompositionSha256 } };
}

export function alternativeConversationProviderSource({ source, input }) {
  if (!input.alternativeEditSelection) return source;
  const revision = source?.plan?.currentRevision;
  if (!revision || revision.id.toLowerCase() !== input.baseRevisionId.toLowerCase()) reject('The selected alternative must belong to this exact saved Song revision.');
  const view = alternativeConversationContext({ document: revision.document, baseRevisionId: revision.id,
    selection: input.alternativeEditSelection, context: source.context });
  return { ...clone(source), plan: { ...clone(source.plan), currentRevision: { ...clone(revision), document: view.selected.document } },
    context: view.context, alternativeEditTarget: view.target,
    executionPolicy: { kind: 'selected_alternative_score_edit_v1', instructions: 'Edit only the exact selected saved alternative score using the selected rational occurrence and part. This is an editable alternative in the same Song. Preserve original sources, the active canonical score, arrangement and every predecessor. Return a normal bounded rational edit or clarification. Do not generate audio or claim the saved change is artist acceptance.' } };
}

/** Canonical assembly uses deterministic tie ordering. The ordinary rational
 * editor deliberately keeps unselected event order; an alternative is rebuilt
 * from full units, so normalize only this derived score before its receipt. */
function canonicalEditorComposition(composition) {
  const result = clone(composition);
  result.events.sort((left, right) => {
    const delta = BigInt(left.startBeat.n) * BigInt(right.startBeat.d) - BigInt(right.startBeat.n) * BigInt(left.startBeat.d);
    return (delta < 0n ? -1 : delta > 0n ? 1 : 0) || left.partId.localeCompare(right.partId) || left.voiceId.localeCompare(right.voiceId) || left.id.localeCompare(right.id);
  });
  return result;
}

function appendEditedAlternative(beforeDocument, successor) {
  const afterDocument = appendReinterpretationDraft(beforeDocument, successor);
  assertAdditiveReinterpretationDraft(beforeDocument, afterDocument, { draftId: successor.id, materialSha256: successor.materialSha256 });
  assertSongRevisionPreservation(beforeDocument, afterDocument);
  return validateSongPlanDocument(afterDocument);
}

/** Keep normal response validation and the existing typed canonical editor.
 * The only additional operation is an immutable-target publication envelope. */
export function compileAlternativeConversationProposal({ document, response, baseRevisionId, selection, context, compile, ...options }) {
  baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId');
  const beforeDocument = validateSongPlanDocument(document);
  const view = alternativeConversationContext({ document: beforeDocument, baseRevisionId, selection, context });
  const editContext = clone(view.context); delete editContext.alternativeEditSelection;
  const compiled = compile({ ...options, document: view.selected.document, response, baseRevisionId, context: editContext });
  if (!compiled.operations.length) return { ...compiled, beforeDocument, afterDocument: clone(beforeDocument) };
  if (compiled.operations.length !== 1 || !['edit_rational_composition', 'replace_rational_phrase'].includes(compiled.operations[0].type)) reject('This selected-alternative request requires a supported typed score edit.');
  validateStoredRationalEdit({ beforeDocument: view.selected.document, afterDocument: compiled.afterDocument, operations: compiled.operations, baseRevisionId });
  const successor = createEditedReinterpretationDraft({ document: beforeDocument, ...view.predecessorSelection,
    baseRevisionId, baseCompositionSha256: view.target.baseCompositionSha256, composition: canonicalEditorComposition(compiled.afterDocument.composition) });
  const successorSelection = { draftId: successor.id, materialSha256: successor.materialSha256 };
  const afterDocument = appendEditedAlternative(beforeDocument, successor);
  return { ...compiled, beforeDocument, afterDocument, operations: [{ type: 'edit_reinterpretation_alternative', version: 1,
    baseRevisionId, baseDocumentSha256: hash(beforeDocument), predecessorSelection: view.predecessorSelection,
    rationalSelection: view.context.rationalSelection, edits: compiled.operations, successorSelection }] };
}

/** Replay at Apply from the original full Song, exact alternative and typed
 * command. A forged sibling, altered canonical field or retarget cannot pass. */
export function validateStoredAlternativeConversationProposal({ beforeDocument, afterDocument, operations, baseRevisionId }) {
  if (!operations.some(operation => operation.type === 'edit_reinterpretation_alternative')) return false;
  baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId');
  if (operations.length !== 1) reject('An alternative edit must be one atomic proposal.');
  const operation = operations[0];
  if (Object.keys(operation).some(key => !['type', 'version', 'baseRevisionId', 'baseDocumentSha256', 'predecessorSelection', 'rationalSelection', 'edits', 'successorSelection'].includes(key))
      || operation.version !== 1 || operation.baseRevisionId !== baseRevisionId || operation.baseDocumentSha256 !== hash(beforeDocument)
      || !Array.isArray(operation.edits) || operation.edits.length !== 1
      || !['edit_rational_composition', 'replace_rational_phrase'].includes(operation.edits[0]?.type)) reject('The saved alternative proposal lost its exact request, source or typed command.');
  const view = alternativeConversationContext({ document: beforeDocument, baseRevisionId, selection: operation.predecessorSelection,
    context: { kind: 'song', rationalSelection: operation.rationalSelection } });
  const edited = compileRationalCompositionEdit({ document: view.selected.document, operation: operation.edits[0],
    selection: view.context.rationalSelection, baseRevisionId });
  if (stableJson(edited.operation) !== stableJson(operation.edits[0])) reject('The saved typed edit differs from its validated command.');
  const successor = createEditedReinterpretationDraft({ document: beforeDocument, ...view.predecessorSelection, baseRevisionId,
    baseCompositionSha256: view.target.baseCompositionSha256, composition: canonicalEditorComposition(edited.afterDocument.composition) });
  if (stableJson(operation.successorSelection) !== stableJson({ draftId: successor.id, materialSha256: successor.materialSha256 })
      || stableJson(appendEditedAlternative(beforeDocument, successor)) !== stableJson(afterDocument)) reject('The saved proposal changed its selected successor, active score, recordings or older alternatives.');
  assertSongRevisionPreservation(beforeDocument, afterDocument);
  return true;
}
