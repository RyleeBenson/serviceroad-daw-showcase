import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import ts from 'typescript';
import vm from 'node:vm';
import path from 'node:path';
import {stableUuid} from '../../../services/control-plane/src/domain.mjs';
const source=await readFile(new URL('../src/lib/audio-transform-api.ts',import.meta.url),'utf8');
function harness(response={ok:true,json:async()=>({})}){const calls=[],exports={};const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;vm.runInContext(code,vm.createContext({exports,crypto:webcrypto,TextEncoder,fetch:async(url,options)=>{calls.push({url,...options});return response;},Error}));return{api:exports,calls};}
test('transform client binds same-key request, exact range and server-compatible persistent ID',async()=>{const h=harness();assert.equal(await h.api.audioTransformJobId('ABC','retained-key'),stableUuid('audio_transform:abc:retained-key'));const request={schemaVersion:1,sources:[{assetId:'fixed',startFrame:17,endFrame:96020}]};await h.api.startAudioTransform('ABC',request,'retained-key');assert.equal(h.calls[0].url,'/control/v1/songs/abc/audio-transforms');assert.equal(h.calls[0].headers['Idempotency-Key'],'retained-key');assert.deepEqual(JSON.parse(h.calls[0].body),request);});
test('readiness/history are GET-only and cancellation/recovery carry no replacement source',async()=>{const h=harness();await h.api.readAudioTransformCapability();await h.api.listAudioTransforms('ABC');await h.api.actOnAudioTransform('ABC','DEF','reconcile');assert.equal(h.calls[0].method,undefined);assert.equal(h.calls[1].method,undefined);assert.equal(h.calls[2].body,'{}');assert.match(h.calls[2].url,/abc\/audio-transforms\/def\/reconcile$/);});
test('only readable404 means missing job; unreadable lost acknowledgement remains uncertain',async()=>{assert.equal((await harness({ok:false,status:404,json:async()=>({})}).api.readAudioTransform('a','b')).notFound,true);await assert.rejects(harness({ok:false,status:502,json:async()=>{throw new Error();}}).api.startAudioTransform('a',{},'key'),/Check the saved request/);});
test('transform browser evidence uses the CI-retained output directory and keeps its local default',async()=>{
 const browser=await readFile(new URL('./browser/audio-transform.mjs',import.meta.url),'utf8');
 const tree=ts.createSourceFile('audio-transform.mjs',browser,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 const declaration=tree.statements.filter(ts.isVariableStatement).flatMap(statement=>[...statement.declarationList.declarations]).find(node=>node.name.getText(tree)==='out');
 assert.ok(declaration?.initializer,'the actual browser fixture defines its evidence destination');
 const expression=declaration.initializer.getText(tree),web='/synthetic/web';
 for(const configured of [undefined,'','/runner/temp/retained-browser-evidence']){
  const result=vm.runInNewContext(expression,{process:{env:{SERVICE_ROAD_BROWSER_OUTPUT:configured}},path,web});
  assert.equal(result,configured||path.join(web,'test/browser-output/audio-transform'));
 }
 assert.match(browser,/mkdir\(out,\{recursive:true\}\)/);
 assert.match(browser,/screenshot\(\{path:path\.join\(out,'audio-transform-[^']+\.png'\)/);
 assert.match(browser,/writeFile\(path\.join\(out,'audio-transform-verification\.json'\)/);
});
