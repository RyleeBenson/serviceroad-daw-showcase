// Synthetic retained-native ports for the real owner-grant worker boundary.
// No actual owner identifiers or private retained output are published here.
// Service/SQL/Blob boundaries here are synthetic; the real native verifier and
// importer are separately exercised in source-development-retained-result-recovery.
import assert from 'node:assert/strict';
import {sourceDevelopmentFixture} from './source-development-fixture.mjs';
import {memoryStore,hash,clone,id,resolveIntent} from './source-use-fixture.mjs';
import {audioPlanAction,executeAudioPlan,observeAudioPlan,audioPlanContinuationTarget,preflightAudioPlanNativeResultRecovery} from '../src/audio-plan-worker.mjs';
import {buildAudioPlanAdmission,audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {publishAudioPlanCheckpoint} from '../src/plan-audio-step-publication.mjs';
import {dispatchConversationAudioRoute} from '../src/conversation-audio-api.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';import {HttpError,sha256Hex} from '../src/domain.mjs';
async function fixture({multiple=false}={}){
 const f=sourceDevelopmentFixture();f.baseRevision.document=blankSongPlan();f.ownerMessage.createdAt='2026-01-01T00:00:00.000Z';
 f.admission=buildAudioPlanAdmission({song:f.song,baseRevision:f.baseRevision,thread:f.thread,message:f.ownerMessage,request:f.request,source:{song:f.song},audioContext:f.audioContext,references:[]});
 const action=audioPlanAction({song:f.song,started:{message:f.ownerMessage,thread:f.thread},request:f.request,admission:f.admission});
 Object.assign(f.record,{version:1,kind:'audio_plan',action,actionSha256:hash(action),createdAt:f.ownerMessage.createdAt});
 Object.assign(f.record.immutable,{admission:f.admission,executionIdentity:{subject:'synthetic-native-owner'}});f.record.immutableSha256=hash(f.record.immutable);resolveIntent(f.record);
 if(multiple)f.raw.steps.push({...clone(f.raw.steps[0]),id:'later-unstarted-step',dependsOn:[f.raw.steps[0].id]});
 const planning=audioPlanPlanningRequest(f.record),plan=validateAudioPlanProposal(f.raw,{compile:true,planningRequest:{...planning,schema:planning.responseSchema},admission:f.admission,audioContext:f.audioContext,sourceUseResolution:f.record.sourceUseResolution});
 f.record.plan=plan;f.record.planSha256=hash(plan);const step=plan.steps[0],rows=new Map();let current=clone(f.baseRevision),commits=0,loseAck=false,finalizes=0,reads=0,retains=0,finalizeError=null;
 const publicationPorts={getSongPlanPublication:async({publication})=>{const found=rows.get(publication.publicationId);return found?{...clone(found),currentRevision:clone(current)}:null;},
  appendSongPlanRevision:async(input,{publication})=>{if(input.baseRevisionId!==current.id)return{stale:true};const revision={id:id('native-recovery-publication:'+publication.publicationId),parentRevisionId:current.id,document:clone(input.document)};
   const saved={publication:{...clone(publication),status:'saved',planRevisionId:revision.id,documentHash:hash(revision.document)},publishedRevision:revision,currentRevision:revision};rows.set(publication.publicationId,clone(saved));current=clone(revision);commits++;
   if(loseAck){loseAck=false;throw new HttpError(503,'song_publication_readback_pending','Synthetic publication committed but ACK lost.');}return clone(saved);}};
 const publish=input=>publishAudioPlanCheckpoint(input,publicationPorts),initial=await publish({action,admission:f.admission,plan,expectedRevision:f.baseRevision,sourceUseResolution:f.record.sourceUseResolution});
 f.record.checkpoint=initial;f.record.publications=[{publishedRevisionId:initial.publishedRevisionId,transition:clone(initial.transition)}];
 const child={id:id('native-recovery-child'),songId:f.song.id,audioPlanParentId:action.id,audioPlanStepId:step.id,baseRevisionId:current.id,sourceDocumentSha256:hash(current.document),kind:'source_developed_recording',input:{type:'source_development',body:{synthetic:true}}};
 const terminalAccounting={version:'source-development-terminal-accounting-v1',settlement:{state:'settled',settledNanoUsd:1870560000,settlementEvidenceSha256:hash('original-settlement')},evidence:{status:'Succeeded'},ownSharedSlotReleased:true};
 const wireSha=hash('synthetic wire'),receiptSha=hash('synthetic native receipt'),audioSha=hash('synthetic retained WAV'),dispatchSha=hash('synthetic dispatch');
 const output={childActionId:child.id,assetId:id('native-recovery-audio'),sha256:audioSha,takeIds:[id('native-recovery-take')],generationId:id('native-recovery-generation'),receiptAssetId:id('native-recovery-receipt'),receiptSha256:receiptSha,sampleRateHz:48000,channels:2,decodedSampleCount:8159936,byteCount:65279532,sourceKind:'generated_audio',resultSha256:hash('synthetic result'),sourceDevelopment:{version:'source-development-output-lineage-v1',obligationsSha256:step.operation.sourceUseObligationsSha256,stepSha256:hash(step),generationId:id('native-recovery-generation'),nativeExecutionVerified:true,qualification:'experimental_unqualified',nativeWireSha256:wireSha,sourceUseDispatchSha256:dispatchSha,nativeReceiptSha256:receiptSha,receiptAssetId:id('native-recovery-receipt'),originalsUnchanged:true,separateRecording:true,musicalAcceptance:false}};
 const sourceDevelopmentReceipt={version:'source-development-runtime-receipt-v1',nativeWireSha256:wireSha,sourceUseDispatchSha256:dispatchSha,nativeReceiptSha256:receiptSha,nativeExecutionVerified:true,musicalAcceptance:false,audio:{sha256:audioSha,byteCount:65279532,sampleCount:8159936}};
 const state={status:'succeeded',output,sourceDevelopmentReceipt},work={nativeRequestSha256:wireSha,nativeAttempt:{status:'terminal',jobId:id('retained-job'),attemptId:id('retained-attempt'),terminalAccounting},sourceUseDispatchSha256:dispatchSha};
 f.record.steps[step.id]={status:'running',action:child,actionSha256:hash(child),music:{version:'audio-plan-musical-work-v1',planId:action.id,stepId:step.id,stage:'source_development_generating',sourceDevelopment:work,sourceDevelopmentSha256:hash(work)}};
 if(multiple)f.record.steps['later-unstarted-step']={status:'planned'};
 f.record.phase='generating_step';f.record.activeStepId=step.id;f.record.error={code:'InvalidRange',message:'The range specified is invalid for the current sizeof the resource.',status:'blocked',canContinue:false};
 const store=memoryStore(f.record),calls={provider:0,start:0,reserve:0,settle:0};const forbidden=kind=>async()=>{calls[kind]++;assert.fail('Recovery must not call '+kind);};
 const proof={version:'source-development-retained-result-v1',parentActionSha256:f.record.actionSha256,immutableSha256:f.record.immutableSha256,planSha256:f.record.planSha256,baseRevisionId:child.baseRevisionId,sourceDocumentSha256:child.sourceDocumentSha256,songId:f.song.id,parentActionId:action.id,stepId:step.id,childActionId:child.id,childActionSha256:hash(child),jobId:id('retained-job'),attemptId:id('retained-attempt'),nativeWireSha256:wireSha,sourceUseDispatchSha256:dispatchSha,terminalAccountingSha256:hash(terminalAccounting),nativeReceiptSha256:receiptSha,audio:clone(sourceDevelopmentReceipt.audio)};
 const options={audioPlanStore:store,identity:clone(f.record.immutable.executionIdentity),aggregateBudgetEnv:{},records:async()=>[clone(f.ownerMessage)],getSongPlan:async()=>({currentRevision:clone(current)}),getSongPlanPublication:publicationPorts.getSongPlanPublication,publishAudioPlanCheckpoint:publish,
  observeSourceDevelopmentResultRecovery:async()=>{reads++;return clone(proof);},finalizeSourceDevelopmentResultRecovery:async(input,opts)=>{finalizes++;assert.equal(input.finalizeOnly,true);assert.deepEqual(input.expectedRecovery,proof);await opts.verifySourceDevelopmentResultRecoveryCurrent(store.value);if(finalizeError)throw finalizeError;return clone(state);},
  retainAudioPlanSource:async({output})=>{retains++;return{output:clone(output),resolvedSource:{assetId:output.assetId,sha256:output.sha256,sampleRateHz:48000,sampleCount:output.decodedSampleCount,startSample:0,endSample:output.decodedSampleCount,takeId:output.takeIds[0],regionId:null,sourceKind:'generated_audio'}};},
  invoke:forbidden('provider'),startSourceDevelopment:forbidden('start'),observeSourceDevelopment:forbidden('start'),prepareSourceDevelopmentInput:forbidden('start'),prepareAggregateSourceDevelopment:forbidden('reserve'),settleAggregateSourceDevelopmentTerminal:forbidden('settle')};
 return {action,step,child,store,state,proof,options,publish,record:f.record,originalError:clone(f.record.error),get current(){return clone(current);},get commits(){return commits;},get finalizes(){return finalizes;},get reads(){return reads;},get retains(){return retains;},loseAck(){loseAck=true;},failFinalize(error){finalizeError=error;},edit(){current={...clone(current),id:id('newer-native-owner-revision'),parentRevisionId:current.id,document:{...clone(current.document),notes:'NEWER OWNER EDIT'}};return clone(current);},unchanged(){assert.deepEqual(calls,{provider:0,start:0,reserve:0,settle:0});assert.deepEqual(store.value.immutable.audioContext,f.record.immutable.audioContext);}};
}

function apiFixture(f,{loseNoticeAck=false}={}){
 const messages=[clone(f.record.immutable.message),{id:id('original-native-notice'),role:'assistant',kind:'notice',threadId:f.record.immutable.thread.id,createdAt:new Date().toISOString(),context:{conversationAudio:true,requestMessageId:f.action.requestMessageId,audioAction:clone(f.action)}}];let writes=0;
 const repository={getSong:async()=>clone(f.record.immutable.song),listConversationAudioRecords:async()=>clone(messages),recordCoproducerNotice:async input=>{writes++;const message={...clone(input),id:id('native-resume-notice-'+writes),role:'assistant',kind:'notice',createdAt:new Date().toISOString()};messages.push(message);if(loseNoticeAck){loseNoticeAck=false;throw Object.assign(Error('Synthetic lost owner-notice ACK'),{code:'ECONNRESET'});}return{message};}};
 const path=`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}`;
 const call=(method,suffix='',body=undefined,identity=f.options.identity)=>dispatchConversationAudioRoute({method,pathname:path+suffix,body,identity},repository,{...f.options,notifyWorker:async()=>{}});
 return {call,messages,get writes(){return writes;}};
}
export {fixture,apiFixture};
