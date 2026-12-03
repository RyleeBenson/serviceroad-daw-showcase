import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { buildFixture, hash, clone, id, NOW } from './helpers/terminal-listener-fixture.mjs';
import { observeAudioPlan, executeAudioPlan } from '../src/audio-plan-worker.mjs';
import { observeAudioPlanTerminalListenerFailure } from '../src/audio-plan-source-listening.mjs';
import { inspectNativeListenerTerminalFailure } from '../src/audio-perception-native.mjs';
import { dispatchConversationAudioRoute } from '../src/conversation-audio-api.mjs';
import { aggregateBudgetBinding } from '../src/aggregate-stage-budget.mjs';
import { dispatchCoproducerRoute } from '../src/coproducer-api.mjs';

const f=await buildFixture();
const observe=()=>observeAudioPlan(f.action,f.options);
const route=suffix=>dispatchConversationAudioRoute({method:'GET',pathname:`/v1/songs/${f.action.songId}/coproducer/actions${suffix}`},f.repository,f.options);
const proof=extra=>observeAudioPlanTerminalListenerFailure(f.record,{...f.options,verifyAuthority:async()=>true,readRecord:async()=>clone(f.record),...extra});
const seal=e=>{e.payloadSha256=hash(e.payload);};
const addEvent=type=>{const original=f.event('outcome_unknown'),event={...clone(original),eventType:type};event.payload.failure={code:type==='failed'?'perception_timeout':'perception_response_invalid',phase:'timeout',message:'Synthetic contradictory evidence'};if(type==='attachment')event.payload.action='cancel';if(type==='admission')event.payload.admission={schemaVersion:1,origin:'app_native_attempt',requestHash:event.payload.identity.requestHash};seal(event);f.events.set(`${event.runId}/${event.attemptId}/${type}`,event);};

test('real observe and GET list/detail project only terminal native attempt, preserving diagnostics and bytes',async()=>{
  f.reset();const before=hash({record:f.record,events:[...f.events],references:f.references});
  const direct=await observe(),single=(await route(`/${f.action.id}`)).body.action,list=(await route('')).body;
  for(const result of [direct,single,list.actions[0]]){
    assert.equal(result.status,'blocked');assert.equal(result.canContinue,false);assert.equal(result.nativeListenerOutcome,'not_dispatched');
    assert.equal(result.terminalListenerFailure.providerRedispatchAllowed,false);assert.equal(result.terminalListenerFailure.earlierCompletedWorkPreserved,true);
    assert.equal(result.error.code,'audio_plan_listening_outcome_unknown');assert.equal(result.error.message,'Original retained listening error.');
    assert.equal(result.planningDiagnostics.status,'completed');assert.equal(result.planningDiagnostics.usage.totalTokens,125);assert.equal(result.planningDiagnostics.responseId,'outer-planner-retained');
    assert.match(result.blocker,/native audio request was sent/);assert.match(result.blocker,/separate new request/);assert.equal(result.steps[0].status,'blocked');
  }
  assert.deepEqual(list.pendingRequests,[]);assert.equal(hash({record:f.record,events:[...f.events],references:f.references}),before);
  assert.deepEqual(f.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});
});

test('unchanged current frontend treats blocked as settled but never enables old Continue',async()=>{
  f.reset();const file=readFileSync(new URL('../../../apps/web/src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
  const expression=file.match(/\$: songAudioInFlight = ([^;]+);/)[1];
  const inFlight=Function('invalidProposalRevisionInFlight','songAudioUncertain','songAudioActions','continuationOutstanding',`return ${expression}`);
  const projected=(await route('')).body.actions[0];
  assert.equal(inFlight(false,false,[projected],()=>false),false);
  assert.equal(inFlight(false,false,[{...projected,status:'outcome_unknown'}],()=>false),true);
  assert.equal(inFlight(false,true,[projected],()=>false),true);
  assert.equal(inFlight(false,false,[projected],()=>true),true);
  const auditionExpression=file.match(/\$: humanCanAudition = ([\s\S]*?);/)[1];
  const ui={sourceSelectionStatus:'ready',coproducerMessage:'Create a fresh request',durableProposalInFlight:false,outlineRecoveryUncertain:false,outlineRecoveryRefreshing:false,coproducerAction:null,planSaving:false,audioCreateWorking:false,songAudioBusy:false,songAudioInFlight:false,songAudioReadPending:false,songAudioError:null,reviewedPlanDirty:false,reviewedPlanWorking:false,humanArrangementDirty:false,legacyArrangementDirty:false,coproducerUnsavedPlanEdits:false,durableState:'ready',openedSong:{id:f.action.songId},planStatus:'ready',coproducerHistoryState:'ready',planError:null};
  assert.equal(runInNewContext(auditionExpression,ui),true);
  assert.equal(runInNewContext(auditionExpression,{...ui,songAudioInFlight:true}),false);
  assert.match(file,/songAudioAction\.kind === 'audio_plan'\s*\? songAudioAction\.canContinue === true/);
  assert.equal(projected.canContinue,false);assert.equal(projected.terminalListenerFailure.providerRedispatchAllowed,false);
});

test('fresh-key server route reaches request-persistence seam without a second raw-status gate or any send',async()=>{
  f.reset();const list=(await route('')).body;assert.equal(list.actions[0].status,'blocked');let reached=0;
  const boundary=Error('Stop before synthetic request persistence'),{requestKey,...body}=clone(f.record.immutable.request);
  const repository={...f.repository,beginCoproducerRequest:async args=>{await args.beforePersistRequest?.();assert.equal(args.requestKey,'new-independent-owner-request');reached++;throw boundary;}};
  await assert.rejects(dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${f.record.songId}/coproducer/proposals`,body,idempotencyKey:'new-independent-owner-request'},repository,{...f.options,audioPlanStore:{...f.options.audioPlanStore,find:async()=>null},propose:()=>{f.counters.providerPost++;throw Error('No synthetic provider invocation authorized');}}),e=>e===boundary);
  assert.equal(reached,1);assert.deepEqual(f.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});
});

test('same immutable attempt start remains non-replayable and same parent execute cannot advance',async()=>{
  f.reset();const target=f.target(),args=f.startArgs.get(target.attemptId),before=hash([...f.events]);
  const result=await f.engine.start(args);assert.equal(result.status,'outcome_unknown');assert.equal(result.eligibleForAdmission,false);assert.equal(hash([...f.events]),before);
  const parent=await executeAudioPlan(f.action,f.options);assert.equal(parent.canContinue,false);
  assert.deepEqual(f.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});
});
test('validated prior compatible completion may have a different attempt, parent binding and revision',async()=>{
  const cached=await buildFixture({cachedPrefix:true}),first=cached.record.steps.reinterpret.music.sourceListeningGate.entries[0];
  assert.notEqual(first.attemptId,first.attemptIdentity.attemptId);assert.notEqual(first.attemptIdentity.baseRevisionId,cached.revision.id);
  const observed=await observeAudioPlan(cached.action,cached.options);assert.equal(observed.status,'blocked');assert.equal(observed.nativeListenerOutcome,'not_dispatched');
  assert.deepEqual(cached.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});
});
test('live SQL revision metadata and UUID casing do not change immutable checkpoint document binding',async()=>{
  f.reset();const revision={...clone(f.revision),id:f.revision.id.toUpperCase(),createdAt:new Date('2026-10-21T12:00:00Z')};
  const observed=await observeAudioPlan(f.action,{...f.options,getSongPlan:async()=>({currentRevision:revision})});
  assert.equal(observed.status,'blocked');assert.equal(observed.nativeListenerOutcome,'not_dispatched');
});

for(const type of ['admission','raw_response','completed','failed','validation_failed','attachment'])test(`contradictory ${type} never projects a terminal no-send`,async()=>{
  f.reset();addEvent(type);const result=await observe();assert.equal(result.status,'outcome_unknown');assert.equal(result.nativeListenerOutcome,undefined);assert.equal(await proof(),null);
});
for(const type of ['started','outcome_unknown'])test(`missing immutable ${type} is not proof`,async()=>{f.reset();const event=f.event(type);f.events.delete(`${event.runId}/${event.attemptId}/${type}`);assert.equal((await observe()).status,'outcome_unknown');});
for(const type of ['admission','started','outcome_unknown'])for(const payload of [null,false,0,'',[],{}])test(`present malformed ${type} payload ${JSON.stringify(payload)} is never absence`,async()=>{
  f.reset();const event={...clone(f.event('outcome_unknown')),eventType:type,payload};seal(event);f.events.set(`${event.runId}/${event.attemptId}/${type}`,event);
  assert.equal(await proof(),null);await assert.rejects(f.engine.inspectRetainedEvidence({songId:f.record.songId,attemptId:f.target().attemptId,identity:f.target().attemptIdentity}));
});
const envelopeCases={schemaVersion:e=>e.schemaVersion=2,runId:e=>e.runId=id('foreign-song'),attemptId:e=>e.attemptId=id('foreign-attempt'),eventType:e=>e.eventType='failed',payloadSha256:e=>e.payloadSha256='0'.repeat(64)};
for(const [name,mutate]of Object.entries(envelopeCases))test(`immutable envelope rejects ${name} mismatch`,async()=>{f.reset();mutate(f.event('outcome_unknown'));assert.equal((await observe()).status,'outcome_unknown');});
const payloadCases={claimNonce:e=>e.payload.claimNonce=id('wrong-nonce'),inputSha256:e=>e.payload.inputSha256='0'.repeat(64),identity:e=>e.payload.identity.bindingHash='0'.repeat(64),failureCode:e=>e.payload.failure.code='perception_timeout',phase:e=>e.payload.failure.phase='interrupted'};
for(const [name,mutate]of Object.entries(payloadCases))test(`terminal payload rejects ${name} mismatch`,async()=>{f.reset();const e=f.event('outcome_unknown');mutate(e);seal(e);assert.equal((await observe()).status,'outcome_unknown');});

test('runtime classifier rejects fixture, missing, and injected native protocol despite consistently hashed identity',async()=>{
  for(const runtime of [null,hash('injected-fixture'),hash({...f.event('started').payload.identity.analysisContract,evidenceClass:'test_fixture'})]){
    f.reset();for(const type of ['started','outcome_unknown']){const e=f.event(type);e.payload.identity.analysisContract.runtimeSha256=runtime;e.payload.inputSha256=hash(e.payload.identity);seal(e);}
    assert.equal(await inspectNativeListenerTerminalFailure(f.engine,{songId:f.record.songId,attemptId:f.target().attemptId,identity:f.event('started').payload.identity}),null);
  }
});

const parentCases={
  unknownParentState:r=>r.futureWorker={status:'running'},
  unknownHistory:r=>r.attemptHistory.push({status:'outcome_unknown'}),malformedHistory:r=>r.attemptHistory={},missingHistory:r=>delete r.attemptHistory,
  laterPublication:r=>r.publications.push(clone(r.publications[0])),missingPublications:r=>delete r.publications,malformedPublications:r=>r.publications={},
  missingCheckpoint:r=>r.checkpoint=null,noninitialCheckpoint:r=>r.checkpoint.transition.stepId='reinterpret',
  changedCheckpointDigest:r=>r.checkpoint.transition.publishedDocumentSha256='0'.repeat(64),changedCheckpointBase:r=>r.checkpoint.transition.previousRevisionId=id('wrong-base'),
  changedCurrentRevision:r=>r.checkpoint.plan.currentRevision.id=id('wrong-current'),missingCheckpointReceipt:r=>r.checkpoint.plan.publication=null,
  immutableHash:r=>r.immutableSha256='0'.repeat(64),planHash:r=>r.planSha256='0'.repeat(64),actionHash:r=>r.actionSha256='0'.repeat(64),
  actionId:r=>r.id=id('foreign-action'),owner:r=>r.immutable.executionIdentity.subject='different-owner',request:r=>r.immutable.request.message+=' changed',
  gateHash:r=>r.steps.reinterpret.music.sourceListeningGateSha256='0'.repeat(64),sourcesHash:r=>r.steps.reinterpret.music.sourcesSha256='0'.repeat(64),stageHash:r=>r.steps.reinterpret.music.stageSha256='0'.repeat(64),
  gateBinding:r=>{r.steps.reinterpret.music.sourceListeningGate.binding.stepSha256='0'.repeat(64);f.rehash();},
  preparedIdentity:r=>{f.target().prepared.requestHash='0'.repeat(64);f.rehash();},snapshot:r=>{f.target().snapshot.contentHash='0'.repeat(64);f.rehash();},
  unknownSibling:r=>{const s=r.steps.reinterpret.music.sourceListeningGate.entries[2];s.status='observed';s.outcome='outcome_unknown';f.rehash();},
  armedSibling:r=>{r.steps.reinterpret.music.sourceListeningGate.entries[2].status='dispatch_armed';f.rehash();},
  suffixUnknownField:r=>{r.steps.reinterpret.music.sourceListeningGate.entries[2].foreign=true;f.rehash();},
  gateUnknownField:r=>{r.steps.reinterpret.music.sourceListeningGate.foreign=true;f.rehash();},
  targetUnknownField:r=>{f.target().foreign=true;f.rehash();},
  readyContradiction:r=>{r.steps.reinterpret.music.sourceListeningGate.entries[0].outcome='outcome_unknown';f.rehash();},
  savedStatus:r=>r.steps.reinterpret.status='running',
  childAttempt:r=>r.steps.reinterpret.music.attempts.render={status:'armed'},childAction:r=>r.steps.reinterpret.action={id:id('child')},
  childOutput:r=>r.steps.reinterpret.output={id:id('output')},pendingPublication:r=>r.pendingPublication={id:id('publication')},
  pendingKeep:r=>r.pendingKeep={id:id('keep')},newMusicStage:r=>{r.steps.reinterpret.music.stage='authoring';r.steps.reinterpret.music.stageSha256=hash('authoring');},
  anotherLiveStep:r=>r.steps.future={status:'running'},unexpiredMalformedPolicy:r=>r.financialBudget.policy.expiresAt='2099-01-01T00:00:00Z',
  missingPolicy:r=>delete r.financialBudget,expiredInvalidPolicy:r=>{r.financialBudget.policy.maximumUsd=-1;},
  canContinue:r=>r.error.canContinue=true,
};
for(const[name,mutate]of Object.entries(parentCases))test(`parent and entire gate fail closed: ${name}`,async()=>{f.reset();mutate(f.record);assert.equal(await proof(),null);});

test('valid still-live original policy is not replaced by current renewed/expired configuration',async()=>{
  f.reset();const policy=clone(f.record.financialBudget.policy);policy.expiresAt='2099-01-01T00:00:00Z';f.record.financialBudget=aggregateBudgetBinding(f.action,f.record.immutable,{CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)});
  assert.equal(await proof({aggregateBudgetEnv:{CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(f.baseline.record.financialBudget.policy)}}),null);
  f.reset();assert.ok(await proof({aggregateBudgetEnv:{CONTROL_AGGREGATE_STAGE_BUDGET_POLICY_JSON:JSON.stringify(policy)}}));
});
test('expired original alone and missing positive catch never suffice',async()=>{f.reset();const e=f.event('outcome_unknown');f.events.delete(`${e.runId}/${e.attemptId}/outcome_unknown`);assert.equal(await proof(),null);});
test('parent read race or local parent worker prevents projection',async()=>{f.reset();assert.equal(await proof({readRecord:async()=>({...clone(f.record),updatedAt:'changed'})}),null);assert.equal(await proof({isLocallyActive:()=>true}),null);});
test('current source identity change prevents projection',async()=>{f.reset();assert.equal(await proof({getAsset:async assetId=>({...await f.options.getAsset(assetId),sha256:'0'.repeat(64)})}),null);});
test('read errors, incomplete absence, and lack of explicit read-only API fail closed',async()=>{
  const original=f.store.readEventReadOnly;
  try{for(const read of [async()=>{throw Error('permission/service error');},async()=>undefined,undefined]){f.reset();f.store.readEventReadOnly=read;assert.equal((await observe()).status,'outcome_unknown');}}finally{f.store.readEventReadOnly=original;}
});
test('positive catch is read before absence; concurrent admission is detected',async()=>{
  f.reset();const original=f.store.readEventReadOnly,log=[];let admissions=0;
  try{f.store.readEventReadOnly=async q=>{log.push(q.eventType);if(q.attemptId===f.target().attemptId&&q.eventType==='admission'&&++admissions===2)addEvent('admission');return original(q);};assert.equal(await proof(),null);const targetReads=log.slice(log.indexOf('outcome_unknown'));assert.ok(targetReads.indexOf('outcome_unknown')<targetReads.indexOf('admission'));}finally{f.store.readEventReadOnly=original;}
});
test('ready prefix must retain validated completed native evidence',async()=>{f.reset();const e=f.event('completed',0);f.events.delete(`${e.runId}/${e.attemptId}/completed`);assert.equal(await proof(),null);});
test('all observation tests made zero writes, recovery, provider invocation, or audio downloads',()=>{assert.deepEqual(f.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});});
