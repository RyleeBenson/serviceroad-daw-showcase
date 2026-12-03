export type AudioTransformRequest = {schemaVersion:1;baseRevisionId:string;sources:Array<{assetId:string;sha256:string;startFrame:number;endFrame:number;sampleRateHz:number}>;pitchRatio:{numerator:number;denominator:number};durationRatio:{numerator:number;denominator:number};formantMode:'preserved'|'shifted';linkedPolicy:'joint_channels_shared_map'};
export type AudioTransformCapability = {available:boolean;diagnostic?:string;musicalListeningQualified?:boolean;runtime?:{qualifiedSampleRatesHz?:number[];qualifiedChannels?:number[]}};
export type AudioTransformJob = {id:string;songId:string;status:string;request:AudioTransformRequest;error?:{message:string};retained?:unknown;partialEvidence?:{registration?:string;outputs?:Array<{assetId:string}>;savingAsset?:{state?:string;assetId?:string;id?:string;sha256?:string}};outputs?:Array<{assetId:string;sampleCount:number;sampleRateHz:number;sourceCategory?:string}>;output?:{takeIds:string[];sourcePlanRevisionId:string;currentSongRetargeted:boolean}};
export type AudioTransformResult = {job?:AudioTransformJob;jobs?:AudioTransformJob[];reused?:boolean;notFound?:boolean};
async function call<T>(url:string,body?:unknown,key?:string):Promise<T>{
 const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
 let value:any;try{value=await response.json();}catch{throw new Error('The transform response could not be read. Check the saved request before starting again.');}
 if(!response.ok){if(response.status===404)return {notFound:true} as T;throw new Error(value?.error?.message||'The audio transform could not be checked.');}return value;
}
const base=(song:string)=>`/control/v1/songs/${encodeURIComponent(song.toLowerCase())}/audio-transforms`;
export const readAudioTransformCapability=()=>call<AudioTransformCapability>('/control/v1/audio-transform-capability');
export const listAudioTransforms=(song:string)=>call<AudioTransformResult>(base(song));
export const readAudioTransform=(song:string,id:string)=>call<AudioTransformResult>(`${base(song)}/${encodeURIComponent(id.toLowerCase())}`);
export const startAudioTransform=(song:string,request:AudioTransformRequest,key:string)=>call<AudioTransformResult>(base(song),request,key);
export const actOnAudioTransform=(song:string,id:string,action:'cancel'|'reconcile')=>call<AudioTransformResult>(`${base(song)}/${encodeURIComponent(id.toLowerCase())}/${action}`,{});
export async function audioTransformJobId(song:string,key:string){
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`audio_transform:${song.toLowerCase()}:${key}`)));bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const hex=[...bytes.slice(0,16)].map(value=>value.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
