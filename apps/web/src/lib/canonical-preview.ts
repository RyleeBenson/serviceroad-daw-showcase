import type { CanonicalPreviewInput, CanonicalPreviewSetRead, CoproducerProposal, CreateCanonicalPreviewInput, ControlTake, CanonicalPreviewCandidateRead } from './control-api';
import { parseRationalBeat, sha256HexV3, type RationalBeat } from './composition-v3.ts';

export type CanonicalPreviewForm = {
  voiceId: string; startBeat: string; endBeat: string;
  harmonyMode: '' | 'canonical' | 'none'; harmonyAcknowledged: boolean;
  purpose: '' | 'vocal' | 'instrumental';
  settings: CanonicalPreviewInput['settings']; seeds: CanonicalPreviewInput['seeds'];
};
export type PendingCanonicalPreview = { version: 1; songId: string; key: string; input: CreateCanonicalPreviewInput };
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const comparePreviewBeats = (a: RationalBeat, b: RationalBeat) => {
  const value = BigInt(a.n) * BigInt(b.d) - BigInt(b.n) * BigInt(a.d);
  return value < 0n ? -1 : value > 0n ? 1 : 0;
};
export function addPreviewBeats(a: RationalBeat, b: RationalBeat): RationalBeat {
  const n = BigInt(a.n) * BigInt(b.d) + BigInt(b.n) * BigInt(a.d), d = BigInt(a.d) * BigInt(b.d);
  const gcd = (a: bigint, b: bigint): bigint => b ? gcd(b, a % b) : a;
  const divisor = gcd(n, d), result = { n: Number(n / divisor), d: Number(d / divisor) };
  if (!Number.isSafeInteger(result.n) || !Number.isSafeInteger(result.d)) throw new Error('Beat range exceeds exact safe-integer storage.');
  return result;
}
export const previewBeatText = (beat: RationalBeat) => beat.d === 1 ? String(beat.n) : `${beat.n}/${beat.d}`;
export function canonicalPreviewSelection(proposal: CoproducerProposal, form: CanonicalPreviewForm) {
  const composition = proposal.beforeDocument.composition;
  const operation = proposal.operations.find(item => item.type === 'rational_composition_alternatives');
  if (composition?.schemaVersion !== 3 || !operation) throw new Error('Select a saved canonical musical alternative set.');
  const occurrence = composition.occurrences.find(item => item.id === operation.occurrenceId);
  const voice = composition.voices.find(item => item.id === form.voiceId && item.occurrenceId === operation.occurrenceId && item.partId === operation.partId);
  if (!occurrence || !voice) throw new Error('Choose a melody voice from the proposed part and occurrence.');
  const startBeat = parseRationalBeat(form.startBeat, { nonNegative: true }), endBeat = parseRationalBeat(form.endBeat, { nonNegative: true });
  if (comparePreviewBeats(startBeat, endBeat) >= 0 || comparePreviewBeats(startBeat, occurrence.startBeat) < 0 || comparePreviewBeats(endBeat, addPreviewBeats(occurrence.startBeat, occurrence.durationBeats)) > 0) throw new Error('Choose a positive range wholly within this occurrence.');
  const intersects = (item: { startBeat: RationalBeat; durationBeats: RationalBeat }) => comparePreviewBeats(item.startBeat, endBeat) < 0 && comparePreviewBeats(addPreviewBeats(item.startBeat, item.durationBeats), startBeat) > 0;
  return {
    occurrenceId: occurrence.id, range: { startBeat, endBeat },
    melody: { voiceId: voice.id, eventIds: composition.events.filter(item => item.voiceId === voice.id && intersects(item)).map(item => item.id).sort() },
    harmonyIds: composition.harmony.filter(item => item.occurrenceId === occurrence.id && intersects(item)).map(item => item.id).sort()
  };
}
export async function buildCanonicalPreviewInput(proposal: CoproducerProposal, currentRevisionId: string, form: CanonicalPreviewForm): Promise<CanonicalPreviewInput> {
  if (proposal.status !== 'proposed' || !sameId(proposal.baseRevisionId, currentRevisionId)) throw new Error('This proposal no longer targets the current saved Song revision. Saved generated previews remain available.');
  if (!form.purpose || !form.harmonyMode || !form.harmonyAcknowledged) throw new Error('Choose a vocal or instrumental purpose and explicitly acknowledge the harmony selection or omission.');
  if (!form.settings.style.trim()) throw new Error('Enter a style direction for this generated interpretation.');
  const selection = canonicalPreviewSelection(proposal, form);
  const compositionSha256 = await sha256HexV3(proposal.beforeDocument.composition);
  const { harmonyIds, ...scope } = selection;
  return { version: 1, intent: 'generated_interpretation_preview', planRevisionId: currentRevisionId, compositionSha256,
    proposalId: proposal.id, ...scope, harmony: { mode: form.harmonyMode, eventIds: form.harmonyMode === 'canonical' ? harmonyIds : [], acknowledged: true },
    purpose: form.purpose, settings: structuredClone(form.settings), seeds: { ...form.seeds } };
}
export const canonicalPreviewStorageKey = (songId: string, proposalId: string) => `service-road:canonical-preview:pending:v1:${songId.toLowerCase()}:${proposalId.toLowerCase()}`;
export function readPendingCanonicalPreview(storage: Pick<Storage, 'getItem'>, songId: string, proposalId: string): PendingCanonicalPreview | null {
  const text = storage.getItem(canonicalPreviewStorageKey(songId, proposalId));
  if (!text) return null;
  const pending = JSON.parse(text) as PendingCanonicalPreview;
  if (pending?.version !== 1 || typeof pending.songId !== 'string' || !sameId(pending.songId, songId) || typeof pending.key !== 'string' || !pending.key
    || typeof pending.input?.proposalId !== 'string' || !sameId(pending.input.proposalId, proposalId) || pending.input?.version !== 1 || pending.input.intent !== 'generated_interpretation_preview'
    || !/^[a-f0-9]{64}$/.test(pending.input.preparationSha256)) throw new Error('The pending generated-preview recovery record is invalid. No new request was sent.');
  return pending;
}
/** Only an exact persisted receipt reconciles an uncertain POST; never guess by time or revision. */
export function findRecoveredCanonicalPreview(sets: CanonicalPreviewSetRead[], pending: PendingCanonicalPreview): CanonicalPreviewSetRead | null {
  return sets.find(item => item.scopeKind === 'canonical_occurrence_v1' && sameId(item.songId, pending.songId) && item.idempotencyKey === pending.key
    && sameId(item.scope.proposalId, pending.input.proposalId) && item.scope.preparationSha256 === pending.input.preparationSha256) ?? null;
}
export function isCanonicalPreviewActive(set: CanonicalPreviewSetRead | null): boolean {
  return !!set && set.candidates.some(candidate => ['queued', 'starting_renderer', 'renderer_waking', 'running'].includes(candidate.status));
}
export function canHandoffCanonicalTake(songId: string, set: CanonicalPreviewSetRead, candidate: CanonicalPreviewCandidateRead, take: ControlTake): boolean {
  return set.scopeKind === 'canonical_occurrence_v1' && sameId(set.songId, songId) && candidate.status === 'succeeded'
    && set.candidates.some(item => item.id === candidate.id) && take.generationId === candidate.generationId
    && candidate.takes.some(item => item.id === take.id && item.generationId === candidate.generationId);
}

/** Explicit API rejections that establish zero new admissions, never inferred from HTTP status alone. */
export const canonicalPreviewAdmissionRejected = (code: string | undefined) => !!code && new Set([
  'provider_dispatch_disabled', 'renderer_not_configured', 'storage_not_configured', 'canonical_preview_blocked',
  'canonical_preview_preparation_changed', 'canonical_preview_stale_source', 'canonical_preview_source_mismatch',
  'canonical_preview_selection_mismatch', 'canonical_preview_proposal_unavailable', 'invalid_canonical_preview',
  'invalid_rational_alternatives', 'invalid_rational_composition_proposal', 'composition_locked', 'stale_plan_revision',
  'preview_proposal_not_found', 'song_plan_not_created', 'preview_source_mismatch', 'invalid_request'
]).has(code);
