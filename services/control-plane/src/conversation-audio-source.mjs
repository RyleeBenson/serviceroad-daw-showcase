import { HttpError, requireUuid } from './domain.mjs';

const clone = value => structuredClone(value);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const fail = (code, message) => { throw new HttpError(409, code, message); };
function rangeOf(value) {
  const range = { startSample: Number(value.startSample), endSample: Number(value.endSample), sampleRateHz: Number(value.sampleRateHz) };
  if (!Object.values(range).every(Number.isSafeInteger) || range.startSample < 0 || range.endSample <= range.startSample || range.sampleRateHz < 1) {
    fail('conversation_source_range_invalid', 'The recording needs exact saved decoded sample bounds.');
  }
  return range;
}

// Shared exact saved-source resolver. Kept-only recordings still require their
// existing registration path before this resolver is applicable.
export function resolveConversationAudioSource({ audioContext, sourceAssetId, sourceRegionId = null }) {
  const id = requireUuid(sourceAssetId, 'sourceAssetId');
  const source = audioContext?.sources?.find(item => same(item.id, id));
  if (!source || !/^[a-f0-9]{64}$/.test(source.sha256 ?? '')) fail('conversation_source_unavailable', 'The selected recording has no matching saved source identity.');
  const regionId = sourceRegionId === null ? null : requireUuid(sourceRegionId, 'sourceRegionId');
  const region = regionId === null ? null : audioContext.regions.find(item => same(item.id, regionId));
  if (regionId && (!region || !same(region.sourceAssetId, id))) fail('conversation_source_region_changed', 'The selected region does not belong to this recording.');
  const selected = audioContext.selectedContext;
  if (selected?.kind === 'audio_asset' && !same(selected.id, id)) fail('conversation_source_selection_changed', 'The operation changed the selected recording.');
  if (['audio_region', 'inspiration'].includes(selected?.kind) && !same(selected.id, regionId)) fail('conversation_source_selection_changed', 'The operation changed the selected recording region.');
  const range = rangeOf(region ?? { startSample: 0, endSample: source.sampleCount, sampleRateHz: source.sampleRateHz });
  if (!Number.isSafeInteger(source.sampleCount) || range.endSample > source.sampleCount || range.sampleRateHz !== source.sampleRateHz) {
    fail('conversation_source_range_changed', 'The selected range does not match this recording’s saved decoded frames.');
  }
  return { source: clone(source), region: clone(region), ...range, seconds: (range.endSample - range.startSample) / range.sampleRateHz,
    sourceIdentity: { assetId: id, sha256: source.sha256, ...range, regionId } };
}
