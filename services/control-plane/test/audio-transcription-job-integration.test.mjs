import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createTranscriptionJobStore} from '../src/audio-transcription-job-store.mjs';
import {createTranscriptionInputStore} from '../src/audio-transcription-input-store.mjs';
import {dispatchAudioTranscriptionRoute as route} from '../src/audio-transcription-api.mjs';
import {createAudioTranscriptionAttempts} from '../src/audio-transcription-attempts.mjs';
import {createTranscriptionJobTransport} from '../src/audio-transcription-job-transport.mjs';
import {runTranscriptionJob} from '../src/audio-transcription-job-worker.mjs';
import {createAudioTranscriptionProvider,parseAudioTranscriptionResponse} from '../src/audio-transcription-provider.mjs';
import {AUTHOR_TRANSCRIPTION_MODEL as model,AUTHOR_TRANSCRIPTION_PROTOCOL as protocol} from '../src/audio-transcription-author-response.mjs';
import {prepareAudioTranscriptionInput} from '../src/audio-transcription-input.mjs';
import {sha256Hex as sha,stableJson} from '../src/domain.mjs';
const hash=v=>sha(stableJson(v));
const songId='11111111-1111-4111-8111-111111111111',requestId='22222222-2222-4222-8222-222222222222';
const jobResourceId='/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/rg-fixture/providers/Microsoft.App/jobs/transcription-fixture';
const executionName='transcription-fixture-run1';
const imageDigest=`sha256:${'b'.repeat(64)}`;
const cfg={enabled:true,protocol,endpointBaseUrl:'http://127.0.0.1:8080',modelId:model.repository,runtimeCommit:'a'.repeat(40),deploymentDigest:imageDigest,modelRepository:model.repository,modelRevision:model.revision,modelSha256:model.sha256,inlineWavQualified:true,licenseStatus:'cleared-for-intended-use'};
const abc='X:1\nM:4/4\nL:1/4\nQ:1/4=60\nV:Vocal\nV:Ins\nK:C\nV:Vocal\nC4|\nV:Ins\nZ|\n';
const artifact=(path,value)=>{const b=Buffer.from(value);return{path,bytes:b.length,sha256:sha(b),base64:b.toString('base64')};};
function response(prepared){return {schemaVersion:1,protocol,preparedWav:{...prepared.receipt.prepared,durationSeconds:4,selectionSeconds:[0,4]},model:{...model,codeRevision:model.revision,dtype:'fp32'},inference:{outcome:'complete',mode:'author',inputBinding:'exact-prepared-wav',error:null,tokenSaturated:false},notation:{status:'native',originalAbc:abc,candidateAbc:abc,originalError:null,recoveryError:null},lossReport:{losses:[],sourceSelectedNotes:1,projectedSoundingNotes:1,noteMappingVerified:true,sourceSelectionSeconds:[0,4],projectionExtentSeconds:4,notationLeadingQuarterNotes:'0',perNote:[{sourceId:'window-0/event-0/note-0',eventIndex:0,noteIndex:0,rawEventIndex:0,pitch:60,track:0,nativeVoice:'Vocal',sourceSubbeat:0,durationSteps:16,estimatedAudioOnsetSeconds:0,stockClippedEndSeconds:4,nativeEndSeconds:4,audibleOverlapSeconds:[0,4],noteGridMatched:true,nativeOnsetQuarters:'0',nativeDurationQuarters:'4',expectedAbcOnsetQuarters:'0',expectedAbcDurationQuarters:'4',boundary:'within_selection'}]},artifacts:[artifact('native/score.abc',abc),artifact('native/events.json',JSON.stringify({events:[{time:0,window_index:0,window_start:0,global_subbeat:0,source_subbeat:0,values:{melody:[{pitch:60,track:0,duration_steps:16,end_time:4}]}}]})),artifact('native/tokens.json',JSON.stringify([{window_index:0,start:0,end:4,accept_start:0,accept_end:4,prefix_tokens:0,tokens:[1,2],events:1,accepted_events:1}])),artifact('native/result.json',JSON.stringify({duration_seconds:4,dtype:'fp32',preset:'default',window_seconds:300,events:1,melody_notes:1,vocal_notes:1,instrumental_notes:0,windows:[{tokens:2,events:1,accepted_events:1}],abc_error:null}))],qualification:{originalPassed:true,productionQualified:false,ownerAccepted:false}};}
function wav(){const b=Buffer.alloc(44+96000*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;}

test('offline exact preparation → one job → real provider/envelope parser → durable replacement/reconcile without second inference',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'transcription-job-integration-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const originalBytes=wav(),sourceSha=sha(originalBytes),snapshot={schemaVersion:1,songId,assetId:'33333333-3333-4333-8333-333333333333',kind:'audio',sha256:sourceSha,contentType:'audio/wav',intendedRole:'test',startSample:0,endSample:96000,sampleRateHz:24000};
 const prepared=await prepareAudioTranscriptionInput({snapshot,originalBytes,decodedSource:{sampleRateHz:24000,sampleCount:96000,channels:1}});
 const inputRootDirectory=path.join(root,'inputs'),inputStore=createTranscriptionInputStore({production:false,rootDirectory:inputRootDirectory});
 const retainedArtifacts=await inputStore.retain({songId,requestId,preparedInput:prepared});prepared.receipt={...prepared.receipt,retainedArtifacts};
 const provider=createAudioTranscriptionProvider(cfg),identity={songId,requestId,refId:'44444444-4444-4444-8444-444444444444',baseRevisionId:'55555555-5555-4555-8555-555555555555',referenceSha256:'f'.repeat(64),sourceSha256:sourceSha,selection:prepared.receipt.selection,decodedAudio:prepared.receipt.decodedSource,providerConfigSha256:hash(provider.identity),options:{transport:'azure-containerapps-job-blob-v1',protocol,providerIdentity:provider.identity,preparation:prepared.receipt,inputReceiptSha256:hash(prepared.receipt)}};
 const store=createTranscriptionJobStore({production:false,rootDirectory:path.join(root,'transport'),inputRootDirectory});
 const template={containers:[{name:'worker',image:`registry.example/author@${imageDigest}`,command:['node','worker.mjs'],resources:{cpu:8,memory:'56Gi'},env:[]}]};
 let starts=0,inferences=0,state='Pending',override;
 const fetchImpl=async(url,options)=>{const p=new URL(url).pathname;assert.equal(new URL(url).origin,'https://management.azure.com');if(options.method==='POST'&&p===`${jobResourceId}/start`){starts++;override=JSON.parse(options.body);return Response.json({name:executionName,id:`${jobResourceId}/executions/${executionName}`});}if(p===jobResourceId)return Response.json({id:jobResourceId,properties:{template,configuration:{triggerType:'Manual',replicaRetryLimit:0,replicaTimeout:600,manualTriggerConfig:{parallelism:1,replicaCompletionCount:1}}}});return Response.json({name:executionName,id:`${jobResourceId}/executions/${executionName}`,properties:{status:state,template:override}});};
 const transport=()=>createTranscriptionJobTransport({enabled:true,jobResourceId,imageDigest,containerName:'worker',jobTemplate:template,providerIdentity:provider.identity},{store,fetchImpl,credential:{getToken:async()=>({token:'synthetic'})}});
 const options={production:false,rootDirectory:path.join(root,'attempts'),jobTransport:transport()};
 const attempts=createAudioTranscriptionAttempts(options);
 let reference={...snapshot,id:identity.refId,contentHash:identity.referenceSha256,reviewState:'needs_review'},saves=0;
 const dependencies={provider,jobTransport:options.jobTransport,attempts,inputStore,prepare:async()=>prepared,
   song:async()=>({id:songId,engineeringFixture:true}),plan:async()=>({currentRevision:{id:identity.baseRevisionId}}),
   asset:async()=>({id:snapshot.assetId,sha256:sourceSha,byteCount:originalBytes.length}),linked:async()=>true,readSource:async()=>originalBytes,
   workbench:async()=>({assets:[{asset:{id:snapshot.assetId,channels:1},decodeSampleRateHz:24000,sampleCount:96000}]}),
   repo:{listMusicReferences:async()=>[reference],replaceMusicReferenceAndRebindPlan:async({snapshot:next,supersedesReferenceId,baseRevisionId})=>{
     assert.equal(supersedesReferenceId,reference.id);assert.equal(baseRevisionId,identity.baseRevisionId);saves++;
     reference={...next,id:`66666666-6666-4666-8666-${String(saves).padStart(12,'0')}`,contentHash:hash(next)};return {reference,plan:null};
   }}};
 const url=`/v1/songs/${songId}/audio-transcriptions`;
 const started=await route({method:'POST',pathname:url,body:{requestId,referenceId:reference.id,contentHash:reference.contentHash,baseRevisionId:identity.baseRevisionId}},dependencies);
 assert.equal(started.status,202);assert.equal(started.body.attempt.status,'queued');assert.equal(saves,0);
 const env=Object.fromEntries(override.containers[0].env.map(e=>[e.name,e.value]));const manifestBytes=await store.read(env.TRANSCRIPTION_MANIFEST_NAME);
 const run=()=>runTranscriptionJob({manifestBytes,manifestSha256:env.TRANSCRIPTION_MANIFEST_SHA256,executionName,store,providerFactory:config=>createAudioTranscriptionProvider(config,{fetchImpl:async(url,request)=>{inferences++;assert.equal(url.pathname,'/v1/tasks/run');assert.equal(JSON.parse(request.body).request.audio_base64,prepared.wavBytes.toString('base64'));return Response.json(response(prepared));}})});
 state='Running';assert.equal((await run()).status,'complete');assert.equal((await run()).recovered,true);state='Succeeded';
 const replacement=createAudioTranscriptionAttempts({...options,jobTransport:transport()});assert.equal((await replacement.read(identity)).status,'response_available');
 const saved=(await route({method:'POST',pathname:`${url}/${requestId}/recover`,body:{}},{...dependencies,attempts:replacement})).body.attempt;
 assert.equal(saved.status,'completed');assert.equal(saved.result.rawAbc,abc);assert.equal(saved.result.outcome.import,'parsed');assert.equal(saved.result.evidence,undefined);assert.equal(starts,1);assert.equal(inferences,1);assert.equal(sha(originalBytes),sourceSha);
 assert.equal(JSON.parse(await store.read('transcription-dispatch/admission.json')).owner,null);
 const originalResult=await replacement.read(identity);assert.equal(originalResult.result.evidence.claims.ownerAccepted,false);
 const attach=await route({method:'POST',pathname:`${url}/${requestId}/attach`,body:{baseRevisionId:identity.baseRevisionId,referenceId:reference.id,contentHash:reference.contentHash}},{...dependencies,attempts:replacement});
 assert.equal(attach.status,201);assert.equal(reference.reviewState,'needs_review');assert.equal(reference.transcription.rawAbc,abc);assert.equal(reference.sha256,sourceSha);assert.equal(reference.startSample,0);assert.equal(reference.endSample,96000);
 const confirmed=await route({method:'POST',pathname:`${url}/${requestId}/confirm`,body:{baseRevisionId:identity.baseRevisionId,referenceId:reference.id,contentHash:reference.contentHash,rawAbcSha256:reference.transcription.rawAbcSha256,selectionHash:reference.transcription.selectionHash,humanReviewed:true}},{...dependencies,attempts:replacement});
 assert.equal(confirmed.body.reference.kind,'confirmed_transcription');assert.equal(reference.transcription.claims.humanMusicalReviewRecorded,false);assert.equal(starts,1);assert.equal(inferences,1);
 await replacement.start({identity:originalResult.identity,preparedInput:prepared,dispatchEnabled:false});assert.equal(starts,1);
});
