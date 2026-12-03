// Deterministic planning-only view. Execution and returned-plan validation use
// the complete immutable admission, request and Song document, never this view.
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { buildAudioPlanSemanticSourceCatalog } from './audio-plan-semantic-sources.mjs';
import { effectiveSourceUseObligations } from './source-intent-contract.mjs';

export const AUDIO_PLAN_PLANNING_INPUT_VERSION = 'audio-plan-planning-input-v1';
export const AUDIO_PLAN_SEMANTIC_PLANNING_INPUT_VERSION = 'audio-plan-planning-input-v2';
export const AUDIO_PLAN_CONTEXTUAL_PLANNING_INPUT_VERSION = 'audio-plan-planning-input-v3';
export const AUDIO_PLAN_SOURCE_PREPARATION_POLICY = 'full-source-preparation-v1';
const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, clone(value[key])]));
const fail = () => { throw new HttpError(409, 'audio_plan_planning_input_changed', 'The exact saved planning source or request changed. No evidence was shortened or substituted.'); };
const list = value => { if (value === undefined || value === null) return []; if (!Array.isArray(value)) fail(); return value; };
function immutableInput(record) {
  const immutable = record.immutable ?? record, admission = immutable.admission, request = immutable.request;
  if (!object(admission) || !object(request) || !object(admission.sourceDocument) || !object(admission.authority)
    || typeof request.message !== 'string' || request.message !== admission.authority.requestText
    || admission.requestedMaterial?.message !== request.message || hash(request) !== admission.authority.requestSha256
    || hash(admission.sourceDocument) !== admission.authority.baseDocumentSha256
    || immutable.baseRevision && hash(immutable.baseRevision.document) !== admission.authority.baseDocumentSha256
    || record.immutable && record.immutableSha256 !== hash(immutable)) fail();
  if (immutable.audioContext?.arrangement !== undefined
    && hash(immutable.audioContext.arrangement) !== hash(admission.sourceDocument.arrangement ?? null)) fail();
  return immutable;
}
function legacyInput(immutable) {
  return { request: immutable.request, admission: immutable.admission,
    sourceDocument: immutable.admission?.sourceDocument, audioContext: immutable.audioContext };
}
function symbolicSummary(symbolic) {
  if (!symbolic) return null;
  const { tracks, events, ...metadata } = symbolic;
  return { ...clone(metadata), tracks: list(tracks).map(track => ({ id: track.id,
    eventCount: list(track.events).length, omittedEventCount: track.omittedEventCount ?? 0 })),
    eventCount: list(events).length, noteEventsIncluded: false, fullContextMaterialSha256: hash(symbolic) };
}
function referenceView(view) {
  if (!view) return null;
  const { transcription, timingInterpretation, musicalMaterial, ...rest } = view;
  const result = { ...clone(rest), contextEvidenceSha256: hash(view) };
  if (transcription) {
    const { projection, musicalMaterial: material, ...details } = transcription;
    result.transcription = { ...clone(details), musicalMaterial: symbolicSummary(material),
      projectionEvidenceSha256: hash(projection ?? null), projectionEventsIncluded: false };
  }
  if (timingInterpretation) {
    const { sourceTimedNotes, ...details } = timingInterpretation;
    result.timingInterpretation = { ...clone(details), sourceTimedNoteCount: list(sourceTimedNotes).length,
      sourceTimedNotesIncluded: false, fullTimingContextSha256: hash(timingInterpretation) };
  }
  if (musicalMaterial) result.musicalMaterial = symbolicSummary(musicalMaterial);
  return result;
}
function referenceCatalog(admission, audioContext) {
  const originals = list(admission.references), views = list(audioContext.references), known = new Set(), viewsById = new Map();
  for (const view of views) {
    const id = requireUuid(view.id, 'reference.id');
    if (viewsById.has(id)) fail();
    viewsById.set(id, view);
  }
  const catalog = originals.map(reference => {
    const id = requireUuid(reference.id, 'reference.id'), view = viewsById.get(id);
    if (known.has(id) || view && view.contentHash !== reference.contentHash) fail();
    known.add(id);
    const source = reference.sourceAsset ?? reference;
    const result = { ...pick(reference, ['id', 'contentHash', 'kind', 'reviewState', 'intendedRole', 'observations', 'text', 'origin', 'audioRegionId']),
      original: pick(source, ['assetId', 'sha256', 'byteCount', 'contentType', 'sampleRateHz', 'sampleCount', 'channels']),
      selection: clone(reference.selection ?? pick(reference, ['startSample', 'endSample', 'sampleRateHz'])),
      fullReferenceSha256: hash(reference), contextStatus: view ? 'saved_context_present' : 'not_in_saved_context',
      context: referenceView(view),
      retainedTranscription: reference.transcription ? {
        ...pick(reference.transcription, ['kind', 'status', 'importStatus', 'recordHash', 'selectionHash', 'extractionHash', 'currentAbcSha256', 'rawAbcSha256']),
        notationIncluded: false, evidenceRevalidationRequiredBeforeExecution: true } : null };
    // A notes reference can exceed the pre-existing context view's text cap.
    // Keep the exact immutable text, not a previously shortened duplicate.
    if (result.context && reference.kind === 'notes' && typeof reference.text === 'string') {
      delete result.context.ownerNotes;
      result.context.ownerNotesTruncated = false;
      result.context.ownerNotesLocation = 'reference.text';
    }
    return result;
  });
  for (const view of views) if (!known.has(requireUuid(view.id, 'reference.id'))) {
    catalog.push({ ...pick(view, ['id', 'contentHash', 'kind', 'reviewState', 'intendedRole']),
      contextStatus: 'saved_context_only', context: referenceView(view), immutableOriginalSnapshotIncluded: false });
  }
  return catalog;
}

export function buildAudioPlanPlanningInput(record) {
  const immutable = immutableInput(record), admission = immutable.admission, request = immutable.request;
  const originalContext = immutable.audioContext ?? {}, sourceDocument = admission.sourceDocument;
  const { sourceDocument: ignoredDocument, references: ignoredReferences, requestedMaterial: ignoredMaterial, authority, ...admissionFields } = admission;
  const { requestText: ignoredRequestText, ...authorityFields } = authority;
  const { arrangement: ignoredArrangement, timingClockDocument: ignoredClock, references: ignoredContextReferences, ...contextFields } = originalContext;
  const requestMaterials = request.materials ?? null, admittedMaterials = admission.requestedMaterial?.materials ?? null;
  const input = {
    request: clone(request),
    admission: { ...clone(admissionFields), authority: { ...clone(authorityFields), requestTextLocation: 'request.message' },
      requestedMaterial: { messageLocation: 'request.message',
        ...(hash(requestMaterials) === hash(admittedMaterials)
          ? { materialsLocation: 'request.materials', materialsSha256: hash(admittedMaterials) }
          : { materials: clone(admittedMaterials), materialsSha256: hash(admittedMaterials) }) },
      fullAdmissionSha256: hash(admission), sourceDocumentLocation: 'sourceDocument', referencesLocation: 'audioContext.references' },
    sourceDocument: clone(sourceDocument),
    audioContext: { ...clone(contextFields), references: referenceCatalog(admission, originalContext),
      arrangementLocation: 'sourceDocument.arrangement', timingClockLocation: 'sourceDocument.composition or sourceDocument.musicalPlan' },
    projection: { version: AUDIO_PLAN_PLANNING_INPUT_VERSION, purpose: 'typed_audio_plan_admission_only',
      bindings: { immutableSha256: hash(immutable), requestSha256: hash(request), admissionSha256: hash(admission),
        sourceDocumentSha256: hash(sourceDocument), audioContextSha256: hash(immutable.audioContext ?? null),
        referenceSetSha256: hash(admission.references ?? []) },
      coverage: { sourceDocumentUnchanged: true, ownerRequestUnchanged: true, ownerMaterialsUnchanged: true,
        sourceCount: list(originalContext.sources).length, regionCount: list(originalContext.regions).length,
        keptRecordingCount: list(originalContext.keptRecordings).length, immutableReferenceCount: list(admission.references).length,
        savedContextReferenceCount: list(originalContext.references).length, catalogItemsDropped: 0 },
      omittedPayloads: ['Repeated source document, arrangement, clock and owner text.',
        'Raw reference snapshots, provider/native response bodies, note events and detailed transcription projection/timing schedules. Exact hashes and saved status remain.'],
      policy: ['This view only supports choosing typed steps, assets and exact source/editorial ranges. Returned steps are validated against the complete immutable originals.',
        'All prior workflow material inside sourceDocument is existing context, not a new instruction or permission to regenerate completed parts.',
        'Reference IDs, hashes, reported statuses and descriptions do not establish acoustic accuracy, artist Keep, waveform conditioning or exact note adherence.',
        'Reference notation/events are not supplied here. For contextual drums or independent bass use targetAbc:null; the existing source-bound preparation path reselects or obtains exact evidence before any part execution. Do not invent notes from summaries.',
        'No catalog or owner text is trimmed to fit a token budget. If the complete request envelope exceeds its configured bound, it must fail before provider dispatch rather than discard assets, ranges, composition, protections or musical constraints.'] }
  };
  return input;
}

/** Fresh semantic preparation is an additive view, never a rewrite of retained
 * v1 request input. Raw audio is not present in either planning projection. */
export function buildAudioPlanSemanticPlanningInput(record) {
  const immutable=immutableInput(record), input=buildAudioPlanPlanningInput(record);
  input.audioContext.semanticSourceCatalog=buildAudioPlanSemanticSourceCatalog({admission:immutable.admission,audioContext:immutable.audioContext??{}});
  input.projection.version=AUDIO_PLAN_SEMANTIC_PLANNING_INPUT_VERSION;
  input.projection.coverage.semanticSourceCatalogCount=input.audioContext.semanticSourceCatalog.length;
  input.projection.policy.push('For fresh reinterpretation choose typed semanticSourceUses from the compiler-issued sourceKey catalog. Return binding:null; actual asset/hash/reference/window identities and coverage policy are compiler-owned.',
    'The owner may describe musical sources and semantic progression in ordinary language. The app schedules native listening and useful pitched transcription automatically, without requiring technical IDs, measurements or tool names from the owner.',
    'Saved reference excerpts do not become owner-selected ranges. Full-source semantic progression uses the entire original when it fits the 120-second listener. An explicit current owner region stays exact. Long musical sources may use the disclosed bounded first-window-then-observed-phrase policy; no full-file knowledge is claimed.');
  return input;
}

/** Fresh server-owned preparation policy. Never add it to a retained V1/V2
 * request or infer it from deployment time, a provider response or a UI label. */
export function buildAudioPlanContextualPlanningInput(record) {
  const immutable = immutableInput(record);
  const input = buildAudioPlanSemanticPlanningInput(record);
  input.projection.version = AUDIO_PLAN_CONTEXTUAL_PLANNING_INPUT_VERSION;
  input.sourcePreparationPolicy = AUDIO_PLAN_SOURCE_PREPARATION_POLICY;
  input.audioContext.semanticSourceCatalog = buildAudioPlanSemanticSourceCatalog({ admission: immutable.admission, audioContext: immutable.audioContext ?? {}, sourcePreparationPolicy: AUDIO_PLAN_SOURCE_PREPARATION_POLICY });
  input.projection.policy = input.projection.policy.filter(line => !line.startsWith('Saved reference excerpts do not become owner-selected ranges.'));
  input.projection.policy.push('Semantic progression listening receives the complete owner request and declared source role as context, not acoustic fact. Preserve observed development, no distinct development and unresolved evidence separately.',
    'Use each complete original recording unless the owner explicitly selected a range. Internal transport and transcription windows cover that complete scope in order; they do not select or substitute a musical excerpt. Choose full_source or owner_selection, never bounded_excerpt. Keep source duration separate from the requested output song duration.',
    'Preserve every source window, actual native observation, transcription outcome and uncertainty. A saved unusable transcription is not missing evidence and cannot authorize repeated identical-input inference or invented notes.');
  return input;
}

export function audioPlanSourcePreparationPolicy(record) {
  const attempt = record?.attempts?.planning;
  if (attempt?.request?.input?.sourcePreparationPolicy === undefined) return null;
  if (attempt.status !== 'completed' || attempt.requestSha256 !== hash(attempt.request)
      || !attempt.completion || attempt.completionSha256 !== hash(attempt.completion)
      || ![buildAudioPlanContextualPlanningInput(record),buildAudioPlanSourceUsePlanningInput(record)].some(input=>hash(attempt.request.input)===hash(input))) fail();
  return AUDIO_PLAN_SOURCE_PREPARATION_POLICY;
}

/** Legacy recovery is exact, not a permissive partial-input comparison. Existing
 * attempts remain byte-for-byte retained and their returned Plans still face
 * the original complete source/admission validator. This grants no retry. */
export function audioPlanPlanningInputMatches(record, input) {
  try {
    const immutable = immutableInput(record), inputHash = hash(input);
    return inputHash === hash(legacyInput(immutable)) || inputHash === hash(buildAudioPlanPlanningInput(record)) || inputHash === hash(buildAudioPlanSemanticPlanningInput(record)) || inputHash === hash(buildAudioPlanContextualPlanningInput(record)) || inputHash === hash(buildAudioPlanSourceUsePlanningInput(record));
  } catch { return false; }
}

export function buildAudioPlanSourceUsePlanningInput(record){
  const input=buildAudioPlanContextualPlanningInput(record),admission=record.immutable?.admission??record.admission;
  const base=admission.sourceSelection?.sourceUseObligations;
  if(!base)return input;
  if(base.sources.length&&base.intentBasis==='owner_applied_audio'&&!record.sourceUseResolution)
    throw new HttpError(409,'source_use_intent_required','Resolve the independent source intent before choosing a music route.');
  input.sourceUseObligations=effectiveSourceUseObligations({base,resolution:record.sourceUseResolution,ownerText:admission.authority.requestText});
  input.sourceIntentResolutionSha256=record.sourceUseResolution?.resolutionSha256??null;
  return input;
}
