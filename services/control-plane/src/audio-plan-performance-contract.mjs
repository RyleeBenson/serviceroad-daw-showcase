import { HttpError, requireUuid } from './domain.mjs';

const objectSchema = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const nullableNumber = { anyOf: [{ type: 'number' }, { type: 'null' }] };
export const audioPlanSourceDescriptorSchema = objectSchema({ kind: { type: 'string', enum: ['none', 'saved_audio', 'step_output'] },
  assetId: nullableString, regionId: nullableString, stepId: nullableString });
export const audioPlanPerformanceOperationSchemaV1 = objectSchema({ kind: { type: 'string', enum: ['perform_composed_part'] },
  label: { type: 'string' }, plan: { type: 'array', items: { type: 'string' } }, requestedRole: { type: 'string' }, style: { type: 'string' },
  partKind: { type: 'string', enum: ['pitched', 'percussion'] }, scope: { type: 'string', enum: ['current_passage', 'add_part', 'append_occurrence', 'perform_written_part'] },
  occurrenceId: nullableString, partId: nullableString, targetMusicalStepId: nullableString, partSourceStepId: nullableString, durationSeconds: nullableNumber, tempoBpm: nullableNumber,
  meter: { anyOf: [objectSchema({ numerator: { type: 'integer' }, denominator: { type: 'integer' } }), { type: 'null' }] },
  soundSource: audioPlanSourceDescriptorSchema, musicalContextSources: { type: 'array', items: audioPlanSourceDescriptorSchema },
  sampleIntent: { anyOf: [objectSchema({ kind: { type: 'string', enum: ['pitched'] }, supportedMidiNotes: { type: 'array', items: { type: 'integer' } }, maxTransposeSemitones: { type: 'integer' } }),
    objectSchema({ kind: { type: 'string', enum: ['one_shot'] }, hitName: { type: 'string' }, hitMidi: { type: 'integer' } })] }
});
// Keep the deployed provider schema intact for exact retained-request recovery.
// Fresh wire guidance changes descriptions only; canonical validation is shared.
export const audioPlanPerformanceOperationSchema = structuredClone(audioPlanPerformanceOperationSchemaV1);
Object.assign(audioPlanPerformanceOperationSchema.properties.plan, {description: 'One brief musical direction, normally one string.'});
Object.assign(audioPlanPerformanceOperationSchema.properties.scope, {description: 'First passage, absent part, new section, or play existing notes; see scope routing rules.'});
Object.assign(audioPlanPerformanceOperationSchema.properties.sampleIntent, {description: 'Intended register/hit only. Executor measures actual sound limits before writing notes.'});
const fail = message => { throw new HttpError(409, 'audio_plan_contract_invalid', message); };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const exact = (value, keys) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) fail('The exact-performance operation has missing or unknown fields.');
};
const text = (value, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail('The performance direction is invalid or too long.'); };
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value);
export function audioPlanOperationSources(step) {
  return [step.source, ...(step.operation?.kind === 'perform_composed_part'
    ? [step.operation.soundSource, ...step.operation.musicalContextSources] : [])];
}

export function validateAudioPlanPerformanceOperation(operation, { step, prior = new Map(), sourceDocument = null, audioContext = null } = {}) {
  exact(operation, Object.keys(audioPlanPerformanceOperationSchema.properties));
  if (operation.kind !== 'perform_composed_part' || !['pitched', 'percussion'].includes(operation.partKind)
      || !['current_passage', 'add_part', 'append_occurrence', 'perform_written_part'].includes(operation.scope)) fail('Choose the exact supported instrument and musical scope.');
  text(operation.label, 160); text(operation.requestedRole, 160); text(operation.style, 1000);
  if (!Array.isArray(operation.plan) || operation.plan.length < 1 || operation.plan.length > 6) fail('Retain one through six musical directions.');
  operation.plan.forEach(value => text(value, 400));
  for (const field of ['occurrenceId', 'partId']) if (operation[field] !== null && !safeId(operation[field])) fail('Use an exact existing musical identity, not a proposed new ID.');
  if (operation.durationSeconds !== null && (!Number.isFinite(operation.durationSeconds) || operation.durationSeconds <= 0 || operation.durationSeconds > 300)
      || operation.tempoBpm !== null && (!Number.isFinite(operation.tempoBpm) || operation.tempoBpm < 10 || operation.tempoBpm > 600)) fail('The requested musical duration or tempo exceeds this bounded performance step.');
  if (operation.meter !== null) {
    exact(operation.meter, ['numerator', 'denominator']);
    if (!Number.isInteger(operation.meter.numerator) || operation.meter.numerator < 1 || operation.meter.numerator > 32
        || ![1, 2, 4, 8, 16, 32].includes(operation.meter.denominator)) fail('The requested meter is not supported by the shared timeline.');
  }
  const validateSource = (source, sound = false) => {
    exact(source, ['kind', 'assetId', 'regionId', 'stepId']);
    if (source.kind === 'step_output') {
      const dependency = prior.get(source.stepId);
      if (source.assetId !== null || source.regionId !== null || !step.dependsOn.includes(source.stepId) || !dependency
          || ['arrange_recording', 'blocked'].includes(dependency.operation.kind)) fail('A source needs a declared real audio-producing earlier dependency.');
    } else if (source.kind === 'saved_audio') {
      requireUuid(source.assetId, 'source.assetId'); if (source.regionId !== null) requireUuid(source.regionId, 'source.regionId');
      if (source.stepId !== null) fail('A saved source cannot invent a future step identity.');
      if (audioContext && ![...(audioContext.sources ?? []), ...(audioContext.keptRecordings ?? [])].some(item => same(item.id ?? item.assetId, source.assetId))) fail('The source is not a saved recording in this Song.');
      if (audioContext && source.regionId && !audioContext.regions?.some(item => same(item.id, source.regionId) && same(item.sourceAssetId, source.assetId))) fail('The source region does not belong to that saved recording.');
    } else fail(sound ? 'Choose an actual generated or owned sound; no stock fallback or empty sound source is allowed.' : 'An additional musical source must be real saved audio or a prior step output.');
  };
  validateSource(operation.soundSource, true);
  if (!Array.isArray(operation.musicalContextSources) || operation.musicalContextSources.length > 15) fail('Retain a bounded complete set of other musical source recordings.');
  operation.musicalContextSources.forEach(source => validateSource(source));
  const musical = [step.source, ...operation.musicalContextSources].filter(source => source.kind !== 'none');
  const key = source => source.kind === 'step_output' ? `step:${source.stepId}` : `asset:${source.assetId.toLowerCase()}:${source.regionId?.toLowerCase() ?? ''}`;
  if (new Set(musical.map(key)).size !== musical.length) fail('The same musical source must not be included twice.');
  const intent = operation.sampleIntent;
  if (operation.partKind === 'pitched') {
    exact(intent, ['kind', 'supportedMidiNotes', 'maxTransposeSemitones']);
    if (intent.kind !== 'pitched' || !Array.isArray(intent.supportedMidiNotes) || intent.supportedMidiNotes.length < 1 || intent.supportedMidiNotes.length > 49
        || new Set(intent.supportedMidiNotes).size !== intent.supportedMidiNotes.length || intent.supportedMidiNotes.some(note => !Number.isInteger(note) || note < 0 || note > 127)
        || !Number.isInteger(intent.maxTransposeSemitones) || intent.maxTransposeSemitones < 0 || intent.maxTransposeSemitones > 12) fail('Propose a bounded explicit pitch register; the saved sound analysis must independently admit it.');
  } else {
    exact(intent, ['kind', 'hitName', 'hitMidi']); text(intent.hitName, 80);
    if (intent.kind !== 'one_shot' || !Number.isInteger(intent.hitMidi) || intent.hitMidi < 0 || intent.hitMidi > 127) fail('Choose the selected one-shot hit mapping; a role name is not isolation evidence.');
  }
  if (step.outputKind !== 'part' && step.outputKind !== 'loop') fail('A performed musical part cannot be labeled a completed mix or a newly generated one-shot.');
  if (operation.partSourceStepId !== null) {
    const source = prior.get(operation.partSourceStepId);
    if (!source || source.operation.kind !== 'perform_composed_part' || !step.dependsOn.includes(operation.partSourceStepId)
        || !['add_part', 'append_occurrence', 'perform_written_part'].includes(operation.scope) || operation.partId !== null) fail('A deferred part identity requires one earlier declared musical dependency, with partId:null.');
  }
  if (operation.targetMusicalStepId !== null) {
    const target = prior.get(operation.targetMusicalStepId);
    if (!target || target.operation.kind !== 'perform_composed_part' || !step.dependsOn.includes(operation.targetMusicalStepId)
        || !['add_part', 'perform_written_part'].includes(operation.scope) || operation.occurrenceId !== null) fail('A deferred musical scope needs a real earlier musical step dependency; never invent its future occurrence ID.');
  }
  if (operation.scope === 'perform_written_part' && (operation.partId === null && operation.partSourceStepId === null || operation.occurrenceId === null && operation.targetMusicalStepId === null)) fail('Choose the exact existing written part and its occurrence, or its saved predecessor musical scope.');
  if (sourceDocument) {
    const score = sourceDocument.composition?.schemaVersion === 3 ? sourceDocument.composition : null;
    const plan = sourceDocument.musicalPlan;
    if (operation.scope === 'append_occurrence' && operation.occurrenceId !== null) fail('Append after the existing ending; the selected existing part names its performer, not an existing occurrence to replace.');
    if (operation.occurrenceId !== null && !(score?.occurrences ?? plan?.occurrences ?? []).some(item => item.id === operation.occurrenceId)) fail('The selected musical occurrence is absent from this Song.');
    if (operation.partId !== null && !(score?.parts ?? plan?.parts ?? []).some(item => item.id === operation.partId)) fail('The selected musical part is absent from this Song.');
    if (score && operation.partId !== null && operation.scope === 'current_passage') fail('Existing written music requires an explicit add_part or perform_written_part scope.');
    if (score && operation.scope === 'perform_written_part' && operation.partId !== null && operation.occurrenceId !== null
        && !score.events.some(event => event.occurrenceId === operation.occurrenceId && event.partId === operation.partId && event.kind !== 'rest')) fail('That existing part has no written sounding events in this occurrence. Use add_part only for an absent part; written notes are never reauthored to perform them.');
  }
  return structuredClone(operation);
}

export const audioPlanPerformancePlanningInstructionsV1 = [
  'One shared Song governs dependent music. perform_composed_part prepares the selected generated/owned sound, writes one scoped canonical part against current music, performs its exact notes/hits, and saves performed_audio. Its soundSource is timbre; step.source plus musicalContextSources are prior musical recordings. Keep these roles distinct and name every actual earlier source dependency. A source descriptor never invents an Asset, profile or score identity.',
  'First audio remains immediate: generate_recording may make the first sound or independent riff before any notation. For playable new notes, request a clean isolated sustained note or individual hit, preserve its whole generated recording, then use a suitable saved region or the admitted source-profile analysis. A mixed/chord riff is not a monophonic instrument sample. Actual analysis may block isolation, pitch or sustain; never choose a stock sound instead.',
  'For perform_composed_part, scope current_passage creates only the requested first musical passage when no shared music exists; add_part writes one new part into an exact occurrence, or uses partId to add an existing global part that is absent there, preserving its identity. append_occurrence appends one section preserving the existing score; partId may select the existing part performed first while the new section is authored once. perform_written_part performs exact existing notes without authoring or changing them. Use null occurrenceId/partId for new identities. For later parts of a newly authored section, set targetMusicalStepId to that earlier declared dependency and occurrenceId:null; the saved predecessor material supplies the actual occurrence. Existing global partId remains exact. If the part itself will be created by an earlier step, use partSourceStepId with partId:null; that predecessor’s saved single part identity is reused. It may differ from targetMusicalStepId when the destination is a later section. For incremental new sections append one requested part, then add other existing part identities to the same saved occurrence; never duplicate the section, force all future writing before first sound, or reauthor retained notes. Existing shared tempo, meter, harmony, motif and source timing remain authoritative. source timing preparation is required before exact accompaniment of a free recording; metadata alone is not measured alignment.',
  'A dependent step supports one original backing clock together with already-linked canonical performances. Several independent original recordings need an established shared musical clock first; return an honest blocker rather than dropping sources, inventing their relationship, or transcribing them as if they were already aligned.',
  'The exact performer supports pitched parts or one-shot percussion, not vocals. sampleIntent pitched lists the intended MIDI pitches explicitly and maxTransposeSemitones 0–12; actual sound analysis derives root pitch and admits the range/natural note durations. One-shot sampleIntent names one hitName and hitMidi. These are requested roles, never claims of sound isolation, realistic quality, human Keep or exact acoustic attack alignment. The downstream composer stays inside the admitted sound limits.',
  'Use legacy generate_contextual_part only for an explicitly approximate transcription-guided interpretation. It is not an exact score performer and does not receive the source waveform. Do not use independent generate_recording for a requested continuation or accompaniment and describe it as related; choose the supported shared musical route or an honest blocked step. Existing written music must not require the owner to ask for notation again.'
].join('\n');

export const audioPlanPerformancePlanningInstructions =[
  "SAMPLED PERFORMANCE ROUTE: choose perform_composed_part only when using the actual selected sound as a sampled instrument fits the requested result. It is not the universal route for dependent generation, riffs, continuation or accompaniment. It resolves/qualifies the real chosen sound, writes one scoped canonical part, performs it and saves performed_audio. These internal stages need no extra Plan steps. Selection places it at its canonical occurrence; do not add redundant fixed-second placement.",
  "SOURCE ROLES: soundSource supplies timbre; step.source supplies primary musical context; musicalContextSources lists other distinct recordings. Declare all referenced earlier steps in dependsOn, including deferred part/occurrence providers. Never invent Asset/profile/transcription/score IDs. A performer sound is not backing music merely because it supplies timbre.",
  "SCOPES: current_passage creates first shared music. add_part writes an absent part into one existing occurrence, reusing a supplied existing global partId. append_occurrence adds one section after the ending, occurrenceId:null. perform_written_part plays existing notes without authoring. New identities use null partId/occurrenceId. For a destination created earlier, use targetMusicalStepId with occurrenceId:null (add_part/perform_written_part only). For a part created earlier, use partSourceStepId with partId:null. Those predecessors may differ: destination section versus established instrument identity.",
  "DEVELOPMENT: retain shared tempo, meter, harmony, motifs, transitions, endings and earlier recordings. Create an appended section once: append one part then add its other parts, or request its required parts written together and perform_written_part for remaining realizations. Reuse suitable sounds across sections; do not duplicate sections, reauthor retained notes or replace accompaniment with unrelated generation/clip repetition.",
  "SOUND CAPABILITY: these limits apply to this sampled performer only, not general music generation. It supports pitched parts or one-shot percussion, not vocals. When a new capture ingredient is needed, declare its generate_recording step generationPurpose:instrument_source. Generate one isolated note or individual hit with one attack, early release, complete natural decay and trailing silence within its existing maximum; never request sustain through the file ending. Source candidates must fit 4–30 seconds; keep style within 400 chars to leave room for server-transmitted source requirements. A mixed/chord riff is not an isolated instrument. Pitched sampleIntent lists 1–49 distinct intended MIDI pitches 0–127 and maxTransposeSemitones 0–12; reuse requires a common possible source root across every dependent range. one_shot names one hitName/hitMidi. Choose the role’s register, not finished notes. Actual measured pitch, attacks, complete tail and native audition must admit the candidate before composition; estimates do not certify isolation or musical quality. Preserve a rejected source and its reasons; never pad/fade it to pass or substitute stock sounds.",
  "DEPENDENT CLOCK: a free backing recording needs source-bound interpretation/timing preparation inside the executor. One original clock can accompany linked canonical performances; independent unaligned sources need an established shared clock or an honest blocker. generate_contextual_part is the existing transcription-guided drums/bass generation route. Disclose its estimated separation, timing and adherence limitations; the owner need not use a technical phrase to request it. It does not consume source waveform or enforce exact notes, so preserve any specifically required waveform or exact-performance obligation rather than silently substituting this route. Existing written music needs no new request for notation."
].join('\n');
