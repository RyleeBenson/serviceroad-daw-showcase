import { compositionSourcePlan } from './composition-authority.mjs';
import {compileProductionDecision,productionAdvisoryLines} from './production-compiler.mjs';
import {compiledStylePolicy,stylePolicyLimit,RAW_STYLE_POLICY} from './request-style-policy.mjs';
import {effectiveMusicalPlan,validateMusicalSectionDefinitions} from './musical-plan-sections.mjs';
import { HttpError, rendererRequest, sha256Hex, stableJson, validateGenerationInput } from './domain.mjs';
import { assessRendererCapabilities } from './renderer-snapshot.mjs';
import { compileCompositionProjection, compositionProjectionText } from './composition-projection.mjs';
import { validateNativeYue2Abc } from './native-yue2-abc-validation.mjs';
import {assertVocalPerformanceAdmission} from './vocal-alignment.mjs';
import { validateNativeHarmonyChoice } from './native-yue2-harmony.mjs';

export const COMMIT_COMPILER_VERSION = 10;
export const NATIVE_HARMONY_COMMIT_COMPILER_VERSION = 11;
export const evaluationSchema = {
  rating: new Set(['keep', 'maybe', 'reject']),
  legacyTraits: new Set(['song structure', 'chorus', 'verse', 'groove', 'vocals', 'tone', 'transitions']),
  traits: new Set(['structure', 'melody', 'harmony', 'lyrics', 'vocal_phrasing', 'groove', 'drums', 'bass', 'guitar', 'tone', 'dynamics', 'transitions', 'ending']),
  traitStates: new Set(['keep', 'change', 'unsure'])
};

const classifications = new Set(['READY', 'OPEN BY CHOICE', 'LIMITED BY RENDERER', 'BLOCKING']);

function item(classification, label, detail, items) {
  if (!classifications.has(classification)) throw new Error(`Unsupported readiness classification: ${classification}`);
  items.push({ classification, label, detail });
}

function requiredUuid(value, field) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'invalid_commit', `${field} must be a UUID.`);
  }
  return value.toLowerCase();
}

function normalizeCreatedAt(value) {
  const parsed = new Date(value);
  if (typeof value !== 'string' || !Number.isFinite(parsed.getTime())) {
    throw new HttpError(400, 'invalid_commit', 'createdAt must be a valid timestamp.');
  }
  return parsed.toISOString();
}

function normalizeManifestValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeManifestValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, normalizeManifestValue(entry)]));
  }
  return value;
}

// Commit manifests are hashed and stored using this same JSON-safe canonical form.
export function canonicalManifestJson(value) {
  return stableJson(normalizeManifestValue(value));
}

export function validateCommitEnvelope(body, { requireManifestHash = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_commit', 'A JSON object is required.');
  const allowed = ['planRevisionId', 'commitId', 'clientGenerationId', 'idempotencyKey', 'createdAt', 'settings', ...(requireManifestHash ? ['manifestSha256'] : [])];
  const unknown = Object.keys(body).filter(key => !allowed.includes(key));
  if (unknown.length) throw new HttpError(400, 'invalid_commit', `Unknown field(s): ${unknown.join(', ')}.`);
  const idempotencyKey = String(body.idempotencyKey || '').trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) throw new HttpError(400, 'invalid_commit', 'idempotencyKey must contain 8 to 200 characters.');
  const settings = body.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new HttpError(400, 'invalid_commit', 'settings must be an object.');
  const settingKeys = ['seed', 'cot', 'guidance_scale', 'num_inference_steps', 'semantic_min_tokens', 'semantic_max_tokens', 'unresolvedAsInstrumental', 'useCompositionProjection', 'compositionProjectionPartIds', 'compositionProjectionMode', 'compositionProjectionHarmony'];
  const unknownSettings = Object.keys(settings).filter(key => !settingKeys.includes(key));
  if (unknownSettings.length) throw new HttpError(400, 'invalid_commit', `Unknown setting(s): ${unknownSettings.join(', ')}.`);
  const seed = Number(settings.seed);
  const guidance = Number(settings.guidance_scale);
  const steps = Number(settings.num_inference_steps);
  const minTokens = Number(settings.semantic_min_tokens);
  const maxTokens = Number(settings.semantic_max_tokens);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed >= 2 ** 53) throw new HttpError(400, 'invalid_commit', 'settings.seed must be a non-negative safe integer.');
  if (!['off', 'melody', 'full'].includes(settings.cot)) throw new HttpError(400, 'invalid_commit', 'settings.cot must be off, melody, or full.');
  if (!Number.isFinite(guidance) || guidance < 0 || guidance > 20) throw new HttpError(400, 'invalid_commit', 'settings.guidance_scale must be in [0, 20].');
  if (!Number.isInteger(steps) || steps < 1 || steps > 128) throw new HttpError(400, 'invalid_commit', 'settings.num_inference_steps must be in [1, 128].');
  if (!Number.isInteger(minTokens) || !Number.isInteger(maxTokens) || minTokens < 0 || maxTokens < minTokens || maxTokens > 32768) {
    throw new HttpError(400, 'invalid_commit', 'settings.semantic_min_tokens and semantic_max_tokens must be ordered integers in [0, 32768].');
  }
  if (typeof settings.unresolvedAsInstrumental !== 'boolean') throw new HttpError(400, 'invalid_commit', 'settings.unresolvedAsInstrumental must be a boolean.');
  if (settings.useCompositionProjection !== undefined && typeof settings.useCompositionProjection !== 'boolean') throw new HttpError(400, 'invalid_commit', 'settings.useCompositionProjection must be a boolean when provided.');
  const projectionMode = settings.compositionProjectionMode;
  if (projectionMode !== undefined && !['selected_parts', 'complete_score_experimental'].includes(projectionMode)) throw new HttpError(400, 'invalid_commit', 'Unknown composition projection mode.');
  const projectionPartLimit = projectionMode === 'complete_score_experimental' ? 64 : 2;
  let compositionProjectionHarmony;
  if (settings.compositionProjectionHarmony !== undefined) {
    if (settings.useCompositionProjection !== true || projectionMode === 'complete_score_experimental') throw new HttpError(400, 'invalid_commit', 'Explicit native harmony selection requires selected-parts composition projection; it cannot be ignored or applied to another notation source.');
    try { compositionProjectionHarmony = validateNativeHarmonyChoice(settings.compositionProjectionHarmony); }
    catch (error) { throw new HttpError(400, 'invalid_commit', error.message); }
    if (compositionProjectionHarmony.mode === 'canonical' && settings.cot !== 'full') throw new HttpError(400, 'invalid_commit', 'Selected native chord symbols require COT Full. Melody mode does not remove chords automatically.');
  }
  let compositionProjectionPartIds;
  if (settings.compositionProjectionPartIds !== undefined) {
    if (!Array.isArray(settings.compositionProjectionPartIds) || settings.compositionProjectionPartIds.length > projectionPartLimit) {
      throw new HttpError(400, 'invalid_commit', `settings.compositionProjectionPartIds exceeds the ${projectionPartLimit}-part bound for this explicit mode.`);
    }
    compositionProjectionPartIds = settings.compositionProjectionPartIds.map((value, index) => {
      if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(value)) throw new HttpError(400, 'invalid_commit', `settings.compositionProjectionPartIds[${index}] must be a stable part ID.`);
      return value;
    });
    if (new Set(compositionProjectionPartIds).size !== compositionProjectionPartIds.length) {
      throw new HttpError(400, 'invalid_commit', 'settings.compositionProjectionPartIds must not contain duplicate part IDs.');
    }
    if (compositionProjectionPartIds.length && settings.useCompositionProjection === false) {
      throw new HttpError(400, 'invalid_commit', 'Composition part IDs may only be submitted when useCompositionProjection is enabled.');
    }
  }
  const manifestSha256 = body.manifestSha256 == null ? null : String(body.manifestSha256).toLowerCase();
  if (requireManifestHash && !/^[a-f0-9]{64}$/.test(manifestSha256 || '')) throw new HttpError(400, 'invalid_commit', 'manifestSha256 must be a SHA-256 hex digest.');
  if (manifestSha256 && !/^[a-f0-9]{64}$/.test(manifestSha256)) throw new HttpError(400, 'invalid_commit', 'manifestSha256 must be a SHA-256 hex digest.');
  return {
    planRevisionId: requiredUuid(body.planRevisionId, 'planRevisionId'),
    commitId: requiredUuid(body.commitId, 'commitId'),
    clientGenerationId: requiredUuid(body.clientGenerationId, 'clientGenerationId'),
    idempotencyKey,
    createdAt: normalizeCreatedAt(body.createdAt),
    settings: {
      seed,
      cot: settings.cot,
      guidance_scale: guidance,
      num_inference_steps: steps,
      semantic_min_tokens: minTokens,
      semantic_max_tokens: maxTokens,
      unresolvedAsInstrumental: settings.unresolvedAsInstrumental,
      useCompositionProjection: settings.useCompositionProjection ?? false,
      ...(compositionProjectionPartIds !== undefined ? { compositionProjectionPartIds } : {}),
      ...(compositionProjectionHarmony !== undefined ? { compositionProjectionHarmony } : {}),
      ...(projectionMode !== undefined ? { compositionProjectionMode: projectionMode } : {})
    },
    manifestSha256
  };
}

const compareBeat = (a, b) => { const difference = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d); return difference < 0n ? -1 : difference > 0n ? 1 : 0; };

const compact = value => String(value || '').replace(/[\r\n\[\]]/g, ' ').replace(/\s+/g, ' ').trim();

function traitsText(direction, candidate) {
  const selected = candidate ? ` ${candidate.slot}.` : '';
  const keep = direction.keepTraits.length ? ` keep ${direction.keepTraits.join('/')}` : '';
  const change = direction.changeTraits.length ? ` change ${direction.changeTraits.join('/')}` : '';
  const note = direction.note?.trim() ? `; ${direction.note.trim()}` : '';
  return `Preview${selected}${keep}${change}${note}`;
}

function assetMapById(values = []) {
  return new Map(values.map(value => [String(value.id).toLowerCase(), value]));
}

export function compileSongCommit({ song, plan, envelope, renderer, abcAssets = [], previewSets = [], audioWorkbench = { assets: [], regions: [] }, productionReferences = [], productionPlanReview = null }) {
  if (!song?.id || !song?.projectId || !plan?.songPlanId || !plan?.currentRevision) {
    throw new HttpError(409, 'commit_source_missing', 'A Song with a current immutable PlanRevision is required.');
  }
  if (String(plan.currentRevision.id).toLowerCase() !== envelope.planRevisionId) {
    throw new HttpError(409, 'stale_plan_revision', 'The selected PlanRevision is no longer current. Reload the Song Plan before committing.', { currentRevisionId: plan.currentRevision.id });
  }
  const document = plan.currentRevision.document;
  const items = [];
  if(document.vocalAlignment){
    try{assertVocalPerformanceAdmission(document,{adapter:'yue2_native',partIds:envelope.settings.compositionProjectionPartIds?.length?envelope.settings.compositionProjectionPartIds:null});}
    catch(error){item('BLOCKING','Required vocal controls',error.message,items);}
  }
  if(document.performance?.partBindings?.length){
    item('BLOCKING','Bound instrument performance','This Song has pinned instrument performers. The YuE2 interpretation route cannot execute those assignments. Render through the qualified part-performance route; the saved assignments will not be silently dropped.',items);
  }
  const definitions = new Map((document.sectionDefinitions || []).map(definition => [definition.id.toLowerCase(), definition]));
  const previewById = new Map(previewSets.map(preview => [String(preview.id).toLowerCase(), preview]));
  const regionById = new Map((audioWorkbench.regions || []).map(region => [String(region.id).toLowerCase(), region]));
  const workbenchAssets = assetMapById(audioWorkbench.assets.map(entry => entry.asset || entry));
  const abcById = new Map(abcAssets.map(asset => [String(asset.assetId).toLowerCase(), asset]));
  const directionByInstance = new Map();
  for (const direction of document.previewDirections || []) {
    const key = direction.sectionInstanceId ? direction.sectionInstanceId.toLowerCase() : direction.sectionDefinitionId.toLowerCase();
    const list = directionByInstance.get(key) || [];
    list.push(direction);
    directionByInstance.set(key, list);
  }
  if (!(document.composition?.schemaVersion === 3 ? document.musicalPlan?.occurrences?.length : document.sectionInstances?.length)) item('BLOCKING', 'No song sections', 'Add at least one ordered section before committing.', items);
  if (renderer.configured) {
    item('LIMITED BY RENDERER', 'T4 availability', 'The accepted renderer configuration is pinned. Preflight does not probe or wake the T4; committing may cold-start it and incur GPU usage.', items);
  } else {
    item('BLOCKING', 'T4 configuration', 'The accepted renderer URL, revision, and image digest are not all configured.', items);
  }
  const composition = document.composition || null;
  if (envelope.settings.compositionProjectionHarmony !== undefined && composition?.schemaVersion !== 3) {
    item('BLOCKING', 'Native harmony source', 'Explicit canonical harmony selection requires this Song’s canonical v3 harmony events. Linked native ABC remains directly usable without this separate selection setting; no harmony was substituted or applied to another source.', items);
  }
  const hasActiveLinkedAbcReference = (document.sectionDefinitions || []).some(definition => definition.abc?.assetId && definition.abc.state !== 'draft');
  const compositionProjectionCandidate = composition
    ? compileCompositionProjection(composition, plan.currentRevision.id, {
      selected: envelope.settings.useCompositionProjection,
      cot: envelope.settings.cot,
      selectedPartIds: envelope.settings.compositionProjectionPartIds || [],
      harmony: composition.schemaVersion === 3 ? envelope.settings.compositionProjectionHarmony : undefined,
      mode: envelope.settings.compositionProjectionMode || 'selected_parts'
    })
    : null;
  const compositionProjection = compositionProjectionCandidate?.report ?? null;
  const projectedCompositionAbc = compositionProjectionCandidate?.candidateAbc ?? null;
  const compositionReceipt = composition?.schemaVersion === 3 ? {
    schemaVersion: 3, receiptVersion: 'rational-composition-commit-v1',
    compositionSha256: sha256Hex(stableJson(composition)),
    sourcePlanRevisionId: composition.sourcePlanRevisionId,
    sourceIntegrity: structuredClone(composition.sourceIntegrity), reviewState: composition.reviewState,
    durationBeats: structuredClone(composition.durationBeats), durationSeconds: structuredClone(composition.durationSeconds),
    tempoMap: structuredClone(composition.tempoMap), meterMap: structuredClone(composition.meterMap),
    occurrenceIds: composition.occurrences.map(value => value.id), partIds: composition.parts.map(value => value.id),
    sourceEventIds: composition.events.map(value => value.id),
    sentToRenderer: false, projectedScoreIncludedInRendererRequest: false, projectedScoreAbcSha256: null
  } : composition ? {
    sourcePlanRevisionId: composition.sourcePlanRevisionId,
    sourceIntegrity: structuredClone(composition.sourceIntegrity),
    reviewState: composition.reviewState,
    key: composition.key,
    meter: structuredClone(composition.meter),
    barCount: composition.barCount,
    durationSeconds: structuredClone(composition.durationSeconds),
    semanticFramesAt25Fps: structuredClone(composition.semanticFramesAt25Fps),
    rehearsalAbcSha256: composition.rehearsal.sha256,
    rendererExport: {
      status: composition.rendererExport.status,
      dialect: composition.rendererExport.dialect,
      candidateAbcSha256: composition.rendererExport.abc ? sha256Hex(composition.rendererExport.abc) : null,
      styleCharacters: composition.rendererExport.adaptedStyle.length,
      lyricCharacters: composition.rendererExport.adaptedLyrics.length,
      frameBudget: structuredClone(composition.rendererExport.frameBudget),
      limitations: structuredClone(composition.rendererExport.limitations)
    },
    sentToRenderer: false,
    projectedScoreIncludedInRendererRequest: Boolean(compositionProjection?.includedInRendererRequest),
    projectedScoreAbcSha256: compositionProjection?.includedInRendererRequest ? compositionProjection.candidateAbcSha256 : null
  } : null;

  const lyricBlocks = [];
  const styleLines = [];
  const sections = [];
  const abcFragments = new Map();
  const compiledIdentities = new Set();
  const compiledPreviewInstructions = new Set();
  let previewDirectionCount = 0;
  const orderedInstances = [...(composition?.schemaVersion === 3 ? [] : document.sectionInstances || [])].sort((left, right) => left.order - right.order);
  if (composition?.schemaVersion === 3) {
    const musicalPlan = document.musicalPlan;
    if(musicalPlan)validateMusicalSectionDefinitions(musicalPlan);
    if (stableJson(effectiveMusicalPlan(musicalPlan)) !== stableJson(effectiveMusicalPlan(compositionSourcePlan(composition).musicalPlan))) {
      item('BLOCKING', 'Rational Plan source', 'The current musical Plan differs from the composition’s retained approved source. Reconcile the score and Plan before Commit.', items);
    }
    if (document.previewDirections?.length) item('BLOCKING', 'Rational preview directions', 'Legacy section Preview directions cannot be silently remapped to rational occurrence IDs. Resolve these directions before Commit.', items);
    if (musicalPlan?.style) styleLines.push(musicalPlan.style);
    if (musicalPlan?.brief) styleLines.push(musicalPlan.brief);
    const sharedOccurrences=new Map();
    for (const [index, occurrence] of composition.occurrences.entries()) {
      const plannedOccurrence=musicalPlan?.occurrences.find(item=>item.id===occurrence.id);
      const sectionDefinitionId=plannedOccurrence?.sectionDefinitionId??null;
      const recurrence=sectionDefinitionId?(sharedOccurrences.get(sectionDefinitionId)||0)+1:index+1;
      if(sectionDefinitionId)sharedOccurrences.set(sectionDefinitionId,recurrence);
      const placements = composition.lyrics.flatMap(reference => reference.placements
        .filter(placement => placement.occurrenceId === occurrence.id)
        .map(placement => ({ ...placement, referenceId: reference.referenceId, sha256: reference.sha256,
          exactText: reference.text.slice(placement.textStart, placement.textEnd) })))
        .sort((a, b) => compareBeat(a.startBeat, b.startBeat) || a.referenceId.localeCompare(b.referenceId) || a.textStart - b.textStart);
      for (let i = 1; i < placements.length; i++) {
        if (compareBeat(placements[i].startBeat, placements[i - 1].endBeat) < 0) item('BLOCKING', `${occurrence.name} lyric ordering`, 'Concurrent lyric placements cannot be represented as one ordered lyric string without loss. Resolve the selected renderer projection; no lyric was invented or omitted.', items);
      }
      const exactLyrics = placements.map(p => p.exactText).join('\n');
      const vocalPartIds = new Set(composition.parts.filter(p => p.kind === 'vocal').map(p => p.id));
      const hasVocalNotes = composition.events.some(e => e.occurrenceId === occurrence.id && vocalPartIds.has(e.partId) && e.kind !== 'rest');
      const instrumental = !placements.length && (!hasVocalNotes || envelope.settings.unresolvedAsInstrumental);
      if (!instrumental && !exactLyrics.trim()) item('BLOCKING', `${occurrence.name} lyrics`, 'A vocal occurrence has no non-empty exact lyric reference slice. Supply reviewed lyrics or explicitly choose unresolved-as-instrumental.', items);
      if (instrumental && hasVocalNotes) item('OPEN BY CHOICE', `${occurrence.name} lyrics`, 'This unplaced vocal occurrence is explicitly compiled as instrumental.', items);
      const compiledLyrics = instrumental ? '[Instrumental]' : exactLyrics;
      lyricBlocks.push(instrumental ? '[Instrumental]\n' : `[${compact(occurrence.name)}]\n${exactLyrics}\n`);
      styleLines.push(`${index + 1}. ${compact(occurrence.name)}${occurrence.harmonicIntent ? `; ${occurrence.harmonicIntent}` : ''}${occurrence.transitionIntent ? `; ${occurrence.transitionIntent}` : ''}.`);
      sections.push({ order: index + 1, occurrence: recurrence, sectionDefinitionId, sectionInstanceId: occurrence.id,
        ...(sectionDefinitionId?{sectionOverrides:structuredClone(plannedOccurrence.sectionOverrides??[])}:{}),
        name: occurrence.name, startBeat: structuredClone(occurrence.startBeat), durationBeats: structuredClone(occurrence.durationBeats),
        lyricsSource: 'rational_reference_slices', lyricPlacements: placements, exactLyrics: instrumental ? null : exactLyrics,
        compiledLyrics, instrumental, previewDirections: [] });
    }
    if (composition.ending?.intent) styleLines.push(`Ending: ${composition.ending.intent}`);
  }
  const occurrenceCounts = new Map();
  for (const instance of orderedInstances) {
    const key = instance.sectionDefinitionId.toLowerCase();
    occurrenceCounts.set(key, (occurrenceCounts.get(key) || 0) + 1);
  }
  for (const instance of orderedInstances) {
    const definition = definitions.get(instance.sectionDefinitionId.toLowerCase());
    if (!definition) {
      item('BLOCKING', 'Section identity missing', `Section occurrence ${instance.id} points to a missing SectionDefinition.`, items);
      continue;
    }
    const occurrence = orderedInstances.filter(other => other.sectionDefinitionId.toLowerCase() === definition.id.toLowerCase()).findIndex(other => other.id.toLowerCase() === instance.id.toLowerCase()) + 1;
    const exactLyrics = Object.hasOwn(instance, 'lyricsText') ? instance.lyricsText : definition.lyricsText;
    let compiledLyrics = exactLyrics || '';
    let instrumental = definition.lyricsState === 'intentionally_instrumental';
    if (instrumental) {
      compiledLyrics = '[Instrumental]';
      item('READY', `${definition.name} lyrics`, 'Plan explicitly marks this section intentionally instrumental.', items);
    } else if (definition.lyricsState === 'unresolved' || definition.lyricsState === 'open') {
      if (envelope.settings.unresolvedAsInstrumental) {
        compiledLyrics = '[Instrumental]';
        instrumental = true;
        item('OPEN BY CHOICE', `${definition.name} lyrics`, 'Unresolved/open lyric content is deliberately compiled as [Instrumental] by the commit setting.', items);
      } else {
        item('BLOCKING', `${definition.name} lyrics`, 'Lyrics are unresolved/open. Approve exact lyrics or explicitly choose unresolved-as-instrumental before Commit.', items);
      }
    } else if (!compiledLyrics.trim()) {
      item('BLOCKING', `${definition.name} lyrics`, 'Plan marks lyrics approved but contains no exact lyric text.', items);
    } else {
      item('READY', `${definition.name} lyrics`, 'Compiled exact Plan lyric text; no rewrite or completion was applied.', items);
    }
    if (definition.status === 'open' || definition.status === 'unresolved') {
      item('OPEN BY CHOICE', `${definition.name} section direction`, 'This section direction remains open in the selected PlanRevision; the compiler does not invent a new direction.', items);
    }

    const markerKind = compact(definition.kind || definition.name) || 'Section';
    lyricBlocks.push(instrumental ? `[Instrumental]\n` : `[${markerKind}]\n${compiledLyrics}\n`);
    if (!compiledIdentities.has(definition.id.toLowerCase())) {
      compiledIdentities.add(definition.id.toLowerCase());
      const occurrenceCount = occurrenceCounts.get(definition.id.toLowerCase()) || 1;
      const hasDefinitionContext = definition.preserveState !== 'open'
        || Boolean(definition.musicalNotes || definition.style || definition.tempoBpm || definition.feltPulse)
        || occurrenceCount > 1;
      if (hasDefinitionContext) {
        styleLines.push(`Identity: ${definition.name}${markerKind.toLowerCase() === definition.name.toLowerCase() ? '' : ` (${markerKind})`}.`);
      }
      if (definition.preserveState === 'hard_lock') styleLines.push('Preserve the locked identity.');
      else if (definition.preserveState === 'soft_lock') styleLines.push('Keep the core identity where possible.');
      if (definition.musicalNotes) styleLines.push(`Direction: ${definition.musicalNotes}`);
      if (definition.style) styleLines.push(`Style: ${definition.style}`);
      if (definition.tempoBpm) styleLines.push(`Tempo ${definition.tempoBpm} BPM.`);
      if (definition.feltPulse) styleLines.push(`Pulse: ${definition.feltPulse}.`);
      if (occurrenceCount > 1) {
        styleLines.push(`Shared ${definition.name} identity, ${occurrenceCount} occurrences; exact recurrence is not guaranteed.`);
      }
    }
    const occurrenceStyle = [instance.style ? `style ${instance.style}` : null, instance.tempoBpm ? `tempo ${instance.tempoBpm}` : null, instance.feltPulse ? `pulse ${instance.feltPulse}` : null].filter(Boolean).join('; ');
    const occurrenceDirection = [`${instance.order}. ${definition.name} pass ${occurrence}/${occurrenceCounts.get(definition.id.toLowerCase()) || 1}`, instance.treatment || null, instance.preserveMelody ? 'preserve melody' : null, occurrenceStyle || null].filter(Boolean).join('; ');
    styleLines.push(`${occurrenceDirection}.`);

    const directions = [
      ...(directionByInstance.get(instance.id.toLowerCase()) || []),
      ...(directionByInstance.get(definition.id.toLowerCase()) || [])
    ].map(direction => ({
      previewSetId: direction.previewSetId,
      sourceSongId: direction.sourceSongId ?? null,
      sourceSectionDefinitionId: direction.sourceSectionDefinitionId ?? null,
      sourcePlanRevisionId: direction.sourcePlanRevisionId,
      sectionDefinitionId: direction.sectionDefinitionId,
      sectionInstanceId: direction.sectionInstanceId ?? null,
      candidateId: direction.candidateId ?? null,
      keepTraits: [...(direction.keepTraits || [])],
      changeTraits: [...(direction.changeTraits || [])],
      note: direction.note ?? null,
      status: direction.status
    }));
    const compiledDirections = directions.map(direction => {
      const preview = previewById.get(direction.previewSetId.toLowerCase());
      const candidate = preview?.candidates?.find(value => String(value.id).toLowerCase() === String(direction.candidateId || '').toLowerCase()) || null;
      previewDirectionCount += 1;
      const expectedSourceSongId = direction.sourceSongId || song.id;
      const expectedSourceSectionDefinitionId = direction.sourceSectionDefinitionId || direction.sectionDefinitionId;
      const previewMatches = Boolean(preview)
        && String(preview.songId || song.id).toLowerCase() === expectedSourceSongId.toLowerCase()
        && String(preview.sourcePlanRevisionId || '').toLowerCase() === direction.sourcePlanRevisionId.toLowerCase()
        && String(preview.sectionDefinitionId || '').toLowerCase() === expectedSourceSectionDefinitionId.toLowerCase();
      if (!previewMatches) {
        item('BLOCKING', 'Preview direction provenance', `PreviewSet ${direction.previewSetId} could not be verified against its source Song, PlanRevision, and SectionDefinition.`, items);
      }
      if (direction.candidateId && (!candidate || candidate.status !== 'succeeded')) {
        item('BLOCKING', 'Preview direction provenance', `Candidate ${direction.candidateId} is missing or is not succeeded in PreviewSet ${direction.previewSetId}.`, items);
      }
      item('LIMITED BY RENDERER', 'Preview WAV conditioning', 'The selected Preview WAV is not sent to YuE2; only the recorded Keep/Change direction and related text instructions are compiled.', items);
      const instructionKey = stableJson(direction);
      if (!compiledPreviewInstructions.has(instructionKey)) {
        compiledPreviewInstructions.add(instructionKey);
        styleLines.push(traitsText(direction, candidate));
      }
      return {
        ...direction,
        sourceSongId: preview?.songId || expectedSourceSongId,
        sourceSectionDefinitionId: preview?.sectionDefinitionId || expectedSourceSectionDefinitionId,
        previewSetStatus: preview?.status || null,
        selectedCandidate: candidate ? {
          id: candidate.id,
          slot: candidate.slot,
          generationId: candidate.generationId,
          status: candidate.status,
          seed: candidate.seed,
          mutation: candidate.mutation || null,
          requestHash: candidate.requestHash,
          compiledRequestHash: candidate.compiledRequestHash,
          submittedRequestSha256: candidate.submittedRequestSha256,
          submittedAbcSha256: candidate.submittedAbcSha256 || null,
          audioSha256: candidate.audio?.sha256 || null,
          receiptSha256: candidate.receiptAsset?.sha256 || null
        } : null
      };
    });

    if (definition.abc.assetId && !(composition && envelope.settings.useCompositionProjection)) {
      const source = abcById.get(definition.abc.assetId.toLowerCase());
      if (!source) {
        item('BLOCKING', `${definition.name} ABC`, `ABC asset ${definition.abc.assetId} could not be read and verified.`, items);
      } else if (definition.abc.state === 'draft') {
        item('OPEN BY CHOICE', `${definition.name} ABC`, 'The Plan marks this ABC as draft; it is preserved in the manifest but not sent to YuE2.', items);
      } else {
        const prior = abcFragments.get(source.sha256);
        if (prior) prior.sectionDefinitionIds.push(definition.id);
        else abcFragments.set(source.sha256, {
          assetId: source.assetId,
          sha256: source.sha256,
          text: source.text,
          state: definition.abc.state,
          sectionDefinitionIds: [definition.id]
        });
        item(definition.abc.state === 'approved' ? 'READY' : 'LIMITED BY RENDERER', `${definition.name} ABC`, definition.abc.state === 'approved' ? 'Exact linked ABC bytes are eligible for direct ABC conditioning.' : 'Exact ABC reference bytes will be submitted, but reference status does not establish a hard melody lock.', items);
      }
    }

    sections.push({
      order: instance.order,
      occurrence,
      sectionDefinitionId: definition.id,
      sectionInstanceId: instance.id,
      name: definition.name,
      kind: definition.kind,
      treatment: instance.treatment,
      lyricsState: definition.lyricsState,
      lyricsSource: Object.hasOwn(instance, 'lyricsText') ? 'occurrence' : Object.hasOwn(definition, 'lyricsText') ? 'definition' : 'none',
      exactLyrics: instrumental ? null : compiledLyrics || null,
      compiledLyrics,
      instrumental,
      preserveState: definition.preserveState,
      preserveMelody: Boolean(instance.preserveMelody),
      style: definition.style || null,
      musicalNotes: definition.musicalNotes || null,
      tempoBpm: instance.tempoBpm || definition.tempoBpm || null,
      feltPulse: instance.feltPulse || definition.feltPulse || null,
      abc: definition.abc,
      previewDirections: compiledDirections
    });
  }

  const linkedAbc = [...abcFragments.values()];
  let abcText;
  let abcValidation = null;
  if (!composition && envelope.settings.useCompositionProjection) {
    item('BLOCKING', 'Composition projection', 'The current Plan revision has no composition score to project.', items);
  }
  if (composition && envelope.settings.useCompositionProjection) {
    if (compositionProjection.status !== 'ready') {
      item('BLOCKING', 'Composition projection', compositionProjection.reason || 'The canonical composition cannot be projected with the selected YuE2 settings.', items);
    } else if (hasActiveLinkedAbcReference) {
      compositionProjection.status = 'blocked';
      compositionProjection.includedInRendererRequest = false;
      compositionProjection.reason = 'This Song also has linked section ABC. Resolve the two score sources explicitly before using composition projection; they are not merged.';
      item('BLOCKING', 'Composition and linked ABC conflict', compositionProjection.reason, items);
    } else {
      abcText = projectedCompositionAbc;
      item('LIMITED BY RENDERER', 'Composition score conditioning', [2, 3].includes(composition.schemaVersion)
        ? compositionProjection.mode === 'complete_score_experimental'
          ? 'Every source score event is encoded in experimental full-score ABC. Input coverage is verified; audio adherence and separated stems remain unverified.'
          : 'The explicitly selected event-grid parts are encoded as ABC score conditioning. The omitted roles and event classes remain in the Plan and are listed in the projection report; YuE2 does not guarantee exact event performance or separate stems.'
        : 'The exact canonical ABC score is included as YuE2 conditioning. Score conditioning is not a hard guarantee of audio adherence, and role, chord-voicing, and articulation limits remain in the projection report.', items);
    }
  } else if (composition) {
    item('BLOCKING', 'Composition projection choice', 'Review the preserved-versus-text-only report, then select “Use this composition’s score as YuE2 input” to include its exact canonical ABC. The choice does not mark the saved composition approved or change the Plan.', items);
  }
  if (composition && envelope.settings.useCompositionProjection && linkedAbc.length) {
    // Keep both score sources visible in the manifest, but never combine or silently prefer them.
  } else if (linkedAbc.length > 1) {
    item('BLOCKING', 'Multiple distinct ABC fragments', 'The current full-song endpoint accepts one ABC string. Distinct ABC fragments are not combined because their notation scopes and timing are not defined.', items);
  } else if (linkedAbc.length === 1) {
    if (!composition || !envelope.settings.useCompositionProjection) abcText = linkedAbc[0].text;
    if (envelope.settings.cot === 'off') item('BLOCKING', 'ABC conditioning', 'YuE2 requires COT melody or full when an ABC fragment is submitted.', items);
  }
  if (abcText !== undefined) {
    abcValidation = validateNativeYue2Abc(abcText);
    if (abcValidation.status !== 'validated') {
      const detail = `${abcValidation.reason} The original score and notation exports are retained. Review a native Vocal/Ins version, or use the canonical v3 native melody projection; this incompatible candidate was not submitted.`;
      item('BLOCKING', 'Native ABC compatibility', detail, items);
      if (compositionProjection?.includedInRendererRequest) {
        compositionProjection.status = 'blocked';
        compositionProjection.includedInRendererRequest = false;
        compositionProjection.reason = detail;
      }
      abcText = undefined;
    }
  }
  if (compositionReceipt) {
    compositionReceipt.projectedScoreIncludedInRendererRequest = Boolean(compositionProjection?.includedInRendererRequest);
    compositionReceipt.projectedScoreAbcSha256 = compositionProjection?.includedInRendererRequest
      ? compositionProjection.candidateAbcSha256
      : null;
  }

  const inspirationRefs = (document.inspirations || []).map(inspiration => {
    const region = regionById.get(inspiration.audioRegionId.toLowerCase());
    const sourceAsset = region ? workbenchAssets.get(String(region.sourceAssetId).toLowerCase()) : null;
    if (!region) {
      item('BLOCKING', 'Inspiration reference', `Region ${inspiration.audioRegionId} is missing from this Song's audio workbench.`, items);
      return { ...inspiration, found: false, conditioned: false };
    }
    const label = region.label ? ` (${region.label})` : '';
    styleLines.push(`Reference-only ${inspiration.role} Inspiration${label}; no audio conditioning.`);
    item('LIMITED BY RENDERER', `Inspiration: ${inspiration.role}`, 'Reference intent is represented in text only; source audio bytes are not sent or conditioned.', items);
    return {
      ...inspiration,
      region: {
        id: region.id,
        label: region.label,
        intent: region.intent,
        sourceAssetId: region.sourceAssetId,
        sourceAssetSha256: sourceAsset?.sha256 || null,
        startSample: region.startSample,
        endSample: region.endSample,
        sampleRateHz: region.sampleRateHz
      },
      conditioned: false
    };
  });

  const relevantInstanceIds = new Set((document.sectionInstances || []).map(instance => instance.id.toLowerCase()));
  const sampleReferences = (audioWorkbench.regions || [])
    .filter(region => region.intent === 'literal_sample'
      && (String(region.planRevisionId || '').toLowerCase() === envelope.planRevisionId
        || relevantInstanceIds.has(String(region.sectionInstanceId || '').toLowerCase())))
    .map(region => {
      const sourceAsset = workbenchAssets.get(String(region.sourceAssetId).toLowerCase());
      item('LIMITED BY RENDERER', `Literal sample${region.label ? `: ${region.label}` : ''}`, 'This sample is retained as a source relationship. Current YuE2 does not insert, position, or receive its waveform.', items);
      return {
        regionId: region.id,
        label: region.label,
        intent: region.intent,
        sectionInstanceId: region.sectionInstanceId,
        sourceAssetId: region.sourceAssetId,
        sourceAssetSha256: sourceAsset?.sha256 || null,
        startSample: region.startSample,
        endSample: region.endSample,
        sampleRateHz: region.sampleRateHz,
        flipSets: (region.flipSets || []).map(set => ({
          id: set.id,
          status: set.status,
          selectedSlot: set.selectedSlot,
          keptCandidateId: set.keptCandidateId,
          selectedAsset: set.candidates?.find(candidate => candidate.id === set.keptCandidateId)?.asset
            ? { id: set.candidates.find(candidate => candidate.id === set.keptCandidateId).asset.id, sha256: set.candidates.find(candidate => candidate.id === set.keptCandidateId).asset.sha256 }
            : null
        })),
        conditioned: false
      };
    });
  item('READY', 'Section recurrence', composition?.schemaVersion === 3 ? 'The manifest preserves exact rational occurrence IDs and timing, and motif/transition/ending identities. Text and ABC conditioning do not guarantee exact musical recurrence.' : 'The manifest preserves shared SectionDefinition IDs and ordered occurrence IDs. YuE2 follows textual instructions; exact recurrence is not guaranteed.', items);
  item('LIMITED BY RENDERER', 'Plan locks and treatments', 'Preserve locks, melody locks, occurrence treatments, and section order are represented as instructions; the current YuE2 path does not enforce them as hard constraints.', items);
  if (previewDirectionCount === 0) item('OPEN BY CHOICE', 'Preview directions', 'No applied Preview direction is attached to this PlanRevision.', items);
  else item('READY', 'Preview directions', `${previewDirectionCount} applied direction(s) are attached and included in section instructions and manifest provenance.`, items);
  if (envelope.settings.unresolvedAsInstrumental) item('OPEN BY CHOICE', 'Unresolved sections', 'Unresolved/open lyric sections are intentionally rendered as instrumental by this explicit commit setting.', items);
  if (document.notes) styleLines.unshift(`Song Plan direction: ${document.notes}`);
  if (document.production) styleLines.push(...productionAdvisoryLines(document.production));
  if (compositionProjection?.includedInRendererRequest) styleLines.push(...compositionProjectionText(composition, compositionProjection));

  const requestStylePolicy=compiledStylePolicy(compositionProjection);
  const compiledStyleLimit=stylePolicyLimit(requestStylePolicy);
  const style = styleLines.join('\n');
  if (style.length > compiledStyleLimit) item('BLOCKING', 'Compiled style length', `The deterministic style instructions are ${style.length} UTF-16 code units; Service Road policy ${requestStylePolicy} allows ${compiledStyleLimit}. This is an application bound, not an upstream parser limit. No instructions were truncated.`, items);
  if (!style.trim()) item('BLOCKING', 'Compiled style', 'No usable style/instruction text is available.', items);
  const lyrics = composition?.schemaVersion === 3 ? lyricBlocks.join('\n') : lyricBlocks.join('\n').trim();
  if (lyrics.length > 40000) item('BLOCKING', 'Compiled lyric length', `The compiled section sequence is ${lyrics.length} characters; current request limit is 40000.`, items);
  if (!lyrics.trim()) item('BLOCKING', 'Compiled lyrics', 'The compiled song has no renderable lyrics or instrumental sections.', items);

  const request = {
    lyrics,
    seed: envelope.settings.seed,
    options: {
      style,
      cot: envelope.settings.cot,
      guidance_scale: envelope.settings.guidance_scale,
      num_inference_steps: envelope.settings.num_inference_steps,
      semantic_min_tokens: envelope.settings.semantic_min_tokens,
      semantic_max_tokens: envelope.settings.semantic_max_tokens,
      ...(abcText === undefined ? {} : { abc: abcText })
    }
  };
  let generationInput = null;
  let submitted = null;
  try {
    generationInput = validateGenerationInput({
      projectId: song.projectId,
      songId: song.id,
      clientGenerationId: envelope.clientGenerationId,
      request
    }, envelope.idempotencyKey, {stylePolicy:requestStylePolicy});
    submitted = rendererRequest(envelope.clientGenerationId, generationInput.request, renderer.modelId);
  } catch (error) {
    if (error instanceof HttpError) item('BLOCKING', 'Renderer request validation', error.message, items);
    else throw error;
  }

  const rawCompositionDuration = document.composition?.durationSeconds;
  const compositionDuration = composition?.schemaVersion === 3 && rawCompositionDuration
    ? { numerator: rawCompositionDuration.n, denominator: rawCompositionDuration.d } : rawCompositionDuration;
  const targetDurationSeconds = compositionDuration
    && Number.isFinite(Number(compositionDuration.numerator))
    && Number.isFinite(Number(compositionDuration.denominator))
    && Number(compositionDuration.denominator) > 0
    ? Number(compositionDuration.numerator) / Number(compositionDuration.denominator)
    : null;
  const rendererCapabilities = assessRendererCapabilities(generationInput?.request || request, { stylePolicy:requestStylePolicy, targetDurationSeconds, targetDurationRational: composition?.schemaVersion === 3 ? composition.durationSeconds : null });
  const nativeNominalDuration = abcValidation?.status === 'validated' ? abcValidation.nominalDurationSeconds : null;
  if (nativeNominalDuration) {
    // Tempo-map losses can make the fixed-tempo native score longer than the
    // canonical Song. Preserve both budgets; never silently crop either one.
    const nativeBudget = assessRendererCapabilities(generationInput?.request || request, {
      stylePolicy: requestStylePolicy, targetDurationRational: nativeNominalDuration
    }).outputBudget;
    rendererCapabilities.nativeConditioningOutputBudget = nativeBudget;
    if (nativeBudget.nominalAllowanceCoversTarget === false
      && rendererCapabilities.outputBudget.nominalAllowanceCoversTarget !== false) {
      item('BLOCKING', 'Native conditioning duration exceeds semantic output allowance',
        `The initial-tempo native notation has a nominal duration of ${nativeBudget.targetDurationSeconds} seconds and needs at least ${nativeBudget.requiredSemanticTokensForTarget} semantic tokens at 25 frames/second.${targetDurationSeconds === null ? '' : ` The canonical tempo-map duration remains ${targetDurationSeconds} seconds.`} Increase the allowance or revise the projection explicitly; neither duration predicts or guarantees generated-audio completion.`, items);
    }
  }
  for (const limitation of rendererCapabilities.limitations) {
    if (limitation.code === 'duration_exceeds_output_allowance') {
      item('BLOCKING', 'Composition duration exceeds semantic output allowance', limitation.detail, items);
    } else if (limitation.code === 'semantic_reserve_exceeds_context' && rendererCapabilities.outputBudget.estimatedContextExceeds !== true) {
      item('LIMITED BY RENDERER', 'Semantic reserve exceeds source context', limitation.detail, items);
    }
  }
  if (rendererCapabilities.outputBudget.estimatedContextExceeds === true) {
    item(requestStylePolicy!==RAW_STYLE_POLICY?'BLOCKING':'LIMITED BY RENDERER', 'Estimated context reservation', rendererCapabilities.limitations.find(value => value.code === 'estimated_context_reservation_exceeds')?.detail || `${rendererCapabilities.outputBudget.estimatedTotalContextReservationTokens} estimated input/output tokens exceed the ${rendererCapabilities.outputBudget.contextTokens}-token source context. This estimate is not tokenizer-calibrated and excludes hidden prompt tokens; no text was shortened.`, items);
  }

  const productionCompilation = document.production ? compileProductionDecision({
    source: { songId: song.id, projectId: song.projectId, baseRevisionId: plan.currentRevision.id,
      reviewedBaseRevisionId: plan.currentRevision.parentRevisionId, planReview:productionPlanReview, document, references: productionReferences },
    runtime: renderer, compiledCommit: { request: generationInput?.request || request, rendererRequest: submitted,
      compositionProjection, requestStylePolicy, readiness: {ready: !items.some(value=>value.classification==='BLOCKING')} }
  }) : null;
  if (productionCompilation && productionCompilation.status !== 'executable') {
    for (const unmet of productionCompilation.unsatisfiedRequirements) item('BLOCKING', `Production: ${unmet.missingCapability}`, unmet.reason, items);
    if (!productionCompilation.unsatisfiedRequirements.length) item('BLOCKING', 'Production choices need review', 'Resolve source interpretation, preservation choices and projection review before generation.', items);
  }
  const distinctItems = [...new Map(items.map(value => [`${value.classification}:${value.label}:${value.detail}`, value])).values()];
  const manifestCore = normalizeManifestValue({
    schemaVersion: 1,
    compilerVersion: envelope.settings.compositionProjectionHarmony === undefined ? COMMIT_COMPILER_VERSION : NATIVE_HARMONY_COMMIT_COMPILER_VERSION,
    commitId: envelope.commitId,
    songId: song.id,
    songName: song.name,
    planId: plan.songPlanId,
    planRevisionId: plan.currentRevision.id,
    planRevisionNumber: plan.currentRevision.revisionNumber,
    planRevisionCreatedAt: plan.currentRevision.createdAt,
    planOrigin: plan.currentRevision.origin,
    parentPlanRevisionId: plan.currentRevision.parentRevisionId,
    planSnapshot: structuredClone(document),
    createdAt: envelope.createdAt,
    generationId: envelope.clientGenerationId,
    idempotencyKey: envelope.idempotencyKey,
    settings: envelope.settings,
    sections,
    lyricsCompiledForRendering: lyrics,
    abcFragments: linkedAbc.map(({ text: _text, ...fragment }) => fragment),
    abcValidation,
    submittedAbcSha256: submitted?.submitted_abc_sha256 || null,
    previewDirections: sections.flatMap(section => section.previewDirections.map(direction => ({
      previewSetId: direction.previewSetId,
      sourceSongId: direction.sourceSongId,
      sourceSectionDefinitionId: direction.sourceSectionDefinitionId,
      candidateId: direction.candidateId,
      selectedCandidate: direction.selectedCandidate,
      sectionDefinitionId: direction.sectionDefinitionId,
      sectionInstanceId: direction.sectionInstanceId,
      keepTraits: direction.keepTraits,
      changeTraits: direction.changeTraits,
      note: direction.note,
      sourcePlanRevisionId: direction.sourcePlanRevisionId
    }))),
    inspirations: inspirationRefs,
    sampleReferences,
    ...(productionCompilation ? {productionCompilation} : {}),
    rendererCapabilities,
    composition: compositionReceipt,
    compositionProjection,
    requestStylePolicy,
    compiledRequest: generationInput?.request || request,
    requestHash: generationInput?.requestHash || null,
    rendererRequest: submitted,
    renderer: {
      model: renderer.modelId,
      backend: renderer.backend,
      revision: renderer.revision,
      imageDigest: renderer.imageDigest,
      configured: Boolean(renderer.configured),
      readinessProbed: false
    },
    approximateExpectedDurationMs: null,
    warnings: distinctItems
  });
  const manifestSha256 = sha256Hex(canonicalManifestJson(manifestCore));
  const ready = !distinctItems.some(value => value.classification === 'BLOCKING');
  return {
    manifest: manifestCore,
    manifestSha256,
    requestStylePolicy,
    request: generationInput?.request || request,
    requestHash: generationInput?.requestHash || null,
    rendererRequest: submitted,
    readiness: { ready, items: distinctItems },
    renderer,
    approxExpectedDurationMs: null,
    previewDirectionCount,
    compositionProjection,
    ...(productionCompilation ? {productionCompilation} : {})
  };
}
