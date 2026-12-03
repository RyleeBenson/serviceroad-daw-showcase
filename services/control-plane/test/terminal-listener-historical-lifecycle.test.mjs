import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildFixture, hash, clone, id } from './helpers/terminal-listener-fixture.mjs';
import { observeAudioPlan, executeAudioPlan, audioPlanAction } from '../src/audio-plan-worker.mjs';
import { observeAudioPlanTerminalListenerFailure } from '../src/audio-plan-source-listening.mjs';
import { predecessorListeningAdmissionInput } from '../src/audio-plan-predecessor-listening.mjs';
import { assertPredecessorListeningAdmission, assertPredecessorListeningHistoricalObservation } from '../src/phase-a-repository.mjs';
import { assertAudioPlanAdmissionBinding, buildAudioPlanAdmission } from '../src/audio-plan-contract.mjs';
import { publishAudioPlanCheckpoint } from '../src/plan-audio-step-publication.mjs';
import { dispatchConversationAudioRoute } from '../src/conversation-audio-api.mjs';
import { dispatchCoproducerRoute } from '../src/coproducer-api.mjs';

// The real repository validators run against SELECT-only local fixture rows.
// No mock admission success can hide current-revision or full-reference-set coupling.
export function sqlSnapshot({songId, historicalRevision, currentRevision, references, workbench}) {
  const state={songId,historicalRevision:clone(historicalRevision),currentRevision:clone(currentRevision),references:clone(references),workbench:clone(workbench),queries:[],readError:null};
  class Request {
    values={}; input(name,_type,value){this.values[name]=value;return this;}
    async query(sql){
      state.queries.push(sql);assert.match(sql,/^\s*SELECT\b/);assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|MERGE|EXEC|DROP|ALTER)\b/i);
      if(state.readError)throw state.readError;
      assert.equal(this.values.song.toLowerCase(),state.songId.toLowerCase());
      if(sql.includes('FROM dbo.PlanRevisions r')){
        assert.match(sql,/ON p\.PlanId=r\.PlanId/);assert.match(sql,/p\.SongId=@song AND r\.PlanRevisionId=@revision/);
        const r=state.historicalRevision;return {recordset:r?[{SongId:state.returnedSongId??state.songId,PlanRevisionId:r.id,DocumentJson:JSON.stringify(r.document)}]:[]};
      }
      if(sql.includes('FROM dbo.SongPlans p')){const r=state.currentRevision;return {recordset:r?[{SongId:state.songId,CurrentRevisionId:r.id,DocumentJson:JSON.stringify(r.document)}]:[]};}
      if(sql.includes('FROM dbo.MusicReferenceSnapshots r'))return {recordset:state.references.map(r=>({ReferenceId:r.id,ContentHash:r.contentHash,SnapshotJson:JSON.stringify(r),CreatedAt:r.createdAt}))};
      if(sql.includes('FROM dbo.Assets a')){const w=state.workbench.assets.find(w=>w.asset.id.toLowerCase()===this.values.asset.toLowerCase());return {recordset:w?[{AssetId:w.asset.id,Sha256:w.asset.sha256,ByteCount:w.asset.byteCount,Channels:w.asset.channels,ContentType:w.asset.contentType,SampleCount:w.sampleCount,DecodeSampleRateHz:w.decodeSampleRateHz}]:[]};}
      if(sql.includes('FROM dbo.AudioRegions')){const r=state.workbench.regions.find(r=>r.id.toLowerCase()===this.values.region.toLowerCase());return {recordset:r?[{SourceAssetId:r.sourceAssetId,StartSample:r.startSample,EndSample:r.endSample,SampleRateHz:r.sampleRateHz}]:[]};}
      throw Error('Unsupported local SELECT shape');
    }
  }
  const Sql={Request,UniqueIdentifier:'uuid',ISOLATION_LEVEL:{SERIALIZABLE:'snapshot-only'},Transaction:class{async begin(){}async commit(){}async rollback(){}}};
  return {state,options:{Sql,database:async fn=>fn(null)}};
}
async function fixture(){
  const f=await buildFixture(),db=sqlSnapshot({songId:f.record.songId,historicalRevision:f.revision,currentRevision:f.revision,references:f.references,workbench:await f.options.listAudioWorkbench()});
  const state=f.record.steps[f.record.activeStepId].music.sourceListeningGate;
  const input=predecessorListeningAdmissionInput(state,state.binding.dependencies.map(d=>d.source));
  const options={...f.options,getSongPlan:async()=>({songId:f.record.songId,currentRevision:clone(db.state.currentRevision)}),
    listMusicReferences:async()=>clone(db.state.references),references:async()=>clone(db.state.references),
    assertPredecessorListeningHistoricalObservation:q=>assertPredecessorListeningHistoricalObservation(q,db.options),
    assertPredecessorListeningAdmission:q=>assertPredecessorListeningAdmission(q,db.options)};
  return {...f,db,input,options};
}
async function freshCheckpoint(f,index){
  const old=f.db.state.currentRevision,immutable=f.record.immutable;
  const request={...clone(immutable.request),baseRevisionId:old.id,requestKey:`fresh-historical-${index}`};
  const message={...clone(f.message),id:id(`fresh-historical-message-${index}`),context:{...clone(f.message.context),baseRevisionId:old.id,requestSha256:hash(request),requestKey:request.requestKey}};
  const admission=buildAudioPlanAdmission({song:immutable.song,baseRevision:old,thread:immutable.thread,message,request,audioContext:immutable.audioContext,references:f.db.state.references,source:{song:immutable.song}});
  const action=audioPlanAction({song:immutable.song,started:{message,thread:immutable.thread},request,admission});
  const plan={...clone(f.record.plan),title:`New independent request ${index}`};
  const checkpoint=await publishAudioPlanCheckpoint({action,admission,plan,expectedRevision:old},{getSongPlanPublication:async()=>null,appendSongPlanRevision:async(input,{publication})=>{const publishedRevision={id:id(`fresh-historical-revision-${index}`),document:clone(input.document)};return {songId:f.record.songId,currentRevision:clone(publishedRevision),publishedRevision,publication:{...publication,status:'saved'}};}});
  f.db.state.currentRevision=clone(checkpoint.plan.currentRevision);return {action,checkpoint};
}
const observe=f=>observeAudioPlan(f.action,f.options);
const unchanged=f=>hash({record:f.record,events:[...f.events],references:f.references});
const noSideEffects=f=>assert.deepEqual(f.counters,{writes:0,transport:0,network:0,recovery:0,providerPost:0});

test('real SQL historical proof stays terminal through two independently compiled later Song checkpoints',async()=>{
  const f=await fixture(),before=unchanged(f),initial=await observe(f);
  assert.equal(initial.status,'blocked');assert.equal(initial.canContinue,false);
  for(let i=1;i<=2;i++){
    const fresh=await freshCheckpoint(f,i);assert.notEqual(fresh.action.id,f.action.id);
    assert.notEqual(f.db.state.currentRevision.id,f.revision.id);
    assert.notEqual(hash(f.db.state.currentRevision.document),hash(f.revision.document));
    await assert.rejects(assertPredecessorListeningAdmission(f.input,f.db.options),e=>e.code==='perception_inputs_changed');
    const observed=await observe(f);assert.equal(observed.status,'blocked');assert.equal(observed.canContinue,false);
    assert.deepEqual(observed.terminalListenerFailure,initial.terminalListenerFailure);
    assert.deepEqual(observed.error,initial.error);assert.deepEqual(observed.planningDiagnostics,initial.planningDiagnostics);
    const list=(await dispatchConversationAudioRoute({method:'GET',pathname:`/v1/songs/${f.action.songId}/coproducer/actions`},f.repository,f.options)).body;
    const detail=(await dispatchConversationAudioRoute({method:'GET',pathname:`/v1/songs/${f.action.songId}/coproducer/actions/${f.action.id}`},f.repository,f.options)).body.action;
    for(const projected of [list.actions[0],detail])assert.deepEqual(projected.terminalListenerFailure,initial.terminalListenerFailure);
    const file=readFileSync(new URL('../../../apps/web/src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
    const expression=file.match(/\$: songAudioInFlight = ([^;]+);/)[1];
    const inFlight=Function('invalidProposalRevisionInFlight','songAudioUncertain','songAudioActions','continuationOutstanding',`return ${expression}`);
    assert.equal(inFlight(false,false,list.actions,()=>false),false);
  }
  assert.equal(unchanged(f),before);noSideEffects(f);
});

test('later additive references do not invalidate historical status, but still prevent old execution admission',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);
  f.db.state.references.push({id:id('new-independent-reference'),contentHash:hash('new-independent-reference')});
  assert.equal((await observe(f)).nativeListenerOutcome,'not_dispatched');
  await assert.rejects(assertPredecessorListeningAdmission(f.input,f.db.options),e=>e.code==='perception_inputs_changed');noSideEffects(f);
});

test('fresh-key proposal still reaches persistence boundary after newer Song revision without a provider call',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);assert.equal((await observe(f)).status,'blocked');let reached=0;
  const boundary=Error('Stop before local request persistence'),{requestKey,...body}=clone(f.record.immutable.request);body.baseRevisionId=f.db.state.currentRevision.id;
  const repository={...f.repository,beginCoproducerRequest:async args=>{await args.beforePersistRequest?.();assert.equal(args.requestKey,'next-after-later-revision');reached++;throw boundary;}};
  await assert.rejects(dispatchCoproducerRoute({method:'POST',pathname:`/v1/songs/${f.record.songId}/coproducer/proposals`,body,idempotencyKey:'next-after-later-revision'},repository,{...f.options,audioPlanStore:{...f.options.audioPlanStore,find:async()=>null},propose:()=>{f.counters.providerPost++;throw Error('No provider authorized');}}),e=>e===boundary);
  assert.equal(reached,1);noSideEffects(f);
});

test('same native identity and old parent remain non-replayable after revision advancement',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);const before=unchanged(f);
  const result=await f.engine.start(f.startArgs.get(f.target().attemptId));assert.equal(result.status,'outcome_unknown');assert.equal(result.eligibleForAdmission,false);
  let finished;const settled=new Promise(resolve=>{finished=resolve;});
  const pending=await executeAudioPlan(f.action,{...f.options,notifyWorker:finished});assert.equal(pending.status,'running');assert.equal(pending.canContinue,false);
  await settled;const old=await executeAudioPlan(f.action,f.options);assert.equal(old.canContinue,false);
  const observed=await observe(f);assert.equal(observed.status,'blocked');assert.equal(observed.terminalListenerFailure.providerRedispatchAllowed,false);
  assert.equal(unchanged(f),before);noSideEffects(f);
});

const historyCases={foreignSong:r=>r.returnedSongId=id('foreign-returned-song'),missing:r=>r.historicalRevision=null,revision:r=>r.historicalRevision.id=id('wrong-history-revision'),document:r=>r.historicalRevision.document={changed:true},source:r=>r.workbench.assets[0].asset.sha256='0'.repeat(64),sampleCount:r=>r.workbench.assets[0].sampleCount=1,requiredReferenceMissing:r=>r.references=[],requiredReferenceChanged:r=>r.references[0].contentHash='0'.repeat(64),serviceError:r=>r.readError=Error('read unavailable')};
for(const [name,mutate]of Object.entries(historyCases))test(`historical source proof fails closed after later revision: ${name}`,async()=>{
  const f=await fixture();await freshCheckpoint(f,1);mutate(f.db.state);const observed=await observe(f);
  assert.equal(observed.status,'outcome_unknown');assert.equal(observed.terminalListenerFailure,undefined);noSideEffects(f);
});
for(const name of ['duplicateRequired','duplicatePending','malformedRequiredHash','malformedPendingHash','wrongSong'])test(`historical repository rejects ${name}`,async()=>{
  const f=await fixture(),input=clone(f.input);
  if(name==='duplicateRequired')input.referenceIdentities.push(clone(input.referenceIdentities[0]));
  if(name==='duplicatePending')input.pendingReferenceIdentities=[clone(input.referenceIdentities[0])];
  if(name==='malformedRequiredHash')input.referenceIdentities[0].contentHash='bad';
  if(name==='malformedPendingHash')input.pendingReferenceIdentities=[{id:id('bad-pending-reference'),contentHash:'bad'}];
  if(name==='wrongSong')f.db.state.songId=id('foreign-history-song');
  await assert.rejects(assertPredecessorListeningHistoricalObservation(input,f.db.options));noSideEffects(f);
});

test('authenticated original owner request is checked before and after terminal proof',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);
  for(const changeAt of [1,2]){
    let reads=0;const options={...f.options,records:async()=>{reads++;return [{...clone(f.message),content:reads===changeAt?'Changed owner request':f.message.content}];}};
    assert.equal((await observeAudioPlan(f.action,options)).status,'outcome_unknown');assert.equal(reads,changeAt);
  }
  const proofOptions={...f.options,readRecord:async()=>clone(f.record),verifyCurrent:async()=>clone(f.revision)};
  assert.equal(await observeAudioPlanTerminalListenerFailure(f.record,proofOptions),null);
  const immutable=f.record.immutable;
  proofOptions.verifyAuthority=async record=>assertAudioPlanAdmissionBinding(record.immutable.admission,{song:immutable.song,baseRevision:immutable.baseRevision,thread:immutable.thread,message:f.message,request:immutable.request,audioContext:immutable.audioContext,references:immutable.admission.references});
  proofOptions.verifyCurrent=async()=>{throw Error('Historical proof must not read current execution eligibility');};
  assert.ok(await observeAudioPlanTerminalListenerFailure(f.record,proofOptions));noSideEffects(f);
});

test('historical authority or parent changes during the second observation remain fail-closed',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);let calls=0;
  const observed=await observeAudioPlan(f.action,{...f.options,assertPredecessorListeningHistoricalObservation:async input=>{calls++;const result=await f.options.assertPredecessorListeningHistoricalObservation(input);if(calls===1)f.db.state.historicalRevision.document={changed:true};return result;}});
  assert.equal(observed.status,'outcome_unknown');assert.equal(calls,2);noSideEffects(f);
});


test('optional historical reference can be absent but if present must have its exact retained hash',async()=>{
  const f=await fixture(),input=clone(f.input),pending={id:id('historical-pending-reference'),contentHash:hash('historical-pending-reference')};
  input.pendingReferenceIdentities=[pending];assert.equal((await assertPredecessorListeningHistoricalObservation(input,f.db.options)).observed,true);
  f.db.state.references.push(clone(pending));assert.equal((await assertPredecessorListeningHistoricalObservation(input,f.db.options)).observed,true);
  f.db.state.references.at(-1).contentHash='0'.repeat(64);await assert.rejects(assertPredecessorListeningHistoricalObservation(input,f.db.options),e=>e.code==='perception_inputs_changed');noSideEffects(f);
});

test('later current revision may change during terminal observation without changing its historical proof',async()=>{
  const f=await fixture(),initial=await observe(f);let calls=0;
  const observed=await observeAudioPlan(f.action,{...f.options,assertPredecessorListeningHistoricalObservation:async input=>{const result=await f.options.assertPredecessorListeningHistoricalObservation(input);await freshCheckpoint(f,++calls);return result;}});
  assert.equal(calls,2);assert.deepEqual(observed.terminalListenerFailure,initial.terminalListenerFailure);noSideEffects(f);
});

test('second parent reread or newly active local worker prevents historical projection',async()=>{
  const f=await fixture();await freshCheckpoint(f,1);
  const options={...f.options,verifyAuthority:async()=>true,readRecord:async()=>clone(f.record)};
  let reads=0;assert.equal(await observeAudioPlanTerminalListenerFailure(f.record,{...options,readRecord:async()=>++reads===2?{...clone(f.record),updatedAt:'concurrent'}:clone(f.record)}),null);assert.equal(reads,2);
  let activity=0;assert.equal(await observeAudioPlanTerminalListenerFailure(f.record,{...options,isLocallyActive:()=>++activity===3}),null);assert.equal(activity,3);noSideEffects(f);
});
