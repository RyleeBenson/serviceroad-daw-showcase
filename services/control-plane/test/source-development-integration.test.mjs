import test from 'node:test';import assert from 'node:assert/strict';
import {validateAudioPlanProposal,buildAudioPlanAdmission,audioPlanPlanningRequest} from '../src/audio-plan-contract.mjs';
import {advanceAudioPlanSourceDevelopment} from '../src/audio-plan-source-development.mjs';
import {classifyAggregateNativeIdentity} from '../src/aggregate-native-budget.mjs';
import {sourceDevelopmentFixture} from './source-development-fixture.mjs';
import {hash,memoryStore,id,clone,resolveIntent} from './source-use-fixture.mjs';
import {audioPlanAction,executeAudioPlan,observeAudioPlan} from '../src/audio-plan-worker.mjs';
import {publishAudioPlanCheckpoint} from '../src/plan-audio-step-publication.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';
import {HttpError} from '../src/domain.mjs';
function prepared(){const f=sourceDevelopmentFixture();f.record.plan=validateAudioPlanProposal(f.raw,f.options);f.record.planSha256=hash(f.record.plan);f.step=f.record.plan.steps[0];f.record.activeStepId=f.step.id;f.record.steps[f.step.id]={status:'planned'};return f;}
test('real new-operation worker retains independent scope before complete listening and never requests notes',async()=>{
 const f=prepared(),store=memoryStore(f.record);let listening=0,preparation=0;
 await assert.rejects(advanceAudioPlanSourceDevelopment({action:f.action,record:f.record,step:f.step,store,verifyCurrent:async()=>f.baseRevision},{
  advanceAudioPlanSourceListening:async args=>{listening++;const saved=store.value.steps[f.step.id].music.sourceDevelopment;assert.equal(saved.obligationsSha256,f.record.sourceUseResolution.obligations.obligationsSha256);assert.equal(args.step.operation.semanticSourceUses.every(use=>use.transcription==='not_required'),true);throw Object.assign(new Error('Synthetic listening still running.'),{code:'audio_plan_in_progress'});},
  prepareSourceDevelopmentInput:async()=>{preparation++;assert.fail('Cannot prepare generator before actual complete source listening');},
  advanceConversationSourcePreparation:async()=>assert.fail('No primary transcription is permitted'),invoke:async()=>assert.fail('No note authoring is permitted')
 }),{code:'audio_plan_in_progress'});
 assert.equal(listening,1);assert.equal(preparation,0);assert.equal(store.value.steps[f.step.id].music.sourceDevelopment.musicalAcceptance,false);
});
test('native listening classifier accepts only exact V3 operation checkpoint and retains existing source slot bound',()=>{
 const f=prepared(),source=f.step.operation.semanticSourceUses[1].binding.sourceIdentity;
 const identity={songId:f.song.id,attemptId:id('listener'),requestHash:'a'.repeat(64),bindingHash:'b'.repeat(64),originalSha256:source.sha256,analysisContract:{cacheKey:'cache',selection:{asset:{assetId:source.assetId,sha256:source.sha256}}}};
 const binding={full:true},gate={bindingSha256:identity.bindingHash,entries:[{attemptId:identity.attemptId,status:'dispatch_armed',prepared:{requestHash:identity.requestHash,analysisContract:clone(identity.analysisContract)}}],completeSourcePreflight:{binding,bindingSha256:hash(binding),admissionCapacity:{requiredNewRequests:3}}};
 const work={version:'audio-plan-source-development-v1',stepSha256:hash(f.step),obligationsSha256:f.record.sourceUseResolution.obligations.obligationsSha256,sourceIdentities:f.record.sourceUseResolution.obligations.sources.map(use=>use.sourceIdentity)};
 f.record.steps[f.step.id].music={sourceDevelopment:work,sourceDevelopmentSha256:hash(work),sourceListeningGate:gate,sourceListeningGateSha256:hash(gate)};
 const policy={schemaVersion:3,sourceDevelopment:{reviewed:true},sourceListener:{sourceSlots:3,outputSlots:1}};
 assert.equal(classifyAggregateNativeIdentity(f.record,identity,policy).kind,'source');
 assert.throws(()=>classifyAggregateNativeIdentity(f.record,identity,{...policy,schemaVersion:2}),error=>error.details?.aggregateBudget?.reason==='source_development_stage_not_covered');
 assert.throws(()=>classifyAggregateNativeIdentity(f.record,identity,{...policy,sourceListener:{...policy.sourceListener,sourceSlots:2}}),error=>error.details?.aggregateBudget?.reason==='complete_source_allowance_exceeded');
});

test('terminal-only reconciliation survives a stale or blocked Song parent and cannot start prepared work',async()=>{
 const {reconcileAudioPlanSourceDevelopmentTerminal}=await import('../src/audio-plan-source-development.mjs');
 const f=prepared();f.record.error={status:'blocked',code:'stale_plan_revision'};f.record.cancelRequested=true;
 f.record.steps[f.step.id]={action:{id:id('terminal-child'),kind:'source_developed_recording'},music:{sourceDevelopment:{nativeAttempt:{status:'dispatch_armed'}}}};
 const store=memoryStore(f.record);let finalizations=0,mode='failed';
 const options={observeSourceDevelopment:async()=>mode==='failed'?{status:'failed',requiresFinalization:true}:{status:'prepared'},
  startSourceDevelopment:async input=>{assert.equal(input.finalizeOnly,true);finalizations++;return{status:'failed'};},
  getSongPlan:async()=>assert.fail('Terminal reconciliation must not require the current musical root'),prepareSourceDevelopmentInput:async()=>assert.fail('Terminal reconciliation cannot prepare new work')};
 const before=hash(f.record);await reconcileAudioPlanSourceDevelopmentTerminal({action:f.action,record:f.record,store},options);
 assert.equal(finalizations,1);assert.equal(hash(store.value),before);
 mode='prepared';await reconcileAudioPlanSourceDevelopmentTerminal({action:f.action,record:f.record,store},options);assert.equal(finalizations,1);
});

// Publication-recovery unit fixtures: the output is explicitly synthetic and
// already retained. These exercise the real worker and checkpoint compiler,
// not native verification, SQL durability, financial admission or inference.
async function publicationRecoveryFixture(){
 const f=sourceDevelopmentFixture();f.baseRevision.document=blankSongPlan();f.ownerMessage.createdAt='2026-01-01T00:00:00.000Z';
 f.admission=buildAudioPlanAdmission({song:f.song,baseRevision:f.baseRevision,thread:f.thread,message:f.ownerMessage,request:f.request,source:{song:f.song},audioContext:f.audioContext,references:[]});
 const action=audioPlanAction({song:f.song,started:{message:f.ownerMessage,thread:f.thread},request:f.request,admission:f.admission});
 Object.assign(f.record,{version:1,kind:'audio_plan',action,actionSha256:hash(action),createdAt:f.ownerMessage.createdAt});
 Object.assign(f.record.immutable,{admission:f.admission,executionIdentity:{subject:'synthetic-checkpoint-owner'}});f.record.immutableSha256=hash(f.record.immutable);resolveIntent(f.record);
 const planning=audioPlanPlanningRequest(f.record),plan=validateAudioPlanProposal(f.raw,{compile:true,planningRequest:{...planning,schema:planning.responseSchema},admission:f.admission,audioContext:f.audioContext,sourceUseResolution:f.record.sourceUseResolution});
 f.record.plan=plan;f.record.planSha256=hash(plan);const step=plan.steps[0],rows=new Map();let current=clone(f.baseRevision),commits=0,loseAck=false;
 const publicationPorts={
  getSongPlanPublication:async({publication})=>{const found=rows.get(publication.publicationId);return found?{...clone(found),currentRevision:clone(current)}:null;},
  appendSongPlanRevision:async(input,{publication})=>{
   if(input.baseRevisionId!==current.id)return{stale:true};
   const revision={id:id('publication:'+publication.publicationId),parentRevisionId:current.id,document:clone(input.document)};
   const saved={publication:{...clone(publication),status:'saved',planRevisionId:revision.id,documentHash:hash(revision.document)},publishedRevision:revision,currentRevision:revision};
   rows.set(publication.publicationId,clone(saved));current=clone(revision);commits++;
   if(loseAck){loseAck=false;throw new HttpError(503,'song_publication_readback_pending','Synthetic commit succeeded but its ACK was lost.');}
   return clone(saved);
  }
 };
 const publish=input=>publishAudioPlanCheckpoint(input,publicationPorts);
 const initial=await publish({action,admission:f.admission,plan,expectedRevision:f.baseRevision,sourceUseResolution:f.record.sourceUseResolution});
 f.record.checkpoint=initial;f.record.publications=[{publishedRevisionId:initial.publishedRevisionId,transition:clone(initial.transition)}];
 const child={id:id('checkpoint-native-child'),songId:f.song.id,kind:'source_developed_recording',input:{type:'source_development'}};
 const output={childActionId:child.id,assetId:id('synthetic-saved-output'),sha256:hash('synthetic saved audio'),takeIds:[id('synthetic-saved-take')],sampleRateHz:48000,channels:2,decodedSampleCount:48000,byteCount:384044,sourceKind:'generated_audio',resultSha256:hash('synthetic result'),
  sourceDevelopment:{version:'source-development-output-lineage-v1',obligationsSha256:step.operation.sourceUseObligationsSha256,stepSha256:hash(step),generationId:id('synthetic-generation'),nativeExecutionVerified:true,qualification:'experimental_unqualified',nativeWireSha256:hash('synthetic wire'),sourceUseDispatchSha256:hash('synthetic dispatch'),nativeReceiptSha256:hash('synthetic receipt'),receiptAssetId:id('synthetic receipt'),originalsUnchanged:true,separateRecording:true,musicalAcceptance:false}};
 f.record.steps[step.id]={status:'audition_ready',action:child,actionSha256:hash(child),childActionId:child.id,output,outputSha256:hash(output)};
 f.record.phase='generating_step';f.record.activeStepId=step.id;
 const store=memoryStore(f.record),calls={provider:0,native:0,ledger:0},originalSources=hash(f.record.immutable.audioContext);
 const forbidden=kind=>async()=>{calls[kind]++;assert.fail('Retained checkpoint recovery cannot dispatch '+kind);};
 const options={audioPlanStore:store,identity:clone(f.record.immutable.executionIdentity),aggregateBudgetEnv:{},records:async()=>[clone(f.ownerMessage)],getSongPlan:async()=>({currentRevision:clone(current)}),getSongPlanPublication:publicationPorts.getSongPlanPublication,publishAudioPlanCheckpoint:publish,
  invoke:forbidden('provider'),startSourceDevelopment:forbidden('native'),observeSourceDevelopment:forbidden('native'),prepareSourceDevelopmentInput:forbidden('native'),prepareAggregateSourceDevelopment:forbidden('ledger'),settleAggregateSourceDevelopmentTerminal:forbidden('ledger')};
 return {action,step,store,options,publish,get commits(){return commits;},get current(){return clone(current);},loseAck(){loseAck=true;},
  edit(){current={...clone(current),id:id('newer-owner-revision'),parentRevisionId:current.id,document:{...clone(current.document),notes:'A newer owner edit must remain unchanged.'}};return clone(current);},
  unchanged(){assert.equal(hash(store.value.immutable.audioContext),originalSources);assert.deepEqual(calls,{provider:0,native:0,ledger:0});}};
}
let publicationPass=0;
async function publicationWorkerPass(f,extra={}){
 let complete;const done=new Promise(resolve=>complete=resolve),options={...f.options,...extra,audioPlanOutcomeEpoch:id('checkpoint-pass-'+(++publicationPass)),notifyWorker:complete};
 await executeAudioPlan(f.action,options);let timer;
 try{await Promise.race([done,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('Synthetic checkpoint worker did not finish')),5000))]);}finally{clearTimeout(timer);}
 return observeAudioPlan(f.action,options);
}
test('lost checkpoint ACK plus newer owner edit records the stale blocker in the same recovery pass',async()=>{
 const f=await publicationRecoveryFixture();f.loseAck();const lost=await publicationWorkerPass(f);
 assert.equal(lost.error.code,'song_publication_readback_pending');assert.equal(lost.canContinue,true);assert.ok(f.store.value.pendingPublication);assert.equal(f.commits,2);
 const newer=f.edit(),state=await publicationWorkerPass(f,{explicitContinue:true});
 assert.deepEqual(f.current,newer);assert.equal(f.commits,2);assert.ok(f.store.value.pendingPublication);f.unchanged();
 assert.equal(state.status,'blocked');assert.equal(state.error.code,'audio_plan_checkpoint_stale');assert.equal(f.store.value.error.code,'audio_plan_checkpoint_stale');assert.equal(state.canContinue,false);
});
test('checkpoint recovery never replaces a concurrent newer worker error with its own stale blocker',async()=>{
 const f=await publicationRecoveryFixture();f.loseAck();await publicationWorkerPass(f);const newer=f.edit();let concurrent=false;
 const other={status:'blocked',code:'synthetic_newer_worker',message:'A newer exact checkpoint owns this state.',canContinue:false};
 f.options.publishAudioPlanCheckpoint=async input=>{const saved=await f.publish(input);if(saved.currentMatchesCheckpoint===false){concurrent=true;await f.store.update(f.action,value=>{value.error=clone(other);value.newerWorkerEpoch=id('newer-worker');});}return saved;};
 const state=await publicationWorkerPass(f,{explicitContinue:true});assert.equal(concurrent,true);
 assert.deepEqual(f.store.value.error,other);assert.equal(state.error.code,other.code);assert.equal(f.store.value.newerWorkerEpoch,id('newer-worker'));
 assert.deepEqual(f.current,newer);assert.equal(f.commits,2);assert.ok(f.store.value.pendingPublication);f.unchanged();
});
