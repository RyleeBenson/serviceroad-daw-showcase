import { sha256Hex, stableJson, stableUuid } from '../../src/domain.mjs';
const hash = x => sha256Hex(stableJson(x)), id = x => stableUuid(x);
export function fixture() {
  const songId=id('song'), action={id:id('action'),songId,requestMessageId:id('request'),kind:'audio_plan',input:{type:'audio_plan'}};
  const step={id:'reinterpret',operation:{kind:'reinterpret_recording'}},plan={steps:[step]},planSha256=hash(plan);
  const source={assetId:id('asset'),regionId:id('region'),sha256:'a'.repeat(64),startSample:816000,endSample:1200000,sampleRateHz:48000};
  const revision={id:id('revision'),document:{retained:true}},preparationAction=id(`audio-plan-reinterpretation-source:v1:${action.id}:${planSha256}:${step.id}`);
  const preparationId=id(`conversation-source-preparation:v1:${songId}:${preparationAction}`), requestId=id(`conversation-source-transcription:v1:${preparationId}:${hash(source)}`);
  const execution={id:'/subscriptions/test/jobs/exact/executions/exact-one',name:'exact-one',status:'Running',dispatchAcknowledged:true,workerTerminalRecorded:true,terminalVerified:false,observationPending:false};
  const prep={schemaVersion:1,preparationId,actionId:preparationAction,songId,baseRevisionId:revision.id,sourceAssetId:source.assetId,sourceRegionId:source.regionId,
    source,requestId,referenceId:id('reference'),referenceContentHash:'b'.repeat(64),status:'pending',stage:'attaching_transcription',attemptStatus:'completed',observationPending:false,
    attachment:{beforeRevisionId:revision.id,beforeDocument:revision.document},execution,updatedAt:'2026-10-21T00:49:30.418Z'};
  const listening={receiptSha256:'c'.repeat(64)},stage=`reinterpret:${step.id}:source_phrase:${listening.receiptSha256.slice(0,16)}`;
  const request={input:{purpose:'source phrase'}},completion={value:{saved:'phrase'},evidence:{status:'completed',outcome:'completed',dispatchedAt:'2026-10-21T00:45:00.000Z',completedAt:'2026-10-21T00:46:00.000Z'}};
  const prior={stage,request,requestSha256:hash(request),completion,completionSha256:hash(completion),status:'completed',completedAt:'2026-10-21T00:46:00.100Z'};
  prior.attemptId=id(`audio-plan-musical-stage:v1:${action.id}:${step.id}:${stage}:${prior.requestSha256}`);
  const selection={planId:action.id,stepId:step.id,source,stageReceipt:{stage,attemptId:prior.attemptId,requestSha256:prior.requestSha256,completionSha256:prior.completionSha256,responseSha256:hash(completion.value)}};
  selection.selectionSha256=hash(selection);
  const music={version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,stage:'preparing_source',stageSha256:hash('preparing_source'),attempts:{[stage]:prior},sources:source,
    sourceListening:listening,sourceListeningGate:{status:'ready',entries:[{status:'ready',outcome:'completed'}]},sourceListeningSelection:selection,sourcePreparation:prep};
  for(const key of ['sources','sourceListening','sourceListeningGate','sourceListeningSelection','sourcePreparation'])music[key+'Sha256']=hash(music[key]);
  const planner=structuredClone(prior);delete planner.completedAt;
  const record={version:1,kind:'audio_plan',id:action.id,songId,action,actionSha256:hash(action),immutable:{executionIdentity:{subject:'owner'},baseRevision:revision},plan,planSha256,
    phase:'generating_step',activeStepId:step.id,updatedAt:'2026-10-21T00:49:31.184Z',error:{status:'blocked',canContinue:false,code:'conversation_transcription_required'},
    steps:{[step.id]:{status:'running',music}},attempts:{planning:planner},attemptHistory:[]};
  record.immutableSha256=hash(record.immutable);
  const state={status:'blocked',canContinue:false,error:{code:'conversation_transcription_required'},activeStepId:step.id,steps:[{id:step.id,status:'running',actionId:null,output:null,accepted:false}]};
  const identity={songId,requestId,baseRevisionId:prep.baseRevisionId,refId:prep.referenceId,referenceSha256:prep.referenceContentHash,sourceSha256:source.sha256,
    selection:{startSample:'816000',endSample:'1200000',sampleRateHz:48000},options:{transport:'azure-containerapps-job-blob-v1'},providerConfigSha256:'d'.repeat(64)};
  const attempt={status:'completed',identity,result:{saved:true},slotReleased:true,slotReconciled:true,terminalReconciled:true,slotReconciliationPending:false,
    execution:{...execution,status:'Succeeded',terminalVerified:true}};
  const original={id:id('notice'),threadId:id('thread'),role:'assistant',kind:'notice',createdAt:new Date('2026-10-21T00:44:19.790Z'),context:{requestMessageId:action.requestMessageId,audioAction:action}};
  const outcome={id:id('outcome'),threadId:original.threadId,role:'assistant',kind:'notice',createdAt:new Date('2026-10-21T00:49:46.669Z'),context:{requestMessageId:action.requestMessageId,
    conversationAudioOutcome:{actionId:action.id,status:'blocked',canContinue:false,error:{code:'conversation_transcription_required'},outcomeEpoch:original.id,output:null}}};
  return {action,record,state,ownerSubject:'owner',records:[original,outcome],continuation:null,locallyActive:false,attempt,music,prep,prior};
}
