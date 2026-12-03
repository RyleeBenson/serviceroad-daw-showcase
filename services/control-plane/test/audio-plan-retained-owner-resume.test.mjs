import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,apiFixture} from './audio-plan-retained-owner-fixture.mjs';
import {hash,clone,id} from './source-use-fixture.mjs';
import {executeConversationAudioAction} from '../src/conversation-audio-api.mjs';

// Matches the real supervisor: no browser identity is injected at execution.
// Only the authenticated owner POST and the immutable parent have that identity.
async function workerPass(f,notice,{epoch=notice.id,identity}={}) {
  let finished;const done=new Promise(resolve=>finished=resolve),options={...f.options};
  delete options.identity;
  if(identity!==undefined)options.identity=identity;
  Object.assign(options,{audioPlanOwnerContinuation:{resumeId:notice.id,grant:clone(notice.context.audioPlanOwnerContinuation)},
    audioPlanOutcomeEpoch:epoch,notifyWorker:async()=>finished()});
  const first=await executeConversationAudioAction(f.action,options);
  if(first.stage!=='advancing')return first;
  let timer;try{await Promise.race([done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('bounded owner-grant pass did not finish')),2500);})]);}
  finally{clearTimeout(timer);}
  return executeConversationAudioAction(f.action,options);
}
async function admitted(){
  const f=await fixture(),api=apiFixture(f),before=(await api.call('GET')).body.action;
  const body={baseRevisionId:before.keepBaseRevisionId};
  const ack=await api.call('POST','/execute',body);
  assert.equal(ack.status,202);assert.equal(api.writes,1);
  return {f,api,body,notice:clone(api.messages.at(-1))};
}

test('real API executor resolves retained owner before native target comparison without worker identity',async()=>{
  const {f,api,notice}=await admitted(),saved=await workerPass(f,notice);
  assert.equal(saved.status,'succeeded');assert.equal(f.finalizes,1);assert.equal(f.retains,1);assert.equal(f.commits,2);
  assert.equal(saved.output.sha256,f.state.output.sha256);
  assert.equal(f.store.value.nativeResultRecovery.resumeEpoch,notice.id.toLowerCase());
  assert.equal(api.writes,1);f.unchanged();
});

test('a settled blocked owner epoch permits one ordinary new Continue and keeps all earlier notices unchanged',async()=>{
  const {f,api,body,notice:old}=await admitted();
  // Synthetic shape of the confirmed deployment failure: valid owner grant,
  // no wake/terminal, then blocked InvalidRange under that same owner epoch.
  api.messages.push({id:id('prior-owner-parked'),role:'assistant',kind:'notice',threadId:old.threadId,
    createdAt:new Date().toISOString(),context:{conversationAudio:true,requestMessageId:f.action.requestMessageId,
      conversationAudioOutcome:{actionId:f.action.id,outcomeEpoch:old.id,status:'blocked',error:{code:'InvalidRange'},canContinue:true,output:null}}});
  const prefix=clone(api.messages),originalParent=hash(f.store.value),settled=(await api.call('GET')).body.action;
  assert.equal(settled.audioPlanContinuation.status,'settled');assert.equal(settled.audioPlanContinuation.outcomeStatus,'blocked');
  assert.equal(settled.canContinue,true);assert.equal(settled.nativeResultRecovery.kind,'source_development_retained_result');
  const ack=await api.call('POST','/execute',body),fresh=clone(api.messages.at(-1));
  assert.equal(ack.status,202);assert.equal(ack.body.action.audioPlanContinuation.status,'pending');
  assert.equal(api.writes,2);assert.notEqual(fresh.id,old.id);assert.equal(hash(f.store.value),originalParent);
  assert.deepEqual(api.messages.slice(0,prefix.length),prefix,'old grant and outcome are never rewritten');
  assert.deepEqual(fresh.context.audioPlanOwnerContinuation.target,old.context.audioPlanOwnerContinuation.target);
  const repeated=await api.call('POST','/execute',body);
  assert.equal(repeated.body.action.audioPlanContinuation.status,'pending');assert.equal(api.writes,2,'pending new grant cannot duplicate');
  const saved=await workerPass(f,fresh);
  assert.equal(saved.status,'succeeded');assert.equal(f.finalizes,1);assert.equal(f.commits,2);
  assert.equal(f.store.value.nativeResultRecovery.resumeEpoch,fresh.id.toLowerCase());
  assert.deepEqual(api.messages.slice(0,prefix.length),prefix);f.unchanged();
});

for(const change of ['provided_foreign_owner','grant_foreign_owner','changed_target','different_epoch','newer_song'])
test('owner resolution remains closed for '+change,async()=>{
  const {f,notice}=await admitted();let options={};
  if(change==='provided_foreign_owner')options.identity={subject:'different-owner'};
  if(change==='grant_foreign_owner')notice.context.audioPlanOwnerContinuation.ownerKeySha256=hash('different-owner');
  if(change==='changed_target')notice.context.audioPlanOwnerContinuation.target.recoverySha256=hash('different-target');
  if(['grant_foreign_owner','changed_target'].includes(change)){
    const {continuationSha256,...body}=notice.context.audioPlanOwnerContinuation;
    notice.context.audioPlanOwnerContinuation.continuationSha256=hash(body);
  }
  if(change==='different_epoch')options.epoch=id('non-owner-child-wake');
  if(change==='newer_song')f.edit();
  if(change.includes('owner'))await assert.rejects(workerPass(f,notice,options),{code:'audio_plan_continue_grant_invalid'});
  else assert.notEqual((await workerPass(f,notice,options)).status,'succeeded');
  assert.equal(f.finalizes,0);assert.equal(f.retains,0);assert.equal(f.commits,1);f.unchanged();
});

test('an unconfirmed outstanding owner epoch cannot manufacture a replacement Continue',async()=>{
  const {f,api,body}=await admitted();
  api.messages.at(-1).createdAt=new Date(Date.now()-11*60*1000).toISOString();
  const observed=(await api.call('GET')).body.action;
  assert.equal(observed.audioPlanContinuation.status,'unconfirmed');
  const ack=await api.call('POST','/execute',body);
  assert.equal(ack.status,202);assert.equal(ack.body.action.audioPlanContinuation.status,'unconfirmed');
  assert.equal(api.writes,1);assert.equal(f.finalizes,0);f.unchanged();
});
