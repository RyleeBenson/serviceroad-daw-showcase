import {fileURLToPath} from 'node:url';
import {HttpError,requireUuid,sha256Hex,stableJson,stableUuid} from './domain.mjs';
import {AUTHOR_MULTIWINDOW_PROTOCOL,WHOLE_SOURCE_TRANSCRIPTION_POLICY} from './audio-transcription-policy.mjs';
import {createCompositionEvidenceStore} from './composition-evidence-store.mjs';
import {RETAINED_NATIVE_REFERENCE_PROJECTION_VERSION,deriveRetainedAuthorReferenceProjection,verifyRetainedAuthorReferenceProjection} from './audio-transcription-reference-projection.mjs';
import {createMusicReferenceAudioTranscription,correctMusicReferenceAudioTranscription} from './music-reference-transcription.mjs';

const VERSION=RETAINED_NATIVE_REFERENCE_PROJECTION_VERSION;
const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const fail=(code,message)=>{throw new HttpError(409,code,message);};
const range=value=>({startSample:String(value?.startSample),endSample:String(value?.endSample),sampleRateHz:Number(value?.sampleRateHz)});
const root=fileURLToPath(new URL('../work/transcription-reference-projections/',import.meta.url));
const defaultStore=()=>createCompositionEvidenceStore({rootDirectory:root,namespace:'transcription-reference-projections',historicalReader:null});
function exactRange(a,b){return hash(range(a))===hash(range(b));}
function sourceOf(reference){return reference.sourceAsset??reference;}
function exactReference(reference,source,songId){
  const original=sourceOf(reference);
  return same(reference.songId,songId)&&same(original.assetId,source.assetId)&&original.sha256===source.sha256
    &&exactRange(reference.selection??reference,source);
}
function runtimeMatches(identity,providerIdentity){
  return providerIdentity?.protocol===AUTHOR_MULTIWINDOW_PROTOCOL
    &&identity?.providerConfigSha256===hash(providerIdentity)
    &&hash(identity.options?.providerIdentity??null)===hash(providerIdentity)
    &&identity.options?.protocol===AUTHOR_MULTIWINDOW_PROTOCOL
    &&identity.options?.sourcePreparationPolicy===WHOLE_SOURCE_TRANSCRIPTION_POLICY;
}
function terminal(attempt){
  return attempt.status==='completed'&&attempt.hasRawResponse===true
    &&attempt.identity?.options?.transport==='azure-containerapps-job-blob-v1'
    &&attempt.slotReconciled===true&&attempt.slotReleased===true&&attempt.execution?.terminalVerified===true;
}

/** Exhaust the retained index. Never choose an arbitrary earlier inference, or
 * interpret a partial/missing index as permission for another GPU execution. */
export async function findRetainedAuthorProjectionCandidate({songId,source,references,decodedAudio,providerIdentity,contextReferenceId=null,dispatch}){
  requireUuid(songId,'songId');
  if(contextReferenceId&&!references.some(ref=>same(ref.id,contextReferenceId)&&exactReference(ref,source,songId)))fail('transcription_projection_context_changed','The selected context no longer names this exact authorized original selection.');
  const eligible=references.filter(ref=>exactReference(ref,source,songId)&&!ref.transcription
    &&ref.provenance?.conversationSourcePreparation?.preparationId);
  const byId=new Map(eligible.map(ref=>[ref.id.toLowerCase(),ref]));
  const candidates=[],seenCursors=new Set(),seenRequests=new Set();let cursor;
  do{
    const response=await dispatch({method:'GET',pathname:`/v1/songs/${songId}/audio-transcriptions`,query:{sourcePreparationPolicy:WHOLE_SOURCE_TRANSCRIPTION_POLICY,...(cursor?{cursor}:{})}});
    const page=response?.body;
    if(!Array.isArray(page?.attempts)||!(page.cursor===null||typeof page.cursor==='string'&&page.cursor.length>0)||page.partial===true)fail('transcription_projection_index_invalid','The complete retained transcription index could not be verified. No new inference was started.');
    for(const summary of page.attempts){
      const identity=summary.identity,ref=byId.get(identity?.refId?.toLowerCase());
      if(!identity||!same(identity.songId,songId)||identity.sourceSha256!==source.sha256||!exactRange(identity.selection,source)||!runtimeMatches(identity,providerIdentity))continue;
      const original=identity.options?.preparation?.sourceAsset;
      if(!same(original?.songId,songId)||!same(original?.assetId,source.assetId)||original.sha256!==source.sha256)fail('transcription_projection_source_changed','The retained exact-source attempt has incomplete original asset lineage. No new inference was started.');
      if(!ref||identity.referenceSha256!==ref.contentHash)fail('transcription_projection_reference_unavailable','The retained exact-source attempt no longer has its eligible immutable source reference. Preserve it for correction; no new inference was started.');
      if(seenRequests.has(identity.requestId))continue;seenRequests.add(identity.requestId);
      if(Number(identity.decodedAudio?.sampleRateHz)!==Number(decodedAudio.sampleRateHz)||String(identity.decodedAudio?.sampleCount)!==String(decodedAudio.sampleCount)
        ||(identity.decodedAudio?.channels??null)!==(decodedAudio.channels??null))fail('transcription_projection_source_changed','Retained decoded-source metadata differs from this exact recording.');
      if(!terminal(summary))fail('transcription_projection_terminal_required','This exact source has an unreconciled retained transcription. Reconcile its original execution before continuing; no new inference was started.');
      const read=await dispatch({method:'GET',pathname:`/v1/songs/${songId}/audio-transcriptions/${identity.requestId}`});
      const attempt=read?.body?.attempt;
      if(!attempt||hash(attempt.identity)!==hash(identity)||!terminal(attempt))fail('transcription_projection_attempt_changed','The retained source attempt changed during lookup.');
      if(attempt.result?.rawAbc===null&&attempt.result.outcome?.inference==='complete'&&attempt.result.outcome?.notation==='failed'&&attempt.result.outcome?.originalAbcAvailable===true)candidates.push({attempt,reference:ref});
      else if(attempt.result?.rawAbc===null)fail('transcription_projection_unavailable','This exact source already has retained evidence without eligible notation. Preserve it for correction rather than repeat inference.');
      else fail('transcription_projection_original_attachment_required','This exact source already has a completed original transcription. Attach that original evidence explicitly; no replacement inference was started.');
    }
    cursor=page.cursor;
    if(cursor){if(seenCursors.has(cursor))fail('transcription_projection_index_invalid','The retained index repeated a cursor. No new inference was started.');seenCursors.add(cursor);}
  }while(cursor);
  if(candidates.length>1)fail('conversation_transcription_ambiguous','This exact source has multiple eligible retained attempts. No attempt was selected and no new inference was started.');
  return candidates[0]??null;
}

function bindingFor({attempt,currentSong,providerIdentity}){
  const identity=attempt?.identity;
  if(!identity||!same(identity.songId,currentSong?.id)||!terminal(attempt)||!runtimeMatches(identity,providerIdentity))fail('transcription_projection_identity','Lossless adoption requires this Song’s exact completed, released native runtime attempt.');
  const preparation=identity.options?.preparation;
  if(!preparation||identity.options.inputReceiptSha256!==hash(preparation)||hash(attempt.result?.evidence?.preparation)!==hash(preparation)
    ||hash(attempt.rawResponse)!==hash(attempt.result?.evidence?.rawResponse)||hash(attempt.result?.provider)!==identity.providerConfigSha256)fail('transcription_projection_evidence_changed','Original preparation, provider identity or raw response differs from its retained attempt.');
  if(preparation.sourcePreparationPolicy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY||preparation.sourceSha256!==identity.sourceSha256
    ||!same(preparation.sourceAsset?.songId,currentSong.id)||preparation.sourceAsset.sha256!==identity.sourceSha256
    ||!exactRange(preparation.selection,identity.selection)||hash(preparation.decodedSource)!==hash(identity.decodedAudio))fail('transcription_projection_source_changed','Original preparation is not bound to this exact Song, source and decoded selection.');
  if(attempt.result?.rawAbc!==null||attempt.result?.outcome?.inference!=='complete'||attempt.result?.outcome?.notation!=='failed'
    ||attempt.result?.evidence?.projectionReport?.failure?.code!=='UNSUPPORTED_NOTATION_LOSS'
    ||typeof attempt.result?.evidence?.notation?.originalAbc!=='string'||!attempt.result.evidence.notation.originalAbc.trim())fail('transcription_projection_ineligible','Only retained native overlap-rejection evidence with its original notation can be adopted by this correction.');
  return {songId:requireUuid(currentSong.id,'songId'),projectId:requireUuid(currentSong.projectId,'projectId'),originalRequestId:identity.requestId,
    originalReferenceId:identity.refId,originalReferenceSha256:identity.referenceSha256,originalIdentitySha256:hash(identity),
    originalResultSha256:hash(attempt.result),rawResponseSha256:hash(attempt.rawResponse),sourceSha256:identity.sourceSha256,
    originalAbcSha256:sha256Hex(attempt.result.evidence.notation.originalAbc),originalOutcomeSha256:hash(attempt.result.outcome),
    selection:identity.selection,decodedAudio:identity.decodedAudio,providerConfigSha256:identity.providerConfigSha256,
    preparationSha256:hash(preparation),sourcePreparationPolicy:WHOLE_SOURCE_TRANSCRIPTION_POLICY};
}
function identityFor(binding){return stableUuid(`transcription-reference-projection:${VERSION}:${hash(binding)}`);}
function summaryOf(payload){
  return {conversionId:payload.conversionId,referenceId:stableUuid(`retained-native-projection-reference:${payload.conversionId}`),projectionVersion:VERSION,originalRequestId:payload.binding.originalRequestId,
    originalReferenceId:payload.binding.originalReferenceId,originalReferenceSha256:payload.binding.originalReferenceSha256,
    originalIdentitySha256:payload.binding.originalIdentitySha256,originalResultSha256:payload.binding.originalResultSha256,
    sourceSha256:payload.binding.sourceSha256,selectionSha256:hash(range(payload.binding.selection)),providerConfigSha256:payload.binding.providerConfigSha256,
    preparationSha256:payload.binding.preparationSha256,originalAbcSha256:payload.binding.originalAbcSha256,originalOutcomeSha256:payload.binding.originalOutcomeSha256,
    conversionPayloadSha256:hash(payload),projectionReceiptSha256:payload.projection.receipt.receiptSha256,
    abcSha256:payload.projection.rawAbcSha256};
}
async function checkedPayload(args,{store=defaultStore(),create=false}={}){
  const binding=bindingFor(args),conversionId=identityFor(binding),scope={runId:binding.songId,attemptId:conversionId};
  let payload=await store.readCompleted(scope);
  if(!payload&&create){
    const projection=deriveRetainedAuthorReferenceProjection(args.attempt.result);
    if(projection.projectionVersion!==VERSION)fail('transcription_projection_version','The derived projection version differs from this adoption contract.');
    payload={schemaVersion:1,kind:'retained_native_reference_conversion',conversionId,createdAt:new Date().toISOString(),binding,projection};
    try{await store.append({...scope,eventType:'completed',payload});}
    catch(error){
      // A racing writer or lost ACK cannot mint a second receipt. Inspect the
      // immutable result and use it only after the same full validation below.
      const retained=await store.readCompleted(scope);if(!retained)throw error;payload=retained;
    }
  }
  if(!payload)fail('transcription_projection_missing','No immutable lossless conversion receipt is retained for this original attempt.');
  if(typeof payload.createdAt!=='string'||!Number.isFinite(Date.parse(payload.createdAt))||payload.schemaVersion!==1||payload.kind!=='retained_native_reference_conversion'||payload.conversionId!==conversionId||hash(payload.binding)!==hash(binding))fail('transcription_projection_evidence_changed','The conversion receipt does not match the original source attempt.');
  verifyRetainedAuthorReferenceProjection(payload.projection,args.attempt.result);
  return {payload,projection:payload.projection,summary:summaryOf(payload)};
}
export function readRetainedAuthorReferenceConversion(args,dependencies={}){return checkedPayload(args,dependencies);}
export function retainAuthorReferenceConversion(args,dependencies={}){return checkedPayload(args,{...dependencies,create:true});}

/** The original provider ABC and failure remain immutable. currentAbc is an
 * explicitly application-generated, non-human-reviewed serialization only. */
export function createRetainedAuthorReferenceSnapshot({attempt,source,originalBytes,decodedSource,conversion}){
  const identity=attempt.identity;
  if(!same(source.id,identity.refId)||source.contentHash!==identity.referenceSha256||sourceOf(source).sha256!==identity.sourceSha256
    ||!same(source.songId,identity.songId)||!same(sourceOf(source).assetId,identity.options.preparation.sourceAsset.assetId)
    ||!exactRange(source.selection??source,identity.selection)||Number(decodedSource.sampleRateHz)!==Number(identity.decodedAudio.sampleRateHz)
    ||String(decodedSource.sampleCount)!==String(identity.decodedAudio.sampleCount)||(decodedSource.channels??null)!==(identity.decodedAudio.channels??null))fail('transcription_projection_source_changed','The original source reference or decoded sample selection changed before adoption.');
  let snapshot=createMusicReferenceAudioTranscription({snapshot:source,originalBytes,decodedSource,rawAbc:attempt.result.evidence.notation.originalAbc,
    provider:attempt.result.provider,usage:attempt.result.usage,uncertainty:conversion.projection.uncertainty,
    evidence:{attemptId:identity.requestId,rawResponseRetained:true,preparation:attempt.result.evidence.preparation,outcome:attempt.result.outcome,
      notation:{status:attempt.result.outcome.notation,originalError:attempt.result.evidence.notation.originalError??null,recoveryError:attempt.result.evidence.notation.recoveryError??null},
      applicationReferenceProjection:conversion.summary,originalProjectionFailure:attempt.result.evidence.projectionReport.failure}});
  snapshot=correctMusicReferenceAudioTranscription(snapshot,{expectedContentHash:snapshot.contentHash,correctedAbc:conversion.projection.rawAbc,
    reviewerId:'application-retained-native-projection',humanReviewed:false,reviewedAt:conversion.payload.createdAt,
    reviewNote:'Application-only lossless serialization of the retained native notes. No human review, new inference, pitch/onset/duration change, or waveform conditioning is claimed.'});
  if(snapshot.transcription?.importStatus!=='parsed'||snapshot.transcription.currentAbcSha256!==conversion.summary.abcSha256)fail('transcription_projection_import_failed','The lossless derived notation could not be imported. Original evidence remains unchanged.');
  return {...snapshot,provenance:{...snapshot.provenance,transcriptionRequestId:identity.requestId,transcriptionReferenceProjection:conversion.summary}};
}

export function assertRetainedProjectionReference(reference,summary){
  if(!same(reference?.id,summary.referenceId)||hash(reference?.provenance?.transcriptionReferenceProjection??null)!==hash(summary)
    ||reference.provenance.transcriptionRequestId!==summary.originalRequestId
    ||reference.transcription?.sourceReferenceContentHash!==summary.originalReferenceSha256
    ||reference.transcription.sourceSha256!==summary.sourceSha256||hash(range(reference.transcription.selection))!==summary.selectionSha256
    ||reference.transcription.rawAbcSha256!==summary.originalAbcSha256||sha256Hex(reference.transcription.rawAbc)!==summary.originalAbcSha256
    ||hash(reference.transcription.provider)!==summary.providerConfigSha256||hash(reference.transcription.evidence?.preparation)!==summary.preparationSha256
    ||hash(reference.transcription.evidence?.outcome)!==summary.originalOutcomeSha256
    ||reference.transcription.currentAbcSha256!==summary.abcSha256
    ||sha256Hex(reference.transcription.currentAbc)!==summary.abcSha256
    ||reference.transcription.importStatus!=='parsed'||reference.transcription.claims?.humanMusicalReviewRecorded!==false
    ||hash(reference.transcription.evidence?.applicationReferenceProjection??null)!==hash(summary))fail('transcription_projection_attachment_changed','The adopted reference does not match its immutable application conversion receipt.');
}
