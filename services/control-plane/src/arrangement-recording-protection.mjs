import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { assertExactRecordingLayout } from './arrangement.mjs';
import { hashDecodedAudioRange, probeAudioFormat } from './audio-dsp.mjs';

export const recordingProtectionCapabilities = Object.freeze({
  schemaVersion: 1,
  mode: 'exact_master_pcm',
  sourceCodecs: ['pcm_s16le', 'pcm_s16be'],
  sourceChannels: 2,
  outputCodec: 'pcm_s16le',
  sampleRatePolicy: 'source_equals_arrangement',
  maxSampleRateHz: 96000,
  requiresNeutralProcessing: true,
  permitsAudibleOverlap: false,
  comparisonFormat: 'interleaved_pcm_f64le',
  originalAssetsModified: false,
  limitation: 'Opt-in equality of final master samples to selected original stereo signed-16-bit PCM frames. It does not promise an identical container file, support PCM24/float/compressed-source protection, or guarantee a generated performance. Ordinary arrangements retain their existing conversion and mixing behavior.'
});

export function protectedRecordingClips(arrangement) {
  return arrangement.clips.filter(clip => clip.recordingProtection === 'exact_master_pcm');
}

export async function prepareProtectedRecordingProof({ arrangement, inputPathsByAssetId, signal }) {
  assertExactRecordingLayout(arrangement);
  const clips = protectedRecordingClips(arrangement);
  if (!clips.length) return null;
  const formats = new Map();
  const regions = [];
  for (const clip of clips) {
    const assetId = clip.source.assetId.toLowerCase();
    const pathname = inputPathsByAssetId.get(assetId);
    if (!pathname) throw new HttpError(422, 'arrangement_source_unavailable', 'A protected recording file is not available.');
    if (!formats.has(assetId)) formats.set(assetId, await probeAudioFormat(pathname, { signal }));
    const format = formats.get(assetId);
    if (!recordingProtectionCapabilities.sourceCodecs.includes(format.codecName) || format.channels !== 2 || format.sampleRateHz !== arrangement.renderSampleRateHz) {
      throw new HttpError(409, 'arrangement_recording_format_unsupported', 'Exact master PCM protection currently requires stereo signed-16-bit PCM at the arrangement sample rate. The original remains unchanged; conversion cannot satisfy this exact promise.', { clipId: clip.id, codecName: format.codecName, channels: format.channels, sampleRateHz: format.sampleRateHz });
    }
    const source = await hashDecodedAudioRange(pathname, { startFrame: clip.source.startSample, endFrame: clip.source.endSample, sampleRateHz: arrangement.renderSampleRateHz, channels: 2, signal });
    regions.push({
      clipId: clip.id, assetId: clip.source.assetId, sourceSha256: clip.source.sha256.toLowerCase(),
      sourceStartFrame: clip.source.startSample, sourceEndFrame: clip.source.endSample,
      timelineStartFrame: clip.timelineStartFrame, timelineEndFrame: clip.timelineStartFrame + source.frameCount,
      frameCount: source.frameCount, sourcePcmSha256: source.sha256,
      ...(clip.source.takeId ? { takeId: clip.source.takeId } : {}),
      ...(clip.source.audioRegionId ? { audioRegionId: clip.source.audioRegionId } : {})
    });
  }
  return { schemaVersion: 1, mode: 'exact_master_pcm', arrangementSha256: sha256Hex(stableJson(arrangement)), sampleRateHz: arrangement.renderSampleRateHz, channels: 2, comparisonFormat: 'interleaved_pcm_f64le', regions };
}

export async function verifyProtectedRecordingProof({ proof, outputPath, outputSha256, signal }) {
  if (!proof) return null;
  const regions = [];
  for (const region of proof.regions) {
    const rendered = await hashDecodedAudioRange(outputPath, { startFrame: region.timelineStartFrame, endFrame: region.timelineEndFrame, sampleRateHz: proof.sampleRateHz, channels: proof.channels, signal });
    if (rendered.sha256 !== region.sourcePcmSha256 || rendered.frameCount !== region.frameCount) throw new HttpError(422, 'arrangement_recording_pcm_mismatch', 'The rendered master changed an exactly protected recording. No successful export receipt was saved.', { clipId: region.clipId });
    regions.push({ ...region, renderedPcmSha256: rendered.sha256 });
  }
  return { ...proof, status: 'verified', outputSha256, regions };
}

export function assertSavedRecordingProof(arrangement, render) {
  const protectedClips = protectedRecordingClips(arrangement);
  if (!protectedClips.length) return;
  const proof = render?.recordingProtection;
  if (proof?.schemaVersion !== 1 || proof?.mode !== 'exact_master_pcm' || proof?.status !== 'verified'
      || proof.arrangementSha256 !== sha256Hex(stableJson(arrangement))
      || proof.outputSha256 !== render.asset?.sha256?.toLowerCase()
      || proof.sampleRateHz !== arrangement.renderSampleRateHz || proof.channels !== 2
      || proof.comparisonFormat !== 'interleaved_pcm_f64le' || !Array.isArray(proof.regions) || proof.regions.length !== protectedClips.length
      || protectedClips.some(clip => {
        const region = proof.regions?.find(region => String(region?.clipId).toLowerCase() === clip.id.toLowerCase());
        return !region || String(region.assetId).toLowerCase() !== clip.source.assetId.toLowerCase() || region.sourceSha256 !== clip.source.sha256.toLowerCase()
          || region.sourceStartFrame !== clip.source.startSample || region.sourceEndFrame !== clip.source.endSample
          || region.timelineStartFrame !== clip.timelineStartFrame || region.timelineEndFrame !== clip.timelineStartFrame + clip.source.endSample - clip.source.startSample
          || region.frameCount !== clip.source.endSample - clip.source.startSample || !/^[a-f0-9]{64}$/.test(region.sourcePcmSha256 || '')
          || region.sourcePcmSha256 !== region.renderedPcmSha256;
      })) throw new HttpError(409, 'arrangement_recording_proof_unavailable', 'The saved export has no matching exact-recording proof. Its historical receipt remains available; it cannot be reported as a verified protected export.');
}
