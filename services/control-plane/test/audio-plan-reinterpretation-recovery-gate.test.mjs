import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { HttpError, sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';

const hash=value=>sha256Hex(stableJson(value));
const code=readFileSync(new URL('../src/audio-plan-reinterpretation.mjs',import.meta.url),'utf8');
const imports=new Map([...code.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)]
  .map(match=>[match[2],match[1].split(',').map(name=>name.trim())]));

async function loadObserver(afterDocument) {
  const context=vm.createContext({structuredClone,Buffer,Date});
  const module=new vm.SourceTextModule(code,{context,identifier:'audio-plan-reinterpretation.mjs'});
  await module.link(async specifier=>{
    const names=imports.get(specifier);
    assert.ok(names,specifier);
    return new vm.SyntheticModule(names,function(){
      for(const name of names) {
        const value=specifier==='./domain.mjs'?
          ({HttpError,sha256Hex,stableJson,stableUuid})[name]:
          name==='needsAudioPlanSourceListening'?()=>false:
          name==='audioPlanSourcePreparationPolicy'?()=>null:
          name==='expectedAttachmentDocument'?()=>afterDocument:
          ()=>{throw new Error(`Unexpected ${specifier}:${name}`);};
        this.setExport(name,value);
      }
    },{context,identifier:specifier});
  });
  await module.evaluate();
  return module.namespace;
}

function sourceRecord(errorCode='audio_plan_stale') {
  const stepId='source_song',songId='song-1',before={id:'revision-before',document:{audioPlan:{planId:'plan-1'},preserved:'original'}};
  const after={id:'revision-after',document:{audioPlan:{planId:'plan-1'},preserved:'original',sourceReferenceId:'new-reference'}};
  const source={assetId:'asset-1',regionId:'region-1',takeId:null,sha256:'b'.repeat(64),
    startSample:0,endSample:48000,sampleRateHz:48000};
  const step={id:stepId,operation:{kind:'reinterpret_recording',contextReferenceId:'old-reference',requestedRole:'musical_source'}};
  const record={id:'plan-1',songId,activeStepId:stepId,phase:'generating_step',planSha256:'a'.repeat(64),
    plan:{steps:[step]},immutable:{baseRevision:before},checkpoint:{transition:{purpose:'earlier_checkpoint'},plan:{currentRevision:before}},
    error:errorCode?{code:errorCode,status:'blocked',canContinue:false}:null,
    steps:{[stepId]:{status:'running',music:{sources:source,sourcePreparation:{attachment:{beforeRevisionId:before.id,beforeDocument:before.document}},
      attempts:{}}}}};
  const transition={purpose:'source_transcription_attachment',onlySourceEvidenceRebound:true,recordingsChanged:false,
    beforeRevisionId:before.id,beforeDocumentHash:hash(before.document),afterRevisionId:after.id,afterDocumentHash:hash(after.document),
    previousReferenceId:'old-reference',referenceId:'new-reference',source};
  const observation={status:'ready',state:{status:'ready'},revisionTransition:transition,currentRevision:after};
  return {record,before,after,observation};
}

test('exact stale source attachment may reconcile, unrelated composer failure may not',async()=>{
  const {record,after,observation}=sourceRecord();
  const api=await loadObserver(after.document);
  const options={readConversationSourceAttachment:async()=>observation,
    getSongPlan:async()=>({songId:record.songId,currentRevision:after})};
  const proof=await api.observeAudioPlanReinterpretationRecovery(record,options);
  assert.equal(proof?.kind,'source_attachment');
  let writes=0;
  const store={update:async(_action,change)=>{const next=structuredClone(record);change(next);writes++;return next;}};
  const adopted=await api.adoptAudioPlanReinterpretationRecovery({action:{},record,store},options);
  assert.equal(writes,1);
  assert.equal(adopted.error,null);
  assert.equal(adopted.checkpoint.publishedRevisionId,after.id);
  assert.equal(adopted.reinterpretationRecoveries[0].priorError.code,'audio_plan_stale');
  record.error={code:'composer_incomplete',status:'blocked',canContinue:false};
  assert.equal(await api.observeAudioPlanReinterpretationRecovery(record,options),null);
  assert.equal(await api.adoptAudioPlanReinterpretationRecovery({action:{},record,store},options),record);
  assert.equal(writes,1);
});

test('additive source projection cannot clear a blocker or cross an authoring attempt',async()=>{
  const {record,before}=sourceRecord(null);
  const api=await loadObserver(before.document);
  const state={status:'ready',attachment:{beforeRevisionId:before.id,beforeDocument:before.document},
    retainedProjection:{originalRequestId:'transcription-1'}};
  const options={readConversationSourceAttachment:async()=>({status:'ready',state,revisionTransition:null,currentRevision:before})};
  assert.equal((await api.observeAudioPlanReinterpretationRecovery(record,options))?.kind,'source_reference_projection');
  record.steps.source_song.music.attempts.planning={status:'failed'};
  assert.equal(await api.observeAudioPlanReinterpretationRecovery(record,options),null);
  delete record.steps.source_song.music.attempts.planning;
  record.steps.source_song.blocker='Unrelated step failure';
  assert.equal(await api.observeAudioPlanReinterpretationRecovery(record,options),null);
});
