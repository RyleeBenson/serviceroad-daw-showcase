import { validateReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateMusicalPlan } from './musical-plan.mjs';
import { validateCompositionUnitV3 } from './composition-v3.mjs';
import { compileScopedCompositionPlan, validateScopedCompositionUnitV3 } from './composition-scoped-plan.mjs';
import { validateDelegatedCompositionAuthority, validateDelegatedPlanningReceipt } from './composition-authority.mjs';

const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(400, 'invalid_composition_draft_material', message); };
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const object = (value, keys, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${name} has unsupported fields.`);
};

export function compositionDraftCoverage(plan, units, { scoped = false } = {}) {
  const authored = units.map(unit => ({ occurrenceId: unit.occurrenceId,
    partIds: [...new Set(unit.events.map(event => event.partId))].sort() }));
  const missing = plan.occurrences.flatMap(occurrence => {
    const written = authored.find(item => item.occurrenceId === occurrence.id);
    const partIds = occurrence.requiredPartIds.filter(id => !written?.partIds.includes(id));
    return !written || partIds.length ? [{ occurrenceId: occurrence.id, partIds }] : [];
  });
  return { authored, missing, complete: !scoped && missing.length === 0,
    assembly: scoped ? 'scoped_units_only' : missing.length ? 'incomplete_units' : 'all_required_units' };
}

/** First-class incomplete material. The parent Plan and unit coordinate proof
 * remain inspectable; no silence, completion or parent ending is fabricated. */
export function validateCompositionDraftEntry(entry) {
  object(entry, ['id', 'runId', 'state', 'sourcePlanRevisionId', 'sourcePlanSha256', 'sourcePlanDocument', 'draftAuthority',
    'planningReceipt', 'scopeProof', 'units', 'coverage', 'derivedReferenceReceipts', 'materialSha256'], 'Draft material entry');
  requireUuid(entry.id, 'draft id'); requireUuid(entry.runId, 'draft runId'); requireUuid(entry.sourcePlanRevisionId, 'sourcePlanRevisionId');
  if (entry.state !== 'partial') fail('Incomplete material must remain explicitly partial.');
  const authority = validateDelegatedCompositionAuthority(entry.draftAuthority);
  if (!same(authority.actionId, entry.id) || !same(authority.baseRevisionId, entry.sourcePlanRevisionId)) fail('Draft identity differs from its original request authority.');
  validateDelegatedPlanningReceipt(entry.planningReceipt);
  const plan = validateMusicalPlan(entry.sourcePlanDocument?.musicalPlan);
  if (entry.sourcePlanSha256 !== hash(entry.sourcePlanDocument)) fail('The retained parent Plan snapshot changed.');
  if (!Array.isArray(entry.units) || !entry.units.length || entry.units.length > 128
      || new Set(entry.units.map(unit => unit.occurrenceId)).size !== entry.units.length) fail('Retain one through 128 distinct authored occurrence units.');
  const scoped = authority.scope.kind === 'occurrence_parts';
  if (scoped) {
    const expected = compileScopedCompositionPlan({ planDocument: entry.sourcePlanDocument, scope: authority.scope });
    if (stableJson(entry.scopeProof) !== stableJson(expected.scopeProof)) fail('The scope proof does not match its unchanged parent Plan.');
    if (entry.planningReceipt.kind === 'saved_plan_scope' && (entry.planningReceipt.sourcePlanSha256 !== entry.sourcePlanSha256
      || entry.planningReceipt.scopeProofSha256 !== expected.scopeProof.sha256)) fail('The saved-Plan receipt differs from the selected source.');
  } else if (entry.scopeProof !== null) fail('Whole/new material cannot claim a scoped parent transformation.');
  if (!scoped && entry.planningReceipt.kind === 'saved_plan_scope') {
    const selection = compileScopedCompositionPlan({ planDocument: entry.sourcePlanDocument, scope: authority.scope });
    if (entry.planningReceipt.sourcePlanSha256 !== entry.sourcePlanSha256
      || entry.planningReceipt.scopeProofSha256 !== selection.scopeProof.sha256) fail('The saved whole-Plan selection receipt changed.');
  }
  for (const unit of entry.units) {
    if (!plan.occurrences.some(item => item.id === unit.occurrenceId)) fail('An authored unit is outside its retained Plan.');
    const options = { planDocument: entry.sourcePlanDocument, planRevisionId: entry.sourcePlanRevisionId,
      planSha256: entry.sourcePlanSha256, runId: entry.runId, occurrenceId: unit.occurrenceId };
    const normalized = scoped ? validateScopedCompositionUnitV3(unit, { ...options, scope: authority.scope, scopeProof: entry.scopeProof })
      : validateCompositionUnitV3(unit, options);
    if (stableJson(normalized) !== stableJson(unit)) fail('Stored units must retain their exact validated canonical form.');
  }
  const coverage = compositionDraftCoverage(plan, entry.units, { scoped });
  if (coverage.complete || stableJson(entry.coverage) !== stableJson(coverage)) fail('Partial coverage cannot claim complete composition or hide unresolved occurrences/parts.');
  if (!Array.isArray(entry.derivedReferenceReceipts) || entry.derivedReferenceReceipts.length > 32) fail('Derived reference receipts must be bounded.');
  for (const receipt of entry.derivedReferenceReceipts) {
    object(receipt, ['referenceId', 'contentHash', 'origin', 'sourceRequestMessageId', 'planningResponseSha256'], 'Derived reference receipt');
    requireUuid(receipt.referenceId, 'referenceId');
    if (!same(receipt.sourceRequestMessageId, authority.requestMessageId)
      || !['supplied', 'requested_draft'].includes(receipt.origin)
      || !/^[a-f0-9]{64}$/.test(receipt.contentHash ?? '')
      || (receipt.planningResponseSha256 !== null && !/^[a-f0-9]{64}$/.test(receipt.planningResponseSha256))) fail('Derived reference identity is invalid.');
  }
  const { materialSha256, ...body } = entry;
  if (materialSha256 !== hash(body)) fail('The retained material hash differs from its exact units and provenance.');
  return structuredClone(entry);
}

export function validateCompositionDraftMaterial(value) {
  if (value?.schemaVersion === 2) {
    object(value, ['schemaVersion','entries','alternatives'], 'Draft material');
    const legacy = validateCompositionDraftMaterial({schemaVersion:1,entries:value.entries});
    if (!Array.isArray(value.alternatives) || value.alternatives.length + legacy.entries.length > 32
      || new Set([...legacy.entries,...value.alternatives].map(entry=>String(entry.id).toLowerCase())).size !== legacy.entries.length+value.alternatives.length
      || Buffer.byteLength(stableJson(value),'utf8') > 4*1024*1024) fail('Alternatives require bounded unique retained identities.');
    return {schemaVersion:2,entries:legacy.entries,alternatives:value.alternatives.map((entry,index)=>validateReinterpretationDraft(entry,{alternatives:value.alternatives.slice(0,index)}))};
  }
  object(value, ['schemaVersion', 'entries'], 'Draft material');
  if (value.schemaVersion !== 1 || !Array.isArray(value.entries) || value.entries.length > 32
      || new Set(value.entries.map(entry => String(entry.id).toLowerCase())).size !== value.entries.length) fail('Draft material needs a bounded unique entry list.');
  if (Buffer.byteLength(stableJson(value), 'utf8') > 4 * 1024 * 1024) fail('Retained draft material exceeds its bounded document size; its worker receipts remain saved.');
  return { schemaVersion: 1, entries: value.entries.map(validateCompositionDraftEntry) };
}
