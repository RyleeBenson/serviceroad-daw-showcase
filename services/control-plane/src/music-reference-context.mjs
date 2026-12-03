import { audioObservationContext, validateAudioObservationSet } from './audio-perception-contract.mjs';
/** Retain full immutable snapshots in storage; send musical content and source identity to the composer. */
const auditFields=new Set(['providerEvidence','providerUsage','evidence','request','instructions','rawResponse','providerOutput','fileName']);
function musicalValue(value){
  if(Array.isArray(value))return value.map(musicalValue);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!auditFields.has(key)).map(([key,child])=>[key,musicalValue(child)]));
  return value;
}
export function musicalReferenceContext(references){
  if(!Array.isArray(references))throw new TypeError('Musical reference context needs snapshot records.');
  return references.map(reference=>{
    const context=musicalValue(reference);
    // Exact owner-entered guidance remains separate from model audio claims.
    // Citation authority is the immutable reference field, not provider wording.
    if(reference.kind==='audio')context.ownerGuidanceEvidence=[
      ...(typeof reference.observations==='string'&&reference.observations.trim()?[{id:`${reference.id}:owner_observations`,kind:'owner_supplied_guidance',field:'observations',text:reference.observations,referenceId:reference.id,referenceContentHash:reference.contentHash}]:[]),
      ...(typeof reference.intendedRole==='string'&&reference.intendedRole.trim()&&reference.intendedRole!=='general'?[{id:`${reference.id}:owner_role`,kind:'owner_supplied_guidance',field:'intendedRole',text:reference.intendedRole,referenceId:reference.id,referenceContentHash:reference.contentHash}]:[])
    ];
    if(reference.audioObservationSet){
      validateAudioObservationSet(reference.audioObservationSet,{snapshot:reference});
      context.audioObservationSet=audioObservationContext(reference.audioObservationSet);
      context.audioObservationReview={state:reference.reviewState,ownerCorrection:reference.observations||null};
    }
    return context;
  });
}
