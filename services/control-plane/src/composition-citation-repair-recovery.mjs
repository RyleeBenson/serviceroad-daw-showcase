import {HttpError,newId,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {buildCompositionPlanConformanceRequest,attestCompositionPlanConformanceSource} from './composition-plan-conformance.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest,buildCompositionPlanConformanceCitationRepairReport,sanitizeCompositionPlanConformanceCitations,citationRepairPromptVersionFromInput} from './composition-plan-conformance-citation-repair.mjs';
import {validateCompositionCurrentReviewSelection,validateCompositionCurrentReviewDecisionHistory,compositionCurrentReviewPromptEncodingVersion,assertNoUnattachedCorrections,buildCurrentMusicalPins} from './composition-review-current.mjs';
import {assertComposerDispatchEnabled} from './provider-dispatch.mjs';

const hash=value=>sha256Hex(stableJson(value));
const clone=value=>structuredClone(value);
const same=(a,b)=>stableJson(a)===stableJson(b);
const reject=(message,details)=>{throw new HttpError(409,'composition_citation_recovery_unavailable',message,details);};
const iso=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const uuid=(value,label)=>requireUuid(value,label);
export function compositionCitationRecoveryStage(score,sourceStage=`plan_conformance_review_v5:${score}`){
  if(sourceStage===`plan_conformance:${score}`)return `plan_conformance_citation_repair_v2:${score}`;
  if(sourceStage===`plan_conformance_review_v5:${score}`)return `plan_conformance_review_v5_citation_repair_v2:${score}`;
  reject('The citation recovery source must identify an exact initial or V5 assessment stage.');
}
const fields=['schemaVersion','mode','id','createdAt','reason','sourceStateSha256','runId','songId','reviewId','baseRevisionId','selectionSha256','compositionSha256','sourceAttemptId','failedRepairAttemptId','recoveryAttemptId','stage','attemptSha256s','sourceReceipt','failedStartedReceipt','failedReceipt','sourceRequest','repairRequest','decisionSha256'];
function digest(decision){const {decisionSha256,...core}=decision;return hash(core);}
function receipt(receipt,{runId,attemptId,eventType}){
  if(!receipt||!same(Object.keys(receipt).sort(),['attemptId','eventType','payload','payloadSha256','runId','schemaVersion'])
    ||receipt.schemaVersion!==1||uuid(receipt.runId,'receipt run')!==uuid(runId,'run')
    ||uuid(receipt.attemptId,'receipt attempt')!==uuid(attemptId,'attempt')||receipt.eventType!==eventType
    ||!receipt.payload||typeof receipt.payload!=='object'||Array.isArray(receipt.payload)||hash(receipt.payload)!==receipt.payloadSha256)
    reject(`The exact ${eventType} receipt is missing or changed.`);
  return receipt.payload;
}
function exactRequestEvidence(evidence,request){
  return evidence&&evidence.requestedModel==='gpt-6-luna'&&evidence.deployment==='serviceroad-coproducer-luna'&&evidence.reasoningEffort==='max'
    &&evidence.responseStream===true&&evidence.maxOutputTokens===128000&&evidence.httpStatus===200
    &&evidence.requestSha256===request.providerRequestSha256&&same(evidence.input,request.input)
    &&evidence.instructions===request.instructions&&same(evidence.responseFormat,{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true});
}
function summary(evidence){
  const value={};
  for(const key of ['correlationId','requestSha256','requestedModel','deployment','reasoningEffort','responseStream','streamEventCount','terminalSequenceNumber','maxOutputTokens','startedAt','dispatchedAt','completedAt','httpStatus','providerRequestId','responseId','model','resolvedModel','resolvedModelVersion','deploymentVerifiedAt','status','outcome'])
    if(['string','number','boolean'].includes(typeof evidence[key]))value[key]=evidence[key];
  if(evidence.usage&&typeof evidence.usage==='object'){
    const usage={};
    for(const [target,...aliases] of [['inputTokens','input_tokens','inputTokens'],['outputTokens','output_tokens','outputTokens'],['totalTokens','total_tokens','totalTokens'],['cachedInputTokens','cached_input_tokens','cachedInputTokens'],['reasoningTokens','reasoning_tokens','reasoningTokens']]){
      const found=aliases.map(key=>evidence.usage[key]).find(Number.isFinite);if(found!==undefined)usage[target]=found;
    }
    const input=evidence.usage.input_tokens_details||evidence.usage.inputTokensDetails,output=evidence.usage.output_tokens_details||evidence.usage.outputTokensDetails;
    if(usage.cachedInputTokens===undefined&&Number.isFinite(input?.cached_tokens??input?.cachedTokens))usage.cachedInputTokens=input.cached_tokens??input.cachedTokens;
    if(usage.reasoningTokens===undefined&&Number.isFinite(output?.reasoning_tokens??output?.reasoningTokens))usage.reasoningTokens=output.reasoning_tokens??output.reasoningTokens;
    if(Object.keys(usage).length)value.usage=usage;
  }
  if(typeof evidence.incompleteDetails?.reason==='string')value.incompleteReason=evidence.incompleteDetails.reason.slice(0,240);
  if(evidence.providerError&&typeof evidence.providerError==='object'){
    value.providerError={};if(typeof evidence.providerError.code==='string')value.providerError.code=evidence.providerError.code.slice(0,160);
    if(typeof evidence.providerError.message==='string')value.providerError.message=evidence.providerError.message.slice(0,640);
  }
  if(evidence.output!==undefined)value.providerOutputSha256=hash(evidence.output);
  return value;
}
function evidenceReferenceMatches(attempt,runId,forbidden){
  const ref=attempt.evidenceRef;if(!ref)return;
  if(ref.runId!==runId||ref.attemptId!==attempt.id||ref.store!=='composition-provider-evidence'
    ||!Array.isArray(ref.localEvents)||!Array.isArray(ref.providerAttemptEventIds)
    ||new Set(ref.providerAttemptEventIds).size!==ref.providerAttemptEventIds.length
    ||ref.localEvents.some(event=>!event||!['started','completed','failed','outcome_unknown','validation_failed'].includes(event.eventType)||!/^[a-f0-9]{64}$/.test(event.payloadSha256||'')||forbidden.includes(event.eventType))
    ||new Set(ref.localEvents.map(event=>event.eventType)).size!==ref.localEvents.length)reject('Provider receipt references contain malformed or contradictory terminal proof.');
  for(const id of ref.providerAttemptEventIds)uuid(id,'provider event');
}
/** Redacted diagnostics only. These observations cannot authorize a recovery. */
export function describeCompositionCitationFailure({failedReceipt,request=null}={}){
  const evidence=failedReceipt?.payload?.evidence,stream=evidence?.stream;
  const missingFields=[],unsupportedFields=[];
  const check=(path,value,valid)=>{if(value===undefined)missingFields.push(path);else if(!valid)unsupportedFields.push(path);};
  check('failedReceipt',failedReceipt,!!failedReceipt);
  check('failedReceipt.payload.error.code',failedReceipt?.payload?.error?.code,failedReceipt?.payload?.error?.code==='composer_stream_failed');
  for(const [key,expected] of Object.entries({requestedModel:'gpt-6-luna',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',responseStream:true,maxOutputTokens:128000,httpStatus:200,outcome:'failed'}))check(`evidence.${key}`,evidence?.[key],evidence?.[key]===expected);
  for(const key of ['startedAt','dispatchedAt','completedAt'])check(`evidence.${key}`,evidence?.[key],iso(evidence?.[key]));
  for(const key of ['responseId','providerRequestId'])check(`evidence.${key}`,evidence?.[key],typeof evidence?.[key]==='string'&&!!evidence[key]);
  for(const [key,expected] of Object.entries({type:'model_error',code:null,param:null}))check(`evidence.providerError.${key}`,evidence?.providerError?.[key],evidence?.providerError?.[key]===expected);
  check('evidence.providerError.message',evidence?.providerError?.message,typeof evidence?.providerError?.message==='string'&&!!evidence.providerError.message.trim());
  if(evidence?.status!=null)unsupportedFields.push('evidence.status');
  if(evidence&&Object.hasOwn(evidence,'output'))unsupportedFields.push('evidence.output');
  if(evidence?.terminalSequenceNumber!==undefined)unsupportedFields.push('evidence.terminalSequenceNumber');
  check('evidence.stream',stream,!!stream&&typeof stream==='object'&&!Array.isArray(stream));
  check('evidence.stream.partialText',stream?.partialText,typeof stream?.partialText==='string'&&stream.partialText.length>0&&stream.partialText.length<=8*1024*1024);
  check('evidence.stream.partialTruncated',stream?.partialTruncated,stream?.partialTruncated===false);
  check('evidence.stream.terminalEventType',stream?.terminalEventType,stream?.terminalEventType===null);
  for(const key of ['byteCount','partialByteCount','eventCount'])check(`evidence.stream.${key}`,stream?.[key],Number.isSafeInteger(stream?.[key])&&stream[key]>=0);
  for(const key of ['sha256','partialSha256'])check(`evidence.stream.${key}`,stream?.[key],/^[a-f0-9]{64}$/.test(stream?.[key]||''));
  check('evidence.streamEventCount',evidence?.streamEventCount,Number.isSafeInteger(evidence?.streamEventCount)&&evidence.streamEventCount>=2);
  check('evidence.stream.responseId',stream?.responseId,typeof stream?.responseId==='string'&&!!stream.responseId&&stream.responseId===evidence?.responseId);
  let capturedByteCount=null,digestsConsistent=null,frameCount=null,framesParseable=null,sequencesStrict=null,createdResponseMatches=null,terminalErrorMatches=null,terminalEventType=null,returnedOutputPresent=null,unsupportedOutputItemCount=null;
  if(typeof stream?.partialText==='string'&&stream.partialText.length<=8*1024*1024){
    const bytes=Buffer.from(stream.partialText,'utf8');capturedByteCount=bytes.length;
    digestsConsistent=stream.byteCount===bytes.length&&stream.partialByteCount===bytes.length&&stream.sha256===sha256Hex(bytes)&&stream.partialSha256===sha256Hex(bytes);
    if(!digestsConsistent)unsupportedFields.push('evidence.stream.byteCountsAndDigests');
    try{
      const frames=[];let data=[],event=null;
      for(const line of stream.partialText.split(/\r?\n/)){
        if(!line){if(data.length){const frame=JSON.parse(data.join('\n'));if(!frame||typeof frame.type!=='string'||event!==null&&event!==frame.type)throw Error();frames.push(frame);}data=[];event=null;continue;}
        if(line.startsWith('event:')){if(event!==null)throw Error();event=line.slice(6).trimStart();}
        else if(line.startsWith('data:'))data.push(line.slice(5).trimStart());
      }
      if(data.length||event!==null)throw Error();
      frameCount=frames.length;framesParseable=true;
      sequencesStrict=frames.every((frame,index)=>Number.isSafeInteger(frame.sequence_number)&&frame.sequence_number>=0&&(!index||frame.sequence_number>frames[index-1].sequence_number));
      createdResponseMatches=frames.some(frame=>frame.type==='response.created'&&frame.response?.id===evidence?.responseId)&&frames.every(frame=>!frame.response?.id||frame.response.id===evidence?.responseId);
      terminalEventType=frames.at(-1)?.type??null;
      terminalErrorMatches=terminalEventType==='error'&&same(frames.at(-1)?.error,evidence?.providerError)&&!frames.slice(0,-1).some(frame=>['error','response.completed','response.failed','response.incomplete'].includes(frame.type));
      if(frameCount!==evidence?.streamEventCount||frameCount!==stream.eventCount)unsupportedFields.push('evidence.stream.eventCounts');
      if(!sequencesStrict)unsupportedFields.push('evidence.stream.sequenceNumbers');
      if(!createdResponseMatches)unsupportedFields.push('evidence.stream.createdResponseIdentity');
      if(!terminalErrorMatches)unsupportedFields.push('evidence.stream.terminalError');
      const returned=value=>Array.isArray(value)?value.some(returned):!!value&&typeof value==='object'&&Object.entries(value).some(([key,child])=>(['text','delta','refusal','transcript','content'].includes(key)&&typeof child==='string'&&child.length>0)||(child&&typeof child==='object'&&returned(child)));
      returnedOutputPresent=frames.some(frame=>frame.type.startsWith('response.output_text.')||frame.type.startsWith('response.refusal.')||frame.type.startsWith('response.content_part.')||frame.type.startsWith('response.output_item.')?returned(frame):returned(frame.response?.output));
      unsupportedOutputItemCount=frames.flatMap(frame=>[...(Array.isArray(frame.response?.output)?frame.response.output:[]),...(['response.output_item.added','response.output_item.done'].includes(frame.type)?[frame.item]:[])]).filter(item=>!item||typeof item!=='object'||!['reasoning','message'].includes(item.type)).length;
      if(returnedOutputPresent)unsupportedFields.push('evidence.stream.returnedOutput');
      if(unsupportedOutputItemCount||frames.some(frame=>frame.type.startsWith('response.function_call')||frame.type.startsWith('response.tool_call')))unsupportedFields.push('evidence.stream.outputItemTypes');
    }catch{framesParseable=false;unsupportedFields.push('evidence.stream.sseFrames');}
  }
  if(request){
    for(const [key,expected] of Object.entries({input:request.input,instructions:request.instructions,requestSha256:request.providerRequestSha256,responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}}))check(`evidence.${key}`,evidence?.[key],same(evidence?.[key],expected));
  }
  const safeScalar=value=>typeof value==='string'?value.slice(0,160):['number','boolean'].includes(typeof value)?value:null;
  return{applicationCode:safeScalar(failedReceipt?.payload?.error?.code),providerErrorType:safeScalar(evidence?.providerError?.type),outcome:safeScalar(evidence?.outcome),httpStatus:safeScalar(evidence?.httpStatus),responseStream:safeScalar(evidence?.responseStream),
    streamPresent:!!stream,partialTextPresent:typeof stream?.partialText==='string',partialTruncated:safeScalar(stream?.partialTruncated),capturedByteCount,declaredByteCount:Number.isSafeInteger(stream?.byteCount)?stream.byteCount:null,
    declaredEventCount:Number.isSafeInteger(evidence?.streamEventCount)?evidence.streamEventCount:null,frameCount,framesParseable,sequencesStrict,createdResponseMatches,terminalEventType:safeScalar(terminalEventType),terminalErrorMatches,digestsConsistent,returnedOutputPresent,unsupportedOutputItemCount,
    missingFields:[...new Set(missingFields)],unsupportedFields:[...new Set(unsupportedFields)]};
}
function assertFailedModelStream({attempt,started,failed,request}){
  const evidence=failed.evidence,stream=evidence?.stream;
  if(attempt.status!=='failed'||attempt.validationFailed===true||attempt.error?.code!=='composer_stream_failed'
    ||attempt.output!=null||attempt.completedAt!=null||attempt.outputSha256!=null||attempt.recoveredFromLocalReceipt===true
    ||attempt.evidenceDurablyReconciled===true||attempt.revalidatedRetainedOutput===true||attempt.resolvedByAttemptId!=null
    ||attempt.evidence!=null&&!same(attempt.evidence,failed.evidence)
    ||attempt.evidenceSummary!=null&&!same(attempt.evidenceSummary,summary(failed.evidence||{}))
    ||failed.error?.code!=='composer_stream_failed'||failed.output!=null
    ||!same(started.input,request.input)||started.instructions!==request.instructions||typeof started.leaseToken!=='string'||!started.leaseToken
    ||!exactRequestEvidence(evidence,request)||evidence.outcome!=='failed'||evidence.status!=null||Object.hasOwn(evidence,'output')
    ||evidence.terminalSequenceNumber!==undefined||evidence.providerError?.type!=='model_error'
    ||evidence.providerError.code!==null||evidence.providerError.param!==null||typeof evidence.providerError.message!=='string'||!evidence.providerError.message.trim()
    ||!iso(evidence.startedAt)||!iso(evidence.dispatchedAt)||!iso(evidence.completedAt)
    ||Date.parse(evidence.startedAt)>Date.parse(evidence.dispatchedAt)||Date.parse(evidence.dispatchedAt)>Date.parse(evidence.completedAt)
    ||typeof evidence.providerRequestId!=='string'||!evidence.providerRequestId
    ||!stream||stream.terminalEventType!==null||stream.partialTruncated!==false||typeof stream.partialText!=='string'
    ||stream.partialText.length>8*1024*1024||typeof evidence.responseId!=='string'||!evidence.responseId||stream.responseId!==evidence.responseId)
    reject('Only the exact output-free terminal model_error citation failure is eligible.');
  const bytes=Buffer.from(stream.partialText,'utf8');
  if(!bytes.length||bytes.length>8*1024*1024||stream.byteCount!==bytes.length||stream.partialByteCount!==bytes.length
    ||stream.sha256!==sha256Hex(bytes)||stream.partialSha256!==sha256Hex(bytes))reject('The saved failed stream bytes changed or are incomplete.');
  const frames=[];let sequence=-1,event=null,data=[];
  for(const line of stream.partialText.split(/\r?\n/)){
    if(!line){if(data.length){let frame;try{frame=JSON.parse(data.join('\n'));}catch{reject('The saved failed stream contains invalid JSON.');}
      if(!frame||typeof frame.type!=='string'||event!==null&&event!==frame.type||!Number.isSafeInteger(frame.sequence_number)||frame.sequence_number<=sequence)reject('The saved failed stream event order is invalid.');
      sequence=frame.sequence_number;frames.push(frame);}event=null;data=[];continue;}
    if(line.startsWith(':'))continue;
    if(line.startsWith('event:')){if(event!==null)reject('The saved failed stream has ambiguous event names.');event=line.slice(6).trimStart();}
    else if(line.startsWith('data:'))data.push(line.slice(5).trimStart());
  }
  if(data.length||event!==null||frames.length!==evidence.streamEventCount||frames.length!==stream.eventCount||frames.length<2
    ||frames.at(-1)?.type!=='error'||!same(frames.at(-1).error,evidence.providerError)
    ||!frames.some(frame=>frame.type==='response.created'&&frame.response?.id===evidence.responseId)
    ||frames.some(frame=>frame.response?.id&&frame.response.id!==evidence.responseId)
    ||frames.slice(0,-1).some(frame=>['error','response.completed','response.failed','response.incomplete'].includes(frame.type)))
    reject('The saved stream does not prove one terminal model error.');
  for(const frame of frames){
    const items=[...(Array.isArray(frame.response?.output)?frame.response.output:[]),...(['response.output_item.added','response.output_item.done'].includes(frame.type)?[frame.item]:[])];
    if(items.some(item=>!item||typeof item!=='object'||!['reasoning','message'].includes(item.type)))reject('The failed citation stream contains unsupported tool or output items.');
    if(frame.response?.output!=null&&!Array.isArray(frame.response.output))reject('The failed citation stream has malformed output.');
    if(frame.type.startsWith('response.function_call')||frame.type.startsWith('response.tool_call'))reject('Citation repair cannot call provider tools.');
  }
  const returned=value=>{
    if(Array.isArray(value))return value.some(returned);
    if(!value||typeof value!=='object')return false;
    return Object.entries(value).some(([key,child])=>(['text','delta','refusal','transcript','content'].includes(key)&&typeof child==='string'&&child.length>0)||(child&&typeof child==='object'&&returned(child)));
  };
  if(frames.some(frame=>frame.type.startsWith('response.output_text.')||frame.type.startsWith('response.refusal.')
    ||frame.type.startsWith('response.content_part.')||frame.type.startsWith('response.output_item.')?returned(frame):returned(frame.response?.output)))
    reject('The failed citation response contains partial output and cannot be retried by this action.');
}
/**
 * Resolve the exact saved assessment kind without fabricating a review-current
 * decision. Without a completed receipt this returns routing only; a request
 * and initial-assessment selection proof require genuine retained evidence.
 */
export function resolveCompositionCitationSourceSelection({run,sourceAttemptId,sourceReceipt}={}){
  const state=run?.state;
  if(!state||run.proposalId!=null||!['review_required','cancelled','running','completed'].includes(run.status))
    reject('An unpublished saved score assessment is required.');
  assertNoUnattachedCorrections(state);
  const currentSelection=state.reviewCurrentMode?validateCompositionCurrentReviewSelection({run}):null;
  const pins=currentSelection??buildCurrentMusicalPins(run);
  const kind=currentSelection?'review_current_v5':'initial_assessment';
  const sourceStage=currentSelection?.stage??`plan_conformance:${state.compositionSha256}`;
  const repairStage=currentSelection?`plan_conformance_review_v5_citation_repair:${state.compositionSha256}`
    :`plan_conformance_citation_repair:${state.compositionSha256}`;
  const recoveryStage=compositionCitationRecoveryStage(state.compositionSha256,sourceStage);
  if(!Array.isArray(state.attempts)||new Set(state.attempts.map(item=>uuid(item?.id,'attempt'))).size!==state.attempts.length)
    reject('Saved attempt identities are ambiguous.');
  const sources=state.attempts.filter(item=>item.stage===sourceStage),sourceAttempt=sources[0];
  if(sources.length!==1||sourceAttempt.status!=='completed'||sourceAttempt.validationFailed===true
    ||sourceAttemptId!==undefined&&sourceAttempt.id!==sourceAttemptId)
    reject('Select exactly one completed assessment for this score and its original initial or V5 stage.');
  const result={kind,sourceAttempt,sourceStage,repairStage,recoveryStage,selection:currentSelection,request:null};
  if(!sourceReceipt)return result;
  const sourcePayload=receipt(sourceReceipt,{runId:run.id,attemptId:sourceAttempt.id,eventType:'completed'});
  if(!['pass','review_required'].includes(sourcePayload.output?.status))
    reject('Citation-only recovery requires the exact completed source assessment verdict.');
  if(sourceAttempt.outputSha256&&sourceAttempt.outputSha256!==hash(sourcePayload.output)
    ||sourceAttempt.output!==undefined&&!same(sourceAttempt.output,sourcePayload.output)
    ||sourceAttempt.evidence!==undefined&&!same(sourceAttempt.evidence,sourcePayload.evidence)
    ||sourceAttempt.evidenceSummary!=null&&!same(sourceAttempt.evidenceSummary,summary(sourcePayload.evidence||{})))
    reject('The original completed assessment changed.');
  evidenceReferenceMatches(sourceAttempt,run.id,['failed','outcome_unknown','validation_failed']);
  const saved=sourceAttempt.evidenceRef?.localEvents?.filter(item=>item.eventType==='completed')??[];
  if(saved.length>1||saved.length===1&&saved[0].payloadSha256!==sourceReceipt.payloadSha256)
    reject('The completed assessment digest no longer matches its immutable receipt.');
  const encoding=sourcePayload.evidence?.input?.promptEncodingVersion;
  const promptEncodingVersion=currentSelection?compositionCurrentReviewPromptEncodingVersion(currentSelection):encoding===undefined?1:encoding;
  if(!currentSelection&&promptEncodingVersion===6
    ||currentSelection&&(encoding??1)!==promptEncodingVersion)
    reject('The completed assessment must use its exact selected prompt version; factual version 6 needs an immutable factual-review selection.');
  const request=buildCompositionPlanConformanceRequest({planDocument:state.planDocument,composition:state.composition,promptEncodingVersion});
  const sourceProof=attestCompositionPlanConformanceSource({request,planDocument:state.planDocument,composition:state.composition,
    value:sourcePayload.output,evidence:sourcePayload.evidence});
  // Existing V5 selection bytes are deliberately unchanged. Initial recovery
  // binds saved approval, complete musical pins and the actual completed request.
  const selection=currentSelection??{schemaVersion:1,kind:'initial_assessment',...pins,stage:sourceStage,
    sourceAttemptId:sourceAttempt.id,sourceReceiptSha256:sourceReceipt.payloadSha256,
    promptEncodingVersion,sourceRequestSha256:sourceProof.requestSha256,sourceEvidenceSha256:sourceProof.evidenceSha256,
    sourceAssessmentSha256:sourceProof.assessmentSha256};
  return{...result,selection,request,sourcePayload};
}
function sourceContext({run,sourceAttemptId,failedRepairAttemptId,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt=null,sourceTombstones=[],failedTombstones=[]}){
  const state=run?.state;
  const resolved=resolveCompositionCitationSourceSelection({run,sourceAttemptId,sourceReceipt});
  const {selection,request}=resolved;
  const sourceAttempts=state.attempts.filter(item=>item.stage===resolved.sourceStage);
  const legacyStage=resolved.repairStage;
  const failedAttempts=state.attempts.filter(item=>item.stage===legacyStage);
  const source=sourceAttempts[0],failedAttempt=failedAttempts[0];
  if(sourceAttempts.length!==1||failedAttempts.length!==1||source?.id!==sourceAttemptId||source.status!=='completed'||source.validationFailed===true
    ||failedAttempt?.id!==failedRepairAttemptId||sourceAttemptId===failedRepairAttemptId||failedCompletedReceipt!=null
    ||sourceTombstones.some(Boolean)||failedTombstones.some(Boolean))
    reject('Select the exact completed initial or V5 assessment and its single failed original citation attempt.');
  const sourcePayload=receipt(sourceReceipt,{runId:run.id,attemptId:sourceAttemptId,eventType:'completed'});
  if(!['pass','review_required'].includes(sourcePayload.output?.status))reject('Citation-only recovery requires the exact completed source assessment verdict.');
  const started=receipt(failedStartedReceipt,{runId:run.id,attemptId:failedRepairAttemptId,eventType:'started'});
  const failed=receipt(failedReceipt,{runId:run.id,attemptId:failedRepairAttemptId,eventType:'failed'});
  if(source.outputSha256&&source.outputSha256!==hash(sourcePayload.output)||source.output!==undefined&&!same(source.output,sourcePayload.output)
    ||source.evidence!==undefined&&!same(source.evidence,sourcePayload.evidence)
    ||source.evidenceSummary!=null&&!same(source.evidenceSummary,summary(sourcePayload.evidence||{})))reject('The original completed assessment changed.');
  for(const [attempt,eventType,event] of [[source,'completed',sourceReceipt],[failedAttempt,'started',failedStartedReceipt],[failedAttempt,'failed',failedReceipt]]){
    evidenceReferenceMatches(attempt,run.id,attempt===source?['failed','outcome_unknown','validation_failed']:['completed','outcome_unknown','validation_failed']);
    const saved=attempt.evidenceRef?.localEvents?.filter(item=>item.eventType===eventType)||[];
    if(saved.length>1||saved.length===1&&saved[0].payloadSha256!==event.payloadSha256)reject('A retained provider event digest no longer matches its immutable receipt.');
  }
  if(!same(failedAttempt.error,failed.error)||failedAttempt.evidenceSummary?.requestSha256&&failedAttempt.evidenceSummary.requestSha256!==failed.evidence?.requestSha256)reject('The failed attempt no longer matches its saved error evidence.');
  const args={request,planDocument:state.planDocument,composition:state.composition,value:sourcePayload.output,evidence:sourcePayload.evidence};
  const sanitized=sanitizeCompositionPlanConformanceCitations(args);
  const sanitizedPins=sanitized.changed?{baseAssessment:sanitized.assessment,sanitization:sanitized.audit}:{};
  const legacyRequest=buildCompositionPlanConformanceCitationRepairRequest({...args,...sanitizedPins,
    citationRepairPromptVersion:citationRepairPromptVersionFromInput(started.input)});
  try{assertFailedModelStream({attempt:failedAttempt,started,failed,request:legacyRequest});}
  catch(error){if(error instanceof HttpError)error.details={failureShape:describeCompositionCitationFailure({failedReceipt,request:legacyRequest})};throw error;}
  const repairRequest=buildCompositionPlanConformanceCitationRepairRequest({...args,...sanitizedPins,citationRepairPromptVersion:2});
  return{...resolved,selection,request,repairRequest,sourcePayload,sanitizedPins};
}
/** Authenticate the append-only decision envelope without replacing any retained receipt. */
export function validateCompositionCitationRecoveryDecisionHistory({run}={}){
  const state=run?.state,history=state?.citationRepairRecoveryDecisions??[];
  if(!state||!Array.isArray(history)||!Array.isArray(state.attempts)
    ||new Set(state.attempts.map(item=>uuid(item?.id,'attempt'))).size!==state.attempts.length
    ||(history.length?!same(state.citationRepairRecoveryMode,history.at(-1)):state.citationRepairRecoveryMode!=null))
    reject('The active citation recovery must identify the latest immutable decision.');
  const ids=new Set(),tuples=new Set(),recoveryIds=new Set();
  let previousPrefix=-1;
  for(const [index,decision] of history.entries()){
    if(!decision||!same(Object.keys(decision).sort(),[...fields].sort())||decision.schemaVersion!==1||decision.mode!=='citation_repair_only_v2'
      ||!iso(decision.createdAt)||typeof decision.reason!=='string'||!decision.reason.trim()||decision.reason.length>2000
      ||decision.decisionSha256!==digest(decision)||!Array.isArray(decision.attemptSha256s)
      ||decision.attemptSha256s.some(value=>!/^[a-f0-9]{64}$/.test(value||''))
      ||!['sourceStateSha256','selectionSha256','compositionSha256'].every(key=>/^[a-f0-9]{64}$/.test(decision[key]||''))
      ||decision.runId!==run.id||decision.songId!==run.songId||decision.reviewId!==run.reviewId||decision.baseRevisionId!==state.baseRevisionId
      ||decision.stage!==compositionCitationRecoveryStage(decision.compositionSha256,state.attempts.find(item=>item.id===decision.sourceAttemptId)?.stage??null))
      reject('A persisted citation recovery decision changed.');
    for(const key of ['id','runId','songId','reviewId','baseRevisionId','sourceAttemptId','failedRepairAttemptId','recoveryAttemptId'])uuid(decision[key],key);
    const tuple=stableJson([decision.compositionSha256,decision.sourceAttemptId,decision.failedRepairAttemptId]);
    if(new Set([decision.sourceAttemptId,decision.failedRepairAttemptId,decision.recoveryAttemptId]).size!==3
      ||ids.has(decision.id)||tuples.has(tuple)||recoveryIds.has(decision.recoveryAttemptId))
      reject('An exact score assessment can select only one distinct citation recovery.');
    ids.add(decision.id);tuples.add(tuple);recoveryIds.add(decision.recoveryAttemptId);
    const prefixLength=decision.attemptSha256s.length;
    if(prefixLength<=previousPrefix||state.attempts.length<prefixLength
      ||!same(state.attempts.slice(0,prefixLength).map(hash),decision.attemptSha256s))
      reject('The immutable citation provider-attempt prefix changed.');
    previousPrefix=prefixLength;
    const prefix=state.attempts.slice(0,prefixLength);
    if(!prefix.some(item=>item.id===decision.sourceAttemptId)||!prefix.some(item=>item.id===decision.failedRepairAttemptId)
      ||prefix.some(item=>item.id===decision.recoveryAttemptId||item.stage===decision.stage))
      reject('The citation decision does not name its exact unused source and repair attempts.');
    const matching=state.attempts.filter(item=>item.id===decision.recoveryAttemptId||item.stage===decision.stage),attempt=state.attempts[prefixLength];
    if(matching.length>1||matching.length===1&&(matching[0]!==attempt||attempt.id!==decision.recoveryAttemptId
      ||attempt.stage!==decision.stage||attempt.attempt!==0||attempt.citationRepairRecoveryDecisionId!==decision.id))
      reject('This citation decision cannot authorize another attempt or stage.');
    if(index<history.length-1&&(!attempt||attempt.id!==decision.recoveryAttemptId||attempt.status!=='completed'
      ||attempt.evidenceDurablyReconciled!==true||attempt.validationFailed===true))
      reject('Every earlier citation recovery must retain its completed, durably attached attempt.');
    receipt(decision.sourceReceipt,{runId:run.id,attemptId:decision.sourceAttemptId,eventType:'completed'});
    receipt(decision.failedStartedReceipt,{runId:run.id,attemptId:decision.failedRepairAttemptId,eventType:'started'});
    receipt(decision.failedReceipt,{runId:run.id,attemptId:decision.failedRepairAttemptId,eventType:'failed'});
  }
  return history;
}
export function selectCompositionCitationRepairRecovery({run,expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,reason,createdAt=new Date().toISOString(),...receipts}={}){
  if(!['review_required','cancelled'].includes(run?.status))reject('Stop the run before selecting one citation repair.');
  if(hash(run.state)!==expectedStateSha256)throw new HttpError(409,'stale_composition_recovery','The saved score review changed. Reload it before repairing citations.');
  if(uuid(baseRevisionId,'baseRevisionId')!==uuid(run.state.baseRevisionId,'baseRevisionId')||uuid(reviewId,'reviewId')!==uuid(run.reviewId,'reviewId'))reject('The selected approval changed.');
  const history=validateCompositionCitationRecoveryDecisionHistory({run});
  if(history.some(decision=>decision.compositionSha256===run.state.compositionSha256
    &&decision.sourceAttemptId===sourceAttemptId&&decision.failedRepairAttemptId===failedRepairAttemptId))
    reject('This exact score assessment already selected its one citation recovery.');
  if(history.length){
    const previous=history.at(-1),attempt=run.state.attempts[previous.attemptSha256s.length];
    if(attempt?.id!==previous.recoveryAttemptId||attempt.status!=='completed'||attempt.evidenceDurablyReconciled!==true||attempt.validationFailed===true)
      reject('Complete and authenticate the preceding citation recovery before selecting another score assessment.');
  }
  if(typeof reason!=='string'||!reason.trim()||reason.length>2000||!iso(createdAt))reject('A valid repair reason and exact selection time are required.');
  const checked=sourceContext({run,sourceAttemptId,failedRepairAttemptId,...receipts});
  const stage=checked.recoveryStage;
  if(run.state.attempts.some(item=>item.stage===stage))reject('The V2 citation repair stage for this score has already been used.');
  const decision={schemaVersion:1,mode:'citation_repair_only_v2',id:newId(),createdAt,reason:reason.trim(),sourceStateSha256:expectedStateSha256,
    runId:run.id,songId:run.songId,reviewId:run.reviewId,baseRevisionId:run.state.baseRevisionId,selectionSha256:hash(checked.selection),compositionSha256:run.state.compositionSha256,
    sourceAttemptId,failedRepairAttemptId,recoveryAttemptId:newId(),stage,attemptSha256s:run.state.attempts.map(hash),
    sourceReceipt:clone(receipts.sourceReceipt),failedStartedReceipt:clone(receipts.failedStartedReceipt),failedReceipt:clone(receipts.failedReceipt),sourceRequest:checked.request,repairRequest:checked.repairRequest};
  decision.decisionSha256=digest(decision);
  const state=clone(run.state);state.citationRepairRecoveryDecisions=[...clone(history),decision];state.citationRepairRecoveryMode=clone(decision);
  return state;
}
export function validateCompositionCitationRepairRecovery({run,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt=null,sourceTombstones=[],failedTombstones=[]}={}){
  // Omitted proof supports pure state projection; an authoritative read returning
  // null must never be replaced by a retained, self-hashed decision snapshot.
  if([sourceReceipt,failedStartedReceipt,failedReceipt].some(value=>value===null))
    reject('The original citation source receipts are unavailable.');
  const state=run?.state,history=validateCompositionCitationRecoveryDecisionHistory({run}),decision=history.at(-1);
  if(!decision||decision.compositionSha256!==state.compositionSha256)reject('The active citation recovery does not select this exact score.');
  const checked=sourceContext({run,sourceAttemptId:decision.sourceAttemptId,failedRepairAttemptId:decision.failedRepairAttemptId,
    sourceReceipt:sourceReceipt??decision.sourceReceipt,failedStartedReceipt:failedStartedReceipt??decision.failedStartedReceipt,failedReceipt:failedReceipt??decision.failedReceipt,failedCompletedReceipt,sourceTombstones,failedTombstones});
  if(!same(checked.request,decision.sourceRequest)||!same(checked.repairRequest,decision.repairRequest)||hash(checked.selection)!==decision.selectionSha256
    ||sourceReceipt&&!same(sourceReceipt,decision.sourceReceipt)||failedStartedReceipt&&!same(failedStartedReceipt,decision.failedStartedReceipt)||failedReceipt&&!same(failedReceipt,decision.failedReceipt))
    reject('The exact source evidence, current score, or repair request changed.');
  const extra=state.attempts.slice(decision.attemptSha256s.length);
  if(extra.length>1||extra.some(item=>item.id!==decision.recoveryAttemptId||item.stage!==decision.stage||item.attempt!==0||item.citationRepairRecoveryDecisionId!==decision.id))reject('This one-use decision cannot authorize another attempt or stage.');
  return{decision,...checked,attempt:extra[0]??null};
}

/** Corroborate retained V2 attempt fields before any receipt recovery can update them. */
export function corroborateCompositionCitationRepairCompletion({run,startedReceipt,completedReceipt}){
  const decision=run.state.citationRepairRecoveryMode;
  const attempts=run.state.attempts.filter(item=>item.id===decision.recoveryAttemptId),attempt=attempts[0];
  if(attempts.length!==1||!['started','completed'].includes(attempt.status)||attempt.validationFailed===true
    ||attempt.citationRepairRecoveryDecisionId!==decision.id)reject('The saved V2 attempt cannot authenticate completion.');
  const start=receipt(startedReceipt,{runId:run.id,attemptId:attempt.id,eventType:'started'});
  const completion=receipt(completedReceipt,{runId:run.id,attemptId:attempt.id,eventType:'completed'});
  if(!same(start.input,decision.repairRequest.input)||start.instructions!==decision.repairRequest.instructions||typeof start.leaseToken!=='string'||!start.leaseToken
    ||attempt.outputSha256!=null&&attempt.outputSha256!==hash(completion.output)
    ||attempt.output!==undefined&&!same(attempt.output,completion.output)
    ||attempt.evidence!==undefined&&!same(attempt.evidence,completion.evidence)
    ||attempt.evidenceSummary!=null&&!same(attempt.evidenceSummary,summary(completion.evidence||{})))reject('The saved V2 output, request or provider evidence contradicts its completed receipt.');
  const ref=attempt.evidenceRef;
  evidenceReferenceMatches(attempt,run.id,['failed','outcome_unknown','validation_failed']);
  for(const event of [startedReceipt,completedReceipt]){
    const saved=ref?.localEvents.filter(item=>item.eventType===event.eventType)||[];
    if(saved.length>1||saved.length===1&&saved[0].payloadSha256!==event.payloadSha256)reject('The V2 event digest contradicts its immutable receipt.');
  }
  return completion;
}

/** Authenticate every immutable event without hydrating or changing receipt storage. */
export async function readCompositionCitationReconciliationProof({run,evidenceStore}){
  const selected=run?.state?.citationRepairRecoveryMode;
  if(!selected||typeof evidenceStore?.readEventReadOnly!=='function')reject('Read-only authentication of saved citation receipts is unavailable.');
  for(const key of ['sourceAttemptId','failedRepairAttemptId','recoveryAttemptId'])uuid(selected[key],key);
  const read=(attemptId,eventType)=>evidenceStore.readEventReadOnly({runId:run.id,attemptId,eventType});
  const [sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,startedReceipt,completedReceipt,...tombstones]=await Promise.all([
    read(selected.sourceAttemptId,'completed'),read(selected.failedRepairAttemptId,'started'),read(selected.failedRepairAttemptId,'failed'),read(selected.failedRepairAttemptId,'completed'),
    read(selected.recoveryAttemptId,'started'),read(selected.recoveryAttemptId,'completed'),
    ...['validation_failed','failed','outcome_unknown'].map(type=>read(selected.sourceAttemptId,type)),
    ...['validation_failed','outcome_unknown'].map(type=>read(selected.failedRepairAttemptId,type)),
    ...['validation_failed','failed','outcome_unknown'].map(type=>read(selected.recoveryAttemptId,type))
  ]);
  return{sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,startedReceipt,completedReceipt,
    sourceTombstones:tombstones.slice(0,3),failedTombstones:tombstones.slice(3,5),recoveryTombstones:tombstones.slice(5)};
}

/** This authority can only attach an already completed, exact V2 response. It cannot authorize inference. */
export function validateCompositionCitationReceiptReconciliation({run,expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,decisionId,decisionSha256,recoveryAttemptId,
  startedReceipt,completedReceipt,recoveryTombstones=[],allowClaimedRun=false,...proof}={}){
  if(!['review_required','cancelled','running'].includes(run?.status))reject('A saved interrupted citation recovery is required.');
  if(!allowClaimedRun&&run.status==='running'&&(!run.leaseExpiresAt||!Number.isFinite(Date.parse(run.leaseExpiresAt))||Date.parse(run.leaseExpiresAt)>Date.now()))
    throw new HttpError(409,'composition_running','The citation recovery is still running. Stop it or wait for its lease to expire.');
  if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||'')||hash(run.state)!==expectedStateSha256)
    throw new HttpError(409,'stale_composition_recovery','The saved citation result changed. Reload before recovering it.');
  const checked=validateCompositionCitationRepairRecovery({run,...proof}),{decision,attempt,request,repairRequest,sourcePayload,sanitizedPins}=checked;
  for(const [key,value] of Object.entries({baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,recoveryAttemptId}))
    if(uuid(value,key)!==decision[key])reject('The saved citation recovery identity changed.');
  if(uuid(decisionId,'decisionId')!==decision.id||decisionSha256!==decision.decisionSha256)reject('The exact one-use citation decision changed.');
  if(!proof.sourceReceipt||!proof.failedStartedReceipt||!proof.failedReceipt)reject('The original citation source receipts are unavailable.');
  if(!attempt||!startedReceipt||!completedReceipt)
    throw new HttpError(409,'composition_citation_completion_unavailable',attempt||startedReceipt
      ?'The one citation request has no authenticated completed result. No additional provider request is available.'
      :'The citation decision was saved without a completed request. Saved-result recovery cannot start a provider request.');
  if(recoveryTombstones.some(Boolean))reject('The V2 citation result has conflicting failure, unknown-outcome or validation evidence.');
  const completion=corroborateCompositionCitationRepairCompletion({run,startedReceipt,completedReceipt});
  const report={...buildCompositionPlanConformanceCitationRepairReport({request,planDocument:run.state.planDocument,composition:run.state.composition,
    sourceValue:sourcePayload.output,sourceEvidence:sourcePayload.evidence,repairRequest,repairValue:completion.output,repairEvidence:completion.evidence,...sanitizedPins}),
    providerAttemptId:decision.sourceAttemptId,citationRepairAttemptId:decision.recoveryAttemptId};
  if(report.status!==sourcePayload.output.status)reject('Citation recovery must preserve the exact original musical assessment verdict.');
  const attached=attempt.status==='completed'&&attempt.evidenceDurablyReconciled===true&&run.state.requiresPlanConformance===true&&same(run.state.planConformance,report);
  return{...checked,completion,report,attached};
}

export function compositionCitationReconciliationCandidate(run){
  const decision=run.state.citationRepairRecoveryMode;
  return{expectedStateSha256:hash(run.state),baseRevisionId:run.state.baseRevisionId,reviewId:run.reviewId,
    sourceAttemptId:decision.sourceAttemptId,failedRepairAttemptId:decision.failedRepairAttemptId,
    decisionId:decision.id,decisionSha256:decision.decisionSha256,recoveryAttemptId:decision.recoveryAttemptId};
}

// Exhaust the evidence store's supported event namespace, including evidence
// that is not a normal citation terminal receipt. Absence is exactly null;
// missing fields, unsupported event keys and unavailable reads are not proof.
const unstartedRecoveryEventTypes=Object.freeze(['started','raw_response','provider_failure','completed','failed','outcome_unknown',
  'validation_failed','expanded_candidate','candidate_validation','admission','attachment','job_archive','wire_expansion']);
function assertUnstartedSourceProof(proof){
  if(!proof||!proof.sourceReceipt||!proof.failedStartedReceipt||!proof.failedReceipt||proof.failedCompletedReceipt!==null
    ||!Array.isArray(proof.sourceTombstones)||proof.sourceTombstones.length!==3||Array.from(proof.sourceTombstones).some(value=>value!==null)
    ||!Array.isArray(proof.failedTombstones)||proof.failedTombstones.length!==2||Array.from(proof.failedTombstones).some(value=>value!==null))
    reject('The original assessment and output-free failure require complete, conflict-free receipt proof.');
}
function assertUnstartedRecoveryEvidence(run,decision,evidence){
  if(!evidence||!same(Object.keys(evidence).sort(),['attemptId','events','runId','schemaVersion','stage'])
    ||evidence.schemaVersion!==1||evidence.runId!==run.id||evidence.attemptId!==decision.recoveryAttemptId||evidence.stage!==decision.stage
    ||!evidence.events||typeof evidence.events!=='object'||Array.isArray(evidence.events)
    ||!same(Object.keys(evidence.events).sort(),[...unstartedRecoveryEventTypes].sort())
    ||unstartedRecoveryEventTypes.some(type=>evidence.events[type]!==null))
    reject('Every V2 provider event must be authenticated as absent before its original selection can resume.');
}
function assertUnchangedCitationSelectionState(state,history){
  const decision=history.at(-1),original=clone(state),previous=history.slice(0,-1);
  if(previous.length){
    original.citationRepairRecoveryDecisions=clone(previous);
    original.citationRepairRecoveryMode=clone(previous.at(-1));
    if(hash(original)===decision.sourceStateSha256)return;
  }else{
    delete original.citationRepairRecoveryDecisions;delete original.citationRepairRecoveryMode;
    // Selection overwrote these two optional fields. Only their accepted empty
    // representations can be restored, and the exact original hash must match.
    for(const decisions of [undefined,null,[]]){
      if(decisions===undefined)delete original.citationRepairRecoveryDecisions;
      else original.citationRepairRecoveryDecisions=decisions;
      for(const mode of [undefined,null]){
        if(mode===undefined)delete original.citationRepairRecoveryMode;
        else original.citationRepairRecoveryMode=mode;
        if(hash(original)===decision.sourceStateSha256)return;
      }
    }
  }
  reject('The saved score, approval, failure or history changed after the original citation selection.');
}

/** Pin the original decision; this does not select a replacement or allocate an attempt. */
export function compositionCitationUnstartedSelectionCandidate(run){
  const history=validateCompositionCitationRecoveryDecisionHistory({run}),decision=history.at(-1);
  if(!decision)reject('An original saved citation selection is required.');
  return{expectedStateSha256:hash(run.state),baseRevisionId:run.state.baseRevisionId,reviewId:run.reviewId,
    sourceAttemptId:decision.sourceAttemptId,failedRepairAttemptId:decision.failedRepairAttemptId,
    resumeSelection:{decisionId:decision.id,decisionSha256:decision.decisionSha256,recoveryAttemptId:decision.recoveryAttemptId}};
}

/** Read-only admission proof: never hydrate SQL evidence into Blob storage. */
export async function readCompositionCitationUnstartedSelectionProof({run,evidenceStore,sourceProof}={}){
  const history=validateCompositionCitationRecoveryDecisionHistory({run}),decision=history.at(-1);
  if(!decision||typeof evidenceStore?.readEventsReadOnly!=='function')reject('Batched read-only authentication of unstarted citation evidence is unavailable.');
  const read=(attemptId,eventTypes)=>evidenceStore.readEventsReadOnly({runId:run.id,attemptId,eventTypes});
  if(sourceProof===undefined){
    const [source,failed]=await Promise.all([
      read(decision.sourceAttemptId,['completed','validation_failed','failed','outcome_unknown']),
      read(decision.failedRepairAttemptId,['started','failed','completed','validation_failed','outcome_unknown'])
    ]);
    sourceProof={sourceReceipt:source?.completed,failedStartedReceipt:failed?.started,failedReceipt:failed?.failed,failedCompletedReceipt:failed?.completed,
      sourceTombstones:['validation_failed','failed','outcome_unknown'].map(type=>source?.[type]),
      failedTombstones:['validation_failed','outcome_unknown'].map(type=>failed?.[type])};
  }
  assertUnstartedSourceProof(sourceProof);
  const recoveryEvidence={schemaVersion:1,runId:run.id,attemptId:decision.recoveryAttemptId,stage:decision.stage,
    events:await read(decision.recoveryAttemptId,[...unstartedRecoveryEventTypes])};
  assertUnstartedRecoveryEvidence(run,decision,recoveryEvidence);
  return{sourceReceipt:sourceProof.sourceReceipt,failedStartedReceipt:sourceProof.failedStartedReceipt,failedReceipt:sourceProof.failedReceipt,
    failedCompletedReceipt:sourceProof.failedCompletedReceipt,sourceTombstones:sourceProof.sourceTombstones,
    failedTombstones:sourceProof.failedTombstones,recoveryEvidence};
}

/** Advisory lease check only; the locked SQL claim must establish expiry again. */
export function validateCompositionCitationUnstartedSelection({run,expectedStateSha256,baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId,
  resumeSelection,recoveryEvidence,...proof}={}){
  if(run?.status!=='running'||run.proposalId!=null)reject('Only an expired running citation selection can resume its original unstarted request.');
  const expiry=run.leaseExpiresAt instanceof Date?run.leaseExpiresAt.getTime():typeof run.leaseExpiresAt==='string'?Date.parse(run.leaseExpiresAt):NaN;
  if(!Number.isFinite(expiry)||expiry>Date.now())throw new HttpError(409,'composition_running','The citation selection requires a known expired lease before it can resume.');
  if(!/^[a-f0-9]{64}$/.test(expectedStateSha256||'')||hash(run.state)!==expectedStateSha256)
    throw new HttpError(409,'stale_composition_recovery','The saved citation selection changed. Reload before resuming it.');
  const history=validateCompositionCitationRecoveryDecisionHistory({run}),decision=history.at(-1);
  if(!decision||!resumeSelection||typeof resumeSelection!=='object'||Array.isArray(resumeSelection)
    ||!same(Object.keys(resumeSelection).sort(),['decisionId','decisionSha256','recoveryAttemptId'])
    ||uuid(resumeSelection.decisionId,'decisionId')!==decision.id||resumeSelection.decisionSha256!==decision.decisionSha256
    ||uuid(resumeSelection.recoveryAttemptId,'recoveryAttemptId')!==decision.recoveryAttemptId)
    reject('Resume only the exact original latest citation decision and recovery attempt.');
  for(const [key,value] of Object.entries({baseRevisionId,reviewId,sourceAttemptId,failedRepairAttemptId}))
    if(uuid(value,key)!==decision[key])reject('The original citation selection or approved score identity changed.');
  if(run.state.attempts.length!==decision.attemptSha256s.length
    ||run.state.attempts.some(attempt=>attempt.id===decision.recoveryAttemptId||attempt.stage===decision.stage))
    reject('A citation selection with any V2 attempt cannot be resumed as unstarted.');
  assertUnchangedCitationSelectionState(run.state,history);
  assertUnstartedSourceProof(proof);
  assertUnstartedRecoveryEvidence(run,decision,recoveryEvidence);
  const checked=validateCompositionCitationRepairRecovery({run,...proof});
  if(checked.attempt)reject('The original V2 citation attempt has already been started.');
  return checked;
}

/**
 * Reconstruct the original citation-only frame from authenticated held-score
 * replay. This is a validation view only; the live decision, attempts, review
 * selections and corrections remain untouched and append-only.
 */
export function buildCompletedCompositionCitationRecoveryHistoricalRun({run,continuationRecoveryHistory,decision:retainedDecision}={}){
  const state=run?.state,decisions=validateCompositionCitationRecoveryDecisionHistory({run}),history=continuationRecoveryHistory;
  const decision=retainedDecision??decisions.at(-1),decisionIndex=decisions.findIndex(item=>same(item,decision));
  if(!decision||decisionIndex<0)reject('The requested citation recovery is not an exact retained decision.');
  if(state?.seedSource?.kind!=='held_complete_draft_continuation'||!decision
    ||!Array.isArray(history?.historicalCompositions)||!Array.isArray(history.attachments)||!Array.isArray(history.decisions)
    ||!same(history.units,state.units)||!same(history.current?.composition,state.composition)
    ||history.current?.compositionSha256!==state.compositionSha256||hash(state.composition)!==state.compositionSha256)
    reject('A completed citation recovery can hand off only through authenticated held-score correction history.');
  const sourceAttempt=state.attempts.find(item=>item.id===decision.sourceAttemptId);
  const initial=sourceAttempt?.stage===`plan_conformance:${decision.compositionSha256}`;
  const selections=validateCompositionCurrentReviewDecisionHistory({run});
  const selectionIndexes=initial?[]:selections.flatMap((item,index)=>hash(item)===decision.selectionSha256?[index]:[]);
  if(!initial&&selectionIndexes.length!==1)reject('The citation recovery must retain exactly its original current-score review selection.');
  const selectionIndex=selectionIndexes[0],selection=initial?null:selections[selectionIndex];
  const factualSources=selections.flatMap((item,index)=>item.factualReviewSource?.sourceCitationDecisionId===decision.id
    &&item.factualReviewSource.sourceAssessmentAttemptId===decision.sourceAttemptId
    &&item.factualReviewSource.sourceCitationRepairAttemptId===decision.recoveryAttemptId?[{selection:item,index}]:[]);
  if(factualSources.length>1)reject('The original citation report has ambiguous factual-review snapshots.');
  const candidates=history.historicalCompositions.flatMap((item,index)=>{
    if(item.compositionSha256!==decision.compositionSha256||hash(item.composition)!==decision.compositionSha256
      ||!initial&&!same(item.units.map(hash),selection.unitSha256s))return[];
    // A new assessment may have the identical score hash. Select by both
    // assessment identities, retaining the old report in its immutable factual
    // selection rather than treating the current same-hash verdict as its proof.
    const reports=[item.conformanceSnapshot,state.planConformance,...factualSources.map(source=>source.selection.sourcePlanConformance)]
      .filter(report=>report?.compositionSha256===decision.compositionSha256
        &&report.providerAttemptId===decision.sourceAttemptId&&report.citationRepairAttemptId===decision.recoveryAttemptId);
    const distinct=[...new Map(reports.map(report=>[hash(report),report])).values()];
    if(distinct.length>1)reject('The original citation assessment has conflicting retained reports.');
    return distinct.length?[{...item,report:distinct[0],index}]:[];
  });
  if(candidates.length!==1)reject('The original citation-reviewed score and attached assessment are not recoverable from exact correction history.');
  const original=candidates[0],prefixLength=decision.attemptSha256s?.length;
  if(!Number.isSafeInteger(prefixLength)||!Array.isArray(state.attempts)||state.attempts.length<=prefixLength)
    reject('The citation recovery does not retain its original provider-attempt prefix and completed repair.');
  const attempt=state.attempts[prefixLength];
  if(attempt?.id!==decision.recoveryAttemptId||attempt.status!=='completed'||attempt.evidenceDurablyReconciled!==true
    ||attempt.validationFailed===true||state.attempts.filter(item=>item.id===decision.recoveryAttemptId).length!==1)
    reject('The citation recovery is not completed and durably attached. Recover its exact saved result first.');
  const attachments=history.attachments.slice(0,original.index),attached=new Set(attachments.map(item=>item.decisionId));
  const historicalState={...clone(state),units:clone(original.units),composition:clone(original.composition),
    compositionSha256:original.compositionSha256,planConformance:clone(original.report),
    ...(!initial?{reviewCurrentMode:clone(selection),reviewCurrentDecisions:clone(selections.slice(0,selectionIndex+1))}:{}),
    citationRepairRecoveryMode:clone(decision),citationRepairRecoveryDecisions:clone(decisions.slice(0,decisionIndex+1)),
    unitRecoveryDecisions:clone(history.decisions.filter(item=>attached.has(item.id))),unitRecoveryAttachments:clone(attachments),
    attempts:clone(state.attempts.slice(0,prefixLength+1))};
  // An initial assessment has no review-current authorization to recreate. Its
  // exact initial proof is rebuilt and checked against selectionSha256 below.
  if(initial){
    delete historicalState.reviewCurrentMode;
    // Exclude the later same-score factual selection from the original initial
    // assessment's validation view, without mutating its retained live history.
    if(factualSources.length)historicalState.reviewCurrentDecisions=clone(selections.slice(0,factualSources[0].index));
  }
  const {leaseToken:_leaseToken,...historicalIdentity}=run;
  const historicalRun={...historicalIdentity,status:'review_required',proposalId:null,state:historicalState};
  if(initial){
    const resolved=resolveCompositionCitationSourceSelection({run:historicalRun,sourceAttemptId:decision.sourceAttemptId,sourceReceipt:decision.sourceReceipt});
    if(hash(resolved.selection)!==decision.selectionSha256||!same(resolved.request,decision.sourceRequest))
      reject('The original initial assessment no longer matches its exact score, approval or saved request proof.');
  }
  return historicalRun;
}

/** Require immutable receipt proof of both completion and original report attachment. */
export function validateCompletedCompositionCitationRepairRecovery({run,continuationRecoveryHistory,decision,...proof}={}){
  const historicalRun=buildCompletedCompositionCitationRecoveryHistoricalRun({run,continuationRecoveryHistory,decision});
  const checked=validateCompositionCitationReceiptReconciliation({run:historicalRun,
    ...compositionCitationReconciliationCandidate(historicalRun),...proof,allowClaimedRun:true});
  if(!checked.attached)reject('The completed citation response has not been attached to its exact original review.');
  return{...checked,historicalRun};
}

/** Separate zero-call admission: authenticate before any checkpoint, event write, or executor dispatch. */
export async function executeCompositionCitationReceiptReconciliation(run,{repo,evidenceStore,scope,finalizeReviewedComposition}={}){
  if(!scope||!same(scope,compositionCitationReconciliationCandidate(run)))reject('Explicit exact saved-result recovery authorization is required.');
  try{
    const history=validateCompositionCitationRecoveryDecisionHistory({run});
    if(typeof repo.authenticateCompositionCitationRecoveryHistory==='function')
      await repo.authenticateCompositionCitationRecoveryHistory({songId:run.songId,runId:run.id,expectedStateSha256:hash(run.state),allowPendingActive:true});
    else if(history.length>1)reject('Authenticated historical citation receipt proof is unavailable.');
    const proof=await readCompositionCitationReconciliationProof({run,evidenceStore});
    validateCompositionCitationReceiptReconciliation({run,...scope,...proof,allowClaimedRun:true});
  }catch(error){
    // A claimed zero-call worker must release its running state even if receipt storage
    // changes between admission and execution. The lease prevents a stale owner overwrite.
    const state=clone(run.state);
    state.failure={code:error instanceof HttpError?error.code:'composition_receipt_unavailable',
      message:error instanceof HttpError?error.message:'The saved citation result could not be authenticated. No new provider request was made.',at:new Date().toISOString()};
    if(!await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status:'review_required'}))
      throw new HttpError(409,'composition_cancelled','The citation recovery no longer owns this run.');
    return{status:'review_required',failure:state.failure};
  }
  return executeCompositionCitationRepairRecovery(run,{repo,evidenceStore,receiptOnly:scope,finalizeReviewedComposition,
    invoke:async()=>{throw new HttpError(409,'composition_citation_completion_unavailable','Saved-result recovery cannot invoke a provider.');}});
}

/** Recover citations only; a genuine pass may reuse the existing zero-model proposal finalizer. */
export async function executeCompositionCitationRepairRecovery(run,{repo,invoke,evidenceStore,receiptOnly=null,finalizeReviewedComposition}={}){
  const state=clone(run.state),current={...run,state};
  const checkpoint=async(status='running')=>{if(!await repo.checkpointCompositionRun({id:run.id,leaseToken:run.leaseToken,state,status}))throw new HttpError(409,'composition_cancelled','The citation repair no longer owns this run.');};
  const record=async(attempt,eventType,payload)=>{
    let blobError,sqlError,stored;
    try{await evidenceStore.append({runId:run.id,attemptId:attempt.id,eventType,payload});}catch(error){blobError=error;if(eventType!=='completed')throw error;}
    try{stored=await repo.recordCompositionProviderAttempt({songId:run.songId,runId:run.id,attemptId:attempt.id,stage:attempt.stage,attemptNumber:0,eventType,payload});
      if(!stored?.id)throw new Error('SQL did not confirm the immutable provider event.');}catch(error){sqlError=error;}
    attempt.evidenceRef||={runId:run.id,attemptId:attempt.id,store:'composition-provider-evidence',localEvents:[],providerAttemptEventIds:[]};
    if(!blobError&&!attempt.evidenceRef.localEvents.some(item=>item.eventType===eventType&&item.payloadSha256===hash(payload)))attempt.evidenceRef.localEvents.push({eventType,payloadSha256:hash(payload)});
    if(stored?.id&&!attempt.evidenceRef.providerAttemptEventIds.includes(stored.id))attempt.evidenceRef.providerAttemptEventIds.push(stored.id);
    if(blobError||sqlError)throw new HttpError(503,eventType==='completed'?'composition_completion_persistence_failed':'composition_receipt_unavailable',`Provider receipt persistence needs recovery: ${(blobError||sqlError).message}`);
    if(eventType==='completed')attempt.evidenceDurablyReconciled=true;
  };
  try{
    const history=validateCompositionCitationRecoveryDecisionHistory({run:current});
    if(typeof repo.authenticateCompositionCitationRecoveryHistory==='function')
      await repo.authenticateCompositionCitationRecoveryHistory({songId:run.songId,runId:run.id,expectedStateSha256:hash(run.state),allowPendingActive:true});
    else if(history.length>1)reject('Authenticated historical citation receipt proof is unavailable.');
    const selected=history.at(-1);
    if(!selected)reject('An exact citation recovery decision is required.');
    if(typeof evidenceStore?.readEvent!=='function')reject('Authenticated citation receipts are unavailable.');
    const [sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,...sourceProofTombstones]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:selected.sourceAttemptId,eventType:'completed'}),
      evidenceStore.readEvent({runId:run.id,attemptId:selected.failedRepairAttemptId,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:selected.failedRepairAttemptId,eventType:'failed'}),
      evidenceStore.readEvent({runId:run.id,attemptId:selected.failedRepairAttemptId,eventType:'completed'}),
      ...['validation_failed','failed','outcome_unknown'].map(eventType=>evidenceStore.readEvent({runId:run.id,attemptId:selected.sourceAttemptId,eventType})),
      ...['validation_failed','outcome_unknown'].map(eventType=>evidenceStore.readEvent({runId:run.id,attemptId:selected.failedRepairAttemptId,eventType}))
    ]);
    if(!sourceReceipt||!failedStartedReceipt||!failedReceipt)reject('Original citation source receipts are unavailable.');
    let checked=validateCompositionCitationRepairRecovery({run:current,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,sourceTombstones:sourceProofTombstones.slice(0,3),failedTombstones:sourceProofTombstones.slice(3)});
    const {decision,request,repairRequest,sourcePayload,sanitizedPins}=checked;
    let attempt=checked.attempt;
    const [savedStart,savedCompletion,...tombstones]=await Promise.all([
      evidenceStore.readEvent({runId:run.id,attemptId:decision.recoveryAttemptId,eventType:'started'}),
      evidenceStore.readEvent({runId:run.id,attemptId:decision.recoveryAttemptId,eventType:'completed'}),
      ...['failed','outcome_unknown','validation_failed'].map(eventType=>evidenceStore.readEvent({runId:run.id,attemptId:decision.recoveryAttemptId,eventType}))
    ]);
    if(tombstones.some(Boolean)||attempt&&(!['started','completed'].includes(attempt.status)||attempt.validationFailed))reject('The V2 attempt has a failure or unknown-outcome record and cannot be promoted to completion.');
    let completion=null;
    if(savedStart){const started=receipt(savedStart,{runId:run.id,attemptId:decision.recoveryAttemptId,eventType:'started'});
      if(!attempt||!same(started.input,repairRequest.input)||started.instructions!==repairRequest.instructions||typeof started.leaseToken!=='string'||!started.leaseToken)reject('The V2 started receipt is not this decision’s exact request.');}
    if(receiptOnly)validateCompositionCitationReceiptReconciliation({run:current,...receiptOnly,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt,
      sourceTombstones:sourceProofTombstones.slice(0,3),failedTombstones:sourceProofTombstones.slice(3),startedReceipt:savedStart,completedReceipt:savedCompletion,recoveryTombstones:tombstones,allowClaimedRun:true});
    if(savedCompletion){
      if(!attempt||!savedStart)reject('A completed citation repair needs its exact started attempt.');
      completion=corroborateCompositionCitationRepairCompletion({run:current,startedReceipt:savedStart,completedReceipt:savedCompletion});
      await record(attempt,'completed',completion);
    }else{
      if(receiptOnly)reject('Saved-result recovery cannot start a provider request.');
      if(attempt||savedStart)reject('The one V2 citation attempt has no authenticated completed output. It will not be repeated.');
      assertComposerDispatchEnabled();
      attempt={id:decision.recoveryAttemptId,stage:decision.stage,attempt:0,status:'started',startedAt:new Date().toISOString(),citationRepairRecoveryDecisionId:decision.id};
      state.attempts.push(attempt);await checkpoint();
      await record(attempt,'started',{input:repairRequest.input,instructions:repairRequest.instructions,leaseToken:run.leaseToken});
      try{
        assertComposerDispatchEnabled();
        const result=await invoke({input:repairRequest.input,instructions:repairRequest.instructions,schema:repairRequest.schema,beforeDispatch:async()=>{validateCompositionCitationRepairRecovery({run:current});await checkpoint();}});
        completion={evidence:result.evidence,output:result.value};
        // Persist before validation and attachment; a crash here is recoverable without inference.
        try{await record(attempt,'completed',completion);}catch(error){attempt.output=result.value;attempt.evidence=result.evidence;throw new HttpError(503,'composition_completion_persistence_failed',`The exact citation response needs receipt recovery: ${error.message}`);}
      }catch(error){
        if(!completion){attempt.status=error.details?.evidence?.outcome==='unknown'?'outcome_unknown':'failed';attempt.error={code:error.code||'composition_citation_repair_failed',message:error.message};
          await record(attempt,attempt.status==='outcome_unknown'?'outcome_unknown':'failed',{evidence:error.details?.evidence??null,error:attempt.error,output:null});}
        throw error;
      }
    }
    let report;
    try{report=buildCompositionPlanConformanceCitationRepairReport({request,planDocument:state.planDocument,composition:state.composition,
      sourceValue:sourcePayload.output,sourceEvidence:sourcePayload.evidence,repairRequest,repairValue:completion.output,repairEvidence:completion.evidence,...sanitizedPins});}
    catch(error){attempt.status='failed';attempt.validationFailed=true;attempt.error={code:error.code||'invalid_citation_repair',message:error.message};
      await record(attempt,'validation_failed',{evidence:completion.evidence,output:completion.output,error:attempt.error});throw error;}
    attempt.status='completed';attempt.completedAt=completion.evidence.completedAt;attempt.outputSha256=hash(completion.output);
    delete attempt.output;delete attempt.evidence;
    state.requiresPlanConformance=true;
    state.planConformance={...report,providerAttemptId:decision.sourceAttemptId,citationRepairAttemptId:decision.recoveryAttemptId};
    state.failure=report.status==='review_required'?{code:'composition_plan_conformance_required',message:`The original score assessment still needs review: ${(report.assessment.issues||[]).join('; ')}`,at:new Date().toISOString()}:null;
    if(report.status==='pass'){
      if(typeof finalizeReviewedComposition!=='function')throw new HttpError(409,'composition_citation_finalization_unavailable','The original assessment passes after citation repair, but its existing proposal finalizer is unavailable. The exact result is retained.');
      await checkpoint('running');
      return await finalizeReviewedComposition({state,run:current,report:state.planConformance,decision});
    }
    await checkpoint('review_required');
    return{status:'review_required',planConformance:state.planConformance,...(state.failure?{failure:state.failure}:{})};
  }catch(error){
    state.failure={code:error.code||'composition_citation_recovery_unavailable',message:error.message,at:new Date().toISOString()};
    await checkpoint('review_required');return{failure:state.failure};
  }
}
