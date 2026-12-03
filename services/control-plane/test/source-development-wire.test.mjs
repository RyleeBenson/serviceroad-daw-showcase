import {existsSync} from 'node:fs';
import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import path from 'node:path';
import {sourceDevelopmentFixture} from './source-development-fixture.mjs';import {hash,id} from './source-use-fixture.mjs';
import {validateAudioPlanProposal} from '../src/audio-plan-contract.mjs';import {bindSourceUseDispatch} from '../src/source-use-obligations.mjs';
import {assembleSourceDevelopmentRequest,sourceDevelopmentJobIdentity} from '../src/source-development-preparation.mjs';import {sha256Hex} from '../src/domain.mjs';
const sha='a'.repeat(64),root=process.env.SOURCE_DEVELOPMENT_NATIVE_TRANSPORT??path.resolve(import.meta.dirname,'../../../infra/source-development/transport');
import {wireFixture} from './source-development-wire-fixture.mjs';
test('exact JS source-development wire passes real Python lexical admission boundary without circular source proof',{skip:!existsSync(path.join(root,'request_contract.py'))?'Native transport package is not assembled locally; set SOURCE_DEVELOPMENT_NATIVE_TRANSPORT for the explicit offline seam.':false},()=>{
 const f=wireFixture(),native=assembleSourceDevelopmentRequest(f.action);assert.equal(native.nativeRequestSha256,sha256Hex(native.nativeRequestUtf8));assert.equal(native.sourceUseDispatchSha256,hash(f.action.sourceUseDispatch));assert.equal(Object.hasOwn(f.action.input.body,'sourceUseDispatch'),false);
 const result=spawnSync('python3',['-c',`import sys,json;sys.path.insert(0,${JSON.stringify(root)});from request_contract import parse_json,validate_request;raw=sys.stdin.buffer.read();print(validate_request(parse_json(raw),raw))`],{input:native.nativeRequestUtf8,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),native.sourceUseDispatchSha256);
});
test('changing actual primary scope after proof binding cannot produce native wire',()=>{const f=wireFixture();f.action.input.body.inputs.primaryOriginal.region.endSample-=1;assert.throws(()=>assembleSourceDevelopmentRequest(f.action));});
test('circular proof embedded in input is rejected rather than silently hashed differently',()=>{const f=wireFixture();f.action.input.body.sourceUseDispatch=f.action.sourceUseDispatch;assert.throws(()=>assembleSourceDevelopmentRequest(f.action),/sibling/);});
