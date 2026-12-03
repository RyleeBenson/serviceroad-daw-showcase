import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateConversationDraft } from './conversation-plan.mjs';
import { isScoreOnlyCompositionAuthority } from './composition-authority.mjs';
import { midiRational, midiAdd, midiSub, midiCmp } from './composition-timing.mjs';

const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'canonical_score_outline_changed', message); };
const cmp = (left, right) => midiCmp(midiRational(left), midiRational(right));

/** An outline has no score to convert. Its exact identity/order/requirements are
 * input to fresh canonical authoring and remain unchanged in the Song. Never
 * pass a note-bearing legacy passage through this path as prose. */
export function canonicalScoreOutlineContext(admission) {
  if (!isScoreOnlyCompositionAuthority(admission?.authority) || admission.sourcePlan || admission.authority.scope.kind !== 'whole_song') return null;
  const document = admission.sourceDocument, original = document?.conversationDraft;
  if (!original) return null;
  const outline = validateConversationDraft(original, document);
  if (outline.connectedSong || outline.passages.length) fail('Existing written passages require their original source-bound workflow; they cannot be replaced by outline-only authoring.');
  return { version: 'canonical-score-outline-v1', outlineSha256: hash(original),
    outline: structuredClone(original), retainedPassageCount: 0,
    preservation: 'The exact source outline remains in the same Song. Its identities/order guide new canonical notation; no existing notes are converted or rewritten.' };
}

export const canonicalScoreOutlineInstructions = [
  'For sourceOutline, preserve its exact ordered sequence IDs as musicalPlan.occurrences[].id and its section identity IDs as sectionDefinitions[].id. Each occurrence uses its source sectionId as sectionDefinitionId. Include each source occurrence once, in order, and each source identity once. Preserve its name. Choose the new parts, meter, harmony and notes from the owner brief and source outline; there is no required guitar/drums roster or opening/picked/fast/return form.',
  'Keep source pinnedRequirements, treatments and recurringIdeas as source direction, and proposedChoices as reversible prior proposals. Resolve only decisions delegated by the current composition request. For an approximateBars range, author a complete integer number of bars in that range; a null range permits a new reversible length choice. The server keeps the original outline unchanged, including its original choices and text. Do not emit, edit or claim to convert legacy passages.'
].join('\n');

export function validateCanonicalScoreOutline(plan, context) {
  if (!context) return plan;
  const outline = context.outline;
  if (context.version !== 'canonical-score-outline-v1' || context.outlineSha256 !== hash(outline)
      || outline.passages.length || outline.connectedSong) fail('The exact saved outline context changed.');
  if (plan.occurrences.length !== outline.sequence.length || plan.sectionDefinitions.length !== outline.sectionIdentities.length) fail('Canonical authoring must retain every source outline section identity and ordered occurrence.');
  for (const identity of outline.sectionIdentities) {
    const definition = plan.sectionDefinitions.find(item => item.id === identity.id);
    if (!definition || definition.name !== identity.name) fail('A canonical section must retain its exact source outline identity and name.');
  }
  for (const [index, source] of outline.sequence.entries()) {
    const occurrence = plan.occurrences[index];
    if (occurrence.id !== source.id || occurrence.sectionDefinitionId !== source.sectionId) fail('The canonical score changed its source outline order or section linkage.');
    if (!source.approximateBars) continue;
    const start = midiRational(occurrence.startBeat), stop = midiAdd(start, midiRational(occurrence.durationBeats));
    const active = plan.meterMap.filter(item => cmp(item.atBeat, start) <= 0).at(-1);
    if (!active) fail('The outlined occurrence has no authored meter.');
    const meters = [{ ...active, atBeat: start }, ...plan.meterMap.filter(item => cmp(item.atBeat, start) > 0 && cmp(item.atBeat, stop) < 0)];
    let bars = 0n;
    for (const [position, meter] of meters.entries()) {
      const span = midiSub(position + 1 < meters.length ? midiRational(meters[position + 1].atBeat) : stop, midiRational(meter.atBeat));
      const numerator = span.n * BigInt(meter.denominator), denominator = span.d * BigInt(meter.numerator) * 4n;
      if (numerator < 0n || numerator % denominator !== 0n) fail('An outline bar range needs complete authored bars at each meter change.');
      bars += numerator / denominator;
    }
    if (bars < BigInt(source.approximateBars.min) || bars > BigInt(source.approximateBars.max)) fail('The canonical score exceeded the saved outline bar range. Its original request and output remain retained.');
  }
  return plan;
}
