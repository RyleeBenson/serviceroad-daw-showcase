import {HttpError,sha256Hex,stableJson} from './domain.mjs';
import {effectiveSourceUseObligations} from './source-intent-contract.mjs';
import {primaryReferenceCandidates,buildAudioPlanSemanticSourceCatalog,compileAudioPlanSemanticSourceUses,validateAudioPlanSemanticSourceUses} from './audio-plan-semantic-sources.mjs';
const hash=value=>sha256Hex(stableJson(value)),clone=value=>structuredClone(value);
const fail=(code,message)=>{throw new HttpError(409,code,message,{notAdmitted:true});};
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
export const sourceDevelopmentOperationSchema=object({kind:{type:'string',enum:['source_developed_recording']},
 label:{type:'string'},requestedRole:{type:'string'},style:{type:'string',description:'Concise complete sonic intent, up to 1000 characters. Actual source waveform remains a native input, not a score.'},
 instrumental:{type:'boolean',enum:[true]},durationSeconds:{type:'number',description:'New independent candidate extent, separate from both source lengths. Never shorten to fit context. Maximum 4369 new 25-Hz semantic codes (174.76 nominal seconds) under the retained output artifact cap. A larger requested extent must be reported unsupported, never shortened. Native full-context preflight may reject.'},
 admissionMode:{type:'string',enum:['private_audition_candidate']},
 semanticSourceUses:{type:'null',description:'Must be null. Server compiles every source role and complete range from the independently retained owner intent. No transcription is required.'},
 sourceUseObligationsSha256:{type:'null',description:'Must be null. Server binds the independent source-use obligations.'}});
export function sourceDevelopmentObligations({admission,sourceUseResolution}){
 const base=admission?.sourceSelection?.sourceUseObligations;
 if(!base||!sourceUseResolution)fail('source_use_intent_required','Actual source development requires the independently retained complete owner source intent.');
 const obligations=effectiveSourceUseObligations({base,resolution:sourceUseResolution,ownerText:admission.authority.requestText});
 const primary=obligations.sources.filter(use=>use.resolvedRole==='musical_material'&&use.relationship==='development');
 const progression=obligations.sources.filter(use=>use.resolvedRole==='semantic_progression'&&use.relationship==='progression_control');
 if(primary.length!==1||progression.length!==1||obligations.sources.length!==2)
  fail('source_development_scope_unsupported','This experimental candidate currently supports one whole musical source and one distinct whole progression recording. No source was dropped or arbitrarily chosen.');
 if(obligations.sources.some(use=>use.sourceIdentity.startSample!==0||use.sourceIdentity.endSample!==use.sourceIdentity.sampleCount||use.sourceIdentity.regionId!==null))
  fail('source_development_scope_unsupported','This experimental adapter supports complete originals only. The explicit selected ranges remain unchanged; nothing was widened or cropped.');
 return {obligations,primary:primary[0],progression:progression[0]};
}
/** An analysis or conversation-preparation attachment is evidence, never a replacement owner source role.
 * Original admitted source provenance wins; ambiguity cannot be broken by UUID. */
export function selectSourceDevelopmentReference(entries,references){
 const originals=entries.filter(entry=>{const ref=references.find(item=>String(item.id).toLowerCase()===String(entry.referenceId).toLowerCase());return ref&&!ref.audioObservationSet&&!ref.transcription
  &&!ref.provenance?.perceptionAttemptId&&!ref.provenance?.predecessorListening&&!ref.provenance?.predecessorListeningAttachment;});
 // A preparation may add a second raw handle with an inferred role. Collapse
 // only the already-supported exact metadata duplicate, never a different source
 // interpretation or malformed provenance. All admitted references stay retained.
 const candidates=primaryReferenceCandidates(originals.map(entry=>references.find(item=>String(item.id).toLowerCase()===String(entry.referenceId).toLowerCase())))
  .map(ref=>originals.find(entry=>String(entry.referenceId).toLowerCase()===String(ref.id).toLowerCase()));
 if(candidates.length===1&&!references.find(item=>String(item.id).toLowerCase()===String(candidates[0].referenceId).toLowerCase())?.provenance?.conversationSourcePreparation)return candidates[0];
 if(!candidates.length&&entries.length===1&&entries[0].referenceId===null)return entries[0];
 fail('source_development_reference_ambiguous','The original admitted owner source reference is missing or ambiguous. Analysis attachments cannot replace its intended role or trigger a new listening context.');
}
export function compileSourceDevelopmentOperation(step,options){
 if(step.operation.semanticSourceUses!==null||step.operation.sourceUseObligationsSha256!==null)
  fail('source_development_binding_not_compiler_owned','Return null source bindings; only the server may bind this candidate to independently retained owner intent.');
 const {obligations,primary}=sourceDevelopmentObligations(options);
 if(step.source.kind!=='saved_audio'||step.source.assetId!==primary.sourceIdentity.assetId||step.source.regionId!==primary.sourceIdentity.regionId)
  fail('source_development_primary_changed','The Plan must retain the independently resolved primary material, not choose another recording.');
 const catalog=buildAudioPlanSemanticSourceCatalog({...options,sourcePreparationPolicy:'full-source-preparation-v1'});
 const declarations=obligations.sources.map(use=>{
  const entries=catalog.filter(item=>item.assetId===use.sourceIdentity.assetId);
  if(!entries.length)fail('source_development_source_missing','The authenticated original source is missing from its immutable catalog.');
  const selected=selectSourceDevelopmentReference(entries,options.admission.references??[]);
  return {version:'audio-plan-semantic-source-use-v1',sourceKey:selected.sourceKey,role:use.resolvedRole,
   semanticProgression:use.timedProgressionRequired,coverage:'full_source',transcription:'not_required',binding:null};
 });
 const uses=compileAudioPlanSemanticSourceUses(declarations,{...options,sourcePreparationPolicy:'full-source-preparation-v1'});
 step.operation={...step.operation,semanticSourceUses:uses,sourceUseObligationsSha256:obligations.obligationsSha256};
 return step;
}
export function validateSourceDevelopmentOperation(step,{admission=null,audioContext=null,sourceUseResolution=null}={}){
 const op=step.operation,keys=Object.keys(sourceDevelopmentOperationSchema.properties);
 if(!op||Object.keys(op).length!==keys.length||keys.some(key=>!Object.hasOwn(op,key))||op.kind!=='source_developed_recording'
  ||op.admissionMode!=='private_audition_candidate'||op.instrumental!==true||step.source?.kind!=='saved_audio'
  ||['label','requestedRole','style'].some(key=>typeof op[key]!=='string'||!op[key].trim()||op[key].length>(key==='style'?1000:160))
  ||!Number.isFinite(op.durationSeconds)||op.durationSeconds*25<2||op.durationSeconds*25>4369||!Number.isSafeInteger(op.durationSeconds*25)
  ||!/^[a-f0-9]{64}$/.test(op.sourceUseObligationsSha256??''))
  fail('source_development_contract_invalid','Use the exact bounded private-audition candidate contract; do not invent source authority or an arbitrary shortened duration.');
 validateAudioPlanSemanticSourceUses(op.semanticSourceUses,{step,admission,audioContext,sourcePreparationPolicy:'full-source-preparation-v1'});
 if(admission){
  const {obligations,primary}=sourceDevelopmentObligations({admission,sourceUseResolution});
  if(op.sourceUseObligationsSha256!==obligations.obligationsSha256||step.source.assetId!==primary.sourceIdentity.assetId
   ||op.semanticSourceUses.length!==obligations.sources.length||op.semanticSourceUses.some(use=>!obligations.sources.some(required=>hash(required.sourceIdentity)===hash(use.binding.sourceIdentity)&&use.role===required.resolvedRole&&use.semanticProgression===required.timedProgressionRequired)))
   fail('source_development_obligation_changed','The exact primary/progression source roles or complete intervals differ from retained owner intent.');
 }
 return clone(op);
}
