import test from 'node:test';import assert from 'node:assert/strict';
import {reconcileSourceDevelopmentObservations} from '../src/source-development-reconciliation.mjs';
import {createConversationAudioSupervisor} from '../src/conversation-audio-supervisor.mjs';
import {wireFixture} from './source-development-wire-fixture.mjs';
import {assembleSourceDevelopmentRequest} from '../src/source-development-service.mjs';
import {hash,clone} from './source-use-fixture.mjs';
function fixture(){
 const f=wireFixture(),wire=assembleSourceDevelopmentRequest(f.action),parent=f.record;
 parent.actionSha256=hash(parent.action);parent.error={status:'blocked',code:'stale_plan_revision',canContinue:false};parent.cancelRequested=true;
 const work={version:'audio-plan-source-development-v1',stepSha256:hash(f.step),...wire,nativeAttempt:{attemptId:f.attemptId,jobId:f.jobId,status:'dispatch_armed'}};
 parent.steps[f.step.id]={action:f.action,actionSha256:hash(f.action),music:{sourceDevelopment:work,sourceDevelopmentSha256:hash(work)}};
 const body={version:'source-development-observation-v1',songId:parent.songId,parentActionId:parent.id,childActionId:f.action.id,stepId:f.step.id,jobId:f.jobId,attemptId:f.attemptId,nativeWireSha256:wire.nativeRequestSha256,sourceUseDispatchSha256:wire.sourceUseDispatchSha256,parentImmutableSha256:parent.immutableSha256};
 const index={...body,sha256:hash(body)};let mode='running',finalizations=0,observations=0;
 const deps={list:async()=>({items:[index],nextCursor:null}),readParent:async()=>clone(parent),observe:async input=>{assert.equal(input.accountingOnly,true);observations++;return mode==='running'?{status:'running'}:mode==='prepared'?{status:'prepared'}:{status:'failed',requiresFinalization:true};},finalize:async input=>{assert.equal(input.finalizeOnly,true);assert.equal(input.accountingOnly,true);finalizations++;work.nativeAttempt={...work.nativeAttempt,status:'terminal',terminalAccounting:{version:'source-development-terminal-accounting-v1',nativeWireSha256:wire.nativeRequestSha256,sourceUseDispatchSha256:wire.sourceUseDispatchSha256,ownSharedSlotReleased:true,settlement:{state:'settled',settledNanoUsd:123,reservationId:'synthetic-reservation',settlementEvidenceSha256:'a'.repeat(64)}}};parent.steps[f.step.id].music.sourceDevelopmentSha256=hash(work);return{status:'terminal',accountingComplete:true};}};
 return{...f,parent,index,deps,setMode:value=>mode=value,get finalizations(){return finalizations;},get observations(){return observations;}};
}
test('existing supervisor discovers terminal native accounting after worker restart with provider dispatch disabled and stale/cancelled root',{timeout:5000},async()=>{
 const f=fixture(),originalError=hash(f.parent.error);let newWork=0;const errors=[];
 const options={enabled:false,serviceFactory:async()=>{newWork++;throw Error('Disabled provider cannot obtain execution service');},observeParkedChildren:async()=>{newWork++;throw Error('No owner Continue or old parked-child advance');},reconcileTranscription:async()=>({pending:false}),advanceStemStages:async()=>({pending:false,active:false,cursor:null}),reconcileSourceDevelopment:args=>reconcileSourceDevelopmentObservations(args,f.deps),onError:e=>errors.push(e.code),intervalMs:60000,maxDelayMs:60000};
 let supervisor=createConversationAudioSupervisor(options);supervisor.start();await supervisor.pump();assert.equal(supervisor.status().sourceDevelopmentPending,true);assert.equal(f.finalizations,0);await supervisor.stop();
 f.setMode('failed');supervisor=createConversationAudioSupervisor(options);supervisor.start();await supervisor.pump();await supervisor.stop();
 assert.equal(f.finalizations,1);assert.equal(supervisor.status().sourceDevelopmentPending,false);assert.equal(newWork,0);assert.deepEqual(errors,[]);assert.equal(hash(f.parent.error),originalError);assert.equal(f.parent.cancelRequested,true);assert.equal(f.parent.steps[f.step.id].output,undefined);
});
test('cleanup never starts prepared or unknown work and refuses changed index/parent identity',async()=>{
 const f=fixture();f.setMode('prepared');assert.equal((await reconcileSourceDevelopmentObservations({},f.deps)).pending,true);assert.equal(f.finalizations,0);
 const changed=clone(f.index);changed.nativeWireSha256='b'.repeat(64);const {sha256,...body}=changed;changed.sha256=hash(body);
 const result=await reconcileSourceDevelopmentObservations({},{...f.deps,list:async()=>({items:[changed],nextCursor:null})});assert.equal(result.pending,true);assert.equal(result.errors[0].code,'source_development_observation_changed');assert.equal(f.finalizations,0);
});
test('a terminal label alone cannot close a financial observation and corrupt output is outside cleanup inputs',async()=>{
 const f=fixture(),work=f.parent.steps[f.step.id].music.sourceDevelopment;work.nativeAttempt.status='terminal';f.parent.steps[f.step.id].music.sourceDevelopmentSha256=hash(work);
 const result=await reconcileSourceDevelopmentObservations({},f.deps);assert.equal(result.pending,true);assert.equal(result.errors[0].code,'source_development_observation_changed');assert.equal(f.observations,0);
});
