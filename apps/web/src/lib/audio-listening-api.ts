import type {MusicReference} from './phase-a-api';
import type {SongPlanRead} from './control-api';
export type ListeningAttempt={status:string;identity?:{songId:string;attemptId:string;sourceReferenceId:string;sourceReferenceContentHash:string;baseRevisionId:string};hasRawResponse?:boolean;eligibleForAdmission?:boolean;failure?:{code?:string;message?:string};cancellationAccepted?:boolean;message?:string;result?:{observationSet?:{observations?:Array<{id:string;description:string}>}}};
export type ListeningCapability={enabled:boolean;canStart:boolean;reasonCode:string;message:string;sourceReferenceId:string;sourceReferenceContentHash:string;attempt?:ListeningAttempt;attemptSourceReferenceId?:string;budgetStatus?:string};
export type ListeningResult={attempt?:ListeningAttempt;capability?:ListeningCapability;reference?:MusicReference;plan?:SongPlanRead;message?:string;stale?:boolean;notFound?:boolean;notAdmitted?:boolean;reused?:boolean;retainedCompatibleAttempt?:boolean;attached?:boolean;retainedSourceReferenceId?:string};
async function call(songId:string,referenceId:string,suffix='',body?:unknown,key?:string):Promise<ListeningResult>{
 const response=await fetch(`/control/v1/songs/${encodeURIComponent(songId.toLowerCase())}/references/${encodeURIComponent(referenceId.toLowerCase())}/perception${suffix}`,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
 let value:any;try{value=await response.json();}catch{throw new Error('The listening service response could not be read. Check the saved request before trying again.');}
 if(!response.ok){if(response.status===404)return {notFound:true,message:value?.error?.message};if(value?.error?.details?.admission==='not_started')return {notAdmitted:true,message:value.error.message};if(value?.attempt)return value;throw new Error(value?.error?.message||'The listening request could not be checked.');}
 return value;
}
export const readListeningCapability=(song:string,reference:string)=>call(song,reference);
export const startListening=(song:string,reference:string,baseRevisionId:string,contentHash:string,key:string)=>call(song,reference,'',{baseRevisionId,contentHash},key);
export const readListeningAttempt=(song:string,reference:string,attempt:string)=>call(song,reference,`/${encodeURIComponent(attempt)}`);
export const recoverListeningAttempt=(song:string,reference:string,attempt:string)=>call(song,reference,`/${encodeURIComponent(attempt)}/recover`,{});
export const cancelListeningAttempt=(song:string,reference:string,attempt:string)=>call(song,reference,`/${encodeURIComponent(attempt)}/cancel`,{});
