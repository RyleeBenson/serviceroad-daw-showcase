import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {startCompositionRun} from '../src/phase-a-composer.mjs';
import {claimCompositionRun,checkpointCompositionRun,recordCompositionProviderAttempt} from '../src/phase-a-repository.mjs';
import {selectCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest} from '../src/composition-plan-conformance-citation-repair.mjs';
import {citationRecoveryFixture,envelope,evidence} from './helpers/citation-repair-recovery-fixture.mjs';
import {fakeSqlRunStateRow,fakeSqlStoredState} from './helpers/composition-run-state-sql.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

// Real public route, SQL claim/checkpoint/event functions, and start/worker code.
// SQL, evidence storage, and the provider transport below are entirely synthetic.
const hash=value=>sha256Hex(stableJson(value));
const clone=value=>structuredClone(value);
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const disabledProbe=process.env.CITATION_PUBLIC_DISABLED_PROBE==='1';

function fixture(){
  const f=citationRecoveryFixture();
  const row={RunId:f.run.id,SongId:f.run.songId,ReviewId:f.run.reviewId,Status:f.run.status,
    StateJson:stableJson(f.run.state),LeaseToken:null,LeaseExpiresAt:null,ProposalId:null,
    CreatedAt:new Date(),UpdatedAt:new Date()};
  const receipts=new Map(),events=[],requests=[],workers=[];
  let providerCalls=0,completedEventHold=null,heldCompletion=false,failWorkerReads=false,readsUnavailable=false;
  const providerEntered=deferred(),providerRelease=deferred(),completionWritten=deferred();
  const view=()=>({id:row.RunId,songId:row.SongId,reviewId:row.ReviewId,status:row.Status,
    proposalId:row.ProposalId,leaseExpiresAt:row.LeaseExpiresAt?.toISOString()??null,
    state:JSON.parse(row.StateJson)});
  function seed(receipt){
    receipts.set(`${receipt.attemptId}:${receipt.eventType}`,clone(receipt));
    const attempt=JSON.parse(row.StateJson).attempts.find(item=>item.id===receipt.attemptId);
    events.push({AttemptEventId:crypto.randomUUID(),EventOrdinal:events.length+1,SongId:row.SongId,
      RunId:row.RunId,AttemptId:receipt.attemptId,Stage:attempt.stage,AttemptNumber:attempt.attempt,
      EventType:receipt.eventType,PayloadJson:stableJson(receipt.payload),CreatedAt:new Date()});
  }
  seed(envelope(row.RunId,f.selection.sourceAttemptId,'started',{input:f.request.input,instructions:f.request.instructions,leaseToken:f.run.leaseToken}));
  for(const receipt of [f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt])seed(receipt);
  class Connection{
    async query(statement,input={}){
      if(statement.startsWith('SELECT RunId,SongId,ReviewId'))return{recordset:[fakeSqlRunStateRow(row)]};
      if(statement.startsWith('SELECT p.PlanId'))return{recordset:[{PlanId:row.SongId,SongId:row.SongId,
        CurrentRevisionId:f.run.state.baseRevisionId,DocumentJson:stableJson(f.run.state.planDocument),VersionNumber:1,
        SchemaVersion:2,PlanCreatedAt:new Date(),PlanUpdatedAt:new Date(),RevisionCreatedAt:new Date(),Origin:'user_edit'}]};
      if(statement.startsWith('SELECT r.ReferenceId'))return{recordset:[]};
      if(statement.startsWith('SELECT * FROM dbo.MusicalPlanReviews'))return{recordset:[{ReviewId:row.ReviewId,
        SongId:row.SongId,PlanRevisionId:f.run.state.baseRevisionId,PlanSha256:f.run.state.planSha256,
        ReferenceSetSha256:f.run.state.referenceSetSha256,CreatedAt:new Date(),IsEngineeringDecision:true}]};
      if(statement.startsWith("UPDATE dbo.CompositionRuns SET Status='running'")){
        row.StateJson=fakeSqlStoredState(input.stateGzip);row.Status='running';row.LeaseToken=input.token;
        row.LeaseExpiresAt=new Date(Date.now()+30*60*1000);return{recordset:[]};
      }
      if(statement.startsWith('UPDATE dbo.CompositionRuns SET StateJson=')){
        const owns=row.Status==='running'&&row.LeaseToken===input.token&&row.LeaseExpiresAt>new Date();
        if(owns){row.StateJson=fakeSqlStoredState(input.stateGzip);row.Status=input.status;
          row.LeaseExpiresAt=new Date(Date.now()+30*60*1000);}
        return{recordset:[{Updated:owns?1:0}]};
      }
      if(statement==='SELECT AttemptId,Stage,AttemptNumber,EventType,PayloadJson FROM dbo.CompositionRunProviderAttemptEvents WITH(UPDLOCK,HOLDLOCK) WHERE SongId=@song AND RunId=@run AND AttemptId IN (@source,@failed,@repair);'){
        return {recordset:events.filter(event=>event.SongId===input.song&&event.RunId===input.run&&[input.source,input.failed,input.repair].includes(event.AttemptId))};
      }
      if(statement.startsWith('SELECT * FROM dbo.CompositionRunProviderAttemptEvents WITH'))return{recordset:
        events.filter(event=>event.RunId===input.run&&event.AttemptId===input.attempt&&event.EventType===input.type)};
      if(statement.startsWith('SELECT RunId FROM dbo.CompositionRuns'))return{recordset:[{RunId:row.RunId}]};
      if(statement.startsWith('INSERT dbo.CompositionRunProviderAttemptEvents')){
        const event={AttemptEventId:input.id,EventOrdinal:events.length+1,SongId:input.song,RunId:input.run,
          AttemptId:input.attempt,Stage:input.stage,AttemptNumber:input.number,EventType:input.type,
          PayloadJson:input.payload,CreatedAt:input.created};events.push(event);return{recordset:[event]};
      }
      throw Error(`Unexpected synthetic SQL: ${statement}`);
    }
  }
  class Transaction extends Connection{async begin(){}async commit(){}async rollback(){}}
  class Request{constructor(connection){this.connection=connection;this.values={};}
    input(name,_type,value){this.values[name]=value;return this;}
    query(statement){return this.connection.query(statement,this.values);}}
  const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:1},UniqueIdentifier:'uuid',
    VarBinary:n=>n,VarChar:n=>n,NVarChar:n=>n,DateTime2:n=>n,Int:'int',MAX:'max'};
  const sqlOptions={Sql,database:operation=>operation(new Connection())};
  const readEvent=async input=>{
    if(readsUnavailable)throw Error('Synthetic receipt reader unavailable after admission');
    return clone(receipts.get(`${input.attemptId}:${input.eventType}`)??null);
  };
  const evidenceStore={readEvent,readEventReadOnly:readEvent,append:async input=>{
    const receipt=envelope(input.runId,input.attemptId,input.eventType,input.payload),key=`${input.attemptId}:${input.eventType}`;
    if(receipts.has(key))assert.equal(stableJson(receipts.get(key)),stableJson(receipt),'Receipts are immutable');
    else receipts.set(key,clone(receipt));
  }};
  const repo={getCompositionRun:async()=>view(),listCompositionRuns:async()=>[view()],listMusicReferences:async()=>[],
    getPlanReviewState:async()=>({baseRevisionId:f.run.state.baseRevisionId,review:{id:row.ReviewId},
      contentHash:f.run.state.planSha256,referenceSetSha256:f.run.state.referenceSetSha256}),
    listCompositionProviderAttempts:async()=>events.map(event=>({id:event.AttemptEventId,runId:event.RunId,
      attemptId:event.AttemptId,stage:event.Stage,attemptNumber:event.AttemptNumber,eventType:event.EventType,
      payload:JSON.parse(event.PayloadJson)})),
    claimCompositionRun:input=>claimCompositionRun(input,sqlOptions),
    checkpointCompositionRun:input=>checkpointCompositionRun(input,sqlOptions),
    cancelCompositionRun:async()=>{row.Status='cancelled';return view();},
    recordCompositionProviderAttempt:async input=>{
      const result=await recordCompositionProviderAttempt(input,sqlOptions);
      if(input.eventType==='completed'&&completedEventHold&&!heldCompletion){
        heldCompletion=true;completionWritten.resolve();await completedEventHold.promise;
      }
      return result;
    }};
  const repairOutput=()=>{
    const request=JSON.parse(row.StateJson).citationRepairRecoveryMode.repairRequest;
    const value={...Object.fromEntries(Object.keys(request.schema.properties).filter(key=>key!=='additions').map(key=>[key,request.input[key]])),
      additions:request.input.missingPassingCoverage.map(item=>({requirementId:item.requirementId,addEventIds:['ending:entry']}))};
    return{value,evidence:evidence(request,value)};
  };
  const options={repo,song:async()=>({id:row.SongId}),
    plan:async()=>({songId:row.SongId,currentRevision:{id:f.run.state.baseRevisionId,document:{schemaVersion:2,notes:'Synthetic retained Song'}}}),
    ownerEvidence:{isAttested:async()=>false,attest:async()=>assert.fail('No owner-evidence mutation is allowed')},
    compositionEvidence:evidenceStore,
    start:(run,scope={})=>{
      if(failWorkerReads)readsUnavailable=true;
      const promise=startCompositionRun(run,{...scope,repo,evidenceStore,observe:()=>{},
        invoke:async input=>{providerCalls++;assert.equal(disabledProbe,false,'Inference is forbidden in disabled reconciliation');
          await input.beforeDispatch?.();providerEntered.resolve();await providerRelease.promise;return repairOutput();},
        begin:async()=>assert.fail('No proposal may begin'),save:async()=>assert.fail('No proposal may save')});
      workers.push(promise);return promise;
    }};
  async function route(method,action='',body){
    const request={method,pathname:`/v1/songs/${row.SongId}/composition-runs/${row.RunId}${action?`/${action}`:''}`,body};
    requests.push(request);return dispatchPhaseARoute(request,options);
  }
  function retainInterruptedCompletion(){
    const run=view();run.state=selectCompositionCitationRepairRecovery({run,...f.selection});
    const decision=run.state.citationRepairRecoveryMode;
    run.state.attempts.push({id:decision.recoveryAttemptId,stage:decision.stage,attempt:0,status:'started',
      startedAt:new Date().toISOString(),citationRepairRecoveryDecisionId:decision.id});
    row.StateJson=stableJson(run.state);row.Status='cancelled';
    seed(envelope(row.RunId,decision.recoveryAttemptId,'started',{
      input:decision.repairRequest.input,instructions:decision.repairRequest.instructions,leaseToken:f.run.leaseToken}));
    const result=repairOutput();seed(envelope(row.RunId,decision.recoveryAttemptId,'completed',{output:result.value,evidence:result.evidence}));
  }
  return{...f,row,view,route,events,receipts,workers,requests,providerEntered,providerRelease,completionWritten,
    retainInterruptedCompletion,failReceiptReadsAfterClaim:()=>{failWorkerReads=true;},
    list:()=>dispatchPhaseARoute({method:'GET',pathname:`/v1/songs/${row.SongId}/composition-runs`},options),
    routeRequest:request=>dispatchPhaseARoute(request,options),
    get providerCalls(){return providerCalls;},holdCompletion(){completedEventHold=deferred();return completedEventHold;}};
}

test('public repair → Stop → retained completion → explicit reconciliation uses a new lease and no second provider call',
  {skip:disabledProbe,timeout:15000},async()=>{
    const f=fixture(),initial=clone(f.run.state),hold=f.holdCompletion();
    const eligible=await f.route('GET','repair-citations');assert.equal(eligible.body.status,'eligible');
    await f.route('POST','repair-citations',{...eligible.body.candidate,reason:'Repair the saved negative review citations once.'});
    await f.providerEntered.promise;
    const stop=await f.route('POST','cancel',{});assert.equal(stop.body.run.status,'cancelled');
    f.providerRelease.resolve();await f.completionWritten.promise;
    const stoppedState=f.row.StateJson,priorLease=f.row.LeaseToken;
    const status=await f.route('GET','repair-citations');assert.equal(status.body.status,'reconcilable');
    assert.equal(status.body.candidate.expectedStateSha256,hash(JSON.parse(stoppedState)));
    const accepted=await f.route('POST','reconcile-citations',status.body.candidate);assert.equal(accepted.status,202);
    assert.notEqual(f.row.LeaseToken,priorLease);
    await f.workers.at(-1);
    const reconciled=f.row.StateJson;
    hold.resolve();await f.workers[0];
    assert.equal(f.row.StateJson,reconciled,'The stale old worker must not overwrite reconciliation');
    const current=f.view();assert.equal(current.status,'review_required');assert.equal(f.providerCalls,1);
    assert.equal(current.state.attempts.length,initial.attempts.length+1);
    assert.deepEqual(current.state.attempts.slice(0,-1),initial.attempts);
    assert.deepEqual(current.state.composition,initial.composition);
    assert.equal(current.state.planConformance.status,'review_required');
    assert.deepEqual(current.state.planConformance.assessment.issues,f.value.issues);
    const used=await f.route('GET','repair-citations');assert.equal(used.body.status,'used');
    await assert.rejects(f.route('POST','reconcile-citations',status.body.candidate));
    assert.equal(f.providerCalls,1);
  });

test('public reconciliation works while inference is disabled',
  {skip:!disabledProbe,timeout:15000},async()=>{
    const f=fixture();f.retainInterruptedCompletion();
    const status=await f.route('GET','repair-citations');assert.equal(status.body.status,'reconcilable');
    const response=await f.route('POST','reconcile-citations',status.body.candidate);assert.equal(response.status,202);
    await f.workers.at(-1);assert.equal(f.providerCalls,0);assert.equal(f.view().status,'review_required');
    assert.equal(f.view().state.planConformance.status,'review_required');
  });

test('disabled-inference public reconciliation is checked in a fresh process',
  {skip:disabledProbe,timeout:20000},()=>{
    const env={...process.env,CONTROL_PROVIDER_DISPATCH_ENABLED:'false',CONTROL_COMPOSER_DISPATCH_ENABLED:'false',CITATION_PUBLIC_DISABLED_PROBE:'1'};
    delete env.NODE_TEST_CONTEXT;
    const child=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern=^public reconciliation works while inference is disabled$',fileURLToPath(import.meta.url)],
      {env,encoding:'utf8',timeout:15000});
    assert.equal(child.status,0,child.stdout+child.stderr);
    assert.match(child.stdout,/ok 1 - public reconciliation works while inference is disabled/);
    assert.match(child.stdout,/# pass 1\b/);assert.match(child.stdout,/# fail 0\b/);
  });

test('generic selected-run GET and Stop responses expose no retained receipt or lease data',
  {skip:disabledProbe},async()=>{
    const f=fixture();f.retainInterruptedCompletion();
    for(const response of [await f.route('GET'),await f.route('POST','cancel',{}),await f.list()]){
      const text=JSON.stringify(response.body);
      for(const secret of [f.run.leaseToken,JSON.stringify(f.failedReceipt.payload.evidence.stream.partialText).slice(1,-1)])assert.ok(!text.includes(secret));
      assert.doesNotMatch(text,/"(?:leaseToken|partialText|sourceReceipt|failedStartedReceipt|failedReceipt|repairRequest|sourceRequest)"/);
    }
  });

test('receipt-reader failure after public reconciliation admission holds the run instead of stranding a live lease',
  {skip:disabledProbe},async()=>{
    const f=fixture();f.retainInterruptedCompletion();
    const before=clone(f.view().state),status=await f.route('GET','repair-citations');
    assert.equal(status.body.status,'reconcilable');f.failReceiptReadsAfterClaim();
    const response=await f.route('POST','reconcile-citations',status.body.candidate);assert.equal(response.status,202);
    await f.workers.at(-1);const current=f.view();
    assert.equal(current.status,'review_required');assert.ok(current.state.failure);
    assert.deepEqual(current.state.attempts,before.attempts);
    assert.deepEqual(current.state.composition,before.composition);assert.equal(f.providerCalls,0);
  });

test('public eligibility preserves a genuine passing verdict and stale admission remains rejected',
  {skip:disabledProbe},async()=>{
    const f=fixture();f.value.status='pass';f.value.issues=[];
    for(const assessment of f.value.requirementAssessments)assessment.status='pass';
    f.sourceReceipt.payload={output:f.value,evidence:evidence(f.request,f.value)};
    f.sourceReceipt.payloadSha256=hash(f.sourceReceipt.payload);
    f.run.state.attempts[0].outputSha256=hash(f.value);
    const request=buildCompositionPlanConformanceCitationRepairRequest({request:f.request,
      planDocument:f.run.state.planDocument,composition:f.run.state.composition,
      value:f.value,evidence:f.sourceReceipt.payload.evidence});
    Object.assign(f.failedStartedReceipt.payload,{input:request.input,instructions:request.instructions});
    f.failedStartedReceipt.payloadSha256=hash(f.failedStartedReceipt.payload);
    Object.assign(f.failedReceipt.payload.evidence,{input:request.input,instructions:request.instructions,
      requestSha256:request.providerRequestSha256,responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}});
    f.failedReceipt.payloadSha256=hash(f.failedReceipt.payload);
    for(const receipt of [f.sourceReceipt,f.failedStartedReceipt,f.failedReceipt]){
      f.receipts.set(`${receipt.attemptId}:${receipt.eventType}`,clone(receipt));
      f.events.find(event=>event.AttemptId===receipt.attemptId&&event.EventType===receipt.eventType).PayloadJson=stableJson(receipt.payload);
    }
    f.row.StateJson=stableJson(f.run.state);const before=f.row.StateJson;
    const status=await f.route('GET','repair-citations');assert.equal(status.body.status,'eligible');assert.ok(status.body.candidate);assert.equal(f.row.StateJson,before);
    await assert.rejects(f.route('POST','repair-citations',{
      expectedStateSha256:'0'.repeat(64),baseRevisionId:f.run.state.baseRevisionId,reviewId:f.run.reviewId,
      sourceAttemptId:f.selection.sourceAttemptId,failedRepairAttemptId:f.selection.failedRepairAttemptId,
      reason:'Try the citation repair once.'}));
    assert.equal(f.row.StateJson,before);assert.equal(f.providerCalls,0);assert.equal(f.sourceReceipt.payload.output.status,'pass');
  });

test('real workspace buttons traverse public repair, Stop, eligibility, and zero-call recovery end to end',
  {skip:disabledProbe,timeout:25000},async()=>{
    const web=fileURLToPath(new URL('../../../apps/web/',import.meta.url));
    const webRequire=createRequire(path.join(web,'package.json'));
    const {Window}=await import(pathToFileURL(webRequire.resolve('happy-dom')));
    const {build}=await import(pathToFileURL(webRequire.resolve('vite')));
    const {svelte}=await import(pathToFileURL(webRequire.resolve('@sveltejs/vite-plugin-svelte')));
    const output=await mkdtemp(path.join(tmpdir(),'citation-public-ui-'));
    const root=path.join(web,'test/citation-repair-fixture'),win=new Window({url:'http://localhost/'});
    const previous=new Map(),set=(key,value)=>{previous.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});};
    const f=fixture(),hold=f.holdCompletion(),http=[];let component,detachFixture;
    try{
      await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],
        resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,
          lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
      for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLTextAreaElement','Event','CustomEvent','MouseEvent','MutationObserver'])set(key,key==='window'?win:win[key]);
      set('getComputedStyle',win.getComputedStyle.bind(win));set('requestAnimationFrame',win.requestAnimationFrame.bind(win));set('cancelAnimationFrame',win.cancelAnimationFrame.bind(win));
      set('fetch',async(url,options={})=>{
        const target=new URL(String(url),'http://localhost/'),method=options.method||'GET';
        http.push({method,path:target.pathname,body:options.body?JSON.parse(options.body):undefined});
        assert.ok(target.pathname.startsWith(`/control/v1/songs/${f.run.songId}/`),'Only this synthetic Song may be addressed');
        if(target.pathname.endsWith('/coproducer/history'))return Response.json({proposals:[],messages:[]});
        const result=await f.routeRequest({method,pathname:target.pathname.slice('/control'.length),
          query:Object.fromEntries(target.searchParams),body:options.body?JSON.parse(options.body):undefined});
        assert.ok(result,`Unexpected route ${target.pathname}`);return Response.json(result.body,{status:result.status});
      });
      const built=await import(pathToFileURL(path.join(output,'fixture.mjs')));detachFixture=built.detachFixture;
      document.body.innerHTML='<main id="target"></main>';
      component=built.attachFixture(document.querySelector('#target'),{initialRun:f.view(),nextRun:f.view(),initialSongId:f.run.songId,
        baseRevisionId:f.run.state.baseRevisionId,reviewId:f.run.reviewId,
        wholePlan:{songId:f.run.songId,currentRevision:{id:f.run.state.baseRevisionId,revisionNumber:1,document:{schemaVersion:2,notes:'Synthetic retained Song'}}}});
      const button=(name,selector='button')=>[...document.querySelectorAll(selector)].find(item=>item.textContent.trim()===name);
      const wait=async(predicate,label)=>{const until=Date.now()+7000;while(!predicate()){if(Date.now()>until)throw Error(`${label}: ${document.body.textContent}`);await new Promise(done=>setTimeout(done,5));}};
      const click=async(name,selector='button')=>{await wait(()=>button(name,selector)&&!button(name,selector).disabled,name);button(name,selector).click();};
      await click('Finish review details','.citation-repair button');await f.providerEntered.promise;
      await click('Stop and keep saved work');await wait(()=>f.row.Status==='cancelled','Stop persisted');
      f.providerRelease.resolve();await f.completionWritten.promise;
      await click('Check progress','.citation-repair button');await click('Restore saved review details','.citation-repair button');
      await wait(()=>f.view().state.planConformance?.status==='review_required','Negative report reattached');
      await wait(()=>document.body.textContent.includes('The review details are saved. The musical feedback is unchanged.'),'UI confirms stored result');
      const resultState=f.row.StateJson;hold.resolve();await Promise.all(f.workers);
      assert.equal(f.row.StateJson,resultState);assert.equal(f.providerCalls,1);assert.equal(f.row.Status,'review_required');
      assert.deepEqual(http.filter(request=>request.method==='POST').map(request=>request.path.split('/').at(-1)),
        ['repair-citations','cancel','reconcile-citations']);
      assert.deepEqual(f.view().state.planConformance.assessment.issues,f.value.issues);
    }finally{
      hold.resolve();f.providerRelease.resolve();if(component)await detachFixture(component);
      await win.happyDOM.close();for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
      await rm(output,{recursive:true,force:true});
    }
  });
