import {HttpError,requireUuid,stableJson} from './domain.mjs';
import {createSongProtection,validateSongProtections} from './song-protections.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';
import {validateSongPlanDocument} from './song-plan.mjs';

const fail=(code,message)=>{throw new HttpError(409,code,message);};
export function validateSongProtectionCommand(command){
 const keys=command?.action==='add'?['action','id','class','scope','sampleRateHz']:['action','id'];
 if(!command||typeof command!=='object'||Array.isArray(command)||!['add','remove'].includes(command.action)||Object.keys(command).some(key=>!keys.includes(key)))throw new HttpError(400,'invalid_protection_command','Choose an explicit add or remove protection command; music and baseline edits are not permitted here.');
 requireUuid(command.id,'protection.id');
 if(command.action==='add'&&(!command.scope||typeof command.scope!=='object'||Array.isArray(command.scope)||Object.keys(command.scope).some(key=>!['occurrenceId','partId'].includes(key))||typeof command.scope.occurrenceId!=='string'||typeof command.scope.partId!=='string'))throw new HttpError(400,'invalid_protection_command','Select an exact saved occurrence and part.');
 return structuredClone(command);
}
/** The server snapshots only saved content. Unlock is its own revision; this
 * command cannot combine removing a promise with changing its protected music. */
export function compileSongProtectionEdit({document,command:raw,baseRevisionId}){
 const command=validateSongProtectionCommand(raw),after=structuredClone(document);
 const entries=structuredClone(validateSongProtections(document)?.entries??[]);
 const index=entries.findIndex(entry=>entry.id.toLowerCase()===command.id.toLowerCase());
 if(command.action==='remove'){
  if(index<0)fail('song_protection_missing','This protection is no longer present. Reload the current Song.');
  entries.splice(index,1);
 }else{
  if(index>=0)fail('song_protection_exists','This protection identity already exists.');
  const entry=createSongProtection(document,{id:command.id,class:command.class,scope:command.scope,...(command.sampleRateHz===undefined?{}:{sampleRateHz:command.sampleRateHz})});
  if(entries.some(value=>value.class===entry.class&&stableJson(value.scope)===stableJson(entry.scope)&&value.sampleRateHz===entry.sampleRateHz))fail('song_protection_exists','This exact scope and protection are already saved.');
  entries.push(entry);
 }
 after.protections={schemaVersion:1,entries};
 supersedeAppliedProduction(document,after,{baseRevisionId});
 if(document.rootDependencies)after.rootDependencies=rebindSongRootDependencies(document,after);
 assertSongRevisionPreservation(document,after);
 return validateSongPlanDocument(after);
}
