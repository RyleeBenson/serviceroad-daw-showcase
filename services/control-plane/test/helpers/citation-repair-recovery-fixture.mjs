import {assembleCompositionV3} from '../../src/composition-v3.mjs';
import {selectCompositionCurrentReview} from '../../src/composition-review-current.mjs';
import {buildCompositionPlanConformanceRequest} from '../../src/composition-plan-conformance.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest} from '../../src/composition-plan-conformance-citation-repair.mjs';
import {sha256Hex,stableJson} from '../../src/domain.mjs';
const hash=v=>sha256Hex(stableJson(v)),clone=v=>structuredClone(v),beat=n=>({n,d:1});
export const envelope=(runId,attemptId,eventType,payload)=>({schemaVersion:1,runId,attemptId,eventType,payload,payloadSha256:hash(payload)});
export const evidence=(request,value)=>({requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',responseStream:true,maxOutputTokens:128000,httpStatus:200,status:'completed',responseId:crypto.randomUUID(),completedAt:'2026-10-08T07:00:02.000Z',requestSha256:request.providerRequestSha256,input:request.input,instructions:request.instructions,responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
export function citationRecoveryFixture({passing=false}={}){
  const planDocument={schemaVersion:2,title:'Retained ending',musicalPlan:{schemaVersion:1,brief:'Hold C to the end.',style:'Instrumental piano',vocalTreatment:'Instrumental without vocals.',durationSeconds:.5,
    parts:[{id:'keys',name:'Piano',role:'Held piano note',kind:'pitched',required:true}],occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(1),requiredPartIds:['keys'],harmonicIntent:'C major',recurringIdeaIds:[],transitionIntent:'End after the note.'}],
    tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:1,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'ending',intent:'Hold C to the end.'},openChoices:[]}};
  const run={id:crypto.randomUUID(),songId:crypto.randomUUID(),reviewId:crypto.randomUUID(),leaseToken:crypto.randomUUID(),proposalId:null,status:'review_required',state:{schemaVersion:1,baseRevisionId:crypto.randomUUID(),planSha256:hash(planDocument),referenceSetSha256:hash([]),planDocument,references:[],palette:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Hold.'},attempts:[],failure:null}};
  const state=run.state;
  state.units=[{schemaVersion:1,runId:run.id,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,occurrenceId:'ending',voices:[{id:'ending:keys',partId:'keys',name:'Piano',kind:'pitched'}],events:[{id:'ending:entry',partId:'keys',voiceId:'ending:keys',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],ending:{intent:'Hold C to the end.',eventIds:['ending:entry']}}];
  state.composition=assembleCompositionV3({planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,units:state.units});state.compositionSha256=hash(state.composition);
  run.state=selectCompositionCurrentReview({run,expectedStateSha256:hash(state),reason:'Review saved notes.',selectedAt:'2026-10-08T06:00:00.000Z'});
  const request=buildCompositionPlanConformanceRequest({planDocument,composition:state.composition,promptEncodingVersion:5});
  const missing=request.requirements.find(r=>r.kind==='part_role');
  const value={status:passing?'pass':'review_required',requirementAssessments:request.requirements.map((r,i)=>({requirementId:r.requirementId,status:!passing&&i===1?'fail':'pass',eventIds:r.requirementId===missing.requirementId?[]:['ending:entry'],reason:i===1?'The original score needs musical attention.':'The original musical assessment is unchanged.'})),issues:passing?[]:['Preserve this original negative musical judgment.']};
  const sourceAttemptId=crypto.randomUUID(),failedRepairAttemptId=crypto.randomUUID();
  const sourcePayload={output:value,evidence:evidence(request,value)};
  const sourceReceipt=envelope(run.id,sourceAttemptId,'completed',sourcePayload);
  const legacy=buildCompositionPlanConformanceCitationRepairRequest({request,planDocument,composition:state.composition,value,evidence:sourcePayload.evidence});
  const failedStartedReceipt=envelope(run.id,failedRepairAttemptId,'started',{input:legacy.input,instructions:legacy.instructions,leaseToken:run.leaseToken});
  const responseId='resp-model-error';
  const providerError={type:'model_error',code:null,param:null,message:'The model produced invalid content. Consider modifying your prompt.'};
  const frames=[{type:'response.created',sequence_number:0,response:{id:responseId,status:'in_progress',output:[]}},{type:'error',sequence_number:1,error:providerError}];
  const partialText=frames.map(f=>`event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join(''),bytes=Buffer.from(partialText);
  const failedEvidence={requestedModel:'gpt-6-luna',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,outcome:'failed',responseId,streamEventCount:frames.length,providerRequestId:'apim-failed',startedAt:'2026-10-08T07:01:00.000Z',dispatchedAt:'2026-10-08T07:01:00.000Z',completedAt:'2026-10-08T07:01:06.000Z',requestSha256:legacy.providerRequestSha256,input:legacy.input,instructions:legacy.instructions,responseFormat:{type:'json_schema',name:'phase_a_music',schema:legacy.schema,strict:true},providerError,stream:{responseId,eventCount:frames.length,terminalEventType:null,byteCount:bytes.length,partialByteCount:bytes.length,sha256:sha256Hex(bytes),partialSha256:sha256Hex(bytes),partialTruncated:false,partialText}};
  const error={code:'composer_stream_failed',message:'The composer provider reported an unrecoverable streaming error.'};
  const failedReceipt=envelope(run.id,failedRepairAttemptId,'failed',{evidence:failedEvidence,error,output:null});
  run.state.attempts=[{id:sourceAttemptId,stage:run.state.reviewCurrentMode.stage,attempt:0,status:'completed',outputSha256:hash(value)},{id:failedRepairAttemptId,stage:`plan_conformance_review_v5_citation_repair:${state.compositionSha256}`,attempt:0,status:'failed',error}];
  const selection={expectedStateSha256:hash(run.state),baseRevisionId:state.baseRevisionId,reviewId:run.reviewId,sourceAttemptId,failedRepairAttemptId,sourceReceipt,failedStartedReceipt,failedReceipt,failedCompletedReceipt:null,reason:'Repair only the citations from the retained assessment.',createdAt:'2026-10-08T08:00:00.000Z'};
  return{run,selection,request,value,missing,sourceReceipt,failedStartedReceipt,failedReceipt};
}
