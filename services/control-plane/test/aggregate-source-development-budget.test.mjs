// Exercises legacy cost-bound records; ordinary requests are no longer bound by default.
process.env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW='true';
import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex} from '../src/domain.mjs';
import {sourceFixture,resolveIntent,hash,clone,id} from './source-use-fixture.mjs';
import {audioPlanPlanningRequest,validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';
import {bindSourceUseDispatch} from '../src/source-use-obligations.mjs';
import {aggregateBudgetBinding,aggregateFinancialContext,validateAggregateStageBudgetPolicy} from '../src/aggregate-stage-budget.mjs';
import {sourceDevelopmentSourceIdentitiesSha256} from '../src/source-development-budget-policy.mjs';
import {prepareAggregateSourceDevelopment,settleAggregateSourceDevelopmentTerminal} from '../src/aggregate-source-development-budget.mjs';
const H='a'.repeat(64),H2='b'.repeat(64),NOW=Date.parse('2026-10-25T05:00:00Z'),SLOT=4939200000,GPU=1870560000;
const env=policy=>({CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true',CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)});
const reason=error=>error?.details?.aggregateBudget?.reason;
function fixture(){
 const f=sourceFixture();f.record.immutable.executionIdentity={subject:'synthetic-budget-owner'};f.record.immutableSha256=hash(f.record.immutable);resolveIntent(f.record);
 const request=audioPlanPlanningRequest(f.record),raw={schemaVersion:6,title:'Synthetic candidate',summary:'Develop actual sources.',steps:[{id:'develop',label:'New music',purpose:'Actual audio candidate.',outputKind:'mix',dependsOn:[],source:{kind:'saved_audio',assetId:f.audioContext.sources[0].id,regionId:null,stepId:null},operation:{kind:'source_developed_recording',label:'Candidate',requestedRole:'song',style:'Instrumental acoustic music.',instrumental:true,durationSeconds:120,admissionMode:'private_audition_candidate',semanticSourceUses:null,sourceUseObligationsSha256:null},pauseAfter:false,generationPurpose:null}]};
 const plan=validateAudioPlanProposal(raw,{compile:true,planningRequest:{...request,schema:request.responseSchema},admission:f.admission,audioContext:f.audioContext,sourceUseResolution:f.record.sourceUseResolution});
 const step=plan.steps[0],record=f.record,sources=step.operation.semanticSourceUses.map(use=>use.binding.sourceIdentity),jobId=id('gpu-job'),attemptId=id('gpu-attempt');
 Object.assign(record,{version:1,kind:'audio_plan',plan,planSha256:hash(plan),phase:'generating_step',activeStepId:step.id,actionSha256:hash(record.action)});
 const runtime={imageDigest:`srdawcpua4211249wus3.azurecr.io/service-road-source-developed-yue2@sha256:${H}`,engineSha256:H,semanticEngineSha256:H2,templateSha256:H,hostManifestSha256:H2,nativeSourceCommit:'5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f',deadlineSeconds:2400,threads:6,device:'cuda',attention:'eager',narSteps:32};
 const source=identity=>({assetId:identity.assetId,sha256:identity.sha256,sampleCount:identity.sampleCount,sampleRateHz:identity.sampleRateHz,channels:2,region:{startSample:0,endSample:identity.sampleCount,sampleRateHz:identity.sampleRateHz}});
 const body={schemaVersion:'serviceroad.source-developed.request.v1',operation:'source_developed_recording',qualification:'experimental_unqualified',jobId,inputs:{primaryOriginal:source(sources[0]),referenceOriginal:source(sources[1]),canonicalSource:source(sources[0]),conversionEvidence:{sha256:H},listeningEvidence:{sha256:H},progressionMap:{sha256:H}},runtime};
 const child={id:id('child'),songId:record.songId,kind:'source_developed_recording',input:{type:'source_development',body}};bindSourceUseDispatch({record,step,action:child});
 const nativeRequest={...body,sourceUseDispatch:clone(child.sourceUseDispatch)},requestUtf8=JSON.stringify(nativeRequest);
 record.steps[step.id]={status:'running',action:child,actionSha256:hash(child),music:{sourceDevelopment:{version:'audio-plan-source-development-v1',stepSha256:hash(step),obligationsSha256:step.operation.sourceUseObligationsSha256,sourceIdentities:sources,sourceUseDispatch:clone(child.sourceUseDispatch),sourceUseDispatchSha256:hash(child.sourceUseDispatch),nativeRequest,nativeRequestUtf8:requestUtf8,nativeRequestSha256:sha256Hex(requestUtf8),nativeAttempt:{jobId,attemptId,status:'prepared'}}}};
 const listener={schemaVersion:1,id:'synthetic-listener',authorizationId:'synthetic',authorizationEvidenceSha256:H,expiresAt:'2027-01-01T00:00:00Z',maxWindowSeconds:120,maxWindowsPerAttempt:1,maximumRequests:3,ceilingNanoUsd:3*SLOT,priorSettledNanoUsd:0,reservationNanoUsd:SLOT,contextTokens:128000,maximumOutputTokens:2000};
 const route={protocol:'service-road-yue2-source-developed-v1',operation:'source_developed_recording',admissionMode:'private_audition_candidate',jobResourceId:`/subscriptions/${id('subscription')}/resourceGroups/synthetic/providers/Microsoft.App/jobs/sr-waveform-probe-t4`,runtimeBinding:runtime,baseJobTemplateSha256:H,sharedJobReadbackSha256:H2,sourceIdentitiesSha256:sourceDevelopmentSourceIdentitiesSha256(sources),hardJobTimeoutSeconds:2700,retentionSeconds:300,allocationTailAllowanceSeconds:900,allocationTailAccepted:true,rawNanoUsdPerReplicaSecond:433000,headroomBasisPoints:2000,reservationNanoUsd:GPU,rateEvidenceSha256:H,artifactReviewSha256:H2};
 const policy={schemaVersion:3,taskId:id('budget-task'),authorizationEvidenceSha256:H,ceilingNanoUsd:100000000000,expiresAt:null,authorizationMode:'task_completion',requestBinding:{songId:record.songId,requestSha256:hash(record.immutable.request),ownerSubjectSha256:sha256Hex('synthetic-budget-owner')},fixedCarry:{nanoUsd:1000000000,evidenceSha256:H,coveredThrough:new Date(NOW).toISOString()},sourceListener:{policySha256:hash(listener),ceilingNanoUsd:listener.ceilingNanoUsd,sourceSlots:1,outputSlots:2,reservationNanoUsd:SLOT,priorSettledNanoUsd:0},primaryTranscription:{sourceIdentitySha256:H,evidenceSha256:H,includedInFixedCarry:true},composerRateCard:null,renderer:null,sourceDevelopment:route,standingCostAccrual:{from:new Date(NOW).toISOString(),upperNanoUsdPerSecond:1,inFlightAllowanceSeconds:3600,evidenceSha256:H}};
 record.financialBudget=aggregateBudgetBinding(record.action,record.immutable,env(policy));
 let row=null,version=0,lose=null;
 const storage={async readVersioned(){return row?{etag:String(version),value:clone(row)}:null;},async compareAndSwap(scope,task,etag,value){if(etag!==(row?String(version):null))return false;const mode=lose;lose=null;if(mode==='before')throw Error('synthetic pre-write loss');row=clone(value);version++;if(mode==='after')throw Error('synthetic post-write acknowledgement loss');return true;},snapshot:()=>clone(row),loseNext:mode=>{lose=mode;}};
 const runtimeProof={jobResourceId:route.jobResourceId,runtimeBinding:clone(runtime),baseJobTemplateSha256:H,sharedJobReadbackSha256:H2,artifactReviewSha256:H2,hardJobTimeoutSeconds:2700,replicaRetryLimit:0,parallelism:1,replicaCompletionCount:1,checkedAt:NOW};
 const options={aggregateBudgetEnv:env(policy),aggregateBudgetNow:()=>NOW,aggregateBudgetStorage:storage,aggregateListenerLedger:{policy:listener,read:async()=>({slots:Array.from({length:3},()=>({reservation:null,settlement:null}))})},aggregateReadParent:async()=>clone(record),verifySourceDevelopmentRuntime:async()=>clone(runtimeProof)};
 return {record,step,policy,options,storage,runtimeProof,args:{record,step,requestUtf8,attemptId,jobId,owner:id('reservation-owner')}};
}
const terminal=s=>({jobResourceId:s.policy.sourceDevelopment.jobResourceId,status:'Succeeded',executionName:'synthetic-native-1',executionId:`${s.policy.sourceDevelopment.jobResourceId}/executions/synthetic-native-1`,nativeWireSha256:sha256Hex(s.args.requestUtf8),runtimeTemplateSha256:H,armReadbackSha256:H2,startTime:new Date(NOW).toISOString(),endTime:new Date(NOW+120000).toISOString()});

test('V3 exact route preserves task ceiling/carry and rejects inherited or weakened GPU bounds',()=>{
 const s=fixture();assert.equal(validateAggregateStageBudgetPolicy(s.policy).schemaVersion,3);
 for(const change of [p=>p.sourceDevelopment.reservationNanoUsd--,p=>p.sourceDevelopment.runtimeBinding.device='cpu',p=>p.sourceDevelopment.hardJobTimeoutSeconds=3600,p=>p.sourceDevelopment.allocationTailAccepted=false,p=>p.standingCostAccrual.inFlightAllowanceSeconds=2700,p=>p.sourceDevelopment=null]){const p=clone(s.policy);change(p);assert.throws(()=>validateAggregateStageBudgetPolicy(p));}
});
test('actual V3 ledger atomically reserves GPU and full output earmarks; one-use admission binds real child wire',async()=>{
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options);
 assert.equal(prepared.receipt.maximumNanoUsd,GPU);assert.equal(prepared.receipt.ledgerMaximumNanoUsd,GPU+2*SLOT);
 const admission=await prepared.beforeDispatch();assert.equal(admission.status,'dispatched');assert.equal(admission.nativeWireSha256,sha256Hex(s.args.requestUtf8));
 await assert.rejects(prepared.beforeDispatch(),e=>reason(e)==='source_development_dispatch_capability_consumed');
 const context=await aggregateFinancialContext(s.record,s.options);assert.equal((await context.ledger.read()).budget.heldNanoUsd,GPU+2*SLOT);
});
test('changed source/child/wire/runtime and retrying existing reservation cannot dispatch',async()=>{
 for(const mutate of [s=>s.record.steps.develop.action.input.body.inputs.primaryOriginal.region.endSample--,s=>s.args.requestUtf8+=' ',s=>s.runtimeProof.replicaRetryLimit=1,s=>s.runtimeProof.parallelism=2,s=>s.record.steps.develop.music.sourceDevelopment.nativeAttempt.jobId=id('different')]){const s=fixture();mutate(s);await assert.rejects(prepareAggregateSourceDevelopment(s.args,s.options));assert.equal(s.storage.snapshot(),null);}
 const s=fixture();await prepareAggregateSourceDevelopment(s.args,s.options);await assert.rejects(prepareAggregateSourceDevelopment(s.args,s.options),e=>reason(e)==='reservation_already_exists');
});
test('unknown dispatch acknowledgement retains entire combined hold and never grants host admission',async()=>{
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options);s.storage.loseNext('after');
 await assert.rejects(prepared.beforeDispatch(),e=>reason(e)==='dispatch_acknowledgement_unknown');
 const context=await aggregateFinancialContext(s.record,s.options);assert.equal((await context.ledger.read()).budget.heldNanoUsd,GPU+2*SLOT);
 await assert.rejects(prepared.beforeDispatch());
});
test('restart settlement reads existing reservation only and releases unused earmarks, never GPU maximum',async()=>{
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options),admission=await prepared.beforeDispatch();
 s.record.error={status:'blocked'};s.record.phase='completed';
 const result=await settleAggregateSourceDevelopmentTerminal({record:s.record,step:s.step,financialReceipt:prepared.receipt,admission,evidence:terminal(s)},s.options);
 assert.equal(result.allowed,true);assert.equal(result.budget.settledNanoUsd,GPU);assert.equal(result.budget.heldNanoUsd,0);
 const duplicate=await settleAggregateSourceDevelopmentTerminal({record:s.record,step:s.step,financialReceipt:prepared.receipt,admission,evidence:terminal(s)},s.options);assert.equal(duplicate.budget.settledNanoUsd,GPU);
});
test('missing terminal end or mismatched request retains hold; runtime overrun opens fuse',async()=>{
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options);await prepared.beforeDispatch();
 assert.equal((await prepared.settleConfirmedTerminal({...terminal(s),endTime:null})).held,true);
 assert.equal((await prepared.settleConfirmedTerminal({...terminal(s),nativeWireSha256:H2})).held,true);
 const result=await prepared.settleConfirmedTerminal({...terminal(s),endTime:new Date(NOW+2701000).toISOString()});assert.equal(result.budget.reason,'safety_fuse_open');
});

test('retained result reads the exact original settled reservation without a write or current policy replacement',async()=>{
 const {observeSourceDevelopmentSettledReservation}=await import('../src/aggregate-source-development-budget.mjs');
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options),admission=await prepared.beforeDispatch();
 const result=await settleAggregateSourceDevelopmentTerminal({record:s.record,step:s.step,financialReceipt:prepared.receipt,admission,evidence:terminal(s)},s.options);
 const r=result.reservation,accounting={settlement:{reservationId:r.reservationId,state:'settled',settledNanoUsd:r.settledNanoUsd,settlementEvidenceSha256:r.settlementEvidenceSha256}};
 s.record.error={code:'InvalidRange',status:'blocked',canContinue:false};const before=hash(s.storage.snapshot());
 const input={record:s.record,step:s.step,financialReceipt:prepared.receipt,admission,accounting};
 assert.deepEqual(await observeSourceDevelopmentSettledReservation(input,{...s.options,aggregateBudgetEnv:{}}),accounting.settlement);
 assert.equal(hash(s.storage.snapshot()),before);
 for(const mutate of [v=>v.accounting.settlement.settledNanoUsd++,v=>v.accounting.settlement.settlementEvidenceSha256='f'.repeat(64),v=>v.financialReceipt.taskId=id('new-task'),v=>v.admission.reservationId='f'.repeat(64)]){
  const bad=clone(input);mutate(bad);await assert.rejects(observeSourceDevelopmentSettledReservation(bad,s.options));assert.equal(hash(s.storage.snapshot()),before);
 }
});
test('retained result rejects a held or subsequently unsafe reservation without settling or touching the hold',async()=>{
 const {observeSourceDevelopmentSettledReservation}=await import('../src/aggregate-source-development-budget.mjs');
 const s=fixture(),prepared=await prepareAggregateSourceDevelopment(s.args,s.options),admission=await prepared.beforeDispatch();
 const input={record:s.record,step:s.step,financialReceipt:prepared.receipt,admission,accounting:{settlement:{reservationId:prepared.receipt.reservationId,state:'settled',settledNanoUsd:GPU,settlementEvidenceSha256:H}}};
 let before=hash(s.storage.snapshot());await assert.rejects(observeSourceDevelopmentSettledReservation(input,s.options));assert.equal(hash(s.storage.snapshot()),before);
 const settled=await settleAggregateSourceDevelopmentTerminal({...input,evidence:terminal(s)},s.options);
 input.accounting.settlement={reservationId:settled.reservation.reservationId,state:'settled',settledNanoUsd:settled.reservation.settledNanoUsd,settlementEvidenceSha256:settled.reservation.settlementEvidenceSha256};
 await settleAggregateSourceDevelopmentTerminal({...input,evidence:{...terminal(s),armReadbackSha256:'f'.repeat(64)}},s.options);
 before=hash(s.storage.snapshot());await assert.rejects(observeSourceDevelopmentSettledReservation(input,s.options));assert.equal(hash(s.storage.snapshot()),before);
});
