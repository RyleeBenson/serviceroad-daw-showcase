import {sha256Hex} from '../src/domain.mjs';
import {aggregateBudgetBinding} from '../src/aggregate-stage-budget.mjs';
import {buildPhaseARequest,phaseAOutputBudget} from '../src/phase-a-request-budget.mjs';
import {hash,clone,id} from './source-use-fixture.mjs';
export function intentBudgetFixture(f){
 const now=Date.parse('2026-01-01T00:00:00Z'),H='a'.repeat(64),nativePolicy={maximumRequests:2,priorSettledNanoUsd:0,reservationNanoUsd:4939200000,ceilingNanoUsd:9878400000,contextTokens:128000,maximumOutputTokens:2000};
 const rate={evidenceSha256:H,model:'gpt-6-luna',modelVersion:'2026-09-22',sku:'GlobalStandard',inputUpperNanoUsdPerToken:250,outputNanoUsdPerToken:750,headroomBasisPoints:2000,verifiedAt:'2026-01-01T00:00:00Z',validThrough:null};
 f.record.version=1;f.record.kind='audio_plan';f.record.actionSha256=hash(f.action);f.record.immutable.executionIdentity={subject:'synthetic-owner'};f.record.immutableSha256=hash(f.record.immutable);
 const policy={schemaVersion:2,taskId:id('budget-task'),authorizationMode:'task_completion',authorizationEvidenceSha256:H,ceilingNanoUsd:100000000000,expiresAt:null,
  requestBinding:{songId:f.song.id,requestSha256:hash(f.request),ownerSubjectSha256:sha256Hex('synthetic-owner')},fixedCarry:{nanoUsd:0,evidenceSha256:H,coveredThrough:'2026-01-01T00:00:00Z'},
  standingCostAccrual:{from:'2026-01-01T00:00:00Z',upperNanoUsdPerSecond:1,inFlightAllowanceSeconds:1200,evidenceSha256:H},
  sourceListener:{policySha256:hash(nativePolicy),ceilingNanoUsd:nativePolicy.ceilingNanoUsd,sourceSlots:1,outputSlots:1,reservationNanoUsd:nativePolicy.reservationNanoUsd,priorSettledNanoUsd:0},
  primaryTranscription:{sourceIdentitySha256:H,evidenceSha256:H,includedInFixedCarry:true},composerRateCard:rate,renderer:null};
 const env={CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW:'true',CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED:'true',CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)};
 f.record.financialBudget=aggregateBudgetBinding(f.action,f.record.immutable,env);
 let row=null,version=0;const ledgerStorage={readVersioned:async()=>row?{etag:String(version),value:clone(row)}:null,compareAndSwap:async(_song,_task,etag,value)=>{if(etag!==(row?String(version):null))return false;row=clone(value);version++;return true;},get value(){return clone(row);}};
 const options={aggregateBudgetEnv:env,aggregateBudgetNow:()=>now,aggregateBudgetStorage:ledgerStorage,aggregateListenerLedger:{policy:nativePolicy,read:async()=>({slots:[{reservation:null,settlement:null},{reservation:null,settlement:null}]})}};
 const wire=request=>buildPhaseARequest({...request,content:null,stream:true,maxOutputTokens:phaseAOutputBudget(request.outputBudgetProfile),reasoningEffort:'max'},'serviceroad-coproducer-luna');
 const observation=request=>{const body=wire(request);return {endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',request:body,requestSha256:hash(body),deploymentVerification:{model:rate.model,version:rate.modelVersion,sku:{name:rate.sku},checkedAt:now}};};
 const evidence=request=>({status:'completed',outcome:'completed',input:clone(request.input),instructions:request.instructions,requestSha256:hash(wire(request)),requestedModel:rate.model,resolvedModel:rate.model,resolvedModelVersion:rate.modelVersion,deploymentSku:{name:rate.sku},deployment:'serviceroad-coproducer-luna',maxOutputTokens:phaseAOutputBudget(request.outputBudgetProfile),dispatchedAt:'2026-01-01T00:00:00Z',usage:{input_tokens:1000,output_tokens:200,total_tokens:1200}});
 return {options,ledgerStorage,observation,evidence};
}
