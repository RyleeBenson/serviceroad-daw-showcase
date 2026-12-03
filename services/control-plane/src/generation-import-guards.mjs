import {HttpError,requireUuid} from './domain.mjs';
import {songPlanDocumentHash} from './song-plan-publication.mjs';

const mismatch=message=>{throw new HttpError(409,'generation_import_source_changed',message);};
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
/** Optional pinned imports use the same serializable transaction as their Takes.
 * The caller reconciles an existing import identity before this current-root gate. */
export async function assertGenerationImportSources(tx,input,Sql){
 if(input.expectedSongPlan===undefined&&input.expectedSourceAssets===undefined)return;
 const songId=requireUuid(input.songId,'songId'),expected=input.expectedSongPlan;
 if(!expected||Object.keys(expected).some(key=>!['revisionId','documentSha256'].includes(key))||!hash(expected.documentSha256))throw new HttpError(400,'invalid_generation_import_binding','A pinned import requires its exact Song revision and document hash.');
 const revisionId=requireUuid(expected.revisionId,'expectedSongPlan.revisionId');
 const sources=input.expectedSourceAssets;
 if(!Array.isArray(sources)||!sources.length||sources.length>128)throw new HttpError(400,'invalid_generation_import_binding','A pinned import requires one to 128 original source identities.');
 const seen=new Set();
 for(const source of sources){
  const id=requireUuid(source?.assetId,'expectedSourceAssets.assetId');
  if(seen.has(id)||!hash(source.sha256)||Object.keys(source).some(key=>!['assetId','sha256','decodeSampleRateHz','sampleCount'].includes(key)))throw new HttpError(400,'invalid_generation_import_binding','Import source identities must be unique and hash-pinned.');
  for(const key of ['decodeSampleRateHz','sampleCount'])if(source[key]!==undefined&&(!Number.isSafeInteger(source[key])||source[key]<1))throw new HttpError(400,'invalid_generation_import_binding','Source decoded bounds must be positive integers.');
  seen.add(id);
 }
 const current=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).query(`SELECT p.CurrentRevisionId,r.DocumentJson
  FROM dbo.SongPlans p WITH (UPDLOCK,HOLDLOCK)
  JOIN dbo.PlanRevisions r WITH (UPDLOCK,HOLDLOCK) ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId
  WHERE p.SongId=@song;`);
 const row=current.recordset[0];
 let document;try{document=row&&JSON.parse(row.DocumentJson);}catch{mismatch('The current Song document cannot be verified.');}
 if(!row||row.CurrentRevisionId?.toLowerCase()!==revisionId||songPlanDocumentHash(document)!==expected.documentSha256)mismatch('The Song changed before these source-derived recordings could be published. Retain their bytes and review against the original revision.');
 for(const source of sources){
  const result=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).input('asset',Sql.UniqueIdentifier,source.assetId).query(`SELECT a.Sha256,s.DecodeSampleRateHz,s.SampleCount
   FROM dbo.SongAudioAssets s WITH (UPDLOCK,HOLDLOCK)
   JOIN dbo.Assets a WITH (UPDLOCK,HOLDLOCK) ON a.AssetId=s.AssetId
   WHERE s.SongId=@song AND s.AssetId=@asset
    AND EXISTS(SELECT 1 FROM dbo.SongAssets l WITH (UPDLOCK,HOLDLOCK) WHERE l.SongId=@song AND l.AssetId=@asset);`);
  const saved=result.recordset[0],savedHash=Buffer.isBuffer(saved?.Sha256)?saved.Sha256.toString('hex'):String(saved?.Sha256??'');
  if(!saved||savedHash!==source.sha256||source.decodeSampleRateHz!==undefined&&Number(saved.DecodeSampleRateHz)!==source.decodeSampleRateHz||source.sampleCount!==undefined&&Number(saved.SampleCount)!==source.sampleCount)mismatch('An original source, decoded identity or Song ownership changed before publication.');
 }
}
