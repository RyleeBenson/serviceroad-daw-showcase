import {HttpError,requireUuid,stableUuid} from './domain.mjs';
import {getSong} from './repository.mjs';
import {getSongPlan,appendSongPlanRevision,getSongPlanPublication} from './song-plan-repository.mjs';
import {createSongPlanPublication} from './song-plan-publication.mjs';
import {listMusicReferences} from './phase-a-repository.mjs';
import {validateSongPlanDocument} from './song-plan.mjs';
import {productionHash} from './production-decision.mjs';
import {materializeProductionComposition,compileProductionDecision} from './production-compiler.mjs';
import {assertProductionCompositionApplicationInTransaction} from './production-composition-repository.mjs';

const fail=(status,code,message)=>{throw new HttpError(status,code,message);};
/** No provider dispatch. Proposal save and deliberate symbolic Apply are distinct.
 * Idempotent publication readback precedes the current-base check, including when
 * another valid edit has advanced the Song after a lost acknowledgement. */
export async function dispatchProductionCompositionRoute({method,pathname,body},{song=getSong,plan=getSongPlan,references=listMusicReferences,append=appendSongPlanRevision,publication=getSongPlanPublication,assertInTransaction=assertProductionCompositionApplicationInTransaction}={}){
  const match=pathname.match(/^\/v1\/songs\/([^/]+)\/production-composition(?:\/(apply))?$/);
  if(!match)return null;
  const songId=requireUuid(match[1],'songId');
  if(!await song(songId))fail(404,'not_found','Song was not found.');
  if(method==='GET'&&!match[2]){
    const saved=await plan(songId);if(!saved?.currentRevision)fail(404,'not_found','Song Plan was not found.');
    const revision=saved.currentRevision;
    if(!revision.document.production)fail(409,'production_decision_missing','Save a production proposal before reviewing musical changes.');
    const report=compileProductionDecision({source:{songId,baseRevisionId:revision.id,reviewedBaseRevisionId:revision.parentRevisionId,document:revision.document,references:await references(songId)}});
    return {status:200,body:{planRevisionId:revision.id,productionDecisionHash:productionHash(revision.document.production),compilation:report}};
  }
  if(method!=='POST'||match[2]!=='apply')return null;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!['planRevisionId','productionDecisionHash'].includes(key)))fail(400,'invalid_production_composition_request','Use the saved revision and exact reviewed production decision.');
  const baseRevisionId=requireUuid(body.planRevisionId,'planRevisionId'),decisionHash=body.productionDecisionHash;
  if(typeof decisionHash!=='string'||!/^[a-f0-9]{64}$/.test(decisionHash))fail(400,'invalid_production_composition_request','Use the exact reviewed production decision SHA-256.');
  const expectedPublication=createSongPlanPublication({songId,operationId:stableUuid(`production-composition-apply:v1:${songId}:${baseRevisionId}:${decisionHash}`),baseRevisionId,candidateManifestHash:decisionHash,purpose:'production_composition_apply'});
  const recovered=await publication({songId,publication:expectedPublication});
  if(recovered)return {status:200,body:{applied:true,reused:true,audioProduced:false,plan:recovered,application:recovered.publishedRevision.document.production.application}};
  const saved=await plan(songId),revision=saved?.currentRevision;
  if(!revision)fail(404,'not_found','Song Plan was not found.');
  if(requireUuid(revision.id,'revision.id')!==baseRevisionId)fail(409,'stale_plan_revision','The Song changed before these musical changes could be applied.');
  if(!revision.document.production||productionHash(revision.document.production)!==decisionHash)fail(409,'production_decision_changed','Review the exact saved musical changes before Apply.');
  const materialized=materializeProductionComposition({source:{songId,baseRevisionId,reviewedBaseRevisionId:revision.parentRevisionId,document:revision.document,references:await references(songId)}});
  const document=validateSongPlanDocument(materialized.afterDocument);
  const result=await append({songId,baseRevisionId,document,origin:'user_edit',summary:'Applied reviewed composition changes'}, {publication:expectedPublication,beforeWrite:({tx,Sql,currentPlan,document:actual})=>assertInTransaction({tx,Sql,currentPlan,document:actual,songId,productionDecisionHash:decisionHash})});
  if(result?.stale)fail(409,'stale_plan_revision','The Song changed before these musical changes could be saved.');
  if(result?.invalidPlanAsset||result?.invalidPlanContext)fail(409,'production_source_changed','A source, protected region or Song reference changed before Apply.');
  if(result?.publication?.status!=='saved'||!result?.publishedRevision?.id)fail(503,'production_apply_unconfirmed','The composition publication requires confirmed saved-revision readback. Recover the same Apply request.');
  return {status:result.reused?200:201,body:{applied:true,reused:result.reused===true,audioProduced:false,plan:result,application:materialized.application}};
}
