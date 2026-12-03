// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {dispatchCoproducerRoute} from '../src/coproducer-api.mjs';
import {createAudioPlanStore} from '../src/audio-plan-store.mjs';
import {validateCoproducerRequest} from '../src/coproducer.mjs';
import {HttpError, sha256Hex, stableJson} from '../src/domain.mjs';
import {sourceDevelopmentMaximumNanoUsd, sourceDevelopmentSourceIdentitiesSha256} from '../src/source-development-budget-policy.mjs';
import {sourceFixture, id, hash, clone} from './source-use-fixture.mjs';
import {intentBudgetFixture} from './source-use-budget-fixture.mjs';

// Synthetic route integration only. SQL repository and Blob CAS storage are
// in-memory ports; actual dispatchCoproducerRoute, admission compiler, parent
// store validation, financial binding and public observation execute unchanged.
// No private request/record is loaded. Old native evidence and financial hold
// are opaque retained fixtures: this does NOT re-test ARM terminal projection,
// SQL transactions, source-cache admission, native slot or worker execution.
const owner = 'synthetic-fresh-admission-owner';
const timestamp = '2026-01-01T00:00:00.000Z';
const brief = 'Develop the whole Guitar idea.wav recording into a new instrumental song. Use the whole Changing texture.wav recording as changing musical progression. Preserve both originals and save the new recording separately.\n';
const envNames = ['CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED','CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON'];
function installPolicy(t, policy) {
  const prior = new Map(envNames.map(name => [name, process.env[name]]));
  process.env.CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED = 'true';
  process.env.CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON = stableJson(policy);
  t.after(() => { for (const [name,value] of prior) value === undefined ? delete process.env[name] : process.env[name] = value; });
}
function policyFor(f, request) {
  const policy = JSON.parse(intentBudgetFixture(sourceFixture()).options.aggregateBudgetEnv.CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON);
  const H = sha256Hex('synthetic-route-not-real-qualification');
  const route = {protocol:'service-road-yue2-source-developed-v1',operation:'source_developed_recording',admissionMode:'private_audition_candidate',
    jobResourceId:`/subscriptions/${id('synthetic-subscription')}/resourceGroups/synthetic-test/providers/Microsoft.App/jobs/sr-waveform-probe-t4`,
    runtimeBinding:{imageDigest:`srdawcpua4211249wus3.azurecr.io/synthetic-test@sha256:${H}`,engineSha256:H,semanticEngineSha256:H,
      templateSha256:H,hostManifestSha256:H,nativeSourceCommit:'5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f',deadlineSeconds:2400,threads:6,device:'cuda',attention:'eager',narSteps:32},
    baseJobTemplateSha256:H,sharedJobReadbackSha256:H,sourceIdentitiesSha256:sourceDevelopmentSourceIdentitiesSha256(f.audioContext.sources.map(source => ({assetId:source.id,sha256:source.sha256,startSample:0,endSample:source.sampleCount,sampleRateHz:source.sampleRateHz,sampleCount:source.sampleCount}))),
    hardJobTimeoutSeconds:2700,retentionSeconds:75,allocationTailAllowanceSeconds:900,allocationTailAccepted:true,rawNanoUsdPerReplicaSecond:433000,headroomBasisPoints:2000,
    reservationNanoUsd:0,rateEvidenceSha256:H,artifactReviewSha256:H};
  route.reservationNanoUsd = sourceDevelopmentMaximumNanoUsd(route);
  return {...policy,schemaVersion:3,taskId:id('synthetic-fresh-policy'),requestBinding:{songId:f.song.id,requestSha256:hash(request),ownerSubjectSha256:sha256Hex(owner)},
    fixedCarry:{...policy.fixedCarry,nanoUsd:12000000000,evidenceSha256:H},standingCostAccrual:{...policy.standingCostAccrual,inFlightAllowanceSeconds:3600},
    sourceListener:{...policy.sourceListener,sourceSlots:1,outputSlots:2,ceilingNanoUsd:3*4939200000},sourceDevelopment:route};
}
function fixture({oldStatus='outcome_unknown', oldKey='synthetic-old-native-key'}={}) {
  const f = sourceFixture({message:brief});
  const revision = {id:id('synthetic-current-revision-14'),revisionNumber:14,document:{notes:'Synthetic current revision; no private Song data.'}};
  const request = validateCoproducerRequest({...f.request,baseRevisionId:revision.id});
  const oldAction = {schemaVersion:1,id:id('synthetic-old-parent'),songId:f.song.id,requestMessageId:id('synthetic-old-message'),kind:'audio_plan',
    baseRevisionId:id('synthetic-old-revision'),status:'prepared',input:{type:'audio_plan',runId:id('synthetic-old-parent')}};
  const old = {version:1,kind:'audio_plan',id:oldAction.id,songId:f.song.id,action:clone(oldAction),phase:'generating_step',activeStepId:'native-candidate',
    error:{status:oldStatus,code:'aggregate_budget_paused',canContinue:false,aggregateBudget:{reason:'policy_missing_or_changed',stage:'admission'}},
    steps:{'native-candidate':{status:'running',music:{sourceDevelopment:{nativeAttempt:{status:'dispatch_armed',attemptId:id('synthetic-old-attempt'),jobId:id('synthetic-old-job')}}}}}};
  const heldLedger = {reservations:{syntheticOldNative:{state:'dispatched',maximumNanoUsd:12000000000,settledNanoUsd:null}},fuse:null};
  const history = [
    {id:oldAction.requestMessageId,threadId:f.thread.id,role:'user',kind:'request',content:'Synthetic earlier request.',createdAt:timestamp,
      context:{requestKey:oldKey,requestSha256:hash('synthetic old request'),baseRevisionId:oldAction.baseRevisionId}},
    {id:id('synthetic-old-notice'),threadId:f.thread.id,role:'assistant',kind:'notice',createdAt:timestamp,context:{requestMessageId:oldAction.requestMessageId,audioAction:clone(oldAction)}},
    {id:id('synthetic-old-outcome'),threadId:f.thread.id,role:'assistant',kind:'notice',createdAt:timestamp,context:{requestMessageId:oldAction.requestMessageId,
      conversationAudioOutcome:{actionId:oldAction.id,status:oldStatus,canContinue:false,error:clone(old.error),steps:[{id:'native-candidate',status:'running'}]}}}
  ];
  const oldBytes = stableJson(old), holdBytes = stableJson(heldLedger), historyBytes = stableJson(history);
  const rows = new Map([[old.id,{etag:'1',value:clone(old)}]]), calls = {begin:0,create:0,wakes:0,reads:[],writes:[],provider:0,native:0,ledger:0};
  const storage = {readVersioned:async(songId,actionId) => { assert.equal(songId,f.song.id); calls.reads.push(actionId); return clone(rows.get(actionId)??null); },
    compareAndSwap:async(songId,actionId,etag,value) => { assert.equal(songId,f.song.id); assert.notEqual(actionId,old.id,'old parent must never be rewritten');
      const prior=rows.get(actionId); if((prior?.etag??null)!==etag)return false; rows.set(actionId,{etag:String(Number(prior?.etag??0)+1),value:clone(value)});calls.writes.push(actionId);return true; }};
  const actualStore=createAudioPlanStore(storage), store={...actualStore,create:async(...args)=>{calls.create++;return actualStore.create(...args);}};
  const repository = {
    getSong:async songId => songId===f.song.id?clone(f.song):null,
    getSongPlan:async()=>({currentRevision:clone(revision)}),
    listConversationAudioRecords:async()=>clone(history),
    beginCoproducerRequest:async input=>{
      calls.begin++;const prior=history.find(row=>row.role==='user'&&row.context?.requestKey===input.requestKey);
      if(prior){if(prior.context.requestSha256!==input.requestSha256)throw new HttpError(409,'conversation_idempotency_conflict','Synthetic repository preserves the real same-key/hash contract.');return {reused:true,message:clone(prior)};}
      if(input.baseRevisionId.toLowerCase()!==revision.id.toLowerCase())return {stale:true,currentRevision:clone(revision)};
      await input.beforePersistRequest?.();
      const message={id:id(`synthetic-request:${input.requestKey}`),threadId:f.thread.id,role:'user',kind:'request',content:input.message,createdAt:timestamp,
        context:{conversationMode:true,audioExecution:true,baseRevisionId:input.baseRevisionId,requestKey:input.requestKey,requestSha256:input.requestSha256,proposalExecutionVersion:input.proposalExecutionVersion}};
      history.push(clone(message));return {thread:clone(f.thread),message,source:{song:clone(f.song),context:clone(input.context),plan:{currentRevision:clone(revision)}}};
    },
    recordCoproducerNotice:async input=>{const prior=history.find(row=>row.id===input.messageId);if(prior)return {message:clone(prior)};
      const message={id:input.messageId,threadId:input.threadId,role:'assistant',kind:'notice',content:input.content,context:clone(input.context),createdAt:timestamp};history.push(message);return {message:clone(message)};}
  };
  const provider=async()=>{calls.provider++;throw new Error('Fresh admission must not execute a provider.');};
  const native=async()=>{calls.native++;throw new Error('Fresh API does not preflight or start a native slot.');};
  const ledger=async()=>{calls.ledger++;throw new Error('Fresh API must not settle/reserve stage holds.');};
  const options={audioPlanStore:store,records:repository.listConversationAudioRecords,getSongPlan:repository.getSongPlan,
    loadAudioWorkbench:async()=>({assets:f.audioContext.sources.map(source=>({songId:f.song.id,role:'source',fileName:source.fileName,sampleCount:source.sampleCount,decodeSampleRateHz:source.sampleRateHz,asset:{id:source.id,sha256:source.sha256,channels:source.channels}})),regions:[]}),
    loadReferences:async()=>[],coproducerProposalStore:{find:async()=>null},propose:provider,invoke:provider,invokeSourceIntent:provider,
    aggregateBudgetStorage:{readVersioned:ledger,compareAndSwap:ledger},sourceDevelopmentPorts:{transport:{preflightSlot:native,start:native,observe:native}},
    notifyWorker:async()=>{calls.wakes++;}};
  const dispatch=(key,body=request,identity={subject:owner})=>dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${f.song.id}/coproducer/proposals`,body:clone(body),idempotencyKey:key,identity},repository,options);
  const unchanged=()=>{assert.equal(stableJson(rows.get(old.id).value),oldBytes);assert.equal(stableJson(heldLedger),holdBytes);assert.equal(stableJson(history.slice(0,3)),historyBytes);
    assert.ok(!calls.reads.includes(old.id),'fresh/replayed new key must not observe or resume old parent');assert.equal(calls.provider,0);assert.equal(calls.native,0);assert.equal(calls.ledger,0);};
  return {f,revision,request,old,oldAction,history,rows,calls,repository,options,dispatch,unchanged,policy:policyFor(f,request)};
}

if (!isMainThread && workerData?.kind==='synthetic-provider-disabled-api') {
  // Separate module/config instance is required: production config is frozen.
  const f=fixture();try{await f.dispatch('synthetic-disabled-key');parentPort.postMessage({unexpectedSuccess:true});}
  catch(error){parentPort.postMessage({code:error.code,status:error.status,begin:f.calls.begin,create:f.calls.create,wakes:f.calls.wakes,provider:f.calls.provider});}
} else {
  for (const oldStatus of ['outcome_unknown','blocked']) test(`fresh normal POST creates a separate parent despite opaque old ${oldStatus} history; this is not an API all-history gate`,async t=>{
    const f=fixture({oldStatus});installPolicy(t,f.policy);const before=stableJson(f.request),result=await f.dispatch('synthetic-fresh-key');
    assert.equal(result.status,202);assert.notEqual(result.body.action.id,f.old.id);assert.equal(result.body.action.kind,'audio_plan');assert.equal(result.body.action.status,'prepared');
    const saved=f.rows.get(result.body.action.id).value;
    assert.equal(saved.phase,'admitted');assert.equal(saved.immutable.executionIdentity.subject,owner);assert.deepEqual(saved.immutable.request,f.request);
    assert.equal(saved.immutable.request.message,brief);assert.ok(saved.immutable.request.message.endsWith('\n'));assert.equal(saved.immutable.baseRevision.id,f.revision.id);
    assert.equal(saved.financialBudget.policySha256,hash(f.policy));assert.equal(saved.financialBudget.requestSha256,hash(f.request));
    assert.equal(saved.immutable.admission.sourceSelection.sourceSelections.length,2);assert.ok(saved.immutable.admission.sourceSelection.sourceSelections.every(s=>s.role==='from_request'&&s.sourceIdentity.startSample===0&&s.sourceIdentity.endSample===s.sourceIdentity.sampleCount));
    assert.deepEqual(saved.attempts,{});assert.equal(saved.plan,null);assert.equal(f.calls.create,1);assert.equal(f.calls.wakes,1);assert.equal(stableJson(f.request),before);f.unchanged();
  });
  test('same new key replays the saved new parent without create/wake/provider; conflicting body is rejected',async t=>{
    const f=fixture();installPolicy(t,f.policy);const first=await f.dispatch('synthetic-replay-key'),writes=f.calls.writes.length;
    const again=await f.dispatch('synthetic-replay-key');assert.equal(again.status,200);assert.equal(again.body.reused,true);assert.equal(again.body.action.id,first.body.action.id);
    assert.equal(f.calls.create,1);assert.equal(f.calls.wakes,1);assert.equal(f.calls.writes.length,writes);
    await assert.rejects(f.dispatch('synthetic-replay-key',{...f.request,message:f.request.message+'A changed request.'}),e=>e.code==='conversation_idempotency_conflict');f.unchanged();
  });
  test('API process-local busy fence rejects a concurrent fresh key before persistence, without claiming a native-slot gate',async t=>{
    const f=fixture();installPolicy(t,f.policy);let enter,release;const entered=new Promise(resolve=>enter=resolve),gate=new Promise(resolve=>release=resolve),begin=f.repository.beginCoproducerRequest;
    f.repository.beginCoproducerRequest=async input=>{enter();await gate;return begin(input);};
    const first=f.dispatch('synthetic-busy-first');await entered;
    try{await assert.rejects(f.dispatch('synthetic-busy-second'),e=>e.code==='coproducer_busy'&&e.status===409);assert.equal(f.calls.begin,0);}
    finally{release();await first;}assert.equal(f.calls.create,1);f.unchanged();
  });
  test('missing/invalid idempotency key is rejected before repository persistence',async t=>{
    const f=fixture();installPolicy(t,f.policy);for(const key of [undefined,'short','has space key'])await assert.rejects(f.dispatch(key),e=>e.code==='invalid_idempotency_key');
    assert.equal(f.calls.begin,0);assert.equal(f.calls.create,0);assert.equal(f.calls.wakes,0);f.unchanged();
  });
  for (const changed of ['owner','request']) test(`real parent-store financial binding rejects changed ${changed} without provider or old-hold mutation`,async t=>{
    const f=fixture();installPolicy(t,f.policy);const body=changed==='request'?{...f.request,message:f.request.message+' Preserve the separate candidate.'}:f.request;
    await assert.rejects(f.dispatch(`synthetic-wrong-${changed}`,body,{subject:changed==='owner'?'different-synthetic-owner':owner}),e=>e.code==='audio_plan_admission_unconfirmed');
    assert.equal(f.calls.create,1);assert.equal(f.rows.size,1);assert.equal(f.calls.wakes,0);f.unchanged();
  });
  test('actual API composer-disabled gate rejects before request persistence in an isolated config instance',async()=>{
    const result=await new Promise((resolve,reject)=>{const worker=new Worker(new URL(import.meta.url),{workerData:{kind:'synthetic-provider-disabled-api'},
      env:{...process.env,CONTROL_RUNTIME_MODE:'development',NODE_ENV:'test',CONTROL_COMPOSER_DISPATCH_ENABLED:'false',CONTROL_PROVIDER_DISPATCH_ENABLED:'false'}});
      worker.once('message',resolve);worker.once('error',reject);worker.once('exit',code=>{if(code!==0)reject(new Error(`Synthetic disabled-config worker exited ${code}`));});});
    assert.deepEqual(result,{code:'provider_dispatch_disabled',status:503,begin:0,create:0,wakes:0,provider:0});
  });
}
