import {arrangementBalance} from './arrangement-mix.mjs';
import { HttpError } from './domain.mjs';
import { arrangementClipDurationFrames, validateArrangementDocument } from './arrangement.mjs';
import { renderArrangementAudio } from './audio-dsp.mjs';

const MAX_RENDER_SECONDS = 30 * 60;
const MAX_RENDER_CLIPS = 512;
const MAX_RENDER_SOURCES = 128;

function roundedFrame(sample, renderRate, sourceRate) {
  const frame = (BigInt(sample) * BigInt(renderRate) + BigInt(Math.floor(sourceRate / 2))) / BigInt(sourceRate);
  if (frame > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(422, 'arrangement_render_limit_exceeded', 'The source-to-render sample conversion exceeds exact integer bounds.');
  return Number(frame);
}

function filterNumber(value) {
  return Number(value.toFixed(6)).toString();
}

export const ARRANGEMENT_HEADROOM_POLICY = 'attenuate_only_peak_headroom_v1';

export function compileArrangementRender(value, { headroomPolicy = null } = {}) {
  if (headroomPolicy !== null && headroomPolicy !== ARRANGEMENT_HEADROOM_POLICY) throw new HttpError(409, 'arrangement_headroom_policy_invalid', 'Use an explicit supported arrangement headroom policy.');
  const arrangement = validateArrangementDocument(value);
  if (arrangement.renderSampleRateHz > 96000) {
    throw new HttpError(422, 'arrangement_render_limit_exceeded', 'Arrangement render output is limited to 96 kHz.');
  }
  if (arrangement.clips.length > MAX_RENDER_CLIPS) {
    throw new HttpError(422, 'arrangement_render_limit_exceeded', `Arrangement render accepts at most ${MAX_RENDER_CLIPS} clips per WAV.`);
  }
  const tracks = new Map(arrangement.tracks.map(track => [track.id.toLowerCase(), track]));
  const soloMode = arrangement.tracks.some(track => track.solo);
  const soloTracks = new Set(arrangement.tracks.filter(track => track.solo && !track.muted).map(track => track.id.toLowerCase()));
  const activeClips = arrangement.clips.filter(clip => {
    const track = tracks.get(clip.trackId.toLowerCase());
    if (clip.muted || track.muted) return false;
    if (soloMode && !soloTracks.has(track.id.toLowerCase())) return false;
    return true;
  });
  if (!activeClips.length) throw new HttpError(422, 'arrangement_has_no_audible_clips', 'Unmute at least one clip on an audible track before rendering.');

  const assetIds = [...new Set(activeClips.map(clip => clip.source.assetId.toLowerCase()))];
  if (assetIds.length > MAX_RENDER_SOURCES) {
    throw new HttpError(422, 'arrangement_render_limit_exceeded', `Arrangement render accepts at most ${MAX_RENDER_SOURCES} distinct source Assets.`);
  }
  const assetInputIndex = new Map(assetIds.map((id, index) => [id, index]));
  const rate = arrangement.renderSampleRateHz;
  const totalFrames = activeClips.reduce((latest, clip) => {
    const duration = arrangementClipDurationFrames(clip, rate);
    return Math.max(latest, clip.timelineStartFrame + duration);
  }, 0);
  if (totalFrames < 1 || totalFrames > rate * MAX_RENDER_SECONDS) {
    throw new HttpError(422, 'arrangement_render_limit_exceeded', `Arrangement render duration must be between one frame and ${MAX_RENDER_SECONDS / 60} minutes.`);
  }

  const filters = [];
  const labels = [];
  activeClips.forEach((clip, index) => {
    const track = tracks.get(clip.trackId.toLowerCase());
    const source = clip.source;
    const sourceStart = roundedFrame(source.startSample, rate, source.sampleRateHz);
    const sourceEnd = roundedFrame(source.endSample, rate, source.sampleRateHz);
    const clipFrames = arrangementClipDurationFrames(clip, rate);
    const {left,right} = arrangementBalance(clip.pan,track.pan);
    const gainDb = clip.gainDb + track.gainDb;
    const chain = [
      `aresample=${rate}:first_pts=0`,
      `aformat=sample_fmts=fltp:sample_rates=${rate}:channel_layouts=stereo`,
      `atrim=start_sample=${sourceStart}:end_sample=${sourceEnd}`,
      'asetpts=PTS-STARTPTS'
    ];
    if (clip.fadeInFrames) chain.push(`afade=t=in:ss=0:ns=${clip.fadeInFrames}`);
    if (clip.fadeOutFrames) chain.push(`afade=t=out:ss=${clipFrames - clip.fadeOutFrames}:ns=${clip.fadeOutFrames}`);
    chain.push(`pan=stereo|c0=${filterNumber(left)}*c0|c1=${filterNumber(right)}*c1`);
    if (gainDb !== 0) chain.push(`volume=${filterNumber(gainDb)}dB`);
    // FFmpeg's amix aligns input starts to the first frame it receives, so an
    // offset expressed only through PTS is not a reliable timeline placement.
    // Delay the decoded samples themselves in the already-normalized render
    // rate so every clip reaches the mixer at its exact arrangement frame.
    chain.push(`adelay=${clip.timelineStartFrame}S:all=1`);
    const label = `clip${index}`;
    filters.push(`[${assetInputIndex.get(source.assetId.toLowerCase())}:a:0]${chain.join(',')}[${label}]`);
    labels.push(`[${label}]`);
  });
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0:dropout_transition=0,apad=whole_len=${totalFrames},atrim=end_sample=${totalFrames},asetpts=PTS-STARTPTS[master]`);

  const filterGraph = filters.join(';');
  if (filterGraph.length > 4 * 1024 * 1024) throw new HttpError(422, 'arrangement_render_limit_exceeded', 'Arrangement filter graph exceeds the renderer limit.');
  return {
    arrangement,
    ...(headroomPolicy ? { headroomPolicy, preserveExactPcm: arrangement.clips.some(clip => clip.recordingProtection === 'exact_master_pcm') } : {}),
    inputAssetIds: assetIds,
    filterGraph,
    sampleRateHz: rate,
    channels: 2,
    totalFrames,
    durationMs: totalFrames * 1000 / rate,
    activeClipCount: activeClips.length
  };
}

export async function renderArrangementToFile({ arrangement, compiled: preparedArrangement, inputPathsByAssetId, outputPath, maxOutputBytes = Number.MAX_SAFE_INTEGER, signal }) {
  const compiled = preparedArrangement ?? compileArrangementRender(arrangement);
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) throw new TypeError('maxOutputBytes must be a positive safe integer.');
  // The output is stereo PCM16 WAV: four payload bytes per decoded frame.
  // 1 KiB covers the RIFF/fmt/data headers and any FFmpeg WAV metadata chunks.
  const estimatedWavUpperBoundBytes = compiled.totalFrames * 4 + 1024;
  if (estimatedWavUpperBoundBytes > maxOutputBytes) {
    throw new HttpError(413, 'arrangement_render_too_large', 'The arrangement WAV would exceed the saved-asset size limit.');
  }
  const inputPaths = compiled.inputAssetIds.map(assetId => inputPathsByAssetId.get(assetId));
  if (inputPaths.some(value => typeof value !== 'string' || !value)) {
    throw new HttpError(422, 'arrangement_source_unavailable', 'A source Asset file is not available for the arrangement render.');
  }
  let decoded;
  try {
    decoded = await renderArrangementAudio({
      inputPaths,
      filterGraph: compiled.filterGraph,
      outputPath,
      sampleRateHz: compiled.sampleRateHz,
      expectedFrames: compiled.totalFrames, headroomPolicy: compiled.headroomPolicy ?? null, preserveExactPcm: compiled.preserveExactPcm === true, fixedHeadroomGainDb: compiled.fixedHeadroomGainDb ?? null, signal
    });
  } catch (cause) {
    if (signal?.aborted) throw signal.reason;
    if (cause instanceof HttpError) throw cause;
    if (cause?.code === 'ARRANGEMENT_HEADROOM_REQUIRED') throw new HttpError(409, 'arrangement_headroom_required', cause.message);
    throw new HttpError(cause?.code === 'AUDIO_TOOL_TIMEOUT' ? 504 : 422,
      cause?.code === 'AUDIO_TOOL_TIMEOUT' ? 'arrangement_render_timeout' : 'arrangement_render_failed',
      'The saved audio could not be assembled into a fully decoded WAV arrangement.');
  }
  return { ...compiled, estimatedWavUpperBoundBytes, decoded };
}
