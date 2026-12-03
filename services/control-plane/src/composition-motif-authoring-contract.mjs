import { HttpError } from './domain.mjs';
import { midiCmp, midiRational } from './composition-timing.mjs';

const relations = ['introduce', 'repeat', 'return', 'variation', 'development'];
const reuseRelations = relations.slice(1);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new HttpError(400, 'invalid_plan', `compositionUnit.requiredMotifPlacements: ${message}`); };
const validBeat = value => record(value) && Object.keys(value).length === 2
  && Number.isInteger(value.n) && value.n >= 0 && value.n <= 1000000000
  && Number.isInteger(value.d) && value.d >= 1 && value.d <= 1000000000;

export function isCompositionMotifWireFailure(error) {
  return error?.code === 'invalid_plan' && typeof error.message === 'string'
    && error.message.startsWith('compositionUnit.requiredMotifPlacements: ');
}

/** Only actual placements in preceding occurrences establish motif history.
 * Palette entries, names, ancestry guesses and future occurrences do not.
 * A partial history must never turn an unknown first relation into introduce. */
export function compositionMotifAuthoringContext({ plan, occurrenceId, priorUnits = [] }) {
  const index = plan.occurrences.findIndex(item => item.id === occurrenceId);
  if (index < 0) throw new Error('The motif authoring contract needs a reviewed occurrence.');
  const occurrence = plan.occurrences[index];
  const preceding = plan.occurrences.slice(0, index);
  const missingOccurrenceIds = preceding.filter(item => !priorUnits.some(unit => unit.occurrenceId === item.id && Array.isArray(unit.motifs))).map(item => item.id);
  const placements = preceding.flatMap(item => priorUnits.filter(unit => unit.occurrenceId === item.id)
    .flatMap(unit => (unit.motifs ?? []).map(placement => ({ ...structuredClone(placement), occurrenceId: item.id }))))
    .sort((left, right) => {
      const leftIndex = preceding.findIndex(item => item.id === left.occurrenceId);
      const rightIndex = preceding.findIndex(item => item.id === right.occurrenceId);
      return leftIndex - rightIndex || midiCmp(midiRational(left.startBeat), midiRational(right.startBeat))
        || left.motifId.localeCompare(right.motifId);
    });
  const complete = missingOccurrenceIds.length === 0;
  const requiredMotifObligations = [...new Set(occurrence.recurringIdeaIds ?? [])].map(motifId => {
    const motif = plan.motifs.find(item => item.id === motifId);
    if (!motif) throw new Error('A required recurring idea must identify a declared Plan motif.');
    const priorPlacementCount = placements.filter(item => item.motifId === motifId).length;
    return { motifId, description: motif.description, priorPlacementCount,
      firstPlacementRelations: priorPlacementCount ? [...reuseRelations] : complete ? ['introduce'] : [...relations],
      earliestCurrentUnitPlacement: true };
  });
  return { requiredMotifObligations,
    motifPlacementHistory: { scope: 'preceding_authoring_plan_occurrences', complete,
      precedingOccurrenceIds: preceding.map(item => item.id), missingOccurrenceIds, placements } };
}

/** V3 wire-to-canonical projection copies explicitly authored placements only.
 * It neither infers parent motifs nor synthesizes event references or music. */
export function normalizeAuthoredCompositionMotifPlacements(value, { planDocument, occurrenceId, contractVersion = 1, priorUnits = [], allowRelationMismatch = false }) {
  if (![1, 2, 3, 4].includes(contractVersion)) throw new Error('Unknown composition authoring contract.');
  if (contractVersion < 3) return value;
  const { requiredMotifObligations } = compositionMotifAuthoringContext({ plan: planDocument.musicalPlan, occurrenceId, priorUnits });
  const required = value?.requiredMotifPlacements;
  if (!record(required)) fail('must be an object containing every exact required recurring idea ID.');
  const keys = Object.keys(required);
  if (keys.length !== requiredMotifObligations.length || keys.some(key => !requiredMotifObligations.some(item => item.motifId === key))) {
    fail('must contain exactly the required recurring idea IDs, with no missing or additional keys.');
  }
  if (!Array.isArray(value.motifs)) fail('the additional motifs field must be an array.');
  const placements = requiredMotifObligations.map(obligation => {
    const placement = required[obligation.motifId];
    if (!record(placement) || placement.motifId !== obligation.motifId) fail(`the ${obligation.motifId} placement must preserve its exact motifId.`);
    if (!relations.includes(placement.relation) || (!allowRelationMismatch && !obligation.firstPlacementRelations.includes(placement.relation))) fail(`the first ${obligation.motifId} placement must use ${obligation.firstPlacementRelations.join(', ')} according to actual prior history.`);
    // Required slots are the earliest placement of that identity in this unit.
    // Later same-unit repeats remain free to use ordinary canonical semantics.
    if (validBeat(placement.startBeat) && value.motifs.some(item => item?.motifId === obligation.motifId
      && validBeat(item.startBeat) && midiCmp(midiRational(item.startBeat), midiRational(placement.startBeat)) <= 0)) {
      fail(`the required ${obligation.motifId} slot must precede any additional placement of that identity.`);
    }
    return structuredClone(placement);
  });
  const { requiredMotifPlacements: _wireOnly, ...canonical } = value;
  return { ...canonical, motifs: [...placements, ...structuredClone(value.motifs)] };
}
