import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateDelegatedCompositionScope } from './composition-authority.mjs';
import { validateCompositionPlanV3, validateCompositionUnitV3, validateCompositionV3, unitFromComposition,
  validateCompositionUnitMotifHistoryV3 } from './composition-v3.mjs';
import { compileScopedCompositionPlan } from './composition-scoped-plan.mjs';
import { midiAdd, midiCmp, midiRational } from './composition-timing.mjs';

export const RETAINED_COMPOSITION_EXTENSION_VERSION = 'canonical-retained-extension-v1';
export const RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION = 'canonical-retained-extension-v2';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const equal = (a, b) => stableJson(a) === stableJson(b);
const fail = message => { throw new HttpError(409, 'retained_composition_extension_invalid', message); };
const expect = (condition, message) => { if (!condition) fail(message); };
const cmp = (a, b) => midiCmp(midiRational(a), midiRational(b));
const sum = (a, b) => {
  const value = midiAdd(midiRational(a), midiRational(b));
  const n = Number(value.n), d = Number(value.d);
  expect(Number.isSafeInteger(n) && Number.isSafeInteger(d), 'The retained boundary exceeds exact supported timing.');
  return { n, d };
};
const without = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
function prefix(before, after, label) {
  expect(Array.isArray(before) && Array.isArray(after) && after.length >= before.length
    && before.every((item, index) => equal(item, after[index])), `${label} must retain its exact ordered source prefix.`);
  return after.slice(before.length);
}
function uniqueIds(values, label) {
  expect(new Set(values.map(item => item.id)).size === values.length, `${label} cannot reuse an existing identity.`);
}
function retainedObjects(before, after, label) {
  const byId = new Map(after.map(item => [item.id, item]));
  expect(byId.size === after.length && before.every(item => equal(item, byId.get(item.id))), `${label} changed or lost retained material.`);
  const oldIds = new Set(before.map(item => item.id));
  return after.filter(item => !oldIds.has(item.id));
}

// Existing lyric/source objects keep their text, ranges and ordering. A new
// placement may touch only the new requested destination, never old notes.
function placementExtension(before, after, accepts, label) {
  expect(Array.isArray(before) && Array.isArray(after) && after.length >= before.length, `${label} lost retained source material.`);
  for (let index = 0; index < before.length; index += 1) {
    const old = before[index], next = after[index];
    expect(equal(without(old, ['placements']), without(next, ['placements'])), `${label} changed a retained source binding.`);
    const extra = prefix(old.placements ?? [], next.placements ?? [], `${label} placements`);
    expect(extra.every(accepts), `${label} added a placement outside the new requested material.`);
  }
  for (const extra of after.slice(before.length)) {
    expect((extra.placements ?? []).every(accepts), `${label} added a source placement outside the requested extension.`);
    if (label === 'Lyrics' || extra.exact) expect(extra.placements?.length, `${label} needs an exact new destination.`);
  }
}

/** Validate the narrowly permitted Plan delta before any new note authoring.
 * This never obtains permission from a model response: scope is the already
 * authenticated owner-request scope supplied by the admission repository. */
export function validateRetainedCompositionExtensionPlan({ sourceDocument, planDocument, scope, extensionVersion = null }) {
  validateDelegatedCompositionScope(scope);
  expect(['append_occurrence', 'add_occurrence_parts'].includes(scope.kind), 'Choose an explicit saved-score extension scope.');
  expect(sourceDocument?.composition?.schemaVersion === 3 && sourceDocument.musicalPlan,
    'An incremental extension requires the exact saved canonical v3 score and its Plan.');
  validateCompositionV3(sourceDocument.composition);
  validateCompositionPlanV3(sourceDocument); validateCompositionPlanV3(planDocument);
  expect(equal(without(sourceDocument, ['musicalPlan']), without(planDocument, ['musicalPlan'])),
    'Extension planning cannot alter recordings, arrangements, protections, previous score, or other Song state.');
  const before = sourceDocument.musicalPlan, after = planDocument.musicalPlan, composition = sourceDocument.composition;
  const priorScopeTarget = before.occurrences.find(item => item.id === scope.occurrenceIds[0]);
  const nextScopeTarget = after.occurrences.find(item => item.id === scope.occurrenceIds[0]);
  const motifDelta = scope.kind === 'add_occurrence_parts' && priorScopeTarget && nextScopeTarget
    && !equal(priorScopeTarget.recurringIdeaIds ?? [], nextScopeTarget.recurringIdeaIds ?? []);
  // Legacy proofs replay their original contract and authoring view exactly.
  // Only the newly admitted, additive motif case uses the expanded version.
  const version = extensionVersion ?? (motifDelta ? RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION : RETAINED_COMPOSITION_EXTENSION_VERSION);
  expect([RETAINED_COMPOSITION_EXTENSION_VERSION, RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION].includes(version),
    'The retained extension proof version is unsupported.');
  const scopedMotifs = version === RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION;
  expect(!scopedMotifs || motifDelta, 'The new-part motif proof requires an explicit additive target motif delta.');
  // A separately edited Plan is not evidence that its old score realizes it.
  // This bounded bridge requires its exact retained source; other Plan-edit
  // reconciliation remains the responsibility of the canonical edit route.
  const retainedPlan = composition.provenance.sourcePlanDocument ?? composition.provenance.approvedPlanDocument;
  const oldPlan = retainedPlan?.musicalPlan ?? retainedPlan;
  expect(equal(before, oldPlan), 'The current Plan differs from this saved score’s retained source. Resolve that existing change before extending it.');
  const changingFields = ['parts', 'occurrences', 'motifs', 'lyrics', 'referenceUses', 'sectionDefinitions', 'durationSeconds', 'ending', 'tempoMap', 'meterMap', 'grooveMap'];
  expect(equal(without(before, changingFields), without(after, changingFields)),
    'Extension planning must preserve the original brief, owner input, protections and unresolved choices.');
  const newParts = prefix(before.parts, after.parts, 'Declared parts'); uniqueIds(after.parts, 'Parts');
  const newMotifs = prefix(before.motifs ?? [], after.motifs ?? [], 'Declared motifs'); uniqueIds(after.motifs ?? [], 'Motifs');
  const newDefinitions = prefix(before.sectionDefinitions ?? [], after.sectionDefinitions ?? [], 'Shared section definitions');
  uniqueIds(after.sectionDefinitions ?? [], 'Shared section definitions');
  const oldFinal = before.occurrences.at(-1), endBeat = sum(oldFinal.startBeat, oldFinal.durationBeats);
  let target, authorPartIds, boundaryChange = null, motifBindings = [];
  if (scope.kind === 'append_occurrence') {
    expect(scope.occurrenceIds.length === 0 && scope.partIds.length === 0, 'A new section cannot claim an existing target identity.');
    expect(after.occurrences.length === before.occurrences.length + 1, 'This request may append exactly one new section.');
    target = after.occurrences.at(-1);
    expect(!before.occurrences.some(item => item.id === target.id) && cmp(target.startBeat, endBeat) === 0,
      'The new section must start at the exact retained ending without moving an old section.');
    for (let index = 0; index < before.occurrences.length; index += 1) {
      const old = before.occurrences[index], next = after.occurrences[index];
      expect(equal(without(old, index === before.occurrences.length - 1 ? ['transitionIntent'] : []),
        without(next, index === before.occurrences.length - 1 ? ['transitionIntent'] : [])),
      'Appending cannot change an existing section, its role, roster, timing, or identity.');
    }
    const transitionIntent = after.occurrences[before.occurrences.length - 1].transitionIntent;
    expect(typeof transitionIntent === 'string' && transitionIntent.trim(), 'Appending needs an explicit transition from the retained ending into the new section.');
    expect(after.ending.occurrenceId === target.id, 'The new section must retain its own explicit terminal ending.');
    for (const key of ['tempoMap', 'meterMap', 'grooveMap']) {
      const extra = prefix(before[key] ?? [], after[key] ?? [], key);
      expect(extra.every(item => cmp(item.atBeat, endBeat) >= 0), 'New timing changes cannot touch the retained score.');
    }
    authorPartIds = [...target.requiredPartIds];
    expect(newParts.every(part => authorPartIds.includes(part.id)), 'New part declarations must be used in the one appended section.');
    expect(newDefinitions.every(item => item.id === target.sectionDefinitionId), 'A new shared definition must belong to the one appended section.');
    const terminalIds = composition.ending.eventIds.filter(id => {
      const event = composition.events.find(item => item.id === id);
      return event && cmp(sum(event.startBeat, event.durationBeats), endBeat) === 0;
    });
    expect(terminalIds.length > 0, 'The inherited ending has no exact terminal event for its new boundary.');
    boundaryChange = { kind: 'retained_ending_to_transition', originalEnding: clone(composition.ending),
      originalTransitionIntent: oldFinal.transitionIntent, originalEndingPlan: clone(before.ending),
      fromOccurrenceId: oldFinal.id, toOccurrenceId: target.id, intent: transitionIntent,
      eventIds: [...terminalIds, `${target.id}:entry`], notesRewritten: false };
  } else {
    expect(scope.occurrenceIds.length === 1 && scope.partIds.length <= 1, 'A written part needs one exact existing section and at most one selected existing global part.');
    const retainedPart = scope.partIds.length === 1 ? before.parts.find(part => part.id === scope.partIds[0]) : null;
    expect(scope.partIds.length === 0 || retainedPart, 'The selected global part must already exist in the retained roster.');
    expect(after.occurrences.length === before.occurrences.length && newParts.length === (retainedPart ? 0 : 1),
      'This bounded request adds one part to one saved section without replacing or duplicating the retained roster.');
    target = after.occurrences.find(item => item.id === scope.occurrenceIds[0]);
    expect(target, 'The selected saved section is missing.');
    authorPartIds = retainedPart ? [retainedPart.id] : newParts.map(part => part.id);
    const priorTarget = before.occurrences.find(item => item.id === target.id);
    expect(authorPartIds.every(id => !priorTarget.requiredPartIds.includes(id) && !composition.events.some(event => event.occurrenceId === target.id && event.partId === id)), 'Written notes already exist for this part; perform them without reauthoring.');
    if (scopedMotifs) {
      const addedIds = prefix(priorTarget.recurringIdeaIds ?? [], target.recurringIdeaIds ?? [], 'Retained recurring ideas');
      const newIds = new Set(newMotifs.map(motif => motif.id));
      expect(addedIds.length > 0 && new Set(addedIds).size === addedIds.length
        && addedIds.length === newIds.size && addedIds.every(id => newIds.has(id)),
      'Only newly declared motifs may be appended, each once, to this new part’s selected section.');
      motifBindings = addedIds.map(motifId => ({ motifId, occurrenceId: target.id, partIds: [...authorPartIds] }));
    }
    for (let index = 0; index < before.occurrences.length; index += 1) {
      const old = before.occurrences[index], next = after.occurrences[index];
      if (old.id !== target.id) { expect(equal(old, next), 'A new part cannot alter another section.'); continue; }
      const localFields = ['requiredPartIds', 'sectionOverrides', ...(scopedMotifs ? ['recurringIdeaIds'] : [])];
      expect(equal(without(old, localFields), without(next, localFields)),
        'A new part cannot change its existing section’s timing, harmony, motifs or transitions.');
      expect(equal(next.requiredPartIds, [...old.requiredPartIds, ...authorPartIds]), 'Only the new part may be appended to the selected roster.');
      const expectedOverrides = old.sectionDefinitionId == null ? (old.sectionOverrides ?? [])
        : [...new Set([...(old.sectionOverrides ?? []), 'requiredPartIds', ...(scopedMotifs ? ['recurringIdeaIds'] : [])])];
      expect(equal(next.sectionOverrides ?? [], expectedOverrides), 'A shared section requires only its explicit local roster and admitted new-motif overrides.');
    }
    expect(newDefinitions.length === 0, 'A new part cannot rewrite shared section definitions.');
    for (const key of ['durationSeconds', 'ending', 'tempoMap', 'meterMap', 'grooveMap']) {
      expect(equal(before[key] ?? (key === 'grooveMap' ? [] : null), after[key] ?? (key === 'grooveMap' ? [] : null)),
        'Adding a part cannot alter inherited timing or ending intent.');
    }
  }
  const accepts = placement => placement.occurrenceId === target.id && authorPartIds.includes(placement.partId);
  placementExtension(before.lyrics ?? [], after.lyrics ?? [], accepts, 'Lyrics');
  placementExtension(before.referenceUses ?? [], after.referenceUses ?? [], accepts, 'Reference uses');
  return { target, authorPartIds, boundaryChange, newPartIds: newParts.map(part => part.id), version, motifBindings };
}

/** Produce inherited units without rerunning a composer over them. A unit’s
 * run/hash envelope changes only because this new owner request has a new
 * source snapshot. Every inherited musical event and voice stays exact. */
export function compileRetainedCompositionExtension({ sourceDocument, planDocument, scope, planRevisionId, runId, extensionVersion = null }) {
  const checked = validateRetainedCompositionExtensionPlan({ sourceDocument, planDocument, scope, extensionVersion });
  const composition = sourceDocument.composition, planSha256 = hash(planDocument);
  const inherited = composition.occurrences.map(occurrence => unitFromComposition(composition, occurrence));
  const retainedTargetUnit = inherited.find(unit => unit.occurrenceId === checked.target.id) ?? null;
  const seedUnits = [];
  for (const original of inherited) {
    if (scope.kind === 'add_occurrence_parts' && original.occurrenceId === checked.target.id) continue;
    const unit = { ...clone(original), runId, planRevisionId, planSha256 };
    if (checked.boundaryChange?.fromOccurrenceId === unit.occurrenceId) {
      delete unit.ending;
      const boundary = checked.boundaryChange;
      unit.transition = { fromOccurrenceId: boundary.fromOccurrenceId, toOccurrenceId: boundary.toOccurrenceId,
        intent: boundary.intent, eventIds: [...boundary.eventIds] };
    }
    seedUnits.push(validateCompositionUnitV3(unit, { planDocument, planRevisionId, planSha256, runId, occurrenceId: unit.occurrenceId }));
  }
  const authorScope = { kind: 'occurrence_parts', occurrenceIds: [checked.target.id], partIds: [...checked.authorPartIds] };
  const scoped = scope.kind === 'add_occurrence_parts' ? compileScopedCompositionPlan({ planDocument, scope: authorScope }) : null;
  const authoringPlanDocument = scoped?.planDocument ?? clone(planDocument);
  if (checked.motifBindings.length) {
    // The generic partial-part view omits inherited motif obligations. Require
    // only this extension’s new motifs; retained units already realize the old.
    authoringPlanDocument.musicalPlan.occurrences[0].recurringIdeaIds = checked.motifBindings.map(binding => binding.motifId);
    validateCompositionPlanV3(authoringPlanDocument);
  }
  const body = { version: checked.version, scope: clone(scope), runId, planRevisionId,
    sourceDocumentSha256: hash(sourceDocument), sourceCompositionSha256: hash(composition), sourcePlanSha256: hash(sourceDocument.musicalPlan),
    planDocumentSha256: planSha256, authoringPlanSha256: hash(authoringPlanDocument),
    authorOccurrenceIds: [checked.target.id], authorPartIds: [...checked.authorPartIds], newPartIds: checked.newPartIds,
    inheritedUnitHashes: inherited.map(unit => ({ occurrenceId: unit.occurrenceId, sha256: hash(unit) })),
    originalProvenanceSha256: hash(composition.provenance), originalSourceIntegrity: clone(composition.sourceIntegrity),
    originalEnding: clone(composition.ending), boundaryChange: checked.boundaryChange,
    recordingStateUnchanged: true, retainedEventsReauthored: false,
    ...(checked.motifBindings.length ? { motifBindings: clone(checked.motifBindings) } : {}) };
  return { planDocument: clone(planDocument), seedUnits, retainedTargetUnit: clone(retainedTargetUnit),
    authorOccurrenceIds: [checked.target.id], authorScope, authoringPlanDocument,
    extensionProof: { ...body, sha256: hash(body) } };
}

function exactExtension(input) {
  const proof = input.extensionProof;
  expect([RETAINED_COMPOSITION_EXTENSION_VERSION, RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION].includes(proof?.version), 'The retained extension proof is missing.');
  const compiled = compileRetainedCompositionExtension({ sourceDocument: input.sourceDocument, planDocument: input.planDocument,
    scope: input.scope ?? proof.scope, planRevisionId: input.planRevisionId ?? proof.planRevisionId, runId: input.runId ?? proof.runId,
    extensionVersion: proof.version });
  expect(equal(proof, compiled.extensionProof), 'The extension proof differs from its exact saved source and bounded Plan delta.');
  return compiled;
}

/** Merge ONLY a newly authored scoped part with an existing occurrence.
 * New IDs are deterministic per action and namespaced before merge, including
 * the new unit’s entry. The historical occurrence:entry stays untouched. */
export function mergeRetainedCompositionExtensionUnit(input) {
  const compiled = exactExtension(input), proof = compiled.extensionProof;
  expect(proof.scope.kind === 'add_occurrence_parts', 'Only a new written part requires retained-unit merging.');
  const authored = validateCompositionUnitV3(input.unit, { planDocument: compiled.authoringPlanDocument,
    planRevisionId: proof.planRevisionId, planSha256: proof.authoringPlanSha256, runId: proof.runId, occurrenceId: proof.authorOccurrenceIds[0] });
  expect(authored.voices.every(voice => proof.authorPartIds.includes(voice.partId))
    && authored.events.every(event => proof.authorPartIds.includes(event.partId)), 'The authored unit attempted to rewrite an inherited part.');
  expect(authored.harmony.length === 0 && authored.grooveMap.length === 0,
    'A new part must follow retained harmony and timing; it cannot write a replacement harmony or groove map.');
  assertNewPartMotifBindings(proof, authored.motifs, authored.events);
  const old = compiled.retainedTargetUnit, occurrenceId = old.occurrenceId;
  const reserved = new Set(input.sourceDocument.composition.voices.concat(input.sourceDocument.composition.events,
    input.sourceDocument.composition.harmony).map(item => item.id));
  for (const event of input.sourceDocument.composition.events) {
    if (event.tieGroupId) reserved.add(event.tieGroupId);
    if (event.tuplet?.groupId) reserved.add(event.tuplet.groupId);
  }
  const mapped = new Map();
  function rename(id) {
    if (!mapped.has(id)) {
      const result = `${occurrenceId}:extension:${sha256Hex(`${proof.runId}:${id}`).slice(0, 32)}`;
      expect(result.length <= 192 && !reserved.has(result), 'The new part cannot safely allocate a distinct retained-score identity.');
      reserved.add(result); mapped.set(id, result);
    }
    return mapped.get(id);
  }
  // IDs are shared across entity kinds in canonical v3; reject an ambiguous
  // provider identity before remapping instead of silently conflating it.
  const authoredIds = [...authored.voices, ...authored.events].map(item => item.id);
  expect(new Set(authoredIds).size === authoredIds.length, 'New voice and event identities must be distinct.');
  const voices = authored.voices.map(voice => ({ ...voice, id: rename(voice.id) }));
  const events = authored.events.map(event => ({ ...event, id: rename(event.id), voiceId: rename(event.voiceId),
    ...(event.tieGroupId ? { tieGroupId: rename(event.tieGroupId) } : {}),
    ...(event.tuplet ? { tuplet: { ...event.tuplet, groupId: rename(event.tuplet.groupId) } } : {}) }));
  const motifs = authored.motifs.map(motif => ({ ...motif, eventIds: motif.eventIds.map(rename) }));
  const unit = { ...clone(old), runId: proof.runId, planRevisionId: proof.planRevisionId, planSha256: proof.planDocumentSha256,
    voices: [...clone(old.voices), ...voices], events: [...clone(old.events), ...events],
    motifs: [...clone(old.motifs), ...motifs].sort((a, b) => cmp(a.startBeat, b.startBeat)) };
  return validateCompositionUnitV3(unit, { planDocument: input.planDocument, planRevisionId: proof.planRevisionId,
    planSha256: proof.planDocumentSha256, runId: proof.runId, occurrenceId });
}

function assertNewPartMotifBindings(proof, placements, events) {
  if (proof.version !== RETAINED_COMPOSITION_MOTIF_EXTENSION_VERSION) return;
  const eventById = new Map(events.map(event => [event.id, event]));
  for (const binding of proof.motifBindings) {
    const matches = placements.filter(placement => placement.motifId === binding.motifId);
    expect(matches.length > 0 && matches.every(placement => placement.occurrenceId === binding.occurrenceId
      && placement.eventIds.every(id => {
        const event = eventById.get(id);
        return event && event.occurrenceId === binding.occurrenceId && binding.partIds.includes(event.partId);
      })), 'A new part’s motif must be realized only by its newly authored scoped events.');
  }
}

/** Independent publication gate. A self-consistent hash is not proof of
 * preservation: compare every inherited canonical entity to its source and
 * reject added entities outside the explicit destination/part scope. */
export function assertRetainedCompositionExtension({ sourceDocument, planDocument, composition, extensionProof }) {
  const compiled = exactExtension({ sourceDocument, planDocument, extensionProof }), proof = compiled.extensionProof;
  validateCompositionV3(composition);
  const authority = composition.provenance.draftAuthority;
  expect(authority && proof.runId.toLowerCase() === authority.actionId.toLowerCase()
    && proof.planRevisionId.toLowerCase() === authority.baseRevisionId.toLowerCase(),
    'The extension run and saved source revision must belong to this exact authenticated owner action.');
  expect(composition.provenance.runId === proof.runId && composition.sourcePlanRevisionId.toLowerCase() === proof.planRevisionId.toLowerCase()
    && composition.sourceIntegrity.canonicalDocumentSha256 === proof.planDocumentSha256,
    'The extended score differs from the admitted run, saved revision, or exact staged Plan.');
  expect(equal(composition.provenance.extensionProof, proof), 'The canonical score must retain its portable exact-source extension proof.');
  const old = sourceDocument.composition, occurrenceId = proof.authorOccurrenceIds[0], parts = new Set(proof.authorPartIds);
  expect(composition.title === old.title, 'Adding written material cannot silently rename the retained composition.');
  const addedEvents = retainedObjects(old.events, composition.events, 'Authored notes, rests and performance events');
  const addedVoices = retainedObjects(old.voices, composition.voices, 'Authored voices');
  expect(addedEvents.length > 0 && addedEvents.every(event => event.occurrenceId === occurrenceId && parts.has(event.partId))
    && addedVoices.every(voice => voice.occurrenceId === occurrenceId && parts.has(voice.partId)),
    'New score material escaped its exact requested section and part scope.');
  const addedHarmony = retainedObjects(old.harmony, composition.harmony, 'Authored harmony');
  expect(proof.scope.kind === 'append_occurrence' ? addedHarmony.every(item => item.occurrenceId === occurrenceId) : addedHarmony.length === 0,
    'The extension cannot replace retained harmony.');
  // Motifs have no standalone ID. Every previous full receipt must remain
  // exact, and a new receipt may refer only to actually added events.
  const newEventIds = new Set(addedEvents.map(event => event.id));
  const oldMotifs = new Set(old.motifPlacements.map(item => stableJson(item)));
  const newMotifs = new Set(composition.motifPlacements.map(item => stableJson(item)));
  expect([...oldMotifs].every(item => newMotifs.has(item)), 'The extension lost or changed an inherited motif receipt.');
  expect(composition.motifPlacements.filter(item => !oldMotifs.has(stableJson(item))).every(item => item.occurrenceId === occurrenceId
    && item.eventIds.every(id => newEventIds.has(id))), 'A new motif receipt cannot reinterpret inherited events.');
  assertNewPartMotifBindings(proof, composition.motifPlacements, addedEvents);
  expect(equal(old.grooveMap, composition.grooveMap.filter(item => proof.scope.kind !== 'append_occurrence' || item.occurrenceId !== occurrenceId)),
    'Inherited groove timing must remain exact.');
  const expectedTransitions = proof.boundaryChange ? [...old.transitions, {
    fromOccurrenceId: proof.boundaryChange.fromOccurrenceId, toOccurrenceId: proof.boundaryChange.toOccurrenceId,
    intent: proof.boundaryChange.intent, eventIds: proof.boundaryChange.eventIds }] : old.transitions;
  expect(equal(composition.transitions, expectedTransitions), 'Existing transitions or the explicit inherited-ending boundary changed.');
  if (!proof.boundaryChange) expect(equal(old.ending, composition.ending), 'Adding a part cannot change the retained terminal ending.');
  const units = composition.occurrences.map(occurrence => unitFromComposition(composition, occurrence));
  validateCompositionUnitMotifHistoryV3({ planDocument, units });
  return true;
}
