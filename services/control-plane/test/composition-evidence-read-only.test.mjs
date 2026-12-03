import test from 'node:test';
import assert from 'node:assert/strict';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const runId=crypto.randomUUID(),attemptId=crypto.randomUUID();
const payload={output:{test:true},evidence:{status:'completed'}};
const receipt={schemaVersion:1,runId,attemptId,eventType:'completed',payload,payloadSha256:sha256Hex(stableJson(payload))};
function store(events){
  const calls=[];
  const result=createCompositionEvidenceStore({production:true,blobStore:{downloadBlob:async()=>{calls.push('blob-read');throw Object.assign(Error('missing'),{statusCode:404,code:'BlobNotFound'});},putBuffer:async()=>assert.fail('Read-only lookup must never publish hydration')},historicalReader:async()=>{calls.push('sql-read');return events;}});
  return{result,calls};
}
test('read-only evidence lookup authenticates SQL fallback without publishing any Blob hydration',async()=>{
  const {result,calls}=store([receipt]);assert.deepEqual(await result.readEventReadOnly({runId,attemptId,eventType:'completed'}),receipt);
  assert.deepEqual(calls,['blob-read','sql-read']);assert.equal(await result.readEventReadOnly({runId,attemptId,eventType:'failed'}),null);
});
test('read-only evidence lookup rejects corrupt or duplicate historical receipts without a write',async()=>{
  for(const events of [[{...receipt,payloadSha256:'0'.repeat(64)}],[receipt,receipt],[{...receipt,attemptId:crypto.randomUUID()}]]){
    const {result}=store(events);await assert.rejects(result.readEventReadOnly({runId,attemptId,eventType:'completed'}),/integrity check/);
  }
});
