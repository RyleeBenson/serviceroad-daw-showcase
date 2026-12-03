import test from 'node:test';
import assert from 'node:assert/strict';
import {wireFixture} from './source-development-wire-fixture.mjs';
import {id,hash,clone,resolveIntent} from './source-use-fixture.mjs';
import {audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {bindSourceUseDispatch} from '../src/source-use-obligations.mjs';
import {assembleSourceDevelopmentRequest,sourceDevelopmentJobIdentity} from '../src/source-development-preparation.mjs';
import {observeSourceDevelopmentTerminalFailure} from '../src/source-development-service.mjs';
import {observeAudioPlanNativeTerminalStep} from '../src/audio-plan-native-terminal-observation.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {blocksFreshSongAudioRequest} from '../../../apps/web/src/lib/workspace/song-fresh-request-policy.ts';
import {continuationOutstanding} from '../../../apps/web/src/lib/workspace/audio-plan-continuation-observation.ts';

// Synthetic private/native contracts, shaped like a persisted policy-paused
// single-source parent. No real brief, credentials, audio or provider evidence.
function fixture(){
 const f=wireFixture(),owner='synthetic-owner';
 Object.assign(f.record.action,{kind:'audio_plan',input:{type:'audio_plan'}});
 f.record.immutable.executionIdentity={subject:owner};f.record.immutableSha256=hash(f.record.immutable);resolveIntent(f.record);
 const request=audioPlanPlanningRequest(f.record);
 f.record.plan=validateAudioPlanProposal(f.raw,{...f.options,planningRequest:{...request,schema:request.responseSchema},sourceUseResolution:f.record.sourceUseResolution});
 f.record.planSha256=hash(f.record.plan);f.step=f.record.plan.steps[0];
 const ids=sourceDevelopmentJobIdentity({record:f.record,step:f.step,revision:f.baseRevision});
 f.action.input.body.jobId=ids.jobId;delete f.action.sourceUseDispatch;delete f.action.contentSha256;bindSourceUseDispatch({record:f.record,step:f.step,action:f.action});
 const wire=assembleSourceDevelopmentRequest(f.action),work={version:'audio-plan-source-development-v1',stepSha256:hash(f.step),obligationsSha256:f.step.operation.sourceUseObligationsSha256,
  ...wire,nativeAttempt:{...ids,status:'dispatch_armed',dispatchOwner:id('dispatch-owner'),dispatchClaimedAt:'2026-10-26T00:43:58Z'}};
 Object.assign(f.record,{version:1,kind:'audio_plan',actionSha256:hash(f.record.action),activeStepId:f.step.id,phase:'generating_step',updatedAt:'2026-10-26T01:44:23Z',
  error:{status:'outcome_unknown',code:'aggregate_budget_paused',canContinue:false,aggregateBudget:{reason:'policy_missing_or_changed',stage:'admission'}},
  financialBudget:{requestSha256:'1'.repeat(64),policy:{taskId:id('old-task')}}});
 f.record.steps={[f.step.id]:{status:'running',action:f.action,actionSha256:hash(f.action),music:{stage:'source_development_generating',sourceDevelopment:work,sourceDevelopmentSha256:hash(work)}}};
 const record=JSON.parse(stableJson(f.record)),parent=record.action,store={value:record,writes:0,read:async()=>({value:clone(record)}),find:async()=>clone(record),update:()=>assert.fail('Parent mutation is forbidden')};
 const resource='/subscriptions/'+id('sub')+'/resourceGroups/test/providers/Microsoft.App/jobs/native',execution={id:resource+'/executions/native-one',name:'native-one',properties:{status:'Failed',startTime:'2026-10-26T00:44:01Z',endTime:null}};
 const admission={schemaVersion:'serviceroad.source-developed.admission.v1',status:'dispatched',operation:'source_developed_recording',actionId:parent.id,jobId:ids.jobId,attemptId:ids.attemptId,
  taskId:record.financialBudget.policy.taskId,reservationId:'synthetic-retained-reservation',policySha256:hash(record.financialBudget.policy),parentImmutableSha256:record.immutableSha256,parentRequestSha256:record.financialBudget.requestSha256,
  nativeWireSha256:wire.nativeRequestSha256,sourceUseDispatchSha256:wire.sourceUseDispatchSha256,runtimeBinding:wire.nativeRequest.runtime};
 const admissionBytes=Buffer.from(JSON.stringify(admission)),armed={jobId:ids.jobId,attemptId:ids.attemptId,parentActionId:parent.id,nativeWireSha256:wire.nativeRequestSha256,admissionSha256:sha256Hex(admissionBytes),executionTemplateSha256:'2'.repeat(64)};
 const terminalEvidence={jobResourceId:resource,executionId:execution.id,executionName:execution.name,status:'Failed',nativeWireSha256:wire.nativeRequestSha256,runtimeTemplateSha256:wire.nativeRequest.runtime.templateSha256,armReadbackSha256:hash(execution),startTime:execution.properties.startTime,endTime:null};
 let observations=0;const forbidden=()=>assert.fail('Read-only projection must not write, settle, import or dispatch');
 const ports={runtime:{jobResourceId:resource},store:{read:forbidden,create:forbidden},resultDependencies:new Proxy({},{get:()=>forbidden}),transport:{observe:async(binding,options)=>{
  observations++;assert.deepEqual(options,{accountingOnly:true});assert.equal(binding.nativeRequestUtf8,wire.nativeRequestUtf8);return{status:'terminal_ready',execution,terminalEvidence,admission,admissionBytes,armed};},start:forbidden,reconcileGpuSlot:forbidden}};
 const serviceOptions={audioPlanStore:store,sourceDevelopmentPorts:ports,identity:{subject:owner},settleAggregateSourceDevelopmentTerminal:forbidden};
 const state={...clone(parent),status:'outcome_unknown',canContinue:false,error:clone(record.error),stage:'generating_step',activeStepId:f.step.id,steps:[{id:f.step.id,status:'running',actionId:f.action.id,output:null,accepted:false}]};
 const original={id:id('original-notice'),threadId:f.thread.id,role:'assistant',kind:'notice',createdAt:'2026-10-26T00:40:25Z',context:{requestMessageId:parent.requestMessageId,audioAction:clone(parent)}};
 const outcome={id:id('outcome'),threadId:f.thread.id,role:'assistant',kind:'notice',createdAt:'2026-10-26T01:44:24Z',context:{requestMessageId:parent.requestMessageId,
  conversationAudioOutcome:{actionId:parent.id,status:'outcome_unknown',canContinue:false,error:{code:'aggregate_budget_paused'},outcomeEpoch:original.id}}};
 const records=[original,outcome],context={action:parent,state,ownerSubject:owner,records,continuation:null,readRecord:async()=>clone(store.value),readRecords:async()=>clone(records),isLocallyActive:()=>false,
  serviceOptions,readNativeFailure:observeSourceDevelopmentTerminalFailure};
 return {record:store.value,store,parent,child:f.action,step:f.step,wire,ids,context,state,records,original,outcome,admission,armed,execution,terminalEvidence,ports,serviceOptions,get observations(){return observations;}};
}
// Exact unchanged Workspace150–155/449 logic after all other ordinary readiness
// inputs are true. Any unrelated in-flight history still prevents fresh work.
function freshAllowed(actions,songId){
 const inFlight=actions.some(x=>continuationOutstanding(x)||['prepared','queued','running','outcome_unknown'].includes(x.status));
 const blocks=actions.some(x=>blocksFreshSongAudioRequest(x,songId));
 return (!inFlight||!blocks)&&!blocks;
}

test('actual failure shape: original bytes and full hold remain while authenticated single native failure enables only a fresh request',async()=>{
 const f=fixture(),before=stableJson(f.record),wire=f.wire.nativeRequestUtf8,hold={state:'dispatched',maximumNanoUsd:12000000000},held=stableJson(hold);
 assert.equal(freshAllowed([f.state],f.parent.songId),false);
 const result=await observeAudioPlanNativeTerminalStep(f.context);assert.ok(result);
 assert.equal(result.state.status,'blocked');assert.equal(result.state.steps[0].status,'blocked');assert.equal(result.state.canContinue,false);assert.equal(result.state.accountingPending,true);
 assert.equal(result.state.nativeTerminalObservation.executionStatus,'Failed');assert.equal(result.state.nativeTerminalObservation.admissionSha256,f.armed.admissionSha256);
 assert.equal(freshAllowed([result.state],f.parent.songId),true);assert.equal(blocksFreshSongAudioRequest(result.state,f.parent.songId),false);
 assert.equal(stableJson(f.record),before);assert.equal(f.wire.nativeRequestUtf8,wire);assert.equal(stableJson(hold),held);assert.equal(f.store.writes,0);assert.equal(f.observations,1);
});
test('every other saved action retains the unchanged all-history barrier',async()=>{
 const f=fixture(),result=await observeAudioPlanNativeTerminalStep(f.context);assert.ok(result);
 for(const status of ['prepared','queued','running','outcome_unknown'])assert.equal(freshAllowed([result.state,{id:id(status),songId:f.parent.songId,kind:'audio_plan',status}],f.parent.songId),false);
 assert.equal(freshAllowed([result.state,{id:id('other-blocked'),songId:f.parent.songId,kind:'audio_plan',status:'blocked',steps:[{id:'other-live',status:'running'}]}],f.parent.songId),false);
});

test('genuine later cleanup checkpoint stays displayable without changing scheduler epoch, settling again or crediting carry',async()=>{
 const f=fixture();assert.ok(await observeAudioPlanNativeTerminalStep(f.context));
 // Synthetic cleanup transition, never an invented finish time for real6ea.
 f.execution.properties.endTime='2026-10-26T00:49:20Z';f.terminalEvidence.endTime=f.execution.properties.endTime;f.terminalEvidence.armReadbackSha256=hash(f.execution);
 const work=f.record.steps[f.step.id].music.sourceDevelopment;
 work.nativeAttempt.status='terminal';work.nativeAttempt.terminalAccounting={version:'source-development-terminal-accounting-v1',nativeWireSha256:work.nativeRequestSha256,sourceUseDispatchSha256:work.sourceUseDispatchSha256,
  evidence:clone(f.terminalEvidence),settlement:{reservationId:f.admission.reservationId,state:'settled',settledNanoUsd:100,settlementEvidenceSha256:'9'.repeat(64)},ownSharedSlotReleased:true};
 f.record.steps[f.step.id].music.sourceDevelopmentSha256=hash(work);f.record.updatedAt='2026-10-26T02:00:00Z';
 const before=stableJson(f.record),epoch=f.outcome.context.conversationAudioOutcome.outcomeEpoch,carry=56000000000;
 const observed=await observeAudioPlanNativeTerminalStep(f.context);assert.ok(observed);assert.equal(observed.state.accountingComplete,true);assert.equal(observed.state.accountingPending,false);assert.equal(observed.proof.schedulerEpochId,epoch);assert.equal(freshAllowed([observed.state],f.parent.songId),true);
 assert.equal(stableJson(f.record),before);assert.equal(carry,56000000000);assert.equal(f.store.writes,0);
 for(const corrupt of [a=>a.settlement.reservationId='wrong',a=>a.settlement.state='dispatched',a=>a.settlement.settledNanoUsd=-1,a=>a.settlement.settlementEvidenceSha256='bad',a=>a.ownSharedSlotReleased=false,a=>a.evidence.status='Succeeded',a=>a.evidence.endTime=null,a=>a.nativeWireSha256='8'.repeat(64)]){
  const original=clone(work.nativeAttempt.terminalAccounting);corrupt(work.nativeAttempt.terminalAccounting);f.record.steps[f.step.id].music.sourceDevelopmentSha256=hash(work);assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);work.nativeAttempt.terminalAccounting=original;f.record.steps[f.step.id].music.sourceDevelopmentSha256=hash(work);
 }
 f.context.readRecords=async()=>[...clone(f.records),{id:id('later-owner'),threadId:f.original.threadId,role:'assistant',kind:'notice',createdAt:'2026-10-26T02:01:00Z',context:{requestMessageId:f.parent.requestMessageId,conversationAudioResume:{actionId:f.parent.id}}}];
 assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null,'later owner epoch still fences terminal accounting');
});
test('another nested step, child, preview, transcription or pending provider cannot be hidden by projecting the parent',async()=>{
 const changes=[f=>{f.record.plan.steps.push(clone(f.record.plan.steps[0]));f.record.planSha256=hash(f.record.plan);},f=>f.state.steps.push({id:'other',status:'running'}),f=>f.state.children=[{status:'running'}],
  f=>f.state.transcriptionObservation={status:'running'},f=>f.state.sourceSoundReview={preview:{status:'running'}},f=>f.record.pendingPublication={id:'pending'},f=>f.record.ownerLease={id:'owner'},
  f=>f.record.attempts.other={status:'dispatched'},f=>f.record.steps[f.step.id].music.attempts={other:{status:'outcome_unknown'}}];
 for(const change of changes){const f=fixture();change(f);assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);assert.equal(freshAllowed([f.state],f.parent.songId),false);assert.equal(f.store.writes,0);}
});
test('only exact physical Failed qualifies: Succeeded/Stopped/Running/prepared/unknown are never failure proof',async()=>{
 for(const status of ['Succeeded','Stopped','Running','prepared','outcome_unknown']){const f=fixture();f.terminalEvidence.status=status;f.execution.properties.status=status;assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);}
});
test('wrong owner, native binding, admission, wire, runtime or parent hash fails closed',async()=>{
 const changes=[f=>f.context.ownerSubject='foreign',f=>f.terminalEvidence.executionId+='-other',f=>f.terminalEvidence.nativeWireSha256='3'.repeat(64),f=>f.terminalEvidence.runtimeTemplateSha256='3'.repeat(64),
  f=>f.admission.actionId=id('foreign'),f=>f.admission.parentImmutableSha256='4'.repeat(64),f=>f.armed.admissionSha256='5'.repeat(64),f=>f.record.immutableSha256='6'.repeat(64),
  f=>f.record.steps[f.step.id].music.sourceDevelopment.nativeRequestUtf8+=' ',f=>f.record.actionSha256='7'.repeat(64)];
 for(const change of changes){const f=fixture();change(f);assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);assert.equal(f.store.writes,0);}
});
test('a new owner/wake epoch, stale outcome, parent change or locally active worker prevents projection',async()=>{
 const changes=[f=>f.context.isLocallyActive=()=>true,f=>f.outcome.createdAt='2026-10-25T01:44:24Z',f=>f.outcome.context.conversationAudioOutcome.outcomeEpoch=id('foreign'),
  f=>{f.context.readRecords=async()=>[...clone(f.records),{id:id('new-resume'),threadId:f.original.threadId,role:'assistant',kind:'notice',createdAt:'2026-10-26T01:45:00Z',context:{requestMessageId:f.parent.requestMessageId,conversationAudioResume:{actionId:f.parent.id}}}];},
  f=>{let reads=0;f.context.readRecord=async()=>{const r=clone(f.record);if(++reads>1)r.updatedAt='2026-10-26T01:45:00Z';return r;};}];
 for(const change of changes){const f=fixture();change(f);assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);assert.equal(f.store.writes,0);}
});
test('empty pending arrays are not active capabilities; actual terminal context still requires original scheduler outcome',async()=>{
 const f=fixture();f.record.continuationResultRecoveries=[];f.record.pendingPublication=null;f.context.records=[];
 assert.equal(await observeAudioPlanNativeTerminalStep(f.context),null);
});
