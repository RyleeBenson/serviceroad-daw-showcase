/** Engine metadata only. No sample bank, audition, inference or claimed pass. */
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {sha256Hex} from '../src/domain.mjs';
export async function buildSourceSampleCatalog(assetRoot,pythonPath='/usr/local/bin/python3'){
 const libraryPath=path.join(assetRoot,'lib/libsfizz.so.1.2.3');
 const runtimeIdentity={librarySha256:sha256Hex(await readFile(libraryPath)),adapterSha256:sha256Hex(await readFile(new URL('../tools/sfizz-render.py',import.meta.url))),compilerSha256:sha256Hex(await readFile(new URL('../src/part-performance-commands.mjs',import.meta.url)))};
 return {schemaVersion:1,assetRoot,pythonPath,profiles:[],sourceSampleRuntime:{schemaVersion:1,engineId:'sfizz',engineVersion:'1.2.3',libraryPath,assetRoot:'/app/.runtime/source-performers',runtimeIdentity}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2),value=flag=>{const i=args.indexOf(flag);if(i<0||!args[i+1])throw Error('Missing '+flag);return path.resolve(args[i+1]);};
 const catalog=await buildSourceSampleCatalog(value('--root'),args.includes('--python')?value('--python'):'/usr/local/bin/python3'),out=value('--out');
 await mkdir(out,{recursive:false});await writeFile(path.join(out,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
 console.log(JSON.stringify({catalogBuilt:true,profiles:[],sourceRuntime:'pinned_not_qualified',sourceAudition:'required_per_source',stockBanksInstalled:false}));
}
