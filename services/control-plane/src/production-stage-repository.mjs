import {HttpError} from './domain.mjs';
import {productionHash} from './production-decision.mjs';
import {assertProductionSourceAssetsInTransaction} from './production-source-assets.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {withDb,sql} from './sql.mjs';

export async function assertProductionStageAdmission({source,graph=null},{database=withDb,Sql=sql}={}){
 return database(async pool=>{
  const tx=new Sql.Transaction(pool);await tx.begin(Sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
   const result=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,source.songId).query(`SELECT p.CurrentRevisionId,r.DocumentJson FROM dbo.SongPlans p WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.PlanRevisions r WITH(UPDLOCK,HOLDLOCK) ON r.PlanId=p.PlanId AND r.PlanRevisionId=p.CurrentRevisionId WHERE p.SongId=@song;`);
   const row=result.recordset[0],current=row?{id:String(row.CurrentRevisionId).toLowerCase(),document:JSON.parse(row.DocumentJson)}:null;
   await assertProductionStagesInTransaction({tx,Sql,currentPlan:{currentRevision:current},document:source.document,songId:source.songId,source,graph:graph??{decisionHash:productionHash(source.document.production)},candidateManifest:{documentHash:productionHash(source.document)}});
   await tx.commit();return true;
  }catch(error){await tx.rollback().catch(()=>{});throw error;}
 });
}

/** Runs only inside the existing serializable Plan append transaction. No SQL
 * transaction spans staged work. This rechecks current source snapshots and
 * asset ownership/decoded ranges under the same locks as accepted publication. */
export async function assertProductionStagesInTransaction({tx,Sql,currentPlan,document,songId,source,graph,candidateManifest}){
 const reject=message=>{throw new HttpError(409,'production_stage_stale',message);};
 const current=currentPlan?.currentRevision;
 if(!current||current.id.toLowerCase()!==source.baseRevisionId||productionHash(current.document)!==productionHash(source.document)||(graph.schemaVersion!==3&&productionHash(current.document.production)!==graph.decisionHash))reject('The exact source Song or reviewed decision changed before Keep.');
 if(productionHash(document)!==candidateManifest.documentHash)reject('The verified candidate changed before Keep.');
 const result=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).query(`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
  WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;`);
 const references=result.recordset.map(row=>({...JSON.parse(row.SnapshotJson),id:String(row.ReferenceId).toLowerCase(),contentHash:row.ContentHash,createdAt:row.CreatedAt}));
 // Dates are transport metadata, not immutable reference content. The IDs and
 // content hashes are compared independently from their SQL JSON snapshots.
 const identity=items=>items.map(item=>({id:item.id.toLowerCase(),contentHash:item.contentHash})).sort((a,b)=>a.id.localeCompare(b.id));
 if(productionHash(identity(references))!==productionHash(identity(source.references)))reject('The original reference selection or corrected evidence changed before Keep.');
 await assertProductionSourceAssetsInTransaction({tx,Sql,songId,references:source.references});
 assertSongRevisionPreservation(current.document,document);
 return true;
}
