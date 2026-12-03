import type {MusicalPlan} from './phase-a-api';
export type SharedSection=NonNullable<MusicalPlan['sectionDefinitions']>[number];
export const sharedSectionFields=['harmonicIntent','requiredPartIds','recurringIdeaIds'] as const;
export type SharedSectionField=typeof sharedSectionFields[number];
export function previewSharedSection(plan:MusicalPlan,definition:SharedSection){
 const next=structuredClone(plan),index=next.sectionDefinitions?.findIndex(item=>item.id===definition.id)??-1;
 if(index<0||!next.sectionDefinitions)throw new Error('The shared section no longer exists.');
 const before=next.sectionDefinitions[index];next.sectionDefinitions[index]=structuredClone(definition);
 const affectedOccurrenceIds:string[]=[],preservedOverrideIds:string[]=[];
 for(const occurrence of next.occurrences.filter(item=>item.sectionDefinitionId===definition.id)){
  let changed=false,preserved=false;
  for(const field of sharedSectionFields){
   if(JSON.stringify(before[field])===JSON.stringify(definition[field]))continue;
   if(occurrence.sectionOverrides?.includes(field)){preserved=true;continue;}
   if(JSON.stringify(occurrence[field])!==JSON.stringify(definition[field])){Object.assign(occurrence,{[field]:structuredClone(definition[field])});changed=true;}
  }
  if(changed)affectedOccurrenceIds.push(occurrence.id);if(preserved)preservedOverrideIds.push(occurrence.id);
 }
 return {plan:next,affectedOccurrenceIds,preservedOverrideIds};
}
export function linkMusicalOccurrence(plan:MusicalPlan,occurrenceId:string,definitionId:string){
 const next=structuredClone(plan),occurrence=next.occurrences.find(item=>item.id===occurrenceId);
 if(!occurrence)throw new Error('The occurrence no longer exists.');
 if(!definitionId){delete occurrence.sectionDefinitionId;delete occurrence.sectionOverrides;return next;}
 const definition=next.sectionDefinitions?.find(item=>item.id===definitionId);if(!definition)throw new Error('The shared section no longer exists.');
 occurrence.sectionDefinitionId=definitionId;occurrence.sectionOverrides=sharedSectionFields.filter(field=>JSON.stringify(occurrence[field])!==JSON.stringify(definition[field]));return next;
}
export function inheritMusicalField(plan:MusicalPlan,occurrenceId:string,field:SharedSectionField){
 const next=structuredClone(plan),occurrence=next.occurrences.find(item=>item.id===occurrenceId),definition=next.sectionDefinitions?.find(item=>item.id===occurrence?.sectionDefinitionId);
 if(!occurrence||!definition)throw new Error('This occurrence has no shared section.');
 Object.assign(occurrence,{[field]:structuredClone(definition[field])});occurrence.sectionOverrides=(occurrence.sectionOverrides??[]).filter(item=>item!==field);return next;
}
export function effectiveMusicalPlan(value:unknown):unknown{
 if(!value||typeof value!=='object')return value;
 const plan=structuredClone(value) as Record<string,unknown>;delete plan.sectionDefinitions;
 if(Array.isArray(plan.occurrences))for(const occurrence of plan.occurrences){delete occurrence.sectionDefinitionId;delete occurrence.sectionOverrides;}
 return plan;
}
