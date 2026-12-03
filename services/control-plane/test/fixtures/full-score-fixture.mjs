import {sha256Hex,stableJson} from '../../src/domain.mjs';
import {assembleCompositionV3} from '../../src/composition-v3.mjs';
export function fullScoreFixture({percussionFirst=false}={}){
 const b=(n,d=1)=>({n,d}),parts=[{id:'guitar',name:'Guitar',role:'complete power chords and independent high line',kind:'pitched',required:true},{id:'bass',name:'Bass',role:'independent low line',kind:'pitched',required:true},{id:'drums',name:'Drums',role:'explicit kit hits',kind:'percussion',required:true}];
 if(percussionFirst)parts.sort((a,b)=>Number(b.kind==='percussion')-Number(a.kind==='percussion'));
 const planDocument={schemaVersion:2,title:'Full-score engineering fixture',musicalPlan:{brief:'Preserve every written event without flattening.',style:'original instrumental fixture',durationSeconds:4,parts,occurrences:[{id:'a',name:'A',startBeat:b(0),durationBeats:b(8),requiredPartIds:parts.map(p=>p.id),harmonicIntent:'Open C fifth with independent bass.',recurringIdeaIds:[],transitionIntent:''}],tempoMap:[{atBeat:b(0),bpm:120}],meterMap:[{atBeat:b(0),numerator:4,denominator:4}],motifs:[],lyrics:[],ending:{occurrenceId:'a',intent:'A deliberate three-beat silence.'},openChoices:[]}};
 const event=(id,partId,voiceId,startBeat,durationBeats,kind,extra={})=>({id:`a:${id}`,partId,voiceId:`a:${voiceId}`,startBeat,durationBeats,kind,...extra});
 const planSha256=sha256Hex(stableJson(planDocument)),runId='full-score-fixture',planRevisionId='295f266f-9921-4dd6-a294-9d5d49b65fd5';
 const unit={schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId:'a',voices:[{id:'a:low',partId:'guitar',name:'Low chord',kind:'pitched'},{id:'a:high',partId:'guitar',name:'Independent answer',kind:'pitched'},{id:'a:bass',partId:'bass',name:'Bass',kind:'pitched'},{id:'a:kit',partId:'drums',name:'Kit',kind:'percussion'}],events:[
 event('entry','guitar','low',b(0),b(5),'chord',{pitchesMidi:[36,43]}),event('low-rest','guitar','low',b(5),b(3),'rest'),
 event('high-note','guitar','high',b(0),b(1,3),'note',{midi:72}),event('high-rest','guitar','high',b(1,3),b(2),'rest'),event('high-answer','guitar','high',b(7,3),b(2,3),'note',{midi:74}),event('high-tail','guitar','high',b(3),b(5),'rest'),
 event('bass-note','bass','bass',b(0),b(1),'note',{midi:24}),event('bass-rest','bass','bass',b(1),b(7),'rest'),
 event('kick','drums','kit',b(0),b(1),'percussion',{hitName:'Kick'}),event('kit-rest','drums','kit',b(1),b(7),'rest')],harmony:[{id:'a:power',startBeat:b(0),durationBeats:b(8),symbol:'C5',role:'open fifth'}],motifs:[],grooveMap:[],ending:{intent:'A deliberate three-beat silence.',eventIds:['a:low-rest']}};
 return assembleCompositionV3({planDocument,planSha256,runId,planRevisionId,units:[unit]});
}
