import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {proxyControl} from '../../../apps/web/functions/control/[[path]].js';

// Real production HTTP router and Access verifier; only SQL and key fetch are
// isolated fixtures. No cloud credentials, provider calls or database writes.
test('performance input traverses the authenticated proxy and actual HTTP router with revision pin', {timeout:15000},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'sr-performance-http-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const song='11111111-1111-4111-8111-111111111111',revision='22222222-2222-4222-8222-222222222222';
 const issuer='https://performance-test.cloudflareaccess.com',origin='https://studio.example.test';
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'};
 const now=Math.floor(Date.now()/1000);
 const pieces=[{alg:'RS256',kid:'fixture'},{iss:issuer,aud:['fixture'],sub:'owner',email:'owner@example.test',iat:now-1,exp:now+300}].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url'));
 const token=pieces.join('.')+'.'+sign('RSA-SHA256',Buffer.from(pieces.join('.')),privateKey).toString('base64url');
 const fixture=rationalFixture(),document={schemaVersion:2,notes:'HTTP fixture',sectionDefinitions:[],sectionInstances:[],composition:assembleCompositionV3(fixture)};
 const row={SongId:song,ProjectId:song,PlanId:song,Name:'Fixture',PlanRevisionId:revision,VersionNumber:1,SchemaVersion:2,DocumentJson:JSON.stringify(document)};
 const audit=join(directory,'reads.jsonl');
 const rowPath=join(directory,'row.json');await writeFile(rowPath,JSON.stringify(row));
 const sqlSource=`
 import {appendFileSync,readFileSync} from 'node:fs';
 export const sql={UniqueIdentifier:1};
 export const timedQuery=(request,statement)=>request.query(statement);
 export const withDb=fn=>fn({
   request(){
     let song;
     return {
       input(name,type,value){if(name==='song')song=value;return this;},
       async query(statement){
         if(/\\b(INSERT|UPDATE|DELETE|MERGE|EXEC)\\b/i.test(statement))throw Error('Unexpected write');
         appendFileSync(${JSON.stringify(audit)},JSON.stringify({song,statement})+'\\n');
         return {recordset:song===${JSON.stringify(song)}?[JSON.parse(readFileSync(${JSON.stringify(rowPath)},'utf8'))]:[]};
       }
     };
   }
 });`;

 const loader=join(directory,'loader.mjs');
 await writeFile(loader,`export async function resolve(s,c,n){if(s.endsWith('/sql.mjs'))return{url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(sqlSource)}),shortCircuit:true};return n(s,c)}`);
 const preload=join(directory,'preload.mjs');
 await writeFile(preload,`import{register}from'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});globalThis.fetch=async u=>{if(u===${JSON.stringify(issuer+'/cdn-cgi/access/certs')})return Response.json({keys:[${JSON.stringify(jwk)}]});throw Error('External request forbidden')};`);
 const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const child=spawn(process.execPath,['--import',preload,fileURLToPath(new URL('../src/api.mjs',import.meta.url))],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'production',CONTROL_RUNTIME_MODE:'production',CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_API_PORT:String(port),CONTROL_PUBLIC_ORIGIN:origin,CONTROL_ACCESS_ISSUER:issuer,CONTROL_ACCESS_AUDIENCE:'fixture',CONTROL_ACCESS_ALLOWED_EMAILS:'owner@example.test',CONTROL_AZURE_CLIENT_ID:song},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 const ended=new Promise(r=>child.once('exit',r));t.after(async()=>{child.kill('SIGTERM');await ended});
 const deadline=Date.now()+7000;while(!output.includes('control_api_listening=')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.match(output,/control_api_listening=/,output);
 const route=`/v1/songs/${song}/plan/performance-source`;
 const local=path=>`http://127.0.0.1:${port}${path}`;
 assert.equal((await fetch(local(route+'?revisionId='+revision))).status,401);
 await assert.rejects(readFile(audit),{code:'ENOENT'});
 const headers={'cf-access-jwt-assertion':token};
 assert.equal((await fetch(local('/v1/performers'))).status,401);
 const performers=await fetch(local('/v1/performers'),{headers});
 assert.equal(performers.status,200);assert.deepEqual(await performers.json(),{enabled:false,reason:'Sampled performers have not been configured on this runtime.',profiles:[],sourceWorker:{enabled:false,mode:'disabled',ready:false,sourceRuntime:'disabled',workerId:null}});
 const request=new Request(origin+'/control'+route+'?revisionId='+revision,{headers});
 const response=await proxyControl(request,{CONTROL_API_ORIGIN:'https://fixture.test.azurecontainerapps.io',CONTROL_PUBLIC_ORIGIN:origin},(url,options)=>{const u=new URL(url);return fetch(local(u.pathname+u.search),options)});
 assert.equal(response.status,200,await response.clone().text());
 const source=(await response.json()).performanceSource;
 assert.equal(source.root.revisionId,revision);assert.equal(source.qualificationState,'authored_input_only');
 assert.equal(source.timingPolicy,'canonical-rational-v1');assert.equal(source.parts.length,3);
 assert.equal((await fetch(local(route+'?revisionId='+song),{headers})).status,409);
 assert.equal((await fetch(local(route),{headers})).status,400);
 assert.equal((await fetch(local(route.replace(song,revision)+'?revisionId='+revision),{headers})).status,404);
 const reads=(await readFile(audit,'utf8')).trim().split('\n').map(JSON.parse);
 assert.ok(reads.length>0);assert.ok(reads.every(r=>! /\b(INSERT|UPDATE|DELETE|MERGE|EXEC)\b/i.test(r.statement)));
});
