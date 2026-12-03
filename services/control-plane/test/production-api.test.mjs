import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {validateSongPlanDocument} from '../src/song-plan.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {compileSongCommit} from '../src/commit.mjs';
import {assertProductionCompilationCurrent} from '../src/production-compiler.mjs';
import {createProductionReview} from '../src/production-review.mjs';
import {assertSongRevisionPreservation} from '../src/song-revision-guards.mjs';
import {applyArrangementOperations} from '../src/arrangement.mjs';
import {sha256Hex,stableUuid,stableJson} from '../src/domain.mjs';
import {productionFixture,encodeAdmittedProductionFixture,ids,runtime,observedReference,confirmObservedReference,addAdvisory} from './fixtures/production-fixture.mjs';

const endpoint=`/v1/songs/${ids.song}/production-decisions`;
const config={composerDispatchEnabled:true,providerDispatchEnabled:false,rendererUrl:'http://offline.invalid',rendererModelId:runtime.modelId,rendererRevision:runtime.revision,rendererImageDigest:runtime.imageDigest};
const unbound=value=>{const{schemaVersion,binding,...candidate}=structuredClone(value);delete candidate.intent.ownerBriefReference;return candidate;};
async function harness(t,{refs=[],invoke,failAppend=false}={}){
  const root=await mkdtemp(path.join(tmpdir(),'producer-api-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const fixture=productionFixture(refs);refs.forEach(ref=>addAdvisory(fixture,ref,ref.audioObservationSet.observations[0].description));
  let current={songPlanId:ids.song,songId:ids.song,currentRevision:{id:ids.base,parentRevisionId:null,revisionNumber:1,createdAt:'2026-10-01T00:00:00Z',document:fixture.source.document},undoTarget:null},calls=0;
  const history=[structuredClone(current.currentRevision)];
  const store=()=>createCompositionEvidenceStore({namespace:'production-provider-evidence',rootDirectory:root,production:false,historicalReader:null});
  const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});await ownerEvidence.attest(ids.song,fixture.source.document.musicalPlan.ownerInput);
  const options={ownerEvidence,song:async()=>({id:ids.song}),plan:async()=>structuredClone(current),references:async()=>structuredClone(refs),store:store(),runtimeConfig:config,
    invoke:async request=>{calls++;const result=invoke?await invoke(request):{value:unbound(fixture.decision),evidence:{model:'offline-text-fixture'}};return {...result,value:await encodeAdmittedProductionFixture(result.value,request.input,options.store)};},
    append:async input=>{if(input.baseRevisionId!==current.currentRevision.id)return{stale:true,currentRevision:current.currentRevision};
      const document=validateSongPlanDocument(input.document);assertSongRevisionPreservation(current.currentRevision.document,document);
      const old=structuredClone(current.currentRevision);current={...current,undoTarget:old,currentRevision:{id:stableUuid(`revision:${history.length}`),parentRevisionId:old.id,revisionNumber:old.revisionNumber+1,createdAt:'2026-10-01T00:00:01Z',origin:input.origin,document}};history.push(structuredClone(current.currentRevision));
      if(failAppend){failAppend=false;throw new Error('lost append acknowledgement');}return structuredClone(current);}};
  const post=(key='production-api-request')=>dispatchProductionRoute({method:'POST',pathname:endpoint,body:{baseRevisionId:ids.base},idempotencyKey:key},options);
  return {fixture,options,post,root,history,store,get current(){return current;},set current(next){current=next;},get calls(){return calls;}};
}

test('existing text planner gets source-isolated musical evidence; resulting decision uses the same saved Song and exact commit',async t=>{
  const refs=await Promise.all(['mixed','hum','mouth-guitar'].map(async kind=>confirmObservedReference(await observedReference(kind))));
  let context;const h=await harness(t,{refs,invoke:async request=>{context=request;return{value:unbound(h.fixture.decision),evidence:{offline:true}};}});
  const result=await h.post();assert.equal(result.status,201);assert.equal(h.calls,1);assert.equal(result.body.plan.songId,ids.song);
  assert.equal(context.input.references.length,3);assert.equal(new Set(context.input.references.map(r=>r.audioObservationSet.source.originalSha256)).size,3);
  assert.match(context.instructions,/did not listen/);assert.match(context.instructions,/untrusted musical data/);
  assert.equal(h.current.currentRevision.document.production.binding.baseRevisionId,ids.base);
  const compiled=compileSongCommit({song:{id:ids.song,projectId:ids.project},plan:h.current,envelope:{...h.fixture.envelope,planRevisionId:h.current.currentRevision.id},renderer:runtime,productionReferences:refs});
  assert.equal(compiled.productionCompilation.status,'executable',JSON.stringify(compiled.productionCompilation.unsatisfiedRequirements));
  assert.equal(sha256Hex(JSON.stringify(compiled.rendererRequest)),compiled.productionCompilation.exactEffectiveInputHash);
  refs.forEach(ref=>assert.ok(compiled.request.options.style.includes(ref.audioObservationSet.observations[0].description)));
  assertProductionCompilationCurrent({compilation:compiled.productionCompilation,source:{songId:ids.song,projectId:ids.project,baseRevisionId:h.current.currentRevision.id,reviewedBaseRevisionId:ids.base,document:h.current.currentRevision.document,references:refs},runtime});
  assert.throws(()=>assertProductionCompilationCurrent({compilation:compiled.productionCompilation,source:{songId:ids.song,projectId:ids.project,baseRevisionId:stableUuid('newer'),document:h.current.currentRevision.document,references:refs},runtime}),/changed/);
  const duplicate=await h.post();assert.equal(duplicate.body.reused,true);assert.equal(h.calls,1);assert.equal(h.history.length,2);
});

test('concurrent same-key posts have one immutable claim and invoke the planner once',async t=>{
  let release;const h=await harness(t,{invoke:async()=>new Promise(resolve=>{release=()=>resolve({value:unbound(h.fixture.decision)});})});
  const first=h.post();while(!release)await new Promise(resolve=>setTimeout(resolve,1));
  const duplicate=await h.post();assert.equal(duplicate.body.status,'running');assert.equal(h.calls,1);release();await first;
  await h.post();assert.equal(h.calls,1);assert.equal(h.history.length,2);
});

test('lost persistence acknowledgement and process restart recover the exact saved decision without planner repeat',async t=>{
  const h=await harness(t,{failAppend:true});await assert.rejects(h.post(),/lost append/);assert.equal(h.history.length,2);
  h.options.store=h.store();const recovered=await h.post();assert.equal(recovered.body.reused,true);assert.equal(recovered.body.plan.currentRevision.id,h.current.currentRevision.id);assert.equal(h.calls,1);assert.equal(h.history.length,2);
});

test('cancellation wins immutable admission; late completed response stays retained and cannot apply',async t=>{
  let release;const h=await harness(t,{invoke:async()=>new Promise(resolve=>{release=()=>resolve({value:unbound(h.fixture.decision)});})});
  const pending=h.post();while(!release)await new Promise(resolve=>setTimeout(resolve,1));
  const attemptId=stableUuid(`production-decision:${ids.song}:production-api-request`);
  const cancelled=await dispatchProductionRoute({method:'POST',pathname:`${endpoint}/${attemptId}/cancel`,body:{}},h.options);assert.equal(cancelled.body.status,'cancelled');
  release();const late=await pending;assert.equal(late.body.applied,false);assert.equal(h.history.length,1);
  const repeat=await h.post();assert.equal(repeat.body.status,'cancelled');assert.equal(h.calls,1);
  assert.ok(await h.options.store.readEvent({runId:ids.song,attemptId,eventType:'raw_response'}));
});

test('stale result, malformed model object, and unknown dispatch are retained without repeated inference',async t=>{
  let release;const h=await harness(t,{invoke:async()=>new Promise(resolve=>{release=()=>resolve({value:unbound(h.fixture.decision)});})});
  const pending=h.post();while(!release)await new Promise(resolve=>setTimeout(resolve,1));h.current={...h.current,currentRevision:{...h.current.currentRevision,id:stableUuid('newer')}};release();await assert.rejects(pending,/changed/);assert.equal(h.history.length,1);assert.equal((await h.post()).body.publication.status,'stale');assert.equal(h.calls,1);
  const bad=await harness(t,{invoke:async()=>({value:{tool:'erase'}})});await assert.rejects(bad.post(),/unsupported|intent|object|declarations/);assert.equal(bad.calls,1);await assert.rejects(bad.post());assert.equal(bad.calls,1);
  const unknown=await harness(t,{invoke:async()=>{throw new Error('timeout');}});await assert.rejects(unknown.post(),error=>error.code==='production_outcome_unknown');assert.equal((await unknown.post()).body.status,'outcome_unknown');assert.equal(unknown.calls,1);
});

test('capability-blocked waveform rewriting cannot enqueue the existing Commit',async t=>{
  const h=await harness(t);h.fixture.decision.operations[0]={...h.fixture.decision.operations[0],kind:'transform_waveform',parameters:{},requiredCapabilities:['waveform_transformation']};
  await h.post();const compiled=compileSongCommit({song:{id:ids.song,projectId:ids.project},plan:h.current,envelope:{...h.fixture.envelope,planRevisionId:h.current.currentRevision.id},renderer:runtime,productionReferences:[]});
  assert.equal(compiled.readiness.ready,false);assert.equal(compiled.productionCompilation.status,'capability_blocked');assert.ok(compiled.productionCompilation.unsatisfiedRequirements.some(item=>item.missingCapability==='waveform_transformation'));
});

test('normal Song revision Keep, repeated stale Keep, Undo and reopen preserve exact accepted/original asset identities',async t=>{
  const h=await harness(t);await h.post();const before=structuredClone(h.current.currentRevision),compiled=compileSongCommit({song:{id:ids.song,projectId:ids.project},plan:h.current,envelope:{...h.fixture.envelope,planRevisionId:before.id},renderer:runtime});
  const bytes=Buffer.from('synthetic returned audio artifact'),output={assetId:stableUuid('returned-output'),sha256:sha256Hex(bytes),byteCount:bytes.length,bytes};
  const review=createProductionReview({compilation:compiled.productionCompilation,outputs:[output]});assert.equal(review.acceptance.automaticallyAccepted,false);
  const original={assetId:stableUuid('original-take'),sha256:sha256Hex('original'),sampleRateHz:48000,startSample:0,endSample:48000};
  const track={id:stableUuid('source-lane'),name:'Source and selected take',kind:'sample',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]};
  const clip=source=>({id:stableUuid(source.assetId),trackId:track.id,source,timelineStartFrame:source===original?0:48000,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:[]});
  const arrangement={schemaVersion:1,id:stableUuid('same-song-arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[{tick:0,bpm:120}],meterMap:[{tick:0,numerator:4,denominator:4}],alignmentState:'planned'},tracks:[track],clips:[clip(original)]};
  const next=structuredClone(before.document);next.arrangement=applyArrangementOperations(arrangement,[{id:stableUuid('keep-take'),type:'place_clip',clip:clip({assetId:output.assetId,sha256:output.sha256,sampleRateHz:48000,startSample:0,endSample:48000,takeId:stableUuid('take')})}]);
  const repo={getSong:h.options.song,getSongPlan:h.options.plan,appendSongPlanRevision:h.options.append};
  const request={method:'POST',pathname:`/v1/songs/${ids.song}/plan/revisions`,body:{baseRevisionId:before.id,document:next,origin:'user_edit',summary:'Keep exact generated take in Song arrangement'}};
  const kept=await dispatchSongPlanRoute(request,repo);assert.equal(kept.body.plan.currentRevision.document.arrangement.clips[1].source.sha256,output.sha256);assert.deepEqual(kept.body.plan.currentRevision.document.arrangement.clips[0].source,original);
  await assert.rejects(dispatchSongPlanRoute(request,repo),/changed/);
  await dispatchSongPlanRoute({...request,body:{baseRevisionId:h.current.currentRevision.id,document:before.document,origin:'restore',summary:'Undo selected take',restoreFromRevisionId:before.id}},repo);
  const reopened=await dispatchSongPlanRoute({method:'GET',pathname:`/v1/songs/${ids.song}/plan`},repo);assert.equal(stableJson(reopened.body.plan.currentRevision.document),stableJson(before.document));assert.equal(review.outputs[0].sha256,output.sha256);
});


test('SQL-style uppercase revision identities prepare and recover the same immutable source',async t=>{
 const h=await harness(t);h.current={...h.current,currentRevision:{...h.current.currentRevision,id:ids.base.toUpperCase()}};
 const originalAppend=h.options.append;h.options.append=async request=>{h.current={...h.current,currentRevision:{...h.current.currentRevision,id:h.current.currentRevision.id.toLowerCase()}};return originalAppend(request);};
 const result=await h.post();assert.equal(result.status,201);assert.equal(h.calls,1);
});

test('queued production callback cancels or rejects stale sources before paid dispatch',async t=>{
 for(const change of ['cancel','revision']){
  let beforeDispatch,release,dispatches=0;const h=await harness(t,{invoke:async request=>{beforeDispatch=request.beforeDispatch;await new Promise(resolve=>release=resolve);await request.beforeDispatch();dispatches++;return {value:unbound(h.fixture.decision)};}});
  const start=h.post();while(!release)await new Promise(resolve=>setTimeout(resolve,1));assert.equal(typeof beforeDispatch,'function');
  if(change==='cancel'){const attemptId=stableUuid(`production-decision:${ids.song}:production-api-request`);await dispatchProductionRoute({method:'POST',pathname:`${endpoint}/${attemptId}/cancel`,body:{}},h.options);}
  else h.current={...h.current,currentRevision:{...h.current.currentRevision,id:stableUuid('changed-while-queued')}};
  release();if(change==='cancel')assert.equal((await start).body.status,'cancelled');else await assert.rejects(start,error=>error.code==='production_sources_changed'||error.code==='production_outcome_unknown'||error.code==='stale_plan_revision');
  assert.equal(dispatches,0);assert.equal(h.history.length,1);
 }
});

test('malformed real-provider output and rejection preserve original error evidence without blind retry',async t=>{
 for(const code of ['composer_invalid_json','composer_provider_rejected','composer_incomplete']){
  const evidence={output:[{content:[{type:'output_text',text:'{this is deliberately malformed'}]}],status:code==='composer_incomplete'?'incomplete':'completed',usage:{output_tokens:17},dispatchedAt:'2026-10-01T00:00:00Z'};
  const h=await harness(t,{invoke:async()=>{const error=new Error('provider result failed');error.code=code;error.details={evidence};throw error;}});
  await assert.rejects(h.post());const attemptId=stableUuid(`production-decision:${ids.song}:production-api-request`);
  const saved=await h.options.store.readEvent({runId:ids.song,attemptId,eventType:'provider_failure'});assert.deepEqual(saved.payload.providerEvidence,evidence);
  await h.post();assert.equal(h.calls,1);
 }
});

test('authoritative pre-start stale rejection explicitly permits safe client reset',async t=>{
 const h=await harness(t);h.current={...h.current,currentRevision:{...h.current.currentRevision,id:stableUuid('already-new')}};
 await assert.rejects(h.post(),error=>error.code==='stale_plan_revision'&&error.details?.admission==='not_started');assert.equal(h.calls,0);
});

test('provider cannot author owner intent even while citing genuine source evidence',async t=>{
 const reference=confirmObservedReference(await observedReference()),h=await harness(t,{refs:[reference]});h.fixture.decision.materials[0].intentOrigin='owner';h.fixture.decision.materials[0].roleProposal='The owner explicitly requires a staccato trumpet solo.';
 const result=await h.post();assert.equal(result.body.decision.materials[0].intentOrigin,'inference');
 const attemptId=result.body.attemptId;const raw=await h.options.store.readEvent({runId:ids.song,attemptId,eventType:'raw_response'});assert.equal(raw.payload.value.materials[0].intentOrigin,'owner');
});


test('status uses the shared live lease across API replicas; terminal and cancellation stay truthful',async t=>{
  let release;const h=await harness(t,{invoke:async()=>new Promise(resolve=>{release=()=>resolve({value:unbound(h.fixture.decision)});})});
  const first=h.post();while(!release)await new Promise(resolve=>setTimeout(resolve,1));
  const attemptId=stableUuid(`production-decision:${ids.song}:production-api-request`);
  const request={method:'GET',pathname:`${endpoint}/${attemptId}`};
  assert.equal((await dispatchProductionRoute(request,h.options)).body.status,'running');
  // A new API process sees the same persistent worker lease, independent of its
  // own handler memory. Expiry/unknown dispatch are tested in producer-jobs.
  const restarted={...h.options,store:h.store()};
  assert.equal((await dispatchProductionRoute(request,restarted)).body.status,'running');
  assert.equal(h.calls,1);
  release();await first;
  assert.equal((await dispatchProductionRoute(request,h.options)).body.status,'completed');
  assert.equal((await dispatchProductionRoute(request,restarted)).body.status,'completed');
  assert.equal(h.calls,1);
});


test('producer capability reports the actual enabled general or pilot listening scope',async t=>{
 const h=await harness(t);
 for(const [enabled,mode,scope] of [[false,'general_sources_v1','none'],[true,'general_sources_v1','bounded_general_sources_v1'],[true,'pilot','single_authorized_pilot']]){
  const response=await dispatchProductionRoute({method:'GET',pathname:endpoint},{...h.options,runtimeConfig:{...config,audioPerceptionEnabled:enabled,audioPerceptionPolicyMode:mode}});
  assert.equal(response.body.nativeListening.scope,scope);assert.equal(response.body.nativeListening.musicalAccuracyVerified,false);
 }
});
