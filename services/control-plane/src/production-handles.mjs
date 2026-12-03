import { HttpError, requireUuid, stableJson, stableUuid } from './domain.mjs';
import { createProductionBinding, freezeProduction, productionHash, productionReferenceIndex } from './production-decision.mjs';
import { validateArrangementDocument } from './arrangement.mjs';

export const PRODUCTION_HANDLE_LIMITS = Object.freeze({ newTracks: 32, newClips: 128, edits: 128, materials: 128, operations: 64, sources: 640, evidence: 512 });
const slots = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
const fail = (path, message) => { throw new HttpError(400, 'invalid_production_handles', `${path}: ${message}`); };
const digest = (value, path) => { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(path, 'requires an exact lowercase SHA-256.'); return value; };
const exact = (actual, expected, path) => { if (actual !== expected) fail(path, 'differs from the exact server-supplied identity or hash.'); };
const shape = (value, keys, path, message = 'requires only the source-handle fields supplied by this response contract.') => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail(path, message); };
const editFields = Object.freeze({
  add_track: ['id', 'type', 'track'], place_clip: ['id', 'type', 'clip'], move_clip: ['id', 'type', 'clipId', 'timelineStartFrame'],
  trim_clip: ['id', 'type', 'clipId', 'startSample', 'endSample'], split_clip: ['id', 'type', 'clipId', 'splitSample', 'leftClipId', 'rightClipId'],
  duplicate_clip: ['id', 'type', 'clipId', 'newClipId', 'timelineStartFrame'], remove_clip: ['id', 'type', 'clipId'],
  set_clip: ['id', 'type', 'clipId', 'patch'], set_track: ['id', 'type', 'trackId', 'patch']
});
function providerEditShape(edit) {
  const fields = Object.hasOwn(editFields, edit?.type) ? editFields[edit.type] : null, message = 'requires exactly the supported provider edit fields; extensions and aliases are not accepted.';
  if (!fields) fail('edit.type', 'is not a supported provider edit type.');
  shape(edit, fields, 'edit', message);
  if (edit.type === 'add_track') shape(edit.track, ['id', 'name', 'kind', 'role', 'muted', 'solo', 'gainDb', 'pan', 'locks'], 'edit.track', message);
  if (edit.type === 'place_clip') shape(edit.clip, ['id', 'trackId', 'source', 'timelineStartFrame', 'playbackRate', 'muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames', 'locks'], 'edit.clip', message);
  if (['set_track', 'set_clip'].includes(edit.type)) {
    const allowed = edit.type === 'set_track' ? ['name', 'muted', 'solo', 'gainDb', 'pan'] : ['muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames'];
    const key = edit.patch && typeof edit.patch === 'object' && !Array.isArray(edit.patch) ? Object.keys(edit.patch)[0] : null;
    if (!allowed.includes(key)) fail('edit.patch', 'requires exactly one supported provider patch field.');
    shape(edit.patch, [key], 'edit.patch', 'requires exactly one supported provider patch field.');
    const value = edit.patch[key], valid = ['muted', 'solo'].includes(key) ? typeof value === 'boolean' : key === 'name' ? typeof value === 'string' : key.startsWith('fade') ? Number.isSafeInteger(value) : typeof value === 'number' && Number.isFinite(value);
    if (!valid) fail('edit.patch', 'has a value outside its provider patch type.');
  }
}
function json(value, path, maxBytes = 2 * 1024 * 1024) {
  const ancestors = new Set();
  const visit = (item, depth) => {
    if (depth > 24) fail(path, 'exceeds the JSON nesting bound.');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || ancestors.has(item) || !Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype) fail(path, 'requires finite plain JSON without cycles.');
    ancestors.add(item); Object.values(item).forEach(child => visit(child, depth + 1)); ancestors.delete(item);
  };
  visit(value, 0);
  if (Buffer.byteLength(stableJson(value), 'utf8') > maxBytes) fail(path, 'exceeds its bounded JSON size.');
}
const sourceSelection = reference => {
  const selection = reference.selection ?? (reference.startSample != null ? reference : null);
  return selection ? { startSample: Number(selection.startSample), endSample: Number(selection.endSample), sampleRateHz: selection.sampleRateHz } : null;
};
const sourceContains = (source, clip) => source.assetId === clip.assetId && source.sha256 === clip.sha256 && source.selection?.sampleRateHz === clip.sampleRateHz && Number(source.selection.startSample) <= clip.startSample && Number(source.selection.endSample) >= clip.endSample;
function sourceForClip(sources, clip, referenceIds = null) {
  let matches = sources.filter(source => source.referenceId !== null && sourceContains(source, clip) && (!referenceIds || referenceIds.has(source.referenceId)));
  const exactCrop = matches.filter(source => Number(source.selection.startSample) === clip.startSample && Number(source.selection.endSample) === clip.endSample);
  if (exactCrop.length === 1) matches = exactCrop;
  return matches.length === 1 ? matches[0] : null;
}

/** This request-local lookup is server-owned evidence, never supplied by the model. */
export function createProductionHandleMap({ attemptId, songId, baseRevisionId, document, references = [] }) {
  attemptId = requireUuid(attemptId, 'attemptId');
  const binding = createProductionBinding({ songId, baseRevisionId, document, references });
  const index = productionReferenceIndex(references, songId), arrangement = document.arrangement ? validateArrangementDocument(document.arrangement) : null;
  const tracks = (arrangement?.tracks ?? []).map((track, i) => ({ handle: `t${i + 1}`, id: requireUuid(track.id, 'track.id') }));
  const sources = [...references].sort((a, b) => a.id.localeCompare(b.id)).map((reference, i) => ({
    handle: `s${i + 1}`, referenceId: reference.id, assetId: reference.assetId ?? reference.sourceAsset?.assetId ?? null, contentHash: reference.contentHash,
    sha256: reference.sourceAsset?.sha256 ?? reference.originalSha256 ?? reference.sha256 ?? null, selection: sourceSelection(reference),
    observationIds: [...index.observations.entries()].filter(([, entry]) => entry.reference.id === reference.id && entry.observation.category !== 'speech').map(([, entry]) => entry.observation.id).sort()
  }));
  const assets = new Map();
  for (const source of sources) if (source.assetId !== null) {
    source.assetId = requireUuid(source.assetId, 'source.assetId'); digest(source.sha256, 'source.sha256');
    const prior = assets.get(source.assetId);
    if (prior && (prior.sha256 !== source.sha256 || prior.sampleRateHz != null && source.selection?.sampleRateHz != null && prior.sampleRateHz !== source.selection.sampleRateHz)) fail('sources', 'one asset has conflicting immutable hashes or sample rates.');
    assets.set(source.assetId, { sha256: source.sha256, sampleRateHz: source.selection?.sampleRateHz ?? null });
  }
  const clips = (arrangement?.clips ?? []).map((clip, i) => {
    const assetId = requireUuid(clip.source.assetId, 'clip.source.assetId'), original = { ...clip.source, assetId };
    digest(original.sha256, 'clip.source.sha256');
    const prior = assets.get(assetId);
    if (prior && (prior.sha256 !== original.sha256 || prior.sampleRateHz !== null && prior.sampleRateHz !== original.sampleRateHz)) fail('clips', 'existing clip source conflicts with the immutable asset identity.');
    assets.set(assetId, { sha256: original.sha256, sampleRateHz: original.sampleRateHz });
    let source = sourceForClip(sources, original) ?? sources.find(item => item.referenceId === null && item.assetId === assetId);
    if (!source) {
      // A historical asset or ambiguous crop remains visible for existing-clip edits.
      // It does not gain authorization for new placement by appearing here.
      source = { handle: `s${sources.length + 1}`, referenceId: null, assetId, contentHash: null, sha256: original.sha256, selection: null, observationIds: [] };
      sources.push(source);
    }
    return { handle: `c${i + 1}`, id: requireUuid(clip.id, 'clip.id'), trackHandle: tracks.find(track => track.id === clip.trackId.toLowerCase()).handle, sourceHandle: source.handle };
  });
  if (sources.length > PRODUCTION_HANDLE_LIMITS.sources || sources.reduce((count, source) => count + source.observationIds.length, 0) > PRODUCTION_HANDLE_LIMITS.evidence) fail('sources', 'exceeds the explicit source or evidence handle limit; narrow the request.');
  const seed = `production-handles:v1:${attemptId}:${productionHash(binding)}`;
  const allocate = (prefix, count) => slots(prefix, count).map(handle => ({ handle, id: stableUuid(`${seed}:${handle}`) }));
  const body = { schemaVersion: 1, kind: 'production_handle_map', attemptId, binding, arrangementId: arrangement?.id ?? null, limits: PRODUCTION_HANDLE_LIMITS,
    tracks, clips, sources, newTracks: allocate('nt', PRODUCTION_HANDLE_LIMITS.newTracks), newClips: allocate('nc', PRODUCTION_HANDLE_LIMITS.newClips), edits: allocate('e', PRODUCTION_HANDLE_LIMITS.edits) };
  const map = { ...body, contentHash: productionHash(body) };
  validateProductionHandleMap(map);
  return freezeProduction(map);
}

export function validateProductionHandleMap(map) {
  json(map, 'handleMap');
  if (map.schemaVersion !== 1 || map.kind !== 'production_handle_map') fail('handleMap', 'unsupported request handle contract.');
  const { contentHash, ...body } = map;
  exact(digest(contentHash, 'handleMap.contentHash'), productionHash(body), 'handleMap.contentHash');
  const occupied = new Set([map.binding.songId, map.binding.baseRevisionId, map.attemptId, map.arrangementId, ...map.tracks.map(item => item.id), ...map.clips.map(item => item.id), ...map.sources.flatMap(item => [item.referenceId, item.assetId])].filter(Boolean));
  for (const entry of [...map.newTracks, ...map.newClips, ...map.edits]) {
    const id = requireUuid(entry.id, 'handleMap.newId');
    if (occupied.has(id)) fail('handleMap', 'new-ID collision with an existing identity or allocation.');
    occupied.add(id);
  }
  return map;
}

/** Recompute from immutable current facts; rehashing a forged saved map cannot authorize it. */
export function assertProductionHandleBinding(map, source) {
  validateProductionHandleMap(map);
  const expected = createProductionHandleMap(source);
  if (stableJson(map) !== stableJson(expected)) fail('handleMap', 'does not match this attempt, Song, revision, source evidence or arrangement.');
  return map;
}

export function productionHandleCatalog(map) {
  validateProductionHandleMap(map);
  return freezeProduction({ schemaVersion: 1, mapHash: map.contentHash, limits: map.limits,
    tracks: map.tracks.map(({ handle }) => ({ handle })), clips: map.clips.map(({ handle, trackHandle, sourceHandle }) => ({ handle, trackHandle, sourceHandle })),
    sources: map.sources.map(({ handle, referenceId, assetId, selection, observationIds }) => ({ handle, hasReference: referenceId !== null, hasAsset: assetId !== null, placementAllowed: referenceId !== null && assetId !== null && selection !== null, selection, observationIds })),
    newTrackIds: map.newTracks.map(item => item.handle), newClipIds: map.newClips.map(item => item.handle), editIds: map.edits.map(item => item.handle),
    materialIds: slots('m', PRODUCTION_HANDLE_LIMITS.materials), operationIds: slots('o', PRODUCTION_HANDLE_LIMITS.operations),
    evidenceIds: map.sources.flatMap(source => source.observationIds.map(id => `${source.handle}:${id}`)) });
}

function candidateConversion(value, map, encode) {
  json(value, 'candidate', 128 * 1024); validateProductionHandleMap(map);
  // Binding, application receipts and owner-brief authority belong to the server.
  // Reject them before cloning or expanding, even when their values are correct.
  const unboundOnly = 'requires exactly the unbound production fields; unsupported or server-owned fields are not accepted.';
  shape(value, ['intent', 'materials', 'relationships', 'operations', 'alternatives', 'openIssues'], 'candidate', unboundOnly);
  shape(value.intent, ['requestedOutcome', 'hardRequirements', 'softGoals'], 'candidate.intent', unboundOnly);
  const candidate = structuredClone(value), allocatedTracks = new Set(), allocatedClips = new Set(), usedEdits = new Set();
  const encodedDeclarations = new Map(), existingIds = new Set([map.binding.songId, map.binding.baseRevisionId, map.attemptId, map.arrangementId, ...map.tracks.map(item => item.id), ...map.clips.map(item => item.id), ...map.sources.flatMap(item => [item.referenceId, item.assetId])].filter(Boolean));
  const lookup = (entries, identity, path) => {
    const entry = encode && encodedDeclarations.has(identity) ? entries.find(item => item === encodedDeclarations.get(identity)) : entries.find(item => (encode ? item.id : item.handle) === identity);
    if (!entry) fail(path, 'requires an exact handle of the correct entity type from this request; aliases and raw UUIDs are not accepted.');
    return entry;
  };
  const allocate = (entries, input, used, path) => {
    let entry;
    if (encode) {
      requireUuid(input, path);
      if (existingIds.has(input) || encodedDeclarations.has(input)) fail(path, 'new-ID allocation cannot collide with existing or already declared identities.');
      entry = entries[used.size];
      if (!entry) fail(path, 'exceeds the bounded new-ID allocation slots.');
      encodedDeclarations.set(input, entry);
    } else entry = lookup(entries, input, path);
    if (used.has(entry.handle)) fail(path, 'new-ID allocation cannot be reused.');
    used.add(entry.handle);
    return entry;
  };
  const identity = (entries, input, path) => { const entry = lookup(entries, input, path); return encode ? entry.handle : entry.id; };
  const source = (input, path) => {
    const found = map.sources.find(item => item.referenceId !== null && (encode ? item.referenceId : item.handle) === input);
    if (!found) fail(path, 'requires an exact retained source-reference handle.');
    return found;
  };
  const citation = (input, path) => {
    for (const item of map.sources) for (const id of item.observationIds) if (input === `${encode ? item.referenceId : item.handle}:${id}`) return `${encode ? item.handle : item.referenceId}:${id}`;
    fail(path, 'requires an exact server-listed source-qualified citation.');
  };
  const citations = (items, path) => { if (Array.isArray(items)) return items.map(item => citation(item, path)); return items; };
  const materialAliases = new Map((candidate.materials ?? []).map((item, i) => [item.id, `m${i + 1}`]));
  const operationAliases = new Map((candidate.operations ?? []).map((item, i) => [item.id, `o${i + 1}`]));
  const materialIds = new Set(encode ? materialAliases.values() : materialAliases.keys()), operationIds = new Set(encode ? operationAliases.values() : operationAliases.keys());
  if (materialAliases.size !== candidate.materials?.length || operationAliases.size !== candidate.operations?.length) fail('candidate', 'material and operation declarations must have unique IDs.');
  if ([...materialIds].some(id => !slots('m', PRODUCTION_HANDLE_LIMITS.materials).includes(id)) || [...operationIds].some(id => !slots('o', PRODUCTION_HANDLE_LIMITS.operations).includes(id))) fail('candidate', 'material and operation IDs require bounded m/o slots.');
  const declared = (input, path, kind = null) => {
    const result = encode ? (kind === 'material' ? materialAliases.get(input) : kind === 'operation' ? operationAliases.get(input) : materialAliases.get(input) ?? operationAliases.get(input)) : input;
    if (!(kind === 'material' ? materialIds.has(result) : kind === 'operation' ? operationIds.has(result) : materialIds.has(result) || operationIds.has(result))) fail(path, 'must reference a declared material or operation handle.');
    return result;
  };
  const members = (items, path, kind) => Array.isArray(items) ? items.map(item => declared(item, path, kind)) : items;
  for (const material of candidate.materials ?? []) {
    material.id = declared(material.id, 'material.id', 'material');
    material.sourceReferences = (material.sourceReferences ?? []).map(reference => {
      shape(reference, encode ? ['referenceId', 'contentHash'] : ['sourceHandle'], 'material.sourceReferences');
      const found = source(encode ? reference.referenceId : reference.sourceHandle, 'material.sourceReferences');
      if (encode) exact(reference.contentHash, found.contentHash, 'material.contentHash');
      return encode ? { sourceHandle: found.handle } : { referenceId: found.referenceId, contentHash: found.contentHash };
    });
    material.observationIds = citations(material.observationIds, 'material.observationIds');
  }
  for (const relationship of candidate.relationships ?? []) { relationship.materialIds = members(relationship.materialIds, 'relationship.materialIds', 'material'); relationship.evidenceIds = citations(relationship.evidenceIds, 'relationship.evidenceIds'); }
  for (const operation of candidate.operations ?? []) {
    operation.id = declared(operation.id, 'operation.id', 'operation');
    operation.dependencies = members(operation.dependencies, 'operation.dependencies', 'operation'); operation.materialIds = members(operation.materialIds, 'operation.materialIds', 'material');
    operation.evidenceIds = citations(operation.evidenceIds, 'operation.evidenceIds');
    const operationSources = new Set();
    operation.sourceRanges = (operation.sourceRanges ?? []).map(range => {
      shape(range, encode ? ['referenceId', 'originalSha256', 'startSample', 'endSample', 'sampleRateHz'] : ['sourceHandle', 'startSample', 'endSample'], 'operation.sourceRanges');
      const found = source(encode ? range.referenceId : range.sourceHandle, 'operation.sourceRanges'); operationSources.add(found.referenceId);
      if (!found.selection || found.sha256 === null) fail('sourceRange', 'requires an exact retained audio selection.');
      if (encode) { exact(range.originalSha256, found.sha256, 'sourceRange.originalSha256'); exact(range.sampleRateHz, found.selection.sampleRateHz, 'sourceRange.sampleRateHz'); }
      if (!Number.isSafeInteger(range.startSample) || !Number.isSafeInteger(range.endSample) || range.startSample < Number(found.selection.startSample) || range.endSample > Number(found.selection.endSample) || range.endSample <= range.startSample) fail('sourceRange', 'exceeds its exact authorized source selection.');
      return encode ? { sourceHandle: found.handle, startSample: range.startSample, endSample: range.endSample } : { referenceId: found.referenceId, originalSha256: found.sha256, startSample: range.startSample, endSample: range.endSample, sampleRateHz: found.selection.sampleRateHz };
    });
    for (const assertion of operation.preserveAssertions ?? []) assertion.materialId = declared(assertion.materialId, 'preserveAssertion.materialId', 'material');
    for (const trait of operation.parameters?.traits ?? []) { trait.materialId = declared(trait.materialId, 'trait.materialId', 'material'); trait.observationIds = citations(trait.observationIds, 'trait.observationIds'); }
    if (operation.kind === 'edit_composition') {
      if (encode) { exact(operation.parameters?.compositionHash, map.binding.compositionHash, 'compositionHash'); delete operation.parameters.compositionHash; }
      else { if (Object.hasOwn(operation.parameters ?? {}, 'compositionHash')) fail('compositionHash', 'is server-owned and cannot be supplied by the provider.'); if (map.binding.compositionHash === null) fail('compositionHash', 'no bound composition is available.'); operation.parameters.compositionHash = map.binding.compositionHash; }
      if ([2, 3, 4].includes(operation.parameters?.schemaVersion)) {
        for (const key of ['baseRevisionId', 'planHash']) {
          if (encode) { exact(operation.parameters[key], map.binding[key], key); delete operation.parameters[key]; }
          else { if (Object.hasOwn(operation.parameters, key)) fail(key, 'is server-owned and cannot be supplied by the provider.'); operation.parameters[key] = map.binding[key]; }
        }
      }
    }
    for (const edit of operation.parameters?.operations ?? []) {
      providerEditShape(edit);
      const entry = allocate(map.edits, edit.id, usedEdits, 'edit.id'); edit.id = encode ? entry.handle : entry.id;
      const allocateIdentity = (entries, input, used, path) => { const item = allocate(entries, input, used, path); return encode ? item.handle : item.id; };
      const targetTrack = input => identity([...map.tracks, ...map.newTracks.filter(item => allocatedTracks.has(item.handle))], input, 'trackId');
      const targetClip = input => identity([...map.clips, ...map.newClips.filter(item => allocatedClips.has(item.handle))], input, 'clipId');
      if (edit.clipId !== undefined) edit.clipId = targetClip(edit.clipId);
      if (edit.trackId !== undefined) edit.trackId = targetTrack(edit.trackId);
      if (edit.type === 'add_track') edit.track.id = allocateIdentity(map.newTracks, edit.track?.id, allocatedTracks, 'track.id');
      if (edit.type === 'place_clip') {
        edit.clip.id = allocateIdentity(map.newClips, edit.clip?.id, allocatedClips, 'clip.id'); edit.clip.trackId = targetTrack(edit.clip.trackId);
        shape(edit.clip.source, encode ? ['assetId', 'sha256', 'sampleRateHz', 'startSample', 'endSample'] : ['sourceHandle', 'startSample', 'endSample'], 'clip.source');
        const found = encode ? sourceForClip(map.sources, edit.clip.source, operationSources.size ? operationSources : null) : map.sources.find(item => item.handle === edit.clip.source.sourceHandle && item.referenceId !== null && item.assetId !== null && item.selection !== null);
        if (!found) fail('clip.source.assetId', 'new placement requires an unambiguous authorized source handle.');
        if (encode) { exact(edit.clip.source.sha256, found.sha256, 'clip.source.sha256'); exact(edit.clip.source.sampleRateHz, found.selection.sampleRateHz, 'clip.source.sampleRateHz'); }
        if (!Number.isSafeInteger(edit.clip.source.startSample) || !Number.isSafeInteger(edit.clip.source.endSample) || edit.clip.source.startSample < Number(found.selection.startSample) || edit.clip.source.endSample > Number(found.selection.endSample) || edit.clip.source.endSample <= edit.clip.source.startSample) fail('clip.source', 'new placement exceeds its exact authorized source selection.');
        const { startSample, endSample } = edit.clip.source;
        edit.clip.source = encode ? { sourceHandle: found.handle, startSample, endSample } : { assetId: found.assetId, sha256: found.sha256, sampleRateHz: found.selection.sampleRateHz, startSample, endSample };
      }
      for (const key of ['newClipId', 'leftClipId', 'rightClipId']) if (edit[key] !== undefined) edit[key] = allocateIdentity(map.newClips, edit[key], allocatedClips, key);
    }
  }
  for (const alternative of candidate.alternatives ?? []) for (const key of ['changedDecisions', 'retainedDecisions']) alternative[key] = members(alternative[key], `alternative.${key}`);
  for (const issue of candidate.openIssues ?? []) issue.operationIds = members(issue.operationIds, 'issue.operationIds', 'operation');
  return candidate;
}

/** Fixture/context adapter only. Production responses must use expand, never this function. */
export function encodeProductionHandleCandidate(candidate, map) { return candidateConversion(candidate, map, true); }
export function expandProductionHandleCandidate(candidate, { map, ...source }) { assertProductionHandleBinding(map, source); return candidateConversion(candidate, map, false); }

/** Convert named identity fields in server-provided prompt context, never arbitrary prose. */
export function encodeProductionHandleContext(input, map) {
  validateProductionHandleMap(map); json(input, 'context');
  const reference = id => map.sources.find(source => source.referenceId === id);
  const citation = id => { for (const source of map.sources) for (const local of source.observationIds) if (id === `${source.referenceId}:${local}`) return `${source.handle}:${local}`; return id; };
  const visit = (value, selectedSource = null) => {
    if (Array.isArray(value)) return value.map(item => visit(item, selectedSource));
    if (!value || typeof value !== 'object') return value;
    const ownSource = reference(value.referenceId) ?? reference(value.id) ?? selectedSource;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (['referenceId', 'sourceReferenceId'].includes(key) && reference(child)) return [key, reference(child).handle];
      if (['assetId', 'originalAssetId'].includes(key) && typeof child === 'string' && ownSource?.assetId && ownSource.assetId === requireUuid(child, `context.${key}`)) return [key, ownSource.handle];
      if (key === 'id') { const found = reference(child); if (found) return [key, found.handle]; if (typeof child === 'string') return [key, citation(child)]; }
      if (['observationIds', 'evidenceIds'].includes(key) && Array.isArray(child)) return [key, child.map(citation)];
      return [key, visit(child, ownSource)];
    }));
  };
  const result = visit(input);
  if (result.arrangement) {
    result.arrangement.tracks.forEach(track => { const entry = map.tracks.find(item => item.id === requireUuid(track.id, 'context.track.id')); if (!entry) fail('context.track', 'is absent from the exact bound arrangement.'); track.id = entry.handle; });
    result.arrangement.clips.forEach(clip => { const entry = map.clips.find(item => item.id === requireUuid(clip.id, 'context.clip.id')); if (!entry) fail('context.clip', 'is absent from the exact bound arrangement.'); clip.id = entry.handle; clip.trackId = entry.trackHandle; clip.source.assetId = entry.sourceHandle; });
  }
  return result;
}
