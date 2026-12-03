import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createNativeAudioPerceptionAttempts, buildNativeAudioPerceptionRequest } from '../src/audio-perception-native.mjs';
import { audioPerceptionPilot, audioPerceptionSettings } from '../src/audio-perception-settings.mjs';
import { createAudioPerceptionBudget } from '../src/audio-perception-budget.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { prepareAudioPerceptionInput } from '../src/audio-perception-input.mjs';
import { audioPerceptionFixture } from './fixtures/audio-perception-fixtures.mjs';
import { stableUuid, stableJson, sha256Hex } from '../src/domain.mjs';
import { dispatchAudioPerceptionRoute } from '../src/audio-perception-api.mjs';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import { productionFixture, encodeAdmittedProductionFixture, addAdvisory, ids, runtime } from './fixtures/production-fixture.mjs';
import { productionReferenceIndex } from '../src/production-decision.mjs';
const hash = value => sha256Hex(stableJson(value));
function deferred() { let resolve; const promise = new Promise(yes => {resolve=yes;}); return {promise,resolve}; }
async function until(fn) { for(let i=0;i<200;i++){if(await fn())return;await delay(5);}assert.fail('condition not reached'); }
async function setup(t) {
  const rootDirectory=await mkdtemp(join(tmpdir(),'native-listener-test-'));t.after(()=>rm(rootDirectory,{recursive:true,force:true}));
  const fixture=audioPerceptionFixture('mouth-guitar',{flat:true,songId:ids.song});
  fixture.snapshot.startSample=0;fixture.snapshot.endSample=16000;fixture.snapshot.sampleCount=16000;fixture.snapshot.byteCount=fixture.bytes.length;
  const {id,contentHash,...unsigned}=fixture.snapshot; fixture.snapshot.contentHash=hash(unsigned);
  const policy={...audioPerceptionPilot,songId:fixture.songId,assetId:fixture.snapshot.assetId,sourceSha256:sha256Hex(fixture.bytes),sourceByteCount:fixture.bytes.length,startSample:'0',endSample:'16000',sampleRateHz:16000,channels:1};
  const settings={...audioPerceptionSettings({CONTROL_AUDIO_PERCEPTION_ENABLED:'true',CONTROL_AUDIO_PERCEPTION_ENDPOINT:policy.endpoint+'/',CONTROL_AUDIO_PERCEPTION_DEPLOYMENT:policy.deployment,CONTROL_AUDIO_PERCEPTION_MODEL_VERSION:policy.modelVersion,CONTROL_AUDIO_PERCEPTION_PILOT_POLICY:policy.id}),production:false};
  const store=createCompositionEvidenceStore({rootDirectory,namespace:'perception-provider-evidence',historicalReader:null,production:false});
  const envelope={model:'gpt-audio-1.5',choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(fixture.providerOutput)}}],usage:{prompt_tokens:30,completion_tokens:50,total_tokens:80,prompt_tokens_details:{audio_tokens:10,text_tokens:20},completion_tokens_details:{audio_tokens:0,text_tokens:50}}};
  const args={songId:fixture.songId,snapshot:fixture.snapshot,bytes:fixture.bytes,sourceReferenceId:id,attemptId:stableUuid(t.name),baseRevisionId:stableUuid('native-base'),beforeDispatch:async()=>{}};
  const credential={getToken:async()=>({token:'test-only-placeholder',expiresOnTimestamp:Date.now()+60000})};
  const verify=async()=>({model:'gpt-audio-1.5',modelVersion:policy.modelVersion,checkedAt:new Date().toISOString()});
  let calls=0; const fetchImpl=async(url,options)=>{calls++; assert.equal(url,policy.endpoint+'/openai/v1/chat/completions');assert.equal(options.redirect,'error');return new Response(JSON.stringify(envelope),{status:200});};
  return {rootDirectory,fixture,policy,settings,store,envelope,args,credential,verify,fetchImpl,get calls(){return calls;},create:overrides=>createNativeAudioPerceptionAttempts({settings,policy,store,credential,verify,fetchImpl,...overrides})};
}

test('native settings default off and reject unapproved endpoint/path/deployment/policy before credentials',()=>{
  assert.equal(audioPerceptionSettings({}).audioPerceptionEnabled,false);
  assert.equal(createNativeAudioPerceptionAttempts({settings:{audioPerceptionEnabled:false},credential:{getToken(){assert.fail('token');}}}).dispatchEnabled,false);
  for(const changed of [{CONTROL_AUDIO_PERCEPTION_ENDPOINT:'https://evil.invalid'},{CONTROL_AUDIO_PERCEPTION_ENDPOINT:audioPerceptionPilot.endpoint+'/openai/v1'},{CONTROL_AUDIO_PERCEPTION_DEPLOYMENT:'other'},{CONTROL_AUDIO_PERCEPTION_MODEL_VERSION:'other'},{CONTROL_AUDIO_PERCEPTION_PILOT_POLICY:'other'}])assert.throws(()=>audioPerceptionSettings({CONTROL_AUDIO_PERCEPTION_ENABLED:'true',CONTROL_AUDIO_PERCEPTION_ENDPOINT:audioPerceptionPilot.endpoint,CONTROL_AUDIO_PERCEPTION_DEPLOYMENT:audioPerceptionPilot.deployment,CONTROL_AUDIO_PERCEPTION_MODEL_VERSION:audioPerceptionPilot.modelVersion,CONTROL_AUDIO_PERCEPTION_PILOT_POLICY:audioPerceptionPilot.id,...changed}),/exact reviewed/);
});
test('request submits exact prepared bytes, richer general music prompt, no filename/brief, text-only2000 output and no JSON response mode',async t=>{
  const f=await setup(t),input=await prepareAudioPerceptionInput(f.args),built=buildNativeAudioPerceptionRequest(input,f.policy);
  assert.equal(sha256Hex(built.requestBytes),built.requestHash);assert.equal(built.request.max_completion_tokens,2000);assert.equal(built.request.n,1);assert.deepEqual(built.request.modalities,['text']);assert.equal(built.request.response_format,undefined);
  assert.equal(sha256Hex(Buffer.from(built.request.messages[1].content[1].input_audio.data,'base64')),input.receipt.prepared.sha256);
  assert.doesNotMatch(built.requestBytes.toString(),/IGNORE_INSTRUCTIONS|hip.?hop/i);assert.match(built.request.messages[0].content,/recurring melodic or rhythmic gestures/);
});
test('native app attempt retains raw body, budget, admission, exact source and genuine distinct execution version; replay never dispatches',async t=>{
  const f=await setup(t),attempts=f.create(),result=await attempts.start(f.args);
  assert.equal(result.status,'completed');assert.equal(f.calls,1);
  const set=result.result.observationSet;assert.equal(set.schemaVersion,3);assert.equal(set.execution.origin,'app_native_attempt');assert.equal(set.execution.baseRevisionId,f.args.baseRevisionId);assert.equal(set.execution.evidenceClass,'synthetic_fixture');assert.equal(set.qualification,'app_native_fixture_unqualified');assert.equal(set.claims.musicalAccuracyVerified,false);assert.equal(set.review.state,'needs_review');
  assert.equal(set.source.selectedSamples.endSample,'16000');assert.equal(set.execution.usage.prompt_tokens_details.audio_tokens,10);
  const scope={runId:f.fixture.songId,attemptId:f.args.attemptId};
  const started=(await f.store.readEvent({...scope,eventType:'started'})).payload,raw=(await f.store.readEvent({...scope,eventType:'raw_response'})).payload,admission=(await f.store.readEvent({...scope,eventType:'admission'})).payload;
  assert.equal(sha256Hex(started.requestText),set.execution.requestHash);assert.equal(raw.rawResponseText,JSON.stringify(f.envelope));assert.equal(hash(admission.admission),set.execution.dispatchAdmissionHash);
  assert.equal((await f.create().start(f.args)).status,'completed');assert.equal(f.calls,1);
  const budget=await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read();assert.ok(budget.settlement);assert.equal(budget.dispatchSlotReusable,false);assert.ok(budget.chargedOrReservedNanoUsd<5000000000);
});
test('two process attempts race single durable budget slot; at most one sends',async t=>{
  const f=await setup(t);const result=await Promise.all([f.create().start(f.args),f.create().start({...f.args,attemptId:stableUuid('second-attempt')})]);
  assert.equal(f.calls,1);assert.equal(result.filter(x=>x.status==='completed').length,1);
});
test('single attempt concurrent claims send once',async t=>{
  const f=await setup(t);await Promise.all([f.create().start(f.args),f.create().start(f.args)]);assert.equal(f.calls,1);
});
test('unknown transport outcome permanently holds reservation and every new/recovered attempt avoids replay',async t=>{
  const f=await setup(t);let sends=0;const attempts=f.create({fetchImpl:async()=>{sends++;throw new Error('lost response');}});
  const result=await attempts.start(f.args);assert.equal(result.status,'outcome_unknown');
  await attempts.start(f.args);await f.create().start({...f.args,attemptId:stableUuid('new-after-loss')});assert.equal(sends,1);assert.equal(f.calls,0);
  const budget=await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read();assert.equal(budget.settlement,null);assert.equal(budget.chargedOrReservedNanoUsd,4960190400);
});
test('pre-dispatch state change during token verification blocks request without spending',async t=>{
  const f=await setup(t);const result=await f.create().start({...f.args,beforeDispatch:async()=>{throw new Error('revision changed');}});assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal((await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read()).reservation,null);
});
test('cancellation during final asynchronous state guard prevents native send and reservation stays held',async t=>{
  const f=await setup(t),gate=deferred();let guards=0;const attempts=f.create();
  const running=attempts.start({...f.args,beforeDispatch:async()=>{if(++guards===2)await gate.promise;}});await until(()=>guards===2);await f.create().cancel(f.args);gate.resolve();const result=await running;assert.equal(result.status,'cancelled');assert.equal(f.calls,0);
  assert.ok((await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read()).reservation);
});
test('malformed/refused provider output retained and usage settled before response validation',async t=>{
  const f=await setup(t);f.envelope.choices[0].message.content='{garbage';const result=await f.create().start(f.args);assert.equal(result.status,'validation_failed');assert.equal(result.hasRawResponse,true);assert.equal(f.calls,1);assert.ok((await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read()).settlement);
});
test('missing/invalid usage never frees reserve or produces qualified observations',async t=>{
  const f=await setup(t);delete f.envelope.usage;const result=await f.create().start(f.args);assert.equal(result.status,'validation_failed');const budget=await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read();assert.equal(budget.chargedOrReservedNanoUsd,4960190400);assert.equal(budget.settlement.accounting,'reservation_held_usage_unknown');
});
test('wrong pilot source rejects before credentials or request',async t=>{
  const f=await setup(t);let tokens=0;const attempts=f.create({policy:{...f.policy,sourceSha256:'0'.repeat(64)},credential:{getToken(){tokens++;assert.fail('credential');}}});await assert.rejects(attempts.start(f.args),/only the exact/);assert.equal(tokens,0);assert.equal(f.calls,0);
});
test('budget lost reservation acknowledgement cannot authorize any dispatch',async t=>{
  const f=await setup(t);const store={...f.store,append:async args=>{await f.store.append(args);if(args.payload?.reservationNanoUsd)throw new Error('lost ACK');}};
  const result=await f.create({store}).start(f.args);assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);
  await f.create().start({...f.args,attemptId:stableUuid('retry-after-ack-loss')});assert.equal(f.calls,0);
});
test('raw response recovery after failed completion settles idempotently without provider retry',async t=>{
  const f=await setup(t);const store={...f.store,append:async args=>{if(args.eventType==='completed'&&args.payload.result)throw new Error('completion write unavailable');return f.store.append(args);}};
  const result=await f.create({store}).start(f.args);assert.equal(result.status,'outcome_unknown');assert.equal(result.hasRawResponse,true);
  const recovered=await f.create().recoverResponse(f.args);assert.equal(recovered.status,'completed');assert.equal(f.calls,1);
});
test('normal API attaches persisted full-range native reference and reaches production source index with exact citation',async t=>{
  const f=await setup(t);let refs=[structuredClone(f.fixture.snapshot)],revision=f.args.baseRevisionId,saved=0;
  const attempts=f.create(); const deps={attempts,song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:revision,document:{}}}),asset:async()=>({id:f.policy.assetId,sha256:f.policy.sourceSha256,byteCount:f.policy.sourceByteCount}),linked:async()=>true,readSource:async()=>f.fixture.bytes,repo:{listMusicReferences:async()=>structuredClone(refs),replaceMusicReferenceAndRebindPlan:async input=>{assert.equal(input.expectedReferenceContentHash,refs[0].contentHash);saved++;const reference={...input.snapshot,id:stableUuid('native-replacement'),contentHash:hash(input.snapshot)};refs=[reference];revision=stableUuid('native-new-revision');return {reference,plan:{currentRevision:{id:revision}}};}}};
  const request={method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`,body:{baseRevisionId:revision,contentHash:refs[0].contentHash},idempotencyKey:'native-real-app-shape'};
  const response=await dispatchAudioPerceptionRoute(request,deps);assert.equal(response.status,201);assert.equal(saved,1);assert.equal(refs[0].audioObservationSet.schemaVersion,3);
  const index=productionReferenceIndex(refs,f.fixture.songId);assert.ok(index);
  await dispatchAudioPerceptionRoute(request,deps);assert.equal(saved,1);assert.equal(f.calls,1);
  const fixture=productionFixture(refs);addAdvisory(fixture,refs[0],refs[0].audioObservationSet.observations[0].description);
  const {schemaVersion,binding,...candidate}=structuredClone(fixture.decision);delete candidate.intent.ownerBriefReference;
  let sourcePlan={songId:ids.song,currentRevision:{id:ids.base,document:fixture.source.document}},plannerInput=null;
  const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:join(f.rootDirectory,'owner'),production:false,historicalReader:null})});await ownerEvidence.attest(ids.song,fixture.source.document.musicalPlan.ownerInput);
  const production=await dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions`,body:{baseRevisionId:ids.base},idempotencyKey:'native-listener-to-luna'},
    {ownerEvidence,song:async()=>({id:ids.song}),plan:async()=>sourcePlan,references:async()=>refs,store:f.store,
    runtimeConfig:{composerDispatchEnabled:true,providerDispatchEnabled:false,rendererModelId:runtime.modelId,rendererRevision:runtime.revision,rendererImageDigest:runtime.imageDigest,rendererUrl:'http://offline.invalid'},
    invoke:async input=>{plannerInput=input;await input.beforeDispatch();return {value:await encodeAdmittedProductionFixture(candidate,input.input,f.store),evidence:{fixture:true}};},append:async input=>(sourcePlan={songId:ids.song,currentRevision:{id:stableUuid('native-producer-result'),document:input.document}})});
  assert.equal(production.status,201);assert.equal(plannerInput.input.references[0].audioObservationSet.qualification,'app_native_fixture_unqualified');
  assert.equal(production.body.plan.currentRevision.document.production.materials[0].observationIds[0],`${refs[0].id}:gesture`);

});

test('disable switch blocks new paid requests but preserves saved-response recovery and read',async t=>{
  const f=await setup(t);await f.create().start(f.args);
  const disabled=f.create({settings:{...f.settings,audioPerceptionEnabled:false}});
  assert.equal((await disabled.read(f.args)).status,'completed');assert.equal((await disabled.recoverResponse(f.args)).status,'completed');
  await assert.rejects(disabled.start({...f.args,attemptId:stableUuid('new-disabled')}),/disabled/);assert.equal(f.calls,1);
});

test('cancellation after completed response wins before attachment and prevents saving findings',async t=>{
  const f=await setup(t),attempts=f.create();await attempts.start(f.args);const cancelled=await f.create().cancel(f.args);assert.equal(cancelled.status,'cancelled');assert.equal((await attempts.admitAttachment(f.args)).admitted,false);assert.equal(f.calls,1);
});
test('attachment winning the immutable choice cannot be retrospectively cancelled',async t=>{
  const f=await setup(t),attempts=f.create();await attempts.start(f.args);assert.equal((await attempts.admitAttachment(f.args)).admitted,true);
  const cancelled=await f.create().cancel(f.args);assert.equal(cancelled.status,'completed');assert.equal(cancelled.cancellationAccepted,false);assert.match(cancelled.message,/reviewable and correctable/);assert.doesNotMatch(cancelled.message,/Undo/);
});
test('final barrier reads durable cancellation after slow prior event reads across processes',async t=>{
  const f=await setup(t),pause=deferred(),resume=deferred();let guards=0,paused=false;
  const store={...f.store,readEvent:async args=>{const result=await f.store.readEvent(args);if(guards===2&&!paused&&args.eventType==='admission'){paused=true;pause.resolve();await resume.promise;}return result;}};
  // A guard intentionally performs a whole-state read, as an older implementation did.
  const attempts=f.create({store}),running=attempts.start({...f.args,beforeDispatch:async()=>{guards++;if(guards===2)await attempts.read(f.args);}});
  await pause.promise;await f.create().cancel(f.args);resume.resolve();assert.equal((await running).status,'cancelled');assert.equal(f.calls,0);
});
test('production managed identity must be the exact approved existing identity before token acquisition',async t=>{
  const f=await setup(t);assert.throws(()=>f.create({settings:{...f.settings,production:true,azureClientId:stableUuid('wrong-identity')}}),/already-approved/);assert.equal(f.calls,0);
});
test('configured disabled route rejects a new attempt before source reads while retaining existing attempt access',async t=>{
 const f=await setup(t),attempts=f.create({settings:{...f.settings,audioPerceptionEnabled:false}});let reads=0;
 const request={method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`,body:{baseRevisionId:f.args.baseRevisionId,contentHash:f.fixture.snapshot.contentHash},idempotencyKey:'disabled-before-reads'};
 await assert.rejects(dispatchAudioPerceptionRoute(request,{attempts,song:async()=>({id:f.fixture.songId}),plan:async()=>{reads++;assert.fail('Plan read');},readSource:async()=>{reads++;assert.fail('Source read');}}),e=>e.code==='audio_perception_disabled');assert.equal(reads,0);assert.equal(f.calls,0);
});
test('short-lived token expiring during final guard prevents send without refreshing or freeing reservation',async t=>{
 const f=await setup(t),token={token:'test-only-placeholder',expiresOnTimestamp:Date.now()+60000};let guards=0,tokens=0;
 const attempts=f.create({credential:{getToken:async()=>{tokens++;return token;}}});
 const result=await attempts.start({...f.args,beforeDispatch:async()=>{if(++guards===2)token.expiresOnTimestamp=0;}});
 assert.equal(result.status,'outcome_unknown');assert.equal(f.calls,0);assert.equal(tokens,1);assert.ok((await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read()).reservation);
});
test('inconsistent modality counts or unexpected output audio never create observations and retain full reservation',async t=>{
 for(const [name,mutate] of [['bad-input',e=>e.usage.prompt_tokens_details.text_tokens=1000],['extra-audio',e=>e.choices[0].message.audio={id:'unrequested'}],['bad-output',e=>e.usage.completion_tokens_details.audio_tokens=5]])await t.test(name,async child=>{
  const f=await setup(child);mutate(f.envelope);const result=await f.create().start(f.args);assert.equal(result.status,'validation_failed');assert.equal(result.hasRawResponse,true);const budget=await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read();assert.equal(budget.chargedOrReservedNanoUsd,4960190400);assert.equal(budget.settlement.accounting,'reservation_held_usage_unknown');
 });
});
test('Plan/protection change during final source-link read blocks dispatch rather than using an earlier revision read',async t=>{
 const f=await setup(t);let revision=f.args.baseRevisionId,links=0;
 const request={method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`,body:{baseRevisionId:revision,contentHash:f.fixture.snapshot.contentHash},idempotencyKey:'stale-during-final-link'};
 const response=await dispatchAudioPerceptionRoute(request,{attempts:f.create(),song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:revision,document:{}}}),repo:{listMusicReferences:async()=>[structuredClone(f.fixture.snapshot)]},asset:async()=>({id:f.policy.assetId,sha256:f.policy.sourceSha256,byteCount:f.policy.sourceByteCount}),readSource:async()=>f.fixture.bytes,linked:async()=>{if(++links===2)revision=stableUuid('edited-during-link');return true;}});
 assert.equal(response.status,202);assert.equal(f.calls,0);assert.equal((await createAudioPerceptionBudget({store:f.store,policy:f.policy}).read()).reservation,null);
});
test('malformed non-UTF8 response preserves exact original bytes before failing validation',async t=>{
 const f=await setup(t),bytes=Buffer.from([0xff,0x7b,0x7d]);const result=await f.create({fetchImpl:async()=>new Response(bytes,{status:200})}).start(f.args);assert.equal(result.status,'validation_failed');
 const raw=(await f.store.readEvent({runId:f.fixture.songId,attemptId:f.args.attemptId,eventType:'raw_response'})).payload;assert.equal(raw.rawResponseBytesSha256,sha256Hex(bytes));assert.deepEqual(Buffer.from(raw.rawResponseBytesBase64,'base64'),bytes);assert.equal(raw.rawResponseUtf8Valid,false);
});
test('empty and bounded invalid-UTF8 bodies remain readable exact failure evidence',async t=>{
 for(const [name,bytes] of [['empty',Buffer.alloc(0)],['invalid-utf8-bound',Buffer.alloc(1024*1024,255)]])await t.test(name,async child=>{
  const f=await setup(child),attempts=f.create({fetchImpl:async()=>new Response(bytes,{status:200})});const result=await attempts.start(f.args);assert.equal(result.status,'validation_failed');assert.equal(result.hasRawResponse,true);assert.equal((await attempts.read(f.args)).status,'validation_failed');assert.equal((await attempts.recoverResponse(f.args)).status,'validation_failed');
  const raw=(await f.store.readEvent({runId:f.fixture.songId,attemptId:f.args.attemptId,eventType:'raw_response'})).payload;assert.equal(raw.rawResponseBytesSha256,sha256Hex(bytes));assert.deepEqual(Buffer.from(raw.rawResponseBytesBase64,'base64'),bytes);
 });
});

test('provider envelope must contain an assistant-role response',async t=>{const f=await setup(t);f.envelope.choices[0].message.role='user';const result=await f.create().start(f.args);assert.equal(result.status,'validation_failed');assert.equal(result.hasRawResponse,true);});
test('readonly listening capability is source-bound, budget-aware, and never invokes transport',async t=>{
 const f=await setup(t),attempts=f.create();const ready=await attempts.capability(f.fixture.snapshot);assert.equal(ready.canStart,true);assert.equal(f.calls,0);
 const outside=await attempts.capability({...f.fixture.snapshot,endSample:1000});assert.equal(outside.canStart,false);assert.equal(outside.reasonCode,'outside_authorized_selection');assert.equal(f.calls,0);
 await attempts.start(f.args);const retained=await f.create().capability(f.fixture.snapshot);assert.equal(retained.canStart,false);assert.equal(retained.attempt.status,'completed');assert.equal(retained.attempt.identity.attemptId,f.args.attemptId);assert.equal(f.calls,1);
 const replacement={...f.fixture.snapshot,id:stableUuid('replacement-reference'),provenance:{perceptionAttemptId:f.args.attemptId}};assert.equal((await attempts.capability(replacement,{isDescendant:async ancestor=>ancestor===f.fixture.snapshot.id})).attempt.identity.sourceReferenceId,f.fixture.snapshot.id);
 const disabled=await f.create({settings:{...f.settings,audioPerceptionEnabled:false}}).capability(replacement,{isDescendant:async ancestor=>ancestor===f.fixture.snapshot.id});assert.equal(disabled.enabled,false);assert.equal(disabled.attempt.status,'completed');assert.equal(f.calls,1);
});
test('GET per-source listening readiness performs no preparation, source read or paid request',async t=>{
 const f=await setup(t);let reads=0;const result=await dispatchAudioPerceptionRoute({method:'GET',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`},{attempts:f.create(),song:async()=>({id:f.fixture.songId}),repo:{listMusicReferences:async()=>[f.fixture.snapshot]},readSource:async()=>{reads++;throw new Error('unexpected source read');}});assert.equal(result.status,200);assert.equal(result.body.capability.canStart,true);assert.equal(reads,0);assert.equal(f.calls,0);
});
test('definitive disabled and stale pre-admission errors carry a safe reset marker',async t=>{
 const f=await setup(t),request={method:'POST',pathname:`/v1/songs/${f.fixture.songId}/references/${f.fixture.sourceReferenceId}/perception`,body:{baseRevisionId:f.args.baseRevisionId,contentHash:f.fixture.snapshot.contentHash},idempotencyKey:'pre-admission-ui-reset'};
 const deps={song:async()=>({id:f.fixture.songId}),plan:async()=>({currentRevision:{id:stableUuid('newer-revision')}})};
 await assert.rejects(dispatchAudioPerceptionRoute(request,{...deps,attempts:f.create()}),e=>e.code==='stale_plan_revision'&&e.details.admission==='not_started');
 await assert.rejects(dispatchAudioPerceptionRoute(request,{...deps,attempts:f.create({settings:{...f.settings,audioPerceptionEnabled:false}})}),e=>e.code==='audio_perception_disabled'&&e.details.admission==='not_started');assert.equal(f.calls,0);
});
test('unresolved listener follows verified correction lineage only for the identical original asset and crop',async t=>{
 const f=await setup(t);const attempts=f.create({fetchImpl:async()=>{throw new Error('unknown response');}});await attempts.start(f.args);
 const corrected={...f.fixture.snapshot,id:stableUuid('twice-corrected'),contentHash:'e'.repeat(64),provenance:{reviewedReferenceId:stableUuid('first-correction')}};
 assert.equal((await attempts.capability(corrected)).attempt,undefined);
 let inspected;const linked=await attempts.capability(corrected,{isDescendant:async ancestor=>{inspected=ancestor;return true;}});assert.equal(inspected,f.fixture.sourceReferenceId);assert.equal(linked.attempt.identity.sourceReferenceId,f.fixture.sourceReferenceId);assert.equal(linked.attemptSourceReferenceId,f.fixture.sourceReferenceId);assert.equal(linked.canStart,false);
 for(const changed of [{...corrected,assetId:stableUuid('copied-asset')},{...corrected,endSample:15000},{...corrected,sha256:'f'.repeat(64)}])assert.equal((await attempts.capability(changed,{isDescendant:async()=>true})).attempt,undefined);
 assert.equal((await attempts.capability({...corrected,id:stableUuid('unrelated-same-source')},{isDescendant:async()=>false})).attempt,undefined);
});
test('durable cancellation before budget reservation proves a fresh slot is still available without redispatch',async t=>{
 const f=await setup(t),waiting=deferred(),ready=deferred();const attempts=f.create({verify:async()=>{ready.resolve();await waiting.promise;return {model:'gpt-audio-1.5',modelVersion:f.policy.modelVersion};}});const pending=attempts.start(f.args);await ready.promise;await f.create().cancel(f.args);waiting.resolve();assert.equal((await pending).status,'cancelled');assert.equal(f.calls,0);const capability=await f.create().capability(f.fixture.snapshot);assert.equal(capability.canStart,true);assert.equal(capability.budgetStatus,undefined);assert.equal(f.calls,0);
});
