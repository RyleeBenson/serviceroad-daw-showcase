import { HttpError, rendererRequest, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { chooseRationalAlternative } from './rational-composition-alternatives.mjs';
import { projectNativeYue2Abc } from './composition-native-yue2-abc.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { assessRendererCapabilities } from './renderer-snapshot.mjs';

// Offline request preparation only: no repository, provider, jobs, clock or randomness.
const slots = ['A', 'B', 'C'];
const hash = value => sha256Hex(stableJson(value));
const invalid = (path, message) => { throw new HttpError(400, 'invalid_canonical_preview', `${path}: ${message}`); };
const conflict = (code, message) => { throw new HttpError(409, code, message); };
const sameUuid = (a, b) => requireUuid(a, 'source identity') === requireUuid(b, 'source identity');
const compare = (a, b) => {
  const delta = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
};
const gcd = (a, b) => b === 0n ? a : gcd(b, a % b);
const fraction = (n, d) => { const divisor = gcd(n, d); return { n: Number(n / divisor), d: Number(d / divisor) }; };
const subtract = (a, b) => fraction(BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d), BigInt(a.d) * BigInt(b.d));
const add = (a, b) => fraction(BigInt(a.n) * BigInt(b.d) + BigInt(b.n) * BigInt(a.d), BigInt(a.d) * BigInt(b.d));
function object(value, path, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  if (Object.keys(value).some(key => !keys.includes(key))) invalid(path, 'contains unsupported fields.');
  return value;
}
function id(value, path) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(value)) invalid(path, 'must be an exact canonical identifier.');
  return value;
}
function ids(value, path) {
  if (!Array.isArray(value) || value.length > 16384 || new Set(value).size !== value.length) invalid(path, 'must be a bounded array of unique canonical IDs.');
  return value.map((item, index) => id(item, `${path}[${index}]`)).sort();
}
function beat(value, path) {
  object(value, path, ['n', 'd']);
  if (!Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d) || value.n < 0 || value.d < 1) invalid(path, 'must be a nonnegative exact safe-integer fraction.');
  return fraction(BigInt(value.n), BigInt(value.d));
}
function number(value, path, min, max, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) invalid(path, `must be ${integer ? 'an integer' : 'a number'} in [${min}, ${max}].`);
  return value;
}

/** Client selects only saved material. No client score, lyric text, approval ID or ABC is accepted. */
export function validateCanonicalPreviewInput(value) {
  const body = object(value, 'body', ['version', 'intent', 'planRevisionId', 'compositionSha256', 'proposalId', 'occurrenceId', 'range', 'melody', 'harmony', 'purpose', 'settings', 'seeds']);
  if (body.version !== 1 || body.intent !== 'generated_interpretation_preview') invalid('intent/version', 'requires version 1 and generated_interpretation_preview.');
  if (typeof body.compositionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.compositionSha256)) invalid('compositionSha256', 'must be a lowercase full-composition SHA-256.');
  const range = object(body.range, 'range', ['startBeat', 'endBeat']);
  const startBeat = beat(range.startBeat, 'range.startBeat'), endBeat = beat(range.endBeat, 'range.endBeat');
  if (compare(startBeat, endBeat) >= 0) invalid('range', 'must have positive duration.');
  const melody = object(body.melody, 'melody', ['voiceId', 'eventIds']);
  const harmony = object(body.harmony, 'harmony', ['mode', 'eventIds', 'acknowledged']);
  if (!['canonical', 'none'].includes(harmony.mode) || harmony.acknowledged !== true) invalid('harmony', 'must explicitly acknowledge the canonical selection or omission with acknowledged: true.');
  const harmonyIds = ids(harmony.eventIds, 'harmony.eventIds');
  if ((harmony.mode === 'none' && harmonyIds.length) || (harmony.mode === 'canonical' && !harmonyIds.length)) invalid('harmony.eventIds', 'must match the explicit harmony mode.');
  if (!['vocal', 'instrumental'].includes(body.purpose)) invalid('purpose', 'must explicitly choose vocal or instrumental.');
  const settings = object(body.settings, 'settings', ['style', 'cot', 'guidance_scale', 'num_inference_steps', 'semantic_min_tokens', 'semantic_max_tokens']);
  if (typeof settings.style !== 'string' || !settings.style.trim() || settings.style.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(settings.style)) invalid('settings.style', 'must be 1–1000 characters of plain text.');
  if (!['melody', 'full'].includes(settings.cot)) invalid('settings.cot', 'must be melody or full for external ABC conditioning.');
  const normalizedSettings = {
    style: settings.style,
    cot: settings.cot,
    guidance_scale: number(settings.guidance_scale, 'settings.guidance_scale', 0, 20),
    num_inference_steps: number(settings.num_inference_steps, 'settings.num_inference_steps', 1, 128, true),
    semantic_min_tokens: number(settings.semantic_min_tokens, 'settings.semantic_min_tokens', 0, 1024, true),
    semantic_max_tokens: number(settings.semantic_max_tokens, 'settings.semantic_max_tokens', 0, 1024, true)
  };
  if (normalizedSettings.semantic_max_tokens < normalizedSettings.semantic_min_tokens) invalid('settings', 'semantic token bounds must be ordered.');
  const seeds = object(body.seeds, 'seeds', slots);
  return {
    version: 1, intent: body.intent, planRevisionId: requireUuid(body.planRevisionId, 'planRevisionId'),
    compositionSha256: body.compositionSha256, proposalId: requireUuid(body.proposalId, 'proposalId'),
    occurrenceId: id(body.occurrenceId, 'occurrenceId'), range: { startBeat, endBeat },
    melody: { voiceId: id(melody.voiceId, 'melody.voiceId'), eventIds: ids(melody.eventIds, 'melody.eventIds') },
    harmony: { mode: harmony.mode, eventIds: harmonyIds, acknowledged: true },
    purpose: body.purpose, settings: normalizedSettings,
    seeds: Object.fromEntries(slots.map(slot => [slot, number(seeds[slot], `seeds.${slot}`, 0, 0xffffffff, true)]))
  };
}

function lyricSelection(composition, input) {
  const findings = [], voice = composition.voices.find(item => item.id === input.melody.voiceId && item.occurrenceId === input.occurrenceId);
  const addFinding = (code, message) => findings.push({ code, message });
  const overlapping = composition.lyrics.flatMap(reference => reference.placements
    .filter(placement => placement.occurrenceId === input.occurrenceId && compare(placement.startBeat, input.range.endBeat) < 0 && compare(placement.endBeat, input.range.startBeat) > 0)
    .map(placement => ({ ...structuredClone(placement), referenceId: reference.referenceId, referenceSha256: reference.sha256, origin: reference.origin, exactText: reference.text.slice(placement.textStart, placement.textEnd) })))
    .sort((a, b) => compare(a.startBeat, b.startBeat) || a.referenceId.localeCompare(b.referenceId) || a.textStart - b.textStart);
  const placements = input.purpose === 'vocal' ? overlapping.filter(placement => placement.partId === voice?.partId) : [];
  const omittedPlacements = overlapping.filter(placement => !placements.includes(placement)).map(placement => ({ ...placement, reason: 'Unselected vocal part retained in the saved Song; not sung in this standalone audition.' }));
  if (placements.some(placement => compare(placement.startBeat, input.range.startBeat) < 0 || compare(placement.endBeat, input.range.endBeat) > 0)) addFinding('lyric_boundary_crossing', 'The selected range crosses a saved lyric placement. No words are clipped or guessed.');
  if (input.purpose === 'instrumental') {
    if (voice?.kind === 'vocal') addFinding('purpose_mismatch', 'Instrumental purpose requires a non-vocal selected melody.');
    return { lyrics: findings.length ? null : '[Instrumental]', placements, omittedPlacements, findings };
  }
  if (voice?.kind !== 'vocal') addFinding('purpose_mismatch', 'Vocal purpose requires an explicitly selected vocal melody voice.');
  for (let i = 1; i < placements.length; i++) if (compare(placements[i].startBeat, placements[i - 1].endBeat) < 0) addFinding('lyric_overlap', 'Concurrent lyric placements cannot be represented as one ordered lyric string.');
  const lyrics = placements.map(placement => placement.exactText).join('\n');
  if (!placements.length || placements.some(placement => !placement.exactText.trim()) || !lyrics.trim()) addFinding('lyrics_required', 'Vocal preview requires non-empty exact saved lyric slices in this range. No lyrics are invented.');
  if (lyrics === '[Instrumental]') addFinding('purpose_mismatch', 'The reserved [Instrumental] marker cannot be used as vocal lyrics.');
  if (lyrics.length > 40000) addFinding('lyrics_too_long', 'Exact saved lyric slices exceed the renderer request limit.');
  return { lyrics: findings.length ? null : lyrics, placements, omittedPlacements, findings };
}

// Compare what the native projection represents, not labels, IDs, seeds, or omitted velocity.
// Tied fragments are one attack; rest segmentation and grid spelling are not musical differences.
function effectiveMusic(composition, projection) {
  if (!projection.abc) return null;
  const eventById = new Map(composition.events.map(event => [event.id, event]));
  const notes = [];
  let previous = null;
  for (const segment of projection.lineage) {
    const event = eventById.get(segment.sourceEventId);
    if (event?.kind !== 'note') { previous = null; continue; }
    if (previous?.sourceEventId === event.id && previous.note.nativeVoice === segment.nativeVoice && compare(add(previous.note.startBeat, previous.note.durationBeats), segment.relativeStartBeat) === 0) {
      previous.note.durationBeats = add(previous.note.durationBeats, segment.durationBeats);
    } else {
      const note = { nativeVoice: segment.nativeVoice, midi: event.midi, startBeat: structuredClone(segment.relativeStartBeat), durationBeats: structuredClone(segment.durationBeats) };
      notes.push(note); previous = { sourceEventId: event.id, note };
    }
  }
  return {
    format: 'native-yue2-effective-music-v1',
    durationBeats: subtract(projection.source.range.endBeat, projection.source.range.startBeat),
    meter: projection.abc.match(/^M:(.+)$/m)[1], tempo: projection.abc.match(/^Q:(.+)$/m)[1], notes,
    harmony: projection.harmonyLineage.map(item => ({ nativeVoice: item.nativeVoice, symbol: item.symbol, startBeat: structuredClone(item.relativeStartBeat), durationBeats: structuredClone(item.durationBeats) }))
  };
}

function retainedIntent(document) {
  return {
    status: 'retained_unexecuted',
    performance: structuredClone(document.performance ?? null),
    partBindings: structuredClone(document.performance?.partBindings ?? []),
    arrangement: structuredClone(document.arrangement ?? null),
    protectedRecordings: (document.arrangement?.clips ?? []).filter(clip => clip.recordingProtection === 'exact_master_pcm' || clip.locks?.length || document.arrangement.tracks.find(track => sameUuid(track.id, clip.trackId))?.locks?.length)
      .map(clip => ({ clip: structuredClone(clip), track: structuredClone(document.arrangement.tracks.find(track => sameUuid(track.id, clip.trackId))) })),
    referenceUses: structuredClone(document.musicalPlan?.referenceUses ?? []),
    protectedMaterial: structuredClone(document.musicalPlan?.protectedMaterial ?? []),
    inspirations: structuredClone(document.inspirations ?? []),
    compositionConstraints: structuredClone(document.compositionConstraints ?? [])
  };
}

/** Source must be loaded by the server for this Song, never accepted from a request body.
 * Current saved revision is an admission binding. Composition sourcePlanRevisionId is
 * immutable approved-plan provenance and is passed unchanged to the existing projector.
 */
export function compileCanonicalPreview({ source, input: value, modelId = 'yue2-q4' }) {
  const input = validateCanonicalPreviewInput(value);
  if (!source?.currentRevision?.document || !source.proposal) conflict('canonical_preview_source_missing', 'Load the current saved Song revision and proposal before preparing a preview.');
  requireUuid(source.songId, 'source.songId'); requireUuid(source.projectId, 'source.projectId');
  const { currentRevision, proposal } = source, document = currentRevision.document;
  if (!sameUuid(proposal.songId, source.songId) || !sameUuid(proposal.id, input.proposalId)) conflict('canonical_preview_source_mismatch', 'The saved proposal must belong to this Song and match the selected proposal ID.');
  if (!sameUuid(currentRevision.id, input.planRevisionId) || !sameUuid(proposal.baseRevisionId, currentRevision.id)) conflict('canonical_preview_stale_source', 'The saved proposal and preview must target the current Song revision.');
  if (proposal.status !== 'proposed') conflict('canonical_preview_proposal_unavailable', 'Only a still-proposed saved alternative set can prepare a new preview.');
  if (stableJson(proposal.beforeDocument) !== stableJson(document) || stableJson(proposal.afterDocument) !== stableJson(document)) conflict('canonical_preview_source_mismatch', 'The proposal source snapshot differs from the exact current saved Song.');
  validateSongPlanDocument(document);
  if (document.composition?.schemaVersion !== 3 || hash(document.composition) !== input.compositionSha256) conflict('canonical_preview_stale_source', 'The preview must bind the exact current canonical v3 composition hash.');
  if (!Array.isArray(proposal.operations) || proposal.operations.length !== 1 || !proposal.operations[0] || proposal.operations[0].type !== 'rational_composition_alternatives') conflict('invalid_rational_alternatives', 'The saved proposal must contain exactly one atomic A/B/C alternative set.');
  const bundle = { beforeDocument: proposal.beforeDocument, afterDocument: proposal.afterDocument, operations: proposal.operations, baseRevisionId: proposal.baseRevisionId };
  // Always replay every sibling against the same unchanged base. Existing validation
  // checks each saved candidate hash, scope, musical locks and exact reference placements.
  const documents = slots.map(slot => chooseRationalAlternative({ ...bundle, slot }));
  for (const candidateDocument of documents) assertSongRevisionPreservation(document, candidateDocument);
  const operation = proposal.operations[0], voice = document.composition.voices.find(item => item.id === input.melody.voiceId && item.occurrenceId === input.occurrenceId);
  if (operation.occurrenceId !== input.occurrenceId || !voice || voice.partId !== operation.partId) conflict('canonical_preview_selection_mismatch', 'The selected melody must belong to the saved alternative set’s occurrence and part.');
  const selection = {
    songId: source.songId, projectId: source.projectId, planRevisionId: currentRevision.id,
    compositionSha256: input.compositionSha256, proposalId: proposal.id,
    proposalSha256: hash({ id: proposal.id, songId: proposal.songId, baseRevisionId: proposal.baseRevisionId, status: proposal.status, beforeDocument: proposal.beforeDocument, afterDocument: proposal.afterDocument, operations: proposal.operations }),
    compositionSourcePlanRevisionId: document.composition.sourcePlanRevisionId,
    occurrenceId: input.occurrenceId, range: structuredClone(input.range), melody: structuredClone(input.melody), harmony: structuredClone(input.harmony), purpose: input.purpose
  };
  const reviewSelectionSha256 = hash(selection);
  // Phrase candidates have server-derived event identities. Validate the owner's base
  // selection as-is, then derive candidate IDs from the same voice/range. Never reuse
  // deleted source IDs or accept client-authored candidate music.
  const candidateMelody = composition => ({voiceId:input.melody.voiceId,eventIds:composition.events.filter(event=>event.occurrenceId===input.occurrenceId&&event.voiceId===input.melody.voiceId&&compare(event.startBeat,input.range.endBeat)<0&&compare({n:BigInt(event.startBeat.n)*BigInt(event.durationBeats.d)+BigInt(event.durationBeats.n)*BigInt(event.startBeat.d),d:BigInt(event.startBeat.d)*BigInt(event.durationBeats.d)},input.range.startBeat)>0).map(event=>event.id).sort()});
  const project = (composition, melody=input.melody) => projectNativeYue2Abc({
    composition, planRevisionId: composition.sourcePlanRevisionId, compositionSha256: hash(composition),
    occurrenceId: input.occurrenceId, range: input.range, melody, purpose: input.purpose,
    // This is a derived selection reference, never a claim of authenticated approval.
    harmony: { mode: input.harmony.mode, eventIds: input.harmony.eventIds, approvalId: `selection-sha256:${reviewSelectionSha256}` }
  });
  const baseProjection = project(document.composition), baseEffectiveMusic = effectiveMusic(document.composition, baseProjection);
  const findings = [];
  if (!baseProjection.abc) findings.push(...baseProjection.unsupported.map(item => ({ ...item, slot: 'base' })));
  const candidates = documents.map((candidateDocument, index) => {
    const slot = slots[index], composition = candidateDocument.composition, projection = project(composition,operation.voiceId?candidateMelody(composition):input.melody), lyric = lyricSelection(composition, input);
    if (!projection.abc) findings.push(...projection.unsupported.map(item => ({ ...item, slot })));
    findings.push(...lyric.findings.map(item => ({ ...item, slot })));
    const musicalConditioning = effectiveMusic(composition, projection);
    const effectiveMusicalConditioningSha256 = musicalConditioning ? hash(musicalConditioning) : null;
    if (effectiveMusicalConditioningSha256 && baseEffectiveMusic && effectiveMusicalConditioningSha256 === hash(baseEffectiveMusic)) findings.push({ code: 'no_effective_musical_change', slot, message: 'This saved candidate changes no selected native musical conditioning. Omitted dynamics, unselected material and seed changes do not establish an alternative.' });
    return { slot, label: operation.variants.find(variant => variant.slot === slot).label, seed: input.seeds[slot], compositionSha256: hash(composition), projection, lyricSelection: { placements: lyric.placements, omittedPlacements: lyric.omittedPlacements, lyrics: lyric.lyrics }, effectiveMusicalConditioningSha256 };
  });
  for (let i = 0; i < candidates.length; i++) for (let j = i + 1; j < candidates.length; j++) {
    if (candidates[i].effectiveMusicalConditioningSha256 && candidates[i].effectiveMusicalConditioningSha256 === candidates[j].effectiveMusicalConditioningSha256) findings.push({ code: 'indistinct_musical_alternatives', slots: [candidates[i].slot, candidates[j].slot], message: 'Saved score differences do not survive native projection as distinct musical conditioning; labels, seeds and omitted controls cannot stand in for A/B/C.' });
  }
  const receipt = {
    format: 'service-road-canonical-preview-selection-v1', intent: input.intent, selection, reviewSelectionSha256,
    sourceDocumentSha256: hash(document), compositionProvenance: structuredClone(document.composition.provenance),
    savedIntent: retainedIntent(document),
    outputContract: { generatedInterpretation: true, exactScoreEnforcement: false, lyricTimingEnforcement: false, waveformConditioning: false, originalRecordingReuse: false, isolatedPartAudioGuaranteed: false, changesSavedSong: false, executesPartBindings: false },
    notice: 'Standalone generated interpretation preparation. Saved bindings, source placements and protected recordings remain unexecuted intent. No generated sound, exact score adherence, waveform preservation, or production readiness is established.'
  };
  const report = {
    format: 'service-road-canonical-preview-preflight-v1', status: findings.length ? 'blocked' : 'prepared_with_losses',
    intent: input.intent, productionReady: false, generatedAudioChecked: false, jobsCreated: 0,
    validation: { source: 'server_loaded_saved_proposal', upstreamHelperExecuted: false, nativeSerializerExecuted: false, generatedAudioChecked: false },
    receipt, baseProjection, candidates, findings,
    losses: [{ code: 'generated_interpretation_only', message: receipt.notice }, { code: 'lyric_timing_not_enforced', message: 'Exact selected lyric text is supplied separately; saved placement times remain sidecar evidence and are not enforced by the request.' }, ...candidates.flatMap(candidate => [...candidate.projection.omitted, ...candidate.projection.unsupported, ...candidate.lyricSelection.omittedPlacements.map(placement => ({ code: 'unselected_lyric_placement', ...placement }))].map(loss => ({ slot: candidate.slot, ...loss })))],
    preparedRequests: []
  };
  // Fail the comparison as a group: no partial requests can be mistaken for an admitted set.
  if (!findings.length) {
    for (const candidate of candidates) {
      const generationId = stableUuid(`canonical-preview-v1:${hash({ reviewSelectionSha256, modelId, settings: input.settings, seed: candidate.seed, slot: candidate.slot, compositionSha256: candidate.compositionSha256 })}`);
      const idempotencyKey = `canonical-preview-preflight:${generationId}`;
      const generationInput = validateGenerationInput({ projectId: source.projectId, songId: source.songId, clientGenerationId: generationId, request: { lyrics: candidate.lyricSelection.lyrics, seed: candidate.seed, options: { ...input.settings, abc: candidate.projection.abc } } }, idempotencyKey);
      const submittedRequest = rendererRequest(generationId, generationInput.request, modelId);
      Object.assign(candidate, {
        generationId, idempotencyKey, request: generationInput.request, requestHash: generationInput.requestHash,
        submittedRequest, submittedRequestSha256: submittedRequest.submitted_request_sha256, submittedAbcSha256: submittedRequest.submitted_abc_sha256,
        compiledRequestHash: hash({ compilerVersion: 'canonical-preview-v1', reviewSelectionSha256, compositionSha256: candidate.compositionSha256, modelId, request: generationInput.request }),
        rendererCapabilities: assessRendererCapabilities(generationInput.request)
      });
      report.preparedRequests.push(structuredClone(submittedRequest));
    }
  }
  report.reportSha256 = hash(report);
  return report;
}

/** Admission never reuses the provisional preflight generation IDs. Each durable
 * comparison owns three IDs, even if another comparison used identical inputs. */
export function bindCanonicalPreviewCandidates({ preparation, previewSetId, modelId = 'yue2-q4' }) {
  if (preparation?.status !== 'prepared_with_losses' || preparation.candidates?.length !== 3) conflict('canonical_preview_blocked', 'Resolve the native projection blockers before queuing A/B/C.');
  requireUuid(previewSetId, 'previewSetId');
  const selection = preparation.receipt.selection;
  return preparation.candidates.map(candidate => {
    const generationId = stableUuid(`${previewSetId}:generation:${candidate.slot}`);
    const idempotencyKey = `${previewSetId}:${candidate.slot}`;
    const generationInput = validateGenerationInput({ projectId: selection.projectId, songId: selection.songId, clientGenerationId: generationId, request: structuredClone(candidate.request) }, idempotencyKey);
    const submittedRequest = rendererRequest(generationId, generationInput.request, modelId);
    const submittedSettings = {
      model: modelId, client_generation_id: generationId, request: generationInput.request,
      submitted_request_sha256: submittedRequest.submitted_request_sha256,
      submitted_abc_sha256: submittedRequest.submitted_abc_sha256,
      rendererCapabilities: structuredClone(candidate.rendererCapabilities),
      preview: { compilerVersion: 2, previewSetId, slot: candidate.slot, scopeKind: 'canonical_occurrence_v1', sourcePlanRevisionId: selection.planRevisionId, proposalId: selection.proposalId, compositionSha256: candidate.compositionSha256, reviewSelectionSha256: preparation.receipt.reviewSelectionSha256, preparationSha256: preparation.reportSha256, compiledRequestHash: candidate.compiledRequestHash },
      canonicalProjection: { projection: structuredClone(candidate.projection), lyricSelection: structuredClone(candidate.lyricSelection), outputContract: structuredClone(preparation.receipt.outputContract) }
    };
    return { ...structuredClone(candidate), generationId, idempotencyKey, request: generationInput.request, requestHash: generationInput.requestHash, submittedRequest, submittedSettings, submittedRequestSha256: submittedRequest.submitted_request_sha256, submittedAbcSha256: submittedRequest.submitted_abc_sha256 };
  });
}
