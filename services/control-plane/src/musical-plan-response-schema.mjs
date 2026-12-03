import { semanticSourceMappingResponseSchema } from './semantic-source-mapping.mjs';
/** Historical no-argument shape is unchanged; only fresh admitted requests opt in. */
export function musicalPlanResponseSchema({semanticSourceMappingContext=null}={}){
  const text={type:'string'},strings={type:'array',items:text};
  const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
  const array=items=>({type:'array',items});
  const beat={$ref:'#/$defs/beat'};
  const schema=object({
    musicalPlan:object({
      schemaVersion:{type:'integer',enum:[1]},brief:text,style:text,durationSeconds:{type:'number'},
      parts:array(object({id:text,name:text,role:text,kind:{type:'string',enum:['pitched','percussion','vocal']},required:{type:'boolean'}})),
      occurrences:array(object({id:text,name:text,startBeat:beat,durationBeats:beat,requiredPartIds:strings,harmonicIntent:text,recurringIdeaIds:strings,transitionIntent:text,sectionDefinitionId:{type:['string','null']},sectionOverrides:strings})),
      sectionDefinitions:array(object({id:text,name:text,harmonicIntent:text,requiredPartIds:strings,recurringIdeaIds:strings})),
      tempoMap:array(object({atBeat:beat,bpm:{type:'number'}})),
      meterMap:array(object({atBeat:beat,numerator:{type:'integer'},denominator:{type:'integer'}})),
      motifs:array(object({id:text,description:text})),vocalTreatment:text,
      lyrics:array(object({referenceId:text,sha256:text,text,origin:{type:'string',enum:['supplied','requested_draft']},placements:array(object({occurrenceId:text,partId:text,startBeat:beat,endBeat:beat,textFragment:text,textOccurrence:{type:'integer'}}))})),
      referenceUses:array(object({referenceId:text,role:text,exact:{type:'boolean'},placements:array(object({occurrenceId:text,partId:text,startBeat:beat,sourceStartBeat:beat,sourceEndBeat:beat}))})),
      protectedMaterial:array(object({referenceId:text,description:text})),
      ending:object({occurrenceId:text,intent:text}),openChoices:strings,deferredLyrics:array(object({choice:text,occurrenceIds:strings}))
    }),
    draftLyrics:{type:['string','null']}
  });
  schema.$defs={beat:object({n:{type:'integer'},d:{type:'integer'}})};
  if(semanticSourceMappingContext){
    schema.properties.musicalPlan.properties.semanticSourceMapping=semanticSourceMappingResponseSchema({context:semanticSourceMappingContext});
    schema.properties.musicalPlan.required.push('semanticSourceMapping');
  }
  return schema;
}
