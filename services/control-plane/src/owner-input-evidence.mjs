import {fileURLToPath} from 'node:url';
import {requireUuid,stableJson,stableUuid} from './domain.mjs';
import {createCompositionEvidenceStore} from './composition-evidence-store.mjs';
import {validateMusicalPlanOwnerInput} from './musical-plan-owner-input.mjs';

/** Issuance proof lives in the existing server-only immutable evidence backend.
 * A document hash alone cannot authenticate metadata inherited from old models. */
export function createOwnerInputEvidence({store=createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:fileURLToPath(new URL('../work/owner-input-evidence/',import.meta.url)),historicalReader:null})}={}) {
  function receipt(songId,value){
    const song=requireUuid(songId,'songId'),ownerInput=validateMusicalPlanOwnerInput(value);
    if(requireUuid(ownerInput.provenance.songId,'ownerInput.songId')!==song)throw new Error('Owner input belongs to another Song.');
    return {runId:song,attemptId:stableUuid(`owner-input:${ownerInput.contentHash}`),eventType:'completed',payload:{schemaVersion:1,issuer:'authenticated_owner_input_boundary_v1',songId:song,ownerInput}};
  }
  return Object.freeze({
    async attest(songId,value){await store.append(receipt(songId,value));},
    async isAttested(songId,value){
      if(!value)return false;
      let expected;try{expected=receipt(songId,value);}catch{return false;}
      const saved=await store.readEvent(expected);
      return !!saved&&stableJson(saved.payload)===stableJson(expected.payload);
    }
  });
}
export const ownerInputEvidence=createOwnerInputEvidence();

/** Read/display may remain available when proof storage is unavailable. This
 * view-only result is bound to the exact revision and record; never persist it. */
export async function readOwnerInputVerification(songId,revision,evidence=ownerInputEvidence){
  const value=revision?.document?.musicalPlan?.ownerInput;
  const result={planRevisionId:String(revision?.id??'').toLowerCase(),ownerInputHash:typeof value?.contentHash==='string'?value.contentHash:null,verified:false};
  try{return {...result,verified:await evidence.isAttested(songId,value)};}
  catch{return {...result,unavailable:true};}
}
