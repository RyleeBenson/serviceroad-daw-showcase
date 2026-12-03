import test from 'node:test';
import assert from 'node:assert/strict';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {exportCompositionMidi} from '../src/composition-midi.mjs';
import {parseMusicReferenceMidi} from '../src/music-reference-midi.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const beat=n=>({n,d:1});
function score(velocities=null){
  const planDocument={schemaVersion:2,title:'Intensity fixture',musicalPlan:{style:'piano and closed hats',brief:'A held chord with a quiet hat.',durationSeconds:2,
    parts:[{id:'keys',name:'Keys',kind:'pitched',role:'Hold the harmony.',required:true},{id:'drums',name:'Drums',kind:'percussion',role:'Closed hat.',required:true}],
    occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['keys','drums'],harmonicIntent:'C major.',recurringIdeaIds:[],transitionIntent:''}],
    tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],openChoices:[],ending:{occurrenceId:'ending',intent:'Hold through the boundary.'}}};
  const planSha256=sha256Hex(stableJson(planDocument)),runId='velocity_run',planRevisionId='velocity_plan';
  const events=[
    {id:'ending:entry',partId:'keys',voiceId:'ending:lead',startBeat:beat(0),durationBeats:beat(4),kind:'note',midi:61},
    {id:'ending:chord',partId:'keys',voiceId:'ending:chords',startBeat:beat(0),durationBeats:beat(4),kind:'chord',pitchesMidi:[60,64,67]},
    {id:'ending:hat',partId:'drums',voiceId:'ending:kit',startBeat:beat(0),durationBeats:beat(1),kind:'percussion',hitName:'closed_hi_hat',hitMidi:42},
    {id:'ending:kit-rest',partId:'drums',voiceId:'ending:kit',startBeat:beat(1),durationBeats:beat(3),kind:'rest'}];
  if(velocities)events.slice(0,3).forEach((event,index)=>{event.velocity=velocities[index];});
  const units=[{schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId:'ending',voices:[{id:'ending:lead',partId:'keys',name:'Lead',kind:'pitched'},{id:'ending:chords',partId:'keys',name:'Chords',kind:'pitched'},{id:'ending:kit',partId:'drums',name:'Kit',kind:'percussion'}],events,harmony:[],motifs:[],grooveMap:[],ending:{intent:planDocument.musicalPlan.ending.intent,eventIds:['ending:entry','ending:chord']}}];
  return assembleCompositionV3({planDocument,planSha256,planRevisionId,runId,planReviewId:'velocity_review',units});
}
test('v3 authored intensity survives note, chord and closed-hat MIDI export',()=>{
  const composition=score([71,88,55]),parsed=parseMusicReferenceMidi(exportCompositionMidi(composition));
  assert.deepEqual(parsed.events.map(event=>[event.midi,event.velocity]).sort((a,b)=>a[0]-b[0]),[[42,55],[60,88],[61,71],[64,88],[67,88]]);
  assert.equal(composition.events.find(event=>event.id==='ending:hat').hitMidi,42);
});
test('v3 absent intensity preserves legacy note, chord and percussion defaults',()=>{
  const composition=score(),parsed=parseMusicReferenceMidi(exportCompositionMidi(composition));
  assert.ok(composition.events.every(event=>!Object.hasOwn(event,'velocity')));
  assert.deepEqual(parsed.events.map(event=>[event.midi,event.velocity]).sort((a,b)=>a[0]-b[0]),[[42,96],[60,82],[61,96],[64,82],[67,82]]);
});
