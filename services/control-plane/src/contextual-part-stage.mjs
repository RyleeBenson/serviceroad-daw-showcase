import { randomUUID } from 'node:crypto';
import { config } from './config.mjs';
import { azureCredential } from './azure-credential.mjs';
import { createProductionStageStore } from './production-stage-store.mjs';
import { HttpError, sha256Hex, stableJson, stableUuid } from './domain.mjs';

const processIdentity = randomUUID(), active = new Map();
const capacitySongId = stableUuid('contextual-part-separator-capacity-song-v1');
const capacityId = stableUuid('contextual-part-separator-capacity-v1');
let configuredStore;
const defaultStore = () => configuredStore ??= createProductionStageStore({ production: true,
  storageAccount: config.storageAccount, storageContainer: config.storageContainer, credential: azureCredential(), namespace: 'contextual-part-stages' });
const binding = action => sha256Hex(stableJson({ actionId: action.id, songId: action.songId, baseRevisionId: action.baseRevisionId,
  sourceDocumentSha256: action.sourceDocumentSha256, input: action.input, context: action.realizationContext }));

function observed(record, action, now) {
  if (!record) return null;
  const value = record.value;
  if (value.schemaVersion !== 1 || value.actionId !== action.id || value.songId !== action.songId || value.bindingSha256 !== binding(action)) {
    throw new HttpError(409, 'contextual_part_stage_conflict', 'The durable contextual stage belongs to different saved input.');
  }
  if (value.recovery?.noDispatch === true) {
    const recovery = value.recovery, job = value.result?.job;
    if (action.input?.type !== 'contextual_part' || value.generationId !== action.input.generationId
        || recovery.mode !== 'verified_registered_outputs_only' || recovery.priorResultSha256 !== sha256Hex(stableJson(recovery.priorResult))
        || !job || job.id !== value.separationJobId || job.sourceAssetId?.toLowerCase() !== recovery.source?.assetId?.toLowerCase()
        || job.sourceSha256 !== recovery.source?.sha256 || recovery.receiptAssetId !== job.receipt?.receiptAssetId
        || recovery.receiptSha256 !== job.receipt?.receiptSha256 || value.result.status !== 'succeeded'
        || value.result.output?.sourceAssetId?.toLowerCase() !== recovery.source?.assetId?.toLowerCase()
        || value.result.output?.separationJobId !== value.separationJobId) {
      throw new HttpError(409, 'contextual_part_stage_conflict', 'The exact recovered separation receipt or retained prior result changed.');
    }
  }
  if (value.result) return structuredClone(value.result);
  const expired = now > Date.parse(value.deadline);
  return { status: expired ? 'outcome_unknown' : 'running', stage: 'separation', separationJobId: value.separationJobId,
    blocker: expired ? 'The separation process stopped reporting before its saved result was confirmed. Its original stage is retained; no new separation is launched.' : null };
}

/** Blob-backed state is shared by API and worker containers. Local native job
 * files are diagnostics only, never an admission/replay authority here. */
export async function readContextualSeparationStage(action, { store = defaultStore(), now = Date.now() } = {}) {
  const record = await store.readVersioned(action.songId, action.id), result = observed(record, action, now);
  if (result && active.has(action.id)) return { ...result, executionLocallyActive: true };
  if (result?.status === 'succeeded' && action.input?.type === 'contextual_part') {
    const slot = await store.readVersioned(capacitySongId, capacityId);
    if (slot?.value.active && slot.value.actionId === action.id && slot.value.songId === action.songId
        && slot.value.processIdentity === record.value.processIdentity && slot.value.bindingSha256 === record.value.bindingSha256) {
      return { ...result, capacityReconciliationPending: true, requiresAdvance: true, canContinue: true };
    }
  }
  return result;
}

/** Exactly one CAS claimant may begin this stage. A crash after arming is unknown
 * even if it happened before native dispatch. No expiry grants another attempt.
 * The existing same-key generation remains separately recoverable in SQL. */
export async function startContextualSeparationStage({ action, separationJobId, execute }, { store = defaultStore(), now = Date.now() } = {}) {
  const prior = await store.readVersioned(action.songId, action.id);
  if (prior) return observed(prior, action, now);
  const state = { schemaVersion: 1, actionId: action.id, songId: action.songId, bindingSha256: binding(action),
    baseRevisionId: action.baseRevisionId, sourceDocumentSha256: action.sourceDocumentSha256,
    source: structuredClone(action.source), generationId: action.input.generationId, separationJobId,
    requestedRole: action.requestedRole, context: structuredClone(action.realizationContext),
    processIdentity, armedAt: new Date(now).toISOString(), deadline: new Date(now + 30 * 60 * 1000).toISOString(), result: null };
  // API and worker do not share local locks. One global Blob slot also bounds
  // different actions/Songs; an expired unresolved owner is never evicted.
  let slot = await store.readVersioned(capacitySongId, capacityId);
  if (slot?.value.active) {
    const completedOwner = await store.readVersioned(slot.value.songId, slot.value.actionId);
    if (completedOwner?.value.bindingSha256 === slot.value.bindingSha256 && completedOwner.value.processIdentity === slot.value.processIdentity
        && completedOwner.value.result && ['succeeded', 'failed'].includes(completedOwner.value.result.status)) {
      // Terminal retained evidence can reconcile a lost capacity-release ACK.
      if (await store.compareAndSwap(capacitySongId, capacityId, slot.etag, { ...slot.value, active: false, releasedAt: new Date(now).toISOString() })) slot = await store.readVersioned(capacitySongId, capacityId);
    }
  }
  if (slot?.value.active) return { status: Date.parse(slot.value.deadline) < now ? 'outcome_unknown' : 'queued', stage: 'separation',
    blocker: Date.parse(slot.value.deadline) < now ? 'A previous separator execution needs reconciliation before another can start.' : 'Waiting for the current bounded separation to finish.' };
  const slotValue = { schemaVersion: 1, active: true, actionId: action.id, songId: action.songId, processIdentity,
    bindingSha256: state.bindingSha256, deadline: state.deadline };
  if (!await store.compareAndSwap(capacitySongId, capacityId, slot?.etag ?? null, slotValue)) return { status: 'queued', stage: 'separation', blocker: 'The separator is being claimed by another saved action.' };
  async function releaseCapacity() {
    const held = await store.readVersioned(capacitySongId, capacityId);
    if (!held || stableJson(held.value) !== stableJson(slotValue)) throw new Error('The separator capacity identity changed.');
    if (!await store.compareAndSwap(capacitySongId, capacityId, held.etag, { ...slotValue, active: false, releasedAt: new Date().toISOString() })) throw new Error('The separator capacity release was not confirmed.');
  }
  if (!await store.compareAndSwap(action.songId, action.id, null, state)) {
    await releaseCapacity();
    return observed(await store.readVersioned(action.songId, action.id), action, now);
  }
  const retained = await store.readVersioned(action.songId, action.id);
  if (!retained || retained.value.processIdentity !== processIdentity || retained.value.bindingSha256 !== state.bindingSha256) {
    throw new HttpError(409, 'contextual_part_stage_unconfirmed', 'Separation admission readback failed. No native process was started.');
  }
  const work = Promise.resolve().then(execute).catch(error => ({ status: 'outcome_unknown', stage: 'separation',
    separationJobId, blocker: 'The contextual stage did not finish saving its result. Existing files and assets are retained; inspect this stage before another attempt.',
    error: { code: error.code ?? 'contextual_part_stage_failed', message: String(error.message).slice(0, 1000) } })).then(async result => {
    const current = await store.readVersioned(action.songId, action.id);
    if (!current || current.value.processIdentity !== processIdentity || current.value.bindingSha256 !== state.bindingSha256 || current.value.result) {
      throw new Error('The contextual stage lost its exact result-publication identity.');
    }
    const value = { ...current.value, completedAt: new Date().toISOString(), result };
    if (!await store.compareAndSwap(action.songId, action.id, current.etag, value)) throw new Error('The contextual result CAS was not confirmed.');
    const saved = await store.readVersioned(action.songId, action.id);
    if (!saved || stableJson(saved.value) !== stableJson(value)) throw new Error('The contextual result readback differs from the saved stage.');
    // Unknown native/retention outcomes retain the global slot for explicit
    // reconciliation; a timeout is not permission to run a replacement.
    if (result.status !== 'outcome_unknown') await releaseCapacity();
  }).finally(() => active.delete(action.id));
  active.set(action.id, work);
  work.catch(error => process.stderr.write(`contextual_part_stage_unconfirmed=${String(error.code ?? 'retention_failed')}\n`));
  return { status: 'running', stage: 'separation', separationJobId };
}

/** Settle a saved outcome_unknown stage as failed. Only callers that prove no
 * execution can repeat may use this (the T4 stems job is keyed by its input
 * hash and never starts twice). The prior result is retained, and the global
 * slot is released only while this exact stage still owns it. */
export async function settleUnknownSeparationStage({ action, result }, { store = defaultStore(), now = Date.now() } = {}) {
  if (result?.status !== 'failed') throw new Error('Only a failed result can settle an unknown separation stage.');
  const record = await store.readVersioned(action.songId, action.id), prior = observed(record, action, now);
  if (!record || prior.status !== 'outcome_unknown' || active.has(action.id)) return prior;
  const value = { ...record.value, result, priorResult: record.value.result ?? prior, settledAt: new Date(now).toISOString() };
  if (!await store.compareAndSwap(action.songId, action.id, record.etag, value)) return observed(await store.readVersioned(action.songId, action.id), action, now);
  const slot = await store.readVersioned(capacitySongId, capacityId);
  if (slot?.value.active && slot.value.actionId === action.id && slot.value.songId === action.songId
      && slot.value.processIdentity === record.value.processIdentity && slot.value.bindingSha256 === record.value.bindingSha256) {
    await store.compareAndSwap(capacitySongId, capacityId, slot.etag, { ...slot.value, active: false, releasedAt: new Date(now).toISOString() });
  }
  return structuredClone(result);
}

/** Recover publication only from a caller-verified complete registration. The
 * existing stage/owner stays bound; this never acquires a replacement execution.
 * Used by the background normal-stem observer, never an HTTP GET. */
export async function reconcileCompletedSeparationStage({ action, loadVerifiedResult, expectedSeparationSource = null }, { store = defaultStore(), now = Date.now() } = {}) {
  let record = await store.readVersioned(action.songId, action.id);
  if (!record) return null;
  const prior = observed(record, action, now);
  // The local executor may still be removing its lock after SQL registration.
  // Let this process finish publication/release before recovering its evidence.
  // Failed publication clears active in finally, so a later scan can reconcile.
  if (active.has(action.id)) return prior;
  if (prior.status === 'failed') return prior;
  const alreadyCompleted = record.value.result?.status === 'succeeded';
  const result = alreadyCompleted && !expectedSeparationSource ? structuredClone(record.value.result) : await loadVerifiedResult();
  if (!result) return prior;
  // Contextual extraction separates its generated mix, not the original
  // conditioning recording. Only that internal caller may provide a separately
  // receipt-verified source; the durable action binding and CAS owner stay exact.
  if (expectedSeparationSource && (action.input?.type !== 'contextual_part' || !action.input.generationId
      || record.value.generationId !== action.input.generationId || !/^[a-f0-9-]{36}$/i.test(expectedSeparationSource.assetId ?? '')
      || !/^[a-f0-9]{64}$/.test(expectedSeparationSource.sha256 ?? ''))) {
    throw new HttpError(409, 'separation_reconciliation_invalid', 'The generated-mix recovery source has no exact contextual stage binding.');
  }
  const source = expectedSeparationSource ?? action.source;
  if (result.status !== 'succeeded' || result.job?.status !== 'succeeded'
      || result.job.id !== record.value.separationJobId || result.job.songId.toLowerCase() !== action.songId.toLowerCase()
      || result.job.sourceAssetId.toLowerCase() !== source.assetId.toLowerCase()
      || result.job.sourceSha256 !== source.sha256 || !result.job.receipt?.receiptSha256) {
    throw new HttpError(409, 'separation_reconciliation_invalid', 'Only exact, verified completed estimates can reconcile this saved stage.');
  }
  const assertConcurrentResult = value => {
    if (expectedSeparationSource && (value.result?.status !== 'succeeded'
        || value.result.output?.assetId?.toLowerCase() !== result.output?.assetId?.toLowerCase()
        || value.result.output?.sha256 !== result.output?.sha256
        || value.result.output?.separationJobId !== result.job.id
        || value.result.output?.sourceAssetId?.toLowerCase() !== source.assetId.toLowerCase())) {
      throw new HttpError(409, 'separation_reconciliation_invalid', 'The concurrently published contextual estimate differs from its verified receipt.');
    }
  };
  let value = record.value;
  if (alreadyCompleted) assertConcurrentResult(value);
  if (!alreadyCompleted) {
    value = { ...record.value, result, completedAt: new Date(now).toISOString(),
      recovery: { mode: 'verified_registered_outputs_only', recoveredAt: new Date(now).toISOString(),
        receiptAssetId: result.job.receipt.receiptAssetId, receiptSha256: result.job.receipt.receiptSha256,
        ...(expectedSeparationSource ? { source: structuredClone(source), priorResult: structuredClone(record.value.result ?? null),
          priorResultSha256: sha256Hex(stableJson(record.value.result ?? null)), noDispatch: true } : {}) } };
    if (!await store.compareAndSwap(action.songId, action.id, record.etag, value)) {
      record = await store.readVersioned(action.songId, action.id);
      const concurrent = observed(record, action, now);
      if (concurrent?.status !== 'succeeded') return concurrent;
      value = record.value;
      assertConcurrentResult(value);
    } else {
      const saved = await store.readVersioned(action.songId, action.id);
      if (!saved || stableJson(saved.value) !== stableJson(value)) throw new Error('Recovered separation completion readback was not confirmed.');
    }
  }
  const slot = await store.readVersioned(capacitySongId, capacityId);
  // A released slot or a later different owner is never changed by recovery.
  if (slot?.value.active && slot.value.actionId === action.id && slot.value.songId === action.songId
      && slot.value.processIdentity === value.processIdentity && slot.value.bindingSha256 === value.bindingSha256) {
    if (!await store.compareAndSwap(capacitySongId, capacityId, slot.etag, { ...slot.value, active: false, releasedAt: new Date(now).toISOString(),
      releaseEvidence: { receiptAssetId: result.job.receipt.receiptAssetId, receiptSha256: result.job.receipt.receiptSha256 } })) {
      throw new Error('Recovered separation capacity release was not confirmed.');
    }
    const released = await store.readVersioned(capacitySongId, capacityId);
    if (!released || released.value.active && released.value.actionId === action.id && released.value.songId === action.songId
        && released.value.processIdentity === value.processIdentity && released.value.bindingSha256 === value.bindingSha256) {
      throw new Error('Recovered separation capacity release readback was not confirmed.');
    }
  }
  return structuredClone(value.result);
}
