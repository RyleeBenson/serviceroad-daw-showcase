import { WHOLE_SOURCE_TRANSCRIPTION_POLICY, AUTHOR_MULTIWINDOW_PROTOCOL } from './audio-transcription-policy.mjs';
import { dispatchSourceTimingAction } from './source-timing-api.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { getSong, getAsset, isSongAssetLinked } from './repository.mjs';
import { getSongPlan } from './song-plan-repository.mjs';
import { listAudioWorkbench } from './audio-repository.mjs';
import * as referenceRepository from './phase-a-repository.mjs';
import { downloadBlob } from './blob.mjs';
import { createMusicReferenceAudioTranscription, correctMusicReferenceAudioTranscription, confirmMusicReferenceAudioTranscription } from './music-reference-transcription.mjs';
import { createAudioTranscriptionAttempts } from './audio-transcription-attempts.mjs';
import { parseAudioTranscriptionResponse } from './audio-transcription-provider.mjs';
import { prepareAudioTranscriptionInput } from './audio-transcription-input.mjs';
import { transcriptionInputStore } from './audio-transcription-input-store.mjs';
import { createConfiguredAudioTranscriptionRuntime } from './audio-transcription-runtime.mjs';
import { songMapFromAbc } from './song-map.mjs';
import { renderTranscription } from './transcription-render.mjs';
import { readRetainedAuthorReferenceConversion, retainAuthorReferenceConversion, createRetainedAuthorReferenceSnapshot, assertRetainedProjectionReference } from './audio-transcription-reference-adoption.mjs';

const pattern = /^\/v1\/songs\/([^/]+)\/audio-transcriptions(?:\/([^/]+))?(?:\/(attach|correct|confirm|recover|cancel|timing-map|timing-choice|project-reference|song-map|render))?$/;
const hash = value => sha256Hex(stableJson(value));
function reviewOperation(fn){try{return fn();}catch(error){if(error instanceof HttpError)throw error;throw new HttpError(400,'invalid_transcription_review',error.message);}}
const bad = (code, message, status=400, details) => { throw new HttpError(status,code,message,details); };
async function readOriginal(asset) {
  if(!Number.isSafeInteger(asset.byteCount) || asset.byteCount < 1 || asset.byteCount > 128*1024*1024) bad('transcription_source_size','The saved source exceeds the bounded transcription input size.');
  const response = await downloadBlob(asset.blobName,0,asset.byteCount+1), chunks=[]; let total=0;
  try {
    for await(const chunk of response.readableStreamBody) { total+=chunk.length; if(total>asset.byteCount)bad('source_integrity','The source size changed.',409); chunks.push(chunk); }
  } finally { response.readableStreamBody?.destroy?.(); }
  const bytes=Buffer.concat(chunks);
  if(bytes.length!==asset.byteCount || sha256Hex(bytes)!==asset.sha256)bad('source_integrity','The original recording failed its saved integrity check.',409);
  return bytes;
}
function persistedSnapshot(snapshot,songId) {
  const value=structuredClone(snapshot); delete value.id; delete value.createdAt; delete value.contentHash;
  return {...value,songId};
}
function publicAttempt(attempt) {
  // Full raw provider responses remain in the evidence store, not composer/UI context.
  const result=attempt.result;
  return {...attempt, ...(result ? {result:{rawAbc:result.rawAbc,provider:result.provider,usage:result.usage,uncertainty:result.uncertainty,
    ...(result.outcome?{outcome:result.outcome,projection:projectionSummary(result)}:{})}}:{}),rawResponse:undefined};
}
function projectionSummary(result) {
  const report=result.evidence?.projectionReport;
  return report?{reportSha256:result.evidence.projectionReportSha256,sourceSelectionSeconds:report.sourceSelectionSeconds,
    projectionExtentSeconds:report.projectionExtentSeconds,notationLeadingQuarterNotes:report.notationLeadingQuarterNotes,
    sourceSelectedNotes:report.sourceSelectedNotes??null,projectedSoundingNotes:report.projectedSoundingNotes??null,
    noteMappingVerified:report.noteMappingVerified===true,audioTimingPreserved:false,originalAudioSelectionUnchanged:true}:null;
}

/** Source-bound Song operations. No client URL, path, provider identity or waveform is trusted. */
export async function dispatchAudioTranscriptionRoute({method,pathname,body,query={}}, dependencies={}) {
  const match=pathname.match(pattern); if(!match)return null;
  const songId=requireUuid(match[1],'songId'), requestId=match[2]?requireUuid(match[2],'requestId'):null, action=match[3];
  if (['timing-map','timing-choice'].includes(action)) return dispatchSourceTimingAction({method,action,songId,requestId,body,query}, dependencies.sourceTiming ?? {});
  const {song=getSong,plan=getSongPlan,asset=getAsset,linked=isSongAssetLinked,workbench=listAudioWorkbench,repo=referenceRepository,readSource=readOriginal,prepare=prepareAudioTranscriptionInput,inputStore=transcriptionInputStore}=dependencies;
  const currentSong=await song(songId);
  if(!currentSong)bad('not_found','Song was not found.',404);
  const sourcePreparationPolicy=action==='project-reference'?WHOLE_SOURCE_TRANSCRIPTION_POLICY:!requestId&&!action&&method==='POST'?body?.sourcePreparationPolicy:method==='GET'&&!requestId?query.sourcePreparationPolicy:undefined;
  if(sourcePreparationPolicy!=null&&sourcePreparationPolicy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY)bad('invalid_transcription_policy','Unknown source preparation policy.');
  let provider=dependencies.provider,jobTransport=dependencies.jobTransport,preparationLimits=dependencies.preparationLimits;
  if(!provider){try{const runtime=await createConfiguredAudioTranscriptionRuntime(undefined,{}, {sourcePreparationPolicy});provider=runtime.provider;jobTransport??=runtime.jobTransport;preparationLimits??=runtime.preparationLimits;}catch{provider={configured:false,identity:null,configurationError:'Transcription execution configuration needs qualification. Saved attempts remain available.'};}}
  const attempts=dependencies.attempts || createAudioTranscriptionAttempts({provider:(preparedInput,options)=>provider.transcribe({preparedInput,...options}),jobTransport});
  const projectionDependencies=dependencies.referenceProjectionStore?{store:dependencies.referenceProjectionStore}:{};
  if(method==='GET'&&requestId&&action==='project-reference'){
    const attempt=await attempts.read({songId,requestId,observeExecution:false});
    const conversion=await readRetainedAuthorReferenceConversion({attempt,currentSong,providerIdentity:provider.identity},projectionDependencies);
    return {status:200,body:{projection:conversion.summary}};
  }
  if(method==='GET'&&!requestId) {
    const page=await attempts.list({songId,limit:25,...(query.cursor?{cursor:query.cursor}:{})});
    return {status:200,body:{...page,capabilities:{configured:provider.configured===true,dispatchEnabled:provider.configured===true},provider:provider.identity,...(provider.configurationError?{configurationError:provider.configurationError}:{})}};
  }
  if(method==='GET'&&requestId&&action==='song-map') {
    const result=await attempts.read({songId,requestId,observeExecution:false});
    const abc=publicAttempt(result).result?.rawAbc;
    if(result.status!=='completed'||!abc)bad('transcription_not_completed','This transcription has no finished score yet.',409);
    return {status:200,body:{songMap:songMapFromAbc(abc)}};
  }
  if(method==='GET'&&requestId&&!action) {
    const result=await attempts.read({songId,requestId});
    if(result.status==='not_found')bad('not_found','This transcription attempt was not found.',404);
    return {status:200,body:{attempt:publicAttempt(result)}};
  }
  if(method!=='POST')return null;
  if(!body||typeof body!=='object'||Array.isArray(body))bad('invalid_request','A transcription request is required.');
  if(action==='cancel'){
    const attempt=await attempts.cancel({songId,requestId});
    return {status:200,body:{attempt:publicAttempt(attempt)}};
  }
  if(action==='recover'){
    const attempt=await attempts.recoverResponse({songId,requestId,parse:(raw,identity)=>{
      if(!identity.options?.providerIdentity||!identity.options?.preparation)bad('transcription_recovery_identity','Saved provider preparation is incomplete; retain this evidence for inspection.',409);
      return parseAudioTranscriptionResponse(raw,{identity:identity.options.providerIdentity,preparedInput:{receipt:identity.options.preparation},maxTokens:5120});
    }});
    return {status:200,body:{attempt:publicAttempt(attempt)}};
  }
  if(action==='render'){
    // Notes-first recreation: these exact SheetSage2 notes go to YuE2 unchanged.
    const attempt=await attempts.read({songId,requestId,observeExecution:false});
    if(attempt.status==='not_found')bad('not_found','This transcription attempt was not found.',404);
    return renderTranscription({song:currentSong,attempt,requestId,instrument:body.instrument,style:body.style,retryOf:body.retryOf??null,notifyWorker:dependencies.notifyWorker},dependencies.render??{});
  }
  const p=await plan(songId);
  const base=requireUuid(body.baseRevisionId,'baseRevisionId');
  const refs=await repo.listMusicReferences(songId);
  const refId=requireUuid(body.referenceId,'referenceId');
  if(action==='project-reference'){
    if(body.sourcePreparationPolicy!==WHOLE_SOURCE_TRANSCRIPTION_POLICY)bad('invalid_transcription_policy','Retained conversion requires the exact whole-source policy.');
    const existing=refs.filter(item=>item.provenance?.transcriptionRequestId===requestId&&item.provenance?.transcriptionReferenceProjection?.originalReferenceId===refId);
    if(existing.length>1)bad('conversation_transcription_ambiguous','Multiple adopted references claim this original attempt.',409);
    if(existing.length){
      const attempt=await attempts.read({songId,requestId,observeExecution:false});
      const conversion=await readRetainedAuthorReferenceConversion({attempt,currentSong,providerIdentity:provider.identity},projectionDependencies);
      if(body.contentHash!==conversion.summary.originalReferenceSha256)bad('stale_reference','This conversion belongs to a different original reference.',409);
      assertRetainedProjectionReference(existing[0],conversion.summary);
      const original=existing[0].sourceAsset??existing[0],savedAsset=await asset(original.assetId);
      if(!savedAsset||!await linked(songId,savedAsset.id)||savedAsset.sha256!==attempt.identity.sourceSha256||original.sha256!==savedAsset.sha256)bad('source_integrity','The adopted recording is no longer linked to this Song.',409);
      return {status:200,body:{reference:existing[0],projection:conversion.summary}};
    }
  }
  if(!p?.currentRevision||p.currentRevision.id.toLowerCase()!==base)bad('stale_plan_revision','Reopen the current Song before changing its transcription.',409);
  const source=refs.find(item=>item.id.toLowerCase()===refId);
  if(!source || source.contentHash!==body.contentHash)bad('stale_reference','The source reference changed. Review the current selection before continuing.',409);
  if(!['audio','confirmed_transcription'].includes(source.kind) || !source.assetId)bad('invalid_reference','Choose a saved audio reference with an exact selected region.');
  const sourceAsset=await asset(source.assetId);
  if(!sourceAsset||!await linked(songId,sourceAsset.id)||sourceAsset.sha256!==source.sha256)bad('source_integrity','The source recording is no longer linked to this Song.',409);
  const w=await workbench(songId), metadata=w.assets.find(item=>item.asset.id.toLowerCase()===source.assetId.toLowerCase());
  if(!metadata)bad('source_integrity','The recording has no verified decoded metadata.',409);
  const decodedSource={sampleRateHz:metadata.decodeSampleRateHz,sampleCount:metadata.sampleCount,...(metadata.asset.channels?{channels:metadata.asset.channels}:{})};
  // Correcting retained notation needs source identity/metadata, but no audio bytes.
  // Start, attach and confirm still verify the original recording before proceeding.
  let originalBytes;
  if(action!=='correct') {
    originalBytes=await readSource(sourceAsset);
    if(sha256Hex(originalBytes)!==sourceAsset.sha256)bad('source_integrity','The original recording failed its saved integrity check.',409);
  }
  let snapshot,referenceConversion;
  if(!requestId&&!action) {
    const id=requireUuid(body.requestId,'requestId');
    if(!provider.configured)bad('transcription_unavailable','Audio transcription is not configured and qualified on this server. Your recording remains saved.',503);
    if(sourcePreparationPolicy===WHOLE_SOURCE_TRANSCRIPTION_POLICY&&provider.identity?.protocol!==AUTHOR_MULTIWINDOW_PROTOCOL)bad('transcription_unavailable','Whole-source transcription is not configured; the source was not shortened.',503);
    const prepared=await prepare({snapshot:source,originalBytes,decodedSource,...(sourcePreparationPolicy?{sourcePreparationPolicy}:{}),...(preparationLimits?{limits:preparationLimits}:{})});
    const retainedArtifacts=await inputStore.retain({songId,requestId:id,preparedInput:prepared});
    const preparedInput={...prepared,receipt:{...prepared.receipt,retainedArtifacts}};
    const identity={songId,requestId:id,refId,referenceSha256:source.contentHash,baseRevisionId:base,sourceSha256:source.sha256,
      selection:preparedInput.receipt.selection||source.selection||{startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz},decodedAudio:preparedInput.receipt.decodedSource||decodedSource,
      providerConfigSha256:hash(provider.identity),options:{...(sourcePreparationPolicy?{sourcePreparationPolicy}:{}),...(jobTransport?{transport:'azure-containerapps-job-blob-v1'}:{}),protocol:provider.identity.protocol,providerIdentity:provider.identity,preparation:preparedInput.receipt,inputReceiptSha256:hash(preparedInput.receipt)}};
    const attempt=await attempts.start({identity,preparedInput,dispatchEnabled:provider.configured===true});
    return {status:attempt.status==='completed'?201:202,body:{attempt:publicAttempt(attempt)}};
  }
  if(action==='project-reference'){
    const attempt=await attempts.read({songId,requestId,observeExecution:false});
    // This is CPU conversion/adoption, not recovery/replay of the historical
    // request. Original provider receipts and its released slot are read only.
    referenceConversion=await retainAuthorReferenceConversion({attempt,currentSong,providerIdentity:provider.identity},projectionDependencies);
    snapshot=createRetainedAuthorReferenceSnapshot({attempt,source,originalBytes,decodedSource,conversion:referenceConversion});
  } else if(action==='attach') {
    const attempt=await attempts.read({songId,requestId});
    if(attempt.status!=='completed'||!attempt.result)bad('transcription_not_completed','No completed response is available. Check the saved attempt; do not blindly start another.',409);
    if(attempt.result.rawAbc===null || attempt.result.outcome?.inference==='failed')bad('transcription_notation_unavailable','This request has a saved outcome but no usable notation. Its original evidence remains available for conversion recovery without repeating inference.',409);
    if(attempt.identity.refId!==refId||attempt.identity.referenceSha256!==source.contentHash||attempt.identity.sourceSha256!==source.sha256)bad('stale_reference','The saved response belongs to a different source or selection. Its evidence remains saved.',409);
    snapshot=reviewOperation(()=>createMusicReferenceAudioTranscription({snapshot:source,originalBytes,decodedSource,rawAbc:attempt.result.rawAbc,provider:attempt.result.provider,usage:attempt.result.usage,evidence:{attemptId:requestId,rawResponseRetained:attempt.hasRawResponse===true,preparation:attempt.result.evidence?.preparation||null,
      ...(attempt.result.outcome?{outcome:attempt.result.outcome,notation:{status:attempt.result.outcome.notation,originalError:attempt.result.evidence?.notation?.originalError??null,
        originalAbcSha256:typeof attempt.result.evidence?.notation?.originalAbc==='string'?sha256Hex(Buffer.from(attempt.result.evidence.notation.originalAbc)):null},projection:projectionSummary(attempt.result)}:{})},uncertainty:attempt.result.uncertainty}));
    snapshot={...snapshot,provenance:{...snapshot.provenance,transcriptionRequestId:requestId}};
  } else if(action==='correct') {
    if(source.provenance?.transcriptionRequestId!==requestId)bad('transcription_identity','The correction belongs to a different transcription.',409);
    snapshot=reviewOperation(()=>correctMusicReferenceAudioTranscription(source,{correctedAbc:body.correctedAbc,expectedContentHash:body.contentHash,reviewerId:currentSong.engineeringFixture?'engineering-fixture':body.humanReviewed===true?'song-owner':'automated-review',humanReviewed:!currentSong.engineeringFixture&&body.humanReviewed===true,reviewedAt:new Date().toISOString(),reviewNote:body.reviewNote||''}));
  } else if(action==='confirm') {
    if(source.provenance?.transcriptionRequestId!==requestId)bad('transcription_identity','The review belongs to a different transcription.',409);
    snapshot=reviewOperation(()=>confirmMusicReferenceAudioTranscription(source,{originalBytes,decodedSource,expectedContentHash:body.contentHash,expectedRawAbcSha256:body.rawAbcSha256,expectedSelectionHash:body.selectionHash,reviewerId:currentSong.engineeringFixture?'engineering-fixture':body.humanReviewed===true?'song-owner':'automated-review',humanReviewed:!currentSong.engineeringFixture&&body.humanReviewed===true,reviewedAt:new Date().toISOString(),reviewNote:body.reviewNote||''}));
  } else return null;
  if(referenceConversion){
    const saved=await repo.saveRetainedTranscriptionReference({songId,baseRevisionId:base,referenceId:referenceConversion.summary.referenceId,
      sourceReferenceId:refId,expectedReferenceContentHash:source.contentHash,snapshot:persistedSnapshot(snapshot,songId)});
    assertRetainedProjectionReference(saved.reference,referenceConversion.summary);
    return {status:saved.reused?200:201,body:{reference:saved.reference,projection:referenceConversion.summary}};
  }
  const replacement=await repo.replaceMusicReferenceAndRebindPlan({songId,baseRevisionId:base,snapshot:persistedSnapshot(snapshot,songId),supersedesReferenceId:refId,
    summary:action==='confirm'?'Audio transcription reviewed for the Song':'Audio transcription saved for review'});
  if(replacement.stale)bad('stale_plan_revision','The Song changed while saving. The original transcription response remains available; review it against the current Song.',409);
  return {status:201,body:{reference:replacement.reference,...(replacement.plan?{plan:replacement.plan}:{})}};
}
