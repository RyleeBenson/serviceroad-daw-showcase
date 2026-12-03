// Frozen pre-pitch wire contract, used only to authenticate retained requests.
// Source SHA-256: 8e49a409ad5cd5effdacee70c48b27a68f77ae62d01f6c6fcf9a6db0d11a61f1
// New requests must use compositionUnitResponseSchema, never this constructor.
// Provider structure follows the same unit contract as composition-v3.
// Musical timing, coverage, source locks and coherence remain server checks.
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'},integer={type:'integer'};
const array=items=>({type:'array',items});
const fixed=value=>({type:typeof value==='number'?'integer':'string',enum:[value]});
const nullable=value=>({anyOf:[value,{type:'null'}]});
const beat=object({n:integer,d:integer});
// Azure Structured Outputs does not support numeric minimum/maximum keywords.
const velocity=nullable({$ref:'#/$defs/velocity'});

export function compositionLegacyUnitResponseSchema({runId,planRevisionId,planSha256,occurrenceId,plan,includeVelocity=true}) {
  const position=plan.occurrences.findIndex(item=>item.id===occurrenceId);
  if(position<0)throw new Error('The response contract needs a reviewed occurrence.');
  const occurrence=plan.occurrences[position],next=plan.occurrences[position+1];
  const partId={type:'string',enum:plan.parts.map(p=>p.id)};
  const pitchedIds=plan.parts.filter(p=>p.kind!=='percussion').map(p=>p.id);
  const percussionIds=plan.parts.filter(p=>p.kind==='percussion').map(p=>p.id);
  const motifId=plan.motifs.length?{type:'string',enum:plan.motifs.map(m=>m.id)}:null;
  const tuplet=object({groupId:string,actual:integer,normal:integer,index:integer,unitBeats:beat});
  const common={id:string,partId,voiceId:string,startBeat:beat,durationBeats:beat,motifId:motifId?nullable(motifId):{type:'null'},tieGroupId:nullable(string),tuplet:nullable(tuplet)};
  const noteProperties={...common,partId:{type:'string',enum:pitchedIds},kind:fixed('note'),midi:integer};
  const chordProperties={...common,partId:{type:'string',enum:pitchedIds},kind:fixed('chord'),pitchesMidi:array(integer)};
  const percussionProperties={...common,partId:{type:'string',enum:percussionIds},kind:fixed('percussion'),hitName:nullable(string),hitMidi:nullable(integer)};
  if(includeVelocity){
    noteProperties.velocity=velocity;
    chordProperties.velocity=velocity;
    percussionProperties.velocity=velocity;
  }
  const event={anyOf:[
    ...(pitchedIds.length?[
      object(noteProperties),
      object(chordProperties)
    ]:[]),
    ...(percussionIds.length?[object(percussionProperties)]:[]),
    object({...common,kind:fixed('rest')})
  ]};
  const voices={anyOf:plan.parts.map(part=>object({id:string,partId:fixed(part.id),name:string,kind:fixed(part.kind)}))};
  const harmony=object({id:string,startBeat:beat,durationBeats:beat,symbol:string,role:string,bassMidi:nullable(integer),voicingMidi:nullable(array(integer))});
  const motif=object({motifId:motifId||string,startBeat:beat,durationBeats:beat,relation:{type:'string',enum:['introduce','repeat','return','variation','development']},eventIds:array(string)});
  const groove=object({startBeat:beat,subdivisionBeats:beat,longShortRatio:beat});
  const transition=next&&occurrence.transitionIntent.trim()?object({toOccurrenceId:fixed(next.id),eventIds:array(string)}):{type:'null'};
  const ending=next?{type:'null'}:object({intent:fixed(plan.ending.intent),eventIds:array(string)});
  const schema=object({schemaVersion:fixed(1),runId:fixed(runId),planRevisionId:fixed(planRevisionId),planSha256:fixed(planSha256),occurrenceId:fixed(occurrenceId),voices:array(voices),events:array(event),patterns:array(object({id:string,repeatEveryBeats:beat,repetitions:integer,events:array(event)})),harmony:array(harmony),motifs:array(motif),grooveMap:array(groove),transition,ending});
  if(includeVelocity)schema.$defs={velocity:{type:'integer',enum:Array.from({length:127},(_,index)=>index+1)}};
  return schema;
}
