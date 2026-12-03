import {validatePreparedPerformanceAudioExtent} from './performance-audio-extent.mjs';
import {validatePartPerformanceReceipt} from './performance-receipt.mjs';
import {admitPerformanceLanes} from './song-performance.mjs';
import {mkdir,stat,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {stableJson,sha256Hex,HttpError} from './domain.mjs';
import {renderPartPerformance} from './performance-runtime.mjs';
import {persistFileAsset,persistAsset} from './asset-store.mjs';
import {checkpointPartPerformance,completePartPerformance} from './part-performance-repository.mjs';

/** Process one durable claim. Storage/lease publication are separate from audio
 * execution; cancellation or uncertain acknowledgement never causes a rerender. */
export async function performClaimedPart({claim,runtime,workDir,signal},dependencies={}){
 const render=dependencies.render??renderPartPerformance;
 const persistAudio=dependencies.persistAudio??persistFileAsset;
 const persistReceipt=dependencies.persistReceipt??persistAsset;
 const checkpoint=dependencies.checkpoint??checkpointPartPerformance;
 const complete=dependencies.complete??completePartPerformance;
 const checkAbort=()=>{if(signal?.aborted)throw new HttpError(409,'performance_cancelled','Performance was cancelled.');};
 if(sha256Hex(stableJson(claim.job))!==claim.manifest.jobSha256||stableJson(claim.job.sourceRoot)!==stableJson(claim.manifest.sourceRoot))throw new HttpError(409,'performance_manifest_mismatch','The claimed request no longer matches its saved manifest.');
 validatePreparedPerformanceAudioExtent(claim);
 const capacity=admitPerformanceLanes({qualification:claim.manifest.resourceAdmission},claim.job.schedule);
 if(capacity.usedIsolatedLanes!==claim.manifest.resourceAdmission?.usedIsolatedLanes)throw new HttpError(409,'performance_manifest_mismatch','Saved sampler capacity does not match the prepared schedule.');
 checkAbort();
 await mkdir(workDir,{recursive:true,mode:0o700});
 await writeFile(path.join(workDir,'manifest.json'),stableJson(claim.manifest)+'\n',{flag:'wx',mode:0o600});
 await writeFile(path.join(workDir,'job.json'),stableJson(claim.job)+'\n',{flag:'wx',mode:0o600});
 const journal={schemaVersion:1,...(claim.manifest.audioExtent?{audioExtent:claim.manifest.audioExtent}:{}),artifactKey:claim.manifest.artifactKey,sourceRoot:claim.manifest.sourceRoot,attemptId:claim.attemptId};
 try{
  await checkpoint(claim,'claimed',journal);checkAbort();
  const rendered=await render({job:claim.job,runtime,workDir,signal});
  checkAbort();
  journal.decoded=rendered.decoded;journal.outputPath=rendered.outputPath;
  // Preserve native measurements before either upload; local staging may be lost.
  const receipt={...rendered.receipt,...(claim.manifest.audioExtent?{audioExtent:claim.manifest.audioExtent,endingPolicy:claim.manifest.endingPolicy}:{}),independentVerification:rendered.decoded,partPerformanceId:claim.id,attemptId:claim.attemptId,artifactKey:claim.manifest.artifactKey};
  validatePartPerformanceReceipt(claim,rendered.decoded,receipt);
  journal.verifiedReceipt=receipt;journal.receiptSha256=sha256Hex(stableJson(receipt));
  await checkpoint(claim,'rendered',journal);checkAbort();
  const info=await stat(rendered.outputPath);
  const audio=await persistAudio({path:rendered.outputPath,sha256:rendered.decoded.sha256,byteCount:info.size,contentType:'audio/wav',sampleRateHz:rendered.decoded.sampleRateHz,channels:2,durationMs:rendered.decoded.sampleCount*1000/rendered.decoded.sampleRateHz,
   metadata:{role:'sampled_part',decodedSampleCount:rendered.decoded.sampleCount,decodeEvidence:rendered.decoded},provenance:{partPerformanceId:claim.id,attemptId:claim.attemptId,sourceRoot:claim.manifest.sourceRoot,...(claim.manifest.audioExtent?{audioExtent:claim.manifest.audioExtent}:{})}},undefined,{beforeUpload:async intent=>{journal.audioUploadIntent=intent;await checkpoint(claim,'rendered',journal);checkAbort();}});
  journal.audioAssetId=audio.asset.id;
  await checkpoint(claim,'audio_uploaded',journal);checkAbort();
  const receiptAsset=await persistReceipt({bytes:Buffer.from(stableJson(receipt)),contentType:'application/json',metadata:{role:'part_performance_receipt'},provenance:{partPerformanceId:claim.id,attemptId:claim.attemptId}},undefined,{beforeUpload:async intent=>{journal.receiptUploadIntent=intent;await checkpoint(claim,'audio_uploaded',journal);checkAbort();}});
  journal.receiptAssetId=receiptAsset.asset.id;
  await checkpoint(claim,'receipt_uploaded',journal);checkAbort();
  const completed=await complete(claim,{audioAssetId:audio.asset.id,receiptAssetId:receiptAsset.asset.id,...rendered.decoded,receipt});
  // Canonical audio and its evidence are now durable in SQL/Blob. Keep small
  // attempt records, but do not fill the container with duplicate accepted WAVs.
  await rm(rendered.outputPath).catch(()=>{});
  return completed;
 }catch(error){
  // Preserve known upload identity even when SQL acknowledgements are uncertain.
  // Recovery reads this journal and durable state; it must not blindly retry.
  await writeFile(path.join(workDir,'recovery.json'),stableJson({...journal,error:{message:error.message,code:error.code??null},assetRecovery:error.assetRecovery??null})+'\n',{flag:'wx',mode:0o600}).catch(()=>{});
  throw error;
 }
}
