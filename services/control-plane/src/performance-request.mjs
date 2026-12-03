import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING} from './performance-audio-extent.mjs';
export function performanceRequestHash(songId,input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['revisionId','partId','endingPolicy','sourceTiming','materialId','occurrenceId','sourcePreview'].includes(k)))throw new HttpError(400,'invalid_performance_request','Choose a saved revision and part; raw render commands are not accepted.');
 if(typeof input.partId!=='string'||!input.partId||input.partId.length>192||![EXACT_PERFORMANCE_ENDING,PRESERVE_SOURCE_RELEASE_ENDING].includes(input.endingPolicy))throw new HttpError(400,'invalid_performance_request','A saved part and explicit supported ending policy are required.');
 if(input.endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING&&input.occurrenceId===undefined)throw new HttpError(400,'invalid_performance_request','Preserving a source release requires an exact saved occurrence.');
 if(input.sourcePreview&&(input.endingPolicy===PRESERVE_SOURCE_RELEASE_ENDING)!==(input.sourcePreview.endingAuthorizationSha256!==undefined))throw new HttpError(400,'invalid_performance_request','The source preview ending must match its explicit authorization identity.');
 if(input.occurrenceId!==undefined&&(typeof input.occurrenceId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(input.occurrenceId)))throw new HttpError(400,'invalid_performance_request','Choose an exact saved occurrence scope.');
 if(input.occurrenceId!==undefined&&input.sourceTiming&&input.sourceTiming.occurrenceId!==input.occurrenceId)throw new HttpError(400,'invalid_performance_request','The source timing and performance occurrence must be identical.');
 return sha256Hex(stableJson({songId:requireUuid(songId,'songId'),revisionId:requireUuid(input.revisionId,'revisionId'),partId:input.partId,endingPolicy:input.endingPolicy,...(input.sourcePreview===undefined?{}:{sourcePreview:validateSourcePreviewPerformanceRequest(input.sourcePreview)}),...(input.occurrenceId===undefined?{}:{occurrenceId:input.occurrenceId}),...(input.materialId===undefined?{}:{materialId:requireUuid(input.materialId,'materialId')}),...(input.sourceTiming===undefined?{}:{sourceTiming:validateSourceTimedPerformanceRequest(input.sourceTiming)})}));
}
export function requirePerformanceKey(key){
 if(typeof key!=='string'||!/^[-A-Za-z0-9_.:]{8,160}$/.test(key))throw new HttpError(400,'invalid_idempotency_key','A stable 8–160 character request key is required.');
 return key;
}

/** Select retained timing and an authored occurrence; never accept frame commands. */
export function validateSourceTimedPerformanceRequest(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==4||Object.keys(input).some(k=>!['referenceId','contentHash','mapSha256','occurrenceId'].includes(k))
  ||!/^[a-f0-9]{64}$/.test(input.contentHash??'')||!/^[a-f0-9]{64}$/.test(input.mapSha256??'')
  ||typeof input.occurrenceId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,191}$/.test(input.occurrenceId))throw new HttpError(400,'invalid_source_timed_performance','Choose an exact retained timing choice and an independently authored occurrence.');
 return {referenceId:requireUuid(input.referenceId,'referenceId'),contentHash:input.contentHash,mapSha256:input.mapSha256,occurrenceId:input.occurrenceId};
}

/** Identity only. Public callers cannot grant the server-only profile override. */
export function validateSourcePreviewPerformanceRequest(value){
 const fields=['previewId','previewAuthoritySha256','profileId','definitionSha256','profileSha256','materialBindingId'];
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length+(value.endingAuthorizationSha256===undefined?0:1)||Object.keys(value).some(key=>!fields.includes(key)&&key!=='endingAuthorizationSha256')
  ||value.endingAuthorizationSha256!==undefined&&!/^[a-f0-9]{64}$/.test(value.endingAuthorizationSha256)
  ||['previewAuthoritySha256','definitionSha256','profileSha256'].some(key=>!/^[a-f0-9]{64}$/.test(value[key]??''))
  ||typeof value.profileId!=='string'||!value.profileId.startsWith('source.sample.'))throw new HttpError(400,'invalid_source_preview_performance','Use the exact server-admitted source preview and canonical material.');
 return {previewId:requireUuid(value.previewId,'sourcePreview.previewId'),previewAuthoritySha256:value.previewAuthoritySha256,
  profileId:'source.sample.'+requireUuid(value.profileId.slice('source.sample.'.length),'sourcePreview.profileId'),
  definitionSha256:value.definitionSha256,profileSha256:value.profileSha256,materialBindingId:requireUuid(value.materialBindingId,'sourcePreview.materialBindingId'),...(value.endingAuthorizationSha256===undefined?{}:{endingAuthorizationSha256:value.endingAuthorizationSha256})};
}
