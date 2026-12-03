import {createHash} from 'node:crypto';

const VERSION='aggregate-stage-budget-ledger-v1';
const TASK_VERSION='aggregate-stage-budget-ledger-v2';
const SHA256=/^[a-f0-9]{64}$/;
const hashValid=value=>typeof value==='string'&&SHA256.test(value);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CAS_ATTEMPTS=32;
const POLICY_KEYS=['version','taskId','ceilingNanoUsd','expiresAt','policySha256','scopeSha256','maximumExternalCarryNanoUsd'];
const IDENTITY_KEYS=['songId','actionId','immutableSha256','stage','attemptId','requestSha256','wireRequestSha256'];
const PARENT_KEYS=['songId','actionId','immutableSha256'];
const stableJson=value=>Array.isArray(value)?`[${value.map(stableJson).join(',')}]`:value&&typeof value==='object'?`{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`:JSON.stringify(value);
const sha256=value=>createHash('sha256').update(value).digest('hex');
const copy=value=>structuredClone(value);
const same=(left,right)=>stableJson(left)===stableJson(right);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const text=value=>typeof value==='string'&&value.length>0&&value.length<=192&&!/[\u0000-\u001f\u007f]/.test(value);
const ownerValid=value=>text(value)&&value.length>=16;
const iso=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)&&Number.isFinite(Date.parse(value));

export class AggregateStageBudgetError extends Error {
 constructor(code,message,status=409){super(message);this.name='AggregateStageBudgetError';this.code=code;this.status=status;}
}
function requireValue(condition,message){if(!condition)throw new AggregateStageBudgetError('aggregate_budget_invalid',message,400);}
function exactKeys(value,keys){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
function canonicalPolicy(value){
 const taskBound=value?.version===TASK_VERSION;
 requireValue(exactKeys(value,taskBound?[...POLICY_KEYS,'authorizationMode']:POLICY_KEYS),'An exact server-owned aggregate budget policy is required.');
 requireValue((taskBound||value.version===VERSION)&&typeof value.taskId==='string'&&UUID.test(value.taskId),'Invalid aggregate budget task identity.');
 requireValue(integer(value.ceilingNanoUsd)&&integer(value.maximumExternalCarryNanoUsd)&&value.maximumExternalCarryNanoUsd<=value.ceilingNanoUsd,'Invalid aggregate budget amounts.');
 requireValue((taskBound?value.expiresAt===null&&value.authorizationMode==='task_completion':iso(value.expiresAt))&&hashValid(value.policySha256)&&hashValid(value.scopeSha256),'Invalid aggregate budget policy evidence or expiry.');
 return {...copy(value),taskId:value.taskId.toLowerCase()};
}
function canonicalIdentity(value){
 requireValue(exactKeys(value,IDENTITY_KEYS),'An exact immutable stage identity is required.');
 requireValue(typeof value.songId==='string'&&UUID.test(value.songId)&&typeof value.actionId==='string'&&UUID.test(value.actionId)&&text(value.stage)&&text(value.attemptId),'Invalid aggregate stage identity.');
 for(const key of ['immutableSha256','requestSha256','wireRequestSha256'])requireValue(hashValid(value[key]),`Invalid ${key}.`);
 return {...copy(value),songId:value.songId.toLowerCase(),actionId:value.actionId.toLowerCase()};
}
function stableUuid(seed){const bytes=createHash('sha256').update(seed).digest().subarray(0,16);bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const h=bytes.toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
const reservationFingerprint=record=>sha256(stableJson(Object.fromEntries(['reservationId','identity','owner','maximumNanoUsd','policyFingerprint','externalCarryNanoUsd','evidenceSha256','reservedAt'].map(key=>[key,record[key]]))));
const parentBinding=identity=>Object.fromEntries(PARENT_KEYS.map(key=>[key,identity[key]]));

/**
 * One durable ledger is shared by all workers for the server-pinned task. The
 * storage adapter MUST provide linearizable versioned reads and ETag CAS:
 * readVersioned(scopeId, taskId) -> null | {etag, value};
 * compareAndSwap(scopeId, taskId, etag|null, value) -> true | false.
 * A thrown CAS has an UNKNOWN outcome, never a clean conflict.
 *
 * externalCarryNanoUsd is a trusted, conservative snapshot from the adapter,
 * not client input. It already includes fixed and listener costs. Decreases
 * require the adapter's authentic settlement evidence. This module neither
 * invents rates nor interprets provider invoices or authorizes a new policy.
 *
 * Fresh reserve -> markDispatched must occur in this same instance. The handle
 * is one-use and deliberately cannot be reconstructed from durable state.
 * Durable readbacks are reconciliation-only, never dispatch capabilities.
 */
export function createAggregateStageBudgetLedger({storage,policy:inputPolicy,now=()=>new Date(),assertCurrentParent,refreshExternalCarry}={}){
 requireValue(typeof storage?.readVersioned==='function'&&typeof storage?.compareAndSwap==='function'&&typeof now==='function','Versioned durable storage and a clock are required.');
 const policy=canonicalPolicy(inputPolicy),policyFingerprint=sha256(stableJson(policy));
 const taskBound=policy.version===TASK_VERSION;
 requireValue(!taskBound||typeof assertCurrentParent==='function'&&typeof refreshExternalCarry==='function','Task-completion admission requires current immutable-parent and standing-carry checks.');
 const scopeId=stableUuid(`aggregate-stage-budget-scope:${policy.taskId}`);
 const dispatchCapabilities=new WeakSet();
 function timestamp(){const value=now();const date=value instanceof Date?value:new Date(value);requireValue(Number.isFinite(date.getTime()),'Invalid aggregate budget clock.');return date.toISOString();}
 const expired=()=>!taskBound&&Date.parse(timestamp())>=Date.parse(policy.expiresAt);
 const bindingFingerprint=binding=>sha256(stableJson({policyFingerprint,binding}));
 function empty(){return {version:policy.version,scopeId,taskId:policy.taskId,policy:copy(policy),policyFingerprint,binding:null,bindingSha256:null,externalCarryNanoUsd:policy.maximumExternalCarryNanoUsd,externalCarryEvidenceSha256:null,fuse:null,reservations:{}};}
 function validateRecord(record,id){
  if(!record||typeof record!=='object'||record.reservationId!==id||!hashValid(id))throw new Error('Invalid aggregate reservation identity.');
  const identity=canonicalIdentity(record.identity);
  if(!same(identity,record.identity)||sha256(stableJson(identity))!==id||record.policyFingerprint!==policyFingerprint||!ownerValid(record.owner)||!integer(record.maximumNanoUsd)||record.maximumNanoUsd>policy.ceilingNanoUsd||!integer(record.externalCarryNanoUsd)||record.externalCarryNanoUsd>policy.maximumExternalCarryNanoUsd||!hashValid(record.evidenceSha256)||!iso(record.reservedAt)||record.reservationFingerprint!==reservationFingerprint(record))throw new Error('Invalid aggregate reservation binding.');
  if(!['reserved','dispatched','settled','unsafe'].includes(record.state))throw new Error('Invalid aggregate reservation state.');
  if(record.state!=='reserved'&&(!iso(record.dispatchedAt)||record.dispatchedWireRequestSha256!==identity.wireRequestSha256))throw new Error('Invalid aggregate dispatch evidence.');
  if(record.state==='settled'&&(!integer(record.settledNanoUsd)||record.settledNanoUsd>record.maximumNanoUsd||!hashValid(record.settlementEvidenceSha256)||!iso(record.settledAt)))throw new Error('Invalid aggregate settlement evidence.');
 }
 function totals(value){
  let held=0n,settled=0n;
  for(const record of Object.values(value.reservations)){if(record.state==='settled')settled+=BigInt(record.settledNanoUsd);else held+=BigInt(record.maximumNanoUsd);}
  return {held,settled,charged:held+settled+BigInt(value.externalCarryNanoUsd)};
 }
 async function load(){
  const found=await storage.readVersioned(scopeId,policy.taskId);
  if(found===null)return {etag:null,value:empty(),exists:false};
  if(!found||typeof found.etag!=='string'||!found.etag||!found.value)throw new AggregateStageBudgetError('aggregate_budget_unavailable','A complete versioned aggregate budget read is required.',503);
  const value=copy(found.value);
  if(value.policyFingerprint!==policyFingerprint||!same(value.policy,policy)||value.scopeId!==scopeId||value.taskId!==policy.taskId||value.version!==policy.version)throw new AggregateStageBudgetError('aggregate_budget_policy_drift','The durable task policy cannot be replaced or reset.');
  try{
   if(!integer(value.externalCarryNanoUsd)||value.externalCarryNanoUsd>policy.maximumExternalCarryNanoUsd||!hashValid(value.externalCarryEvidenceSha256)||!value.reservations||typeof value.reservations!=='object'||Array.isArray(value.reservations))throw new Error('Invalid aggregate carry evidence.');
   if(value.binding===null){if(value.bindingSha256!==null||Object.keys(value.reservations).length)throw new Error('Missing aggregate parent binding.');}
   else if(!exactKeys(value.binding,PARENT_KEYS)||typeof value.binding.songId!=='string'||!UUID.test(value.binding.songId)||typeof value.binding.actionId!=='string'||!UUID.test(value.binding.actionId)||!hashValid(value.binding.immutableSha256)||value.bindingSha256!==bindingFingerprint(value.binding))throw new Error('Invalid aggregate parent binding.');
   if(value.fuse!==null&&(!value.fuse||!text(value.fuse.reason)||!iso(value.fuse.detectedAt)))throw new Error('Invalid aggregate safety fuse.');
   for(const [id,record] of Object.entries(value.reservations)){validateRecord(record,id);if(!same(parentBinding(record.identity),value.binding))throw new Error('Aggregate reservation escaped its parent.');if(record.state==='unsafe'&&!value.fuse)throw new Error('Unfused unsafe aggregate record.');}
   const {held,settled}=totals(value);
   // Each admitted maximum is bounded by the task ceiling; corrupt aggregate
   // arithmetic must not be coerced through an imprecise JS Number.
   if(!value.fuse&&held+settled>BigInt(policy.ceilingNanoUsd))throw new Error('Invalid aggregate reservation total.');
  }catch(error){throw new AggregateStageBudgetError('aggregate_budget_corrupt','The durable aggregate budget failed validation.',503);}
  return {etag:found.etag,value,exists:true};
 }
 function budget(value,reason='ok',neededNanoUsd=0){
  const {held,settled,charged}=totals(value),remaining=BigInt(policy.ceilingNanoUsd)-charged;
  // A conflicting settlement can restore an old maximum after other stages
  // used the previously released funds. In this fused state the exact totals
  // may exceed Number.MAX_SAFE_INTEGER; use decimal text, never round them.
  const exact=value=>value<=BigInt(Number.MAX_SAFE_INTEGER)?Number(value):value.toString();
  return {taskId:policy.taskId,ceilingNanoUsd:policy.ceilingNanoUsd,externalCarryNanoUsd:value.externalCarryNanoUsd,settledNanoUsd:exact(settled),heldNanoUsd:exact(held),neededNanoUsd,availableNanoUsd:Number(remaining>0n?remaining:0n),reason};
 }
 function result(value,{allowed=false,dispatchAllowed=false,reservation=null,reason='ok',neededNanoUsd=0}={}){
  return {allowed,dispatchAllowed,reservation:reservation?copy(reservation):null,budget:budget(value,reason,neededNanoUsd)};
 }
 function referenceRecord(value,reservation,owner){
  if(!ownerValid(owner)||!reservation||typeof reservation!=='object'||!hashValid(reservation.reservationId))return null;
  const record=value.reservations[reservation.reservationId];
  if(!record||record.owner!==owner||reservation.owner!==owner||record.policyFingerprint!==reservation.policyFingerprint||record.reservationFingerprint!==reservation.reservationFingerprint||record.maximumNanoUsd!==reservation.maximumNanoUsd||record.externalCarryNanoUsd!==reservation.externalCarryNanoUsd||record.evidenceSha256!==reservation.evidenceSha256||!same(record.identity,reservation.identity))return null;
  return record;
 }
 async function cas(loaded,value){
  try{
   const answer=await storage.compareAndSwap(scopeId,policy.taskId,loaded.etag,value);
   if(answer===true)return 'written';
   if(answer===false)return 'conflict';
   // An incomplete/invalid ACK is just as ambiguous as a transport failure.
  }catch{}
  return 'unknown';
 }
 async function unknown(reason,reservationId,neededNanoUsd=0){
  // Always re-read an ambiguous write. Even an exact readback cannot recreate
  // the one-use dispatch capability after a lost reserve/dispatch ACK.
  const loaded=await load();
  return result(loaded.value,{reservation:loaded.value.reservations[reservationId]??null,reason,neededNanoUsd});
 }
 function contention(){throw new AggregateStageBudgetError('aggregate_budget_contention','The shared aggregate budget is busy; no dispatch was granted.',503);}
 async function refreshTaskAdmission(value,identity){
  if(!taskBound)return true;
  requireValue(await assertCurrentParent(copy(identity))===true,'The exact parent task must still be active.');
  const carry=await refreshExternalCarry();
  requireValue(await assertCurrentParent(copy(identity))===true,'The exact parent task must remain active after the carry read.');
  requireValue(integer(carry?.externalCarryNanoUsd)&&hashValid(carry?.evidenceSha256),'Task-bound dispatch requires current evidenced standing carry.');
  // Oversized current carry denies admission without rewriting prior holds.
  if(carry.externalCarryNanoUsd>policy.maximumExternalCarryNanoUsd)return false;
  value.externalCarryNanoUsd=carry.externalCarryNanoUsd;value.externalCarryEvidenceSha256=carry.evidenceSha256;
  return totals(value).charged<=BigInt(policy.ceilingNanoUsd);
 }

 async function reserve({identity:inputIdentity,owner,maximumNanoUsd,externalCarryNanoUsd,evidenceSha256}={}){
  const identity=canonicalIdentity(inputIdentity),reservationId=sha256(stableJson(identity));
  requireValue(ownerValid(owner),'A pre-generated unique owner nonce is required.');
  requireValue(integer(maximumNanoUsd),'A safe integral maximum cost is required.');
  requireValue(integer(externalCarryNanoUsd)&&(taskBound||externalCarryNanoUsd<=policy.maximumExternalCarryNanoUsd)&&hashValid(evidenceSha256),'A bounded, evidenced external carry snapshot is required.');
  for(let attempt=0;attempt<MAX_CAS_ATTEMPTS;attempt++){
   const loaded=await load(),value=loaded.value,prior=value.reservations[reservationId];
   if(value.binding&&!same(value.binding,parentBinding(identity)))return result(value,{reason:'task_parent_binding_conflict',neededNanoUsd:maximumNanoUsd});
   if(prior)return result(value,{reservation:prior,reason:prior.owner!==owner?'reservation_owner_conflict':prior.maximumNanoUsd!==maximumNanoUsd?'reservation_maximum_conflict':'reservation_already_exists',neededNanoUsd:maximumNanoUsd});
   if(value.fuse)return result(value,{reason:'safety_fuse_open',neededNanoUsd:maximumNanoUsd});
   if(expired())return result(value,{reason:'policy_expired',neededNanoUsd:maximumNanoUsd});
   // The trusted adapter may reduce this combined carry only after authentic
   // immutable settlements. Store every admitted snapshot on its reservation.
   if(taskBound){
    if(!await refreshTaskAdmission(value,identity))return result(value,{reason:'external_carry_exceeds_budget',neededNanoUsd:maximumNanoUsd});
    externalCarryNanoUsd=value.externalCarryNanoUsd;evidenceSha256=value.externalCarryEvidenceSha256;
   }else{value.externalCarryNanoUsd=externalCarryNanoUsd;value.externalCarryEvidenceSha256=evidenceSha256;}
   const before=totals(value),fits=before.charged+BigInt(maximumNanoUsd)<=BigInt(policy.ceilingNanoUsd);
   if(fits){
    // The shared task allowance belongs to the first successful parent, not to
    // a fresh UI action or worker restart. The pin and first hold use one CAS.
    value.binding??=parentBinding(identity);value.bindingSha256=bindingFingerprint(value.binding);
    const record={reservationId,identity,owner,maximumNanoUsd,policyFingerprint,externalCarryNanoUsd,evidenceSha256,state:'reserved',reservedAt:timestamp()};record.reservationFingerprint=reservationFingerprint(record);value.reservations[reservationId]=record;
   }
   // Persist carry updates even on denial, without creating a reservation or
   // freeing any existing hold. A later trusted snapshot may clear this pause.
   const outcome=await cas(loaded,value);
   if(outcome==='conflict')continue;
   if(outcome==='unknown')return unknown('reservation_acknowledgement_unknown',reservationId,maximumNanoUsd);
   if(!fits)return result(value,{reason:before.charged>BigInt(policy.ceilingNanoUsd)?'external_carry_exceeds_budget':'insufficient_budget',neededNanoUsd:maximumNanoUsd});
   if(expired())return result(value,{reservation:value.reservations[reservationId],reason:'policy_expired',neededNanoUsd:maximumNanoUsd});
   // Recheck after the awaited write; no reserved hold is released on denial.
   if(taskBound&&!await refreshTaskAdmission(value,identity))return result(value,{reservation:value.reservations[reservationId],reason:'external_carry_exceeds_budget',neededNanoUsd:maximumNanoUsd});
   const answer=result(value,{allowed:true,reservation:value.reservations[reservationId],neededNanoUsd:maximumNanoUsd});
   dispatchCapabilities.add(answer.reservation);
   return answer;
  }
  return contention();
 }
 async function markDispatched({reservation,owner,wireRequestSha256}={}){
  // Consume BEFORE awaiting anything. Two concurrent calls with the very same
  // handle cannot race to receive permission, including after an unknown ACK.
  const capable=!!reservation&&dispatchCapabilities.has(reservation);
  if(capable)dispatchCapabilities.delete(reservation);
  for(let attempt=0;attempt<MAX_CAS_ATTEMPTS;attempt++){
   const loaded=await load(),value=loaded.value,record=referenceRecord(value,reservation,owner);
   if(!capable)return result(value,{reservation:record,reason:'dispatch_capability_unavailable'});
   if(!record)return result(value,{reason:'reservation_binding_mismatch'});
   if(record.state!=='reserved')return result(value,{reservation:record,reason:'reservation_not_dispatchable'});
   if(value.fuse)return result(value,{reservation:record,reason:'safety_fuse_open'});
   if(expired())return result(value,{reservation:record,reason:'policy_expired'});
   if(!hashValid(wireRequestSha256)||wireRequestSha256!==record.identity.wireRequestSha256)return result(value,{reservation:record,reason:'wire_request_mismatch'});
   if(taskBound&&!await refreshTaskAdmission(value,record.identity)||totals(value).charged>BigInt(policy.ceilingNanoUsd))return result(value,{reservation:record,reason:'external_carry_exceeds_budget'});
   record.state='dispatched';record.dispatchedAt=timestamp();record.dispatchedWireRequestSha256=wireRequestSha256;
   const outcome=await cas(loaded,value);
   if(outcome==='conflict')continue;
   if(outcome==='unknown')return unknown('dispatch_acknowledgement_unknown',record.reservationId);
   if(expired())return result(value,{reservation:record,reason:'policy_expired'});
   // A lost/slow CAS, task completion or elapsed-cost increase cannot recover
   // permission. The durable dispatched maximum stays held even on this denial.
   if(taskBound&&!await refreshTaskAdmission(value,record.identity))return result(value,{reservation:record,reason:'external_carry_exceeds_budget'});
   return result(value,{allowed:true,dispatchAllowed:true,reservation:record});
  }
  return contention();
 }
 async function settle({reservation,owner,settledNanoUsd,evidenceSha256}={}){
  for(let attempt=0;attempt<MAX_CAS_ATTEMPTS;attempt++){
   const loaded=await load(),value=loaded.value,record=referenceRecord(value,reservation,owner);
   if(!record)return result(value,{reason:'reservation_binding_mismatch'});
   if(record.state==='reserved')return result(value,{reservation:record,reason:'reservation_not_dispatched'});
   if(record.state==='unsafe')return result(value,{reservation:record,reason:'safety_fuse_open'});
   const valid=integer(settledNanoUsd)&&settledNanoUsd<=record.maximumNanoUsd&&hashValid(evidenceSha256);
   const duplicate=record.state==='settled'&&valid&&record.settledNanoUsd===settledNanoUsd&&record.settlementEvidenceSha256===evidenceSha256;
   if(duplicate)return result(value,{allowed:true,reservation:record,reason:'settlement_already_recorded'});
   if(!valid||record.state==='settled'){
    // Invalid or contradictory terminal evidence restores/retains the whole
    // original maximum, then blows a durable, irreversible task safety fuse.
    record.state='unsafe';delete record.settledNanoUsd;delete record.settlementEvidenceSha256;delete record.settledAt;
    value.fuse??={reason:!valid?'invalid_settlement_evidence':'conflicting_settlement_evidence',reservationId:record.reservationId,detectedAt:timestamp()};
   }else{record.state='settled';record.settledNanoUsd=settledNanoUsd;record.settlementEvidenceSha256=evidenceSha256;record.settledAt=timestamp();}
   const outcome=await cas(loaded,value);
   if(outcome==='conflict')continue;
   if(outcome==='unknown'){
    const reread=await load(),saved=referenceRecord(reread.value,reservation,owner);
    if(saved?.state==='settled'&&valid&&saved.settledNanoUsd===settledNanoUsd&&saved.settlementEvidenceSha256===evidenceSha256)return result(reread.value,{allowed:true,reservation:saved,reason:'settlement_confirmed_by_readback'});
    if(saved?.state==='unsafe')return result(reread.value,{reservation:saved,reason:'safety_fuse_open'});
    // Repeating only this exact financial proof is safe: each retry reloads
    // and CASes the same immutable reservation. In particular, do not leave a
    // detected overrun unfused merely because its first write lost its ACK.
    // This never retries a provider operation or recovers a dispatch handle.
    if(saved)continue;
    return result(reread.value,{reason:'settlement_acknowledgement_unknown'});
   }
   return result(value,{allowed:record.state==='settled',reservation:record,reason:record.state==='settled'?'ok':'safety_fuse_open'});
  }
  return contention();
 }
 async function read(){const {value}=await load();return {...result(value,{reason:value.fuse?'safety_fuse_open':expired()?'policy_expired':totals(value).charged>BigInt(policy.ceilingNanoUsd)?'external_carry_exceeds_budget':'ok'}),binding:value.binding?Object.freeze(copy(value.binding)):null};}
 async function readReservation(inputIdentity){const identity=canonicalIdentity(inputIdentity),{value}=await load(),record=value.reservations[sha256(stableJson(identity))]??null;return result(value,{reservation:record,reason:record?'reconciliation_only':'reservation_not_found'});}
 return Object.freeze({reserve,markDispatched,settle,read,readReservation});
}
