import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,writeFile} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {appendCompositionEvidence,recoverCompositionEvidence,readCompositionEvidenceEvent} from '../src/composition-evidence-store.mjs';
const runId='11111111-1111-4111-8111-111111111111',attemptId='22222222-2222-4222-8222-222222222222';
test('local composer receipt is immutable, hash checked and recoverable across close/reopen',async()=>{const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-composition-evidence-'));try{const request={rootDirectory,runId,attemptId,eventType:'completed',payload:{output:{notes:[60]},evidence:{status:'completed'}}};await appendCompositionEvidence(request);await appendCompositionEvidence(request);assert.deepEqual(await recoverCompositionEvidence({rootDirectory,runId,attemptId}),request.payload);await assert.rejects(appendCompositionEvidence({...request,payload:{output:{notes:[61]}}}),/different content/);await writeFile(path.join(rootDirectory,runId,attemptId,'completed.json'),JSON.stringify({runId,attemptId,payload:request.payload,payloadSha256:'changed'}));await assert.rejects(recoverCompositionEvidence({rootDirectory,runId,attemptId}),/integrity check/);}finally{await rm(rootDirectory,{recursive:true,force:true});}});
test('a semantically rejected provider output is retained but never reused as a completed unit',async()=>{const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-composition-evidence-'));try{await appendCompositionEvidence({rootDirectory,runId,attemptId,eventType:'completed',payload:{output:{bad:true}}});await appendCompositionEvidence({rootDirectory,runId,attemptId,eventType:'validation_failed',payload:{error:'Missing part'}});assert.equal(await recoverCompositionEvidence({rootDirectory,runId,attemptId}),null);}finally{await rm(rootDirectory,{recursive:true,force:true});}});

test('historical start and failure event readers authenticate exact envelopes without reclassifying attempts',async()=>{
  const rootDirectory=await mkdtemp(path.join(os.tmpdir(),'sr-composition-event-'));
  try{
    const payload={evidence:null,output:null,error:{code:23,message:'Interrupted'}};
    await appendCompositionEvidence({rootDirectory,runId,attemptId,eventType:'failed',payload});
    const receipt=await readCompositionEvidenceEvent({rootDirectory,runId,attemptId,eventType:'failed'});assert.deepEqual(receipt.payload,payload);assert.equal(receipt.eventType,'failed');
    assert.equal(await readCompositionEvidenceEvent({rootDirectory,runId,attemptId,eventType:'completed'}),null);
    receipt.payload.error.message='changed';await writeFile(path.join(rootDirectory,runId,attemptId,'failed.json'),JSON.stringify(receipt));
    await assert.rejects(readCompositionEvidenceEvent({rootDirectory,runId,attemptId,eventType:'failed'}),/integrity check/);
  }finally{await rm(rootDirectory,{recursive:true,force:true});}
});
