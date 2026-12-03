// Focused synthetic wiring only. Artifact/native boundaries are mocked and
// throw on unexpected work; this does not qualify an actual saved recording.
import test from 'node:test';
import assert from 'node:assert/strict';
import {stableUuid as id,sha256Hex,stableJson,HttpError} from '../src/domain.mjs';
import {observeConversationAudioAction,executeConversationAudioAction,dispatchConversationAudioRoute} from '../src/conversation-audio-api.mjs';
import {audioPlanAction,admitAudioPlan,observeAudioPlan,executeAudioPlan,audioPlanContinuationTarget,preflightAudioPlanContinuationResultRecovery} from '../src/audio-plan-worker.mjs';
import {buildAudioPlanAdmission} from '../src/audio-plan-contract.mjs';
import {createAudioPlanStore} from '../src/audio-plan-store.mjs';
import {resolveContinuationPlacement} from '../src/continuation-placement.mjs';
const hash=value=>sha256Hex(stableJson(value));
let counter=0;const allCounters=[];
test.after(()=>{for(const counts of allCounters)assert.equal(counts.forbidden,0,'No planner, transcription or generation boundary may run');});
function childFixture(){
  const key=`saved-recovery-${++counter}`,songId=id(`${key}-song`),revision={id:id(`${key}-revision`),document:{}},jobId=id(`${key}-job`);
  const action={id:id(`${key}-child`),songId,baseRevisionId:revision.id,sourceDocumentSha256:hash(revision.document),requestMessageId:id(`${key}-message`),kind:'continue_recording',status:'prepared',input:{type:'continuation',preparation:false,idempotencyKey:key,body:{mode:'continue_recording'}}};
  action.source={songId,assetId:id(`${key}-source`),sha256:'d'.repeat(64),startSample:0,endSample:96000,sampleRateHz:48000,regionId:null};
  action.continuationPlacement=resolveContinuationPlacement({songId,revision,source:action.source});
  action.contentSha256=hash(action);
  const recovery={mode:'saved_result_only',jobId,requestHash:'a'.repeat(64),resultSha256:'b'.repeat(64),proofSha256:'c'.repeat(64),inferenceWillNotRepeat:true};
  const counts={preflight:0,recoverValidation:0,recover:0,prepare:0,notice:0,write:0,wake:0,forbidden:0},calls=[];allCounters.push(counts);
  const forbidden=name=>()=>{counts.forbidden++;assert.fail(`${name} must never run in saved-result recovery`);};
  let job={id:jobId,status:'failed',error:{message:'Historical result validation failure'},savedResultRecovery:recovery};
  let invalid=false,changed=false,loseAck=false;
  const deps={invoke:forbidden('Planner'),createGeneration:forbidden('Generation'),dispatchAudioTranscriptionRoute:forbidden('Transcription'),
    startConversationContextualPreparation:forbidden('Contextual preparation'),startContextualPartAction:forbidden('Contextual generation'),dispatchWaveformRoute:forbidden('Waveform generation'),dispatchAudioTransformRoute:forbidden('Audio transformation'),identity:{subject:'synthetic-owner'},getSongPlan:async()=>({songId,currentRevision:changed?{...revision,id:id('changed-revision')}:revision}),getSongPlanPublication:async()=>null,
    startConversationContinuationPreparation:()=>{counts.prepare++;assert.fail('No source preparation may start');},readConversationContinuationPreparation:()=>assert.fail('Compiled child has no preparation'),
    notifyWorker:async()=>{counts.wake++;},
    dispatchContinuationRoute:async route=>{calls.push(route);
      if(route.method==='GET'){assert.equal(route.pathname,`/v1/songs/${songId}/continuation-jobs`);return {body:{jobs:[structuredClone(job)]}};}
      assert.deepEqual(route.body,{proofSha256:recovery.proofSha256});
      if(route.pathname.endsWith('/recovery-check')){counts.preflight++;if(invalid)throw new HttpError(409,'continuation_result_invalid','Synthetic verification failure');return {body:{recovery:structuredClone(job.savedResultRecovery)}};}
      assert.equal(route.pathname,`/v1/songs/${songId}/continuation-jobs/${jobId}/recover`);counts.recoverValidation++;if(invalid)throw new HttpError(409,'continuation_result_invalid','Synthetic verification failure');counts.recover++;job={...job,status:'recovery_required',savedResultRecovery:{...recovery,status:'queued'}};if(loseAck){loseAck=false;throw new Error('Synthetic lost admission acknowledgement');}return {body:{job:structuredClone(job)}};
    }};
  return {action,revision,recovery,deps,counts,calls,get job(){return job;},set invalid(v){invalid=v;},set changed(v){changed=v;},set loseAck(v){loseAck=v;}};
}
async function parentFixture(){
  const f=childFixture(),song={id:f.action.songId},thread={id:id(`${song.id}-thread`),songId:song.id};
  const request={message:'Extend this recording with a new musical part',mode:'conversation',executeAudio:true,baseRevisionId:f.revision.id,requestKey:'synthetic-saved-request'};
  const message={id:id(`${song.id}-owner-message`),threadId:thread.id,role:'user',kind:'request',content:request.message,createdAt:'2026-10-17T00:00:00.000Z',context:{conversationMode:true,audioExecution:true,baseRevisionId:f.revision.id,requestKey:request.requestKey,requestSha256:hash(request)}};
  const audioContext={sources:[],regions:[],keptRecordings:[],references:[]};
  const admission=buildAudioPlanAdmission({song,baseRevision:f.revision,thread,message,request,audioContext,references:[]});assert(admission);
  const started={message,thread,source:{plan:{currentRevision:f.revision}}},action=audioPlanAction({song,started,request,admission});
  let durable=null,etag=0;
  const storage={readVersioned:async()=>durable?{value:structuredClone(durable),etag}:null,compareAndSwap:async(_song,_id,expected,next)=>{assert.equal(expected,durable?etag:null);durable=structuredClone(next);etag++;f.counts.write++;return true;}};
  const audioPlanStore=createAudioPlanStore(storage);
  const records=[message,{id:id(`${song.id}-action-notice`),threadId:thread.id,role:'assistant',kind:'notice',createdAt:message.createdAt,context:{conversationAudio:true,requestMessageId:message.id,audioAction:action}}];
  const options={...f.deps,audioPlanStore,records:async()=>records,audioPlanContinuationRecords:records};
  await admitAudioPlan({action,admission,song,started,request,audioContext,identity:options.identity},options);
  f.action.audioPlanParentId=action.id;f.action.audioPlanStepId='extend_saved_recording';delete f.action.contentSha256;f.action.contentSha256=hash(f.action);
  const step={id:'extend_saved_recording',label:'Extension',purpose:'Develop the recording',outputKind:'part',source:{kind:'saved_audio'},operation:{kind:'continue_recording'},dependsOn:[],pauseAfter:false,generationPurpose:null};
  const oldError={status:'blocked',canContinue:false,code:'audio_plan_step_pending',message:'Historical result validation failure'};
  await audioPlanStore.update(action,value=>{value.plan={schemaVersion:3,title:'Extend',steps:[step]};value.planSha256=hash(value.plan);value.phase='generating_step';value.activeStepId=step.id;value.checkpoint={plan:{currentRevision:f.revision}};value.error=structuredClone(oldError);value.steps[step.id]={status:'blocked',action:structuredClone(f.action),actionSha256:hash(f.action),childActionId:f.action.id,blocker:oldError.message};});
  f.counts.write=0;
  const repository={getSong:async()=>song,listConversationAudioRecords:async()=>records,recordCoproducerNotice:async input=>{f.counts.notice++;const message={id:id(`${song.id}-resume-${f.counts.notice}`),role:'assistant',kind:'notice',createdAt:new Date().toISOString(),...input};records.push(message);return {message};}};
  return {...f,child:f.action,action,options,repository,oldError,records,reopenStore:()=>createAudioPlanStore(storage),get record(){return structuredClone(durable);},get job(){return f.job;},set invalid(v){f.invalid=v;},set changed(v){f.changed=v;},set loseAck(v){f.loseAck=v;}};
}
test('failed saved extension projects blocked Continue without writes; automatic execution cannot recover',async()=>{
  const f=childFixture(),state=await observeConversationAudioAction(f.action,f.deps);assert.equal(state.status,'blocked');assert.equal(state.canContinue,true);assert.deepEqual(state.continuationResultRecovery,f.recovery);
  await executeConversationAudioAction(f.action,f.deps);assert.equal(f.counts.preflight,0);assert.equal(f.counts.recover,0);assert.equal(f.counts.prepare,0);
});
test('explicit child Continue uses /recover full validation without redundant preflight',async()=>{
  const f=childFixture(),state=await executeConversationAudioAction(f.action,{...f.deps,explicitContinue:true});assert.equal(state.status,'queued');assert.equal(f.counts.preflight,0);assert.equal(f.counts.recoverValidation,1);assert.equal(f.counts.recover,1);assert.equal(f.counts.prepare,0);assert(f.calls.filter(c=>c.method==='POST').every(c=>/\/(recovery-check|recover)$/.test(c.pathname)));
});
test('invalid result or stale Song produces no recovery admission',async()=>{
  for(const kind of ['invalid','changed']){const f=childFixture();f[kind]=true;await assert.rejects(executeConversationAudioAction(f.action,{...f.deps,explicitContinue:true}));assert.equal(f.counts.recover,0);assert.equal(f.counts.prepare,0);}
});
test('direct conversation Continue propagates explicit recovery authority',async()=>{
  const f=childFixture(),notice={threadId:id('direct-thread'),context:{conversationAudio:true,audioAction:f.action}},repository={getSong:async()=>({id:f.action.songId}),listConversationAudioRecords:async()=>[notice],recordCoproducerNotice:()=>assert.fail('Blocked recovery must not write a notice before validation')};
  await dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{},identity:f.deps.identity},repository,f.deps);assert.equal(f.counts.recover,1);
});
test('parent Check projects the exact failed child and result without rewriting old failure',async()=>{
  const f=await parentFixture(),before=hash(f.record),state=await observeAudioPlan(f.action,f.options);assert.equal(state.status,'blocked');assert.equal(state.canContinue,true);assert.equal(state.continuationResultRecovery.childActionId,f.child.id);assert.equal(state.continuationResultRecovery.recordSha256,before);assert.equal(hash(f.record),before);assert.equal(f.counts.write,0);assert.equal(f.counts.preflight,0);
  const target=audioPlanContinuationTarget(state),changed=structuredClone(state);changed.continuationResultRecovery.resultSha256='d'.repeat(64);assert.notEqual(audioPlanContinuationTarget(changed).recoverySha256,target.recoverySha256);
});
test('parent preflight failure writes no owner notice, Plan ledger or job admission',async()=>{
  const f=await parentFixture();f.invalid=true;const before=hash(f.record);
  await assert.rejects(dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{baseRevisionId:f.revision.id},identity:f.options.identity},f.repository,f.options),e=>e.code==='continuation_result_invalid');
  assert.equal(f.counts.notice,0);assert.equal(f.counts.write,0);assert.equal(f.counts.recover,0);assert.equal(hash(f.record),before);
});
test('parent Continue validates before durable owner notice and binds same child/result target',async()=>{
  const f=await parentFixture();const result=await dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{baseRevisionId:f.revision.id},identity:f.options.identity},f.repository,f.options);
  assert.equal(result.body.action.stage,'continuation_queued');assert.equal(f.counts.preflight,1);assert.equal(f.counts.notice,1);assert.equal(f.counts.recover,0);assert.equal(f.counts.write,0);
  const grant=f.records.at(-1).context.audioPlanOwnerContinuation;assert.equal(grant.target.activeStepId,'extend_saved_recording');assert.equal(grant.target.recoverySha256,audioPlanContinuationTarget(await observeAudioPlan(f.action,f.options)).recoverySha256);
});
test('parent preflight rejects an altered child/result/checkpoint proof and wrong owner',async()=>{
  const f=await parentFixture(),state=await observeAudioPlan(f.action,f.options);
  for(const key of ['childActionId','recordSha256','resultSha256']){const changed={...state.continuationResultRecovery,[key]:'changed'};await assert.rejects(preflightAudioPlanContinuationResultRecovery(f.action,changed,f.options));}
  await assert.rejects(preflightAudioPlanContinuationResultRecovery(f.action,state.continuationResultRecovery,{...f.options,identity:{subject:'another-owner'}}));assert.equal(f.counts.preflight,0);assert.equal(f.counts.write,0);
});
test('worker persistence-only recovery preserves parent error history and exact action identity',async()=>{
  const f=await parentFixture(),before=f.record,state=await observeAudioPlan(f.action,f.options);
  await executeAudioPlan(f.action,{...f.options,explicitContinue:true,audioPlanContinueTarget:audioPlanContinuationTarget(state)});
  for(let i=0;i<100&&!f.record.continuationResultRecoveries;i++)await new Promise(resolve=>setTimeout(resolve,5));
  const after=f.record;assert.equal(f.counts.recover,1);assert.equal(after.error,null);assert.deepEqual(after.continuationResultRecoveries[0].priorError,f.oldError);assert.equal(after.continuationResultRecoveries[0].priorErrorSha256,hash(f.oldError));assert.equal(hash(after.action),hash(before.action));assert.equal(hash(after.steps.extend_saved_recording.action),hash(before.steps.extend_saved_recording.action));assert.equal(after.activeStepId,before.activeStepId);assert.equal(f.counts.prepare,0);
});
test('lost recovery admission acknowledgement leaves parent intact and reopens same queued result',async()=>{
  const f=await parentFixture(),before=hash(f.record),state=await observeAudioPlan(f.action,f.options);f.loseAck=true;
  await executeAudioPlan(f.action,{...f.options,explicitContinue:true,audioPlanContinueTarget:audioPlanContinuationTarget(state)});
  for(let i=0;i<100&&f.counts.recover===0;i++)await new Promise(resolve=>setTimeout(resolve,5));await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(hash(f.record),before);assert.equal(f.counts.write,0);const reopened=await observeAudioPlan(f.action,f.options);assert.equal(reopened.continuationResultRecovery.status,'queued');assert.equal(reopened.canContinue,true);
  await executeAudioPlan(f.action,{...f.options,explicitContinue:true,audioPlanContinueTarget:audioPlanContinuationTarget(reopened)});
  for(let i=0;i<100&&!f.record.continuationResultRecoveries;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(f.record.error,null);assert.equal(f.counts.recover,1);assert.equal(f.counts.prepare,0);
});
test('automatic parent execution preserves blocked error and never admits result recovery',async()=>{
  const f=await parentFixture(),before=hash(f.record);await executeAudioPlan(f.action,f.options);await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(hash(f.record),before);assert.equal(f.counts.write,0);assert.equal(f.counts.preflight,0);assert.equal(f.counts.recover,0);
});
test('stale parent checkpoint cannot expose or preflight child recovery',async()=>{
  const f=await parentFixture(),before=await observeAudioPlan(f.action,f.options);f.changed=true;const changed=await observeAudioPlan(f.action,f.options);assert.equal(changed.canContinue,false);assert.equal(changed.continuationResultRecovery,undefined);
  await assert.rejects(preflightAudioPlanContinuationResultRecovery(f.action,before.continuationResultRecovery,f.options));assert.equal(f.counts.write,0);assert.equal(f.counts.preflight,0);
});
test('changed explicit result proof never falls through to preparation or new-job admission',async()=>{
  const f=childFixture();await assert.rejects(executeConversationAudioAction(f.action,{...f.deps,explicitContinue:true,expectedContinuationResultRecovery:{...f.recovery,resultSha256:'e'.repeat(64)}}),e=>e.code==='continuation_recovery_changed');assert.equal(f.counts.preflight,0);assert.equal(f.counts.recover,0);assert.equal(f.counts.prepare,0);
});
test('missing compiled recovery child cannot fall back to source preparation',async()=>{
  const f=childFixture(),action={...f.action,input:{...f.action.input,preparation:true}},deps={...f.deps,readConversationContinuationPreparation:async()=>({status:'blocked',stage:'source_evidence_saved',canContinue:true})};
  await assert.rejects(executeConversationAudioAction(action,{...deps,explicitContinue:true,expectedContinuationResultRecovery:f.recovery}),e=>e.code==='continuation_recovery_changed');assert.equal(f.counts.prepare,0);assert.equal(f.counts.recover,0);
});
test('worker recovery validation rejection leaves original parent failure and history untouched',async()=>{
  const f=await parentFixture(),before=hash(f.record),state=await observeAudioPlan(f.action,f.options);f.invalid=true;
  await executeAudioPlan(f.action,{...f.options,explicitContinue:true,audioPlanContinueTarget:audioPlanContinuationTarget(state)});await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(hash(f.record),before);assert.equal(f.counts.write,0);assert.equal(f.counts.recover,0);assert.equal(f.counts.notice,0);
});
test('a changed result cannot reuse an older durable parent owner grant',async()=>{
  const f=await parentFixture();await dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{baseRevisionId:f.revision.id},identity:f.options.identity},f.repository,f.options);
  const notice=f.records.at(-1),grant=notice.context.audioPlanOwnerContinuation;f.recovery.resultSha256='f'.repeat(64);const before=hash(f.record),preflights=f.counts.preflight;
  await executeAudioPlan(f.action,{...f.options,audioPlanOwnerContinuation:{resumeId:notice.id,grant},audioPlanOutcomeEpoch:notice.id});await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(hash(f.record),before);assert.equal(f.counts.write,0);assert.equal(f.counts.recover,0);assert.equal(f.counts.preflight,preflights);
});
test('queued and running retained-result admissions reconcile the parent without job replay',async()=>{
  for(const status of ['queued','running']){
    const f=await parentFixture();f.job.status=status==='queued'?'recovery_required':'running';f.job.savedResultRecovery={...f.recovery,status};
    const child=await observeConversationAudioAction(f.child,f.options);assert.equal(child.status,status);assert.equal(child.canContinue,false);
    const parent=await observeAudioPlan(f.action,f.options);assert.equal(parent.canContinue,true);assert.equal(parent.continuationResultRecovery.status,status);
    await executeAudioPlan(f.action,{...f.options,explicitContinue:true,audioPlanContinueTarget:audioPlanContinuationTarget(parent)});
    for(let i=0;i<100&&!f.record.continuationResultRecoveries;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(f.record.error,null);assert.equal(f.counts.recover,0);assert.equal(f.counts.prepare,0);assert.equal(f.counts.preflight,1);assert.equal((await observeAudioPlan(f.action,f.options)).stage,'saving_step');
  }
});
test('paused saved-result persistence requires fresh explicit Continue',async()=>{
  const f=childFixture();f.job.status='recovery_required';f.job.savedResultRecovery={...f.recovery,status:'paused'};
  const before=await executeConversationAudioAction(f.action,f.deps);assert.equal(before.status,'blocked');assert.equal(before.canContinue,true);assert.equal(f.counts.recover,0);
  const resumed=await executeConversationAudioAction(f.action,{...f.deps,explicitContinue:true});assert.equal(resumed.status,'queued');assert.equal(f.counts.recover,1);assert.equal(f.counts.prepare,0);
});
function completeSavedResult(f){
  const generationId=id(`${f.action.id}-saved-suffix`),assetId=id(`${f.action.id}-saved-asset`),fullOutput={generationId:id(`${f.action.id}-full-generation`),assetId:id(`${f.action.id}-full-asset`),sha256:'f'.repeat(64)};
  const source=f.action.source;
  f.job.status='completed';f.job.savedResultRecovery={...f.recovery,status:'completed'};
  f.job.output={generationId,fullOutput,continuation:{mode:'continue_recording',sourcePreserved:true,suffixSha256:'e'.repeat(64),fullOutputSha256:fullOutput.sha256,
    receiptAssetId:id(`${f.action.id}-receipt`),receiptSha256:'d'.repeat(64),source:{songId:source.songId,assetId:source.assetId,sha256:source.sha256,takeId:null,region:{startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz}},sourcePrefixFrames:50,totalSemanticFrames:300,decoderLattice:{startFrame:96000,endFrame:575936,sampleRateHz:48000,channels:2}}};
  f.deps.getGenerationResult=async()=>({generation:{id:generationId,songId:f.action.songId,status:'succeeded'},takes:[{id:id(`${f.action.id}-take`),audio:{id:assetId,sha256:'e'.repeat(64),decodedSampleCount:479936,sampleRateHz:48000,byteCount:3839532,channels:2}}]});
}
test('repeated direct queued, running and completed recovery requests are observation-only',async()=>{
  for(const status of ['queued','running','completed']){
    const f=childFixture();f.job.status=status==='queued'?'recovery_required':status;f.job.savedResultRecovery={...f.recovery,status};if(status==='completed')completeSavedResult(f);
    const notice={threadId:id('repeated-direct-thread'),context:{conversationAudio:true,audioAction:f.action}},repository={getSong:async()=>({id:f.action.songId}),listConversationAudioRecords:async()=>[notice],recordCoproducerNotice:()=>assert.fail('A repeat cannot append a resume notice')};
    const response=await dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{},identity:f.deps.identity},repository,f.deps);
    assert.equal(response.body.action.status,status==='completed'?'succeeded':status);assert.equal(f.counts.preflight,0);assert.equal(f.counts.recover,0);assert.equal(f.counts.prepare,0);assert(f.calls.every(call=>call.method==='GET'));
  }
});
test('reopened Plan storage accepts only its durable exact owner continuation grant',async()=>{
  const f=await parentFixture();await dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}/execute`,body:{baseRevisionId:f.revision.id},identity:f.options.identity},f.repository,f.options);
  const notice=f.records.at(-1),grant=structuredClone(notice.context.audioPlanOwnerContinuation);
  await executeAudioPlan(f.action,{...f.options,audioPlanStore:f.reopenStore(),audioPlanOwnerContinuation:{resumeId:notice.id,grant},audioPlanOutcomeEpoch:notice.id});
  for(let i=0;i<100&&!f.record.continuationResultRecoveries;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(f.counts.preflight,1);assert.equal(f.counts.recoverValidation,1);assert.equal(f.counts.recover,1);assert.equal(f.record.continuationResultRecoveries.length,1);assert.equal(f.record.error,null);assert.equal(f.record.steps.extend_saved_recording.action.id,f.child.id);
});
test('a continuation child from another Song cannot project or admit parent recovery',async()=>{
  const f=await parentFixture(),observed=await observeAudioPlan(f.action,f.options);
  await f.options.audioPlanStore.update(f.action,record=>{const saved=record.steps.extend_saved_recording;saved.action.songId=id('wrong-song');delete saved.action.contentSha256;saved.action.contentSha256=hash(saved.action);saved.actionSha256=hash(saved.action);});f.counts.write=0;
  const state=await observeAudioPlan(f.action,f.options);assert.equal(state.canContinue,false);assert.equal(state.continuationResultRecovery,undefined);
  await assert.rejects(preflightAudioPlanContinuationResultRecovery(f.action,observed.continuationResultRecovery,f.options));assert.equal(f.counts.preflight,0);assert.equal(f.counts.write,0);assert.equal(f.counts.recover,0);
});
