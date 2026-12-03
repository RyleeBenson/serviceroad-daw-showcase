import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { compileConversationOutline, isConversationOutlineReplaceable } from './conversation-plan.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';

const hash = value => sha256Hex(stableJson(value));
const reject = message => { throw new HttpError(409, 'planning_partial_recovery_needs_review', message); };
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
function pieces(value, maximum = 500) {
  if (!nonempty(value) || value.length > 40000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) reject('The retained planning text cannot be represented safely in the draft.');
  const result = [];
  for (let offset = 0; offset < value.length;) {
    let end = Math.min(offset + maximum, value.length);
    if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
    result.push(value.slice(offset, end)); offset = end;
  }
  return result;
}
function boundedChoices(values) {
  const result = [...new Set(values.filter(nonempty))].flatMap(value => pieces(value));
  if (result.length > 32) reject('The retained choices exceed the bounded draft outline. The original candidate remains saved.');
  return result;
}

/** Recover a genuinely untimed retained outline, never a malformed complete
 * score. The original provider response stays immutable in its receipt/history;
 * only its representable musical choices enter the existing canonical writer.
 * Missing meter/tempo does not authorize invented timing, lyrics or source use.
 */
export function compileRetainedPartialPlanning({ document, plannerResponse, requestId, brief, referenceSetSha256, validationError }) {
  const missing = /^(meterMap|tempoMap) needs an initial event\.$/.exec(validationError?.message ?? '');
  const candidate = plannerResponse?.musicalPlan;
  if (validationError?.code !== 'invalid_musical_plan' || !missing || candidate?.schemaVersion !== 1
      || !Array.isArray(candidate[missing[1]]) || candidate[missing[1]].length !== 0
      || !Array.isArray(candidate.openChoices) || !candidate.openChoices.length) return null;
  const dimension = missing[1] === 'meterMap' ? /\b(?:meter|metre|time signature)\b/i : /\b(?:tempo|bpm)\b/i;
  const unresolved = /\b(?:open|unresolved|unknown|undecided|unmetered|unmetred|not (?:chosen|decided|set|established))\b/i;
  if (!candidate.openChoices.some(choice => typeof choice === 'string' && dimension.test(choice) && unresolved.test(choice))) return null;
  if (plannerResponse.draftLyrics != null || ['lyrics', 'referenceUses', 'protectedMaterial', 'deferredLyrics'].some(field => !Array.isArray(candidate[field] ?? []) || (candidate[field] ?? []).length)) return null;
  if (!isConversationOutlineReplaceable(document) || document.musicalPlan || document.conversationDraft
      || document.sectionDefinitions.length || document.sectionInstances.length) {
    reject('A retained untimed plan can populate a blank Song outline only. Existing music and source bindings were left unchanged.');
  }
  const sourceRequestId = requireUuid(requestId, 'sourceRequestId');
  if (!/^[a-f0-9]{64}$/.test(referenceSetSha256 ?? '')) reject('The retained planning reference identity is unavailable.');
  if (!Array.isArray(candidate.parts) || !candidate.parts.length || !Array.isArray(candidate.occurrences)
      || !candidate.occurrences.length || candidate.occurrences.length > 128 || !Array.isArray(candidate.motifs)
      || !Array.isArray(candidate.tempoMap) || candidate.tempoMap.length > 1 || !Array.isArray(candidate.sectionDefinitions ?? [])) return null;
  const parts = new Map(candidate.parts.map(part => [part.id, part]));
  const motifs = new Map(candidate.motifs.map(motif => [motif.id, motif]));
  const definitions = new Map((candidate.sectionDefinitions ?? []).map(definition => [definition.id, definition]));
  if (parts.size !== candidate.parts.length || motifs.size !== candidate.motifs.length || definitions.size !== (candidate.sectionDefinitions ?? []).length) reject('The retained candidate has duplicate musical identities.');
  for (const part of parts.values()) if (!nonempty(part.id) || !nonempty(part.name) || !nonempty(part.role)
      || !['pitched', 'percussion', 'vocal'].includes(part.kind) || typeof part.required !== 'boolean') reject('A retained part is malformed; no draft was substituted.');
  const tempo = candidate.tempoMap[0];
  if (tempo && (tempo.atBeat?.n !== 0 || !Number.isSafeInteger(tempo.atBeat?.d) || tempo.atBeat.d < 1
      || !Number.isSafeInteger(tempo.bpm) || tempo.bpm < 30 || tempo.bpm > 300)) return null;
  const identities = [], identityIndexes = new Map(), occurrenceIds = new Set();
  const sequence = candidate.occurrences.map((occurrence, index) => {
    if (!nonempty(occurrence.id) || occurrenceIds.has(occurrence.id) || !nonempty(occurrence.name)
        || !nonempty(occurrence.harmonicIntent) || !nonempty(occurrence.transitionIntent)
        || !Array.isArray(occurrence.requiredPartIds) || occurrence.requiredPartIds.some(id => !parts.has(id))
        || !Array.isArray(occurrence.recurringIdeaIds) || occurrence.recurringIdeaIds.some(id => !motifs.has(id))) reject('A retained section or its musical references are malformed.');
    occurrenceIds.add(occurrence.id);
    const linked = occurrence.sectionDefinitionId == null ? null : definitions.get(occurrence.sectionDefinitionId);
    if (occurrence.sectionDefinitionId != null && !linked) reject('A retained shared section identity is missing.');
    const identity = linked ? `definition:${linked.id}` : `occurrence:${occurrence.id}`;
    let identityIndex = identityIndexes.get(identity);
    if (identityIndex === undefined) {
      identityIndex = identities.length; identityIndexes.set(identity, identityIndex);
      const recurringIds = linked?.recurringIdeaIds ?? occurrence.recurringIdeaIds;
      if (!Array.isArray(recurringIds) || recurringIds.some(id => !motifs.has(id))) reject('A retained motif identity is missing.');
      identities.push({ key: `section_${identityIndex}`, id: null, name: linked?.name ?? occurrence.name,
        role: 'section', lyricsState: 'unresolved', recurringIdeas: recurringIds.map(id => motifs.get(id).description) });
    }
    return { key: `occurrence_${index}`, id: null, sectionKey: `section_${identityIndex}`, order: index + 1,
      approximateBars: null, treatment: `Retained proposal; timing remains open.\n${occurrence.harmonicIntent}\n${occurrence.transitionIntent}` };
  });
  const outline = { style: candidate.style, tempoBpm: tempo?.bpm ?? null, feltPulse: null,
    // Only the exact authenticated owner brief enters pinned requirements.
    pinnedRequirements: pieces(brief), unresolvedChoices: boundedChoices(candidate.openChoices),
    proposedChoices: boundedChoices([candidate.brief, ...candidate.parts.map(part => `${part.name}: ${part.role}`),
      ...candidate.occurrences.map(occurrence => occurrence.harmonicIntent), candidate.vocalTreatment, candidate.ending?.intent]),
    sectionIdentities: identities, sequence };
  const compiled = compileConversationOutline({ document, outline, idSeed: sourceRequestId });
  if (document.rootDependencies) compiled.afterDocument.rootDependencies = rebindSongRootDependencies(document, compiled.afterDocument);
  const afterDocument = validateSongPlanDocument(compiled.afterDocument);
  return { document: afterDocument, disposition: 'partial_draft', recovery: {
    schemaVersion: 1, sourceRequestId, sourceCandidateSha256: hash(plannerResponse), referenceSetSha256,
    draftSha256: hash(afterDocument.conversationDraft), compiler: 'retained-planning-to-conversation-outline-v1',
    sourceOccurrenceBindings: candidate.occurrences.map((occurrence, index) => ({ sourceOccurrenceId: occurrence.id,
      sectionInstanceId: afterDocument.conversationDraft.sequence[index].id })),
    unresolvedTiming: true, audioProduced: false, modelReplayed: false
  } };
}
