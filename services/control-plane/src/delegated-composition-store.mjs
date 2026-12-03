import { isScoreOnlyCompositionAuthority } from './composition-authority.mjs';
import { validateDelegatedMetadataProjectionReceipt, validateDelegatedValidationReceipt } from './delegated-composition-validation.mjs';
import path from 'node:path';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';

const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'delegated_composition_integrity', message); };
/** A durable written-result receipt binds publication to the original non-audio
 * authority. It grants no recording, acceptance or provider retry permission. */
export function delegatedScoreCompletionReceipt(record) {
  if (!isScoreOnlyCompositionAuthority(record.immutable?.admission?.authority) || !record.publication || !record.material || record.downstreamAction)
    fail('A saved-score receipt requires its exact published material and non-audio authority.');
  const publication = record.publication, authority = record.immutable.admission.authority;
  if (publication.materialSha256 !== record.material.materialSha256 || publication.publication?.status !== 'saved' || !publication.publishedRevisionId
      || publication.transition?.authoritySha256 !== authority.authoritySha256
      || publication.transition?.materialSha256 !== record.material.materialSha256
      || publication.transition?.publishedRevisionId !== publication.publishedRevisionId
      || publication.transition?.publishedDocumentSha256 !== record.material.documentSha256
      || publication.transition?.actionId !== authority.actionId)
    fail('The saved-score publication no longer matches its retained material and authority.');
  const body = { version: 'canonical-score-completion-v1', kind: 'saved_score', executionIntent: 'score_only', audioExecution: false,
    admissionSha256: hash(record.immutable.admission), authoritySha256: authority.authoritySha256,
    materialSha256: publication.materialSha256, publishedRevisionId: publication.publishedRevisionId,
    publishedDocumentSha256: publication.transition.publishedDocumentSha256 };
  return { ...body, receiptSha256: hash(body) };
}

export function createDelegatedCompositionStore(store) {
  function validate(record, action) {
    if (!record || record.version !== 1 || record.kind !== 'delegated_composition'
        || record.id !== action.id || record.songId !== action.songId || record.actionSha256 !== hash(action) || record.actionSha256 !== hash(record.action)
        || record.immutableSha256 !== hash(record.immutable)
        || record.immutable.admission.authority.actionId !== action.id) fail('The retained composer run differs from its admitted owner request.');
    if (isScoreOnlyCompositionAuthority(record.immutable.admission.authority) !== (action.executionIntent === 'score_only') || isScoreOnlyCompositionAuthority(record.immutable.admission.authority) && record.downstreamAction) fail('A score-only request must preserve its immutable no-recording intent.');
    if (record.scoreCompletion && hash(record.scoreCompletion) !== hash(delegatedScoreCompletionReceipt(record))) fail('The saved-score completion receipt changed.');
    for (const [key, attempt] of Object.entries(record.attempts)) {
      if (attempt.stage !== key || attempt.requestSha256 !== hash(attempt.request)
          || (attempt.completion && attempt.completionSha256 !== hash(attempt.completion))) fail('A retained composer request or completion receipt changed.');
    }
    for (const attempt of record.attemptHistory ?? []) {
      if (attempt.requestSha256 !== hash(attempt.request) || attempt.status !== 'not_dispatched') fail('A retained unsent-attempt receipt changed.');
    }
    for (const receipt of Object.values(record.validationReceipts ?? {})) validateDelegatedValidationReceipt(receipt, record);
    for (const receipt of Object.values(record.metadataProjectionReceipts ?? {})) validateDelegatedMetadataProjectionReceipt(receipt, record);
    if (record.planningRecoveryReceipt) {
      const { sha256, ...body } = record.planningRecoveryReceipt, proof = body.proof, attempt = record.attempts.planning;
      if (body.version !== 'delegated-planning-projection-authorization-v1' || body.authorization !== 'explicit_continue' || sha256 !== hash(body)
        || proof?.version !== 'delegated-scoped-planning-recovery-v1' || proof.actionSha256 !== record.actionSha256 || proof.immutableSha256 !== record.immutableSha256
        || body.priorError?.code !== 'retained_composition_extension_invalid' || proof.planningRedispatchAllowed !== false || attempt?.status !== 'completed'
        || proof.attemptId !== attempt.attemptId || proof.requestSha256 !== attempt.requestSha256 || proof.completionSha256 !== attempt.completionSha256)
        fail('The explicit scoped-planning recovery lost its retained request or completion.');
    }
    if (record.materializationRecoveryReceipt) {
      const { sha256, ...body } = record.materializationRecoveryReceipt;
      if (body.version !== 'delegated-materialization-resume-v1' || body.kind !== 'materialization_resume' || sha256 !== hash(body)
          || body.actionSha256 !== record.actionSha256 || body.immutableSha256 !== record.immutableSha256
          || body.retainedUnitsSha256 !== hash(record.units) || body.authoringProviderDispatch !== false
          || !['delegated_composition_material_changed', 'delegated_composition_extension_changed'].includes(body.originalError?.code)
          || body.originalRevisionRepresentation !== record.immutable.baseRevision.id
          || body.canonicalRevisionRepresentation !== record.immutable.admission.authority.baseRevisionId) fail('The retained deterministic materialization recovery differs from its completed source.');
    }
    return record;
  }
  async function read(action) {
    const found = await store.readVersioned(action.songId, action.id);
    if (found) validate(found.value, action);
    return found;
  }
  async function create(action, immutable) {
    const existing = await read(action);
    if (existing) {
      if (existing.value.immutableSha256 !== hash(immutable)) fail('This request identity already has different composer inputs.');
      return existing.value;
    }
    const record = { version: 1, kind: 'delegated_composition', id: action.id, songId: action.songId,
      action: structuredClone(action), actionSha256: hash(action), immutable: structuredClone(immutable), immutableSha256: hash(immutable),
      phase: 'admitted', attempts: {}, attemptHistory: [], planDocument: null, planningReceipt: null, palette: null, units: [],
      material: null, publication: null, downstreamAction: null, error: null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    validate(record, action);
    if (await store.compareAndSwap(action.songId, action.id, null, record)) return record;
    const raced = await read(action);
    if (!raced || raced.value.immutableSha256 !== record.immutableSha256) fail('Concurrent composer admission has different immutable inputs.');
    return raced.value;
  }
  async function update(action, change) {
    for (let index = 0; index < 32; index++) {
      const previous = await read(action);
      if (!previous) fail('The admitted composer run is missing. No provider call was made.');
      const next = structuredClone(previous.value);
      if (change(next) === false) return previous.value;
      if (next.immutableSha256 !== previous.value.immutableSha256 || next.actionSha256 !== previous.value.actionSha256) fail('Composer input cannot be changed by a progress update.');
      if (previous.value.planningRecoveryReceipt && hash(next.planningRecoveryReceipt) !== hash(previous.value.planningRecoveryReceipt)) fail('The scoped planning recovery authorization cannot be rewritten.');
      if (previous.value.materializationRecoveryReceipt && hash(next.materializationRecoveryReceipt) !== hash(previous.value.materializationRecoveryReceipt)) fail('The retained materialization recovery receipt cannot be rewritten.');
      if (previous.value.scoreCompletion && hash(next.scoreCompletion) !== hash(previous.value.scoreCompletion)) fail('The saved-score completion receipt cannot be rewritten.');
      next.updatedAt = new Date().toISOString(); validate(next, action);
      if (await store.compareAndSwap(action.songId, action.id, previous.etag, next)) return next;
    }
    throw new HttpError(409, 'delegated_composition_busy', 'Another worker is retaining this same composer run. No inference was repeated.');
  }
  async function find(songId, actionId) {
    const found = await store.readVersioned(songId, actionId);
    if (!found) return null;
    if (found.value.songId !== songId || found.value.id !== actionId) fail('Composer lookup escaped its exact Song/action.');
    return validate(found.value, found.value.action);
  }
  return { create, read, update, find };
}

let configured;
export function configuredDelegatedCompositionStore() {
  configured ??= createDelegatedCompositionStore(createProductionStageStore({ production: config.production,
    rootDirectory: path.resolve(process.env.CONTROL_DELEGATED_COMPOSITION_SPOOL ?? 'work/delegated-composition'),
    namespace: 'delegated-composition-stages', storageAccount: config.storageAccount,
    storageContainer: config.storageContainer, credential: azureCredential() }));
  return configured;
}
