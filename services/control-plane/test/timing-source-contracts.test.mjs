import test from 'node:test';
import assert from 'node:assert/strict';
import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {convertAbsoluteFrame} from '../src/composition-timing.mjs';
import {compileSongEffectiveSchedule} from '../src/song-effective-schedule.mjs';
import {validateSourceSelectionManifest,mapSourceSelectionFrames,sourceAnalysisCoverage,sourceAnalysisCacheKey} from '../src/source-selection-manifest.mjs';
import {createSongProtection,validateSongProtections,assertSongProtections,songProtectionCapabilities} from '../src/song-protections.mjs';
import {songPerformanceSource,audioStageCacheIdentity} from '../src/song-performance-source.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';

const id=name=>stableUuid(`timing-source-contracts:${name}`),sha=name=>sha256Hex(name);
const scoreDocument=()=>({schemaVersion:2,sectionDefinitions:[],sectionInstances:[],notes:'',composition:assembleCompositionV3(rationalFixture())});
function selection(){return {id:id('selection'),asset:{assetId:id('original'),sha256:sha('original'),decoded:{frameCount:100,sampleRateHz:44100,channels:2}},range:{startFrame:5,endFrame:20},preparation:{policy:'absolute_endpoint_resample',version:'1'},intendedRole:null,requestedPreservation:'original_asset',disposition:{kind:'use',purpose:'reference',reason:'Retain the pulse as a tentative reference.'}};}
function analysis(){return {windows:[{sourceStartFrame:5,sourceEndFrame:20,preparedSampleRateHz:48000,preparedFrameCount:17,preparedSha256:sha('prepared'),edgeUncertaintyFrames:1}],promptContractSha256:sha('prompt'),provider:'fixture',model:'fixture-model-v1',runtimeSha256:sha('runtime')};}

test('independent swing/tuplet/tempo/meter fixture exposes exact frame endpoints at 48 and 44.1 kHz',()=>{
 // At 120 BPM with 2:1 eighth swing, 1/3 and 2/3 quarter positions
 // become 4/9 and 7/9 quarter beats. Tempo changes at beat 4 to 90 BPM.
 for(const [rate,expected]of [[48000,[0,10667,18667,24000,96000,128000,192000]],[44100,[0,9800,17150,22050,88200,117600,176400]]]){
  const document=scoreDocument();document.arrangement={schemaVersion:1,id:id('arrangement'),renderSampleRateHz:rate,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[],clips:[]};
  const schedule=compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('revision'),document}});
  const byId=new Map(schedule.events.map(entry=>[entry.eventId,entry]));
  assert.deepEqual([byId.get('verse-a:entry').startFrame,byId.get('verse-a:triplet-2').startFrame,byId.get('verse-a:triplet-3').startFrame,byId.get('verse-a:last').startFrame,byId.get('refrain-b:entry').startFrame,byId.get('refrain-b:last').startFrame,schedule.endpoints.scoreEndFrame],expected);
  assert.equal(schedule.events.find(entry=>entry.event.kind==='rest').endpoints.noteOnFrame,null);
  assert.equal(schedule.endpoints.audibleReleaseEndFrame,null);assert.equal(schedule.endpoints.effectTailEndFrame,null);assert.equal(schedule.endpoints.fullBandSilenceFrame,null);
  assert.equal(schedule.ending.performedEndingQualified,false);
  const {scheduleSha256,...unsigned}=schedule;assert.equal(scheduleSha256,sha256Hex(stableJson(unsigned)));
 }
});

test('source conversion rounds absolute endpoints and shared boundaries once',()=>{
 assert.deepEqual([0,5,6,10].map(frame=>convertAbsoluteFrame(frame,44100,48000)),[0,5,7,11]);
 const input=selection();input.range={startFrame:5,endFrame:6};
 assert.deepEqual(mapSourceSelectionFrames(input,{timelineSampleRateHz:48000,timelineStartFrame:100}),{selectionId:input.id,sourceSampleRateHz:44100,timelineSampleRateHz:48000,sourceStartFrame:5,sourceEndFrame:6,convertedSourceStartFrame:5,convertedSourceEndFrame:7,timelineStartFrame:100,timelineEndFrame:102,rounding:'absolute_endpoint_nearest_ties_up'});
 assert.equal(convertAbsoluteFrame(1,2,1),1); // Independent half-frame tie.
 assert.throws(()=>convertAbsoluteFrame(Number.MAX_SAFE_INTEGER,1,768000),/bounds/);
});

test('mixed schedule retains immutable source coordinates and absolute placement without BPM respeeding',()=>{
 const document=scoreDocument();document.arrangement={schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:id('track'),name:'Source',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:id('clip'),trackId:id('track'),source:{assetId:id('original'),sha256:sha('original'),sampleRateHz:44100,startSample:5,endSample:6},timelineStartFrame:100,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]}]};
 const before=compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('revision'),document}});
 const revised=rationalFixture();revised.planDocument.musicalPlan.tempoMap[0].bpm=60;revised.planDocument.musicalPlan.durationSeconds=6;
 revised.planSha256=sha256Hex(stableJson(revised.planDocument));for(const unit of revised.units)unit.planSha256=revised.planSha256;
 document.composition=assembleCompositionV3(revised);
 const after=compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('revision2'),document}});
 assert.deepEqual(after.sourcePlacements,before.sourcePlacements);assert.equal(after.sourcePlacements[0].timelineEndFrame,102);
 assert.notEqual(after.endpoints.scoreEndFrame,before.endpoints.scoreEndFrame);
 assert.notEqual(after.scheduleSha256,before.scheduleSha256);
 document.arrangement.tracks[0].id=document.arrangement.tracks[0].id.toUpperCase();
 assert.equal(compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('case-variant'),document}}).sourcePlacements[0].active,true,'UUID membership is case-insensitive like arrangement validation and rendering');
 document.arrangement.tracks.push({id:id('muted-solo'),name:'Muted solo',kind:'sample',role:null,muted:true,solo:true,gainDb:0,pan:0,locks:[]});
 const silent=compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('silent'),document}});
 assert.equal(silent.sourcePlacements[0].active,false);assert.equal(silent.endpoints.placementEndFrame,0,'muted solo suppresses other audio exactly as the arrangement renderer does');
});

test('unsupported discontinuous groove reset rejects schedule and performer admission without altering saved score',()=>{
 const document=scoreDocument(),score=document.composition;
 score.grooveMap.push({...structuredClone(score.grooveMap[0]),atBeat:{n:1,d:2},longShortRatio:{n:1,d:1}});
 document.arrangement={schemaVersion:1,id:id('scoped-arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[],clips:[]};
 const original=structuredClone(document);
 for(const compile of [compileSongEffectiveSchedule,songPerformanceSource])assert.throws(()=>compile({songId:id('song'),revision:{id:id('revision'),document}}),error=>error.code==='effective_groove_transition_unsupported');
 const scoped=compileSongEffectiveSchedule({songId:id('song'),revision:{id:id('revision'),document},scope:'arrangement_only'});
 assert.equal(scoped.scope,'arrangement_only');assert.equal(scoped.maps,null);assert.deepEqual(scoped.events,[]);
 assert.equal(scoped.root.documentSha256,sha256Hex(stableJson(document)),'scoped audio scheduling retains the complete saved-root identity');
 assert.equal(scoped.root.compositionSha256,sha256Hex(stableJson(score)));
 assert.deepEqual(document,original);
});

test('manifest is optional on existing roots and preserves unknown musical role without upgrading intent',()=>{
 const document=scoreDocument();assert.equal(validateSongPlanDocument(document).sourceSelectionManifest,undefined);
 document.sourceSelectionManifest={schemaVersion:1,selections:[selection()]};
 assert.deepEqual(validateSongPlanDocument(document).sourceSelectionManifest,document.sourceSelectionManifest);
 const invalid=structuredClone(document.sourceSelectionManifest);invalid.selections[0].range.endFrame=101;
 assert.throws(()=>validateSourceSelectionManifest(invalid),/range.endFrame/);
 invalid.selections[0].range.endFrame=20;invalid.selections[0].asset.decoded.channels=0;assert.throws(()=>validateSourceSelectionManifest(invalid),/channels/);
});

test('analysis windows retain overlaps, gaps and edge uncertainty; invalid converted frame counts reject',()=>{
 const source=selection(),a=analysis().windows[0];
 const coverage=sourceAnalysisCoverage(source,[{...a,sourceEndFrame:10,preparedFrameCount:6},{...a,sourceStartFrame:8,sourceEndFrame:12,preparedFrameCount:4},{...a,sourceStartFrame:15,preparedFrameCount:6}]);
 assert.equal(coverage.completeCoverage,false);assert.deepEqual(coverage.uncovered,[{startFrame:12,endFrame:15}]);
 assert.equal(coverage.windows.length,3);assert.equal(coverage.windows[0].edgeUncertaintyFrames,1);assert.equal(coverage.perceptionQualified,false);
 assert.throws(()=>sourceAnalysisCoverage(source,[{...a,preparedFrameCount:16}]),/frame count/);
 assert.throws(()=>sourceAnalysisCoverage(source,[{...a,sourceStartFrame:4}]),/sourceStartFrame/);
});

test('perception reuse binds original/window/preparation/prompt/model/runtime while wrapper-role edits reuse evidence',()=>{
 const source=selection(),contract=analysis(),key=sourceAnalysisCacheKey(source,contract);
 const relabeled=structuredClone(source);relabeled.id=id('other');relabeled.intendedRole='Tentative bass contour';relabeled.disposition={kind:'omit',purpose:'reference',reason:'Omit from this candidate.'};
 assert.equal(sourceAnalysisCacheKey(relabeled,contract),key);
 for(const update of [s=>s.asset.sha256=sha('different'),s=>s.preparation.version='2',s=>s.range.startFrame=4]){
  const changed=structuredClone(source);update(changed);assert.notEqual(sourceAnalysisCacheKey(changed,contract),key);
 }
 for(const field of ['promptContractSha256','runtimeSha256','model']){
  const changed=structuredClone(contract);changed[field]=field==='model'?'other-model':sha('changed');assert.notEqual(sourceAnalysisCacheKey(source,changed),key);
 }
});

test('five protection classes report supported bounds and never accept unproved audio classes',()=>{
 assert.deepEqual(songProtectionCapabilities.classes.map(item=>item.class),['symbolic','effective_timing','dry_recording','processed_track','final_contribution']);
 const document=scoreDocument();
 for(const protectionClass of ['dry_recording','processed_track','final_contribution'])assert.throws(()=>createSongProtection(document,{id:id('lock'),class:protectionClass,scope:{occurrenceId:'verse-a',partId:'guitar'}}),error=>error.code==='song_protection_unsupported');
});

test('effective protection detects groove/upstream tempo and forbids simultaneous rebaseline or unlock',()=>{
 const before=scoreDocument();before.protections={schemaVersion:1,entries:[createSongProtection(before,{id:id('lock'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'guitar'},sampleRateHz:48000})]};
 for(const remove of [false,true]){
  const after=structuredClone(before);after.composition.grooveMap[0].longShortRatio={n:3,d:1};
  if(remove)after.protections.entries=[];
  else after.protections.entries=[createSongProtection(after,{id:id('lock'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'guitar'},sampleRateHz:48000})];
  assert.throws(()=>assertSongProtections(before,after),error=>error.code==='song_protection_conflict');
 }
 const unlocked=structuredClone(before);unlocked.protections.entries=[];assert.equal(assertSongProtections(before,unlocked),true);
 const after=structuredClone(unlocked);after.composition.grooveMap[0].longShortRatio={n:3,d:1};assert.equal(assertSongProtections(unlocked,after),true);
 const wrongBaseline=structuredClone(before);wrongBaseline.protections.entries[0].baselineSha256=sha('forged');assert.throws(()=>validateSongProtections(wrongBaseline),/baseline/);
 assert.throws(()=>songPerformanceSource({songId:id('song'),revision:{id:id('revision'),document:wrongBaseline}}),/baseline/);
});

test('symbolic and effective protections preserve different promises',()=>{
 const before=scoreDocument(),scope={occurrenceId:'refrain-b',partId:'guitar'};
 const symbolic=createSongProtection(before,{id:id('symbolic'),class:'symbolic',scope});
 const timing=createSongProtection(before,{id:id('timing'),class:'effective_timing',scope,sampleRateHz:48000});
 const after=structuredClone(before);after.composition.tempoMap[0].bpm=60;
 assert.equal(assertSongProtections({...before,protections:{schemaVersion:1,entries:[symbolic]}},after),true);
 assert.throws(()=>assertSongProtections({...before,protections:{schemaVersion:1,entries:[timing]}},after),/effective_timing/);
});

test('stage cache lineage isolates dry performance and includes sidechain/state/tail dependencies downstream',()=>{
 const make=stage=>({stage,scopeId:'drums',scheduleSha256:sha('drum schedule'),assetSha256s:[sha('kit')],runtimeSha256:sha('engine'),upstream:[],parameters:{},randomState:{scope:'drums',seed:5,roundRobin:0},sampleRateHz:48000,startFrame:0,endFrame:192000,latencyFrames:0,tailFrames:0});
 const dry=make('dry_performance'),dryKey=audioStageCacheIdentity(dry).cacheKey;
 const bus={...make('bus'),scopeId:'shared compressor',upstream:[{role:'audio',cacheKey:dryKey},{role:'sidechain',cacheKey:sha('bass A')}]};
 const prior=audioStageCacheIdentity(bus).cacheKey;bus.upstream[1].cacheKey=sha('bass B');
 assert.notEqual(audioStageCacheIdentity(bus).cacheKey,prior);assert.equal(audioStageCacheIdentity(dry).cacheKey,dryKey);
 for(const property of ['latencyFrames','tailFrames']){const changed=structuredClone(bus);changed[property]=100;assert.notEqual(audioStageCacheIdentity(changed).cacheKey,audioStageCacheIdentity(bus).cacheKey);}
 assert.throws(()=>audioStageCacheIdentity({...dry,upstream:bus.upstream}),/downstream/);
 assert.throws(()=>audioStageCacheIdentity({...bus,songRevision:'unrelated'}),/bounded/);
 assert.throws(()=>audioStageCacheIdentity({...dry,parameters:{gain:Infinity}}),/finite/);
});
