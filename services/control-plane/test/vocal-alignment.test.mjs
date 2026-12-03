import test from 'node:test';
import assert from 'node:assert/strict';
import {productionFixture,ids} from './fixtures/production-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {sha256Hex,stableJson,stableUuid} from '../src/domain.mjs';
import {createVocalAlignment,validateVocalAlignment,reconcileVocalAlignment,vocalAlignmentSourceVersions,assertVocalPerformanceAdmission} from '../src/vocal-alignment.mjs';
import {compileVocalAlignmentEdit} from '../src/vocal-alignment-edit.mjs';
import {dispatchVocalAlignmentRoute,assertVocalPronunciationAssets} from '../src/vocal-alignment-api.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {assertSongRevisionPreservation} from '../src/song-revision-guards.mjs';
import {createSongProtection} from '../src/song-protections.mjs';
import {buildSongRootDependencies,validateSongRootDependencies} from '../src/song-root-dependencies.mjs';
import {createProductionBinding} from '../src/production-decision.mjs';
import {materializeProductionComposition} from '../src/production-compiler.mjs';
import {operation} from './fixtures/production-fixture.mjs';
import {supersedeAppliedProduction} from '../src/production-archive.mjs';
import {materializeReviewedCompositionRoot} from '../src/composition-reviewed-root.mjs';
import {validateStoredCompositionProposal} from '../src/composition-proposal-integrity.mjs';
import {planContentHash} from '../src/musical-plan.mjs';

const hash=value=>sha256Hex(stableJson(value)),beat=(n,d=1)=>({n,d});
function fixture(lyricText=null){
  const f=productionFixture(),unit=f.data.units[0],note=unit.events.find(event=>event.id==='verse-a:vocal-note');note.durationBeats=beat(1,2);
  if(lyricText!==null){const lyric=f.data.planDocument.musicalPlan.lyrics[0];lyric.text=lyricText;lyric.sha256=sha256Hex(lyricText);f.data.planSha256=hash(f.data.planDocument);for(const unit of f.data.units)unit.planSha256=f.data.planSha256;}
  unit.events.push({...structuredClone(note),id:'verse-a:vocal-melisma',startBeat:beat(1,2),midi:71});
  const document={...f.source.document,composition:assembleCompositionV3(f.data)},version=vocalAlignmentSourceVersions(document)[0];
  const segment={id:'phrase:hold',sourceVersionHash:version.versionHash,textStart:0,textEnd:4,partId:'vocal',occurrenceId:'verse-a',startBeat:beat(0),durationBeats:beat(1),noteIds:['verse-a:vocal-note','verse-a:vocal-melisma'],syllables:[{id:'syllable:hold',textStart:0,textEnd:4,startBeat:beat(0),durationBeats:beat(1),noteIds:['verse-a:vocal-note','verse-a:vocal-melisma'],language:'en',pronunciation:'hoʊld',pronunciationAsset:null,phonemes:[{symbol:'h',alphabet:'ipa',language:'en',startBeat:beat(0),durationBeats:beat(1,4)},{symbol:'oʊld',alphabet:'ipa',language:'en',startBeat:beat(1,4),durationBeats:beat(3,4)}],melisma:true,slurId:'slur:hold'}],state:'aligned',unresolved:[]};
  const breath={id:'breath:hold',partId:'vocal',occurrenceId:'verse-a',startBeat:beat(1),durationBeats:beat(1,2),state:'aligned',unresolved:[]};
  return {document,segment,breath,alignment:{segments:[segment],breaths:[breath],requiredControls:[],sampleRateHz:48000}};
}
function withAlignment(f){f.document.vocalAlignment=createVocalAlignment({document:f.document,...f.alignment});return f;}
function command(document,{noteEdit=null,alignment=null}={}){return {schemaVersion:1,compositionHash:hash(document.composition),alignmentHash:document.vocalAlignment?hash(document.vocalAlignment):null,noteEdit,alignment};}
const noteEdit=(changes,allowedChanges=['pitch'])=>({type:'edit_rational_composition',occurrenceId:'verse-a',partId:'vocal',allowedChanges,changes});

test('saved vocal alignment binds exact supplied text, melisma, pronunciation and breath to the effective clock',()=>{
  const f=withAlignment(fixture()),value=f.document.vocalAlignment;
  assert.deepEqual(validateSongPlanDocument(f.document),f.document);assert.deepEqual(validateVocalAlignment(value,f.document),value);
  assert.equal(value.sources[0].text,'Hold the light');assert.equal(value.sources[0].sha256,sha256Hex('Hold the light'));assert.equal(value.sources[0].origin,'supplied');
  assert.equal(value.segments[0].syllables[0].melisma,true);assert.equal(value.segments[0].syllables[0].slurId,'slur:hold');assert.equal(value.provenance.reviewedByOwner,false);
  assert.match(value.breaths[0].binding.effectiveTimingHash,/^[a-f0-9]{64}$/);
  const report=assertVocalPerformanceAdmission(f.document);assert.equal(report.phonemes,'not_transmitted');assert.equal(report.qualifiedSinging,false);
});

test('draft phonemes retain unresolved language without inventing pronunciation or owner approval',()=>{
  const f=fixture();f.segment.state='draft';f.segment.unresolved=['Resolve the language and pronunciation.'];f.segment.syllables[0].language=null;f.segment.syllables[0].pronunciation=null;f.segment.syllables[0].phonemes[0].language=null;
  f.document.vocalAlignment=createVocalAlignment({document:f.document,...f.alignment});assert.equal(f.document.vocalAlignment.segments[0].state,'draft');
  assert.deepEqual(assertVocalPerformanceAdmission(f.document).unresolvedEntries,['phrase:hold']);
  const forged=structuredClone(f.document.vocalAlignment);forged.provenance.reviewedByOwner=true;assert.throws(()=>validateVocalAlignment(forged,f.document),/approval/);
});

test('UTF-16 spans reject split surrogate and combining graphemes instead of rewriting source text',()=>{
  const f=fixture(),lyric=f.document.composition.lyrics[0];lyric.text='A\u0301🎵';lyric.sha256=sha256Hex(lyric.text);lyric.placements[0].textEnd=lyric.text.length;
  f.segment.sourceVersionHash=vocalAlignmentSourceVersions(f.document)[0].versionHash;
  for(const stop of [1,3]){f.segment.textEnd=stop;f.segment.syllables[0].textEnd=stop;assert.throws(()=>createVocalAlignment({document:f.document,...f.alignment}),/Unicode grapheme|surrogate/);}
  f.segment.textEnd=4;f.segment.syllables[0].textEnd=4;assert.doesNotThrow(()=>createVocalAlignment({document:f.document,...f.alignment}));assert.equal(lyric.text,'A\u0301🎵');
});

test('typed pitch edits preserve exact words and surviving alignment; timing edits retain stale annotations',()=>{
  const f=withAlignment(fixture()),before=structuredClone(f.document);
  const pitch=compileVocalAlignmentEdit({document:f.document,baseRevisionId:ids.base,command:command(f.document,{noteEdit:noteEdit([{eventId:'verse-a:vocal-note',midi:70}])})});
  assert.deepEqual(f.document,before);assert.equal(pitch.afterDocument.vocalAlignment.segments[0].state,'aligned');assert.deepEqual(pitch.afterDocument.vocalAlignment.segments[0].binding,before.vocalAlignment.segments[0].binding);
  assert.deepEqual(pitch.afterDocument.composition.lyrics,before.composition.lyrics);assert.equal(pitch.receipt.exactLyricsPreserved,true);assert.equal(pitch.receipt.audioProduced,false);
  const timing=compileVocalAlignmentEdit({document:f.document,baseRevisionId:ids.base,command:command(f.document,{noteEdit:noteEdit([{eventId:'verse-a:vocal-note',durationBeats:beat(1,4)},{eventId:'verse-a:vocal-melisma',startBeat:beat(1,4),durationBeats:beat(3,4)}],['timing'])})});
  assert.equal(timing.afterDocument.vocalAlignment.segments[0].state,'stale');assert.equal(timing.afterDocument.vocalAlignment.breaths[0].state,'aligned');
  assert.deepEqual(timing.afterDocument.vocalAlignment.segments[0].syllables,before.vocalAlignment.segments[0].syllables);assert.deepEqual(validateSongPlanDocument(timing.afterDocument),timing.afterDocument);
  assert.throws(()=>compileVocalAlignmentEdit({document:pitch.afterDocument,baseRevisionId:ids.base,command:command(f.document,{alignment:f.alignment})}),/changed/);
});

test('source changes, missing notes and effective groove changes preserve old alignment as stale',()=>{
  const f=withAlignment(fixture());
  for(const change of [document=>{const lyric=document.composition.lyrics[0];lyric.text='Keep the light';lyric.sha256=sha256Hex(lyric.text);},document=>{document.composition.events=document.composition.events.filter(event=>event.id!=='verse-a:vocal-melisma');},document=>{document.composition.grooveMap[0].longShortRatio=beat(3);}]){
    const next=structuredClone(f.document);change(next);const alignment=reconcileVocalAlignment(f.document,next);assert.equal(alignment.segments[0].state,'stale');assert.equal(alignment.sources[0].text,'Hold the light');assert.deepEqual(alignment.segments[0].binding,f.document.vocalAlignment.segments[0].binding);
  }
  const erased=structuredClone(f.document);delete erased.vocalAlignment;assert.throws(()=>assertSongRevisionPreservation(f.document,erased),/Keep saved vocal alignment/);
});

test('protected vocal timing cannot change through the local alignment editor',()=>{
  const f=withAlignment(fixture());f.document.protections={schemaVersion:1,entries:[createSongProtection(f.document,{id:stableUuid('vocal-protection'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'vocal'},sampleRateHz:48000})]};
  assert.throws(()=>compileVocalAlignmentEdit({document:f.document,baseRevisionId:ids.base,command:command(f.document,{noteEdit:noteEdit([{eventId:'verse-a:vocal-note',durationBeats:beat(1,4)},{eventId:'verse-a:vocal-melisma',startBeat:beat(1,4),durationBeats:beat(3,4)}],['timing'])})}),/Protected effective_timing/);
});

test('enforced phoneme, lyric and identity controls block native vocal admission without blocking selected instruments',()=>{
  const f=fixture();f.alignment.requiredControls=['exact_words','phoneme_timing','voice_identity'];withAlignment(f);
  assert.throws(()=>assertVocalPerformanceAdmission(f.document),error=>error.code==='vocal_controls_unsupported');
  assert.equal(assertVocalPerformanceAdmission(f.document,{partIds:['guitar']}).scope,'no_selected_vocal_part');
  const ordinary=withAlignment(fixture());assert.throws(()=>assertVocalPerformanceAdmission(ordinary.document,{adapter:'invented-singer'}),/No qualified singer/);
});

test('alignment-only edit rebinds the full Song root and does not modify canonical notes or lyric authorship',()=>{
  const f=fixture();f.document.rootDependencies=buildSongRootDependencies({document:f.document});
  const result=compileVocalAlignmentEdit({document:f.document,baseRevisionId:ids.base,command:command(f.document,{alignment:f.alignment})});
  assert.deepEqual(result.afterDocument.composition,f.document.composition);assert.deepEqual(result.afterDocument.musicalPlan,f.document.musicalPlan);
  assert.doesNotThrow(()=>validateSongRootDependencies(result.afterDocument.rootDependencies,result.afterDocument));
});

test('vocal API publishes through exact transaction replay and recovers the same edit after a later revision',async()=>{
  const f=fixture();let saved={currentRevision:{id:ids.base,document:f.document}},publication=null,writes=0;
  const options={song:async()=>({id:ids.song}),plan:async()=>saved,publication:async()=>publication,append:async(input,settings)=>{await settings.beforeWrite({currentPlan:saved,document:input.document});writes++;const publishedRevision={id:stableUuid('vocal-edited'),parentRevisionId:ids.base,document:input.document};saved={currentRevision:publishedRevision};publication={...saved,publishedRevision,publication:{...settings.publication,status:'saved'}};return publication;}};
  const pathname=`/v1/songs/${ids.song}/vocal-alignment`,get=await dispatchVocalAlignmentRoute({method:'GET',pathname},options);assert.equal(get.body.capabilities.qualifiedSinging,false);assert.equal(get.body.sourceVersions[0].text,'Hold the light');
  const request={method:'POST',pathname:`${pathname}/edit`,body:{baseRevisionId:ids.base,editId:stableUuid('vocal-edit-operation'),command:command(f.document,{alignment:f.alignment})}};
  const result=await dispatchVocalAlignmentRoute(request,options);assert.equal(result.status,201);assert.equal(result.body.audioProduced,false);
  saved={currentRevision:{...saved.currentRevision,id:stableUuid('later-vocal-edit')}};publication={...publication,...saved};
  const replay=await dispatchVocalAlignmentRoute(request,options);assert.equal(replay.body.reused,true);assert.equal(writes,1);assert.notEqual(replay.body.plan.currentRevision.id,replay.body.plan.publishedRevision.id);
});

test('pronunciation asset checks accept exact SQL binary hashes and reject conflicting versions and foreign assets',async()=>{
  const asset={assetId:stableUuid('pronunciation-asset'),sha256:'a'.repeat(64),version:'1'},document={vocalAlignment:{segments:[{syllables:[{pronunciationAsset:asset}]}]}};
  const Sql={UniqueIdentifier:'uuid',Request:class{input(){return this;}async query(){return {recordset:[{AssetId:asset.assetId,Sha256:Buffer.from(asset.sha256,'hex')}]};}}};
  await assert.doesNotReject(assertVocalPronunciationAssets({tx:{},Sql,songId:ids.song,document}));
  const duplicate=structuredClone(document);duplicate.vocalAlignment.segments[0].syllables.push({pronunciationAsset:{...asset,version:'2'}});await assert.rejects(assertVocalPronunciationAssets({tx:{},Sql,songId:ids.song,document:duplicate}),/conflicting hashes or versions/);
  const changed=structuredClone(document);changed.vocalAlignment.segments[0].syllables[0].pronunciationAsset.sha256='b'.repeat(64);await assert.rejects(assertVocalPronunciationAssets({tx:{},Sql,songId:ids.song,document:changed}),/exact saved content hash/);
});

test('Apply then vocal edit archives an exact immutable receipt pointer and reopens or restores without changing the first application',()=>{
  const f=withAlignment(fixture()),source={songId:ids.song,projectId:ids.project,baseRevisionId:ids.base,document:f.document,references:[]},decision=productionFixture().decision;
  decision.binding=createProductionBinding(source);decision.operations=[operation('edit_composition',{compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:decision.binding.planHash,compositionHash:decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}})];
  const applied=materializeProductionComposition({source,decision}).afterDocument,firstReceipt=structuredClone(applied.production);
  const edited=compileVocalAlignmentEdit({document:applied,baseRevisionId:ids.saved,command:command(applied,{noteEdit:noteEdit([{eventId:'verse-a:vocal-note',midi:70}])})}).afterDocument;
  assert.equal(edited.production,undefined);assert.deepEqual(edited.productionArchive,{schemaVersion:1,sourceRevisionId:ids.saved,productionHash:hash(firstReceipt),applicationHash:hash(firstReceipt.application)});
  assert.deepEqual(validateSongPlanDocument(JSON.parse(JSON.stringify(edited))),edited);
  const restored=JSON.parse(JSON.stringify(applied));assert.deepEqual(validateSongPlanDocument(restored),applied);assert.deepEqual(restored.production,firstReceipt);assert.deepEqual(applied.production,firstReceipt);
  const later=compileVocalAlignmentEdit({document:edited,baseRevisionId:stableUuid('vocal-after-archive'),command:command(edited,{noteEdit:noteEdit([{eventId:'verse-a:vocal-note',midi:71}])})}).afterDocument;assert.deepEqual(later.productionArchive,edited.productionArchive);
  const unchanged=structuredClone(applied);supersedeAppliedProduction(applied,unchanged,{baseRevisionId:ids.saved});assert.deepEqual(unchanged,applied);
  const fresh={...structuredClone(applied),notes:'New owner direction',production:structuredClone(decision)};supersedeAppliedProduction(applied,fresh,{baseRevisionId:ids.saved});assert.deepEqual(fresh.production,decision);assert.equal(fresh.productionArchive,undefined);
});

test('full reviewed-score replacement and persisted Apply share exact stale-alignment reconciliation',()=>{
  const f=withAlignment(fixture()),replacement=structuredClone(f.document.composition);
  replacement.events.find(event=>event.id==='verse-a:vocal-note').durationBeats=beat(1,4);const later=replacement.events.find(event=>event.id==='verse-a:vocal-melisma');later.startBeat=beat(1,4);later.durationBeats=beat(3,4);
  const afterDocument=materializeReviewedCompositionRoot({beforeDocument:f.document,composition:replacement,baseRevisionId:ids.base});
  assert.equal(afterDocument.vocalAlignment.segments[0].state,'stale');
  const operation={type:'compose_reviewed_plan',runId:'reviewed-run',reviewId:'reviewed-proof',planSha256:planContentHash(f.document),referenceSetSha256:hash([]),composition:replacement,compositionSha256:hash(replacement)};
  assert.equal(validateStoredCompositionProposal({beforeDocument:f.document,afterDocument,operations:[operation],baseRevisionId:ids.base}),true);
  const forged=structuredClone(afterDocument);forged.vocalAlignment.segments[0].state='aligned';forged.vocalAlignment.segments[0].unresolved=[];
  assert.throws(()=>validateStoredCompositionProposal({beforeDocument:f.document,afterDocument:forged,operations:[operation],baseRevisionId:ids.base}),/does not match/);
});


test('explicit empty and replacement alignment edits preserve every historical lyric source version', () => {
  const f = withAlignment(fixture()), original = structuredClone(f.document.vocalAlignment.sources);
  const next = fixture('Keep the light').document;
  next.vocalAlignment = reconcileVocalAlignment(f.document, next);
  assert.equal(next.vocalAlignment.segments[0].state, 'stale');
  const empty = { segments: [], breaths: [], requiredControls: [], sampleRateHz: 48000 };
  const edited = compileVocalAlignmentEdit({ document: next, baseRevisionId: ids.base, command: command(next, { alignment: empty }) }).afterDocument;
  assert.deepEqual(edited.vocalAlignment.sources[0], original[0]);
  assert.equal(edited.vocalAlignment.sources.length, 2);
  assert.deepEqual(edited.vocalAlignment.segments, []);
  assert.deepEqual(validateSongPlanDocument(JSON.parse(JSON.stringify(edited))), edited);
  const again = compileVocalAlignmentEdit({ document: edited, baseRevisionId: ids.base, command: command(edited, { alignment: { ...empty, sampleRateHz: 44100 } }) }).afterDocument;
  assert.deepEqual(again.vocalAlignment.sources, edited.vocalAlignment.sources);
  const dropped = structuredClone(again); dropped.vocalAlignment.sources.shift();
  assert.throws(() => assertSongRevisionPreservation(again, dropped), /every saved lyric source/);
  const tampered = structuredClone(again); tampered.vocalAlignment.sources[0].origin = 'requested_draft';
  assert.throws(() => assertSongRevisionPreservation(again, tampered));
});
