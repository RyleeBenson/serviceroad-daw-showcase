import { WHOLE_SOURCE_TRANSCRIPTION_POLICY } from './audio-transcription-policy.mjs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {mkdir,writeFile,readFile,link,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {config} from './config.mjs';
import {requireUuid,sha256Hex} from './domain.mjs';
import {putBuffer,downloadBlob} from './blob.mjs';
const root=fileURLToPath(new URL('../work/transcription-inputs/',import.meta.url));
const limit=128*1024*1024;
/** Keep the exact decoded crop and normalized provider input, with no public URL. */
export function createTranscriptionInputStore({production=config.production,rootDirectory=root,blobStore={putBuffer,downloadBlob}}={}){
  async function existing(name,maximum=limit){
    if(!production){try{return await readFile(path.join(rootDirectory,...name.split('/').slice(1)));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
    let response;try{response=await blobStore.downloadBlob(name,0,maximum+1);}catch(error){if(error.statusCode===404&&error.code==='BlobNotFound')return null;throw error;}
    let length=0;const chunks=[];
    try{for await(const chunk of response.readableStreamBody){length+=chunk.length;if(length>maximum)throw new Error('Retained transcription input exceeds its bounded size.');chunks.push(chunk);}}finally{response.readableStreamBody?.destroy?.();}
    return Buffer.concat(chunks);
  }
  async function keep(name,bytes,maximum=limit){
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maximum)throw new Error('Transcription input must be a bounded binary WAV.');
    const verify=async()=>{const old=await existing(name,maximum);if(!old||old.length!==bytes.length||sha256Hex(old)!==sha256Hex(bytes))throw new Error('Retained transcription input does not match its immutable identity.');};
    if(production){try{await blobStore.putBuffer(name,bytes,'audio/wav');}catch(error){if(!((error.statusCode===409&&error.code==='BlobAlreadyExists')||(error.statusCode===412&&error.code==='ConditionNotMet')))throw error;await verify();}}
    else{
      const target=path.join(rootDirectory,...name.split('/').slice(1));await mkdir(path.dirname(target),{recursive:true,mode:0o700});
      const temporary=target+'.'+randomUUID()+'.tmp';await writeFile(temporary,bytes,{flag:'wx',mode:0o600,flush:true});
      try{await link(temporary,target);}catch(error){if(error.code!=='EEXIST')throw error;await verify();}finally{await unlink(temporary).catch(()=>{});}
    }
    return {name,sha256:sha256Hex(bytes),byteCount:bytes.length,contentType:'audio/wav'};
  }
  return {async retain({songId,requestId,preparedInput}){
    const prefix=`transcription-inputs/${requireUuid(songId,'songId')}/${requireUuid(requestId,'requestId')}`;
    const records={};
    for(const [kind,bytes,receipt] of [['crop',preparedInput.cropWavBytes,preparedInput.receipt?.sourceCrop],['prepared',preparedInput.wavBytes,preparedInput.receipt?.prepared]]){
      if(!Buffer.isBuffer(bytes)||receipt?.sha256!==sha256Hex(bytes))throw new Error(`Transcription ${kind} does not match its preparation receipt.`);
      const maximum=kind==='crop'&&preparedInput.receipt?.sourcePreparationPolicy===WHOLE_SOURCE_TRANSCRIPTION_POLICY?256*1024**2+44:limit;
      records[kind]=await keep(`${prefix}/${kind}-${receipt.sha256}.wav`,bytes,maximum);
    }
    return records;
  }};
}
export const transcriptionInputStore=createTranscriptionInputStore();
