import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { continuationFixture, floatWav } from './fixtures/continuation-fixture.mjs';
import { prepareContinuationInput } from '../src/continuation-native-adapter.mjs';
import { probeAndAnalyzeAudio } from '../src/audio-dsp.mjs';
import { inspectWaveformWav } from '../src/waveform-native-adapter.mjs';
import { sha256Hex } from '../src/domain.mjs';

async function fixture(t) {
  const bytes=floatWav(220500);bytes.writeUInt32LE(44100,24);bytes.writeUInt32LE(44100*8,28);
  const f=continuationFixture({originalBytes:bytes}),workRoot=await mkdtemp(path.join(tmpdir(),'continuation-staging-'));
  t.after(()=>rm(workRoot,{recursive:true,force:true}));
  const asset={id:f.source.assetId,sha256:f.source.sha256,byteCount:bytes.length,channels:2,blobName:'fixture-only'},source={asset,decodeSampleRateHz:44100,sampleCount:220500};
  const deps={getAsset:async()=>asset,getSongAudioSource:async()=>source,getSongTakeAudioSource:async()=>null,listMusicReferences:async()=>[f.reference],attempts:{read:async()=>f.attempt},
    downloadBlob:async()=>({readableStreamBody:Readable.from([bytes])}),analyzeAudio:probeAndAnalyzeAudio};
  return {...f,bytes,workRoot,deps,config:{workRoot,ffmpegPath:'/usr/bin/ffmpeg',device:'cuda'}};
}
test('actual isolated ffmpeg crops44100Hz source before canonical48k conversion while preserving original',async t=>{
  const f=await fixture(t),prepared=await prepareContinuationInput(f.job,{signal:new AbortController().signal},f.config,f.deps);
  const selected=await readFile(path.join(prepared.workDir,'input/selected.wav')),original=await readFile(path.join(prepared.workDir,'input/original.audio'));
  assert.equal(inspectWaveformWav(selected).sampleCount,192000);assert.ok(original.equals(f.bytes));assert.equal(sha256Hex(original),f.source.sha256);
  const conversion=JSON.parse(await readFile(path.join(prepared.workDir,'source-conversion.json')));assert.equal(conversion.original.region.sampleRateHz,44100);assert.equal(conversion.original.region.startSample,100);assert.equal(conversion.noStretch,true);
  assert.equal(prepared.request.extension.naturalMaxSeconds,4);assert.equal(prepared.request.source.sha256,sha256Hex(selected));
});
test('staging reauthenticates retained transcription before downloading source or starting local process',async t=>{
  const f=await fixture(t);let downloaded=false;f.deps.downloadBlob=async()=>{downloaded=true;throw Error('must not download');};f.attempt.status='failed';
  await assert.rejects(prepareContinuationInput(f.job,{},f.config,f.deps),error=>error.executionStopped===true && /completed transcription/.test(error.message));assert.equal(downloaded,false);
});
