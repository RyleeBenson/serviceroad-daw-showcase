import { HttpError, sha256Hex, stableJson } from './domain.mjs';

export const SOURCE_RENDER_PREPARATION_POLICY = 'source-render-preparation-v1';
export const PREPARED_SOURCE_PROFILE_VERSION = 'source-sample-profile-v3';
const hash = value => sha256Hex(stableJson(value));
const fail = message => { throw new HttpError(409, 'source_render_preparation_invalid', message); };

/** Derive only reversible playback gain and gate evidence. Never trim an attack,
 * transpose a score, synthesize a sustain loop, or certify musical acceptance. */
export function deriveSourceRenderPreparation({ sample, analysis, mapping }) {
  const m = analysis.renderPreparationMeasurement;
  if (!m || m.version !== 'source-render-measurement-v1' || m.sourceSha256 !== sample.sha256
      || m.sampleRateHz !== sample.sampleRateHz || m.sampleCount !== sample.sampleCount || m.channels !== sample.channels
      || !/^[a-f0-9]{64}$/.test(m.algorithmSha256 ?? '') || !Number.isFinite(m.peak) || m.peak <= 0 || m.peak > 1.0001
      || !Number.isFinite(m.rms) || m.rms <= 0 || !Number.isInteger(m.bodyStartFrame) || m.bodyStartFrame < 0
      || !Number.isInteger(m.bodyEndFrame) || m.bodyEndFrame <= m.bodyStartFrame || m.bodyEndFrame > sample.sampleCount
      || !Number.isInteger(m.hopFrames) || m.hopFrames !== Math.max(1, Math.round(sample.sampleRateHz * .01))
      || !Number.isFinite(m.maximumBlockRms) || m.maximumBlockRms <= 0
      || !Number.isFinite(m.noiseFloorEstimate) || m.noiseFloorEstimate < 0
      || !Number.isFinite(m.clippedFraction) || m.clippedFraction < 0 || m.clippedFraction > 1
      || m.bodyThreshold !== Math.max(2 / 32768, m.maximumBlockRms * .1)) fail('Source preparation needs the complete exact sample envelope measurement.');
  const pitch = analysis.pitch;
  const stablePitch = pitch?.status === 'estimated' && pitch.confidence >= .85 && pitch.voicedFraction >= .9
    && (pitch.maximumDeviationCents ?? Infinity) <= 35;
  const reviewChannels = analysis.observations?.channels ?? [], envelope = analysis.observations?.rmsEnvelope ?? [];
  // Ignore measured quiet frames when assessing a captured note; silence is not
  // evidence against pitch, and a noisy or unstable body still cannot earn boost.
  const reviewFrames = reviewChannels.flatMap(channel => (channel.pitchFrames ?? []).filter(row => {
    const blocks = envelope.slice(Math.floor(row[0] / m.hopFrames), Math.ceil(row[1] / m.hopFrames));
    return blocks.length > 0 && blocks.reduce((sum, block) => sum + block[2], 0) / blocks.length >= m.bodyThreshold;
  }));
  const voiced = reviewFrames.filter(row => row[4] === true && row[5] >= .85).map(row => row[3]);
  const reviewStablePitch = reviewFrames.length >= 3 && voiced.length / reviewFrames.length >= .9
    && Math.max(...voiced) - Math.min(...voiced) <= .7;
  const reviewTransient = reviewChannels.length === sample.channels && reviewChannels.every(channel => channel.spectralPeakIndices?.length === 1);
  const transient = mapping.kind === 'one_shot' && (analysis.attackCountEstimate === 1 || reviewTransient);
  const signalToFloor = m.noiseFloorEstimate > 0 ? m.maximumBlockRms / m.noiseFloorEstimate : Infinity;
  const boostEligible = m.peak >= .01 && m.clippedFraction === 0
    && (mapping.kind === 'pitched' ? stablePitch || reviewStablePitch : transient && signalToFloor >= 10);
  const targetPeak = 10 ** (-3 / 20);
  const requestedGainDb = 20 * Math.log10(targetPeak / m.peak);
  // Attenuation is always safe; positive gain is bounded and needs useful
  // signal evidence. No makeup gain based on an entire mostly-silent passage.
  const gainDb = Number(Math.min(24, requestedGainDb, boostEligible ? Infinity : 0).toFixed(6));
  const bodyWindowFrames = Math.min(Math.max(1, Math.ceil(sample.sampleRateHz * .02)), m.bodyEndFrame - m.bodyStartFrame);
  const body = { version: SOURCE_RENDER_PREPARATION_POLICY, sampleSha256: sample.sha256,
    measurementSha256: hash(m), sourcePeak: m.peak, sourceRms: m.rms,
    gainDb, targetSourcePeakDbfs: -3, maximumBoostDb: 24, boostEligible,
    boostReason: boostEligible ? 'bounded_signal_evidence' : requestedGainDb <= 0 ? 'attenuation_only' : 'weak_or_uncertain_signal_no_boost',
    preparedPeakEstimate: m.peak * 10 ** (gainDb / 20),
    sampleRateHz: sample.sampleRateHz, bodyStartFrame: m.bodyStartFrame,
    minimumBodyGateFrames: m.bodyStartFrame + bodyWindowFrames,
    bodyThreshold: m.bodyThreshold, onsetPolicy: 'preserve_complete_prepared_sample_attack',
    gatePolicy: 'require_measured_body_before_note_off', originalSourceModified: false,
    samplePcmModified: false, scoreModified: false, acousticAttackAlignmentVerified: false,
    musicalAcceptance: 'unreviewed', noiseIsolationVerified: false };
  return { ...body, preparationSha256: hash(body) };
}

export function sourceMinimumBodyGateFrames(constraints, midi, renderRate) {
  const p = constraints?.renderPreparation;
  if (!p) return null; // Historical profiles keep their original gate contract.
  const { preparationSha256, ...body } = p;
  if (p.version !== SOURCE_RENDER_PREPARATION_POLICY || preparationSha256 !== hash(body)
      || constraints.kind !== 'pitched' || !constraints.supportedMidiNotes.includes(midi)
      || !Number.isSafeInteger(renderRate) || renderRate < 8000 || renderRate > 192000
      || p.sampleRateHz !== constraints.sampleRateHz) fail('The prepared source gate evidence changed.');
  const ratio = 2 ** ((midi - constraints.rootMidi + constraints.tuneCents / 100) / 12);
  return Math.ceil(p.minimumBodyGateFrames * renderRate / p.sampleRateHz / ratio);
}

export function sourcePreparationMessages(preparation) {
  if (!preparation) return [];
  const { preparationSha256, ...body } = preparation;
  if (preparation.version !== SOURCE_RENDER_PREPARATION_POLICY || preparationSha256 !== hash(body)) return [];
  const gain = preparation.gainDb;
  return [
    `Source playback level: ${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB. Original recording, sample attack and written notes are preserved.`,
    ...(!preparation.boostEligible && gain === 0 ? ['Automatic gain was withheld because the source is weak or uncertain. If the part is too quiet, choose a stronger clean sound or a deliberate source region.'] : []),
    'Measured source-body and note-length checks do not establish instrument isolation, exact acoustic attacks, realism or musical acceptance. Listen to the part in the mix.'
  ];
}
