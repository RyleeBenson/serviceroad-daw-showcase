import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionDraftEntry } from './composition-draft-material.mjs';
import { compileScopedCompositionPlan } from './composition-scoped-plan.mjs';
import { validateMusicalPlan } from './musical-plan.mjs';
import { renderedSeconds, renderedFrame, midiRational, midiAdd } from './composition-timing.mjs';
import { buildPartOccurrencePerformanceScope } from './performance-occurrence-scope.mjs';
import { compileScoreEventTiming, assertSupportedGrooveTransitions } from './song-effective-schedule.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
function beatAdd(a, b) {
  const q = midiAdd(midiRational(a), midiRational(b)), n = Number(q.n), d = Number(q.d);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d)) fail('scoped_performance_timing_invalid', 'The exact scoped beat position exceeds storage bounds.');
  return { n, d };
}

/** Read only the selected, already-authored material. This is NOT an assembled
 * full composition and creates no rests/notes for unwritten parts or sections.
 * Global leading silence preserves the existing arrangement placement contract;
 * output ends at this requested occurrence, not at an invented future song. */
export function scopedDraftPerformanceSource({ songId, revision, materialId, partId = null, occurrenceId: requestedOccurrenceId = null }) {
  songId = requireUuid(songId, 'songId'); requireUuid(revision?.id, 'revisionId');
  if (!materialId) fail('scoped_performance_material_required', 'Choose the saved written material for this performance; unrelated Plan coverage remains open.');
  materialId = requireUuid(materialId, 'materialId');
  const document = revision.document;
  if (document.composition) fail('scoped_performance_material_changed', 'A complete canonical composition exists now. Use its current part source rather than an older partial snapshot.');
  const entry = document.compositionDraftMaterial?.entries.find(item => same(item.id, materialId));
  if (!entry) fail('scoped_performance_material_missing', 'The exact authored partial material is absent from this Song revision.');
  validateCompositionDraftEntry(entry); validateMusicalPlan(document.musicalPlan);
  if (stableJson(entry.sourcePlanDocument.musicalPlan) !== stableJson(document.musicalPlan)) fail('scoped_performance_plan_changed', 'The current Plan differs from this authored material’s parent clock or scope. Reconcile that change without regenerating retained notes.');
  if (entry.draftAuthority.scope.kind !== 'occurrence_parts' || entry.units.length !== 1 || !entry.scopeProof) fail('scoped_performance_scope_unsupported', 'This partial performer requires one explicitly authored occurrence scope. Other retained material is preserved.');
  const scoped = compileScopedCompositionPlan({ planDocument: entry.sourcePlanDocument, scope: entry.draftAuthority.scope });
  if (stableJson(scoped.scopeProof) !== stableJson(entry.scopeProof)) fail('scoped_performance_scope_changed', 'The stored scoped authoring view no longer reproduces from its parent Plan.');
  const occurrenceId = entry.scopeProof.occurrenceId, parentOccurrence = document.musicalPlan.occurrences.find(item => item.id === occurrenceId);
  if (requestedOccurrenceId !== null && (requestedOccurrenceId !== occurrenceId || partId === null)) fail('scoped_performance_scope_changed', 'The selected performance occurrence must match this exact saved partial part.');
  const selectedPartIds = entry.scopeProof.selectedPartIds;
  if (partId !== null && !selectedPartIds.includes(partId)) fail('scoped_performance_part_changed', 'The requested part is outside this retained authored scope.');
  const lineages = (document.planAudio?.materialBindings ?? []).filter(item => same(item.material?.partialMaterialId, materialId));
  const selected = partId === null ? selectedPartIds : [partId];
  const matches = selected.map(id => {
    const candidates = lineages.filter(item => item.material.partIds.includes(id));
    // Explicit source review adoption appends lineage rather than rewriting its
    // original material. Resolve the active pointer from this exact revision.
    const activeResults = (document.audioPlan?.stepStates ?? []).filter(item => item.materialResult?.partId === id
      && item.materialResult.occurrenceIds.includes(occurrenceId)).map(item => item.materialResult);
    const active = candidates.filter(item => activeResults.some(result => same(result.bindingId, item.id) && result.bindingSha256 === item.bindingSha256));
    const selectedIds = new Set(candidates.filter(item => item.reviewSelection).map(item => item.reviewPreview?.originBindingId?.toLowerCase()));
    const retained = candidates.filter(item => !selectedIds.has(item.id.toLowerCase()));
    const found = active.length === 1 ? active : active.length ? [] : retained;
    if (found.length !== 1) fail('scoped_performance_binding_required', 'Each partial part needs its one exact source-sound assignment and canonical material lineage.');
    const lineage = found[0], { bindingSha256, output, placement, ...body } = lineage;
    if (bindingSha256 !== hash(body) || lineage.material.sourceRevisionId.toLowerCase() !== entry.sourcePlanRevisionId.toLowerCase()
        || lineage.material.occurrenceIds.length !== 1 || lineage.material.occurrenceIds[0] !== occurrenceId
        || lineage.performance?.binding?.partId !== id) fail('scoped_performance_binding_changed', 'The partial performance binding no longer identifies the exact authored material and chosen sound.');
    return lineage;
  });
  const rates = new Set(matches.map(item => item.performance.sampleRateHz));
  if (rates.size !== 1 || ![44100, 48000, 88200, 96000].includes([...rates][0])) fail('scoped_performance_rate_changed', 'The requested partial parts require one supported exact performance sample rate.');
  const sampleRateHz = [...rates][0], unit = entry.units[0], origin = parentOccurrence.startBeat;
  const grooveMap = (unit.grooveMap ?? []).map(point => ({ occurrenceId, atBeat: beatAdd(origin, point.startBeat),
    subdivisionBeats: clone(point.subdivisionBeats), longShortRatio: clone(point.longShortRatio) }));
  const clock = { tempoMap: clone(document.musicalPlan.tempoMap), meterMap: clone(document.musicalPlan.meterMap), grooveMap };
  assertSupportedGrooveTransitions(clock);
  const endBeat = beatAdd(origin, parentOccurrence.durationBeats), outputEndFrame = renderedFrame(clock, endBeat, sampleRateHz);
  const scope = { materialId, materialSha256: entry.materialSha256, scopeProofSha256: entry.scopeProof.sha256,
    parentPlanSha256: hash(document.musicalPlan), occurrenceId, partIds: selected, parentStartBeat: clone(origin),
    endBeat, startFrame: renderedFrame(clock, origin, sampleRateHz), endFrame: outputEndFrame,
    clockSha256: hash(clock), uncomposedParentMaterialRequired: false, fullSongComposed: false };
  const parts = selected.map(id => {
    const lineage = matches.find(item => item.performance.binding.partId === id);
    const part = document.musicalPlan.parts.find(item => item.id === id);
    const events = unit.events.filter(event => event.partId === id).map(event => ({ ...clone(event), occurrenceId,
      startBeat: beatAdd(origin, event.startBeat) })).map(event => compileScoreEventTiming(clock, event, sampleRateHz))
      .sort((a, b) => a.event.id.localeCompare(b.event.id));
    if (!events.length) fail('scoped_performance_material_empty', 'This selected part contains no retained authored events.');
    const dryScore = { part: clone(part), voices: unit.voices.filter(voice => voice.partId === id).map(voice => ({ ...clone(voice), occurrenceId })),
      events, lyrics: [], timingPolicy: 'canonical-scoped-material-v1', sampleRateHz, materialScope: clone(scope) };
    if (requestedOccurrenceId !== null) dryScore.performanceScope = buildPartOccurrencePerformanceScope({ partId: id, occurrence: parentOccurrence, clock, events: events.map(item => item.event), voices: dryScore.voices, lyrics: dryScore.lyrics, sampleRateHz });
    return { partId: id, ...dryScore, dryScoreSha256: hash(dryScore), binding: clone(lineage.performance.binding) };
  });
  const scopedMaterialSha256 = hash({ scope, parts: parts.map(part => ({ partId: part.partId, dryScoreSha256: part.dryScoreSha256 })) });
  const root = { songId, revisionId: revision.id, documentSha256: hash(document), compositionSha256: null,
    scopedMaterialSha256, scoreSourceKind: 'scoped_material', scoreSourceSha256: scopedMaterialSha256,
    songEndSeconds: renderedSeconds(clock, endBeat), songEndFrame: outputEndFrame,
    outputExtentPolicy: 'selected_occurrence_end_with_global_origin', scopedMaterial: scope };
  if (requestedOccurrenceId !== null) root.performanceScope = clone(parts[0].performanceScope);
  const effectiveScore = { scoreSourceKind: 'scoped_material', tempoMap: clone(clock.tempoMap), meterMap: clone(clock.meterMap),
    grooveMap: clone(clock.grooveMap), occurrences: [clone(parentOccurrence)], parts: parts.map(item => clone(item.part)),
    events: parts.flatMap(item => item.events.map(entry => clone(entry.event))), durationBeats: clone(endBeat) };
  return { schemaVersion: 1, root, parts, ...(requestedOccurrenceId !== null ? { performanceScope: clone(root.performanceScope) } : {}), scopedMaterial: clone(scope), effectiveScore, clock, sampleRateHz,
    timingPolicy: 'canonical-scoped-material-v1', qualificationState: 'authored_scoped_input_only' };
}
