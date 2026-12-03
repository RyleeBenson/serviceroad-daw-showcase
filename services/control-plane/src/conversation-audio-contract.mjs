import { compileConversationContinuationAction } from './conversation-continuation-action.mjs';
import { validateAudioPlan, validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import {compileConversationScoreRecording} from './conversation-score-recording.mjs';
import { arrangementClipDurationFrames } from './arrangement.mjs';
import { bindPlanAuditionScope, planAuditionLyrics } from './plan-audition-state.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { conversationMixEditSchema, compileConversationArrangementAction } from './conversation-arrangement-commands.mjs';
import { buildConversationSourceContext, resolveConversationAudioSource } from './conversation-source-context.mjs';
import { compileContextualPartAction } from './contextual-part-realization.mjs';
import { recordedPassageSchema } from './recorded-passage-replacement.mjs';
import { compileContextualPassageReplacement } from './contextual-passage-replacement.mjs';
import { validateWaveformRequest } from './waveform-contract.mjs';
import { validateAudioTransformRequest } from './audio-transform-contract.mjs';
import { deriveGeneratedSourceContract, compileGeneratedSourceRequest, generatedRecordingRoleSuffix } from './generated-source-contract.mjs';

const nullableNumber = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] };
export const conversationAudioActionSchemaV1 = {
  anyOf: [{ type: 'null' }, {
    type: 'object', additionalProperties: false,
    properties: {
      kind: { type: 'string', enum: ['generate_recording', 'generate_score_recording', 'generate_contextual_part', 'replace_recorded_passage', 'edit_arrangement', 'reconstruct_recording', 'transform_recording', 'blocked'] },
      label: { type: 'string' }, plan: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6 },
      requestedRole: { type: 'string' }, style: { type: 'string' }, tempoBpm: nullableNumber,
      durationSeconds: { ...nullableNumber, description: 'Maximum output duration in seconds for this requested candidate; preserve an explicit owner maximum independently of source notation extent.' }, sourceAssetId: nullableString, sourceRegionId: nullableString,
      targetTempoBpm: nullableNumber, pitchSemitones: nullableNumber, timelineStartSeconds: nullableNumber,
      contextReferenceId: nullableString, targetAbc: nullableString, lyrics: nullableString, passageReplacement: recordedPassageSchema, mixEdits: { type: 'array', items: conversationMixEditSchema }, instrumental: { type: 'boolean' }, blocker: nullableString
    },
    required: ['kind', 'label', 'plan', 'requestedRole', 'style', 'tempoBpm', 'durationSeconds', 'sourceAssetId', 'sourceRegionId', 'targetTempoBpm', 'pitchSemitones', 'timelineStartSeconds', 'contextReferenceId', 'targetAbc', 'lyrics', 'passageReplacement', 'mixEdits', 'instrumental', 'blocker']
  }]
};
conversationAudioActionSchemaV1.anyOf.push({ type: 'array', minItems: 1, maxItems: 4, items: conversationAudioActionSchemaV1.anyOf[1] });
// Fresh contract only. Retained requests keep their original exact schema.
export const conversationAudioActionSchema = structuredClone(conversationAudioActionSchemaV1);
conversationAudioActionSchema.anyOf[1].properties.kind.enum.push('continue_recording');
conversationAudioActionSchema.anyOf[2].items.properties.kind.enum = [...conversationAudioActionSchema.anyOf[1].properties.kind.enum];
export const conversationAudioInstructionsV1 = [
  'The owner has asked this conversation to execute music requests, choosing sensible reversible defaults. A brief such as Make EDM is enough to begin; choose tempo, key, duration and instrumental direction if absent, state them as your choices, and do not require a form or notation-lane selection.',
  'Return audioAction for an audible request. It may accompany supported operations that develop or edit the same Song; those validated document changes are staged together with the audio and kept in one revision only when every required child is saved. Use audioAction:null for discussion or a symbolic edit with no requested audio. For one requested recording return one action object; for two to four explicitly requested independent recordings or derivatives return an array. Do not force multiple actions or alternatives into an ordinary single-result request. Put existing-recording mix edits before audio children. The server retains useful intermediate drafts on failure.',
  'A mixed request can use generate_recording, generate_score_recording, generate_contextual_part with already saved transcription, reconstruct_recording, transform_recording and existing-recording mix edits. Every child uses explicit saved inputs. Do not claim a generated sibling recording is already available as context, invent its source ID, or make unrelated text-generated stems stand in for coherent accompaniment. Source preparation and selected-passage replacement remain separate actions. A text-directed recording does not become exact score performance merely because a score edit accompanies it. State what actually reaches its audio adapter.',
  'generate_recording uses the installed text-conditioned YuE2 generator (no ABC and no source waveform). It saves a real separate candidate WAV with the requested role. For start with a guitar riff generate only a short requested guitar candidate; For add drums or bass against an existing recording use generate_contextual_part; plain style text is insufficient musical context. For this text-only action, choose a duration that serves the requested scale: a brief part may be 4–30 seconds and a delegated full-song recording may be 90–240 seconds within the supported 4–300 second envelope. These are reversible defaults only when the owner did not supply a duration; they do not override a scored timeline, an explicit target, or authorize substituting text generation for requested score composition. If the requested whole duration exceeds this one-generation envelope, retain it and explain the current audio-route gap rather than shorten it or split recordings silently. durationSeconds is the maximum candidate length, including contextual accompaniment; it must not be replaced with the transcription span. Overlong decoder output is retained separately and gets an explicitly receipted bounded derivative with a short ending fade. Actual output duration, instrument isolation and synchronization require listening and are not guaranteed. Never claim a mixed output is a verified isolated stem. The audio-first Plan may save and select reversible drafts under its source-bound delegated request and place actual saved assets incrementally. This selection is not owner Keep, protection or evidence of listening. Outside that authority the existing explicit Keep workflow remains.',
  'When requestedPlanScope is present, make only the requested section audition in its supplied musical/lyric context. Its planned start and duration are server-owned timing intent. Do not generate the whole Song merely because other sections are still open; do not claim exact note/lyric/timing adherence from the text generator.',
  'generate_score_recording uses ACTUAL canonical notes after staged edits through the existing native ABC projection. When drafting a new score with draft_song_composition and making its recording in the same request, choose generate_score_recording, not generate_recording: the written draft must contribute real notation conditioning. For that exact initially blank Song only, an owner-delegated open draft may use a server-selected native melody with clearly receipted partial coverage while the model interprets remaining provisional texture. All authored parts stay saved; this is not exact performance of every part. Do not claim unsupported fixed notes, harmony, percussion, timing, articulations, lyrics or accepted material are honored through prose. Those requirements must remain blocked if the actual adapter cannot carry them. For existing scores use an exact saved part name or role in requestedRole, or whole song only when every required part fits the native one-vocal/one-instrumental melody contract. Keep source/region/contextReferenceId/targetAbc null: the server derives notation and decides eligibility from canonical events and original source/command proof. Do not replace an unsupported full-score request with one selected bass part. Native conditioning never guarantees exact acoustic performance. Existing-recording accompaniment still needs generate_contextual_part.',
  'Preserve all existing recordings and parts. timelineStartSeconds is a proposed placement, normally zero to layer at the beginning; use the existing arrangement and owner request for another offset. Existing part audio is NOT sent to this generator. Do not claim acoustic conditioning or exact score performance. If the owner requires exact waveform-aware accompaniment or selective neural replacement unsupported by the contextual path, return blocked with the precise missing capability rather than silently using unrelated text generation.',
  'generate_contextual_part develops only drums or independent bass against the actual saved transcription of a kept/source recording. Use the exact sourceAssetId, optional region and contextReferenceId from audioContext.references. For drums, targetAbc:null preserves the saved source ABC as score context; for bass provide independently composed native targetAbc following its musical context, with new bass notes only in Ins and the mandatory Vocal lane containing rests and optional supported chord symbols; never copy the guitar as bass. It produces a provisional separation-derived estimate, not an original isolated stem or waveform-conditioned accompaniment. Contextual execution has dependent generation and separation stages: no full result exists until all required children save successfully. If genuine source notation is missing, still choose generate_contextual_part with the exact keptRecordings asset ID and targetAbc:null; the saved source will be transcribed before a new part is composed. Never fabricate source notes. Use contextReferenceId/targetAbc:null for kinds other than generate_contextual_part or replace_recorded_passage.',
  'For every non-null targetAbc, use the installed native ABC grammar: X:1, blank T:, explicit fractional M:, L:1/N, Q:1/4=BPM, exactly V: Vocal clef=treble name="Vocal Melody" snm="Vocal" and V: Ins clef=treble name="Ins Melody" snm="Inst.", then K: with a supported major/minor key, each on its own physical line. Emit paired Vocal-then-Ins groups. Each block begins with its V: selector, followed by optional M: and K: change lines (at most one each), then exactly one physical music line containing 1–4 complete measures and ending with a plain |. Do not wrap that music across lines or insert blank lines. Longer scores use additional paired groups. Both lanes must have the same measure count and meter/key timelines. For a partial final measure put its exact fractional M: AFTER each corresponding V: selector and BEFORE its music line, never before the selector. Preserve the bound source tempo, unit, complete beat extent and sounding-duration ceiling; syntax is not permission to pad, crop or retime music. Encode physical line breaks as JSON newline escapes inside targetAbc.',
  'replace_recorded_passage creates a genuinely new drums or bass performance using the existing contextual generation path, then proposes replacing only one explicit interval of an existing same-role recording. Set passageReplacement to {clipId,sourceStartSample,sourceEndSample} from the exact saved clip and selected audio region. Do not invent an acoustic bar boundary. A planned section boundary is only planned timing, not measured audio alignment. requestedRole is exactly drums or bass. Existing sourceAssetId/sourceRegionId/contextReferenceId select separately identified melodic CONTEXT from this same Song; they are not the target clip. timelineStartSeconds is that context source’s saved anchor. Use the complete relevant contextual score so the corresponding candidate excerpt covers the target interval. The server keeps the complete generated source and only places the declared excerpt; this is not native inpainting, seamlessness, exact percussion control or proven duration adherence. A short candidate blocks replacement instead of padding or changing the old music. The existing clip is retained and muted only on deliberate Replace; unchanged prefix/suffix stay on its original track, with old source/levels/timing/outside fades. Other tracks and recordings are unchanged. Guitar/arbitrary-instrument masked rewriting and creative multisource remix remain unsupported; never substitute a volume change or deterministic transform. Use passageReplacement:null on all other kinds.',
  'edit_arrangement changes the ACTUAL saved recordings using mixEdits: exact existing track/clip targetKind and targetId, absolute gainDb/pan/muted values and clip timelineStartSeconds; null means unchanged. Translate ordinary requests such as make the guitar quieter into a bounded batch of these actual operations. Infer a reversible reasonable dB change when not specified and state it. Preserve selected source scope. This is mix/position editing, not a new note or drum performance. It saves an Undo-able revision directly because the owner requested the change. Use mixEdits:[] on all other kinds.',
  'reconstruct_recording uses original user audio through the proven waveform semantic tokenizer and YuE2 NAR/VAE adapter. Choose only an exact catalog original source and existing region. It is recreation, not creative remix, style transfer, tempo change or exact timbre preservation. Do not substitute this for those requests.',
  'transform_recording is deterministic pitch/time adjustment of an original or estimated source, retaining the original. A target tempo requires a saved source-region tempo; never invent a measured source tempo or assume Song tempo equals the recording tempo. It does not add instruments or change genre. If the requested remix requires additional unsupported work, name that gap; do not present a tempo adjustment alone as the whole remix.',
  'Only sourceAssetId and sourceRegionId values from audioContext may be selected. Use null for unused fields. Do not select a different source from the current audio selection, except replace_recorded_passage explicitly separates the selected target recording from its identified same-Song melodic context. If an ambiguous source or unavailable required input prevents execution, return blocked with one concise actionable explanation. The server independently checks exact ownership, source hash, decoded range, current revision, protections, runtime flags and queue readiness.',
  'For a vocal request use instrumental:false and preserve provided materials.lyrics exactly (lyrics:null uses those saved words). If the owner asks you to write lyrics, put the actual proposed lyrics in lyrics; they are retained with the requested recording. For instrumental material use instrumental:true, lyrics:null. Do not silently drop supplied lyrics or force vocals into a requested instrumental riff. The generator receives lyric text but exact diction and vocal quality are unverified until listening. All generated candidates remain unaccepted until the owner listens and keeps one.'
].join(' ');
export const conversationAudioInstructions = conversationAudioInstructionsV1.replace('Use contextReferenceId/targetAbc:null for kinds other than generate_contextual_part or replace_recorded_passage.', 'Use contextReferenceId/targetAbc:null for kinds other than generate_contextual_part, replace_recorded_passage or continue_recording. For continuation targetAbc remains null; actual source-derived notation is supplied by the server.') + ' continue_recording is the distinct forward-extension operation. It sends the exact selected recording as waveform-derived semantic prefix plus its authenticated transcription to the existing YuE2 generator. Missing transcription is prepared through the saved source workflow. It creates new music after the source, preserves the original recording, and retains the full regenerated result separately while the saved suffix is the playable extension. It is not simultaneous accompaniment, remix, arbitrary source rewriting or exact acoustic score performance. Use actual sourceAssetId/sourceRegionId, optional contextReferenceId, targetAbc:null, targetTempoBpm:null and pitchSemitones:null. durationSeconds means the NEW added-score duration ceiling, not source-plus-output length or a sample-exact audio duration. Rendered length is approximate and must not be silently trimmed or promised as frame-exact. Preserve an explicit request and disclose any real native minimum-bar limit. Native context and runtime admission remain authoritative. timelineStartSeconds is not authority to overlap or replace the source: the server derives the endpoint of the exact selected existing clip. If the source has no unambiguous placement, retain it and request or plan an explicit placement. Existing source and protected audio must remain unchanged.';
export const conversationAudioHash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(502, 'conversation_audio_invalid', message); };
function text(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(`Invalid ${label}.`);
  return value;
}
function number(value, fallback, min, max, label) {
  const selected = value ?? fallback;
  if (typeof selected !== 'number' || !Number.isFinite(selected) || selected < min || selected > max) fail(`Invalid ${label}.`);
  return selected;
}
export function conversationAudioContext(workbench, document, selectedContext = null, references = [], songId = null) {
  return buildConversationSourceContext({ workbench, document, selectedContext, references, songId });
}
// A later accompaniment clause does not make its explicitly requested new
// source ingredient an accompaniment of older Song clips. Require both owner
// wording bound to this ingredient/section and a real typed dependent consumer.
function ownerRequestsNewPlanIngredient(message, step, plan) {
  const index = plan.steps.findIndex(item => item.id === step.id);
  const hasDependentPart = plan.steps.slice(index + 1).some(item => item.operation.kind === 'generate_contextual_part'
    && ['drums', 'bass'].includes(item.operation.requestedRole) && item.source.kind === 'step_output'
    && item.source.stepId === step.id && item.dependsOn.includes(step.id));
  if (!hasDependentPart) return false;
  const generic = new Set(['new', 'independent', 'separate', 'another', 'contrasting', 'different', 'requested', 'audio', 'sound', 'recording', 'instrument', 'instrumental', 'part', 'section', 'track', 'layer', 'source', 'ingredient', 'music', 'lead', 'rhythm']);
  const words = value => String(value).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const roleWords = words(step.operation.requestedRole).filter(word => word.length > 2 && !generic.has(word));
  const stepDescription = `${step.operation.requestedRole} ${step.label} ${step.purpose}`;
  const stepWords = new Set(words(stepDescription));
  const clauses = message.split(/[.!?;\n]|\b(?:then|followed by|after that|next|and|plus|also)\b/i);
  return clauses.some(clause => {
    if (/\b(?:do not|don['’]t|never|avoid)\b/i.test(clause)
        || /\b(?:accompany|accompaniment|alongside|on top of|over|based on|following|against|matching|with|using)\b|\bfrom\s+(?!scratch\b)/i.test(clause)) return false;
    const generated = /\b(?:generate|create|make|produce|compose|build|record|start|develop)\s+(.+)/i.exec(clause)?.[1];
    if (!generated) return false;
    const object = generated.split(/\b(?:with|using|from|based|following|against|over|alongside|for|that|which|to|without|avoid|preserve|rather|instead)\b/i)[0];
    const requestedNew = /\b(?:new|independent|separate|another|contrasting|different)\b(.+)/i.exec(object)?.[1];
    if (!requestedNew) return false;
    const objectWords = new Set(words(requestedNew));
    // Preserve named section identity even when another section uses the same
    // instrument. An unrelated new piano cannot authorize this guitar step.
    const namedSection = /\b(?:section|verse|chorus|bridge|intro|outro|part)\s+([a-z0-9_-]+)\b/i.exec(requestedNew)?.[1]
      ?? /\b([A-Z])\b[\s,]*$/.exec(requestedNew)?.[1];
    const section = namedSection?.toLowerCase();
    const sectionBound = section && !generic.has(section) && !['the', 'at', 'of', 'in'].includes(section)
      && (/^[A-Z]$/.test(namedSection) ? stepDescription.split(/[^A-Za-z0-9_-]+/).includes(namedSection) : stepWords.has(section));
    if (namedSection && !sectionBound) return false;
    const sectionOnly = sectionBound && [...objectWords].every(word => generic.has(word) || word === section
      || ['verse', 'chorus', 'bridge', 'intro', 'outro', 'second', 'seconds', 'minute', 'minutes', 'bar', 'bars', 'long'].includes(word) || /^\d+$/.test(word));
    return Boolean(sectionOnly || roleWords.length && roleWords.every(word => objectWords.has(word)));
  });
}
export function compileConversationAudioAction({ raw, song, revision, request, requestMessageId, audioContext, references = [], providerUsage = null, providerDeployment = null, scoreRealizationContext = null, audioPlanStepContext = null, timingConditioning = null }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('An audio action is required.');
  // Older retained actions predate this nullable extension; new replacement
  // requests never gain a missing target through compatibility normalization.
  if (!Object.hasOwn(raw, 'passageReplacement') && raw.kind !== 'replace_recorded_passage') raw = { ...raw, passageReplacement: null };
  const fields = conversationAudioActionSchema.anyOf[1].required;
  if (Object.keys(raw).some(key => !fields.includes(key)) || !fields.every(key => Object.hasOwn(raw, key))) fail('The audio action fields are incomplete.');
  if (!['generate_recording', 'generate_score_recording', 'generate_contextual_part', 'replace_recorded_passage', 'edit_arrangement', 'reconstruct_recording', 'transform_recording', 'continue_recording', 'blocked'].includes(raw.kind)) fail('Unsupported audio operation.');
  const id = stableUuid(`conversation-audio-action:${requestMessageId}`), baseRevisionId = requireUuid(revision.id, 'baseRevisionId');
  if (!Array.isArray(raw.plan) || raw.plan.length < 1 || raw.plan.length > 6) fail('Use a bounded musical plan.');
  const action = { schemaVersion: 1, id, songId: requireUuid(song.id, 'songId'), requestMessageId, idempotencyKey: request.requestKey, baseRevisionId,
    sourceDocumentSha256: conversationAudioHash(revision.document), kind: raw.kind, label: text(raw.label, 160, 'audio label'),
    plan: raw.plan.map(step => text(step, 400, 'plan step')), requestedRole: text(raw.requestedRole, 160, 'requested role'),
    tempoBpm: raw.tempoBpm === null ? null : number(raw.tempoBpm, null, 30, 300, 'tempo'),
    timelineStartSeconds: number(raw.timelineStartSeconds, 0, 0, 1800, 'placement'),
    status: raw.kind === 'blocked' ? 'blocked' : 'prepared', limitations: [], input: null,
    ...(raw.durationSeconds != null && !['replace_recorded_passage','continue_recording'].includes(raw.kind) ? { maximumDurationSeconds: number(raw.durationSeconds, null, 0.04, 300, 'maximum candidate duration') } : {}),
    providerUsage, providerDeployment, createdAt: new Date().toISOString(), accepted: false };
  const planScope = bindPlanAuditionScope(revision.document, request.planOccurrenceId);
  if (planScope) {
    action.planScope = planScope;
    // Exact kept audio remains whole. The occurrence only supplies its planned
    // starting point; duration adherence and transitions still require listening.
    action.timelineStartSeconds = planScope.startSeconds;
  }
  const blocked = reason => ({ ...action, kind: 'blocked', status: 'blocked', blocker: reason, input: null,
    contentSha256: conversationAudioHash({ ...action, kind: 'blocked', blocker: reason, input: null }) });
  if (raw.kind === 'blocked') return blocked(text(raw.blocker, 1000, 'blocker'));
  if (raw.kind !== 'replace_recorded_passage' && raw.passageReplacement !== null) fail('Only recorded-passage replacement can carry a target passage.');
  if (raw.kind === 'generate_score_recording') {
    try { return compileConversationScoreRecording({raw,action,song,revision,request,audioContext,scoreRealizationContext}); }
    catch (error) { if (error.code !== 'conversation_score_projection_unavailable') throw error; return blocked(error.message); }
  }
  if (raw.kind === 'edit_arrangement') return compileConversationArrangementAction({ raw, action, revision, audioContext });
  if (!Array.isArray(raw.mixEdits)) fail('mixEdits must be an array.');
  if (raw.mixEdits.length) fail('Only a mix edit can carry arrangement operations.');
  if (raw.kind === 'continue_recording') return compileConversationContinuationAction({raw,action,revision,request,audioContext,song});
  if (raw.kind === 'replace_recorded_passage') return compileContextualPassageReplacement({ raw, action, revision, audioContext, song, references, request });
  if (raw.kind === 'generate_contextual_part') {
    try {
      if(raw.requestedRole.trim().toLowerCase()==='bass'&&raw.targetAbc===null)
        throw new HttpError(409,'conversation_contextual_authoring_required','The saved contextual request requires an independent bass part authored against its exact source interpretation.');
      return compileContextualPartAction({ raw, action, revision, audioContext, references, song,timingConditioning });
    }
    catch (error) {
      if (!['conversation_source_unavailable', 'conversation_transcription_required','conversation_contextual_authoring_required'].includes(error.code)) throw error;
      if (!['drums', 'bass'].includes(raw.requestedRole.trim().toLowerCase())) throw error;
      const assetId = requireUuid(raw.sourceAssetId, 'sourceAssetId');
      const kept = (audioContext.keptRecordings ?? []).find(item => item.assetId.toLowerCase() === assetId);
      const source = audioContext.sources.find(item => item.id.toLowerCase() === assetId);
      if (!kept && !source) throw error;
      if (audioContext.selectedContext?.kind === 'audio_asset' && audioContext.selectedContext.id.toLowerCase() !== assetId) fail('The action changed the selected recording.');
      if (audioContext.selectedContext?.kind === 'audio_region' && audioContext.selectedContext.id.toLowerCase() !== raw.sourceRegionId?.toLowerCase()) fail('The action changed the selected region.');
      if (!source && kept && !raw.sourceRegionId) return blocked('Choose the exact kept recording as an audio region, or register its full recording explicitly, before preparing accompaniment. A kept clip alone does not prove the full Take range and will not be expanded.');
      text(raw.style, 650, 'musical direction');
      return { ...action, requestedRole: raw.requestedRole.trim().toLowerCase(),
        input: { type: 'contextual_part', preparation: true, sourceAssetId: assetId, sourceRegionId: raw.sourceRegionId,
          takeId: source ? null : kept?.takeId ?? null, expectedSourceSha256: (source ?? kept).sha256, contextReferenceId: raw.contextReferenceId,
          timingConditioning:timingConditioning?structuredClone(timingConditioning):null, raw: structuredClone(raw), ownerRequest: { ...request }, song: { id: song.id, projectId: song.projectId, name: song.name } },
        stage: 'source_preparation', limitations: ['The exact kept recording will be read and transcribed before composing this new part. Its existing recording will remain unchanged.', 'Transcription, generated adherence and separated-part quality remain provisional until listening.'] };
    }
  }
  if (raw.kind === 'generate_recording') {
    if (raw.sourceAssetId !== null || raw.sourceRegionId !== null) return blocked('This generator cannot condition a new part on the selected recording. The original is saved; waveform-aware generation requires a different supported operation.');
    let independentStep = null, generatedSourceContract = null;
    if (audioPlanStepContext) {
      const proof = audioPlanStepContext, saved = revision.document.audioPlan;
      const sameId = (left, right) => typeof left === 'string' && typeof right === 'string' && left.toLowerCase() === right.toLowerCase();
      const authority = validateAudioPlanAuthority(saved?.authority);
      const typedPlan = validateAudioPlan(saved.plan);
      const step = typedPlan.steps.find(item => item.id === proof.stepId);
      const original = proof.originalRequest;
      const state = saved.stepStates.find(item => item.stepId === step?.id);
      const candidate = proof.sourceCandidate;
      if (proof.plan && conversationAudioHash(proof.plan) !== saved.planSha256) fail('The complete source Plan differs from its saved hash.');
      if (candidate) {
        // The caller must first retain the explicit owner-authorized candidate
        // admission in the parent journal. This internal proof is never a raw
        // client generation option and cannot relabel the original output.
        const fields = ['version','candidateId','requestId','planId','planSha256','sourceStepId','failedStepId','rejectionSha256','baseRevisionId','sourceDocumentSha256','originalOutputSha256','noticeId','authorizationSha256'];
        const failed = typedPlan.steps.find(item => item.id === candidate.failedStepId);
        if (candidate.version !== 'audio-plan-source-candidate-v1' || Object.keys(candidate).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(candidate,key))
            || !sameId(candidate.planId,saved.planId) || candidate.planSha256 !== saved.planSha256 || candidate.sourceStepId !== step?.id
            || !sameId(candidate.baseRevisionId,baseRevisionId) || candidate.sourceDocumentSha256 !== action.sourceDocumentSha256
            || !sameId(candidate.candidateId,requestMessageId)
            || candidate.candidateId !== stableUuid(`audio-plan-sound-candidate:${candidate.planId}:${requireUuid(candidate.requestId,'candidate.requestId')}`)
            || !['draft_saved','kept'].includes(state?.status) || !(state.selection || state.acceptance)
            || state.output?.sourceKind !== 'generated_audio' || candidate.originalOutputSha256 !== conversationAudioHash(state.output)
            || failed?.operation.kind !== 'perform_composed_part' || failed.operation.soundSource.kind !== 'step_output' || failed.operation.soundSource.stepId !== step.id
            || [candidate.rejectionSha256,candidate.authorizationSha256].some(value => !/^[a-f0-9]{64}$/.test(value ?? '')))
          fail('The replacement source candidate does not match the retained rejected source and explicit saved admission.');
        requireUuid(candidate.noticeId,'candidate.noticeId');
        action.audioPlanSourceCandidate = structuredClone(candidate);
      }
      if (!sameId(proof.planId, saved.planId) || !sameId(authority.songId, song.id)
          || proof.planSha256 !== saved.planSha256 || saved.planSha256 !== conversationAudioHash(typedPlan)
          || proof.authoritySha256 !== authority.authoritySha256
          || conversationAudioHash(original) !== authority.requestSha256 || original?.message !== authority.requestText
          || request.message !== original.message || !step || step.operation.kind !== 'generate_recording' || step.source.kind !== 'none'
          || !candidate && state?.status !== 'planned'
          || proof.operationSha256 !== conversationAudioHash(step.operation) || proof.operationSha256 !== conversationAudioHash(raw)) fail('The independent ingredient does not match its exact saved Plan step and original owner request.');
      // This permission concerns a new independent sound ingredient. It does
      // not turn text generation into source-conditioned accompaniment.
      const demandsSourcePerformance = /\b(?:waveform[- ]conditioned|sample[- ]accurate|exact (?:performance|timing|synchroni[sz]ation)|match (?:the |my |this )?(?:recording|waveform) exactly)\b/i.test(original.message);
      const selectedRecording = ['audio_asset', 'audio_region'].includes(original.context?.kind);
      const accompaniment = /\b(?:accompany|accompaniment|alongside|on top of|over the|with (?:the|this|my|existing|chosen|selected))\b/i.test(original.message);
      const newIngredientWithDependentParts = !selectedRecording && ownerRequestsNewPlanIngredient(original.message, step, typedPlan);
      if (demandsSourcePerformance || accompaniment && (selectedRecording || revision.document.arrangement?.clips?.length && !newIngredientWithDependentParts)) return blocked('This requested accompaniment needs the source-aware path. A saved independent ingredient step cannot substitute text generation for the requested source relationship.');
      independentStep = { version: 'saved-audio-plan-independent-step-v1', planId: saved.planId, stepId: step.id,
        planSha256: saved.planSha256, authoritySha256: authority.authoritySha256, originalRequestSha256: authority.requestSha256,
        operationSha256: proof.operationSha256, currentRevisionId: baseRevisionId, currentDocumentSha256: action.sourceDocumentSha256,
        sourceConsumed: false, sourceRelation: 'independent_ingredient' };
      action.audioPlanStep = independentStep;
      generatedSourceContract = deriveGeneratedSourceContract({ plan: typedPlan, step });
      if (candidate && !generatedSourceContract) fail('A replacement sound candidate must retain its dependent performer source contract.');
    }
    const arrangement = revision.document.arrangement;
    const separatePlannedSection = planScope && arrangement && !arrangement.clips.some(clip => {
      const start = clip.timelineStartFrame / arrangement.renderSampleRateHz;
      const end = (clip.timelineStartFrame + arrangementClipDurationFrames(clip, arrangement.renderSampleRateHz)) / arrangement.renderSampleRateHz;
      return start < planScope.startSeconds + planScope.durationSeconds && end > planScope.startSeconds;
    });
    if (audioContext.arrangement?.clips?.length && !separatePlannedSection && !independentStep && /\b(add|layer|accompan|alongside|with the|on top|over the)\b/i.test(request.message)) return blocked('Adding a part to kept music requires the source-aware part path. Existing recordings are preserved; unrelated text-only accompaniment was not generated.');
    const durationSeconds = number(raw.durationSeconds, 16, 4, 300, 'candidate duration');
    if (typeof raw.instrumental !== 'boolean') fail('Choose instrumental or vocal generation explicitly.');
    const scopedLyrics = planAuditionLyrics(revision.document, request.planOccurrenceId);
    if (planScope && !raw.instrumental && !scopedLyrics && revision.document.musicalPlan?.lyrics?.length) return blocked('This section has no saved lyric placement yet. Save its words or request an instrumental audition; words from another section were not substituted.');
    const suppliedLyrics = scopedLyrics?.text || request.materials?.lyrics || revision.document.conversationDraft?.materials?.lyrics || '';
    if (scopedLyrics) action.lyricScope = {spans:scopedLyrics.spans,joinPolicy:scopedLyrics.joinPolicy};
    if (raw.instrumental && suppliedLyrics.trim() && !/\b(instrumental|without vocals|no vocals|riff|guitar|drums|bass)\b/i.test(request.message)) return blocked('Saved lyrics are available. Choose a vocal performance or explicitly request an instrumental before leaving those words out.');
    if (!raw.instrumental && suppliedLyrics.trim() && raw.lyrics !== null && raw.lyrics !== suppliedLyrics) return blocked('The proposed lyrics differ from the supplied words. Save the requested lyric edit before generating their performance.');
    const lyrics = raw.instrumental ? '[Instrumental]' : text(suppliedLyrics.trim() ? suppliedLyrics : raw.lyrics, 40000, 'lyrics');
    const originalStyle = `${text(raw.style, 660, 'musical direction')}${generatedRecordingRoleSuffix({ requestedRole: action.requestedRole, tempoBpm: action.tempoBpm, instrumental: raw.instrumental })}`;
    const sourceRequest = generatedSourceContract ? compileGeneratedSourceRequest({ contract: generatedSourceContract, style: originalStyle }) : null;
    const style = sourceRequest?.style ?? originalStyle;
    const generationId = stableUuid(`conversation-audio-generation:${id}`), idempotencyKey = `conversation-audio:${id}`;
    const requestInput = { projectId: song.projectId, songId: song.id, clientGenerationId: generationId,
      request: { lyrics, seed: Number.parseInt(conversationAudioHash({ id }).slice(0, 8), 16), options: {
        style, cot: sourceRequest?.cot ?? 'off', guidance_scale: 1.5, num_inference_steps: 32,
        ...(sourceRequest?.abc ? { abc: sourceRequest.abc } : {}),
        semantic_min_tokens: sourceRequest?.semantic_min_tokens ?? Math.max(0, Math.floor(durationSeconds * 25) - 25), semantic_max_tokens: sourceRequest?.semantic_max_tokens ?? Math.max(1, Math.floor(durationSeconds * 25))
      } } };
    const normalized = validateGenerationInput(requestInput, idempotencyKey);
    action.input = { type: 'generation', body: requestInput, idempotencyKey, generationId, requestSha256: normalized.requestHash };
    action.durationSeconds = durationSeconds;
    action.maximumDurationSeconds = durationSeconds;
    action.instrumental = raw.instrumental;
    if (sourceRequest) action.generatedSourceContract = sourceRequest.sourceContract;
    action.lyrics = raw.instrumental ? null : lyrics;
    action.limitations = [...(independentStep ? ['This saved Plan step creates a separate text-directed sound ingredient. Earlier recordings are not consumed as waveform or transcription conditioning by this step.'] : []), ...(planScope ? ['This audition is linked to the selected Plan section and starts at its planned time. The full recording is retained without trimming; section length, written-score adherence and transitions are unverified.'] : []), 'This is a new text-directed candidate recording. The requested instrument role is not verified stem isolation.', 'Tempo, duration and alignment are musical targets; listen before keeping. Existing recordings are not re-generated or sent as waveform conditioning.'];
  } else {
    const { source, region, startSample, endSample, sampleRateHz } = resolveConversationAudioSource({ audioContext, sourceAssetId: raw.sourceAssetId, sourceRegionId: raw.sourceRegionId });
    const sourceId = source.id;
    const seconds = (endSample - startSample) / sampleRateHz;
    action.source = { assetId: sourceId, sha256: source.sha256, startSample, endSample, sampleRateHz, regionId: region?.id ?? null };
    const idempotencyKey = `conversation-audio:${id}`;
    if (raw.kind === 'reconstruct_recording') {
      if (source.role !== 'source') return blocked('Waveform recreation requires an original user recording, not an estimated stem.');
      if (seconds < 1 || seconds > 60) return blocked('Choose a 1–60 second region of the saved original recording for recreation.');
      if (raw.targetTempoBpm !== null || (raw.pitchSemitones ?? 0) !== 0) return blocked('Waveform recreation does not change tempo or pitch. Use the separate deterministic audio transform for that change.');
      action.input = { type: 'waveform', idempotencyKey, body: validateWaveformRequest({ sourceAssetId: sourceId, sourceSha256: source.sha256,
        sourceRegion: { startSample, endSample, sampleRateHz }, mode: 'reconstruction', style: text(raw.style, 1000, 'recreation direction'), lyrics: '[instrumental]', seed: 831006, narSteps: 32 }) };
      action.limitations = ['This recreates the chosen original through waveform-derived audio codes. It does not remix, change tempo or preserve exact source timbre.'];
    } else {
      if (seconds < .5 || seconds > 30 || ![44100, 48000].includes(sampleRateHz)) return blocked('This audio transform needs a measured 0.5–30 second region at 44.1 or 48 kHz.');
      const targetTempoBpm = raw.targetTempoBpm === null ? null : number(raw.targetTempoBpm, null, 30, 300, 'target tempo');
      const sourceTempoBpm = region?.tempoBpm ?? null;
      if (targetTempoBpm !== null && (!Number.isFinite(sourceTempoBpm) || sourceTempoBpm <= 0)) return blocked('The target tempo is clear, but the original recording’s tempo is not saved. Set its source-region tempo so the actual audio can be retimed accurately.');
      const semitones = number(raw.pitchSemitones, 0, -12, 12, 'pitch change');
      const ratio = value => ({ numerator: Math.round(value * 100000), denominator: 100000 });
      action.input = { type: 'transform', idempotencyKey, body: validateAudioTransformRequest({ schemaVersion: 1, baseRevisionId,
        sources: [{ assetId: sourceId, sha256: source.sha256, startFrame: startSample, endFrame: endSample, sampleRateHz }],
        pitchRatio: ratio(2 ** (semitones / 12)), durationRatio: ratio(targetTempoBpm === null ? 1 : sourceTempoBpm / targetTempoBpm),
        formantMode: 'preserved', linkedPolicy: 'joint_channels_shared_map' }) };
      action.limitations = ['This is a deterministic pitch/time derivative of the saved original. It does not add instruments or reinterpret the genre.'];
    }
  }
  action.contentSha256 = conversationAudioHash(action);
  return action;
}
