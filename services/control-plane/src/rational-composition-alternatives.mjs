import {HttpError,sha256Hex,stableJson} from './domain.mjs';
import {compileRationalCompositionEdit,rationalCompositionContext,rationalEditInstructions,rationalEditResponseSchema,rationalPhraseCommandSchema} from './rational-composition-proposal.mjs';
const hash=value=>sha256Hex(stableJson(value));
const reject=message=>{throw new HttpError(409,'invalid_rational_alternatives',message);};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sameRevision=(a,b)=>typeof a==='string'&&typeof b==='string'&&uuid.test(a)&&uuid.test(b)&&a.toLowerCase()===b.toLowerCase();
export function compileRationalAlternatives({document,operation,selection,baseRevisionId}){
 const context=rationalCompositionContext(document,selection);
 if(context.phrase)return compilePhraseAlternatives({document,operation,selection,baseRevisionId,context});
 if(!baseRevisionId||operation?.type!=='rational_composition_alternatives'||Object.keys(operation).some(key=>!['type','occurrenceId','partId','variants','baseRevisionId','baseCompositionSha256','allowedChanges'].includes(key)))reject('Invalid musical alternative set.');
 if(operation.occurrenceId!==selection.occurrenceId||operation.partId!==selection.partId)reject('All alternatives must target the same selected section and part.');
 if(operation.baseRevisionId!==undefined&&!sameRevision(operation.baseRevisionId,baseRevisionId))reject('The alternative set belongs to another Plan revision.');
 if(operation.baseCompositionSha256!==undefined&&operation.baseCompositionSha256!==context.baseCompositionSha256)reject('The alternative source score changed.');
 if(operation.allowedChanges!==undefined&&stableJson(operation.allowedChanges)!==stableJson(context.selection.allowedChanges))reject('The alternative set changed its variation axes.');
 if(!Array.isArray(operation.variants)||operation.variants.length!==3)reject('A musical alternative set requires A, B and C together.');
 const seen=new Set(),scores=new Set(),variants=[];
 for(const variant of operation.variants){
  if(!variant||Object.keys(variant).some(key=>!['slot','label','changes','compositionSha256'].includes(key))||!['A','B','C'].includes(variant.slot)||seen.has(variant.slot)||typeof variant.label!=='string'||!variant.label.trim()||variant.label.length>160)reject('Each alternative needs a unique A/B/C slot and concise musical label.');
  seen.add(variant.slot);
  const compiled=compileRationalCompositionEdit({document,baseRevisionId,selection,operation:{type:'edit_rational_composition',occurrenceId:operation.occurrenceId,partId:operation.partId,changes:variant.changes}});
  const compositionSha256=hash(compiled.afterDocument.composition);
  if(variant.compositionSha256!==undefined&&variant.compositionSha256!==compositionSha256)reject('A saved alternative differs from its exact musical changes.');
  if(scores.has(compositionSha256))reject('Alternatives must contain distinct musical changes, not duplicate candidates.');scores.add(compositionSha256);
  variants.push({slot:variant.slot,label:variant.label,changes:structuredClone(variant.changes),compositionSha256});
 }
 variants.sort((a,b)=>a.slot.localeCompare(b.slot));
 // SQL uniqueidentifier reads may change UUID casing. Preserve the exact saved
 // operation bytes while comparing revision identity case-insensitively.
 return {afterDocument:structuredClone(document),operation:{type:'rational_composition_alternatives',occurrenceId:selection.occurrenceId,partId:selection.partId,baseRevisionId:operation.baseRevisionId??baseRevisionId,baseCompositionSha256:context.baseCompositionSha256,allowedChanges:context.selection.allowedChanges,variants}};
}
export function validateStoredRationalAlternatives({beforeDocument,afterDocument,operations,baseRevisionId}){
 if(operations.length!==1)reject('An alternative set must be one atomic reviewable proposal.');
 const operation=operations[0];
 const expected=compileRationalAlternatives({document:beforeDocument,operation,baseRevisionId,selection:alternativeSelection(operation)});
 if(stableJson(expected.operation)!==stableJson(operation)||stableJson(beforeDocument)!==stableJson(afterDocument))reject('The stored alternative set or its unchanged source snapshot was modified.');
 return true;
}
/** Choice materialization is deterministic and does not invoke a model or modify any sibling. */
export function chooseRationalAlternative({beforeDocument,afterDocument,operations,baseRevisionId,slot}){
 validateStoredRationalAlternatives({beforeDocument,afterDocument,operations,baseRevisionId});
 if(!['A','B','C'].includes(slot))reject('Choose A, B or C explicitly before applying the musical alternative.');
 const operation=operations[0],variant=operation.variants.find(item=>item.slot===slot);
 if(operation.voiceId)return compileRationalCompositionEdit({document:beforeDocument,baseRevisionId:operation.baseRevisionId,selection:alternativeSelection(operation),operation:phraseOperation(operation,variant)}).afterDocument;
 return compileRationalCompositionEdit({document:beforeDocument,baseRevisionId,selection:alternativeSelection(operation),operation:{type:'edit_rational_composition',occurrenceId:operation.occurrenceId,partId:operation.partId,changes:variant.changes}}).afterDocument;
}
export const rationalAlternativesInstructions=rationalEditInstructions.replace('at most one edit_rational_composition operation','one rational_composition_alternatives operation')+' Return variants:[{slot:A|B|C,label,changes}] with exactly three distinct siblings from the SAME original score revision. Each sibling obeys the same selected variation axes and preservation rules. A may be conservative, B a different musical answer, and C a stronger development within the same allowed scope. Never apply B on top of A or C on top of B. These are editable symbolic score auditions, not rendered audio performances. If three safe distinct suggestions are not possible, return no operations and explain what is missing.';
export function rationalAlternativesResponseSchema(selection={}){
 if(selection.voiceId){
  const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
  const schema=rationalEditResponseSchema(),phrase=rationalPhraseCommandSchema().properties;
  schema.properties.operations.items=object({type:{type:'string',enum:['rational_composition_alternatives']},occurrenceId:phrase.occurrenceId,partId:phrase.partId,voiceId:phrase.voiceId,startBeat:phrase.startBeat,endBeat:phrase.endBeat,baseCompositionSha256:phrase.baseCompositionSha256,basePhraseSha256:phrase.basePhraseSha256,eventIds:phrase.eventIds,variants:{type:'array',minItems:3,maxItems:3,items:object({slot:{type:'string',enum:['A','B','C']},label:{type:'string'},events:phrase.events})}});
  return schema;
 }
 const schema=rationalEditResponseSchema(),fields=schema.properties.operations.items.properties;
 const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
 schema.properties.operations.items=object({type:{type:'string',enum:['rational_composition_alternatives']},occurrenceId:{type:'string'},partId:{type:'string'},variants:{type:'array',minItems:3,maxItems:3,items:object({slot:{type:'string',enum:['A','B','C']},label:{type:'string'},changes:fields.changes})}});
 return schema;
}

function alternativeSelection(operation){
 return {occurrenceId:operation.occurrenceId,partId:operation.partId,allowedChanges:operation.allowedChanges,...(operation.voiceId?{voiceId:operation.voiceId,startBeat:operation.startBeat,endBeat:operation.endBeat}:{})};
}
function phraseOperation(operation,variant){
 return {type:'replace_rational_phrase',occurrenceId:operation.occurrenceId,partId:operation.partId,voiceId:operation.voiceId,startBeat:operation.startBeat,endBeat:operation.endBeat,eventIds:operation.eventIds,baseCompositionSha256:operation.baseCompositionSha256,basePhraseSha256:operation.basePhraseSha256,events:variant.events};
}
function compilePhraseAlternatives({document,operation,selection,baseRevisionId,context}){
 if(!baseRevisionId||operation?.type!=='rational_composition_alternatives'||Object.keys(operation).some(key=>!['type','occurrenceId','partId','voiceId','startBeat','endBeat','eventIds','baseCompositionSha256','basePhraseSha256','baseRevisionId','allowedChanges','variants'].includes(key)))reject('Invalid atomic phrase alternative set.');
 if(operation.baseRevisionId!==undefined&&!sameRevision(operation.baseRevisionId,baseRevisionId))reject('Phrase alternatives belong to another revision.');
 if(operation.allowedChanges!==undefined&&stableJson(operation.allowedChanges)!==stableJson(context.selection.allowedChanges))reject('Phrase alternatives changed their selected scope.');
 if(!Array.isArray(operation.variants)||operation.variants.length!==3)reject('Supply exactly three phrase alternatives.');
 const seen=new Set(),scores=new Set(),variants=[];
 for(const variant of operation.variants){
  if(!variant||Object.keys(variant).some(key=>!['slot','label','events','compositionSha256','composition'].includes(key))||!['A','B','C'].includes(variant.slot)||seen.has(variant.slot)||typeof variant.label!=='string'||!variant.label.trim()||variant.label.length>160)reject('Each phrase needs a distinct A/B/C slot and concise label.');
  seen.add(variant.slot);
  const compiled=compileRationalCompositionEdit({document,baseRevisionId:operation.baseRevisionId??baseRevisionId,selection,operation:phraseOperation(operation,variant)});
  const composition=compiled.afterDocument.composition,compositionSha256=hash(composition);
  if(variant.compositionSha256!==undefined&&variant.compositionSha256!==compositionSha256)reject('Saved phrase fingerprint differs from replay.');
  if(variant.composition!==undefined&&stableJson(variant.composition)!==stableJson(composition))reject('Saved phrase score differs from server-derived replay.');
  if(scores.has(compositionSha256))reject('Phrase alternatives must have distinct musical content.');scores.add(compositionSha256);
  variants.push({slot:variant.slot,label:variant.label,events:compiled.operation.events,compositionSha256,composition});
 }
 variants.sort((a,b)=>a.slot.localeCompare(b.slot));
 return {afterDocument:structuredClone(document),operation:{...structuredClone(operation),baseRevisionId:operation.baseRevisionId??baseRevisionId,allowedChanges:context.selection.allowedChanges,variants}};
}
