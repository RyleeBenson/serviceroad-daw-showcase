import { prepareAggregateNativeListening, settleAggregateNativeListening } from './aggregate-native-budget.mjs';
import { hasTaskBoundNativeAuthorization } from './aggregate-stage-budget.mjs';
import { randomUUID } from 'node:crypto';
import { HttpError, sha256Hex, stableJson, stableUuid, requireUuid } from './domain.mjs';
import { nativeAudioUsageConsistent } from './audio-perception-usage.mjs';
import { sourceAnalysisCoverage, sourceAnalysisCacheKey } from './source-selection-manifest.mjs';

const hash=value=>sha256Hex(stableJson(value));
const invalid=message=>{throw new TypeError(`Invalid general listening policy: ${message}`);};
const blocked=(code,message,details)=>{throw new HttpError(409,code,message,details);};
const fields=['schemaVersion','id','authorizationId','authorizationEvidenceSha256','expiresAt','maxWindowSeconds','maxWindowsPerAttempt','maximumRequests','ceilingNanoUsd','priorSettledNanoUsd','reservationNanoUsd'];

/** Configuration is a server-owned execution envelope, never owner authorization
 * by itself. No default general policy or spend allowance is manufactured. */
export function validateGeneralAudioPerceptionPolicy(value,provider){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(value,key)))invalid('complete versioned server configuration is required.');
 if(value.schemaVersion!==1)invalid('schemaVersion must be 1.');
 for(const key of ['id','authorizationId'])if(typeof value[key]!=='string'||!value[key].trim()||value[key].length>160||/[\u0000-\u001f]/.test(value[key])||value[key]===provider[key])invalid(`${key} must identify a distinct bounded authorization.`);
 if(!/^[a-f0-9]{64}$/.test(value.authorizationEvidenceSha256??'')||typeof value.expiresAt!=='string'||!Number.isFinite(Date.parse(value.expiresAt)))invalid('an authority evidence hash and expiry are required.');
 if(!Number.isSafeInteger(value.maxWindowSeconds)||value.maxWindowSeconds<1||value.maxWindowSeconds>120||value.maxWindowsPerAttempt!==1)invalid('this adapter consumes one explicit window of at most 120 seconds per request.');
 if(!Number.isSafeInteger(value.maximumRequests)||value.maximumRequests<1||value.maximumRequests>16)invalid('maximumRequests must be 1–16 immutable slots.');
 for(const key of ['ceilingNanoUsd','priorSettledNanoUsd','reservationNanoUsd'])if(!Number.isSafeInteger(value[key])||value[key]<(key==='priorSettledNanoUsd'?0:1))invalid(`${key} must be an explicit nonnegative exact amount.`);
 const worstCase=Math.ceil((provider.contextTokens*32000+provider.maximumOutputTokens*10000)*1.2);
 if(value.reservationNanoUsd<worstCase)invalid('each reservation must cover the pinned maximum token envelope and accounting headroom.');
 if(BigInt(value.priorSettledNanoUsd)+BigInt(value.maximumRequests)*BigInt(value.reservationNanoUsd)>BigInt(value.ceilingNanoUsd))invalid('maximum requests exceed the configured total ceiling.');
 return Object.freeze({...structuredClone(value),mode:'general_sources_v1',azureClientId:provider.azureClientId,endpoint:provider.endpoint,deployment:provider.deployment,modelVersion:provider.modelVersion,maximumOutputTokens:provider.maximumOutputTokens,contextTokens:provider.contextTokens,timeoutMs:provider.timeoutMs});
}

/** This is only a preparation/expiry check. Task-bound dispatch still requires
 * the exact retained parent and one-use aggregate/native ledger capabilities.
 * Never rewrite the native policy: its hash also binds occupied slots/cache. */
export function isGeneralAudioPerceptionAuthorizationCurrent(policy,{now=Date.now(),aggregateBudgetOptions={},songId}={}){
 return Date.parse(policy.expiresAt)>now || hasTaskBoundNativeAuthorization(policy,{...aggregateBudgetOptions,nativeSongId:songId});
}

export function assertGeneralAudioPerceptionWindow(input,policy,{now=Date.now(),aggregateBudgetOptions={}}={}){
 if(policy.mode!=='general_sources_v1'||!isGeneralAudioPerceptionAuthorizationCurrent(policy,{now,aggregateBudgetOptions,songId:input.receipt?.source?.songId}))blocked('audio_perception_authorization_expired','The bounded general listening authorization expired. Retained evidence remains available.');
 const receipt=input.receipt,{source,decoded,prepared}=receipt;
 const start=Number(source.selectedSamples.startSample),end=Number(source.selectedSamples.endSample),frames=Number(decoded.sampleCount);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||!Number.isSafeInteger(frames)||end>frames||source.sampleRateHz!==decoded.sampleRateHz||decoded.sampleRateHz!==prepared.sampleRateHz||decoded.channels!==prepared.channels||![1,2].includes(decoded.channels)||decoded.sampleRateHz<8000||decoded.sampleRateHz>48000||(end-start)>policy.maxWindowSeconds*decoded.sampleRateHz)blocked('audio_perception_outside_general_bounds','Select one owned mono/stereo 8–48 kHz window within the configured duration. Original audio remains unchanged.');
 return true;
}

export function generalAudioAnalysisContract(input,policy,{promptContractSha256,runtimeSha256,aggregateBudgetOptions={}}){
 assertGeneralAudioPerceptionWindow(input,policy,{aggregateBudgetOptions});
 const receipt=input.receipt,{source,decoded,prepared}=receipt,start=Number(source.selectedSamples.startSample),end=Number(source.selectedSamples.endSample);
 const selection={id:receipt.sourceReferenceId,asset:{assetId:source.originalAssetId,sha256:source.originalSha256,decoded:{frameCount:Number(decoded.sampleCount),sampleRateHz:decoded.sampleRateHz,channels:decoded.channels}},range:{startFrame:start,endFrame:end},preparation:{policy:'native-pcm16-preserve-rate-channels-v1',version:receipt.tool.version},intendedRole:null,requestedPreservation:'original_asset',disposition:{kind:'use',purpose:'reference',reason:'Fallible native audio observations; no musical role assumed.'}};
 const windows=[{sourceStartFrame:start,sourceEndFrame:end,preparedSampleRateHz:prepared.sampleRateHz,preparedFrameCount:Number(prepared.sampleCount),preparedSha256:prepared.sha256,edgeUncertaintyFrames:0}];
 const coverage=sourceAnalysisCoverage(selection,windows);
 return {schemaVersion:1,cacheKey:sourceAnalysisCacheKey(selection,{windows,promptContractSha256,provider:'azure-openai',model:`${policy.deployment}:${policy.modelVersion}`,runtimeSha256}),
  selection,coverage:{...coverage,edgeUncertainty:'provider_estimates_unqualified',originalUnanalyzedRanges:[...(start>0?[{startFrame:0,endFrame:start}]:[]),...(end<Number(decoded.sampleCount)?[{startFrame:end,endFrame:Number(decoded.sampleCount)}]:[])]},promptContractSha256,runtimeSha256,perceptionQualified:false};
}

/** Finite append-only slots. Settlement reports conservative usage but never
 * reopens a slot. A cache claim is retained before budget/network admission, so
 * ambiguous claims or provider outcomes cannot trigger automatic replay. */
export function createGeneralAudioPerceptionBudget({store,policy,aggregateBudgetOptions={}}){
 const financialDispatch=new WeakMap();
 const policyHash=hash(policy),runId=stableUuid(`audio-perception-general-budget:${policy.authorizationId}`);
 const scope=index=>({runId,attemptId:stableUuid(`audio-perception-general-slot:${policy.authorizationId}:${index}`)});
 const cacheScope=(songId,key)=>({runId:stableUuid(`audio-perception-general-analysis:${songId}`),attemptId:stableUuid(`audio-perception-general-analysis:${key}`)});
 async function read(){
  const slots=await Promise.all(Array.from({length:policy.maximumRequests},async(_,index)=>{
   const reservation=(await store.readEvent({...scope(index),eventType:'started'}))?.payload??null,settlement=(await store.readEvent({...scope(index),eventType:'completed'}))?.payload??null;
   if(reservation&&(reservation.policyHash!==policyHash||hash(reservation.policy)!==policyHash||reservation.slot!==index))throw Error('Saved general listening authorization changed; fail closed.');
   if(settlement&&(!reservation||settlement.reservationHash!==hash(reservation)))throw Error('Saved general listening settlement binding changed.');
   return {reservation,settlement};
  }));
  return {slots,available:slots.some(slot=>!slot.reservation),chargedOrReservedNanoUsd:policy.priorSettledNanoUsd+slots.reduce((sum,slot)=>sum+(slot.settlement?.conservativeNanoUsd??(slot.reservation?policy.reservationNanoUsd:0)),0),dispatchSlotReusable:false};
 }
 async function findCompatible({songId,analysisKey}){
  const canonicalSongId=requireUuid(songId,'songId');if(!/^[a-f0-9]{64}$/.test(analysisKey??''))throw new TypeError('An exact analysis cache identity is required.');
  // New claims use one canonical scope. Preserve old scopes and their original
  // payload/hash; inspect known legacy spellings before permitting any replay.
  const spellings=new Set([canonicalSongId,songId,canonicalSongId.toUpperCase()]);
  const reservations=(await read()).slots.map(slot=>slot.reservation).filter(reservation=>reservation&&requireUuid(reservation.songId,'reservation.songId')===canonicalSongId&&reservation.analysisKey===analysisKey);
  for(const reservation of reservations)spellings.add(reservation.songId);
  let saved=null;
  for(const spelling of spellings){
   const claim=(await store.readEvent({...cacheScope(spelling,analysisKey),eventType:'started'}))?.payload??null;
   if(!claim)continue;
   if(requireUuid(claim.songId,'claim.songId')!==canonicalSongId||claim.analysisKey!==analysisKey)throw Error('Analysis claim failed integrity validation.');
   requireUuid(claim.attemptId,'claim.attemptId');
   if(saved&&stableJson(saved)!==stableJson(claim))blocked('perception_analysis_claim_uncertain','Conflicting immutable analysis claims require reconciliation. No automatic dispatch is permitted.');
   saved=claim;
  }
  if(reservations.some(reservation=>!saved||requireUuid(reservation.attemptId,'reservation.attemptId')!==requireUuid(saved.attemptId,'claim.attemptId')||reservation.requestHash!==saved.requestHash||reservation.claimNonce!==saved.claimNonce))blocked('perception_analysis_claim_uncertain','A retained reservation has no matching analysis claim. No automatic dispatch is permitted.');
  return saved;
 }
 async function reserve({songId,attemptId,requestHash,analysisKey,identity}){
  const canonicalSongId=requireUuid(songId,'songId');attemptId=requireUuid(attemptId,'attemptId');
  if(!isGeneralAudioPerceptionAuthorizationCurrent(policy,{aggregateBudgetOptions,songId:canonicalSongId}))blocked('audio_perception_authorization_expired','General listening authorization expired before dispatch.');
  if(!/^[a-f0-9]{64}$/.test(requestHash??''))throw new TypeError('The exact listening request hash is required.');
  if(await findCompatible({songId,analysisKey}))blocked('perception_evidence_already_retained','This analysis has an immutable prior claim. Read retained evidence; do not dispatch it again.');
  songId=canonicalSongId;
  const financial=await prepareAggregateNativeListening({policy,identity,songId,attemptId,requestHash,analysisKey},aggregateBudgetOptions);
  // A task-bound expiry exception cannot survive config removal during awaited
  // evidence reads, nor fall back to an unguarded ordinary native reservation.
  if(Date.parse(policy.expiresAt)<=Date.now()&&(!financial||!hasTaskBoundNativeAuthorization(policy,{...aggregateBudgetOptions,nativeSongId:songId})))blocked('audio_perception_authorization_expired','Task-bound listening requires current aggregate admission. No native slot was reserved.');
  const claim={schemaVersion:1,songId,attemptId,analysisKey,requestHash,claimNonce:randomUUID(),policyHash};
  try{await store.append({...cacheScope(songId,analysisKey),eventType:'started',payload:claim});}
  catch{blocked('perception_analysis_claim_uncertain','Analysis claim is already retained or uncertain. No automatic dispatch is permitted.');}
  if(stableJson(await findCompatible({songId,analysisKey}))!==stableJson(claim))blocked('perception_analysis_claim_uncertain','Another request owns the analysis claim.');
  const state=await read();
  for(const [index,slot]of state.slots.entries()){
   if(slot.reservation||financial&&!financial.allowedSlots.includes(index))continue;
   const reservation={schemaVersion:1,policyId:policy.id,policy:structuredClone(policy),policyHash,songId,attemptId,requestHash,analysisKey,claimNonce:claim.claimNonce,...(financial?{financialReservation:financial.receipt}:{}),slot:index,reservationNanoUsd:policy.reservationNanoUsd,createdAt:new Date().toISOString()};
   try{await store.append({...scope(index),eventType:'started',payload:reservation});}
   catch{blocked('perception_budget_reserved','Reservation is already held or its acknowledgement is uncertain; no automatic retry is permitted.');}
   const saved=(await store.readEvent({...scope(index),eventType:'started'}))?.payload;
   if(stableJson(saved)!==stableJson(reservation))blocked('perception_budget_reserved','Another request owns the authorization slot.');
   const retained=Object.freeze({...reservation,reservationHash:hash(reservation),evidenceScope:scope(index)});
   if(financial)financialDispatch.set(retained,financial.beforeDispatch);
   return retained;
  }
  blocked('perception_budget_reserved','All configured listening slots are reserved or finished. Retained evidence remains available.');
 }
 async function settle({reservation,rawResponseText,status}){
  const saved=(await store.readEvent({...scope(reservation.slot),eventType:'started'}))?.payload;
  if(!saved||saved.policyHash!==policyHash||hash(saved)!==reservation.reservationHash)throw Error('Settlement does not own the general listening reservation.');
  let envelope=null;try{envelope=JSON.parse(rawResponseText);}catch{/* Keep full reservation. */}
  const usage=envelope?.usage??null;
  const valid=nativeAudioUsageConsistent(usage,policy)&&!envelope.choices?.some(choice=>choice.message?.audio!=null);
  const conservativeNanoUsd=valid?Math.ceil((usage.prompt_tokens*32000+usage.completion_tokens*10000)*1.2):policy.reservationNanoUsd;
  if(conservativeNanoUsd>policy.reservationNanoUsd)throw Error('Listening usage exceeds its reservation; keep the slot held.');
  const settlement={schemaVersion:1,reservationHash:hash(saved),responseHash:sha256Hex(Buffer.from(rawResponseText)),status,usage,usageHash:hash(usage),conservativeNanoUsd,accounting:valid?'conservative_usage_including_20_percent_headroom':'reservation_held_usage_unknown',currency:'USD',rateCard:{inputNanoUsdPerToken:32000,outputNanoUsdPerToken:10000,headroomPercent:20},actualInvoiceChargeKnown:false,dispatchSlotReusable:false};
  await store.append({...scope(reservation.slot),eventType:'completed',payload:settlement});
  await settleAggregateNativeListening({reservation,settlement,policy},aggregateBudgetOptions);
  return settlement;
 }
 async function beforeDispatch(reservation){
  if(!isGeneralAudioPerceptionAuthorizationCurrent(policy,{aggregateBudgetOptions,songId:reservation.songId})
    ||Date.parse(policy.expiresAt)<=Date.now()&&!reservation.financialReservation)blocked('audio_perception_authorization_expired','Task-bound listening requires the exact aggregate dispatch capability. The reservation remains held.');
  if(!reservation.financialReservation)return;
  const dispatch=financialDispatch.get(reservation);financialDispatch.delete(reservation);
  if(!dispatch)blocked('aggregate_budget_paused','The exact native financial dispatch capability is unavailable. The original hold remains; no request was repeated.');
  await dispatch();
 }
 return Object.freeze({read,reserve,settle,findCompatible,beforeDispatch});
}
