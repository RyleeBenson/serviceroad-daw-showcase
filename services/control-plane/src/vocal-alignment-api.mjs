import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {getSong} from './repository.mjs';
import {getSongPlan,appendSongPlanRevision,getSongPlanPublication} from './song-plan-repository.mjs';
import {createSongPlanPublication} from './song-plan-publication.mjs';
import {compileVocalAlignmentEdit} from './vocal-alignment-edit.mjs';
import {vocalAlignmentSourceVersions,vocalAlignmentCapabilities} from './vocal-alignment.mjs';
import {vocalAlignmentEditSchema} from './vocal-alignment-schema.mjs';
import {validateSongPlanDocument} from './song-plan.mjs';

const hash=value=>sha256Hex(stableJson(value)),fail=(status,code,message)=>{throw new HttpError(status,code,message);};
/** Pronunciation assets are metadata references only. Check immutable ownership
 * inside the normal writer transaction; no asset is sent to a singer here. */
export async function assertVocalPronunciationAssets({tx,Sql,songId,document}){
  const byId=new Map();
  for(const asset of (document.vocalAlignment?.segments??[]).flatMap(segment=>segment.syllables).map(syllable=>syllable.pronunciationAsset).filter(Boolean)){
    const key=asset.assetId.toLowerCase(),prior=byId.get(key);
    if(prior&&(prior.sha256!==asset.sha256||prior.version!==asset.version))fail(409,'vocal_pronunciation_asset_changed','One pronunciation asset cannot claim conflicting hashes or versions in the same alignment.');
    byId.set(key,asset);
  }
  const assets=[...byId.values()];
  for(const asset of assets){
    if(!tx||!Sql)fail(503,'vocal_asset_validation_unavailable','Pronunciation asset references require transactional ownership validation.');
    const result=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('asset',Sql.UniqueIdentifier,asset.assetId).query('SELECT a.AssetId,a.Sha256 FROM dbo.Assets a WITH(UPDLOCK,HOLDLOCK) INNER JOIN dbo.SongAssets sa WITH(UPDLOCK,HOLDLOCK) ON sa.AssetId=a.AssetId WHERE sa.SongId=@song AND a.AssetId=@asset;');
    if(!result.recordset.some(row=>String(row.AssetId).toLowerCase()===asset.assetId.toLowerCase()&&(Buffer.isBuffer(row.Sha256)?row.Sha256.toString('hex'):String(row.Sha256).toLowerCase())===asset.sha256))fail(409,'vocal_pronunciation_asset_changed','The pronunciation asset must belong to this Song at its exact saved content hash.');
  }
}
export async function dispatchVocalAlignmentRoute({method,pathname,body},{song=getSong,plan=getSongPlan,append=appendSongPlanRevision,publication=getSongPlanPublication,assertAssets=assertVocalPronunciationAssets}={}){
  const match=pathname.match(/^\/v1\/songs\/([^/]+)\/vocal-alignment(?:\/(edit))?$/);if(!match)return null;
  const songId=requireUuid(match[1],'songId');if(!await song(songId))fail(404,'not_found','Song was not found.');
  if(method==='GET'&&!match[2]){const saved=await plan(songId);if(!saved?.currentRevision)fail(404,'not_found','Song Plan was not found.');const {id,document}=saved.currentRevision;return {status:200,body:{planRevisionId:id,compositionHash:document.composition?hash(document.composition):null,alignmentHash:document.vocalAlignment?hash(document.vocalAlignment):null,alignment:document.vocalAlignment??null,sourceVersions:vocalAlignmentSourceVersions(document),capabilities:vocalAlignmentCapabilities,editSchema:vocalAlignmentEditSchema()}};}
  if(method!=='POST'||match[2]!=='edit')return null;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['baseRevisionId','editId','command'].includes(key)))fail(400,'invalid_vocal_edit_request','Use the saved base revision, stable edit identity and complete typed command.');
  const baseRevisionId=requireUuid(body.baseRevisionId,'baseRevisionId'),editId=requireUuid(body.editId,'editId');
  if(!body.command||typeof body.command!=='object'||Array.isArray(body.command))fail(400,'invalid_vocal_edit_request','A typed vocal edit command is required.');
  const expected=createSongPlanPublication({songId,operationId:editId,baseRevisionId,candidateManifestHash:hash(body.command),purpose:'vocal_alignment_edit'});
  const retained=await publication({songId,publication:expected});if(retained)return {status:200,body:{applied:true,reused:true,audioProduced:false,plan:retained}};
  const saved=await plan(songId),revision=saved?.currentRevision;if(!revision)fail(404,'not_found','Song Plan was not found.');
  if(requireUuid(revision.id,'revision.id')!==baseRevisionId)fail(409,'stale_plan_revision','The Song changed before the vocal edit.');
  const command=structuredClone(body.command),compiled=compileVocalAlignmentEdit({document:revision.document,command,baseRevisionId}),document=validateSongPlanDocument(compiled.afterDocument);
  const result=await append({songId,baseRevisionId,document,origin:'user_edit',summary:'Edited exact lyric alignment and vocal notes'}, {publication:expected,beforeWrite:async({tx,Sql,currentPlan,document:actual})=>{
    const current=currentPlan?.currentRevision;if(!current||requireUuid(current.id,'current.id')!==baseRevisionId)fail(409,'stale_plan_revision','The Song changed before saving vocal alignment.');
    const replay=compileVocalAlignmentEdit({document:current.document,command,baseRevisionId});if(stableJson(actual)!==stableJson(replay.afterDocument))fail(409,'vocal_edit_changed','The exact lyric, note or alignment edit changed before publication.');
    await assertAssets({tx,Sql,songId,document:actual});
  }});
  if(result?.stale)fail(409,'stale_plan_revision','The Song changed before saving vocal alignment.');
  if(result?.publication?.status!=='saved'||!result?.publishedRevision?.id)fail(503,'vocal_edit_unconfirmed','Recover the same edit identity to confirm its saved publication.');
  return {status:result.reused?200:201,body:{applied:true,reused:result.reused===true,audioProduced:false,plan:result,receipt:compiled.receipt}};
}
