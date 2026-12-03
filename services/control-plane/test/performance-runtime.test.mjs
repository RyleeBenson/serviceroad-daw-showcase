import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sha256Hex} from '../src/domain.mjs';
import {runPerformanceProcess,verifyPerformanceArtifact} from '../src/performance-runtime.mjs';
const run=(code,options={})=>runPerformanceProcess(process.execPath,['-e',code],{input:'{}',...options});
test('bounded performer child receives input and surfaces failures',async()=>{
 const result=await run("process.stdin.on('data',x=>process.stdout.write(x))");assert.equal(result.stdout,'{}');
 await assert.rejects(run("process.stderr.write('failed');process.exitCode=2"),/exited 2/);
});
test('timeout and cancellation terminate rather than retry the child',async()=>{
 await assert.rejects(run('setInterval(()=>{},1000)',{timeoutMs:150}),/time limit/);
 const controller=new AbortController();const promise=run('setInterval(()=>{},1000)',{signal:controller.signal});controller.abort();await assert.rejects(promise,/cancelled/);
 await assert.rejects(run('throw Error("must not run")',{signal:controller.signal}),/before dispatch/);
});
test('unbounded child stdout is rejected',async()=>{
 await assert.rejects(run("process.stdout.write('x'.repeat(100000))",{maxOutputBytes:1024}),/output exceeded/);
});
function wav(value=0.125){
 const b=Buffer.alloc(52);b.write('RIFF');b.writeUInt32LE(44,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(3,20);b.writeUInt16LE(2,22);b.writeUInt32LE(48000,24);b.writeUInt32LE(384000,28);b.writeUInt16LE(8,32);b.writeUInt16LE(32,34);b.write('data',36);b.writeUInt32LE(8,40);b.writeFloatLE(value,44);b.writeFloatLE(value,48);return b;
}
test('artifact verification checks bytes, exact frames and finite PCM independently',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'performer-test-'));const file=path.join(dir,'part.wav');
 try{
  let bytes=wav();await writeFile(file,bytes);const expected={sampleRateHz:48000,outputFrames:1,sha256:sha256Hex(bytes)};
  const result=await verifyPerformanceArtifact(file,expected);assert.equal(result.peak,0.125);
  await assert.rejects(verifyPerformanceArtifact(file,{...expected,outputFrames:2}),/frame contract/);
  await assert.rejects(verifyPerformanceArtifact(file,{...expected,sha256:'a'.repeat(64)}),/digest/);
  for(const [offset,value] of [[28,192000],[32,4]]){
   bytes=wav();if(offset===28)bytes.writeUInt32LE(value,offset);else bytes.writeUInt16LE(value,offset);
   await writeFile(file,bytes);
   await assert.rejects(verifyPerformanceArtifact(file,{...expected,sha256:sha256Hex(bytes)}),/frame contract/);
  }
  bytes=wav(NaN);await writeFile(file,bytes);await assert.rejects(verifyPerformanceArtifact(file,{...expected,sha256:sha256Hex(bytes)}),/non-finite/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
