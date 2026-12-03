import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';
import { createDelegatedCompositionAuthority } from './composition-authority.mjs';

const hash = value => sha256Hex(stableJson(value));
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'delegated_composition_scope_invalid', message); };
const sourceAction = /\b(?:remix|overdub|reconstruct|recreate|transcribe|separate|isolate|extract|time[- ]?stretch|pitch[- ]?shift)\b/i;
const contextualAddition = /\b(?:add|layer)\s+(?:(?:a|some|new)\s+)?(?:drums?|bass)\b/i;
const editAction = /^(?:please\s+)?(?:undo|redo|delete|remove|mute|unmute|pan|export|download|keep|save|replace|edit|change|revise)\b/i;
const discussion = /^(?:what|why|how|explain|tell me|describe|can you explain|should)\b/i;
const newPassage = /\b(?:start|begin)\s+(?:(?:me|off)\s+)?(?:with|by)\b|\b(?:a|one|an|short|new)\s+(?:guitar\s+|bass\s+|piano\s+|drum\s+)?(?:riff|phrase|passage|loop|intro|verse|chorus)\b/i;
const wholeSong = /\b(?:full|whole|complete|entire)\s+(?:song|track|piece|composition|arrangement)\b/i;
const musicObject = /\b(?:song|track|music|piece|composition|arrangement|riff|melody|beat|loop|phrase|passage|section|intro|verse|chorus|bridge|outro|instrumental|guitar|bass|piano|drums?|vocals?|lyrics|edm)\b/i;
export const hasExplicitMusicCreationVeto = message => typeof message === 'string' && /\b(?:do not|don['’]t|never)\s+(?:(?:actually|yet|ever|automatically)\s+)*(?:make|create|compose|write|generate|produce|build|develop|draft|start|begin|add|append|extend|continue)\b/i.test(message);
const forbidsCreation = hasExplicitMusicCreationVeto;
const creationVerb = /\b(?:make|create|compose|write|generate|produce|build|develop|draft)\b/i;
const explicitSectionAppend = /\b(?:add|append)\s+(?:(?:the|a|an|another|new|next|following)\s+){0,3}(?:section|verse|chorus|bridge|intro|outro)\b|\bcontinue\s+with\s+(?:(?:the|a|an|another|new|next|following)\s+){1,3}(?:section|verse|chorus|bridge|intro|outro)\b/i;
export function hasDelegatedMusicCreationIntent(message) {
  if (typeof message !== 'string' || !message.trim() || discussion.test(message)
    || /\b(?:tell|explain|describe)\s+(?:me\s+)?(?:what|how|why|whether)\b/i.test(message)
    || forbidsCreation(message)) return false;
  if (explicitSectionAppend.test(message)) return true;
  if ((creationVerb.test(message) || /\b(?:add|append|extend)\b/i.test(message)) && musicObject.test(message)) return true;
  if (/\b(?:I\s+(?:want|need)|I['’]d\s+like|let['’]s\s+(?:make|create|compose|start|begin)|(?:start|begin)(?:\s+off)?\s+with)\b/i.test(message) && musicObject.test(message)) return true;
  // The explicitly delegated short genre request is ordinary Studio intent;
  // free-form descriptions still use the existing conversational interpretation
  // route instead of turning unmatched discussion into an expensive composer.
  return /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:make|create|produce|generate|compose|write|build|develop|draft)\s+(?:me\s+)?(?:some\s+)?(?:EDM|techno|house|ambient|jazz|rock|metal|pop|hip[- ]hop|classical|folk|blues|country|reggae|dubstep|drum\s+and\s+bass)\b/i.test(message);
}


/** Fresh score-only requests use canonical authoring before any legacy draft
 * is created. Existing note-bearing legacy artifacts keep their original route. */
export function isScoreOnlyCompositionRequest(request) {
  if (request?.mode !== 'conversation' || request.executeAudio === true || forbidsCreation(request.message ?? '') || !(hasDelegatedMusicCreationIntent(request.message) || /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:compose|write|make|create|produce|generate|build|develop|draft)\s+(?!an?\s+(?:email|message|letter|essay|story|poem)\b)\S/i.test(request.message ?? ''))
      || sourceAction.test(request.message) || editAction.test(request.message) || request.context?.rationalSelection || request.context?.compositionSelection
      || !['song', 'plan_revision', 'section_instance'].includes(request.context?.kind)) return false;
  const text = request.message;
  return !(/\b(?:outline|plan|discuss|ideas?|suggestions?)\b/i.test(text)
    && !/\b(?:compose|write|notate)\b[\s\S]{0,100}\b(?:score|notes?|notation|music|song|piece|arrangement)\b|\b(?:composed|written|playable|whole[- ]song|full[- ]song)\s+(?:score|draft|music)|\b(?:develop|compose|build|create|finish)\b[\s\S]{0,80}\b(?:whole|entire|full|complete)\s+(?:song|arrangement|piece)\b/i.test(text));
}
export function canUseScoreOnlyCanonicalSource(document) {
  return Boolean(document && (!document.composition || document.composition.schemaVersion === 3)
    && !document.conversationDraft?.connectedSong && !(document.conversationDraft?.passages?.length)
    && (!document.sectionDefinitions?.length || document.conversationDraft || document.musicalPlan));
}

/** A nonexecuting conversational disposition, distinct from routing an actual
 * edit/source action to its existing executor. Unknown intent stays nonexecuting
 * until the normal conversation establishes the requested musical action. */
export function conversationMusicExecutionDisposition(message) {
  if (hasDelegatedMusicCreationIntent(message)) return 'musical_action';
  if (typeof message !== 'string' || !message.trim() || discussion.test(message)
    || /\b(?:tell|explain|describe)\s+(?:me\s+)?(?:what|how|why|whether)\b/i.test(message)
    || forbidsCreation(message)) return 'discussion';
  if (sourceAction.test(message) || editAction.test(message) || /\b(?:play|audition|render|record|perform|continue|finish|extend|add|layer|mix|master|transpose|speed|slow)\b/i.test(message)) return 'existing_musical_action';
  return 'discussion';
}


/** Conservative extraction of literal durations. All owner wording survives.
 * Unresolved units/compound expressions are left for musical planning, never
 * treated as a proven numeric owner maximum. Proposed defaults stay separate. */
export function delegatedTimingIntent(ownerText, scope, plan = null) {
  const matches = [...ownerText.matchAll(/\b(\d+(?:\.\d+)?)\s*[- ]?\s*(seconds?|secs?|s|minutes?|mins?)\b/gi)];
  const resolved = matches.map(match => ({ text: match[0], seconds: Number(match[1]) * (/^m/i.test(match[2]) ? 60 : 1), index: match.index }));
  if (resolved.some(item => item.seconds <= 0 || item.seconds > 7200)) fail('The requested duration is outside this composer’s two-hour bound. Its original request is retained; nothing was shortened.');
  const compound = resolved.length > 1;
  const entry = !compound && resolved[0];
  const prefix = entry ? ownerText.slice(Math.max(0, entry.index - 40), entry.index) : '';
  const maximum = entry && /(?:no\s+(?:more|longer)\s+than|at\s+most|maximum(?:\s+of)?|max(?:imum)?\s*[:=]?|under|less\s+than|up\s+to)\s*$/i.test(prefix);
  const timedButUnresolved = compound || /\b(?:bars?|measures?|beats?|minutes?|seconds?|duration|long|short)\b|\b\d{1,2}:\d{2}\b/i.test(ownerText);
  const savedDuration = ['occurrence_parts', 'append_occurrence', 'add_occurrence_parts'].includes(scope.kind)
    ? null : Number.isFinite(plan?.durationSeconds) ? plan.durationSeconds : null;
  const nearby = entry ? ownerText.slice(Math.max(0, entry.index - 55), entry.index + entry.text.length + 30) : '';
  const durationScope = scope.kind === 'whole_song' || /\b(?:total|overall)\b|\b(?:whole|entire|full)\s+(?:song|track)|\b(?:song|track)\s+(?:to|at|length|duration)\b/i.test(nearby) ? 'whole_song' : 'requested_material';
  return { ownerText, durationScope,
    requestedDurationSeconds: entry && !maximum ? entry.seconds : null,
    maximumDurationSeconds: maximum ? entry.seconds : null,
    proposedDurationSeconds: entry || timedButUnresolved ? null : savedDuration ?? (['new_passage', 'append_occurrence', 'add_occurrence_parts'].includes(scope.kind) ? 12 : 120),
    durationProvenance: entry ? maximum ? 'explicit_owner_maximum' : 'explicit_owner_seconds' : timedButUnresolved ? 'owner_text_unresolved' : savedDuration !== null ? 'saved_plan' : 'proposed_default',
    evidence: entry ? [entry.text] : [] };
}

/** Called only after the existing repository has persisted an authenticated
 * owner request. A new action is admitted before its provider stages, not from
 * a model-supplied approval. Existing edits and source executors keep their
 * existing routes. This does not claim the delegated worker is installed. */
export function buildDelegatedCompositionAdmission({ song, baseRevision, thread, message, request, source, references = [], audioContext = null }) {
  const scoreOnly = request.executeAudio !== true && message?.context?.compositionExecution === 'score_only';
  if (request?.mode !== 'conversation' || request.executeAudio !== true && !scoreOnly) return null;
  if (scoreOnly && (!isScoreOnlyCompositionRequest(request) || !canUseScoreOnlyCanonicalSource(baseRevision?.document))) return null;
  const document = baseRevision?.document;
  if (!document || !same(request.baseRevisionId, baseRevision.id) || !same(source?.song?.id ?? song?.id, song?.id)) fail('Use the current same-Song source revision.');
  const context = source?.context ?? request.context;
  const explicitWrittenExtension = document.composition?.schemaVersion === 3
    && (explicitSectionAppend.test(request.message) || /\b(?:write|written|compose|notate|notation|score)\b/i.test(request.message)
    && /\b(?:section|verse|chorus|bridge|intro|outro|part|guitar|bass|drums?|piano|keys|synth|vocals?|strings|violin|cello|brass|flute|saxophone|percussion)\b/i.test(request.message));
  const retainedAudioSelection = ['audio_asset', 'audio_region'].includes(context?.kind);
  if ((!['song', 'plan_revision', 'section_instance'].includes(context?.kind) && !(retainedAudioSelection && explicitWrittenExtension)) || context?.rationalSelection || context?.compositionSelection) return null;
  if (!scoreOnly && !hasDelegatedMusicCreationIntent(request.message)) return null;
  if (sourceAction.test(request.message) || editAction.test(request.message) || discussion.test(request.message)) return null;
  const writtenExtension = document.composition?.schemaVersion === 3 && /\b(?:write|written|compose|notate|score|notes?|notation)\b/i.test(request.message);
  if (contextualAddition.test(request.message) && (!document.composition || document.arrangement?.clips?.length && !writtenExtension)) return null;
  // A concrete prior score is not an empty draft even if it lives in an older
  // conversational container. Preserve it for its existing continuation route.
  if (document.conversationDraft?.connectedSong || document.conversationDraft?.passages?.length) return null;
  if (['audio_asset', 'audio_region'].includes(audioContext?.selectedContext?.kind) && !explicitWrittenExtension) return null;
  let scope;
  const namedOccurrences = (document.musicalPlan?.occurrences ?? []).filter(item => {
    const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(request.message);
  });
  let occurrenceId = request.planOccurrenceId ?? (context?.kind === 'section_instance' ? context.id : null)
    ?? (namedOccurrences.length === 1 && !wholeSong.test(request.message) ? namedOccurrences[0].id : null);
  if (document.composition) {
    if (document.composition.schemaVersion !== 3) return null;
    const wantsPart = /\b(?:add|write|compose|create)\b/i.test(request.message)
      && /\b(?:part|guitar|bass|drums?|piano|keys|synth|vocals?|strings|violin|cello|brass|flute|saxophone|percussion)\b/i.test(request.message);
    const wantsSection = /\b(?:section|verse|chorus|bridge|intro|outro)\b/i.test(request.message)
      && (explicitSectionAppend.test(request.message) || /\b(?:append|add)\b/i.test(request.message) || /\b(?:next|new|another|following)\b/i.test(request.message));
    if (wantsSection && /\b(?:prepend|insert|before|between|reorder|at the beginning|at the start)\b/i.test(request.message)) fail('This new-section authoring operation appends after the saved ending. Use the explicit structural edit for insertion or reordering; the requested section was not moved to the end.');
    if (wantsPart && wantsSection && !/\b(?:next|new|another|following)\s+(?:section|verse|chorus|bridge|intro|outro)\b/i.test(request.message)
      && !/\b(?:to|in|for|over)\s+(?:the\s+)?(?:existing\s+)?(?:section|verse|chorus|bridge|intro|outro)\b/i.test(request.message)) fail('Choose whether to append a new section or write a new part in the existing section. Both scopes retain your saved music, but they are different authoring actions.');
    if (wantsPart && /\b(?:two|three|four|five|six|several|multiple|[2-9]\d*)\s+(?:new\s+)?parts?\b|\b(?:guitar|bass|drums?|piano|keys|synth|vocals?|strings|violin|cello|brass|flute|saxophone|percussion)\s*(?:,|and|&)\s*(?:a\s+)?(?:guitar|bass|drums?|piano|keys|synth|vocals?|strings|violin|cello|brass|flute|saxophone|percussion)\b/i.test(request.message)) fail('This retained-score operation adds one written part at a time. Choose the first part; no requested instrument was dropped.');
    if (wantsSection && /\b(?:two|three|four|five|six|several|multiple|[2-9]\d*)\s+(?:new\s+)?(?:sections?|verses?|choruses?|bridges?)\b|\b(?:verse|chorus|bridge|intro|outro)\s*(?:,|and|&)\s*(?:a\s+)?(?:verse|chorus|bridge|intro|outro)\b/i.test(request.message)) fail('This retained-score operation appends one section at a time. Choose the next section; no requested section was omitted.');
    if (wantsPart && !/\b(?:next|new|another)\s+(?:section|verse|chorus|bridge|intro|outro)\b/i.test(request.message)) {
      occurrenceId ??= document.musicalPlan?.occurrences?.length === 1 ? document.musicalPlan.occurrences[0].id : null;
      if (!occurrenceId) fail('Choose the existing section for the new written part. Your saved notes and recordings were not replaced.');
      if (!document.composition.occurrences.some(item => item.id === occurrenceId)) fail('The requested part target is not in the current saved composition.');
      scope = { kind: 'add_occurrence_parts', occurrenceIds: [occurrenceId], partIds: [] };
    } else if (wantsSection) {
      if (request.planOccurrenceId || context.kind === 'section_instance') fail('Append a new section from the whole-Song context; the selected existing section has not been replaced.');
      scope = { kind: 'append_occurrence', occurrenceIds: [], partIds: [] };
    } else return null;
  } else {
  if (!occurrenceId && document.musicalPlan?.occurrences?.length && (newPassage.test(request.message) || namedOccurrences.length > 1)) fail('Choose the existing section you want to compose; no first section or whole-Song substitute was selected.');
  if (!occurrenceId && document.compositionDraftMaterial?.entries?.length) fail('Earlier authored sections are saved. Choose the next section to compose; whole-Song continuation must first bind and preserve those exact units instead of regenerating them.');
  if (occurrenceId) {
    const occurrence = document.musicalPlan?.occurrences?.find(item => item.id === occurrenceId);
    if (!occurrence) return null; // A legacy section is not a fabricated v3 occurrence.
    const parts = document.musicalPlan.parts.filter(part => occurrence.requiredPartIds.includes(part.id));
    const normalizedMessage = request.message.toLowerCase();
    const namedParts = parts.filter(part => [part.id, part.name, part.role].some(label => typeof label === 'string' && label.length > 1 && normalizedMessage.includes(label.toLowerCase())));
    const genericRoles = [...normalizedMessage.matchAll(/\b(guitar|bass|drums?|piano|keys|synth|vocals?|strings|violin|cello|brass|flute|saxophone|percussion)\b/g)].map(match => match[1].replace(/s$/, ''));
    const roleParts = parts.filter(part => genericRoles.some(role => new RegExp(`\\b${role}(?:s)?\\b`, 'i').test(`${part.name} ${part.role}`)));
    const selected = namedParts.length ? namedParts : roleParts;
    if (genericRoles.length && !selected.length) fail('That requested instrument has no part in this occurrence yet. Save its explicit roster change before composing this scoped part.');
    if (!namedParts.length && genericRoles.length === 1 && selected.length > 1) fail('Several saved parts match that instrument. Choose its existing part name before composing this section.');
    scope = { kind: 'occurrence_parts', occurrenceIds: [occurrence.id], partIds: (selected.length ? selected : parts).map(part => part.id) };
  } else {
    scope = { kind: !wholeSong.test(request.message) && newPassage.test(request.message) ? 'new_passage' : 'whole_song', occurrenceIds: [], partIds: [] };
  }
  }
  if (document.arrangement?.clips?.length && !['occurrence_parts', 'append_occurrence', 'add_occurrence_parts'].includes(scope.kind)) return null;
  if (typeof request.message !== 'string' || request.message !== message?.content || hash(request) !== message?.context?.requestSha256) fail('The executable request differs from its original persisted owner message.');
  const timingIntent = delegatedTimingIntent(message.content, scope, document.musicalPlan);
  const referenceSetSha256 = hash(references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })).sort((a, b) => a.id.localeCompare(b.id)));
  const sourceSelection = { context: request.context, planOccurrenceId: request.planOccurrenceId ?? null,
    selectedContext: audioContext?.selectedContext ?? null };
  const protections = { protections: document.protections ?? null, compositionConstraints: document.compositionConstraints ?? [],
    protectedMaterial: document.musicalPlan?.protectedMaterial ?? [], arrangement: document.arrangement ?? null };
  const materials = request.materials ?? source?.conversationMaterials ?? null;
  const suppliedLyrics = typeof materials?.lyrics === 'string' ? materials.lyrics : '';
  const lyricIntent = { writeOriginalLyrics: message.content.split(/[.!?\n;]/).some(clause =>
    /\b(?:write|create|compose|draft)\s+(?:(?:me|some|new|original|the|my|complete)\s+){0,3}lyrics\b|\bmake\s+up\s+(?:(?:some|new|original)\s+){0,3}lyrics\b/i.test(clause)
    && !/\b(?:not|never|no|without|avoid)\b|don['’]t|do\s+not/i.test(clause)),
    suppliedLyricsSha256: suppliedLyrics.length ? sha256Hex(suppliedLyrics) : null };
  const actionId = stableUuid(`conversation-audio-action:${message.id.toLowerCase()}`);
  const authority = createDelegatedCompositionAuthority({ songId: song.id, actionId, admittedRequest: { thread, message }, baseRevision,
    scope, timingIntent, lyricIntent, referenceSetSha256, sourceSelectionSha256: hash(sourceSelection), protectionSha256: hash(protections) });
  return { version: 1, actionId, authority, scope, timingIntent, lyricIntent, sourceSelection, protections,
    sourceDocument: structuredClone(document), references: structuredClone(references),
    requestedMaterial: { message: message.content, materials: structuredClone(request.materials ?? source?.conversationMaterials ?? null) },
    sourcePlan: document.musicalPlan ? structuredClone(document.musicalPlan) : null };
}
