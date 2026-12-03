import { arrangementClipDurationFrames } from './arrangement.mjs';
import { compositionSourcePlan } from './composition-authority.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { createScoreRealizationSnapshot } from './score-realization-snapshot.mjs';
import { compileScoreRealizationCoverage } from './score-realization-coverage.mjs';
import { renderNativeRealizationAbc } from './composition-native-song-abc.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import { NATIVE_SONG_STYLE_POLICY, stylePolicyLimit } from './request-style-policy.mjs';

const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'conversation_score_projection_unavailable', message); };
const text = (value, max, label) => {
 if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(`Use bounded ${label}.`);
 return value;
};
const beat = value => `${value.n}/${value.d}`;
const compareBeat = (a, b) => { const difference = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d); return difference < 0n ? -1 : difference > 0n ? 1 : 0; };
function canonicalLyrics(timeline, selectedIds) {
 const spans = timeline.lyrics.flatMap(reference => reference.placements.filter(placement => selectedIds.includes(placement.partId)).map(placement => ({
  referenceId: reference.referenceId, sha256: reference.sha256, ...placement, text: reference.text.slice(placement.textStart, placement.textEnd)
 }))).sort((a, b) => compareBeat(a.startBeat, b.startBeat) || a.referenceId.localeCompare(b.referenceId) || a.textStart - b.textStart);
 return { text: spans.map(span => span.text).join('\n'), spans, joinPolicy: 'exact_selected_lyric_slices_in_timeline_order_joined_by_newline' };
}

/** One actual native-conditioned generation from an exact derived view of the
 * shared score. The server owns coverage and fresh-draft authority; a planner
 * cannot call a dropped part optional. No source rewrite, stem job or Keep. */
export function compileConversationScoreRecording({ raw, action, song, revision, request, audioContext, scoreRealizationContext = null }) {
 if (raw.sourceAssetId !== null || raw.sourceRegionId !== null || raw.targetAbc !== null || raw.contextReferenceId !== null) fail('Canonical score generation reads the Song’s actual notes. It cannot accept a waveform source or substituted ABC.');
 if (raw.targetTempoBpm !== null || (raw.pitchSemitones ?? 0) !== 0) fail('Apply the requested tempo or pitch transformation to the canonical score through its explicit musical edit before rendering. This score action cannot silently discard transform controls.');
 if (!Array.isArray(raw.mixEdits) || raw.mixEdits.length) fail('Keep mix edits in their separate explicit document stage.');
 if (typeof raw.instrumental !== 'boolean') fail('Choose instrumental or vocal recording explicitly.');
 let snapshot, selection, native;
 try {
  const draftEntry = action.planScope
   ? revision.document.compositionDraftMaterial?.entries?.find(entry => entry.id.toLowerCase() === String(scoreRealizationContext?.delegatedAuthority?.actionId ?? '').toLowerCase())
   : null;
  if (action.planScope && !revision.document.composition && !draftEntry) fail('Choose the exact saved partial material for this section audition; no missing notes were invented.');
  snapshot = createScoreRealizationSnapshot(revision.document, action.planScope ? {
   occurrenceId: action.planScope.occurrenceId, partIds: [], ...(draftEntry ? { draftEntryId: draftEntry.id } : {})
  } : {});
  selection = compileScoreRealizationCoverage({ document: revision.document, snapshot, raw, request, baseRevisionId: revision.id, scoreRealizationContext });
  const harmony = snapshot.timeline.harmony.length ? { mode: 'canonical', eventIds: snapshot.timeline.harmony.map(event => event.id) } : { mode: 'none', eventIds: [] };
  native = renderNativeRealizationAbc(snapshot, selection.coverage.selectedPartIds, harmony, selection.authoredVoiceProjections);
  const checked = validateNativeYue2Abc(native.text);
  if (checked.status !== 'validated') fail(`The exact score is outside the installed native notation contract: ${checked.reason}`);
 } catch (error) { if (error.code === 'conversation_score_projection_unavailable') throw error; fail(error.message); }
 const { timeline } = snapshot, { selected, whole, coverage } = selection;
 const extension = snapshot.source.composition.provenance?.extensionProof;
 const verifiedExtension = coverage.authority?.kind === 'same_request_delegated_canonical_draft'
  && extension?.authorOccurrenceIds?.includes(action.planScope?.occurrenceId);
 if (['audio_asset', 'audio_region'].includes(audioContext.selectedContext?.kind) && !verifiedExtension) fail('The current selection is a recording. Use its source-aware action; this score interpretation cannot silently stand in for waveform-conditioned work.');
 const arrangement = revision.document.arrangement;
 const separateSection = action.planScope && arrangement && !arrangement.clips.some(clip => {
  const start = clip.timelineStartFrame / arrangement.renderSampleRateHz;
  const end = (clip.timelineStartFrame + arrangementClipDurationFrames(clip, arrangement.renderSampleRateHz)) / arrangement.renderSampleRateHz;
  return start < action.planScope.startSeconds + action.planScope.durationSeconds && end > action.planScope.startSeconds;
 });
 const newWrittenPart = verifiedExtension && extension.scope.kind === 'add_occurrence_parts'
  && coverage.selectedPartIds.every(id => extension.authorPartIds.includes(id));
 if (audioContext.arrangement?.clips?.length && /\b(add|layer|accompan|alongside|with the|on top|over the)\b/i.test(request.message)
  && !(verifiedExtension && extension.scope.kind === 'append_occurrence' && separateSection) && !newWrittenPart) fail('Accompaniment to a kept recording needs its source-aware contextual action; a score attachment alone does not establish that context.');

 const durationSeconds = timeline.durationSeconds.n / timeline.durationSeconds.d;
 if (!Number.isFinite(durationSeconds) || durationSeconds < 4 || durationSeconds > 300) fail('The actual score duration must be between 4 and 300 seconds for this generation path.');
 if (raw.durationSeconds !== null && (!Number.isFinite(raw.durationSeconds) || Math.abs(raw.durationSeconds - durationSeconds) > 1)) fail('The requested duration differs from the actual score. Edit its timing first; no new score extent was inferred.');
 if (raw.instrumental && selected.some(part => part.kind === 'vocal') || !raw.instrumental && !selected.some(part => part.kind === 'vocal')) fail('The selected native melodies do not match the requested instrumental or vocal performance.');
 const scoreLyrics = canonicalLyrics(timeline, coverage.selectedPartIds);
 const originalSupplied = request.materials?.lyrics || revision.document.conversationDraft?.materials?.lyrics || '';
 if (action.planScope && originalSupplied.trim() && !snapshot.source.composition.lyrics.some(reference => reference.text === originalSupplied)) fail('The supplied lyric text differs from this saved section’s source. Save the requested lyric edit before performing it.');
 const supplied = action.planScope ? '' : originalSupplied;
 if (raw.instrumental && supplied.trim() && !/\b(instrumental|without vocals|no vocals|riff|guitar|drums|bass)\b/i.test(request.message)) fail('Saved lyrics are present. Preserve their vocal purpose or explicitly choose an instrumental part.');
 if (!raw.instrumental && supplied.trim() && scoreLyrics.text.trim() && supplied !== scoreLyrics.text) fail('The supplied words differ from the scored lyric slices. Resolve that source conflict before performing them.');
 const retainedLyrics = supplied.trim() ? supplied : scoreLyrics.text.trim() ? scoreLyrics.text : null;
 if (!raw.instrumental && retainedLyrics !== null && raw.lyrics !== null && raw.lyrics !== retainedLyrics) fail('The proposed words differ from the exact saved lyrics. Save a requested lyric edit before performing it.');
 const lyrics = raw.instrumental ? '[Instrumental]' : text(retainedLyrics ?? raw.lyrics, 40000, 'lyric text');
 const lyricEvidence = { source: raw.instrumental ? 'instrumental' : supplied.trim() ? 'saved_user_materials' : scoreLyrics.text.trim() ? 'canonical_lyric_slices' : 'producer_proposed_lyric_text',
  sha256: sha256Hex(lyrics), ...(scoreLyrics.spans.length ? { spans: scoreLyrics.spans, joinPolicy: scoreLyrics.joinPolicy } : {}), exactAcousticDeliveryVerified: false };
 const initialTempo = timeline.tempoMap[0].bpm;
 if (raw.tempoBpm !== null && raw.tempoBpm !== initialTempo) fail('The requested tempo differs from the scored tempo. Apply the musical timing change before rendering.');
 const roster = (whole ? timeline.parts : selected).filter(part => part.representation !== 'legacy_harmony_voicing_staff');
 const delegatedDirection = coverage.authority?.kind === 'explicit_source_derived_alternative' || coverage.authority?.kind === 'same_request_delegated_canonical_draft'
  && raw.style === (compositionSourcePlan(snapshot.source.composition).musicalPlan ?? compositionSourcePlan(snapshot.source.composition)).style;
 const style = [text(raw.style, delegatedDirection ? stylePolicyLimit(NATIVE_SONG_STYLE_POLICY) : 600, 'musical direction'),
  `Score tempo: ${initialTempo} BPM.${timeline.key ? ` Key: ${timeline.key}.` : ''}`,
  `Roster: ${roster.map(part => `${part.name} (${part.role})${part.behavior ? `: ${part.behavior}` : ''}`).join('; ')}.`,
  `Form: ${timeline.occurrences.map(occurrence => `${occurrence.name} at beat ${beat(occurrence.startBeat)} for ${beat(occurrence.durationBeats)}${occurrence.purpose ? `: ${occurrence.purpose}` : ''}${occurrence.transitionIntent ? `; transition: ${occurrence.transitionIntent}` : ''}`).join('; ')}.`,
  `Ending: ${timeline.ending.intent}.`,
  `Native melody: ${selected.map(part => part.name).join('; ')}; follow supplied chord symbols.`,
  raw.instrumental ? 'Instrumental, no vocals.' : 'Perform the supplied lyric text.'
 ].join('\n');
 // Preserve the entire compiled direction; do not silently trim a roster or a
 // required ending. Only this hash-bound server compiler uses the existing
 // native-song policy; raw client styles retain their original smaller bound.
 if (style.length > stylePolicyLimit(NATIVE_SONG_STYLE_POLICY)) fail('The complete scored roster, form and musical direction exceed the compiled native-song request bound. Shorten descriptive direction or use a supported smaller audition; no part or ending was dropped.');
 const maximumDurationSeconds = action.maximumDurationSeconds ?? raw.durationSeconds ?? durationSeconds;
 const generationId = stableUuid(`conversation-audio-generation:${action.id}`), idempotencyKey = `conversation-audio:${action.id}`;
 const body = { projectId: song.projectId, songId: song.id, clientGenerationId: generationId,
  request: { lyrics, seed: Number.parseInt(hash({ id: action.id }).slice(0, 8), 16), options: {
   style, cot: 'full', guidance_scale: 1.5, num_inference_steps: 32, abc: native.text,
   semantic_min_tokens: Math.max(0, Math.floor(maximumDurationSeconds * 25) - 25), semantic_max_tokens: Math.max(1, Math.floor(maximumDurationSeconds * 25))
  } } };
 const normalized = validateGenerationInput(body, idempotencyKey, { stylePolicy: NATIVE_SONG_STYLE_POLICY });
 const nativeIds = new Set(coverage.selectedPartIds), omitted = coverage.parts.filter(part => !nativeIds.has(part.partId));
 const publicCoverage = { version: coverage.version, mode: coverage.mode, sourceSchemaVersion: snapshot.source.composition.schemaVersion,
  ...(selection.authoredVoiceProjections ? { voiceSelection: selection.authoredVoiceProjections.map(item => ({ partId: item.partId, voiceIds: item.voiceIds, transmittedEventCount: item.eventIds.length, omittedEventCount: item.omittedEventIds.length, selectionSha256: item.sha256 })) } : {}),
  nativeParts: selected.map(part => ({ id: part.id, name: part.name, role: part.role })),
  otherParts: omitted.map(part => ({ id: part.partId, name: part.name, role: part.role, delivery: part.delivery, unsupportedWrittenControls: part.unsupportedWrittenControls })),
  harmonySymbolCount: timeline.harmony.length, nativeEventCount: coverage.parts.reduce((count, part) => count + part.transmittedEventIds.length, 0),
  otherWrittenEventCount: coverage.parts.reduce((count, part) => count + part.omittedEventIds.length, 0),
  fullScorePerformed: false, exactPerformanceEnforced: false, coherentSingleMix: true, waveformConsumed: false, independentStems: false,
  lyricSource: lyricEvidence.source, musicalAdherence: 'unreviewed',
  ...(action.planScope ? { occurrenceId: action.planScope.occurrenceId, scoreScopeSha256: snapshot.scopeProof.sha256, wholeSongPerformed: false } : {}),
  ...(snapshot.sourceMaterialSha256 ? { sourceMaterialSha256: snapshot.sourceMaterialSha256, authoredMaterialComplete: false } : {}) };
 const projection = { version: 'shared-score-to-native-yue2-realization-v1', status: 'ready', includedInRendererRequest: true,
  candidateAbcSha256: sha256Hex(native.text), selectedPartIds: coverage.selectedPartIds, selectedParts: publicCoverage.nativeParts,
  ...(native.authoredVoiceProjections ? { authoredVoiceProjections: native.authoredVoiceProjections } : {}),
  ...(coverage.identityGrooveProjection ? { identityGrooveProjection: coverage.identityGrooveProjection } : {}),
  nativeCompatibility: native.nativeCompatibility, eventLineage: native.lineage, harmonyLineage: native.harmonyLineage,
  sourceCompositionSha256: snapshot.sourceCompositionSha256, coverageSha256: coverage.coverageSha256 };
 const result = { ...action, kind: 'generate_score_recording', durationSeconds, maximumDurationSeconds, instrumental: raw.instrumental,
  tempoBpm: initialTempo, lyrics: raw.instrumental ? null : lyrics, scoreCoverage: publicCoverage,
  input: { type: 'generation', body, idempotencyKey, generationId, requestStylePolicy: NATIVE_SONG_STYLE_POLICY, requestSha256: normalized.requestHash,
   compositionProjection: projection, compiledCompositionSha256: snapshot.sourceCompositionSha256,
   scoreRealizationSnapshot: snapshot, scoreRealizationCoverage: coverage, lyricEvidence },
  realizationContext: { consumes: 'canonical_native_melody_harmony_and_full_roster_direction', sourceCompositionSha256: snapshot.sourceCompositionSha256,
   snapshotSha256: snapshot.snapshotSha256, coverageSha256: coverage.coverageSha256, selectedPartIds: coverage.selectedPartIds,
   nativeUnencodedPartIds: omitted.map(part => part.partId), abcSha256: sha256Hex(native.text), waveformConsumed: false, exactScoreEnforced: false },
  limitations: [
   ...(newWrittenPart ? ['This auditions the new written part through its actual notation and saved harmony. It does not consume the existing recording, verify isolation, or promise waveform-matched accompaniment.'] : []),
   ...(action.planScope ? ['Only the selected saved section is supplied as notation. Other sections, sources and recordings remain unchanged; the parent Song ending is not claimed as performed.'] : []),
   `Authored melody for ${selected.map(part => part.name).join(', ')} and ${timeline.harmony.length} exact chord-symbol spans are sent as native conditioning. The generated sound remains unreviewed.`,
   ...(coverage.mode === 'delegated_full_mix_partial_conditioning' ? ['This is one new full-mix interpretation of the same unapproved musical draft. Other roster parts are generated arrangement choices; their written note/hit patterns are not executed by this native adapter.'] : []),
   ...(omitted.length ? [`Written events outside native melody conditioning remain saved: ${omitted.map(part => `${part.name} (${part.delivery})`).join('; ')}.`] : []),
   ...(selection.authoredVoiceProjections ?? []).filter(item => item.omittedEventIds.length).map(item => `Only the already-authored leading voice of ${selected.find(part => part.id === item.partId).name} is transmitted: ${item.eventIds.length} source events. Its ${item.omittedEventIds.length} other written events remain saved and are not native note input; no chord member was extracted.`),
   ...(coverage.identityGrooveProjection || snapshot.scopeProof?.identityGrooveProjection ? ['The saved groove has exactly equal long/short ratios. Its identity timing map is omitted from native notation with an exact source receipt; no onset or duration changes.'] : []),
   ...snapshot.timeline.interpretationWarnings,
   'Exact voicings, dynamics, drum hits, lyric-to-note delivery, instrument isolation and detailed articulation are not enforced. The complete original score and every part remain unchanged.',
   'This candidate does not consume a source waveform, replace any accepted recording, or start separation. Duration handling retains the original decoder output and separately receipts any bounded derivative.'
  ] };
 result.contentSha256 = hash(result);
 return result;
}
