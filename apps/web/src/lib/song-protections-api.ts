import type {SongPlanRead} from './control-api';
import {sha256HexV3} from './composition-v3';
export type SongProtection={id:string;class:'symbolic'|'effective_timing';scope:{occurrenceId:string;partId:string};baselineSha256:string;tolerance:{unit:'exact_symbolic'|'sample_frames';maximum:0};sampleRateHz?:number};
export type ProtectionCommand={action:'add';id:string;class:SongProtection['class'];scope:SongProtection['scope'];sampleRateHz?:number}|{action:'remove';id:string};
export type ProtectionRequest={baseRevisionId:string;editId:string;command:ProtectionCommand};
export type ProtectionSnapshot={planRevisionId:string;protections:{schemaVersion:1;entries:SongProtection[]};capabilities:{schemaVersion:1;classes:{class:string;supported:boolean;scope?:string;tolerance?:string;limitation?:string;reason?:string}[];existingExactMasterPcm:string}};
type SavedProtection={applied:true;reused:boolean;plan:SongPlanRead&{publishedRevision:{id:string;parentRevisionId:string};publication:{status:string;revisionId?:string;publicationId:string;operationId:string;baseRevisionId:string;candidateManifestHash:string;purpose:string}}};
async function request<T>(songId:string,body?:ProtectionRequest):Promise<T>{
 const response=await fetch(`/control/v1/songs/${encodeURIComponent(songId)}/protections${body?'/edit':''}`,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
 let value;try{value=await response.json();}catch{throw new Error('The protection response could not be read. Recover the same edit to check whether it was saved.');}
 if(!response.ok)throw Object.assign(new Error(value?.error?.message||'Protection could not be checked.'),{status:response.status,code:value?.error?.code});
 return value;
}
export const readSongProtections=(songId:string)=>request<ProtectionSnapshot>(songId);
export async function editSongProtection(songId:string,body:ProtectionRequest){
 const result=await request<SavedProtection>(songId,body),publication=result.plan?.publication;
 if(result.applied!==true||publication?.status!=='saved'||publication.operationId!==body.editId||publication.baseRevisionId!==body.baseRevisionId||publication.purpose!=='song_protection_edit'||publication.candidateManifestHash!==await sha256HexV3(body.command)||!result.plan?.publishedRevision?.id||result.plan.publishedRevision.parentRevisionId!==body.baseRevisionId||!result.plan.currentRevision?.id)throw new Error('The protection edit has no matching saved receipt. Recover the same edit before trying another.');
 return result;
}
