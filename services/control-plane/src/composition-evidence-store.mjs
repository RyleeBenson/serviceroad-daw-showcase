import {fileURLToPath} from 'node:url';
import {requireUuid,stableJson,sha256Hex} from './domain.mjs';
import {createProviderEvidenceBackend} from './provider-evidence-backend.mjs';

const root=fileURLToPath(new URL('../work/composition-provider-evidence/',import.meta.url));
const supported=new Set(['started','raw_response','provider_failure','completed','failed','outcome_unknown','validation_failed','expanded_candidate','candidate_validation','admission','attachment','job_archive','wire_expansion']);
const integrity=()=>new Error('Saved composer evidence failed its integrity check.');
function scope({runId,attemptId,eventType}){
  requireUuid(runId,'runId');requireUuid(attemptId,'attemptId');
  if(!supported.has(eventType))throw new Error('Unsupported composition evidence event.');
  return {runId,attemptId,eventType};
}
function receiptFor(request,payload){return {schemaVersion:1,...scope(request),payload,payloadSha256:sha256Hex(stableJson(payload))};}
function authenticate(receipt,request){
  const {runId,attemptId,eventType}=scope(request);
  if(!receipt||receipt.schemaVersion!==1||receipt.eventType!==eventType||receipt.runId!==runId||receipt.attemptId!==attemptId||!Object.hasOwn(receipt,'payload')||! /^[a-f0-9]{64}$/.test(receipt.payloadSha256||''))throw integrity();
  try{if(receipt.payloadSha256!==sha256Hex(stableJson(receipt.payload)))throw integrity();}catch{throw integrity();}
  return receipt;
}

// Reconstruct the existing envelope only from authenticated immutable SQL events.
async function historicalEvidence(request){
  const {readCompositionProviderEvidenceEvents}=await import('./phase-a-repository.mjs');
  return readCompositionProviderEvidenceEvents(request);
}

/** Planning uses its own namespace and disables composition SQL hydration. */
export function createCompositionEvidenceStore({rootDirectory=root,namespace='composition-provider-evidence',historicalReader=historicalEvidence,...options}={}){
  const backend=createProviderEvidenceBackend({rootDirectory,namespace,...options});
  const readRetained=async request=>{
    const text=await backend.read(scope(request));if(text===null)return null;
    let receipt;try{receipt=JSON.parse(text);}catch{throw integrity();}
    return authenticate(receipt,request);
  };
  const append=async request=>{const receipt=receiptFor(request,request.payload);await backend.append(scope(request),stableJson(receipt));};
  const hydrate=async request=>{
    if(!backend.production||!historicalReader)return;
    const receipts=await historicalReader({runId:request.runId,attemptId:request.attemptId});
    if(!Array.isArray(receipts))throw integrity();
    const seen=new Set();
    for(const receipt of receipts){
      authenticate(receipt,{runId:request.runId,attemptId:request.attemptId,eventType:receipt?.eventType});
      if(seen.has(receipt.eventType))throw integrity();seen.add(receipt.eventType);
    }
    // Publish a rejection before completion even if hydration is interrupted.
    for(const receipt of [...receipts].sort((a,b)=>(a.eventType==='validation_failed'?-1:0)-(b.eventType==='validation_failed'?-1:0))){
      await backend.append(scope(receipt),stableJson(receipt));
    }
  };
  const readEvent=async request=>{
    const retained=await readRetained(request);if(retained)return retained;
    await hydrate(request);return readRetained(request);
  };
  // Eligibility/status reads must not publish SQL hydration into Blob storage.
  const readEventReadOnly=async request=>{
    const retained=await readRetained(request);if(retained)return retained;
    if(!backend.production||!historicalReader)return null;
    const receipts=await historicalReader({runId:request.runId,attemptId:request.attemptId});
    if(!Array.isArray(receipts))throw integrity();
    const seen=new Set();
    for(const receipt of receipts){
      authenticate(receipt,{runId:request.runId,attemptId:request.attemptId,eventType:receipt?.eventType});
      if(seen.has(receipt.eventType))throw integrity();seen.add(receipt.eventType);
    }
    return receipts.find(receipt=>receipt.eventType===request.eventType)??null;
  };
  // One observation of one attempt: inspect every requested retained event, then
  // share a single immutable SQL snapshot across all missing event types. This
  // is request-local and never caches an absent event for a later observation.
  const readEventsReadOnly=async({runId,attemptId,eventTypes})=>{
    if(!Array.isArray(eventTypes)||!eventTypes.length||eventTypes.length>supported.size
      ||new Set(eventTypes).size!==eventTypes.length)throw integrity();
    const requests=eventTypes.map(eventType=>scope({runId,attemptId,eventType}));
    const retained=await Promise.all(requests.map(readRetained));
    const historical=new Map();
    if(retained.some(receipt=>receipt===null)&&backend.production&&historicalReader){
      const receipts=await historicalReader({runId,attemptId});
      if(!Array.isArray(receipts))throw integrity();
      for(const receipt of receipts){
        authenticate(receipt,{runId,attemptId,eventType:receipt?.eventType});
        if(historical.has(receipt.eventType))throw integrity();
        historical.set(receipt.eventType,receipt);
      }
    }
    return Object.fromEntries(eventTypes.map((eventType,index)=>[eventType,retained[index]??historical.get(eventType)??null]));
  };
  const readCompleted=async request=>(await readEvent({...request,eventType:'completed'}))?.payload??null;
  const recover=async request=>{
    if(await readRetained({...request,eventType:'validation_failed'}))return null;
    const retained=await readRetained({...request,eventType:'completed'});
    if(retained)return retained.payload;
    await hydrate(request);
    if(await readRetained({...request,eventType:'validation_failed'}))return null;
    return (await readRetained({...request,eventType:'completed'}))?.payload??null;
  };
  return Object.freeze({append,recover,readCompleted,readEvent,readEventReadOnly,readEventsReadOnly,listStarts:backend.listStarts});
}

export const compositionEvidenceStore=createCompositionEvidenceStore();
const selected=request=>request.rootDirectory===undefined?compositionEvidenceStore:createCompositionEvidenceStore({rootDirectory:request.rootDirectory});
export const appendCompositionEvidence=request=>selected(request).append(request);
export const recoverCompositionEvidence=request=>selected(request).recover(request);
export const readCompletedCompositionEvidence=request=>selected(request).readCompleted(request);
export const readCompositionEvidenceEvent=request=>selected(request).readEvent(request);
