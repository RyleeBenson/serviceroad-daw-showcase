import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { appendSongPlanRevision, getSongPlan, getSongPlanPublication } from './song-plan-repository.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';
import { assertSongRevisionPreservation } from './song-revision-guards.mjs';
import { makePlanAudioCheckpoint, planAuditionState } from './plan-audition-state.mjs';

/** Finalize only the already-kept audio as a reversible root checkpoint. No
 * renderer, score completion, trimming, source replacement or hidden approval. */
export async function finalizePlanAudio({ songId, baseRevisionId, requestId }, dependencies = {}) {
  const deps = { appendSongPlanRevision, getSongPlan, getSongPlanPublication, ...dependencies };
  songId = requireUuid(songId, 'songId'); baseRevisionId = requireUuid(baseRevisionId, 'baseRevisionId'); requestId = requireUuid(requestId, 'requestId');
  const publication = createSongPlanPublication({ songId, operationId: requestId, baseRevisionId,
    candidateManifestHash: sha256Hex(stableJson({ songId, baseRevisionId, requestId, purpose: 'finalize_kept_arrangement' })), purpose: 'plan_audio_checkpoint' });
  const recovered = await deps.getSongPlanPublication({ songId, publication });
  if (recovered) return { plan: recovered, planAuditions: planAuditionState(recovered), reused: true };
  const plan = await deps.getSongPlan(songId);
  if (!plan?.currentRevision) throw new HttpError(404, 'not_found', 'The saved Song Plan was not found.');
  if (plan.songId.toLowerCase() !== songId || plan.currentRevision.id.toLowerCase() !== baseRevisionId) throw new HttpError(409, 'stale_plan_revision', 'The Song changed. Review its current saved arrangement before finalizing.');
  const before = validateSongPlanDocument(plan.currentRevision.document), document = structuredClone(before);
  const checkpoint = makePlanAudioCheckpoint({ ...plan, currentRevision: { ...plan.currentRevision, document: before } }, requestId);
  document.planAudio = { ...(document.planAudio ?? { schemaVersion: 1, bindings: [] }), checkpoint };
  const candidate = validateSongPlanDocument(document);
  assertSongRevisionPreservation(before, candidate);
  const saved = await deps.appendSongPlanRevision({ songId, baseRevisionId, document: candidate, origin: 'user_edit',
    summary: `Finalized saved arrangement checkpoint: ${checkpoint.clipCount} audible recordings; ${checkpoint.unrecordedOccurrenceIds.length} Plan sections still without explicitly kept recordings.`, restoreFromRevisionId: null }, { publication });
  if (saved?.stale) {
    const won = await deps.getSongPlanPublication({ songId, publication });
    if (won) return { plan: won, planAuditions: planAuditionState(won), reused: true };
    throw new HttpError(409, 'stale_plan_revision', 'The Song changed before its arrangement checkpoint could be saved.');
  }
  if (!saved || saved.missingPlan) throw new HttpError(404, 'not_found', 'The Song Plan was not found.');
  if (saved.invalidPlanAsset || saved.invalidPlanContext) throw new HttpError(409, 'plan_audio_source_changed', 'A saved recording or source reference changed before finalization. Nothing was replaced.');
  if (!saved.publication || !saved.publishedRevision) throw new HttpError(409, 'plan_audio_checkpoint_unconfirmed', 'The checkpoint acknowledgment is uncertain. Recover this same request; do not create another finalization.');
  return { plan: saved, planAuditions: planAuditionState(saved), reused: Boolean(saved.reused) };
}
