import test from 'node:test';
import assert from 'node:assert/strict';
import { keepConversationAudioCandidate, conversationAudioKeepIdentity } from '../src/conversation-audio-keep.mjs';
import { resolveContinuationPlacement } from '../src/continuation-placement.mjs';
import { blankSongPlan, validateSongPlanDocument } from '../src/song-plan.mjs';
import { stableUuid as id, sha256Hex, stableJson } from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
function fixture({placed=true,region=false,take=false}={}) {
 const songId=id('continuation-keep-song'),baseRevisionId=id('continuation-keep-base'),actionId=id('continuation-keep-action');
 const source={songId,assetId:id('original'),sha256:'a'.repeat(64),sampleRateHz:44100,sampleCount:88200,startSample:441,endSample:44542,
  regionId:region?id('original-region'):null,takeId:take?id('original-take'):null,role:'source'};
 const track={id:id('original-track'),name:'Retained original',kind:'sample',role:'guitar',muted:false,solo:false,gainDb:-2,pan:.25,locks:[]};
 const clip={id:id('original-clip'),trackId:track.id,source:{assetId:source.assetId,sha256:source.sha256,sampleRateHz:source.sampleRateHz,startSample:source.startSample,endSample:source.endSample,
  ...(take?{takeId:source.takeId}:{}),...(region?{audioRegionId:source.regionId}:{})},timelineStartFrame:12000,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,playbackRate:1,locks:['source']};
 const document=validateSongPlanDocument({...blankSongPlan(),...(placed?{arrangement:{schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,
  grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[track],clips:[clip]}}:{})});
 const revision={id:baseRevisionId,document},placement=resolveContinuationPlacement({songId,revision,source});
 const timelineStartSeconds=placed?placement.timelineStartSeconds:(Math.round(source.endSample*48000/44100)-Math.round(source.startSample*48000/44100))/48000;
 const action={id:actionId,songId,baseRevisionId,sourceDocumentSha256:hash(document),kind:'continue_recording',label:'Forward extension',requestedRole:'continuation',tempoBpm:null,
  timelineStartSeconds,source,continuationPlacement:placement,input:{type:'continuation'}};
 const P=25,N=55,lattice={sampleRateHz:48000,channels:2,startFrame:1920*P,endFrame:1920*N-64,sampleCount:1920*(N-P)-64};
 const metadata=(kind,count)=>({role:'generated_audio',kind,decodedSampleCount:count,decodeEvidence:{decoder:'test-verified-decoder',version:'1',sampleRateHz:48000,channels:2,sampleCount:count}});
 const provenance={source:'yue2_forward_continuation',songId,jobId:id('job'),parentAssetId:source.assetId,sourceTakeId:source.takeId,sourceSha256:source.sha256,
  sourceRegion:{startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz},sourcePlanRevisionId:baseRevisionId};
 const full={id:id('full'),sha256:'b'.repeat(64),sampleRateHz:48000,channels:2,byteCount:44+lattice.endFrame*8,contentType:'audio/wav',metadata:metadata('forward_continuation_full',lattice.endFrame),provenance};
 const suffix={id:id('suffix'),sha256:'c'.repeat(64),sampleRateHz:48000,channels:2,byteCount:44+lattice.sampleCount*8,contentType:'audio/wav',metadata:metadata('forward_continuation_suffix',lattice.sampleCount),
  provenance:{...provenance,derivation:{fullOutputSha256:full.sha256,sourceStartFrame:lattice.startFrame,sourceEndFrame:lattice.endFrame,sampleRateHz:48000,channels:2,operation:'exact-pcm-frame-crop',decoderMapping:'start=1920*P,end=1920*N-64'}}};
 const receipt={id:id('receipt'),sha256:'d'.repeat(64),metadata:{kind:'continuation_generation_receipt'},provenance};
 const original={id:source.assetId,sha256:source.sha256,sampleRateHz:44100,channels:2,byteCount:123456,contentType:'audio/wav',metadata:{role:'source'}};
 const output={assetId:suffix.id,sha256:suffix.sha256,takeIds:[id('suffix-take')],sampleRateHz:48000,decodedSampleCount:lattice.sampleCount,byteCount:suffix.byteCount,channels:2,
  fullOutput:{assetId:full.id,sha256:full.sha256},continuation:{mode:'continue_recording',source:{songId,assetId:source.assetId,sha256:source.sha256,takeId:source.takeId,region:provenance.sourceRegion},
   fullOutputSha256:full.sha256,suffixSha256:suffix.sha256,receiptAssetId:receipt.id,receiptSha256:receipt.sha256,sourcePrefixFrames:P,totalSemanticFrames:N,decoderLattice:lattice,sourcePreserved:true,acousticSeamVerified:false}};
 const assets=new Map([original,full,suffix,receipt].map(a=>[a.id,a]));let saved=null,writes=0,current={songId,currentRevision:revision};
 const sourceRecord={asset:original,role:'source',decodeSampleRateHz:44100,sampleCount:source.sampleCount};
 const deps={getAsset:async assetId=>assets.get(assetId),getSongPlan:async()=>current,getSongPlanPublication:async()=>saved,
  getSongAudioRegionSource:async(song,asset)=>song===songId&&asset===source.assetId?sourceRecord:null,
  getAudioRegion:async()=>({sourceAssetId:source.assetId,startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz}),
  getSongTakeAudioSource:async(song,takeId)=>song!==songId?null:takeId===output.takeIds[0]?{takeId,asset:suffix}:takeId===source.takeId?{takeId,asset:original}:null,
  appendSongPlanRevision:async(request,{publication})=>{writes++;const publishedRevision={id:id('published-keep'),document:request.document};saved={songId,publishedRevision,currentRevision:publishedRevision,
   publication:{...publication,status:'saved',planRevisionId:publishedRevision.id}};current={songId,currentRevision:publishedRevision};return saved;}};
 return {songId,baseRevisionId,actionId,input:{songId,baseRevisionId,actionId,action,output},deps,source,sourceRecord,assets,original,suffix,full,receipt,document,revision,
  get writes(){return writes;},get saved(){return saved;},set current(value){current=value;}};
}
test('placed source keeps only exact suffix at canonical endpoint; original bytes, clip and track remain unchanged',async()=>{
 const f=fixture({region:true,take:true}),before=stableJson(f.document),original=stableJson(f.original);const result=await keepConversationAudioCandidate(f.input,f.deps);
 const a=result.plan.publishedRevision.document.arrangement;assert.equal(f.writes,1);assert.equal(a.clips.length,2);assert.equal(a.tracks.length,2);
 assert.deepEqual(a.clips[0],f.document.arrangement.clips[0]);assert.deepEqual(a.tracks[0],f.document.arrangement.tracks[0]);
 assert.equal(a.clips[1].timelineStartFrame,f.input.action.continuationPlacement.timelineStartFrame);assert.equal(a.clips[1].source.assetId,f.suffix.id);
 assert.equal(a.clips[1].source.endSample,f.input.output.decodedSampleCount);assert.equal(stableJson(f.original),original);assert.equal(stableJson(f.document),before);
 assert.equal(result.sourcePreserved,true);assert.equal(result.acousticSeamVerified,false);assert.equal(result.publication.purpose,'conversation_continuation_keep');
});
test('unplaced source gets exact original-selection companion plus suffix in one additive Undo-able revision',async()=>{
 const f=fixture({placed:false,region:true}),result=await keepConversationAudioCandidate(f.input,f.deps),a=result.plan.publishedRevision.document.arrangement;
 assert.equal(f.writes,1);assert.equal(a.clips.length,2);assert.equal(a.renderSampleRateHz,48000);assert.equal(a.clips[0].source.assetId,f.source.assetId);
 assert.equal(a.clips[0].source.startSample,441);assert.equal(a.clips[0].source.endSample,44542);assert.equal(a.clips[0].source.sampleRateHz,44100);assert.equal(a.clips[0].timelineStartFrame,0);
 assert.equal(a.clips[1].timelineStartFrame,Math.round(44542*48000/44100)-Math.round(441*48000/44100));assert.equal(result.originalClipId,a.clips[0].id);
});
test('receipt retry after Undo is historical observation, with no reads of deleted sources or new write',async()=>{
 const f=fixture({placed:false});await keepConversationAudioCandidate(f.input,f.deps);f.saved.currentRevision=f.revision;
 for(const key of ['getSongPlan','getAsset','getSongAudioRegionSource','getSongTakeAudioSource','getAudioRegion'])f.deps[key]=async()=>{throw Error('historical recovery may not reload mutable sources');};
 const result=await keepConversationAudioCandidate(f.input,f.deps);assert.equal(result.reused,true);assert.equal(result.presentInCurrentRevision,false);assert.equal(f.writes,1);
});
test('historical receipt rejects a missing or changed original companion',async()=>{
 const f=fixture({placed:false});await keepConversationAudioCandidate(f.input,f.deps);f.saved.publishedRevision.document.arrangement.clips.shift();
 await assert.rejects(keepConversationAudioCandidate(f.input,f.deps),e=>e.code==='conversation_audio_keep_integrity_failed');assert.equal(f.writes,1);
});
test('source identity, region, frame extent and Take membership are rechecked before publication',async()=>{
 for(const mutation of [f=>{f.original.sha256='e'.repeat(64);},f=>{f.sourceRecord.sampleCount=500;},f=>{f.deps.getSongAudioRegionSource=async()=>null;},
  f=>{f.deps.getAudioRegion=async()=>({sourceAssetId:f.source.assetId,startSample:0,endSample:44542,sampleRateHz:44100});},f=>{const prior=f.deps.getSongTakeAudioSource;f.deps.getSongTakeAudioSource=async(s,t)=>t===f.source.takeId?null:prior(s,t);}]){
  const f=fixture({region:true,take:true});mutation(f);await assert.rejects(keepConversationAudioCandidate(f.input,f.deps),e=>e.code==='continuation_original_source_changed');assert.equal(f.writes,0);
 }
});
test('suffix crop/full parent/receipt provenance failures never publish a regenerated prefix or mismatched source',async()=>{
 for(const mutation of [f=>{f.suffix.metadata.kind='forward_continuation_full';},f=>{f.suffix.provenance.sourceRegion.startSample=0;},f=>{f.suffix.provenance.derivation.sourceStartFrame++;},
  f=>{f.full.sha256='e'.repeat(64);},f=>{f.receipt.sha256='e'.repeat(64);},f=>{f.receipt.provenance={...f.receipt.provenance,jobId:id('wrong-job')};}]){
  const f=fixture();mutation(f);await assert.rejects(keepConversationAudioCandidate(f.input,f.deps),e=>['continuation_suffix_provenance_changed','continuation_keep_identity_changed'].includes(e.code));assert.equal(f.writes,0);
 }
});
test('exact saved anchor, ambiguity and timeline changes cannot silently rebase Keep',async()=>{
 const f=fixture();f.input.action.timelineStartSeconds+=1;await assert.rejects(keepConversationAudioCandidate(f.input,f.deps),e=>e.code==='continuation_source_placement_changed');assert.equal(f.writes,0);
 const g=fixture();g.current={songId:g.songId,currentRevision:{id:id('new-revision'),document:g.document}};await assert.rejects(keepConversationAudioCandidate(g.input,g.deps),e=>e.code==='stale_plan_revision');assert.equal(g.writes,0);
});
test('publication identity binds original selection, receipt, decoder lattice and saved endpoint proof',()=>{
 const f=fixture(),a=conversationAudioKeepIdentity(f.input);f.input.output.continuation.receiptSha256='e'.repeat(64);assert.notEqual(a.publication.publicationId,conversationAudioKeepIdentity(f.input).publication.publicationId);
 f.input.action.continuationPlacement.timelineStartFrame++;assert.throws(()=>conversationAudioKeepIdentity(f.input),e=>e.code==='continuation_keep_identity_changed');
});
export {fixture as continuationKeepFixture};

import { createPlanAudioState, bindAudioPlanOutput, validatePlanAudioSteps } from '../src/plan-audio-steps.mjs';
import { compileAudioPlanArrangementStep } from '../src/audio-plan-arrangement.mjs';
import { findContinuationPlanSuffixPlacement, findContinuationPlanOriginalPlacement } from '../src/continuation-plan-placement.mjs';
import { sameUuid, sameOptionalUuid, sameUuidMembers } from '../src/uuid-identity.mjs';
import { publishAudioPlanCheckpoint } from '../src/plan-audio-step-publication.mjs';
function planFixture(options={}) {
 const f=fixture(options),parentId=id('continuation-parent'),messageId=id('owner-message');
 if(options.sqlOutput){f.input.output.assetId=f.input.output.assetId.toUpperCase();f.input.output.takeIds=f.input.output.takeIds.map(value=>value.toUpperCase());}
 const body={version:'audio-plan-owner-request-v1',kind:'owner_request_audio_plan',songId:f.songId,actionId:parentId,baseRevisionId:f.baseRevisionId,
  requestMessageId:messageId,threadId:id('thread'),baseDocumentSha256:hash(f.document),requestSha256:hash({}),requestContentSha256:hash({}),sourceContextSha256:hash({}),
  referenceSetSha256:hash([]),executionPolicy:'delegated',requestText:'Continue this recording and place the extension.',requestKey:'continuation-plan-keep-test'};
 const authority={...body,authoritySha256:hash(body)},admission={authority,sourceDocument:f.document,executionPolicy:'delegated'};
 const raw={kind:'continue_recording',label:'Forward extension',plan:['Extend the actual saved recording.'],requestedRole:'continuation',style:'Develop this musical idea',tempoBpm:null,durationSeconds:1,
  sourceAssetId:f.source.assetId,sourceRegionId:f.source.regionId,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null};
 const extend={id:'extend',label:'Extend',purpose:'Forward extension',outputKind:'part',dependsOn:[],source:{kind:'saved_audio',assetId:f.source.assetId,regionId:f.source.regionId,stepId:null},operation:raw,pauseAfter:false,generationPurpose:null};
 const place={id:'place',label:'Place',purpose:'Place the exact extension',outputKind:'part',dependsOn:['extend'],source:{kind:'step_output',assetId:null,regionId:null,stepId:'extend'},pauseAfter:false,generationPurpose:null,
  operation:{kind:'arrange_recording',command:'place',targetClipId:null,targetStepId:null,timelineStartSeconds:f.input.action.timelineStartSeconds,sourceStartSeconds:null,sourceEndSeconds:null,splitOffsetSeconds:null,trackName:'Explicit suffix placement',role:'continuation'}};
 const plan={schemaVersion:3,title:'Continue recording',summary:'Keep original and extension.',steps:[extend,place]},parentAction={id:parentId,songId:f.songId};
 const state=createPlanAudioState({action:parentAction,admission,plan}),bound=bindAudioPlanOutput(f.input.output,{childActionId:f.actionId});
 f.revision.document={...structuredClone(f.document),audioPlan:structuredClone(state)};
 f.input.action.sourceDocumentSha256=hash(f.revision.document);f.input.action.continuationPlacement=resolveContinuationPlacement({songId:f.songId,revision:f.revision,source:f.source});
 state.stepStates[0]={stepId:'extend',status:'draft_saved',output:bound,selection:{selectedBy:'delegated_request',requestMessageId:messageId},acceptance:null};
 const doc={...structuredClone(f.document),audioPlan:state};
 const result=compileAudioPlanArrangementStep({step:place,actionId:parentId,revision:{document:doc},resolvedSource:{assetId:bound.assetId,sha256:bound.sha256,sampleRateHz:bound.sampleRateHz,
  sampleCount:bound.decodedSampleCount,startSample:0,endSample:bound.decodedSampleCount,takeId:bound.takeIds[0],regionId:null,sourceKind:bound.sourceKind}});
 result.document.audioPlan.stepStates[1]={stepId:'place',status:'draft_saved',output:null,selection:null,acceptance:null,arrangementResult:{operationsSha256:hash(result.operations),arrangementSha256:hash(result.document.arrangement),outputBinding:result.outputBinding}};
 result.document.audioPlan=validatePlanAudioSteps(result.document.audioPlan);
 const currentRevision={id:id('plan-arranged-revision'),document:validateSongPlanDocument(result.document)},originalAction=structuredClone(f.input.action),originalOutput=structuredClone(f.input.output);
 f.current={songId:f.songId,currentRevision};f.input.baseRevisionId=currentRevision.id;f.input.actionId=id('plan-keep-action');
 f.input.action={...f.input.action,id:f.input.actionId,baseRevisionId:currentRevision.id,sourceDocumentSha256:hash(currentRevision.document),kind:'audio_plan_keep',
  input:{type:'audio_plan_keep',parentActionId:parentId,stepId:'extend'}};
 f.deps.audioPlanOrigin={originalAction,originalOutput};f.deps.readAudioPlanRevision=async()=>f.revision;
 return {f,parentAction,admission,plan,currentRevision,placedClipId:result.outputBinding.clipId,bound};
}
test('explicit Plan suffix placement is reused by exact operation receipt; Keep writes one unchanged arrangement and no duplicate',async()=>{
 const {f,currentRevision,placedClipId}=planFixture(),before=hash(currentRevision.document.arrangement),result=await keepConversationAudioCandidate(f.input,f.deps);
 assert.equal(result.clipId,placedClipId);assert.equal(f.writes,1);assert.equal(hash(result.plan.publishedRevision.document.arrangement),before);
 assert.equal(result.existingPlanPlacement.sourceStepId,'extend');assert.equal(result.existingPlanPlacement.placementStepId,'place');
 const replay=await keepConversationAudioCandidate(f.input,f.deps);assert.equal(replay.clipId,placedClipId);assert.equal(replay.reused,true);assert.equal(f.writes,1);
});
test('unplaced original plus explicitly arranged suffix adds only exact original companion, never another suffix',async()=>{
 const {f,placedClipId}=planFixture({placed:false}),result=await keepConversationAudioCandidate(f.input,f.deps);
 assert.equal(result.clipId,placedClipId);assert.equal(result.plan.publishedRevision.document.arrangement.clips.length,2);assert.equal(f.writes,1);
});
test('Plan same-asset heuristic, changed operation receipt, moved clip and wrong parent cannot authorize suffix reuse',async()=>{
 for(const mutate of [x=>{x.currentRevision.document.audioPlan.stepStates[1].arrangementResult.operationsSha256='e'.repeat(64);},
  x=>{x.currentRevision.document.arrangement.clips.find(c=>c.id===x.placedClipId).timelineStartFrame++;},
  x=>{x.f.input.action.input.parentActionId=id('other-parent');}]){
  const x=planFixture();mutate(x);x.f.input.action.sourceDocumentSha256=hash(x.currentRevision.document);
  await assert.rejects(keepConversationAudioCandidate(x.f.input,x.f.deps),e=>['continuation_plan_placement_changed','audio_plan_keep_origin_changed'].includes(e.code));assert.equal(x.f.writes,0);
 }
 const x=planFixture(),document=structuredClone(x.currentRevision.document);document.audioPlan.stepStates[1]={stepId:'place',status:'planned',output:null,selection:null,acceptance:null};
 assert.equal(findContinuationPlanSuffixPlacement({document,parentPlanId:x.parentAction.id,stepId:'extend',output:x.f.input.output,timelineStartFrame:Math.round(x.f.input.action.timelineStartSeconds*48000)}),null);
});
test('actual canonical Plan Keep checkpoint accepts exact existing placement receipt without adding a second clip',async()=>{
 const x=planFixture(),result=await keepConversationAudioCandidate(x.f.input,x.f.deps),saved=result.plan;
 const previousTransition={actionId:x.parentAction.id,authoritySha256:x.admission.authority.authoritySha256,publishedRevisionId:x.currentRevision.id,
  publishedDocumentSha256:hash(x.currentRevision.document),clipIds:x.currentRevision.document.arrangement.clips.map(c=>c.id)};
 const keepAuthorization={noticeId:id('keep-notice'),planId:x.parentAction.id,stepId:'extend',baseRevisionId:x.currentRevision.id,sourceDocumentSha256:hash(x.currentRevision.document),outputSha256:hash(x.bound),ownerKey:'authenticated-fixture-owner'};
 const checkpoint=await publishAudioPlanCheckpoint({action:x.parentAction,admission:x.admission,plan:x.plan,expectedRevision:saved.publishedRevision,previousTransition,
  stepUpdate:{stepId:'extend',status:'kept',keepPublication:saved.publication,keepAuthorization}},
  {getSongPlanPublication:async({publication})=>publication.publicationId===saved.publication.publicationId?saved:null,
   appendSongPlanRevision:async(request,{publication})=>{const revision={id:id('kept-plan-checkpoint'),document:request.document};return{publishedRevision:revision,currentRevision:revision,publication:{...publication,status:'saved',planRevisionId:revision.id}};}});
 const state=checkpoint.plan.publishedRevision.document.audioPlan.stepStates[0];assert.equal(state.status,'kept');assert.equal(state.acceptance.clipId,x.placedClipId);
 assert.deepEqual(checkpoint.plan.publishedRevision.document.arrangement,saved.publishedRevision.document.arrangement);
});

test('continuation original selection is rechecked inside the atomic writer with an immutable snapshot',async()=>{
 const f=fixture({region:true,take:true}),append=f.deps.appendSongPlanRevision;let checks=0;
 f.deps.assertMusicalSourceInTransaction=async({songId,source,tx,Sql})=>{checks++;assert.equal(songId,f.songId);assert.equal(source.assetId,f.source.assetId);assert.equal(source.regionId,f.source.regionId);assert.equal(source.takeId,f.source.takeId);assert(Object.isFrozen(source));assert.equal(tx,'locked transaction');assert.equal(Sql,'fixture SQL');};
 f.deps.appendSongPlanRevision=async(request,options)=>{assert.equal(typeof options.beforeWrite,'function');await options.beforeWrite({tx:'locked transaction',Sql:'fixture SQL',currentPlan:await f.deps.getSongPlan()});return append(request,options);};
 await keepConversationAudioCandidate(f.input,f.deps);assert.equal(checks,1);assert.equal(f.writes,1);
 const g=fixture(),write=g.deps.appendSongPlanRevision;g.deps.assertMusicalSourceInTransaction=async()=>{throw Object.assign(Error('Region changed under lock'),{code:'source_changed_under_lock'});};
 g.deps.appendSongPlanRevision=async(request,options)=>{await options.beforeWrite({currentPlan:await g.deps.getSongPlan()});return write(request,options);};
 await assert.rejects(keepConversationAudioCandidate(g.input,g.deps),e=>e.code==='source_changed_under_lock');assert.equal(g.writes,0);
});
test('ordinary generated Keep retains its original publication manifest and has no continuation transaction hook',async()=>{
 const f=fixture(),action=f.input.action;action.kind='generate_recording';delete action.continuationPlacement;delete action.source;delete f.input.output.continuation;delete f.input.output.fullOutput;
 const manifest={schemaVersion:1,action:{id:action.id,kind:action.kind,label:action.label,requestedRole:action.requestedRole,timelineStartSeconds:action.timelineStartSeconds,tempoBpm:action.tempoBpm},source:{assetId:f.input.output.assetId,sha256:f.input.output.sha256,takeIds:f.input.output.takeIds}};
 const expected=conversationAudioKeepIdentity(f.input);assert.equal(expected.publication.candidateManifestHash,hash(manifest));assert.equal(expected.publication.purpose,'conversation_audio_keep');
 const append=f.deps.appendSongPlanRevision;f.deps.appendSongPlanRevision=async(request,options)=>{assert(!Object.hasOwn(options,'beforeWrite'));return append(request,options);};
 const kept=await keepConversationAudioCandidate(f.input,f.deps);assert.equal(kept.clipId,expected.clipId);assert.equal(f.writes,1);
});

function adoptedOriginalFixture({sourceTimeline=4,placeSuffix=true,region=false,take=false}={}) {
 const x=planFixture({placed:false,region,take}),state=x.currentRevision.document.audioPlan,sourceStep=state.plan.steps[0];
 const original={...structuredClone(state.plan.steps[1]),id:'place-original',label:'Place original',purpose:'Explicitly place the original selection',source:structuredClone(sourceStep.source),
  operation:{...structuredClone(state.plan.steps[1].operation),timelineStartSeconds:sourceTimeline,trackName:'Explicit original placement',role:'original'}};
 state.plan.steps.splice(1,0,original);state.stepStates.splice(1,0,{stepId:original.id,status:'planned',output:null,selection:null,acceptance:null});
 const suffixStep=state.plan.steps[2];suffixStep.dependsOn.push(original.id);suffixStep.operation.timelineStartSeconds+=sourceTimeline;
 const oldSuffixId=x.placedClipId,oldSuffix=x.currentRevision.document.arrangement.clips.find(c=>c.id===oldSuffixId);
 x.currentRevision.document.arrangement.clips=x.currentRevision.document.arrangement.clips.filter(c=>c.id!==oldSuffixId);
 x.currentRevision.document.arrangement.tracks=x.currentRevision.document.arrangement.tracks.filter(t=>t.id!==oldSuffix.trackId);
 const s=x.f.source,resolvedSource={assetId:s.assetId,sha256:s.sha256,sampleRateHz:s.sampleRateHz,sampleCount:s.sampleCount,startSample:s.startSample,endSample:s.endSample,takeId:s.takeId,regionId:s.regionId,sourceKind:s.role};
 const placed=compileAudioPlanArrangementStep({step:original,actionId:x.parentAction.id,revision:x.currentRevision,resolvedSource});
 x.currentRevision.document.arrangement=placed.document.arrangement;
 state.stepStates[1]={stepId:original.id,status:'draft_saved',output:null,selection:null,acceptance:null,arrangementResult:{operationsSha256:hash(placed.operations),arrangementSha256:hash(placed.document.arrangement),outputBinding:placed.outputBinding}};
 if(placeSuffix){
  const b=x.bound,suffix=compileAudioPlanArrangementStep({step:suffixStep,actionId:x.parentAction.id,revision:x.currentRevision,resolvedSource:{assetId:b.assetId,sha256:b.sha256,sampleRateHz:b.sampleRateHz,sampleCount:b.decodedSampleCount,startSample:0,endSample:b.decodedSampleCount,takeId:b.takeIds[0],regionId:null,sourceKind:b.sourceKind}});
  x.currentRevision.document.arrangement=suffix.document.arrangement;state.stepStates[2].arrangementResult={operationsSha256:hash(suffix.operations),arrangementSha256:hash(suffix.document.arrangement),outputBinding:suffix.outputBinding};
 }else{state.plan.steps.pop();state.stepStates.pop();}
 state.planSha256=hash(state.plan);x.plan=state.plan;validatePlanAudioSteps(state);
 const originalState=x.f.revision.document.audioPlan;originalState.plan=structuredClone(state.plan);originalState.planSha256=state.planSha256;
 originalState.stepStates=state.plan.steps.map(step=>({stepId:step.id,status:'planned',output:null,selection:null,acceptance:null}));
 x.f.deps.audioPlanOrigin.originalAction.sourceDocumentSha256=hash(x.f.revision.document);
 x.f.deps.audioPlanOrigin.originalAction.continuationPlacement=resolveContinuationPlacement({songId:x.f.songId,revision:x.f.revision,source:x.f.source});
 x.f.input.action.continuationPlacement=structuredClone(x.f.deps.audioPlanOrigin.originalAction.continuationPlacement);
 x.f.input.action.sourceDocumentSha256=hash(x.currentRevision.document);
 return {...x,originalClipId:placed.outputBinding.clipId,sourceTimeline};
}
test('later same-Plan original placement authenticates new endpoint without changing original unplaced action proof',async()=>{
 for(const placeSuffix of [false,true]) {
  const x=adoptedOriginalFixture({placeSuffix}),before=structuredClone(x.currentRevision.document.arrangement),proof=hash(x.f.deps.audioPlanOrigin.originalAction.continuationPlacement);
  const result=await keepConversationAudioCandidate(x.f.input,x.f.deps),a=result.plan.publishedRevision.document.arrangement;
  assert.equal(a.clips.length,2);assert.equal(result.originalClipId,x.originalClipId);assert.equal(result.originalPlanPlacement.placementStepId,'place-original');
  assert.deepEqual(a.clips.find(c=>c.id===x.originalClipId),before.clips.find(c=>c.id===x.originalClipId));
  assert.equal(a.clips.find(c=>c.id===result.clipId).timelineStartFrame,Math.round((x.f.input.action.timelineStartSeconds+x.sourceTimeline)*48000));
  assert.equal(hash(x.f.deps.audioPlanOrigin.originalAction.continuationPlacement),proof);
  const retry=await keepConversationAudioCandidate(x.f.input,x.f.deps);assert.equal(retry.originalClipId,x.originalClipId);assert.equal(retry.reused,true);assert.equal(x.f.writes,1);
 }
});
test('manual original placement or altered original Plan operation cannot be adopted as a new continuation anchor',async()=>{
 for(const mutate of [x=>{x.currentRevision.document.audioPlan.stepStates[1].arrangementResult.operationsSha256='e'.repeat(64);},
  x=>{x.currentRevision.document.arrangement.clips.find(c=>c.id===x.originalClipId).timelineStartFrame++;},
  x=>{const state=x.currentRevision.document.audioPlan;state.plan.steps[1].dependsOn=[];state.planSha256=hash(state.plan);}]) {
  const x=adoptedOriginalFixture({placeSuffix:false});mutate(x);x.f.input.action.sourceDocumentSha256=hash(x.currentRevision.document);
  await assert.rejects(keepConversationAudioCandidate(x.f.input,x.f.deps),e=>['continuation_plan_placement_changed','continuation_source_placement_changed','audio_plan_keep_origin_changed'].includes(e.code));assert.equal(x.f.writes,0);
 }
});

test('direct owner Keep accepts a Plan continuation draft with selection:null, then records owner_choice without a prior Use ritual',async()=>{
 for(const placed of [true,false]) {
  const x=planFixture({placed}),state=x.currentRevision.document.audioPlan,suffix=x.currentRevision.document.arrangement.clips.find(c=>c.id===x.placedClipId);
  x.currentRevision.document.arrangement.clips=x.currentRevision.document.arrangement.clips.filter(c=>c.id!==suffix.id);
  x.currentRevision.document.arrangement.tracks=x.currentRevision.document.arrangement.tracks.filter(t=>t.id!==suffix.trackId);
  state.stepStates[0].selection=null;state.stepStates[1]={stepId:'place',status:'planned',output:null,selection:null,acceptance:null};
  validatePlanAudioSteps(state);x.f.input.action.sourceDocumentSha256=hash(x.currentRevision.document);
  const result=await keepConversationAudioCandidate(x.f.input,x.f.deps),saved=result.plan;
  assert.equal(result.existingPlanPlacement,null);assert.equal(saved.publishedRevision.document.arrangement.clips.length,2);assert.equal(x.f.writes,1);
  const previousTransition={actionId:x.parentAction.id,authoritySha256:x.admission.authority.authoritySha256,publishedRevisionId:x.currentRevision.id,
   publishedDocumentSha256:hash(x.currentRevision.document),clipIds:x.currentRevision.document.arrangement.clips.map(c=>c.id)};
  const keepAuthorization={noticeId:id('direct-keep-notice'),planId:x.parentAction.id,stepId:'extend',baseRevisionId:x.currentRevision.id,
   sourceDocumentSha256:hash(x.currentRevision.document),outputSha256:hash(x.bound),ownerKey:'authenticated-fixture-owner'};
  const checkpoint=await publishAudioPlanCheckpoint({action:x.parentAction,admission:x.admission,plan:x.plan,expectedRevision:saved.publishedRevision,previousTransition,
   stepUpdate:{stepId:'extend',status:'kept',selection:{selectedBy:'owner_choice',requestMessageId:id('direct-keep-message')},keepPublication:saved.publication,keepAuthorization}},
   {getSongPlanPublication:async({publication})=>publication.publicationId===saved.publication.publicationId?saved:null,
    appendSongPlanRevision:async(request,{publication})=>{const revision={id:id('direct-kept-plan-checkpoint'),document:request.document};return{publishedRevision:revision,currentRevision:revision,publication:{...publication,status:'saved',planRevisionId:revision.id}};}});
  const kept=checkpoint.plan.publishedRevision.document.audioPlan.stepStates[0];assert.equal(kept.status,'kept');assert.equal(kept.selection.selectedBy,'owner_choice');
  assert.equal(kept.acceptance.clipId,result.clipId);
  const recovered=await keepConversationAudioCandidate(x.f.input,x.f.deps);assert.equal(recovered.reused,true);assert.equal(x.f.writes,1);
 }
});
test('direct Keep still rejects an invented original placement operation under the same parent identity',async()=>{
 const x=adoptedOriginalFixture({placeSuffix:false}),state=x.currentRevision.document.audioPlan;
 state.stepStates[0].selection=null;state.plan.steps[1].operation.timelineStartSeconds+=2;state.planSha256=hash(state.plan);
 x.f.input.action.sourceDocumentSha256=hash(x.currentRevision.document);
 await assert.rejects(keepConversationAudioCandidate(x.f.input,x.f.deps),e=>e.code==='audio_plan_keep_origin_changed');assert.equal(x.f.writes,0);
});

test('semantic UUID comparisons validate identities, preserve null semantics and never deduplicate Take members',()=>{
 const a=id('uuid-a'),b=id('uuid-b');
 assert(sameUuid(a,a.toUpperCase()));assert(sameUuid(a.toUpperCase(),a));assert(!sameUuid(a,b));
 assert(!sameUuid('invalid','INVALID'));assert(!sameUuid(null,null));
 assert(sameOptionalUuid(null,null));assert(!sameOptionalUuid(undefined,null));assert(!sameOptionalUuid(null,a));
 assert(sameUuidMembers([a,b],[b.toUpperCase(),a.toUpperCase()]));
 for(const pair of [[[a],[a,a]],[[a,a],[a,b]],[[a],[b]],[['invalid'],['INVALID']],[[a],null]])assert(!sameUuidMembers(...pair));
});

test('Plan suffix binding accepts either UUID spelling, retains inputs and rejects different Take identities or metadata',()=>{
 for(const upperBound of [false,true]) {
  const x=planFixture(),document=structuredClone(x.currentRevision.document),output=structuredClone(x.f.input.output);
  document.audioPlan.stepStates[1]={stepId:'place',status:'planned',output:null,selection:null,acceptance:null};
  if(upperBound)document.audioPlan.stepStates[0].output.takeIds=output.takeIds.map(id=>id.toUpperCase());
  else output.takeIds=output.takeIds.map(id=>id.toUpperCase());
  const args={document,parentPlanId:x.parentAction.id,stepId:'extend',output,timelineStartFrame:Math.round(x.f.input.action.timelineStartSeconds*48000)},before=stableJson(args);
  assert.equal(findContinuationPlanSuffixPlacement(args),null);assert.equal(stableJson(args),before);
  for(const mutate of [o=>{o.takeIds=[id('wrong-take')];},o=>{o.takeIds.push(o.takeIds[0]);},o=>{o.takeIds=[];},o=>{o.takeIds=['invalid'];},
   o=>{o.assetId=id('wrong-asset');},o=>{o.sha256='e'.repeat(64);},...['sampleRateHz','decodedSampleCount','byteCount','channels'].map(key=>o=>{o[key]++;})]) {
   const changed=structuredClone(args);mutate(changed.output);
   assert.throws(()=>findContinuationPlanSuffixPlacement(changed),e=>e.code==='continuation_plan_placement_changed');
  }
 }
});

test('mixed-case SQL Take output reuses the exact existing Plan placement and historical receipt without a duplicate',async()=>{
 const x=planFixture({sqlOutput:true}),before=stableJson(x.currentRevision.document.arrangement),output=x.f.input.output;
 x.f.deps.getSongTakeAudioSource=async(song,take)=>sameUuid(song,x.f.songId)&&sameUuid(take,output.takeIds[0])?{takeId:output.takeIds[0],asset:x.f.suffix}:null;
 const result=await keepConversationAudioCandidate(x.f.input,x.f.deps);
 assert.equal(result.clipId,x.placedClipId);assert.equal(stableJson(result.plan.publishedRevision.document.arrangement),before);assert.equal(x.f.writes,1);
 const identity=conversationAudioKeepIdentity(x.f.input),raw=stableJson(x.f.input);
 const retry=await keepConversationAudioCandidate(x.f.input,x.f.deps);
 assert.equal(retry.reused,true);assert.equal(x.f.writes,1);assert.equal(stableJson(x.f.input),raw);
 assert.equal(conversationAudioKeepIdentity(x.f.input).publication.publicationId,identity.publication.publicationId);
});

test('mixed-case continuation source predicates preserve proof bytes and reject changed UUID, range and digest',()=>{
 for(const upperSource of [false,true]) {
  const f=fixture({region:true,take:true});
  if(upperSource)for(const key of ['songId','assetId','takeId','regionId'])f.source[key]=f.source[key].toUpperCase();
  else for(const key of ['songId','assetId','takeId'])f.input.output.continuation.source[key]=f.input.output.continuation.source[key].toUpperCase();
  const before=stableJson(f.input),proof=hash(f.input.action.continuationPlacement);
  conversationAudioKeepIdentity(f.input);assert.equal(stableJson(f.input),before);assert.equal(hash(f.input.action.continuationPlacement),proof);
  for(const mutate of [i=>{i.action.source.assetId=id('wrong-asset');},i=>{i.action.source.takeId=id('wrong-take');},i=>{i.action.source.regionId=id('wrong-region');},
   i=>{i.action.source.takeId=null;},i=>{i.action.source.regionId=null;},i=>{i.action.source.sha256='e'.repeat(64);},i=>{i.action.source.endSample++;},
   i=>{i.output.continuation.source.songId=id('wrong-song');},i=>{i.output.continuation.source.takeId=id('wrong-take');},i=>{i.output.continuation.source.region.startSample++;}]) {
   const changed=structuredClone(f.input);mutate(changed);assert.throws(()=>conversationAudioKeepIdentity(changed),e=>e.code==='continuation_keep_identity_changed');
  }
 }
});

test('case-only source Take provenance verifies while a different or absent Take remains fail-closed',async()=>{
 const f=fixture({region:true,take:true});
 for(const asset of [f.suffix,f.full,f.receipt])asset.provenance.sourceTakeId=asset.provenance.sourceTakeId.toUpperCase();
 const before=stableJson([f.suffix,f.full,f.receipt]),kept=await keepConversationAudioCandidate(f.input,f.deps);
 assert(kept.sourcePreserved);assert.equal(f.writes,1);assert.equal(stableJson([f.suffix,f.full,f.receipt]),before);
 for(const wrong of [null,id('different-source-take'),'invalid']) {
  const g=fixture({region:true,take:true});g.suffix.provenance.sourceTakeId=wrong;
  await assert.rejects(keepConversationAudioCandidate(g.input,g.deps),e=>e.code==='continuation_suffix_provenance_changed');assert.equal(g.writes,0);
 }
});

test('original Plan source region comparison accepts case-only identity but keeps exact operation replay hashes',()=>{
 const x=adoptedOriginalFixture({region:true,take:true,placeSuffix:false}),args={document:x.currentRevision.document,parentPlanId:x.parentAction.id,stepId:'extend',source:x.f.source};
 const before=stableJson(args),original=findContinuationPlanOriginalPlacement(args);assert.equal(original.clip.id,x.originalClipId);
 // Model a Plan descriptor versus retained-source spelling difference. The
 // source and stored operation bytes themselves are left exactly as published.
 const changed=structuredClone(args),state=changed.document.audioPlan;
 state.plan.steps[0].source.regionId=state.plan.steps[0].source.regionId.toUpperCase();
 state.plan.steps[1].source.regionId=state.plan.steps[1].source.regionId.toUpperCase();state.planSha256=hash(state.plan);
 assert.equal(findContinuationPlanOriginalPlacement(changed).clip.id,x.originalClipId);assert.equal(stableJson(args),before);
 for(const mutate of [a=>{a.source.regionId=id('different-region');},a=>{a.source.endSample++;},a=>{a.source.sha256='e'.repeat(64);},
  a=>{a.document.audioPlan.stepStates[1].arrangementResult.operationsSha256='e'.repeat(64);},
  a=>{a.document.arrangement.clips.find(c=>c.id===x.originalClipId).timelineStartFrame++;}]) {
  const bad=structuredClone(args);mutate(bad);assert.throws(()=>findContinuationPlanOriginalPlacement(bad),e=>e.code==='continuation_plan_placement_changed');
 }
});

test('selected predecessor output region matches UUID casing without accepting a different region or endpoint',()=>{
 const x=planFixture({region:true,take:true}),document=structuredClone(x.currentRevision.document),state=document.audioPlan,source=x.f.source;
 const previous=structuredClone(state.plan.steps[0]);previous.id='previous-recording';
 const priorOutput={...structuredClone(x.bound),childActionId:id('prior-child'),assetId:source.assetId,sha256:source.sha256,
  takeIds:[source.takeId],sampleRateHz:source.sampleRateHz,decodedSampleCount:source.sampleCount,byteCount:x.f.original.byteCount,
  region:{id:source.regionId,startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz}};
 const extend=state.plan.steps[0];extend.dependsOn=[previous.id];extend.source={kind:'step_output',assetId:null,regionId:null,stepId:previous.id};
 extend.operation.sourceAssetId=null;extend.operation.sourceRegionId=null;
 state.plan.steps.unshift(previous);state.stepStates.unshift({stepId:previous.id,status:'draft_saved',output:priorOutput,
  selection:structuredClone(state.stepStates[0].selection),acceptance:null});state.planSha256=hash(state.plan);
 validatePlanAudioSteps(state);
 for(const upperBound of [false,true]) {
  const args={document:structuredClone(document),parentPlanId:x.parentAction.id,stepId:'extend',source:structuredClone(source)};
  if(upperBound)args.document.audioPlan.stepStates[0].output.region.id=source.regionId.toUpperCase();else args.source.regionId=source.regionId.toUpperCase();
  const before=stableJson(args);assert.equal(findContinuationPlanOriginalPlacement(args),null);assert.equal(stableJson(args),before);
  for(const mutate of [a=>{a.source.regionId=id('other-region');},a=>{a.source.regionId=null;},a=>{a.source.endSample++;}]) {
   const bad=structuredClone(args);mutate(bad);assert.throws(()=>findContinuationPlanOriginalPlacement(bad),e=>e.code==='continuation_plan_placement_changed');
  }
 }
});
