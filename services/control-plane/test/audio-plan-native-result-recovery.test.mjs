// Real worker, public target, owner grant resolver and Song publication compiler.
// Service/SQL/Blob boundaries here are synthetic; the real native verifier and
// importer are separately exercised in source-development-retained-result-recovery.
import test from 'node:test';import assert from 'node:assert/strict';
import {sourceDevelopmentFixture} from './source-development-fixture.mjs';
import {memoryStore,hash,clone,id,resolveIntent} from './source-use-fixture.mjs';
import {audioPlanAction,executeAudioPlan,observeAudioPlan,audioPlanContinuationTarget,preflightAudioPlanNativeResultRecovery} from '../src/audio-plan-worker.mjs';
import {buildAudioPlanAdmission,audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {publishAudioPlanCheckpoint} from '../src/plan-audio-step-publication.mjs';
import {dispatchConversationAudioRoute} from '../src/conversation-audio-api.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';import {HttpError,sha256Hex} from '../src/domain.mjs';
let serial=0;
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
 f.record.steps[step.id]={status:'running',action:child,actionSha256:hash(child),music:{stage:'source_development_generating',sourceDevelopment:work,sourceDevelopmentSha256:hash(work)}};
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
async function pass(f,extra={}){
 let complete;const done=new Promise(resolve=>complete=resolve),options={...f.options,...extra,audioPlanOutcomeEpoch:extra.audioPlanOutcomeEpoch??id('native-result-pass-'+(++serial)),notifyWorker:complete};
 const response=await executeAudioPlan(f.action,options);if(response.stage!=='advancing')return observeAudioPlan(f.action,options);let timer;try{await Promise.race([done,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Worker did not finish')),5000))]);}finally{clearTimeout(timer);}return observeAudioPlan(f.action,options);
}
test('observed InvalidRange parent shape projects exact read-only Continue and explicit recovery saves the same complete new-only step',async()=>{
 const f=await fixture(),before=hash(f.store.value),observed=await observeAudioPlan(f.action,f.options);assert.equal(observed.canContinue,true);assert.equal(observed.nativeResultRecovery.kind,'source_development_retained_result');assert.equal(hash(f.store.value),before);assert.equal(f.finalizes,0);
 const target=audioPlanContinuationTarget(observed);await preflightAudioPlanNativeResultRecovery(f.action,observed.nativeResultRecovery,f.options);
 const saved=await pass(f,{explicitContinue:true,audioPlanContinueTarget:target});assert.equal(saved.status,'succeeded');assert.equal(saved.completedSteps,1);assert.equal(saved.output.assetId,f.state.output.assetId);assert.equal(f.finalizes,1);assert.equal(f.retains,1);assert.equal(f.commits,2);assert.deepEqual(f.store.value.nativeResultRecovery.priorError,f.originalError);assert.equal(f.store.value.nativeResultRecovery.status,'saved');f.unchanged();
 await pass(f,{explicitContinue:true});assert.equal(f.finalizes,1);assert.equal(f.commits,2);f.unchanged();
});
test('ordinary watcher cannot adopt an ungranted terminal error',async()=>{const f=await fixture(),before=hash(f.store.value);const observed=await pass(f);assert.equal(observed.canContinue,true);assert.equal(f.finalizes,0);assert.equal(hash(f.store.value),before);f.unchanged();});
test('bounded complete-history page retains the same native recovery proof and performs no finalization',async()=>{
 const f=await fixture(),before=hash(f.store.value),notices=[clone(f.record.immutable.message),{id:id('paged-native-notice'),role:'assistant',kind:'notice',threadId:f.record.immutable.thread.id,createdAt:new Date('2026-01-01T00:00:01Z'),context:{conversationAudio:true,requestMessageId:f.action.requestMessageId,audioAction:clone(f.action)}}];
 const repository={getSong:async()=>clone(f.record.immutable.song),listConversationAudioRecords:async()=>clone(notices),recordCoproducerNotice:async()=>assert.fail('History cannot create an owner Continue notice')};
 const response=await dispatchConversationAudioRoute({method:'GET',pathname:`/v1/songs/${f.action.songId}/coproducer/actions`,identity:f.options.identity,query:{page:'1'}},repository,f.options);
 assert.equal(response.body.page.complete,true);assert.deepEqual(response.body.page.actionIds,[f.action.id]);assert.equal(response.body.actions.length,1);
 assert.equal(response.body.actions[0].canContinue,true);assert.equal(response.body.actions[0].nativeResultRecovery.kind,'source_development_retained_result');assert.deepEqual(response.body.actions[0].nativeResultRecovery.retainedResult,f.proof);
 assert.equal(f.reads,1,'The full existing result-recovery verifier is still called exactly once for this action');assert.equal(f.finalizes,0);assert.equal(hash(f.store.value),before);f.unchanged();
});
test('wrong owner, newer Song revision, changed error/attempt/plan and unverified result deny the recovery without mutation',async()=>{
 for(const kind of ['owner','revision','error','attempt','plan','proof']){const f=await fixture();if(kind==='owner')f.options.identity.subject='other-owner';if(kind==='revision')f.edit();if(kind==='proof')f.options.observeSourceDevelopmentResultRecovery=async()=>{throw Error('Native body corruption');};if(['error','attempt','plan'].includes(kind))await f.store.update(f.action,value=>{if(kind==='error')value.error.code='source_development_integrity';if(kind==='attempt')value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.status='dispatch_armed';if(kind==='plan')value.plan.title+='changed';});const before=hash(f.store.value),observed=await observeAudioPlan(f.action,f.options);assert.equal(observed.nativeResultRecovery,undefined,kind);assert.equal(observed.canContinue,false,kind);assert.equal(hash(f.store.value),before);assert.equal(f.finalizes,0);f.unchanged();}
});
test('full artifact preflight failure and import failure preserve original parent error and stop before publication',async()=>{const f=await fixture(),observed=await observeAudioPlan(f.action,f.options),before=hash(f.store.value);f.options.observeSourceDevelopmentResultRecovery=async()=>{throw Error('corrupt artifact');};await assert.rejects(preflightAudioPlanNativeResultRecovery(f.action,observed.nativeResultRecovery,f.options),{code:'audio_plan_continue_changed'});assert.equal(hash(f.store.value),before);
 const g=await fixture();g.failFinalize(Object.assign(Error('lost import ACK'),{code:'ECONNRESET'}));await pass(g,{explicitContinue:true});assert.deepEqual(g.store.value.error,g.originalError);assert.equal(g.store.value.nativeResultRecovery,undefined);assert.equal(g.commits,1);g.unchanged();});
test('lost publication ACK resumes only the same output and exact publication',async()=>{const f=await fixture();f.loseAck();const first=await pass(f,{explicitContinue:true});assert.equal(first.error.code,'song_publication_readback_pending');assert.ok(f.store.value.pendingPublication);assert.equal(f.store.value.nativeResultRecovery.status,'saving');assert.equal(f.finalizes,1);assert.equal(f.commits,2);
 const saved=await pass(f,{explicitContinue:true});assert.equal(saved.status,'succeeded',JSON.stringify({error:saved.error,pending:Boolean(f.store.value.pendingPublication),recovery:f.store.value.nativeResultRecovery?.status}));assert.equal(f.finalizes,1);assert.equal(f.retains,1);assert.equal(f.commits,2);assert.deepEqual(f.store.value.nativeResultRecovery.priorError,f.originalError);f.unchanged();});
test('newer owner edit after lost publication ACK is never rebased or overwritten',async()=>{const f=await fixture();f.loseAck();await pass(f,{explicitContinue:true});const newer=f.edit(),state=await pass(f,{explicitContinue:true});assert.equal(state.status,'blocked');assert.equal(state.error.code,'audio_plan_checkpoint_stale');assert.equal(state.canContinue,false);assert.deepEqual(f.current,newer);assert.equal(f.finalizes,1);assert.equal(f.commits,2);assert.ok(f.store.value.pendingPublication);assert.equal(f.store.value.nativeResultRecovery.status,'saving');f.unchanged();});
test('durable owner Continue requires matching public target and exact SQL resume epoch',async()=>{
 const f=await fixture(),observed=await observeAudioPlan(f.action,f.options),target=audioPlanContinuationTarget(observed),resumeId=id('native-owner-resume'),body={version:'audio-plan-owner-continuation-v1',actionId:f.action.id,ownerKeySha256:sha256Hex(f.options.identity.subject),target,selection:null,selectionNoticeId:null},grant={...body,continuationSha256:hash(body)};
 await pass(f,{audioPlanOwnerContinuation:{resumeId,grant},audioPlanOutcomeEpoch:id('wrong-resume')});assert.equal(f.finalizes,0);
 const changed=clone(grant);changed.target.recoverySha256=hash('stale-target');const {continuationSha256,...changedBody}=changed;changed.continuationSha256=hash(changedBody);await pass(f,{audioPlanOwnerContinuation:{resumeId:id('changed-target-resume'),grant:changed},audioPlanOutcomeEpoch:id('changed-target-resume')});assert.equal(f.finalizes,0);
 const saved=await pass(f,{audioPlanOwnerContinuation:{resumeId,grant},audioPlanOutcomeEpoch:resumeId});assert.equal(saved.status,'succeeded');assert.equal(f.finalizes,1);f.unchanged();
});

test('a recovered step cannot lend its grant to later generation, including later ordinary worker wakes',async()=>{
 const f=await fixture({multiple:true}),saved=await pass(f,{explicitContinue:true});assert.equal(saved.completedSteps,1);assert.equal(saved.totalSteps,2);assert.equal(f.store.value.phase,'awaiting_choice');assert.equal(f.store.value.steps['later-unstarted-step'].status,'planned');
 const before=hash(f.store.value);await pass(f);assert.equal(hash(f.store.value),before);assert.equal(f.finalizes,1);assert.equal(f.commits,2);f.unchanged();
});
test('newer parent CAS during import retains the original failure and cannot adopt another checkpoint',async()=>{
 const f=await fixture(),finalize=f.options.finalizeSourceDevelopmentResultRecovery;f.options.finalizeSourceDevelopmentResultRecovery=async(...args)=>{const state=await finalize(...args);await f.store.update(f.action,value=>{value.newerWorkerMarker=id('newer-worker');});return state;};
 await pass(f,{explicitContinue:true});assert.deepEqual(f.store.value.error,f.originalError);assert.equal(f.store.value.nativeResultRecovery,undefined);assert.equal(f.commits,1);f.unchanged();
});
test('tampered pending job, state, or exact publication inputs fail closed without replacing the original archived error',async()=>{
 for(const kind of ['job','state','publication','shape','status','relabelled_saved']){const f=await fixture();f.loseAck();await pass(f,{explicitContinue:true});await f.store.update(f.action,value=>{
  if(kind==='job'){value.nativeResultRecovery.receipt.retainedResult.jobId=id('wrong-job');value.nativeResultRecoverySha256=hash(value.nativeResultRecovery);}
  if(kind==='state')value.nativeResultRecovery.state.output.sha256=hash('wrong-output');
  if(kind==='shape'){value.nativeResultRecovery.receipt=null;value.nativeResultRecoverySha256=hash(value.nativeResultRecovery);}
  if(kind==='status'){value.nativeResultRecovery.status='unverified';value.nativeResultRecoverySha256=hash(value.nativeResultRecovery);value.error=null;}
  if(kind==='relabelled_saved'){value.nativeResultRecovery.status='saved';value.nativeResultRecovery.publishedRevisionId=f.current.id;value.nativeResultRecoverySha256=hash(value.nativeResultRecovery);value.error=null;}
  if(kind==='publication'){value.pendingPublication.stepUpdate.stepId='foreign-step';const {inputSha256,...pending}=value.pendingPublication;value.pendingPublication.inputSha256=hash(pending);}
 });const commits=f.commits;if(kind!=='publication'){const observed=await observeAudioPlan(f.action,f.options);assert.equal(observed.canContinue,false);assert.equal(observed.status,'blocked');assert.equal(observed.nativeResultRecoveryIntegrity,'unverified');const api=apiFixture(f);await assert.rejects(api.call('POST','/execute',{baseRevisionId:observed.keepBaseRevisionId}));assert.equal(api.writes,0);}await pass(f,{explicitContinue:true});assert.equal(f.commits,commits);assert.equal(f.finalizes,1);assert.equal(f.store.value.nativeResultRecovery.status,kind==='status'?'unverified':kind==='relabelled_saved'?'saved':'saving');assert.deepEqual(f.store.value.nativeResultRecovery.priorError,f.originalError);f.unchanged();}
});
function apiFixture(f,{loseNoticeAck=false}={}){
 const messages=[clone(f.record.immutable.message),{id:id('original-native-notice'),role:'assistant',kind:'notice',threadId:f.record.immutable.thread.id,createdAt:new Date().toISOString(),context:{conversationAudio:true,requestMessageId:f.action.requestMessageId,audioAction:clone(f.action)}}];let writes=0;
 const repository={getSong:async()=>clone(f.record.immutable.song),listConversationAudioRecords:async()=>clone(messages),recordCoproducerNotice:async input=>{writes++;const message={...clone(input),id:id('native-resume-notice-'+writes),role:'assistant',kind:'notice',createdAt:new Date().toISOString()};messages.push(message);if(loseNoticeAck){loseNoticeAck=false;throw Object.assign(Error('Synthetic lost owner-notice ACK'),{code:'ECONNRESET'});}return{message};}};
 const path=`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}`;
 const call=(method,suffix='',body=undefined,identity=f.options.identity)=>dispatchConversationAudioRoute({method,pathname:path+suffix,body,identity},repository,{...f.options,notifyWorker:async()=>{}});
 return {call,messages,get writes(){return writes;}};
}
test('actual API GET exposes recovery; Continue preflights before one durable grant and repeated Continue observes that grant',async()=>{
 const f=await fixture(),api=apiFixture(f),get=await api.call('GET');assert.equal(get.body.action.nativeResultRecovery.kind,'source_development_retained_result');assert.equal(get.body.action.canContinue,true);
 const body={baseRevisionId:get.body.action.keepBaseRevisionId},before=hash(f.store.value),first=await api.call('POST','/execute',body);assert.equal(first.status,202);assert.equal(first.body.action.audioPlanContinuation.status,'pending');assert.equal(api.writes,1);assert.equal(f.finalizes,0);assert.equal(hash(f.store.value),before);
 const second=await api.call('POST','/execute',body);assert.equal(second.status,202);assert.equal(api.writes,1);const notice=api.messages.at(-1),saved=await pass(f,{audioPlanOwnerContinuation:{resumeId:notice.id,grant:notice.context.audioPlanOwnerContinuation},audioPlanOutcomeEpoch:notice.id});assert.equal(saved.status,'succeeded');assert.equal(f.finalizes,1);f.unchanged();
});
test('API preflight denial and stale/wrong owner never schedule retained native recovery',async()=>{
 for(const kind of ['artifact','revision','owner']){const f=await fixture(),api=apiFixture(f),get=await api.call('GET');let body={baseRevisionId:get.body.action.keepBaseRevisionId},identity=f.options.identity;
  if(kind==='artifact'){let calls=0;f.options.observeSourceDevelopmentResultRecovery=async()=>{if(++calls===1)return clone(f.proof);throw Error('Corrupt artifact at exact preflight');};}
  if(kind==='revision')body.baseRevisionId=id('different-revision');if(kind==='owner')identity={subject:'other-owner'};
  await assert.rejects(api.call('POST','/execute',body,identity));assert.equal(api.writes,0);assert.equal(f.finalizes,0);assert.deepEqual(f.store.value.error,f.originalError);f.unchanged();
 }
});
test('lost owner Continue notice ACK is recovered by refresh without a second grant or result import',async()=>{
 const f=await fixture(),api=apiFixture(f,{loseNoticeAck:true}),get=await api.call('GET'),body={baseRevisionId:get.body.action.keepBaseRevisionId};await assert.rejects(api.call('POST','/execute',body),{code:'ECONNRESET'});assert.equal(api.writes,1);
 const retry=await api.call('POST','/execute',body);assert.equal(retry.body.action.audioPlanContinuation.status,'pending');assert.equal(api.writes,1);assert.equal(f.finalizes,0);
 const notice=api.messages.at(-1);await pass(f,{audioPlanOwnerContinuation:{resumeId:notice.id,grant:notice.context.audioPlanOwnerContinuation},audioPlanOutcomeEpoch:notice.id});assert.equal(f.finalizes,1);f.unchanged();
});
