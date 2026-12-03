import {validatePreparedPerformanceAudioExtent} from './performance-audio-extent.mjs';
import {HttpError,sha256Hex,stableJson} from './domain.mjs';
const sameUuid=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();

export function validatePartPerformanceReceipt(claim,result,receipt){
 const outputEndFrame=validatePreparedPerformanceAudioExtent(claim);
 if(result.sampleCount!==outputEndFrame||stableJson(receipt?.audioExtent??null)!==stableJson(claim.manifest.audioExtent??null)||claim.manifest.audioExtent&&receipt?.endingPolicy!==claim.manifest.endingPolicy)throw new HttpError(409,'performance_receipt_mismatch','The receipt differs from the separately authorized source release extent.');
 if(result.sampleRateHz!==claim.job.schedule.sampleRateHz||result.sampleCount!==claim.job.schedule.outputFrames||result.channels!==2||!/^[a-f0-9]{64}$/.test(result.sha256??''))throw new HttpError(409,'performance_result_mismatch','Verified part audio differs from its pinned frame contract.');
 const receiptDocument=receipt;
 if(!receiptDocument||stableJson(receiptDocument.sourceRoot)!==stableJson(claim.job.sourceRoot)||receiptDocument.commandsSha256!==claim.job.schedule.commandsSha256||receiptDocument.sha256!==result.sha256||receiptDocument.sampleCount!==result.sampleCount||receiptDocument.sampleRateHz!==result.sampleRateHz||receiptDocument.channels!==2)throw new HttpError(409,'performance_receipt_mismatch','The receipt does not describe this exact performance output.');
 if(receiptDocument.sampleManifest?.sha256!==claim.job.sampleManifestSha256||!sameUuid(receiptDocument.partPerformanceId,claim.id)||!sameUuid(receiptDocument.attemptId,claim.attemptId)||receiptDocument.artifactKey!==claim.manifest.artifactKey)throw new HttpError(409,'performance_receipt_mismatch','Receipt asset set or attempt identity differs from this job.');
 for(const key of ['librarySha256','instrumentSha256','adapterSha256','compilerSha256'])if(receiptDocument[key]!==claim.job[key])throw new HttpError(409,'performance_receipt_mismatch','Receipt implementation identity differs from the saved job.');
 return sha256Hex(stableJson(receiptDocument));
}
