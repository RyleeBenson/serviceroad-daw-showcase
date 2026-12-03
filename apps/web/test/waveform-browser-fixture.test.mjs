import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FIXTURE_FRAMES, FIXTURE_RATE, PRIVATE_G06_HASHES, sha256, makeTransportWav, inspectFixtureWav, loadWaveformFixture } from './browser/waveform-reconstruction-fixture/audio-fixture.mjs';

const noRead=async()=>assert.fail('Synthetic/missing-input mode must never read private audio');
test('CI explicitly chooses synthetic transport and performs zero private file reads',async()=>{
  const f=await loadWaveformFixture({args:['--synthetic-transport'],env:{},readBytes:noRead});
  assert.equal(f.mode,'synthetic-transport');assert.equal(f.synthetic,true);assert.match(f.sourceFilename,/^SYNTHETIC-TRANSPORT-ONLY-/);
  assert.match(f.evidenceScope,/no private G06 audio, engine inference/);assert.match(f.style,/No inference or musical quality claim/);
  for(const [bytes,info] of [[f.original,f.originalInfo],[f.reconstruction,f.outputInfo]]){
    assert.equal(info.sha256,sha256(bytes));assert.equal(info.byteCount,bytes.length);assert.equal(info.sampleCount,FIXTURE_FRAMES);assert.equal(info.sampleRateHz,FIXTURE_RATE);assert.equal(info.channels,2);assert.equal(info.durationMs,FIXTURE_FRAMES/FIXTURE_RATE*1000);
  }
  assert.equal(f.originalInfo.formatCode,1);assert.equal(f.originalInfo.bits,16);assert.equal(f.outputInfo.formatCode,3);assert.equal(f.outputInfo.bits,32);
  assert.notEqual(f.originalInfo.sha256,f.outputInfo.sha256);assert.notEqual(f.originalInfo.sha256,PRIVATE_G06_HASHES.original);assert.notEqual(f.outputInfo.sha256,PRIVATE_G06_HASHES.output);
});
test('transport marker WAVs are byte-deterministic and contain sparse non-musical markers',()=>{
  const one=makeTransportWav('input'),two=makeTransportWav('input');assert.equal(sha256(one),sha256(two));
  assert.equal(one.readInt16LE(44),512);assert.equal(one.readInt16LE(46),-256);assert.equal(one.readInt16LE(48),0);assert.equal(one.readInt16LE(44+24000*4),512);
  const out=makeTransportWav('output');assert.equal(out.readFloatLE(44),-1/128);assert.equal(out.readFloatLE(48),1/256);assert.equal(out.readFloatLE(52),0);
});
test('waveform bins reflect actual per-channel PCM and cover the full sample range',()=>{
  const info=inspectFixtureWav(makeTransportWav('input')),level=info.waveformLevels[0];
  assert.equal(level.samplesPerBin,Math.ceil(FIXTURE_FRAMES/100));assert.equal(level.minMax.length,400);assert.deepEqual(level.minMax.slice(0,4),[0,512/32768,-256/32768,0]);
  assert.ok(level.samplesPerBin*(level.minMax.length/4)>=FIXTURE_FRAMES);
});
test('private mode without both explicit paths fails closed rather than loading workspace defaults',async()=>{
  for(const env of [{},{SERVICE_ROAD_WAVEFORM_ORIGINAL:'/private/original.wav'},{SERVICE_ROAD_WAVEFORM_RESULT:'/private/output.wav'}])await assert.rejects(loadWaveformFixture({args:[],env,readBytes:noRead}),/requires both/);
});
test('synthetic mode rejects private path variables before any read',async()=>{
  for(const env of [{SERVICE_ROAD_WAVEFORM_ORIGINAL:'/private/original.wav'},{SERVICE_ROAD_WAVEFORM_RESULT:'/private/output.wav'}])await assert.rejects(loadWaveformFixture({args:['--synthetic-transport'],env,readBytes:noRead}),/does not accept private audio paths/);
});
test('unknown or duplicate fixture mode flags fail before loading bytes',async()=>{
  for(const args of [['--fallback'],['--synthetic-transport','--synthetic-transport']])await assert.rejects(loadWaveformFixture({args,env:{},readBytes:noRead}),/Use --synthetic-transport/);
});
test('private G06 mode preserves exact SHA gates with no synthetic substitution',async()=>{
  const reads=[];await assert.rejects(loadWaveformFixture({args:[],env:{SERVICE_ROAD_WAVEFORM_ORIGINAL:'/original',SERVICE_ROAD_WAVEFORM_RESULT:'/output'},readBytes:async p=>{reads.push(p);return makeTransportWav(p==='/original'?'input':'output');}}),/SHA-256 mismatch.*No synthetic fallback/);assert.deepEqual(reads,['/original','/output']);
});
test('RIFF inspector rejects altered frame counts, bad headers and non-finite output',()=>{
  const header=makeTransportWav('input');header.writeUInt32LE(1,4);assert.throws(()=>inspectFixtureWav(header),/RIFF/);
  const truncated=makeTransportWav('input').subarray(0,100);assert.throws(()=>inspectFixtureWav(truncated),/RIFF/);
  const output=makeTransportWav('output');output.writeFloatLE(NaN,44);assert.throws(()=>inspectFixtureWav(output),/non-finite/);
});
test('offline browser CI command uses explicit transport mode while private command remains separate',async()=>{
  const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert.match(pkg.scripts['test:browser:offline'],/waveform-reconstruction\.mjs --synthetic-transport/);
  assert.equal(pkg.scripts['test:browser:waveform'],'node test/browser/waveform-reconstruction.mjs');
  assert.equal(pkg.scripts['test:browser:waveform:transport'],'node test/browser/waveform-reconstruction.mjs --synthetic-transport');
  const runner=await readFile(new URL('./browser/waveform-reconstruction.mjs',import.meta.url),'utf8');
  assert.match(runner,/executablePath:process\.env\.SERVICE_ROAD_CHROMIUM\|\|undefined/);
  assert.match(runner,/liveEngineInvoked:false,musicalQualityEvidence:false/);
  assert.match(runner,/waveform-\$\{fixture\.mode\}/);
});
