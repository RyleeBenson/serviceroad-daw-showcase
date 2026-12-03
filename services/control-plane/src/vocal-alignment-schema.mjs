import {productionCompositionParametersSchema} from './production-decision.mjs';

export function vocalAlignmentEditSchema(){
  const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)}),array=items=>({type:'array',items}),text={type:'string'},nullableText={type:['string','null']},integer={type:'integer'},rational=object({n:integer,d:integer}),strings=array(text);
  const timing={startBeat:rational,durationBeats:rational},state={state:{type:'string',enum:['draft','aligned','stale']},unresolved:strings};
  const pronunciationAsset={anyOf:[object({assetId:text,sha256:text,version:text}),{type:'null'}]};
  const phoneme=object({symbol:text,alphabet:{type:'string',enum:['ipa','arpabet','custom']},language:nullableText,...timing});
  const syllable=object({id:text,textStart:integer,textEnd:integer,...timing,noteIds:strings,language:nullableText,pronunciation:nullableText,pronunciationAsset,phonemes:array(phoneme),melisma:{type:'boolean'},slurId:nullableText});
  const segment=object({id:text,sourceVersionHash:text,textStart:integer,textEnd:integer,partId:text,occurrenceId:text,...timing,noteIds:strings,syllables:array(syllable),...state});
  const breath=object({id:text,partId:text,occurrenceId:text,...timing,...state});
  return object({schemaVersion:{type:'integer',enum:[1]},compositionHash:text,alignmentHash:nullableText,noteEdit:{anyOf:[productionCompositionParametersSchema().properties.commands.items,{type:'null'}]},alignment:{anyOf:[object({segments:array(segment),breaths:array(breath),sampleRateHz:integer,requiredControls:strings}),{type:'null'}]}});
}
