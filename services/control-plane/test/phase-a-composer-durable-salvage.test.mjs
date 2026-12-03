import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {blobEvidenceFixture} from './helpers/blob-evidence-fixture.mjs';
import {makeCompositionUnknownStreamRecoveryFixture} from './helpers/composition-unknown-stream-recovery-fixture.mjs';

function fixture({blobFailure=false,sqlFailure=false}={}){
  const f=makeCompositionUnknownStreamRecoveryFixture(),blobs=blobEvidenceFixture(),snapshots=[],sqlEvents=[];
  f.run.state.units=[];f.run.state.attempts=[];f.run.state.failure=null;f.run.status='running';f.run.leaseToken=randomUUID();
  const evidence={status:'completed',outcome:'completed',output:[{text:' exact completed output '} ]},output={occurrenceId:'opening',voices:[],events:[],harmony:[],motifs:[],grooveMap:[]};
  const originalPut=blobs.blobStore.putBuffer;
  blobs.blobStore.putBuffer=async(name,...args)=>{if(blobFailure&&name.endsWith('/completed.json'))throw Error('Blob completion failure');return originalPut(name,...args);};
  const evidenceStore=createCompositionEvidenceStore({production:true,blobStore:blobs.blobStore,historicalReader:async()=>[]});
  const calls={provider:0,validate:0,begin:0,save:0};
  const options={evidenceStore,repo:{checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async input=>{
    if(sqlFailure&&input.eventType==='completed')throw Error('SQL completion failure');
    const row={...structuredClone(input),id:randomUUID()};sqlEvents.push(row);return row;
  }},invoke:async()=>{calls.provider++;return{value:output,evidence};},validateUnit:value=>{calls.validate++;return value;},assemble:({units})=>({schemaVersion:3,units,events:[]}),
    begin:async()=>{calls.begin++;assert.fail('No new request');},save:async()=>{calls.save++;assert.fail('No proposal');},observe:()=>{}};
  return{...f,blobs,snapshots,sqlEvents,evidence,output,evidenceStore,calls,options};
}

for(const [blobFailure,sqlFailure] of [[true,false],[false,true],[true,true]])test(`completed response holds without another provider request: Blob ${blobFailure?'fails':'succeeds'}, SQL ${sqlFailure?'fails':'succeeds'}`,async()=>{
  const f=fixture({blobFailure,sqlFailure}),result=await executeCompositionRun(f.run,f.options);
  assert(result.failure);assert.deepEqual(f.calls,{provider:1,validate:0,begin:0,save:0});
  const final=f.snapshots.at(-1),attempt=final.state.attempts.at(-1);
  assert.equal(final.status,'review_required');assert.equal(final.state.units.length,0);assert.equal(final.state.attempts.length,1);
  const completed=f.sqlEvents.find(event=>event.eventType==='completed');
  assert.equal(Boolean(completed),!sqlFailure);
  if(completed)assert.deepEqual(completed.payload,{output:f.output,evidence:f.evidence});
  if(blobFailure){
    assert.equal(result.failure.code,'composition_completion_persistence_failed');
    assert.deepEqual(attempt.output,f.output);assert.deepEqual(attempt.evidence,f.evidence);assert.equal(attempt.evidenceDurablyReconciled,false);
    assert(!attempt.evidenceRef.localEvents.some(event=>event.eventType==='completed'));
    assert(!f.sqlEvents.some(event=>event.eventType==='validation_failed'||event.eventType==='failed'));
    assert.equal(attempt.evidenceRef.providerAttemptEventIds.length,sqlFailure?1:2);
  }else{
    assert.match(result.failure.message,/SQL completion failure/);
    assert.deepEqual(await f.evidenceStore.recover({runId:f.run.id,attemptId:attempt.id}),{output:f.output,evidence:f.evidence});
  }
});

test('a failed started Blob receipt is never salvaged into permission to dispatch',async()=>{
  const f=fixture();f.blobs.blobStore.putBuffer=async()=>{throw Error('Blob entirely unavailable');};
  const result=await executeCompositionRun(f.run,f.options);
  assert.match(result.failure.message,/Blob entirely unavailable/);assert.equal(f.calls.provider,0);assert.equal(f.sqlEvents.length,0);
});

test('a completed response is retained even when SQL fails to confirm its salvage write',async()=>{
  const f=fixture({blobFailure:true});f.options.repo.recordCompositionProviderAttempt=async input=>input.eventType==='completed'?null:{id:randomUUID()};
  const result=await executeCompositionRun(f.run,f.options);
  assert.equal(result.failure.code,'composition_completion_persistence_failed');assert.match(result.failure.message,/neither receipt store confirmed/);
  assert.equal(f.calls.provider,1);assert.deepEqual(f.snapshots.at(-1).state.attempts.at(-1).output,f.output);
});

test('a Blob-failed retry completion salvaged in SQL is hydrated after replacement and recovered with zero new provider calls',async()=>{
  const {persistAndClaimUnknownStreamFixtureDecision,unknownStreamFixtureHash}=await import('./helpers/composition-unknown-stream-recovery-fixture.mjs');
  const f=makeCompositionUnknownStreamRecoveryFixture(),decision=persistAndClaimUnknownStreamFixtureDecision(f),blobs=blobEvidenceFixture(),sqlEvents=[],snapshots=[];
  const originalPut=blobs.blobStore.putBuffer,output={occurrenceId:'ending',voices:[],events:[],harmony:[],motifs:[],grooveMap:[]},evidence={status:'completed',outcome:'completed'};
  const writer=createCompositionEvidenceStore({production:true,blobStore:blobs.blobStore,historicalReader:async()=>[]});
  await writer.append(f.startedReceipt);await writer.append(f.unknownReceipt);
  blobs.blobStore.putBuffer=async(name,...args)=>{if(name.endsWith('/completed.json'))throw Error('Blob completion unavailable');return originalPut(name,...args);};
  let providerCalls=0;
  const repo={checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async input=>{
    const previous=sqlEvents.find(event=>event.attemptId===input.attemptId&&event.eventType===input.eventType);
    if(previous){assert.deepEqual(previous.payload,input.payload);return previous;}
    const row={...structuredClone(input),id:randomUUID()};sqlEvents.push(row);return row;
  }};
  const common={repo,validateUnit:value=>value,assemble:({units})=>({schemaVersion:3,units,events:[]}),invoke:async()=>{providerCalls++;return{value:output,evidence};},begin:async()=>assert.fail('No new proposal request'),save:async()=>assert.fail('No proposal'),observe:()=>{}};
  const first=await executeCompositionRun(f.run,{...common,evidenceStore:writer,unknownSectionRetry:{decisionId:decision.id,decisionSha256:decision.decisionSha256,sourceAttemptId:decision.attemptId,stage:decision.stage,occurrenceId:decision.occurrenceId}});
  assert.equal(first.failure.code,'composition_completion_persistence_failed');assert.equal(providerCalls,1);
  const interrupted=snapshots.at(-1).state,attachment=interrupted.unknownStreamAttachments[0];assert.equal(interrupted.units.length,1);
  blobs.blobStore.putBuffer=originalPut;let sqlReads=0;
  const replacement=createCompositionEvidenceStore({production:true,blobStore:blobs.blobStore,historicalReader:async({runId,attemptId})=>{
    sqlReads++;return sqlEvents.filter(event=>event.runId===runId&&event.attemptId===attemptId).map(event=>({schemaVersion:1,runId,attemptId,eventType:event.eventType,payload:event.payload,payloadSha256:unknownStreamFixtureHash(event.payload)}));
  }});
  const result=await executeCompositionRun({...f.run,state:interrupted,leaseToken:'replacement-lease'},{...common,evidenceStore:replacement,savedResponseRecovery:{attemptId:attachment.retryAttemptId,stage:attachment.stage,occurrenceId:attachment.occurrenceId,attachmentSha256:attachment.attachmentSha256}});
  assert.equal(result.status,'review_required',JSON.stringify(result));assert.equal(result.recoveredOccurrenceId,'ending');assert.equal(providerCalls,1);assert.equal(sqlReads,1);assert.equal(snapshots.at(-1).state.units.length,2);
});
