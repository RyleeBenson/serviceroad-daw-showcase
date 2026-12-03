import test from 'node:test';import assert from 'node:assert/strict';
import {observeConversationAudioAction,executeConversationAudioAction} from '../src/conversation-audio-api.mjs';
import {resolveContinuationPlacement} from '../src/continuation-placement.mjs';
import {stableUuid,sha256Hex,stableJson} from '../src/domain.mjs';
const id=stableUuid,hash=x=>sha256Hex(stableJson(x));
function fixture(){const document={},songId=id('ca-song'),baseRevisionId=id('ca-revision');
 const action={id:id('ca-action'),songId,baseRevisionId,kind:'continue_recording',label:'Extension',requestedRole:'continuation',sourceDocumentSha256:hash(document),timelineStartSeconds:2,status:'prepared',input:{type:'continuation',preparation:true,idempotencyKey:'continuation-api-key',sourceAssetId:id('ca-source'),expectedSourceSha256:'a'.repeat(64),raw:{durationSeconds:10}}};
 action.source={songId,assetId:action.input.sourceAssetId,sha256:'a'.repeat(64),startSample:0,endSample:96000,sampleRateHz:48000,regionId:null};
 action.continuationPlacement=resolveContinuationPlacement({songId,revision:{id:baseRevisionId,document},source:action.source});
 const counters={prepare:0,post:0,read:0};const deps={identity:{subject:'owner'},getSongPlan:async()=>({songId,currentRevision:{id:baseRevisionId,document}}),getSongPlanPublication:async()=>null,
 readConversationContinuationPreparation:async()=>({status:'prepared',stage:'source_preparation',canContinue:true}),startConversationContinuationPreparation:async()=>{counters.prepare++;return{status:'running',stage:'transcribing'};},
 dispatchContinuationRoute:async({method,pathname})=>{if(method==='POST')counters.post++;counters.read++;return{body:pathname.endsWith('capabilities')?{enabled:false,reason:'Continuation artifact unqualified'}:{jobs:[]}};}};
 return{action,deps,counters};}
test('read-only initial observation does not start preparation or native dispatch',async()=>{const f=fixture();const value=await observeConversationAudioAction(f.action,f.deps);assert.equal(value.status,'prepared');assert.equal(f.counters.prepare,0);assert.equal(f.counters.post,0);});
test('unqualified continuation stops before spending on a new source transcription',async()=>{const f=fixture();const value=await executeConversationAudioAction(f.action,f.deps);assert.equal(value.error.code,'continuation_unavailable');assert.equal(f.counters.prepare,0);assert.equal(f.counters.post,0);assert.equal(value.sourcePreparationDispatched,false);});
test('qualified continuation advances source preparation once, no GPU admission before ready',async()=>{const f=fixture();f.deps.dispatchContinuationRoute=async()=>({body:{enabled:true,jobs:[]}});const value=await executeConversationAudioAction(f.action,f.deps);assert.equal(value.status,'running');assert.equal(f.counters.prepare,1);assert.equal(f.counters.post,0);});
test('saved source evidence transition remains explicit and never starts continuation',async()=>{const f=fixture();f.deps.readConversationContinuationPreparation=async()=>({status:'blocked',stage:'source_evidence_saved',canContinue:false,revisionTransition:{purpose:'source_transcription_attachment'}});const value=await executeConversationAudioAction(f.action,f.deps);assert.equal(value.stage,'source_evidence_saved');assert.equal(f.counters.prepare,0);assert.equal(f.counters.post,0);});
test('stale Song stops before preparation and dispatch',async()=>{const f=fixture();f.deps.getSongPlan=async()=>({currentRevision:{id:id('changed'),document:{}}});await assert.rejects(executeConversationAudioAction(f.action,f.deps),e=>e.code==='stale_plan_revision');assert.equal(f.counters.prepare,0);assert.equal(f.counters.post,0);});
test('completed continuation exposes suffix primary and full output separately without new call',async()=>{const f=fixture(),suffixId=id('suffix-generation'),fullId=id('full-generation'),assetId=id('suffix-asset');
 const effective={...f.action,input:{...f.action.input,preparation:false,body:{mode:'continue_recording'}}};effective.contentSha256=hash(effective);
 f.deps.readConversationContinuationPreparation=async()=>({status:'prepared',compiledAction:effective});
 f.deps.dispatchContinuationRoute=async({method})=>{assert.equal(method,'GET');return{body:{jobs:[{id:id('continuation-job'),status:'completed',output:{generationId:suffixId,fullOutput:{generationId:fullId,assetId:id('full-asset'),sha256:'c'.repeat(64)},continuation:{mode:'continue_recording',sourcePreserved:true,suffixSha256:'b'.repeat(64),fullOutputSha256:'c'.repeat(64),receiptAssetId:id('receipt-asset'),receiptSha256:'e'.repeat(64),source:{songId:f.action.songId,assetId:f.action.source.assetId,sha256:'a'.repeat(64),takeId:null,region:{startSample:0,endSample:96000,sampleRateHz:48000}},sourcePrefixFrames:50,totalSemanticFrames:300,decoderLattice:{startFrame:96000,endFrame:575936,sampleRateHz:48000,channels:2}}}}]}};};
 f.deps.getGenerationResult=async value=>{assert.equal(value,suffixId);return{generation:{id:suffixId,songId:f.action.songId,status:'succeeded'},takes:[{id:id('suffix-take'),audio:{id:assetId,sha256:'b'.repeat(64),decodedSampleCount:479936,sampleRateHz:48000,byteCount:3839532,channels:2}}]};};
 const value=await executeConversationAudioAction(f.action,f.deps);assert.equal(value.status,'succeeded');assert.equal(value.output.assetId,assetId);assert.equal(value.output.fullOutput.generationId,fullId);assert.equal(f.counters.prepare,0);assert.equal(f.counters.post,0);
});
test('direct saved source-attachment recovery runs before stale check and verifies effective revision',async()=>{
 const f=fixture(),revision=id('source-attached-revision'),document={sourceEvidence:'attached'};let ready=false;
 const effective={...f.action,baseRevisionId:revision,sourceDocumentSha256:hash(document),input:{...f.action.input,preparation:false,body:{mode:'continue_recording'}}};effective.contentSha256=hash(effective);
 f.deps.getSongPlan=async()=>({currentRevision:{id:revision,document}});
 f.deps.readConversationContinuationPreparation=async()=>ready?{status:'prepared',compiledAction:effective}:{status:'blocked',stage:'source_evidence_saved',canContinue:true};
 f.deps.startConversationContinuationPreparation=async(_,opts)=>{assert.equal(opts.sourceAttachmentRecoveryOnly,true);ready=true;f.counters.prepare++;return{status:'prepared',compiledAction:effective};};
 await executeConversationAudioAction(f.action,f.deps);assert.equal(f.counters.prepare,1);assert.equal(f.counters.post,1);
});
test('a mismatched prepared action is refused before result observation or dispatch',async()=>{
 const f=fixture();const changed={...f.action,id:id('wrong-action'),input:{...f.action.input,preparation:false}};changed.contentSha256=hash(changed);
 f.deps.readConversationContinuationPreparation=async()=>({compiledAction:changed});
 await assert.rejects(executeConversationAudioAction(f.action,f.deps),e=>e.code==='continuation_action_changed');assert.equal(f.counters.read,0);assert.equal(f.counters.post,0);
});
