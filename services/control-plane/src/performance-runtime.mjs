import { localAudioCommand, localAudioExitError } from './local-audio-capacity.mjs';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,open,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {stableJson} from './domain.mjs';

const active=new Set();
process.once('exit',()=>{for(const child of active)child.kill('SIGKILL');});
/** Trusted executable/config only. No shell, downloads, or implicit retries. */
export function runPerformanceProcess(binary,args,{input,signal,timeoutMs=120000,maxOutputBytes=65536}={}){
 if(signal?.aborted)return Promise.reject(new Error('Performance was cancelled before dispatch.'));
 if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>1800000)throw new TypeError('Invalid process timeout.');
 if(typeof input!=='string'||Buffer.byteLength(input)>8*1024*1024)throw new TypeError('Invalid bounded performer input.');
 return new Promise((resolve,reject)=>{
  const command = localAudioCommand(binary, args, { timeoutMs });
  const child=spawn(command.binary,command.args,{stdio:['pipe','pipe','pipe']});active.add(child);
  let stdout='',stderr='',failure;
  const stop=reason=>{failure??=new Error(reason);child.kill('SIGKILL');};
  const abort=()=>stop('Performance was cancelled.');
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const timer=setTimeout(()=>stop('Performance exceeded its processing time limit.'),timeoutMs);
  child.stdout.on('data',chunk=>{stdout+=chunk.toString();if(Buffer.byteLength(stdout)>maxOutputBytes)stop('Performer output exceeded its limit.');});
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-maxOutputBytes);});
  const pipeError=error=>{failure??=error;child.kill('SIGKILL');};
  child.stdout.on('error',pipeError);child.stderr.on('error',pipeError);
  child.stdin.on('error',pipeError);
  child.once('error',error=>{failure??=error;});
  child.once('close',(code,termination)=>{
   clearTimeout(timer);signal?.removeEventListener('abort',abort);active.delete(child);
   if(failure||code!==0){const error=failure??localAudioExitError(code, { binary, diagnostic: stderr, signal: termination })??new Error(`Performer exited ${code??termination}.`);error.diagnostic=stderr;error.nativeProcessClosed=true;error.nativeExitCode=code;error.nativeExitSignal=termination;reject(error);}
   else resolve({stdout,stderr});
  });
  child.stdin.end(input);
 });
}

function invalidPerformanceArtifact(message) { const error=new Error(message); error.code='PERFORMANCE_ARTIFACT_INVALID'; return error; }

/** Independently inspect this adapter's fixed float32 stereo WAV representation. */
export async function verifyPerformanceArtifact(file,{sampleRateHz,outputFrames,sha256}){
 const handle=await open(file,'r');let header;
 try{header=Buffer.alloc(44);const read=await handle.read(header,0,44,0);if(read.bytesRead!==44)throw invalidPerformanceArtifact('Truncated performance WAV.');}finally{await handle.close();}
 const size=(await stat(file)).size;
 if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||header.toString('ascii',12,16)!=='fmt '||header.readUInt32LE(16)!==16||header.readUInt16LE(20)!==3||header.readUInt16LE(22)!==2||header.readUInt32LE(24)!==sampleRateHz||header.readUInt32LE(28)!==sampleRateHz*8||header.readUInt16LE(32)!==8||header.readUInt16LE(34)!==32||header.toString('ascii',36,40)!=='data'||header.readUInt32LE(40)!==outputFrames*8||size!==44+outputFrames*8||header.readUInt32LE(4)!==size-8)throw invalidPerformanceArtifact('Performance WAV disagrees with its exact frame contract.');
 const hash=createHash('sha256');for await(const bytes of createReadStream(file))hash.update(bytes);
 if(hash.digest('hex')!==sha256)throw invalidPerformanceArtifact('Performance receipt audio digest mismatch.');
 let peak=0,energy=0,count=0;
 for await(const bytes of createReadStream(file,{start:44,highWaterMark:1024*1024})){
  for(let offset=0;offset<bytes.length;offset+=4){const value=bytes.readFloatLE(offset);if(!Number.isFinite(value))throw invalidPerformanceArtifact('Performance contains non-finite audio.');peak=Math.max(peak,Math.abs(value));energy+=value*value;count++;}
 }
 return {sampleRateHz,sampleCount:outputFrames,channels:2,peak,rms:Math.sqrt(energy/count),sha256};
}

/** Component adapter, not a durable job or publication route. Caller owns revision
 * admission, fencing, cancellation and publication after this verified result. */
export async function renderPartPerformance({job,runtime,workDir,signal,timeoutMs=120000}){
 if(!path.isAbsolute(runtime.pythonPath)||!path.isAbsolute(runtime.assetRoot)||!path.isAbsolute(workDir))throw new TypeError('Trusted absolute runtime paths are required.');
 await mkdir(workDir,{recursive:true,mode:0o700});
 const output=path.join(workDir,'part.wav');
 const result=await runPerformanceProcess(runtime.pythonPath,[fileURLToPath(new URL('../tools/sfizz-render.py',import.meta.url)),'--asset-root',runtime.assetRoot,'--output',output],{input:JSON.stringify(job),signal,timeoutMs});
 try {
 await writeFile(path.join(workDir,'runtime.log'),result.stderr,{flag:'wx',mode:0o600});
 if(signal?.aborted)throw new Error('Performance cancelled before receipt admission.');
 const line=result.stdout.trim().split('\n').at(-1);let receipt;
 try{receipt=JSON.parse(line);}catch{throw new Error('Performer did not return a valid receipt.');}
 if(stableJson(receipt.sourceRoot)!==stableJson(job.sourceRoot)||receipt.commandsSha256!==job.schedule.commandsSha256||receipt.adapterSha256!==job.adapterSha256||receipt.compilerSha256!==job.compilerSha256||receipt.librarySha256!==job.librarySha256||receipt.instrumentSha256!==job.instrumentSha256||receipt.sampleManifest?.sha256!==job.sampleManifestSha256||receipt.sampleCount!==job.schedule.outputFrames||receipt.sampleRateHz!==job.schedule.sampleRateHz||receipt.channels!==2)throw new Error('Performer receipt identity does not match the pinned job.');
 if(stableJson(receipt.sourceResourceLimits??null)!==stableJson(job.sourceResourceLimits??null))throw new Error('Performer resource-limit receipt does not match the pinned job.');
 const decoded=await verifyPerformanceArtifact(output,{sampleRateHz:job.schedule.sampleRateHz,outputFrames:job.schedule.outputFrames,sha256:receipt.sha256});
 if(signal?.aborted)throw new Error('Performance cancelled before artifact admission.');
 await writeFile(path.join(workDir,'receipt.json'),JSON.stringify({...receipt,independentVerification:decoded},null,2)+'\n',{flag:'wx',mode:0o600});
 return {outputPath:output,receipt,decoded};
 } catch(error) { error.nativeProcessClosed=true;error.nativeExitCode=0;error.nativeExitSignal=null;throw error; }
}
