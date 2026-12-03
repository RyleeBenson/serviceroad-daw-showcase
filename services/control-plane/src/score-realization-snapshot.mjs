import { assembleCompositionV3 } from './composition-v3.mjs';
import { validateCompositionDraftEntry } from './composition-draft-material.mjs';
import { compileScopedCompositionPlan } from './composition-scoped-plan.mjs';
import { scopeScoreRealizationTimeline } from './score-realization-scope.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateCompositionDocument } from './composition.mjs';
import { readCompositionScoreEvents } from './composition-score.mjs';

export const SCORE_REALIZATION_SNAPSHOT_VERSION = 'exact-score-realization-view-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const fail = message => { throw new HttpError(409, 'conversation_score_projection_unavailable', message); };
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a || 1n; };
const q = (n, d = 1) => { n = BigInt(n); d = BigInt(d); if (d <= 0n) fail('The score has invalid exact timing.'); const g = gcd(n, d); n /= g; d /= g;
 if (n < BigInt(Number.MIN_SAFE_INTEGER) || n > BigInt(Number.MAX_SAFE_INTEGER) || d > BigInt(Number.MAX_SAFE_INTEGER)) fail('The score timing exceeds exact JSON integers; no rounding was applied.');
 return { n: Number(n), d: Number(d) }; };
const rational = value => q(value.n ?? value.numerator, value.d ?? value.denominator);
const kindFromRole = role => /\b(vocal|voice|singer|singing)\b/i.test(role.replace(/[_-]/g, ' ')) ? 'vocal'
 : /\b(drum|drums|percussion|kit)\b/i.test(role.replace(/[_-]/g, ' ')) ? 'legacy_untyped_percussion' : 'pitched';

function normalize(source) {
 const c = source.composition;
 if (![1, 3].includes(c?.schemaVersion)) fail('This score realization accepts the saved legacy bar grid or canonical rational v3. No unsupported score was rewritten.');
 validateCompositionDocument(c, { sectionInstances: source.sectionInstances });
 if (c.schemaVersion === 3) return {
  title: c.title, parts: clone(c.parts), occurrences: clone(c.occurrences), voices: clone(c.voices), events: clone(c.events), harmony: clone(c.harmony),
  tempoMap: clone(c.tempoMap), meterMap: clone(c.meterMap), grooveMap: clone(c.grooveMap), durationBeats: clone(c.durationBeats), durationSeconds: clone(c.durationSeconds),
  lyrics: clone(c.lyrics), ending: clone(c.ending), lineage: c.events.map(event => ({ eventId: event.id, sourceEventId: event.id })),
  interpretationWarnings: []
 };
 const ticks = c.meter.numerator * 16 / c.meter.denominator;
 const occurrences = c.sections.map(section => ({ id: section.sectionInstanceId, name: section.name,
  startBeat: q((section.firstBar - 1) * ticks, 4), durationBeats: q(section.barCount * ticks, 4), purpose: section.purpose }));
 const parsed = readCompositionScoreEvents(c), parts = [], events = [], voices = [], lineage = [], warnings = [];
 for (const track of parsed) {
  const name = track.declaration.match(/\bname="([^"]*)"/)?.[1] || track.id;
  // Initial draft authoring retained these exact motif/track bindings. Other
  // legacy scores keep their declared voice label; an instrument is not guessed.
  const roles = [...new Set(c.sections.flatMap((_section, index) => c.motifs.filter(m => m.id === `s${index + 1}_${track.id}`.replace(/[^a-z0-9_]/g, '_').slice(0, 64)).map(m => m.role)))];
  if (roles.length > 1) fail(`Legacy voice ${track.id} has conflicting role bindings; resolve its role without discarding events.`);
  const role = roles[0] || (track.id === 'harmony' ? 'harmony' : name);
  const kind = kindFromRole(role), partId = track.id;
  const roleDetails = c.roles.filter(item => item.name.trim().toLowerCase() === role.trim().toLowerCase());
  if (roleDetails.length > 1) fail(`Legacy voice ${track.id} has ambiguous role directions; resolve them without discarding a direction.`);
  parts.push({ id: partId, name, role, kind, required: true, ...(roleDetails[0] ? { behavior: roleDetails[0].behavior, sourceRoleState: roleDetails[0].state } : {}), roleProvenance: roles.length ? 'exact_initial_draft_motif_binding' : 'legacy_voice_label',
   ...(track.id === 'harmony' ? { representation: 'legacy_harmony_voicing_staff' } : {}),
   ...(kind === 'legacy_untyped_percussion' ? { unresolvedControl: 'pitched_legacy_events_are_not_declared_percussion_hits' } : {}) });
  if (kind === 'legacy_untyped_percussion') warnings.push(`${name}: legacy pitched events have no declared drum-hit mapping. They remain unchanged and cannot be claimed as conditioned percussion.`);
  for (const occurrence of occurrences) voices.push({ id: `${occurrence.id}:${partId}`, partId, occurrenceId: occurrence.id, kind });
  for (const event of track.events) {
   const section = c.sections.find(item => event.bar >= item.firstBar && event.bar < item.firstBar + item.barCount);
   if (!section) fail('A legacy score event has no exact section owner.');
   const normalized = { id: event.id, partId, voiceId: `${section.sectionInstanceId}:${partId}`, occurrenceId: section.sectionInstanceId,
    startBeat: q((event.bar - 1) * ticks + event.start16th, 4), durationBeats: q(event.duration16ths, 4), kind: event.kind,
    ...(event.kind === 'note' ? { midi: event.midi } : {}), ...(event.kind === 'chord' ? { pitchesMidi: clone(event.midis) } : {}),
    ...(event.tieGroupId ? { tieGroupId: event.tieGroupId } : {}) };
   events.push(normalized); lineage.push({ eventId: event.id, sourceTrackId: track.id, bar: event.bar, tokenIndex: event.tokenIndex, token: event.token,
    sourceKind: event.kind, sourceStart16th: event.start16th, sourceDuration16ths: event.duration16ths });
  }
 }
 events.sort((a, b) => a.startBeat.n * b.startBeat.d - b.startBeat.n * a.startBeat.d || a.id.localeCompare(b.id));
 const harmony = c.harmony.flatMap((event, index) => Array.from({ length: event.barCount }, (_, offset) => {
  const bar = event.firstBar + offset, section = c.sections.find(item => bar >= item.firstBar && bar < item.firstBar + item.barCount);
  return { id: `legacy:harmony:${index + 1}:bar:${bar}`, occurrenceId: section.sectionInstanceId, symbol: event.symbol,
   startBeat: q((bar - 1) * ticks + (event.start16th ?? 0), 4), durationBeats: q(event.duration16ths ?? ticks, 4),
   ...(event.bassMidi === undefined ? {} : { bassMidi: event.bassMidi }), ...(event.voicingMidi === undefined ? {} : { voicingMidi: clone(event.voicingMidi) }), role: event.role };
 }));
 return { title: c.score.title, key: c.key, parts, occurrences, voices, events, harmony,
  tempoMap: c.tempoMap.map(event => ({ atBeat: q((event.bar - 1) * ticks, 4), bpm: event.bpm })),
  meterMap: [{ atBeat: q(0), numerator: c.meter.numerator, denominator: c.meter.denominator }], grooveMap: [],
  durationBeats: q(c.barCount * ticks, 4), durationSeconds: rational(c.durationSeconds), lyrics: [],
  ending: { occurrenceId: occurrences.at(-1).id, intent: c.sections.at(-1).purpose, evidence: 'legacy_section_purpose_only' },
  lineage, interpretationWarnings: warnings };
}

/** A derived view, never a new canonical Song or fabricated reviewed v3 Plan.
 * The original score is retained verbatim. Legacy event coordinates and every
 * omitted/non-native part remain inspectable under their original source hash. */
function draftComposition(entry) {
 const checked = validateCompositionDraftEntry(entry);
 if (checked.draftAuthority.scope.kind !== 'occurrence_parts') fail('Only an exactly scoped authored unit can become a standalone draft audition.');
 const selected = compileScopedCompositionPlan({ planDocument: checked.sourcePlanDocument, scope: checked.draftAuthority.scope });
 return assembleCompositionV3({ planDocument: selected.planDocument, planRevisionId: checked.sourcePlanRevisionId,
  planSha256: selected.scopeProof.derivedPlanSha256, runId: checked.runId, referenceSetSha256: checked.draftAuthority.referenceSetSha256,
  draftAuthority: checked.draftAuthority, planningReceipt: checked.planningReceipt, units: checked.units, reviewState: 'draft' });
}
function normalizedView(source) {
 if (source.draftEntry) {
  if (source.kind !== 'scoped_draft_material' || stableJson(source.composition) !== stableJson(draftComposition(source.draftEntry))) fail('The draft audition differs from its saved exact partial material.');
 } else if (source.kind && source.kind !== 'canonical_composition') fail('Unsupported score source identity.');
 const timeline = normalize(source);
 return source.selection ? scopeScoreRealizationTimeline(timeline, source.selection) : { timeline, scopeProof: null };
}
/** A scoped view retains the complete source and its exact parent identity.
 * It is never persisted as a replacement full Song composition. */
export function createScoreRealizationSnapshot(document, { occurrenceId = null, partIds = [], draftEntryId = null } = {}) {
 let composition = document.composition, draftEntry = null;
 if (draftEntryId) {
  draftEntry = document.compositionDraftMaterial?.entries?.find(entry => entry.id.toLowerCase() === draftEntryId.toLowerCase());
  if (!draftEntry) fail('The selected partial musical draft is not in this saved Song.');
  composition = draftComposition(draftEntry);
 }
 const source = { documentSha256: hash(document), composition: clone(composition), sectionInstances: clone(document.sectionInstances ?? []),
  ...(draftEntry ? { kind: 'scoped_draft_material', draftEntry: clone(draftEntry) } : {}),
  ...(occurrenceId ? { selection: { occurrenceId, partIds: clone(partIds) } } : {}) };
 const view = normalizedView(source);
 const value = { version: SCORE_REALIZATION_SNAPSHOT_VERSION, source, sourceCompositionSha256: hash(source.composition), timeline: view.timeline,
  ...(view.scopeProof ? { scopeProof: view.scopeProof } : {}),
  ...(draftEntry ? { sourceMaterialSha256: draftEntry.materialSha256, fullComposition: false } : {}) };
 return { ...value, snapshotSha256: hash(value) };
}
export function validateScoreRealizationSnapshot(snapshot) {
 if (snapshot?.version !== SCORE_REALIZATION_SNAPSHOT_VERSION || !/^[a-f0-9]{64}$/.test(snapshot.source?.documentSha256 ?? '')
  || snapshot.sourceCompositionSha256 !== hash(snapshot.source.composition)) fail('The realization snapshot lost its exact saved score identity.');
 const { snapshotSha256, ...value } = snapshot, view = normalizedView(snapshot.source);
 if (snapshotSha256 !== hash(value) || stableJson(snapshot.timeline) !== stableJson(view.timeline)
  || stableJson(snapshot.scopeProof ?? null) !== stableJson(view.scopeProof)
  || (snapshot.source.draftEntry && (snapshot.sourceMaterialSha256 !== snapshot.source.draftEntry.materialSha256 || snapshot.fullComposition !== false))) fail('The realization snapshot differs from its unchanged saved score or exact scope.');
 return snapshot.timeline;
}
