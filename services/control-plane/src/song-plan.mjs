import { validateCompositionDraftMaterial } from './composition-draft-material.mjs';
import { validatePlanAudioState } from './plan-audition-state.mjs';
import { validatePlanAudioSteps } from './plan-audio-steps.mjs';
import {validateProductionPlan} from './production-decision.mjs';
import {validateCompositionConstraints} from './composition-constraints.mjs';
import {validateSongPerformance} from './song-performance.mjs';
import { HttpError, requireUuid } from './domain.mjs';
import { validateCompositionDocument } from './composition.mjs';
import { validateMusicalPlan } from './musical-plan.mjs';
import { validateConversationDraft } from './conversation-plan.mjs';
import { validateArrangementDocument } from './arrangement.mjs';
import { validateSourceSelectionManifest } from './source-selection-manifest.mjs';
import { validateSongProtections } from './song-protections.mjs';
import { validateSongRootDependencies } from './song-root-dependencies.mjs';
import { validateVocalAlignment } from './vocal-alignment.mjs';
import { validateProductionArchive } from './production-archive.mjs';

const definitionStatuses = new Set(['approved', 'unresolved', 'open']);
const lyricsStates = new Set(['approved', 'unresolved', 'open', 'intentionally_instrumental']);
const preserveStates = new Set(['open', 'soft_lock', 'hard_lock']);
const abcStates = new Set(['none', 'draft', 'approved', 'reference']);
const inspirationRoles = new Set(['groove', 'guitar_tone', 'riff_character', 'melody', 'harmony', 'drums', 'vocal_phrasing', 'arrangement', 'general']);
export const planOrigins = new Set(['user_edit', 'restore', 'future_ai_proposal', 'import']);
export const previewDecisionTraits = new Set([
  'groove', 'melody', 'harmony', 'riff_character', 'lyrics_phrasing',
  'drums', 'bass_movement', 'texture', 'dynamics', 'transition'
]);

function invalid(path, message) {
  throw new HttpError(400, 'invalid_plan', `${path}: ${message}`);
}

function object(value, path, allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object.');
  const unknown = Object.keys(value).filter(key => !allowedKeys.includes(key));
  if (unknown.length) invalid(path, `contains unknown field(s): ${unknown.join(', ')}.`);
  return value;
}

function plainText(value, path, { max, required = true } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    invalid(path, `must be ${required ? 'non-empty and ' : ''}plain text no longer than ${max} characters.`);
  }
  return value;
}

function enumValue(value, allowed, path) {
  if (!allowed.has(value)) invalid(path, `must be one of: ${[...allowed].join(', ')}.`);
  return value;
}

function stablePlanId(value, path) {
  try { return requireUuid(value, path); }
  catch { invalid(path, 'must be a stable UUID.'); }
}

export function blankSongPlan() {
  return { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' };
}

export function validateSongPlanDocument(value) {
  const document = object(value, 'document', ['schemaVersion', 'sectionDefinitions', 'sectionInstances', 'notes', 'previewDirections', 'inspirations', 'composition', 'conversationDraft', 'arrangement', 'musicalPlan', 'compositionConstraints', 'performance', 'production', 'sourceSelectionManifest', 'protections', 'vocalAlignment', 'productionArchive', 'rootDependencies', 'planAudio', 'audioPlan', 'compositionDraftMaterial']);
  if (![1, 2].includes(document.schemaVersion)) invalid('document.schemaVersion', 'must equal 1 or 2.');
  if (document.schemaVersion === 1 && Object.hasOwn(document, 'composition')) invalid('document.composition', 'requires Song Plan document schemaVersion 2.');
  if (document.schemaVersion === 2 && !Object.hasOwn(document, 'composition')) invalid('document.composition', 'is required for Song Plan document schemaVersion 2.');
  if (!Array.isArray(document.sectionDefinitions) || document.sectionDefinitions.length > 128) invalid('document.sectionDefinitions', 'must be an array with at most 128 entries.');
  if (!Array.isArray(document.sectionInstances) || document.sectionInstances.length > 512) invalid('document.sectionInstances', 'must be an array with at most 512 entries.');
  plainText(document.notes, 'document.notes', { max: 10000, required: false });

  const allIds = new Set();
  const definitionIds = new Set();
  for (const [index, raw] of document.sectionDefinitions.entries()) {
    const path = `document.sectionDefinitions[${index}]`;
    const definition = object(raw, path, ['id', 'name', 'kind', 'status', 'lyricsState', 'musicalNotes', 'preserveState', 'abc', 'lyricsText', 'style', 'tempoBpm', 'feltPulse']);
    const id = stablePlanId(definition.id, `${path}.id`);
    if (allIds.has(id)) invalid(`${path}.id`, 'must be unique within the plan.');
    allIds.add(id);
    definitionIds.add(id);
    plainText(definition.name, `${path}.name`, { max: 160 });
    plainText(definition.kind, `${path}.kind`, { max: 80 });
    if (Object.hasOwn(definition, 'lyricsText')) plainText(definition.lyricsText, `${path}.lyricsText`, { max: 40000 });
    if (Object.hasOwn(definition, 'style')) plainText(definition.style, `${path}.style`, { max: 600 });
    if (Object.hasOwn(definition, 'tempoBpm') && (!Number.isInteger(definition.tempoBpm) || definition.tempoBpm < 30 || definition.tempoBpm > 300)) invalid(`${path}.tempoBpm`, 'must be an integer in [30, 300].');
    if (Object.hasOwn(definition, 'feltPulse')) plainText(definition.feltPulse, `${path}.feltPulse`, { max: 120 });
    enumValue(definition.status, definitionStatuses, `${path}.status`);
    enumValue(definition.lyricsState, lyricsStates, `${path}.lyricsState`);
    plainText(definition.musicalNotes, `${path}.musicalNotes`, { max: 4000, required: false });
    enumValue(definition.preserveState, preserveStates, `${path}.preserveState`);
    const abc = object(definition.abc, `${path}.abc`, ['state', 'assetId']);
    enumValue(abc.state, abcStates, `${path}.abc.state`);
    if (abc.state === 'reference' && abc.assetId == null) invalid(`${path}.abc.assetId`, 'is required when abc.state is reference.');
    if (abc.assetId != null) stablePlanId(abc.assetId, `${path}.abc.assetId`);
  }

  const occurrenceCounts = new Map();
  for (const [index, raw] of document.sectionInstances.entries()) {
    const path = `document.sectionInstances[${index}]`;
    const instance = object(raw, path, ['id', 'sectionDefinitionId', 'order', 'occurrence', 'treatment', 'lyricsText', 'style', 'tempoBpm', 'feltPulse', 'preserveMelody']);
    const id = stablePlanId(instance.id, `${path}.id`);
    if (allIds.has(id)) invalid(`${path}.id`, 'must be unique within the plan.');
    allIds.add(id);
    const definitionId = stablePlanId(instance.sectionDefinitionId, `${path}.sectionDefinitionId`);
    if (!definitionIds.has(definitionId)) invalid(`${path}.sectionDefinitionId`, 'must reference a definition in this plan.');
    if (!Number.isSafeInteger(instance.order) || instance.order !== index + 1) invalid(`${path}.order`, `must be contiguous and equal ${index + 1}.`);
    const expectedOccurrence = (occurrenceCounts.get(definitionId) || 0) + 1;
    if (!Number.isSafeInteger(instance.occurrence) || instance.occurrence !== expectedOccurrence) {
      invalid(`${path}.occurrence`, `must be contiguous for this definition and equal ${expectedOccurrence}.`);
    }
    occurrenceCounts.set(definitionId, expectedOccurrence);
    plainText(instance.treatment, `${path}.treatment`, { max: 2000, required: false });
    if (Object.hasOwn(instance, 'lyricsText')) plainText(instance.lyricsText, `${path}.lyricsText`, { max: 40000 });
    if (Object.hasOwn(instance, 'style')) plainText(instance.style, `${path}.style`, { max: 600 });
    if (Object.hasOwn(instance, 'tempoBpm') && (!Number.isInteger(instance.tempoBpm) || instance.tempoBpm < 30 || instance.tempoBpm > 300)) invalid(`${path}.tempoBpm`, 'must be an integer in [30, 300].');
    if (Object.hasOwn(instance, 'feltPulse')) plainText(instance.feltPulse, `${path}.feltPulse`, { max: 120 });
    if (Object.hasOwn(instance, 'preserveMelody') && instance.preserveMelody !== true) invalid(`${path}.preserveMelody`, 'must be true when present.');
  }

  if (document.previewDirections !== undefined) {
    if (!Array.isArray(document.previewDirections) || document.previewDirections.length > 512) invalid('document.previewDirections', 'must be an array with at most 512 entries.');
    const previewDirectionKeys = new Set();
    for (const [index, raw] of document.previewDirections.entries()) {
      const path = `document.previewDirections[${index}]`;
      const direction = object(raw, path, [
        'previewSetId', 'sourcePlanRevisionId', 'sectionDefinitionId', 'sectionInstanceId',
        'candidateId', 'keepTraits', 'changeTraits', 'note', 'status', 'sourceSongId', 'sourceSectionDefinitionId'
      ]);
      const previewSetId = stablePlanId(direction.previewSetId, `${path}.previewSetId`);
      const directionKey = `${previewSetId}:${direction.sectionInstanceId == null ? 'overall' : String(direction.sectionInstanceId).toLowerCase()}:${direction.candidateId == null ? 'none' : String(direction.candidateId).toLowerCase()}`;
      if (previewDirectionKeys.has(directionKey)) invalid(path, 'must not duplicate a PreviewSet, occurrence, and candidate reference.');
      previewDirectionKeys.add(directionKey);
      stablePlanId(direction.sourcePlanRevisionId, `${path}.sourcePlanRevisionId`);
      const definitionId = stablePlanId(direction.sectionDefinitionId, `${path}.sectionDefinitionId`);
      if (!definitionIds.has(definitionId)) invalid(`${path}.sectionDefinitionId`, 'must reference a definition in this plan.');
      if (Object.hasOwn(direction, 'sourceSongId') !== Object.hasOwn(direction, 'sourceSectionDefinitionId')) {
        invalid(path, 'sourceSongId and sourceSectionDefinitionId must be supplied together for cross-Song Preview provenance.');
      }
      if (direction.sourceSongId != null) stablePlanId(direction.sourceSongId, `${path}.sourceSongId`);
      if (direction.sourceSectionDefinitionId != null) stablePlanId(direction.sourceSectionDefinitionId, `${path}.sourceSectionDefinitionId`);
      if (direction.sectionInstanceId != null) {
        const instanceId = stablePlanId(direction.sectionInstanceId, `${path}.sectionInstanceId`);
        const instance = document.sectionInstances.find(item => item.id.toLowerCase() === instanceId);
        if (!instance || instance.sectionDefinitionId.toLowerCase() !== definitionId) {
          invalid(`${path}.sectionInstanceId`, 'must reference an instance of sectionDefinitionId in this plan.');
        }
      }
      if (direction.candidateId != null) stablePlanId(direction.candidateId, `${path}.candidateId`);
      if (!Array.isArray(direction.keepTraits) || direction.keepTraits.length > previewDecisionTraits.size) invalid(`${path}.keepTraits`, 'must be an array of supported traits.');
      if (!Array.isArray(direction.changeTraits) || direction.changeTraits.length > previewDecisionTraits.size) invalid(`${path}.changeTraits`, 'must be an array of supported traits.');
      for (const [traitIndex, trait] of direction.keepTraits.entries()) enumValue(trait, previewDecisionTraits, `${path}.keepTraits[${traitIndex}]`);
      for (const [traitIndex, trait] of direction.changeTraits.entries()) enumValue(trait, previewDecisionTraits, `${path}.changeTraits[${traitIndex}]`);
      if (new Set(direction.keepTraits).size !== direction.keepTraits.length) invalid(`${path}.keepTraits`, 'must not contain duplicates.');
      if (new Set(direction.changeTraits).size !== direction.changeTraits.length) invalid(`${path}.changeTraits`, 'must not contain duplicates.');
      if (direction.keepTraits.some(trait => direction.changeTraits.includes(trait))) invalid(`${path}.keepTraits`, 'a trait cannot be both kept and changed.');
      plainText(direction.note ?? '', `${path}.note`, { max: 1000, required: false });
      if (direction.status !== 'direction_only') invalid(`${path}.status`, 'must equal direction_only.');
    }
  }

  if (document.inspirations !== undefined) {
    if (!Array.isArray(document.inspirations) || document.inspirations.length > 512) invalid('document.inspirations', 'must be an array with at most 512 entries.');
    const attachedRegions = new Set();
    for (const [index, raw] of document.inspirations.entries()) {
      const path = `document.inspirations[${index}]`;
      const inspiration = object(raw, path, ['audioRegionId', 'role', 'mode']);
      const audioRegionId = stablePlanId(inspiration.audioRegionId, `${path}.audioRegionId`);
      if (attachedRegions.has(audioRegionId)) invalid(`${path}.audioRegionId`, 'must be unique within the Plan.');
      attachedRegions.add(audioRegionId);
      enumValue(inspiration.role, inspirationRoles, `${path}.role`);
      if (inspiration.mode !== 'reference_only') invalid(`${path}.mode`, 'must equal reference_only; literal sample data is not stored in the Plan.');
    }
  }

  const normalized = structuredClone(document);
  if (document.compositionDraftMaterial !== undefined) normalized.compositionDraftMaterial = validateCompositionDraftMaterial(document.compositionDraftMaterial);
  if (document.planAudio !== undefined) normalized.planAudio = validatePlanAudioState(document.planAudio);
  if (document.audioPlan !== undefined) normalized.audioPlan = validatePlanAudioSteps(document.audioPlan);
  if (document.production !== undefined) normalized.production = validateProductionPlan(document.production);
  if (document.musicalPlan !== undefined) normalized.musicalPlan = validateMusicalPlan(document.musicalPlan);
  if (document.schemaVersion === 2) normalized.composition = validateCompositionDocument(document.composition, normalized);
  if (document.performance !== undefined) normalized.performance = validateSongPerformance(document.performance,normalized.composition);
  if (document.conversationDraft !== undefined) normalized.conversationDraft = validateConversationDraft(document.conversationDraft, normalized);
  if (document.arrangement !== undefined) {
    normalized.arrangement = validateArrangementDocument(document.arrangement);
    const instanceIds = new Set(document.sectionInstances.map(instance => instance.id.toLowerCase()));
    for (const [index, clip] of normalized.arrangement.clips.entries()) {
      if (clip.sectionInstanceId && !instanceIds.has(clip.sectionInstanceId.toLowerCase())) {
        invalid(`document.arrangement.clips[${index}].sectionInstanceId`, 'must reference an occurrence in this Plan revision.');
      }
    }
  }
  validateCompositionConstraints(document);
  if (document.sourceSelectionManifest !== undefined) normalized.sourceSelectionManifest = validateSourceSelectionManifest(document.sourceSelectionManifest);
  if (document.protections !== undefined) normalized.protections = validateSongProtections(normalized);
  if (document.vocalAlignment !== undefined) normalized.vocalAlignment = validateVocalAlignment(document.vocalAlignment, normalized);
  if (document.productionArchive !== undefined) normalized.productionArchive = validateProductionArchive(document.productionArchive);
  if (document.rootDependencies !== undefined) normalized.rootDependencies = validateSongRootDependencies(document.rootDependencies, normalized);
  return normalized;
}

export function validatePlanRevisionInput(value) {
  const body = object(value, 'body', ['baseRevisionId', 'document', 'origin', 'summary', 'restoreFromRevisionId']);
  const baseRevisionId = stablePlanId(body.baseRevisionId, 'baseRevisionId');
  const document = validateSongPlanDocument(body.document);
  if (!planOrigins.has(body.origin)) invalid('origin', `must be one of: ${[...planOrigins].join(', ')}.`);
  if (body.origin === 'future_ai_proposal') invalid('origin', 'is reserved for explicit co-producer proposal application.');
  const summary = body.summary == null ? null : plainText(body.summary, 'summary', { max: 1000, required: false });
  const restoreFromRevisionId = body.restoreFromRevisionId == null ? null : stablePlanId(body.restoreFromRevisionId, 'restoreFromRevisionId');
  if (body.origin === 'restore' && !restoreFromRevisionId) invalid('restoreFromRevisionId', 'is required when origin is restore.');
  if (body.origin !== 'restore' && restoreFromRevisionId) invalid('restoreFromRevisionId', 'is only allowed when origin is restore.');
  return { baseRevisionId, document, origin: body.origin, summary, restoreFromRevisionId };
}
