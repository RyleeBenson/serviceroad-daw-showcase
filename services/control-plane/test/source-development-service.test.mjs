import test from 'node:test';import assert from 'node:assert/strict';
import {wireFixture} from './source-development-wire-fixture.mjs';
import {memoryStore,hash,clone,id} from './source-use-fixture.mjs';
import {bindSourceUseDispatch} from '../src/source-use-obligations.mjs';
import {assembleSourceDevelopmentRequest,observeSourceDevelopment,startSourceDevelopment} from '../src/source-development-service.mjs';
import {retainSourceDevelopmentResult} from '../src/source-development-result.mjs';
import {sourceDevelopmentBlobPaths,sdHash} from '../src/source-development-runtime.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {retainSourceDevelopmentObservation} from '../src/source-development-observation-index.mjs';
import {reconcileSourceDevelopmentObservations} from '../src/source-development-reconciliation.mjs';
function fixture(){
 const f=wireFixture(),wire=assembleSourceDevelopmentRequest(f.action),work={version:'audio-plan-source-development-v1',stepSha256:hash(f.step),obligationsSha256:f.step.operation.sourceUseObligationsSha256,sourceIdentities:f.record.sourceUseResolution.obligations.sources.map(x=>x.sourceIdentity),...wire,controls:{progressionMap:{fixture:'never read for failed result'}},nativeAttempt:{attemptId:f.attemptId,jobId:f.jobId,status:'prepared'}};
 f.record.steps[f.step.id]={action:f.action,actionSha256:hash(f.action),music:{sourceDevelopment:work,sourceDevelopmentSha256:hash(work)}};
 const parentAction=f.record.action,store=memoryStore(f.record);store.find=async()=>store.value;
 const blobs=new Map(),paths=sourceDevelopmentBlobPaths(f.jobId),financial={retained:'actual test reservation checkpoint'};blobs.set(paths.request+'financial-reservation.json',Buffer.from(JSON.stringify(financial)));
 const admissionBytes=Buffer.from('{}'),admissionSha256=sha256Hex(admissionBytes),failure={schemaVersion:'serviceroad.source-developed.failure.v1',binding:{jobId:f.jobId,requestSha256:wire.nativeRequestSha256,admissionSha256},error:'SYNTHETIC failure after durable encoding',encodingCheckpoint:{retained:true}};
 const resource='/subscriptions/'+id('sub')+'/resourceGroups/test/providers/Microsoft.App/jobs/sr-waveform-probe-t4',terminalEvidence={jobResourceId:resource,status:'Failed',executionName:'run-1',executionId:resource+'/executions/run-1',nativeWireSha256:wire.nativeRequestSha256,runtimeTemplateSha256:wire.nativeRequest.runtime.templateSha256,armReadbackSha256:'a'.repeat(64),startTime:'2026-10-25T00:00:00Z',endTime:'2026-10-25T00:02:00Z'};
 let starts=0,settles=0,reconciles=0,writes=0,mode='failed';
 const ports={enabled:true,runtime:{jobResourceId:resource,runtimeBinding:wire.nativeRequest.runtime},store:{read:async(name)=>blobs.get(name)??null,create:async(name,bytes)=>{writes++;blobs.set(name,bytes);return true;}},transport:{observe:async()=>mode==='prepared'?{status:'prepared'}:{status:'failed',armed:{jobId:f.jobId,nativeWireSha256:wire.nativeRequestSha256,admissionSha256},admission:{fixture:true},admissionBytes,failureBytes:Buffer.from(JSON.stringify(failure)),terminalEvidence},start:async()=>{starts++;throw Error('MUST NOT REPEAT START');},preflightSlot:async()=>{throw Error('MUST NOT REACQUIRE');},reconcileGpuSlot:async()=>{reconciles++;return{ownAttemptReleased:true};}},resultDependencies:{}};
 const options={audioPlanStore:store,sourceDevelopmentPorts:ports,settleAggregateSourceDevelopmentTerminal:async input=>{settles++;assert.deepEqual(input.financialReceipt,financial);assert.equal(input.evidence.nativeWireSha256,terminalEvidence.nativeWireSha256);return {allowed:true,reservation:{reservationId:'test-reservation',state:'settled',settledNanoUsd:100,settlementEvidenceSha256:'b'.repeat(64)}};}};
 return {...f,wire,work,terminalEvidence,parentAction,paths,store,blobs,ports,options,input:{action:f.action,parentAction,stepId:f.step.id},get starts(){return starts;},get settles(){return settles;},get reconciles(){return reconciles;},get writes(){return writes;},prepared(){mode='prepared';}};
}
test('read-only failed terminal observation leaves ledger, shared slot and parent untouched',async()=>{const f=fixture(),state=await observeSourceDevelopment(f.input,f.options);assert.equal(state.status,'failed');assert.equal(state.requiresFinalization,true);assert.equal(f.settles,0);assert.equal(f.reconciles,0);assert.equal(f.writes,0);assert.equal(f.store.writes,0);assert.equal(f.starts,0);});
test('active finalize-only recovery after restart settles exact failed terminal and releases slot without Start',async()=>{const f=fixture(),state=await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);assert.equal(state.status,'failed');assert.equal(f.settles,1);assert.equal(f.reconciles,1);assert.equal(f.starts,0);assert.equal(f.writes,1);});
test('finalize-only cannot dispatch if observed state changes to prepared',async()=>{const f=fixture();f.prepared();await assert.rejects(startSourceDevelopment({...f.input,finalizeOnly:true},f.options),{code:'source_development_finalization_only'});assert.equal(f.starts,0);assert.equal(f.settles,0);});
test('generic child observation resolves only its durable parent and rejects different authenticated owner',async()=>{const f=fixture();assert.equal((await observeSourceDevelopment({action:f.action},f.options)).status,'failed');await assert.rejects(observeSourceDevelopment({action:f.action},{...f.options,identity:{subject:'different-owner'}}),/Authenticated owner/);const altered=clone(f.action);altered.input.body.style='replace source authority';await assert.rejects(observeSourceDevelopment({action:altered},f.options),/saved exact parent/);});
test('saved imported-result restart reads exact audio/Take/receipt without ledger or transport writes',async()=>{const f=fixture(),audioId=id('new-output'),receiptId=id('receipt'),generationId=id('generation'),takeId=id('take'),audioSha='1'.repeat(64),receiptSha='2'.repeat(64),state={status:'succeeded',output:{assetId:audioId,receiptAssetId:receiptId,generationId,takeIds:[takeId],sha256:audioSha,receiptSha256:receiptSha,byteCount:100},sourceDevelopmentReceipt:{version:'source-development-runtime-receipt-v1',nativeExecutionVerified:true,musicalAcceptance:false,nativeReceiptSha256:receiptSha,nativeWireSha256:f.wire.nativeRequestSha256,sourceUseDispatchSha256:f.wire.sourceUseDispatchSha256}},body={version:'source-development-import-v1',parentActionId:f.record.id,childActionId:f.action.id,stepId:f.step.id,nativeWireSha256:f.wire.nativeRequestSha256,state};
 f.blobs.set(f.paths.request+'imported-result.json',Buffer.from(JSON.stringify({...body,sha256:hash(body)})));
 f.ports.resultDependencies={getAsset:async a=>a===audioId?{sha256:audioSha,byteCount:100}:{sha256:receiptSha},getGenerationResult:async()=>({generation:{id:generationId,songId:f.record.songId,status:'succeeded',requestHash:hash({nativeWireSha256:f.wire.nativeRequestSha256,nativeReceiptSha256:receiptSha,outputSha256:audioSha})},takes:[{id:takeId,audio:{id:audioId,sha256:audioSha},receipt:{id:receiptId,sha256:receiptSha},score:null}]})};
 assert.deepEqual(await observeSourceDevelopment({action:f.action},f.options),state);assert.equal(f.writes,0);assert.equal(f.settles,0);assert.equal(f.reconciles,0);f.ports.resultDependencies.getAsset=async()=>({sha256:'3'.repeat(64),byteCount:100});await assert.rejects(observeSourceDevelopment({action:f.action},f.options),/readback changed/);
});
test('result registration pins current Song revision and both complete original source scopes in the SQL transaction',async()=>{
 const f=fixture(),request=f.wire.nativeRequest,bytes=Buffer.from('SYNTHETIC previously verified separate WAV'),receiptBytes=Buffer.from('{"fixture":"SYNTHETIC native result"}'),audioId=id('registered-output'),receiptId=id('registered-receipt');let importInput;
 const verified={audioBytes:bytes,receiptBytes,receipt:{fixture:true},audio:{sampleCount:48000},sourceDevelopmentReceipt:{terminalEvidence:{startTime:'2026-10-25T01:00:00Z',endTime:'2026-10-25T01:01:00Z'}}};
 const deps={getAsset:async assetId=>request.inputs.primaryOriginal.assetId===assetId?{sha256:request.inputs.primaryOriginal.sha256}:{sha256:request.inputs.referenceOriginal.sha256},getSongAudioSource:async(_song,assetId)=>{const s=[request.inputs.primaryOriginal,request.inputs.referenceOriginal].find(x=>x.assetId===assetId);return{asset:{sha256:s.sha256},sampleCount:s.sampleCount,decodeSampleRateHz:s.sampleRateHz};},persistAsset:async({bytes:b})=>({asset:{id:b.equals(bytes)?audioId:receiptId,blobName:b.equals(bytes)?'audio':'receipt',sha256:sha256Hex(b),byteCount:b.length}}),downloadBlob:async name=>({readableStreamBody:(async function*(){yield name==='audio'?bytes:receiptBytes;})()}),importCompletedGeneration:async input=>{importInput=input;return{generationId:input.generationId};},getGenerationResult:async()=>({generation:{id:importInput.generationId,songId:f.record.songId,status:'succeeded',requestHash:importInput.requestHash},takes:[{id:importInput.takes[0].takeId,audio:{id:audioId,sha256:sha256Hex(bytes),byteCount:bytes.length},receipt:{id:receiptId,sha256:sha256Hex(receiptBytes)},score:null}]})};
 const result=await retainSourceDevelopmentResult({record:f.record,step:f.step,action:f.action,binding:{...f.wire,jobId:f.jobId,attemptId:f.attemptId},verified},deps);
 assert.deepEqual(importInput.expectedSongPlan,{revisionId:f.action.baseRevisionId,documentSha256:f.action.sourceDocumentSha256});assert.equal(importInput.expectedSourceAssets.length,2);assert.equal(importInput.expectedSourceAssets[0].sampleCount,request.inputs.primaryOriginal.sampleCount);assert.equal(importInput.expectedSourceAssets[1].sha256,request.inputs.referenceOriginal.sha256);assert.equal(importInput.takes[0].scoreAssetId,null);assert.equal(result.output.sourceDevelopment.nativeReceiptSha256,sha256Hex(receiptBytes));assert.equal(result.output.sourceDevelopment.musicalAcceptance,false);assert.equal(result.output.sourceDevelopment.stepSha256,sdHash(f.step));
});

test('first exact terminal settlement proof is durable across changing ARM response metadata',async()=>{const f=fixture();await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);f.terminalEvidence.armReadbackSha256='b'.repeat(64);let settled;f.options.settleAggregateSourceDevelopmentTerminal=async input=>{settled=input.evidence;return{allowed:true,reservation:{reservationId:'test-reservation',state:'settled',settledNanoUsd:100,settlementEvidenceSha256:'b'.repeat(64)}};};await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);assert.equal(settled.armReadbackSha256,'a'.repeat(64));assert.equal(f.writes,1);assert.equal(f.starts,0);});
test('two coordinators racing prepared source-development acquire exactly one durable launch owner before any reservation',async()=>{
 const f=fixture();f.prepared();const blobs=f.blobs;
 for(const key of ['canonicalSource','conversionEvidence','listeningEvidence','progressionMap']){const d=f.action.input.body.inputs[key],bytes=Buffer.from('SYNTHETIC prepared artifact '+key);d.sha256=sha256Hex(bytes);d.byteCount=bytes.length;blobs.set(f.paths.request+d.path,bytes);}
 bindSourceUseDispatch({record:f.record,step:f.step,action:f.action});Object.assign(f.work,assembleSourceDevelopmentRequest(f.action));
 f.record.steps[f.step.id].action=f.action;f.record.steps[f.step.id].actionSha256=hash(f.action);f.record.steps[f.step.id].music.sourceDevelopment=f.work;f.record.steps[f.step.id].music.sourceDevelopmentSha256=hash(f.work);
 const store=memoryStore(JSON.parse(stableJson(f.record)));store.find=async()=>store.value;f.options.audioPlanStore=store;f.input.action=store.value.steps[f.step.id].action;f.input.parentAction=store.value.action;
 f.ports.runtime.runtimeBinding=f.action.input.body.runtime;
 const originals=[f.action.input.body.inputs.primaryOriginal,f.action.input.body.inputs.referenceOriginal];
 f.ports.sourceDependencies={getAsset:async assetId=>{const s=originals.find(x=>x.assetId===assetId);return{id:s.assetId,sha256:s.sha256,byteCount:100};},getSongAudioSource:async(_song,assetId)=>{const s=originals.find(x=>x.assetId===assetId);return{asset:{id:s.assetId,sha256:s.sha256,byteCount:100,channels:s.channels},sampleCount:s.sampleCount,decodeSampleRateHz:s.sampleRateHz};}};
 let arrivals=0,release;const barrier=new Promise(r=>release=r);f.ports.transport.preflightSlot=async()=>{arrivals++;if(arrivals===2)release();await barrier;};
 let reserves=0,starts=0,finish;const pending=new Promise(r=>finish=r),entered=new Promise(resolve=>{f.options.prepareAggregateSourceDevelopment=async()=>{reserves++;resolve();await pending;return{receipt:{fixture:true},beforeDispatch:async()=>({fixture:true})};};});
 f.ports.transport.start=async binding=>{assert.equal(binding.nativeRequestUtf8,f.work.nativeRequestUtf8);assert.equal(binding.nativeRequestSha256,f.work.nativeRequestSha256);starts++;return{status:'running'};};
 const a=startSourceDevelopment(f.input,f.options),b=startSourceDevelopment(f.input,f.options);await entered;
 assert.equal(store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.status,'dispatch_armed');assert.ok(store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.dispatchOwner);
 const observation=await observeSourceDevelopment(f.input,f.options);assert.equal(observation.status,'running');assert.equal(observation.stage,'dispatch_admission_pending');
 finish();const values=await Promise.all([a,b]);assert.equal(reserves,1);assert.equal(starts,1);assert.ok(values.every(x=>x.status==='running'));assert.equal(store.value.error,null);
 // A restarted process with only the durable claim cannot reserve or Start.
 f.options.prepareAggregateSourceDevelopment=async()=>assert.fail('Never reacquire claimed dispatch capability');f.ports.transport.start=async()=>assert.fail('Never repeat Start after claim');
 assert.equal((await startSourceDevelopment(f.input,f.options)).status,'running');
 f.options.sourceDevelopmentNow=()=>Date.parse(store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.dispatchClaimedAt)+300001;
 const crashed=await observeSourceDevelopment(f.input,f.options);assert.equal(crashed.status,'outcome_unknown');assert.equal(crashed.error.code,'source_development_admission_outcome_unconfirmed');assert.equal((await startSourceDevelopment(f.input,f.options)).status,'outcome_unknown');
});

test('incomplete terminal timestamps retain hold without freezing proof, then complete readback settles',async()=>{const f=fixture(),end=f.terminalEvidence.endTime;delete f.terminalEvidence.endTime;const pending=await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);assert.equal(pending.stage,'terminal_accounting_pending');assert.equal(f.settles,0);assert.equal(f.writes,0);f.terminalEvidence.endTime=end;assert.equal((await startSourceDevelopment({...f.input,finalizeOnly:true},f.options)).status,'failed');assert.equal(f.settles,1);assert.equal(f.writes,1);});
test('delayed preclaim occupancy error retains initial attempt hash so it cannot poison another live launch owner',async()=>{const f=fixture();f.prepared();const original=hash(f.work.nativeAttempt);f.ports.transport.preflightSlot=async()=>{await f.store.update(f.parentAction,value=>{const w=value.steps[f.step.id].music.sourceDevelopment;w.nativeAttempt={...w.nativeAttempt,status:'dispatch_armed',dispatchOwner:id('other-live-owner'),dispatchClaimedAt:new Date().toISOString()};value.steps[f.step.id].music.sourceDevelopmentSha256=hash(w);});throw Object.assign(new Error('Another exact owner now has the GPU slot'),{code:'source_development_gpu_slot_occupied'});};await assert.rejects(startSourceDevelopment(f.input,f.options),error=>error.sourceDevelopmentAttemptSha256===original&&error.sourceDevelopmentStepId===f.step.id);assert.notEqual(hash(f.store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt),original);assert.equal(f.store.value.error,null);assert.equal(f.starts,0);});


test('accounting-only cleanup persists exact terminal attempt before corrupt output can be inspected',async()=>{const f=fixture();f.blobs.set(f.paths.request+'imported-result.json',Buffer.from('CORRUPT output import checkpoint'));const observe=f.ports.transport.observe;f.ports.transport.observe=async(binding,options)=>{assert.equal(options.accountingOnly,true);const actual=await observe(binding);return{...actual,status:'terminal_ready',failureBytes:Buffer.from('CORRUPT failure receipt')};};assert.equal((await observeSourceDevelopment({...f.input,accountingOnly:true},f.options)).requiresFinalization,true);const done=await startSourceDevelopment({...f.input,finalizeOnly:true,accountingOnly:true},f.options);assert.equal(done.accountingComplete,true);const attempt=f.store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt;assert.equal(attempt.status,'terminal');assert.equal(attempt.terminalAccounting.evidence.nativeWireSha256,f.wire.nativeRequestSha256);assert.equal(attempt.terminalAccounting.settlement.state,'settled');assert.equal(f.starts,0);assert.equal((await observeSourceDevelopment({...f.input,accountingOnly:true},f.options)).requiresFinalization,false);});
test('unconfirmed ledger or unreleased own slot never marks terminal or imports output',async()=>{for(const kind of ['ledger','slot']){const f=fixture();if(kind==='ledger')f.options.settleAggregateSourceDevelopmentTerminal=async()=>({allowed:false,reason:'settlement_acknowledgement_unknown'});else f.ports.transport.reconcileGpuSlot=async()=>({ownAttemptReleased:false,occupied:true});const state=await startSourceDevelopment({...f.input,finalizeOnly:true,accountingOnly:true},f.options);assert.equal(state.stage,'terminal_accounting_pending');assert.equal(state.accountingComplete,false);assert.notEqual(f.store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.status,'terminal');assert.equal(f.starts,0);}});


test('actual durable stableJson roundtrip keeps exact issued wire through discovery and readonly service hydration',async()=>{
 const f=fixture();f.prepared();f.record.actionSha256=sdHash(f.record.action);
 const persisted=stableJson(f.record),hydrated=JSON.parse(persisted),action=hydrated.steps[f.step.id].action;
 assert.notEqual(assembleSourceDevelopmentRequest(action).nativeRequestUtf8,f.wire.nativeRequestUtf8);
 assert.equal(sdHash(hydrated),sdHash(f.record));
 f.options.audioPlanStore=memoryStore(hydrated);
 const rebound=assembleSourceDevelopmentRequest(action,{retainedRequestUtf8:f.wire.nativeRequestUtf8});
 assert.equal(rebound.nativeRequestUtf8,f.wire.nativeRequestUtf8);assert.equal(rebound.nativeRequestSha256,f.wire.nativeRequestSha256);
 const index=await retainSourceDevelopmentObservation({record:hydrated,step:f.step,binding:{...rebound,jobId:f.jobId,attemptId:f.attemptId}},f.ports.store);
 let observed=0;
 const result=await reconcileSourceDevelopmentObservations({}, {list:async()=>({items:[index],nextCursor:null}),readParent:async()=>JSON.parse(persisted),observe:async input=>{observed++;return observeSourceDevelopment(input,f.options);},finalize:async()=>assert.fail('Never dispatch a prepared terminal parent during discovery')});
 assert.equal(observed,1);assert.deepEqual(result,{cursor:null,pending:true,reconciled:0,errors:[]});
 assert.equal(stableJson(f.options.audioPlanStore.value),persisted);assert.equal(f.starts,0);assert.equal(f.settles,0);
});
test('retained wire accepts no semantic, hash, scope, size or nonstring substitution',async()=>{
 const f=fixture(),action=JSON.parse(stableJson(f.action));
 for(const invalid of [null,42,{},'', '{', ' '.repeat(4*1024*1024+1)])assert.throws(()=>assembleSourceDevelopmentRequest(action,{retainedRequestUtf8:invalid}));
 for(const change of [v=>{v.style+=' changed';},v=>{v.inputs.primaryOriginal.sha256='f'.repeat(64);},v=>{v.sourceUseDispatch.authority.songId=id('foreign-song');},v=>{v.extraAuthority=true;}]){
  const altered=JSON.parse(f.wire.nativeRequestUtf8);change(altered);assert.throws(()=>assembleSourceDevelopmentRequest(action,{retainedRequestUtf8:JSON.stringify(altered)}),/compiler-owned source authority/);
 }
 assert.throws(()=>assembleSourceDevelopmentRequest(action,{retainedRequestUtf8:f.wire.nativeRequestUtf8.replace('{','{\"jobId\":\"ignored-duplicate\",')}),/producer encoding/);
 const hashChanged=JSON.parse(stableJson(f.record)),hw=hashChanged.steps[f.step.id].music.sourceDevelopment;hw.nativeRequestUtf8=stableJson(hw.nativeRequest);hashChanged.steps[f.step.id].music.sourceDevelopmentSha256=sdHash(hw);
 await assert.rejects(observeSourceDevelopment({action:hashChanged.steps[f.step.id].action,parentAction:hashChanged.action,stepId:f.step.id},{...f.options,audioPlanStore:memoryStore(hashChanged)}),/Saved wire\/attempt\/job identities/);
 const changed=JSON.parse(stableJson(f.record)),work=changed.steps[f.step.id].music.sourceDevelopment;
 work.nativeRequestUtf8=' '+work.nativeRequestUtf8;changed.steps[f.step.id].music.sourceDevelopmentSha256=sdHash(work);
 await assert.rejects(observeSourceDevelopment({action:changed.steps[f.step.id].action,parentAction:changed.action,stepId:f.step.id},{...f.options,audioPlanStore:memoryStore(changed)}),/producer encoding/);
 assert.equal(f.starts,0);assert.equal(f.settles,0);
});

test('Failed with null endTime and no native receipt stays failed while the complete hold remains pending',async()=>{
 const f=fixture();f.terminalEvidence.endTime=null;
 const observe=f.ports.transport.observe;f.ports.transport.observe=async()=>({...await observe(),status:'terminal_receipt_missing',failureBytes:null,receiptBytes:null});
 const before=stableJson(f.store.value),wire=f.wire.nativeRequestUtf8;
 const state=await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);
 assert.equal(state.status,'failed');assert.equal(state.error.code,'source_development_terminal_receipt_missing');assert.equal(state.canContinue,false);
 assert.equal(state.accountingPending,true);assert.equal(state.accountingComplete,false);assert.equal(state.requiresFinalization,true);
 assert.match(state.blocker,/Financial accounting remains pending/);assert.match(state.blocker,/financial hold.*unchanged/);
 assert.equal(f.settles,0);assert.equal(f.reconciles,0);assert.equal(f.writes,0);assert.equal(f.starts,0);
 assert.equal(stableJson(f.store.value),before);assert.equal(f.wire.nativeRequestUtf8,wire);assert.equal(f.terminalEvidence.endTime,null);
});
test('failed native receipt keeps its original error and encoding checkpoint while timestamp accounting is pending',async()=>{
 const f=fixture();f.terminalEvidence.endTime=null;
 const state=await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);
 assert.equal(state.status,'failed');assert.equal(state.error.code,'source_development_native_failed');assert.equal(state.error.message,'SYNTHETIC failure after durable encoding');assert.deepEqual(state.encodingCheckpoint,{retained:true});
 assert.equal(state.accountingPending,true);assert.equal(f.settles,0);assert.equal(f.writes,0);assert.equal(f.starts,0);
 const observe=f.ports.transport.observe;f.ports.transport.observe=async()=>{const value=await observe(),failure=JSON.parse(value.failureBytes);failure.binding.jobId=id('foreign-job');return{...value,failureBytes:Buffer.from(JSON.stringify(failure))};};
 await assert.rejects(startSourceDevelopment({...f.input,finalizeOnly:true},f.options),/Native failure evidence differs/);
});
test('unconfirmed settlement, slot release or safety fuse cannot disguise a known failure as running',async()=>{
 for(const kind of ['ledger','slot','unsafe']){
  const f=fixture();if(kind==='slot')f.ports.transport.reconcileGpuSlot=async()=>({ownAttemptReleased:false});
  else f.options.settleAggregateSourceDevelopmentTerminal=async()=>({allowed:false,reservation:{state:kind==='unsafe'?'unsafe':'dispatched'}});
  const state=await startSourceDevelopment({...f.input,finalizeOnly:true},f.options);
  assert.equal(state.status,'failed');assert.equal(state.error.code,'source_development_native_failed');assert.equal(state.accountingPending,true);assert.equal(state.canContinue,false);
  assert.equal(state.accountingError.code,kind==='unsafe'?'source_development_accounting_safety_fuse':'source_development_accounting_unconfirmed');
  assert.equal(state.accountingComplete,false);assert.equal(state.requiresFinalization,true);assert.match(state.blocker,/Financial accounting remains pending/);
  assert.notEqual(f.store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.status,'terminal');assert.equal(f.starts,0);assert.equal(state.output,undefined);
 }
});
test('success awaiting timestamps and accounting-only output isolation never fabricate failure or success',async()=>{
 for(const accountingOnly of [false,true]){
  const f=fixture();f.terminalEvidence.status='Succeeded';f.terminalEvidence.endTime=null;
  const observe=f.ports.transport.observe;f.ports.transport.observe=async()=>({...await observe(),status:accountingOnly?'terminal_ready':'result_ready',failureBytes:Buffer.from('MUST NOT PARSE'),receiptBytes:Buffer.from('MUST NOT IMPORT')});
  if(accountingOnly)f.blobs.set(f.paths.request+'imported-result.json',Buffer.from('MUST NOT PARSE'));
  const state=await startSourceDevelopment({...f.input,finalizeOnly:true,accountingOnly},f.options);
  assert.equal(state.status,'running');assert.equal(state.accountingPending,true);assert.equal(state.accountingComplete,false);assert.equal(state.error,undefined);assert.equal(state.output,undefined);
  assert.equal(f.settles,0);assert.equal(f.writes,0);assert.equal(f.starts,0);
 }
});
test('blocked parent keeps its exact discovery watch and later genuine terminal accounting without replay',async()=>{
 const f=fixture();f.record.actionSha256=hash(f.record.action);f.work.nativeAttempt.status='dispatch_armed';
 f.record.steps[f.step.id].music.sourceDevelopmentSha256=hash(f.work);
 f.record.error={status:'blocked',canContinue:false,code:'source_development_terminal_receipt_missing',message:'Known terminal failure; financial accounting remains pending.'};
 const store=memoryStore(JSON.parse(stableJson(f.record)));f.options.audioPlanStore=store;
 const index=await retainSourceDevelopmentObservation({record:store.value,step:f.step,binding:{...f.wire,jobId:f.jobId,attemptId:f.attemptId}},f.ports.store);
 const observe=f.ports.transport.observe;f.ports.transport.observe=async(_binding,options)=>{assert.equal(options.accountingOnly,true);return{...await observe(),status:'terminal_ready',failureBytes:Buffer.from('CORRUPT diagnostic output is irrelevant to accounting')};};
 const deps={list:async()=>({items:[index],nextCursor:null}),readParent:async()=>store.value,observe:input=>observeSourceDevelopment(input,f.options),finalize:input=>startSourceDevelopment(input,f.options)};
 const end=f.terminalEvidence.endTime;f.terminalEvidence.endTime=null;
 assert.deepEqual(await reconcileSourceDevelopmentObservations({},deps),{cursor:null,pending:true,reconciled:0,errors:[]});assert.equal(f.settles,0);assert.equal(f.starts,0);
 const retainedWire=store.value.steps[f.step.id].music.sourceDevelopment.nativeRequestUtf8;
 f.terminalEvidence.endTime=end;
 assert.deepEqual(await reconcileSourceDevelopmentObservations({},deps),{cursor:null,pending:false,reconciled:1,errors:[]});
 assert.equal(store.value.steps[f.step.id].music.sourceDevelopment.nativeAttempt.status,'terminal');assert.equal(store.value.error.canContinue,false);assert.equal(f.settles,1);assert.equal(f.starts,0);
 assert.equal(store.value.steps[f.step.id].music.sourceDevelopment.nativeRequestUtf8,retainedWire);
});
