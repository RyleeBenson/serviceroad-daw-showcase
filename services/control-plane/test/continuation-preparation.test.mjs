import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { continuationFixture } from './fixtures/continuation-fixture.mjs';
import { HttpError, stableUuid, stableJson, sha256Hex } from '../src/domain.mjs';
import { createProductionStageStore } from '../src/production-stage-store.mjs';
import { readConversationContinuationPreparation, startConversationContinuationPreparation } from '../src/continuation-preparation.mjs';
import { resolveContinuationAdmission, dispatchContinuationRoute } from '../src/continuation-api.mjs';
import { createContinuationJobStore } from '../src/continuation-job-store.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { syntheticContinuationRuntime } from './fixtures/continuation-runtime.mjs';
import { validateRegionInput } from '../src/audio-api.mjs';
const hash = value => sha256Hex(stableJson(value));
async function fixture(t) {
  const f = continuationFixture(), root = await mkdtemp(path.join(tmpdir(), 'continuation-preparation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createProductionStageStore({ production: false, rootDirectory: root, namespace: 'continuation-source-preparation' });
  const revision = { id: stableUuid('prep-revision'), document: { arrangement: { clips: [] } } };
  const action = { id: stableUuid('prep-action'), songId: f.job.songId, baseRevisionId: revision.id, sourceDocumentSha256: hash(revision.document),
    timelineStartSeconds: 24, input: { type: 'continuation', preparation: true, sourceAssetId: f.source.assetId,
      expectedSourceSha256: f.source.sha256, raw: { style: f.request.style, durationSeconds: 4 }, idempotencyKey: 'continuation-prep-key',
      ownerRequest: { message: 'Continue this recording', baseRevisionId: revision.id } } };
  const source = { assetId: f.source.assetId, sha256: f.source.sha256, startSample: f.source.region.startSample,
    endSample: f.source.region.endSample, sampleRateHz: f.source.region.sampleRateHz, takeId: null };
  const state = { requestId: f.request.transcriptionRequestId, referenceId: f.reference.id, referenceContentHash: f.reference.contentHash,
    source, stage: 'ready', status: 'ready', attachedReferenceId: f.reference.id };
  const asset = { id: f.source.assetId, sha256: f.source.sha256, byteCount: f.source.byteCount, channels: 2 };
  const deps = { store, getSongPlan: async () => ({ currentRevision: revision }), getSong: async () => ({ id: f.job.songId, projectId: f.job.projectId }),
    getAsset: async () => asset, getSongAudioSource: async () => ({ asset, decodeSampleRateHz: f.source.region.sampleRateHz, sampleCount: f.source.decodedSampleCount }),
    listMusicReferences: async () => [f.reference], readTranscriptionAttempt: async () => f.attempt,
    advanceConversationSourcePreparation: async (input, callbacks) => { await callbacks.persistState(state); return { status: 'ready', state, reference: f.reference, currentRevision: revision }; } };
  return { ...f, root, store, revision, action, state, deps };
}
async function settled(f) {
  for (let n = 0; n < 100; n++) {
    const result = await readConversationContinuationPreparation(f.action, f.deps);
    if (result.status !== 'running' && (await f.store.readVersioned(f.action.songId, f.action.id))?.value.result) return result;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.fail('Preparation did not settle');
}
test('selected recording prepares actual retained source transcription and publishes callable exact native body', async t => {
  const f = await fixture(t), before = hash(f.action);
  assert.equal((await startConversationContinuationPreparation(f.action, f.deps)).status, 'running');
  const result = await settled(f);
  assert.equal(result.status, 'prepared'); assert.equal(result.stage, 'continuation_ready');
  assert.equal(result.compiledAction.input.preparation, false);
  assert.equal(result.compiledAction.input.body.mode, 'continue_recording');
  assert.deepEqual(result.compiledAction.input.body.sourceRegion, f.source.region);
  assert.equal(result.compiledAction.input.body.transcriptionRequestId, f.request.transcriptionRequestId);
  assert.equal(result.compiledAction.timelineStartSeconds, 24); assert.equal(hash(f.action), before);
  assert.equal(result.compiledAction.input.idempotencyKey, f.action.input.idempotencyKey);
  assert.deepEqual(result.compiledAction.input.ownerRequest, f.action.input.ownerRequest);
  const again = await startConversationContinuationPreparation(f.action, { ...f.deps, advanceConversationSourcePreparation: () => assert.fail('Repeated preparation') });
  assert.deepEqual(again, result);
});
test('source attachment revision is returned for authenticated parent adoption, never silently rebased', async t => {
  const f = await fixture(t); f.action.audioPlanParentId = stableUuid('parent-plan'); const transition = { purpose: 'source_transcription_attachment', beforeRevisionId: f.revision.id,
    afterRevisionId: stableUuid('after-source'), onlySourceEvidenceRebound: true, recordingsChanged: false };
  f.deps.advanceConversationSourcePreparation = async (input, callbacks) => {
    const state = { ...f.state, attachment: { beforeRevisionId: f.revision.id } }; await callbacks.persistState(state);
    return { status: 'ready', state, reference: f.reference, currentRevision: { id: transition.afterRevisionId, document: {} }, revisionTransition: transition };
  };
  f.deps.readConversationSourceAttachment = async () => ({ state: f.state, reference: f.reference, revisionTransition: transition, transcriptionRequestId: f.state.requestId });
  await startConversationContinuationPreparation(f.action, f.deps); const result = await settled(f);
  assert.equal(result.stage, 'source_evidence_saved'); assert.deepEqual(result.revisionTransition, transition);
  assert.equal(result.compiledAction, undefined); assert.equal(result.transcriptionRequestId, f.state.requestId);
  assert.equal(f.action.baseRevisionId, f.revision.id);
});
test('concurrent preparation admits one CAS owner and never runs duplicate transcription work', async t => {
  const f = await fixture(t); let calls = 0;
  const advance = f.deps.advanceConversationSourcePreparation;
  f.deps.advanceConversationSourcePreparation = async (...args) => { calls++; return advance(...args); };
  await Promise.all([startConversationContinuationPreparation(f.action, f.deps), startConversationContinuationPreparation(f.action, f.deps)]);
  await settled(f); assert.equal(calls, 1);
});
test('changed action or unrelated Song revision cannot inherit prepared source authority', async t => {
  const f = await fixture(t); await startConversationContinuationPreparation(f.action, f.deps); await settled(f);
  await assert.rejects(readConversationContinuationPreparation({ ...f.action, timelineStartSeconds: 1, input: { ...f.action.input, expectedSourceSha256: 'f'.repeat(64) } }, f.deps), error => error.code === 'continuation_preparation_changed');
  await assert.rejects(readConversationContinuationPreparation({ ...f.action, timelineStartSeconds: 1 }, f.deps), error => error.code === 'continuation_preparation_changed');
  const g = await fixture(t); g.deps.advanceConversationSourcePreparation = async () => ({ status: 'ready', state: g.state, reference: g.reference,
    currentRevision: { id: stableUuid('unrelated-edit'), document: { replaced: true } } });
  await startConversationContinuationPreparation(g.action, g.deps); const result = await settled(g);
  assert.equal(result.status, 'blocked'); assert.equal(result.compiledAction, undefined); assert.equal(result.error.code, 'continuation_preparation_changed');
});
test('durable restart reconnects only the original transcription attempt', async t => {
  const f = await fixture(t), action = f.action;
  const bindingSha256 = hash(action);
  const prep = {...f.state,stage:'transcribing',status:'pending'};
  await f.store.compareAndSwap(action.songId,action.id,null,{schemaVersion:1,songId:action.songId,actionId:action.id,bindingSha256,ownerId:'old-process',ownerLeaseUntil:0,
    deadline:new Date(Date.now()+60000).toISOString(),preparation:prep,preparationSha256:hash(prep),result:null});
  const advance=f.deps.advanceConversationSourcePreparation;
  f.deps.advanceConversationSourcePreparation=async(input,callbacks)=>{assert.equal(input.observationOnly,true);assert.equal(input.state.requestId,f.state.requestId);return advance(input,callbacks);};
  await startConversationContinuationPreparation(action,f.deps);assert.equal((await settled(f)).stage,'continuation_ready');
});
test('real admission compiler binds exact source, provider response and same-key durable native job', async t => {
  const f = await fixture(t), jobs = createContinuationJobs({ enabled:true,store:createContinuationJobStore({production:false,rootDirectory:path.join(f.root,'native-jobs')}) });
  await jobs.reportWorker({workerId:'fixture-worker',ready:true,runtime:syntheticContinuationRuntime()});
  const deps={...f.deps,jobs}, route={method:'POST',pathname:`/v1/songs/${f.job.songId}/continuation-jobs`,body:f.request,idempotencyKey:'real-admission-key',identity:{subject:'fixture-owner'}};
  const first=await dispatchContinuationRoute(route,deps);assert.equal(first.status,202);
  const claim=await jobs.claim('fixture-worker');assert.deepEqual(claim.conditioning,f.conditioning);assert.deepEqual(claim.source,f.source);assert.equal(claim.dispatchAttempted,false);
  assert.equal((await dispatchContinuationRoute(route,{...deps,listMusicReferences:()=>assert.fail('Same-key recompiled')})).status,200);
  await assert.rejects(resolveContinuationAdmission(f.job.songId,f.request,{...deps,getSongAudioSource:async()=>null}),/not registered/);
  await assert.rejects(resolveContinuationAdmission(f.job.songId,f.request,{...deps,readTranscriptionAttempt:async()=>({...f.attempt,status:'outcome_unknown'})}),/authenticated completed/);
});
test('Simple action adopts only a verified source attachment while retaining its original request and placement', async t => {
  const f=await fixture(t), before={id:f.revision.id,document:{arrangement:{schemaVersion:1,renderSampleRateHz:48000,tracks:[],clips:[]}}};
  const after={id:stableUuid('direct-after'),parentRevisionId:before.id,document:structuredClone(before.document)};
  f.action.sourceDocumentSha256=hash(before.document);f.action.source={songId:f.action.songId,...f.state.source};
  f.action.continuationPlacement={status:'anchor_required'};
  const transition={purpose:'source_transcription_attachment',beforeRevisionId:before.id,afterRevisionId:after.id,
    beforeDocumentHash:hash(before.document),afterDocumentHash:hash(after.document),source:structuredClone(f.state.source),
    previousReferenceId:f.reference.id,referenceId:f.reference.id,referenceContentHash:f.reference.contentHash,onlySourceEvidenceRebound:true,recordingsChanged:false};
  const prep={...f.state,attachment:{beforeRevisionId:before.id,beforeDocument:before.document}},prepared={status:'ready',state:prep,reference:f.reference,currentRevision:after,revisionTransition:transition};
  f.deps.getSongPlan=async()=>({currentRevision:after});f.deps.readAudioPlanRevision=async(songId,id)=>id===before.id?before:after;
  f.deps.advanceConversationSourcePreparation=async(input,callbacks)=>{await callbacks.persistState(prep);return prepared;};
  f.deps.readConversationSourceAttachment=async()=>prepared;
  const bindingSha256=hash(f.action);
  await f.store.compareAndSwap(f.action.songId,f.action.id,null,{schemaVersion:1,songId:f.action.songId,actionId:f.action.id,bindingSha256,
    ownerId:'prior-owner',ownerLeaseUntil:0,deadline:new Date(Date.now()+60000).toISOString(),preparation:prep,preparationSha256:hash(prep),result:null});
  f.deps.advanceConversationSourcePreparation=()=>assert.fail('Recovery admitted new source work');
  f.deps.addSavedTakeAudioSource=()=>assert.fail('Recovery registered a source');
  await startConversationContinuationPreparation(f.action,{...f.deps,sourceAttachmentRecoveryOnly:true});const result=await settled(f);
  assert.equal(result.status,'prepared');assert.equal(result.compiledAction.id,f.action.id);assert.equal(result.compiledAction.baseRevisionId,after.id);
  assert.equal(result.compiledAction.input.idempotencyKey,f.action.input.idempotencyKey);
  assert.deepEqual(result.compiledAction.input.ownerRequest,f.action.input.ownerRequest);
  assert.equal(result.compiledAction.continuationSourceAdoption.recordingsChanged,false);
  const record=await f.store.readVersioned(f.action.songId,f.action.id);assert.equal(record.value.adoption.originalActionSha256,hash(f.action));
  assert.equal(f.action.baseRevisionId,before.id);
});
test('saved generated Take is registered using exact kept clip range before source preparation',async t=>{
  const f=await fixture(t),takeId=stableUuid('kept-take'),clip={id:stableUuid('kept-clip'),source:{takeId,assetId:f.source.assetId,sha256:f.source.sha256,
    startSample:f.source.region.startSample,endSample:f.source.region.endSample,sampleRateHz:f.source.region.sampleRateHz}};
  f.revision.document.arrangement.clips=[clip];f.action.sourceDocumentSha256=hash(f.revision.document);f.action.input.takeId=takeId;
  const selection={clipId:clip.id,clipSha256:hash(clip),takeId,assetId:f.source.assetId,sha256:f.source.sha256,...f.source.region};
  f.action.input.keptSourceSelection=selection;f.action.input.sourceRegionId=stableUuid(`continuation-source-region:${f.action.id}:${hash(selection)}`);
  let registered=false,region=null,calls=0;const asset=await f.deps.getAsset();
  f.deps.getSongTakeAudioSource=async()=>({takeId,asset});
  f.deps.getSongAudioSource=async()=>registered?{asset,decodeSampleRateHz:f.source.region.sampleRateHz,sampleCount:f.source.decodedSampleCount}:null;
  f.deps.addSavedTakeAudioSource=async()=>{const record=await f.store.readVersioned(f.action.songId,f.action.id);assert.equal(record.value.registration.stage,'registering_source');registered=true;calls++;};
  f.deps.getAudioRegion=async()=>region;
  f.deps.saveAudioRegion=async(input,{createRegionId})=>{validateRegionInput(input);const ddl=await readFile(new URL('../sql/003_audio_workbench.sql',import.meta.url),'utf8');const roles=ddl.match(/InspirationRole IN \(([^)]+)\)/)?.[1];assert.ok(roles?.split(',').map(role=>role.trim().slice(1,-1)).includes(input.inspirationRole));const record=await f.store.readVersioned(f.action.songId,f.action.id);assert.equal(record.value.registration.stage,'registering_region');region={...input,id:createRegionId};return region;};
  await startConversationContinuationPreparation(f.action,f.deps);const result=await settled(f);
  assert.equal(result.status,'prepared');assert.equal(calls,1);assert.equal(region.startSample,selection.startSample);assert.equal(region.endSample,selection.endSample);
  assert.equal(result.compiledAction.input.body.sourceTakeId,takeId);
  assert.equal(f.revision.document.arrangement.clips[0],clip);
});

test('direct source attachment recovery requires existing evidence and cannot admit new source work', async t => {
  const f = await fixture(t);
  await assert.rejects(startConversationContinuationPreparation(f.action, { ...f.deps, sourceAttachmentRecoveryOnly: true }), /retained attachment/);
  assert.equal(await f.store.readVersioned(f.action.songId, f.action.id), null);
});

test('retained direct attachment reconciles only its exact terminal slot and preserves unresolved recovery', async t => {
  for (const outcome of ['reconciled', 'pending', 'identity_changed', 'unverified']) {
    const f=await fixture(t),before={id:f.revision.id,document:{arrangement:{schemaVersion:1,renderSampleRateHz:48000,tracks:[],clips:[]}}};
    const after={id:stableUuid(`terminal-after-${outcome}`),parentRevisionId:before.id,document:structuredClone(before.document)};
    f.action.sourceDocumentSha256=hash(before.document);f.action.source={songId:f.action.songId,...f.state.source};f.action.continuationPlacement={status:'anchor_required'};
    const transition={purpose:'source_transcription_attachment',beforeRevisionId:before.id,afterRevisionId:after.id,beforeDocumentHash:hash(before.document),afterDocumentHash:hash(after.document),
      source:structuredClone(f.state.source),previousReferenceId:f.reference.id,referenceId:f.reference.id,referenceContentHash:f.reference.contentHash,onlySourceEvidenceRebound:true,recordingsChanged:false};
    const prep={...f.state,attachment:{beforeRevisionId:before.id,beforeDocument:before.document}};
    const prepared={status:'ready',state:prep,reference:f.reference,currentRevision:after,revisionTransition:transition,terminalReconciliationRequired:true,transcriptionRequestId:prep.requestId};
    const identity={requestId:prep.requestId,songId:f.action.songId,baseRevisionId:before.id,refId:prep.referenceId,referenceSha256:prep.referenceContentHash,
      sourceSha256:prep.source.sha256,selection:{...f.source.region},options:{transport:'azure-containerapps-job-blob-v1'}};
    f.deps.getSongPlan=async()=>({currentRevision:after});f.deps.readAudioPlanRevision=async(song,id)=>id===before.id?before:after;
    f.deps.advanceConversationSourcePreparation=()=>assert.fail('Admitted new transcription');f.deps.addSavedTakeAudioSource=()=>assert.fail('Registered a source');
    f.deps.readConversationSourceAttachment=async()=>prepared;
    const calls=[];f.deps.dispatchAudioTranscriptionRoute=async route=>{
      calls.push(route);assert.equal(route.pathname,`/v1/songs/${f.action.songId}/audio-transcriptions/${prep.requestId}${route.method==='POST'?'/recover':''}`);
      if(route.method==='GET')return {body:{attempt:{identity:outcome==='unverified'?{...identity,sourceSha256:'0'.repeat(64)}:identity}}};
      const record=await f.store.readVersioned(f.action.songId,f.action.id);assert.equal(record.value.terminalRecovery.identitySha256,hash(identity));
      assert.deepEqual(route.body,{});if(outcome==='reconciled')prepared.terminalReconciliationRequired=false;
      return {body:{attempt:{identity:outcome==='identity_changed'?{...identity,requestId:stableUuid('wrong-request')}:identity}}};
    };
    const priorResult={status:'blocked',stage:'source_preparation',canContinue:false,error:{code:'continuation_preparation_changed'}};
    await f.store.compareAndSwap(f.action.songId,f.action.id,null,{schemaVersion:1,songId:f.action.songId,actionId:f.action.id,bindingSha256:hash(f.action),ownerId:'prior',ownerLeaseUntil:0,
      deadline:new Date(Date.now()+60000).toISOString(),preparation:prep,preparationSha256:hash(prep),result:priorResult,resultSha256:hash(priorResult)});
    const reconnect=await readConversationContinuationPreparation(f.action,f.deps);assert.equal(reconnect.stage,'source_evidence_saved');assert.equal(reconnect.canContinue,true);
    await startConversationContinuationPreparation(f.action,{...f.deps,sourceAttachmentRecoveryOnly:true});const observed=await settled(f);
    const saved=(await f.store.readVersioned(f.action.songId,f.action.id)).value;
    if(outcome==='reconciled'){assert.equal(observed.stage,'continuation_ready');assert.equal(saved.terminalRecovery.stage,'terminal_reconciled');}
    else {assert.equal(saved.result.compiledAction,undefined);if(outcome==='pending'){assert.equal(observed.stage,'source_evidence_saved');assert.equal(observed.canContinue,true);}else assert.equal(saved.result.status,'blocked');}
    assert.equal(calls.filter(call=>call.method==='POST').length,outcome==='unverified'?0:1);
  }
});

test('verified source admission rejection remains visible instead of reopening attachment recovery', async t => {
  const f=await fixture(t), prep={...f.state,attachment:{beforeRevisionId:f.revision.id,beforeDocument:f.revision.document}};
  f.deps.advanceConversationSourcePreparation=async(input,callbacks)=>{await callbacks.persistState(prep);return {status:'ready',state:prep,reference:f.reference,currentRevision:f.revision};};
  f.deps.resolveContinuationAdmission=async()=>{throw new HttpError(400,'continuation_native_bar_minimum','The native minimum is one 4-second bar.');};
  f.deps.readConversationSourceAttachment=()=>assert.fail('Terminal admission failure was disguised as unfinished attachment');
  await startConversationContinuationPreparation(f.action,f.deps);const result=await settled(f);
  assert.equal(result.status,'blocked');assert.equal(result.stage,'continuation_admission');assert.equal(result.error.code,'continuation_native_bar_minimum');
  assert.match(result.blocker,/4-second bar/);assert.equal(result.canContinue,false);
  assert.deepEqual(await startConversationContinuationPreparation(f.action,{...f.deps,explicitContinue:true,sourceAttachmentRecoveryOnly:true}),result);
  assert.deepEqual(await readConversationContinuationPreparation(f.action,f.deps),result);
});
