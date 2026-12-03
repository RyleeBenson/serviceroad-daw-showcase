import type {SongPlanRead} from './control-api';
export type ProductionStageCandidate={
 id:string;songId:string;sourceRevisionId:string;decisionHash:string;graphHash:string;status:string;
 readiness:'editable_candidate'|'editable_audio_candidate'|'not_ready';audioProduced:boolean;costAction:'none'|'existing_child_admission';arbitration:null|'keep'|'cancel';
 blockers:{operationId:string|null;code:string;message:string}[];
 nodes:{operationId:string;kind:string;dependencies:string[];mandatory:true;status:string;outputHash:string|null;error?:{message:string}|null}[];
 candidateManifestHash:string|null;publication:{status:string;revisionId:string|null;capabilityQualification?:'historical_unrequalified'}|null;createdAt:string;updatedAt:string;
};
export type StageReply={candidate:ProductionStageCandidate;plan?:SongPlanRead&{publishedRevision?:{id:string}};reused?:boolean};
async function request<T>(songId:string,route:string,body?:unknown,key?:string):Promise<T>{
 const response=await fetch(`/control/v1/songs/${encodeURIComponent(songId)}/production-stages${route}`,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'content-type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
 let value;try{value=await response.json();}catch{throw new Error('The saved draft response could not be read. Check its saved state before continuing.');}
 if(!response.ok)throw Object.assign(new Error(value?.error?.message||'The saved draft action failed.'),{status:response.status,code:value?.error?.code});return value;
}
export const createProductionStage=(songId:string,body:{planRevisionId:string;productionDecisionHash:string},key:string)=>request<StageReply>(songId,'',body,key);
export const readProductionStage=(songId:string,id:string)=>request<StageReply>(songId,`/${encodeURIComponent(id)}`);
export const actProductionStage=(songId:string,id:string,action:'run'|'cancel'|'keep')=>request<StageReply>(songId,`/${encodeURIComponent(id)}/${action}`,{});
export const listProductionStages=(songId:string,cursor:string|null=null)=>request<{candidates:ProductionStageCandidate[];cursor:string|null}>(songId,`?limit=5${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`);
export async function productionStageId(songId:string,key:string){const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`production-stage:v1:${songId.toLowerCase()}:${key}`))).slice(0,16);bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const hex=[...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;}
