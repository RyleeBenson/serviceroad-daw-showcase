import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {getSong} from './repository.mjs';
import {getSongPlan,appendSongPlanRevision,getSongPlanPublication} from './song-plan-repository.mjs';
import {createSongPlanPublication} from './song-plan-publication.mjs';
import {compileSongProtectionEdit,validateSongProtectionCommand} from './song-protection-edit.mjs';
import {songProtectionCapabilities} from './song-protections.mjs';
const hash=value=>sha256Hex(stableJson(value)),fail=(status,code,message)=>{throw new HttpError(status,code,message);};

/** The same saved Song, revision writer and transaction guards as ordinary edits.
 * Publication lookup happens before current-base admission for lost-ACK recovery. */
export async function dispatchSongProtectionRoute({method,pathname,body},{song=getSong,plan=getSongPlan,append=appendSongPlanRevision,publication=getSongPlanPublication}={}){
 const match=pathname.match(/^\/v1\/songs\/([^/]+)\/protections(?:\/(edit))?$/);if(!match)return null;
 const songId=requireUuid(match[1],'songId');if(!await song(songId))fail(404,'not_found','Song was not found.');
 if(method==='GET'&&!match[2]){
  const saved=await plan(songId);if(!saved?.currentRevision)fail(404,'not_found','Song Plan was not found.');
  return {status:200,body:{planRevisionId:saved.currentRevision.id,protections:saved.currentRevision.document.protections??{schemaVersion:1,entries:[]},capabilities:songProtectionCapabilities}};
 }
 if(method!=='POST'||match[2]!=='edit')return null;
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['baseRevisionId','editId','command'].includes(key)))fail(400,'invalid_protection_request','Use the saved base revision, stable edit identity and one explicit protection command.');
 const baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId'),editId=requireUuid(body.editId,'editId'),command=validateSongProtectionCommand(body.command);
 const expected=createSongPlanPublication({songId,operationId:editId,baseRevisionId,candidateManifestHash:hash(command),purpose:'song_protection_edit'});
 const retained=await publication({songId,publication:expected});if(retained)return {status:200,body:{applied:true,reused:true,plan:retained}};
 const saved=await plan(songId),revision=saved?.currentRevision;if(!revision)fail(404,'not_found','Song Plan was not found.');
 if(requireUuid(revision.id,'revision.id')!==baseRevisionId)fail(409,'stale_plan_revision','The Song changed before this protection edit. Reload its current version.');
 const document=compileSongProtectionEdit({document:revision.document,command,baseRevisionId});
 const result=await append({songId,baseRevisionId,document,origin:'user_edit',summary:command.action==='add'?`Protected ${command.class} in ${command.scope.occurrenceId} / ${command.scope.partId}`:'Explicitly unlocked selected musical protection'}, {publication:expected,beforeWrite:({currentPlan,document:actual})=>{
  const current=currentPlan?.currentRevision;if(!current||requireUuid(current.id,'current.id')!==baseRevisionId)fail(409,'stale_plan_revision','The Song changed before saving protection.');
  const replay=compileSongProtectionEdit({document:current.document,command,baseRevisionId});
  if(stableJson(actual)!==stableJson(replay))fail(409,'song_protection_edit_changed','The exact saved baseline or unlock changed before publication.');
 }});
 if(result?.stale)fail(409,'stale_plan_revision','The Song changed before saving protection.');
 if(result?.invalidPlanAsset||result?.invalidPlanContext)fail(409,'song_protection_context_changed','A saved source or Song dependency changed before protection could be saved.');
 if(result?.publication?.status!=='saved'||!result?.publishedRevision?.id)fail(503,'song_protection_unconfirmed','Recover this same edit identity to confirm its saved publication.');
 return {status:result.reused?200:201,body:{applied:true,reused:result.reused===true,plan:result}};
}
