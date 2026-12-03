import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile } from 'svelte/compiler';
import { stemJobMatchesSelection, stemSeparationKey, sameStemRegion, stemJobRoles } from '../src/lib/workspace/stem-selection-state.ts';

const filename = new URL('../src/lib/workspace/ArrangementPanel.svelte', import.meta.url);
const component = await readFile(filename, 'utf8');
const script = component.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const ast = ts.createSourceFile('ArrangementPanel.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
// Execute the real panel handlers in a controlled UI state. No copied policy,
// browser network, Song data, native tools or renderer is involved.
function panel(functionNames, state) {
  const declarations = [...new Set([...functionNames, ...(functionNames.includes('placeClip') ? ['clipForSource','errorText'] : [])])].map(name => {
    const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node, `Panel function ${name} exists`);
    return node.getText(ast);
  }).join('\n');
  const compiled = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const context = vm.createContext({ ...state });
  vm.runInContext(compiled, context);
  return context;
}

const songId = '22222222-2222-4222-8222-222222222222';
const sourceId = '33333333-3333-4333-8333-333333333333';
function stemState(overrides = {}) {
  return { songId, estimateTarget: null, requestedEstimateSourceReady: true, disabled: false, stemBusy: false, stemCapability: { available: true }, selectedStemCapability: { available: true }, selectedStemModelName: undefined, stemJobRoles, stemJobsState: 'ready', stemJobs: [],
    stemSources: [{ asset: { id: sourceId, sha256: 'a'.repeat(64) } }], stemInputAssetId: sourceId,
    stemError: '', stemMessage: '', selectedStemRegion: null, selectedStemRangeError: '', stemJobMatchesSelection, stemSeparationKey, sameStemRegion, errorText: error => error.message, ...overrides };
}

test('the edited Arrangement panel compiles without generating a production bundle', () => {
  assert.doesNotThrow(() => compile(component, { filename: filename.pathname, generate: false }));
});

test('uncertain POST reconciles with reads only and retains key across explicit retry/remount', async () => {
  const calls = []; let reads = 0;
  const state = stemState({ startStemSeparation: async (...args) => { calls.push(args); throw new Error('response lost'); },
    loadStemJobs: async () => { reads++; context.stemJobsState = 'ready'; } });
  const context = panel(['separateSelectedSource'], state);
  await context.separateSelectedSource();
  assert.equal(calls.length, 1); assert.equal(reads, 1); assert.equal(context.stemBusy, false);
  await context.separateSelectedSource(); // A separate explicit action, after the successful read.
  assert.equal(calls.length, 2); assert.equal(calls[0][2], calls[1][2]);
  const remounted = panel(['separateSelectedSource'], { ...state, loadStemJobs: async () => {} });
  await remounted.separateSelectedSource();
  assert.equal(calls[2][2], calls[0][2]);
  assert.match(calls[0][2], new RegExp(`^stem-${songId}-${sourceId}-a{64}$`));
  assert.ok(calls[0][2].length <= 160);
});

test('failed reconciliation blocks another POST; discovered retained job also blocks it', async () => {
  let posts = 0;
  const context = panel(['separateSelectedSource'], stemState({
    startStemSeparation: async () => { posts++; throw new Error('response lost'); },
    loadStemJobs: async () => { context.stemJobsState = 'error'; }
  }));
  await context.separateSelectedSource(); await context.separateSelectedSource();
  assert.equal(posts, 1);
  context.stemJobsState = 'ready';
  context.stemJobs = [{ sourceAssetId: sourceId, status: 'succeeded' }];
  await context.separateSelectedSource(); assert.equal(posts, 1);
  assert.match(context.stemError, /retained stem job/);
});

test('another active job or disabled UI cannot dispatch a separation', async () => {
  let posts = 0;
  const context = panel(['separateSelectedSource'], stemState({ disabled: true, startStemSeparation: async () => { posts++; } }));
  await context.separateSelectedSource(); context.disabled = false;
  context.stemJobs = [{ sourceAssetId: 'other-source', status: 'running' }];
  await context.separateSelectedSource(); assert.equal(posts, 0);
});

test('late success/error from another Song cannot overwrite current Song state', async () => {
  for (const failure of [false, true]) {
    let finish; const pending = new Promise((resolve, reject) => { finish = () => failure ? reject(new Error('late failure')) : resolve({ reused: false, job: { status: 'accepted' } }); });
    let reads = 0;
    const context = panel(['separateSelectedSource'], stemState({ startStemSeparation: () => pending, loadStemJobs: async () => { reads++; } }));
    const request = context.separateSelectedSource(); await new Promise(resolve => setImmediate(resolve)); context.songId = 'other-song';
    context.stemMessage = 'Current Song message'; context.stemError = 'Current Song error';
    finish(); await request;
    assert.equal(reads, 0); assert.equal(context.stemMessage, 'Current Song message'); assert.equal(context.stemError, 'Current Song error');
  }
});

test('refreshing retained status never reposts and respects in-flight admission', async () => {
  let reads = 0;
  const context = panel(['refreshStemJobs'], { stemBusy: false, stemJobsState: 'error', loadStemJobs: async id => { assert.equal(id, songId); reads++; } });
  await context.refreshStemJobs(songId); assert.equal(reads, 1); assert.equal(context.stemJobsState, 'loading');
  context.stemBusy = true; await context.refreshStemJobs(songId); assert.equal(reads, 1);
});

test('actual job-list handler leaves errors blocked and accepts retained status after a read', async () => {
  let fail = true, stopped = 0, polls = 0;
  const context = panel(['loadStemJobs'], stemState({ stemJobsRequestId: 0, stemJobsError: '',
    listStemSeparationJobs: async () => {
      if (fail) throw new Error('status unavailable');
      return { jobs: [{ id: 'retained-job', sourceAssetId: sourceId, status: 'accepted' }] };
    }, stopStemPoll: () => { stopped++; }, scheduleStemPoll: () => { polls++; }
  }));
  await context.loadStemJobs(songId);
  assert.equal(context.stemJobsState, 'error'); assert.equal(stopped, 1); assert.equal(polls, 0);
  fail = false; await context.loadStemJobs(songId);
  assert.equal(context.stemJobsState, 'ready'); assert.equal(context.stemJobs[0].id, 'retained-job'); assert.equal(polls, 1);
});

function placement(kind, estimatedStem) {
  let changes = 0;
  const context = panel(['placeClip'], { arrangementDraft: { tracks: [{ id: 'track', kind }], clips: [] }, selectedTrackId: 'track', disabled: false,
    selectedSource: { estimatedStem, label: 'Other (estimated)', assetId: sourceId, sha256: 'a'.repeat(64), sampleRateHz: 44100, startSample: 0, endSample: 44100 },
    canPlaceSource: () => true, errorMessage: '', statusMessage: '', crypto: { randomUUID: () => 'clip' }, placeFrameInput: 0, plannedSectionId: '', plannedTickInput: 0,
    replaceDraft: next => { changes++; context.arrangementDraft = next; } });
  return { context, changes: () => changes };
}

test('estimated source requires an explicit estimated destination without track mutation', () => {
  for (const kind of ['native_track', 'mix', 'sample']) {
    const state = placement(kind, true); state.context.placeClip();
    assert.equal(state.changes(), 0); assert.equal(state.context.arrangementDraft.tracks[0].kind, kind);
    assert.match(state.context.errorMessage, /estimated/i);
  }
  const accepted = placement('estimated_stem', true); accepted.context.placeClip();
  assert.equal(accepted.changes(), 1); assert.equal(accepted.context.arrangementDraft.clips[0].source.assetId, sourceId);
  const native = placement('estimated_stem', false); native.context.placeClip(); assert.equal(native.changes(), 0);
});

test('same-AssetId stem roles remain separate choices and placement uses the chosen alias on an estimated track', () => {
  const roles = ['drums', 'vocals'];
  const choicesContext = panel(['exactInteger', 'sourceReadiness', 'estimatedStemRoleLabel', 'sameSong', 'addSavedRegionChoices', 'buildSourceChoices'], {});
  const [drums, vocals] = choicesContext.buildSourceChoices([{
    songId, asset: { id: sourceId, sha256: 'b'.repeat(64), contentType: 'audio/wav', byteCount: 8192 },
    fileName: 'estimated-shared.wav', role: 'estimated_stem',
    estimatedStemChoices: roles.map(stemRole => ({ assetId: sourceId, stemRole, sharedStemRoles: roles })),
    waveformLevels: [], decodeSampleRateHz: 44100, sampleCount: 44100, sourceAssetId: '44444444-4444-4444-8444-444444444444'
  }], [], [], [], [], [], songId);
  assert.ok(drums); assert.ok(vocals);
  assert.notEqual(drums.key, vocals.key);
  assert.equal(drums.assetId, sourceId); assert.equal(vocals.assetId, sourceId);
  assert.equal(drums.sha256, vocals.sha256);
  assert.equal(drums.estimatedStemRole, 'drums'); assert.equal(vocals.estimatedStemRole, 'vocals');
  assert.match(drums.label, /Drums.*same saved audio as Vocals/);
  assert.match(vocals.label, /Vocals.*same saved audio as Drums/);

  let placementContext;
  placementContext = panel(['placeClip'], {
    arrangementDraft: { tracks: [{ id: 'vocal-track', name: 'Vocal lane', kind: 'estimated_stem' }], clips: [] },
    selectedTrackId: 'vocal-track', disabled: false, selectedSource: vocals, canPlaceSource: () => true,
    errorMessage: '', statusMessage: '', crypto: { randomUUID: () => 'stem-clip' }, placeFrameInput: 0,
    plannedSectionId: '', plannedTickInput: 0,
    replaceDraft: next => { placementContext.arrangementDraft = next; }
  });
  placementContext.placeClip();
  assert.equal(placementContext.arrangementDraft.clips.length, 1);
  assert.equal(placementContext.arrangementDraft.clips[0].source.assetId, sourceId);
  assert.equal(placementContext.arrangementDraft.clips[0].source.sha256, vocals.sha256);
  assert.equal('stemRole' in placementContext.arrangementDraft.clips[0].source, false);
  assert.match(placementContext.statusMessage, /Vocals.*same saved audio as Drums.*Vocal lane/);
});

test('saved estimated-stem regions and their Flip candidates appear in Arrange while Inspiration stays reference-only', () => {
  const stemId = sourceId;
  const flipAssetId = '55555555-5555-4555-8555-555555555555';
  const regionId = '66666666-6666-4666-8666-666666666666';
  const inspirationRegionId = '77777777-7777-4777-8777-777777777777';
  const candidateId = '88888888-8888-4888-8888-888888888888';
  const context = panel(['exactInteger', 'sourceReadiness', 'estimatedStemRoleLabel', 'sameSong', 'literalSampleMetadataLabel', 'addSavedRegionChoices', 'buildSourceChoices', 'canPlaceSource'], {});
  const choices = context.buildSourceChoices([
    { songId, asset: { id: stemId, sha256: 'a'.repeat(64), contentType: 'audio/wav', byteCount: 1000 }, fileName: 'drums.wav', role: 'estimated_stem',
      estimatedStemChoices: [{ assetId: stemId, stemRole: 'drums', sharedStemRoles: ['drums'] }], waveformLevels: [], decodeSampleRateHz: 48000,
      sampleCount: 48000, sourceAssetId: '99999999-9999-4999-8999-999999999999' },
    { songId, asset: { id: flipAssetId, sha256: 'b'.repeat(64), contentType: 'audio/wav', byteCount: 512 }, fileName: 'flip-a.wav', role: 'flip_candidate',
      waveformLevels: [], decodeSampleRateHz: 48000, sampleCount: 24000 }
  ], [
    { id: regionId, songId, sourceAssetId: stemId, startSample: 120, endSample: 12120, sampleRateHz: 48000,
      label: 'Drum hit sample', intent: 'literal_sample', inspirationRole: null, sampleType: 'loop', tempoBpm: 92, musicalKey: 'Em', flipSets: [{ candidates: [{ id: candidateId, slot: 'A', asset: {
        id: flipAssetId, sha256: 'b'.repeat(64), contentType: 'audio/wav', byteCount: 512, sampleRateHz: 48000, decodedSampleCount: 24000
      } }] }] },
    { id: inspirationRegionId, songId, sourceAssetId: stemId, startSample: 200, endSample: 6200, sampleRateHz: 48000,
      label: 'Rhythm reference', intent: 'inspiration', inspirationRole: 'groove', flipSets: [] }
  ], [], [], [], [], songId);
  const sample = choices.find(choice => choice.key === `region:${regionId}`);
  const flip = choices.find(choice => choice.flipCandidateId === candidateId);
  const inspiration = choices.find(choice => choice.key === `region:${inspirationRegionId}`);

  assert.ok(sample); assert.ok(flip); assert.ok(inspiration);
  assert.equal(sample.estimatedStem, true);
  assert.equal(sample.startSample, 120); assert.equal(sample.endSample, 12120);
  assert.equal(sample.sampleType, 'loop'); assert.equal(sample.tempoBpm, 92); assert.equal(sample.musicalKey, 'Em');
  assert.match(sample.origin, /Saved literal sample.*Loop.*Declared 92 BPM · Em/);
  assert.equal(sample.reason, ''); assert.equal(context.canPlaceSource(sample), true);
  assert.equal(flip.estimatedStem, true); assert.equal(flip.audioRegionId, regionId);
  assert.equal(flip.assetId, flipAssetId); assert.equal(flip.reason, '');
  assert.equal(choices.filter(choice => choice.assetId === flipAssetId).length, 1);
  assert.equal(inspiration.reason, 'This Inspiration region is reference-only and cannot be placed as arrangement audio.');
  assert.equal(context.canPlaceSource(inspiration), false);
});

test('Arrange labels legacy literal samples unclassified and places declared samples with exact source identity at unity playback', () => {
  const regionId = '12121212-1212-4212-8212-121212121212';
  const legacyRegionId = '13131313-1313-4313-8313-131313131313';
  const context = panel(['exactInteger', 'sourceReadiness', 'estimatedStemRoleLabel', 'sameSong', 'literalSampleMetadataLabel', 'addSavedRegionChoices', 'buildSourceChoices'], {});
  const choices = context.buildSourceChoices([
    { songId, asset: { id: sourceId, sha256: 'c'.repeat(64), contentType: 'audio/wav', byteCount: 2048 },
      fileName: 'field-recording.wav', role: 'source', waveformLevels: [], decodeSampleRateHz: 44100, sampleCount: 88200 }
  ], [
    { id: regionId, songId, sourceAssetId: sourceId, startSample: 4096, endSample: 28672, sampleRateHz: 44100,
      label: 'Bell phrase', intent: 'literal_sample', sampleType: 'one_shot', tempoBpm: 120, musicalKey: 'D', inspirationRole: null, flipSets: [] },
    { id: legacyRegionId, songId, sourceAssetId: sourceId, startSample: 30000, endSample: 50000, sampleRateHz: 44100,
      label: 'Old region', intent: 'literal_sample', inspirationRole: null, flipSets: [] }
  ], [], [], [], [], songId);
  const sample = choices.find(choice => choice.key === `region:${regionId}`);
  const legacy = choices.find(choice => choice.key === `region:${legacyRegionId}`);
  assert.ok(sample); assert.ok(legacy);
  assert.equal(context.literalSampleMetadataLabel(sample), 'One-shot · Declared 120 BPM · D');
  assert.equal(legacy.sampleType, null); assert.equal(context.literalSampleMetadataLabel(legacy), 'Unclassified (legacy)');

  let saved;
  const placementContext = panel(['placeClip'], {
    arrangementDraft: { tracks: [{ id: 'sample-track', name: 'Samples', kind: 'sample' }], clips: [] },
    selectedTrackId: 'sample-track', disabled: false, selectedSource: sample, canPlaceSource: () => true,
    errorMessage: '', statusMessage: '', crypto: { randomUUID: () => 'literal-sample-clip' }, placeFrameInput: 2400,
    plannedSectionId: '', plannedTickInput: 0, replaceDraft: next => { saved = next; }
  });
  placementContext.placeClip();
  const clip = saved.clips[0];
  assert.deepEqual({ assetId: clip.source.assetId, sha256: clip.source.sha256, sampleRateHz: clip.source.sampleRateHz,
    startSample: clip.source.startSample, endSample: clip.source.endSample, audioRegionId: clip.source.audioRegionId,
    playbackRate: clip.playbackRate }, {
    assetId: sourceId, sha256: 'c'.repeat(64), sampleRateHz: 44100, startSample: 4096, endSample: 28672,
    audioRegionId: regionId, playbackRate: 1
  });
  assert.equal('tempoBpm' in clip.source, false); assert.equal('musicalKey' in clip.source, false);
});

test('Arrange excludes direct, estimated-stem, and Flip assets owned only by another Song', () => {
  const otherSongId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const context = panel(['exactInteger', 'sourceReadiness', 'estimatedStemRoleLabel', 'sameSong', 'addSavedRegionChoices', 'buildSourceChoices'], {});
  const choices = context.buildSourceChoices([
    { songId, asset: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sha256: 'a'.repeat(64), contentType: 'audio/wav', byteCount: 4096 },
      fileName: 'This Song.wav', role: 'source', waveformLevels: [], decodeSampleRateHz: 48000, sampleCount: 48000 },
    { songId: otherSongId, asset: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', sha256: 'b'.repeat(64), contentType: 'audio/wav', byteCount: 4096 },
      fileName: 'Other Song.wav', role: 'source', waveformLevels: [], decodeSampleRateHz: 48000, sampleCount: 48000 },
    { songId: otherSongId, asset: { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', sha256: 'c'.repeat(64), contentType: 'audio/wav', byteCount: 4096 },
      fileName: 'Other stem.wav', role: 'estimated_stem', waveformLevels: [], decodeSampleRateHz: 48000, sampleCount: 48000 },
    { songId: otherSongId, asset: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', sha256: 'd'.repeat(64), contentType: 'audio/wav', byteCount: 4096 },
      fileName: 'Other Flip.wav', role: 'flip_candidate', waveformLevels: [], decodeSampleRateHz: 48000, sampleCount: 48000 }
  ], [], [], [], [], [], songId);

  assert.equal(choices.length, 1);
  assert.equal(choices[0].assetId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
});

test('a saved Take prepared as a Song audio source keeps its Take lineage on placement', () => {
  const takeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const context = panel(['exactInteger', 'sourceReadiness', 'sameSong', 'addSavedRegionChoices', 'buildSourceChoices'], {});
  const choices = context.buildSourceChoices([{
    songId, asset: { id: sourceId, sha256: 'a'.repeat(64), contentType: 'audio/wav', byteCount: 8192 },
    fileName: 'Take - Main take - bbbbbbbb.wav', role: 'source', waveformLevels: [],
    decodeSampleRateHz: 48000, sampleCount: 3932096, sourceAssetId: null
  }], [], [{
    id: takeId, name: 'Main take', generationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    audio: { id: sourceId, sha256: 'a'.repeat(64), contentType: 'audio/wav', byteCount: 8192, sampleRateHz: 48000, decodedSampleCount: 3932096 }
  }], [], [], [], songId);
  const source = choices.find(choice => choice.key === `source:${sourceId}`);
  assert.ok(source);
  assert.equal(source.takeId, takeId);
  assert.equal(source.label, 'Main take');
  assert.equal(source.origin, 'Saved Take audio source');
  assert.equal(choices.filter(choice => choice.assetId === sourceId).length, 1);

  let placed;
  const placementContext = panel(['placeClip'], {
    arrangementDraft: { tracks: [{ id: 'track', name: 'Take audio', kind: 'native_track' }], clips: [] },
    selectedTrackId: 'track', disabled: false, selectedSource: source, canPlaceSource: () => true,
    errorMessage: '', statusMessage: '', crypto: { randomUUID: () => 'take-clip' }, placeFrameInput: 0,
    plannedSectionId: '', plannedTickInput: 0,
    replaceDraft: next => { placed = next; }
  });
  placementContext.placeClip();
  assert.equal(placed.clips[0].source.assetId, sourceId);
  assert.equal(placed.clips[0].source.takeId, takeId);
  assert.equal(placed.clips[0].source.sha256, 'a'.repeat(64));
});

test('completed same-Song part recordings audition with verified metadata and retain placement lineage', () => {
 const context=panel(['exactInteger','sourceReadiness','sameSong','buildSourceChoices','buildAuditionAssets'],{contentUrl:path=>`/control${path}`});
 const job={id:'performance-a',songId,revisionId:'revision-a',partId:'guitar',status:'completed',audio:{id:sourceId,sha256:'a'.repeat(64),contentType:'audio/wav',byteCount:384044,sampleRateHz:48000,sampleCount:48000}};
 const choices=context.buildSourceChoices([],[],[],[],[],[],songId,[job,{...job,id:'other',songId:'other-song'},{...job,id:'pending',status:'running'}]);
 assert.equal(choices.length,1);assert.equal(choices[0].reason,'');assert.equal(choices[0].performanceJobId,job.id);
 const audition=context.buildAuditionAssets(choices)[sourceId];assert.equal(audition.sha256,job.audio.sha256);assert.equal(audition.sampleCount,48000);assert.equal(audition.url,`/control/v1/assets/${sourceId}/content`);
 let placed;const placement=panel(['placeClip'],{arrangementDraft:{tracks:[{id:'track',name:'Guitar',kind:'native_track'}],clips:[]},selectedTrackId:'track',disabled:false,selectedSource:choices[0],canPlaceSource:()=>true,errorMessage:'',statusMessage:'',crypto:{randomUUID:()=> 'clip'},placeFrameInput:0,plannedSectionId:'',plannedTickInput:0,replaceDraft:next=>placed=next});
 placement.placeClip();assert.equal(placed.clips[0].source.performanceJobId,job.id);assert.equal(placed.clips[0].source.endSample,48000);
});

test('saved arrangement changes refresh clean drafts and fence conflicting edits',()=>{
 const old={tracks:[{id:'track'}],clips:[]},next={tracks:[{id:'track'}],clips:[{id:'new-recording'}]};
 const state=()=>({arrangementDraft:structuredClone(old),arrangementBase:structuredClone(old),arrangementConflict:false,initializedPlanRevisionId:'old',undoDraft:null,hasUndo:false,structuredClone});
 const clean=panel(['reconcileArrangementRevision'],state());clean.reconcileArrangementRevision({currentRevision:{id:'new',document:{arrangement:next}}});assert.deepEqual(JSON.parse(JSON.stringify(clean.arrangementDraft)),next);assert.equal(clean.initializedPlanRevisionId,'new');
 const dirty=panel(['reconcileArrangementRevision'],{...state(),arrangementDraft:{...old,clips:[{id:'unsaved'}]}});dirty.reconcileArrangementRevision({currentRevision:{id:'new',document:{arrangement:next}}});assert.equal(dirty.arrangementConflict,true);assert.equal(dirty.initializedPlanRevisionId,'old');assert.equal(dirty.arrangementDraft.clips[0].id,'unsaved');
 const unrelated=panel(['reconcileArrangementRevision'],{...state(),arrangementDraft:{...old,clips:[{id:'unsaved'}]}});unrelated.reconcileArrangementRevision({currentRevision:{id:'new',document:{arrangement:old}}});assert.equal(unrelated.arrangementConflict,false);assert.equal(unrelated.initializedPlanRevisionId,'new');assert.equal(unrelated.arrangementDraft.clips[0].id,'unsaved');
 assert.match(component,/onSaveArrangement\(submitted, summary, requestedRevisionId\)/);
 assert.match(component,/if \(!arrangementDraft \|\| disabled \|\| saving \|\| !isDirty \|\| arrangementConflict \|\| plan\?\.songId !== songId/);
});

test('missing or changed exact selected source blocks separation before a POST',async()=>{
 for(const patch of [{requestedEstimateSourceReady:false},{estimateTarget:{assetId:'different',sha256:'a'.repeat(64)}},{estimateTarget:{assetId:sourceId,sha256:'b'.repeat(64)}}]){
  const context=panel(['separateSelectedSource'],stemState({...patch,startStemSeparation:()=>assert.fail('unready or mismatched selected source must not dispatch')}));
  await context.separateSelectedSource();
 }
});


test('saved 50–65s region is posted exactly; prior whole job and another region do not replace it', async () => {
  const sourceRegion = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
  const calls = [];
  const context = panel(['separateSelectedSource'], stemState({ selectedStemRegion: sourceRegion,
    stemJobs: [{ sourceAssetId: sourceId, status: 'succeeded' }, { sourceAssetId: sourceId, sourceRegion: { ...sourceRegion, startSample: 0 }, status: 'succeeded' }],
    startStemSeparation: async (...args) => { calls.push(args); return { reused: false, job: { status: 'accepted' } }; }, loadStemJobs: async () => {} }));
  await context.separateSelectedSource();
  assert.equal(calls.length, 1); assert.deepEqual(JSON.parse(JSON.stringify(calls[0][3])), sourceRegion);
  assert.equal(calls[0][2], await stemSeparationKey(songId, sourceId, 'a'.repeat(64), sourceRegion));
  context.stemJobs.push({ sourceAssetId: sourceId, sourceRegion, status: 'succeeded' });
  await context.separateSelectedSource(); assert.equal(calls.length, 1);
});

test('missing/stale saved range blocks instead of falling back to full recording', async () => {
  let posts = 0;
  const context = panel(['separateSelectedSource'], stemState({ selectedStemRangeError: 'Saved selection missing',
    startStemSeparation: async () => { posts++; } }));
  await context.separateSelectedSource(); assert.equal(posts, 0);
});

test('navigation or range change during key creation cannot submit stale audio', async () => {
  let release, posts = 0;
  const region = { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 };
  const context = panel(['separateSelectedSource'], stemState({ selectedStemRegion: region,
    stemSeparationKey: () => new Promise(resolve => { release = resolve; }), startStemSeparation: async () => { posts++; } }));
  const pending = context.separateSelectedSource();
  context.selectedStemRegion = { ...region, endSample: region.endSample - 1 };
  release('exact-old-key'); await pending; assert.equal(posts, 0);
});

test('excerpt estimates cannot silently replace the complete kept recording', () => {
  const context = panel(['coherentEstimateBlocker'], { estimateDraftBlocker: () => { throw new Error('whole-recording checks must not be reached'); } });
  assert.match(context.coherentEstimateBlocker({ sourceRegion: { startSample: 2400000, endSample: 3120000, sampleRateHz: 48000 } }), /cannot replace a whole recording/);
});


test('individual excerpt uses explicit placement, stays muted and never copies parent anchors',()=>{
  const original={id:'parentclip',timelineStartFrame:9999,sectionInstanceId:'section',musicalAnchor:{tick:960}};
  const source={estimatedStem:true,key:'guitar-source',assetId:'guitar',sha256:'b'.repeat(64),sampleRateHz:44100,startSample:0,endSample:661500};
  let placed;
  const context=panel(['addIndividualEstimate','clipForSource','estimatedStemRoleLabel'],{
    canPlaceSource:()=>true,estimateDraftBlocker:()=>'',sourceForEstimate:()=>source,keptEstimateClip:()=>original,estimateAlreadyPlaced:()=>false,
    arrangementDraft:{tracks:[],clips:[original]},estimateTarget:{assetId:sourceId},placeFrameInput:2400,crypto:{randomUUID:()=> 'clip'},
    makeTrack:(_label,kind,role)=>({id:'track',kind,role}),stageEstimateDraft:next=>{placed=next;return true;},
    selectedSourceKey:'',selectedTrackId:'',stemError:'',stemMessage:''
  });
  context.addIndividualEstimate({sourceAssetId:sourceId,sourceRegion:{startSample:2400000,endSample:3120000,sampleRateHz:48000}}, {name:'guitar',assetId:'guitar',sha256:source.sha256});
  const clip=placed.clips[1];assert.equal(clip.timelineStartFrame,2400);assert.equal(clip.muted,true);
  assert.equal(clip.sectionInstanceId,undefined);assert.equal(clip.musicalAnchor,undefined);
  assert.equal(clip.source.assetId,'guitar');assert.equal(clip.source.startSample,0);assert.equal(clip.source.endSample,661500);
  assert.equal(placed.clips[0],original);assert.equal(original.muted,undefined);assert.equal(placed.tracks[0].role,'guitar');
});


test('six-stem choice submits explicit model and range despite a retained four-stem job',async()=>{
 const region={startSample:2400000,endSample:3120000,sampleRateHz:48000},calls=[];
 const state=stemState({selectedStemModelName:'htdemucs_6s',selectedStemRegion:region,stemJobs:[{sourceAssetId:sourceId,sourceRegion:region,status:'succeeded'}],startStemSeparation:async(...args)=>{calls.push(args);return {reused:false,job:{status:'accepted'}};},loadStemJobs:async()=>{}});
 const context=panel(['separateSelectedSource'],state);await context.separateSelectedSource();
 assert.equal(calls.length,1);assert.equal(calls[0][4],'htdemucs_6s');assert.deepEqual(JSON.parse(JSON.stringify(calls[0][3])),region);
 assert.equal(calls[0][2],await stemSeparationKey(songId,sourceId,'a'.repeat(64),region,'htdemucs_6s'));
 context.selectedStemCapability={available:false};await context.separateSelectedSource();assert.equal(calls.length,1);
});

test('model choice changing during stable-key creation prevents stale dispatch',async()=>{
 let release,posts=0;const context=panel(['separateSelectedSource'],stemState({selectedStemModelName:'htdemucs_6s',stemSeparationKey:()=>new Promise(resolve=>release=resolve),startStemSeparation:async()=>posts++}));
 const pending=context.separateSelectedSource();context.selectedStemModelName=undefined;release('six-key');await pending;assert.equal(posts,0);
});

test('actual client request omits legacy options and sends explicit six model plus exact region',async()=>{
 const api=await readFile(new URL('../src/lib/control-api.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('control-api.ts',api,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=tree.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>item.name.getText(tree)==='startStemSeparation'));
 assert.ok(declaration);const text=declaration.getText(tree).replace(/^export\s+/,'');
 const compiled=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const calls=[],context=vm.createContext({request:(url,init)=>{calls.push({url,init});return {};}});
 vm.runInContext(`${compiled}\nglobalThis.invoke=startStemSeparation;`,context);
 await context.invoke(songId,sourceId,'old-key');assert.deepEqual(JSON.parse(calls[0].init.body),{sourceAssetId:sourceId});
 const region={startSample:2400000,endSample:3120000,sampleRateHz:48000};
 await context.invoke(songId,sourceId,'six-key',region,'htdemucs_6s');
 assert.deepEqual(JSON.parse(calls[1].init.body),{sourceAssetId:sourceId,sourceRegion:region,modelName:'htdemucs_6s'});
 assert.equal(calls[1].init.headers['Idempotency-Key'],'six-key');assert.equal(calls[1].init.method,'POST');
});

test('whole six-stem group requires all six exact roles and stages six tracks, not a four-role subset',()=>{
 const names=['drums','bass','other','vocals','guitar','piano'];
 const original={id:'original-clip',trackId:'original-track',timelineStartFrame:2400,source:{sampleRateHz:48000,startSample:0,endSample:48000},playbackRate:1};
 const originalTrack={id:'original-track',kind:'mix',gainDb:0,pan:0,solo:false};
 const stems=names.map((name,index)=>({name,estimated:true,assetId:`asset-${index}`,sha256:'b'.repeat(64),sampleRateHz:44100,sampleCount:44100}));
 const receipt={estimated:true,family:'htdemucs_6stems',modelName:'htdemucs_6s',songId,jobId:'six-job',sourceAssetId:sourceId,sourceSha256:'a'.repeat(64),
  separationManifest:{complete:true,category:'estimated_separated_source',alignment:{policy:'shared_normalized_source_frame_zero',sourceStartFrame:0,destinationStartFrame:0,allOutputFramesEqual:true,noTrimOrPad:true,sampleRateHz:44100,sampleCount:44100}},
  processing:{originalSampleRateHz:48000},assetManifest:stems.map(stem=>({...stem}))};
 const job={id:'six-job',songId,modelName:'htdemucs_6s',status:'succeeded',sourceAssetId:sourceId,sourceSha256:'a'.repeat(64),stems,receipt};
 const context=panel(['coherentEstimateBlocker','sameSong','exactInteger'],{estimateDraftBlocker:()=>'',keptEstimateClip:()=>original,arrangementDraft:{tracks:[originalTrack],clips:[original]},stemSources:[{asset:{id:sourceId,sha256:'a'.repeat(64)},decodeSampleRateHz:48000,sampleCount:48000}],clipPropertyLocked:()=>false,stemJobRoles,songId,sourceForEstimate:()=>({}),estimateAlreadyPlaced:()=>false,frameAtSample:(count,output,input)=>Math.round(count*output/input)});
 assert.equal(context.coherentEstimateBlocker(job),'');
 assert.match(context.coherentEstimateBlocker({...job,stems:stems.slice(0,4)}),/model-specific/);
 assert.match(context.coherentEstimateBlocker({...job,modelName:undefined}),/model-specific/);
 let staged;const place=panel(['useEditableEstimates','clipForSource','estimatedStemRoleLabel'],{coherentEstimateBlocker:()=>'',arrangementDraft:{tracks:[originalTrack],clips:[original]},keptEstimateClip:()=>original,stemJobRoles,structuredClone,
  sourceForEstimate:(_job,stem)=>({estimatedStem:true,assetId:stem.assetId,sha256:stem.sha256,sampleRateHz:44100,startSample:0,endSample:44100}),
  makeTrack:(_label,kind,role)=>({id:`track-${role}`,kind,role}),canPlaceSource:()=>true,crypto:{randomUUID:()=>crypto.randomUUID()},stageEstimateDraft:next=>staged=next});
 place.useEditableEstimates(job);assert.equal(staged.tracks.length,7);assert.equal(staged.clips.length,7);assert.equal(staged.clips[0].muted,true);assert.equal(original.muted,undefined);
 assert.deepEqual(staged.tracks.slice(1).map(track=>track.role),names);assert.ok(staged.clips.slice(1).every(clip=>clip.timelineStartFrame===2400));
});
