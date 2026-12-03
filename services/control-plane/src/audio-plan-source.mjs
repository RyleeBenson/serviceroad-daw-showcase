import { validatePerformanceAudioExtent } from './performance-audio-extent.mjs';
import { HttpError, requireUuid, stableUuid, sha256Hex, stableJson } from './domain.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { audioPlanHash, bindAudioPlanOutput } from './plan-audio-steps.mjs';
import { addSavedTakeAudioSource } from './audio-api.mjs';
import { getSongAudioRegionSource, getAudioRegion, registerSourceAudio, saveAudioRegion } from './audio-repository.mjs';
import { getAsset, getSongTakeAudioSource } from './repository.mjs';
import { getCompletedPartPerformance } from './part-performance-repository.mjs';
import { findArrangementRender } from './arrangement-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { persistAsset } from './asset-store.mjs';
import { probeAndAnalyzeAudio } from './audio-dsp.mjs';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = message => { throw new HttpError(409, 'audio_plan_source_changed', message); };

async function registerMixSource(songId, output, deps) {
  const render = await deps.findArrangementRender(songId, output.render.planRevisionId, output.render.arrangementId, output.assetId);
  const asset = await deps.getAsset(output.assetId);
  if (!render || !same(render.id, output.render.id) || render.asset.sha256 !== output.sha256
      || render.decodedSampleCount !== output.decodedSampleCount || render.sampleRateHz !== output.sampleRateHz
      || !asset || asset.sha256 !== output.sha256 || asset.byteCount !== output.byteCount
      || output.byteCount > 1024 * 1024 * 1024) fail('The mix has no exact saved same-Song render identity.');
  return registerVerifiedRenderedSource(songId, output, asset, {kind:'arrangement',id:output.render.id}, deps);
}

async function registerPerformanceSource(songId, output, deps) {
  const saved = await deps.getCompletedPartPerformance(songId, output.performance.id), p = output.performance;
  const asset = await deps.getAsset(output.assetId), m = saved?.manifest;
  if (!saved || !same(saved.audioAssetId, output.assetId) || saved.sha256 !== output.sha256
      || !same(saved.revisionId, p.planRevisionId) || saved.partId !== p.partId || saved.artifactKey !== p.artifactKey
      || m?.sourceRoot?.compositionSha256 !== p.compositionSha256
      || (m?.sourceRoot?.scopedMaterialSha256??null) !== (p.scopedMaterialSha256??null) || (m?.sourceRoot?.scoreSourceSha256??null) !== (p.scoreSourceSha256??null)
      || sha256Hex(stableJson(m?.performanceScope)) !== sha256Hex(stableJson(output.performanceScope))
      || audioPlanHash(m?.audioExtent ?? null) !== audioPlanHash(output.audioExtent ?? null)
      || m?.commandsSha256 !== p.commandsSha256 || m?.profileSha256 !== p.profileSha256
      || m?.sampleManifestSha256 !== p.sampleManifestSha256 || m?.profileId !== p.profileId
      || saved.sampleRateHz !== output.sampleRateHz || saved.sampleCount !== output.decodedSampleCount || saved.channels !== output.channels
      || !asset || asset.sha256 !== output.sha256 || asset.byteCount !== output.byteCount || output.byteCount > 1024 * 1024 * 1024) fail('The part has no exact completed same-Song performance receipt.');
  validatePerformanceAudioExtent({ audioExtent: m.audioExtent, endingPolicy: m.endingPolicy,
    sourceRoot: m.sourceRoot, performanceScope: m.performanceScope, profileId: m.profileId, profileSha256: m.profileSha256,
    definitionSha256: m.sourceSampleProfile?.definitionSha256, sampleCount: saved.sampleCount });
  return registerVerifiedRenderedSource(songId, output, asset, {kind:'performance',id:p.id}, deps);
}

async function registerVerifiedRenderedSource(songId, output, asset, identity, deps) {
  const directory = await mkdtemp(path.join(tmpdir(), 'audio-plan-rendered-source-'));
  try {
    const file = path.join(directory, 'mix.wav'), downloaded = await deps.downloadBlob(asset.blobName);
    if (!downloaded.readableStreamBody) fail('The saved mix bytes are unavailable.');
    let count = 0;
    const bounded = new Transform({ transform(chunk, encoding, callback) {
      count += chunk.length; callback(count > output.byteCount ? new Error('Mix bytes exceeded the saved bound.') : null, chunk);
    } });
    await pipeline(downloaded.readableStreamBody, bounded, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    const digest = createHash('sha256'); for await (const chunk of createReadStream(file)) digest.update(chunk);
    if ((await stat(file)).size !== output.byteCount || digest.digest('hex') !== output.sha256) fail('The mix bytes differ from the immutable result.');
    const decoded = await deps.probeAndAnalyzeAudio(file, { maxBins: 65536 });
    if (decoded.sampleRateHz !== output.sampleRateHz || decoded.sampleCount !== output.decodedSampleCount || decoded.channels !== output.channels) fail('The mix independently decoded to different frames.');
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount,
      channels: decoded.channels, waveformLevels: decoded.waveformLevels, ffmpegVersion: decoded.ffmpegVersion }));
    if (bytes.length > 32 * 1024 * 1024) fail('The mix waveform sidecar exceeds its bound.');
    const peaks = await deps.persistAsset({ bytes, contentType: 'application/vnd.serviceroad.waveform+json',
      metadata: { kind: 'waveform_pyramid', sampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount },
      provenance: { source: 'audio_plan_rendered_source', songId, audioAssetId: output.assetId, resultKind:identity.kind, resultId:identity.id } });
    return deps.registerSourceAudio({ songId, assetId: output.assetId, peaksAssetId: peaks.asset.id,
      fileName: `${identity.kind} ${identity.id}.wav`, contentType: asset.contentType,
      decodeSampleRateHz: decoded.sampleRateHz, sampleCount: decoded.sampleCount });
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

/** Register the exact existing audio; no Keep, provider call, copying into a
 * sample bank, or relabeling a separation estimate. The immutable region key
 * recovers a lost create acknowledgement before another step consumes it. */
export async function retainAudioPlanSource({ songId, planId, step, output, region = null }, overrides = {}) {
  songId = requireUuid(songId, 'songId'); planId = requireUuid(planId, 'planId');
  const deps = { addSavedTakeAudioSource, getSongAudioRegionSource, getAudioRegion, saveAudioRegion, getSongTakeAudioSource,
    getAsset, findArrangementRender, getCompletedPartPerformance, registerSourceAudio, downloadBlob, persistAsset, probeAndAnalyzeAudio, ...overrides };
  const bound = bindAudioPlanOutput(output);
  if (!step || typeof step.id !== 'string' || !['one_shot', 'loop', 'part', 'mix'].includes(step.outputKind)) fail('Use the exact saved sound step.');
  let source = await deps.getSongAudioRegionSource(songId, bound.assetId);
  if (!source) {
    if (bound.sourceKind === 'arrangement_mix') source = await registerMixSource(songId, bound, deps);
    else if (bound.sourceKind === 'performed_audio') source = await registerPerformanceSource(songId, bound, deps);
    else {
    if (!bound.takeIds.length || bound.sourceKind === 'estimated_stem') fail('The result has no registered same-Song source or saved Take.');
    const take = await deps.getSongTakeAudioSource(songId, bound.takeIds[0]);
    if (!take || !same(take.asset?.id, bound.assetId) || take.asset.sha256 !== bound.sha256) fail('The retained Take is not this exact same-Song audio asset.');
    await deps.addSavedTakeAudioSource({ songId, takeId: bound.takeIds[0] });
    source = await deps.getSongAudioRegionSource(songId, bound.assetId);
    }
  }
  if (!source || !same(source.asset?.id, bound.assetId) || source.asset.sha256 !== bound.sha256
      || source.decodeSampleRateHz !== bound.sampleRateHz || source.sampleCount !== bound.decodedSampleCount
      || Number(source.asset.channels) !== bound.channels || source.asset.byteCount !== bound.byteCount
      || (source.role === 'estimated_stem') !== (bound.sourceKind === 'estimated_stem')) fail('Source registration differs from the saved output, category or exact decoded identity.');
  const resolved = selected => ({ assetId: bound.assetId, sha256: bound.sha256, sampleRateHz: bound.sampleRateHz,
    sampleCount: bound.decodedSampleCount, startSample: selected?.startSample ?? 0,
    endSample: selected?.endSample ?? bound.decodedSampleCount, takeId: bound.takeIds[0] ?? null,
    regionId: selected?.id ?? null, sourceKind: bound.sourceKind,...(bound.performance?{performanceJobId:bound.performance.id}:{}) });
  if (!region) {
    const existing = bound.region ? await deps.getAudioRegion(songId, bound.region.id) : null;
    if (bound.region && (!existing || !same(existing.sourceAssetId, bound.assetId) || existing.startSample !== bound.region.startSample
        || existing.endSample !== bound.region.endSample || existing.sampleRateHz !== bound.region.sampleRateHz)) fail('The saved selected source region changed before reuse.');
    return { output: bound, source, region: existing, resolvedSource: resolved(bound.region) };
  }
  if (!Number.isSafeInteger(region.startSample) || !Number.isSafeInteger(region.endSample) || region.startSample < 0
      || region.endSample <= region.startSample || region.endSample > bound.decodedSampleCount
      || region.sampleRateHz !== bound.sampleRateHz) fail('Use a nonempty exact interval of the retained sound.');
  const input = { sourceAssetId: bound.assetId, startSample: region.startSample, endSample: region.endSample,
    sampleRateHz: bound.sampleRateHz, label: step.label, intent: 'literal_sample', inspirationRole: null,
    sampleType: ['one_shot', 'loop'].includes(step.outputKind) ? step.outputKind : null,
    tempoBpm: null, musicalKey: null, planRevisionId: null, sectionInstanceId: null };
  // Classification records declared use, not acoustically verified hit count,
  // note pitch, tempo or instrument isolation. The original source stays whole.
  const regionId = stableUuid(`audio-plan-region:v1:${songId}:${planId}:${step.id}:${audioPlanHash(input)}`);
  const saved = await deps.saveAudioRegion({ songId, ...input }, { createRegionId: regionId });
  if (!saved || saved.invalidSource || saved.invalidPlan || !same(saved.id, regionId)
      || !same(saved.sourceAssetId, bound.assetId) || saved.startSample !== input.startSample
      || saved.endSample !== input.endSample || saved.sampleRateHz !== input.sampleRateHz) fail('The selected source interval has no matching durable region readback.');
  bound.region = { id: regionId, startSample: input.startSample, endSample: input.endSample, sampleRateHz: input.sampleRateHz };
  return { output: bound, source, region: saved, resolvedSource: resolved(bound.region) };
}
