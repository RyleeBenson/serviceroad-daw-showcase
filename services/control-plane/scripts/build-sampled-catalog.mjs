/** Deterministic installed-asset metadata only. No render, fixture test or provider call.
 * Profiles remain unavailable until genuine exact-identity qualification; no pass is inferred. */
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {performanceProfileIdentity} from '../src/performance-catalog.mjs';
import {sha256Hex} from '../src/domain.mjs';
const scriptDir=path.dirname(fileURLToPath(import.meta.url));
export const fixtureCapacity={guitar:2,bass:1,drums:1};
export async function buildSampledCatalog(assetRoot,pythonPath='/usr/local/bin/python3'){
 const bundle=path.join(assetRoot,'ordinary-v1'),libraryPath=path.join(assetRoot,'lib/libsfizz.so.1.2.3');
const implementation={adapterSha256:sha256Hex(await readFile(path.join(scriptDir,'../tools/sfizz-render.py'))),compilerSha256:sha256Hex(await readFile(path.join(scriptDir,'../src/part-performance-commands.mjs'))),librarySha256:sha256Hex(await readFile(libraryPath))};
const provenance=JSON.parse(await readFile(path.join(bundle,'bundle-provenance.json')));
const profiles=provenance.parts.map(p=>{
 const runtime={libraryPath,librarySha256:implementation.librarySha256,...Object.fromEntries(['instrumentPath','sampleRoot','sampleManifestPath'].map(k=>[k,path.resolve(bundle,p[k])])),instrumentSha256:p.instrumentSha256,sampleManifestSha256:p.sampleManifestSha256};
 const profile={id:`sfizz.ordinary.${p.part}.v1`,name:{guitar:'Green ordinary picked guitar',bass:'Darkblack ordinary bass',drums:'Virtuosity basic live kit'}[p.part],partId:p.part,engineId:'sfizz',engineVersion:'1.2.3',runtime,runtimeIdentity:{...implementation,instrumentSha256:p.instrumentSha256},sampleManifestSha256:p.sampleManifestSha256,sampleRates:[48000],parameterSchema:{},inputMidiOffset:p.part==='bass'?12:0,soundingMidiRange:p.part==='guitar'?[40,86]:p.part==='bass'?[23,64]:null,available:false,ownerReview:'unreviewed'};
 if(p.part==='drums'){profile.percussionReleasePolicy='one_shot';profile.percussionMap={kick:36,snare:38,hat_closed:42,ride:51,crash:49,high_tom:48,low_tom:41};}
 profile.profileSha256=performanceProfileIdentity(profile);profile.qualification={state:'not_run',scope:'Catalog assembled from exact installed assets; no sampled audio diagnostic or owner review has run.'};return profile;
});
 return {catalog:{schemaVersion:1,assetRoot,pythonPath,profiles},implementation};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2);
 const value=flag=>{const i=args.indexOf(flag);if(i<0||!args[i+1])throw Error('Missing '+flag);return path.resolve(args[i+1]);};
 const out=value('--out');
 const {catalog}=await buildSampledCatalog(value('--root'),args.includes('--python')?value('--python'):'/usr/local/bin/python3');
 await mkdir(out,{recursive:false});
 await writeFile(path.join(out,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
 console.log(JSON.stringify({catalogBuilt:true,profiles:catalog.profiles.map(p=>p.id),sampledAudioDiagnostic:'not_run',ownerReview:'unreviewed'}));
}
