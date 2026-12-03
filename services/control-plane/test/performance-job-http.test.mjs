import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {sha256Hex} from '../src/domain.mjs';
import {performanceProfileIdentity} from '../src/performance-catalog.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {proxyControl} from '../../../apps/web/functions/control/[[path]].js';

// Real production HTTP router and Access verifier; only SQL and key fetch are
// isolated fixtures. No cloud credentials, provider calls or database writes.
test('performance enqueue, lost-ACK retry and cancellation traverse authenticated proxy and real router', {timeout:15000},async t=>{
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
 const implementation={librarySha256:'c'.repeat(64),instrumentSha256:'d'.repeat(64),adapterSha256:sha256Hex(await readFile(new URL('../tools/sfizz-render.py',import.meta.url))),compilerSha256:sha256Hex(await readFile(new URL('../src/part-performance-commands.mjs',import.meta.url)))};
 const profile={id:'guitar',name:'Fixture guitar',engineId:'sfizz',engineVersion:'1.2.3',sampleManifestSha256:'b'.repeat(64),sampleRates:[48000],available:true,soundingMidiRange:[0,127],inputMidiOffset:0,runtimeIdentity:implementation,runtime:{...implementation,libraryPath:'/fixture/lib.so',instrumentPath:'/fixture/instrument.sfz',sampleRoot:'/fixture/samples',sampleManifestPath:'/fixture/manifest.json'}};
 profile.profileSha256=performanceProfileIdentity(profile);profile.qualification={state:'passed',maxIsolatedLanes:2,profileSha256:profile.profileSha256,sampleManifestSha256:profile.sampleManifestSha256,engineVersion:profile.engineVersion};
 const partId=document.composition.parts.find(p=>p.kind==='pitched').id;
 document.performance={schemaVersion:1,sampleRateHz:48000,partBindings:[{partId,profileId:profile.id,profileSha256:profile.profileSha256,sampleManifestSha256:profile.sampleManifestSha256,engineId:profile.engineId,engineVersion:profile.engineVersion,parameters:{}}]};
 const catalogFile=join(directory,'catalog.json'),jobsFile=join(directory,'jobs.json');
 await writeFile(catalogFile,JSON.stringify({schemaVersion:1,pythonPath:'/usr/bin/python3',assetRoot:'/fixture',profiles:[profile]}));await writeFile(jobsFile,'{}');
 const domainUrl=new URL('../src/domain.mjs',import.meta.url).href,identityUrl=new URL('../src/performance-request.mjs',import.meta.url).href;
 const jobRepoSource=`import{readFileSync,writeFileSync}from'node:fs';import{performanceRequestHash}from'${identityUrl}';import{stableUuid}from'${domainUrl}';
 const file=${JSON.stringify(jobsFile)};const read=()=>JSON.parse(readFileSync(file));const save=x=>writeFileSync(file,JSON.stringify(x));
 export async function getCompletedPartPerformance(){throw Error('Unexpected completed performance lookup');}
 export async function getPartPerformanceRecoveryStatus(){throw Error('Unexpected performance recovery status');}
 export async function requestPartPerformanceRecovery(){throw Error('Unexpected performance recovery request');}
 export async function findPartPerformanceByKey(song,key){return read()[key]??null;}
 export async function enqueuePartPerformance({prepared,idempotencyKey}){const all=read();const job={id:stableUuid('http:'+idempotencyKey),songId:prepared.manifest.sourceRoot.songId,revisionId:prepared.manifest.sourceRoot.revisionId,partId:prepared.manifest.partId,status:'queued'};all[idempotencyKey]={job,publicRequestSha256:performanceRequestHash(job.songId,{revisionId:job.revisionId,partId:job.partId,endingPolicy:prepared.manifest.endingPolicy})};save(all);return{job,reused:false};}
 export async function listPartPerformances(song){return Object.values(read()).map(x=>x.job).filter(j=>j.songId===song);}
 export async function getPartPerformance(song,id){return (await listPartPerformances(song)).find(j=>j.id===id)??null;}
 export async function cancelPartPerformance(song,id){const all=read();const entry=Object.values(all).find(x=>x.job.songId===song&&x.job.id===id);if(!entry)return null;entry.job.status='cancelled';save(all);return entry.job;}`;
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
 await writeFile(loader,`export async function resolve(s,c,n){if(s.endsWith('/part-performance-repository.mjs'))return{url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(jobRepoSource)}),shortCircuit:true};if(s.endsWith('/sql.mjs'))return{url:'data:text/javascript,'+encodeURIComponent(${JSON.stringify(sqlSource)}),shortCircuit:true};return n(s,c)}`);
 const preload=join(directory,'preload.mjs');
 await writeFile(preload,`import{register}from'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});globalThis.fetch=async u=>{if(u===${JSON.stringify(issuer+'/cdn-cgi/access/certs')})return Response.json({keys:[${JSON.stringify(jwk)}]});throw Error('External request forbidden')};`);
 const reserve=createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 const wake=createServer((req,res)=>{res.writeHead(202,{'content-type':'application/json'});res.end('{"accepted":true}');});await new Promise(r=>wake.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>wake.close(r)));
 const child=spawn(process.execPath,['--import',preload,fileURLToPath(new URL('../src/api.mjs',import.meta.url))],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'production',CONTROL_RUNTIME_MODE:'production',CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_PERFORMANCE_DISPATCH_ENABLED:'true',CONTROL_PERFORMANCE_CATALOG_PATH:catalogFile,CONTROL_PERFORMANCE_WORKER_PORT:String(wake.address().port),CONTROL_API_PORT:String(port),CONTROL_PUBLIC_ORIGIN:origin,CONTROL_ACCESS_ISSUER:issuer,CONTROL_ACCESS_AUDIENCE:'fixture',CONTROL_ACCESS_ALLOWED_EMAILS:'owner@example.test',CONTROL_AZURE_CLIENT_ID:song},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 const ended=new Promise(r=>child.once('exit',r));t.after(async()=>{child.kill('SIGTERM');await ended});
 const deadline=Date.now()+7000;while(!output.includes('control_api_listening=')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.match(output,/control_api_listening=/,output);
 const route=`/v1/songs/${song}/performances`,local=p=>`http://127.0.0.1:${port}${p}`;
 const headers={'origin':origin,'cf-access-jwt-assertion':token,'content-type':'application/json','idempotency-key':'audition-http-001'};
 const input={revisionId:revision,partId,endingPolicy:'exact_length_truncate_v1'};
 assert.equal((await fetch(local(route),{method:'POST',headers:{'origin':origin,'content-type':'application/json'},body:JSON.stringify(input)})).status,401);
 const send=body=>proxyControl(new Request(origin+'/control'+route,{method:'POST',headers,body:JSON.stringify(body)}),{CONTROL_API_ORIGIN:'https://fixture.test.azurecontainerapps.io',CONTROL_PUBLIC_ORIGIN:origin},(url,options)=>{const u=new URL(url);return fetch(local(u.pathname+u.search),options)});
 const assignmentPath=`/v1/songs/${song}/performer-assignments`;
 const assignment=await proxyControl(new Request(origin+'/control'+assignmentPath,{method:'POST',headers,body:JSON.stringify({revisionId:song,partId,profileId:profile.id,profileSha256:profile.profileSha256})}),{CONTROL_API_ORIGIN:'https://fixture.test.azurecontainerapps.io',CONTROL_PUBLIC_ORIGIN:origin},(url,options)=>fetch(local(new URL(url).pathname),options));
 assert.equal(assignment.status,409,await assignment.clone().text());assert.equal((await assignment.json()).error.code,'stale_plan_revision');
 const malformed=await fetch(local(assignmentPath),{method:'POST',headers,body:JSON.stringify({revisionId:revision,partId,profileId:profile.id,profileSha256:profile.profileSha256,runtime:{instrumentPath:'/invented'}})});
 assert.equal(malformed.status,400);assert.equal((await malformed.json()).error.code,'invalid_performer_assignment');
 const accepted=await send(input);assert.equal(accepted.status,202,await accepted.clone().text());const job=(await accepted.json()).performance;
 await writeFile(rowPath,JSON.stringify({...row,PlanRevisionId:song}));await writeFile(catalogFile,'broken catalog now');
 const recovered=await send(input);assert.equal(recovered.status,200,await recovered.clone().text());assert.equal((await recovered.json()).performance.id,job.id);
 assert.equal((await send({...input,partId:'different-part'})).status,409);
 const cancelled=await fetch(local(route+'/'+job.id+'/cancel'),{method:'POST',headers,body:'{}'});assert.equal(cancelled.status,200);assert.equal((await cancelled.json()).performance.status,'cancelled');
 assert.equal(Object.keys(JSON.parse(await readFile(jobsFile,'utf8'))).length,1);
});
