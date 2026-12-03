import {HttpError,requireUuid,sha256Hex,stableJson} from './domain.mjs';
import {compileRationalCompositionEdit} from './rational-composition-proposal.mjs';
import {createVocalAlignment,reconcileVocalAlignment,validateVocalAlignment} from './vocal-alignment.mjs';
import {rebindSongRootDependencies} from './song-root-dependencies.mjs';
import {assertSongRevisionPreservation} from './song-revision-guards.mjs';
import {supersedeAppliedProduction} from './production-archive.mjs';

const hash=value=>sha256Hex(stableJson(value));
const reject=message=>{throw new HttpError(409,'vocal_edit_conflict',message);};
export function compileVocalAlignmentEdit({document,command,baseRevisionId}){
  requireUuid(baseRevisionId,'baseRevisionId');
  if(!command||typeof command!=='object'||Array.isArray(command)||Object.keys(command).some(key=>!['schemaVersion','compositionHash','alignmentHash','noteEdit','alignment'].includes(key))||['schemaVersion','compositionHash','alignmentHash','noteEdit','alignment'].some(key=>!Object.hasOwn(command,key))||command.schemaVersion!==1)reject('Use the complete versioned vocal edit command.');
  if(document.composition?.schemaVersion!==3||command.compositionHash!==hash(document.composition)||command.alignmentHash!==(document.vocalAlignment===undefined?null:hash(document.vocalAlignment)))reject('The score or saved vocal alignment changed before this edit.');
  if(command.noteEdit===null&&command.alignment===null)reject('A vocal edit must change notes or authored alignment.');
  let afterDocument=structuredClone(document);
  if(command.noteEdit!==null){
    const edit=command.noteEdit,part=document.composition.parts.find(part=>part.id===edit?.partId);
    if(part?.kind!=='vocal')reject('The vocal editor can change only an existing vocal part.');
    afterDocument=compileRationalCompositionEdit({document,operation:edit,baseRevisionId,selection:{occurrenceId:edit.occurrenceId,partId:edit.partId,allowedChanges:edit.allowedChanges}}).afterDocument;
  }
  if(command.alignment!==null){
    const value=command.alignment;
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['segments','breaths','sampleRateHz','requiredControls'].includes(key))||['segments','breaths','sampleRateHz','requiredControls'].some(key=>!Object.hasOwn(value,key)))reject('Alignment editing requires complete explicit segments, breaths, comparison rate and required controls.');
    for(const entry of [...(value.segments??[]),...(value.breaths??[])])if(Object.hasOwn(entry,'binding'))reject('Alignment timing bindings are server-owned.');
    afterDocument.vocalAlignment=createVocalAlignment({document:afterDocument,...value});
  }else if(document.vocalAlignment)afterDocument.vocalAlignment=reconcileVocalAlignment(document,afterDocument);
  if(stableJson(afterDocument)===stableJson(document))reject('The command does not change the saved vocal material.');
  // The command contains no lyric-authoring path. Exact source bytes, origins
  // and placement intent survive even when notes or pronunciation are edited.
  if(stableJson(afterDocument.composition.lyrics)!==stableJson(document.composition.lyrics)||stableJson(afterDocument.musicalPlan)!==stableJson(document.musicalPlan))reject('Vocal edits must preserve the exact lyric source and Plan authorship.');
  supersedeAppliedProduction(document,afterDocument,{baseRevisionId});
  if(document.rootDependencies)afterDocument.rootDependencies=rebindSongRootDependencies(document,afterDocument);
  if(afterDocument.vocalAlignment)validateVocalAlignment(afterDocument.vocalAlignment,afterDocument);
  assertSongRevisionPreservation(document,afterDocument);
  return {afterDocument,receipt:{schemaVersion:1,kind:'vocal_alignment_edit',baseRevisionId,commandHash:hash(command),beforeCompositionHash:hash(document.composition),afterCompositionHash:hash(afterDocument.composition),beforeAlignmentHash:document.vocalAlignment===undefined?null:hash(document.vocalAlignment),afterAlignmentHash:afterDocument.vocalAlignment===undefined?null:hash(afterDocument.vocalAlignment),exactLyricsPreserved:true,audioProduced:false}};
}
