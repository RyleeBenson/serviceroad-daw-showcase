import type { ArrangementClip, ArrangementDocument, ArrangementRecordingProtectionCapability, ArrangementRenderReceipt, ArrangementRenderRecord } from '../control-api';

export function exactRecordingCapability(value: ArrangementRecordingProtectionCapability | null): boolean {
  return value?.schemaVersion === 1 && value.mode === 'exact_master_pcm' && value.sourceChannels === 2
    && value.outputCodec === 'pcm_s16le' && value.sampleRatePolicy === 'source_equals_arrangement'
    && value.requiresNeutralProcessing === true && value.permitsAudibleOverlap === false
    && value.comparisonFormat === 'interleaved_pcm_f64le' && value.originalAssetsModified === false;
}

// Advisory layout check only. The server authenticates and decodes the actual
// source bytes; a WAV filename or MIME type cannot establish PCM16 eligibility.
export function recordingProtectionLayoutIssues(document: ArrangementDocument, candidateClipId?: string): string[] {
  const issues: string[] = [];
  const tracks = new Map(document.tracks.map(track => [track.id, track]));
  const solo = document.tracks.some(track => track.solo);
  const audible = (clip: ArrangementClip) => { const track = tracks.get(clip.trackId); return track && !clip.muted && !track.muted && (!solo || track.solo); };
  const frame = (sample: number, sourceRate: number) => {
    if (!Number.isSafeInteger(sample) || !Number.isSafeInteger(sourceRate) || sourceRate < 1 || !Number.isSafeInteger(document.renderSampleRateHz) || document.renderSampleRateHz < 1) return Number.NaN;
    return Number((BigInt(sample) * BigInt(document.renderSampleRateHz) + BigInt(Math.floor(sourceRate / 2))) / BigInt(sourceRate));
  };
  const duration = (clip: ArrangementClip) => frame(clip.source.endSample, clip.source.sampleRateHz) - frame(clip.source.startSample, clip.source.sampleRateHz);
  for (const clip of document.clips.filter(clip => candidateClipId ? clip.id === candidateClipId : clip.recordingProtection === 'exact_master_pcm')) {
    const track = tracks.get(clip.trackId), name = `Clip ${clip.id.slice(0, 8)}`;
    if (!audible(clip)) issues.push(`${name}: unmute the clip and track and include it in any solo selection before protecting the final export.`);
    if (clip.source.sampleRateHz !== document.renderSampleRateHz || document.renderSampleRateHz > 96000) issues.push(`${name}: exact protection needs the original sample rate, matching the arrangement, at most 96 kHz.`);
    if (clip.gainDb !== 0 || track?.gainDb !== 0 || clip.pan !== 0 || track?.pan !== 0 || clip.fadeInFrames !== 0 || clip.fadeOutFrames !== 0) issues.push(`${name}: set clip and track gain/pan to zero and remove fades before enabling exact protection.`);
    const end = clip.timelineStartFrame + duration(clip);
    if (document.clips.some(other => other.id !== clip.id && audible(other) && other.timelineStartFrame < end && other.timelineStartFrame + duration(other) > clip.timelineStartFrame)) issues.push(`${name}: another audible clip overlaps this passage. Keep ordinary layered playback, or remove the overlap before protecting final-export samples.`);
  }
  return [...new Set(issues)];
}

export function recordingProtectionTransitionIssues(base: ArrangementDocument | null, next: ArrangementDocument): string[] {
  if (!base) return [];
  const issues: string[] = [], guarded = structuredClone(next);
  for (const prior of base.clips.filter(clip => clip.recordingProtection === 'exact_master_pcm')) {
    const clip = guarded.clips.find(clip => clip.id === prior.id);
    if (!clip || ['source', 'trackId', 'timelineStartFrame', 'playbackRate', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames'].some(key => JSON.stringify(prior[key as keyof ArrangementClip]) !== JSON.stringify(clip[key as keyof ArrangementClip])) || next.renderSampleRateHz !== base.renderSampleRateHz) issues.push(`Clip ${prior.id.slice(0, 8)}: save removal of exact protection before changing the recording, placement or processing.`);
    if (clip) clip.recordingProtection = 'exact_master_pcm';
  }
  return [...new Set([...issues, ...recordingProtectionLayoutIssues(guarded)])];
}

export function recordingProtectionSummary(render: ArrangementRenderReceipt | ArrangementRenderRecord): 'none' | 'verified' | 'invalid' {
  const proof = render.recordingProtection;
  if (!proof) return 'none';
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
  if (proof.schemaVersion !== 1 || proof.mode !== 'exact_master_pcm' || proof.status !== 'verified'
      || !hash(proof.arrangementSha256) || !hash(proof.outputSha256) || proof.outputSha256 !== String(render.asset?.sha256).toLowerCase()
      || proof.sampleRateHz !== render.sampleRateHz || proof.channels !== 2 || render.channels !== 2
      || proof.comparisonFormat !== 'interleaved_pcm_f64le' || !Array.isArray(proof.regions) || !proof.regions.length || proof.regions.length > 512
      || new Set(proof.regions.map(region => region?.clipId)).size !== proof.regions.length
      || proof.regions.some(region => !region || !region.clipId || !region.assetId || !hash(region.sourceSha256)
        || !integer(region.sourceStartFrame) || !integer(region.sourceEndFrame) || !integer(region.timelineStartFrame) || !integer(region.timelineEndFrame)
        || region.frameCount <= 0 || region.sourceEndFrame - region.sourceStartFrame !== region.frameCount
        || region.timelineEndFrame - region.timelineStartFrame !== region.frameCount || region.timelineEndFrame > render.decodedSampleCount
        || !hash(region.sourcePcmSha256) || region.sourcePcmSha256 !== region.renderedPcmSha256)) return 'invalid';
  return 'verified';
}
