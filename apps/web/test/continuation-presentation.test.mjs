import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {savedSongAudio,defaultSavedSongAudio} from '../src/lib/workspace/audio-plan-presentation.ts';
const output=()=>({assetId:'suffix',sha256:'a'.repeat(64),takeIds:['suffix-take'],sampleRateHz:48000,decodedSampleCount:479936,byteCount:3839532,channels:2,
 fullOutput:{assetId:'full',sha256:'b'.repeat(64),generationId:'full-generation',takeId:'full-take',sampleRateHz:48000,sampleCount:575936,byteCount:4607532,channels:2},
 continuation:{mode:'continue_recording',sourcePreserved:true,acousticSeamVerified:false,fullOutputSha256:'b'.repeat(64),suffixSha256:'a'.repeat(64)}});
test('standalone continuation keeps suffix primary and exposes separate listening-only full alternate',()=>{
 const action={id:'action',kind:'continue_recording',label:'Extension',output:output()};const saved=savedSongAudio(action);
 assert.equal(saved.length,2);assert.equal(saved[0].assetId,'suffix');assert.equal(defaultSavedSongAudio(action,saved).assetId,'suffix');
 assert.equal(saved[1].assetId,'full');assert.equal(saved[1].auditionOnly,true);assert.deepEqual(saved[1].takeIds,['full-take']);assert.match(saved[1].label,/listening only/);
});
test('Plan step alternate stays discoverable after reopening without becoming active default',()=>{
 const action={id:'plan',kind:'audio_plan',activeStepId:'extend',steps:[{id:'extend',label:'Extension',output:output()}]};const saved=savedSongAudio(action);
 assert.equal(saved.length,2);assert.equal(defaultSavedSongAudio(action,saved).operationId,'extend');assert.equal(saved[1].operationId,'continuation-full:extend');
});
test('mismatched full-output hash cannot create a misleading alternate',()=>{
 const o=output();o.fullOutput.sha256='c'.repeat(64);assert.equal(savedSongAudio({id:'a',kind:'continue_recording',label:'Extension',output:o}).length,1);
});
test('unchanged ordinary recording remains one output with original labels',()=>{
 const o=output();delete o.continuation;delete o.fullOutput;const saved=savedSongAudio({id:'a',kind:'generate_recording',label:'Guitar',output:o});assert.equal(saved.length,1);assert.equal(saved[0].label,'Guitar');
});
test('Studio controls name extension Keep and prevent listening alternate from being kept accidentally',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/SongAudioActions.svelte',import.meta.url),'utf8');
 assert.match(source,/canKeep=\{canKeepAudioPlan && !output\?\.auditionOnly\}/);assert.match(source,/disabled=\{!canKeep \|\| busy \|\| decisionWorking \|\| output\?\.auditionOnly\}/);
 assert.match(source,/Keep extension/);assert.match(source,/regenerated beginning/);assert.match(source,/original is unchanged/);
});
