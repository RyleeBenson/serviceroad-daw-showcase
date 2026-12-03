import { rebindSongRootDependencies } from './song-root-dependencies.mjs';
import { HttpError, sha256Hex, stableJson } from './domain.mjs';
import { validateAudioPlanAuthority } from './audio-plan-contract.mjs';
import { validatePlanAudioSteps } from './plan-audio-steps.mjs';
import { assertReinterpretationAuthoritySource } from './audio-plan-reinterpretation-authority.mjs';
import { assertAdditiveReinterpretationDraft, selectReinterpretationDraft, materializeReinterpretationDraft } from './composition-reinterpretation-draft.mjs';
import { createSongPlanPublication } from './song-plan-publication.mjs';
import { validateSongPlanDocument } from './song-plan.mjs';

const hash=value=>sha256Hex(stableJson(value));
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const clone=value=>structuredClone(value);
const fail=(message,code='audio_plan_reinterpretation_checkpoint_invalid')=>{throw new HttpError(409,code,message);};
const lazy=name=>async(...args)=>(await import('./song-plan-repository.mjs'))[name](...args);

export function compileAudioPlanReinterpretationPublication({action,admission,plan,expectedRevision,previousTransition,stepId,prepared}) {
 const authority=validateAudioPlanAuthority(admission.authority),before=expectedRevision.document;
 if(!same(action.id,authority.actionId)||!same(action.songId,authority.songId)||!same(previousTransition?.actionId,action.id)
  ||previousTransition.authoritySha256!==authority.authoritySha256||!same(previousTransition.publishedRevisionId,expectedRevision.id)
  ||previousTransition.publishedDocumentSha256!==hash(before))fail('The alternative must continue its exact parent checkpoint.','stale_plan_revision');
 const state=validatePlanAudioSteps(before.audioPlan),index=state.stepStates.findIndex(item=>item.stepId===stepId),step=state.plan.steps[index],prior=state.stepStates[index];
 if(!same(state.planId,action.id)||state.planSha256!==hash(plan)||hash(state.authority)!==hash(authority)||step?.operation.kind!=='reinterpret_recording'
  ||prior.status!=='planned'||prior.reinterpretationResult||step.dependsOn.some(id=>state.stepStates.find(item=>item.stepId===id)?.status==='planned'))fail('Retain the exact unfinished source-derived step and its saved predecessors.');
 const material=prepared.material,binding=prepared.binding,musicalAuthority=prepared.admission.authority;
 assertReinterpretationAuthoritySource(musicalAuthority,{songId:authority.songId,revision:expectedRevision});
 const {materialSha256,...materialBody}=material,{bindingSha256,...bindingBody}=binding;
 if(material.version!=='audio-plan-reinterpretation-material-v1'||hash(materialBody)!==materialSha256||material.documentSha256!==hash(material.document)
  ||binding.version!=='audio-plan-reinterpretation-binding-v1'||hash(bindingBody)!==bindingSha256||!same(binding.planId,action.id)||binding.stepId!==stepId
  ||binding.materialSha256!==materialSha256||!same(binding.draftId,material.alternativeDraftId)||binding.alternativeMaterialSha256!==material.alternativeMaterialSha256
  ||!same(binding.sourceRevisionId,expectedRevision.id)||binding.sourceDocumentSha256!==hash(before))fail('The retained material or alternative binding changed.');
 const selection={draftId:material.alternativeDraftId,materialSha256:material.alternativeMaterialSha256};
 const entry=assertAdditiveReinterpretationDraft(before,material.document,selection),selected=selectReinterpretationDraft(material.document,selection);
 const reconstructed=materializeReinterpretationDraft(before,entry);
 if(hash(reconstructed.material)!==hash(material)||hash(reconstructed.binding)!==hash(binding))fail('The alternative material differs from exact source-bound reconstruction.');
 if(hash(entry.draftAuthority)!==hash(musicalAuthority)||hash(entry.authoringReceipts)!==hash(prepared.authoringReceipts)
  ||hash(selected.document.composition)!==binding.compositionSha256||hash(entry.admittedReferences)!==hash(prepared.admission.references.map(reference=>({id:reference.id,contentHash:reference.contentHash}))))fail('The canonical alternative no longer matches its exact authoring receipts.');
 const document=clone(material.document),reinterpretationResult={...selection,bindingSha256};
 state.stepStates[index]={...prior,reinterpretationResult};document.audioPlan=validatePlanAudioSteps(state);
 if(material.document.rootDependencies)document.rootDependencies=rebindSongRootDependencies(material.document,document);
 validateSongPlanDocument(document);
 return {document,reinterpretationResult,authority,musicalAuthority,material,binding};
}

export async function publishAudioPlanReinterpretationMaterial(input,overrides={}) {
 const deps={appendSongPlanRevision:lazy('appendSongPlanRevision'),getSongPlanPublication:lazy('getSongPlanPublication'),...overrides};
 const {action,expectedRevision,stepId,prepared}=input;
 const {document,reinterpretationResult,authority,musicalAuthority,material,binding}=compileAudioPlanReinterpretationPublication(input);
 const beforeHash=hash(expectedRevision.document),documentSha256=hash(document);
 const publication=createSongPlanPublication({songId:authority.songId,operationId:action.id,baseRevisionId:expectedRevision.id,
  candidateManifestHash:hash({materialSha256:material.materialSha256,bindingSha256:binding.bindingSha256,parentAuthoritySha256:authority.authoritySha256,documentSha256}),purpose:'audio_plan_reinterpretation_material'});
 const confirmed=saved=>{
  if(!saved?.publishedRevision?.id||saved.publication?.publicationId!==publication.publicationId||saved.publication.status!=='saved'||hash(saved.publishedRevision.document)!==documentSha256)fail('The exact alternative publication is not confirmed.','audio_plan_checkpoint_unconfirmed');
  return {plan:saved,publishedRevisionId:saved.publishedRevision.id,publication:saved.publication,reinterpretationResult,
   transition:{version:'audio-plan-checkpoint-v1',actionId:action.id,planId:action.id,authoritySha256:authority.authoritySha256,previousRevisionId:expectedRevision.id,previousDocumentSha256:beforeHash,publishedRevisionId:saved.publishedRevision.id,publishedDocumentSha256:documentSha256,publicationId:publication.publicationId,stepId,clipIds:(document.arrangement?.clips??[]).map(clip=>clip.id)},
   currentMatchesCheckpoint:same(saved.currentRevision?.id,saved.publishedRevision.id)&&hash(saved.currentRevision?.document)===documentSha256};
 };
 const recovered=await deps.getSongPlanPublication({songId:authority.songId,publication});if(recovered)return confirmed(recovered);
 const saved=await deps.appendSongPlanRevision({songId:authority.songId,baseRevisionId:expectedRevision.id,document,origin:'user_edit',restoreFromRevisionId:null,summary:`Saved editable source-derived alternative: ${document.audioPlan.plan.steps.find(step=>step.id===stepId).label}`},
  {publication,delegatedCompositionCheckpoint:{authoritySha256:musicalAuthority.authoritySha256,materialSha256:material.materialSha256,documentSha256,
   admittedReferences:prepared.admission.references.map(reference=>({id:reference.id,contentHash:reference.contentHash})),derivedReferenceReceipts:material.sourceBinding.derivedReferenceReceipts??[],alternativeDraftId:material.alternativeDraftId,alternativeMaterialSha256:material.alternativeMaterialSha256},
   audioPlanCheckpoint:{authoritySha256:authority.authoritySha256,beforeDocumentSha256:beforeHash,documentSha256,stepId,reinterpretationPublication:clone(input)}});
 if(saved?.stale){const won=await deps.getSongPlanPublication({songId:authority.songId,publication});if(won)return confirmed(won);fail('The Song changed. The authored alternative remains retained without rebasing or regenerating.','stale_plan_revision');}
 if(saved?.invalidPlanAsset||saved?.invalidPlanContext)fail('The original source or references changed before alternative publication.');
 return confirmed(saved);
}
