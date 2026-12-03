import {sql} from './sql.mjs';
import {HttpError,stableJson} from './domain.mjs';
import {productionHash} from './production-decision.mjs';
import {materializeProductionComposition} from './production-compiler.mjs';
import {assertProductionSourceAssetsInTransaction} from './production-source-assets.mjs';

/** Reuse the normal revision writer's serializable transaction. Sources may be
 * evidence even when the edit needs no audio assets; correction races still fail. */
export async function assertProductionCompositionApplicationInTransaction({tx,Sql=sql,currentPlan,document,songId,productionDecisionHash}){
  const current=currentPlan?.currentRevision;
  if(!current?.document?.production||productionHash(current.document.production)!==productionDecisionHash)throw new HttpError(409,'production_decision_changed','The reviewed musical changes changed before Apply.');
  const rows=await new Sql.Request(tx).input('song',Sql.UniqueIdentifier,songId).query(`SELECT r.ReferenceId,r.ContentHash,r.SnapshotJson,r.CreatedAt FROM dbo.MusicReferenceSnapshots r WITH(UPDLOCK,HOLDLOCK)
    WHERE r.SongId=@song AND NOT EXISTS(SELECT 1 FROM dbo.MusicReferenceSnapshots n WITH(UPDLOCK,HOLDLOCK) WHERE n.SongId=r.SongId AND n.SupersedesReferenceId=r.ReferenceId) ORDER BY r.CreatedAt,r.ReferenceId;`);
  const references=rows.recordset.map(row=>({...JSON.parse(row.SnapshotJson),id:String(row.ReferenceId).toLowerCase(),contentHash:row.ContentHash,createdAt:row.CreatedAt}));
  await assertProductionSourceAssetsInTransaction({tx,Sql,songId,references});
  const replay=materializeProductionComposition({source:{songId,baseRevisionId:current.id,reviewedBaseRevisionId:current.parentRevisionId,document:current.document,references}});
  if(stableJson(replay.afterDocument)!==stableJson(document))throw new HttpError(409,'production_composition_application_changed','The composition command batch or source/protection evidence changed before Apply.');
  return true;
}
