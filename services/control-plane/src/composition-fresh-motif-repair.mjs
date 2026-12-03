import {HttpError,sha256Hex,stableJson} from './domain.mjs';
import {compileAuthoredCompositionUnit} from './composition-authoring-engine.mjs';
import {buildCompositionMotifReceiptRepairRequest,applyCompositionMotifReceiptRepair} from './composition-motif-repair.mjs';
import {referenceSetHash} from './musical-plan.mjs';
import {musicalReferenceContext} from './music-reference-context.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>stableJson(a)===stableJson(b);
const requireProof=(condition,message)=>{if(!condition)throw new HttpError(409,'composition_motif_receipt_origin_invalid',message);};
const completedEvidence=evidence=>evidence?.status==='completed'&&Number.isInteger(evidence.httpStatus)&&evidence.httpStatus>=200&&evidence.httpStatus<300&&evidence.requestedModel==='gpt-6-luna'&&evidence.resolvedModel==='gpt-6-luna'&&evidence.reasoningEffort==='max'&&!['unknown','failed','error'].includes(evidence.outcome);
const relationFailure=error=>error?.code==='invalid_plan'&&/^document\.composition\.motifPlacements: motif .+ (?:cannot be introduced after its first placement|must have an earlier placement before (?:repeat|return|variation|development))\.$/.test(error.message??'');

// Inputs are immutable start/completion receipts, never an audit's self-hashed
// candidate. Both execution and SQL origin replay use this exact reconstruction.
export function buildFreshCompositionMotifRepair({run,sourceAttempt,started,completion,priorUnits}){
  const state=run.state,raw=completion?.output,evidence=completion?.evidence,input=started?.input;
  requireProof(sourceAttempt?.stage===`occurrence:${raw?.occurrenceId}`&&sourceAttempt.validationFailed===true
    &&sourceAttempt.status==='failed'&&sourceAttempt.outputSha256===hash(raw)
    &&input&&typeof started.instructions==='string'&&completedEvidence(evidence)&&same(evidence.input,input)&&evidence.instructions===started.instructions,
  'The metadata successor requires its exact failed authoring start and completed response.');
  requireProof(input.runId===run.id&&input.planRevisionId===state.baseRevisionId&&input.planSha256===state.planSha256
    &&input.occurrenceId===raw.occurrenceId&&(input.authoringContractVersion??1)===(sourceAttempt.authoringContractVersion??1)&&same(input.plan,state.planDocument.musicalPlan)
    &&same(input.references,musicalReferenceContext(state.references))&&state.referenceSetSha256===referenceSetHash(state.references),
  'The completed authoring request no longer matches this run, Plan, or references.');
  requireProof(typeof evidence.requestSha256==='string'&&/^[a-f0-9]{64}$/.test(evidence.requestSha256)
    &&Array.isArray(evidence.output),'The authoring completion is missing its authenticated provider evidence.');
  let parsed;
  try{parsed=JSON.parse(evidence.output.flatMap(item=>item.content??[]).filter(item=>item.type==='output_text').map(item=>item.text).join(''));}catch{}
  requireProof(same(parsed,raw),'The parsed authoring response differs from the completed provider output.');
  const occurrenceId=raw.occurrenceId,index=state.planDocument.musicalPlan.occurrences.findIndex(item=>item.id===occurrenceId);
  requireProof(index>=0&&priorUnits.length===index&&priorUnits.every((unit,i)=>unit.occurrenceId===state.planDocument.musicalPlan.occurrences[i].id),
    'The correction requires the exact complete preceding section prefix.');
  const options={planDocument:state.planDocument,planRevisionId:state.baseRevisionId,planSha256:state.planSha256,
    runId:run.id,occurrenceId,priorUnits,references:state.references,compile:true,allowMotifRelationRepair:true};
  let candidate,sourceCompilation;
  try{compileAuthoredCompositionUnit(raw,{...options,contractVersion:sourceAttempt.authoringContractVersion??1});}
  catch(error){if(!relationFailure(error)||!error.compositionMotifCandidate)throw error;candidate=error.compositionMotifCandidate;sourceCompilation=error.compositionMotifCompilation;}
  requireProof(candidate,'The saved authoring response has no eligible chronology-only failure.');
  const originalUnits=[...structuredClone(priorUnits),candidate];
  const request=buildCompositionMotifReceiptRepairRequest({planDocument:state.planDocument,originalUnits,palette:state.palette,targetOccurrenceId:occurrenceId});
  requireProof(request,'The saved response has no bounded metadata correction.');
  const binding={sourceStage:sourceAttempt.stage,sourceAttemptId:sourceAttempt.id,sourceRequestSha256:hash(started),
    sourceCompletionSha256:hash(completion),rawUnitSha256:hash(raw),runId:run.id,planRevisionId:state.baseRevisionId,
    planSha256:state.planSha256,planReviewId:run.reviewId,referenceSetSha256:state.referenceSetSha256,referencesSha256:hash(state.references),
    priorUnitsSha256:hash(priorUnits)};
  request.input.motifRepairBinding=binding;
  const stage=`${sourceAttempt.stage}:motif_receipts:${hash(raw).slice(0,16)}`;
  return {stage,request,validate(response){
    const repaired=applyCompositionMotifReceiptRepair({planDocument:state.planDocument,originalUnits,targetOccurrenceId:occurrenceId,response});
    const result=compileAuthoredCompositionUnit(repaired.unit,{...options,contractVersion:1});
    const withoutMotifs=unit=>{const copy=structuredClone(unit);delete copy.motifs;return copy;};
    requireProof(same(withoutMotifs(result.unit),withoutMotifs(candidate))&&same(repaired.correctedUnits.slice(0,-1),priorUnits),
      'Metadata recompilation changed authored music or previous sections.');
    Object.assign(result,sourceCompilation);
    result.motifReceiptCorrection={...repaired.audit,...binding,correctionStage:stage,correctionRequestSha256:hash(request),validatedUnitSha256:hash(result.unit)};
    return result;
  }};
}

export function authenticateFreshCompositionMotifCorrection({repair,attempt,started,completion}){
  requireProof(attempt?.stage===repair.stage&&attempt.status==='completed'&&attempt.validationFailed!==true
    &&same(started?.input,repair.request.input)&&started?.instructions===repair.request.instructions
    &&same(completion?.evidence?.input,started.input)&&completion.evidence.instructions===started.instructions
    &&completedEvidence(completion.evidence)&&attempt.outputSha256===hash(completion.output),
    'The metadata correction must have its exact completed request and response receipts.');
  let parsed;
  try{parsed=JSON.parse(completion.evidence.output.flatMap(item=>item.content??[]).filter(item=>item.type==='output_text').map(item=>item.text).join(''));}catch{}
  requireProof(same(parsed,completion.output),'The correction output differs from its provider completion.');
  const result=repair.validate(completion.output);
  result.motifReceiptCorrection={...result.motifReceiptCorrection,correctionAttemptId:attempt.id,
    correctionCompletionSha256:hash(completion)};
  return result;
}
