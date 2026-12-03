import test from 'node:test';
import assert from 'node:assert/strict';
import {stableUuid as id,sha256Hex,stableJson,validateGenerationInput} from '../src/domain.mjs';
import {reinterpretationFixture,musicalPlan,unit} from './reinterpretation-connected-fixture.mjs';
import {prepareAudioPlanReinterpretationMaterial} from '../src/audio-plan-reinterpretation-material.mjs';
import {selectReinterpretationDraft,createEditedReinterpretationDraft,appendReinterpretationDraft} from '../src/composition-reinterpretation-draft.mjs';
import {compileFullScoreReinterpretationExperiment,assertFullScoreReinterpretationExperiment} from '../src/reinterpretation-full-score-experiment.mjs';
import {assertReinterpretationGeneration,compileReinterpretationRecording} from '../src/conversation-reinterpretation-recording.mjs';
import {renderFullScoreAbc} from '../src/composition-full-score-abc.mjs';
import {keepConversationAudioCandidate} from '../src/conversation-audio-keep.mjs';
import {NATIVE_SONG_STYLE_POLICY} from '../src/request-style-policy.mjs';
import {publicConversationScoreCoverage} from '../src/conversation-score-coverage.mjs';
const clone=x=>structuredClone(x),hash=x=>sha256Hex(stableJson(x)),beat=(n,d=1)=>({n,d});
async function fixture(){
 const plan=musicalPlan();plan.parts=[{id:'lead',name:'Guitar',role:'lead guitar',kind:'pitched',required:true},{id:'bass',name:'Bass',role:'independent low notes',kind:'pitched',required:true},{id:'keys',name:'Piano',role:'full chord voicing',kind:'pitched',required:true}];for(const o of plan.occurrences)o.requiredPartIds=plan.parts.map(p=>p.id);
 const f=reinterpretationFixture({authoredPlan:plan}),baseStage=f.runStage;
 f.runStage=async args=>{const attempt=await baseStage(args);if(args.stage.endsWith(':palette'))attempt.completion.value.partVocabulary=plan.parts.map(p=>({partId:p.id,description:p.role}));
  else if(args.request.input.occurrenceId){const u=unit(args.request.input),occ=u.occurrenceId;
   u.voices.push(...plan.parts.slice(1).map(p=>({id:`${occ}:voice:${p.id}`,partId:p.id,name:p.name,kind:p.kind})));
   u.events.push({id:`${occ}:bass`,partId:'bass',voiceId:`${occ}:voice:bass`,kind:'note',midi:36,startBeat:beat(0),durationBeats:beat(4)},
    {id:`${occ}:keys`,partId:'keys',voiceId:`${occ}:voice:keys`,kind:'chord',pitchesMidi:[48,52,55],startBeat:beat(0),durationBeats:beat(4)});
   u.harmony=[{id:`${occ}:harmony`,startBeat:beat(1),durationBeats:beat(2),symbol:occ==='idea'?'Cmaj7/G':'Dm9',role:'saved harmonic direction'}];
   attempt.completion.value={...u,requiredMotifPlacements:{}};
  }attempt.completionSha256=hash(attempt.completion);return attempt;};
 const prepared=await prepareAudioPlanReinterpretationMaterial(f),revision={id:id('experimental-parent'),document:prepared.material.document};
 const selection={draftId:prepared.material.alternativeDraftId,materialSha256:prepared.material.alternativeMaterialSha256},song={id:f.parentAction.songId,projectId:id('experimental-project')};
 const request={...f.request,baseRevisionId:revision.id,context:{kind:'song',id:song.id},message:'Play this selected alternative with a polished sound.',audioIntent:'audition',alternativeSelection:selection,alternativeAuditionMode:'complete_score_experiment'};
 return {...f,revision,selection,song,request,raw:undefined,requestMessageId:id('experiment-original')};
}
function edited(f,change,key='edit'){
 const selected=selectReinterpretationDraft(f.revision.document,f.selection),composition=clone(selected.document.composition);change(composition);composition.events.sort((a,b)=>a.startBeat.n*b.startBeat.d-b.startBeat.n*a.startBeat.d||a.partId.localeCompare(b.partId)||a.voiceId.localeCompare(b.voiceId)||a.id.localeCompare(b.id));
 const draft=createEditedReinterpretationDraft({document:f.revision.document,...f.selection,baseRevisionId:f.revision.id,baseCompositionSha256:hash(selected.document.composition),composition});
 const revision={id:id(key),document:appendReinterpretationDraft(f.revision.document,draft)},selection={draftId:draft.id,materialSha256:draft.materialSha256};
 return {...f,revision,selection,request:{...f.request,baseRevisionId:revision.id,alternativeSelection:selection},requestMessageId:id(`${key}-request`)};
}
test('private experiment transmits every event/voice and exact harmony span while retaining source and defaults',async()=>{
 const f=await fixture(),before=hash(f.revision.document),a=compileFullScoreReinterpretationExperiment(f),selected=selectReinterpretationDraft(f.revision.document,f.selection),c=selected.document.composition;
 assert.equal(assertFullScoreReinterpretationExperiment(a),true);assert.doesNotThrow(()=>assertReinterpretationGeneration(a));assert.equal(hash(f.revision.document),before);
 assert.equal(a.scoreCoverage.nativeEventCount,6);assert.equal(a.scoreCoverage.otherWrittenEventCount,0);assert.equal(a.scoreCoverage.nativeParts.length,3);assert.equal(a.scoreCoverage.harmonySymbolCount,2);
 assert.deepEqual(publicConversationScoreCoverage(a.scoreCoverage),a.scoreCoverage);assert.equal(a.scoreCoverage.acousticAdherenceVerified,false);assert.equal(a.reinterpretation.maximumDurationSeconds,null);assert.equal(a.maximumDurationSeconds,null);
 const p=a.input.compositionProjection;assert.deepEqual([...new Set(p.eventLineage.filter(e=>e.sourceEventId).map(e=>e.sourceEventId))].sort(),c.events.map(e=>e.id).sort());
 assert.deepEqual([...new Set(p.tracks.flatMap(t=>t.sourceVoiceIds))].sort(),c.voices.map(v=>v.id).sort());
 for(const h of c.harmony){const spans=p.harmonyLineage.filter(s=>s.sourceHarmonyId===h.id);assert.ok(spans.length);assert.ok(spans.every(s=>s.symbol===h.symbol));assert.deepEqual(spans[0].startBeat,h.startBeat);assert.equal(spans.reduce((n,s)=>n+s.durationBeats.n/s.durationBeats.d,0),h.durationBeats.n/h.durationBeats.d);}
 assert.match(a.input.body.request.options.abc,/"Cmaj7\/G"/);assert.match(a.input.body.request.options.abc,/"N.C."/);assert.match(a.input.body.request.options.abc,/\[=C,=E,=G,\]/);
 assert.equal(a.input.body.request.seed,a.input.fullScoreExperiment.seed);assert.equal(a.input.body.request.options.cot,'full');assert.equal(a.input.body.request.options.num_inference_steps,32);assert.equal(a.input.body.request.options.semantic_max_tokens,200);
 const legacy=renderFullScoreAbc(c);assert.equal(Object.hasOwn(legacy,'harmonyLineage'),false);assert.doesNotMatch(legacy.text,/Cmaj7/);assert.deepEqual(legacy,renderFullScoreAbc(c,{harmonySymbols:false}));
});
test('bass, full piano chord and harmony edits change actual ABC while family seed/style/settings stay fixed',async()=>{
 const f=await fixture(),a=compileFullScoreReinterpretationExperiment(f);
 for(const [key,change] of [['bass',c=>c.events.find(e=>e.partId==='bass').midi+=7],['keys',c=>c.events.find(e=>e.partId==='keys').pitchesMidi=[48,53,57]],['harmony',c=>c.harmony[0].symbol='Fmaj7/A']]){
  const next=edited(f,change,key),b=compileFullScoreReinterpretationExperiment(next);assert.equal(assertFullScoreReinterpretationExperiment(b),true);assert.notEqual(b.input.body.request.options.abc,a.input.body.request.options.abc);assert.equal(b.input.body.request.seed,a.input.body.request.seed);assert.equal(b.input.body.request.options.style,a.input.body.request.options.style);assert.deepEqual(b.input.fullScoreExperiment.fixedSettings,a.input.fullScoreExperiment.fixedSettings);assert.notEqual(b.reinterpretation.materialSha256,a.reinterpretation.materialSha256);
 }
});
test('unencoded velocity, groove and articulation promises reject rather than silently auditioning unchanged controls',async()=>{
 const f=await fixture();assert.throws(()=>compileFullScoreReinterpretationExperiment(edited(f,c=>{c.events[0].velocity=100;})),{code:'reinterpretation_edit_not_transmitted'});
 for(const message of ['Increase velocity','Set written articulation marks','Change the swing groove map','Set swing to 65 percent'])assert.throws(()=>compileFullScoreReinterpretationExperiment({...f,request:{...f.request,message}}));
 const advisory=compileFullScoreReinterpretationExperiment({...f,request:{...f.request,message:'Play with staccato energy, a legato lead, swing feel and humanized texture.'}});assert.match(advisory.input.body.request.options.style,/staccato energy/);assert.equal(assertFullScoreReinterpretationExperiment(advisory),true);
 const next=edited(f,c=>{c.harmony[0].bassMidi=28;});assert.throws(()=>compileFullScoreReinterpretationExperiment(next),{code:'reinterpretation_edit_not_transmitted'});
 const quotation=edited(f,c=>{c.harmony[0].symbol='C"7';});assert.throws(()=>compileFullScoreReinterpretationExperiment(quotation),/cannot be quoted exactly/);
});
test('explicit mode/source required and tampering cannot upgrade transmission into musical qualification',async()=>{
 const f=await fixture(),a=compileFullScoreReinterpretationExperiment(f);
 for(const change of [r=>delete r.alternativeAuditionMode,r=>r.audioIntent='keep',r=>r.alternativeSelection.materialSha256='f'.repeat(64)]){const request=clone(f.request);change(request);assert.throws(()=>compileFullScoreReinterpretationExperiment({...f,request}));}
 for(const change of [a=>a.input.body.request.seed++,a=>a.input.body.request.options.abc+='z4',a=>a.input.body.request.options.guidance_scale=2,a=>a.input.body.request.options.style+=' rewritten',a=>a.scoreCoverage.acousticAdherenceVerified=true,a=>a.input.compositionProjection.harmonyLineage=[],a=>a.input.fullScoreExperiment.request.alternativeAuditionMode='native',a=>delete a.input.fullScoreExperiment,a=>delete a.input.compositionProjection,a=>delete a.scoreCoverage,a=>a.input.reinterpretationSelection.parentDocument.notes='changed']){
  const b=clone(a);change(b);assert.throws(()=>assertFullScoreReinterpretationExperiment(b));
 }
 const b=clone(a);b.input.body.request.seed++;b.input.fullScoreExperiment.seed=b.input.body.request.seed;const {proofSha256,...proof}=b.input.fullScoreExperiment;b.input.fullScoreExperiment.proofSha256=hash(proof);
 b.input.requestSha256=validateGenerationInput(b.input.body,b.input.idempotencyKey,{stylePolicy:NATIVE_SONG_STYLE_POLICY}).requestHash;b.reinterpretation.generationRequestSha256=b.input.requestSha256;b.realizationContext.sourceDerivation=clone(b.reinterpretation);delete b.contentSha256;b.contentSha256=hash(b);
 assert.doesNotThrow(()=>assertReinterpretationGeneration(b));assert.throws(()=>assertFullScoreReinterpretationExperiment(b),{code:'full_score_experiment_unavailable'});
 assert.equal(assertFullScoreReinterpretationExperiment({kind:'generate_recording',input:{}}),false);
});

test('Keep rejects altered/stripped experimental mode or coverage before asset access or revision writes',async()=>{
 const f=await fixture(),a=compileFullScoreReinterpretationExperiment(f);let writes=0,assets=0;
 const output={assetId:id('private-output'),sha256:'a'.repeat(64),takeIds:[id('private-take')],reinterpretation:a.reinterpretation};
 const deps={getSongPlanPublication:async()=>null,getSongPlan:async()=>({songId:f.song.id,currentRevision:f.revision}),getAsset:async()=>{assets++;assert.fail('Invalid experimental proof reached asset access');},appendSongPlanRevision:async()=>{writes++;assert.fail('Invalid experimental proof reached publication');}};
 for(const mutate of [a=>delete a.input.fullScoreExperiment,a=>a.input.fullScoreExperiment.request.alternativeAuditionMode='native',a=>a.scoreCoverage.nativeEventCount--,a=>delete a.scoreCoverage]){
  const action=clone(a);mutate(action);await assert.rejects(keepConversationAudioCandidate({songId:f.song.id,actionId:a.id,baseRevisionId:f.revision.id,action,output},deps));
 }
 assert.equal(writes,0);assert.equal(assets,0);
});

test('added and deleted notes transmit editor velocity defaults without claiming changed dynamics',async()=>{
 const f=await fixture(),a=compileFullScoreReinterpretationExperiment(f);
 const next=edited(f,c=>{const e=c.events.find(e=>e.id==='idea:entry');e.durationBeats=beat(2);c.events.push({...clone(e),id:'idea:added',startBeat:beat(2),midi:e.midi+2,velocity:80});c.transitions[0].eventIds=c.transitions[0].eventIds.map(id=>id==='idea:entry'?'idea:added':id);},'added');
 const b=compileFullScoreReinterpretationExperiment(next);assert.equal(assertFullScoreReinterpretationExperiment(b),true);assert.equal(b.scoreCoverage.nativeEventCount,a.scoreCoverage.nativeEventCount+1);assert.equal(b.input.body.request.seed,a.input.body.request.seed);assert.ok(b.input.compositionProjection.unsupportedControls.eventControls.some(e=>e.eventId==='idea:added'&&e.velocity===80));
 const removed=edited(next,c=>{c.events=c.events.filter(e=>e.id!=='idea:added');c.events.find(e=>e.id==='idea:entry').durationBeats=beat(4);c.transitions[0].eventIds=c.transitions[0].eventIds.map(id=>id==='idea:added'?'idea:entry':id);},'removed');
 const d=compileFullScoreReinterpretationExperiment(removed);assert.equal(d.input.body.request.options.abc,a.input.body.request.options.abc);assert.equal(d.input.body.request.seed,a.input.body.request.seed);
});

test('case-equivalent Song and selected-draft UUID aliases retain the family comparison seed',async()=>{
 const f=await fixture(),before=hash(f.revision.document),a=compileFullScoreReinterpretationExperiment(f);
 const selection={...f.selection,draftId:f.selection.draftId.toUpperCase()},song={...f.song,id:f.song.id.toUpperCase(),projectId:f.song.projectId.toUpperCase()};
 const b=compileFullScoreReinterpretationExperiment({...f,song,selection,request:{...f.request,alternativeSelection:selection,context:{kind:'song',id:song.id}},requestMessageId:id('case-alias')});
 assert.equal(a.input.body.request.seed,b.input.body.request.seed);assert.equal(a.input.body.request.options.abc,b.input.body.request.options.abc);assert.equal(assertFullScoreReinterpretationExperiment(b),true);
 assert.equal(b.input.fullScoreExperiment.seedFamily.songId,song.id);assert.equal(b.input.reinterpretationSelection.selection.draftId,selection.draftId);assert.equal(hash(f.revision.document),before);
});
