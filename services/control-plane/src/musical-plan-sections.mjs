import {HttpError,stableJson} from './domain.mjs';
export const sharedSectionFields=['harmonicIntent','requiredPartIds','recurringIdeaIds'];
const fail=message=>{throw new HttpError(400,'invalid_shared_section',message);};
const safeId=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/.test(id);
const text=(value,max)=>typeof value==='string'&&!!value.trim()&&value.length<=max;
export function validateMusicalSectionDefinitions(plan){
 const definitions=plan.sectionDefinitions??[];
 if(!Array.isArray(definitions)||definitions.length>128)fail('Shared sections must be a bounded list.');
 const byId=new Map(),parts=new Set(plan.parts.map(part=>part.id)),motifs=new Set((plan.motifs??[]).map(motif=>motif.id));
 const list=(values,allowed)=>Array.isArray(values)&&new Set(values).size===values.length&&values.every(value=>allowed.has(value));
 for(const definition of definitions){
  if(!definition||Object.keys(definition).some(key=>!['id','name',...sharedSectionFields].includes(key))||!safeId(definition.id)||byId.has(definition.id)||!text(definition.name,160)||!text(definition.harmonicIntent,40000))fail('Each shared section needs a unique identity, name and harmony direction.');
  if(!list(definition.requiredPartIds,parts)||!list(definition.recurringIdeaIds,motifs))fail('Shared sections must refer to declared parts and recurring ideas.');
  byId.set(definition.id,definition);
 }
 for(const occurrence of plan.occurrences){
  const overrides=occurrence.sectionOverrides??[];
  if(!list(overrides,new Set(sharedSectionFields)))fail('Section overrides must name unique supported musical fields.');
  if(occurrence.sectionDefinitionId==null){if(overrides.length)fail('An unlinked section cannot have shared-section overrides.');continue;}
  const definition=byId.get(occurrence.sectionDefinitionId);
  if(!definition)fail('Every linked occurrence must name an existing shared section.');
  for(const field of sharedSectionFields)if(!overrides.includes(field)&&stableJson(occurrence[field])!==stableJson(definition[field]))fail(`${occurrence.name}: inherited ${field} differs from its shared section. Make the local override explicit.`);
 }
 return plan;
}
/** Shared changes are previewable pure transformations; callers save a new Plan revision only after review. */
export function reviseSharedSection(plan,definitionId,patch){
 validateMusicalSectionDefinitions(plan);
 if(!patch||Object.keys(patch).some(key=>!['name',...sharedSectionFields].includes(key)))fail('Only the named shared musical fields may change.');
 const next=structuredClone(plan),definition=next.sectionDefinitions?.find(item=>item.id===definitionId);
 if(!definition)fail('The shared section no longer exists.');
 const previous=structuredClone(definition);
 Object.assign(definition,structuredClone(patch));
 const affectedOccurrenceIds=[],preservedOverrideIds=[];
 for(const occurrence of next.occurrences.filter(item=>item.sectionDefinitionId===definitionId)){
  let changed=false,preserved=false;
  for(const field of sharedSectionFields)if(Object.hasOwn(patch,field)&&stableJson(previous[field])!==stableJson(definition[field])){
   if(occurrence.sectionOverrides?.includes(field)){preserved=true;continue;}
   if(stableJson(occurrence[field])!==stableJson(definition[field])){occurrence[field]=structuredClone(definition[field]);changed=true;}
  }
  if(changed)affectedOccurrenceIds.push(occurrence.id);if(preserved)preservedOverrideIds.push(occurrence.id);
 }
 validateMusicalSectionDefinitions(next);
 return {plan:next,affectedOccurrenceIds,preservedOverrideIds};
}
export function linkSharedSection(plan,occurrenceId,definitionId){
 validateMusicalSectionDefinitions(plan);
 const next=structuredClone(plan),occurrence=next.occurrences.find(item=>item.id===occurrenceId),definition=next.sectionDefinitions?.find(item=>item.id===definitionId);
 if(!occurrence||!definition)fail('Choose an existing occurrence and shared section.');
 occurrence.sectionDefinitionId=definition.id;
 // Linking preserves current music. A different local field becomes an explicit override.
 occurrence.sectionOverrides=sharedSectionFields.filter(field=>stableJson(occurrence[field])!==stableJson(definition[field]));
 return validateMusicalSectionDefinitions(next);
}
export function overrideSharedSectionField(plan,occurrenceId,field,value){
 if(!sharedSectionFields.includes(field))fail('Unsupported local musical field.');
 const next=structuredClone(plan),occurrence=next.occurrences.find(item=>item.id===occurrenceId);
 if(!occurrence)fail('This section occurrence no longer exists.');
 occurrence[field]=structuredClone(value);
 if(occurrence.sectionDefinitionId)occurrence.sectionOverrides=[...new Set([...(occurrence.sectionOverrides??[]),field])];
 return validateMusicalSectionDefinitions(next);
}
export function inheritSharedSectionField(plan,occurrenceId,field){
 if(!sharedSectionFields.includes(field))fail('Unsupported inherited musical field.');
 const next=structuredClone(plan),occurrence=next.occurrences.find(item=>item.id===occurrenceId),definition=next.sectionDefinitions?.find(item=>item.id===occurrence?.sectionDefinitionId);
 if(!occurrence||!definition)fail('This occurrence is not linked to a shared section.');
 occurrence[field]=structuredClone(definition[field]);occurrence.sectionOverrides=(occurrence.sectionOverrides??[]).filter(item=>item!==field);
 return validateMusicalSectionDefinitions(next);
}
/** Linking unchanged music is organizational metadata, not a demand to regenerate its score. */
export function effectiveMusicalPlan(value){
 if(!value||typeof value!=='object')return value;
 const plan=structuredClone(value);delete plan.sectionDefinitions;
 if(Array.isArray(plan.occurrences))for(const occurrence of plan.occurrences){delete occurrence.sectionDefinitionId;delete occurrence.sectionOverrides;}
 return plan;
}
