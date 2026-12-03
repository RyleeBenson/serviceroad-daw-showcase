import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { providerDispatchSetting } from '../src/config.mjs';
import { providerDispatchEnabled } from '../src/provider-dispatch.mjs';
const service=new URL('../',import.meta.url);
test('production dispatch defaults disabled and malformed opt-in never enables dispatch',()=>{
  assert.equal(providerDispatchSetting({},true),false);assert.equal(providerDispatchSetting({},false),true);
  assert.equal(providerDispatchSetting({CONTROL_PROVIDER_DISPATCH_ENABLED:'true'},true),true);
  assert.equal(providerDispatchSetting({CONTROL_PROVIDER_DISPATCH_ENABLED:'false'},false),false);
  for(const value of ['','1','yes','TRUE',' false ','null'])assert.throws(()=>providerDispatchSetting({CONTROL_PROVIDER_DISPATCH_ENABLED:value},true));
  assert.equal(providerDispatchEnabled({production:true}),false);assert.equal(providerDispatchEnabled({production:true,providerDispatchEnabled:'true'}),false);
});
test('disabled Foundry, composition, queue and retry entry points reject before provider/SQL mutation while reads/local edits stay usable',()=>{
  const source=`
    import assert from 'node:assert/strict';
    const root=${JSON.stringify(service.href)};
    const load=name=>import(root+'src/'+name+'.mjs');
    const songId='11111111-1111-4111-8111-111111111111',runId='22222222-2222-4222-8222-222222222222';
    let calls=0;const forbidden=()=>{calls++;throw new Error('side effect');};
    const {invokePhaseALuna}=await load('phase-a-provider');
    const {invokeFoundryCoproducer}=await load('coproducer');
    const {verifyManagedDeployment}=await load('azure-deployment-verifier');
    const {extractLunaScorePage}=await load('music-reference-image');
    const {executeCompositionRun,startCompositionRun}=await load('phase-a-composer');
    const {dispatchCoproducerRoute}=await load('coproducer-api');
    const {dispatchPhaseARoute}=await load('phase-a-api');
    const {dispatchCommitRoute}=await load('commit-api');const {dispatchPreviewRoute}=await load('preview-api');
    const repository=new Proxy({}, {get:()=>forbidden});
    const {createGeneration,acquireWorkerLease,claimNextJob,setJobRunning}=await load('repository');
    const {createCompositionRun,claimCompositionRun}=await load('phase-a-repository');
    const {createSongCommit}=await load('commit-repository');const {createPreviewSet}=await load('preview-repository');
    const attempts=[
      ()=>invokePhaseALuna({}, {credential:{getToken:forbidden},fetchImpl:forbidden,acquireSlot:forbidden}),
      ()=>invokeFoundryCoproducer({}, {credential:{getToken:forbidden},fetchImpl:forbidden}),
      ()=>verifyManagedDeployment({credential:{getToken:forbidden},fetchImpl:forbidden}),
      ()=>extractLunaScorePage({}, {invoke:forbidden}),()=>executeCompositionRun({}, {repo:repository,invoke:forbidden}),
      ()=>dispatchCoproducerRoute({method:'POST',pathname:'/v1/songs/'+songId+'/coproducer/proposals'},repository,{propose:forbidden}),
      ()=>dispatchCommitRoute({method:'POST',pathname:'/v1/songs/'+songId+'/commits'},repository),
      ()=>dispatchPreviewRoute({method:'POST',pathname:'/v1/songs/'+songId+'/preview-sets'},repository),
      ()=>createCompositionRun({}, {withDb:forbidden}),()=>claimCompositionRun({}, {withDb:forbidden}),()=>claimCompositionRun({resume:true,unknownStreamRecoveryAttemptId:runId}, {withDb:forbidden}),
      ()=>createGeneration({}),()=>createSongCommit({}),()=>createPreviewSet({}),()=>acquireWorkerLease('x',90000),()=>claimNextJob({}),()=>setJobRunning({})
    ];
    for(const suffix of ['composition-runs','composition-runs/'+runId+'/resume','composition-runs/'+runId+'/retry-unknown-section','composition-runs/'+runId+'/review','musical-plan'])attempts.push(()=>dispatchPhaseARoute({method:'POST',pathname:'/v1/songs/'+songId+'/'+suffix,body:{}},{repo:repository,song:forbidden,invoke:forbidden,start:forbidden}));
    for(const [index,attempt] of attempts.entries())await assert.rejects(attempt(),error=>index===1?error.code==='coproducer_preflight_not_dispatched'&&error.details.admissionCause==='provider_dispatch_disabled'&&error.details.transport.fetchInvoked===false:error.code==='provider_dispatch_disabled');
    const persisted=[];const terminal=await startCompositionRun({id:runId,songId,leaseToken:'fixture-claimed-lease'},{repo:{recordCompositionExecutionFailure:async input=>{persisted.push(input);return{recorded:true};}}});assert.equal(terminal.failure.code,'provider_dispatch_disabled');assert.equal(terminal.failurePersisted,true);assert.equal(persisted.length,1);assert.equal(persisted[0].leaseToken,'fixture-claimed-lease');assert.equal(persisted[0].failure.code,'provider_dispatch_disabled');assert.equal(calls,0);
    const {dispatchSongPlanRoute}=await load('song-plan-api');
    const local={getSong:async()=>({}),getSongPlan:async()=>({id:'saved'}),createSongPlan:async()=>({id:'new-local'})};
    assert.equal((await dispatchSongPlanRoute({method:'GET',pathname:'/v1/songs/'+songId+'/plan'},local)).body.plan.id,'saved');
    assert.equal((await dispatchSongPlanRoute({method:'POST',pathname:'/v1/songs/'+songId+'/plan',body:{}},local)).status,201);
    const {makeCompositionUnknownStreamRecoveryFixture}=await import(root+'test/helpers/composition-unknown-stream-recovery-fixture.mjs');
    const {referenceSetHash}=await load('musical-plan');const f=makeCompositionUnknownStreamRecoveryFixture();
    const savedRequest={id:runId,content:'Saved brief',context:{basePlanRevisionId:f.run.state.baseRevisionId,planningInput:{style:'Saved style',writeOriginalLyrics:false,referenceSetSha256:referenceSetHash([])}}};
    const recovered=await dispatchPhaseARoute({method:'POST',pathname:'/v1/songs/'+f.run.songId+'/musical-plan',body:{baseRevisionId:f.run.state.baseRevisionId,recoverRequestId:runId,acknowledgeUnfinishedPlanning:true}}, {
      song:async()=>({}),plan:async()=>({currentRevision:{id:f.run.state.baseRevisionId,document:f.planDocument}}),repo:{listMusicReferences:async()=>[]},
      planningRecovery:async()=>({request:savedRequest,candidateNotice:{context:{plannerResponse:{musicalPlan:f.planDocument.musicalPlan,draftLyrics:null},providerEvidence:{status:'completed'}}}}),
      planningEvidenceStore:{append:async()=>{}},beginPlan:async()=>({thread:{id:songId},message:{id:runId}}),notice:async()=>{},append:async input=>({currentRevision:{id:runId,document:input.document}}),invoke:forbidden
    });
    assert.equal(recovered.status,201);assert.equal(calls,0);
    console.log('disabled boundaries passed');
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:15000,env:{...process.env,NODE_ENV:'test',CONTROL_RUNTIME_MODE:'development',CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_API_HOST:'127.0.0.1',CONTROL_WORKER_HOST:'127.0.0.1'}});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/disabled boundaries passed/);
});

test('composer opt-in is separate, explicit and never broadens renderer dispatch',async()=>{
  const {composerDispatchSetting}=await import('../src/config.mjs');
  const {composerDispatchEnabled}=await import('../src/provider-dispatch.mjs');
  assert.equal(composerDispatchSetting({},true),false);
  assert.equal(composerDispatchSetting({CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_COMPOSER_DISPATCH_ENABLED:'true'},true),true);
  assert.equal(composerDispatchSetting({CONTROL_PROVIDER_DISPATCH_ENABLED:'true',CONTROL_COMPOSER_DISPATCH_ENABLED:'false'},true),false);
  for(const value of ['','1','TRUE',' true '])assert.throws(()=>composerDispatchSetting({CONTROL_COMPOSER_DISPATCH_ENABLED:value},true));
  assert.equal(composerDispatchEnabled({production:true}),false);
  assert.equal(composerDispatchEnabled({production:true,composerDispatchEnabled:'true'}),false);
  const source=`
    import assert from 'node:assert/strict';
    const root=${JSON.stringify(service.href)};
    const load=name=>import(root+'src/'+name+'.mjs');
    const {invokePhaseALuna}=await load('phase-a-provider');
    let calls=0;const result=await invokePhaseALuna({instructions:'Offline gate test',input:{},stream:false},{
      endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',
      credential:{getToken:async()=>({token:'synthetic-fixture-token'})},acquireSlot:async()=>async()=>{},
      verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),
      fetchImpl:async()=>{calls++;return Response.json({status:'completed',model:'gpt-6-luna',output:[{content:[{type:'output_text',text:'{"offline":true}'}]}]});}
    });
    assert.equal(calls,1);assert.equal(result.value.offline,true);
    const {createGeneration,acquireWorkerLease,claimNextJob,setJobRunning}=await load('repository');
    const {createSongCommit}=await load('commit-repository');const {createPreviewSet}=await load('preview-repository');
    for(const run of [()=>createGeneration({}),()=>createSongCommit({}),()=>createPreviewSet({}),()=>acquireWorkerLease('x',90000),()=>claimNextJob({}),()=>setJobRunning({})])await assert.rejects(run(),{code:'provider_dispatch_disabled'});
    console.log('composer only: simulated inference, renderer boundaries remain closed');
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',timeout:15000,env:{...process.env,NODE_ENV:'test',CONTROL_RUNTIME_MODE:'development',CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_COMPOSER_DISPATCH_ENABLED:'true'}});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/renderer boundaries remain closed/);
});
