import {ownerInputEvidence} from './owner-input-evidence.mjs';
import {withDb,sql} from './sql.mjs';
import {HttpError,requireUuid,stableJson} from './domain.mjs';
import {bindPlanningOwnerInput,resolveMusicalPlanOwnerInput,validateMusicalPlanOwnerInput} from './musical-plan-owner-input.mjs';

/** Recover only a persisted user request explicitly linked by a completed
 * server notice to this exact saved revision. No latest-message heuristic. */
export async function readPlanningOwnerInputForRevision({songId,revisionId},{database=withDb,Sql=sql}={}) {
 const song=requireUuid(songId,'songId'),revision=requireUuid(revisionId,'revisionId');
 return database(async pool=>{
  const rows=await pool.request().input('song',Sql.UniqueIdentifier,song).input('revision',Sql.UniqueIdentifier,revision).query(`
    SELECT DISTINCT TOP (2) owner.MessageId,owner.Content,owner.ContextJson
    FROM dbo.CoproducerMessages notice
    JOIN dbo.CoproducerMessages owner ON owner.MessageId=TRY_CONVERT(uniqueidentifier,JSON_VALUE(notice.ContextJson,'$.requestMessageId')) AND owner.SongId=notice.SongId AND owner.ThreadId=notice.ThreadId
    JOIN dbo.PlanRevisions revision ON revision.PlanRevisionId=@revision
    JOIN dbo.SongPlans sp ON sp.PlanId=revision.PlanId AND sp.SongId=@song
    WHERE notice.SongId=@song AND notice.Role='assistant' AND notice.Kind='notice'
      AND JSON_VALUE(notice.ContextJson,'$.phaseAPlanning')='true'
      AND JSON_VALUE(notice.ContextJson,'$.planningStatus')='completed'
      AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(notice.ContextJson,'$.planRevisionId'))=@revision
      AND owner.Role='user' AND owner.Kind='request' AND JSON_VALUE(owner.ContextJson,'$.phaseAPlanning')='true';`);
  if(rows.recordset.length!==1)return null;
  const row=rows.recordset[0],context=JSON.parse(row.ContextJson);
  if(typeof row.Content!=='string'||typeof context.planningInput?.style!=='string')return null;
  return {brief:row.Content,style:context.planningInput.style,songId:song,baseRevisionId:requireUuid(context.basePlanRevisionId,'planning baseRevisionId'),requestMessageId:requireUuid(row.MessageId,'requestMessageId')};
 });
}
export async function canonicalProductionDocument({songId,revisionId,document},readLegacy=readPlanningOwnerInputForRevision,isAttested=ownerInputEvidence.isAttested) {
 const claimed=resolveMusicalPlanOwnerInput(document.musicalPlan);
 const known=claimed&&await isAttested(songId,claimed)?claimed:null;
 if(known?.brief!==null&&known?.brief!==undefined)return {document:structuredClone(document),ownerInput:known,restored:false};
 // A partial deliberate owner edit is not replaced with older request fields.
 if(known)throw new HttpError(409,'production_owner_direction_required','Save your exact music direction before preparing production choices. The legacy plan summary is not authenticated owner intent.');
 const original=await readLegacy({songId,revisionId});
 if(!original)throw new HttpError(409,'production_owner_direction_required','The original owner direction could not be tied to this saved revision. Save your intended brief without rewriting the music before preparing production choices.');
 const musicalPlan=bindPlanningOwnerInput(document.musicalPlan,original);
 return {document:{...structuredClone(document),musicalPlan},ownerInput:musicalPlan.ownerInput,restored:true};
}
export async function documentWithRetainedOwnerInput(document,ownerInput,{songId,isAttested=ownerInputEvidence.isAttested}={}) {
 const exact=validateMusicalPlanOwnerInput(ownerInput);
 if(!await isAttested(songId,exact))throw new HttpError(409,'production_owner_direction_required','The retained owner direction has no server issuance receipt and remains unaccepted.');
 const claimed=resolveMusicalPlanOwnerInput(document.musicalPlan);
 const current=claimed&&await isAttested(songId,claimed)?claimed:null;
 if(current){if(stableJson(current)!==stableJson(exact))throw new HttpError(409,'production_owner_direction_changed','The saved owner direction changed.');return structuredClone(document);}
 if(exact.provenance.origin!=='owner_planning_request'||exact.brief===null||exact.style===null)throw new HttpError(409,'production_owner_direction_changed','Unbound legacy direction cannot be promoted to owner authority.');
 return {...structuredClone(document),musicalPlan:bindPlanningOwnerInput(document.musicalPlan,{brief:exact.brief,style:exact.style,...exact.provenance})};
}
