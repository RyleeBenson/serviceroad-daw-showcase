import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const source=await readFile(new URL('../src/lib/phase-a-api.ts',import.meta.url),'utf8');
const ast=ts.createSourceFile('phase-a-api.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const call=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='call');
const js=ts.transpileModule(call.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function client(res){let requests=0;const ctx=vm.createContext({fetch:async()=>{requests++;return res;}});vm.runInContext(js,ctx);return {call:ctx.call,requests:()=>requests};}
test('non-JSON gateway rejection preserves uncertainty and never repeats a mutation',async()=>{
 const c=client(new Response('error code: 502',{status:502}));
 await assert.rejects(c.call('song','musical-plan',{brief:'fixture'}),/unreadable response \(HTTP 502\).*refresh saved work before retrying/);
 assert.equal(c.requests(),1);
});
test('JSON application failure retains its useful message',async()=>{
 const c=client(Response.json({error:{message:'Review the saved attempt first.'}},{status:409}));
 await assert.rejects(c.call('song','musical-plan',{}),/Review the saved attempt first/);assert.equal(c.requests(),1);
});
test('successful JSON returns unchanged',async()=>{
 const c=client(Response.json({plan:{id:'fixture'}}));assert.deepEqual(await c.call('song','plan'),{plan:{id:'fixture'}});assert.equal(c.requests(),1);
});
const productionJs=ts.transpileModule(ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&['productionResponse','prepareProductionDecision','readProductionDecision'].includes(n.name?.text)).map(n=>n.getText(ast).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function productionClient(response){const requests=[];const ctx=vm.createContext({fetch:async(url,init)=>{requests.push({url,init});return response;}});vm.runInContext(productionJs,ctx);return {prepare:ctx.prepareProductionDecision,read:ctx.readProductionDecision,requests};}
test('production POST non-JSON 524 preserves unknown outcome and performs no retry',async()=>{
 const c=productionClient(new Response('error code: 524',{status:524}));
 await assert.rejects(c.prepare('song','revision','original-idempotency-key'),error=>error.code==='production_response_unreadable'&&error.status===524&&/may still be running/.test(error.message)&&!/Unexpected token/.test(error.message));
 assert.equal(c.requests.length,1);assert.equal(c.requests[0].init.headers['Idempotency-Key'],'original-idempotency-key');
});
test('production GET bypasses cache and distinguishes explicit absence from unreadable error pages',async()=>{
 const missing=productionClient(Response.json({error:{code:'not_found'}},{status:404}));assert.equal((await missing.read('song','attempt')).status,'not_found');assert.equal(missing.requests[0].init.cache,'no-store');
 const unreadable=productionClient(new Response('<html>gateway</html>',{status:404}));await assert.rejects(unreadable.read('song','attempt'),/unreadable response/);assert.equal(unreadable.requests.length,1);
});
