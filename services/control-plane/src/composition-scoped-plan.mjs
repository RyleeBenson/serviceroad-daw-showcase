import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionPlanV3, validateCompositionUnitV3 } from './composition-v3.mjs';
import { validateDelegatedCompositionScope } from './composition-authority.mjs';
import { renderedSeconds, midiRational, midiSub, midiAdd, midiCmp, midiBeatNumber } from './composition-timing.mjs';

const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'composition_scope_unavailable', message); };
const publicBeat = value => {
  const n = Number(value.n), d = Number(value.d);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d < 1) fail('Scoped timing exceeds exact supported coordinates.');
  return { n, d };
};
const cmp = (a, b) => midiCmp(midiRational(a), midiRational(b));
const subtract = (a, b) => publicBeat(midiSub(midiRational(a), midiRational(b)));

/** Exact derived authoring view, never a replacement parent Plan. Only one
 * requested occurrence is authored; all omitted obligations remain explicit
 * in the proof and unchanged in the parent Song. */
export function compileScopedCompositionPlan({ planDocument, scope }) {
  validateCompositionPlanV3(planDocument); validateDelegatedCompositionScope(scope);
  if (scope.kind === 'whole_song') {
    const body = { version: 'canonical-scoped-plan-v1', parentPlanSha256: hash(planDocument), derivedPlanSha256: hash(planDocument),
      scope: structuredClone(scope), coordinateTransform: 'identity', selectedPartIds: (planDocument.musicalPlan ?? planDocument).parts.map(part => part.id),
      omittedOccurrenceIds: [], unresolvedPartIds: [], unresolvedMotifIds: [], parentSourceUnchanged: true, fullSongComposed: false };
    return { planDocument: structuredClone(planDocument), derivedPlanDocument: structuredClone(planDocument), scopeProof: { ...body, sha256: hash(body) } };
  }
  if (scope.kind !== 'occurrence_parts' || scope.occurrenceIds.length !== 1) fail('Choose one exact occurrence for this incremental composition action.');
  const parent = planDocument.musicalPlan ?? planDocument;
  const occurrence = parent.occurrences.find(item => item.id === scope.occurrenceIds[0]);
  if (!occurrence) fail('The requested occurrence is not in the source Plan.');
  const selectedIds = scope.partIds.length ? [...scope.partIds] : [...occurrence.requiredPartIds];
  if (!selectedIds.length || selectedIds.some(id => !parent.parts.some(part => part.id === id) || !occurrence.requiredPartIds.includes(id))) fail('The requested parts must belong to this occurrence’s declared roster.');
  const selected = new Set(selectedIds), omittedPartIds = occurrence.requiredPartIds.filter(id => !selected.has(id));
  const start = occurrence.startBeat, stop = publicBeat(midiAdd(midiRational(start), midiRational(occurrence.durationBeats)));
  const map = values => {
    const active = values.filter(item => cmp(item.atBeat, start) <= 0).at(-1);
    if (!active) fail('The selected occurrence has no active source timing map.');
    return [{ ...structuredClone(active), atBeat: { n: 0, d: 1 } },
      ...values.filter(item => cmp(item.atBeat, start) > 0 && cmp(item.atBeat, stop) < 0).map(item => ({ ...structuredClone(item), atBeat: subtract(item.atBeat, start) }))];
  };
  // A groove phase cannot be reset silently at a section boundary. Keep the
  // full parent and ask its exact timing route to supply a qualified view.
  if (parent.grooveMap?.length) fail('Scoped authored groove phase needs its exact timing mapping; the parent groove has not been straightened or reset.');
  const partialParts = omittedPartIds.length > 0;
  const boundaryIntent = parent.ending.occurrenceId === occurrence.id && !partialParts
    ? parent.ending.intent
    : `End this standalone audition at the selected passage boundary. The parent Song continuation and ending remain unresolved outside this audition. Parent outgoing direction: ${occurrence.transitionIntent || 'none specified'}`;
  const lyrics = (parent.lyrics ?? []).map(lyric => ({ ...structuredClone(lyric), placements: lyric.placements
    .filter(placement => placement.occurrenceId === occurrence.id && selected.has(placement.partId))
    .map(placement => ({ ...structuredClone(placement), startBeat: subtract(placement.startBeat, start), endBeat: subtract(placement.endBeat, start) })) }))
    .filter(lyric => lyric.placements.length);
  const referenceUses = (parent.referenceUses ?? []).flatMap(use => {
    if (!use.placements?.length) return use.exact ? [] : [structuredClone(use)];
    const placements = use.placements.filter(placement => placement.occurrenceId === occurrence.id && selected.has(placement.partId))
      .map(placement => ({ ...structuredClone(placement), startBeat: subtract(placement.startBeat, start) }));
    return placements.length ? [{ ...structuredClone(use), placements }] : [];
  });
  const derived = { ...structuredClone(parent), parts: parent.parts.filter(part => selected.has(part.id)).map(part => ({ ...structuredClone(part), required: true })),
    occurrences: [{ ...structuredClone(occurrence), startBeat: { n: 0, d: 1 }, requiredPartIds: selectedIds,
      sectionDefinitionId: null, sectionOverrides: [], transitionIntent: '', recurringIdeaIds: partialParts ? [] : [...(occurrence.recurringIdeaIds ?? [])] }],
    sectionDefinitions: [], tempoMap: map(parent.tempoMap), meterMap: map(parent.meterMap), grooveMap: [], lyrics, referenceUses,
    // Full parent protections remain retained. No absence in a selected view
    // is permission to change protected material in the original Song.
    protectedMaterial: structuredClone(parent.protectedMaterial ?? []),
    ending: { occurrenceId: occurrence.id, intent: boundaryIntent },
    deferredLyrics: (parent.deferredLyrics ?? []).filter(item => item.occurrenceIds.includes(occurrence.id) && derivedVocalPart(parent.parts, selected))
      .map(item => ({ ...structuredClone(item), occurrenceIds: [occurrence.id] })) };
  const duration = renderedSeconds(derived, occurrence.durationBeats);
  derived.durationSeconds = midiBeatNumber(duration);
  const derivedPlanDocument = planDocument.musicalPlan ? { ...structuredClone(planDocument), musicalPlan: derived } : derived;
  validateCompositionPlanV3(derivedPlanDocument);
  const proofBody = { version: 'canonical-scoped-plan-v1', parentPlanSha256: hash(planDocument), derivedPlanSha256: hash(derivedPlanDocument),
    scope: structuredClone(scope), occurrenceId: occurrence.id, selectedPartIds: selectedIds,
    parentStartBeat: structuredClone(start), durationBeats: structuredClone(occurrence.durationBeats),
    coordinateTransform: 'subtract_parent_occurrence_start_exactly',
    omittedOccurrenceIds: parent.occurrences.filter(item => item.id !== occurrence.id).map(item => item.id),
    unresolvedPartIds: omittedPartIds, unresolvedMotifIds: partialParts ? [...(occurrence.recurringIdeaIds ?? [])] : [],
    boundary: { kind: parent.ending.occurrenceId === occurrence.id && !partialParts ? 'parent_ending' : 'audition_boundary',
      parentTransitionIntent: occurrence.transitionIntent, parentEnding: structuredClone(parent.ending), auditionIntent: boundaryIntent },
    parentSourceUnchanged: true, fullSongComposed: false };
  const scopeProof = { ...proofBody, sha256: hash(proofBody) };
  return { planDocument: derivedPlanDocument, derivedPlanDocument, scopeProof };
}
function derivedVocalPart(parts, selected) { return parts.some(part => selected.has(part.id) && part.kind === 'vocal'); }

/** Normalized unit retains original occurrence/part/event IDs. Its plan hash
 * binds the exact derived view; the separate proof binds the unchanged parent. */
export function validateScopedCompositionUnitV3(unit, { planDocument, scope, planRevisionId, runId, occurrenceId, scopeProof = null } = {}) {
  const derived = compileScopedCompositionPlan({ planDocument, scope });
  if (scopeProof && stableJson(scopeProof) !== stableJson(derived.scopeProof)) fail('The saved scoped Plan proof differs from its exact parent and selection.');
  if (occurrenceId !== derived.scopeProof.occurrenceId) fail('The unit targets a different selected occurrence.');
  return validateCompositionUnitV3(unit, { planDocument: derived.planDocument, planRevisionId, planSha256: derived.scopeProof.derivedPlanSha256, runId, occurrenceId });
}
