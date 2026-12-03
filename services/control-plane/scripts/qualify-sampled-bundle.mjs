/** Offline native qualification only. Never connects to SQL, Blob or providers. */
import{readFile,writeFile,mkdir,rm}from'node:fs/promises';import path from'node:path';import{fileURLToPath}from'node:url';
import{songPerformanceSource}from'../src/song-performance-source.mjs';
import{compilePartPerformanceCommands}from'../src/part-performance-commands.mjs';
import{renderPartPerformance}from'../src/performance-runtime.mjs';
import{performanceProfileIdentity}from'../src/performance-catalog.mjs';
import{validateSongPlanDocument}from'../src/song-plan.mjs';
import{sha256Hex,stableUuid}from'../src/domain.mjs';
const args=process.argv.slice(2);const value=flag=>{const i=args.indexOf(flag);if(i<0||!args[i+1])throw Error('Missing '+flag);return path.resolve(args[i+1]);};
const pythonPath=args.includes('--python')?value('--python'):'/usr/local/bin/python3';
const assetRoot=value('--root'),bundle=path.join(assetRoot,'ordinary-v1'),out=value('--out'),libraryPath=path.join(assetRoot,'lib/libsfizz.so.1.2.3');
const scriptDir=path.dirname(fileURLToPath(import.meta.url));
const implementation={adapterSha256:sha256Hex(await readFile(path.join(scriptDir,'../tools/sfizz-render.py'))),compilerSha256:sha256Hex(await readFile(path.join(scriptDir,'../src/part-performance-commands.mjs'))),librarySha256:sha256Hex(await readFile(libraryPath))};
const provenance=JSON.parse(await readFile(path.join(bundle,'bundle-provenance.json')));
const expected={guitar:'dfaaa0b2704d5f45fe277cbd92cf7b8ae1776693230f70b2c30864e7d405ad94',bass:'36d2d14aef61af13545a8747677788938144285877d678bae28dc4119b47f968',drums:'d96f28ebe9ed874e89ff4cb27f8b2c26231efd4f40c11dfad484dc58d180f802'};
const capacity={guitar:2,bass:1,drums:1};const profiles=provenance.parts.map(p=>{
 const runtime={libraryPath,librarySha256:implementation.librarySha256,...Object.fromEntries(['instrumentPath','sampleRoot','sampleManifestPath'].map(k=>[k,path.resolve(bundle,p[k])])),instrumentSha256:p.instrumentSha256,sampleManifestSha256:p.sampleManifestSha256};
 const profile={id:`sfizz.ordinary.${p.part}.v1`,name:{guitar:'Green ordinary picked guitar',bass:'Darkblack ordinary bass',drums:'Virtuosity basic live kit'}[p.part],partId:p.part,engineId:'sfizz',engineVersion:'1.2.3',runtime,runtimeIdentity:{...implementation,instrumentSha256:p.instrumentSha256},sampleManifestSha256:p.sampleManifestSha256,sampleRates:[48000],parameterSchema:{},inputMidiOffset:p.part==='bass'?12:0,soundingMidiRange:p.part==='guitar'?[40,86]:p.part==='bass'?[23,64]:null,available:false,ownerReview:'unreviewed'};
 if(p.part==='drums'){profile.percussionReleasePolicy='one_shot';profile.percussionMap={kick:36,snare:38,hat_closed:42,ride:51,crash:49,high_tom:48,low_tom:41};}
 profile.profileSha256=performanceProfileIdentity(profile);return profile;
});
const fixture=JSON.parse(await readFile(path.join(scriptDir,'fixtures/sampled-clean-rock-v1.json')));const document=fixture.document;
document.performance.partBindings=profiles.map(p=>({partId:p.partId,profileId:p.id,profileSha256:p.profileSha256,sampleManifestSha256:p.sampleManifestSha256,engineId:p.engineId,engineVersion:p.engineVersion,parameters:{}}));validateSongPlanDocument(document);
const source=songPerformanceSource({songId:fixture.songId,revision:{id:stableUuid('native-image-ordinary-v1'),document}});
await mkdir(out,{recursive:false});const evidence=[];
for(const part of source.parts){
 const profile=profiles.find(p=>p.partId===part.partId),schedule=compilePartPerformanceCommands({part,profile,outputFrames:source.root.songEndFrame});
 if(schedule.lanes.length!==capacity[part.partId])throw Error('Fixture no longer exercises declared sampler capacity');
 const job={schemaVersion:1,qualificationRun:true,...implementation,...profile.runtime,sourceRoot:source.root,schedule};
 for(let repetition=0;repetition<2;repetition++){
  const workDir=path.join(out,part.partId+'-'+repetition);const result=await renderPartPerformance({job,runtime:{pythonPath,assetRoot},workDir,timeoutMs:180000});
  if(result.decoded.sha256!==expected[part.partId]||result.receipt.globalVoiceCapacity!==256||result.receipt.peakResidentKiB>1900000)throw Error('Native fixture audio/capacity/memory did not qualify');
  evidence.push({partId:part.partId,repetition,...result.decoded,peakResidentKiB:result.receipt.peakResidentKiB,maximumActiveVoicesPerLane:result.receipt.maximumActiveVoicesPerLane});
  // Fixture duplicates are already archived by hash; retain receipt/log, not image-layer WAVs.
  await rm(result.outputPath);
 }
 profile.available=true;profile.qualification={state:'passed',profileSha256:profile.profileSha256,sampleManifestSha256:profile.sampleManifestSha256,engineVersion:profile.engineVersion,maxIsolatedLanes:capacity[part.partId],scope:'Repeated original80s fixture, exact expected PCM and observed native capacity; no owner sonic acceptance'};
}
await writeFile(path.join(out,'qualification.json'),JSON.stringify({scope:'Offline exact sample/score/compiler/native-image qualification; no SQL/Blob or live product acceptance',sourceRoot:source.root,implementation,evidence},null,2)+'\n');
await writeFile(path.join(out,'catalog.json'),JSON.stringify({schemaVersion:1,assetRoot,pythonPath,profiles},null,2)+'\n');
console.log(JSON.stringify({qualified:true,scope:'ordinary fixture only',parts:profiles.map(p=>p.id),renders:evidence.length}));
