import {mkdir,open,writeFile,rename,link,unlink,readdir} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {STAGE_PAYLOAD_NAMESPACES,assertStageTerminalHeadroom,encodeStagePayloadHead,hydrateStagePayloadHead} from './production-stage-payloads.mjs';

export const PRODUCTION_STAGE_MAX_BYTES=16*1024*1024;
const conflict=error=>(error?.statusCode===412&&error?.code==='ConditionNotMet')||(error?.statusCode===409&&error?.code==='BlobAlreadyExists');
const prefix=songId=>`production-stages/v1/${requireUuid(songId,'songId')}/`;
const name=(songId,id)=>`${prefix(songId)}${requireUuid(id,'candidateId')}.json`;

/** The private Blob container is production authority. A local file backend is
 * explicit development infrastructure, never a fallback after a Blob failure. */
export function createProductionStageStore({production=true,rootDirectory,containerClient,storageAccount,storageContainer,credential,namespace='production-stages'}={}){
 if(!['production-stages','contextual-part-stages','contextual-source-preparation','continuation-source-preparation','invalid-proposal-revisions','stem-separation-stages','delegated-composition-stages','audio-plan-stages','coproducer-proposal-stages','aggregate-financial-stages','transcription-renders'].includes(namespace))throw new Error('Unsupported durable stage namespace.');
 const stageName=(songId,id)=>name(songId,id).replace(/^production-stages\//,`${namespace}/`);
 const stagePrefix=songId=>prefix(songId).replace(/^production-stages\//,`${namespace}/`);
 const externalPayloads=STAGE_PAYLOAD_NAMESPACES.includes(namespace);
 let client=containerClient;
 async function container(){
  if(!client){
   if(!/^[a-z0-9]{3,24}$/.test(storageAccount??'')||!storageContainer||!credential)throw new Error('Private stage Blob configuration is required.');
   const {BlobServiceClient}=await import('@azure/storage-blob');
   client=new BlobServiceClient(`https://${storageAccount}.blob.core.windows.net`,credential).getContainerClient(storageContainer);
  }
  return client;
 }
 function local(songId,id){if(!rootDirectory||!path.isAbsolute(rootDirectory))throw new Error('An absolute stage spool is required.');return path.join(rootDirectory,requireUuid(songId,'songId'),`${requireUuid(id,'candidateId')}.json`);}
 function localPayload(blobName){
  if(!rootDirectory||!path.isAbsolute(rootDirectory))throw new Error('An absolute stage spool is required.');
  const parts=blobName.split('/');
  if(parts.length!==5||parts[0]!==`${namespace}-payloads`||parts[1]!=='v1'||!/^[a-f0-9]{64}\.bin$/.test(parts[4]))throw new Error('Invalid stage payload name.');
  return path.join(rootDirectory,'.payloads',namespace,requireUuid(parts[2],'songId'),requireUuid(parts[3],'candidateId'),parts[4]);
 }
 async function readObject(blobName,filename,maxBytes,{requireEtag=false}={}){
  if(!production){
   let file;try{file=await open(filename,'r');}catch(error){if(error.code==='ENOENT')return null;throw error;}
   try{
    const stat=await file.stat();if(!stat.isFile()||!stat.size||stat.size>maxBytes)throw new Error('Stage object exceeds its bound.');
    const buffer=Buffer.allocUnsafe(stat.size+1);let size=0;
    // The one-byte sentinel detects concurrent growth without an unbounded
    // readFile allocation, even if the file changes after stat.
    while(size<buffer.length){const {bytesRead}=await file.read(buffer,size,buffer.length-size,null);if(!bytesRead)break;size+=bytesRead;}
    if(size!==stat.size)throw new Error('Incomplete stage object body.');
    const bytes=buffer.subarray(0,size);return {bytes,etag:sha256Hex(bytes)};
   }finally{await file.close();}
  }
  let response;
  try{response=await(await container()).getBlockBlobClient(blobName).download(0,maxBytes+1);}catch(error){if(error?.statusCode===404&&error?.code==='BlobNotFound')return null;throw error;}
  const stream=response.readableStreamBody;
  try{
   if((requireEtag&&!response.etag)||!stream||typeof stream[Symbol.asyncIterator]!=='function'||response.contentLength===undefined&&response.contentRange===undefined)throw new Error('Incomplete stage object response.');
   if(response.contentLength!==undefined&&(!Number.isSafeInteger(response.contentLength)||response.contentLength<1||response.contentLength>maxBytes))throw new Error('Stage object exceeds its bound.');
   let total;
   if(response.contentRange!==undefined){const match=/^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);if(!match||!Number.isSafeInteger(+match[1])||!Number.isSafeInteger(+match[2])||+match[2]<1||+match[1]+1!==+match[2]||+match[2]>maxBytes)throw new Error('Incomplete stage object range.');total=+match[2];}
   const chunks=[];let size=0;
   for await(const chunk of stream){if(!(chunk instanceof Uint8Array))throw new Error('Invalid stage object bytes.');size+=chunk.length;if(size>maxBytes)throw new Error('Stage object exceeds its bound.');chunks.push(Buffer.from(chunk));}
   if(!size||(response.contentLength!==undefined&&size!==response.contentLength)||(total!==undefined&&size!==total))throw new Error('Incomplete stage object body.');
   return {bytes:Buffer.concat(chunks,size),etag:response.etag};
  }finally{stream?.destroy?.();}
 }
 async function readHeadVersioned(songId,id){return readObject(stageName(songId,id),production?null:local(songId,id),PRODUCTION_STAGE_MAX_BYTES,{requireEtag:true});}
 async function payloadBytes(blobName,maxBytes){return(await readObject(blobName,production?null:localPayload(blobName),maxBytes))?.bytes??null;}
 async function putImmutablePayload(blobName,bytes){
  if(production){
   try{await(await container()).getBlockBlobClient(blobName).uploadData(bytes,{conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:'application/octet-stream'}});}
   catch(error){if(!conflict(error))throw error;}
  }else{
   const target=localPayload(blobName),temporary=`${target}.${randomUUID()}.tmp`;
   await mkdir(path.dirname(target),{recursive:true,mode:0o700});
   await writeFile(temporary,bytes,{flag:'wx',mode:0o600,flush:true});
   try{await link(temporary,target);}catch(error){if(error.code!=='EEXIST')throw error;}finally{await unlink(temporary).catch(()=>{});}
  }
  // Read back successful creates too. Payload publication must be confirmed
  // before a mutable head can reference these exact immutable bytes.
  const saved=await payloadBytes(blobName,bytes.length);
  if(!saved||!saved.equals(bytes))throw new Error('An immutable stage payload could not be verified.');
 }
 async function readVersioned(songId,id){
  const found=await readHeadVersioned(songId,id);if(!found)return null;
  const value=externalPayloads?await hydrateStagePayloadHead({namespace,songId,candidateId:id},found.bytes,payloadBytes):JSON.parse(found.bytes);
  return {value,etag:found.etag};
 }
 async function compareAndSwap(songId,id,etag,value){
  const blobName=stageName(songId,id),logicalBytes=Buffer.from(stableJson(value));
  if(externalPayloads)assertStageTerminalHeadroom({namespace,songId,candidateId:id},value,logicalBytes.length);
  const bytes=externalPayloads?await encodeStagePayloadHead({namespace,songId,candidateId:id},logicalBytes,putImmutablePayload):logicalBytes;
  if(!bytes.length||bytes.length>PRODUCTION_STAGE_MAX_BYTES)throw new Error('Stage manifest exceeds its bound.');
  if(production){try{await(await container()).getBlockBlobClient(blobName).uploadData(bytes,{conditions:etag===null?{ifNoneMatch:'*'}:{ifMatch:etag},blobHTTPHeaders:{blobContentType:'application/json'}});return true;}catch(error){if(conflict(error))return false;throw error;}}
  const target=local(songId,id),lock=`${target}.lock`,temporary=`${target}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(target),{recursive:true,mode:0o700});
  try{await writeFile(lock,String(process.pid),{flag:'wx',mode:0o600});}catch(error){if(error.code==='EEXIST')return false;throw error;}
  try{const current=await readHeadVersioned(songId,id);if((current?.etag??null)!==etag)return false;await writeFile(temporary,bytes,{flag:'wx',mode:0o600,flush:true});await rename(temporary,target);return true;}
  finally{await unlink(temporary).catch(()=>{});await unlink(lock);}
 }
 async function list(songId,{limit=25,cursor=null}={}){
  const songPrefix=stagePrefix(songId);
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||cursor!==null&&(typeof cursor!=='string'||cursor.length>8192))throw new Error('Invalid stage history page.');
  if(production){
   const pages=(await container()).listBlobsFlat({prefix:songPrefix}).byPage({maxPageSize:limit,...(cursor?{continuationToken:cursor}:{})});
   const {value,done}=await pages.next();if(done)return {candidateIds:[],cursor:null};
   const candidateIds=(value.segment?.blobItems??[]).map(item=>{if(!item.name.startsWith(songPrefix)||!item.name.endsWith('.json'))throw new Error('Stage history escaped its Song.');return requireUuid(item.name.slice(songPrefix.length,-5),'candidateId');});
   if(candidateIds.length>limit)throw new Error('Stage history exceeded its requested bound.');
   return {candidateIds,cursor:value.continuationToken||null};
  }
  if(cursor)requireUuid(cursor,'cursor');
  // Resolve the directory through the same validated local path, including when empty.
  const directory=path.dirname(local(songId,'00000000-0000-4000-8000-000000000000'));
  let entries;try{entries=await readdir(directory,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return {candidateIds:[],cursor:null};throw error;}
  const ids=entries.filter(entry=>entry.isFile()&&/^[0-9a-f-]{36}\.json$/.test(entry.name)).map(entry=>requireUuid(entry.name.slice(0,-5),'candidateId')).filter(id=>!cursor||id>cursor).sort();
  const candidateIds=ids.slice(0,limit);return {candidateIds,cursor:ids.length>limit?candidateIds.at(-1):null};
 }
 // Bounded global discovery is only for the normal stem queue. Existing stage
 // namespaces retain their Song-scoped APIs and cannot be enumerated here.
 async function listAll({limit=16,cursor=null}={}){
  if(namespace!=='stem-separation-stages')throw new Error('Global stage discovery is not enabled for this namespace.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||cursor!==null&&(typeof cursor!=='string'||cursor.length>8192))throw new Error('Invalid stage queue page.');
  const queuePrefix=`${namespace}/v1/`;
  if(production){
   const pages=(await container()).listBlobsFlat({prefix:queuePrefix}).byPage({maxPageSize:limit,...(cursor?{continuationToken:cursor}:{})});
   const {value,done}=await pages.next();if(done)return {entries:[],cursor:null};
   const entries=(value.segment?.blobItems??[]).map(item=>{
    if(!item.name.startsWith(queuePrefix)||!item.name.endsWith('.json'))throw new Error('Stage queue escaped its namespace.');
    const parts=item.name.slice(queuePrefix.length,-5).split('/');
    if(parts.length!==2)throw new Error('Invalid queued stage path.');
    return {songId:requireUuid(parts[0],'songId'),candidateId:requireUuid(parts[1],'candidateId')};
   });
   if(entries.length>limit)throw new Error('Stage queue exceeded its requested bound.');
   return {entries,cursor:value.continuationToken||null};
  }
  if(!rootDirectory||!path.isAbsolute(rootDirectory))throw new Error('An absolute stage spool is required.');
  if(cursor&&!/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/i.test(cursor))throw new Error('Invalid local queue cursor.');
  let directories;try{directories=await readdir(rootDirectory,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return {entries:[],cursor:null};throw error;}
  const keys=[];
  for(const dir of directories.filter(entry=>entry.isDirectory()&&/^[a-f0-9-]{36}$/i.test(entry.name))){
   const songId=requireUuid(dir.name,'songId'), page=await list(songId,{limit:100});
   // Local infrastructure is explicitly bounded; do not silently omit history.
   if(page.cursor)throw new Error('Local stem queue exceeds its per-Song development bound.');
   for(const id of page.candidateIds)if(!cursor||`${songId}/${id}`>cursor)keys.push(`${songId}/${id}`);
  }
  keys.sort();const chosen=keys.slice(0,limit);
  return {entries:chosen.map(key=>{const [songId,candidateId]=key.split('/');return {songId,candidateId};}),cursor:keys.length>limit?chosen.at(-1):null};
 }
 return Object.freeze({readVersioned,compareAndSwap,list,listAll});
}
