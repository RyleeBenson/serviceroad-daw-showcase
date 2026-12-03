import type { ArrangementDocument, SongConversationAudioOutput } from '$lib/control-api';
/** Asset deduplication is not placement identity. Never choose a different crop. */
export function exactKeptRecordingClip(arrangement: ArrangementDocument | null | undefined, output: SongConversationAudioOutput, clipId: string | null | undefined) {
  if (!clipId) return null;
  const clips = arrangement?.clips.filter(clip => clip.id.toLowerCase() === clipId.toLowerCase()) ?? [];
  const clip = clips.length === 1 ? clips[0] : null;
  return clip && clip.source.assetId.toLowerCase() === output.assetId.toLowerCase()
    && clip.source.sha256.toLowerCase() === output.sha256.toLowerCase() ? clip : null;
}
