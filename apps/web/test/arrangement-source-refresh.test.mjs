import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { compile, parse } from 'svelte/compiler';

const names = ['ArrangementPanel', 'DurableAudioWorkbench', 'SongWorkspace', 'HumanSongSurface', 'ReviewedPlan'];
const sources = Object.fromEntries(await Promise.all(names.map(async name => [name, await readFile(new URL(`../src/lib/workspace/${name}.svelte`, import.meta.url), 'utf8')])));
const ast = Object.fromEntries(names.map(name => [name, ts.createSourceFile(`${name}.ts`, sources[name].match(/<script lang="ts">([\s\S]*?)<\/script>/)[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)]));
function run(code, context) {
  vm.runInContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, context);
}
function component(name, functions, state) {
  const context = vm.createContext({AbortController,renderObservation:null, structuredClone, ...state });
  run(functions.map(fn => {
    const node = ast[name].statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === fn);
    assert.ok(node, `${name}.${fn} exists`);
    return node.getText(ast[name]);
  }).join('\n'), context);
  return context;
}
function reactive(name, predicate, context) {
  const node = ast[name].statements.find(node => ts.isLabeledStatement(node) && predicate(node.getText(ast[name])));
  assert.ok(node, `${name} reactive handler exists`);
  run(node.statement.getText(ast[name]), context);
}
function destroy(name, context) {
  const node = ast[name].statements.find(node => ts.isExpressionStatement(node)
    && ts.isCallExpression(node.expression) && node.expression.expression.getText(ast[name]) === 'onDestroy');
  assert.ok(node, `${name} registers teardown`);
  run(`(${node.expression.arguments[0].getText(ast[name])})();`, context);
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const songId = 'song-a';
const file = { name: 'exact.wav', type: 'audio/wav' };
const source = (id = 'asset-a') => ({ songId, asset: { id, sha256: 'a'.repeat(64), contentType: 'audio/wav', byteCount: 96044, sampleRateHz: 48000 }, fileName: 'Exact original.wav', role: 'source', decodeSampleRateHz: 48000, sampleCount: 48000 });
const region = { id: 'region-a', songId, sourceAssetId: 'asset-a', startSample: 1200, endSample: 4800, sampleRateHz: 48000, label: 'Exact loop', intent: 'literal_sample', sampleType: 'loop', tempoBpm: 92.5, musicalKey: 'D minor', flipSets: [] };
const catalogFunctions = ['loadSourceCatalog', 'exactInteger', 'sourceReadiness', 'sameSong', 'estimatedStemRoleLabel', 'literalSampleMetadataLabel', 'addSavedRegionChoices', 'buildSourceChoices', 'canPlaceSource'];
function catalog(state = {}) {
  return component('ArrangementPanel', catalogFunctions, {
    songId, loadedSongId: songId, sourceCatalogRequestId: 0, stemJobsRequestId: 0, stopStemPoll: () => {}, loading: false, loadErrors: [], workbench: { assets: [], regions: [] }, previewSets: [],
    plan: null, arrangementDraft: { tracks: [{ id: 'unsaved-lane' }], clips: [{ source: { assetId: 'retained', startSample: 10, endSample: 20 } }] },
    undoDraft: { tracks: [], clips: [] }, hasUndo: true, selectedTrackId: 'unsaved-lane', initializedPlanRevisionId: 'unchanged',
    sourceRefreshToken: 0, lastSourceRefreshToken: 0,
    errorText: cause => cause.message, listPartPerformances: async () => ({performances:[]}), partPerformances: [], listPreviewSets: async () => ({ previewSets: [] }), getAudioWorkbench: async () => ({ assets: [], regions: [] }), ...state
  });
}
function workbench(state = {}, functions = ['isCurrentMutation', 'uploadFiles', 'saveRegion', 'generateFlips', 'decideFlip']) {
  return component('DurableAudioWorkbench', functions, {
    songId, mutationSequence: 0, loadSequence: 0, busy: '', errorMessage: '', statusMessage: '', selectedSource: source(), selectedSourceKey: 'source:asset-a:',
    selectedRegion: null, selectedRegionId: region.id, activeFlipSet: { id: 'flip-set-a' }, selectedFlipSetId: '', selectedCandidateSlot: '',
    regionDirty: false, regionIntent: 'flip', canSaveRegion: true, filePicker: { value: 'chosen' },
    savePayload: () => ({ ...region }), refresh: async () => {}, onContextSelection: () => {}, onSourceCatalogChanged: () => {}, errorText: cause => cause.message,
    uploadAudioSource: async () => ({ asset: source() }), createAudioRegion: async () => ({ region }), updateAudioRegion: async () => ({ region }),
    createAudioFlipSet: async () => ({ flipSet: { id: 'flip-set-a', algorithmVersion: 'local-dsp' } }), decideAudioFlipSet: async () => ({}), ...state
  });
}
function connected() {
  let saved = { assets: [], regions: [] }, catalogReads = 0;
  const arrange = catalog({ getAudioWorkbench: async () => { catalogReads++; return structuredClone(saved); } });
  const pending = [];
  const load = arrange.loadSourceCatalog;
  arrange.loadSourceCatalog = (...args) => { const promise = load(...args); pending.push(promise); return promise; };
  const parent = component('SongWorkspace', ['handleSourceCatalogChanged'], { openedSong: { id: songId }, arrangementSourceRefreshToken: 0 });
  const notify = owner => {
    parent.handleSourceCatalogChanged(owner);
    arrange.sourceRefreshToken = parent.arrangementSourceRefreshToken;
    reactive('ArrangementPanel', text => text.includes('sourceRefreshToken !== lastSourceRefreshToken'), arrange);
  };
  return { arrange, parent, notify, setSaved: value => { saved = structuredClone(value); }, reads: () => catalogReads,
    flush: () => Promise.all(pending), choices: () => arrange.buildSourceChoices(arrange.workbench.assets, arrange.workbench.regions, [], arrange.previewSets, [], [], arrange.songId) };
}

test('every mounted audio intake route wires one owner-scoped invalidation callback', () => {
  for (const name of names) assert.doesNotThrow(() => compile(sources[name], { filename: `${name}.svelte`, generate: false }));
  const intake = [];
  const visit = node => { if (!node || typeof node !== 'object') return; if (node.type === 'InlineComponent' && node.attributes.some(a => a.name === 'onSourceCatalogChanged' && a.value?.[0]?.expression?.name === 'handleSourceCatalogChanged')) intake.push(node.name); for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value); };
  visit(parse(sources.SongWorkspace).html);
  assert.deepEqual(intake.sort(), ['DurableAudioWorkbench', 'HumanSongSurface', 'ReviewedPlan', 'ReviewedPlan'], 'legacy workbench, ordinary surface, full review and embedded compact review retain owner-scoped invalidation');
  assert.match(sources.HumanSongSurface, /<DurableAudioWorkbench[\s\S]*?\{onSourceCatalogChanged\}/);
  assert.match(sources.HumanSongSurface, /<ArrangementPanel[\s\S]*?\{sourceRefreshToken\}/);
  assert.match(sources.SongWorkspace, /handleSourceCatalogChanged\(songId\)/, 'Take handoff shares the owner guard');
  assert.equal((sources.SongWorkspace.match(/arrangementSourceRefreshToken\+\+/g) || []).length, 1);
  assert.match(sources.ArrangementPanel, /if \(active && !arrangementViewWasActive\)[\s\S]*?loadSourceCatalog\(songId\)/, 'return from Preview reads newly completed outputs');
  assert.match(sources.ArrangementPanel, /onDestroy\(\(\) => \{ stopStemPoll\(\); sourceCatalogRequestId\+\+/);
});

test('successful upload flows through parent token into eligible catalog without replacing the Plan, draft, Undo or selected lane', async () => {
  const bridge = connected();
  const draft = bridge.arrange.arrangementDraft, undo = bridge.arrange.undoDraft;
  const ui = workbench({ onSourceCatalogChanged: bridge.notify, uploadAudioSource: async (owner, input) => {
    assert.equal(owner, songId); assert.equal(input, file, 'the original File is transmitted unchanged');
    bridge.setSaved({ assets: [source()], regions: [] }); return { asset: source() };
  } });
  await ui.uploadFiles([file]); await bridge.flush();
  assert.equal(bridge.parent.arrangementSourceRefreshToken, 1); assert.equal(bridge.reads(), 1);
  const choice = bridge.choices().find(item => item.key === 'source:asset-a');
  assert.ok(bridge.arrange.canPlaceSource(choice));
  assert.equal(choice.assetId, 'asset-a'); assert.equal(choice.sha256, 'a'.repeat(64)); assert.equal(choice.endSample, 48000);
  assert.equal(bridge.arrange.arrangementDraft, draft); assert.equal(bridge.arrange.undoDraft, undo);
  assert.equal(bridge.arrange.selectedTrackId, 'unsaved-lane'); assert.equal(bridge.arrange.hasUndo, true);
  assert.equal(bridge.arrange.initializedPlanRevisionId, 'unchanged'); assert.equal(bridge.arrange.plan, null, 'no Song/Plan reload was needed');
});

for (const updating of [false, true]) test(`${updating ? 'editing' : 'creating'} a sample refreshes exact source range and metadata`, async () => {
  const bridge = connected();
  const expected = { ...region, ...(updating ? { label: 'Edited phrase', startSample: 2400, sampleType: 'one_shot', tempoBpm: 120 } : {}) };
  const persist = async (owner, ...args) => { assert.equal(owner, songId); if (updating) assert.equal(args[0], region.id); bridge.setSaved({ assets: [source()], regions: [expected] }); return { region: expected }; };
  const ui = workbench({ selectedRegion: updating ? region : null, onSourceCatalogChanged: bridge.notify, createAudioRegion: persist, updateAudioRegion: persist });
  await ui.saveRegion(); await bridge.flush();
  const choice = bridge.choices().find(item => item.audioRegionId === region.id);
  assert.ok(bridge.arrange.canPlaceSource(choice)); assert.equal(choice.assetId, expected.sourceAssetId);
  for (const key of ['startSample', 'endSample', 'sampleRateHz', 'sampleType', 'tempoBpm', 'musicalKey']) assert.equal(choice[key], expected[key]);
  assert.equal(bridge.parent.arrangementSourceRefreshToken, 1);
});

test('Flip generation exposes candidate lineage immediately and keep refreshes again; closest alone does not invalidate', async () => {
  const bridge = connected(), candidate = { id: 'candidate-a', slot: 'A', asset: { ...source('derived-a').asset, decodedSampleCount: 3600 } };
  const flipRegion = { ...region, intent: 'flip', flipSets: [{ id: 'flip-set-a', candidates: [candidate] }] };
  const ui = workbench({ selectedRegion: flipRegion, onSourceCatalogChanged: bridge.notify, createAudioFlipSet: async () => {
    bridge.setSaved({ assets: [source()], regions: [flipRegion] }); return { flipSet: { id: 'flip-set-a', algorithmVersion: 'local-dsp' } };
  } });
  await ui.generateFlips(); await bridge.flush();
  const choice = bridge.choices().find(item => item.flipCandidateId === candidate.id);
  assert.ok(bridge.arrange.canPlaceSource(choice)); assert.equal(choice.assetId, 'derived-a'); assert.equal(choice.audioRegionId, region.id);
  assert.deepEqual([...choice.lineage], ['Flip candidate candidate-a', 'Region region-a', 'Source asset-a', 'Slot A']);
  await ui.decideFlip('A'); assert.equal(bridge.parent.arrangementSourceRefreshToken, 1);
  await ui.decideFlip('A', true); await bridge.flush(); assert.equal(bridge.parent.arrangementSourceRefreshToken, 2);
});

for (const operation of ['uploadFiles', 'saveRegion', 'generateFlips', 'decideFlip']) test(`failed ${operation} emits no invalidation`, async () => {
  let notifications = 0;
  const fail = async () => { throw new Error('persist rejected'); };
  const ui = workbench({ selectedRegion: region, onSourceCatalogChanged: () => notifications++, uploadAudioSource: fail, updateAudioRegion: fail, createAudioFlipSet: fail, decideAudioFlipSet: fail });
  await ui[operation](...(operation === 'uploadFiles' ? [[file]] : operation === 'decideFlip' ? ['A', true] : []));
  assert.equal(notifications, 0); assert.match(ui.errorMessage, /persist rejected/); assert.equal(ui.busy, '');
});

test('partial upload batch invalidates each persisted source before a later upload failure', async () => {
  let uploads = 0, notifications = 0;
  const ui = workbench({ onSourceCatalogChanged: () => notifications++, uploadAudioSource: async () => {
    if (++uploads === 3) throw new Error('third failed');
    assert.equal(notifications, uploads - 1); return { asset: source(`asset-${uploads}`) };
  } });
  await ui.uploadFiles([file, file, file]);
  assert.equal(notifications, 2); assert.match(ui.errorMessage, /third failed/);
});

test('a failed follow-up workbench read cannot suppress already persisted source notification', async () => {
  const events = [];
  const ui = workbench({ onSourceCatalogChanged: owner => events.push(owner), refresh: async () => { events.push('read'); throw new Error('read failed'); } });
  await ui.saveRegion();
  assert.deepEqual(events, [songId, 'read']); assert.match(ui.errorMessage, /read failed/);
});

test('late upload retains original owner, cannot select another Song, and stops remaining batch', async () => {
  const bridge = connected(), response = deferred(), owners = [], selected = [];
  const ui = workbench({ onSourceCatalogChanged: owner => { owners.push(owner); bridge.notify(owner); }, onContextSelection: item => selected.push(item), uploadAudioSource: () => response.promise });
  const upload = ui.uploadFiles([file, file]);
  ui.songId = 'song-b'; ui.mutationSequence++; ui.busy = 'New Song action'; ui.statusMessage = 'New Song';
  bridge.parent.openedSong = { id: 'song-b' };
  response.resolve({ asset: source() }); await upload;
  assert.deepEqual(owners, [songId]); assert.equal(bridge.parent.arrangementSourceRefreshToken, 0); assert.equal(selected.length, 0);
  assert.equal(ui.busy, 'New Song action'); assert.equal(ui.statusMessage, 'New Song');
});

test('closing a workbench still invalidates its persisted source, but cancels old UI work and the remaining batch', async () => {
  const bridge = connected(), response = deferred(); let uploads = 0, refreshes = 0, stops = 0;
  const ui = workbench({ previewTransport: { stop: () => stops++ }, onSourceCatalogChanged: bridge.notify, refresh: async () => refreshes++, uploadAudioSource: () => { uploads++; return response.promise; } });
  const upload = ui.uploadFiles([file, file]);
  destroy('DurableAudioWorkbench', ui);
  assert.equal(stops, 1, 'closing stops source playback before the pending upload resolves');
  response.resolve({ asset: source() }); await upload; await bridge.flush();
  assert.equal(uploads, 1); assert.equal(refreshes, 0); assert.equal(bridge.parent.arrangementSourceRefreshToken, 1);
});

for (const staleFails of [false, true]) test(`latest catalog request wins over older same-Song ${staleFails ? 'failure' : 'success'}`, async () => {
  const old = deferred(), fresh = deferred(); let reads = 0;
  const ui = catalog({ getAudioWorkbench: () => ++reads === 1 ? old.promise : fresh.promise });
  const first = ui.loadSourceCatalog(songId), second = ui.loadSourceCatalog(songId);
  fresh.resolve({ assets: [source('new')], regions: [] }); await second;
  if (staleFails) old.reject(new Error('stale read failed')); else old.resolve({ assets: [source('old')], regions: [] });
  await first;
  assert.equal(ui.workbench.assets[0].asset.id, 'new'); assert.deepEqual([...ui.loadErrors], []); assert.equal(ui.loading, false);
});

test('an older read cannot clear loading or errors while the newest read is pending', async () => {
  const old = deferred(), fresh = deferred(); let reads = 0;
  const ui = catalog({ getAudioWorkbench: () => ++reads === 1 ? old.promise : fresh.promise });
  const first = ui.loadSourceCatalog(songId), second = ui.loadSourceCatalog(songId);
  old.reject(new Error('obsolete')); await first; assert.equal(ui.loading, true); assert.deepEqual([...ui.loadErrors], []);
  fresh.reject(new Error('current')); await second; assert.equal(ui.loading, false); assert.match(ui.loadErrors[0], /current/);
});

test('A → B → A reads and a closed panel cannot apply obsolete catalog responses', async () => {
  const oldA = deferred(), oldB = deferred(); let reads = 0;
  const ui = catalog({ getAudioWorkbench: () => ++reads === 1 ? oldA.promise : reads === 2 ? oldB.promise : Promise.resolve({ assets: [source('current-a')], regions: [] }) });
  const first = ui.loadSourceCatalog(songId);
  ui.songId = ui.loadedSongId = 'song-b'; const second = ui.loadSourceCatalog('song-b');
  ui.songId = ui.loadedSongId = songId; await ui.loadSourceCatalog(songId);
  oldB.resolve({ assets: [source('stale-b')], regions: [] }); oldA.resolve({ assets: [source('stale-a')], regions: [] });
  await Promise.all([first, second]); assert.equal(ui.workbench.assets[0].asset.id, 'current-a');
  const closing = deferred(); ui.getAudioWorkbench = () => closing.promise; const last = ui.loadSourceCatalog(songId); destroy('ArrangementPanel', ui);
  closing.resolve({ assets: [source('after-close')], regions: [] }); await last; assert.equal(ui.workbench.assets[0].asset.id, 'current-a');
});

test('stem completion uses the same catalog guard as source mutation refreshes', async () => {
  const ui = component('ArrangementPanel', ['loadStemJobs'], { songId, stemJobsRequestId: 0, stemJobsState: 'ready', stemJobs: [], stemJobsError: '',
    listStemSeparationJobs: async () => ({ jobs: [{ id: 'stem-job', status: 'succeeded' }] }), errorText: cause => cause.message,
    scheduleStemPoll: () => {}, stopStemPoll: () => {} });
  const owners = []; ui.loadSourceCatalog = async owner => owners.push(owner);
  await ui.loadStemJobs(songId); assert.deepEqual(owners, [songId]); assert.equal(ui.stemJobsState, 'ready');
});

test('ReviewedPlan audio upload invalidates immediately; saved reference range remains reference-only', async () => {
  const events = [], ui = component('ReviewedPlan', ['addFile', 'saveAudioReference'], {
    songId, mounted: true, audioPending: null, audioStart: 0, audioEnd: 0, audioObservations: '', referenceRole: 'general', notice: '',
    act: async (_label, action) => action(), uploadAudioSource: async () => ({ asset: source() }), onSourceCatalogChanged: owner => events.push(owner), addMusicReference: async () => ({})
  });
  await ui.addFile(file); assert.deepEqual(events, [songId]); assert.equal(ui.audioPending.asset.id, 'asset-a');
  await ui.saveAudioReference(); assert.deepEqual(events, [songId]); assert.equal(ui.audioPending, null);
  ui.uploadAudioSource = async () => { throw new Error('rejected'); };
  await assert.rejects(ui.addFile(file), /rejected/); assert.deepEqual(events, [songId]);
  ui.mounted = false; ui.uploadAudioSource = async () => ({ asset: source('late') });
  await ui.addFile(file); assert.deepEqual(events, [songId, songId]); assert.equal(ui.audioPending, null);
});

test('late ReviewedPlan upload notifies its owner but the real action wrapper does not reconcile after unmount', async () => {
  const response = deferred(), events = []; let refreshes = 0;
  const ui = component('ReviewedPlan', ['act', 'addFile'], { songId, mounted: true, externalBusy: false, busy: '', citationRepairWorking: false, initialPlanPending: false, productionWorking: false,protectionWorking: false,listeningWorking: false, transcriptionWorking: false, transcriptionDirty: false, error: '', notice: '', audioPending: null,
    uploadAudioSource: () => response.promise, onSourceCatalogChanged: owner => events.push(owner), refresh: async () => refreshes++ });
  const action = ui.addFile(file); ui.mounted = false;
  response.resolve({ asset: source() }); await action;
  assert.deepEqual(events, [songId]); assert.equal(refreshes, 0); assert.equal(ui.audioPending, null);
});

test('an in-flight ReviewedPlan reconciliation cannot call onSaved after unmount', async () => {
  const response = deferred(); let saves = 0, planReads = 0;
  const ui = component('ReviewedPlan', ['refresh'], { songId, mounted: true, refreshing: false, refreshQueued: false, refreshPromise: null,
    refreshContextEpoch: 0, refreshContextSongId: '', refreshContextRevision: '', refreshContextPlan: null,
    plan: { currentRevision: { id: 'current-revision' } }, listMusicReferences: async () => ({ references: [] }), readPlanReview: () => response.promise,
    listCompositionRuns: async () => ({ runs: [] }), getCoproducerHistory: async () => ({ messages: [], proposals: [] }),
    getSongPlan: async () => { planReads++; return { plan: {} }; }, onSaved: () => saves++, error: '' });
  reactive('ReviewedPlan', text => text.includes('songId!==refreshContextSongId'), ui);
  assert.equal(ui.refreshContextEpoch, 1);
  const read = ui.refresh(); ui.mounted = false; response.resolve({ baseRevisionId: 'older-revision' }); await read;
  assert.equal(saves, 0); assert.equal(planReads, 0);
});

for (const returnToOwner of [false, true]) test(`late Take registration invalidates only its current owner (${returnToOwner ? 'A → B → A' : 'A → B'}) without navigating`, async () => {
  const response = deferred();
  const ui = component('SongWorkspace', ['handleSourceCatalogChanged', 'prepareTakeForArrange'], {
    openedSong: { id: songId }, arrangementSourceRefreshToken: 0, takeSourceRequestId: 0, registeringTakeSourceId: '', takeSourceError: '', takeSourceNotice: '',
    arrangementRequestedTakeId: '', arrangementRequestedPreviewCandidateId: '', arrangementPanelVisited: false, activeLens: 'discuss', showLegacyTools: false,
    addTakeAudioSource: () => response.promise, errorText: cause => cause.message
  });
  const registration = ui.prepareTakeForArrange({ id: 'take-a', name: 'Saved original Take' }, 'candidate-a');
  ui.openedSong = { id: 'song-b' }; ui.takeSourceRequestId++;
  if (returnToOwner) ui.openedSong = { id: songId };
  ui.arrangementRequestedTakeId = 'new-selection'; ui.registeringTakeSourceId = 'new-request';
  response.resolve({ reused: false, source: { sampleCount: 48000, decodeSampleRateHz: 48000 } }); await registration;
  assert.equal(ui.arrangementSourceRefreshToken, returnToOwner ? 1 : 0);
  assert.equal(ui.arrangementRequestedTakeId, 'new-selection'); assert.equal(ui.registeringTakeSourceId, 'new-request');
  assert.equal(ui.activeLens, 'discuss'); assert.equal(ui.arrangementPanelVisited, false); assert.equal(ui.takeSourceNotice, '');
});

 test('external producer work blocks ReviewedPlan source uploads before mutation', async () => {
 const ui=component('ReviewedPlan',['act','addFile'],{songId,mounted:true,externalBusy:true,uploadAudioSource:()=>assert.fail('busy upload must not start')});
 await ui.addFile(file);
 });
