import test from 'node:test';
import assert from 'node:assert/strict';
import {stableUuid,stableJson,sha256Hex} from '../src/domain.mjs';
import {AUTHOR_TRANSCRIPTION_MODEL,parseAuthorTranscriptionResponse} from '../src/audio-transcription-author-response.mjs';
import {AUTHOR_MULTIWINDOW_PROTOCOL as protocol,WHOLE_SOURCE_TRANSCRIPTION_POLICY as policy,AUTHOR_MULTIWINDOW_MAX_SECONDS as maxSeconds} from '../src/audio-transcription-policy.mjs';
import {musicReferenceAudioTranscriptionIdentity} from '../src/music-reference-transcription.mjs';
import {dispatchAudioTranscriptionRoute} from '../src/audio-transcription-api.mjs';
import {advanceConversationSourcePreparation,readConversationSourceAttachment} from '../src/conversation-source-preparation.mjs';
import {findRetainedAuthorProjectionCandidate} from '../src/audio-transcription-reference-adoption.mjs';
const hash=value=>sha256Hex(stableJson(value)),uuid=seed=>stableUuid(`projection-lifecycle-fixture:${seed}`);
const artifact=(path,value)=>{const bytes=Buffer.from(typeof value==='string'?value:JSON.stringify(value));return {path,bytes:bytes.length,sha256:sha256Hex(bytes),base64:bytes.toString('base64')};};
function fixture(){
 const songId=uuid('song'),assetId=uuid('asset'),refId=uuid('original-ref'),requestId=uuid('original-request'),base=uuid('current-base'),bytes=Buffer.from('synthetic source bytes only; no model or decode invoked');
 const decoded={sampleRateHz:48000,sampleCount:'2880000',channels:2},asset={id:assetId,sha256:sha256Hex(bytes),byteCount:bytes.length,contentType:'audio/wav',channels:2};
 const sourceSnapshot={schemaVersion:1,songId,kind:'audio',assetId,sha256:asset.sha256,byteCount:bytes.length,contentType:'audio/wav',startSample:0,endSample:2880000,sampleRateHz:48000,sampleCount:2880000,
  audioRegionId:null,intendedRole:'musical material',observations:'',reviewState:'needs_review',provenance:{conversationSourcePreparation:{preparationId:uuid('old-preparation')}}};
 const source={...sourceSnapshot,id:refId,contentHash:hash(sourceSnapshot)},provider={configured:true,identity:{protocol,kind:'sheetsage2_original_author',configured:{modelRepository:AUTHOR_TRANSCRIPTION_MODEL.repository,modelRevision:AUTHOR_TRANSCRIPTION_MODEL.revision,modelSha256:AUTHOR_TRANSCRIPTION_MODEL.sha256}}};
 const preparation={schemaVersion:1,...musicReferenceAudioTranscriptionIdentity({snapshot:source,originalBytes:bytes,decodedSource:decoded}),sourcePreparationPolicy:policy,
  prepared:{sha256:'a'.repeat(64),bytes:2880044,sampleCount:'1440000',sampleRateHz:24000,channels:1,format:'wav-pcm-s16le'},losses:[]};
 const rows=[{step:468,time:56.91,pitch:69,duration:16,end:58.84},{step:482,time:58.595,pitch:74,duration:4,end:59.08}];
 const events=rows.map(row=>({time:row.time,window_index:0,window_start:0,source_subbeat:row.step,global_subbeat:row.step,values:{melody:[{pitch:row.pitch,track:1,duration_steps:row.duration,end_time:row.end}]}}));
 const plan={start:0,end:60,accept_start:0,accept_end:60,prefix_end:0,generation_stop:null};
 const window={window_index:0,...plan,prefix_token_ids:null,prefix_tokens:0,global_subbeat_base:0,tokens:[1,2],events:2,accepted_events:2,accepted_event_data:events,
  raw_decoded:{events:rows.map(row=>({subbeat:row.step,values:{melody:[{pitch:row.pitch,track:1,duration_steps:row.duration}]}}))}};
 const summary={duration_seconds:60,dtype:'fp32',preset:'default',window_seconds:300,overlap_seconds:200,lookahead_seconds:100,events:2,melody_notes:2,vocal_notes:0,instrumental_notes:2,
  windows:[{window_index:0,...plan,tokens:2,events:2,accepted_events:2,prefix_tokens:0}],abc_error:null};
 const preparedWav={...preparation.prepared,durationSeconds:60,selectionSeconds:[0,60]},originalAbc='X:1\nM:4/4\nL:1/4\nK:C\nC4|\n';
 const envelope={schemaVersion:1,protocol,preparedWav,model:{...AUTHOR_TRANSCRIPTION_MODEL,codeRevision:AUTHOR_TRANSCRIPTION_MODEL.revision,dtype:'fp32'},limits:{scope:'native-overlapping-full-selection',productLimit:false,maximumSeconds:maxSeconds,maximumSamples:maxSeconds*24000},
  inference:{outcome:'complete',mode:'author',inputBinding:'exact-prepared-wav',tokenSaturated:false},notation:{status:'failed',originalAbc,candidateAbc:null,originalError:null,recoveryError:'UNSUPPORTED_NOTATION_LOSS'},
  lossReport:{losses:[],failure:{code:'UNSUPPORTED_NOTATION_LOSS'},sourceSelectionSeconds:[0,60],projectionExtentSeconds:null,notationLeadingQuarterNotes:'0',sourceSelectedNotes:2,projectedSoundingNotes:0,noteMappingVerified:false,perNote:[]},
  artifacts:[artifact('native/score.abc',originalAbc),artifact('native/events.json',{events}),artifact('native/tokens.json',[window]),artifact('native/result.json',summary),
   artifact('native/original/events.json',{events}),artifact('native/original/tokens.json',[window]),artifact('native/original/result.json',summary),
   artifact('native/multiwindow-checkpoint.json',{schemaVersion:1,sourcePreparationPolicy:policy,inferenceComplete:true,windowSeconds:300,overlapSeconds:200,lookaheadSeconds:100,preparedWav,plan:[plan],exportCompleted:true})],
  qualification:{originalPassed:false,productionQualified:false,ownerAccepted:false}};
 const body=Buffer.from(JSON.stringify(envelope)),rawResponse={protocol,complete:true,status:200,bytes:body.length,bodySha256:sha256Hex(body),bodyBase64:body.toString('base64')};
 const result=parseAuthorTranscriptionResponse(rawResponse,{identity:provider.identity,preparedInput:{receipt:preparation}});
 const identity={songId,requestId,refId,referenceSha256:source.contentHash,baseRevisionId:uuid('old-base'),sourceSha256:asset.sha256,selection:preparation.selection,decodedAudio:preparation.decodedSource,providerConfigSha256:hash(provider.identity),
  options:{sourcePreparationPolicy:policy,transport:'azure-containerapps-job-blob-v1',protocol,providerIdentity:provider.identity,preparation,inputReceiptSha256:hash(preparation)}};
 const attempt={status:'completed',identity,result,rawResponse,hasRawResponse:true,slotReconciled:true,slotReleased:true,execution:{terminalVerified:true,status:'Succeeded'}};
 return {songId,assetId,refId,requestId,base,bytes,asset,decoded,source,provider,attempt,originalAbc};
}

test('fresh exact-source lookup adopts additive CPU reference, preserves a different selected context, and reads lost ACK without GPU',async()=>{
 const f=fixture(),before=hash(f.attempt),selectedId=uuid('different-selected-context');
 const selectedSnapshot={...structuredClone(f.source)};delete selectedSnapshot.id;delete selectedSnapshot.contentHash;selectedSnapshot.provenance={};
 let refs=[f.source,{...selectedSnapshot,id:selectedId,contentHash:hash(selectedSnapshot)}],savedState=null,starts=0,writes=0,lists=0,loseAck=true;
 const retained=new Map(),plan={songId:f.songId,currentRevision:{id:f.base,document:{}}},workbench={assets:[{role:'source',asset:f.asset,decodeSampleRateHz:48000,sampleCount:2880000}],regions:[]};
 const apiDeps={song:async()=>({id:f.songId,projectId:uuid('project')}),plan:async()=>plan,asset:async()=>f.asset,linked:async()=>true,workbench:async()=>workbench,readSource:async()=>f.bytes,provider:f.provider,
  attempts:{list:async({cursor})=>{lists++;return cursor?{attempts:[f.attempt],cursor:null}:{attempts:[],cursor:'second-page'};},read:async({requestId})=>{assert.equal(requestId,f.requestId);return f.attempt;},start:async()=>{starts++;throw Error('GPU forbidden');}},
  referenceProjectionStore:{readCompleted:async({attemptId})=>retained.get(attemptId)??null,append:async({attemptId,payload})=>{assert.ok(!retained.has(attemptId));retained.set(attemptId,structuredClone(payload));}},
  repo:{listMusicReferences:async()=>refs,replaceMusicReferenceAndRebindPlan:async()=>{throw Error('replacement forbidden');},saveRetainedTranscriptionReference:async args=>{
   assert.equal(args.baseRevisionId,f.base);assert.equal(args.sourceReferenceId,f.refId);assert.equal(args.expectedReferenceContentHash,f.source.contentHash);
   const reference={...args.snapshot,id:args.referenceId,contentHash:hash(args.snapshot)};assert.ok(!refs.some(item=>item.id===reference.id));refs.push(reference);writes++;return {reference};
  }}};
 const dispatch=async input=>{const result=await dispatchAudioTranscriptionRoute(input,apiDeps);if(loseAck&&input.method==='POST'&&input.pathname.endsWith('/project-reference')){loseAck=false;throw Error('simulated response loss after committed additive save');}return result;};
 const deps={getSongPlan:async()=>plan,listAudioWorkbench:async()=>workbench,listMusicReferences:async()=>refs,createConfiguredAudioTranscriptionRuntime:async()=>({provider:f.provider,preparationLimits:{maxDurationSeconds:maxSeconds}}),dispatchAudioTranscriptionRoute:dispatch,persistState:async state=>{savedState=structuredClone(state);}};
 const input={songId:f.songId,actionId:uuid('fresh-action'),baseRevisionId:f.base,sourceAssetId:f.assetId,contextReferenceId:selectedId,expectedSourceSha256:f.asset.sha256,sourcePreparationPolicy:policy};
 await assert.rejects(()=>advanceConversationSourcePreparation(input,deps),/simulated response loss/);
 assert.notEqual(savedState.requestId,f.requestId);assert.equal(savedState.retainedProjection.originalRequestId,f.requestId);assert.equal(writes,1);assert.equal(retained.size,1);assert.equal(lists,2);
 const ready=await readConversationSourceAttachment({...input,state:savedState},deps);
 assert.equal(ready.status,'ready');assert.equal(ready.revisionTransition,null);assert.equal(ready.transcriptionRequestId,f.requestId);
 assert.equal(refs.length,3);assert.equal(refs[0].contentHash,f.source.contentHash);assert.equal(refs[1].id,selectedId);assert.equal(plan.currentRevision.id,f.base);
 assert.equal(ready.reference.transcription.rawAbc,f.originalAbc);assert.equal(ready.reference.transcription.evidence.outcome.notation,'failed');assert.equal(ready.reference.transcription.claims.humanMusicalReviewRecorded,false);
 assert.equal(ready.reference.transcription.importStatus,'parsed');assert.equal(hash(f.attempt),before);
 const replay=await dispatch({method:'POST',pathname:`/v1/songs/${f.songId}/audio-transcriptions/${f.requestId}/project-reference`,body:{baseRevisionId:f.base,referenceId:f.refId,contentHash:f.source.contentHash,sourcePreparationPolicy:policy}});
 assert.equal(replay.status,200);assert.equal(writes,1);assert.equal(retained.size,1);assert.equal(starts,0);
 const duplicate={...f.attempt,identity:{...f.attempt.identity,requestId:uuid('second-original-request')}};
 await assert.rejects(()=>findRetainedAuthorProjectionCandidate({songId:f.songId,source:{assetId:f.assetId,sha256:f.asset.sha256,startSample:0,endSample:2880000,sampleRateHz:48000},references:[f.source,refs[1]],decodedAudio:f.decoded,providerIdentity:f.provider.identity,contextReferenceId:selectedId,
  dispatch:async request=>request.pathname.endsWith('/audio-transcriptions')?{body:{attempts:[f.attempt,duplicate],cursor:null}}:{body:{attempt:request.pathname.endsWith(f.requestId)?f.attempt:duplicate}}}),error=>error.code==='conversation_transcription_ambiguous');
 assert.equal(starts,0);
});
