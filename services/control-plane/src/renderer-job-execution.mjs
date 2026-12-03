import {randomUUID} from 'node:crypto';
import {rendererRequest,stableUuid} from './domain.mjs';
import {aggregateStageBudgetConfiguration,configuredAggregateTaskContext,conservativeAggregateCarry,budgetPause} from './aggregate-stage-budget.mjs';
import {configuredRendererJob,assertConfiguredRendererJobRoute} from './renderer-job-config.mjs';
import {createRendererJobStore} from './renderer-job-store.mjs';
import {createRendererJobTransport} from './renderer-job-transport.mjs';
import {createRendererJobProvider} from './renderer-job-provider.mjs';
import {hashJson,hashBytes,same,fail} from './renderer-job-protocol.mjs';
import {azureCredential} from './azure-credential.mjs';
/** The reviewed Azure Job route is used whenever it is configured. A cost policy is
 * reporting/legacy context only: its absence never blocks ordinary rendering. A
 * legacy policy that pins its own renderer must still agree with the route. */
export function configuredBoundedRendererRoute(env=process.env) {
  const config=configuredRendererJob(env);
  if(!config)return null;
  let aggregate=null;
  try { aggregate=aggregateStageBudgetConfiguration(env); } catch { aggregate=null; }
  if(aggregate?.policy?.renderer)assertConfiguredRendererJobRoute({policy:aggregate.policy,config});
  return config;
}
/** Cost is observed and reported with the dispatch receipt; it never denies work. */
function reportingRendererBudget(){
  return {
    async reserve({manifest}){return {receipt:{schemaVersion:'renderer-cost-report-v1',enforced:false,providerRequestSha256:manifest.providerRequestSha256,hardTimeoutSeconds:1800,note:'Execution cost is reported from Azure usage; it is not a spending gate.'}};},
    async markDispatched(){}
  };
}
const referencesGeneration=(record,claim)=>Object.values(record?.steps??{}).some(saved=>saved?.action?.input?.generationId?.toLowerCase()===claim?.generation?.id?.toLowerCase());
export function bindRendererClaimToParent(record,claim){
  const generation=claim?.generation;
  if(!generation||record.songId.toLowerCase()!==generation.songId.toLowerCase())throw budgetPause('renderer_parent_mismatch','rendering');
  const matches=Object.entries(record.steps??{}).filter(([,saved])=>saved.action?.input?.generationId?.toLowerCase()===generation.id.toLowerCase());
  if(matches.length!==1)throw budgetPause('renderer_generation_not_bound','rendering');
  const [stepId,saved]=matches[0],child=saved.action;
  if(saved.actionSha256!==hashJson(child)||saved.childActionId!==child.id||child.audioPlanParentId!==record.id||child.audioPlanStepId!==stepId||child.input.type!=='generation'||child.input.requestSha256!==generation.requestHash||child.input.body?.clientGenerationId?.toLowerCase()!==generation.id.toLowerCase()||child.input.body?.songId?.toLowerCase()!==generation.songId.toLowerCase()||!same(child.input.body?.request,generation.request)||!saved.reinterpretationResult?.materialSha256)throw budgetPause('renderer_child_binding_changed','rendering');
  return {stepId,childSha256:saved.actionSha256,materialSha256:saved.reinterpretationResult.materialSha256,sourcePlanSha256:hashJson({immutableSha256:record.immutableSha256,planSha256:record.planSha256,stepId,materialSha256:saved.reinterpretationResult.materialSha256})};
}
/** Actual paid seam. Durable financial reads and route receipts never grant replay. */
export async function executeBoundedRendererClaim(claim,{signal,onDispatch=()=>{},options={},dependencies={}}={}){
  const c=dependencies.config??configuredRendererJob();if(!c)fail('Bounded renderer unavailable.','RENDERER_JOB_UNCONFIGURED');
  const getContext=dependencies.context??configuredAggregateTaskContext;
  let context=null;try{context=await getContext(options);}catch{context=null;}
  // Only a legacy cost-bound task that actually owns this generation keeps its ledger.
  if(!context||!context.record.songId||context.record.songId.toLowerCase()!==claim.generation.songId.toLowerCase()||!referencesGeneration(context.record,claim))return executeUnboundRendererClaim(claim,c,{signal,onDispatch,dependencies});
  const {record,policy,ledger}=context,binding=bindRendererClaimToParent(record,claim);assertConfiguredRendererJobRoute({record,policy,config:c});
  const submitted=rendererRequest(claim.generation.id,claim.generation.request,'yue2-q4');
  if(submitted.submitted_request_sha256!==claim.generation.submittedRequestHash)fail('Renderer stored submitted request differs.');
  const body=JSON.stringify(submitted),requestId=stableUuid(`renderer-job-request:v1:${claim.attemptId}`),claimNonce=stableUuid(`renderer-job-claim:v1:${claim.attemptId}:${claim.generation.requestHash}`);
  const input={identity:{songId:claim.generation.songId.toLowerCase(),generationId:claim.generation.id.toLowerCase(),attemptId:claim.attemptId.toLowerCase(),requestId,sourcePlanSha256:binding.sourcePlanSha256},claimNonce,providerRequestBody:body};
  const owner=randomUUID(),financialIdentity={songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage:`renderer:${binding.stepId}`,attemptId:claim.attemptId,requestSha256:claim.generation.requestHash,wireRequestSha256:hashBytes(body)};
  async function recheck(){const current=await getContext(options);if(!current||hashJson(current.policy)!==hashJson(policy)||current.record.financialBudget?.bindingSha256!==record.financialBudget?.bindingSha256||!same(bindRendererClaimToParent(current.record,claim),binding))throw budgetPause('renderer_parent_changed','rendering');assertConfiguredRendererJobRoute({record:current.record,policy:current.policy,config:c});}
  const budget={
    async reserve({manifest,manifestSha256}){await recheck();if(manifest.providerRequestSha256!==financialIdentity.wireRequestSha256)fail('Renderer financial wire hash changed.');const carry=await (dependencies.carry??conservativeAggregateCarry)(policy,options);const admitted=await ledger.reserve({identity:financialIdentity,owner,maximumNanoUsd:policy.renderer.reservationNanoUsd,...carry});if(!admitted.allowed)throw budgetPause(admitted.budget?.reason??'renderer_allowance_unavailable','rendering',admitted.budget);return {capability:admitted.reservation,receipt:{schemaVersion:1,taskId:policy.taskId,policySha256:hashJson(policy),identity:financialIdentity,owner,reservationId:admitted.reservation.reservationId,maximumNanoUsd:policy.renderer.reservationNanoUsd,manifestSha256,allocationAccounting:'held_until_positive_allocation_and_other_service_settlement'}};},
    async markDispatched({reservation}){await recheck();const marked=await ledger.markDispatched({reservation:reservation.capability,owner,wireRequestSha256:financialIdentity.wireRequestSha256});if(!marked.dispatchAllowed)throw budgetPause(marked.budget?.reason??'renderer_dispatch_unconfirmed','rendering',marked.budget);}
  };
  const credential=dependencies.credential??azureCredential(),store=dependencies.store??createRendererJobStore({credential,storageAccount:c.storageAccount,storageContainer:c.storageContainer});
  const transport=(dependencies.transportFactory??createRendererJobTransport)(c,{store,credential,budget,...dependencies.fetchImpl?{fetchImpl:dependencies.fetchImpl}:{}});
  const provider=(dependencies.providerFactory??createRendererJobProvider)({transport});
  return provider.render(input,{signal,onDispatch});
}
/** Ordinary Song renders: same reviewed Job, manifest idempotency and cancellation,
 * identified by the immutable generation request rather than a cost task. */
async function executeUnboundRendererClaim(claim,c,{signal,onDispatch=()=>{},dependencies={}}={}){
  const submitted=rendererRequest(claim.generation.id,claim.generation.request,'yue2-q4');
  if(submitted.submitted_request_sha256!==claim.generation.submittedRequestHash)fail('Renderer stored submitted request differs.');
  const body=JSON.stringify(submitted),requestId=stableUuid(`renderer-job-request:v1:${claim.attemptId}`),claimNonce=stableUuid(`renderer-job-claim:v1:${claim.attemptId}:${claim.generation.requestHash}`);
  const sourcePlanSha256=hashJson({songId:claim.generation.songId.toLowerCase(),generationId:claim.generation.id.toLowerCase(),requestSha256:claim.generation.requestHash});
  const input={identity:{songId:claim.generation.songId.toLowerCase(),generationId:claim.generation.id.toLowerCase(),attemptId:claim.attemptId.toLowerCase(),requestId,sourcePlanSha256},claimNonce,providerRequestBody:body};
  const credential=dependencies.credential??azureCredential(),store=dependencies.store??createRendererJobStore({credential,storageAccount:c.storageAccount,storageContainer:c.storageContainer});
  const transport=(dependencies.transportFactory??createRendererJobTransport)(c,{store,credential,budget:reportingRendererBudget(),...dependencies.fetchImpl?{fetchImpl:dependencies.fetchImpl}:{}});
  const provider=(dependencies.providerFactory??createRendererJobProvider)({transport});
  return provider.render(input,{signal,onDispatch});
}
