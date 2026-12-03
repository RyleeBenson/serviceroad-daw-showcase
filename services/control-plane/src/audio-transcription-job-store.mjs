import {mkdir,readFile,writeFile,link,unlink,rename} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {BlobServiceClient} from '@azure/storage-blob';
import {azureCredential} from './azure-credential.mjs';
import {config} from './config.mjs';
import {sha256Hex} from './domain.mjs';

const root=fileURLToPath(new URL('../work/transcription-job-transport/',import.meta.url));
const inputRoot=fileURLToPath(new URL('../work/transcription-inputs/',import.meta.url));
const MAX=64*1024*1024;
const UUID='[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const request=new RegExp(`^(?:transcription-dispatch|transcription-job-evidence)/${UUID}/${UUID}/[a-z_]+\\.json$`,'i');
const prepared=new RegExp(`^transcription-inputs/${UUID}/${UUID}/prepared-[a-f0-9]{64}\\.wav$`,'i');
function checkedName(name,write=false){
  if(typeof name!=='string'||!(name==='transcription-dispatch/admission.json'||request.test(name)||(!write&&prepared.test(name))))throw new Error('Invalid transcription transport object name.');
  return name;
}
const missing=e=>e?.statusCode===404&&e?.code==='BlobNotFound';
const conditional=e=>(e?.statusCode===409&&e?.code==='BlobAlreadyExists')||(e?.statusCode===412&&e?.code==='ConditionNotMet');
function bytes(value){if(!Buffer.isBuffer(value)||!value.length||value.length>MAX)throw new Error('Transport object exceeds byte bounds.');return value;}

/** Dedicated transport storage. Production never falls back to local files.
 * Blob write privilege is not an immutability guarantee; application creates are
 * conditional. CAS is exposed only for the single global admission object. */
export function createTranscriptionJobStore({production=config.production,rootDirectory=root,inputRootDirectory=inputRoot,containerClient,credential=azureCredential,storageAccount=config.storageAccount,storageContainer=config.storageContainer}={}){
  let client=containerClient;
  const blob=name=>{
    if(!client){
      if(!/^[a-z0-9]{3,24}$/.test(storageAccount)||!storageContainer)throw new Error('Private transcription Blob configuration is required.');
      client=new BlobServiceClient(`https://${storageAccount}.blob.core.windows.net`,typeof credential==='function'?credential():credential).getContainerClient(storageContainer);
    }
    return client.getBlockBlobClient(name);
  };
  const filename=name=>name.startsWith('transcription-inputs/')?path.join(inputRootDirectory,...name.split('/').slice(1)):path.join(rootDirectory,...name.split('/'));
  async function readVersioned(name,{maxBytes=MAX}={}){
    checkedName(name);if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX)throw new Error('Invalid transport read bound.');
    if(!production){try{const value=await readFile(filename(name));if(value.length>maxBytes)throw new Error('Transport object exceeds read bound.');return {bytes:value,etag:sha256Hex(value)};}catch(e){if(e.code==='ENOENT')return null;throw e;}}
    let response;try{response=await blob(name).download(0,maxBytes+1);}catch(e){if(missing(e))return null;throw e;}
    const stream=response.readableStreamBody;let size=0;const chunks=[];
    try{
      if(!stream||typeof stream[Symbol.asyncIterator]!=='function'||typeof response.etag!=='string')throw new Error('Incomplete transport Blob response.');
      if(response.contentLength!==undefined&&(!Number.isSafeInteger(response.contentLength)||response.contentLength<1||response.contentLength>maxBytes))throw new Error('Transport Blob exceeds read bound.');
      let total;
      if(response.contentRange!==undefined){const m=/^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);if(!m||Number(m[1])+1!==Number(m[2])||Number(m[2])>maxBytes)throw new Error('Incomplete transport Blob range.');total=Number(m[2]);}
      for await(const chunk of stream){size+=chunk.length;if(size>maxBytes)throw new Error('Transport Blob exceeds read bound.');chunks.push(Buffer.from(chunk));}
      if(size<1||(response.contentLength!==undefined&&size!==response.contentLength)||(total!==undefined&&size!==total))throw new Error('Incomplete transport Blob body.');
      return {bytes:Buffer.concat(chunks),etag:response.etag};
    }finally{stream?.destroy?.();}
  }
  async function create(name,value,contentType='application/json; charset=utf-8'){
    checkedName(name,true);bytes(value);
    if(name==='transcription-dispatch/admission.json')throw new Error('Admission uses compare-and-swap only.');
    if(production){try{await blob(name).uploadData(value,{conditions:{ifNoneMatch:'*'},blobHTTPHeaders:{blobContentType:contentType}});return {created:true};}catch(e){if(!conditional(e))throw e;}}
    else{
      const target=filename(name);await mkdir(path.dirname(target),{recursive:true,mode:0o700});const temp=`${target}.${randomUUID()}.tmp`;
      await writeFile(temp,value,{flag:'wx',mode:0o600,flush:true});
      try{await link(temp,target);return {created:true};}catch(e){if(e.code!=='EEXIST')throw e;}finally{await unlink(temp).catch(()=>{});}
    }
    const existing=await readVersioned(name);if(!existing||!existing.bytes.equals(value))throw new Error('Immutable transcription transport object conflicts.');
    return {created:false};
  }
  async function compareAndSwap(name,expectedEtag,value){
    if(checkedName(name,true)!=='transcription-dispatch/admission.json')throw new Error('Only global admission supports compare-and-swap.');bytes(value);
    if(expectedEtag!==null&&typeof expectedEtag!=='string')throw new Error('Expected admission ETag is required.');
    if(production){try{const result=await blob(name).uploadData(value,{conditions:expectedEtag===null?{ifNoneMatch:'*'}:{ifMatch:expectedEtag},blobHTTPHeaders:{blobContentType:'application/json; charset=utf-8'}});return {swapped:true,etag:result.etag};}catch(e){if(conditional(e))return {swapped:false};throw e;}}
    const target=filename(name);await mkdir(path.dirname(target),{recursive:true,mode:0o700});const lock=`${target}.lock`;
    try{await writeFile(lock,'locked',{flag:'wx',mode:0o600});}catch(e){if(e.code==='EEXIST')return {swapped:false};throw e;}
    try{
      const old=await readVersioned(name);if((old?.etag??null)!==expectedEtag)return {swapped:false};
      const temp=`${target}.${randomUUID()}.tmp`;await writeFile(temp,value,{flag:'wx',mode:0o600,flush:true});
      try{await rename(temp,target);}finally{await unlink(temp).catch(()=>{});}
      return {swapped:true,etag:sha256Hex(value)};
    }finally{await unlink(lock);}
  }
  return Object.freeze({read:async(name,options)=>(await readVersioned(name,options))?.bytes??null,readVersioned,create,compareAndSwap});
}
