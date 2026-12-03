import type { SongAudioPlanSelection, SongConversationAction } from '$lib/control-api';

type PendingReadback = {version:1;observationId:string;songId:string;actionId:string;baseRevisionId:string;selection:SongAudioPlanSelection|null;previousResumeId:string|null;startedAt:string;observationDeadline:string};
const same=(a:string|null|undefined,b:string|null|undefined)=>!!a&&!!b&&a.toLowerCase()===b.toLowerCase();
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const key=(songId:string,actionId:string)=>`service-road:audio-plan-continuation:${songId.toLowerCase()}:${actionId.toLowerCase()}:observation:v1`;
const observationMs=10*60*1000;

function read(action:Pick<SongConversationAction,'songId'|'id'>):PendingReadback|null {
  const raw=localStorage.getItem(key(action.songId,action.id));if(!raw)return null;
  const value=JSON.parse(raw) as PendingReadback;
  if(value.version!==1||!uuid(value.observationId)||!same(value.songId,action.songId)||!same(value.actionId,action.id)||!uuid(value.baseRevisionId)
    ||value.previousResumeId!==null&&!uuid(value.previousResumeId)
    ||value.selection!==null&&(!value.selection||typeof value.selection.stepId!=='string'||!uuid(value.selection.actionId))
    ||!Number.isFinite(Date.parse(value.startedAt))||Date.parse(value.observationDeadline)!==Date.parse(value.startedAt)+observationMs)
    throw new Error('The saved continuation check could not be read. Its request has not been repeated.');
  return value;
}

/** Capture before starting a read. A late response cannot reconcile a marker
 * created by another tab after that read began. Works before actions load. */
export function captureContinuationReadbacks(songId:string):Map<string,string> {
  const captured=new Map<string,string>(),prefix=`service-road:audio-plan-continuation:${songId.toLowerCase()}:`,suffix=':observation:v1';
  for(let index=0;index<localStorage.length;index++){
    const storedKey=localStorage.key(index);if(!storedKey?.startsWith(prefix)||!storedKey.endsWith(suffix))continue;
    const id=storedKey.slice(prefix.length,-suffix.length);if(!uuid(id))continue;
    const value=read({songId,id});if(value)captured.set(id.toLowerCase(),value.observationId);
  }
  return captured;
}

/** Save only an observation marker before the POST. This is not an execution
 * request, acknowledgement, permission, or an envelope that may be replayed. */
export function beginContinuationReadback(action:SongConversationAction,baseRevisionId:string,selection:SongAudioPlanSelection|null):string {
  if(read(action))throw new Error('Check the earlier saved continuation before sending another.');
  const now=Date.now(),value:PendingReadback={version:1,observationId:crypto.randomUUID(),songId:action.songId,actionId:action.id,baseRevisionId,selection,
    previousResumeId:action.audioPlanContinuation?.resumeId??null,startedAt:new Date(now).toISOString(),observationDeadline:new Date(now+observationMs).toISOString()};
  localStorage.setItem(key(action.songId,action.id),JSON.stringify(value));
  return value.observationId;
}
export function clearContinuationReadback(action:SongConversationAction,observationId:string):void {
  if(read(action)?.observationId!==observationId)return;
  localStorage.removeItem(key(action.songId,action.id));
}

export function expireContinuationObservation(action:SongConversationAction,now=Date.now()):SongConversationAction {
  const receipt=action.audioPlanContinuation,local=action.continuationReadback;
  return {...action,...(receipt?.status==='pending'&&now>=Date.parse(receipt.observationDeadline)?{audioPlanContinuation:{...receipt,status:'unconfirmed' as const}}:{}),
    ...(local?.status==='pending'&&now>=Date.parse(local.observationDeadline)?{continuationReadback:{...local,status:'unconfirmed' as const}}:{})};
}
export function reconcileContinuationReadback(action:SongConversationAction,observedMarkerId?:string|null):SongConversationAction {
  if(action.kind!=='audio_plan')return action;
  const pending=read(action),receipt=action.audioPlanContinuation;
  // A new exact server epoch safely replaces local observation uncertainty.
  // It does not assert that this tab's POST, rather than another tab, created it.
  if(pending&&pending.observationId===observedMarkerId&&receipt&&!same(receipt.resumeId,pending.previousResumeId))clearContinuationReadback(action,pending.observationId);
  const unresolved=read(action);
  return expireContinuationObservation({...action,continuationReadback:unresolved?{status:'pending',startedAt:unresolved.startedAt,observationDeadline:unresolved.observationDeadline}:undefined});
}
export function continuationOutstanding(action:SongConversationAction|null|undefined):boolean {
  return !!action&&(!!action.continuationReadback||['pending','unconfirmed'].includes(action.audioPlanContinuation?.status??''));
}
export function continuationNeedsRead(action:SongConversationAction|null|undefined,now=Date.now()):boolean {
  return !!action&&[action.audioPlanContinuation,action.continuationReadback].some(receipt=>receipt?.status==='pending'&&now<Date.parse(receipt.observationDeadline));
}
