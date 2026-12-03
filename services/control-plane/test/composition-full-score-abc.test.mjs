import test from 'node:test';
import assert from 'node:assert/strict';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {renderFullScoreAbc,fullScorePercussionPitch} from '../src/composition-full-score-abc.mjs';
import {compileCompositionProjection} from '../src/composition-projection.mjs';
import {validateCommitEnvelope,compileSongCommit} from '../src/commit.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const beat=(n,d=1)=>({n,d}),id='295f266f-9921-4dd6-a294-9d5d49b65fd5';
function fixture(){
 const data=rationalFixture();data.planRevisionId=id;for(const u of data.units)u.planRevisionId=id;
 const u=data.units[0],rest=u.events.find(e=>e.id==='verse-a:drum-rest');rest.durationBeats=beat(3);rest.startBeat=beat(1);
 u.events.push({id:'verse-a:kick',partId:'drums',voiceId:'verse-a:voice:drums',startBeat:beat(0),durationBeats:beat(1),kind:'percussion',hitName:'Kick'});
 u.voices.push({id:'verse-a:counter',partId:'guitar',name:'Independent high line',kind:'pitched'});
 u.events.push({id:'verse-a:counter-note',partId:'guitar',voiceId:'verse-a:counter',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:72},{id:'verse-a:counter-rest',partId:'guitar',voiceId:'verse-a:counter',startBeat:beat(1),durationBeats:beat(3),kind:'rest'});
 return data;
}
function composition(){return assembleCompositionV3(fixture());}
const fullOptions=c=>({mode:'complete_score_experimental',selected:true,cot:'full',selectedPartIds:c.parts.map(p=>p.id)});
test('complete source coverage includes chords, drums, polyphony, exact thirds and changing meter/tempo without mutation',()=>{
 const c=composition(),before=stableJson(c),r=renderFullScoreAbc(c);
 assert.equal(stableJson(c),before);assert.deepEqual(r,renderFullScoreAbc(c));
 assert.deepEqual([...new Set(r.lineage.filter(x=>!x.padding).map(x=>x.sourceEventId))].sort(),c.events.map(e=>e.id).sort());
 assert.match(r.text,/\[=C,=G,\]1/);assert.match(r.text,/%%MIDI channel 10/);assert.match(r.text,/\[M:3\/4\]/);assert.match(r.text,/\[Q:1\/4=90\]/);assert.match(r.text,/1\/3/);
 const guitar=r.tracks.filter(t=>t.partId==='guitar');assert.equal(guitar.length,2);assert.ok(guitar.some(t=>t.sourceVoiceIds.includes('verse-a:counter')));
 assert.deepEqual(r.percussionMappings,[{eventId:'verse-a:kick',midi:36,source:'declared_general_midi_kit',name:'Kick'}]);
 for(const e of c.events){const segments=r.lineage.filter(s=>s.sourceEventId===e.id);assert.equal(segments.reduce((n,s)=>n+s.durationBeats.n/s.durationBeats.d,0),e.durationBeats.n/e.durationBeats.d);assert.deepEqual(segments[0].startBeat,e.startBeat);}
});
test('explicit General MIDI hits win; only declared named kit mappings are accepted',()=>{
 assert.equal(fullScorePercussionPitch({hitMidi:35,hitName:'Kick'}).midi,35);
 assert.throws(()=>fullScorePercussionPitch({id:'out-of-kit',hitMidi:100}),/range 35–81/);
 assert.equal(fullScorePercussionPitch({hitName:'Closed Hi-Hat'}).midi,42);
 assert.equal(fullScorePercussionPitch({hitName:'Floor Tom'}).midi,41);
 assert.throws(()=>fullScorePercussionPitch({id:'unknown',hitName:'alien wobble'}),/explicit General MIDI/);
 const c=composition();c.events.find(e=>e.id==='verse-a:kick').hitName='unknown drum';assert.throws(()=>renderFullScoreAbc(c),/no declared kit mapping/);
});
test('full mode is separately explicit and rejects omissions, stale IDs, duplicates and COT off',()=>{
 const c=composition(),r=compileCompositionProjection(c,id,fullOptions(c));assert.equal(r.report.status,'blocked',r.report.reason);assert.equal(r.report.experimental,true);assert.deepEqual(r.report.droppedEventKinds,{});assert.equal(r.report.candidateAbcSha256,sha256Hex(r.candidateAbc));
 for(const selectedPartIds of [[],['guitar'],['guitar','drums','missing'],['guitar','drums','drums']])assert.equal(compileCompositionProjection(c,id,{...fullOptions(c),selectedPartIds}).report.status,'blocked');
 assert.equal(compileCompositionProjection(c,id,{...fullOptions(c),selected:false}).report.status,'blocked');
 assert.equal(compileCompositionProjection(c,id,{...fullOptions(c),cot:'off'}).report.status,'blocked');
 assert.match(compileCompositionProjection(c,id,{selected:true,selectedPartIds:['guitar']}).report.reason,/contains polyphony/);
});
function envelope(settings={}){return validateCommitEnvelope({planRevisionId:id,commitId:id,clientGenerationId:id,idempotencyKey:'full-score-regression',createdAt:'2026-10-03T00:00:00Z',settings:{seed:1,cot:'full',guidance_scale:1,num_inference_steps:8,semantic_min_tokens:0,semantic_max_tokens:2048,unresolvedAsInstrumental:false,useCompositionProjection:true,compositionProjectionPartIds:['guitar','drums','vocal'],compositionProjectionMode:'complete_score_experimental',...settings}});}
test('normal Commit retains all canonical events and complete export diagnostics but blocks incompatible native dispatch',()=>{
 const data=fixture(),c=assembleCompositionV3(data),e=envelope();const r=compileSongCommit({song:{id,projectId:id},plan:{songPlanId:id,currentRevision:{id,revisionNumber:1,createdAt:'2026-10-03T00:00:00Z',document:{...data.planDocument,composition:c}}},envelope:e,renderer:{configured:true,modelId:'yue2-q4',backend:'cuda',revision:'receipt0924',imageDigest:`sha256:${'a'.repeat(64)}`}});
 assert.equal(r.readiness.ready,false,JSON.stringify(r.readiness.items));assert.equal(r.request.options.abc,undefined);assert.equal(r.manifest.composition.projectedScoreAbcSha256,null);assert.equal(r.compositionProjection.selectedParts.length,3);assert.equal(r.compositionProjection.tracks.reduce((n,t)=>n+t.eventCount,0),c.events.length);assert.match(r.compositionProjection.reason,/outside the documented native/);assert.deepEqual(r.manifest.planSnapshot.composition,c);
 assert.throws(()=>envelope({compositionProjectionMode:'selected_parts'}),/2-part/);assert.throws(()=>envelope({compositionProjectionMode:'unqualified'}),/Unknown composition/);
});
