import {fileURLToPath} from 'node:url';
import {createCompositionEvidenceStore} from './composition-evidence-store.mjs';
import {requireUuid,sha256Hex,stableJson} from './domain.mjs';

const root=fileURLToPath(new URL('../work/planning-provider-evidence/',import.meta.url));
const fingerprint=(brief,planningInput)=>sha256Hex(stableJson({brief,planningInput}));
const requestIdentity=({songId,requestId,baseRevisionId,brief,planningInput})=>({songId:requireUuid(songId,'songId'),requestId:requireUuid(requestId,'requestId'),baseRevisionId:requireUuid(baseRevisionId,'baseRevisionId'),inputSha256:fingerprint(brief,planningInput)});

/** SQL candidate notices remain the API's historical planning recovery path.
 * Do not manufacture composition evidence from a planning conversation. */
export function createPlanningEvidenceStore({rootDirectory=root,...options}={}){
  const store=createCompositionEvidenceStore({...options,rootDirectory,namespace:'planning-provider-evidence',historicalReader:null});
  const start=async input=>{
    const payload=requestIdentity(input);
    await store.append({runId:payload.songId,attemptId:payload.requestId,eventType:'started',payload});
  };
  const append=async input=>{
    const payload={...requestIdentity(input),output:input.plannerResponse,evidence:input.providerEvidence??null};
    await store.append({runId:payload.songId,attemptId:payload.requestId,eventType:'completed',payload});
  };
  const recover=async({songId,request})=>{
    const normalizedSong=requireUuid(songId,'songId'),requestId=requireUuid(request.id,'requestId');
    const payload=await store.recover({runId:normalizedSong,attemptId:requestId});
    if(!payload)return null;
    if(payload.songId!==normalizedSong||payload.requestId!==requestId||payload.baseRevisionId!==requireUuid(request.context.basePlanRevisionId,'baseRevisionId')||payload.inputSha256!==fingerprint(request.content,request.context.planningInput))throw new Error('The saved planning response does not match its original request.');
    return {plannerResponse:payload.output,providerEvidence:payload.evidence};
  };
  return Object.freeze({start,append,recover});
}
export const planningEvidenceStore=createPlanningEvidenceStore();
const selected=request=>request.rootDirectory===undefined?planningEvidenceStore:createPlanningEvidenceStore({rootDirectory:request.rootDirectory});
export const startPlanningEvidence=request=>selected(request).start(request);
export const retainPlanningEvidence=request=>selected(request).append(request);
export const recoverPlanningEvidence=request=>selected(request).recover(request);
