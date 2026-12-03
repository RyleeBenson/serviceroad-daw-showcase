import type { CreatePreviewSetInput, PreviewSetRead } from './control-api';
export type PendingSectionPreview = { version: 1; songId: string; key: string; input: CreatePreviewSetInput };
const same = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export const sectionPreviewStorageKey = (songId: string) => `service-road:section-preview:pending:v1:${songId.toLowerCase()}`;
export function readPendingSectionPreview(storage: Pick<Storage, 'getItem'>, songId: string): PendingSectionPreview | null {
  const raw = storage.getItem(sectionPreviewStorageKey(songId));
  if (!raw) return null;
  const value = JSON.parse(raw) as PendingSectionPreview;
  if (value?.version !== 1 || !same(value.songId, songId) || typeof value.key !== 'string' || value.key.length < 8 || value.key.length > 200
    || !value.input || typeof value.input.planRevisionId !== 'string' || typeof value.input.sectionDefinitionId !== 'string'
    || typeof value.input.sectionInstanceId !== 'string' || !value.input.context || !value.input.constraints || !Array.isArray(value.input.candidates)) {
    throw new Error('The saved Preview recovery record is invalid. No new request was sent.');
  }
  return value;
}
export function findRecoveredSectionPreview(sets: PreviewSetRead[], pending: PendingSectionPreview): PreviewSetRead | null {
  return sets.find(item => item.idempotencyKey === pending.key && same(item.songId, pending.songId)
    && same(item.sourcePlanRevisionId, pending.input.planRevisionId)
    && same(item.sectionDefinitionId, pending.input.sectionDefinitionId)
    && same(item.sectionInstanceId, pending.input.sectionInstanceId)) ?? null;
}
/** Clear only our exact record; a newer tab's request must survive a late ACK. */
export function clearPendingSectionPreview(storage: Pick<Storage, 'getItem' | 'removeItem'>, pending: PendingSectionPreview): boolean {
  const key = sectionPreviewStorageKey(pending.songId);
  if (storage.getItem(key) !== JSON.stringify(pending)) return false;
  storage.removeItem(key);
  return true;
}
/** A retry error is never absence proof: another same-key submission may commit
 * after the server's lookup. Only a first submission's deterministic input
 * validation failure releases its locally created identity. */
export function sectionPreviewNotAdmitted(code: string | undefined, freshSubmission = false): boolean {
  return freshSubmission && (code === 'invalid_preview' || code === 'invalid_request');
}
export function samePreviewDecision(saved: {closestCandidateId: string | null; keepTraits: string[]; changeTraits: string[]; note?: string | null} | null, requested: {closestCandidateId: string | null; keepTraits: string[]; changeTraits: string[]; note?: string | null}): boolean {
  if (!saved) return false;
  const traits = (values: string[]) => JSON.stringify([...values].sort());
  return (saved.closestCandidateId === null && requested.closestCandidateId === null || same(saved.closestCandidateId, requested.closestCandidateId))
    && traits(saved.keepTraits) === traits(requested.keepTraits) && traits(saved.changeTraits) === traits(requested.changeTraits)
    && (saved.note ?? null) === (requested.note ?? null);
}
