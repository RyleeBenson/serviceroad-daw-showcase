import { sha256Hex, stableJson } from './domain.mjs';

export const PLANNER_CONTRACT_VERSION = 'coproducer-compiler-contract-v1';
export const commandExplanation = 'See the proposal rationale for the musical reasoning. These choices remain subject to review.';
export const plannerText = (maximum, description = '', minimum = 1) => ({ type: 'string', minLength: minimum, maxLength: maximum,
  description: `${description ? `${description} ` : ''}Plain text; compiler limit ${minimum}–${maximum} characters. No control characters.` });

// Azure's documented subset does not enforce these keywords. Keep each bound
// visible to the planner as advice; unchanged application validators enforce it.
const advisoryKeywords = new Set(['minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'multipleOf', 'uniqueItems']);
export function normalizeConversationSchemaForFoundry(value) {
  if (Array.isArray(value)) return value.map(normalizeConversationSchemaForFoundry);
  if (!value || typeof value !== 'object') return value;
  const normalized = {}, advisory = [];
  for (const [key, entry] of Object.entries(value)) {
    if (advisoryKeywords.has(key)) { advisory.push(`${key}=${JSON.stringify(entry)}`); continue; }
    if (key === 'const') { normalized.enum = [entry]; continue; }
    normalized[key] = normalizeConversationSchemaForFoundry(entry);
  }
  if (advisory.length) normalized.description = [normalized.description, `Application validation requires ${advisory.join(', ')}. These bounds are not provider-enforced.`].filter(Boolean).join(' ');
  // Explanation is metadata, not a score control. A finite literal prevents an
  // arbitrary prose length from invalidating a paid musical proposal. Preserve
  // detailed musical reasoning in rationale, never rewrite returned prose.
  if (normalized.properties?.type?.enum && normalized.properties.explanation?.type === 'string') {
    normalized.properties.explanation = { type: 'string', enum: [commandExplanation],
      description: 'Use this exact bounded command explanation. Put specific reasoning in the proposal rationale, within its separate bound.' };
  }
  if (normalized.properties?.kind?.enum?.includes('generate_score_recording')) {
    const fields = normalized.properties;
    for (const key of ['label', 'requestedRole']) fields[key] = normalizeConversationSchemaForFoundry(plannerText(160));
    fields.plan = { type: 'array', items: normalizeConversationSchemaForFoundry(plannerText(400)),
      description: 'Application requires 1–6 concise steps. These counts are not provider-enforced.' };
    fields.style = { type: 'string', description: 'Nonempty musical direction. Application maximum: generate_recording 660 chars; generate_score_recording 600; generate_contextual_part 650; reconstruct_recording 1000. Keep concise; no exact musical control can be substituted with prose.' };
    fields.tempoBpm.description = 'Null or 30–300 BPM. Score recording: null or exactly the initial scored tempo.';
    fields.durationSeconds.description = 'Candidate maximum duration, preserving the owner limit. Score recording: null or within one second of the actual authored 4–300-second score; other generation: 4–300 seconds. Never discard notation extent silently.';
    fields.timelineStartSeconds.description = 'Null (default zero) or 0–1800 seconds, according to actual saved arrangement context.';
    fields.lyrics.description = 'Null or at most 40000 characters under the selected audio lyric authority. Preserve exact supplied text and permitted newlines; do not copy it into proposal prose.';
    fields.blocker.description = 'Null or plain-text reason no longer than 1000 characters.';
  }
  const commandType = normalized.properties?.type?.enum?.[0];
  if (commandType === 'set_field' && normalized.properties.value) normalized.properties.value.description =
    'Application field bounds: notes 1–10000, musicalNotes 1–4000, treatment 1–2000, feltPulse 1–120, style 1–600 plain-text characters; tempoBpm integer 30–300; lyricsState only open-to-unresolved. Must change the current value of an allowed exact target.';
  if (commandType === 'add_occurrence' && normalized.properties.treatment) normalized.properties.treatment = normalizeConversationSchemaForFoundry(plannerText(2000));
  if (commandType === 'add_preview_direction' && normalized.properties.note) normalized.properties.note.description = 'Null or plain text, at most 1000 characters.';
  return normalized;
}

const exclusiveTypes = new Set(['draft_song_composition', 'set_outline', 'create_passage', 'revise_passage', 'develop_connected_song',
  'edit_rational_composition', 'replace_rational_phrase', 'rational_composition_alternatives',
  'edit_connected_song_pitches', 'edit_connected_song_rhythm', 'edit_upper_acoustic_pitches']);
const boundedCompositionTypes = new Set(['replace_composition_phrase', 'change_composition_rhythm', 'replace_instrument_role_phrase',
  'change_composition_voicing', 'change_composition_harmony']);
const operationType = schema => schema?.properties?.type?.const ?? schema?.properties?.type?.enum?.[0];

/** Provider-only representation: exclusive commands are singular objects.
 * Ordinary compatible edits and performer-only batches remain arrays. */
export function plannerResponseSchema(schema) {
  const normalized = normalizeConversationSchemaForFoundry(schema);
  const item = normalized.properties?.operations?.items;
  if (!item) return normalized;
  const options = item.anyOf ?? [item], exclusive = [], assignments = [], composition = [], edits = [];
  for (const option of options) {
    const type = operationType(option);
    if (exclusiveTypes.has(type)) exclusive.push(option);
    else if (type === 'assign_part_performer') assignments.push(option);
    else if (boundedCompositionTypes.has(type)) composition.push(option);
    else edits.push(option);
  }
  const array = choices => ({ type: 'array', items: choices.length === 1 ? choices[0] : { anyOf: choices },
    description: 'At most 32 compatible operations. Performer assignment, bounded composition edits and ordinary Plan edits are separate families and cannot mix. Use null for no operation.' });
  normalized.properties.operations = { anyOf: [{ type: 'null' }, ...exclusive,
    ...(assignments.length ? [array(assignments)] : []), ...(composition.length ? [array(composition)] : []), ...(edits.length ? [array(edits)] : [])],
    description: 'Exactly one exclusive operation OBJECT, or a compatible edit ARRAY, or null. A draft, outline, passage, connected development or rational edit cannot accompany another document operation. AudioAction is a separate field.' };
  return normalized;
}

/** Lossless wire adaptation, not musical repair. Old canonical arrays remain
 * accepted by compilers/recovery; a new wire object is never merged or edited. */
export function canonicalPlannerResponse(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response) || !Object.hasOwn(response, 'operations')) return { response, normalization: null };
  if (Array.isArray(response.operations)) return { response, normalization: null };
  if (response.operations !== null && (!response.operations || typeof response.operations !== 'object'
      || !exclusiveTypes.has(response.operations.type))) return { response, normalization: null };
  const canonical = { ...response, operations: response.operations === null ? [] : [response.operations] };
  return { response: canonical, normalization: { version: PLANNER_CONTRACT_VERSION, kind: 'lossless_exclusive_operation_envelope',
    originalResponse: structuredClone(response), rawProposalSha256: sha256Hex(stableJson(response)),
    normalizedProposalSha256: sha256Hex(stableJson(canonical)), path: 'operations',
    transformation: response.operations === null ? 'null_to_empty_array' : 'object_to_singleton_array', musicalValuesChanged: false } };
}

export function isBlankInitialCompositionSource(document, context) {
  return context?.kind === 'song' && document?.schemaVersion === 1 && document.notes === ''
    && Array.isArray(document.sectionDefinitions) && document.sectionDefinitions.length === 0
    && Array.isArray(document.sectionInstances) && document.sectionInstances.length === 0
    && Object.keys(document).every(key => ['schemaVersion', 'notes', 'sectionDefinitions', 'sectionInstances'].includes(key));
}

export const plannerSharedInstructions = [
  'The response schema is a provider wire format, not permission to bypass application validation. operations is one exclusive operation object, a compatible same-family edit array, or null. Never return a draft plus set_outline, two exclusive commands, or mix performer assignments, bounded composition edits and ordinary Plan edits. The server losslessly wraps a singular command into its canonical one-item array. AudioAction may accompany that one command; it is not an extra document operation.',
  'Use the exact finite explanation literal supplied by the schema. Put specific reasoning in rationale, not explanation. Outer narrative bounds: summary 1–300 characters; rationale 1–1500; assumptions/questions/warnings at most eight strings each, 1–400 characters; keep/noChange at most eight strings each, 1–300. State assumptions and limitations concisely. All text must be plain text without control characters; do not emit empty strings where nonempty text is required. Descriptions state application bounds even where the provider schema cannot enforce them.',
  'Keep operation availability tied to the actual saved source. An initial draft requires the exact empty whole-Song Plan. A connected development requires the existing conversation outline and preserves its exact IDs. Outline-only and discussion requests do not require composing notes. Existing recordings, supplied lyrics, source hashes, selected ranges and musical protections remain authoritative; no schema adaptation changes them.'
].join('\n');

export const initialCompositionInstructions = [
  'For an eligible blank whole-Song Plan, a request for an editable composed score uses exactly one draft_song_composition object, not set_outline plus a draft. A recording-only request may use operations:null. An outline-only request uses set_outline without a score. This initial-draft operation writes 2–4 sections of 1–8 bars each, totaling 8–16 bars; these are format bounds, not the maximum scope of canonical composition. Choose within them only when that serves the actual request. Preserve explicit duration, tempo and form together; do not force them to fit by changing their meaning. If this operation cannot express the requested work, retain the complete intent and explain the exact route mismatch and available continuation rather than present a short substitute as the finished song.',
  'Initial draft fields: title 1–120 chars; key from the schema enum; section name 1–120, kind 1–80, purpose 1–300, each role 1–80; track id 1–24, name 1–80, role 1–80, behavior 1–500; feltPulse 1–120; chord symbol 1–24. Track IDs are unique lowercase [a-z][a-z0-9_-]{0,23}; harmony is reserved. Track names must not contain apostrophe, double quote or backslash. Repeated normalized roles require the same exact spelling/name and behavior. Never use prose role aliases in sections: repeat an exact track role with a sounding note in that section, or harmony; do not list a role that is silent throughout the section.',
  'Meter numerator/denominator are integers 1–32 and numerator*16/denominator must be an integer 1–16. For score-conditioned audio use a power-of-two denominator. Tempo map has 1–8 events, starts at bar 1, uses strictly increasing bar numbers within the score, bpm 30–300. Native audio supports one constant tempo only. The notated seconds are sum(bar quarter-note beats *60/bpm); match an explicit score-audio duration rather than cropping a longer score.',
  'Initial tracks are 1–8 monophonic note/rest lanes, including legacy drum roles. Every track fully covers EVERY bar with explicit notes or rests: start at tick 0, no gaps or overlap, end exactly at the meter tick count. Notes use MIDI 24–96; rests use midi:null. Each track has at least one sounding note; each has totalBars through totalBars*ticksPerBar events; all voice events together ≤ 1024. Event bar is 1..totalBars, duration is a positive integer, and start+duration cannot cross its bar. Simultaneous hits/chords within a track are unsupported; do not flatten them silently.',
  'Harmony contains totalBars..128 events and covers every bar without gaps or overlap, using the same tick bounds. Use supported compact chord symbols, not prose. Each event has 2–8 unique ascending MIDI pitches 24–88 and optional bass MIDI 24–60; the pitches and bass must agree with the named chord, including slash bass. Written voicing and bass are retained in the score but native generative audio does not transmit them as separate exact note controls.'
].join('\n');

export const connectedCompositionInstructions = [
  'For develop_connected_song, use the existing outline and exact supplied occurrence/idea IDs. Title 1–160; sharedBrief arc 1–600 and feltPulse 1–120; local keys are unique compact lowercase IDs ≤ 32; track name 1–80/role 1–64; phrase name 1–100/role 1–64; section purpose ≤ 400 (empty is allowed). Retain the existing hook, opening, picked, fast-section and return relationships required by the connected compiler; do not invent IDs.',
  'Connected sections have 1–256 bars each, total ≤ 512. Tempo map 1–128 entries starts at bar 1 with baseTempoBpm and increases strictly; bpms 30–300. Phrases 3–16, each 1–8 bars; phraseEvents 1–512 and expanded final score at most 8192 events after repetitions/transitions; placements 1–256 with repetitions 1–4 and transposeSemitones -12..12; the final placed/transposed note must still be MIDI 24–96. Pitched tracks use nonoverlapping note/rest events with drumName:null. Drum tracks use drum_hit only, exactly one tick, with the named matching GM pitch, no note/rest events; do not apply the initial-draft monophonic-drum format to this format.',
  'Connected harmony ≤ 512 entries, compact symbol ≤ 24, 2–8 unique ascending MIDI pitches 24–88 agreeing with the chord; all events stay inside their declared phrase or section. Supply exactly one transition for every adjacent occurrence pair; fromBars/toBars are 1–4 and the transition phrase length equals their sum, with actual events on both sides. ideaUses ≤ 32 and preservedPassages ≤ 128 must repeat exact saved references and hashes; all preserved-passage equality and musical distinction guards remain in force.',
  'For a fast section of at least 32 bars, use at least max(3,floor(fastBars/16)) distinct phrases and max(3,floor(fastBars/8)) distinct four-bar cells. An unchanged four-bar signature may occur at most max(2,floor(fastBars/24)) times. These development bounds are additional to the per-placement repetition limit, not alternatives.'
].join('\n');

export const outlinePassageInstructions = [
  'Use set_outline only when canProposeOutline is true. Use create_passage/revise_passage only with an exact supplied availablePassageSequenceIds entry; no invented sequence is allowed. Preserve existing outline identities and occurrences. Keep actual owner requirements in pinnedRequirements and delegated reversible choices in proposedChoices; do not promote model inference into owner authority. Keep unresolved dimensions open and use approximateBars:null when length is not decided. Preserve supplied lyrics without copying them into proposal prose.',
  'Outline field limits: style 1–600; feltPulse null or 1–120; tempo null or integer 30–300; pinnedRequirements/unresolvedChoices/proposedChoices at most 32 strings of 1–500; sectionIdentities 1–32 with name 1–160, role 1–80, recurringIdeas ≤ 16 strings of 1–400; stable keys are lowercase compact IDs ≤ 48. sequence 1–128 uses order=index+1, each exact existing identity and occurrence ID retained exactly once, or null for genuinely new entries, approximateBars null or 1 ≤ min ≤ max ≤ 256, treatment ≤ 2000. Outline text is planning, not evidence of written or performed music.',
  'Passage field limits: title 1–160, compact supported key ≤ 8, tempo 30–300, bars 1–8 in 4/4,3/4 or 6/8; tracks 1–8 with unique lowercase id ≤ 24 (not harmony), name 1–100, role 1–80 and 1–128 events per track, at least one sounding note each. Total note/rest/harmony events ≤ 256, harmony 1–64 with symbol ≤ 24 and 2–8 unique ascending MIDI pitches 24–88 matching the chord. Pitched note MIDI 24–96, rest midi:null; all events stay inside the meter grid without same-part overlap. Keep the exact supplied sequence and base-content identities. A passage requires a saved available sequence; it does not establish whole-Song composition or recorded performance.'
].join('\n');

export const plannerSafeEditInstructions = [
  'For supported Plan edits, use only supplied durable target UUIDs. set_field targets: plan notes only; section_definition musicalNotes/style/tempoBpm/feltPulse/lyricsState; section_instance treatment/style/tempoBpm/feltPulse. Text limits: notes 10000, musicalNotes 4000, treatment 2000, feltPulse 120, style 600, all nonempty. tempoBpm is integer 30–300; lyricsState only open-to-unresolved. Do not edit names, IDs, statuses, lyricsText, ABC, preserveState or other unsupported fields; do not touch a field twice or emit a no-op value.',
  'Never edit a hard-locked definition. A treatment or added occurrence promising melody preservation must use preserveMelody:true; hard-locked treatment/addition requires it. Otherwise use null, and preserveMelody is not valid on unrelated set_field operations. add_occurrence references an existing definition and optional existing afterInstanceId, uses treatment at most 2000 chars, and lets the server assign its ID. Reordering keeps the same definition and melody. Performer assignment is a separate batch in whole-Song or plan-revision context using exact supplied part/catalog profile IDs and profile hashes; do not invent an instrument capability.',
  'For selected score pitch/rhythm edits, preserve the exact selected section, firstBar/barCount, part and event IDs. Single connected pitch/rhythm or legacy upper-acoustic edits stand alone. Rhythm edits change only allowed existing note/rest timing and preserve pitch, kind, event count and bar membership; no overlap or unrelated harmony/drum edits. For bounded phrase/role/harmony/voicing edits, use the frozen compositionSelection only, a supplied phrase/part/role and complete frozen phrase range; never rewrite a repeated/shared phrase. Retained events keep sourceEventId, new events use null. Cover every output bar exactly without gaps or overlap. Rhythm preserves original pitch/kind/identity; voicing preserves chord symbols and must match their pitches/bass; only harmony edits change symbols. Do not touch an event twice or mix these edits with unrelated Plan operations. An unsupported request returns null operations with a concise question or warning.',
  'Preview directions use only succeeded A/B/C candidates in the selected PreviewSet, note null or at most 1000 chars, and supported nonduplicated traits; they do not merge audio. Inspiration attachment requires the exact selected AudioRegion and supported inspiration role, for reference_only use, never literal sampling. Honor explicit human Take KEEP/CHANGE/NO CHANGE judgments without inventing them or claiming that you listened. Do not copy supplied lyrics into narrative or Plan fields; authorized audio lyrics and contextual ABC retain their own distinct mode rules.'
].join('\n');

export const plannerAudioBoundsInstructions = [
  'Audio field bounds: label/requestedRole 1–160 chars; plan 1–6 plain-text steps of 1–400 chars; blocker null or ≤ 1000; lyrics null or ≤ 40000 under the current lyric authority rules. A single requested recording uses one object; only 2–4 explicitly requested independent children use an array. tempoBpm null or 30–300; timelineStartSeconds null/default 0 or 0–1800.',
  'Style bounds depend on kind: generate_recording ≤ 660, generate_score_recording ≤ 600, generate_contextual_part ≤ 650, reconstruct_recording ≤ 1000 characters. Keep native-score prose concise because it shares a bounded conditioning style with the server coverage receipt; do not put exact musical controls in style.',
  'For edit_arrangement, use 1–128 changes to exact saved track/clip IDs within the chosen source. gainDb is null or -120..24, pan null or -1..1, muted null or boolean. Only clips can move: timelineStartSeconds null or 0..1800. Each levels patch plus a position change counts as two canonical operations; the result must contain 1–128 operations. At least one field must change; unused fields are null. For non-mix actions, mixEdits is empty.',
  'For generate_score_recording, choose a notated 4–300-second scope. durationSeconds must be null or match that actual scored duration within one second; it is also the output maximum, not permission to request 24 seconds from an unrelated longer score. tempoBpm must be null or equal the initial score tempo. sourceAssetId/sourceRegionId/contextReferenceId/targetAbc must be null, targetTempoBpm null, pitchSemitones null or 0, mixEdits empty, and instrumental must agree with the authored selected parts. Native score conditioning is partial/unreviewed where the server coverage receipt says so; never claim every written part, fixed control or vocal alignment was performed.'
].join('\n');
