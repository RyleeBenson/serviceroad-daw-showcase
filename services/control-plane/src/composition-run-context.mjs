import {compositionEvidenceStore} from './composition-evidence-store.mjs';
import {buildCompositionUnitContext} from './composition-unit-context.mjs';
import {assembleCompositionV3} from './composition-v3.mjs';
import {sha256Hex,stableJson} from './domain.mjs';
import {encodeCompositionEventTable} from './composition-event-table.mjs';

const hash=value=>sha256Hex(stableJson(value));
const bytes=value=>Buffer.byteLength(stableJson(value),'utf8');

/** Recover only authenticated completion receipts; compare their complete musical value. */
export async function loadCompositionUnitPromptContext({run,unit,evidenceStore=compositionEvidenceStore}){
  const validationContext={
    planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,runId:run.id,occurrenceId:unit.occurrenceId
  };
  let best=buildCompositionUnitContext({retainedUnit:unit,validationContext});
  for(const attempt of [...(run.state.attempts||[])].reverse()){
    if(attempt.stage!==`occurrence:${unit.occurrenceId}`||attempt.status!=='completed')continue;
    let receipt,auditedRevalidation=false;
    try{
      receipt=await evidenceStore.recover({runId:run.id,attemptId:attempt.id});
      if(!receipt&&attempt.revalidatedRetainedOutput===true&&evidenceStore.readCompleted){
        receipt=await evidenceStore.readCompleted({runId:run.id,attemptId:attempt.id});
        auditedRevalidation=true;
      }
    }
    catch(error){
      best.proof.receiptRecoveryError=String(error.code||error.name||'receipt_recovery_failed');
      continue;
    }
    if(!receipt?.output)continue;
    const rawHash=hash(receipt.output);
    if((auditedRevalidation&&!attempt.outputSha256)||(attempt.outputSha256&&attempt.outputSha256!==rawHash)){
      best.proof.receiptRecoveryError='attempt_output_hash_mismatch';
      continue;
    }
    const occurrenceIndex=run.state.planDocument.musicalPlan.occurrences.findIndex(item=>item.id===unit.occurrenceId);
    const precedingIds=new Set(run.state.planDocument.musicalPlan.occurrences.slice(0,occurrenceIndex).map(item=>item.id));
    const candidate=buildCompositionUnitContext({retainedUnit:unit,rawOutput:receipt.output,validationContext,
      contractVersion:attempt.authoringContractVersion??1,priorUnits:run.state.units.filter(item=>precedingIds.has(item.occurrenceId))});
    if(candidate.proof.selectedJsonBytes<best.proof.selectedJsonBytes){
      best=candidate;best.proof.attemptId=attempt.id;
    }
  }
  return best;
}

/** A compact complete score is usable only after exact whole-score reconstruction. */
export async function loadCompositionScorePromptContext({run,evidenceStore=compositionEvidenceStore}){
  if(!Array.isArray(run.state.units)||!run.state.units.length)return null;
  const state=run.state;
  const reconstructed=assembleCompositionV3({
    planDocument:state.planDocument,planRevisionId:state.baseRevisionId,
    planSha256:state.planSha256,runId:run.id,planReviewId:run.reviewId,
    referenceSetSha256:state.referenceSetSha256,units:state.units,
    ...(state.compositionTitle!==undefined?{title:state.compositionTitle}:{})
  });
  const compositionSha256=hash(state.composition);
  if(hash(reconstructed)!==compositionSha256||compositionSha256!==state.compositionSha256)
    throw new Error('The retained units do not reconstruct the exact saved composition.');
  const contexts=await Promise.all(state.units.map(unit=>loadCompositionUnitPromptContext({run,unit,evidenceStore})));
  const unitSources=contexts.map((context,index)=>({
    occurrenceId:state.units[index].occurrenceId,
    globalStartBeat:state.composition.occurrences.find(item=>item.id===state.units[index].occurrenceId).startBeat,
    events:context.unit.events,
    ...(context.unit.patterns?{patterns:context.unit.patterns}:{})
  }));
  const expandedEventBytes=bytes({events:state.composition.events}),selectedEventBytes=bytes({unitSources});
  const table=encodeCompositionEventTable(state.composition.events);
  if(table&&table.proof.selectedEventBytes<Math.min(expandedEventBytes,selectedEventBytes))
    return{...table,proof:{...table.proof,compositionSha256}};
  if(selectedEventBytes>=expandedEventBytes)return null;
  return {unitSources,proof:{
    encoding:'exact_occurrence_units_v1',compositionSha256,
    expandedEventBytes,selectedEventBytes,savedBytes:expandedEventBytes-selectedEventBytes,
    units:contexts.map(context=>context.proof)
  }};
}
