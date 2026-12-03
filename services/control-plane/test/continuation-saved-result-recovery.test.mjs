import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
import { CONTINUATION_ENGINE, continuationHash, CONTINUATION_LIMITS } from '../src/continuation-contract.mjs';
import { createContinuationJobs } from '../src/continuation-jobs.mjs';
import { createContinuationSavedResultRecovery } from '../src/continuation-saved-result-recovery.mjs';
import { runContinuationJob } from '../src/continuation-worker-core.mjs';
import { createContinuationJobTransport, continuationBlobPaths } from '../src/continuation-job-transport.mjs';
import { syntheticContinuationRuntime } from './fixtures/continuation-runtime.mjs';

function fixture(ownerKey = 'owner') {
  const key = { ownerKey, songId: stableUuid('saved-recovery-song'), jobId: stableUuid('continuation:'+ownerKey+':'+stableUuid('saved-recovery-song')+':same-request') };
  const request = { mode: 'continue_recording' }, conditioning = { source: 'unchanged' };
  const original = { id: key.jobId, ownerKey: key.ownerKey, songId: key.songId, projectId: stableUuid('project'), idempotencyKey: 'same-request',
    request, requestHash: continuationHash(request), conditioning, conditioningSha256: continuationHash(conditioning), source: { assetId: stableUuid('source'), sha256: 'a'.repeat(64) },
    enginePin: continuationHash(CONTINUATION_ENGINE), status: 'failed', stage: 'failed', dispatchAttempted: true, cancelRequested: false, retained: null, output: null,
    error: { code: 'continuation_failed', message: 'Actual generated ABC is not compatible native notation.' }, createdAt: '2026-10-17T10:00:00.000Z', updatedAt: '2026-10-17T10:01:00.000Z' };
  let state = { version: 1, jobs: [structuredClone(original)] }, version = 0, writes = 0, clock = Date.now(), valid = true, loads = 0;
  const store = { readVersioned: async () => ({ value: structuredClone(state), etag: String(version) }), compareAndSwap: async (etag, value) => { if (etag !== String(version)) return false; state = structuredClone(value); version++; writes++; return true; } };
  const jobs = createContinuationJobs({ store, now: () => clock });
  const proof = { version: 1, mode: 'saved_result_only', jobId: original.id, requestHash: original.requestHash, conditioningSha256: original.conditioningSha256,
    enginePin: original.enginePin, resultSha256: 'b'.repeat(64), requestSha256: 'c'.repeat(64), executionStatus: 'Succeeded' }, proofSha256 = continuationHash(proof);
  const recovery = createContinuationSavedResultRecovery({ jobs, inspectSavedResult: async () => ({ proof, proofSha256 }), loadSavedResult: async () => { loads++; return { savedResultProof: proof, savedResultProofSha256: proofSha256, cleanup: async () => {} }; },
    verify: async () => { if (!valid) throw new Error('Invalid actual ABC remains invalid'); }, getAsset: async () => ({ sha256: original.source.sha256 }), getSongAudioSource: async () => ({}) });
  return { key, jobs, recovery, original, proof, proofSha256, input: { proofSha256 }, state: () => structuredClone(state), writes: () => writes, loads: () => loads,
    invalid: () => { valid = false; }, mutate: fn => { fn(state.jobs[0]); }, advance: ms => { clock += ms; } };
}

test('metadata observation and failed full validation make no writes', async () => {
  const f = fixture(), before = f.state();
  assert.equal((await f.recovery.observe(f.key)).inferenceWillNotRepeat, true); assert.equal(f.loads(), 0);
  f.invalid(); await assert.rejects(f.recovery.check(f.key, f.input), /Invalid actual ABC/); await assert.rejects(f.recovery.recover(f.key, f.input), /Invalid actual ABC/);
  assert.equal(f.writes(), 0); assert.deepEqual(f.state(), before);
});
test('concurrent same-proof admission retains original failure exactly once', async () => {
  const f = fixture(); const results = await Promise.all([f.recovery.recover(f.key, f.input), f.recovery.recover(f.key, f.input)]);
  assert.equal(results.filter(x => !x.reused).length, 1); assert.equal(f.state().jobs[0].revalidation.attemptCount, 1);
  assert.deepEqual(f.state().jobs[0].revalidation.originalFailure.error, f.original.error);
  assert.equal(f.state().jobs[0].revalidation.originalFailure.jobSha256, continuationHash(f.original));
  assert.equal((await f.recovery.observe(f.key)).status, 'queued');
});
test('dedicated claim persists and finalizes the same result with zero native execute calls', async () => {
  const f = fixture(); await f.recovery.recover(f.key, f.input);
  assert.equal(await f.jobs.claim('normal'), null); assert.equal(await f.jobs.claimRecovery('native'), null);
  const claim = await f.jobs.claimSavedResultRecovery('saved-only'); let reads = 0, finalizes = 0;
  const outcome = await runContinuationJob({ jobs: f.jobs, claim, execute: () => assert.fail('Native execution forbidden'),
    restoreSavedResult: async (job, hash) => { reads++; assert.equal(hash, f.proofSha256); return {}; }, retainResult: async () => ({ audioAssetId: stableUuid('output') }),
    finalize: async () => { finalizes++; return { assetId: stableUuid('output') }; } });
  assert.equal(outcome.status, 'completed'); assert.equal(reads, 1); assert.equal(finalizes, 1);
  const again = await f.recovery.recover(f.key, f.input); assert.equal(again.reused, true); assert.equal((await f.recovery.observe(f.key)).status, 'completed');
  assert.equal(await f.jobs.claimSavedResultRecovery('again'), null);
});
test('a persistence failure pauses, preserves original failure and cannot loop on worker boot', async () => {
  const f = fixture(); await f.recovery.recover(f.key, f.input); const claim = await f.jobs.claimSavedResultRecovery('saved-only');
  await runContinuationJob({ jobs: f.jobs, claim, restoreSavedResult: async () => ({}), retainResult: async () => { throw new Error('Lost Blob acknowledgement'); } });
  assert.equal(f.state().jobs[0].revalidation.status, 'paused');
  assert.equal(await f.jobs.claim('boot'), null); assert.equal(await f.jobs.claimRecovery('boot'), null); assert.equal(await f.jobs.claimSavedResultRecovery('boot'), null);
  assert.deepEqual(f.state().jobs[0].revalidation.originalFailure.error, f.original.error);
  await f.recovery.recover(f.key, f.input); assert.equal(f.state().jobs[0].revalidation.attemptCount, 2);
});
test('expired recovery lease pauses until explicit recovery, never takes an active lease', async () => {
  const f = fixture(); await f.recovery.recover(f.key, f.input); const claim = await f.jobs.claimSavedResultRecovery('first');
  assert.equal((await f.recovery.recover(f.key, f.input)).reused, true); assert.equal(await f.jobs.claimSavedResultRecovery('second'), null);
  f.advance(CONTINUATION_LIMITS.leaseMs + 1);
  // Match continuation-worker.mjs startup order exactly: expiry is reconciled
  // by the normal claim before the dedicated saved-result/native recovery claims.
  const restartedClaim = await f.jobs.claim('boot') ?? await f.jobs.claimSavedResultRecovery('boot') ?? await f.jobs.claimRecovery('boot');
  assert.equal(restartedClaim, null);
  assert.equal(f.state().jobs[0].revalidation.status, 'paused'); assert.equal(await f.jobs.claimSavedResultRecovery('boot'), null);
  await assert.rejects(f.jobs.heartbeat(claim.id, claim.leaseToken), /owns/);
});
test('cancelled, unknown, active and historical-engine jobs cannot enter recovery', async () => {
  for (const mutate of [j => { j.cancelRequested = true; }, j => { j.status = 'running'; }, j => { j.status = 'recovery_required'; }, j => { j.enginePin = '56c6c8d9d084330e4c680aa8b675a895c7b9a931ed6ca1cc9439e9cb181caa14'; }]) {
    const f = fixture(); f.mutate(mutate); assert.equal(await f.recovery.observe(f.key), null); await assert.rejects(f.recovery.recover(f.key, f.input), /not eligible/); assert.equal(f.writes(), 0);
  }
});
test('wrong owner or Song and conflicting proof do not write', async () => {
  const f = fixture(); for (const key of [{ ...f.key, ownerKey: 'other' }, { ...f.key, songId: stableUuid('other-song') }]) await assert.rejects(f.recovery.recover(key, f.input), /not eligible/);
  await f.recovery.recover(f.key, f.input); const before = f.writes(); await assert.rejects(f.recovery.recover(f.key, { proofSha256: 'd'.repeat(64) }), /identity changed/); assert.equal(f.writes(), before);
});
test('queued saved-result cancellation cannot be claimed', async () => {
  const f = fixture(); await f.recovery.recover(f.key, f.input); const cancelled = await f.jobs.cancel(f.key);
  assert.equal(cancelled.status, 'cancelled'); assert.equal(await f.jobs.claimSavedResultRecovery('worker'), null);
});

async function transportFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'saved-continuation-')); t.after(() => rm(root, { recursive: true, force: true }));
  const f = fixture(), job = f.original, locations = continuationBlobPaths(job.id), blobs = new Map(), reads = [], calls = [];
  const resource = '/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/private/providers/Microsoft.App/jobs/existing';
  const runtime = syntheticContinuationRuntime(), image = runtime.imageDigest;
  const template = { containers: [{ name: 'worker', image: `existing.azurecr.io/continuation@${image}`, command: ['python3','/worker.py'], env: [], resources: { cpu: 8, memory: '56Gi' } }] };
  const config = { ...runtime, jobResourceId: resource, jobTemplate: template, workRoot: root };
  const request = { jobId: job.id }, requestBytes = Buffer.from(JSON.stringify(request)), requestSha256 = sha256Hex(requestBytes);
  const content = Buffer.from('unchanged-artifact'), artifact = name => ({ path: name, byteCount: content.length, sha256: sha256Hex(content) });
  const receipt = { jobId: job.id, requestSha256, request, status: 'completed', artifacts: { full: artifact('output/full.wav'), suffix: artifact('output/suffix.wav') } };
  for (const name of ['request.json','source-conversion.json','conditioning-evidence.json','input/selected.wav','input/conditioning.abc']) blobs.set(locations.request+name, name === 'request.json' ? requestBytes : content);
  blobs.set(locations.request+'dispatch-armed.json', Buffer.from(JSON.stringify({ jobId: job.id, requestSha256, imageDigest: config.imageDigest, engineSha256: config.engineSha256, runnerSha256: config.runnerSha256 })));
  blobs.set(locations.request+'dispatch-ack.json', Buffer.from(JSON.stringify({ id: resource+'/executions/exact', name: 'exact', requestSha256 })));
  blobs.set(locations.output+'result.json', Buffer.from(JSON.stringify(receipt))); for (const a of Object.values(receipt.artifacts)) blobs.set(locations.output+a.path,content);
  const executionTemplate = structuredClone(template); executionTemplate.containers[0].env.push({ name:'CONTINUATION_REQUEST_BLOB',value:locations.request+'request.json' },{ name:'CONTINUATION_REQUEST_SHA256',value:requestSha256 },{ name:'CONTINUATION_OUTPUT_PREFIX',value:locations.output });
  const execution = { id: resource+'/executions/exact', name:'exact',properties:{status:'Succeeded',template:executionTemplate} };
  const denied = () => assert.fail('Recovery transport mutation forbidden');
  const transport = createContinuationJobTransport(config,{store:{read:async name=>{reads.push(name);return blobs.get(name)??null;},create:denied},slotStore:{readVersioned:denied,compareAndSwap:denied,create:denied},credential:{getToken:async()=>({token:'synthetic'})},prepare:denied,
    fetchImpl:async(url,opts)=>{calls.push(opts.method); assert.equal(opts.method,'GET'); return Response.json(new URL(url).pathname.endsWith('/executions') ? {value:[execution]} : execution);}});
  return {...f,job,transport,blobs,reads,calls,locations,execution};
}
test('metadata reads no audio; explicit loader reads exact artifacts without transport mutations',async t=>{
  const f=await transportFixture(t), metadata=await f.transport.inspectSavedResult(f.job);
  assert.ok(f.reads.every(name=>!name.endsWith('.wav')));
  const result=await f.transport.loadSavedResult(f.job,metadata.proofSha256); assert.equal(sha256Hex(await readFile(path.join(result.workDir,'output/suffix.wav'))),sha256Hex(Buffer.from('unchanged-artifact'))); await result.cleanup(); assert.ok(f.calls.every(x=>x==='GET'));
});
test('loader rejects changed result, wrong runtime, corrupt artifact and nonterminal execution',async t=>{
  const f=await transportFixture(t), metadata=await f.transport.inspectSavedResult(f.job);
  f.execution.properties.status='Running'; await assert.rejects(f.transport.inspectSavedResult(f.job),/not proven/); f.execution.properties.status='Succeeded';
  await assert.rejects(f.transport.loadSavedResult(f.job,'a'.repeat(64)),/identity changed/);
  f.blobs.set(f.locations.output+'output/suffix.wav',Buffer.from('corrupt')); await assert.rejects(f.transport.loadSavedResult(f.job,metadata.proofSha256),/missing or changed/);
  const armed=JSON.parse(f.blobs.get(f.locations.request+'dispatch-armed.json')); armed.imageDigest='sha256:'+'f'.repeat(64);f.blobs.set(f.locations.request+'dispatch-armed.json',Buffer.from(JSON.stringify(armed)));await assert.rejects(f.transport.inspectSavedResult(f.job),/identities differ/);
});

test('authenticated API preserves exact owner/Song and original idempotency key',async()=>{
  const {dispatchContinuationRoute}=await import('../src/continuation-api.mjs');const f=fixture(sha256Hex('verified-owner'));
  const deps={jobs:f.jobs,recovery:f.recovery,getSong:async()=>({id:f.key.songId,projectId:stableUuid('project')}),localDevelopment:false};
  const route={method:'GET',pathname:`/v1/songs/${f.key.songId}/continuation-jobs/${f.key.jobId}`,identity:{subject:'verified-owner'}};
  const read=await dispatchContinuationRoute(route,deps);assert.equal(read.body.job.savedResultRecovery.proofSha256,f.proofSha256);
  await assert.rejects(dispatchContinuationRoute({...route,identity:null},deps),e=>e.status===401);
  await assert.rejects(dispatchContinuationRoute({...route,identity:{subject:'other-owner'}},deps),e=>e.status===404);
  await assert.rejects(dispatchContinuationRoute({...route,method:'POST',pathname:route.pathname+'/recover',identity:{subject:'other-owner'},body:f.input},deps),/not eligible/);
  assert.equal(f.writes(),0);
  await dispatchContinuationRoute({...route,method:'POST',pathname:route.pathname+'/recovery-check',body:f.input},deps);assert.equal(f.writes(),0);
  const recovered=await dispatchContinuationRoute({...route,method:'POST',pathname:route.pathname+'/recover',body:f.input},deps);
  assert.equal(recovered.body.job.id,f.key.jobId);assert.equal(recovered.body.job.idempotencyKey,'same-request');assert.equal(recovered.body.job.savedResultRecovery.status,'queued');
  const repeated=await dispatchContinuationRoute({...route,method:'POST',pathname:route.pathname+'/recover',body:f.input},deps);assert.equal(repeated.body.reused,true);
});
test('unavailable recovery runtime does not hide historical job reads',async()=>{
  const {dispatchContinuationRoute}=await import('../src/continuation-api.mjs');const f=fixture(sha256Hex('verified-owner'));
  const result=await dispatchContinuationRoute({method:'GET',pathname:`/v1/songs/${f.key.songId}/continuation-jobs/${f.key.jobId}`,identity:{subject:'verified-owner'}},
    {jobs:f.jobs,getSong:async()=>({}),recovery:{observe:async()=>{throw new Error('Runtime not configured');}}});
  assert.equal(result.body.job.status,'failed');assert.equal(result.body.job.savedResultRecovery,undefined);assert.equal(f.writes(),0);
});
test('lost finalization acknowledgement resumes only registration under the original proof',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);let claim=await f.jobs.claimSavedResultRecovery('first'),loads=0,retains=0,commits=0;
  const work={jobs:f.jobs,execute:()=>assert.fail('Native generation forbidden'),restoreSavedResult:async()=>{loads++;return{};},retainResult:async()=>{retains++;return{audioAssetId:stableUuid('saved-audio')};},finalize:async()=>{if(++commits===1)throw new Error('Lost SQL acknowledgement');return{assetId:stableUuid('saved-audio')};}};
  await runContinuationJob({...work,claim});assert.equal(f.state().jobs[0].revalidation.status,'paused');assert.ok(f.state().jobs[0].retained);
  await f.recovery.recover(f.key,f.input);claim=await f.jobs.claimSavedResultRecovery('second');const result=await runContinuationJob({...work,claim});
  assert.equal(result.status,'completed');assert.equal(loads,1);assert.equal(retains,1);assert.equal(commits,2);assert.deepEqual(f.state().jobs[0].revalidation.originalFailure.error,f.original.error);
});
test('active revalidation may be checked read-only, but repeated recover never takes its lease',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);const claim=await f.jobs.claimSavedResultRecovery('original'),before=f.writes();
  await f.recovery.check(f.key,f.input);assert.equal(f.writes(),before);assert.equal((await f.recovery.recover(f.key,f.input)).reused,true);
  assert.equal(f.state().jobs[0].leaseToken,claim.leaseToken);assert.equal(f.writes(),before);
});

test('missing dispatch acknowledgement is recovered read-only without an acknowledgement write',async t=>{
  const f=await transportFixture(t),first=await f.transport.inspectSavedResult(f.job);f.blobs.delete(f.locations.request+'dispatch-ack.json');
  const second=await f.transport.inspectSavedResult(f.job);assert.equal(second.proofSha256,first.proofSha256);assert.ok(f.calls.every(x=>x==='GET'));
});
test('recovery proof remains exact after failure becomes preserved history',async t=>{
  const f=await transportFixture(t),first=await f.transport.inspectSavedResult(f.job);const originalFailure=structuredClone(f.job);
  f.job.revalidation={originalFailure};f.job.status='running';f.job.error=null;f.job.updatedAt=new Date().toISOString();
  const second=await f.transport.inspectSavedResult(f.job);assert.equal(second.proofSha256,first.proofSha256);
});
test('saved-only worker fences reject dispatch and remote-stop callbacks',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);const claim=await f.jobs.claimSavedResultRecovery('worker');
  await assert.rejects(f.jobs.beforeDispatch(claim.id,claim.leaseToken),e=>e.code==='continuation_dispatch_blocked');
  await assert.rejects(f.jobs.beforeStop(claim.id,claim.leaseToken),e=>e.code==='continuation_stop_blocked');
});
test('original failure evidence tampering cannot be read or resumed',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);f.mutate(job=>{job.revalidation.originalFailure.error.message='rewritten';});
  await assert.rejects(f.recovery.observe(f.key),/recovery evidence changed/);await assert.rejects(f.jobs.claimSavedResultRecovery('worker'),/recovery evidence changed/);
});

test('saved-result retry metadata stays bounded without a new attempt ceiling',async()=>{
  const f=fixture();
  for(let i=0;i<20;i++){
    await f.recovery.recover(f.key,f.input);const claim=await f.jobs.claimSavedResultRecovery('worker');
    await f.jobs.stop(claim.id,claim.leaseToken,{recovery:true,message:'Registration interrupted '+i});
  }
  const r=f.state().jobs[0].revalidation;assert.equal(r.attemptCount,20);assert.equal(r.attempts,undefined);
  assert.equal(r.latestAttempt.outcome.error.message,'Registration interrupted 19');assert.deepEqual(r.originalFailure.error,f.original.error);
  assert.equal(r.proofSha256,f.proofSha256);await f.recovery.recover(f.key,f.input);assert.equal(f.state().jobs[0].revalidation.attemptCount,21);
});
test('cancellation immediately after loading cleans the saved bundle before pausing',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);const claim=await f.jobs.claimSavedResultRecovery('worker'),controller=new AbortController();let cleanups=0,retains=0;
  await runContinuationJob({jobs:f.jobs,claim,signal:controller.signal,execute:()=>assert.fail('Native generation forbidden'),
    restoreSavedResult:async()=>{controller.abort(new Error('Worker stopping'));return{cleanup:async()=>{cleanups++;}};},
    retainResult:async()=>{retains++;assert.fail('Aborted recovery cannot persist');}});
  assert.equal(cleanups,1);assert.equal(retains,0);assert.equal(f.state().jobs[0].revalidation.status,'paused');
});

test('post-admission validation rejection pauses saved-only recovery without retention or inference',async()=>{
  const f=fixture();await f.recovery.recover(f.key,f.input);const claim=await f.jobs.claimSavedResultRecovery('worker');let cleanups=0;
  const outcome=await runContinuationJob({jobs:f.jobs,claim,execute:()=>assert.fail('Native generation forbidden'),restoreSavedResult:async()=>({cleanup:async()=>{cleanups++;}}),
    retainResult:async()=>{throw Object.assign(new Error('Invalid retained artifact'),{invalidResult:true});},finalize:()=>assert.fail('Invalid result cannot register')});
  assert.equal(outcome.status,'recovery_required');assert.equal(f.state().jobs[0].revalidation.status,'paused');assert.equal(f.state().jobs[0].retained,null);assert.equal(cleanups,1);
  assert.equal(await f.jobs.claim('boot')??await f.jobs.claimSavedResultRecovery('boot')??await f.jobs.claimRecovery('boot'),null);
});

test('generic job list never probes recovery metadata; exact selected requests still do',async()=>{
  const {dispatchContinuationRoute}=await import('../src/continuation-api.mjs');const f=fixture(sha256Hex('verified-owner'));let probes=0;
  const deps={jobs:f.jobs,recovery:{observe:async key=>{probes++;return f.recovery.observe(key);}},getSong:async()=>({id:f.key.songId})};
  const route={method:'GET',pathname:`/v1/songs/${f.key.songId}/continuation-jobs`,identity:{subject:'verified-owner'}};
  const generic=await dispatchContinuationRoute(route,deps);assert.equal(generic.body.jobs.length,1);assert.equal(generic.body.jobs[0].savedResultRecovery,undefined);assert.equal(probes,0);
  const exact=await dispatchContinuationRoute({...route,query:{idempotencyKey:'same-request'}},deps);assert.ok(exact.body.jobs[0].savedResultRecovery);assert.equal(probes,1);
  const selected=await dispatchContinuationRoute({...route,pathname:route.pathname+'/'+f.key.jobId},deps);assert.ok(selected.body.job.savedResultRecovery);assert.equal(probes,2);assert.equal(f.writes(),0);
});
