import {validatePreparedPerformanceAudioExtent} from './performance-audio-extent.mjs';
import {mkdir,rm} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {HttpError,sha256Hex,stableJson,requireUuid} from './domain.mjs';
import {downloadBlob,assetBlobName,putBuffer} from './blob.mjs';
import {findAssetByHash,insertAssetRecord} from './repository.mjs';
import {persistAsset} from './asset-store.mjs';
import {verifyPerformanceArtifact} from './performance-runtime.mjs';
import {validatePartPerformanceReceipt} from './performance-receipt.mjs';
import {checkpointRecoveredPartPerformance,completeRecoveredPartPerformance,getPartPerformance} from './part-performance-repository.mjs';

/** SQL journals and Blob bytes are authoritative. No renderer and no deletion. */
export async function recoverPartPerformance({claim,lease,workDir,signal,timeoutMs=120000},dependencies={}){
 if(!path.isAbsolute(workDir)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)throw new TypeError('Invalid bounded recovery staging.');
 await mkdir(path.dirname(workDir),{recursive:true,mode:0o700});
 await mkdir(workDir,{recursive:false,mode:0o700});
 const deadline=new AbortController();const timer=setTimeout(()=>deadline.abort(new HttpError(503,'performance_recovery_timeout','Recovery deadline exceeded; retained evidence is unchanged.')),timeoutMs);
 const combined=signal?AbortSignal.any([signal,deadline.signal]):deadline.signal;
 let onAbort;
 try{
  const aborted=new Promise((resolve,reject)=>{onAbort=()=>reject(combined.reason??new Error('Recovery aborted'));if(combined.aborted)onAbort();else combined.addEventListener('abort',onAbort,{once:true});});
  return await Promise.race([recoverWithSignal({claim,lease,workDir,signal:combined},dependencies),aborted]);
 }catch(error){if(deadline.signal.aborted)throw deadline.signal.reason;throw error;}finally{clearTimeout(timer);if(onAbort)combined.removeEventListener('abort',onAbort);deadline.abort(new Error('Recovery scope closed'));await rm(workDir,{recursive:true,force:true});}
}
async function recoverWithSignal({claim,lease,workDir,signal},dependencies={}){
 const find=dependencies.findAssetByHash??findAssetByHash,insert=dependencies.insertAssetRecord??insertAssetRecord;
 const rawDownload=dependencies.downloadBlob??((name)=>downloadBlob(name,undefined,undefined,{abortSignal:signal})),saveReceipt=dependencies.persistReceipt??persistAsset;
 const receiptStore={findAssetByHash:find,insertAssetRecord:insert,putBuffer:(name,bytes,type)=>putBuffer(name,bytes,type,{abortSignal:signal}),deleteBlob:async()=>{ /* Retain any duplicate/uncertain recovery upload. */ }};
 const checkpoint=dependencies.checkpoint??checkpointRecoveredPartPerformance,complete=dependencies.complete??completeRecoveredPartPerformance;
 const verify=dependencies.verify??verifyPerformanceArtifact;
 const readJob=dependencies.readJob??getPartPerformance;
 const check=()=>{if(signal?.aborted)throw new HttpError(409,'performance_recovery_cancelled','Recovery was interrupted.');};
 const download=async name=>{check();const response=await rawDownload(name,{signal});if(signal.aborted){response.readableStreamBody?.destroy();check();}return response;};
 const register=async input=>{try{return await insert(input);}catch(error){check();let saved;try{saved=await find(input.sha256);}catch{}if(saved)return {asset:saved,inserted:false};throw error;}};
 const journal=structuredClone(claim.journal);
 if(sha256Hex(stableJson(claim.job))!==claim.manifest.jobSha256||stableJson(claim.job.sourceRoot)!==stableJson(claim.manifest.sourceRoot))throw new HttpError(409,'performance_manifest_mismatch','Recovery source no longer matches the immutable request.');
 validatePreparedPerformanceAudioExtent(claim);
 if(stableJson(journal.audioExtent??null)!==stableJson(claim.manifest.audioExtent??null))throw new HttpError(409,'performance_audio_extent_changed','Recovery cannot reinterpret the retained output ending.');
 const receipt=journal.verifiedReceipt,decoded=journal.decoded;
 if(!receipt||!decoded||journal.receiptSha256!==sha256Hex(stableJson(receipt)))return {state:'unresolved',reason:'verified_receipt_unavailable'};
 if(validatePartPerformanceReceipt(claim,decoded,receipt)!==journal.receiptSha256)throw new HttpError(409,'performance_receipt_mismatch','Recovery receipt differs from its saved identity.');
 if(journal.artifactKey!==claim.manifest.artifactKey||journal.attemptId?.toLowerCase()!==claim.attemptId.toLowerCase()||stableJson(journal.sourceRoot)!==stableJson(claim.manifest.sourceRoot))throw new HttpError(409,'performance_attempt_ineligible','Recovery journal identifies another attempt.');
 const byteCount=44+decoded.sampleCount*8;
 if(!Number.isSafeInteger(byteCount)||byteCount<52||byteCount>1024**3)throw new HttpError(409,'performance_recovery_bounds','Recovery audio exceeds its admitted bound.');
 check();let audio=await find(decoded.sha256);const intent=journal.audioUploadIntent;
 if(!audio&&!intent)return {state:'unresolved',reason:'audio_not_durably_uploaded'};
 if(!audio&&(intent.sha256!==decoded.sha256||intent.byteCount!==byteCount||intent.contentType!=='audio/wav'||intent.blobName!==assetBlobName(intent.id,intent.sha256)))throw new HttpError(409,'performance_asset_mismatch','Saved upload identity does not describe the rendered audio.');
 if(!audio)requireUuid(intent.id,'retainedAudioAssetId');
 const blobName=audio?.blobName??intent.blobName;
 if(audio&&(audio.sha256!==decoded.sha256||Number(audio.byteCount)!==byteCount||audio.contentType!=='audio/wav'))throw new HttpError(409,'performance_asset_mismatch','Canonical audio metadata differs from the expected WAV.');
 let response;
 try{response=await download(blobName,{signal});}catch(error){if(error?.statusCode===404)return {state:'unresolved',reason:'upload_outcome_unconfirmed'};throw error;}
 if(Number(response.contentLength)!==byteCount||!response.readableStreamBody){response.readableStreamBody?.destroy();throw new HttpError(409,'performance_asset_mismatch','Committed Blob size differs from the exact WAV contract.');}
 check();const outputPath=path.join(workDir,'recovered.wav');let received=0;
 const bound=new Transform({transform(chunk,encoding,callback){received+=chunk.length;callback(received>byteCount?new Error('Blob exceeded declared audio length'):null,chunk);}});
 await pipeline(response.readableStreamBody,bound,createWriteStream(outputPath,{flags:'wx',mode:0o600}),{signal});
 if(received!==byteCount)throw new Error('Blob transfer ended before the declared audio length.');
 const independent=await verify(outputPath,{sampleRateHz:decoded.sampleRateHz,outputFrames:decoded.sampleCount,sha256:decoded.sha256});
 validatePartPerformanceReceipt(claim,independent,receipt);check();
 // Fence immediately before recovering database identities or uploading a receipt.
 await checkpoint(claim,lease,journal);check();
 if(!audio){
  check();const saved=await register({id:intent.id,sha256:decoded.sha256,blobName,byteCount,contentType:'audio/wav',durationMs:decoded.sampleCount*1000/decoded.sampleRateHz,sampleRateHz:decoded.sampleRateHz,channels:2,metadata:{role:'sampled_part',decodedSampleCount:decoded.sampleCount,decodeEvidence:independent},provenance:{partPerformanceId:claim.id,attemptId:claim.attemptId,sourceRoot:claim.manifest.sourceRoot,...(claim.manifest.audioExtent?{audioExtent:claim.manifest.audioExtent}:{})},createdAt:new Date()});audio=saved.asset;
  if(audio.blobName!==blobName)return {state:'unresolved',reason:'canonical_audio_changed_recheck'};
  if(audio.sha256!==decoded.sha256||Number(audio.byteCount)!==byteCount||audio.contentType!=='audio/wav')throw new HttpError(409,'performance_asset_mismatch','Reconciled audio identity changed.');
 }
 journal.audioAssetId=audio.id;journal.decoded=independent;check();
 await checkpoint(claim,lease,journal);check();
 const receiptBytes=Buffer.from(stableJson(receipt));
 let receiptAsset;
 const canonicalReceipt=await find(journal.receiptSha256),receiptIntent=journal.receiptUploadIntent;
 if(canonicalReceipt||receiptIntent){
  const record=canonicalReceipt??receiptIntent;
  if(record.sha256!==journal.receiptSha256||record.contentType!=='application/json'||Number(record.byteCount)!==receiptBytes.length)throw new HttpError(409,'performance_asset_mismatch','Retained receipt metadata differs.');
  if(!canonicalReceipt&&(requireUuid(record.id,'retainedReceiptAssetId'),record.blobName!==assetBlobName(record.id,record.sha256)))throw new HttpError(409,'performance_asset_mismatch','Retained receipt Blob identity differs.');
  let downloaded;
  try{downloaded=await download(record.blobName,{signal});}catch(error){if(error?.statusCode===404)return {state:'unresolved',reason:'receipt_upload_outcome_unconfirmed'};throw error;}
  if(Number(downloaded.contentLength)!==receiptBytes.length||!downloaded.readableStreamBody){downloaded.readableStreamBody?.destroy();throw new HttpError(409,'performance_asset_mismatch','Retained receipt size differs.');}
  const abortReceipt=()=>downloaded.readableStreamBody.destroy(signal.reason??new Error('Recovery aborted'));signal.addEventListener('abort',abortReceipt,{once:true});
  const chunks=[];let length=0;
  try{for await(const chunk of downloaded.readableStreamBody){check();length+=chunk.length;if(length>receiptBytes.length)throw Error('Receipt exceeds declared size.');chunks.push(chunk);}}finally{signal.removeEventListener('abort',abortReceipt);}
  if(!Buffer.concat(chunks).equals(receiptBytes))throw new HttpError(409,'performance_asset_mismatch','Committed receipt bytes differ from the verified journal.');
  check();receiptAsset=canonicalReceipt?{asset:canonicalReceipt}:await register({id:record.id,sha256:record.sha256,blobName:record.blobName,byteCount:receiptBytes.length,contentType:'application/json',durationMs:null,sampleRateHz:null,channels:null,metadata:{role:'part_performance_receipt'},provenance:{partPerformanceId:claim.id,attemptId:claim.attemptId},createdAt:new Date()});
  if(receiptAsset.asset.blobName!==record.blobName)return {state:'unresolved',reason:'canonical_receipt_changed_recheck'};
 }else{
  receiptAsset=await saveReceipt({bytes:receiptBytes,contentType:'application/json',metadata:{role:'part_performance_receipt'},provenance:{partPerformanceId:claim.id,attemptId:claim.attemptId}},receiptStore,{beforeUpload:async intent=>{journal.receiptUploadIntent=intent;await checkpoint(claim,lease,journal);check();}});
 }
 if(!canonicalReceipt&&!receiptIntent){
  // persistAsset may have deduplicated a racing insert or reconciled a lost ACK.
  // Verify the actual returned Blob identity, not only its database hash.
  const saved=receiptAsset.asset;
  if(saved.contentType!=='application/json'||Number(saved.byteCount)!==receiptBytes.length)throw new HttpError(409,'performance_asset_mismatch','Reconciled receipt metadata differs.');
  const response=await download(saved.blobName,{signal});check();
  if(Number(response.contentLength)!==receiptBytes.length||!response.readableStreamBody){response.readableStreamBody?.destroy();throw new HttpError(409,'performance_asset_mismatch','Reconciled receipt length differs.');}
  const abort=()=>response.readableStreamBody.destroy(signal.reason??new Error('Recovery aborted'));signal.addEventListener('abort',abort,{once:true});
  let size=0;const chunks=[];
  try{for await(const chunk of response.readableStreamBody){check();size+=chunk.length;if(size>receiptBytes.length)throw Error('Receipt exceeds declared size.');chunks.push(chunk);}}finally{signal.removeEventListener('abort',abort);}
  if(!Buffer.concat(chunks).equals(receiptBytes))throw new HttpError(409,'performance_asset_mismatch','Reconciled receipt bytes differ.');
 }
 if(receiptAsset.asset.sha256!==journal.receiptSha256)throw new HttpError(409,'performance_asset_mismatch','Reconciled receipt identity changed.');
 journal.receiptAssetId=receiptAsset.asset.id;await checkpoint(claim,lease,journal,{ready:true});check();
 let job;
 try{job=await complete(claim,{audioAssetId:audio.id,receiptAssetId:receiptAsset.asset.id,...independent,receipt},lease);}
 catch(error){
  check();let saved;try{saved=await readJob(claim.manifest.sourceRoot.songId,claim.id);}catch{}
  if(saved?.status!=='completed'||saved.artifactKey!==claim.manifest.artifactKey||saved.audioAssetId?.toLowerCase()!==audio.id.toLowerCase()||saved.receiptAssetId?.toLowerCase()!==receiptAsset.asset.id.toLowerCase())throw error;
  job=saved;
 }
 return {state:'completed',job};
}
