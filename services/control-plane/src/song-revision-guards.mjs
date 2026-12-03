import {assertArrangementRevisionLocks} from './arrangement.mjs';
import {assertCompositionConstraints} from './composition-constraints.mjs';
import {HttpError,stableJson} from './domain.mjs';
import {assertSongProtections} from './song-protections.mjs';
import {assertVocalAlignmentPreservation} from './vocal-alignment.mjs';
/** All existing Song revision writers share these guards inside their transaction.
 * Exact historical restore is separately attested by appendSongPlanRevision. */
export function assertSongRevisionPreservation(before, after, {allowMusicalMaterialChange=false}={}) {
 const priorMaterials=before.planAudio?.materialBindings??[],nextMaterials=after.planAudio?.materialBindings??[];
 if(stableJson(priorMaterials)!==stableJson(nextMaterials)){
  if(!allowMusicalMaterialChange)throw new HttpError(409,'musical_material_authority_required','Musical source relationships require their exact server-owned checkpoint; retain the saved lineage.');
  for(const prior of priorMaterials){
   const next=nextMaterials.find(item=>String(item.id).toLowerCase()===String(prior.id).toLowerCase());
   if(!next)throw new HttpError(409,'musical_material_lost','Retain the saved part and source relationship.');
   const {output:priorOutput,placement:priorPlacement,...priorBody}=prior,{output:nextOutput,placement:nextPlacement,...nextBody}=next;
   if(stableJson(priorBody)!==stableJson(nextBody)||priorOutput&&stableJson(priorOutput)!==stableJson(nextOutput)||priorPlacement&&stableJson(priorPlacement)!==stableJson(nextPlacement))throw new HttpError(409,'musical_material_changed','The saved musical relationship and its realized recording cannot be replaced implicitly.');
  }
 }
 if(before.compositionDraftMaterial!==undefined&&after.compositionDraftMaterial===undefined)throw new HttpError(409,'composition_draft_material_lost','Keep the saved scoped composition material. Explicitly save an empty entry list to remove it.');
 if(before.performance!==undefined&&after.performance===undefined)throw new HttpError(409,'performance_state_lost','Keep the saved performance state. To unassign instruments, explicitly save an empty binding list.');
 assertArrangementRevisionLocks(before, after);
 assertCompositionConstraints(before, after);
 assertSongProtections(before, after);
 assertVocalAlignmentPreservation(before, after);
 return true;
}
