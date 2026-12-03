import { newId, sha256Hex } from './domain.mjs';
import { assetBlobName, deleteBlob, putBuffer, putFile } from './blob.mjs';
import { findAssetByHash, insertAssetRecord } from './repository.mjs';

const defaultStore={findAssetByHash,insertAssetRecord,deleteBlob,putBuffer,putFile};

async function reconcileAssetInsert(store,input,error){
  // An insert may have committed even when its acknowledgement was lost. A
  // failed or empty reconciliation is not proof that deleting bytes is safe.
  try{
    const saved=await store.findAssetByHash(input.sha256);
    if(saved)return {asset:saved,inserted:saved.id===input.id};
  }catch{}
  error.assetRecovery={id:input.id,sha256:input.sha256,blobName:input.blobName,state:'insert_outcome_unconfirmed_bytes_retained'};
  throw error;
}

export async function persistAsset({ bytes, contentType, durationMs = null, sampleRateHz = null, channels = null, metadata = {}, provenance = {}, createdAt = new Date() },store=defaultStore,hooks={}) {
  const sha256 = sha256Hex(bytes);
  const existing = await store.findAssetByHash(sha256);
  if (existing) return { asset: existing, inserted: false };

  const id = newId();
  const blobName = assetBlobName(id, sha256);
  await hooks.beforeUpload?.({id,sha256,blobName,byteCount:bytes.length,contentType});
  try{await store.putBuffer(blobName, bytes, contentType);}
  catch(error){error.assetRecovery={id,sha256,blobName,state:'upload_outcome_unconfirmed_bytes_retained'};throw error;}
  const input = {
    id, sha256, contentType, byteCount: bytes.length, durationMs,
    sampleRateHz, channels, blobName, metadata, provenance, createdAt
  };
  try {
    const saved = await store.insertAssetRecord(input);
    if (!saved.inserted && saved.asset.blobName !== blobName) await store.deleteBlob(blobName);
    return saved;
  } catch (error) {
    return reconcileAssetInsert(store,input,error);
  }
}

export async function persistFileAsset({ path, sha256, byteCount, contentType, durationMs = null, sampleRateHz = null, channels = null, metadata = {}, provenance = {}, createdAt = new Date() },store=defaultStore,hooks={}) {
  const existing = await store.findAssetByHash(sha256);
  if (existing) return { asset: existing, inserted: false };
  const id = newId();
  const blobName = assetBlobName(id, sha256);
  await hooks.beforeUpload?.({id,sha256,blobName,byteCount,contentType});
  try{await store.putFile(blobName, path, contentType, byteCount);}
  catch(error){error.assetRecovery={id,sha256,blobName,state:'upload_outcome_unconfirmed_bytes_retained'};throw error;}
  const input={id, sha256, contentType, byteCount, durationMs, sampleRateHz, channels,blobName,metadata,provenance,createdAt};
  try {
    const saved = await store.insertAssetRecord(input);
    if (!saved.inserted && saved.asset.blobName !== blobName) await store.deleteBlob(blobName);
    return saved;
  } catch (error) {
    return reconcileAssetInsert(store,input,error);
  }
}
