import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { arrangementClipDurationFrames } from './arrangement.mjs';
import { convertAbsoluteFrame, renderedFrame } from './composition-timing.mjs';

const hash = value => sha256Hex(stableJson(value));
const contentFields = ['composition', 'sourceSelectionManifest', 'performance', 'arrangement', 'production', 'protections'];
const kinds = new Set(['instrument', 'effect', 'model', 'sample', 'preset', 'timeline_compiler', 'export_policy', 'processing_graph', 'authority', 'recording', 'source_manifest']);
const modes = new Set(['score_authoritative', 'audio_authoritative', 'hybrid']);
const fail = message => { throw new HttpError(400, 'invalid_song_root_dependencies', message); };
const conflict = message => { throw new HttpError(409, 'song_root_dependencies_changed', message); };
function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail(`${label} contains unknown or invalid fields.`);
}
function text(value, label, max = 192) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail(`${label} must be bounded plain text.`);
}
function digest(value, label) { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(`${label} must be a lowercase SHA-256.`); }
function targets(document) {
  return [...(document.composition?.parts ?? []).map(part => ({ kind: 'part', id: part.id })),
    ...(document.arrangement?.clips ?? []).map(clip => ({ kind: 'clip', id: clip.id }))];
}
const targetKey = target => `${target.kind}:${target.id}`;
function validateTarget(target, document, { allowSong = false } = {}) {
  object(target, ['kind', 'id'], 'Dependency target');
  if (allowSong && target.kind === 'song' && target.id === null) return;
  if (!['part', 'clip'].includes(target.kind) || !targets(document).some(item => targetKey(item) === targetKey(target))) fail('Dependency targets must resolve to an exact part or clip in this root.');
}

/** Hash actual saved content, including unknown future root fields in the
 * structural hash. The dependency manifest itself is deliberately excluded. */
export function songRootContentBindings(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('A Song Plan document is required.');
  const structure = Object.fromEntries(Object.entries(document).filter(([key]) => key !== 'rootDependencies' && !contentFields.includes(key)));
  return { planStructureHash: hash(structure), ...Object.fromEntries(contentFields.map(key => [`${key}Hash`, document[key] === undefined ? null : hash(document[key])])) };
}

function validateAuthorities(authorities, document) {
  if (!Array.isArray(authorities) || authorities.length > 1024) fail('Authority declarations must be a bounded list.');
  const seen = new Set();
  for (const authority of authorities) {
    object(authority, ['target', 'mode', 'bounds'], 'Authority'); validateTarget(authority.target, document);
    const key = targetKey(authority.target);
    if (seen.has(key)) fail('Each part or clip has one explicit authority declaration.'); seen.add(key);
    if (!modes.has(authority.mode)) fail('Choose score_authoritative, audio_authoritative or hybrid authority.');
    if (authority.mode === 'hybrid' && authority.bounds === null) fail('Hybrid authority requires explicit frame bounds.');
    if (authority.bounds !== null) {
      object(authority.bounds, ['startFrame', 'endFrame', 'sampleRateHz'], 'Authority bounds');
      const { startFrame, endFrame, sampleRateHz } = authority.bounds;
      if (!Number.isSafeInteger(startFrame) || startFrame < 0 || !Number.isSafeInteger(endFrame) || endFrame <= startFrame
          || !Number.isSafeInteger(sampleRateHz) || sampleRateHz < 1 || sampleRateHz > 768000) fail('Authority bounds require exact nonempty frames at a declared sample rate.');
      let targetStart = 0, targetEnd;
      if (authority.target.kind === 'clip') {
        const clip = document.arrangement.clips.find(item => item.id === authority.target.id), rate = document.arrangement.renderSampleRateHz;
        targetStart = convertAbsoluteFrame(clip.timelineStartFrame, rate, sampleRateHz);
        targetEnd = convertAbsoluteFrame(clip.timelineStartFrame + arrangementClipDurationFrames(clip, rate), rate, sampleRateHz);
      } else {
        if (!document.composition?.durationBeats || !document.composition?.tempoMap?.length) fail('Bounded part authority requires an effective composition timeline.');
        targetEnd = renderedFrame(document.composition, document.composition.durationBeats, sampleRateHz);
      }
      if (startFrame < targetStart || endFrame > targetEnd) fail('Authority bounds must stay within the selected part or clip timeline.');
    }
    if (authority.target.kind === 'clip' && authority.mode === 'score_authoritative') fail('A recorded clip cannot be silently replaced with score authority.');
  }
}

function validateDependencies(dependencies, document, { allowGeneratedDependencies = false } = {}) {
  if (!Array.isArray(dependencies) || dependencies.length > 4096) fail('Dependency declarations must be a bounded list.');
  const byId = new Map();
  for (const dependency of dependencies) {
    object(dependency, ['id', 'kind', 'scope', 'state', 'identity', 'requires', 'reason'], 'Dependency');
    text(dependency.id, 'Dependency id', 256);
    if (byId.has(dependency.id)) fail('Dependency IDs must be unique.'); byId.set(dependency.id, dependency);
    if (!kinds.has(dependency.kind)) fail('Unknown dependency kind.');
    validateTarget(dependency.scope, document, { allowSong: true });
    if (!Array.isArray(dependency.requires) || dependency.requires.length > 1024 || new Set(dependency.requires).size !== dependency.requires.length) fail('Dependency requirements must be unique and bounded.');
    for (const required of dependency.requires) text(required, 'Required dependency id', 256);
    if (dependency.state === 'pinned') {
      object(dependency.identity, ['id', 'version', 'sha256'], 'Dependency identity');
      text(dependency.identity.id, 'Identity id'); text(dependency.identity.version, 'Identity version'); digest(dependency.identity.sha256, 'Identity sha256');
      if (dependency.reason !== null) fail('A pinned dependency has no unresolved reason.');
    } else if (dependency.state === 'unresolved') {
      if (dependency.identity !== null) fail('An unresolved dependency cannot claim a pinned identity.');
      text(dependency.reason, 'Unresolved reason', 1000);
    } else fail('Dependency state must be pinned or unresolved.');
  }
  const done = new Set(), visiting = new Set();
  function visit(id) {
    if (!byId.has(id)) {
      if (allowGeneratedDependencies && id.startsWith('required:')) return;
      fail('Every dependency requirement must resolve within this root.');
    }
    if (visiting.has(id)) fail('Dependency cycles cannot close a requested output.');
    if (done.has(id)) return;
    visiting.add(id); for (const required of byId.get(id).requires) visit(required); visiting.delete(id); done.add(id);
  }
  for (const id of byId.keys()) visit(id);
}

const songScope = { kind: 'song', id: null };
function unresolved(id, kind, scope, reason) { return { id, kind, scope, state: 'unresolved', identity: null, requires: [], reason }; }
function pinned(id, kind, scope, identity) { return { id, kind, scope, state: 'pinned', identity, requires: [], reason: null }; }

function requiredDependencies(document, authorities, dependencies) {
  const required = [];
  // These describe exact manifests/runtime inputs, not runtime availability or
  // qualification. Unspecified identities remain explicit draft dependencies.
  for (const kind of ['timeline_compiler', 'export_policy', 'processing_graph']) {
    if (!dependencies.some(item => item.kind === kind && item.scope.kind === 'song')) {
      required.push(unresolved(`required:${kind}`, kind, songScope, `Select an exact ${kind.replaceAll('_', ' ')} identity for complete output.`));
    }
  }
  for (const target of targets(document)) {
    const authority = authorities.find(item => targetKey(item.target) === targetKey(target));
    required.push(authority
      ? pinned(`required:authority:${targetKey(target)}`, 'authority', target, { id: authority.mode, version: '1', sha256: hash(authority) })
      : unresolved(`required:authority:${targetKey(target)}`, 'authority', target, 'Declare which score or recording owns this part or region.'));
    if (target.kind === 'part' && authority?.mode !== 'audio_authoritative'
        && !dependencies.some(item => ['instrument', 'model'].includes(item.kind) && targetKey(item.scope) === targetKey(target))) {
      required.push(unresolved(`required:performer:${target.id}`, 'instrument', target, 'Pin the performer/model and its complete assets for this sounding part.'));
    }
    if (target.kind === 'part' && ['audio_authoritative', 'hybrid'].includes(authority?.mode)) {
      // The current Plan does not yet retain a typed part-to-chosen-clip binding.
      // A mode label or a similarly named track cannot substitute for that link.
      required.push(unresolved(`required:recording_authority:${target.id}`, 'recording', target, 'Save a verified binding from this part to its selected recording and placement before complete output.'));
    }
    const binding = target.kind === 'part' && document.performance?.partBindings?.find(item => item.partId === target.id);
    if (binding) {
      required.push(pinned(`required:profile:${target.id}`, 'preset', target, {
        id: binding.profileId, version: `${binding.engineId}:${binding.engineVersion}`, sha256: binding.profileSha256
      }));
      required.push(pinned(`required:samples:${target.id}`, 'sample', target, {
        id: `${binding.profileId}:samples`, version: binding.engineVersion, sha256: binding.sampleManifestSha256
      }));
    }
  }
  for (const clip of document.arrangement?.clips ?? []) {
    required.push(pinned(`required:recording:${clip.id}`, 'recording', { kind: 'clip', id: clip.id }, {
      id: clip.source.assetId, version: 'immutable_asset_v1', sha256: clip.source.sha256
    }));
  }
  if (document.sourceSelectionManifest !== undefined) {
    required.push(pinned('required:source_manifest', 'source_manifest', songScope, {
      id: 'source_selection_manifest', version: String(document.sourceSelectionManifest.schemaVersion), sha256: hash(document.sourceSelectionManifest)
    }));
  } else if ((document.arrangement?.clips?.length ?? 0) > 0) {
    required.push(unresolved('required:source_manifest', 'source_manifest', songScope, 'Retain the complete original selections and their declared use or omission.'));
  }
  return required;
}

/** Creates a draft-safe content binding. Callers supply actual pinned manifests;
 * this builder neither invents identities nor grants renderer qualification. */
export function buildSongRootDependencies({ document, authorities = [], dependencies = [] }) {
  validateAuthorities(authorities, document);
  if (!Array.isArray(dependencies) || dependencies.some(item => typeof item?.id !== 'string' || item.id.startsWith('required:'))) fail('Caller dependency IDs cannot use the reserved required: prefix.');
  validateDependencies(dependencies, document, { allowGeneratedDependencies: true });
  const root = { schemaVersion: 1, contentBindings: songRootContentBindings(document), authorities: structuredClone(authorities),
    dependencies: [...structuredClone(dependencies), ...requiredDependencies(document, authorities, dependencies)] };
  root.authorities.sort((a, b) => targetKey(a.target).localeCompare(targetKey(b.target)));
  root.dependencies.sort((a, b) => a.id.localeCompare(b.id));
  return validateSongRootDependencies(root, document);
}

export function validateSongRootDependencies(value, document) {
  object(value, ['schemaVersion', 'contentBindings', 'authorities', 'dependencies'], 'Root dependencies');
  if (value.schemaVersion !== 1) fail('Unsupported root dependency version.');
  object(value.contentBindings, ['planStructureHash', ...contentFields.map(key => `${key}Hash`)], 'Content bindings');
  if (stableJson(value.contentBindings) !== stableJson(songRootContentBindings(document))) conflict('The saved root dependency hashes no longer match the exact Song content. Rebuild its bindings explicitly.');
  validateAuthorities(value.authorities, document); validateDependencies(value.dependencies, document);
  const supplied = value.dependencies.filter(item => !item.id.startsWith('required:'));
  const expected = requiredDependencies(document, value.authorities, supplied).sort((a, b) => a.id.localeCompare(b.id));
  const actual = value.dependencies.filter(item => item.id.startsWith('required:')).sort((a, b) => a.id.localeCompare(b.id));
  if (stableJson(actual) !== stableJson(expected)) conflict('Required draft dependencies cannot be removed, relabeled or marked ready without their actual content bindings.');
  if (Buffer.byteLength(stableJson(value), 'utf8') > 1024 * 1024) fail('Root dependencies exceed their saved size limit.');
  return structuredClone(value);
}

/** Explicit server-side edit adapter. Reuses declarations from the stored base,
 * never a client copy, and rebuilds derived bindings after canonical mutation.
 * Changing an assignment or processing graph invalidates the affected pins;
 * changing notes alone does not change an installed instrument's identity.
 * Deliberate new authority/pins use buildSongRootDependencies separately. */
export function rebindSongRootDependencies(beforeDocument, document) {
  if (beforeDocument.rootDependencies === undefined) {
    return document.rootDependencies === undefined ? undefined : validateSongRootDependencies(document.rootDependencies, document);
  }
  const previous = validateSongRootDependencies(beforeDocument.rootDependencies, beforeDocument);
  const currentTargets = new Set(targets(document).map(targetKey));
  const authorities = previous.authorities.filter(authority => {
    if (!currentTargets.has(targetKey(authority.target))) return false;
    try { validateAuthorities([authority], document); return true; }
    catch (error) { if (error.code === 'invalid_song_root_dependencies') return false; throw error; }
  });
  const dependencies = previous.dependencies.filter(item => !item.id.startsWith('required:')
    && (item.scope.kind === 'song' || currentTargets.has(targetKey(item.scope))));
  const arrangementChanged = hash(beforeDocument.arrangement ?? null) !== hash(document.arrangement ?? null);
  for (const dependency of dependencies) {
    let reason = null;
    if (dependency.kind === 'processing_graph' && arrangementChanged) reason = 'The audio arrangement changed; recompile and pin the processing graph for this candidate.';
    if (['instrument', 'model', 'sample', 'preset'].includes(dependency.kind)) {
      const binding = (source, partId) => source.performance?.partBindings?.find(item => item.partId === partId) ?? null;
      const changed = dependency.scope.kind === 'part'
        ? hash(binding(beforeDocument, dependency.scope.id)) !== hash(binding(document, dependency.scope.id))
        : hash(beforeDocument.performance ?? null) !== hash(document.performance ?? null);
      if (changed) reason = 'The saved performer assignment changed; verify and pin its exact runtime and assets.';
    }
    if (reason) Object.assign(dependency, { state: 'unresolved', identity: null, reason });
  }
  const validIds = new Set([...dependencies, ...requiredDependencies(document, authorities, dependencies)].map(item => item.id));
  for (const dependency of dependencies) {
    if (dependency.requires.some(id => !validIds.has(id))) {
      Object.assign(dependency, { state: 'unresolved', identity: null, reason: 'A required part or dependency was removed; recompile this dependent operation.' });
      dependency.requires = dependency.requires.filter(id => validIds.has(id));
    }
  }
  return buildSongRootDependencies({ document, authorities, dependencies });
}

/** Explicit output admission only. Legacy drafts and unrelated partial routes
 * need not call this. The server compiler (never a request body) supplies the
 * complete required dependency IDs for its specific partial output; full
 * output requires every declared dependency, including unresolved draft slots. */
export function assertSongRootDependencyClosure(document, { dependencyIds = [], completeOutput = false } = {}) {
  if (!document.rootDependencies) throw new HttpError(409, 'song_root_dependencies_missing', 'This output needs an explicit saved root dependency manifest.');
  const root = validateSongRootDependencies(document.rootDependencies, document);
  if (typeof completeOutput !== 'boolean' || !Array.isArray(dependencyIds) || dependencyIds.length > 4096 || (!completeOutput && dependencyIds.length === 0)) fail('A partial output must name its bounded dependency closure.');
  const byId = new Map(root.dependencies.map(item => [item.id, item])), selected = new Set();
  function select(id) {
    const dependency = byId.get(id); if (!dependency) fail('The requested output names an unknown dependency.');
    if (selected.has(id)) return; selected.add(id); for (const required of dependency.requires) select(required);
  }
  for (const id of completeOutput ? [...byId.keys()] : dependencyIds) select(id);
  const unresolved = [...selected].map(id => byId.get(id)).filter(item => item.state !== 'pinned');
  if (unresolved.length) throw new HttpError(409, 'song_root_dependencies_unresolved', 'Resolve the dependencies required by this output; unrelated draft work remains available.', {
    unresolved: unresolved.map(({ id, kind, scope, reason }) => ({ id, kind, scope, reason }))
  });
  return { schemaVersion: 1, contentBindings: root.contentBindings, dependencyIds: [...selected].sort(),
    manifestHash: hash(root), scope: completeOutput ? 'complete_output' : 'declared_partial', runtimeQualification: 'not_established' };
}
