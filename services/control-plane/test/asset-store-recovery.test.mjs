import test from 'node:test';
import assert from 'node:assert/strict';
import {persistAsset,persistFileAsset} from '../src/asset-store.mjs';
for(const mode of ['buffer','file']){
 const call=store=>mode==='buffer'?persistAsset({bytes:Buffer.from('owned render'),contentType:'audio/wav'},store):persistFileAsset({path:'/trusted/part.wav',sha256:'a'.repeat(64),byteCount:12,contentType:'audio/wav'},store);
 test(`${mode}: lost insert acknowledgement never deletes committed audio`,async()=>{
  let row,deleted=0,uploaded=0;
  const store={findAssetByHash:async()=>row??null,putBuffer:async()=>uploaded++,putFile:async()=>uploaded++,deleteBlob:async()=>deleted++,insertAssetRecord:async input=>{row={...input};throw new Error('ack lost');}};
  const result=await call(store);assert.equal(result.asset.id,row.id);assert.equal(result.inserted,true);assert.equal(deleted,0);assert.equal(uploaded,1);
 });
 test(`${mode}: uncertain insert and failed reconciliation retain staging identity`,async()=>{
  let reads=0,deleted=0;
  const store={findAssetByHash:async()=>{if(reads++)throw Error('database offline');return null;},putBuffer:async()=>{},putFile:async()=>{},deleteBlob:async()=>deleted++,insertAssetRecord:async()=>{throw new Error('ack lost');}};
  await assert.rejects(call(store),error=>error.message==='ack lost'&&error.assetRecovery?.state==='insert_outcome_unconfirmed_bytes_retained'&&Boolean(error.assetRecovery.blobName));
  assert.equal(deleted,0);
 });
}
test('uncertain upload preserves the allocated blob identity before SQL insertion',async()=>{
 let inserts=0,deletes=0;
 const store={findAssetByHash:async()=>null,putFile:async()=>{throw Error('upload ack lost');},insertAssetRecord:async()=>inserts++,deleteBlob:async()=>deletes++};
 await assert.rejects(persistFileAsset({path:'/trusted/part.wav',sha256:'a'.repeat(64),byteCount:12,contentType:'audio/wav'},store),e=>e.assetRecovery?.state==='upload_outcome_unconfirmed_bytes_retained'&&Boolean(e.assetRecovery.blobName));
 assert.equal(inserts,0);assert.equal(deletes,0);
});
test('durable upload intent is acknowledged before uploading bytes',async()=>{
 const order=[];let savedIntent;
 const store={findAssetByHash:async()=>null,putFile:async name=>{order.push('upload');assert.equal(name,savedIntent.blobName);},insertAssetRecord:async input=>{order.push('insert');return {inserted:true,asset:input};},deleteBlob:async()=>{throw Error('must not delete');}};
 await persistFileAsset({path:'/trusted/part.wav',sha256:'a'.repeat(64),byteCount:12,contentType:'audio/wav'},store,{beforeUpload:async intent=>{savedIntent=intent;order.push('intent');}});
 assert.deepEqual(order,['intent','upload','insert']);assert.ok(savedIntent.id);
});
