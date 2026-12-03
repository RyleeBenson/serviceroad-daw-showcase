import {materializeProductionArrangement,compileExistingArrangementProduction} from '../src/production-compiler.mjs';
import {validateProductionCandidateForAdmission} from '../src/production-api.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid } from '../src/domain.mjs';
import { productionHash, validateProductionArrangementBatch } from '../src/production-decision.mjs';
import { PRODUCTION_HANDLE_LIMITS, createProductionHandleMap, validateProductionHandleMap, productionHandleCatalog, encodeProductionHandleCandidate, expandProductionHandleCandidate, encodeProductionHandleContext } from '../src/production-handles.mjs';

// Synthetic contract examples only. No audio or retained real provider response is used.
const id = stableUuid;
const track = trackId => ({ id: trackId, name: 'Editable source', kind: 'sample', role: null, muted: false, solo: false, gainDb: 0, pan: 0, locks: [] });
const clip = (clipId, trackId, source) => ({ id: clipId, trackId, source, timelineStartFrame: 0, playbackRate: 1, muted: false, gainDb: 0, pan: 0, fadeInFrames: 0, fadeOutFrames: 0, locks: [] });
function reference(name = 'reference', startSample = 100, endSample = 1000) {
  const snapshot = { songId: id('song'), kind: 'audio', assetId: id('asset'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample, endSample, sampleCount: 2000, observations: 'A short uneven gesture.', intendedRole: 'Explore a rhythm.' };
  return { ...snapshot, id: id(name), contentHash: productionHash(snapshot) };
}
function fixture(references = [reference()]) {
  const source = { attemptId: id('attempt'), songId: id('song'), baseRevisionId: id('revision'), references,
    document: { schemaVersion: 2, notes: 'Develop the source into a changing rhythm.', composition: { schemaVersion: 3, parts: [] },
      arrangement: { schemaVersion: 1, id: id('arrangement'), renderSampleRateHz: 48000,
        grid: { sourceCompositionRevisionId: null, ticksPerQuarter: 960, tempoMap: [], meterMap: [], alignmentState: 'planned' },
        tracks: [track(id('track'))], clips: [clip(id('clip'), id('track'), { assetId: id('asset'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 100, endSample: 900 })] } } };
  const map = createProductionHandleMap(source), refHandle = map.sources.find(item => item.referenceId === references[0].id).handle;
  const candidate = { intent: { requestedOutcome: 'Reorganize the source rhythm.', hardRequirements: [], softGoals: [] },
    materials: [{ id: 'm1', sourceReferences: [{ sourceHandle: refHandle }], observationIds: [`${refHandle}:owner_observations`], roleProposal: 'A changing rhythm.', intentOrigin: 'inference', preserveDimensions: ['performance_identity'], changeDimensions: ['structure'], uncertainDimensions: ['rhythm_articulation'], omittedReason: null }], relationships: [],
    operations: [{ id: 'o1', dependencies: [], kind: 'arrange_existing_assets', materialIds: ['m1'], compositionTargets: [], sourceRanges: [{ sourceHandle: refHandle, startSample: 150, endSample: 400 }], destinationScope: 'song',
      parameters: { operations: [ { id: 'e1', type: 'add_track', track: track('nt1') }, { id: 'e2', type: 'place_clip', clip: clip('nc1', 'nt1', { sourceHandle: refHandle, startSample: 150, endSample: 400 }) },
        { id: 'e3', type: 'split_clip', clipId: 'c1', splitSample: 500, leftClipId: 'nc2', rightClipId: 'nc3' }, { id: 'e4', type: 'duplicate_clip', clipId: 'nc3', newClipId: 'nc4', timelineStartFrame: 1000 }, { id: 'e5', type: 'set_track', trackId: 't1', patch: { gainDb: -6 } }] },
      preserveAssertions: [{ materialId: 'm1', dimension: 'performance_identity', guarantee: 'direction' }], expectedAudibleChange: 'Short source clips alternate in an editable rhythm.', requiredCapabilities: ['original_clip_arrangement'], evidenceIds: [`${refHandle}:owner_observations`], unresolvedAssumptions: [] }],
    alternatives: [{ musicalQuestion: 'Should the source repeat?', changedDecisions: ['o1'], retainedDecisions: ['m1'] }], openIssues: [{ id: 'audition', kind: 'uncertainty', message: 'Audition the editorial cuts.', operationIds: ['o1'] }] };
  return { source, map, candidate, refHandle };
}
const expand = (f, candidate = f.candidate) => expandProductionHandleCandidate(candidate, { ...f.source, map: f.map });
const changed = (value, edit) => { const copy = structuredClone(value); edit(copy); return copy; };
const rehash = map => { const { contentHash: _hash, ...body } = map; return { ...body, contentHash: productionHash(body) }; };

test('synthetic handle candidate expands exact server-owned source identities and allocated UUIDs without altering raw output', () => {
  const f = fixture(), raw = JSON.stringify(f.candidate), mapBefore = JSON.stringify(f.map), expanded = expand(f), edits = expanded.operations[0].parameters.operations;
  assert.deepEqual(expanded.materials[0].sourceReferences, [{ referenceId: f.source.references[0].id, contentHash: f.source.references[0].contentHash }]);
  assert.deepEqual(expanded.operations[0].sourceRanges[0], { referenceId: f.source.references[0].id, originalSha256: 'a'.repeat(64), startSample: 150, endSample: 400, sampleRateHz: 48000 });
  assert.deepEqual(edits[1].clip.source, { assetId: id('asset'), sha256: 'a'.repeat(64), sampleRateHz: 48000, startSample: 150, endSample: 400 });
  assert.equal(edits[0].track.id, f.map.newTracks[0].id); assert.equal(edits[1].clip.id, f.map.newClips[0].id); assert.equal(edits[4].trackId, id('track')); assert.equal(edits[3].clipId, f.map.newClips[2].id);
  assert.deepEqual(validateProductionArrangementBatch(edits), edits);
  assert.deepEqual(encodeProductionHandleCandidate(expanded, f.map), f.candidate);
  assert.equal(JSON.stringify(f.candidate), raw); assert.equal(JSON.stringify(f.map), mapBefore);
});

test('map is deterministic, immutable and bound to attempt, revision, source evidence and Song content', () => {
  const f = fixture(); assert.deepEqual(createProductionHandleMap(f.source), f.map); assert.ok(Object.isFrozen(f.map.sources[0]));
  for (const edit of [source => { source.attemptId = id('other-attempt'); }, source => { source.baseRevisionId = id('other-revision'); }, source => { source.document.notes += ' Extra instruction.'; }, source => { source.document.arrangement.clips[0].gainDb = -3; }, source => { source.references = [reference('other-reference')]; }]) {
    const source = changed(f.source, edit); assert.throws(() => expandProductionHandleCandidate(f.candidate, { ...source, map: f.map }), /does not match this attempt/);
  }
  const another = createProductionHandleMap({ ...f.source, attemptId: id('other-attempt') }); assert.notEqual(another.newTracks[0].id, f.map.newTracks[0].id);
  const selected = changed(f.source, source => {
    const { id: referenceId, contentHash: _hash, ...body } = source.references[0];
    body.selection = { startSample: '100', endSample: '1000', sampleRateHz: 48000 };
    source.references[0] = { ...body, id: referenceId, contentHash: productionHash(body) };
  });
  assert.deepEqual(createProductionHandleMap(selected).sources[0].selection, { startSample: 100, endSample: 1000, sampleRateHz: 48000 }); assert.equal(Object.isFrozen(selected.references[0].selection), false);
});

test('fixture encoder assigns slots only to explicit new declarations and preserves music through canonical allocation', () => {
  const f = fixture(), canonical = expand(f), arbitrary = structuredClone(canonical), aliases = new Map();
  for (const entry of [...f.map.newTracks, ...f.map.newClips, ...f.map.edits]) aliases.set(entry.id, id(`fixture:${entry.handle}`));
  const replaceDeclared = value => Array.isArray(value) ? value.map(replaceDeclared) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, replaceDeclared(child)])) : aliases.get(value) ?? value;
  const encoded = encodeProductionHandleCandidate(replaceDeclared(arbitrary), f.map);
  assert.deepEqual(encoded, f.candidate); assert.deepEqual(expand(f, encoded), canonical);
  assert.throws(() => encodeProductionHandleCandidate(changed(arbitrary, candidate => { candidate.operations[0].parameters.operations[4].trackId = id('unknown-existing-track'); }), f.map), /exact handle of the correct entity type/);
  assert.throws(() => encodeProductionHandleCandidate(changed(arbitrary, candidate => { candidate.operations[0].parameters.operations[0].track.id = id('track'); }), f.map), /cannot collide/);
});

test('source output rejects every supplied UUID, hash and sample-rate field instead of normalizing it', () => {
  const f = fixture();
  for (const edit of [
    candidate => { candidate.materials[0].sourceReferences[0] = { referenceId: f.source.references[0].id, contentHash: f.source.references[0].contentHash }; },
    candidate => { candidate.materials[0].sourceReferences[0].contentHash = f.source.references[0].contentHash; },
    candidate => { candidate.operations[0].sourceRanges[0].originalSha256 = 'b'.repeat(64); },
    candidate => { candidate.operations[0].sourceRanges[0].sampleRateHz = 48000; },
    candidate => { candidate.operations[0].parameters.operations[1].clip.source.sha256 = 'a'.repeat(64); },
    candidate => { candidate.operations[0].parameters.operations[1].clip.source.assetId = id('asset'); }
  ]) assert.throws(() => expand(f, changed(f.candidate, edit)), /source-handle fields/);
});

test('expansion and fixture encoding accept only the complete unbound root and intent contracts', () => {
  const f = fixture(), canonical = expand(f), rootKeys = ['intent', 'materials', 'relationships', 'operations', 'alternatives', 'openIssues'], intentKeys = ['requestedOutcome', 'hardRequirements', 'softGoals'];
  const mutations = [
    ...Object.entries({ schemaVersion: 1, binding: f.map.binding, application: {}, contentHash: f.map.contentHash, command: 'run' }).map(([key, value]) => candidate => { candidate[key] = value; }),
    ...Object.entries({ ownerBriefReference: f.map.binding.planHash, verified: true, extra: 'unknown' }).map(([key, value]) => candidate => { candidate.intent[key] = value; }),
    ...rootKeys.map(key => candidate => { delete candidate[key]; }),
    ...intentKeys.map(key => candidate => { delete candidate.intent[key]; }),
    candidate => { candidate.intent = null; }, candidate => { candidate.intent = []; }
  ];
  for (const mutation of mutations) {
    const raw = changed(f.candidate, mutation), before = JSON.stringify(raw);
    assert.throws(() => expand(f, raw), /exactly the unbound production fields/);
    assert.equal(JSON.stringify(raw), before);
    assert.throws(() => encodeProductionHandleCandidate(changed(canonical, mutation), f.map), /exactly the unbound production fields/);
  }
  assert.deepEqual(Object.keys(canonical).sort(), rootKeys.sort()); assert.deepEqual(Object.keys(canonical.intent).sort(), intentKeys.sort());
  assert.equal(Object.hasOwn(canonical, 'binding'), false); assert.equal(Object.hasOwn(canonical, 'application'), false); assert.equal(Object.hasOwn(canonical.intent, 'ownerBriefReference'), false);
});

test('synthetic malformed-UUID regression never receives fuzzy repair or alias acceptance', () => {
  const f = fixture(), canonical = id('track'), typo = canonical.slice(0, -1) + (canonical.endsWith('a') ? 'b' : 'a');
  for (const value of [canonical, typo, 'T1', 'track1', 't01', ' t1', 't1 ', 'c1', 's1', 't2']) {
    const candidate = changed(f.candidate, valueToChange => { valueToChange.operations[0].parameters.operations[4].trackId = value; });
    assert.throws(() => expand(f, candidate), /exact handle of the correct entity type/);
  }
});

test('provider edit shapes reject canonical-only identities, extensions, aliases and multi-property patches', () => {
  const f = fixture(), canonical = expand(f);
  const mutations = [
    ...Object.entries({ sectionInstanceId: id('section'), musicalAnchor: { tick: 0, basis: 'planned' }, recordingProtection: 'exact_master_pcm', extra: true }).map(([key, value]) => edits => { edits[1].clip[key] = value; }),
    edits => { edits[0].track.sourceAssetId = id('asset'); }, edits => { edits[0].track.protection = 'locked'; },
    ...['add_clip', 'constructor', '__proto__'].map(type => edits => { edits[1].type = type; }), edits => { edits[3].trackId = 't1'; }, edits => { edits[2].fadeInFrames = 5; },
    edits => { edits[4].patch = { gainDb: -6, pan: 0.5 }; }, edits => { edits[4].patch = { id: id('track') }; }, edits => { edits[4].patch = {}; },
    edits => { edits[4].patch = { muted: 'true' }; }, edits => { edits[4].patch = { gainDb: '-6' }; },
    edits => { edits[4] = { id: 'e5', type: 'set_clip', clipId: 'c1', patch: { fadeInFrames: 0.5 } }; }
  ];
  for (const mutation of mutations) {
    const change = candidate => mutation(candidate.operations[0].parameters.operations), raw = changed(f.candidate, change), before = JSON.stringify(raw);
    assert.throws(() => expand(f, raw), /provider edit|provider patch/); assert.equal(JSON.stringify(raw), before);
    assert.throws(() => encodeProductionHandleCandidate(changed(canonical, change), f.map), /provider edit|provider patch/);
  }
  const edits = f.candidate.operations[0].parameters.operations;
  for (const [key, value] of Object.entries({ muted: true, gainDb: -3, pan: 0.25, fadeInFrames: 2, fadeOutFrames: 3 })) {
    const candidate = changed(f.candidate, candidate => { candidate.operations[0].parameters.operations.push({ id: 'e6', type: 'set_clip', clipId: 'nc1', patch: { [key]: value } }); });
    assert.deepEqual(expand(f, candidate).operations[0].parameters.operations[edits.length].patch, { [key]: value });
  }
});

test('context normalizes typed SQL UUID casing only and never normalizes source hashes', () => {
  const f = fixture(), arrangement = f.source.document.arrangement;
  arrangement.tracks[0].id = arrangement.tracks[0].id.toUpperCase(); arrangement.clips[0].trackId = arrangement.tracks[0].id;
  arrangement.clips[0].id = arrangement.clips[0].id.toUpperCase(); arrangement.clips[0].source.assetId = arrangement.clips[0].source.assetId.toUpperCase();
  const map = createProductionHandleMap(f.source), context = encodeProductionHandleContext({ arrangement }, map);
  assert.equal(context.arrangement.tracks[0].id, 't1'); assert.equal(context.arrangement.clips[0].id, 'c1'); assert.equal(context.arrangement.clips[0].trackId, 't1'); assert.equal(context.arrangement.clips[0].source.assetId, 's1');
  assert.equal(context.arrangement.clips[0].source.sha256, 'a'.repeat(64)); assert.equal(arrangement.clips[0].id, id('clip').toUpperCase());
  assert.throws(() => createProductionHandleMap(changed(f.source, source => { source.document.arrangement.clips[0].source.sha256 = 'A'.repeat(64); })), /exact lowercase SHA-256/);
});

test('new-ID slots cannot collide, repeat, impersonate existing entities or be referenced before declaration', () => {
  const f = fixture();
  for (const edit of [candidate => { candidate.operations[0].parameters.operations[1].id = 'e1'; }, candidate => { candidate.operations[0].parameters.operations[2].leftClipId = 'nc1'; }, candidate => { candidate.operations[0].parameters.operations[1].clip.id = 'c1'; }, candidate => { candidate.operations[0].parameters.operations[0].track.id = 't1'; }, candidate => { candidate.operations[0].parameters.operations[1].clip.trackId = 'nt2'; }, candidate => { candidate.operations[0].parameters.operations[1].id = 'e129'; }]) assert.throws(() => expand(f, changed(f.candidate, edit)), /cannot be reused|exact handle of the correct entity type/);
  const collision = rehash(changed(f.map, map => { map.newClips[0].id = id('track'); })); assert.throws(() => validateProductionHandleMap(collision), /new-ID collision/);
  const forged = rehash(changed(f.map, map => { map.newTracks[0].id = id('forged-track'); })); assert.throws(() => expandProductionHandleCandidate(f.candidate, { ...f.source, map: forged }), /does not match this attempt/);
});

test('all source-qualified citation positions and material/operation references are exact and declared', () => {
  const f = fixture();
  for (const citation of ['s2:owner_observations', 's1:invented', `${f.source.references[0].id}:owner_observations`, 's1:owner_observations ']) assert.throws(() => expand(f, changed(f.candidate, candidate => { candidate.materials[0].observationIds = [citation]; })), /source-qualified citation/);
  for (const edit of [candidate => { candidate.operations[0].materialIds = ['m2']; }, candidate => { candidate.operations[0].dependencies = ['o2']; }, candidate => { candidate.alternatives[0].changedDecisions = ['Use a stronger beat']; }, candidate => { candidate.openIssues[0].operationIds = ['o2']; }, candidate => { candidate.materials[0].id = 'm129'; }, candidate => { candidate.operations[0].id = 'custom-operation'; }]) assert.throws(() => expand(f, changed(f.candidate, edit)), /declared material or operation handle|bounded m\/o slots/);
});

test('exact source selection and differing source crops remain distinct when references share one asset', () => {
  const f = fixture([reference('one', 100, 1000), reference('two', 1100, 1900)]), second = f.map.sources.find(source => source.referenceId === id('two'));
  assert.notEqual(f.refHandle, second.handle); assert.equal(f.map.sources[0].assetId, f.map.sources[1].assetId);
  for (const edit of [candidate => { candidate.operations[0].sourceRanges[0].startSample = 99; }, candidate => { candidate.operations[0].sourceRanges[0].endSample = 1001; }, candidate => { candidate.operations[0].parameters.operations[1].clip.source.sourceHandle = second.handle; }, candidate => { candidate.operations[0].parameters.operations[1].clip.source.endSample = 1001; }]) assert.throws(() => expand(f, changed(f.candidate, edit)), /authorized source selection/);
  assert.deepEqual(encodeProductionHandleCandidate(expand(f), f.map), f.candidate);
});

test('historical and ambiguous-crop assets remain visible but gain no new placement authorization', () => {
  const f = fixture(); f.source.document.arrangement.clips[0].source.assetId = id('historical-asset'); f.map = createProductionHandleMap(f.source);
  const historical = f.map.sources.find(source => source.referenceId === null), catalog = productionHandleCatalog(f.map);
  assert.equal(catalog.sources.find(source => source.handle === historical.handle).placementAllowed, false);
  const context = encodeProductionHandleContext({ arrangement: f.source.document.arrangement, references: f.source.references, sourceEvidenceCatalog: [{ id: `${f.source.references[0].id}:owner_observations`, referenceId: f.source.references[0].id }] }, f.map);
  assert.equal(context.arrangement.clips[0].source.assetId, historical.handle); assert.equal(context.arrangement.tracks[0].id, 't1'); assert.equal(context.sourceEvidenceCatalog[0].id, 's1:owner_observations');
  assert.throws(() => encodeProductionHandleContext({ arrangement: changed(f.source.document.arrangement, arrangement => { arrangement.tracks[0].id = id('unknown-context-track'); }) }, f.map), /absent from the exact bound arrangement/);
  assert.throws(() => expand(f, changed(f.candidate, candidate => { candidate.operations[0].parameters.operations[1].clip.source.sourceHandle = historical.handle; })), /unambiguous authorized source handle/);
  const duplicated = fixture([reference('one', 100, 1000), reference('two', 100, 1000)]);
  assert.equal(duplicated.map.sources.find(source => source.handle === duplicated.map.clips[0].sourceHandle).referenceId, null);
});

test('composition hash comes only from the bound source and explicit slot limits reach the catalog', () => {
  const f = fixture(), candidate = changed(f.candidate, value => { value.operations[0].kind = 'edit_composition'; value.operations[0].parameters = { partIds: [], eventIds: [] }; });
  assert.equal(expand(f, candidate).operations[0].parameters.compositionHash, f.map.binding.compositionHash);
  assert.throws(() => expand(f, changed(candidate, value => { value.operations[0].parameters.compositionHash = f.map.binding.compositionHash; })), /server-owned/);
  const catalog = productionHandleCatalog(f.map); assert.deepEqual(catalog.limits, PRODUCTION_HANDLE_LIMITS); assert.equal(catalog.newTrackIds.length, 32); assert.equal(catalog.editIds.at(-1), 'e128'); assert.equal(catalog.materialIds.at(-1), 'm128');
  assert.equal(JSON.stringify(catalog).includes(id('asset')), false); assert.equal(JSON.stringify(catalog).includes('a'.repeat(64)), false);
});

function sourceAttributionFixture(kind) {
  const f = fixture([reference('one', 100, 1000), reference('two', 1100, 1900)]);
  delete f.source.document.composition; f.source.document.schemaVersion = 1;
  f.source.document.sectionDefinitions = []; f.source.document.sectionInstances = [];
  const arrangement = f.source.document.arrangement;
  const expanding = kind === 'trim_expand';
  Object.assign(arrangement.clips[0].source, { startSample: expanding ? 200 : 150, endSample: expanding ? 300 : 400 });
  arrangement.clips.push(clip(id('second-clip'), id('track'), { ...arrangement.clips[0].source, startSample: expanding ? 1350 : 1300, endSample: expanding ? 1450 : 1500 }));
  arrangement.clips[1].timelineStartFrame = 500;
  if (kind === 'unmute') arrangement.clips.forEach(c => { c.muted = true; });
  f.map = createProductionHandleMap(f.source);
  const second = f.map.sources.find(s => s.referenceId === f.source.references[1].id).handle;
  const material = structuredClone(f.candidate.materials[0]); material.id = 'm2';
  material.sourceReferences = [{ sourceHandle: second }]; material.observationIds = [`${second}:owner_observations`];
  f.candidate.materials.push(material);
  const opA = f.candidate.operations[0], opB = structuredClone(opA);
  opB.id = 'o2'; opB.materialIds = ['m2'];
  opB.sourceRanges = [{ sourceHandle: second, startSample: 1300, endSample: 1500 }];
  opB.evidenceIds = [`${second}:owner_observations`]; opB.preserveAssertions[0].materialId = 'm2';
  const edits = {
    duplicate: [{ id: 'e1', type: 'duplicate_clip', clipId: 'c2', newClipId: 'nc1', timelineStartFrame: 1000 }, { id: 'e2', type: 'duplicate_clip', clipId: 'c1', newClipId: 'nc2', timelineStartFrame: 2000 }],
    move: [{ id: 'e1', type: 'move_clip', clipId: 'c2', timelineStartFrame: 1000 }, { id: 'e2', type: 'move_clip', clipId: 'c1', timelineStartFrame: 2000 }],
    trim_expand: [{ id: 'e1', type: 'trim_clip', clipId: 'c2', startSample: 1300, endSample: 1500 }, { id: 'e2', type: 'trim_clip', clipId: 'c1', startSample: 150, endSample: 400 }],
    split: [{ id: 'e1', type: 'split_clip', clipId: 'c2', splitSample: 1400, leftClipId: 'nc1', rightClipId: 'nc2' }, { id: 'e2', type: 'split_clip', clipId: 'c1', splitSample: 250, leftClipId: 'nc3', rightClipId: 'nc4' }],
    unmute: [{ id: 'e1', type: 'set_clip', clipId: 'c2', patch: { muted: false } }, { id: 'e2', type: 'set_clip', clipId: 'c1', patch: { muted: false } }],
    cleanup_remove: [{ id: 'e1', type: 'remove_clip', clipId: 'c2' }],
    cleanup_mute: [{ id: 'e1', type: 'set_clip', clipId: 'c2', patch: { muted: true } }]
  }[kind];
  opA.parameters.operations = [edits[0]];
  if (kind.startsWith('cleanup_')) material.omittedReason = 'Keep this source out of this audition.';
  else { opB.parameters.operations = [edits[1]]; f.candidate.operations.push(opB); }
  return f;
}
test('each operation owns its audible source use while excluded-source cleanup remains allowed',()=>{
 for(const kind of ['duplicate','move','trim_expand','split','unmute','cleanup_remove','cleanup_mute']){
  const f=sourceAttributionFixture(kind),run=()=>validateProductionCandidateForAdmission({candidate:expand(f),source:f.source,ownerInput:{brief:f.source.document.notes,style:''}});
  if(kind.startsWith('cleanup_'))assert.equal(run().sourceEditValidation.applied,false,kind);else assert.throws(run,error=>error.code==='production_operation_source_mismatch',kind);
 }
});
test('a split followed by discarding one half is checked at the semantic operation boundary',()=>{
 const f=fixture();delete f.source.document.composition;f.source.document.schemaVersion=1;f.source.document.sectionDefinitions=[];f.source.document.sectionInstances=[];
 f.candidate.operations[0].sourceRanges[0].startSample=500;f.candidate.operations[0].sourceRanges[0].endSample=900;
 f.candidate.operations[0].parameters.operations=[{id:'e1',type:'split_clip',clipId:'c1',splitSample:500,leftClipId:'nc1',rightClipId:'nc2'},{id:'e2',type:'remove_clip',clipId:'nc1'}];f.map=createProductionHandleMap(f.source);
 const result=validateProductionCandidateForAdmission({candidate:expand(f),source:f.source,ownerInput:{brief:f.source.document.notes,style:''}});assert.equal(result.sourceEditValidation.applied,false);
});

test('operation receipts distinguish declared source crops while the master keeps its complete source graph',()=>{
 const f=sourceAttributionFixture('move');f.candidate.operations[0].parameters.operations[0].clipId='c1';f.candidate.operations[1].parameters.operations[0].clipId='c2';
 const {decision}=validateProductionCandidateForAdmission({candidate:expand(f),source:f.source,ownerInput:{brief:f.source.document.notes,style:''}});
 const applied=materializeProductionArrangement({decision,source:f.source}),source={...f.source,document:applied.afterDocument};
 const report=compileExistingArrangementProduction({source,validatedArrangementSource:{songId:source.songId,planRevisionId:source.baseRevisionId,arrangement:source.document.arrangement,assets:[{id:id('asset'),sha256:'a'.repeat(64),byteCount:4044,sampleRateHz:48000}]}});
 assert.equal(report.unsatisfiedRequirements.length,0);assert.deepEqual(report.operations.map(op=>op.consumedSourceHashes[0].ranges),[[{startSample:150,endSample:400}],[{startSample:1300,endSample:1500}]]);assert.ok(report.operations.every(op=>op.sourceConsumptionScope==='operation_declared_intervals'));assert.equal(JSON.parse(report.exactEffectiveInput).sourceAssets[0].ranges.length,2);
});
