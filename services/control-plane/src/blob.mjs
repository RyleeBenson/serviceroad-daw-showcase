import { azureCredential } from './azure-credential.mjs';
import { BlobServiceClient } from '@azure/storage-blob';
import { config, requireBlobConfig } from './config.mjs';

let client;
function containerClient() {
  requireBlobConfig();
  if (!client) {
    client = new BlobServiceClient(
      `https://${config.storageAccount}.blob.core.windows.net`,
      azureCredential()
    );
  }
  return client.getContainerClient(config.storageContainer);
}

export function assetBlobName(assetId, sha256) {
  return `assets/${sha256.slice(0, 2)}/${assetId}/${sha256}`;
}

export async function putBuffer(name, bytes, contentType, options = {}) {
  const blob = containerClient().getBlockBlobClient(name);
  await blob.uploadData(bytes, {
    abortSignal: options.abortSignal,
    blobHTTPHeaders: { blobContentType: contentType },
    conditions: { ifNoneMatch: '*' }
  });
  return { name };
}

export async function putFile(name, path, contentType, byteCount) {
  const blob = containerClient().getBlockBlobClient(name);
  await blob.uploadFile(path, {
    blobHTTPHeaders: { blobContentType: contentType },
    conditions: { ifNoneMatch: '*' },
    onProgress: undefined,
    maxSingleShotSize: Math.min(byteCount, 8 * 1024 * 1024)
  });
  return { name };
}

export async function deleteBlob(name) {
  try { await containerClient().deleteBlob(name, { deleteSnapshots: 'include' }); }
  catch (error) { if (error?.statusCode !== 404) throw error; }
}

export async function downloadBlob(name, offset, count, options = {}) {
  const blob = containerClient().getBlobClient(name);
  return blob.download(offset, count, options);
}

export async function blobExists(name) {
  return containerClient().getBlobClient(name).exists();
}

/** One bounded, prefix-scoped page; callers own namespace authorization. */
export async function listBlobNamesPage({prefix,cursor,limit=100}) {
  if(typeof prefix!=='string'||!prefix.endsWith('/')||prefix.length>1024)throw new Error('A bounded Blob prefix is required.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('Invalid Blob page limit.');
  if(cursor!==undefined&&cursor!==null&&(typeof cursor!=='string'||cursor.length>8192))throw new Error('Invalid Blob page cursor.');
  const iterator=containerClient().listBlobsFlat({prefix}).byPage({continuationToken:cursor||undefined,maxPageSize:limit});
  const page=await iterator.next();
  if(page.done)return {names:[],cursor:null};
  return {names:(page.value.segment?.blobItems??[]).map(item=>item.name),cursor:page.value.continuationToken||null};
}
