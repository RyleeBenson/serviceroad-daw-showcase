// Independent lead integration: REAL supervisor -> real SQL discovery mapper ->
// real API executor -> real owner resolver/worker/publication compiler.
// SQL result selection, notice persistence, native verifier/import and Song
// publication are synthetic ports. This does NOT assert live SQL/Blob execution.
// The owner identity exists only on the authenticated API call and retained
// parent. It is deliberately absent from positive worker options.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,apiFixture} from './audio-plan-retained-owner-fixture.mjs';
import {clone,id,hash} from './source-use-fixture.mjs';
import {createConversationAudioSupervisor} from '../src/conversation-audio-supervisor.mjs';
import {executeConversationAudioAction} from '../src/conversation-audio-api.mjs';
import {listUnfinishedConversationAudioActions} from '../src/coproducer-repository.mjs';
import {observeParkedConversationAudioChildren} from '../src/conversation-audio-child-observation.mjs';
import {createRequire,syncBuiltinESMExports} from 'node:module';
const require=createRequire(import.meta.url),networkForbidden=()=>{throw Error('Network forbidden in offline supervisor harness');};
globalThis.fetch=networkForbidden;
const net=require('node:net'),tls=require('node:tls');net.connect=net.createConnection=networkForbidden;tls.connect=networkForbidden;syncBuiltinESMExports();

async function chain({kind='valid',multiple=false,lostPublicationAck=false}={}) {
  const f=await fixture({multiple});
  // Bind the actual retained record's structural discriminator: its shared
  // musical-work identity is valid, but the operation is source development.
  await f.store.update(f.action,parent=>Object.assign(parent.steps[f.step.id].music,{
    version:'audio-plan-musical-work-v1',planId:f.action.id,stepId:f.step.id
  }));
  const api=apiFixture(f),get=await api.call('GET');
  assert.equal(get.body.action.nativeResultRecovery.kind,'source_development_retained_result');
  const ack=await api.call('POST','/execute',{baseRevisionId:get.body.action.keepBaseRevisionId});
  assert.equal(ack.status,202);assert.equal(api.writes,1);
  const original=api.messages.find(x=>x.context?.audioAction),resume=clone(api.messages.at(-1));
  if(kind==='changed_target') {
    resume.context.audioPlanOwnerContinuation.target.recoverySha256=hash('other-target');
    const {continuationSha256,...body}=resume.context.audioPlanOwnerContinuation;
    resume.context.audioPlanOwnerContinuation.continuationSha256=hash(body);
  }
  if(kind==='wrong_owner') {
    resume.context.audioPlanOwnerContinuation.ownerKeySha256=hash('other-owner');
    const {continuationSha256,...body}=resume.context.audioPlanOwnerContinuation;
    resume.context.audioPlanOwnerContinuation.continuationSha256=hash(body);
  }
  if(kind==='newer_song')f.edit();
  if(lostPublicationAck)f.loseAck();
  const workerPorts={...f.options};delete workerPorts.identity;
  assert.equal(Object.hasOwn(workerPorts,'identity'),false);
  const recorded=[],errors=[],calls=[],queries=[];
  async function runEpoch(currentResume,resumeKind='valid') {
  let supervisor;const beforeCount=recorded.length;
  let resolveDone;const done=new Promise(resolve=>{resolveDone=resolve;});
  const row={SongId:f.action.songId,MessageId:original.id,ThreadId:original.threadId,
    ProposalId:null,Role:'assistant',Kind:'notice',Content:'synthetic fixture',
    ContextJson:JSON.stringify(original.context),CreatedAt:original.createdAt,
    OutcomeEpoch:resumeKind==='other_epoch'?id('child-wake-not-owner'):currentResume.id,
    OwnerResumeId:currentResume.id,OwnerResumeContextJson:JSON.stringify(currentResume.context)};
  const Sql={Int:'int',UniqueIdentifier:'uuid',DateTime2:()=> 'datetime2',Request:class {
    input(){return this;}
    async query(sql){
      queries.push(sql);assert.match(sql,/OwnerResumeContextJson/);assert.match(sql,/conversationAudioOutcome\.outcomeEpoch/);
      // Synthetic SQL boundary models a newly admitted grant until the durable
      // state is recorded. Exact CURRENT parked-epoch eligibility is separately
      // checked against actual deployed records, never inferred from this port.
      return {recordset:recorded.length>beforeCount?[]:[clone(row)]};
    }
  }};
  const service={
    list:args=>listUnfinishedConversationAudioActions(args,{Sql,database:async fn=>fn({})}),
    advance:async(action,options)=>{
      assert.equal(Object.hasOwn(options,'identity'),false,'real supervisor must not inject browser identity');
      calls.push({epoch:options.audioPlanOutcomeEpoch,identityPresent:Object.hasOwn(options,'identity')});
      const state=await executeConversationAudioAction(action,{...workerPorts,...options});
      if(multiple&&f.finalizes===1)resolveDone();
      return state;
    },
    record:async receipt=>{
      recorded.push(clone(receipt));
      // Synthetic SQL notice persistence, retaining the same fields consumed
      // by the real API continuation observer. It is not the real SQL writer.
      api.messages.push({id:id('lead-outcome-'+recorded.length),role:'assistant',kind:'notice',
        threadId:receipt.threadId,createdAt:new Date().toISOString(),context:{
          conversationAudio:true,requestMessageId:f.action.requestMessageId,
          conversationAudioOutcome:{actionId:f.action.id,outcomeEpoch:receipt.outcomeEpoch,
            status:receipt.state.status,output:clone(receipt.state.output??null),
            error:clone(receipt.state.error??null),canContinue:receipt.state.canContinue===true}}});
      resolveDone();
    }
  };
  // Real child observer with its actual native shape and strict first guard.
  // The list/store ports are read-only snapshots; any synthetic wake is an
  // explicit test failure: a composed observer may not manufacture one here.
  const childObserve=args=>observeParkedConversationAudioChildren(args,{
    list:async()=>({items:[{action:clone(f.action),threadId:f.record.immutable.thread.id,
      ownerOutcomeEpoch:original.id,parkedOutcomeId:id('prior-parked-native'),
      createdAt:new Date('2026-01-01T00:00:00Z')}],nextCursor:null}),
    store:{find:async()=>clone(f.store.value)},
    record:async input=>{
      // The deliberately persistent synthetic watch may be observed once after
      // genuine parent completion. A truthful no-wake closing notice is valid;
      // before completion, native work must never manufacture a composed wake.
      assert.equal(f.store.value.phase,'completed');
      const o=input.context.conversationAudioObservation;
      assert.equal(o.wake,false);assert.equal(o.explicitContinue,false);
      assert.equal(o.providerDispatchAllowed,false);
      return {message:{id:input.messageId}};
    },
  });
  supervisor=createConversationAudioSupervisor({enabled:true,serviceFactory:async()=>service,
    observeParkedChildren:childObserve,
    reconcileTranscription:async()=>({status:'idle',pending:false}),
    reconcileSourceDevelopment:async()=>({pending:false,cursor:null,errors:[]}),
    advanceStemStages:async()=>({pending:false,active:false,cursor:null}),
    notifyWorker:async()=>{supervisor.wake();return {state:'acknowledged'};},
    intervalMs:5,maxDelayMs:10,shutdownMs:1000,
    onError:(error,context)=>{errors.push({code:error.code??error.message,context});
      if(context?.phase==='advance'||context?.phase==='record')resolveDone();}
  });
  let timer;try {
    supervisor.start();
    await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('bounded synthetic supervisor did not record outcome')),2500);})]);
  }finally{clearTimeout(timer);await supervisor.stop();}
  assert.ok(queries.length>0);assert.ok(calls.length>0);
  }
  await runEpoch(resume,kind);
  if(lostPublicationAck) {
    assert.equal(recorded.at(-1).state.status,'blocked');
    const prefix=clone(api.messages),before=await api.call('GET');
    assert.equal(before.body.action.audioPlanContinuation.status,'settled');
    assert.equal(before.body.action.canContinue,true);
    const ack2=await api.call('POST','/execute',{baseRevisionId:before.body.action.keepBaseRevisionId});
    assert.equal(ack2.status,202);assert.equal(api.writes,2);
    const second=clone(api.messages.at(-1));assert.notEqual(second.id,resume.id);
    await runEpoch(second);
    assert.deepEqual(api.messages.slice(0,prefix.length),prefix);
  }
  f.unchanged();
  return {f,recorded,errors,calls,api};
}

test('real supervisor without injected identity completes one API-granted retained result',async()=>{
  const r=await chain();assert.deepEqual(r.errors,[]);assert.equal(r.f.finalizes,1);
  assert.equal(r.f.retains,1);assert.equal(r.f.commits,2);
  assert.equal(r.recorded.at(-1).state.status,'succeeded');
  assert.equal(r.recorded.at(-1).state.output.sha256,r.f.state.output.sha256);
  assert.equal(r.api.writes,1);
});
for(const kind of ['changed_target','wrong_owner','newer_song','other_epoch'])test('real supervisor rejects '+kind+' without importing or generating',async()=>{
  const r=await chain({kind});assert.equal(r.f.finalizes,0);assert.equal(r.f.retains,0);assert.equal(r.f.commits,1);
});
test('real supervisor recovers lost publication ACK through a new owner Continue without another native import',async()=>{
  const r=await chain({lostPublicationAck:true});
  assert.equal(r.f.finalizes,1);assert.equal(r.f.commits,2);
  assert.equal(r.recorded.at(-1)?.state.status,'succeeded');
});
test('real supervisor cannot lend the finalized step grant to later generation',async()=>{
  const r=await chain({multiple:true});assert.equal(r.f.finalizes,1);
  assert.equal(r.f.store.value.steps['later-unstarted-step'].status,'planned');
});
