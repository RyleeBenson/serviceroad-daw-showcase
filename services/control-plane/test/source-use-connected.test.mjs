import test from 'node:test';
import assert from 'node:assert/strict';
import {observeAudioPlan,executeAudioPlan} from '../src/audio-plan-worker.mjs';
import {executeConversationAudioAction,observeConversationAudioAction} from '../src/conversation-audio-api.mjs';
import {sourceFixture,memoryStore,intentValue,hash,clone,id,resolveIntent,sourceStep} from './source-use-fixture.mjs';
import {bindSourceUseDispatch} from '../src/source-use-obligations.mjs';

const depsFor=(f,store)=>({audioPlanStore:store,records:async()=>[f.ownerMessage],getSongPlan:async()=>({currentRevision:f.baseRevision}),getSongPlanPublication:async()=>null});
test('normal UI fresh admission can be observed before source intent without invoking or rewriting anything',async()=>{
 const f=sourceFixture(),store=memoryStore(f.record),before=hash(f.record);
 const state=await observeAudioPlan(f.action,depsFor(f,store));
 assert.equal(state.status,'prepared');assert.equal(store.writes,0);assert.equal(hash(store.value),before);
});
test('real worker calls independent intent before planner and preserves exact completed intent on planner failure',async()=>{
 const f=sourceFixture(),store=memoryStore(f.record),calls=[];
 let finish;const finished=new Promise(resolve=>{finish=resolve;});
 const options={...depsFor(f,store),notifyWorker:async()=>finish(),
  invokeSourceIntent:async request=>{calls.push('intent');await request.beforeDispatch();return {value:intentValue(f.record),evidence:{status:'completed',outcome:'completed',input:clone(request.input),instructions:request.instructions}};},
  invoke:async request=>{calls.push('planner');assert.ok(store.value.sourceUseResolution);assert.equal(request.input.sourceUseObligations.sources[0].requiredUse,'generator_waveform_codes');
   const error=new Error('Synthetic planner deliberately stopped before authoring.');error.code='synthetic_not_dispatched';error.details={evidence:{status:'not_dispatched',outcome:'not_dispatched'}};throw error;}};
 assert.equal((await executeAudioPlan(f.action,options)).status,'running');
 await finished;
 assert.deepEqual(calls,['intent','planner']);assert.equal(store.value.attempts.source_intent.status,'completed');assert.equal(store.value.attempts.planning.status,'not_dispatched');
 assert.equal(store.value.plan,null);assert.equal(hash(store.value.immutable),hash(f.record.immutable));
 const state=await executeAudioPlan(f.action,options);assert.equal(state.status,'blocked');assert.deepEqual(calls,['intent','planner']);
});
test('actual conversation boundary blocks historical ambiguous reinterpretation before any generation or plan write',async()=>{
 let writes=0;
 const action={id:id('old-child'),songId:id('old-song'),baseRevisionId:id('old-base'),kind:'generate_score_recording',reinterpretation:{sourceAssetId:id('old-source')},
  input:{type:'generation',generationId:id('old-generation'),body:{request:{options:{abc:'synthetic notes'}}}}};
 await assert.rejects(executeConversationAudioAction(action,{getGenerationResult:async()=>null,getSongPlan:async()=>{writes++;},createGeneration:async()=>{writes++;}}),{code:'source_use_obligation_required'});
 assert.equal(writes,0);
});
test('actual waveform boundary rejects a changed full source before POST even if envelope hashes are recomputed',async()=>{
 const f=sourceFixture({count:1,message:'Reconstruct this recording.'});resolveIntent(f.record,{relationship:'reconstruction'});
 const step=sourceStep(f.record,'reconstruct_recording');f.record.plan={steps:[step]};f.record.planSha256=hash(f.record.plan);
 const source=f.admission.sourceSelection.sourceUseObligations.sources[0].sourceIdentity;
 const action={id:id('waveform-child'),songId:f.song.id,baseRevisionId:f.baseRevision.id,sourceDocumentSha256:hash(f.baseRevision.document),kind:'reconstruct_recording',
  input:{type:'waveform',body:{mode:'reconstruction',sourceAssetId:source.assetId,sourceSha256:source.sha256,sourceRegion:{startSample:0,endSample:source.endSample-1,sampleRateHz:48000}}}};
 bindSourceUseDispatch({record:f.record,step,action});let posts=0;
 await assert.rejects(executeConversationAudioAction(action,{getSongPlan:async()=>({currentRevision:f.baseRevision}),dispatchWaveformRoute:async request=>{if(request.method==='POST')posts++;return {body:{jobs:[]}};}}),{code:'source_use_dispatch_scope_changed'});
 assert.equal(posts,0);
});
test('retained queued historical action remains observable and execute cannot resubmit it',async()=>{
 const action={id:id('historical-running'),songId:id('historical-song'),kind:'generate_score_recording',reinterpretation:{unchanged:true},input:{type:'generation',generationId:id('historical-generation'),requestSha256:'a'.repeat(64)}};
 const before=hash(action),options={getGenerationResult:async()=>({generation:{songId:action.songId,requestHash:action.input.requestSha256,status:'queued'}}),getJobForGeneration:async()=>({status:'queued'}),createGeneration:async()=>assert.fail('Existing queued job cannot be submitted again')};
 assert.equal((await observeConversationAudioAction(action,options)).status,'queued');
 assert.equal((await executeConversationAudioAction(action,options)).status,'queued');assert.equal(hash(action),before);
});

test('task-bound financial stage settles intent and admits planner under the same original ledger',async()=>{
 const {intentBudgetFixture}=await import('./source-use-budget-fixture.mjs');
 const f=sourceFixture({message:'Develop the complete guitar recording; use the second recording as progression.'}),budget=intentBudgetFixture(f),store=memoryStore(f.record),calls=[];
 let finish;const finished=new Promise(resolve=>{finish=resolve;});
 const options={...depsFor(f,store),...budget.options,aggregateReadParent:async()=>store.value,notifyWorker:async()=>finish(),invokeSourceIntent:async request=>{calls.push('intent');await request.beforeDispatch(budget.observation(request));return {value:intentValue(f.record),evidence:budget.evidence(request)};},invoke:async request=>{calls.push('planner');await request.beforeDispatch(budget.observation(request));const error=new Error('Synthetic confirmed provider terminal.');error.code='composer_failed';error.details={evidence:{status:'failed',outcome:'failed'}};throw error;}};
 await executeAudioPlan(f.action,options);await finished;
 assert.deepEqual(calls,['intent','planner'],JSON.stringify(store.value.error));const rows=Object.values(budget.ledgerStorage.value.reservations);
 assert.equal(rows.length,2);assert.equal(rows.find(row=>row.identity.stage==='source_intent').maximumNanoUsd,291345600);
 assert.equal(rows.find(row=>row.identity.stage==='source_intent').state,'settled');assert.equal(rows.find(row=>row.identity.stage==='planning').state,'dispatched');
 assert.notEqual(store.value.error?.code,'aggregate_budget_paused');
});

test('HTTP Keep of a source-development child validates saved revision before observation and never starts native work',async()=>{
 const {dispatchConversationAudioRoute}=await import('../src/conversation-audio-api.mjs');
 const action={id:id('keep-native-child'),songId:id('keep-native-song'),baseRevisionId:id('keep-native-base'),kind:'source_developed_recording',input:{type:'source_development',body:{}}};
 const repository={getSong:async()=>({id:action.songId}),listConversationAudioRecords:async()=>[{id:id('keep-native-notice'),context:{conversationAudio:true,audioAction:action}}]};
 let accesses=0;
 await assert.rejects(dispatchConversationAudioRoute({method:'POST',pathname:`/v1/songs/${action.songId}/coproducer/actions/${action.id}/keep`,body:{baseRevisionId:id('wrong-base')},identity:{subject:'synthetic-owner'}},repository,{
  sourceDevelopmentPorts:new Proxy({},{get:()=>{accesses++;assert.fail('Keep must not prepare, observe or Start before exact revision validation');}})
 }),{code:'invalid_conversation_audio_keep'});
 assert.equal(accesses,0);
});

test('two independent workers cannot poison an active intent when stale pre-arm financial admission loses',{timeout:5000},async()=>{
 const {intentBudgetFixture}=await import('./source-use-budget-fixture.mjs');
 const w1=await import('../src/audio-plan-worker.mjs?source-intent-cross-process=A'),w2=await import('../src/audio-plan-worker.mjs?source-intent-cross-process=B');
 const latch=()=>{let release;const promise=new Promise(r=>release=r);return{promise,release};};
 const bAuthority=latch(),resumeB=latch(),aDispatched=latch(),resumeA=latch(),doneA=latch(),doneB=latch();
 const f=sourceFixture(),budget=intentBudgetFixture(f),store=memoryStore(f.record);let intentCalls=0,plannerCalls=0,bHeld=false;
 const common={audioPlanStore:store,getSongPlan:async()=>({currentRevision:f.baseRevision}),getSongPlanPublication:async()=>null,...budget.options,aggregateReadParent:async()=>store.value,
  invokeSourceIntent:async request=>{intentCalls++;await request.beforeDispatch(budget.observation(request));aDispatched.release();await resumeA.promise;return{value:intentValue(f.record),evidence:budget.evidence(request)};},
  invoke:async()=>{plannerCalls++;const error=new Error('Synthetic planner deliberately not dispatched');error.details={evidence:{status:'not_dispatched',outcome:'not_dispatched'}};throw error;}};
 const optionsB={...common,records:async()=>{if(!bHeld){bHeld=true;bAuthority.release();await resumeB.promise;}return[f.ownerMessage];},notifyWorker:async()=>doneB.release()};
 const optionsA={...common,records:async()=>[f.ownerMessage],notifyWorker:async()=>doneA.release()};
 await w2.executeAudioPlan(f.action,optionsB);await bAuthority.promise;
 await w1.executeAudioPlan(f.action,optionsA);await aDispatched.promise;
 resumeB.release();await doneB.promise;
 assert.equal(store.value.error,null);assert.equal(intentCalls,1);assert.equal(plannerCalls,0);assert.equal(store.value.attempts.source_intent.status,'dispatched');
 resumeA.release();await doneA.promise;assert.equal(intentCalls,1);assert.equal(plannerCalls,1);assert.ok(store.value.sourceUseResolution);
});
