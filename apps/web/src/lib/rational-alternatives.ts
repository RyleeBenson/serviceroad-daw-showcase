import type {CoproducerProposal} from './control-api';
import {sha256HexV3,type CompositionV3} from './composition-v3.ts';
export async function materializeRationalAlternative(proposal:CoproducerProposal,slot:'A'|'B'|'C'):Promise<CompositionV3>{
 const operation=proposal.operations.find(op=>op.type==='rational_composition_alternatives'),source=proposal.beforeDocument.composition;
 if(!operation||proposal.operations.length!==1||source?.schemaVersion!==3||operation.baseRevisionId.toLowerCase()!==proposal.baseRevisionId.toLowerCase()||await sha256HexV3(source)!==operation.baseCompositionSha256)throw new Error('The alternative set no longer matches its original score.');
 const variant=operation.variants.find(item=>item.slot===slot);if(!variant)throw new Error('The selected musical alternative is unavailable.');
 if(operation.voiceId){
  if(!variant.composition||!variant.events||await sha256HexV3(variant.composition)!==variant.compositionSha256)throw new Error('The saved phrase candidate differs from its server-derived score fingerprint.');
  return structuredClone(variant.composition);
 }
 const score=structuredClone(source);
 for(const change of variant.changes??[]){
  const event=score.events.find(item=>item.id===change.eventId);if(!event||event.occurrenceId!==operation.occurrenceId||event.partId!==operation.partId)throw new Error('An alternative references music outside its selected part.');
  for(const [key,value] of Object.entries(change))if(key!=='eventId'&&value!==null){if(!['midi','pitchesMidi','startBeat','durationBeats','velocity'].includes(key))throw new Error('Unsupported alternative change.');Object.assign(event,{[key]:structuredClone(value)});}
 }
 score.events.sort((a,b)=>{const delta=BigInt(a.startBeat.n)*BigInt(b.startBeat.d)-BigInt(b.startBeat.n)*BigInt(a.startBeat.d);return delta<0n?-1:delta>0n?1:0;});
 delete (score as CompositionV3&{rehearsal?:unknown}).rehearsal;score.reviewState='review_required';
 if(await sha256HexV3(score)!==variant.compositionSha256)throw new Error('The musical alternative differs from its saved score fingerprint.');
 return score;
}
/** Recover a lost Apply acknowledgment with reads only, never a second mutation. */
export async function applyAlternativeWithRecovery(input:{proposal:CoproducerProposal;slot:'A'|'B'|'C';apply:()=>Promise<{plan:import('./control-api').SongPlanRead}>;readPlan:()=>Promise<{plan:import('./control-api').SongPlanRead|null}>;readHistory:()=>Promise<import('./control-api').CoproducerHistory>}){
 try{return {...await input.apply(),recovered:false};}
 catch(error){
  try{
   const [current,history]=await Promise.all([input.readPlan(),input.readHistory()]);
   const operation=input.proposal.operations.find(item=>item.type==='rational_composition_alternatives'),variant=operation?.variants.find(item=>item.slot===input.slot);
   const applied=history.proposals.find(item=>item.id.toLowerCase()===input.proposal.id.toLowerCase()&&item.status==='applied');
   const decision=history.messages.find(item=>item.proposalId?.toLowerCase()===input.proposal.id.toLowerCase()&&item.context?.alternativeDecision?.slot===input.slot)?.context?.alternativeDecision;
   if(variant&&operation&&applied&&current.plan&&applied.appliedRevisionId?.toLowerCase()===current.plan.currentRevision.id.toLowerCase()
    &&decision?.sourcePlanRevisionId.toLowerCase()===input.proposal.baseRevisionId.toLowerCase()&&decision.sourceCompositionSha256===operation.baseCompositionSha256&&decision.chosenCompositionSha256===variant.compositionSha256
    &&current.plan.currentRevision.document.composition?.schemaVersion===3&&await sha256HexV3(current.plan.currentRevision.document.composition)===variant.compositionSha256)return {plan:current.plan,recovered:true};
  }catch{/* Preserve the original failure when read-only reconciliation is unavailable. */}
  throw error;
 }
}
