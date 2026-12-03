/** Applied producer inputs are separate from the waveform's editable draft.
 * The server, not this UI, resolves executable source identities at admission.
 * @typedef {import('$lib/control-api').AppliedSourceSelection} AppliedSourceSelection
 */
export const sourceRoleLabels = {
  from_request: 'Use as described in my request',
  musical_material: 'Musical idea / riff',
  semantic_progression: 'Song shape / progression',
  sonic_reference: 'Sound / tone reference'
};

/** @param {AppliedSourceSelection[]} selections @param {AppliedSourceSelection} selected */
export function applySourceSelection(selections, selected) {
  const index = selections.findIndex(item => item.assetId.toLowerCase() === selected.assetId.toLowerCase());
  if (index < 0) return [...selections,structuredClone(selected)];
  return selections.map((item,position)=>position===index?structuredClone(selected):item);
}

/** @param {AppliedSourceSelection[]} selections */
export function sourceSelectionsRequest(selections) {
  return selections.map(({kind, id, role, semanticProgression}) => ({kind, id, role, semanticProgression}));
}

/** @param {AppliedSourceSelection} selected @param {import('$lib/control-api').AudioWorkbench} workbench */
export function sourceSelectionIsCurrent(selected, workbench) {
  const source = workbench.assets.find(item => item.asset.id.toLowerCase() === selected.assetId.toLowerCase());
  if (!source || source.asset.sha256 !== selected.sha256 || source.decodeSampleRateHz !== selected.sampleRateHz
    || !Number.isSafeInteger(source.sampleCount) || selected.endSample > source.sampleCount) return false;
  if (selected.kind === 'audio_asset') return selected.id.toLowerCase() === source.asset.id.toLowerCase()
    && selected.startSample === 0 && selected.endSample === source.sampleCount;
  const region = workbench.regions.find(item => item.id.toLowerCase() === selected.id.toLowerCase());
  return !!region && region.sourceAssetId.toLowerCase() === selected.assetId.toLowerCase()
    && region.sampleRateHz === selected.sampleRateHz && region.startSample === selected.startSample && region.endSample === selected.endSample;
}

/** @param {AppliedSourceSelection | undefined} selected @param {{startSample:number,endSample:number}|null} range @param {string} role @param {boolean} semanticProgression */
export function isAppliedSourceDraft(selected, range, role, semanticProgression) {
  return !!selected && !!range && selected.startSample === range.startSample && selected.endSample === range.endSample
    && selected.role === role && selected.semanticProgression === semanticProgression;
}

/** Stored UI choices are untrusted until a fresh same-Song catalog verifies them.
 * Invalid stored choices never become an implicit whole-source request.
 * @param {string|null} raw @param {string} songId @returns {{selections:AppliedSourceSelection[],invalid:boolean}} */
export function readAppliedSourceSelections(raw, songId) {
  if (raw === null) return {selections:[],invalid:false};
  try {
    const data = JSON.parse(raw), known = new Set();
    if (data?.version !== 1 || data.songId !== songId || !Array.isArray(data.selections) || data.selections.length > 32) throw new Error('shape');
    for (const item of data.selections) {
      if (!item || !['audio_asset','audio_region'].includes(item.kind) || !Object.hasOwn(sourceRoleLabels,item.role)
        || typeof item.semanticProgression !== 'boolean' || item.role === 'semantic_progression' && !item.semanticProgression || item.role === 'from_request' && item.semanticProgression
        || ![item.id,item.assetId].every(value=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))
        || typeof item.label !== 'string' || item.label.length > 500 || !/^[a-f0-9]{64}$/.test(item.sha256)
        || ![item.startSample,item.endSample,item.sampleRateHz].every(Number.isSafeInteger)
        || item.startSample<0 || item.endSample<=item.startSample || item.sampleRateHz<1 || known.has(item.assetId.toLowerCase())) throw new Error('selection');
      known.add(item.assetId.toLowerCase());
    }
    return {selections:data.selections,invalid:false};
  } catch { return {selections:[],invalid:true}; }
}

/** @param {AppliedSourceSelection} item */
export function appliedSourceLabel(item) {
  return `${item.label} · ${item.kind === 'audio_asset' ? 'whole recording' : `${(item.startSample/item.sampleRateHz).toFixed(2)}–${(item.endSample/item.sampleRateHz).toFixed(2)} s`} · ${sourceRoleLabels[item.role]}`;
}

/** Fence old scheduled boundary checks across pause, range edits and source changes.
 * Media preview precision follows the browser media clock, not a claimed sample-accurate renderer.
 * @param {{tick:()=>void,playing:()=>boolean,remainingMs:()=>number,schedule?:(fn:()=>void,ms:number)=>any,cancel?:(id:any)=>void}} options */
export function createSampleBoundaryClock({tick,playing,remainingMs,schedule = setTimeout,cancel = clearTimeout}) {
  let epoch = 0;
  /** @type {any} */ let timer = null;
  const stop = () => { epoch++; if (timer !== null) cancel(timer); timer = null; };
  return {
    stop,
    start() {
      stop();
      const owner = epoch;
      const poll = () => {
        if (owner !== epoch) return;
        timer = null; tick();
        if (owner === epoch && playing()) timer = schedule(poll,Math.max(1,Math.min(20,remainingMs())));
      };
      poll();
    }
  };
}
