import {HttpError,requireUuid} from './domain.mjs';
import {getSong} from './repository.mjs';
import {getSongPlan} from './song-plan-repository.mjs';
import {listMusicReferences} from './phase-a-repository.mjs';
import {productionHash} from './production-decision.mjs';
import {configuredProductionStages} from './production-stage-runtime.mjs';
import {productionStageView} from './production-stage-core.mjs';

const fail=(status,code,message)=>{throw new HttpError(status,code,message);};
function requestBody(body,fields){if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!fields.includes(key)))fail(400,'invalid_production_stage_request','Use only the exact saved candidate or source identity.');return body;}
export async function dispatchProductionStageRoute({method,pathname,body,query={},idempotencyKey,identity},{song=getSong,plan=getSongPlan,references=listMusicReferences,stages}={}){
 const match=pathname.match(/^\/v1\/songs\/([^/]+)\/production-stages(?:\/([^/]+)(?:\/(run|cancel|keep))?)?$/);
 if(!match)return null;
 stages??=configuredProductionStages();
 const songId=requireUuid(match[1],'songId'),id=match[2]?requireUuid(match[2],'candidateId'):null,action=match[3];
 if(!await song(songId))fail(404,'not_found','Song was not found.');
 if(method==='GET'&&!action){
  if(id){const candidate=await stages.get(songId,id);if(!candidate)fail(404,'not_found','Staged candidate was not found.');return {status:200,body:{candidate:productionStageView(candidate)}};}
  if(Object.keys(query).some(key=>!['limit','cursor'].includes(key)))fail(400,'invalid_production_stage_request','Use a bounded candidate history page.');
  const page=await stages.list(songId,{limit:query.limit===undefined?5:Number(query.limit),cursor:query.cursor??null});return {status:200,body:{candidates:page.candidates,cursor:page.cursor}};
 }
 if(method!=='POST')return null;
 if(!id){
  requestBody(body,['planRevisionId','productionDecisionHash']);
  const revisionId=requireUuid(body.planRevisionId,'planRevisionId');
  if(!/^[a-f0-9]{64}$/.test(body.productionDecisionHash??''))fail(400,'invalid_production_stage_request','Use the exact reviewed decision hash.');
  const retained=await stages.find({songId,requestKey:idempotencyKey,baseRevisionId:revisionId,decisionHash:body.productionDecisionHash});
  if(retained)return {status:200,body:{candidate:productionStageView(retained),reused:true}};
  const saved=await plan(songId),revision=saved?.currentRevision;
  if(!revision||revision.id.toLowerCase()!==revisionId)fail(409,'production_stage_stale','The source Song revision changed before staging.');
  if(!revision.document.production||productionHash(revision.document.production)!==body.productionDecisionHash)fail(409,'production_stage_stale','The reviewed production decision changed before staging.');
  const result=await stages.create({source:{songId,baseRevisionId:revisionId,reviewedBaseRevisionId:revision.parentRevisionId??null,document:revision.document,references:await references(songId)},requestKey:idempotencyKey});
  return {status:result.reused?200:201,body:{candidate:productionStageView(result.candidate),reused:result.reused}};
 }
 if(!action)return null;
 requestBody(body??{},[]);
 if(action==='keep'){const result=await stages.keep(songId,id);return {status:result.reused?200:201,body:{candidate:productionStageView(result.candidate),plan:result.plan,reused:result.reused}};}
 return {status:200,body:{candidate:productionStageView(await stages[action](songId,id,...(action==='run'?[{identity}]:[])))}};
}
