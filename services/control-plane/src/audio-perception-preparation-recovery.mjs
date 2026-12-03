import { fileURLToPath } from 'node:url';
import { createCompositionEvidenceStore } from './composition-evidence-store.mjs';
import { requireUuid, sha256Hex, stableJson, stableUuid } from './domain.mjs';

export const preparationRecoveryExecution = Symbol('preparationRecoveryExecution');
const hash = value => sha256Hex(stableJson(value));
const VERSION = 'reviewed-listener-preparation-recovery-v1';
const LEGACY_INPUT = '8854dcf5e5c4e5296d99907da04e19d5661ca3071cf8b9e02604e8061a4dec2d';
const LEGACY_ATTEMPTS = 'a94d3b64b2755905225f84b103a1da9e0f345c899a1be5862d349aa5611f2ae8';
const LEGACY_GATE = 'ded17d43b24aefc66f88d810e19b8deebf2ac1f79bbae9868072aab47f8d20c2';
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '');
let store;
function recoveryStore() {
  return store ??= createCompositionEvidenceStore({ namespace: 'owner-input-evidence', historicalReader: null,
    rootDirectory: fileURLToPath(new URL('../work/listener-preparation-recovery/', import.meta.url)) });
}
export function listenerPreparationRecoveryScope(songId, attemptId) {
  return { runId: requireUuid(songId, 'songId'),
    attemptId: stableUuid(`reviewed-listener-preparation-recovery:${requireUuid(attemptId, 'attemptId')}`), eventType: 'admission' };
}

/** Only an operator-imported, append-once incident admission can bridge an old
 * armed checkpoint. This read never writes, hydrates or grants an allowance.
 * Absence of a provider event alone is never sufficient recovery evidence. */
export async function readReviewedListenerPreparationRecovery({ record, state, entry }, { evidenceStore } = {}) {
  if (record.error?.code !== 'audio_plan_failed' || record.error.message !== 'Audio preparation source hash/range/reference mismatch.'
      || entry.status !== 'dispatch_armed' || entry.dispatchProtocol || entry.prepared || entry.attemptIdentity
      || entry.attachment || entry.evidence || entry.preparationRetry || !entry.snapshot || !entry.attemptId) return null;
  const music = record.steps?.[record.activeStepId]?.music;
  if (music?.preparedMaterial || Object.keys(music?.attempts ?? {}).length) return null;
  const snapshot = entry.snapshot, { id, contentHash, ...body } = snapshot;
  if (snapshot.schemaVersion !== 1 || snapshot.kind !== 'audio' || Object.hasOwn(snapshot, 'sourceAsset') || Object.hasOwn(snapshot, 'selection')
      || id !== stableUuid(`audio-plan-listening-source:${snapshot.songId}:${hash(body)}`)
      || hash(body) !== contentHash || snapshot.songId === requireUuid(snapshot.songId, 'snapshot songId')
      || requireUuid(snapshot.songId, 'snapshot songId') !== requireUuid(record.songId, 'songId')
      || entry.attemptId !== stableUuid(`audio-plan-predecessor-listening:${record.action.id}:${record.activeStepId}:${state.bindingSha256}:${entry.sourceKey}`)) return null;
  const source = state.binding.dependencies.find(item => hash(item.source) === entry.sourceKey)?.source;
  if (!source || requireUuid(snapshot.assetId, 'snapshot assetId') !== requireUuid(source.assetId, 'source assetId')
      || snapshot.sha256 !== source.sha256 || ['startSample', 'endSample', 'sampleRateHz'].some(key => snapshot[key] !== source[key])) return null;
  const admission = (await (evidenceStore ?? recoveryStore()).readEventReadOnly(listenerPreparationRecoveryScope(record.songId, entry.attemptId)))?.payload;
  if (!admission) return null;
  if (admission.version !== VERSION || admission.kind !== 'uuid_case_preparation_rejection'
      || admission.recordSha256 !== hash(record) || admission.stateSha256 !== hash(state)
      || admission.entrySha256 !== hash(entry) || admission.snapshotSha256 !== hash(snapshot)
      || admission.priorErrorSha256 !== hash(record.error) || admission.bindingSha256 !== state.bindingSha256
      || admission.songId !== requireUuid(record.songId, 'songId') || admission.attemptId !== entry.attemptId
      || admission.reviewedSource?.input !== LEGACY_INPUT || admission.reviewedSource?.attempts !== LEGACY_ATTEMPTS
      || admission.reviewedSource?.gate !== LEGACY_GATE
      || !digest(admission.runtimeEvidenceSha256) || !digest(admission.failureEvidenceSha256)
      || !digest(admission.authorizationEvidenceSha256) || admission.providerDispatchOccurred !== false
      || admission.firstDispatchOnExplicitContinue !== true || admission.allowanceChanged !== false)
    throw new Error('Reviewed listener preparation recovery admission does not match the exact failed checkpoint.');
  return { admissionSha256: hash(admission), kind: admission.kind, snapshotSha256: hash(snapshot),
    entrySha256: hash(entry), attemptId: entry.attemptId, firstDispatchAllowed: true };
}
