import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {audioOutputSummary,audioStepRelationships,savedSongAudio} from '../src/lib/workspace/audio-plan-presentation.ts';
test('new source-developed candidate uses the ordinary saved Plan player without claiming musical approval',()=>{
 const output={assetId:'synthetic-asset',sha256:'a'.repeat(64),sampleRateHz:48000,decodedSampleCount:96000,sourceKind:'generated_audio',sourceDevelopment:{version:'source-development-output-lineage-v1',musicalAcceptance:false}};
 const step={id:'candidate',label:'New song',operationKind:'source_developed_recording',output};
 const saved=savedSongAudio({kind:'audio_plan',steps:[step]});assert.equal(saved[0].assetId,output.assetId);assert.equal(saved[0].operationId,step.id);
 assert.match(audioOutputSummary(output),/experimental source-developed/);
 const relationships=audioStepRelationships(step,[step]).join(' ');assert.match(relationships,/whole primary recording/);assert.match(relationships,/not musical approval/);assert.doesNotMatch(relationships,/interpreted notes|editable alternative/);
});
test('normal Studio retains its existing audio control and Keep callbacks while adding experimental context',()=>{
 const source=fs.readFileSync(new URL('../src/lib/workspace/SongAudioActions.svelte',import.meta.url),'utf8');
 assert.match(source,/<audio bind:this=\{player\} src=\{outputUrl\} controls/);assert.match(source,/onKeepAudioPlan/);assert.match(source,/source-development-output-lineage-v1/);assert.match(source,/result still needs listening/);
});
