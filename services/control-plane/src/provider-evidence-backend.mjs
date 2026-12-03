import {mkdir,readFile,writeFile,link,unlink,opendir} from 'node:fs/promises';
import path from 'node:path';
import {newId,requireUuid} from './domain.mjs';
import {config} from './config.mjs';
import {putBuffer,downloadBlob,listBlobNamesPage} from './blob.mjs';

// Includes the complete provider request, response, and receipt envelope. Never
// let a corrupt/misrouted object allocate an unbounded buffer during recovery.
export const PROVIDER_EVIDENCE_MAX_BYTES=64*1024*1024;
const namespaces=new Set(['composition-provider-evidence','planning-provider-evidence','transcription-provider-evidence','transcription-reference-projections','perception-provider-evidence','production-provider-evidence','arrangement-render-evidence','owner-input-evidence']);
const events=new Set(['started','raw_response','provider_failure','completed','failed','outcome_unknown','validation_failed','expanded_candidate','candidate_validation','admission','attachment','job_archive','wire_expansion']);
const conflict=()=>new Error('An immutable provider receipt already has different content.');
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

export function providerEvidenceName({namespace,runId,attemptId,eventType}) {
  if(!namespaces.has(namespace)||!events.has(eventType))throw new Error('Unsupported provider evidence namespace or event.');
  return `${namespace}/${requireUuid(runId,'runId')}/${requireUuid(attemptId,'attemptId')}/${eventType}.json`;
}

async function boundedBlobText(blobStore,name,maxBytes) {
  let response;
  try {response=await blobStore.downloadBlob(name,0,maxBytes+1);}
  catch(error) {
    // Missing containers, permissions and service outages are not absent proof.
    if(error?.statusCode===404&&error?.code==='BlobNotFound')return null;
    throw error;
  }
  const stream=response?.readableStreamBody;
  if(!stream||typeof stream[Symbol.asyncIterator]!=='function')throw new Error('Provider receipt download has no readable body.');
  try {
    const length=response.contentLength;
    if(length!==undefined&&(!Number.isSafeInteger(length)||length<1||length>maxBytes))throw new Error('Provider receipt exceeds its bounded download limit.');
    let totalLength;
    if(response.contentRange!==undefined){
      const match=/^bytes 0-(\d+)\/(\d+)$/.exec(response.contentRange);
      if(!match)throw new Error('Provider receipt download returned an invalid range.');
      totalLength=Number(match[2]);
      if(!Number.isSafeInteger(totalLength)||totalLength<1||totalLength>maxBytes||Number(match[1])+1!==totalLength)throw new Error('Provider receipt download is truncated or exceeds its bounded limit.');
    }
    const chunks=[];let bytes=0;
    for await(const chunk of stream){
      if(!(chunk instanceof Uint8Array))throw new Error('Provider receipt download returned non-binary content.');
      bytes+=chunk.byteLength;
      if(bytes>maxBytes)throw new Error('Provider receipt exceeds its bounded download limit.');
      chunks.push(Buffer.from(chunk));
    }
    if(!bytes||(length!==undefined&&length!==bytes)||(totalLength!==undefined&&totalLength!==bytes))throw new Error('Provider receipt download was incomplete.');
    return utf8.decode(Buffer.concat(chunks,bytes));
  } finally {stream.destroy?.();}
}

/** Production has exactly one authority: the existing private Blob container.
 * rootDirectory is only used in development, never as a production fallback.
 * putBuffer already enforces Azure If-None-Match: * conditional creation. */
export function createProviderEvidenceBackend({namespace,rootDirectory,production=config.production,blobStore={putBuffer,downloadBlob,listBlobNamesPage},maxBytes=PROVIDER_EVIDENCE_MAX_BYTES}) {
  if(!namespaces.has(namespace))throw new Error('Unsupported provider evidence namespace.');
  if(!Number.isSafeInteger(maxBytes)||maxBytes<2||maxBytes>PROVIDER_EVIDENCE_MAX_BYTES)throw new Error('Invalid provider receipt byte limit.');
  const target=request=>{
    const name=providerEvidenceName({...request,namespace});
    return production?name:path.join(rootDirectory,...name.split('/').slice(1));
  };
  const read=async request=>{
    const name=target(request);
    if(production)return boundedBlobText(blobStore,name,maxBytes);
    try{return await readFile(name,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}
  };
  const append=async(request,content)=>{
    const name=target(request),bytes=Buffer.from(content,'utf8');
    if(bytes.byteLength>maxBytes)throw new Error('Provider receipt exceeds its bounded storage limit.');
    if(production){
      try{await blobStore.putBuffer(name,bytes,'application/json; charset=utf-8');}
      catch(error){
        if(!((error?.statusCode===409&&error?.code==='BlobAlreadyExists')||(error?.statusCode===412&&error?.code==='ConditionNotMet')))throw error;
        if(await read(request)!==content)throw conflict();
      }
      return;
    }
    await mkdir(path.dirname(name),{recursive:true,mode:0o700});
    const existing=await read(request);if(existing!==null){if(existing!==content)throw conflict();return;}
    const temporary=name+'.'+newId()+'.tmp';
    await writeFile(temporary,content,{mode:0o600,flag:'wx',flush:true});
    try{await link(temporary,name);}catch(error){if(error.code!=='EEXIST')throw error;if(await read(request)!==content)throw conflict();}finally{await unlink(temporary).catch(()=>{});}
  };
  const listStarts=async({runId,limit=25,cursor})=>{
    const song=requireUuid(runId,'runId');
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('Invalid provider evidence page limit.');
    if(cursor!==undefined&&cursor!==null&&(typeof cursor!=='string'||cursor.length>8192))throw new Error('Invalid provider evidence cursor.');
    if(production){
      const prefix=`${namespace}/${song}/`;
      const page=await blobStore.listBlobNamesPage({prefix,cursor,limit});
      if(!Array.isArray(page.names)||page.names.length>limit)throw new Error('Invalid provider evidence listing.');
      const attempts=[];
      for(const name of page.names){
        if(typeof name!=='string'||!name.startsWith(prefix))throw new Error('Provider evidence listing escaped its Song.');
        const suffix=name.slice(prefix.length),parts=suffix.split('/');
        if(parts.length===2&&parts[1]==='started.json')attempts.push(requireUuid(parts[0],'attemptId'));
      }
      return {attemptIds:[...new Set(attempts)],cursor:page.cursor||null};
    }
    if(cursor)requireUuid(cursor,'cursor');
    let directory;try{directory=await opendir(path.join(rootDirectory,song));}catch(error){if(error.code==='ENOENT')return {attemptIds:[],cursor:null};throw error;}
    const names=[];
    for await(const entry of directory){
      if(!entry.isDirectory())continue;
      let id;try{id=requireUuid(entry.name,'attemptId');}catch{continue;}
      if(cursor&&id<=cursor)continue;
      names.push(id);names.sort();if(names.length>limit+1)names.pop();
    }
    const more=names.length>limit,attemptIds=names.slice(0,limit);
    return {attemptIds,cursor:more?attemptIds.at(-1):null};
  };
  return Object.freeze({read,append,listStarts,production});
}
