/** @typedef {import('../phase-a-api').ProductionDecisionReceipt} Receipt */
/** @param {Receipt|null|undefined} result */
export function isProductionSettled(result) {
  if (!result) return false;
  // A retained request can precede its durable queue entry. Missing admission
  // acknowledgement cannot discard the original request or authorize another.
  if (result.status === 'admission_pending' || result.workflow?.status === 'admission_pending') return false;
  if (['failed', 'cancelled', 'reconciliation_required', 'settled'].includes(result.workflow?.status || '')) return true;
  return ['completed', 'response_saved', 'validation_failed', 'rejected', 'incomplete', 'not_dispatched', 'cancelled', 'not_admitted'].includes(result.status)
    || (result.status === 'outcome_unknown' && !!result.failure);
}

/** Orthogonal evidence must not turn provider completion into a Song/audio claim.
 * @param {Receipt|null|undefined} result */
export function productionLifecycleLabel(result) {
  if (!result) return 'Waiting for confirmation';
  if (result.status === 'admission_pending' || result.workflow?.status === 'admission_pending') return 'Saving your request';
  if (result.application?.status === 'audio_registered') return 'Audio ready';
  if (result.application?.status === 'applied') return 'Edits applied; audio not rendered';
  if (result.publication?.status === 'saved') return 'Suggestion saved for review; edits not applied';
  if (['pending', 'committed_readback_pending', 'reconciliation_required'].includes(result.publication?.status || '')) return 'Song save needs confirmation';
  if (result.publication?.status === 'stale' || result.publication?.status === 'superseded') return 'Suggestion retained for an earlier Song version';
  if (result.status === 'cancelled' || result.workflow?.status === 'cancelled') return 'Request cancelled; late work stays unaccepted';
  if (result.status === 'validation_failed' || result.candidate?.status === 'validation_failed') return 'Suggestion did not pass the Song checks';
  if (result.workflow?.status === 'reconciliation_required' || result.provider?.status === 'unknown' || (result.status === 'outcome_unknown' && result.failure)) return 'Outcome unresolved; check this saved request';
  if (result.workflow?.status === 'failed' || ['rejected', 'incomplete', 'not_dispatched', 'not_admitted'].includes(result.status)) return 'Request stopped';
  if (result.workflow?.status === 'queued' || result.status === 'queued') return 'Request queued';
  if (result.workflow?.status === 'active' || result.status === 'running') return 'Producer is working';
  if (result.savedResponse || result.evidence?.rawResponse || ['completed', 'response_saved'].includes(result.status)) return 'Response retained; Song save not confirmed';
  return 'Waiting for confirmation';
}

/** @param {Receipt|null|undefined} result */
export const hasProductionResponse = result => !!(result?.savedResponse || result?.evidence?.rawResponse);

/** A late callback cannot replace a newer local root, even if it reports saved.
 * @param {import('../control-api').SongPlanRead} current
 * @param {import('../control-api').SongPlanRead|undefined} incoming
 * @param {string} expectedRevisionId */
export function canAdoptProductionPlan(current, incoming, expectedRevisionId) {
  if (!incoming?.currentRevision || incoming.songId?.toLowerCase() !== current.songId?.toLowerCase()
      || current.currentRevision.id.toLowerCase() !== expectedRevisionId.toLowerCase()) return false;
  const before = current.currentRevision, after = incoming.currentRevision;
  return after.id.toLowerCase() !== before.id.toLowerCase()
    && Number.isSafeInteger(before.revisionNumber) && Number.isSafeInteger(after.revisionNumber)
    && after.revisionNumber > before.revisionNumber;
}

/** @param {Receipt[]} existing @param {Receipt[]} incoming */
export function mergeProductionHistory(existing, incoming) {
  const byId = new Map(existing.filter(item => item.attemptId).map(item => [item.attemptId?.toLowerCase(), item]));
  for (const item of incoming) {
    if (!item.attemptId || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(item.attemptId)) throw new Error('Saved producer history contains an invalid request identity.');
    byId.set(item.attemptId.toLowerCase(), item);
  }
  return [...byId.values()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || (a.attemptId || '').localeCompare(b.attemptId || ''));
}
