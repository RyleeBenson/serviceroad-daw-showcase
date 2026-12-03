import { HttpError, requireUuid } from './domain.mjs';

const fail = message => { throw new HttpError(400, 'invalid_audio_source_selections', message); };
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const roles = ['from_request','musical_material','semantic_progression','sonic_reference'];

/** User-applied scopes name saved objects, never client-provided audio facts. */
export function validateAudioSourceSelections(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) fail('Apply between one and 32 source scopes.');
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['kind','id','role','semanticProgression'].includes(key))
      || !['audio_asset','audio_region'].includes(item.kind) || !roles.includes(item.role) || typeof item.semanticProgression !== 'boolean'
      || item.role === 'semantic_progression' && item.semanticProgression !== true
      || item.role === 'from_request' && item.semanticProgression !== false) fail('Each source scope needs a saved recording or region and either the request-inferred role or an explicit owner role.');
    const id = requireUuid(item.id,'sourceSelections.id'), key = `${item.kind}:${id}`;
    if (seen.has(key)) fail('A source scope was applied twice.'); seen.add(key);
    return {kind:item.kind,id,role:item.role,semanticProgression:item.semanticProgression};
  });
}

/** Audio context is built from this Song's linked originals and saved regions.
 * Freeze the complete exact selected interval before any planner dispatch. */
export function compileAudioSourceSelections(value,{audioContext,songId}={}) {
  const selections = validateAudioSourceSelections(value), assets = new Set();
  if (!same(audioContext?.songId,songId)) fail('Source scopes must belong to the current Song.');
  return selections.map(selection => {
    const matches = selection.kind === 'audio_region' ? (audioContext.regions ?? []).filter(item => same(item.id,selection.id)) : [];
    if (selection.kind === 'audio_region' && matches.length !== 1) fail('The selected saved region is absent or ambiguous in this Song.');
    const region = matches[0] ?? null, assetId = region?.sourceAssetId ?? selection.id;
    const sources = (audioContext.sources ?? []).filter(item => same(item.id,assetId));
    if (sources.length !== 1 || assets.has(requireUuid(assetId,'sourceAssetId'))) fail('Apply exactly one whole-recording or sample scope per original source.');
    assets.add(requireUuid(assetId,'sourceAssetId'));
    const source = sources[0], startSample = region ? Number(region.startSample) : 0,
      endSample = region ? Number(region.endSample) : source.sampleCount, sampleRateHz = source.sampleRateHz;
    if (!/^[a-f0-9]{64}$/.test(source.sha256 ?? '') || ![source.sampleCount,startSample,endSample,sampleRateHz].every(Number.isSafeInteger)
      || source.sampleCount < 1 || sampleRateHz < 1 || startSample < 0 || endSample <= startSample || endSample > source.sampleCount
      || region && (Number(region.sampleRateHz) !== sampleRateHz || region.sourceSha256 && region.sourceSha256 !== source.sha256))
      fail('The selected scope no longer matches the original decoded frames and hash.');
    return {context:{kind:selection.kind,id:selection.id},role:selection.role,semanticProgression:selection.semanticProgression,
      sourceIdentity:{assetId:requireUuid(source.id,'sourceAssetId'),sha256:source.sha256,regionId:region?requireUuid(region.id,'sourceRegionId'):null,
        startSample,endSample,sampleRateHz,sampleCount:source.sampleCount,channels:source.channels??null}};
  });
}
