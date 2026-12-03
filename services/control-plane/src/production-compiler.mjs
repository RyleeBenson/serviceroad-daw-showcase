// Lookup projection only; retained reference IDs and report hashes stay exact.
const referenceIdentityKey = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : value;
const includesReferenceIdentity = (values, id) => Boolean(values && [...values].some(value => referenceIdentityKey(value) === referenceIdentityKey(id)));
import { compositionSourcePlan } from './composition-authority.mjs';
import {validateAudioObservationSet} from './audio-perception-contract.mjs';
import { HttpError, rendererRequest, requireUuid, sha256Hex, stableJson, stableUuid, validateGenerationInput } from './domain.mjs';
import { compileCompositionProjection } from './composition-projection.mjs';
import { assessRendererCapabilities, RENDERER_CAPABILITY_POLICY } from './renderer-snapshot.mjs';
import { waveformCapabilities, WAVEFORM_ENGINE } from './waveform-contract.mjs';
import { referenceSetHash } from './musical-plan.mjs';
import { compileArrangementRender } from './arrangement-renderer.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { applyArrangementOperations, validateArrangementDocument } from './arrangement.mjs';
import { compiledStylePolicy } from './request-style-policy.mjs';
import { compileRationalCompositionBatch } from './rational-composition-proposal.mjs';
import { compileRationalStructureEdit } from './rational-composition-structure.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { createProductionBinding, freezeProduction, productionHash, productionPlanContent, productionReferenceIndex, validateProductionArrangementBatch, validateProductionCompositionBatch, validateProductionCompositionTargets, validateProductionDecision, isExactProductionOwnerQuote } from './production-decision.mjs';

export const PRODUCTION_COMPILER_VERSION = 'production-capability-compiler-v1';
const clone = value => structuredClone(value);
const reject = (code, message) => { throw new HttpError(409, code, message); };
const cleanIdentity = runtime => Object.fromEntries(['modelId', 'backend', 'revision', 'imageDigest'].map(key => [key, runtime?.[key] ?? null]));
const runtimePinned = runtime => ['modelId', 'backend', 'revision', 'imageDigest'].every(k => typeof runtime?.[k] === 'string' && runtime[k].length > 0);
const implemented = new Set(['score_guidance', 'advisory_traits', 'canonical_composition']);
const sourceOperationKinds = new Set(['arrange_existing_assets', 'place_original_audio']);
const impossible = {
  waveform_transformation: 'Arbitrary learned waveform re-synthesis is not implemented. Bounded source selection, resequencing and mixing remain separately supported.',
  multi_source_role_conditioning: 'No role-separated multi-source acoustic conditioning adapter is implemented.',
  waveform_masks: 'The renderer has no supported local waveform mask input.',
  remix_strength: 'The renderer has no supported remix-strength input.',
  exact_polyphonic_rendering: 'Native score guidance cannot guarantee exact polyphonic performance.',
  exact_pcm_preservation: 'Regeneration cannot establish exact PCM equality; use separately verified original-clip operations.',
  exact_score_adherence: 'Supplied notation is conditioning, not a hard acoustic performance guarantee.',
  waveform_continuation: 'Continuation is experimental and is not part of this reconstruction release.',
  independent_stems: 'A returned mixed WAV does not provide independent source stems.'
};

/** Source-inspected capabilities are never inferred from a model-authored capability list or a health label. */
export function createProductionCapabilityManifest(runtime = {}, {references=[]}={}) {
  const sourceEvidence=references.filter(ref=>ref.audioObservationSet).map(ref=>{const set=validateAudioObservationSet(ref.audioObservationSet,{snapshot:ref});return {referenceId:ref.id,observationSetId:set.identity.observationSetId,observationSetHash:set.contentHash,origin:set.execution.origin||'offline_fixture',qualification:set.qualification,nativeAudioRequestAccepted:set.claims.nativeAudioRequestAccepted===true,musicalAccuracyVerified:false,exactNotesRecovered:false,jointListening:false};});
  const heard=sourceEvidence.some(item=>item.nativeAudioRequestAccepted);
  const value = {
    schemaVersion: 1, compilerVersion: PRODUCTION_COMPILER_VERSION, runtimeIdentity: cleanIdentity(runtime),
    sourceInspection: { rendererPolicyHash: productionHash(RENDERER_CAPABILITY_POLICY), waveformEngineHash: productionHash(WAVEFORM_ENGINE),
      scoreAdapter: 'compileCompositionProjection+validateGenerationInput+rendererRequest', waveform: waveformCapabilities(false) },
    installedReadiness: { configured: runtime.configured === true, identityPinned: runtimePinned(runtime), status: 'unprobed', probePerformed: false },
    liveQualification: { status: 'unqualified', nativeAudioPerception: heard?'native_receipt_retained_musically_unqualified':sourceEvidence.length?'offline_fixture_only':'none_in_context', musicalAdherence: 'unqualified', listening: heard?'per_source_native_receipt':sourceEvidence.length?'offline_fixture_only':'none_in_context', sourceEvidence },
    producerExecution: { sourceOperationKinds:['arrange_existing_assets','place_original_audio'], sourceOperationParameter:'parameters.operations', sourceEditReview:'reversible_audition', compositionOperationKind:'edit_composition', compositionParameterVersions:[2,3,4], compositionCommands:['edit_rational_composition','edit_rational_structure','replace_rational_phrase'], structuralActions:['insert_existing_occurrence','replace_with_existing_occurrence','extend_by_repeating_existing_occurrence','reorder_existing_occurrences'], compositionAxes:['pitch','timing','dynamics'], maxCompositionCommands:32, compositionEditReview:'symbolic_proposal_requires_deliberate_apply', selectionAuthority:'Exact chosen sample coordinates are editorial decisions; they do not claim verified acoustic onset detection.', tentativeCutsAllowed:true, uncertaintyField:'openIssues kind uncertainty and material uncertainDimensions', maxTypedOperations:128, maxRenderClips:512, maxRenderSources:128, maximumRenderSeconds:1800, unsupported:['arbitrary filters or ducking','new synthesizer/drum synthesis in source arrangement','configurable pitch shift or time stretch','learned audio rewrite','new parts, harmony and expression commands; phrase replacement in mixed stage graphs','structural editing across recorded clips, frame-bounded authority or external automation anchors','legacy semantic-decision mixed audio execution; use the conversation-bound staged route'], mixedConversationStages:{schemaVersion:3,entry:'ordinary_conversation',maxAudioChildren:4,publication:'one_revision_after_all_required_children',adapters:['text_generation','canonical_native_score_generation','saved_transcription_contextual_part','bounded_waveform_reconstruction','bounded_pitch_time_transform'],limits:['no sibling waveform conditioning','no exact score or lyric guarantee','no source-preparation revision transition inside this graph','no occurrence-bound Plan audition or neural passage replacement inside this graph']},separateWorkflows:['canonical score authoring','fixed Flip A/B/C audition','waveform reconstruction'] },
    capabilities: [
      { id: 'score_guidance', contractSupported: true, enforcement: 'conditioning_only', adapter: 'existing_yue2_score' },
      { id: 'advisory_traits', contractSupported: true, enforcement: 'text_advisory', adapter: 'existing_yue2_style' },
      { id: 'canonical_composition', contractSupported: true, enforcement: 'typed_symbolic_edit_then_deliberate_apply', adapter: 'existing_composition_v3', parameterVersions:[2,3,4], limits:'Executable v2 commands change existing-event pitch, timing and dynamics. Executable v3 commands copy, replace, repeat or reorder existing rational occurrences and reconcile Plan, lyrics, motifs, source placements and timing; recorded audio anchors are rejected. Executable v4 atomically replaces one bounded phrase with authored notes, rests and chords after separate unlock, retaining reference lineage. Legacy target metadata does not execute an edit. No new audio is produced by a symbolic change.' },
      { id: 'waveform_reconstruction', contractSupported: true, enforcement: 'separate_bounded_admission_required', adapter: 'existing_waveform_reconstruction' },
      { id: 'original_audio_placement', contractSupported: true, enforcement: 'separate_arrangement_admission_required', adapter: 'existing_arrangement', limits: 'Exact bounded source placement at playback rate 1; no learned rewrite or acoustic exactness is implied.' },
      { id: 'original_clip_arrangement', contractSupported: true, enforcement: 'separate_arrangement_admission_required', adapter: 'existing_arrangement', primitives: ['place_clip', 'move_clip', 'trim_clip', 'split_clip', 'duplicate_clip', 'gain', 'pan', 'fade', 'mute', 'mix'], limits: 'Playback rate is fixed at 1; supplied tempo/key never retimes or repitches original clips. Exact master PCM requires the existing restricted format, no-overlap and processing checks; it is not established by this manifest.' },
      { id: 'bounded_dsp_flip', contractSupported: true, enforcement: 'separate_flip_route_required', adapter: 'existing_renderFlipSet', primitives: ['mild_chop_resequence', 'pitch_up_with_tempo_compensation', 'reverse_fragment_resequence'], limits: 'Existing fixed audition recipes only. Pitch shift is approximate resampling plus tempo compensation, with possible transient smear. No arbitrary transformation interface or genre-conversion guarantee.' },
      ...Object.entries(impossible).map(([id, reason]) => ({ id, contractSupported: false, reason }))
    ]
  };
  return freezeProduction({ ...value, contentHash: productionHash(value) });
}
export const productionCapabilityManifest = createProductionCapabilityManifest;

const advisoryTraitLine = trait => `Source-derived ${trait.dimension.replaceAll('_', ' ')} direction (advisory): ${trait.description.replace(/[\r\n]+/g, ' ')}`;

/** Pure musical text only. No evidence IDs/hashes, operational instructions, or hidden controls. */
export function productionAdvisoryLines(value) {
  const decision = validateProductionDecision(value);
  return decision.operations.filter(op => op.kind === 'use_reference_traits').flatMap(op => op.parameters.traits.map(advisoryTraitLine));
}
/** Authenticated Plan review can authorize using uncertain interpretations as advisory input.
 * It never confirms observation accuracy, exact notes, or preservation guarantees. */
export function productionPlanReviewAuthorization(source, decision) {
  const review = source.planReview;
  const used = new Set(decision.operations.flatMap(op => op.materialIds).flatMap(id => decision.materials.find(m => m.id === id)?.sourceReferences.map(r => r.referenceId) ?? []));
  if (![...(source.references ?? [])].some(ref => used.has(ref.id) && ref.reviewState !== 'confirmed')) return null;
  if (!review || !['id', 'songId', 'planRevisionId'].every(key => typeof review[key] === 'string')) return null;
  try {
    if (requireUuid(review.songId, 'review.songId') !== requireUuid(source.songId, 'source.songId') || requireUuid(review.planRevisionId, 'review.planRevisionId') !== requireUuid(source.baseRevisionId, 'source.baseRevisionId')
      || review.planSha256 !== productionHash(source.document) || review.referenceSetSha256 !== referenceSetHash(source.references ?? [])) return null;
    return { id: requireUuid(review.id, 'review.id'), songId: requireUuid(review.songId, 'review.songId'), planRevisionId: requireUuid(review.planRevisionId, 'review.planRevisionId'), planSha256: review.planSha256, referenceSetSha256: review.referenceSetSha256 };
  } catch { return null; }
}
function currentBinding(source, decision, manifest) {
  const binding = createProductionBinding({ ...source, references: source.references ?? [] }), review = productionPlanReviewAuthorization(source, decision);
  return { ...binding, ...(review ? { planReviewId: review.id, planReviewHash: productionHash(review) } : {}), decisionHash: productionHash(decision), decisionBaseRevisionId: requireUuid(decision.binding.baseRevisionId, 'decision.binding.baseRevisionId'),
    currentRevisionId: binding.baseRevisionId, capabilityManifestHash: manifest.contentHash };
}
function mismatchedBinding(decision, binding, source) {
  const mismatches = ['songId', 'planHash', 'referenceSetHash', 'observationSetHashes', 'sourceSetHash', 'compositionHash', 'protectionHash']
    .filter(key => stableJson(decision.binding[key]) !== stableJson(binding[key]));
  if (requireUuid(decision.binding.baseRevisionId, 'decision.binding.baseRevisionId') !== binding.baseRevisionId && (!source.reviewedBaseRevisionId || requireUuid(source.reviewedBaseRevisionId, 'source.reviewedBaseRevisionId') !== requireUuid(decision.binding.baseRevisionId, 'decision.binding.baseRevisionId'))) mismatches.push('baseRevisionId');
  return mismatches;
}
function finish(report) { return freezeProduction({ ...report, contentHash: productionHash(report) }); }
const requirement = (requirementId, missingCapability, reason, operationId = null) => ({ requirementId, operationId, missingCapability, reason });

/** Text matching establishes provenance only, never semantic entailment of a tool requirement.
 * Derived for every report, including historical decisions; no model authority flag is trusted. */
function requirementInterpretations(decision, document) {
  const owner=document.musicalPlan?.ownerInput??{brief:document.musicalPlan?.brief??document.notes??'',style:document.musicalPlan?.style??''};
  return decision.intent.hardRequirements.map(item=>({requirementId:item.id,quotedText:item.description,proposedCapability:item.capability,quoteMatch:isExactProductionOwnerQuote(item.description,owner)?'exact_saved_text':'unverified',ownerProvenance:'not_verified_by_compiler',capabilityAuthority:'producer_inference',ownerRequiredCapability:false,review:'review_with_production_proposal'}));
}
const proposedRequirement=(hard,reason)=>({...requirement(hard.id,hard.capability,`The producer proposed this technical dependency; it is not an established owner instruction. ${reason}`),capabilityAuthority:'producer_inference',ownerRequiredCapability:false});

/** Preserve exactly the existing compiler's envelope. This helper never dispatches or edits a request. */
export function bindExistingProductionRequest({ compiledCommit, source, runtime }) {
  if (!compiledCommit?.request || !compiledCommit?.rendererRequest) reject('production_request_missing', 'The existing Commit compiler has no validated renderer envelope.');
  const envelope = compiledCommit.rendererRequest;
  const normalized = validateGenerationInput({ projectId: source.projectId, songId: source.songId, clientGenerationId: envelope.client_generation_id, request: compiledCommit.request }, 'production-offline-binding', { stylePolicy: compiledCommit.requestStylePolicy ?? compiledStylePolicy(compiledCommit.compositionProjection) });
  const rebuilt = rendererRequest(envelope.client_generation_id, normalized.request, runtime.modelId);
  if (JSON.stringify(rebuilt) !== JSON.stringify(envelope) || JSON.stringify(normalized.request) !== JSON.stringify(compiledCommit.request)) reject('production_request_mismatch', 'Existing request, exact renderer envelope, and server runtime identity differ.');
  const exactEffectiveInput = JSON.stringify(envelope);
  return { request: clone(normalized.request), rendererRequest: clone(envelope), exactEffectiveInput, exactEffectiveInputHash: sha256Hex(exactEffectiveInput), submittedRequestHash: envelope.submitted_request_sha256, requestHash: normalized.requestHash };
}

/** Semantic fingerprint excludes identity/hash/seed-only changes. It is not an acoustic adherence or causal quality measurement. */
function effectiveMusic(composition, projection, request, advisoryLines) {
  const selected = new Set(projection?.selectedPartIds ?? []);
  const notes = (composition?.events ?? []).filter(e => selected.has(e.partId)).map(e => ({ nativeVoice: projection.selectedParts.find(p => p.partId === e.partId)?.trackId ?? null, kind: e.kind,
    startBeat: e.startBeat, durationBeats: e.durationBeats, ...(e.midi != null ? { midi: e.midi } : {}), ...(e.pitchesMidi ? { pitchesMidi: e.pitchesMidi } : {}), tied: e.tieGroupId != null }));
  return { notes, meterMap: composition?.meterMap ?? [], initialTempo: composition?.tempoMap?.[0]?.bpm ?? null, durationBeats: composition?.durationBeats ?? null,
    harmony: (projection?.harmonyLineage ?? []).map(x => ({ symbol: x.symbol, startBeat: x.startBeat, durationBeats: x.durationBeats })), lyrics: request?.lyrics ?? null, advisoryLines: advisoryLines.map(line => line.replace(/\s+/g, ' ').trim()) };
}
export function compareProductionInfluence(baseline, candidate) {
  const baselineHash = baseline?.effectiveMusicalInputHash ?? null, candidateHash = candidate?.effectiveMusicalInputHash ?? null;
  return freezeProduction({ status: !baselineHash || !candidateHash ? 'unavailable' : baselineHash === candidateHash ? 'no_effective_musical_change' : 'effective_input_changed',
    effectiveInputChanged: Boolean(baselineHash && candidateHash && baselineHash !== candidateHash), baselineHash, candidateHash,
    audibleInfluence: 'unqualified', explanation: 'A changed musical input is necessary evidence of a control connection; it does not establish listening quality or causal source adherence.' });
}

/** Offline, deterministic preparation. Source and runtime must be server-owned. No transport or provider is called. */
export function compileProductionDecision({ decision: rawDecision, source, references, runtime = {}, compiledCommit = null, generation = null, previousCompilation = null, expectedCapabilityManifestHash = null }) {
  if (!source?.document || !source.songId || !source.baseRevisionId) reject('production_source_missing', 'Load the current saved Song revision before compiling production.');
  source = { ...source, references: references ?? source.references ?? [] };
  const decision = validateProductionDecision(rawDecision ?? source.document.production), manifest = createProductionCapabilityManifest(runtime,{references:source.references??[]});
  const binding = currentBinding(source, decision, manifest), mismatches = mismatchedBinding(decision, binding, source);
  if (expectedCapabilityManifestHash && expectedCapabilityManifestHash !== manifest.contentHash) mismatches.push('capabilityManifestHash');
  const report = { schemaVersion: 1, compilerVersion: PRODUCTION_COMPILER_VERSION, binding, status: 'review_required', capabilityManifest: manifest,
    requirementInterpretations: requirementInterpretations(decision, source.document), operations: [], unsatisfiedRequirements: [], exactEffectiveInput: null, exactEffectiveInputHash: null, submittedRequestHash: null, effectiveMusicalInputHash: null,
    execution: { mode: 'offline_compilation', dispatched: false, dispatchAuthorized: false, requiresExistingAdmission: true },
    qualification: { inputContract: 'source_inspected', runtime: 'unprobed', musicalQuality: 'unqualified', ownerTasteAccepted: false } };
  if (mismatches.length) {
    report.status = 'stale'; report.unsatisfiedRequirements = mismatches.map(key => requirement(`binding:${key}`, 'current_binding', `The current ${key} differs from the retained production decision.`));
    return finish(report);
  }
  validateProductionDecision(decision, { references: source.references, document: source.document, songId: source.songId });
  if(decision.operations.length&&decision.operations.every(op=>op.kind==='edit_composition'&&[2,3,4].includes(op.parameters.schemaVersion)))return compileCompositionProduction({decision,source,report});
  const index = productionReferenceIndex(source.references, source.songId), composition = source.document.composition;
  const missing = (operationId, capability, reason) => report.unsatisfiedRequirements.push(requirement(`${operationId ?? 'intent'}:${capability}`, capability, reason, operationId));
  for (const hard of decision.intent.hardRequirements) if (!implemented.has(hard.capability)) report.unsatisfiedRequirements.push(proposedRequirement(hard, impossible[hard.capability] ?? 'No production adapter proves this proposed dependency.'));
  for (const hard of decision.intent.hardRequirements) if (implemented.has(hard.capability) && !decision.operations.some(op => ({ score_guidance: 'generate_from_score', advisory_traits: 'use_reference_traits', canonical_composition: 'edit_composition' })[hard.capability] === op.kind)) report.unsatisfiedRequirements.push(proposedRequirement(hard, 'The proposed dependency has no corresponding selected operation.'));
  for (const issue of decision.openIssues) if (issue.kind === 'capability') missing(null, issue.id, issue.message);
  const scoreOps = decision.operations.filter(op => op.kind === 'generate_from_score');
  if (scoreOps.length !== 1) missing(null, 'single_score_operation', 'This bounded compilation requires exactly one whole-Song score-generation operation; no partial result is promoted to complete.');
  const advisoryLines = productionAdvisoryLines(decision), consumedMaterials = new Map(), consumedReferences = new Map();
  const consume = (materialId, kind, referenceIds) => { consumedMaterials.set(materialId, kind); const refs = consumedReferences.get(materialId) ?? new Set(); referenceIds.forEach(id => refs.add(id)); consumedReferences.set(materialId, refs); };
  let prepared = null, projection = null, assessment = null;
  for (const op of decision.operations) {
    const entry = { decisionOperationId: op.id, kind: op.kind, status: 'review_required', selectedExistingAdapter: null, verifiedRuntimeIdentity: cleanIdentity(runtime), exactEffectiveInputHash: null,
      consumedSourceHashes: [], conditioningKind: 'none', encodedControls: [], advisoryControls: [], notTransmitted: [], conversionLosses: [], expectedOutputs: [], validationChecks: [] };
    report.operations.push(entry);
    for (const capability of op.requiredCapabilities) if (!implemented.has(capability)) missing(op.id, capability, impossible[capability] ?? 'No compiled adapter supports this required capability.');
    for (const preservation of op.preserveAssertions) if (preservation.guarantee !== 'direction') missing(op.id, preservation.guarantee === 'exact_pcm' ? 'exact_pcm_preservation' : 'exact_score_adherence', 'The selected regeneration path cannot establish the requested exact preservation guarantee.');
    for (const materialId of op.materialIds) if (decision.materials.find(m => m.id === materialId).omittedReason) missing(op.id, 'excluded_source_used', 'A deliberately omitted source cannot condition another operation.');
    if (op.kind === 'use_reference_traits') {
      entry.selectedExistingAdapter = 'existing_yue2_style'; entry.conditioningKind = 'text_advisory'; entry.advisoryControls = clone(op.parameters.traits);
      entry.notTransmitted = ['Original waveform bytes', 'Independent source roles', 'Hard preservation controls'];
      entry.evidenceKinds = [...new Set(op.parameters.traits.flatMap(trait => trait.observationIds.map(id => index.observations.get(id)?.kind ?? 'native_audio_observation')))];
      entry.listeningClaim = false;
      if (!op.parameters.acknowledgedAdvisory) entry.validationChecks.push({ check: 'advisory_scope_review', passed: false });
      else entry.status = 'compiled';
      for (const trait of op.parameters.traits) {
        const material = decision.materials.find(m => m.id === trait.materialId);
        if (material.sourceReferences.some(r => index.byId.get(r.referenceId)?.kind === 'audio') && !trait.observationIds.length) missing(op.id, 'evidence_not_effective', 'Source-derived advisory traits require the material’s explicit observation citations.');
        consume(trait.materialId, 'advisory_traits', trait.observationIds.length ? trait.observationIds.map(key => index.observations.get(key).reference.id) : material.sourceReferences.filter(r => index.byId.get(r.referenceId)?.kind !== 'audio').map(r => r.referenceId));
      }
      continue;
    }
    if (op.kind === 'edit_composition') {
      entry.selectedExistingAdapter = 'existing_composition_v3'; entry.conditioningKind = 'saved_symbolic_content';
      const parameters = op.parameters;
      if([2,3,4].includes(parameters.schemaVersion)){
        entry.status='capability_blocked';
        missing(op.id,'composition_edits_not_applied','These explicit musical changes require deliberate composition Apply before score generation. This legacy semantic-decision compilation cannot execute mixed changes; the conversation-bound stage graph is the connected route. The unchanged score cannot stand in for this edit.');
        continue;
      }
      if (composition?.schemaVersion !== 3 || parameters.compositionHash !== binding.compositionHash || parameters.partIds.some(id => !composition.parts.some(p => p.id === id)) || parameters.eventIds.some(id => !composition.events.some(e => e.id === id))) missing(op.id, 'approved_composition', 'Composition edits must first become the exact approved canonical Song; the compiler never mutates it.');
      else { entry.status = 'materialized'; entry.encodedControls = [{ compositionHash: binding.compositionHash, partIds: parameters.partIds, eventIds: parameters.eventIds }]; }
      continue;
    }
    if (op.kind !== 'generate_from_score') {
      entry.status = 'capability_blocked';
      if (['place_original_audio', 'arrange_existing_assets'].includes(op.kind)) {
        entry.selectedExistingAdapter = 'existing_arrangement'; entry.conditioningKind = 'original_asset_placement';
        if (source.document.arrangement) { try { validateArrangementDocument(source.document.arrangement); entry.validationChecks.push({ check: 'existing_arrangement_schema', passed: true }); } catch (error) { missing(op.id, 'valid_arrangement', error.message); } }
        missing(op.id, 'arrangement_adapter_required', 'Existing placement, trim, split, duplicate, gain, pan, fades and mix primitives remain available through the arrangement workflow. Their separate execution and exact output receipts are not yet integrated into this score-generation compilation.');
        continue;
      }
      const capability = { transform_waveform: 'waveform_transformation', continue_waveform: 'waveform_continuation', reconstruct_waveform: 'waveform_reconstruction', separate_estimated_stems: 'independent_stems' }[op.kind] ?? op.kind;
      missing(op.id, capability, impossible[capability] ?? 'An existing separate workflow may support this purpose, but this compound production compiler has no exact admitted adapter; no substitution is made.');
      continue;
    }
    entry.selectedExistingAdapter = 'existing_yue2_score'; entry.conditioningKind = 'score_guidance';
    for (const materialId of op.materialIds) if (decision.materials.find(m => m.id === materialId).preserveDimensions.includes('performance_identity')) missing(op.id, 'performance_identity_preservation', 'Score guidance creates a new performance and cannot retain the identity of an original recorded performance.');
    if (composition?.schemaVersion !== 3) { missing(op.id, 'canonical_composition', 'Score-guided production needs the current canonical composition v3.'); continue; }
    if (op.destinationScope !== 'song') { missing(op.id, 'scoped_projection', 'This adapter compiles the existing whole-Song projection only.'); continue; }
    const request = compiledCommit?.request ?? generation?.request;
    const harmonySelection = compiledCommit?.compositionProjection?.harmonySelection;
    projection = compileCompositionProjection(composition, composition.sourcePlanRevisionId, { selected: true, cot: request?.options?.cot ?? 'full', selectedPartIds: op.parameters.selectedPartIds,
      ...(harmonySelection ? { harmony: { mode: harmonySelection.mode, eventIds: harmonySelection.eventIds } } : {}) });
    entry.projection = clone(projection.report);
    entry.encodedControls = clone(projection.report.preserved ?? []); entry.advisoryControls = clone(projection.report.textOnly ?? []);
    entry.notTransmitted = clone(projection.report.manifestOnly ?? []); entry.conversionLosses = [...(projection.report.dropped ?? []), ...(projection.report.unsupported ?? [])];
    entry.expectedOutputs = [{ kind: 'mixed_generated_wav', exactPerformanceGuaranteed: false, independentStems: false }];
    if (projection.report.status !== 'ready' || !projection.candidateAbc) { missing(op.id, 'native_score_projection', projection.report.reason ?? 'The score cannot be projected without unapproved losses.'); continue; }
    if (!op.parameters.projectionAcknowledged) entry.validationChecks.push({ check: 'projection_review', passed: false });
    if (!request || request.options?.abc !== projection.candidateAbc) { missing(op.id, 'exact_score_input', 'The existing effective request does not contain this exact selected canonical score.'); continue; }
    if (op.parameters.purpose === 'instrumental' && !/^\s*(?:\[.*?\]\s*)+$/u.test(request.lyrics)) missing(op.id, 'purpose_match', 'Instrumental production cannot silently submit saved sung lyrics.');
    if (op.parameters.purpose === 'vocal' && !composition.parts.some(p => op.parameters.selectedPartIds.includes(p.id) && p.kind === 'vocal')) missing(op.id, 'purpose_match', 'Vocal production needs an explicitly selected vocal score part.');
    if (advisoryLines.some(line => !request.options.style.split('\n').includes(line))) missing(op.id, 'advisory_input_missing', 'The compiled request omits or alters a selected bounded source-derived musical trait.');
    try {
      if (compiledCommit) prepared = bindExistingProductionRequest({ compiledCommit, source, runtime });
      else {
        const generationId = generation?.clientGenerationId ?? stableUuid(`production:${productionHash(decision)}`);
        const normalized = validateGenerationInput({ projectId: source.projectId, songId: source.songId, clientGenerationId: generationId, request }, 'production-offline-compile', { stylePolicy: compiledStylePolicy(projection.report) });
        prepared = bindExistingProductionRequest({ source, runtime, compiledCommit: { request: normalized.request, rendererRequest: rendererRequest(generationId, normalized.request, runtime.modelId), compositionProjection: projection.report } });
      }
    } catch (error) { missing(op.id, 'valid_renderer_request', error.message); continue; }
    assessment = assessRendererCapabilities(prepared.request, { stylePolicy: compiledCommit?.requestStylePolicy ?? compiledStylePolicy(projection.report), targetDurationRational: composition.durationSeconds });
    entry.rendererCapabilities = assessment;
    for (const limitation of assessment.limitations) if (limitation.classification === 'unsupported') missing(op.id, limitation.code, limitation.detail);
    if (compiledCommit?.readiness?.ready === false) missing(op.id, 'commit_readiness', 'Existing Commit preflight has blocking requirements; production cannot bypass them.');
    entry.status = 'compiled'; entry.exactEffectiveInputHash = prepared.exactEffectiveInputHash;
    entry.validationChecks.push({ check: 'exact_renderer_bytes', passed: true }, { check: 'source_protection_binding', passed: true });
    const projectedIds = new Set((projection.report.eventLineage ?? []).map(e => e.sourceEventId).filter(Boolean));
    for (const target of op.compositionTargets) if (!projectedIds.has(target)) missing(op.id, 'composition_target_omitted', `Selected composition target ${target} is not encoded in the renderer input.`);
    for (const materialId of op.materialIds) {
      const material = decision.materials.find(m => m.id === materialId);
      for (const citation of material.sourceReferences) {
        const reference = index.byId.get(citation.referenceId);
        if (reference?.kind !== 'lyrics' || typeof reference.text !== 'string' || sha256Hex(reference.text) !== reference.sha256) continue;
        const lyrics = (composition.lyrics ?? []).filter(lyric => lyric.referenceId === reference.id && lyric.sha256 === reference.sha256 && lyric.text === reference.text);
        const slices = lyrics.flatMap(lyric => (lyric.placements ?? []).map(p => lyric.text.slice(p.textStart, p.textEnd)));
        if (slices.length && slices.every(text => text.trim() && prepared.request.lyrics.includes(text))) consume(materialId, 'canonical_lyric_slices', [reference.id]);
      }
      const approved = compositionSourcePlan(composition).musicalPlan;
      const approvedReferences = new Set((approved?.referenceUses ?? []).map(r => r.referenceId));
      if (material.sourceReferences.length && op.compositionTargets.length && material.sourceReferences.every(r => includesReferenceIdentity(approvedReferences, r.referenceId))
        && composition.provenance.referenceSetSha256 === binding.referenceSetHash && composition.provenance.planReviewId != null) consume(materialId, 'approved_composition', material.sourceReferences.map(r => r.referenceId));
    }
  }
  for (const material of decision.materials) {
    if (material.omittedReason || !material.sourceReferences.length) continue;
    if (consumedMaterials.has(material.id) && material.preserveDimensions.includes('performance_identity')) missing(null, 'performance_identity_preservation', `Material ${material.id} requests retaining a recorded performance identity; source text or score guidance cannot satisfy that recording-preservation requirement.`);
    if (!consumedMaterials.has(material.id) || material.sourceReferences.some(r => !includesReferenceIdentity(consumedReferences.get(material.id), r.referenceId))) missing(null, 'evidence_not_effective', `Material ${material.id} reaches neither reviewed projected composition nor an explicit bounded advisory trait; identity/hash changes alone are insufficient.`);
  }
  for (const entry of report.operations) {
    const op = decision.operations.find(o => o.id === entry.decisionOperationId);
    const referenceIds = [...new Set(op.materialIds.filter(id => consumedMaterials.has(id)).flatMap(id => [...consumedReferences.get(id)]))];
    entry.consumedSourceHashes = referenceIds.map(id => clone(index.sources.find(s => s.referenceId === id)));
    for (const referenceId of referenceIds) entry.validationChecks.push({ check: 'source_findings_review', referenceId, passed: index.byId.get(referenceId).reviewState === 'confirmed' || Boolean(binding.planReviewHash), authority: index.byId.get(referenceId).reviewState === 'confirmed' ? 'reference_confirmation' : binding.planReviewHash ? 'plan_advisory_review' : 'unreviewed' });
    if (report.unsatisfiedRequirements.some(r => r.operationId === op.id)) entry.status = 'capability_blocked';
    if (entry.kind === 'use_reference_traits') {
      if (!prepared || op.parameters.traits.some(trait => !prepared.request.options.style.split('\n').includes(advisoryTraitLine(trait)))) {
        entry.status = 'capability_blocked'; entry.consumedSourceHashes = [];
        missing(op.id, 'advisory_input_missing', 'This advisory operation has no exact encoded musical text in the existing renderer request.');
      } else entry.exactEffectiveInputHash = prepared.exactEffectiveInputHash;
    }
  }
  if (prepared) {
    report.exactEffectiveInput = prepared.exactEffectiveInput; report.exactEffectiveInputHash = prepared.exactEffectiveInputHash;
    report.submittedRequestHash = prepared.submittedRequestHash; report.effectiveMusicalInputHash = productionHash(effectiveMusic(composition, projection?.report, prepared.request, prepared.request.options.style.split('\n').filter(line => /^Source-derived .* direction \(advisory\): /.test(line))));
    report.qualification.inputContract = 'compiled_exact_bytes';
  }
  if (previousCompilation) { const { contentHash, ...previousBody } = previousCompilation; if (productionHash(previousBody) !== contentHash) reject('production_baseline_changed', 'The retained comparison compilation hash differs from its exact content.'); }
  if (previousCompilation && previousCompilation.binding?.sourceSetHash !== binding.sourceSetHash) {
    report.influenceComparison = compareProductionInfluence(previousCompilation, report);
    if (!report.influenceComparison.effectiveInputChanged) missing(null, 'evidence_not_effective', 'Changed evidence leaves effective musical inputs unchanged; a changed evidence or request hash is not sufficient.');
  }
  const needsReview = !runtimePinned(runtime) || !runtime.configured || decision.openIssues.some(x => ['missingEvidence', 'userChoice', 'permission'].includes(x.kind)) || decision.operations.some(x => x.unresolvedAssumptions.length)
    || report.operations.some(x => x.status === 'review_required' || x.validationChecks.some(c => c.passed === false)) || assessment?.limitations.some(x => x.classification === 'deferred');
  report.status = report.unsatisfiedRequirements.length ? 'capability_blocked' : needsReview || !prepared ? 'review_required' : 'executable';
  return finish(report);
}

/** Use under the existing admission transaction after reloading references and the current revision. */
export function assertProductionCompilationCurrent({ compilation, decision: value, source, runtime = {} }) {
  if (!compilation || compilation.schemaVersion !== 1) reject('production_compilation_missing', 'A version-1 production compilation is required.');
  const { contentHash, ...body } = compilation;
  if (productionHash(body) !== contentHash) reject('production_compilation_changed', 'Production compilation content differs from its exact saved hash.');
  const decision = validateProductionDecision(value ?? source.document.production), manifest = createProductionCapabilityManifest(runtime,{references:source.references??[]}), binding = currentBinding(source, decision, manifest);
  if (mismatchedBinding(decision, binding, source).length || stableJson(binding) !== stableJson(compilation.binding)) reject('production_compilation_stale', 'Song, revision, references, evidence, protection, decision or runtime capability identity changed before admission.');
  if (compilation.exactEffectiveInput !== null && sha256Hex(compilation.exactEffectiveInput) !== compilation.exactEffectiveInputHash) reject('production_input_changed', 'Exact compiled renderer bytes changed.');
  return true;
}

/** Pure audible-graph checks only. This never fabricates SQL ownership or decoded asset proof. */
export function inspectProductionArrangementGraph({decision,arrangement,references=[],songId}) {
  const compiled=compileArrangementRender(arrangement),index=productionReferenceIndex(references,songId),issues=[];
  const tracks=new Map(compiled.arrangement.tracks.map(track=>[track.id.toLowerCase(),track])),solo=compiled.arrangement.tracks.some(track=>track.solo);
  const active=compiled.arrangement.clips.filter(clip=>{const track=tracks.get(clip.trackId.toLowerCase());return !clip.muted&&!track.muted&&(!solo||track.solo);});
  const missing=(op,capability,reason)=>issues.push(requirement(`${op??'intent'}:${capability}`,capability,reason,op));
  const assetId=ref=>(ref.assetId??ref.sourceAsset?.assetId)?.toLowerCase();
  const sourceOperations=decision.operations.filter(op=>sourceOperationKinds.has(op.kind));
  for(const material of decision.materials)for(const citation of material.sourceReferences){
    const ref=index.byId.get(citation.referenceId),selection=ref.selection??ref;
    if(ref.kind!=='audio'){
      if(!material.omittedReason&&!decision.operations.some(op=>op.materialIds.includes(material.id)))missing(null,'material_not_used',`Material ${material.id} needs an explicit proposed use or omission.`);
      continue; // Text, notation and MIDI can guide an edit without being waveform inputs.
    }
    const audible=active.some(clip=>clip.source.assetId.toLowerCase()===assetId(ref)&&(ref.kind!=='audio'||clip.source.startSample<Number(selection.endSample)&&clip.source.endSample>Number(selection.startSample)));
    if(audible&&material.omittedReason)missing(null,'excluded_source_used',`The audible arrangement contains deliberately excluded material ${material.id}.`);
    if(audible&&!material.omittedReason&&!sourceOperations.some(op=>op.materialIds.includes(material.id)))missing(null,'undeclared_audible_material',`Audible material ${material.id} must be named by an explicit source operation.`);
    if(!audible&&!material.omittedReason&&!decision.operations.some(op=>!sourceOperationKinds.has(op.kind)&&op.materialIds.includes(material.id)))missing(null,'material_not_placed',`Material ${material.id} does not contribute its selected source interval to the audible arrangement.`);
  }
  for(const op of decision.operations){
    for(const materialId of op.materialIds){
      const material=decision.materials.find(item=>item.id===materialId);
      if(material.omittedReason)missing(op.id,'excluded_source_used','This operation uses deliberately excluded material.');
      for(const citation of material.sourceReferences){
        const ref=index.byId.get(citation.referenceId);
        if(!sourceOperationKinds.has(op.kind)||ref.kind!=='audio')continue;
        if(!op.sourceRanges.some(range=>range.referenceId===citation.referenceId))missing(op.id,'explicit_source_range','Each cited source material needs an exact consumed interval in this operation.');
        if(!active.some(clip=>clip.source.assetId.toLowerCase()===assetId(ref)))missing(op.id,'material_not_placed','A declared source contribution is not present in the audible arrangement.');
      }
    }
    if(!sourceOperationKinds.has(op.kind))continue;
    if(op.kind==='place_original_audio'&&!op.sourceRanges.length)missing(op.id,'explicit_source_range','Original placement must identify its exact consumed source interval.');
    for(const range of op.sourceRanges){
      const ref=index.byId.get(range.referenceId),intervals=active.filter(clip=>clip.source.assetId.toLowerCase()===assetId(ref)&&clip.source.sha256===range.originalSha256&&clip.source.sampleRateHz===range.sampleRateHz).map(clip=>[clip.source.startSample,clip.source.endSample]).sort((a,b)=>a[0]-b[0]);
      let end=Number(range.startSample);for(const [start,stop] of intervals)if(start<=end&&stop>end)end=stop;
      if(end<Number(range.endSample))missing(op.id,'source_range_not_placed','The complete explicitly selected source interval is not covered by audible original-source clips.');
    }
  }
  return {issues,activeClipCount:active.length,filterGraphHash:sha256Hex(compiled.filterGraph)};
}

/** Compile an explicitly selected, already-materialized arrangement through its existing renderer.
 * `validatedArrangementSource` is the server result of getValidatedArrangementSource, never request JSON.
 * This is a separate route; a blocked generative transformation is never converted to assembly.
 */
export function compileExistingArrangementProduction({ decision: rawDecision, source, validatedArrangementSource, runtime = {} }) {
  if (!source?.document || !source.baseRevisionId || !source.songId) reject('production_source_missing', 'Load the current saved Song before arranging original assets.');
  source = { ...source, references: source.references ?? [] };
  const decision = validateProductionDecision(rawDecision ?? source.document.production), manifest = createProductionCapabilityManifest(runtime,{references:source.references??[]}), binding = currentBinding(source, decision, manifest);
  const report = { schemaVersion: 1, compilerVersion: PRODUCTION_COMPILER_VERSION, binding, status: 'review_required', capabilityManifest: manifest,
    requirementInterpretations: requirementInterpretations(decision, source.document), operations: [], unsatisfiedRequirements: [], exactEffectiveInput: null, exactEffectiveInputHash: null, submittedRequestHash: null, effectiveMusicalInputHash: null,
    execution: { mode: 'offline_compilation', adapter: 'existing_arrangement', dispatched: false, dispatchAuthorized: false, requiresExistingAdmission: true },
    qualification: { inputContract: 'source_inspected', runtime: 'unprobed', musicalQuality: 'unqualified', ownerTasteAccepted: false } };
  const stale = mismatchedBinding(decision, binding, source);
  if (stale.length) { report.status = 'stale'; report.unsatisfiedRequirements = stale.map(key => requirement(`binding:${key}`, 'current_binding', `The current ${key} differs from this arrangement decision.`)); return finish(report); }
  validateProductionDecision(decision, { references: source.references, document: source.document, songId: source.songId });
  const missing = (id, capability, reason) => report.unsatisfiedRequirements.push(requirement(`${id ?? 'intent'}:${capability}`, capability, reason, id));
  const kinds = new Set(['arrange_existing_assets', 'place_original_audio']);
  if (!decision.operations.length || decision.operations.some(op => !kinds.has(op.kind))) missing(null, 'explicit_arrangement_scope', 'Select only explicit original placement or existing-asset arrangement operations. Generation, waveform transformation and compound execution require their own adapters.');
  for (const hard of decision.intent.hardRequirements) if (!['original_clip_arrangement', 'original_audio_placement'].includes(hard.capability)) report.unsatisfiedRequirements.push(proposedRequirement(hard,
    hard.capability === 'exact_pcm_preservation' ? 'Exact master PCM remains conditional on the existing restricted source-format and pre/post-render PCM equality proof. This input compilation does not establish that guarantee.' : impossible[hard.capability] ?? 'This arrangement adapter does not establish the requested requirement.'));
  if (!validatedArrangementSource || validatedArrangementSource.missingRevision || validatedArrangementSource.invalidPlanAsset || validatedArrangementSource.invalidPlan || validatedArrangementSource.arrangementMissing
    || requireUuid(validatedArrangementSource.planRevisionId, 'validatedArrangementSource.planRevisionId') !== requireUuid(source.baseRevisionId, 'source.baseRevisionId')
    || stableJson(validatedArrangementSource.arrangement) !== stableJson(source.document.arrangement)) missing(null, 'validated_arrangement_source', 'The existing arrangement source transaction must validate this exact Song revision, asset ownership, decoded ranges and arrangement.');
  let compiled = null;
  if (!report.unsatisfiedRequirements.some(x => x.missingCapability === 'validated_arrangement_source')) {
    try { compiled = compileArrangementRender(source.document.arrangement); } catch (error) { missing(null, 'valid_arrangement', error.message); }
  }
  const sources = [];
  const activeClips = compiled ? compiled.arrangement.clips.filter(clip => { const track = compiled.arrangement.tracks.find(t => t.id.toLowerCase() === clip.trackId.toLowerCase()); return !clip.muted && !track.muted && (!compiled.arrangement.tracks.some(t => t.solo) || track.solo); }) : [];
  if (compiled) {
    for (const assetId of compiled.inputAssetIds) {
      const asset = validatedArrangementSource.assets?.find(item => String(item.id).toLowerCase() === assetId), clips = activeClips.filter(clip => clip.source.assetId.toLowerCase() === assetId);
      if (!asset || !/^[a-f0-9]{64}$/i.test(asset.sha256 ?? '') || clips.some(clip => clip.source.sha256.toLowerCase() !== asset.sha256.toLowerCase()) || !Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1
        || (asset.sampleRateHz != null && clips.some(clip => clip.source.sampleRateHz !== asset.sampleRateHz))) { missing(null, 'arrangement_asset_identity', 'A used original asset differs from its verified saved hash, byte count or sample rate.'); continue; }
      sources.push({ assetId, originalSha256: asset.sha256.toLowerCase(), byteCount: asset.byteCount, sampleRateHz: clips[0].source.sampleRateHz,
        ranges: clips.map(clip => ({ clipId: clip.id, startSample: clip.source.startSample, endSample: clip.source.endSample, timelineStartFrame: clip.timelineStartFrame })) });
    }
    if (sources.reduce((n, s) => n + s.byteCount, 0) > 2 * 1024 * 1024 * 1024 || compiled.totalFrames * 4 + 1024 > 1024 * 1024 * 1024) missing(null, 'arrangement_resource_limit', 'The input or PCM16 output exceeds the existing arrangement renderer byte limits.');
  }
  const sourceIndex = productionReferenceIndex(source.references, source.songId);
  if(compiled)report.unsatisfiedRequirements.push(...inspectProductionArrangementGraph({decision,arrangement:source.document.arrangement,references:source.references,songId:source.songId}).issues);
  let needsReview = decision.openIssues.some(issue => ['missingEvidence', 'userChoice', 'permission'].includes(issue.kind));
  for (const issue of decision.openIssues.filter(issue => issue.kind === 'capability')) missing(null, issue.id, issue.message);
  for (const op of decision.operations) {
    const entry = { decisionOperationId: op.id, kind: op.kind, status: 'compiled', selectedExistingAdapter: 'existing_arrangement', verifiedRuntimeIdentity: { adapter: 'existing_arrangement', decoder: 'ffmpeg', runtimeVersion: null, probePerformed: false },
      exactEffectiveInputHash: null, conditioningKind: 'literal_audio_assembly', sourceConsumptionScope: 'operation_declared_intervals', consumedSourceHashes: op.sourceRanges.flatMap(range=>{const ref=sourceIndex.byId.get(range.referenceId),assetId=(ref.assetId??ref.sourceAsset?.assetId)?.toLowerCase(),verified=sources.find(item=>item.assetId===assetId);return verified?[{referenceId:range.referenceId,assetId,originalSha256:verified.originalSha256,byteCount:verified.byteCount,sampleRateHz:verified.sampleRateHz,ranges:[{startSample:Number(range.startSample),endSample:Number(range.endSample)}]}]:[];}), encodedControls: ['Exact saved source selections and timeline positions', 'Existing mute/solo, gain, pan and fade controls', 'Unity playback rate'], advisoryControls: [],
      notTransmitted: ['No generative audio model or semantic codes', 'Tempo/key metadata does not retime or repitch original clips'], conversionLosses: ['Ordinary render normalizes sources to stereo and the chosen sample rate, mixes in floating point, then writes PCM16 WAV.', 'Exact master PCM, when selected, requires the existing separate format/layout and decoded sample-equality proof before successful export.'],
      expectedOutputs: [{ kind: 'arrangement_master_wav', sampleRateHz: compiled?.sampleRateHz ?? null, channels: 2, sampleCount: compiled?.totalFrames ?? null }], validationChecks: [] };
    report.operations.push(entry);
    if (!kinds.has(op.kind)) { entry.status = 'capability_blocked'; continue; }
    if (op.parameters.operations?.length) missing(op.id, 'source_edits_not_applied', 'Apply this exact saved typed source-operation batch to the shared Song before rendering; the current arrangement is not its result.');
    if (op.destinationScope !== 'song') missing(op.id, 'arrangement_scope_mismatch', 'The existing arrangement renderer exports the whole saved audible arrangement; selected-material-only export requires an explicit saved arrangement scope.');
    for (const capability of op.requiredCapabilities) if (!['original_clip_arrangement', 'original_audio_placement'].includes(capability)) missing(op.id, capability, 'This required capability is outside the existing arrangement adapter.');
    if (op.unresolvedAssumptions.length) needsReview = true;
    for (const assertion of op.preserveAssertions) if (assertion.guarantee !== 'direction') missing(op.id, assertion.guarantee === 'exact_pcm' ? 'exact_pcm_preservation' : 'exact_score_adherence', 'The requested exact guarantee requires its matching retained proof, not only an arrangement input graph.');
    for (const materialId of op.materialIds) {
      const material = decision.materials.find(m => m.id === materialId);
      for (const citation of material.sourceReferences) {
        const reference=sourceIndex.byId.get(citation.referenceId);
        if (reference.reviewState !== 'confirmed') { if (!binding.planReviewHash) needsReview = true; entry.validationChecks.push({ check: 'source_findings_review', referenceId: citation.referenceId, passed: Boolean(binding.planReviewHash), authority: binding.planReviewHash ? 'plan_advisory_review' : 'unreviewed' }); }
      }
    }
  }

  if (compiled && !report.unsatisfiedRequirements.length) {
    const admissionRequest = { planRevisionId: requireUuid(source.baseRevisionId, 'planRevisionId') }, exactAdmissionRequest = JSON.stringify(admissionRequest);
    const effective = { adapter: 'existing_arrangement', planRevisionId: admissionRequest.planRevisionId, arrangement: compiled.arrangement, sourceAssets: sources, filterGraph: compiled.filterGraph,
      inputAssetIds: compiled.inputAssetIds, sampleRateHz: compiled.sampleRateHz, channels: compiled.channels, totalFrames: compiled.totalFrames };
    report.exactEffectiveInput = stableJson(effective); report.exactEffectiveInputHash = sha256Hex(report.exactEffectiveInput); report.submittedRequestHash = sha256Hex(exactAdmissionRequest);
    report.admissionRequest = admissionRequest; report.exactAdmissionRequest = exactAdmissionRequest;
    report.effectiveMusicalInputHash = productionHash({ filterGraph: compiled.filterGraph, originals: sources.map(({ originalSha256 }) => originalSha256), sampleRateHz: compiled.sampleRateHz, totalFrames: compiled.totalFrames });
    report.qualification.inputContract = 'compiled_exact_bytes';
    report.operations.forEach(entry => { entry.exactEffectiveInputHash = report.exactEffectiveInputHash; });
  }
  for (const entry of report.operations) if (report.unsatisfiedRequirements.some(x => x.operationId === entry.decisionOperationId)) entry.status = 'capability_blocked';
  report.status = report.unsatisfiedRequirements.length ? 'capability_blocked' : needsReview ? 'review_required' : 'executable';
  return finish(report);
}

/** Deterministically materialize only saved typed operations; the caller appends through the existing Song writer. */
function activeArrangementClips(arrangement){
  const tracks=new Map(arrangement.tracks.map(track=>[track.id.toLowerCase(),track])),solo=arrangement.tracks.some(track=>track.solo);
  return arrangement.clips.filter(clip=>{const track=tracks.get(clip.trackId.toLowerCase());return !clip.muted&&!track.muted&&(!solo||track.solo);});
}
function assertOperationSourceUse(operation,decision,references,before,after){
  const materialSources=new Set(operation.materialIds.flatMap(id=>decision.materials.find(item=>item.id===id).sourceReferences.map(ref=>ref.referenceId)));
  const beforeAudible=new Set(activeArrangementClips(before).map(clip=>clip.id.toLowerCase())),affectedIds=new Set(),affectedTracks=new Set();
  for(const edit of operation.parameters.operations??[]){
    if(edit.clip?.id)affectedIds.add(edit.clip.id.toLowerCase());
    if(edit.clipId&&edit.type!=='remove_clip')affectedIds.add(edit.clipId.toLowerCase());
    for(const key of ['newClipId','leftClipId','rightClipId'])if(edit[key])affectedIds.add(edit[key].toLowerCase());
    if(edit.type==='set_track'&&Object.keys(edit.patch).some(key=>key!=='name'))affectedTracks.add(edit.trackId.toLowerCase());
  }
  const affected=activeArrangementClips(after).filter(clip=>affectedIds.has(clip.id.toLowerCase())||affectedTracks.has(clip.trackId.toLowerCase())||!beforeAudible.has(clip.id.toLowerCase()));
  for(const clip of affected){
    const ranges=operation.sourceRanges.filter(range=>{const ref=references.find(item=>item.id===range.referenceId);return materialSources.has(range.referenceId)&&(ref.assetId??ref.sourceAsset?.assetId)?.toLowerCase()===clip.source.assetId.toLowerCase()&&range.originalSha256===clip.source.sha256&&range.sampleRateHz===clip.source.sampleRateHz;}).map(range=>[Number(range.startSample),Number(range.endSample)]).sort((a,b)=>a[0]-b[0]);
    let end=clip.source.startSample;for(const [start,stop] of ranges)if(start<=end&&stop>end)end=stop;
    if(end<clip.source.endSample)reject('production_operation_source_mismatch',`Operation ${operation.id} uses an audible source interval outside its own material and consumed-range declarations.`);
  }
  // Unchanged surviving clips may realize retained material during cleanup;
  // a later operation cannot retroactively supply this operation's source use.
  for(const range of operation.sourceRanges){
    const ref=references.find(item=>item.id===range.referenceId),assetId=(ref.assetId??ref.sourceAsset?.assetId)?.toLowerCase();
    const intervals=activeArrangementClips(after).filter(clip=>clip.source.assetId.toLowerCase()===assetId&&clip.source.sha256===range.originalSha256&&clip.source.sampleRateHz===range.sampleRateHz).map(clip=>[clip.source.startSample,clip.source.endSample]).sort((a,b)=>a[0]-b[0]);
    let end=Number(range.startSample);for(const [start,stop] of intervals)if(start<=end&&stop>end)end=stop;
    if(end<Number(range.endSample))reject('production_operation_source_mismatch',`Operation ${operation.id} does not realize its declared source interval at this operation boundary.`);
  }
}

export function materializeProductionArrangement(input) { return materializeSourceEdits(input, false); }

/** Admission-only dry run: checks the source-edit subgraph without executing other operation families.
 * The returned document is a validation artifact; Keep still rejects mixed execution. */
export function previewProductionSourceEdits(input) { return materializeSourceEdits(input, true); }

/** Apply only the declared symbolic family. Other graph nodes cannot disappear
 * behind a successful edit or an unchanged existing generation request. */
export function materializeProductionComposition(input){return materializeCompositionEdits(input,false);}
/** Admission-only dry run. This artifact does not authorize mixed graph execution. */
export function previewProductionCompositionEdits(input){return materializeCompositionEdits(input,true);}

export const PRODUCTION_STAGE_CAPABILITY_VERSION='production-stage-capabilities-v1';
const placementCommands=new Set(['place_clip','add_clip','duplicate_clip']);
/** Potential capabilities depend on executable commands, not an adapter label.
 * Actual admission additionally requires the resulting, surviving changes. */
export function productionStageCommandCapabilities(operation){
  if(operation.kind==='edit_composition'&&[2,3].includes(operation.parameters.schemaVersion))return ['canonical_composition'];
  if(!sourceOperationKinds.has(operation.kind)||!operation.parameters.operations?.length)return [];
  return ['original_clip_arrangement',...(operation.parameters.operations.some(command=>placementCommands.has(command.type))?['original_audio_placement']:[])];
}
function stageTarget(document,kind,id){
  // Structural proof excludes event pitch/dynamics so a later scoped event edit
  // may coexist, but binds form, timing, lyric/source placements and membership.
  if(kind==='structure')return {musicalPlan:document.musicalPlan,occurrences:document.composition?.occurrences,tempoMap:document.composition?.tempoMap,meterMap:document.composition?.meterMap,grooveMap:document.composition?.grooveMap,eventIds:document.composition?.events.map(event=>event.id)};
  if(kind==='event')return document.composition?.events.find(event=>event.id===id)??null;
  if(kind==='track')return document.arrangement?.tracks.find(track=>track.id.toLowerCase()===id.toLowerCase())??null;
  const clip=document.arrangement?.clips.find(clip=>clip.id.toLowerCase()===id.toLowerCase());
  return kind==='clip_source'?clip?.source??null:clip??null;
}
/** Called only with materialized documents. Hashes bind each claimed capability
 * to an actual command target delta, including the exact input and output root. */
export function productionStageCapabilityProof({operation,beforeDocument,afterDocument}){
  const effects=[],add=(capability,commandIndex,commandType,targetKind,targetId)=>{
    if(targetKind!=='event')targetId=targetId.toLowerCase();
    const beforeHash=productionHash(stageTarget(beforeDocument,targetKind,targetId)),afterHash=productionHash(stageTarget(afterDocument,targetKind,targetId));
    if(beforeHash!==afterHash)effects.push({capability,commandIndex,commandType,targetKind,targetId,beforeHash,afterHash});
  };
  if(operation.kind==='edit_composition'&&operation.parameters.schemaVersion===2){
    operation.parameters.commands.forEach((command,index)=>command.changes.forEach(change=>add('canonical_composition',index,command.type,'event',change.eventId)));
  }else if(operation.kind==='edit_composition'&&operation.parameters.schemaVersion===3){
    operation.parameters.commands.forEach((command,index)=>add('canonical_composition',index,command.type,'structure','song'));
  }else if(sourceOperationKinds.has(operation.kind)){
    const audible=new Set(afterDocument.arrangement?activeArrangementClips(afterDocument.arrangement).map(clip=>clip.id.toLowerCase()):[]);
    (operation.parameters.operations??[]).forEach((command,index)=>{
      const targets=command.type==='add_track'?[['track',command.track.id]]:command.type==='set_track'?[['track',command.trackId]]:
        [['clip',command.clip?.id],['clip',command.clipId],['clip',command.newClipId],['clip',command.leftClipId],['clip',command.rightClipId]].filter(([,id])=>id);
      for(const [kind,id]of targets)add('original_clip_arrangement',index,command.type,kind,id);
      const placedId=command.clip?.id??command.newClipId;
      if(placementCommands.has(command.type)&&placedId&&!stageTarget(beforeDocument,'clip',placedId)&&audible.has(placedId.toLowerCase()))add('original_audio_placement',index,command.type,'clip_source',placedId);
    });
  }
  return freezeProduction({schemaVersion:1,compilerVersion:PRODUCTION_STAGE_CAPABILITY_VERSION,operationId:operation.id,operationHash:productionHash(operation),inputDocumentHash:productionHash(beforeDocument),outputDocumentHash:productionHash(afterDocument),capabilities:[...new Set(effects.map(effect=>effect.capability))].sort(),effects});
}
/** Later stages cannot erase the only result supporting a hard requirement. */
export function productionStageSurvivingCapabilities(proof,document,originalDocument){
  if(!originalDocument)reject('production_stage_changed','Final capability coverage requires the immutable original Song root.');
  const audible=new Set(document.arrangement?activeArrangementClips(document.arrangement).map(clip=>clip.id.toLowerCase()):[]);
  return [...new Set(proof.effects.filter(effect=>{
    if(productionHash(stageTarget(document,effect.targetKind,effect.targetId))!==effect.afterHash||productionHash(stageTarget(originalDocument,effect.targetKind,effect.targetId))===effect.afterHash)return false;
    return effect.capability!=='original_audio_placement'||(!stageTarget(originalDocument,'clip',effect.targetId)&&audible.has(effect.targetId.toLowerCase()));
  }).map(effect=>effect.capability))].sort();
}

function validatedStageDecision({source,decision:rawDecision}){
  if(!source?.document||!source.songId||!source.baseRevisionId)reject('production_source_missing','Load the admitted original Song root before staging.');
  const decision=validateProductionDecision(rawDecision??source.document.production,{references:source.references??[],document:source.document,songId:source.songId});
  const binding=currentBinding(source,decision,createProductionCapabilityManifest({}, {references:source.references??[]}));
  if(mismatchedBinding(decision,binding,source).length)reject('production_compilation_stale','The staged decision differs from its admitted original Song root.');
  if(decision.application||!decision.operations.length)reject('production_stage_unsupported','Only an unapplied operation graph can be staged.');
  const capabilities=new Set(decision.operations.flatMap(productionStageCommandCapabilities));
  if(decision.intent.hardRequirements.some(item=>!capabilities.has(item.capability))||decision.operations.some(op=>!sourceOperationKinds.has(op.kind)&&!(op.kind==='edit_composition'&&[2,3].includes(op.parameters.schemaVersion))))reject('production_stage_unsupported','The staged adapter supports existing-event and explicit existing-occurrence composition edits with bounded original source operations; rendering stages need a separate qualified adapter.');
  if(decision.openIssues.some(issue=>['capability','missingEvidence','permission','userChoice'].includes(issue.kind))||decision.operations.some(op=>op.unresolvedAssumptions.length))reject('production_stage_review_required','Resolve required choices, permissions and evidence before staging this graph.');
  validateProductionCompositionTargets(decision,source.document);
  for(const op of decision.operations){
    const allowed=productionStageCommandCapabilities(op);
    if(op.requiredCapabilities.some(value=>!allowed.includes(value))||op.preserveAssertions.some(assertion=>assertion.guarantee!=='direction'))reject('production_stage_unsupported','A staged node cannot establish an unsupported audio capability or a separate exact preservation proof.');
    if(op.kind==='edit_composition'){
      const p=validateProductionCompositionBatch(op.parameters);
      if(requireUuid(p.baseRevisionId,'parameters.baseRevisionId')!==requireUuid(decision.binding.baseRevisionId,'binding.baseRevisionId')||p.planHash!==decision.binding.planHash||p.compositionHash!==decision.binding.compositionHash)reject('production_compilation_stale','Every staged composition payload retains the original admitted root bindings.');
      if(op.sourceRanges.length)reject('production_composition_source_not_consumed','Symbolic stages cannot claim consumption of waveform sample intervals.');
    }else if(!validateProductionArrangementBatch(op.parameters.operations??[]).length)reject('production_source_batch_required','Each source stage needs an explicit operation batch.');
  }
  return decision;
}

/** Internal graph primitive. The stage coordinator must certify stagedDocument
 * as the exact preceding server-owned stage output. Original proposal pins are
 * validated once again and never rewritten to masquerade as staged inputs. */
export function materializeProductionStageOperation({source,decision:rawDecision,operationId,stagedDocument}){
  const decision=validatedStageDecision({source,decision:rawDecision}),operation=decision.operations.find(op=>op.id===operationId);
  if(!operation)reject('production_stage_unsupported','The staged operation is absent from the admitted graph.');
  if(!stagedDocument||stableJson(stagedDocument.production??null)!==stableJson(source.document.production??null))reject('production_stage_changed','Intermediate stages must retain the exact original proposal.');
  assertSongRevisionPreservation(source.document,stagedDocument);
  const before=clone(stagedDocument);let afterDocument,batch,reconciliation;
  if(operation.kind==='edit_composition'){
    batch=operation.parameters.commands;
    const compiled=operation.parameters.schemaVersion===3
      ?compileRationalStructureEdit({document:before,command:batch[0],baseRevisionId:decision.binding.baseRevisionId,references:source.references??[]})
      :compileRationalCompositionBatch({document:before,commands:batch,baseRevisionId:decision.binding.baseRevisionId});
    afterDocument=compiled.afterDocument;
    if(operation.parameters.schemaVersion===3)reconciliation={...compiled.reconciliation,eventLineage:compiled.lineage};
  }else{
    batch=operation.parameters.operations;
    const initial=before.arrangement??{schemaVersion:1,id:stableUuid(`production-arrangement:${requireUuid(source.songId,'songId')}`),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[],clips:[]};
    const arrangement=applyArrangementOperations(initial,batch);
    assertOperationSourceUse(operation,decision,source.references??[],initial,arrangement);
    assertIntroducedSourceIntervals({before:initial,arrangement,sourceOperations:[operation],references:source.references??[]});
    afterDocument={...before,arrangement};
  }
  if(before.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(before,afterDocument);
  assertSongRevisionPreservation(before,afterDocument);assertSongRevisionPreservation(source.document,afterDocument);
  const capabilityProof=productionStageCapabilityProof({operation,beforeDocument:before,afterDocument});
  if(operation.requiredCapabilities.some(capability=>!capabilityProof.capabilities.includes(capability)))reject('production_stage_capability_unproven','The operation result does not establish every required capability. Unchanged targets and non-placement commands cannot substitute for a real edit or placement.');
  const receipt={schemaVersion:1,operationId:operation.id,kind:operation.kind,originalDecisionHash:productionHash(decision),operationHash:productionHash(operation),inputPlanHash:productionHash(productionPlanContent(before)),outputPlanHash:productionHash(productionPlanContent(afterDocument)),batchHash:productionHash(batch),capabilityProof,...(reconciliation?{reconciliation}:{})};
  return freezeProduction({afterDocument,receipt});
}

/** Deliberate publication only. The coordinator verifies every intermediate
 * receipt and output; finalization additionally requires exact node coverage,
 * dependency order and the last complete staged document hash. */
export function finalizeProductionStages({source,decision:rawDecision,stagedDocument,graphHash,manifestHash,outputs}){
  const decision=validatedStageDecision({source,decision:rawDecision});
  for(const value of [graphHash,manifestHash])if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))reject('production_stage_changed','Stage graph and manifest require exact SHA-256 identities.');
  if(!Array.isArray(outputs)||outputs.length!==decision.operations.length)reject('production_stage_changed','Final publication must include every admitted operation exactly once.');
  const seen=new Set(),proofs=[];let replayDocument=source.document;
  for(const output of outputs){
    if(!output||Object.keys(output).some(key=>!['operationId','kind','outputHash'].includes(key)))reject('production_stage_changed','Invalid stage output receipt.');
    const op=decision.operations.find(op=>op.id===output.operationId);
    if(!op||seen.has(op.id)||op.kind!==output.kind||op.dependencies.some(dep=>!seen.has(dep))||!/^[a-f0-9]{64}$/.test(output.outputHash??''))reject('production_stage_changed','Stage outputs must cover the original graph once in dependency order.');
    const replay=materializeProductionStageOperation({source,decision,operationId:op.id,stagedDocument:replayDocument});
    if(productionHash(replay.afterDocument)!==output.outputHash)reject('production_stage_changed','A retained stage differs from its exact deterministic operation result.');
    proofs.push(replay.receipt.capabilityProof);replayDocument=replay.afterDocument;
    seen.add(op.id);
  }
  if(!stagedDocument||outputs.at(-1).outputHash!==productionHash(stagedDocument)||stableJson(stagedDocument.production??null)!==stableJson(source.document.production??null))reject('production_stage_changed','Final staged document differs from its exact retained output.');
  const covered=new Set(proofs.flatMap(proof=>productionStageSurvivingCapabilities(proof,stagedDocument,source.document)));
  if(decision.intent.hardRequirements.some(requirement=>!covered.has(requirement.capability)))reject('production_stage_capability_unproven','Every hard requirement needs an admitted operation with a verified result that survives in the final candidate.');
  const afterDocument=clone(stagedDocument);
  if(source.document.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(source.document,afterDocument);
  const application={schemaVersion:1,kind:'production_staged_application',originalDecisionHash:productionHash(decision),graphHash,manifestHash,appliedFromRevisionId:requireUuid(source.baseRevisionId,'baseRevisionId'),afterPlanHash:productionHash(productionPlanContent(afterDocument)),operations:clone(outputs)};
  const operations=decision.operations.map(op=>({...clone(op),parameters:op.kind==='edit_composition'?{compositionHash:productionHash(afterDocument.composition),partIds:op.parameters.schemaVersion===3?afterDocument.composition.parts.map(part=>part.id):[...new Set(op.parameters.commands.map(command=>command.partId))],eventIds:op.parameters.schemaVersion===3?[]:op.parameters.commands.flatMap(command=>command.changes.map(change=>change.eventId))}:{}}));
  afterDocument.production=validateProductionDecision({...clone(decision),binding:createProductionBinding({...source,document:afterDocument}),operations,application},{references:source.references??[],document:afterDocument,songId:source.songId});
  if(source.document.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(source.document,afterDocument);
  assertSongRevisionPreservation(source.document,afterDocument);
  return freezeProduction({afterDocument,application});
}

function materializeCompositionEdits({decision:rawDecision,source},previewOnly){
  if(!source?.document||!source.songId||!source.baseRevisionId)reject('production_source_missing','Load the current saved Song before applying composition changes.');
  const decision=validateProductionDecision(rawDecision??source.document.production,{references:source.references??[],document:source.document,songId:source.songId});
  const binding=currentBinding(source,decision,createProductionCapabilityManifest({}, {references:source.references??[]}));
  if(mismatchedBinding(decision,binding,source).length)reject('production_compilation_stale','The composition proposal differs from the current Song, sources or protection rules.');
  const selected=decision.operations.filter(op=>op.kind==='edit_composition'&&[2,3,4].includes(op.parameters.schemaVersion));
  if(decision.application||!selected.length||(!previewOnly&&selected.length!==decision.operations.length))reject('production_composition_batch_required','Apply requires a pending explicit composition command batch. Legacy target-only metadata and mixed source, performer or generation operations are not executable by this adapter.');
  if(!previewOnly&&(decision.openIssues.some(issue=>['capability','missingEvidence','permission','userChoice'].includes(issue.kind))||selected.some(op=>op.unresolvedAssumptions.length)))reject('production_composition_review_required','Resolve required capabilities, evidence, permissions and musical choices before applying this composition batch.');
  for(const capability of decision.intent.hardRequirements.map(item=>item.capability))if(capability!=='canonical_composition')reject('production_composition_capability_unsupported','This symbolic edit cannot satisfy an additional audio or performance requirement.');
  validateProductionCompositionTargets(decision,source.document);
  const commands=[];
  for(const operation of selected){
    const parameters=validateProductionCompositionBatch(operation.parameters);
    if(requireUuid(parameters.baseRevisionId,'parameters.baseRevisionId')!==requireUuid(decision.binding.baseRevisionId,'binding.baseRevisionId')||parameters.planHash!==decision.binding.planHash||parameters.compositionHash!==decision.binding.compositionHash)reject('production_compilation_stale','Every executable composition command must bind the same original revision, complete Plan and composition as the admitted decision.');
    if(operation.sourceRanges.length)reject('production_composition_source_not_consumed','A symbolic edit does not consume waveform sample intervals. Use source evidence or a separately admitted audio adapter.');
    if(operation.requiredCapabilities.some(capability=>capability!=='canonical_composition')||operation.preserveAssertions.some(assertion=>assertion.guarantee!=='direction'))reject('production_composition_capability_unsupported','This edit cannot prove a separate acoustic capability or material-level exact guarantee; saved composition/source locks are still enforced.');
    commands.push(...parameters.commands);
  }
  const beforeDocument=clone(source.document);
  const structural=commands.some(command=>command.type==='edit_rational_structure');
  const phrase=commands.some(command=>command.type==='replace_rational_phrase');
  if(structural&&commands.length!==1)reject('production_composition_batch_unsupported','Apply one explicit structural command at a time; combining structural commands or event edits requires a separately reconciled base.');
  const compiled=structural?compileRationalStructureEdit({document:beforeDocument,command:commands[0],baseRevisionId:decision.binding.baseRevisionId,references:source.references??[]}):compileRationalCompositionBatch({document:beforeDocument,commands,baseRevisionId:decision.binding.baseRevisionId});
  const afterDocument=compiled.afterDocument;
  if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
  const application={schemaVersion:1,kind:'production_composition_application',originalDecisionHash:productionHash(decision),batchHash:productionHash(commands),appliedFromRevisionId:requireUuid(source.baseRevisionId,'baseRevisionId'),beforeCompositionHash:productionHash(beforeDocument.composition),afterCompositionHash:productionHash(afterDocument.composition),operations:clone(commands)};
  if(phrase)application.reconciliation={beforePlanHash:productionHash(productionPlanContent(beforeDocument)),afterPlanHash:productionHash(productionPlanContent(afterDocument)),eventLineage:compiled.lineage,deletedEventIds:compiled.deletedEventIds};
  if(structural)application.reconciliation={beforePlanHash:productionHash(productionPlanContent(beforeDocument)),afterPlanHash:productionHash(productionPlanContent(afterDocument)),eventLineage:compiled.lineage};
  const appliedDecision={...clone(decision),binding:createProductionBinding({...source,document:afterDocument}),operations:decision.operations.map(op=>selected.includes(op)?{...clone(op),parameters:{compositionHash:application.afterCompositionHash,partIds:structural?afterDocument.composition.parts.map(part=>part.id):[...new Set(op.parameters.commands.map(command=>command.partId))],eventIds:structural?[]:phrase?compiled.candidateEventIds:op.parameters.commands.flatMap(command=>command.changes.map(change=>change.eventId))}}:clone(op)),application};
  afterDocument.production=validateProductionDecision(appliedDecision,{references:source.references??[],document:afterDocument,songId:source.songId});
  if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
  assertSongRevisionPreservation(beforeDocument,afterDocument);
  return freezeProduction({beforeDocument,afterDocument,application});
}
function compileCompositionProduction({decision,source,report}){
  let preview;
  try{preview=materializeProductionComposition({decision,source});}
  catch(error){report.status='capability_blocked';report.unsatisfiedRequirements=[requirement('composition:materialization',error.code??'composition_edit_invalid',error.message)];return finish(report);}
  const effective={adapter:'existing_composition_v3',parameterVersion:decision.operations[0].parameters.schemaVersion,baseRevisionId:decision.binding.baseRevisionId,planHash:decision.binding.planHash,compositionHash:decision.binding.compositionHash,commands:preview.application.operations,afterCompositionHash:preview.application.afterCompositionHash,...(preview.application.reconciliation?{reconciliation:preview.application.reconciliation}:{})};
  report.exactEffectiveInput=stableJson(effective);report.exactEffectiveInputHash=sha256Hex(report.exactEffectiveInput);
  report.effectiveMusicalInputHash=productionHash(preview.afterDocument.composition);
  report.execution={...report.execution,adapter:'existing_composition_v3',requiresDeliberateApply:true,producesAudio:false};
  report.operations=decision.operations.map(op=>({decisionOperationId:op.id,kind:op.kind,status:'compiled',selectedExistingAdapter:'existing_composition_v3',conditioningKind:'typed_symbolic_edit',exactEffectiveInputHash:report.exactEffectiveInputHash,consumedSourceHashes:[],encodedControls:clone(op.parameters.commands),advisoryControls:[],notTransmitted:['No audio provider or rendering operation'],conversionLosses:[],expectedOutputs:[{kind:'editable_composition_revision',reviewState:'review_required',audioProduced:false}],validationChecks:[{check:'same_base_command_replay_and_protection',passed:true}]}));
  report.qualification.inputContract='compiled_exact_bytes';report.status='executable';
  return finish(report);
}

function assertIntroducedSourceIntervals({before,arrangement,sourceOperations,references}){
  for (const clip of arrangement.clips) {
    const sameSource = candidate => candidate && requireUuid(candidate.assetId, 'source.assetId') === requireUuid(clip.source.assetId, 'clip.source.assetId') && candidate.sha256.toLowerCase() === clip.source.sha256.toLowerCase() && candidate.sampleRateHz === clip.source.sampleRateHz && Number(candidate.startSample) <= clip.source.startSample && Number(candidate.endSample) >= clip.source.endSample;
    const existing = (before?.clips ?? []).some(old => sameSource(old.source));
    const declared = sourceOperations.flatMap(op => op.sourceRanges).some(range => { const ref = references.find(ref => ref.id === range.referenceId); return sameSource({ assetId: ref?.assetId ?? ref?.sourceAsset?.assetId, sha256: range.originalSha256, sampleRateHz: range.sampleRateHz, startSample: range.startSample, endSample: range.endSample }); });
    if (!existing && !declared) reject('production_source_range_not_authorized', 'A source edit introduces an asset or interval outside the declared original source selection.');
  }
}
function materializeSourceEdits({ decision: rawDecision, source }, previewOnly) {
  const decision = validateProductionDecision(rawDecision ?? source.document.production, { references: source.references ?? [], document: source.document, songId: source.songId });
  const binding = currentBinding(source, decision, createProductionCapabilityManifest({}, {references:source.references??[]}));
  if (mismatchedBinding(decision, binding, source).length) reject('production_compilation_stale', 'The saved source-edit decision no longer matches the current Song, references or protection rules.');
  if (decision.application || !decision.operations.some(op=>sourceOperationKinds.has(op.kind)) || (!previewOnly && decision.operations.some(op => !sourceOperationKinds.has(op.kind)))) reject('production_source_batch_required', 'Apply requires a pending explicit source-edit decision, without mixed generation or waveform transformation.');
  const ordered = [], seen = new Set();
  const visit = op => { if (seen.has(op.id)) return; op.dependencies.forEach(id => visit(decision.operations.find(x => x.id === id))); seen.add(op.id); ordered.push(op); }; decision.operations.forEach(visit);
  const sourceOperations=ordered.filter(op=>sourceOperationKinds.has(op.kind));
  const operations = validateProductionArrangementBatch(sourceOperations.flatMap(op => op.parameters.operations ?? []));
  if (!operations.length) reject('production_source_batch_required', 'The saved production decision has no typed source edits to apply.');
  const beforeDocument = clone(source.document), before = beforeDocument.arrangement ?? null;
  const initial = before ?? { schemaVersion: 1, id: stableUuid(`production-arrangement:${requireUuid(source.songId, 'songId')}`), renderSampleRateHz: 48000,
    grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [], meterMap: [], alignmentState: 'planned' }, tracks: [], clips: [] };
  let arrangement=initial;
  for(const operation of sourceOperations){const beforeOperation=arrangement;arrangement=applyArrangementOperations(arrangement,operation.parameters.operations??[]);assertOperationSourceUse(operation,decision,source.references??[],beforeOperation,arrangement);}
  // New or expanded source intervals must remain inside declared immutable material,
  // or an already present clip's exact source interval. Repository ownership/decode checks still run at append.
  assertIntroducedSourceIntervals({before,arrangement,sourceOperations,references:source.references??[]});
  const application = { schemaVersion: 1, kind: 'production_arrangement_application', originalDecisionHash: productionHash(decision), batchHash: productionHash(operations), appliedFromRevisionId: requireUuid(source.baseRevisionId, 'baseRevisionId'), beforeArrangementHash: productionHash(before), afterArrangementHash: productionHash(arrangement), operations };
  const afterDocument = { ...clone(beforeDocument), arrangement };
  if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
  const appliedDecision = { ...clone(decision), binding: createProductionBinding({ ...source, document: afterDocument }), operations: decision.operations.map(op => sourceOperationKinds.has(op.kind) ? ({ ...clone(op), parameters: {} }) : clone(op)), application };
  afterDocument.production = validateProductionDecision(appliedDecision, { references: source.references ?? [], document: afterDocument, songId: source.songId });
  if(beforeDocument.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(beforeDocument,afterDocument);
  assertSongRevisionPreservation(beforeDocument, afterDocument);
  return freezeProduction({ beforeDocument, afterDocument, application });
}
