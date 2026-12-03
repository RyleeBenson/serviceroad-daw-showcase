import {taskBoundAggregatePolicy,validateSourceDevelopmentBudgetRoute,assertSourceDevelopmentPricedStep} from './source-development-budget-policy.mjs';
import { HttpError, requireUuid, sha256Hex, stableJson } from './domain.mjs';
import { buildPhaseARequest, phaseAOutputBudget } from './phase-a-request-budget.mjs';
import { createAggregateStageBudgetLedger } from './aggregate-stage-budget-ledger.mjs';

const hash = value => sha256Hex(stableJson(value));
function sameUuid(left,right) {
  try {
    return typeof left==='string'&&typeof right==='string'&&left.length===36&&right.length===36
      &&requireUuid(left,'identity')===requireUuid(right,'identity');
  } catch { return false; }
}
const clone = value => structuredClone(value);
const digest = value => /^[a-f0-9]{64}$/.test(value ?? '');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const MODEL = 'gpt-6-luna', VERSION = '2026-09-22', SKU = 'GlobalStandard';
const ENDPOINT = 'https://<ai-resource>.services.ai.azure.com/openai/v1';
const DEPLOYMENT = 'serviceroad-coproducer-luna';
const MAX_INPUT = 922000;
const code = 'aggregate_budget_paused';
const invalid = message => { throw new TypeError(`Invalid aggregate stage budget policy: ${message}`); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const amount = (value, name) => { if (!integer(value)) invalid(`${name} must be exact nonnegative nanoUSD.`); return value; };
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function validateAggregateStageBudgetPolicy(value) {
  const taskBound=taskBoundAggregatePolicy(value);
  const keys=['schemaVersion','taskId','authorizationEvidenceSha256','ceilingNanoUsd','expiresAt','requestBinding','fixedCarry','sourceListener','primaryTranscription','composerRateCard','renderer'];
  if(taskBound)keys.push('authorizationMode','standingCostAccrual');
  if(value?.schemaVersion===3)keys.push('sourceDevelopment');
  if(!exact(value,keys)||(!taskBound&&value.schemaVersion!==1))invalid('use the complete server-owned version-1 or task-completion version-2 policy.');
  if(value?.schemaVersion===3)validateSourceDevelopmentBudgetRoute(value.sourceDevelopment,invalid);
  if(taskBound&&(value.authorizationMode!=='task_completion'||value.expiresAt!==null))invalid('version-2 authority ends with this exact task, not an arbitrary date.');
  requireUuid(value.taskId,'taskId');
  if (!digest(value.authorizationEvidenceSha256) || (!taskBound&&!time(value.expiresAt))) invalid('authorization evidence and an exact expiry are required.');
  if (amount(value.ceilingNanoUsd,'ceilingNanoUsd') < 1) invalid('the ceiling must be positive.');
  const b=value.requestBinding;
  if (!exact(b,['songId','requestSha256','ownerSubjectSha256']) || !digest(b.requestSha256) || !digest(b.ownerSubjectSha256)) invalid('bind the exact original request and authenticated owner.');
  requireUuid(b.songId,'songId');
  const carry=value.fixedCarry;
  if (!exact(carry,['nanoUsd','evidenceSha256','coveredThrough']) || !digest(carry.evidenceSha256) || !time(carry.coveredThrough) || (!taskBound&&Date.parse(carry.coveredThrough)<Date.parse(value.expiresAt))) invalid('fixed carry must include a conservative operating horizon through expiry.');
  amount(carry.nanoUsd,'fixedCarry.nanoUsd');
  const listener=value.sourceListener;
  if (!exact(listener,['policySha256','ceilingNanoUsd','sourceSlots','outputSlots','reservationNanoUsd','priorSettledNanoUsd']) || !digest(listener.policySha256)) invalid('pin the complete native source-listening policy.');
  for(const key of ['ceilingNanoUsd','sourceSlots','outputSlots','reservationNanoUsd','priorSettledNanoUsd'])amount(listener[key],`sourceListener.${key}`);
  if(listener.sourceSlots<1||listener.outputSlots<1||listener.sourceSlots+listener.outputSlots>16||listener.reservationNanoUsd<4939200000||BigInt(listener.priorSettledNanoUsd)+BigInt(listener.sourceSlots+listener.outputSlots)*BigInt(listener.reservationNanoUsd)>BigInt(listener.ceilingNanoUsd))invalid('the immutable native policy must cover both explicit source and output partitions.');
  const transcription=value.primaryTranscription;
  if (!exact(transcription,['sourceIdentitySha256','evidenceSha256','includedInFixedCarry']) || !digest(transcription.sourceIdentitySha256) || !digest(transcription.evidenceSha256) || transcription.includedInFixedCarry!==true) invalid('the exact primary transcription selection and its one-job reservation must be included in fixed carry.');
  const rate=value.composerRateCard;
  if (rate !== null) {
    if (!exact(rate,['evidenceSha256','model','modelVersion','sku','inputUpperNanoUsdPerToken','outputNanoUsdPerToken','headroomBasisPoints','verifiedAt','validThrough'])
      || !digest(rate.evidenceSha256) || rate.model!==MODEL || rate.modelVersion!==VERSION || rate.sku!==SKU
      || !time(rate.verifiedAt) || (taskBound?rate.validThrough!==null:!time(rate.validThrough)||Date.parse(rate.validThrough)<Date.parse(value.expiresAt))) invalid('use the reviewed model, GlobalStandard tariff and validity window.');
    for (const key of ['inputUpperNanoUsdPerToken','outputNanoUsdPerToken','headroomBasisPoints']) amount(rate[key],key);
    // Reviewed Microsoft long-context rates: max(input/cache-read/cache-write)
    // is $0.25/M; output includes reasoning and is $0.75/M. Never use a cheaper
    // short-context estimate or silently remove the approved 20% headroom.
    if(rate.inputUpperNanoUsdPerToken<250 || rate.outputNanoUsdPerToken<750 || rate.headroomBasisPoints<2000) invalid('the conservative tariff or accounting headroom was weakened.');
  }
  const renderer=value.renderer;
  if(renderer!==null){
    if(!exact(renderer,['protocol','jobResourceId','engineImageDigest','imageDigest','runtimeCommit','executionTemplateSha256','sharedJobReadbackSha256','hardTimeoutSeconds','retentionSeconds','reservationNanoUsd','rateEvidenceSha256','allocationTailAllowanceSeconds','allocationTailAccepted'])
      ||renderer.protocol!=='service-road-yue2-job-v1'||!/^\/subscriptions\/a4211249-b721-479a-be91-2df04ba5dfe8\/resourceGroups\/<resource-group>\/providers\/Microsoft\.App\/jobs\/[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(renderer.jobResourceId??'')
      ||!/^sha256:[a-f0-9]{64}$/.test(renderer.engineImageDigest??'')||!/^sha256:[a-f0-9]{64}$/.test(renderer.imageDigest??'')||!/^[a-f0-9]{40}$/.test(renderer.runtimeCommit??'')
      ||!['executionTemplateSha256','sharedJobReadbackSha256','rateEvidenceSha256'].every(key=>digest(renderer[key]))||renderer.hardTimeoutSeconds!==1800||renderer.retentionSeconds!==75
      ||!integer(renderer.reservationNanoUsd)||renderer.reservationNanoUsd<1||!integer(renderer.allocationTailAllowanceSeconds)||renderer.allocationTailAccepted!==true)invalid('the renderer requires its reviewed immutable Job route and explicit runtime/allocation accounting qualification.');
  }
  if(taskBound){
    const accrual=value.standingCostAccrual;
    if(!exact(accrual,['from','upperNanoUsdPerSecond','inFlightAllowanceSeconds','evidenceSha256'])||!time(accrual.from)||Date.parse(accrual.from)!==Date.parse(carry.coveredThrough)
      ||!integer(accrual.upperNanoUsdPerSecond)||accrual.upperNanoUsdPerSecond<1||!digest(accrual.evidenceSha256)
      ||!integer(accrual.inFlightAllowanceSeconds)||accrual.inFlightAllowanceSeconds<Math.max(1200,renderer?renderer.hardTimeoutSeconds+renderer.allocationTailAllowanceSeconds:0,value.sourceDevelopment?value.sourceDevelopment.hardJobTimeoutSeconds+value.sourceDevelopment.allocationTailAllowanceSeconds:0))invalid('task-bound accounting needs an evidenced continuing rate and one rolling reserve covering the bounded operation plus its qualified allocation tail.');
  }
  if(BigInt(carry.nanoUsd)+BigInt(listener.priorSettledNanoUsd)+BigInt(listener.sourceSlots)*BigInt(listener.reservationNanoUsd)>BigInt(value.ceilingNanoUsd)) invalid('fixed carry plus all source slots exceeds the aggregate ceiling.');
  return Object.freeze(clone(value));
}

export function aggregateStageBudgetConfiguration(env=process.env) {
  const required=env.CONTROL_AGGREGATE_STAGE_BUDGET_REQUIRED;
  if(required!==undefined && !['true','false'].includes(required)) invalid('the required flag must be exactly true or false.');
  const raw=env.CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON;
  if(!raw) return {required:required==='true',policy:null};
  if(typeof raw!=='string'||Buffer.byteLength(raw)>16384) invalid('configuration exceeds its bounded server envelope.');
  return {required:required==='true',policy:validateAggregateStageBudgetPolicy(JSON.parse(raw))};
}

/** Expiry exception only. Durable parent/stage admission still owns permission to send. */
export function hasTaskBoundNativeAuthorization(nativePolicy,options={}) {
  try {
    const configured=aggregateStageBudgetConfiguration(options.aggregateBudgetEnv??process.env),policy=configured.policy;
    if(!configured.required||!taskBoundAggregatePolicy(policy)||policy.authorizationMode!=='task_completion'||policy.expiresAt!==null)return false;
    if(Object.hasOwn(options,'nativeSongId')&&!sameUuid(options.nativeSongId,policy.requestBinding.songId))return false;
    const pinned=policy.sourceListener;
    return !!nativePolicy&&hash(nativePolicy)===pinned.policySha256&&nativePolicy.ceilingNanoUsd===pinned.ceilingNanoUsd
      &&nativePolicy.maximumRequests===pinned.sourceSlots+pinned.outputSlots&&nativePolicy.reservationNanoUsd===pinned.reservationNanoUsd&&nativePolicy.priorSettledNanoUsd===pinned.priorSettledNanoUsd;
  } catch { return false; }
}

export function budgetPause(reason, stage, budget=null) {
  const message=reason==='renderer_bound_unavailable'
    ? 'The written music is saved. Rendering is paused because its enforceable cost bound is not yet verified; no music render was started.'
    : reason==='unpriced_operation'
      ? 'This requested musical step is saved but paused until its cost can be bounded within the same approved task budget. Nothing was shortened or substituted.'
      : 'This request is saved at its financial checkpoint. The next stage cannot yet be certified within the approved task budget; no new provider request was sent.';
  return new HttpError(503,code,message,{aggregateBudget:{reason,stage,...(budget?clone(budget):{})}});
}

/** New requests are not bound to a cost policy: cost is reported, never admitted per
 * request. Only an explicit legacy opt-in (CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW=true)
 * restores binding; records already bound keep validating against their own binding. */
export function aggregateBudgetBinding(action,immutable,env=process.env) {
  if(env.CONTROL_AGGREGATE_STAGE_BUDGET_BIND_NEW!=='true')return null;
  let configured;
  try{configured=aggregateStageBudgetConfiguration(env);}catch{throw budgetPause('policy_invalid','admission');}
  const policy=configured.policy;
  if(!policy){if(configured.required)throw budgetPause('policy_unavailable','admission');return null;}
  if(action.songId.toLowerCase()!==policy.requestBinding.songId.toLowerCase())return null;
  const requestSha256=hash(immutable.request),subject=immutable.executionIdentity?.subject;
  if(requestSha256!==policy.requestBinding.requestSha256 || typeof subject!=='string' || sha256Hex(subject)!==policy.requestBinding.ownerSubjectSha256)throw budgetPause('request_not_covered','admission');
  const body={schemaVersion:1,taskId:policy.taskId,policy:clone(policy),policySha256:hash(policy),requestSha256,immutableSha256:hash(immutable)};
  return {...body,bindingSha256:hash(body)};
}

export function assertAggregateBudgetBinding(record) {
  const binding=record.financialBudget;if(!binding)return;
  const {bindingSha256,...body}=binding;
  if(binding.schemaVersion!==1 || bindingSha256!==hash(body) || hash(binding.policy)!==binding.policySha256
    || binding.immutableSha256!==record.immutableSha256 || binding.requestSha256!==hash(record.immutable.request)
    || binding.taskId!==binding.policy.taskId || binding.policy.requestBinding.songId.toLowerCase()!==record.songId.toLowerCase()
    ||binding.requestSha256!==binding.policy.requestBinding.requestSha256||typeof record.immutable.executionIdentity?.subject!=='string'||sha256Hex(record.immutable.executionIdentity.subject)!==binding.policy.requestBinding.ownerSubjectSha256)throw budgetPause('binding_changed','integrity');
  validateAggregateStageBudgetPolicy(binding.policy);
  if(record.financialStageBindings&&(record.financialStageBindingsSha256!==hash(record.financialStageBindings)||record.financialStageBindings.primaryTranscription?.sourceIdentitySha256!==binding.policy.primaryTranscription.sourceIdentitySha256))throw budgetPause('stage_binding_changed','integrity');
}

export async function ensureAggregateBudgetBinding(action,record,store,options={}) {
  if(record.financialBudget){assertAggregateBudgetBinding(record);return record;}
  const binding=aggregateBudgetBinding(action,record.immutable,options.aggregateBudgetEnv??process.env);
  if(!binding)return record;
  return store.update(action,value=>{if(value.financialBudget){assertAggregateBudgetBinding(value);return false;}value.financialBudget=clone(binding);});
}

function activePolicy(record,options={},settlementOnly=false) {
  if(!record.financialBudget)return null;
  assertAggregateBudgetBinding(record);
  if(settlementOnly)return record.financialBudget.policy;
  let configured;try{configured=aggregateStageBudgetConfiguration(options.aggregateBudgetEnv??process.env);}catch{throw budgetPause('policy_invalid','admission');}
  const current=configured.policy;
  if(!current||hash(current)!==record.financialBudget.policySha256)throw budgetPause('policy_missing_or_changed','admission');
  if(taskBoundAggregatePolicy(current)){
    if(!configured.required)throw budgetPause('task_authorization_not_required','admission');
    assertTaskBoundParentActive(record);
  }else if(Date.parse(current.expiresAt)<=(options.aggregateBudgetNow??Date.now)())throw budgetPause('operating_horizon_expired','admission');
  return current;
}

function assertTaskBoundParentActive(record) {
  if(record.version!==1||record.kind!=='audio_plan'||!sameUuid(record.id,record.action?.id)||!sameUuid(record.songId,record.action?.songId)
    ||record.immutableSha256!==hash(record.immutable)||record.actionSha256!==hash(record.action)||record.plan&&record.planSha256!==hash(record.plan))throw budgetPause('parent_binding_unavailable','admission');
  // Match the worker's completed-step predicate, including its pre-terminal-CAS state.
  const allSaved=Boolean(record.plan?.steps.length&&record.checkpoint&&!record.pendingPublication&&!record.pendingKeep&&!record.error
    &&record.plan.steps.every(step=>{const saved=record.steps?.[step.id];return saved&&['draft_saved','kept'].includes(saved.status)
      &&(!saved.output||saved.selection||saved.acceptance)&&(step.operation.kind!=='arrange_recording'||saved.arrangementResult);}));
  if(!['admitted','planning','generating_step','saving_step','awaiting_choice','step_ready'].includes(record.phase)||record.error||record.cancelRequested||record.pendingKeep||allSaved)throw budgetPause('task_not_active','admission');
}

export function aggregateStandingCostAccrual(policy,options={}) {
  if(!taskBoundAggregatePolicy(policy))return null;
  const accrual=policy.standingCostAccrual,now=Number((options.aggregateBudgetNow??Date.now)()),from=Date.parse(accrual.from);
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(from))throw budgetPause('accounting_clock_invalid','accounting');
  const elapsedMs=BigInt(Math.max(0,now-from)),coveredMs=BigInt(Math.max(0,now-from))+BigInt(accrual.inFlightAllowanceSeconds)*1000n;
  // One rolling allowance, not a new per-stage charge. It also survives an unknown outcome.
  const rate=BigInt(accrual.upperNanoUsdPerSecond),elapsed=(elapsedMs*rate+999n)/1000n,total=(coveredMs*rate+999n)/1000n;
  if(total>BigInt(Number.MAX_SAFE_INTEGER))throw budgetPause('external_carry_exceeds_budget','accounting');
  return {from:accrual.from,observedAt:new Date(now).toISOString(),elapsedNanoUsd:Number(elapsed),inFlightAllowanceNanoUsd:Number(total-elapsed),nanoUsd:Number(total),upperNanoUsdPerSecond:accrual.upperNanoUsdPerSecond,inFlightAllowanceSeconds:accrual.inFlightAllowanceSeconds,evidenceSha256:accrual.evidenceSha256};
}

export function assertAggregatePricedOperation(record,step,options={}) {
  const policy=activePolicy(record,options);if(!policy)return;
  if(step.operation.kind==='arrange_recording')return;
  if(step.operation.kind==='source_developed_recording'){assertSourceDevelopmentPricedStep(record,step,policy,(reason,stage)=>{throw budgetPause(reason,stage);});return;}
  if(step.operation.kind!=='reinterpret_recording')throw budgetPause('unpriced_operation',step.id);
  const primary=step.operation.semanticSourceUses?.find(use=>use.transcription==='required');
  if(!primary || hash(primary.binding?.sourceIdentity??null)!==policy.primaryTranscription.sourceIdentitySha256)throw budgetPause('transcription_source_not_covered',step.id);
}

export async function assertAggregateRendererCheckpoint(record,step,options={}) {
  const policy=activePolicy(record,options);if(!policy)return null;
  if(!policy.renderer)throw budgetPause('renderer_bound_unavailable',step.id);
  let guard=options.aggregateRendererBudgetGuard;
  if(!guard){try{guard=(await import('./renderer-job-config.mjs')).assertConfiguredRendererJobRoute;}catch{throw budgetPause('renderer_bound_unavailable',step.id);}}
  const receipt=await guard({record,step,policy});
  if(!receipt||receipt.qualified!==true||receipt.protocol!==policy.renderer.protocol||receipt.executionTemplateSha256!==policy.renderer.executionTemplateSha256)throw budgetPause('renderer_bound_unavailable',step.id);
  const {ledger}=await aggregateFinancialContext(record,options),state=await ledger.read(),carry=await conservativeAggregateCarry(policy,options);
  const available=BigInt(policy.ceilingNanoUsd)-BigInt(state.budget.settledNanoUsd)-BigInt(state.budget.heldNanoUsd)-BigInt(carry.externalCarryNanoUsd);
  if(state.budget.reason==='safety_fuse_open'||available<BigInt(policy.renderer.reservationNanoUsd))throw budgetPause('renderer_allowance_unavailable',step.id,state.budget);
  // Route/capacity preflight only. The actual renderer worker must separately
  // acquire a fresh one-use shared-ledger reservation at its ARM Start seam.
  return {...receipt,financialDispatchAllowed:false};
}

let configuredStorage;
async function productionLedgerStorage(options) {
  if(options.aggregateBudgetStorage)return options.aggregateBudgetStorage;
  if(configuredStorage)return configuredStorage;
  const [{config},{azureCredential},{createProductionStageStore}]=await Promise.all([import('./config.mjs'),import('./azure-credential.mjs'),import('./production-stage-store.mjs')]);
  const path=await import('node:path');
  configuredStorage=createProductionStageStore({production:config.production,namespace:'aggregate-financial-stages',rootDirectory:path.resolve(process.env.CONTROL_AGGREGATE_BUDGET_SPOOL??'work/aggregate-budget'),storageAccount:config.storageAccount,storageContainer:config.storageContainer,credential:azureCredential()});
  return configuredStorage;
}

export async function conservativeAggregateCarry(policy,options={}) {
  let listenerPolicy,read;
  if(options.aggregateListenerLedger){({policy:listenerPolicy,read}=options.aggregateListenerLedger);}
  else {
    const [{config},{createCompositionEvidenceStore},{createGeneralAudioPerceptionBudget}]=await Promise.all([import('./config.mjs'),import('./composition-evidence-store.mjs'),import('./audio-perception-general-policy.mjs')]);
    listenerPolicy=config.audioPerceptionGeneralPolicy;
    if(!listenerPolicy)throw budgetPause('source_policy_unavailable','accounting');
    read=createGeneralAudioPerceptionBudget({policy:listenerPolicy,store:createCompositionEvidenceStore({namespace:'perception-provider-evidence',historicalReader:null,production:config.production})}).read;
  }
  if(hash(listenerPolicy)!==policy.sourceListener.policySha256 || listenerPolicy.ceilingNanoUsd!==policy.sourceListener.ceilingNanoUsd || listenerPolicy.maximumRequests!==policy.sourceListener.sourceSlots+policy.sourceListener.outputSlots || listenerPolicy.reservationNanoUsd!==policy.sourceListener.reservationNanoUsd || listenerPolicy.priorSettledNanoUsd!==policy.sourceListener.priorSettledNanoUsd)throw budgetPause('source_policy_changed','accounting');
  const native=await read();
  if(!Array.isArray(native.slots)||native.slots.length!==listenerPolicy.maximumRequests)throw budgetPause('source_ledger_incomplete','accounting');
  const {nativeAudioUsageConsistent}=await import('./audio-perception-usage.mjs');
  let listener=BigInt(listenerPolicy.priorSettledNanoUsd);
  const evidence=[];
  for(let index=0;index<policy.sourceListener.sourceSlots;index++) {
    const {reservation,settlement}=native.slots[index];let charge=listenerPolicy.reservationNanoUsd;
    if(reservation && (reservation.policyHash!==hash(listenerPolicy)||hash(reservation.policy)!==hash(listenerPolicy)||reservation.slot!==index||reservation.reservationNanoUsd!==listenerPolicy.reservationNanoUsd))throw budgetPause('source_reservation_changed','accounting');
    if(settlement) {
      if(!reservation||settlement.reservationHash!==hash(reservation)||settlement.usageHash!==hash(settlement.usage)||!integer(settlement.conservativeNanoUsd)||settlement.conservativeNanoUsd>listenerPolicy.reservationNanoUsd)throw budgetPause('source_settlement_changed','accounting');
      const expected=Math.ceil((Number(settlement.usage?.prompt_tokens)*32000+Number(settlement.usage?.completion_tokens)*10000)*1.2);
      if(settlement.accounting==='conservative_usage_including_20_percent_headroom' && nativeAudioUsageConsistent(settlement.usage,listenerPolicy)
        && settlement.rateCard?.inputNanoUsdPerToken===32000 && settlement.rateCard?.outputNanoUsdPerToken===10000 && settlement.rateCard?.headroomPercent===20 && expected===settlement.conservativeNanoUsd)charge=settlement.conservativeNanoUsd;
      // Unknown/nonqualifying settlements retain the entire original slot.
    }
    listener+=BigInt(charge);evidence.push({index,reservationSha256:reservation?hash(reservation):null,settlementSha256:settlement?hash(settlement):null,chargedOrReservedNanoUsd:charge});
  }
  // Output slots are not part of the source placeholder. Every occupied output
  // slot must have its exact shared-ledger hold before it may be excluded here.
  let outputLedger;
  for(let index=policy.sourceListener.sourceSlots;index<native.slots.length;index++) {
    const reservation=native.slots[index].reservation;if(!reservation)continue;
    const receipt=reservation.financialReservation;
    if(!receipt)throw budgetPause('output_reservation_unaccounted','accounting');
    const {receiptSha256,...body}=receipt;
    if(receiptSha256!==hash(body)||receipt.taskId!==policy.taskId||receipt.policySha256!==hash(policy)||receipt.kind!=='output'||receipt.maximumNanoUsd!==policy.sourceListener.reservationNanoUsd
      ||!sameUuid(receipt.identity?.songId,reservation.songId)||receipt.identity?.attemptId!==reservation.attemptId||receipt.identity?.wireRequestSha256!==reservation.requestHash||reservation.policyHash!==hash(listenerPolicy)||reservation.slot!==index)throw budgetPause('output_reservation_changed','accounting');
    outputLedger??=await aggregateLedgerForPolicy(policy,options);
    const retained=await outputLedger.readReservation(receipt.identity);
    if(!retained.reservation||retained.reservation.owner!==receipt.owner||retained.reservation.maximumNanoUsd!==receipt.maximumNanoUsd)throw budgetPause('output_reservation_unaccounted','accounting');
  }
  if(listener>BigInt(policy.sourceListener.ceilingNanoUsd))throw budgetPause('source_ledger_exceeds_policy','accounting');
  const standingCostAccrual=aggregateStandingCostAccrual(policy,options),total=BigInt(policy.fixedCarry.nanoUsd)+listener+BigInt(standingCostAccrual?.nanoUsd??0);
  if(total>BigInt(Number.MAX_SAFE_INTEGER))throw budgetPause('external_carry_exceeds_budget','accounting');
  const externalCarryNanoUsd=Number(total);
  return {externalCarryNanoUsd,evidenceSha256:hash({fixedCarry:policy.fixedCarry,listenerPolicySha256:hash(listenerPolicy),slots:evidence,...(standingCostAccrual?{standingCostAccrual}:{})})};
}

export function conservativeComposerNanoUsd(inputTokens,outputTokens,rate) {
  if(!integer(inputTokens)||!integer(outputTokens))throw new TypeError('Provider token counts must be exact nonnegative integers.');
  const numerator=(BigInt(inputTokens)*BigInt(rate.inputUpperNanoUsdPerToken)+BigInt(outputTokens)*BigInt(rate.outputNanoUsdPerToken))*(10000n+BigInt(rate.headroomBasisPoints));
  const result=(numerator+9999n)/10000n;
  if(result>BigInt(Number.MAX_SAFE_INTEGER))throw new TypeError('Provider cost overflow.');
  return Number(result);
}

export async function aggregateLedgerForPolicy(policy,options={}) {
  const taskBound=taskBoundAggregatePolicy(policy);
  const assertCurrentParent=async identity=>{
    const readParent=options.aggregateReadParent??(async binding=>(await import('./audio-plan-store.mjs')).configuredAudioPlanStore().find(binding.songId,binding.actionId));
    const current=await readParent(identity);
    if(!current||!sameUuid(current.id,identity.actionId)||!sameUuid(current.songId,identity.songId)||current.immutableSha256!==identity.immutableSha256||current.financialBudget?.policySha256!==hash(policy))throw budgetPause('parent_binding_unavailable','admission');
    activePolicy(current,options);
    return true;
  };
  return createAggregateStageBudgetLedger({storage:await productionLedgerStorage(options),policy:{version:taskBound?'aggregate-stage-budget-ledger-v2':'aggregate-stage-budget-ledger-v1',taskId:policy.taskId,ceilingNanoUsd:policy.ceilingNanoUsd,expiresAt:policy.expiresAt,policySha256:hash(policy),scopeSha256:hash(policy.requestBinding),maximumExternalCarryNanoUsd:maximumAggregateCarry(policy),...(taskBound?{authorizationMode:'task_completion'}:{})},now:options.aggregateBudgetNow??Date.now,
    ...(taskBound?{assertCurrentParent,refreshExternalCarry:()=>conservativeAggregateCarry(policy,options)}:{})});
}
export async function aggregateFinancialContext(record,options={},settlementOnly=false) {
  const policy=activePolicy(record,options,settlementOnly);if(!policy)return null;
  return {policy,ledger:await aggregateLedgerForPolicy(policy,options)};
}


export function maximumAggregateCarry(policy) {
  if(taskBoundAggregatePolicy(policy))return policy.ceilingNanoUsd;
  return Number(BigInt(policy.fixedCarry.nanoUsd)+BigInt(policy.sourceListener.priorSettledNanoUsd)+BigInt(policy.sourceListener.sourceSlots)*BigInt(policy.sourceListener.reservationNanoUsd));
}
export async function configuredAggregateTaskContext(options={},settlementOnly=false) {
  let configured;try{configured=aggregateStageBudgetConfiguration(options.aggregateBudgetEnv??process.env);}catch{throw budgetPause('policy_invalid','admission');}
  const policy=configured.policy;
  if(!policy){if(configured.required)throw budgetPause('policy_unavailable','admission');return null;}
  const ledger=await aggregateLedgerForPolicy(policy,options);
  const state=await ledger.read();
  if(!state.binding)throw budgetPause('parent_not_bound','admission');
  const readParent=options.aggregateReadParent??(async binding=>(await import('./audio-plan-store.mjs')).configuredAudioPlanStore().find(binding.songId,binding.actionId));
  const record=await readParent(state.binding);
  if(!record||!sameUuid(record.id,state.binding.actionId)||!sameUuid(record.songId,state.binding.songId)||record.immutableSha256!==state.binding.immutableSha256)throw budgetPause('parent_binding_unavailable','admission');
  activePolicy(record,options,settlementOnly);
  return {policy,ledger,record};
}
export function assertAggregateSourcePreflight(record,uncachedCount,options={}) {
  const policy=activePolicy(record,options);if(!policy)return;
  if(!integer(uncachedCount)||uncachedCount>policy.sourceListener.sourceSlots)throw budgetPause('complete_source_allowance_exceeded','source_listening');
}
export async function ensureAggregatePricedOperation(action,record,step,store,options={}) {
  assertAggregatePricedOperation(record,step,options);
  if(!record.financialBudget||step.operation.kind!=='reinterpret_recording')return record;
  const pinned=record.financialStageBindings?.primaryTranscription;
  if(pinned&&pinned.stepId!==step.id)throw budgetPause('additional_transcription_not_covered',step.id);
  if(pinned)return record;
  return store.update(action,value=>{
    const existing=value.financialStageBindings?.primaryTranscription;
    if(existing){if(existing.stepId!==step.id)throw budgetPause('additional_transcription_not_covered',step.id);return false;}
    value.financialStageBindings={primaryTranscription:{stepId:step.id,sourceIdentitySha256:value.financialBudget.policy.primaryTranscription.sourceIdentitySha256}};
    value.financialStageBindingsSha256=hash(value.financialStageBindings);
  });
}

export async function prepareAggregateComposerStage({record,stage,request,attemptId,owner},options={}) {
  const context=await aggregateFinancialContext(record,options);if(!context)return null;
  const {policy,ledger}=context,rate=policy.composerRateCard;
  if(!rate)throw budgetPause('composer_tariff_unverified',stage);
  const maxOutputTokens=phaseAOutputBudget(request.outputBudgetProfile??null);
  const wire=buildPhaseARequest({...request,maxOutputTokens,reasoningEffort:'max',stream:request.stream??true,content:request.content??null},DEPLOYMENT);
  const identity={songId:record.songId,actionId:record.id,immutableSha256:record.immutableSha256,stage,attemptId,requestSha256:hash(request),wireRequestSha256:hash(wire)};
  const maximumNanoUsd=conservativeComposerNanoUsd(MAX_INPUT,maxOutputTokens,rate),carry=await conservativeAggregateCarry(policy,options);
  const admitted=await ledger.reserve({identity,owner,maximumNanoUsd,...carry});
  if(!admitted.allowed)throw budgetPause(admitted.budget?.reason??'insufficient_headroom',stage,admitted.budget);
  const receipt={schemaVersion:1,taskId:policy.taskId,policySha256:hash(policy),identity,owner,maximumNanoUsd,maxOutputTokens};
  receipt.receiptSha256=hash(receipt);
  return {receipt,
    async beforeDispatch(observed) {
      activePolicy(record,options);
      const verified=observed?.deploymentVerification;
      if(observed?.endpoint!==ENDPOINT||observed?.deployment!==DEPLOYMENT||observed?.requestSha256!==identity.wireRequestSha256||hash(observed?.request??null)!==identity.wireRequestSha256
        ||verified?.model!==rate.model||verified?.version!==rate.modelVersion||verified?.sku?.name!==rate.sku||!Number.isFinite(verified.checkedAt)||verified.checkedAt>(options.aggregateBudgetNow??Date.now)()||(options.aggregateBudgetNow??Date.now)()-verified.checkedAt>300000)throw budgetPause('composer_deployment_tariff_mismatch',stage);
      const marked=await ledger.markDispatched({reservation:admitted.reservation,owner,wireRequestSha256:identity.wireRequestSha256});
      if(!marked.dispatchAllowed)throw budgetPause(marked.budget?.reason??'reservation_dispatch_unconfirmed',stage,marked.budget);
    },
    async settle(completion){return settleAggregateComposerCompletion({record,receipt,completion},options);}
  };
}

export async function settleAggregateComposerCompletion({record,receipt,completion},options={}) {
  if(!receipt)return null;
  const {receiptSha256,...body}=receipt;
  if(receiptSha256!==hash(body)||receipt.policySha256!==record.financialBudget?.policySha256||receipt.identity.immutableSha256!==record.immutableSha256)throw budgetPause('reservation_binding_changed',receipt.identity?.stage??'accounting');
  const context=await aggregateFinancialContext(record,options,true);if(!context)throw budgetPause('policy_unavailable',receipt.identity.stage);
  const {policy,ledger}=context,evidence=completion?.evidence,usage=evidence?.usage;
  const retained=await ledger.readReservation(receipt.identity);
  if(!retained.reservation)throw budgetPause('reservation_missing',receipt.identity.stage);
  const matching=evidence?.status==='completed'&&evidence.outcome!=='unknown'&&evidence.requestSha256===receipt.identity.wireRequestSha256
    &&evidence.requestedModel===policy.composerRateCard?.model&&[policy.composerRateCard?.model,`${policy.composerRateCard?.model}-${policy.composerRateCard?.modelVersion}`].includes(evidence.resolvedModel)
    &&evidence.resolvedModelVersion===policy.composerRateCard?.modelVersion&&evidence.deploymentSku?.name===policy.composerRateCard?.sku
    &&evidence.deployment===DEPLOYMENT&&evidence.maxOutputTokens===receipt.maxOutputTokens&&Number.isFinite(Date.parse(evidence.dispatchedAt));
  if(!matching||!integer(usage?.input_tokens)||!integer(usage?.output_tokens)||!integer(usage?.total_tokens)||usage.total_tokens!==usage.input_tokens+usage.output_tokens)return {held:true,reason:'usage_unconfirmed'};
  const settledNanoUsd=conservativeComposerNanoUsd(usage.input_tokens,usage.output_tokens,policy.composerRateCard);
  if(usage.input_tokens>MAX_INPUT || usage.output_tokens>receipt.maxOutputTokens) {
    return ledger.settle({reservation:retained.reservation,owner:receipt.owner,settledNanoUsd:Math.max(settledNanoUsd,receipt.maximumNanoUsd+1),evidenceSha256:hash({completion,accounting:'provider_token_envelope_violated'})});
  }
  // The ledger's durable overrun fuse retains the full hold and prevents any
  // further admission when provider usage violates the reserved envelope.
  return ledger.settle({reservation:retained.reservation,owner:receipt.owner,settledNanoUsd,evidenceSha256:hash({completion,accounting:'conservative_total_token_upper_bound_with_headroom',rateEvidenceSha256:policy.composerRateCard.evidenceSha256})});
}
