import test from 'node:test';
import assert from 'node:assert/strict';
import {partPerformanceArtifactKey} from '../src/song-performance-source.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const part={partId:'bass',sampleRateHz:48000,dryScoreSha256:'a'.repeat(64)};
const binding={profileSha256:'b'.repeat(64),sampleManifestSha256:'c'.repeat(64),engineId:'sfizz',engineVersion:'1.2.3'};
const runtimeIdentity={librarySha256:'d'.repeat(64),instrumentSha256:'e'.repeat(64),adapterSha256:'f'.repeat(64),compilerSha256:'0'.repeat(64)};
const schedule=frames=>{const s={schemaVersion:1,partId:'bass',sampleRateHz:48000,outputFrames:frames,profileId:'bass',lanes:[]};return {...s,commandsSha256:sha256Hex(stableJson(s))};};
test('unchanged dry source cannot reuse a differently sized artifact',()=>{
 const a=partPerformanceArtifactKey(part,binding,schedule(48000),{endingPolicy:'exact_length_truncate_v1',runtimeIdentity});
 assert.notEqual(a,partPerformanceArtifactKey(part,binding,schedule(96000),{endingPolicy:'exact_length_truncate_v1',runtimeIdentity}));
 assert.throws(()=>partPerformanceArtifactKey(part,binding,schedule(48000)),/ending policy/);
 assert.throws(()=>partPerformanceArtifactKey(part,binding,{...schedule(48000),outputFrames:96000},{endingPolicy:'exact_length_truncate_v1',runtimeIdentity}),/verified command/);
});

test('same-version runtime rebuild invalidates artifact reuse',()=>{
 const options={endingPolicy:'exact_length_truncate_v1',runtimeIdentity};
 const a=partPerformanceArtifactKey(part,binding,schedule(48000),options);
 assert.notEqual(a,partPerformanceArtifactKey(part,binding,schedule(48000),{...options,runtimeIdentity:{...runtimeIdentity,librarySha256:'1'.repeat(64)}}));
});
