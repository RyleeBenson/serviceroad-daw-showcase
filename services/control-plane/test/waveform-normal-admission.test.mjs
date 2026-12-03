import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaveformJobs } from '../src/waveform-jobs.mjs';
import { dispatchWaveformRoute } from '../src/waveform-api.mjs';
import { stableUuid, sha256Hex } from '../src/domain.mjs';
const id=stableUuid, songId=id('acceptance-song'), ownerKey=sha256Hex('accepted-owner');
test('two owned sources and independent range/prompt/seed requests require no configuration change', async () => {
 let state={version:1,jobs:[],worker:null},etag=0;
 const store={async readVersioned(){return {etag:String(etag),value:structuredClone(state)}},async compareAndSwap(e,v){if(e!==String(etag))return false;state=structuredClone(v);etag++;return true;},async readArchive(){return null;}};
 const jobs=createWaveformJobs({store,enabled:true});
 await jobs.reportWorker({workerId:'offline',runtime:{synthetic:true},ready:true});
 const a={id:id('source-a'),sha256:'a'.repeat(64),byteCount:1000000},b={id:id('source-b'),sha256:'b'.repeat(64),byteCount:2000000};
 const assets=new Map([[a.id,a],[b.id,b]]);
 const deps={jobs,getSong:async()=>({id:songId,projectId:id('project')}),getAsset:async key=>assets.get(key),getSongAudioSource:async(s,key)=>s===songId&&assets.has(key)?{decodeSampleRateHz:48000,sampleCount:4800000}:null};
 const req={sourceAssetId:a.id,sourceSha256:a.sha256,sourceRegion:{startSample:0,endSample:480000,sampleRateHz:48000},mode:'reconstruction',style:'Instrumental guitar.',lyrics:'[instrumental]',seed:831006,narSteps:32};
 const call=(body,key,identity={subject:'accepted-owner'})=>dispatchWaveformRoute({method:'POST',pathname:`/v1/songs/${songId}/waveform-jobs`,body,idempotencyKey:key,identity},deps);
 const variants=[req,{...req,sourceAssetId:b.id,sourceSha256:b.sha256},{...req,sourceRegion:{startSample:2400000,endSample:3120000,sampleRateHz:48000}},{...req,style:'Neutral guitar recording.'},{...req,seed:831007}];
 const before=process.env.CONTROL_WAVEFORM_BUDGET_POLICY_JSON;const ids=[];
 for(let i=0;i<variants.length;i++){const key=`acceptance-request-${i}`,response=await call(variants[i],key);assert.equal(response.status,202);ids.push(response.body.job.id);const replay=await call(variants[i],key);assert.equal(replay.status,200);assert.equal(replay.body.job.id,response.body.job.id);await jobs.cancel({ownerKey,songId,jobId:response.body.job.id});}
 assert.equal(new Set(ids).size,5);assert.equal(process.env.CONTROL_WAVEFORM_BUDGET_POLICY_JSON,before);
 await assert.rejects(call({...req,style:'changed'},'acceptance-request-0'),e=>e.code==='idempotency_conflict');
 await assert.rejects(call({...req,sourceSha256:'c'.repeat(64)},'invalid-hash-req'));
 await assert.rejects(call({...req,sourceRegion:{startSample:0,endSample:4800001,sampleRateHz:48000}},'invalid-range-req'));
 await assert.rejects(call({...req,sourceAssetId:id('not-owned')},'invalid-owner-req'));
 await assert.rejects(call(req,'unauthenticated-req',null),e=>e.status===401);
 assert.equal((await jobs.list({ownerKey:sha256Hex('other-owner'),songId})).length,0);
 assert.equal(state.jobs.length,5);assert.ok(state.jobs.every(j=>j.financialBudget.schemaVersion==='waveform-integrity-v1'));
});
