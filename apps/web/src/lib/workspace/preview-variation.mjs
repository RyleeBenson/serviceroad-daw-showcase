/** @type {Record<'A'|'B'|'C', Record<string, string>>} */
const slotTreatmentDefaults = {
  A: {
    groove: 'Keep the pulse relaxed with lighter syncopation.',
    'arrangement intensity': 'Use a restrained arrangement with more negative space.',
    texture: 'Keep the texture sparse and close.',
    melody: 'Keep the melodic contour restrained and mostly stepwise.',
    harmony: 'Use a simple, stable harmonic color.',
    'riff character': 'Keep the riff understated and spacious.',
    'lyrics / phrasing': 'Use an unhurried, clearly articulated phrasing.',
    drums: 'Use light drums with a steady, understated pattern.',
    'bass movement': 'Keep the bass movement simple and grounded.',
    dynamics: 'Keep the dynamics even and controlled.',
    transition: 'Make the transition smooth and understated.'
  },
  B: {
    groove: 'Give the pulse a firmer, more driving rhythmic feel.',
    'arrangement intensity': 'Build a stronger rhythmic foundation and firmer low end.',
    texture: 'Add a little definition while keeping the arrangement uncluttered.',
    melody: 'Give the melody a more memorable, clearly shaped contour.',
    harmony: 'Add a little harmonic movement while keeping the tonal center clear.',
    'riff character': 'Make the riff more rhythmic and assertive.',
    'lyrics / phrasing': 'Use a more rhythmically engaged vocal phrasing.',
    drums: 'Use a firmer drum pattern with a clear backbeat.',
    'bass movement': 'Give the bass a more active, rhythmically locked movement.',
    dynamics: 'Shape a noticeable lift without making the section feel oversized.',
    transition: 'Give the transition a clear, purposeful lift.'
  },
  C: {
    groove: 'Use a looser, more flowing interpretation of the pulse.',
    'arrangement intensity': 'Widen the texture with added layers while keeping the section identity.',
    texture: 'Use a wider texture with a few complementary layers.',
    melody: 'Use a more flowing melodic contour with gentle variation.',
    harmony: 'Use a warmer, slightly richer harmonic color.',
    'riff character': 'Give the riff a more open, sustained character.',
    'lyrics / phrasing': 'Use a more fluid phrasing with expressive breath and space.',
    drums: 'Use a more open drum pattern with lighter fills.',
    'bass movement': 'Use a more melodic bass response around the main pulse.',
    dynamics: 'Add a gradual dynamic swell while preserving the section scale.',
    transition: 'Use a more spacious transition that opens into the next section.'
  }
};

export const previewVariationAxes = Object.freeze(Object.keys(slotTreatmentDefaults.A));
export const previewCandidateDescriptionMaxLength = 240;

/** @param {Record<string, any>} input @returns {string[]} */
export function previewRequestBlockers(input) {
  const blockers = [];
  if (!input.hasSong) blockers.push('Open a durable Song.');
  if (!input.planReady) blockers.push('Read the current durable Plan revision successfully.');
  if (!input.hasSection) blockers.push('Select a section occurrence.');
  if (input.instrumentalOnly
    ? !input.instrumentalAllowed
    : (input.sectionIntentionallyInstrumental || !input.lyricsPresent)) {
    blockers.push('Supply exact lyrics or select Instrumental only for a section marked intentionally instrumental.');
  }
  if (input.lyricsCodeUnits > input.maxLyricsCodeUnits) blockers.push('Shorten the submitted lyric or instrumental marker text.');
  if (!input.stylePresent) blockers.push('Add the section style direction.');
  if (input.styleCodeUnits > input.maxStyleCodeUnits) blockers.push('Shorten the style direction to the Preview limit.');
  if (!input.validTempo) blockers.push('Use an integer tempo from 30 to 300 BPM, or leave tempo blank.');
  if (input.allowedAxisCount < 1) blockers.push('Choose at least one variation axis.');
  if (!input.candidateMutationsValid) blockers.push('Give A, B, and C distinct treatments for every allowed axis.');
  if (input.busy) blockers.push('Wait for the current Preview read or request to finish.');
  if (!Number.isInteger(input.semanticMinTokens) || input.semanticMinTokens < 0) blockers.push('Set a non-negative integer semantic minimum.');
  if (!Number.isInteger(input.semanticMaxTokens) || input.semanticMaxTokens <= input.semanticMinTokens
    || input.semanticMaxTokens > input.maxSemanticTokens) blockers.push('Set a semantic maximum above the minimum and within the Preview limit.');
  if (!Number.isFinite(input.guidanceScale) || input.guidanceScale < 0.1 || input.guidanceScale > 10) blockers.push('Set guidance from 0.1 to 10.');
  if (!Number.isInteger(input.inferenceSteps) || input.inferenceSteps < 1 || input.inferenceSteps > 100) blockers.push('Set an integer NAR step count from 1 to 100.');
  if (input.hasLinkedAbc && !['melody', 'full'].includes(input.cot)) blockers.push('Choose Melody or Full COT when this section has linked ABC.');
  return blockers;
}

const slotSummaryDefaults = Object.freeze({
  A: 'Restrained treatment with more negative space',
  B: 'Stronger rhythmic foundation and a firmer low end',
  C: 'Wider texture with added layers while keeping the section identity'
});

/** @param {'A'|'B'|'C'} slot */
export function defaultPreviewSummary(slot) {
  if (!slotSummaryDefaults[slot]) throw new Error(`Unknown Preview slot: ${slot}`);
  return slotSummaryDefaults[slot];
}

/** @param {'A'|'B'|'C'} slot @param {string[]} axes @returns {Record<string, string>} */
export function defaultPreviewTreatments(slot, axes) {
  if (!slotTreatmentDefaults[slot]) throw new Error(`Unknown Preview slot: ${slot}`);
  return Object.fromEntries([...new Set(axes)].map((axis) => [
    axis,
    slotTreatmentDefaults[slot][axis] ?? `Emphasize ${axis} while preserving the section's established identity.`
  ]));
}

/**
 * @param {string[]} axes
 * @param {Record<'A'|'B'|'C', Record<string, string>>} treatments
 * @param {Record<'A'|'B'|'C', string>} summaries
 * @returns {Record<'A'|'B'|'C', {description: string, changes: Record<string, string>}>}
 */
export function buildPreviewCandidateMutations(axes, treatments, summaries = slotSummaryDefaults) {
  const uniqueAxes = [...new Set(axes)];
  if (!uniqueAxes.length) throw new Error('At least one effective allowed variation axis is required.');
  /** @type {Record<'A'|'B'|'C', {description: string, changes: Record<string, string>}>} */
  const candidates = { A: { description: '', changes: {} }, B: { description: '', changes: {} }, C: { description: '', changes: {} } };
  for (const slot of /** @type {Array<'A'|'B'|'C'>} */ (['A', 'B', 'C'])) {
    const supplied = treatments?.[slot] ?? {};
    /** @type {Record<string, string>} */
    const changes = {};
    for (const axis of uniqueAxes) {
      const treatment = supplied[axis];
      if (typeof treatment !== 'string' || !treatment.trim()) {
        throw new Error(`Preview ${slot} needs a non-empty treatment for “${axis}”.`);
      }
      changes[axis] = treatment.trim();
    }
    const description = summaries?.[slot];
    if (typeof description !== 'string' || !description.trim()) {
      throw new Error(`Preview ${slot} needs a non-empty candidate summary.`);
    }
    if (description.trim().length > previewCandidateDescriptionMaxLength) {
      throw new Error(`Preview ${slot} candidate summary exceeds ${previewCandidateDescriptionMaxLength} characters.`);
    }
    candidates[slot] = { description: description.trim(), changes };
  }
  const serialized = /** @type {Array<'A'|'B'|'C'>} */ (['A', 'B', 'C']).map((slot) => JSON.stringify(candidates[slot].changes));
  if (new Set(serialized).size !== 3) throw new Error('Preview A, B, and C need distinct complete treatment maps.');
  return candidates;
}
