// Provider structure follows the same unit contract as composition-v3.
// Musical timing, coverage, source locks and coherence remain server checks.
import { compositionMotifAuthoringContext } from './composition-motif-authoring-contract.mjs';
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'},integer={type:'integer'};
const array=items=>({type:'array',items});
const fixed=value=>({type:typeof value==='number'?'integer':'string',enum:[value]});
const nullable=value=>({anyOf:[value,{type:'null'}]});
const beat=object({n:integer,d:integer});
// Azure Structured Outputs does not support numeric minimum/maximum keywords.
const velocity=nullable({$ref:'#/$defs/velocity'});
const midiPitch={$ref:'#/$defs/midiPitch'};
const chordPitches={...array(midiPitch),description:'Exactly 2 through 32 distinct MIDI pitches in ascending order. A single pitched event uses kind note instead.'};

export function compositionUnitResponseSchema({runId,planRevisionId,planSha256,occurrenceId,plan,includeVelocity=true,contractVersion=1,priorUnits=[]}) {
  if(![1,2,3,4].includes(contractVersion))throw new Error('Unknown composition authoring contract.');
  const position=plan.occurrences.findIndex(item=>item.id===occurrenceId);
  if(position<0)throw new Error('The response contract needs a reviewed occurrence.');
  const occurrence=plan.occurrences[position],next=plan.occurrences[position+1];
  const partId={type:'string',enum:plan.parts.map(p=>p.id)};
  const pitchedIds=plan.parts.filter(p=>p.kind!=='percussion').map(p=>p.id);
  const percussionIds=plan.parts.filter(p=>p.kind==='percussion').map(p=>p.id);
  const motifId=plan.motifs.length?{type:'string',enum:plan.motifs.map(m=>m.id)}:null;
  const tuplet=object({groupId:string,actual:integer,normal:integer,index:integer,unitBeats:beat});
  const common={id:string,partId,voiceId:string,startBeat:beat,durationBeats:beat,motifId:motifId?nullable(motifId):{type:'null'},tieGroupId:nullable(string),tuplet:nullable(tuplet)};
  const noteProperties={...common,partId:{type:'string',enum:pitchedIds},kind:fixed('note'),midi:midiPitch};
  const chordProperties={...common,partId:{type:'string',enum:pitchedIds},kind:fixed('chord'),pitchesMidi:chordPitches};
  const percussionProperties={...common,partId:{type:'string',enum:percussionIds},kind:fixed('percussion'),hitName:nullable(string),hitMidi:nullable(midiPitch)};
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
  const harmony=object({id:string,startBeat:beat,durationBeats:beat,symbol:string,role:string,bassMidi:nullable(midiPitch),voicingMidi:{...nullable(chordPitches),description:'Null if no explicit multi-note voicing is intended. Otherwise 2 through 32 unique ascending MIDI pitches. Never an empty or singleton array; a single-note pedal may use bassMidi without inventing chord tones.'}});
  const motif=object({motifId:motifId||string,startBeat:beat,durationBeats:beat,relation:{type:'string',enum:['introduce','repeat','return','variation','development']},eventIds:array(string)});
  const groove=object({startBeat:beat,subdivisionBeats:beat,longShortRatio:beat});
  // V4 delegates exact boundary receipts, never musical notes or intent, to the compiler.
  const boundaryEventIds=contractVersion===4?{type:'null',description:'Compiler-owned boundary receipt. Must be null; author the complete musical transition or ending in the actual events.'}:array(string);
  const transition=next&&occurrence.transitionIntent.trim()?object({toOccurrenceId:fixed(next.id),eventIds:boundaryEventIds}):{type:'null'};
  const ending=next?{type:'null'}:object({intent:fixed(plan.ending.intent),eventIds:boundaryEventIds});
  const schema=object({schemaVersion:fixed(1),runId:fixed(runId),planRevisionId:fixed(planRevisionId),planSha256:fixed(planSha256),occurrenceId:fixed(occurrenceId),voices:array(voices),events:array(event),patterns:array(object({id:string,repeatEveryBeats:beat,repetitions:integer,events:array(event)})),harmony:array(harmony),motifs:array(motif),grooveMap:array(groove),transition,ending});
  if(contractVersion>=3){
    const {requiredMotifObligations}=compositionMotifAuthoringContext({plan,occurrenceId,priorUnits});
    schema.properties.requiredMotifPlacements=object(Object.fromEntries(requiredMotifObligations.map(obligation=>[obligation.motifId,
      object({...motif.properties,motifId:fixed(obligation.motifId),relation:{type:'string',enum:obligation.firstPlacementRelations}})])));
    schema.required.push('requiredMotifPlacements');
    schema.properties.motifs={...array(motif),description:'Additional optional placements only. Each required identity has its earliest current-unit placement in requiredMotifPlacements; later placements of that identity may appear here at strictly later beats. Use [] when unused.'};
  }
  schema.$defs={midiPitch:{type:'integer',enum:Array.from({length:128},(_,index)=>index)},...(includeVelocity?{velocity:{type:'integer',enum:Array.from({length:127},(_,index)=>index+1)}}:{})};
  return schema;
}
