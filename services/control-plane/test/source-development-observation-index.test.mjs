import test from 'node:test';import assert from 'node:assert/strict';
import {wireFixture} from './source-development-wire-fixture.mjs';
import {assembleSourceDevelopmentRequest} from '../src/source-development-preparation.mjs';
import {retainSourceDevelopmentObservation,listSourceDevelopmentObservations,sourceDevelopmentObservationPath,validateSourceDevelopmentObservation} from '../src/source-development-observation-index.mjs';
import {createSourceDevelopmentTransferStore} from '../src/source-development-transport.mjs';
import {reconcileSourceDevelopmentObservations} from '../src/source-development-reconciliation.mjs';
import {sdHash} from '../src/source-development-runtime.mjs';
function fixture(){const f=wireFixture();f.record.steps[f.step.id]={action:f.action};const entries=new Map();let writes=0;const store={read:async name=>entries.get(name)??null,create:async(name,bytes)=>{writes++;if(entries.has(name))assert.deepEqual(entries.get(name),bytes);else entries.set(name,bytes);},listObservations:async({cursor,limit})=>({names:[...entries.keys()].slice(Number(cursor??0),Number(cursor??0)+limit),nextCursor:null})};return{...f,entries,store,get writes(){return writes;},binding:{...assembleSourceDevelopmentRequest(f.action),jobId:f.jobId,attemptId:f.attemptId}};}
test('durable native observation discovery is exact, bounded and read-only without runtime configuration',async()=>{const f=fixture(),index=await retainSourceDevelopmentObservation(f,f.store);assert.equal(index.parentImmutableSha256,f.record.immutableSha256);const before=f.writes,page=await listSourceDevelopmentObservations({limit:1},{sourceDevelopmentObservationStore:f.store});assert.deepEqual(page.items,[index]);assert.equal(page.nextCursor,null);assert.equal(f.writes,before);await assert.rejects(listSourceDevelopmentObservations({limit:17},{sourceDevelopmentObservationStore:f.store}),/Invalid/);const altered=JSON.parse(f.entries.get(sourceDevelopmentObservationPath(f.jobId)));altered.songId='not-original';f.entries.set(sourceDevelopmentObservationPath(f.jobId),Buffer.from(JSON.stringify(altered)));await assert.rejects(listSourceDevelopmentObservations({}, {sourceDevelopmentObservationStore:f.store}),/Invalid durable/);});
test('observation list restricts one Azure page and an empty prefix needs no native runtime',async()=>{let options,settings,returned=false;const container={listBlobsFlat:x=>{options=x;return{byPage:x=>{settings=x;return{next:async()=>({value:{segment:{blobItems:[]},continuationToken:'next-page'}}),return:async()=>{returned=true;}};}};}};const store=createSourceDevelopmentTransferStore(container),page=await listSourceDevelopmentObservations({cursor:'prior',limit:3},{sourceDevelopmentObservationStore:store});assert.deepEqual(page,{items:[],nextCursor:'next-page'});assert.deepEqual(options,{prefix:'source-development-jobs/v1/observations/'});assert.deepEqual(settings,{continuationToken:'prior',maxPageSize:3});assert.equal(returned,true);});
test('observation index cannot be used to select a foreign Blob namespace',async()=>{const store={listObservations:async()=>({names:['different-account/request.json'],nextCursor:null}),read:async()=>assert.fail('Never read an untrusted foreign namespace')};await assert.rejects(listSourceDevelopmentObservations({}, {sourceDevelopmentObservationStore:store}),/namespace/);});
test('uppercase SQL Song survives exact durable index serialization, discovery and readonly cleanup without dispatch',async()=>{
 const f=fixture();f.record.songId=f.record.songId.toUpperCase();f.record.action.songId=f.record.songId;f.action.songId=f.record.songId;
 f.record.actionSha256=sdHash(f.record.action);
 const work={version:'audio-plan-source-development-v1',stepSha256:sdHash(f.step),...f.binding,nativeAttempt:{jobId:f.jobId,attemptId:f.attemptId,status:'prepared'}};
 f.record.steps[f.step.id]={action:f.action,actionSha256:sdHash(f.action),music:{sourceDevelopment:work,sourceDevelopmentSha256:sdHash(work)}};
 const before=JSON.stringify(f.record),index=await retainSourceDevelopmentObservation(f,f.store),path=sourceDevelopmentObservationPath(f.jobId),bytes=Buffer.from(f.entries.get(path));
 assert.equal(index.songId,f.record.songId);const {sha256,...body}=index;assert.equal(sha256,sdHash(body));assert.deepEqual(JSON.parse(bytes),index);
 let observations=0;const result=await reconcileSourceDevelopmentObservations({}, {
  list:args=>listSourceDevelopmentObservations(args,{sourceDevelopmentObservationStore:f.store}),
  readParent:async(song,action)=>{assert.equal(song,f.record.songId);assert.equal(action,f.record.id);return JSON.parse(before);},
  observe:async input=>{observations++;assert.equal(input.accountingOnly,true);assert.deepEqual(input.action,f.action);return {status:'prepared'};},
  finalize:async()=>assert.fail('Prepared cleanup must never launch or finalize a new attempt')
 });
 assert.equal(observations,1);assert.deepEqual(result,{cursor:null,pending:true,reconciled:0,errors:[]});assert.equal(JSON.stringify(f.record),before);assert.deepEqual(f.entries.get(path),bytes);
});
test('every observation identity rejects malformed, padded, coercible or invalid-version UUIDs even with a recomputed body hash',async()=>{
 const f=fixture(),index=await retainSourceDevelopmentObservation(f,f.store);
 const bad=['not-a-uuid',' '+f.jobId,f.jobId+'\n',null,42,{},'00000000-0000-0000-0000-000000000000','11111111-1111-4111-7111-111111111111'];
 for(const key of ['songId','parentActionId','childActionId','jobId','attemptId'])for(const value of bad){const {sha256,...body}=structuredClone(index);body[key]=value;assert.throws(()=>validateSourceDevelopmentObservation({...body,sha256:sdHash(body)}),/Invalid durable/);}
 for(const value of [...bad,f.jobId.toUpperCase()])assert.throws(()=>sourceDevelopmentObservationPath(value),/Invalid source-development observation job/);
 const {sha256,...extra}=index;extra.unreviewedAuthority=true;assert.throws(()=>validateSourceDevelopmentObservation({...extra,sha256:sdHash(extra)}),/Unexpected/);
});
test('historical lowercase body bytes and digest remain exact; different valid indexed parent is not adopted',async()=>{
 const f=fixture(),expectedBody={version:'source-development-observation-v1',songId:f.record.songId,parentActionId:f.record.id,childActionId:f.action.id,stepId:f.step.id,jobId:f.jobId,attemptId:f.attemptId,nativeWireSha256:f.binding.nativeRequestSha256,sourceUseDispatchSha256:f.binding.sourceUseDispatchSha256,parentImmutableSha256:f.record.immutableSha256},expected={...expectedBody,sha256:sdHash(expectedBody)};
 const actual=await retainSourceDevelopmentObservation(f,f.store);assert.deepEqual(actual,expected);assert.equal(f.entries.get(sourceDevelopmentObservationPath(f.jobId)).toString(),JSON.stringify(expected));
 const different={...expectedBody,songId:'11111111-1111-4111-8111-111111111111'},index={...different,sha256:sdHash(different)};
 const result=await reconcileSourceDevelopmentObservations({},{list:async()=>({items:[index],nextCursor:null}),readParent:async()=>f.record,observe:async()=>assert.fail('Different scope must never reach service'),finalize:async()=>assert.fail('Never finalize')});assert.equal(result.errors[0].code,'source_development_observation_changed');
});
