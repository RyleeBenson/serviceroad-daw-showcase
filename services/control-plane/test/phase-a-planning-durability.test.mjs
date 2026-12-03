import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {createPlanningEvidenceStore} from '../src/planning-evidence-store.mjs';
import {referenceSetHash} from '../src/musical-plan.mjs';
import {blobEvidenceFixture} from './helpers/blob-evidence-fixture.mjs';
import {makeCompositionUnknownStreamRecoveryFixture} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

function fixture(){
  const f=makeCompositionUnknownStreamRecoveryFixture(),blobs=blobEvidenceFixture(),requestId=randomUUID(),baseRevisionId=f.run.state.baseRevisionId,songId=f.run.songId;
  const brief='The exact original brief',style='The exact original style',calls={invoke:0,append:0,start:0,notices:[]};
  const request={id:requestId,content:brief,context:{basePlanRevisionId:baseRevisionId,planningInput:{style,writeOriginalLyrics:false,referenceIdentities:[],referenceSetSha256:referenceSetHash([])}}};
  const response={musicalPlan:f.planDocument.musicalPlan,draftLyrics:null},evidence={status:'completed',output:[{text:' exact provider reply '}]};
  const recovery={request,candidateNotice:null};
  const options={song:async()=>({id:songId}),plan:async()=>({currentRevision:{id:baseRevisionId,document:f.planDocument}}),repo:{listMusicReferences:async()=>[]},
    planningEvidenceStore:createPlanningEvidenceStore({production:true,blobStore:blobs.blobStore}),planningRecovery:async()=>recovery,
    beginPlan:async input=>{const id=++calls.start===1?requestId:randomUUID();if(id===requestId)request.context.planningInput=structuredClone(input.planningInput);return{thread:{id:randomUUID()},message:{id}};},
    invoke:async()=>{calls.invoke++;return {value:response,evidence};},
    notice:async input=>{calls.notices.push(structuredClone(input));},
    append:async input=>{calls.append++;return{currentRevision:{id:randomUUID(),document:input.document}};}};
  const action=(recover=false)=>dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/musical-plan`,body:{baseRevisionId,brief,style,...(recover?{recoverRequestId:requestId,acknowledgeUnfinishedPlanning:true}:{})}},options);
  return{f,blobs,requestId,baseRevisionId,songId,request,response,evidence,recovery,options,calls,action};
}

test('planning cannot invoke a provider before an immutable durable started receipt is saved',async()=>{
  const f=fixture();f.blobs.blobStore.putBuffer=async()=>{throw Error('Blob write permission denied');};
  await assert.rejects(f.action(),/Blob write permission denied/);
  assert.equal(f.calls.invoke,0);assert.equal(f.calls.append,0);assert.equal(f.calls.notices.length,0);assert.equal(f.blobs.blobs.size,0);
});

test('planning started receipt exists at dispatch and its immutable completion is retained through SQL outage and replacement',async t=>{
  const f=fixture(),rootDirectory=await mkdtemp(path.join(os.tmpdir(),'planning-restarted-'));t.after(()=>rm(rootDirectory,{force:true,recursive:true}));
  f.options.invoke=async()=>{
    assert([...f.blobs.blobs.keys()].some(key=>key.endsWith('/started.json')));f.calls.invoke++;return{value:f.response,evidence:f.evidence};
  };
  f.options.notice=async()=>{throw Error('SQL candidate write outage');};
  await assert.rejects(f.action(),/SQL candidate write outage/);assert.equal(f.calls.invoke,1);assert.equal(f.calls.append,0);
  f.options.planningEvidenceStore=createPlanningEvidenceStore({production:true,blobStore:f.blobs.blobStore,rootDirectory});
  f.options.notice=async input=>f.calls.notices.push(input);
  const result=await f.action(true);assert.equal(result.status,201);assert.equal(f.calls.invoke,1);assert.equal(f.calls.append,1);
  assert.deepEqual(f.calls.notices[0].context.plannerResponse,f.response);assert.deepEqual(await readdir(rootDirectory),[]);
});

test('historical SQL planning candidate remains first and enables zero-call salvage when Blob completion writes fail',async()=>{
  const f=fixture(),originalPut=f.blobs.blobStore.putBuffer;
  f.blobs.blobStore.putBuffer=async(name,...args)=>{if(name.endsWith('/completed.json'))throw Error('Blob completion unavailable');return originalPut(name,...args);};
  f.options.notice=async input=>{f.calls.notices.push(input);if(input.context.planningStatus==='candidate_received')f.recovery.candidateNotice={context:structuredClone(input.context)};};
  let lost=true;
  f.options.append=async input=>{if(lost){lost=false;throw Error('Revision checkpoint lost');}f.calls.append++;return{currentRevision:{id:randomUUID(),document:input.document}};};
  await assert.rejects(f.action(),/Revision checkpoint lost/);assert.equal(f.calls.invoke,1);assert.deepEqual(f.recovery.candidateNotice.context.plannerResponse,f.response);
  const store=createPlanningEvidenceStore({production:true,blobStore:f.blobs.blobStore});
  f.options.planningEvidenceStore={...store,recover:async()=>assert.fail('The historical SQL candidate must be used first'),start:async()=>assert.fail('A saved candidate must not dispatch')};
  assert.equal((await f.action(true)).status,201);assert.equal(f.calls.invoke,1);assert.equal(f.calls.append,1);
});

test('if both completion stores fail, planning returns its exact candidate and does not retry',async()=>{
  const f=fixture(),put=f.blobs.blobStore.putBuffer;
  f.blobs.blobStore.putBuffer=async(name,...args)=>{if(name.endsWith('/completed.json'))throw Error('Blob completion unavailable');return put(name,...args);};
  f.options.notice=async()=>{throw Error('SQL unavailable');};
  await assert.rejects(f.action(),error=>{
    assert.equal(error.code,'planning_candidate_persistence_failed');assert.deepEqual(error.details.plannerResponse,f.response);assert.deepEqual(error.details.providerEvidence,f.evidence);return true;
  });
  assert.equal(f.calls.invoke,1);assert.equal(f.calls.append,0);
});
