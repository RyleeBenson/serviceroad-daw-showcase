import {validateRationalPhraseCommand,rationalPhraseCommandSchema,rationalPhraseContext} from './rational-composition-proposal.mjs';
import {resolveMusicalPlanOwnerInput} from './musical-plan-owner-input.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { validateArrangementDocument } from './arrangement.mjs';
import { referenceSetHash } from './musical-plan.mjs';
import { validateAudioObservationSet } from './audio-perception-contract.mjs';
import {validateRationalStructureCommand,rationalStructureCommandSchema} from './rational-composition-structure.mjs';

export const PRODUCTION_DIMENSIONS = Object.freeze(['performance_identity', 'pitch_contour', 'rhythm_articulation', 'harmony', 'timbre_texture', 'timing', 'energy', 'structure']);
export const PRODUCTION_OPERATIONS = Object.freeze(['use_reference_traits', 'transcribe_to_editable_material', 'place_original_audio', 'edit_composition', 'generate_from_score', 'reconstruct_waveform', 'continue_waveform', 'transform_waveform', 'separate_estimated_stems', 'arrange_existing_assets']);
export const PRODUCTION_IDENTIFIER_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$';
const productionIdentifier = new RegExp(PRODUCTION_IDENTIFIER_PATTERN);
export const productionHash = value => sha256Hex(stableJson(value));
export function freezeProduction(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freezeProduction); } return value; }
const fail = (path, message) => { throw new HttpError(400, 'invalid_production_decision', `${path}: ${message}`); };
function boundedJson(value) {
  const ancestors = new Set();
  const visit = (v, depth) => {
    if (depth > 24) fail('production', 'exceeds the JSON nesting bound.');
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return;
    if (typeof v !== 'object' || ancestors.has(v) || (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype)) fail('production', 'requires finite plain JSON without cycles.');
    ancestors.add(v); Object.values(v).forEach(x => visit(x, depth + 1)); ancestors.delete(v);
  };
  visit(value, 0);
}
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
function object(value, path, keys, required = keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'must be an object.');
  if (Object.keys(value).some(key => !keys.includes(key))) fail(path, 'contains an unsupported field; tools, endpoints, paths and runtime flags are never decision parameters.');
  for (const key of required) if (!own(value, key)) fail(`${path}.${key}`, 'is required.');
  return value;
}
function text(value, path, max = 2000) { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(path, `must be nonempty plain text of at most ${max} characters.`); return value; }
function id(value, path) { if (typeof value !== 'string' || !productionIdentifier.test(value)) fail(path, 'must be a stable bounded identifier.'); return value; }
// Reference IDs also admit opaque labels. Fold only validated UUIDs, and only
// the reference prefix of a source-qualified citation; local observation IDs
// and retained/hash-bearing objects keep their original spelling.
function referenceKey(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? requireUuid(value, 'referenceId') : value;
}
function observationKey(value) {
  if (typeof value !== 'string') return value;
  const separator = value.indexOf(':');
  return separator < 0 ? value : `${referenceKey(value.slice(0, separator))}${value.slice(separator)}`;
}
class ReferenceIdentityMap extends Map {
  constructor(keyOf) { super(); this.keyOf = keyOf; }
  get(key) { return super.get(this.keyOf(key)); }
  has(key) { return super.has(this.keyOf(key)); }
  set(key, value) { return super.set(this.keyOf(key), value); }
  delete(key) { return super.delete(this.keyOf(key)); }
}
function digest(value, path) { if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail(path, 'must be an exact lowercase SHA-256.'); return value; }
function array(value, path, max = 128) { if (!Array.isArray(value) || value.length > max) fail(path, `must be an array of at most ${max} entries.`); return value; }
function strings(value, path, validator = id, max = 128) { const result = array(value, path, max); result.forEach((x, i) => validator(x, `${path}[${i}]`)); if (new Set(result).size !== result.length) fail(path, 'must not contain duplicates.'); return result; }
function observationCitations(value, path) { const result = strings(value, path); if (new Set(result.map(observationKey)).size !== result.length) fail(path, 'must not contain duplicate observation citations.'); return result; }
function dimensions(value, path) { return strings(value, path, (x, p) => { if (!PRODUCTION_DIMENSIONS.includes(x)) fail(p, 'is not a supported preservation dimension.'); }); }
function unique(items, path) { const ids = items.map(x => x.id); if (new Set(ids).size !== ids.length) fail(path, 'has duplicate IDs.'); return new Set(ids); }
function exactSample(value, path) { const s = String(value); if (!/^(0|[1-9]\d*)$/.test(s) || BigInt(s) > BigInt(Number.MAX_SAFE_INTEGER)) fail(path, 'must be an exact nonnegative safe sample index.'); return Number(s); }
function sourceRange(value, path) {
  object(value, path, ['referenceId', 'originalSha256', 'startSample', 'endSample', 'sampleRateHz']);
  id(value.referenceId, `${path}.referenceId`); digest(value.originalSha256, `${path}.originalSha256`);
  const start = exactSample(value.startSample, `${path}.startSample`), end = exactSample(value.endSample, `${path}.endSample`);
  if (end <= start || !Number.isSafeInteger(value.sampleRateHz) || value.sampleRateHz < 1 || value.sampleRateHz > 768000) fail(path, 'needs a positive exact source range and sample rate.');
}
function trait(value, path) {
  object(value, path, ['materialId', 'dimension', 'description', 'observationIds']);
  id(value.materialId, `${path}.materialId`); dimensions([value.dimension], `${path}.dimension`); text(value.description, `${path}.description`, 240); observationCitations(value.observationIds, `${path}.observationIds`);
}
const arrangementOperationKeys = {
  add_track: ['id', 'type', 'track'], place_clip: ['id', 'type', 'clip'], add_clip: ['id', 'type', 'clip'],
  move_clip: ['id', 'type', 'clipId', 'timelineStartFrame', 'trackId'], trim_clip: ['id', 'type', 'clipId', 'startSample', 'endSample', 'timelineStartFrame', 'fadeInFrames', 'fadeOutFrames'],
  split_clip: ['id', 'type', 'clipId', 'splitSample', 'leftClipId', 'rightClipId'], duplicate_clip: ['id', 'type', 'clipId', 'newClipId', 'timelineStartFrame', 'trackId'],
  set_clip: ['id', 'type', 'clipId', 'patch'], set_track: ['id', 'type', 'trackId', 'patch'], remove_clip: ['id', 'type', 'clipId']
};
const minimalArrangement = (tracks, clips) => ({ schemaVersion: 1, id: '19bd71fc-435e-4eee-83f7-2cdeea0d0ce1', renderSampleRateHz: 48000, grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [], meterMap: [], alignmentState: 'planned' }, tracks, clips });
export function validateProductionArrangementBatch(value) {
  array(value, 'arrangement operations', 128); const opIds = new Set();
  for (const [i, op] of value.entries()) {
    const path = `arrangement operations[${i}]`, keys = arrangementOperationKeys[op?.type];
    if (!keys) fail(path, 'unsupported existing arrangement primitive.');
    const optional = op.type === 'move_clip' || op.type === 'duplicate_clip' ? ['trackId'] : op.type === 'trim_clip' ? ['timelineStartFrame', 'fadeInFrames', 'fadeOutFrames'] : [];
    object(op, path, keys, keys.filter(key => !optional.includes(key))); const opId = requireUuid(op.id, `${path}.id`); if (opIds.has(opId)) fail(path, 'duplicate operation ID.'); opIds.add(opId);
    for (const [key, v] of Object.entries(op)) {
      if (key.endsWith('Id')) requireUuid(v, `${path}.${key}`);
      if (['startSample', 'endSample', 'splitSample', 'timelineStartFrame', 'fadeInFrames', 'fadeOutFrames'].includes(key) && (!Number.isSafeInteger(v) || v < 0)) fail(`${path}.${key}`, 'must be an exact nonnegative integer.');
    }
    if (op.type === 'add_track') validateArrangementDocument(minimalArrangement([op.track], []));
    if (['place_clip', 'add_clip'].includes(op.type)) {
      const track = { id: op.clip?.trackId, name: 'Validation lane', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] };
      validateArrangementDocument(minimalArrangement([track], [op.clip]));
    }
    if (['set_clip', 'set_track'].includes(op.type)) {
      const allowed = op.type === 'set_track' ? ['name', 'muted', 'solo', 'gainDb', 'pan'] : ['muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames'];
      object(op.patch, `${path}.patch`, allowed, []); if (!Object.keys(op.patch).length) fail(path, 'an edit patch must change a supported property.');
      for (const [key, v] of Object.entries(op.patch)) {
        if (['muted', 'solo'].includes(key) && typeof v !== 'boolean') fail(path, 'mute/solo controls must be booleans.');
        if (key === 'name') text(v, path, 160);
        if (['gainDb', 'pan'].includes(key) && (typeof v !== 'number' || !Number.isFinite(v) || v < (key === 'pan' ? -1 : -120) || v > (key === 'pan' ? 1 : 24))) fail(path, 'gain/pan lies outside the existing primitive bounds.');
        if (['fadeInFrames', 'fadeOutFrames'].includes(key) && (!Number.isSafeInteger(v) || v < 0)) fail(path, 'fades require nonnegative integer frames.');
      }
    }
  }
  return structuredClone(value);
}
function parameters(value, kind, path) {
  if(kind==='edit_composition'&&own(value??{},'schemaVersion')){validateProductionCompositionBatch(value,path);return;}
  const keys = { use_reference_traits: ['traits', 'acknowledgedAdvisory'], generate_from_score: ['selectedPartIds', 'purpose', 'projectionAcknowledged'], edit_composition: ['compositionHash', 'partIds', 'eventIds'], arrange_existing_assets: ['operations'], place_original_audio: ['operations'] }[kind] || [];
  object(value, path, keys, ['arrange_existing_assets', 'place_original_audio'].includes(kind) ? [] : keys);
  if (['arrange_existing_assets', 'place_original_audio'].includes(kind) && value.operations !== undefined) validateProductionArrangementBatch(value.operations);
  if (kind === 'use_reference_traits') { array(value.traits, `${path}.traits`, 16).forEach((x, i) => trait(x, `${path}.traits[${i}]`)); if (!value.traits.length || typeof value.acknowledgedAdvisory !== 'boolean') fail(path, 'requires bounded traits and explicit advisory acknowledgement.'); }
  if (kind === 'generate_from_score') { strings(value.selectedPartIds, `${path}.selectedPartIds`, id, 64); if (!['vocal', 'instrumental'].includes(value.purpose) || typeof value.projectionAcknowledged !== 'boolean') fail(path, 'requires an explicit purpose and projection acknowledgement.'); }
  if (kind === 'edit_composition') { digest(value.compositionHash, `${path}.compositionHash`); strings(value.partIds, `${path}.partIds`); strings(value.eventIds, `${path}.eventIds`, id, 16384); }
}

/** Strict executable producer payload. Legacy target-only parameters retain their
 * old meaning; version 2 must carry the complete changes and original root. */
export function validateProductionCompositionBatch(value,path='composition parameters'){
  object(value,path,['schemaVersion','baseRevisionId','planHash','compositionHash','commands']);
  if(![2,3,4].includes(value.schemaVersion))fail(path,'unsupported executable composition payload version.');
  requireUuid(value.baseRevisionId,`${path}.baseRevisionId`);
  digest(value.planHash,`${path}.planHash`);digest(value.compositionHash,`${path}.compositionHash`);
  if(value.schemaVersion===3){if(!Array.isArray(value.commands)||value.commands.length!==1)fail(path,'structural execution requires exactly one atomic command.');validateRationalStructureCommand(value.commands[0]);}
  else if(value.schemaVersion===4){if(!Array.isArray(value.commands)||value.commands.length!==1)fail(path,'phrase execution requires exactly one atomic command.');validateRationalPhraseCommand(value.commands[0]);}
  else validateProductionCompositionCommands(value.commands,`${path}.commands`);
  return structuredClone(value);
}
function validateProductionCompositionCommands(commands,path){
  array(commands,path,32);if(!commands.length)fail(path,'requires an explicit executable command.');
  const seen=new Set();
  for(const [index,command] of commands.entries()){
    const cp=`${path}[${index}]`;
    object(command,cp,['type','occurrenceId','partId','allowedChanges','changes']);
    if(command.type!=='edit_rational_composition')fail(cp,'only existing-event pitch, timing and dynamics commands are implemented; structural, harmony, expression and performer edits need a supported adapter.');
    id(command.occurrenceId,`${cp}.occurrenceId`);id(command.partId,`${cp}.partId`);
    strings(command.allowedChanges,`${cp}.allowedChanges`,(axis,p)=>{if(!['pitch','timing','dynamics'].includes(axis))fail(p,'unsupported change axis.');},3);
    if(!command.allowedChanges.length)fail(cp,'requires explicit allowed musical axes.');
    array(command.changes,`${cp}.changes`,256);if(!command.changes.length)fail(cp,'requires actual event changes.');
    for(const [changeIndex,change] of command.changes.entries()){
      const xp=`${cp}.changes[${changeIndex}]`;
      object(change,xp,['eventId','midi','pitchesMidi','startBeat','durationBeats','velocity'],['eventId']);id(change.eventId,`${xp}.eventId`);
      if(seen.has(change.eventId))fail(xp,'commands must have disjoint event targets.');seen.add(change.eventId);
      const patch=Object.fromEntries(Object.entries(change).filter(([key,v])=>key!=='eventId'&&v!==null));
      if(!Object.keys(patch).length)fail(xp,'requires a non-null musical change.');
      const axes={midi:'pitch',pitchesMidi:'pitch',startBeat:'timing',durationBeats:'timing',velocity:'dynamics'};
      for(const [key,v] of Object.entries(patch)){
        if(!command.allowedChanges.includes(axes[key]))fail(xp,'a changed quality exceeds its explicit variation axes.');
        if(['midi','velocity'].includes(key)&&(!Number.isSafeInteger(v)||v<(key==='midi'?0:1)||v>127))fail(xp,'pitch/velocity must be valid MIDI integers.');
        if(key==='pitchesMidi'&&(!Array.isArray(v)||v.length<2||v.length>32||v.some((pitch,i)=>!Number.isSafeInteger(pitch)||pitch<0||pitch>127||(i>0&&pitch<=v[i-1]))))fail(xp,'chord pitches require 2–32 unique ascending MIDI pitches.');
        if(['startBeat','durationBeats'].includes(key)){
          object(v,`${xp}.${key}`,['n','d']);
          if(!Number.isSafeInteger(v.n)||!Number.isSafeInteger(v.d)||v.d<1||v.n<(key==='durationBeats'?1:0))fail(xp,'timing requires safe nonnegative starts and positive rational durations.');
        }
      }
    }
  }
}
/** The provider can omit server-bound root fields, never the complete musical diff. */
export function productionCompositionParametersSchema({omitBinding=false,partId={type:'string'},eventId={type:'string'},occurrenceId={type:'string'},schemaVersion=2}={}){
  const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
  const integer={type:'integer'},nullableInteger={type:['integer','null']};
  const beat={anyOf:[object({n:integer,d:integer}),{type:'null'}]};
  const command=object({type:{type:'string',enum:['edit_rational_composition']},occurrenceId,partId,allowedChanges:{type:'array',minItems:1,maxItems:3,items:{type:'string',enum:['pitch','timing','dynamics']}},changes:{type:'array',minItems:1,maxItems:256,items:object({eventId,midi:nullableInteger,pitchesMidi:{type:['array','null'],items:integer},startBeat:beat,durationBeats:beat,velocity:nullableInteger})}});
  return object({schemaVersion:{type:'integer',enum:[schemaVersion]},...(!omitBinding?{baseRevisionId:{type:'string'},planHash:{type:'string'},compositionHash:{type:'string'}}:{}),commands:{type:'array',minItems:1,maxItems:schemaVersion===2?32:1,items:schemaVersion===3?rationalStructureCommandSchema():schemaVersion===4?rationalPhraseCommandSchema():command}});
}

/** Ignore this member only for the decision's own content binding, never for ordinary Song hashes. */
export function productionPlanContent(document) {
  const copy = structuredClone(document); delete copy.production;
  // The root's production hash is derived from this decision, whose Plan hash
  // otherwise contains it again. Exclude only that circular derived value;
  // all actual content, authority and dependency declarations remain bound.
  if(copy.rootDependencies?.contentBindings)delete copy.rootDependencies.contentBindings.productionHash;
  return copy;
}
export function productionProtectionContent(document) {
  return { compositionConstraints: document.compositionConstraints ?? [], protectedMaterial: document.musicalPlan?.protectedMaterial ?? [], performance: document.performance ?? null, arrangement: document.arrangement ?? null,
    sections: (document.sectionDefinitions ?? []).filter(x => x.preserveState && x.preserveState !== 'open'), referenceUses: (document.musicalPlan?.referenceUses ?? []).filter(x => x.exact) };
}
/** Compare owner text without rewriting the retained description or provider bytes.
 * A single conventional ASCII double-quote pair is presentation syntax only;
 * inner whitespace, punctuation, casing and Unicode remain exact. */
export function isExactProductionOwnerQuote(description, ownerInput) {
  if (typeof description !== 'string' || !description.isWellFormed()) return false;
  const quoted = description.length >= 2 && description.startsWith('"') && description.endsWith('"');
  const excerpt = quoted ? description.slice(1, -1) : description;
  return Boolean(excerpt.trim()) && [ownerInput?.brief, ownerInput?.style]
    .some(source => typeof source === 'string' && source.isWellFormed() && source.includes(excerpt));
}
export function productionOwnerBriefHash(document) { return sha256Hex(resolveMusicalPlanOwnerInput(document?.musicalPlan)?.brief || document?.musicalPlan?.brief || document?.notes || ''); }

/** References are server-loaded immutable snapshots. Never use a client reference list. */
export function productionReferenceIndex(references, songId) {
  songId = requireUuid(songId, 'songId');
  array(references, 'references', 512);
  const byId = new ReferenceIdentityMap(referenceKey), observations = new ReferenceIdentityMap(observationKey), sources = [], observationSetHashes = [];
  for (const [index, reference] of references.entries()) {
    const path = `references[${index}]`; id(reference.id, `${path}.id`); digest(reference.contentHash, `${path}.contentHash`);
    if (byId.has(reference.id)) fail(path, 'has a duplicate reference ID.');
    const { id: _id, contentHash, createdAt: _createdAt, ...snapshot } = reference;
    if (productionHash(snapshot) !== contentHash) fail(path, 'immutable reference content differs from its saved content hash.');
    const owner = reference.songId ?? reference.sourceAsset?.songId;
    if (owner && requireUuid(owner, `${path}.songId`) !== requireUuid(songId, 'songId')) fail(path, 'belongs to a different Song.');
    const originalSha256 = reference.sourceAsset?.sha256 ?? reference.originalSha256 ?? reference.sha256;
    if (originalSha256 != null) digest(originalSha256, `${path}.sha256`);
    const selection = reference.selection ?? (reference.startSample != null ? { startSample: reference.startSample, endSample: reference.endSample, sampleRateHz: reference.sampleRateHz } : null);
    if (reference.kind === 'audio') {
      if (!owner) fail(path, 'audio source ownership is required.');
      if (!selection) fail(path, 'audio references require an exact retained source selection.');
      sourceRange({ referenceId: reference.id, originalSha256, ...selection }, `${path}.selection`);
      if (reference.sampleCount != null && exactSample(selection.endSample, path) > exactSample(reference.sampleCount, path)) fail(path, 'selection exceeds the original decoded source.');
    }
    const set = reference.audioObservationSet;
    if (set) {
      try { validateAudioObservationSet(set); } catch (error) { fail(path, error.message); }
      // The complete server-validated evidence contract is retained by the reference.
      // Recheck its hash and all binding facts here before any claim is consumed.
      const { contentHash: setHash, ...setBody } = set;
      digest(setHash, `${path}.audioObservationSet.contentHash`);
      if (productionHash(setBody) !== setHash || ![1, 2, 3].includes(set.schemaVersion) || set.kind !== 'audio_observation_set') fail(path, 'observation set version or exact content hash differs.');
      if (requireUuid(set.identity?.songId, 'songId') !== requireUuid(songId, 'songId') || set.source?.originalSha256 !== originalSha256 || requireUuid(set.source?.originalAssetId, 'assetId') !== requireUuid(reference.assetId ?? reference.sourceAsset?.assetId, 'assetId')) fail(path, 'observation source identity does not match this original.');
      if (!selection || String(set.source.selectedSamples?.startSample) !== String(selection.startSample) || String(set.source.selectedSamples?.endSample) !== String(selection.endSample) || set.source.sampleRateHz !== selection.sampleRateHz) fail(path, 'observation set does not cover this exact selected source range.');
      for (const field of ['preparedSha256', 'sourceCropSha256']) digest(set.preparation?.[field], `${path}.preparation.${field}`);
      for (const field of ['requestHash', 'responseHash']) digest(set.execution?.[field], `${path}.execution.${field}`);
      array(set.observations, `${path}.observations`, 512);
      const windows = set.coverage?.analyzedSourceWindows;
      array(windows, `${path}.coverage.analyzedSourceWindows`, 128);
      for (const observation of set.observations) {
        id(observation.id, `${path}.observation.id`);
        const citation = `${reference.id}:${observation.id}`;
        if (observations.has(citation)) fail(path, 'duplicate observation citation.');
        const window = windows.find(w => w.id === observation.sourceWindowId);
        if (!window || Number(window.startSample) < Number(selection.startSample) || Number(window.endSample) > Number(selection.endSample) || Number(window.endSample) <= Number(window.startSample) || window.sampleRateHz !== selection.sampleRateHz) fail(path, 'observation has no valid source window.');
        const basis = observation.evidenceBasis;
        if (basis?.sourceWindowId !== window.id || basis.originalSha256 !== originalSha256 || basis.sourceCropSha256 !== set.preparation.sourceCropSha256 || basis.preparedSha256 !== set.preparation.preparedSha256 || basis.responseHash !== set.execution.responseHash) fail(path, 'observation evidence hashes do not match retained input and response.');
        observations.set(citation, { reference, observation, window, set });
      }
      observationSetHashes.push(setHash);
    }
    for (const [field, localId] of [['observations', 'owner_observations'], ['intendedRole', 'owner_role']]) {
      if (typeof reference[field] !== 'string' || !reference[field].trim()) continue;
      const citation = `${reference.id}:${localId}`;
      if (observations.has(citation)) fail(path, 'native observation IDs cannot impersonate saved owner guidance.');
      observations.set(citation, { reference, observation: { id: localId, category: 'owner_supplied_guidance', description: reference[field] }, window: selection, set: null, kind: 'owner_supplied_guidance', sourceField: field, textHash: sha256Hex(reference[field]) });
    }
    sources.push({ referenceId: reference.id, contentHash, originalSha256: originalSha256 ?? null, selection, observationSetHash: set?.contentHash ?? null,
      sourceCropSha256: set?.preparation?.sourceCropSha256 ?? null, preparedSha256: set?.preparation?.preparedSha256 ?? null, responseHash: set?.execution?.responseHash ?? null });
    byId.set(reference.id, reference);
  }
  sources.sort((a, b) => a.referenceId.localeCompare(b.referenceId));
  return { byId, observations, sources, observationSetHashes: [...new Set(observationSetHashes)].sort() };
}

export function createProductionBinding({ songId, baseRevisionId, document, references = [] }) {
  const normalizedSongId = requireUuid(songId, 'songId'), index = productionReferenceIndex(references, normalizedSongId);
  return freezeProduction({ songId: normalizedSongId, baseRevisionId: requireUuid(baseRevisionId, 'baseRevisionId'), planHash: productionHash(productionPlanContent(document)), referenceSetHash: referenceSetHash(references),
    observationSetHashes: index.observationSetHashes, sourceSetHash: productionHash(index.sources), compositionHash: document.composition ? productionHash(document.composition) : null, protectionHash: productionHash(productionProtectionContent(document)) });
}

export function validateProductionDecision(value, { references, document, songId } = {}) {
  boundedJson(value);
  const p = object(value, 'production', ['schemaVersion', 'binding', 'intent', 'materials', 'relationships', 'operations', 'alternatives', 'openIssues', 'application'], ['schemaVersion', 'binding', 'intent', 'materials', 'relationships', 'operations', 'alternatives', 'openIssues']);
  if (p.schemaVersion !== 1) fail('production.schemaVersion', 'unsupported version; retained future decisions must not be rewritten.');
  const b = object(p.binding, 'production.binding', ['songId', 'baseRevisionId', 'planHash', 'referenceSetHash', 'observationSetHashes', 'sourceSetHash', 'compositionHash', 'protectionHash']);
  requireUuid(b.songId, 'production.binding.songId'); requireUuid(b.baseRevisionId, 'production.binding.baseRevisionId');
  for (const k of ['planHash', 'referenceSetHash', 'sourceSetHash', 'protectionHash']) digest(b[k], `production.binding.${k}`);
  if (b.compositionHash !== null) digest(b.compositionHash, 'production.binding.compositionHash');
  strings(b.observationSetHashes, 'production.binding.observationSetHashes', digest, 512);
  const intent = object(p.intent, 'production.intent', ['ownerBriefReference', 'requestedOutcome', 'hardRequirements', 'softGoals']);
  digest(intent.ownerBriefReference, 'production.intent.ownerBriefReference'); text(intent.requestedOutcome, 'production.intent.requestedOutcome');
  array(intent.hardRequirements, 'production.intent.hardRequirements').forEach((r, i) => { const path = `production.intent.hardRequirements[${i}]`; object(r, path, ['id', 'capability', 'description']); id(r.id, path); id(r.capability, path); text(r.description, path); });
  unique(intent.hardRequirements, 'production.intent.hardRequirements'); strings(intent.softGoals, 'production.intent.softGoals', text);
  array(p.materials, 'production.materials').forEach((m, i) => {
    const path = `production.materials[${i}]`;
    object(m, path, ['id', 'sourceReferences', 'observationIds', 'roleProposal', 'intentOrigin', 'preserveDimensions', 'changeDimensions', 'uncertainDimensions', 'omittedReason'], ['id', 'sourceReferences', 'observationIds', 'roleProposal', 'intentOrigin', 'preserveDimensions', 'changeDimensions', 'uncertainDimensions']);
    id(m.id, `${path}.id`); text(m.roleProposal, `${path}.roleProposal`, 500);
    if (!['owner', 'evidence', 'inference'].includes(m.intentOrigin)) fail(path, 'intentOrigin must distinguish owner intent, evidence and inference.');
    array(m.sourceReferences, `${path}.sourceReferences`).forEach((r, n) => { object(r, `${path}.sourceReferences[${n}]`, ['referenceId', 'contentHash']); id(r.referenceId, path); digest(r.contentHash, path); });
    if (new Set(m.sourceReferences.map(r => referenceKey(r.referenceId))).size !== m.sourceReferences.length) fail(path, 'duplicate source reference.');
    observationCitations(m.observationIds, `${path}.observationIds`);
    for (const key of ['preserveDimensions', 'changeDimensions', 'uncertainDimensions']) dimensions(m[key], `${path}.${key}`);
    if (m.preserveDimensions.some(x => m.changeDimensions.includes(x))) fail(path, 'the same dimension cannot be both retained and changed.');
    if (m.intentOrigin === 'evidence' && !m.sourceReferences.length && !m.observationIds.length) fail(path, 'inferences and evidence-derived roles must cite retained observations.');
    if (m.omittedReason != null) text(m.omittedReason, `${path}.omittedReason`);
  });
  const materials = unique(p.materials, 'production.materials');
  array(p.relationships, 'production.relationships').forEach((r, i) => { const path = `production.relationships[${i}]`; object(r, path, ['materialIds', 'musicalRelationship', 'evidenceIds', 'confidence']); strings(r.materialIds, path); if (r.materialIds.length < 2 || r.materialIds.some(x => !materials.has(x))) fail(path, 'must connect at least two known materials.'); text(r.musicalRelationship, path); observationCitations(r.evidenceIds, path); if (r.confidence !== null && (typeof r.confidence !== 'number' || !Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 1)) fail(path, 'confidence is null or an uncalibrated number in [0,1].'); });
  array(p.operations, 'production.operations', 64).forEach((op, i) => {
    const path = `production.operations[${i}]`;
    object(op, path, ['id', 'dependencies', 'kind', 'materialIds', 'compositionTargets', 'sourceRanges', 'destinationScope', 'parameters', 'preserveAssertions', 'expectedAudibleChange', 'requiredCapabilities', 'evidenceIds', 'unresolvedAssumptions']);
    id(op.id, path); if (!PRODUCTION_OPERATIONS.includes(op.kind)) fail(`${path}.kind`, 'is not an allowed semantic operation.');
    for (const k of ['dependencies', 'materialIds', 'compositionTargets', 'requiredCapabilities']) strings(op[k], `${path}.${k}`);
    observationCitations(op.evidenceIds, `${path}.evidenceIds`);
    if (op.materialIds.some(x => !materials.has(x))) fail(path, 'references an unknown material.');
    if (!['song', 'selected_material'].includes(op.destinationScope)) fail(path, 'destinationScope must be song or selected_material.');
    array(op.sourceRanges, `${path}.sourceRanges`).forEach((x, n) => sourceRange(x, `${path}.sourceRanges[${n}]`));
    parameters(op.parameters, op.kind, `${path}.parameters`); text(op.expectedAudibleChange, `${path}.expectedAudibleChange`);
    strings(op.unresolvedAssumptions, `${path}.unresolvedAssumptions`, text);
    array(op.preserveAssertions, `${path}.preserveAssertions`).forEach((x, n) => { const ap = `${path}.preserveAssertions[${n}]`; object(x, ap, ['materialId', 'dimension', 'guarantee']); if (!materials.has(x.materialId)) fail(ap, 'unknown material.'); dimensions([x.dimension], ap); if (!['direction', 'exact_score', 'exact_pcm'].includes(x.guarantee)) fail(ap, 'unknown preservation guarantee.'); });
    for (const t of op.parameters.traits ?? []) if (!op.materialIds.includes(t.materialId)) fail(path, 'an advisory trait must name a material used by this operation.');
  });
  const ops = unique(p.operations, 'production.operations');
  for (const op of p.operations) if (op.dependencies.some(dep => dep === op.id || !ops.has(dep))) fail('production.operations.dependencies', 'unknown or self dependency.');
  const visiting = new Set(), visited = new Set(), visit = op => { if (visiting.has(op.id)) fail('production.operations', 'dependency cycle.'); if (visited.has(op.id)) return; visiting.add(op.id); op.dependencies.forEach(dep => visit(p.operations.find(x => x.id === dep))); visiting.delete(op.id); visited.add(op.id); }; p.operations.forEach(visit);
  array(p.alternatives, 'production.alternatives', 8).forEach((a, i) => { const path = `production.alternatives[${i}]`; object(a, path, ['musicalQuestion', 'changedDecisions', 'retainedDecisions']); text(a.musicalQuestion, path); strings(a.changedDecisions, path); strings(a.retainedDecisions, path); if (!a.changedDecisions.length || [...a.changedDecisions, ...a.retainedDecisions].some(x => !ops.has(x) && !materials.has(x))) fail(path, 'must compare real musical decisions, not seed changes.'); });
  array(p.openIssues, 'production.openIssues').forEach((x, i) => { const path = `production.openIssues[${i}]`; object(x, path, ['id', 'kind', 'message', 'operationIds']); id(x.id, path); if (!['uncertainty', 'missingEvidence', 'capability', 'permission', 'userChoice'].includes(x.kind)) fail(path, 'unknown issue kind.'); text(x.message, path); strings(x.operationIds, path); if (x.operationIds.some(x => !ops.has(x))) fail(path, 'unknown operation.'); });
  if (p.application !== undefined) {
    if(p.application?.kind==='production_staged_application'){
      const a=object(p.application,'production.application',['schemaVersion','kind','originalDecisionHash','graphHash','manifestHash','appliedFromRevisionId','afterPlanHash','operations']);
      if(a.schemaVersion!==1)fail('production.application','unsupported staged application receipt.');
      for(const key of ['originalDecisionHash','graphHash','manifestHash','afterPlanHash'])digest(a[key],`production.application.${key}`);
      requireUuid(a.appliedFromRevisionId,'application.appliedFromRevisionId');
      const seen=new Set();
      array(a.operations,'production.application.operations',64).forEach(output=>{object(output,'stage output',['operationId','kind','outputHash']);id(output.operationId,'stage output.operationId');digest(output.outputHash,'stage output.outputHash');const op=p.operations.find(op=>op.id===output.operationId);if(!op||!['edit_composition','arrange_existing_assets','place_original_audio'].includes(op.kind)||op.kind!==output.kind||seen.has(op.id)||op.dependencies.some(dep=>!seen.has(dep)))fail('production.application','staged outputs must cover the exact supported operation graph in dependency order.');seen.add(op.id);});
      if(!seen.size||seen.size!==p.operations.length||p.operations.some(op=>op.parameters.commands?.length||op.parameters.operations?.length))fail('production.application','an applied stage graph must cover every node and contain no pending command batches.');
      if(a.afterPlanHash!==b.planHash||document&&(productionHash(productionPlanContent(document))!==a.afterPlanHash||requireUuid(a.appliedFromRevisionId,'appliedFromRevisionId')!==requireUuid(b.baseRevisionId,'binding.baseRevisionId')))fail('production.application','the final Song root or application base differs from the staged receipt.');
    }else{
    const compositionApplication=p.application?.kind==='production_composition_application';
    const beforeHash=compositionApplication?'beforeCompositionHash':'beforeArrangementHash',afterHash=compositionApplication?'afterCompositionHash':'afterArrangementHash';
    const applicationKeys=['schemaVersion', 'kind', 'originalDecisionHash', 'batchHash', 'appliedFromRevisionId', beforeHash, afterHash, 'operations'];
    const a = object(p.application, 'production.application', [...applicationKeys,...(compositionApplication?['reconciliation']:[])],applicationKeys);
    if (a.schemaVersion !== 1 || !['production_arrangement_application','production_composition_application'].includes(a.kind)) fail('production.application', 'unsupported application receipt.');
    for (const key of ['originalDecisionHash', 'batchHash', beforeHash, afterHash]) digest(a[key], `production.application.${key}`);
    requireUuid(a.appliedFromRevisionId, 'application.appliedFromRevisionId');
    if(compositionApplication&&a.operations?.[0]?.type==='edit_rational_structure'){
      if(a.operations.length!==1)fail('production.application','a structural receipt is one complete command.');validateRationalStructureCommand(a.operations[0]);
      const r=object(a.reconciliation,'production.application.reconciliation',['beforePlanHash','afterPlanHash','eventLineage']);digest(r.beforePlanHash,'reconciliation.beforePlanHash');digest(r.afterPlanHash,'reconciliation.afterPlanHash');
      array(r.eventLineage,'reconciliation.eventLineage',100000).forEach(item=>{object(item,'eventLineage',['eventId','sourceEventId','sourceOccurrenceId','occurrenceId','copyIndex']);for(const key of ['eventId','sourceEventId','sourceOccurrenceId','occurrenceId'])id(item[key],key);if(!Number.isSafeInteger(item.copyIndex)||item.copyIndex<0||item.copyIndex>7)fail('eventLineage','invalid repeat index.');});
      if(document&&productionHash(productionPlanContent(document))!==r.afterPlanHash)fail('production.application','the reconciled complete Plan differs from its receipt.');
    }else if(compositionApplication&&a.operations?.[0]?.type==='replace_rational_phrase'){
      if(a.operations.length!==1)fail('production.application','a phrase receipt contains one atomic command.');validateRationalPhraseCommand(a.operations[0]);
      const r=object(a.reconciliation,'production.application.reconciliation',['beforePlanHash','afterPlanHash','eventLineage','deletedEventIds']);digest(r.beforePlanHash,'reconciliation.beforePlanHash');digest(r.afterPlanHash,'reconciliation.afterPlanHash');
      strings(r.deletedEventIds,'reconciliation.deletedEventIds',id,16384);
      array(r.eventLineage,'reconciliation.eventLineage',100000).forEach(item=>{object(item,'eventLineage',['eventId','sourceEventIds']);id(item.eventId,'eventLineage.eventId');strings(item.sourceEventIds,'eventLineage.sourceEventIds',id,16384);});
      if(document&&productionHash(productionPlanContent(document))!==r.afterPlanHash)fail('production.application','the reconciled complete Plan differs from its phrase receipt.');
    }else if(compositionApplication){if(a.reconciliation!==undefined)fail('production.application','event-only receipts cannot claim structural reconciliation.');validateProductionCompositionCommands(a.operations,'production.application.operations');}else validateProductionArrangementBatch(a.operations);
    if (!a.operations.length || productionHash(a.operations) !== a.batchHash) fail('production.application', 'the exact applied operation batch hash differs.');
    if (p.operations.some(op => compositionApplication?op.parameters.commands?.length:op.parameters.operations?.length)) fail('production.application', 'an applied receipt cannot retain pending commands from its applied operation family.');
    if (document && (productionHash(compositionApplication?document.composition:document.arrangement) !== a[afterHash] || requireUuid(a.appliedFromRevisionId, 'appliedFromRevisionId') !== requireUuid(b.baseRevisionId, 'binding.baseRevisionId'))) fail('production.application', 'the saved musical state or application base differs from its materialization receipt.');
    }
  }
  if (songId && requireUuid(songId, 'songId') !== requireUuid(b.songId, 'songId')) fail('production.binding.songId', 'belongs to a different Song.');
  if (document) for (const material of p.materials.filter(material => material.intentOrigin === 'owner')) if (material.roleProposal !== (document.musicalPlan?.brief || document.notes || '') && !(references && material.sourceReferences.length && material.sourceReferences.every(citation => references.find(ref => referenceKey(ref.id) === referenceKey(citation.referenceId))?.intendedRole === material.roleProposal))) fail('production.materials.intentOrigin', 'owner direction must quote the complete saved owner brief exactly; inferred per-source roles cannot be labelled owner intent.');
  if (document && productionOwnerBriefHash(document) !== intent.ownerBriefReference) fail('production.intent.ownerBriefReference', 'does not identify the saved owner brief. Observations cannot supply owner intent.');
  if (references) {
    const index = productionReferenceIndex(references, songId ?? b.songId);
    for (const reference of references) if (!p.materials.some(material => material.sourceReferences.some(citation => referenceKey(citation.referenceId) === referenceKey(reference.id)))) fail('production.materials', `source ${reference.id} needs a declared contribution or explicit omittedReason; supplied references cannot silently disappear.`);
    const citation = (key, path) => { if (!index.observations.has(key)) fail(path, 'unresolved source-qualified observation citation.'); const found = index.observations.get(key); if (found.observation.category === 'speech') fail(path, 'spoken source content cannot issue production operations or supply musical evidence.'); return found; };
    for (const m of p.materials) {
      for (const r of m.sourceReferences) if (index.byId.get(r.referenceId)?.contentHash !== r.contentHash) fail('production.materials.sourceReferences', 'missing or changed reference.');
      if (!m.omittedReason && m.intentOrigin !== 'owner' && m.sourceReferences.some(r => index.byId.get(r.referenceId)?.kind === 'audio' && !m.observationIds.some(key => referenceKey(citation(key, 'production.materials.observationIds').reference.id) === referenceKey(r.referenceId)))) fail('production.materials.sourceReferences', 'every inferred source contribution needs its own cited observation.');
      for (const key of m.observationIds) if (!m.sourceReferences.some(r => referenceKey(r.referenceId) === referenceKey(citation(key, 'production.materials.observationIds').reference.id))) fail('production.materials.observationIds', 'observation is not from this material’s cited source.');
    }
    for (const op of p.operations) {
      op.evidenceIds.forEach(key => citation(key, 'production.operations.evidenceIds'));
      for (const t of op.parameters.traits ?? []) { const material = p.materials.find(m => m.id === t.materialId); if (material.sourceReferences.some(r => index.byId.get(r.referenceId)?.kind === 'audio') && !t.observationIds.length) fail('production.operations.parameters.traits', 'a model-authored owner label cannot substitute for cited acoustic evidence.'); }
      for (const t of op.parameters.traits ?? []) for (const key of t.observationIds) if (!p.materials.find(m => m.id === t.materialId).observationIds.some(id => observationKey(id) === observationKey(key))) fail('production.operations.parameters.traits', 'must cite the material’s retained observations.');
      for (const range of op.sourceRanges) {
        const r = index.byId.get(range.referenceId), selection = r?.selection ?? r;
        if (!r || (r.sourceAsset?.sha256 ?? r.originalSha256 ?? r.sha256) !== range.originalSha256 || range.sampleRateHz !== selection.sampleRateHz || Number(range.startSample) < Number(selection.startSample) || Number(range.endSample) > Number(selection.endSample)) fail('production.operations.sourceRanges', 'range differs from retained original/source selection.');
        if (!op.materialIds.some(materialId => p.materials.find(m => m.id === materialId).sourceReferences.some(s => referenceKey(s.referenceId) === referenceKey(range.referenceId)))) fail('production.operations.sourceRanges', 'must belong to an operation material.');
      }
    }
    p.relationships.forEach(r => r.evidenceIds.forEach(key => citation(key, 'production.relationships.evidenceIds')));
  }
  if (Buffer.byteLength(stableJson(p), 'utf8') > 128 * 1024) fail('production', 'exceeds the compact 128 KiB decision limit.');
  return structuredClone(p);
}

/** Compact optional Song Plan member. Existing Plans without this member stay unchanged. */
export const validateProductionPlan = value => validateProductionDecision(value);

/** Existing adapters address canonical score events and parts in distinct namespaces.
 * Section/occurrence prose is never an alias for an event. The full composition
 * remains in context; this catalog adds exact identities without changing it. */
export function productionCompositionCatalog(document) {
  const composition = document?.composition?.schemaVersion === 3 ? document.composition : null;
  const partIds = (composition?.parts ?? []).map(part => part.id);
  const eventIds = (composition?.events ?? []).map(event => event.id);
  // Existing full-score cardinality is unchanged; the normal request byte limit
  // still applies. Never truncate a musical identity catalog to fit provider enums.
  strings(partIds, 'production.compositionCatalog.partIds', id, partIds.length);
  strings(eventIds, 'production.compositionCatalog.eventIds', id, eventIds.length);
  const baseCompositionSha256=composition?productionHash(composition):null;
  const phraseTargets=(composition?.voices??[]).flatMap(voice=>{
    const occurrence=composition.occurrences.find(item=>item.id===voice.occurrenceId);
    if(!occurrence||voice.kind==='percussion')return [];
    const startBeat=occurrence.startBeat;
    const numerator=BigInt(startBeat.n)*BigInt(occurrence.durationBeats.d)+BigInt(occurrence.durationBeats.n)*BigInt(startBeat.d),denominator=BigInt(startBeat.d)*BigInt(occurrence.durationBeats.d);
    const gcd=(a,b)=>b?gcd(b,a%b):a,g=gcd(numerator,denominator),endBeat={n:Number(numerator/g),d:Number(denominator/g)};
    try{return [{occurrenceId:occurrence.id,partId:voice.partId,baseCompositionSha256,...rationalPhraseContext(document,{occurrenceId:occurrence.id,partId:voice.partId,voiceId:voice.id,startBeat,endBeat})}];}catch{return [];}
  });
  return freezeProduction({ schemaVersion: 1, partIds, eventIds, ...(composition?{phraseTargets}:{}) });
}

/** Validate provider target identity before saving a proposal. No fuzzy matching,
 * omitted-target repair or substitution of parts/sections for score events. */
export function validateProductionCompositionTargets(decision, document) {
  const catalog = productionCompositionCatalog(document);
  const parts = new Set(catalog.partIds), events = new Set(catalog.eventIds);
  const exact = (values, allowed, path, kind) => values.forEach((value, index) => {
    if (!allowed.has(value)) fail(`${path}[${index}]`, `must identify an exact existing composition ${kind}; descriptions and other identity namespaces are not targets.`);
  });
  for (const [index, op] of decision.operations.entries()) {
    const path = `production.operations[${index}]`;
    exact(op.compositionTargets, events, `${path}.compositionTargets`, 'event');
    if (op.kind === 'generate_from_score') exact(op.parameters.selectedPartIds, parts, `${path}.parameters.selectedPartIds`, 'part');
    if (op.kind === 'edit_composition') {
      if(op.parameters.schemaVersion===3){
        if(op.compositionTargets.length)fail(path,'structural commands use exact occurrence targets, with an empty event target list.');
      }else if(op.parameters.schemaVersion===4){
        const command=op.parameters.commands[0];
        exact([command.partId],parts,`${path}.parameters.commands[0].partId`,'part');
        if(stableJson([...op.compositionTargets].sort())!==stableJson([...command.eventIds].sort()))fail(path,'compositionTargets must exactly match the replaced phrase source events.');
        const phrase=rationalPhraseContext(document,command);
        if(stableJson(phrase.eventIds)!==stableJson([...command.eventIds].sort())||phrase.basePhraseSha256!==command.basePhraseSha256||productionHash(document.composition)!==command.baseCompositionSha256)fail(path,'phrase targets and hashes differ from the immutable source.');
      }else if(op.parameters.schemaVersion===2){
        const changedIds=[];
        for(const [commandIndex,command] of op.parameters.commands.entries()){
          exact([command.partId],parts,`${path}.parameters.commands[${commandIndex}].partId`,'part');
          if(!document.composition.occurrences.some(occurrence=>occurrence.id===command.occurrenceId))fail(path,'a command must identify an exact existing occurrence.');
          for(const change of command.changes){
            const event=document.composition.events.find(event=>event.id===change.eventId);
            if(!event||event.partId!==command.partId||event.occurrenceId!==command.occurrenceId)fail(path,'each changed event must belong to its exact selected occurrence and part.');
            changedIds.push(change.eventId);
          }
        }
        if(stableJson([...op.compositionTargets].sort())!==stableJson(changedIds.sort()))fail(path,'compositionTargets must match the complete executable event change set.');
      }else{
        exact(op.parameters.partIds, parts, `${path}.parameters.partIds`, 'part');
        exact(op.parameters.eventIds, events, `${path}.parameters.eventIds`, 'event');
      }
    }
  }
  return decision;
}

/** Provider proposes musical content only; caller supplies authenticated brief and server-owned binding. */
export function productionDecisionResponseSchema({evidenceIds=null,handleCatalog=null,capabilityIds=null,compositionCatalog=null}={}) {
  const text = { type: 'string' }, identifier = { type: 'string', pattern: PRODUCTION_IDENTIFIER_PATTERN }, strings = { type: 'array', items: text }, identifiers = { type: 'array', items: identifier }, nullableText = { type: ['string', 'null'] };
  const object = properties => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
  const array = items => ({ type: 'array', items }), defs={};
  const boundedEnum=(name,values)=>{if(!values?.length)return identifier;defs[name]={type:'string',enum:[...new Set(values)]};return {$ref:`#/$defs/${name}`};};
  const boundedArray=(item,values)=>values?.length===0?{type:'array',items:item,maxItems:0}:array(item);
  const materialId=handleCatalog?boundedEnum('materialHandle',handleCatalog.materialIds):identifier;
  const operationId=handleCatalog?boundedEnum('operationHandle',handleCatalog.operationIds):identifier;
  const decisionId=handleCatalog?{anyOf:[materialId,operationId]}:identifier;
  const sourceReferenceIds=handleCatalog?.sources.filter(s=>s.hasReference).map(s=>s.handle);
  const sourceAssetIds=handleCatalog?.sources.filter(s=>s.placementAllowed).map(s=>s.handle);
  const sourceReferenceId=handleCatalog?boundedEnum('sourceReferenceHandle',sourceReferenceIds):text;
  const sourceAssetId=handleCatalog?boundedEnum('sourceAssetHandle',sourceAssetIds):text;
  const newTrackId=handleCatalog?boundedEnum('newTrackHandle',handleCatalog.newTrackIds):text;
  const newClipId=handleCatalog?boundedEnum('newClipHandle',handleCatalog.newClipIds):text;
  const existingTrack=handleCatalog?.tracks.length?boundedEnum('existingTrackHandle',handleCatalog.tracks.map(t=>t.handle)):null;
  const existingClip=handleCatalog?.clips.length?boundedEnum('existingClipHandle',handleCatalog.clips.map(c=>c.handle)):null;
  const trackId=handleCatalog?existingTrack?{anyOf:[existingTrack,newTrackId]}:newTrackId:text;
  const clipId=handleCatalog?existingClip?{anyOf:[existingClip,newClipId]}:newClipId:text;
  const editId=handleCatalog?boundedEnum('editHandle',handleCatalog.editIds):text;
  const capability=capabilityIds?boundedEnum('capabilityId',capabilityIds):identifier;
  const compositionEvent = compositionCatalog ? boundedEnum('compositionEventId', compositionCatalog.eventIds) : identifier;
  const compositionPart = compositionCatalog ? boundedEnum('compositionPartId', compositionCatalog.partIds) : identifier;
  const compositionTargets = compositionCatalog ? boundedArray(compositionEvent, compositionCatalog.eventIds) : identifiers;
  const compositionParts = compositionCatalog ? boundedArray(compositionPart, compositionCatalog.partIds) : identifiers;
  const dimension = { type: 'string', enum: [...PRODUCTION_DIMENSIONS] }, dimensions = array(dimension);
  const citationId=evidenceIds?.length?boundedEnum('sourceEvidenceId',evidenceIds):text;
  const citationStrings=evidenceIds===null?strings:boundedArray(citationId,evidenceIds);
  const trait = object({ materialId, dimension, description: text, observationIds: citationStrings });
  const number = { type: 'number' }, integer = { type: 'integer' }, boolean = { type: 'boolean' };
  const track = object({ id: newTrackId, name: text, kind: { type: 'string', enum: ['mix', 'native_track', 'estimated_stem', 'sample'] }, role: nullableText, muted: boolean, solo: boolean, gainDb: number, pan: number, locks: strings });
  const clipSource=handleCatalog?object({sourceHandle:sourceAssetId,startSample:integer,endSample:integer}):object({assetId:text,sha256:text,sampleRateHz:integer,startSample:integer,endSample:integer});
  const clip = object({ id:newClipId, trackId, source:clipSource, timelineStartFrame: integer, playbackRate: { type: 'integer', enum: [1] }, muted: boolean, gainDb: number, pan: number, fadeInFrames: integer, fadeOutFrames: integer, locks: strings });
  const edit = (type, properties) => object({ id: editId, type: { type: 'string', enum: [type] }, ...properties });
  const batch = array({ anyOf: [edit('add_track', { track }), ...(!handleCatalog||sourceAssetIds.length?[edit('place_clip', { clip })]:[]), edit('move_clip', { clipId, timelineStartFrame: integer }), edit('trim_clip', { clipId, startSample: integer, endSample: integer }), edit('split_clip', { clipId, splitSample: integer, leftClipId:newClipId, rightClipId:newClipId }), edit('duplicate_clip', { clipId, newClipId, timelineStartFrame: integer }), edit('remove_clip', { clipId }),
    ...[['set_clip', 'clipId', ['muted', 'gainDb', 'pan', 'fadeInFrames', 'fadeOutFrames']], ['set_track', 'trackId', ['name', 'muted', 'solo', 'gainDb', 'pan']]].flatMap(([type, identity, properties]) => properties.map(key => edit(type, { [identity]:identity==='clipId'?clipId:trackId, patch: object({ [key]: ['muted', 'solo'].includes(key) ? boolean : key === 'name' ? text : key.startsWith('fade') ? integer : number }) }))) ] });
  const parameterShapes = {
    arrange_existing_assets: object({ operations: batch }), place_original_audio: object({ operations: batch }),
    use_reference_traits: object({ traits: array(trait), acknowledgedAdvisory: { type: 'boolean' } }),
    generate_from_score: object({ selectedPartIds: compositionParts, purpose: { type: 'string', enum: ['vocal', 'instrumental'] }, projectionAcknowledged: { type: 'boolean' } }),
    edit_composition: {anyOf:[object({ ...(!handleCatalog?{compositionHash:text}:{}), partIds: compositionParts, eventIds: compositionTargets }),productionCompositionParametersSchema({omitBinding:Boolean(handleCatalog),partId:compositionPart,eventId:compositionEvent}),productionCompositionParametersSchema({omitBinding:Boolean(handleCatalog),schemaVersion:3}),productionCompositionParametersSchema({omitBinding:Boolean(handleCatalog),schemaVersion:4})]}
  };
  const sourceCitation=handleCatalog?object({sourceHandle:sourceReferenceId}):object({referenceId:text,contentHash:text});
  const sourceRange=handleCatalog?object({sourceHandle:sourceAssetId,startSample:integer,endSample:integer}):object({referenceId:text,originalSha256:text,startSample:integer,endSample:integer,sampleRateHz:integer});
  const schema = object({
    intent: object({ requestedOutcome: text, hardRequirements: array(object({ id: identifier, capability, description: text })), softGoals: strings }),
    materials: array(object({ id:materialId, sourceReferences:boundedArray(sourceCitation,sourceReferenceIds), observationIds:citationStrings, roleProposal:text, intentOrigin:{type:'string',enum:['evidence','inference']}, preserveDimensions:dimensions, changeDimensions:dimensions, uncertainDimensions:dimensions, omittedReason:nullableText })),
    relationships: array(object({ materialIds:array(materialId), musicalRelationship:text, evidenceIds:citationStrings, confidence:{type:['number','null']} })),
    operations: array({ anyOf: PRODUCTION_OPERATIONS.map(kind => object({ id:operationId, dependencies:array(operationId), kind:{type:'string',enum:[kind]}, materialIds:{...array(materialId),...(['arrange_existing_assets','place_original_audio'].includes(kind)?{description:'Materials contributed by this source operation. Cleanup-only removal, mute or rename with no audio contribution uses []; provenance citations belong in evidenceIds.'}:{})}, compositionTargets:{...compositionTargets,description:'Exact existing composition event IDs from compositionCatalog.eventIds; [] for source-only edits. Descriptions, parts, sections and arrangement handles are not event targets.'},
      sourceRanges:{...boundedArray(sourceRange,sourceAssetIds),...(['arrange_existing_assets','place_original_audio'].includes(kind)?{description:'Exact intervals consumed audibly by this operation, fully realized at its boundary. Cleanup with no audible source contribution uses [].'}:{})}, destinationScope:{type:'string',enum:['song','selected_material']}, parameters:parameterShapes[kind]??object({}),
      preserveAssertions:array(object({materialId,dimension,guarantee:{type:'string',enum:['direction','exact_score','exact_pcm']}})), expectedAudibleChange:text, requiredCapabilities:array(capability), evidenceIds:citationStrings, unresolvedAssumptions:strings })) }),
    alternatives: array(object({ musicalQuestion:text, changedDecisions:array(decisionId), retainedDecisions:array(decisionId) })),
    openIssues: array(object({ id:identifier, kind:{type:'string',enum:['uncertainty','missingEvidence','capability','permission','userChoice']}, message:text, operationIds:array(operationId) }))
  });
  schema.properties.materials.description='Every retained hasReference source must appear in sourceReferences with a declared use or an explicit omittedReason. Omitted materials cannot be assigned to operations.';
  if(Object.keys(defs).length)schema.$defs=defs;
  const enumCount=value=>value&&typeof value==='object'?(Array.isArray(value.enum)?value.enum.length:0)+Object.entries(value).filter(([key])=>key!=='enum').reduce((sum,[,child])=>sum+enumCount(child),0):0;
  const oversizedCompositionEnum=['compositionEventId','compositionPartId'].some(key=>defs[key]?.enum.length>250&&defs[key].enum.reduce((length,value)=>length+value.length,0)>15000);
  if(compositionCatalog&&(enumCount(schema)>1000||oversizedCompositionEnum)){
    // Large existing scores must not make unrelated source edits unavailable.
    // Keep every target in context and validate exact membership on admission;
    // only the provider's finite enum encoding changes to the same ID grammar.
    const refs=new Set(['#/$defs/compositionEventId','#/$defs/compositionPartId']);
    const replace=value=>{
      if(!value||typeof value!=='object')return;
      for(const [key,child] of Object.entries(value))if(child&&typeof child==='object'){
        if(refs.has(child.$ref))value[key]={...identifier};else replace(child);
      }
    };
    replace(schema);delete defs.compositionEventId;delete defs.compositionPartId;
    if(!Object.keys(defs).length)delete schema.$defs;
  }
  return schema;
}
