import { assertExtensionPlanningReceipt } from './composition-extension-planning.mjs';
import { isScoreOnlyCompositionAuthority } from './composition-authority.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { validateMusicalPlan, referenceSetHash } from './musical-plan.mjs';
import { validateCompositionV3, validateCompositionUnitV3, assembleCompositionV3 } from './composition-v3.mjs';
import { compileScopedCompositionPlan, validateScopedCompositionUnitV3 } from './composition-scoped-plan.mjs';
import { validateDelegatedCompositionAuthority, validateDelegatedPlanningReceipt } from './composition-authority.mjs';
import { compileRetainedCompositionExtension, assertRetainedCompositionExtension } from './composition-retained-extension.mjs';
import { compositionDraftCoverage, validateCompositionDraftEntry } from './composition-draft-material.mjs';
import { validateUnitSourceLocks } from './composition-unit-source-locks.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { supersedeAppliedProduction } from './production-archive.mjs';
import { appendSongPlanRevision, getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';

const hash = value => sha256Hex(stableJson(value));
const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };

/** Retains real authored units in this Song, without promoting draft authority
 * to Plan approval or filling unwritten scope with invented notes/rests. */
export function materializeDelegatedComposition({ action, admission, planDocument, planningReceipt, units, composition = null,
  referenceSetSha256, references = admission?.references ?? [], derivedReferenceReceipts = [], extensionProof = null }) {
  const authority = validateDelegatedCompositionAuthority(admission?.authority);
  validateDelegatedPlanningReceipt(planningReceipt);
  if (!same(action?.id, authority.actionId) || !same(action.songId, authority.songId)
      || !same(action.baseRevisionId, authority.baseRevisionId) || hash(admission.sourceDocument) !== authority.baseDocumentSha256
      || referenceSetSha256 !== authority.referenceSetSha256 || referenceSetHash(admission.references) !== authority.referenceSetSha256) fail('delegated_composition_material_changed', 'Material must bind its original action, source revision and admitted reference set.');
  const before = clone(admission.sourceDocument), document = clone(before);
  const plan = validateMusicalPlan(planDocument?.musicalPlan, { references });
  if (!Array.isArray(units) || !units.length || units.length > 128) fail('delegated_composition_material_empty', 'Save actual validated occurrence material before publishing a draft checkpoint.');
  const runId = requireUuid(units[0].runId, 'runId'), scoped = authority.scope.kind === 'occurrence_parts';
  const extending = ['append_occurrence', 'add_occurrence_parts'].includes(authority.scope.kind);
  if (extending) {
    assertExtensionPlanningReceipt({ receipt: planningReceipt.extensionPlanning, sourceDocument: before, scope: authority.scope, planningReceipt, musicalPlan: plan });
    if (!same(extensionProof?.planRevisionId, authority.baseRevisionId) || extensionProof?.runId !== runId) fail('delegated_composition_extension_changed', 'The retained extension proof must identify this exact admitted base revision and run.');
    // UUID equality grants identity, not permission to rewrite an already
    // hash-bound proof. Reconstruct using its original verified representation.
    const expected = compileRetainedCompositionExtension({ sourceDocument: before, planDocument, scope: authority.scope,
      planRevisionId: extensionProof.planRevisionId, runId, extensionVersion: extensionProof.version });
    if (stableJson(extensionProof) !== stableJson(expected.extensionProof) || planningReceipt.kind !== 'provider_planning') fail('delegated_composition_extension_changed', 'The extension must retain its exact admitted scope, source score and planning receipt.');
  } else {
    if (planningReceipt.extensionPlanning) fail('delegated_composition_extension_changed', 'A scoped planning projection requires extension authority.');
    if (extensionProof !== null) fail('delegated_composition_extension_changed', 'An extension proof requires the corresponding admitted owner scope.');
    if (before.musicalPlan && stableJson(before.musicalPlan) !== stableJson(planDocument.musicalPlan)) fail('delegated_composition_parent_changed', 'Scoped composition cannot rewrite its existing parent Plan. The authored response remains retained.');
  }
  const scopedPlan = scoped ? compileScopedCompositionPlan({ planDocument, scope: authority.scope }) : null;
  const sourcePlanSha256 = hash(planDocument), authoringDocument = scopedPlan?.planDocument ?? planDocument;
  if (planningReceipt.kind === 'saved_plan_scope') {
    const selection = scopedPlan ?? compileScopedCompositionPlan({ planDocument, scope: authority.scope });
    if (planningReceipt.sourcePlanSha256 !== sourcePlanSha256 || planningReceipt.scopeProofSha256 !== selection.scopeProof.sha256) fail('delegated_composition_material_changed', 'The saved Plan selection receipt differs from this exact parent and requested scope.');
  }
  const normalizedUnits = units.map(unit => {
    const options = { planDocument, planRevisionId: authority.baseRevisionId, planSha256: sourcePlanSha256, runId, occurrenceId: unit.occurrenceId };
    const normalized = scoped ? validateScopedCompositionUnitV3(unit, { ...options, scope: authority.scope, scopeProof: scopedPlan.scopeProof })
      : validateCompositionUnitV3(unit, options);
    const occurrence = authoringDocument.musicalPlan.occurrences.find(item => item.id === normalized.occurrenceId);
    return validateUnitSourceLocks(normalized, authoringDocument.musicalPlan, references, occurrence);
  });
  if (new Set(normalizedUnits.map(unit => unit.occurrenceId)).size !== normalizedUnits.length) fail('delegated_composition_material_changed', 'Each authored occurrence has one exact retained unit.');
  const coverage = compositionDraftCoverage(plan, normalizedUnits, { scoped });
  let partialEntry = null;
  document.musicalPlan = clone(planDocument.musicalPlan);
  if (coverage.complete) {
    if (before.composition && !extending) fail('delegated_composition_existing_score', 'A new delegated draft cannot overwrite an existing canonical score. Use its scoped edit path.');
    const assembled = assembleCompositionV3({ planDocument, planRevisionId: authority.baseRevisionId, planSha256: sourcePlanSha256,
      runId, referenceSetSha256, units: normalizedUnits, draftAuthority: authority, planningReceipt, extensionProof,
      ...(extending ? { title: before.composition.title } : composition ? { title: composition.title } : {}) });
    if (composition && hash(composition) !== hash(assembled)) fail('delegated_composition_material_changed', 'The supplied complete score differs from its exact retained units and Plan.');
    validateCompositionV3(assembled);
    if (extending) assertRetainedCompositionExtension({ sourceDocument: before, planDocument, composition: assembled, extensionProof });
    document.schemaVersion = 2; document.composition = assembled;
  } else {
    if (extending) fail('delegated_composition_extension_incomplete', 'Retained-score extensions require complete inherited coverage plus the exact newly authored scope before a checkpoint. Their worker material remains retained.');
    if (composition) fail('delegated_composition_partial_claim', 'Partial material cannot be supplied as a complete parent composition.');
    const body = { id: action.id, runId, state: 'partial', sourcePlanRevisionId: authority.baseRevisionId,
      sourcePlanSha256, sourcePlanDocument: clone(planDocument), draftAuthority: clone(authority), planningReceipt: clone(planningReceipt),
      scopeProof: scopedPlan?.scopeProof ?? null, units: normalizedUnits, coverage, derivedReferenceReceipts: clone(derivedReferenceReceipts) };
    partialEntry = validateCompositionDraftEntry({ ...body, materialSha256: hash(body) });
    const existing = document.compositionDraftMaterial?.entries ?? [];
    const duplicate = existing.find(entry => same(entry.id, action.id));
    if (duplicate && duplicate.materialSha256 !== partialEntry.materialSha256) fail('delegated_composition_material_changed', 'This request already has a different immutable draft checkpoint.');
    document.compositionDraftMaterial = { schemaVersion: 1, entries: duplicate ? existing : [...existing, partialEntry] };
  }
  supersedeAppliedProduction(before, document, { baseRevisionId: authority.baseRevisionId });
  if (before.rootDependencies) document.rootDependencies = rebindSongRootDependencies(before, document);
  const checked = validateSongPlanDocument(document);
  assertSongRevisionPreservation(before, checked);
  const sourceBinding = { actionId: action.id, songId: action.songId, authoritySha256: authority.authoritySha256,
    baseRevisionId: authority.baseRevisionId, baseDocumentSha256: authority.baseDocumentSha256,
    sourcePlanSha256, planningReceipt: clone(planningReceipt), referenceSetSha256,
    derivedReferenceReceipts: clone(derivedReferenceReceipts), unitHashes: normalizedUnits.map(unit => ({ occurrenceId: unit.occurrenceId, sha256: hash(unit) })),
    ...(extending ? { extensionProof: clone(extensionProof) } : {}) };
  const body = { version: 'delegated-composition-material-v1', document: checked, sourceBinding, coverage,
    partialMaterialId: partialEntry?.id ?? null, documentSha256: hash(checked),
    ...(extending ? { authoringCoverage: { newlyAuthored: extensionProof.authorOccurrenceIds.map(occurrenceId => ({ occurrenceId,
      partIds: [...extensionProof.authorPartIds] })), retained: compositionDraftCoverage(before.musicalPlan,
      before.composition.occurrences.map(occurrence => ({ occurrenceId: occurrence.id,
        events: before.composition.events.filter(event => event.occurrenceId === occurrence.id) }))).authored } } : {}) };
  return { ...body, materialSha256: hash(body) };
}

export async function publishDelegatedCompositionMaterial({ action, admission, material }, overrides = {}) {
  action = clone(action); admission = clone(admission); material = clone(material);
  const deps = { appendSongPlanRevision, getSongPlan, getSongPlanPublication, ...overrides };
  const authority = validateDelegatedCompositionAuthority(admission?.authority);
  const { materialSha256, ...body } = material ?? {};
  if (material?.version !== 'delegated-composition-material-v1' || materialSha256 !== hash(body)
      || material.documentSha256 !== hash(material.document) || material.sourceBinding.authoritySha256 !== authority.authoritySha256
      || !same(action?.id, authority.actionId) || !same(action.songId, authority.songId)
      || hash(admission.sourceDocument) !== authority.baseDocumentSha256) fail('delegated_composition_material_changed', 'The checkpoint material differs from the immutable admitted draft.');
  validateSongPlanDocument(material.document);
  const publication = createSongPlanPublication({ songId: authority.songId, operationId: authority.actionId,
    baseRevisionId: authority.baseRevisionId, candidateManifestHash: materialSha256, purpose: 'delegated_composition_draft' });
  const confirmed = saved => {
    if (!saved?.publishedRevision?.id || saved.publication?.status !== 'saved'
        || saved.publication.publicationId !== publication.publicationId
        || hash(saved.publishedRevision.document) !== material.documentSha256) fail('delegated_composition_checkpoint_unconfirmed', 'The draft checkpoint has no matching durable revision receipt. Observe this same request before retrying.');
    const publishedRevisionId = saved.publishedRevision.id;
    return { plan: saved, publishedRevisionId, publication: saved.publication, materialSha256,
      transition: { version: 'delegated-composition-checkpoint-v1', actionId: authority.actionId, authoritySha256: authority.authoritySha256,
        originalBaseRevisionId: authority.baseRevisionId, originalBaseDocumentSha256: authority.baseDocumentSha256,
        publishedRevisionId, publishedDocumentSha256: material.documentSha256, materialSha256, publicationId: publication.publicationId },
      currentMatchesCheckpoint: same(saved.currentRevision?.id, publishedRevisionId) && hash(saved.currentRevision?.document) === material.documentSha256 };
  };
  const recovered = await deps.getSongPlanPublication({ songId: authority.songId, publication });
  if (recovered) return confirmed(recovered);
  const current = await deps.getSongPlan(authority.songId);
  if (!same(current?.currentRevision?.id, authority.baseRevisionId)
      || hash(current.currentRevision.document) !== authority.baseDocumentSha256) fail('stale_plan_revision', 'The Song changed during composition. The authored material remains saved in this request; it was not rebased or written over your edits.');
  const saved = await deps.appendSongPlanRevision({ songId: authority.songId, baseRevisionId: authority.baseRevisionId,
    document: material.document, origin: 'user_edit', restoreFromRevisionId: null,
    summary: isScoreOnlyCompositionAuthority(authority) ? 'Saved requested editable score in this Song; no recording was requested or generated' : material.sourceBinding.extensionProof ? 'Saved requested score extension with previous written music retained; requested audio remains a separate candidate'
      : material.coverage.complete ? 'Saved delegated composition draft; requested audio remains a separate candidate' : 'Saved scoped composition material; remaining parent-Plan coverage stays open' },
  { publication, delegatedCompositionCheckpoint: { authoritySha256: authority.authoritySha256, materialSha256, documentSha256: material.documentSha256,
    admittedReferences: admission.references.map(reference => ({ id: reference.id, contentHash: reference.contentHash })),
    derivedReferenceReceipts: material.sourceBinding.derivedReferenceReceipts } });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId: authority.songId, publication });
    if (won) return confirmed(won);
    fail('stale_plan_revision', 'The Song changed before this draft checkpoint. Its material is retained without overwriting the newer revision.');
  }
  if (saved?.invalidPlanAsset || saved?.invalidPlanContext) fail('delegated_composition_source_changed', 'A source/reference binding changed before the draft checkpoint could be saved.');
  return confirmed(saved);
}
