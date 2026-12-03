import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const tool=fileURLToPath(new URL('../tools/sfizz-render.py',import.meta.url));
test('offline sfizz input and sample-manifest validation regressions',()=>{
 const result=spawnSync('python3',[fileURLToPath(new URL('../tools/test_sfizz_render.py',import.meta.url))],{encoding:'utf8',timeout:10000,maxBuffer:65536});
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);
});
test('JavaScript command identity is verified by the Python adapter',()=>{
 const schedule={schemaVersion:1,partId:'guitar',profileId:'ordinary',sampleRateHz:48000,outputFrames:48000,lanes:[{id:'lane-1',voiceId:'main',events:[{frame:19,type:'note_on',key:60,canonicalMidi:60,velocity:96,eventId:'é-note',sourceEventIds:['é-note']}]}]};
 schedule.commandsSha256=sha256Hex(stableJson(schedule));
 const job={schemaVersion:1,librarySha256:'a'.repeat(64),instrumentSha256:'b'.repeat(64),sampleManifestSha256:'e'.repeat(64),adapterSha256:'f'.repeat(64),compilerSha256:'0'.repeat(64),sourceRoot:{songId:'11111111-1111-4111-8111-111111111111',revisionId:'22222222-2222-4222-8222-222222222222',documentSha256:'c'.repeat(64),compositionSha256:'d'.repeat(64)},schedule};
 const code="import importlib.util,json,sys; s=importlib.util.spec_from_file_location('adapter',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); m.validate_job(json.load(sys.stdin))";
 const result=spawnSync('python3',['-c',code,tool],{input:JSON.stringify(job),encoding:'utf8',timeout:10000,maxBuffer:65536});
 assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);
});

test('native sampler saturation is a fail-closed global-pool boundary',()=>{
 const result=spawnSync('python3',[fileURLToPath(new URL('../tools/test_sfizz_voice_capacity.py',import.meta.url))],{encoding:'utf8',timeout:10000,maxBuffer:65536});assert.equal(result.status,0,result.stderr);
});
