import { authoredLeadingVoiceProjection, identityGrooveProjection } from './native-score-projection.mjs';
import { compositionSourcePlan, validateDelegatedCompositionAuthority, validateDelegatedPlanningReceipt } from './composition-authority.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateScoreRealizationSnapshot } from './score-realization-snapshot.mjs';
import { assertVocalPerformanceAdmission } from './vocal-alignment.mjs';
import { selectReinterpretationDraft } from './composition-reinterpretation-draft.mjs';

export const SCORE_REALIZATION_COVERAGE_VERSION = 'native-score-control-coverage-v1';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'conversation_score_projection_unavailable', message); };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const cmp = (a, b) => { const d = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d); return d < 0n ? -1 : d > 0n ? 1 : 0; };
const end = event => ({ n: BigInt(event.startBeat.n) * BigInt(event.durationBeats.d) + BigInt(event.durationBeats.n) * BigInt(event.startBeat.d), d: BigInt(event.startBeat.d) * BigInt(event.durationBeats.d) });
const wholeRoles = new Set(['song', 'whole song', 'full song', 'complete song']);

function freshDraftEvidence(context, snapshot, baseRevisionId) {
 if (!context) return null;
 const before = context.sourceDocument, operations = context.operations;
 if (!before || before.schemaVersion !== 1 || before.composition || before.notes !== '' || before.sectionInstances?.length !== 0 || before.sectionDefinitions?.length !== 0
  || Object.keys(before).some(key => !['schemaVersion', 'notes', 'sectionDefinitions', 'sectionInstances'].includes(key))) return null;
 if (!Array.isArray(operations) || operations.length !== 1) return null;
 const operation = operations[0];
 if (operation.type !== 'draft_song_composition' || operation.disposition !== 'proposal_open' || operation.baseDocumentSha256 !== hash(before)
  || operation.compositionSha256 !== snapshot.sourceCompositionSha256 || !same(operation.basePlanRevisionId, baseRevisionId)
  || !/^[0-9a-f-]{36}$/i.test(context.requestMessageId ?? '')) return null;
 return { kind: 'same_request_unapproved_initial_composition', requestMessageId: context.requestMessageId,
  originalDocumentSha256: hash(before), compositionSha256: snapshot.sourceCompositionSha256, compiledOperationSha256: hash(operation) };
}
function delegatedDraftEvidence(context, snapshot, baseRevisionId) {
 if (!context?.delegatedAuthority) return null;
 const authority = validateDelegatedCompositionAuthority(context.delegatedAuthority), transition = context.materialTransition;
 const provenance = snapshot.source.composition?.provenance;
 validateDelegatedPlanningReceipt(context.planningReceipt);
 if (!provenance?.draftAuthority || stableJson(provenance.draftAuthority) !== stableJson(authority)
  || stableJson(provenance.planningReceipt) !== stableJson(context.planningReceipt)
  || hash(context.sourceDocument) !== authority.baseDocumentSha256
  || transition?.version !== 'delegated-composition-checkpoint-v1'
  || !same(transition.actionId, authority.actionId) || transition.authoritySha256 !== authority.authoritySha256
  || !same(transition.originalBaseRevisionId, authority.baseRevisionId)
  || transition.originalBaseDocumentSha256 !== authority.baseDocumentSha256
  || !same(transition.publishedRevisionId, baseRevisionId)
  || transition.publishedDocumentSha256 !== snapshot.source.documentSha256
  || !/^[a-f0-9]{64}$/.test(transition.materialSha256 ?? '')
  || typeof transition.publicationId !== 'string' || !transition.publicationId) fail('The delegated interpretation lost its exact owner request, saved material checkpoint or source identity.');
 return { kind: 'same_request_delegated_canonical_draft', requestMessageId: authority.requestMessageId,
  authoritySha256: authority.authoritySha256, originalDocumentSha256: authority.baseDocumentSha256,
  compositionSha256: snapshot.sourceCompositionSha256, materialSha256: transition.materialSha256,
  publishedRevisionId: transition.publishedRevisionId, publicationId: transition.publicationId };
}
function reinterpretationDraftEvidence(context, snapshot, baseRevisionId) {
 const source = context?.reinterpretation;
 if (!source) return null;
 if (!same(source.parentRevisionId, baseRevisionId)) fail('The selected alternative belongs to another Song checkpoint.');
 const selected = selectReinterpretationDraft(source.parentDocument, source.selection);
 if (hash(selected.document) !== snapshot.source.documentSha256
  || hash(selected.document.composition) !== snapshot.sourceCompositionSha256
  || selected.draftAuthority.songId.toLowerCase() !== source.songId?.toLowerCase()) fail('The selected alternative generation view changed.');
 return { kind: 'explicit_source_derived_alternative', draftId: selected.draftId, materialSha256: selected.materialSha256,
  authoritySha256: selected.draftAuthority.authoritySha256, parentDocumentSha256: hash(source.parentDocument),
  sourceTranscriptionSha256: hash(selected.sourceTranscription), compositionSha256: snapshot.sourceCompositionSha256 };
}
function eligible(timeline, part) {
 if (!['pitched', 'vocal'].includes(part.kind) || part.representation === 'legacy_harmony_voicing_staff') return false;
 const events = timeline.events.filter(event => event.partId === part.id).sort((a, b) => cmp(a.startBeat, b.startBeat));
 let previous = null;
 for (const event of events) {
  if (!['note', 'rest'].includes(event.kind) || previous && cmp(event.startBeat, end(previous)) < 0) return false;
  previous = event;
 }
 return events.some(event => event.kind === 'note');
}
function fixedRequestControl(request, retainedExtension = false) {
 // Deliberately conservative admission, not a claimed complete language parser.
 // Exact lyric bytes are handled separately; their text may contain these words.
 const lyrics = request.materials?.lyrics;
 let message = `${request.message ?? ''}\n${request.materials?.referenceNotes ?? ''}`;
 if (typeof lyrics === 'string' && lyrics) message = message.split(lyrics).join('[supplied lyrics]');
 if (retainedExtension) message = message.replace(/\b(?:keep|preserve|leave)\s+(?:the\s+)?(?:existing|original|previous|old)\s+(?:notes?|recordings?|riff|parts?|music|audio|melody|score)(?:\s+(?:unchanged|exactly|as is|intact|alone))?/gi, '[retained source receipt]');
 const clauses = message.split(/[\n.!?;]/);
 return clauses.find(clause => {
  const lyricOnly = /\b(lyric|lyrics|words|text)\b/i.test(clause) && !/\b(note|notes|beat|rhythm|melod|bass|drum|chord|voic|pitch|timing|recording|audio|score|pattern|articulation)\w*\b/i.test(clause);
  return !lyricOnly && (/\b(exact|exactly|unchanged|fixed|locked|verbatim|note.for.note|beat.for.beat|do not change|don['’]t change|must match|preserve)\b/i.test(clause)
   || /\bkeep\b.{0,100}\b(notes?|pattern|line|rhythm|voicing|timing|melody|recording)\b/i.test(clause)
   || /\bleave\b.{0,100}\balone\b/i.test(clause)
   || /\b(kick|snare|hat|drums?)\b.{0,80}\b(on (?:every|each|beat|[1-9])|must|specified hits)\b/i.test(clause)
   || /\b(bass|guitar|piano|synth)\b.{0,80}\b(must play|these notes|written notes|specified voicing)\b/i.test(clause)
   || /\b(midi|velocity)\s*[:=]?\s*\d+\b/i.test(clause)
   || /\b(note|notes|bass|guitar|piano|synth|melody|pitch)\b/i.test(clause) && /\b[A-G](?:#|b)?[0-9]\b/i.test(clause));
 }) ?? null;
}
function assertRequiredControls(document, selectedIds, request, whole, occurrenceId = null, retainedExtension = false) {
 const fixed = fixedRequestControl(request, retainedExtension);
 if (fixed) fail('This request fixes musical or recording details that the native generator cannot enforce exactly. Those requirements remain saved; choose a supported exact operation or explicitly request a new interpretation before rendering.');
 if (document.performance?.partBindings?.some(binding => whole || selectedIds.includes(binding.partId))) fail('This score has a pinned instrument performer. Native generative interpretation cannot silently replace that assignment.');
 for (const entry of document.protections?.entries ?? []) {
  if (occurrenceId && entry.scope?.occurrenceId && entry.scope.occurrenceId !== occurrenceId) continue;
  if (!whole && !selectedIds.includes(entry.scope?.partId)) continue;
  fail(`The requested score includes ${entry.class} protection. This generative candidate cannot attest that protected performance; use its exact supported path or save a separate explicit interpretation choice.`);
 }
 for (const entry of document.compositionConstraints ?? []) {
  if (occurrenceId && entry.occurrenceId && entry.occurrenceId !== occurrenceId) continue;
  if (entry.state !== 'open' && (whole || selectedIds.includes(entry.partId))) fail('A requested part has fixed musical constraints. This native generator cannot claim to enforce those constraints; they were not downgraded to descriptive text.');
 }
 if ((document.sectionDefinitions ?? []).some(section => section.preserveState && section.preserveState !== 'open')
  || (document.sectionInstances ?? []).some(section => section.preserveMelody)) fail('The saved Plan contains preserved musical material. Native interpretation cannot waive that preservation promise.');
 const sourcePlan = document.composition?.schemaVersion === 3 ? compositionSourcePlan(document.composition) : null;
 const plans = [document.musicalPlan, sourcePlan?.musicalPlan, sourcePlan].filter(Boolean);
 const relevantUse = use => !occurrenceId || !use.placements?.length || use.placements.some(placement => placement.occurrenceId === occurrenceId && (whole || selectedIds.includes(placement.partId)));
 if (plans.some(plan => plan.referenceUses?.some(use => use.exact && relevantUse(use)) || plan.protectedMaterial?.some(material => { const uses = plan.referenceUses?.filter(use => use.referenceId === material.referenceId) ?? []; return !uses.length || uses.some(relevantUse); }))) fail('Exact or protected reference material needs its supported preservation operation; it cannot become a generative direction silently.');
 try { assertVocalPerformanceAdmission(document, { adapter: 'yue2_native', partIds: selectedIds }); }
 catch (error) { fail(error.message); }
}

/** Native coverage is owned by server code, never by a planner's assertion that
 * an omitted requirement is optional. Only a verified same-request initial
 * draft can use the delegated full-mix interpretation in this increment. */
export function compileScoreRealizationCoverage({ document, snapshot, raw, request, baseRevisionId, scoreRealizationContext = null }) {
 const timeline = validateScoreRealizationSnapshot(snapshot), whole = wholeRoles.has(raw.requestedRole.trim().toLowerCase());
 const fresh = reinterpretationDraftEvidence(scoreRealizationContext, snapshot, baseRevisionId)
  ?? freshDraftEvidence(scoreRealizationContext, snapshot, baseRevisionId) ?? delegatedDraftEvidence(scoreRealizationContext, snapshot, baseRevisionId);
 const eligibleParts = timeline.parts.filter(part => eligible(timeline, part));
 let selected, mode, authoredVoiceProjections;
 if (!whole) {
  const role = raw.requestedRole.trim().toLowerCase();
  selected = timeline.parts.filter(part => [part.id, part.name, part.role].some(value => value?.toLowerCase() === role));
  if (selected.length !== 1 || !eligibleParts.includes(selected[0])) fail('Choose one unambiguous authored monophonic melody. Chords, percussion, overlaps and unresolved legacy drum mappings were not flattened.');
  mode = 'selected_authored_part';
 } else if (fresh) {
  const vocal = timeline.parts.filter(part => part.kind === 'vocal');
  const instrumental = timeline.parts.filter(part => part.kind === 'pitched' && part.representation !== 'legacy_harmony_voicing_staff').map((part, index) => ({ part, index,
   priority: /\bprimary\b/i.test(`${part.name} ${part.role}`) ? 0 : /\b(hook|lead|theme|melody)\b/i.test(`${part.name} ${part.role}`.replace(/[_-]/g, ' ')) ? 1 : /\bbass\b/i.test(`${part.name} ${part.role}`.replace(/[_-]/g, ' ')) ? 3 : 2 }))
   .sort((a, b) => a.priority - b.priority || a.index - b.index);
  selected = [...(!raw.instrumental && vocal.length ? [vocal[0]] : []), ...(instrumental.length ? [instrumental[0].part] : [])];
  authoredVoiceProjections = selected.map(part => authoredLeadingVoiceProjection(timeline, part.id));
  if (authoredVoiceProjections.some(item => !item)) fail('The primary authored melody contains chord attacks or overlapping notes that this app’s currently qualified native input path does not yet support or verify faithfully. The complete written score is retained. No bass substitute, extracted chord member, rewritten note or silent harmony omission was used.');
  if (!selected.length) fail('The new draft has no native-compatible authored melody. Its chords and other parts are retained; no substitute melody was invented.');
  if (raw.instrumental && timeline.parts.some(part => part.kind === 'vocal')) fail('The authored draft contains vocals but the requested audio is instrumental. Resolve that musical contradiction rather than discard a part.');
  mode = 'delegated_full_mix_partial_conditioning';
 } else {
  selected = [...timeline.parts]; mode = 'complete_native_melodies';
  if (selected.length > 2 || selected.some(part => !eligibleParts.includes(part))
   || new Set(selected.map(part => part.kind)).size !== selected.length) fail('This saved whole score exceeds the native melody contract. Its required parts were retained: request a supported part audition or explicitly develop a separate interpretation; no whole score was reduced.');
 }
 const selectedIds = selected.map(part => part.id);
 assertRequiredControls(document, selectedIds, request, whole, snapshot.source.selection?.occurrenceId ?? null,
  fresh?.kind === 'explicit_source_derived_alternative' || fresh?.kind === 'same_request_delegated_canonical_draft' && Boolean(snapshot.source.composition.provenance?.extensionProof));
 if (timeline.tempoMap.length !== 1) fail('This score contains tempo changes. The native route only encodes the initial tempo; no later timing decision was discarded.');
 const identityGroove = identityGrooveProjection(timeline.grooveMap);
 if (timeline.grooveMap?.length && !identityGroove) fail('This score contains an authored groove map. Exact groove timing is not connected to this native route; no straight-grid substitute was generated.');
 const parts = timeline.parts.map(part => {
  const events = timeline.events.filter(event => event.partId === part.id), native = selectedIds.includes(part.id), eventIds = new Set(events.map(event => event.id));
  const voiceProjection = authoredVoiceProjections?.find(item => item.partId === part.id);
  const transmittedEventIds = native ? voiceProjection?.eventIds ?? events.map(event => event.id) : [];
  return { partId: part.id, name: part.name, role: part.role, sourceKind: part.kind, eventIds: events.map(event => event.id),
   transmittedEventIds, omittedEventIds: events.filter(event => !transmittedEventIds.includes(event.id)).map(event => event.id),
   delivery: native ? 'native_melody_conditioning' : whole ? part.representation === 'legacy_harmony_voicing_staff' ? 'native_chord_symbols_only' : 'generative_arrangement_direction' : 'outside_requested_part',
   noteEventsTransmitted: native, allPartEventsTransmitted: native && transmittedEventIds.length === events.length, exactPerformanceEnforced: false,
   unsupportedWrittenControls: [...(!native ? ['authored_pitches_or_hits', 'authored_onsets_and_durations'] : []),
    ...(events.some(event => event.velocity !== undefined) ? ['velocity'] : []),
    ...(timeline.lineage.some(item => eventIds.has(item.eventId) && /^\./.test(item.token ?? '')) ? ['legacy_articulation_decoration'] : []), ...(events.some(event => event.kind === 'chord') ? ['exact_chord_voicing'] : []),
    ...(part.kind === 'legacy_untyped_percussion' ? ['undeclared_percussion_hit_identity'] : [])] };
 });
 const coverage = { version: SCORE_REALIZATION_COVERAGE_VERSION, mode, snapshotSha256: snapshot.snapshotSha256,
  sourceCompositionSha256: snapshot.sourceCompositionSha256, ownerRequestSha256: hash(request), authority: fresh,
  selectedPartIds: selectedIds, ...(authoredVoiceProjections ? { authoredVoiceProjections } : {}),
  ...(identityGroove ? { identityGrooveProjection: identityGroove } : {}),
  selectionPolicy: fresh ? 'primary_part_then_declared_leading_voice_without_substitute_part' : 'exact_requested_saved_part_set',
  parts, harmony: { delivery: timeline.harmony.length ? 'native_chord_symbols' : 'none_authored', eventIds: timeline.harmony.map(event => event.id),
   voicingMidiTransmitted: false, bassMidiTransmitted: false },
  lyrics: { delivery: raw.instrumental ? 'instrumental' : 'exact_phrase_text_conditioning', acousticDictionEnforced: false },
  sourceWaveformConsumed: false, independentStemsProduced: false, originalDocumentModified: false, musicalAdherence: 'unreviewed',
  limitations: ['Native melody and harmony are conditioning, not guaranteed acoustic execution.', 'Other authored parts remain complete in the Song; their written events are not transmitted as native note lanes.',
   'No waveform conditioning, precise lyric-to-note alignment, instrument isolation or complete-score performance is claimed.'] };
 return { selected, whole, authoredVoiceProjections, coverage: { ...coverage, coverageSha256: hash(coverage) } };
}
