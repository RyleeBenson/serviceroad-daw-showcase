import {encodeProductionHandleCandidate} from '../../src/production-handles.mjs';
import {bindPlanningOwnerInput} from '../../src/musical-plan-owner-input.mjs';
import { rationalFixture } from './rational-commit-fixture.mjs';
import { audioPerceptionFixture } from './audio-perception-fixtures.mjs';
import { assembleCompositionV3 } from '../../src/composition-v3.mjs';
import { compileSongCommit, validateCommitEnvelope } from '../../src/commit.mjs';
import { createProductionBinding, productionOwnerBriefHash, productionHash } from '../../src/production-decision.mjs';
import { createAudioObservationSet } from '../../src/audio-perception-contract.mjs';
import { prepareAudioPerceptionInput } from '../../src/audio-perception-input.mjs';
import { stableUuid, sha256Hex } from '../../src/domain.mjs';
export const ids = { song: stableUuid('production-song'), project: stableUuid('production-project'), base: stableUuid('production-base'), saved: stableUuid('production-saved'), generation: stableUuid('production-generation'), commit: stableUuid('production-commit') };
export const runtime = { configured: true, modelId: 'yue2-q4', backend: 'cuda', revision: 'receipt0924', imageDigest: `sha256:${'a'.repeat(64)}` };
export const operation = (kind = 'generate_from_score', patch = {}) => ({ id: `op:${kind}`, dependencies: [], kind, materialIds: [], compositionTargets: [], sourceRanges: [], destinationScope: 'song', parameters: kind === 'generate_from_score' ? { selectedPartIds: ['vocal'], purpose: 'vocal', projectionAcknowledged: true } : {}, preserveAssertions: [], expectedAudibleChange: 'Develop the selected musical gesture into a new performance.', requiredCapabilities: kind === 'generate_from_score' ? ['score_guidance'] : [], evidenceIds: [], unresolvedAssumptions: [], ...patch });
export function productionFixture(references = []) {
  const data = rationalFixture(); data.planRevisionId = ids.base;
  delete data.planDocument.title;
  Object.assign(data.planDocument, { schemaVersion: 1, sectionDefinitions: [], sectionInstances: [], notes: '' });
  Object.assign(data.planDocument.musicalPlan, { schemaVersion: 1, vocalTreatment: 'Supplied vocal line', referenceUses: [], protectedMaterial: [] });
  data.planDocument.musicalPlan.occurrences[1].transitionIntent = 'Stop';
  data.planDocument.musicalPlan=bindPlanningOwnerInput(data.planDocument.musicalPlan,{brief:data.planDocument.musicalPlan.brief,style:data.planDocument.musicalPlan.style,songId:ids.song,baseRevisionId:ids.base,requestMessageId:stableUuid('fixture-owner-planning-request')});
  data.planSha256 = productionHash(data.planDocument);
  for (const unit of data.units) { unit.planRevisionId = ids.base; unit.planSha256 = data.planSha256; }
  const composition = assembleCompositionV3(data), document = { ...data.planDocument, schemaVersion: 2, composition };
  const source = { songId: ids.song, projectId: ids.project, baseRevisionId: ids.base, document, references };
  const decision = { schemaVersion: 1, binding: createProductionBinding(source), intent: { ownerBriefReference: productionOwnerBriefHash(document), requestedOutcome: 'Create a useful new performance from the editable Song.', hardRequirements: [], softGoals: [] }, materials: [], relationships: [], operations: [operation()], alternatives: [], openIssues: [] };
  const envelope = validateCommitEnvelope({ planRevisionId: ids.base, commitId: ids.commit, clientGenerationId: ids.generation, idempotencyKey: 'production-fixture', createdAt: '2026-10-01T00:00:00Z', settings: { seed: 1, cot: 'full', guidance_scale: 1, num_inference_steps: 8, semantic_min_tokens: 0, semantic_max_tokens: 2048, unresolvedAsInstrumental: false, useCompositionProjection: true, compositionProjectionPartIds: ['vocal'] } });
  const commit = (production = null) => compileSongCommit({ song: { id: ids.song, projectId: ids.project }, plan: { songPlanId: ids.song, currentRevision: { id: ids.base, revisionNumber: 1, createdAt: '2026-10-01T00:00:00Z', document: { ...source.document, ...(production ? { production } : {}) } } }, envelope, renderer: runtime, productionReferences: source.references });
  return { data, source, decision, envelope, runtime, commit };
}
export async function observedReference(kind = 'hum') {
  const fixture = audioPerceptionFixture(kind, { flat: true, songId: ids.song });
  const prepared = await prepareAudioPerceptionInput(fixture);
  const attemptId = stableUuid(`production-observation-${kind}`);
  const execution = { attemptId, baseRevisionId: ids.base, provider: 'mock', deployment: 'offline', modelVersion: 'offline-v1', api: 'audio-chat', requestHash: sha256Hex('request'), responseHash: sha256Hex(fixture.rawResponse.rawResponseText), rawEvidenceRef: { namespace: 'perception-provider-evidence', songId: ids.song, attemptId, eventType: 'raw_response' }, usage: {}, schemaVersion: 1, transport: 'injected-offline' };
  const set = createAudioObservationSet({ providerOutput: fixture.providerOutput, receipt: prepared.receipt, execution });
  const { id: _id, contentHash: _hash, ...snapshot } = fixture.snapshot;
  const updated = { ...snapshot, audioObservationSet: set };
  return { ...updated, id: stableUuid(`production-retained-${kind}`), contentHash: productionHash(updated) };
}
export function addAdvisory(fixture, reference, description = 'Retain the short, uneven articulation while developing a new melody.') {
  const materialId = `material:${reference.audioObservationSet.identity.observationSetId}`, citation = `${reference.id}:gesture`;
  fixture.decision.materials.push({ id: materialId, sourceReferences: [{ referenceId: reference.id, contentHash: reference.contentHash }], observationIds: [citation], roleProposal: 'Articulation and phrasing guidance; destination instrument remains open.', intentOrigin: 'inference', preserveDimensions: ['rhythm_articulation'], changeDimensions: ['timbre_texture'], uncertainDimensions: ['pitch_contour'] });
  fixture.decision.operations.push(operation('use_reference_traits', { id: `traits:${materialId}`, materialIds: [materialId], parameters: { acknowledgedAdvisory: true, traits: [{ materialId, dimension: 'rhythm_articulation', description, observationIds: [citation] }] }, evidenceIds: [citation] }));
  return materialId;
}

/** Simulates the existing explicit owner-confirm route; original evidence remains immutable. */
export function confirmObservedReference(reference) {
  const { id, contentHash, createdAt, ...snapshot } = structuredClone(reference);
  const confirmed = { ...snapshot, reviewState: 'confirmed', provenance: { ...snapshot.provenance, reviewedReferenceId: id, reviewedAt: '2026-10-01T00:00:00Z' } };
  return { ...confirmed, id: stableUuid(`production-confirmed:${id}`), contentHash: productionHash(confirmed) };
}

/** Synthetic provider adapter only: fixture music is encoded in the actual admitted handle map. */
export async function encodeAdmittedProductionFixture(value,input,store,songId=ids.song){
  if(!Array.isArray(value?.materials)||!Array.isArray(value?.operations))return value;
  const page=await store.listStarts({runId:songId,limit:100});
  for(const attemptId of page.attemptIds){const started=await store.readEvent({runId:songId,attemptId,eventType:'started'});if(started.payload.inputHash===productionHash(input)){const providerShape=structuredClone(value);for(const material of providerShape.materials)if(!Object.hasOwn(material,'omittedReason'))material.omittedReason=null;return encodeProductionHandleCandidate(providerShape,started.payload.handleMap);}}
  throw new Error('No exact admitted fixture input/handle map was found.');
}
