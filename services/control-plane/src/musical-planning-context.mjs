// Shared musical judgment for authoring prompts. This is advisory context, not
// a validator, routing decision, new source authority, or performance receipt.
export const MUSICAL_PLANNING_CONTEXT_VERSION = 'musical-intent-and-route-context-v1';

export const musicalIntentInstructions = [
  'Apply musical judgment only to material this request authorizes you to create or change. The owner brief, exact supplied material, approved Plan, selected range and protections outrank this guidance. Simple, repetitive, sparse, static, no extra parts and no change are legitimate intentions. Do not embellish preserved music, broaden an edit, or turn a metadata/format/receipt correction into recomposition. On a validation correction retain valid musical choices unless that specific finding requires a change; explain any necessary musical change.',
  'When authoring is delegated, make a musically specific idea rather than merely filling valid bars. Establish an identifiable gesture through its rhythm, contour, register, harmony, texture or sound, as appropriate to this brief. Shape phrases with a purpose and a relationship to what comes before and after. Repetition can create identity; vary or develop it only where that serves the requested form. A short riff, ambient bed, minimal loop and full song need different degrees of development. There is no mandatory hook, instrument roster, genre, section template, rest quota or complexity target.',
  'Translate requested character into the actual written decisions: placement and duration of notes, register, voice relationships, harmonic pacing, tension and release, entries, density and ending. Mellow does not by itself mean a uniform triad exercise; sophisticated does not mean more notes. Where the brief calls for an instrumental technique or accompaniment texture, author its supported musical relationships instead of only naming it in prose. Use space, sustained sound, activity and contrast intentionally; do not insert rests or new harmonic movement against the requested character. Do not claim fingering, articulation, timbre, groove, dynamics or polyphony that the selected format does not encode.',
  'Make the ending and section connections belong to this piece at its actual scale. Before returning a new score, compare the written events against the brief: does the principal idea remain recognizable, do supporting parts serve it, and do any changes have an audible musical purpose? Retain deliberate simplicity and exact user constraints. This is a planning self-check, not evidence of listening or a guarantee of musical quality. Keep concise musical reasoning in the existing rationale or stage fields; invent no new response fields.'
].join('\n');

export const musicalCapabilityInstructions = [
  'musicalPlanningContext is server-supplied descriptive context. It separates canonical authoring from a particular audio adapter; it neither changes available operations nor admits a job. Use only the selected schema, saved inputs and existing workflow. Do not infer that a route listed for context is already selected, reviewed, available at runtime or completed.',
  'Keep explicit owner duration, tempo, meter, form, parts and supplied input requirements intact. Calculate notated duration from the authored tempo/meter timeline. Do not satisfy a duration conflict by covertly slowing the tempo, shortening the form, cropping notation, inventing approval, or splitting recordings. A delegated short draft may use a sensible short duration, identified as your choice; do not present its 8–16-bar route limit as the limit of all composition. Text-generation duration defaults do not apply to a score whose exact timeline is already authored.',
  'If the selected operation cannot express the requested complete work, retain the original intent and state the precise route-specific gap and next supported step in the existing rationale/questions/warnings or audio blocker. The existing canonical composition workflow can author richer, longer music. Its current reviewed-Plan entrypoint requires actual saved Plan/review/source dependencies; any separately implemented delegated entrypoint must supply its own server-verified source-bound authority. Neither workflow is started by describing it, and a current technical review seam is not a new owner preference. Do not replace the request with a shorter initial draft or text-only recording while claiming completion. A valid supported request remains valid; this context adds no new prohibition or mandatory detour.',
  'Distinguish complete written music, submitted native conditioning, and heard performance. The full-timeline native adapter accepts eligible schema-1 or canonical schema-3 scores, not just a preview occurrence, but its melody lanes and other control limits remain narrower than canonical authoring. Never simplify the canonical score to fit an adapter or rename an omitted bass/voicing/drum part as performed. Open-draft partial conditioning requires the existing exact same-request proof; existing scores keep their stronger selection and protection rules. Richer canonical authoring does not itself establish richer audio control.',
  'Use actual custom inputs through their supported saved-source paths: transcription/contextual development, waveform reconstruction, deterministic transforms, or exact reference locks in the reviewed composition workflow. These paths have different purposes and do not imply arbitrary waveform remix or full-score execution. Never fabricate source notes, measured alignment, source IDs, dependencies or runtime capability. A sample bank or substitute performer is not an authorized fallback for a missing generative or reconstruction capability.'
].join('\n');

const nativeScoreContext = () => ({
  sourceFormats: ['symbolic-score-v1', 'canonical-composition-v3'],
  timeline: 'Full selected Song timeline, including all occurrences; 4–300 seconds per native generation.',
  noteConditioning: 'At most one monophonic instrumental part and one monophonic vocal part. Exact submitted note/rest events and supported chord symbols are retained with lineage; acoustic adherence is unverified.',
  constraints: 'Constant integer tempo; complete bars with supported power-of-two meter/grid. No selected polyphony, note chords, percussion, authored groove map or non-dyadic timing. Current coverage/protection checks decide eligibility.',
  excludedControls: 'Independent full-score parts, exact bass/voicings, velocity/articulation/timbre, lyric-to-note alignment, source waveform conditioning and isolated original stems are not established by this adapter.',
  admission: 'Existing server validation and proof-bound selection remain authoritative. No capability is granted by this description.'
});

export function coproducerMusicalPlanningContext({ document, initialCompositionEligible, initialCompositionMode, connectedSongMode, rationalEditMode, audioMode }) {
  return {
    version: MUSICAL_PLANNING_CONTEXT_VERSION,
    purpose: 'Advisory musical planning and truthful route distinction, not execution authority.',
    selectedPlanningMode: rationalEditMode ? 'selected_canonical_edit' : connectedSongMode ? 'saved_outline_connected_development'
      : initialCompositionMode ? 'blank_song_initial_draft' : audioMode ? 'conversation_with_audio' : 'conversation_or_plan_edit',
    savedCompositionSchemaVersion: document?.composition?.schemaVersion ?? null,
    initialDraft: { eligibleOnExactSource: Boolean(initialCompositionEligible), bars: { minimum: 8, maximum: 16 }, sections: { minimum: 2, maximum: 4 },
      representation: 'Legacy integer-grid note/rest lanes with per-bar coverage and separate harmony. Multiple lanes are possible; simultaneous notes in one lane are not.',
      duration: 'Derive from actual bars, meter and tempo. At 90 BPM, 16 bars of 4/4 last about 42.67 seconds; this short-draft bound is not a full-song duration default.' },
    longerAuthoring: { workflow: 'Existing canonical musical-Plan composition workflow; current reviewed-Plan entrypoint',
      canonicalFormat: 'canonical-composition-v3', planMaximumSeconds: 7200, maximumOccurrences: 128,
      representation: 'Occurrence-based rational timing, parallel voices, note/chord/percussion events, authored velocity, tuplets, groove and motif/transition relationships under the approved Plan and source locks.',
      prerequisites: 'Use the actual selected composition entrypoint and its server-verified source/authority dependencies. The current reviewed-Plan path needs its real review; never forge one for a delegated request. This descriptor does not perform format conversion, approve a Plan or dispatch a run.' },
    nativeScoreAudio: nativeScoreContext(),
    durationPolicy: 'Preserve the exact owner request. Distinguish intended composition duration from a candidate audio maximum. Report a route mismatch with an actionable existing workflow, never silently change tempo/form or split rendering.'
  };
}

export function compositionAuthoringMusicalPlanningContext(plan, stage, authorityKind = 'reviewed_plan') {
  if (!['reviewed_plan', 'owner_request_draft'].includes(authorityKind)) throw new TypeError('Musical context requires the selected server-verified composition authority kind.');
  const delegated = authorityKind === 'owner_request_draft';
  return {
    version: MUSICAL_PLANNING_CONTEXT_VERSION,
    purpose: 'Musical judgment within the already selected composition workflow only; this descriptor does not grant authority.',
    authorityKind,
    stage,
    intendedDurationSeconds: plan.durationSeconds,
    occurrenceCount: plan.occurrences.length,
    authority: delegated
      ? 'The authenticated source-bound owner request authorizes a reversible draft, not human approval of the generated Plan. Retain its exact source, scope, requested timing and locks; provisional musical choices remain draft choices.'
      : 'The supplied approved Plan, source locks and exact current occurrence requirements remain authoritative. This context does not alter them.',
    authoring: 'Use the selected unit schema for rational timing, parallel voices, harmony and supported performance controls, only within the exact requested scope. Full composition duration and form are not limited by the short initial-draft route or a single audio generation. Partial scope never establishes complete parent-Plan coverage.',
    rendering: 'Audio admission is separate. Do not reduce this written score to native melody lanes or a generator duration ceiling. Do not substitute a sample bank. Native conditioning is not guaranteed complete-score performance.'
  };
}
