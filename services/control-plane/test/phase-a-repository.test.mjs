import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {buildCompositionPlanConformanceRequest,validateCompositionPlanConformanceResponse} from '../src/composition-plan-conformance.mjs';
import {buildCompositionPlanConformanceCitationRepairRequest,buildCompositionPlanConformanceCitationRepairReport} from '../src/composition-plan-conformance-citation-repair.mjs';
import {sanitizeCompositionPlanConformanceCitations} from '../src/composition-plan-conformance-citation-repair.mjs';
import {selectCompositionCurrentReview,compositionCurrentReviewStage} from '../src/composition-review-current.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attestReviewedCompositionInTransaction,
  checkpointCompositionRun,
  getPlanReviewState,
  claimCompositionRun,
  updateCompositionRunRecovery,
  restoreCompositionRunCorrectionProof,
  completeCompositionRunWithProposalInTransaction,
  listCompositionProviderAttempts,
  recordCompositionProviderAttempt,
  replaceMusicReferenceAndRebindPlan
} from '../src/phase-a-repository.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';
import { encodeSqlJsonWireText } from '../src/sql-json-wire.mjs';
import { fakeSqlRunStateRow, fakeSqlStoredState } from './helpers/composition-run-state-sql.mjs';
import {buildLegacyManualContinuationRecoveryFixture} from './helpers/legacy-manual-continuation-recovery-fixture.mjs';

const ids={song:'e7e94142-1c1c-497e-96b5-103afc1c440d',revision:'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5',previous:'88d34579-a68a-4b09-bffd-6fa4bfb1e6b3',review:'539251ff-3c5c-4984-b207-0901542fbfe9',run:'a5899e64-3932-4c1b-b64f-4a3d988f93ee',lease:'38fc8158-85fd-45af-b554-7908c1c25a16',proposal:'92770cf6-9c0c-4f3f-a684-3fc97c9712a0',attempt:'5e8a13a9-cb08-4f54-86a4-36a4d77b0a82'};
const beat=n=>({n,d:1});

function plan(referenceId=null){
  const value={schemaVersion:1,brief:'A complete, compact composition.',style:'Percussion-forward',durationSeconds:8,parts:[{id:'drums',name:'Hand drums',role:'Carry the pulse',kind:'percussion',required:true}],occurrences:[{id:'a',name:'Opening',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched rhythmic dialogue',recurringIdeaIds:[],transitionIntent:'Carry the pulse'},{id:'b',name:'Ending',startBeat:beat(8),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched rhythmic dialogue',recurringIdeaIds:[],transitionIntent:'Stop together'}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],vocalTreatment:'Instrumental',lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'b',intent:'Stop together'},openChoices:[]};
  if(referenceId){const text='Exact';value.parts.push({id:'voice',name:'Voice',role:'Preserve this supplied text',kind:'vocal',required:false});value.lyrics=[{referenceId,sha256:sha256Hex(text),text,origin:'supplied',placements:[{occurrenceId:'a',partId:'voice',startBeat:beat(0),endBeat:beat(4),textStart:0,textEnd:text.length}]}];value.referenceUses=[{referenceId,role:'Preserve the source',exact:true,placements:[]}];value.protectedMaterial=[{referenceId,description:'Keep the imported source intact.'}];}
  return value;
}
const document=referenceId=>({schemaVersion:1,sectionDefinitions:[],sectionInstances:[],notes:'',musicalPlan:plan(referenceId)});

function fakeSql(state){
  class Connection {
    async query(statement,inputs={}){
      const normalized=statement.replace(/\s+/g,' ').trim();state.statements.push({statement:normalized,inputs});
      if(normalized.startsWith('SELECT p.PlanId'))return {recordset:[{PlanId:state.planId||ids.song,SongId:ids.song,PlanCreatedAt:state.planCreatedAt||new Date('2026-09-01T00:00:00Z'),PlanUpdatedAt:state.planUpdatedAt||new Date('2026-09-02T00:00:00Z'),CurrentRevisionId:state.currentRevisionId||ids.revision,DocumentJson:stableJson(state.currentDocument||document()),VersionNumber:state.versionNumber||3,ParentRevisionId:null,SchemaVersion:1,Origin:'user_edit',Summary:'Current plan',RestoreFromRevisionId:null,RevisionCreatedAt:new Date('2026-09-02T00:00:00Z')}]};
      if(normalized.startsWith('SELECT ids.ReferenceId'))return {recordset:state.originalSourceRows||[]};
      if(normalized.startsWith('SELECT r.ReferenceId'))return {recordset:state.activeReferences||[]};
      if(normalized.startsWith('SELECT * FROM dbo.MusicalPlanReviews')||normalized.startsWith('SELECT TOP(1) * FROM dbo.MusicalPlanReviews'))return {recordset:state.review?[state.review]:[]};
      if(normalized.startsWith('SELECT PayloadJson,Stage FROM dbo.CompositionRunProviderAttemptEvents')){
        const match=state.reviewCompletions?.find(event=>event.AttemptId?.toLowerCase()===inputs.attempt?.toLowerCase())
          ||state.reviewCompletion;
        return {recordset:match?[match]:[]};
      }
      if(normalized.startsWith('SELECT r.RunId'))return {recordset:state.run?[fakeSqlRunStateRow(state.run)]:[]};
      if(normalized.includes('FROM dbo.CompositionRuns')&&normalized.includes('StateJsonGzip'))return {recordset:state.run?[fakeSqlRunStateRow(state.run)]:[]};
      if(normalized.startsWith('SELECT * FROM dbo.CompositionRunProviderAttemptEvents WITH'))return {recordset:state.events.filter(event=>event.RunId===inputs.run&&event.AttemptId===inputs.attempt&&event.EventType===inputs.type)};
      if(normalized.startsWith('SELECT AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType,COMPRESS(PayloadJson) AS PayloadJsonGzip,CreatedAt FROM dbo.CompositionRunProviderAttemptEvents WHERE'))return {recordset:state.events.filter(event=>event.SongId===inputs.song&&event.RunId===inputs.run).sort((a,b)=>a.EventOrdinal-b.EventOrdinal).map(event=>{const {PayloadJson,...metadata}=event;return {...metadata,PayloadJsonGzip:encodeSqlJsonWireText(PayloadJson)};})};
      if(normalized.startsWith('SELECT * FROM dbo.CompositionRunProviderAttemptEvents WHERE'))return {recordset:state.events.filter(event=>event.SongId===inputs.song&&event.RunId===inputs.run).sort((a,b)=>a.EventOrdinal-b.EventOrdinal)};
      if(normalized.startsWith('SELECT RunId FROM dbo.CompositionRuns'))return {recordset:state.runExists===false?[]:[{RunId:inputs.run}]};
      if(normalized.startsWith('INSERT dbo.MusicReferenceSnapshots')){state.referenceInsert=inputs;return {recordset:[]};}
      if(normalized.startsWith('INSERT dbo.PlanRevisions')){state.revisionInsert=inputs;return {recordset:[]};}
      if(normalized.startsWith('UPDATE dbo.SongPlans')){state.currentRevisionId=inputs.revision;state.planUpdate=inputs;return {recordset:[]};}
      if(normalized.startsWith('INSERT dbo.CompositionRunProviderAttemptEvents')){const row={EventOrdinal:state.events.length+1,AttemptEventId:inputs.id,SongId:inputs.song,RunId:inputs.run,AttemptId:inputs.attempt,Stage:inputs.stage,AttemptNumber:inputs.number,EventType:inputs.type,PayloadJson:inputs.payload,CreatedAt:inputs.created};state.events.push(row);return {recordset:[row]};}
      if(normalized.startsWith('UPDATE dbo.CompositionRuns SET Status=\'completed\'')){state.publicationUpdate=inputs;return {recordset:[{Updated:state.allowPublication===false?0:1}]};}
      if(normalized.startsWith('UPDATE dbo.CompositionRuns SET Status=\'running\'')){state.claimUpdate=inputs;if(state.run)state.run.StateJson=fakeSqlStoredState(inputs.stateGzip);return {recordset:[]};}
      if(normalized.startsWith('UPDATE dbo.CompositionRuns SET StateJson=')){state.checkpointStatement=normalized;state.recoveryUpdate=inputs;return {recordset:[{Updated:state.checkpointUpdated===false?0:1}]};}
      throw new Error(`Unexpected SQL in repository test: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool){super();this.state=pool.state;}
    async begin(level){state.beginLevel=level;}
    async commit(){state.committed=true;}
    async rollback(){state.rolledBack=true;}
  }
  class Request {
    constructor(connection){this.connection=connection;this.values={};}
    input(name,_type,value){this.values[name]=value;return this;}
    query(statement){return this.connection.query(statement,this.values);}
  }
  const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'},UniqueIdentifier:'uuid',VarBinary:n=>`varbinary(${n})`,VarChar:n=>`varchar(${n})`,NVarChar:n=>`nvarchar(${n})`,DateTime2:n=>`datetime2(${n})`,Int:'int',SmallInt:'smallint',Bit:'bit',MAX:'max'};
  const pool=new Connection();pool.state=state;
  const database=operation=>operation(pool);
  return {Sql,database,pool,Connection,Request};
}

function state(overrides={}){return {statements:[],events:[],activeReferences:[],currentDocument:document(),currentRevisionId:ids.revision,versionNumber:3,allowPublication:true,...overrides};}
function referenceRow(id,snapshot){return {ReferenceId:id,ContentHash:'source-hash',SnapshotJson:stableJson(snapshot),CreatedAt:new Date('2026-09-01T00:00:00Z')};}

test('review lookup hashes active reference identities without reading snapshots or taking update locks',async()=>{
  const refs=[{ReferenceId:ids.previous.toUpperCase(),ContentHash:'a'.repeat(64),SnapshotJson:'This must never be parsed.'},{ReferenceId:ids.run.toUpperCase(),ContentHash:'b'.repeat(64),SnapshotJson:'This must never be parsed.'}];
  const expectedRefs=referenceSetHash(refs.map(r=>({id:r.ReferenceId.toLowerCase(),contentHash:r.ContentHash})));
  const doc=document(),expectedHash=planContentHash(doc),s=state({activeReferences:refs,currentDocument:doc,review:{ReviewId:ids.review,SongId:ids.song,PlanRevisionId:ids.revision,PlanSha256:expectedHash,ReferenceSetSha256:expectedRefs,IsEngineeringDecision:1,CreatedAt:new Date()}});
  const fake=fakeSql(s),result=await getPlanReviewState(ids.song,{database:fake.database,Sql:fake.Sql});
  assert.equal(result.contentHash,expectedHash);assert.equal(result.referenceSetSha256,expectedRefs);assert.equal(result.review.id,ids.review);
  assert.equal(s.beginLevel,'SERIALIZABLE');assert.equal(s.committed,true);
  assert.ok(s.statements.every(x=>!x.statement.includes('UPDLOCK')));
  const referenceQuery=s.statements.find(x=>x.statement.startsWith('SELECT r.ReferenceId'));
  assert.ok(!referenceQuery.statement.includes('SnapshotJson'));assert.match(referenceQuery.statement,/n.SupersedesReferenceId=r.ReferenceId/);
  const reviewQuery=s.statements.find(x=>x.statement.startsWith('SELECT TOP(1) * FROM dbo.MusicalPlanReviews'));
  assert.equal(reviewQuery.inputs.hash,expectedHash);assert.equal(reviewQuery.inputs.refs,expectedRefs);
});

test('reference supersession and all Plan reference bindings commit atomically',async()=>{
  const doc=document(ids.previous),s=state({currentDocument:doc,activeReferences:[referenceRow(ids.previous,{songId:ids.song,kind:'lyrics'})]});
  const fake=fakeSql(s),snapshot={schemaVersion:1,songId:ids.song,kind:'lyrics',text:'Exact',origin:'supplied',sha256:sha256Hex('Exact'),intendedRole:'Exact source',reviewState:'confirmed',provenance:{source:'reviewed'}};
  const result=await replaceMusicReferenceAndRebindPlan({songId:ids.song,baseRevisionId:ids.revision,snapshot,supersedesReferenceId:ids.previous},{database:fake.database,Sql:fake.Sql});
  assert.equal(s.committed,true);assert.equal(s.referenceInsert.previous,ids.previous);assert.ok(s.revisionInsert);assert.equal(s.planUpdate.revision,s.revisionInsert.revision);assert.equal(result.plan.currentRevision.id,s.revisionInsert.revision.toLowerCase());
  const rebound=JSON.parse(s.revisionInsert.document).musicalPlan;
  const nextId=result.reference.id;assert.equal(rebound.referenceUses[0].referenceId,nextId);assert.equal(rebound.protectedMaterial[0].referenceId,nextId);assert.equal(rebound.lyrics[0].referenceId,nextId);assert.equal(s.referenceInsert.hash,result.reference.contentHash);
});

test('stale Plan revision leaves the active reference and Plan untouched',async()=>{
  const s=state({currentRevisionId:'0c7cd5dd-a013-4853-91cf-3a0c54af9ae4'}),fake=fakeSql(s);
  const result=await replaceMusicReferenceAndRebindPlan({songId:ids.song,baseRevisionId:ids.revision,snapshot:{songId:ids.song,kind:'score'},supersedesReferenceId:ids.previous},{database:fake.database,Sql:fake.Sql});
  assert.equal(result.stale,true);assert.equal(s.referenceInsert,undefined);assert.equal(s.revisionInsert,undefined);assert.equal(s.committed,true);
});


test('external listener replacement checks the pinned reference hash inside the transaction',async()=>{
  const s=state({activeReferences:[referenceRow(ids.previous,{songId:ids.song,kind:'lyrics'})]}),fake=fakeSql(s);
  await assert.rejects(replaceMusicReferenceAndRebindPlan({songId:ids.song,baseRevisionId:ids.revision,snapshot:{songId:ids.song,kind:'lyrics'},supersedesReferenceId:ids.previous,expectedReferenceContentHash:'wrong-hash'},{database:fake.database,Sql:fake.Sql}),e=>e.code==='stale_reference');
  assert.equal(s.rolledBack,true);assert.equal(s.referenceInsert,undefined);
});
test('external listener replacement locks and rechecks original ownership and decoded frames before inserting',async()=>{
  const previous={songId:ids.song,kind:'audio',assetId:ids.run,sha256:'a'.repeat(64),byteCount:960044,startSample:0,endSample:240000,sampleRateHz:48000};
  for(const isLinked of [false,true]){
    const s=state({activeReferences:[referenceRow(ids.previous,previous)],originalSourceRows:[{ReferenceId:ids.previous,AssetId:ids.run,AssetSha256:previous.sha256,ByteCount:960044,ContentType:'audio/wav',IsLinked:isLinked,DecodedSampleRateHz:48000,DecodedSampleCount:240000}]}),fake=fakeSql(s);
    const pending=replaceMusicReferenceAndRebindPlan({songId:ids.song,baseRevisionId:ids.revision,snapshot:previous,supersedesReferenceId:ids.previous,expectedReferenceContentHash:'source-hash'},{database:fake.database,Sql:fake.Sql});
    if(isLinked){await pending;assert.ok(s.referenceInsert);assert.equal(s.committed,true);}else{await assert.rejects(pending,e=>e.code==='production_source_changed');assert.equal(s.referenceInsert,undefined);assert.equal(s.rolledBack,true);}
    assert.match(s.statements.find(x=>x.statement.startsWith('SELECT ids.ReferenceId')).statement,/SongAssets sa WITH\(UPDLOCK,HOLDLOCK\)/);
  }
});

function publicationState({leaseIsLive=1,status='running',leaseToken=ids.lease,allowPublication=true}={}){
  const doc=document(),planSha256=planContentHash(doc),references=[],referenceSha=referenceSetHash(references);
  const composition={schemaVersion:3,sourcePlanRevisionId:ids.revision,sourceIntegrity:{canonicalDocumentSha256:planSha256},provenance:{runId:ids.run,planReviewId:ids.review,referenceSetSha256:referenceSha,approvedPlanDocument:doc}};
  const compositionSha256=sha256Hex(stableJson(composition));
  const review={ReviewId:ids.review,SongId:ids.song,PlanRevisionId:ids.revision,PlanSha256:planSha256,ReferenceSetSha256:referenceSha,IsEngineeringDecision:false,CreatedAt:new Date('2026-09-01T00:00:00Z')};
  const run={RunId:ids.run,SongId:ids.song,ReviewId:ids.review,Status:status,LeaseToken:leaseToken,LeaseIsLive:leaseIsLive,StateJson:stableJson({baseRevisionId:ids.revision,planSha256,referenceSetSha256:referenceSha,planDocument:doc,composition,compositionSha256})};
  return {review,run,planSha256,referenceSha,compositionSha256,allowPublication,statements:[],events:[],currentDocument:doc,currentRevisionId:ids.revision};
}

test('proposal publication checks approved provenance and completes the run under its live lease',async()=>{
  const s=publicationState(),fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
  const result=await completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql});
  assert.equal(result.status,'completed');assert.equal(s.publicationUpdate.proposal,ids.proposal);assert.match(s.statements.at(-1).statement,/LeaseExpiresAt>SYSUTCDATETIME\(\)/);
});

test('proposal publication rejects a cancelled or expired worker before updating the run',async()=>{
  const s=publicationState({status:'cancelled',leaseIsLive:0}),fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
  await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql}),e=>e.code==='composition_lease_lost');
  assert.equal(s.publicationUpdate,undefined);
});

test('run checkpoints renew a live lease for thirty minutes and reject an expired owner',async()=>{
  const s=state(),fake=fakeSql(s),input={id:ids.run,leaseToken:ids.lease,state:{attempts:[]}};
  assert.equal(await checkpointCompositionRun(input,{database:fake.database,Sql:fake.Sql}),true);
  assert.match(s.checkpointStatement,/DATEADD\(minute,30,SYSUTCDATETIME\(\)\)/);assert.match(s.checkpointStatement,/LeaseExpiresAt>SYSUTCDATETIME\(\)/);
  s.checkpointUpdated=false;assert.equal(await checkpointCompositionRun(input,{database:fake.database,Sql:fake.Sql}),false);
});

test('invalid checkpoint JSON is rejected before any SQL statement without changing canonical hashes',async()=>{
  const s=state(),fake=fakeSql(s);
  await assert.rejects(checkpointCompositionRun({id:ids.run,leaseToken:ids.lease,state:{attachments:[{targetUnitIndex:undefined}]}},fake),
    error=>error.code==='invalid_composition_run_state');
  assert.equal(s.statements.length,0);
  const value={attachments:[{targetUnitIndex:0,replacesExistingUnit:false}]};
  await checkpointCompositionRun({id:ids.run,leaseToken:ids.lease,state:value},fake);
  assert.equal(fakeSqlStoredState(s.recoveryUpdate.stateGzip),stableJson(value));
});
test('provider attempt events persist after cancellation independently of the mutable run lease',async()=>{
  const s=state({runExists:true}),fake=fakeSql(s),createdAt=new Date('2026-09-29T22:00:00Z');
  const input={songId:ids.song,runId:ids.run,attemptId:ids.attempt,stage:'occurrence:a',attemptNumber:0,eventType:'completed',payload:{evidence:{responseId:'resp-1'},output:{events:[{midi:60}]}},createdAt};
  const saved=await recordCompositionProviderAttempt(input,{database:fake.database,Sql:fake.Sql});
  const exported=await listCompositionProviderAttempts({songId:ids.song,runId:ids.run},{database:fake.database,RequestClass:fake.Request,Sql:fake.Sql});
  assert.equal(saved.eventType,'completed');assert.equal(exported.length,1);assert.deepEqual(exported[0].payload,input.payload);
  const listQuery=s.statements.find(x=>x.statement.startsWith('SELECT AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType'))?.statement;
  assert.match(listQuery,/COMPRESS\(PayloadJson\) AS PayloadJsonGzip/);assert.doesNotMatch(listQuery,/SELECT \*/);assert.doesNotMatch(listQuery,/,PayloadJson(?:,|\s)/);
  const runCheck=s.statements.find(x=>x.statement.startsWith('SELECT RunId FROM dbo.CompositionRuns'))?.statement;
  assert.ok(runCheck);assert.doesNotMatch(runCheck,/Status|LeaseToken|LeaseExpiresAt/);
});

test('provider attempt history decodes compressed payloads without changing ordering or event content',async()=>{
  const createdAt=new Date('2026-09-29T22:00:00Z');
  const payloads=[
    {input:{instructions:'first'},evidence:{output:[{content:[{type:'output_text',text:'first'}]}]},output:{events:Array.from({length:400},(_,index)=>({id:`a:${index}`,note:'a repeated authored event payload'}))}},
    {input:{instructions:'second'},evidence:{output:[{content:[{type:'output_text',text:'second'}]}]},output:{events:Array.from({length:400},(_,index)=>({id:`b:${index}`,note:'another repeated authored event payload'}))}}
  ];
  const rows=payloads.map((payload,index)=>({EventOrdinal:index+1,AttemptEventId:index===0?ids.attempt:ids.proposal,SongId:ids.song,RunId:ids.run,
    AttemptId:index===0?ids.attempt:ids.proposal,Stage:`occurrence:${index}`,AttemptNumber:0,EventType:index===0?'completed':'validation_failed',
    PayloadJson:stableJson(payload),CreatedAt:createdAt}));
  const s=state({events:rows});
  const fake=fakeSql(s),exported=await listCompositionProviderAttempts({songId:ids.song,runId:ids.run},{database:fake.database,RequestClass:fake.Request,Sql:fake.Sql});
  assert.deepEqual(exported.map(item=>item.attemptId),[ids.attempt,ids.proposal]);
  assert.deepEqual(exported.map(item=>item.payload),payloads);
  assert.ok(rows.reduce((sum,row)=>sum+encodeSqlJsonWireText(row.PayloadJson).byteLength,0)<rows.reduce((sum,row)=>sum+Buffer.byteLength(row.PayloadJson,'utf16le'),0));
  const query=s.statements.find(item=>item.statement.startsWith('SELECT AttemptEventId,SongId,RunId,AttemptId,Stage,AttemptNumber,EventType'))?.statement;
  assert.match(query,/ORDER BY EventOrdinal/);assert.match(query,/COMPRESS\(PayloadJson\) AS PayloadJsonGzip/);assert.doesNotMatch(query,/SELECT \*/);
});

test('provider attempt event insert is idempotent only for byte-identical evidence',async()=>{
  const s=state({runExists:true}),fake=fakeSql(s),input={songId:ids.song,runId:ids.run,attemptId:ids.attempt,stage:'palette',attemptNumber:0,eventType:'started',payload:{startedAt:'2026-09-29T22:00:00Z'}};
  await recordCompositionProviderAttempt(input,{database:fake.database,Sql:fake.Sql});
  const duplicate=await recordCompositionProviderAttempt(input,{database:fake.database,Sql:fake.Sql});
  assert.equal(duplicate.reused,true);assert.equal(s.events.length,1);
  await assert.rejects(recordCompositionProviderAttempt({...input,payload:{startedAt:'different'}},{database:fake.database,Sql:fake.Sql}),e=>e.code==='composition_attempt_conflict');
});

function recoveryFixture(){
  const s=publicationState({status:'review_required'}),saved=JSON.parse(s.run.StateJson);
  saved.units=[{occurrenceId:'a',events:[{id:'a:entry'}]}];saved.attempts=[{id:ids.attempt,stage:'occurrence:b',status:'failed',validationFailed:true}];
  s.run.StateJson=stableJson(saved);return {s,saved,expectedStateSha256:sha256Hex(stableJson(saved))};
}
function correctionProofFixture(){
  const fx=buildLegacyManualContinuationRecoveryFixture(),r=fx.run;
  const s=state({currentDocument:r.state.planDocument,currentRevisionId:r.state.baseRevisionId,
    review:{ReviewId:r.reviewId,SongId:r.songId,PlanRevisionId:r.state.baseRevisionId,PlanSha256:r.state.planSha256,ReferenceSetSha256:r.state.referenceSetSha256,IsEngineeringDecision:true},
    run:{RunId:r.id,SongId:r.songId,ReviewId:r.reviewId,Status:r.status,StateJson:stableJson(r.state)}});
  const input={songId:r.songId,id:r.id,decisionId:fx.decisionId,expectedStateSha256:fx.expectedStateSha256,sourceState:fx.sourceState};
  return {fx,s,input};
}
test('legacy correction proof appends its authenticated frame without changing music, decisions, or run status',async()=>{
  const {fx,s,input}=correctionProofFixture(),fake=fakeSql(s);
  const result=await restoreCompositionRunCorrectionProof(input,fake);
  assert.equal(s.committed,true);assert.equal(result.status,fx.run.status);
  assert.equal(result.state.continuationRecoverySourceFrames.length,1);
  const remainder=structuredClone(result.state);delete remainder.continuationRecoverySourceFrames;
  assert.deepEqual(remainder,fx.run.state);
  assert.equal(s.planUpdate,undefined);assert.equal(s.publicationUpdate,undefined);
  assert.doesNotMatch(s.checkpointStatement,/Status=|LeaseToken=|LeaseExpiresAt=/);
  s.run.StateJson=fakeSqlStoredState(s.recoveryUpdate.stateGzip);delete s.recoveryUpdate;
  const repeated=await restoreCompositionRunCorrectionProof({...input,expectedStateSha256:sha256Hex(stableJson(result.state))},fake);
  assert.deepEqual(repeated.state,result.state);assert.equal(s.recoveryUpdate,undefined);
});
test('legacy correction proof rejects stale state, live run, stale approval, and altered original evidence without writes',async()=>{
  for(const scenario of ['state','running','approval','source']){
    const {s,input}=correctionProofFixture(),fake=fakeSql(s);
    if(scenario==='state')input.expectedStateSha256='0'.repeat(64);
    if(scenario==='running')s.run.Status='running';
    if(scenario==='approval')s.currentRevisionId=ids.previous;
    if(scenario==='source')input.sourceState.palette.developmentStrategy='Changed original evidence';
    await assert.rejects(restoreCompositionRunCorrectionProof(input,fake),error=>error.code===({
      state:'stale_composition_recovery',running:'composition_recovery_unavailable',approval:'plan_review_required',source:'continuation_recovery_stale'
    }[scenario]));
    assert.equal(s.recoveryUpdate,undefined);assert.equal(s.rolledBack,true);
  }
});
test('recovery decision commits under exact state and approval without publishing or changing saved work',async()=>{
  const {s,saved,expectedStateSha256}=recoveryFixture(),fake=fakeSql(s);
  const run=await updateCompositionRunRecovery({songId:ids.song,id:ids.run,expectedStateSha256,transform:r=>({...r.state,unitRecoveryDecisions:[{id:ids.proposal,status:'pending'}]})},fake);
  assert.equal(s.committed,true);assert.equal(run.status,'review_required');assert.deepEqual(run.state.units,saved.units);assert.deepEqual(run.state.attempts,saved.attempts);
  assert.match(s.checkpointStatement,/LeaseToken=NULL,LeaseExpiresAt=NULL/);assert.equal(s.planUpdate,undefined);assert.equal(s.publicationUpdate,undefined);
});
test('recovery rejects changed state, a live run, and mutations outside correction decisions',async()=>{
  for(const scenario of ['state','running','mutation']){
    const {s,expectedStateSha256}=recoveryFixture(),fake=fakeSql(s);if(scenario==='running')s.run.Status='running';
    await assert.rejects(updateCompositionRunRecovery({songId:ids.song,id:ids.run,expectedStateSha256:scenario==='state'?'0'.repeat(64):expectedStateSha256,transform:r=>scenario==='mutation'?{...r.state,units:[]}:{...r.state,unitRecoveryDecisions:[]}},fake),e=>e.code===({state:'stale_composition_recovery',running:'composition_recovery_unavailable',mutation:'invalid_composition_recovery'}[scenario]));
    assert.equal(s.recoveryUpdate,undefined);assert.equal(s.rolledBack,true);
  }
});
test('recovery rejects stale Plan approval before recording a decision',async()=>{
  const {s,expectedStateSha256}=recoveryFixture(),fake=fakeSql(s);s.currentRevisionId=ids.previous;
  await assert.rejects(updateCompositionRunRecovery({songId:ids.song,id:ids.run,expectedStateSha256,transform:r=>({...r.state,unitRecoveryDecisions:[]})},fake),e=>e.code==='plan_review_required');assert.equal(s.recoveryUpdate,undefined);
});
test('a pending correction prevents a concurrent resume without consuming an attempt',async()=>{
  const {s,saved}=recoveryFixture(),fake=fakeSql(s);saved.unitRecoveryDecisions=[{id:ids.proposal,status:'pending'}];s.run.StateJson=stableJson(saved);
  await assert.rejects(claimCompositionRun({songId:ids.song,id:ids.run,resume:true,acknowledgeUnknownOutcome:true},fake),e=>e.code==='composition_recovery_pending');assert.equal(s.recoveryUpdate,undefined);assert.equal(s.rolledBack,true);
});

test('SQL uppercase revision identities can claim their exact approved saved run without changing its document',async()=>{
  const {s,saved}=recoveryFixture();saved.baseRevisionId=ids.revision.toUpperCase();s.currentRevisionId=ids.revision.toUpperCase();s.run.StateJson=stableJson(saved);
  const originalDocument=stableJson(saved.planDocument),claimed=await claimCompositionRun({songId:ids.song,id:ids.run,resume:true},fakeSql(s));
  assert.equal(claimed.status,'running');assert.equal(claimed.state.baseRevisionId,ids.revision.toUpperCase());assert.equal(stableJson(claimed.state.planDocument),originalDocument);
  assert.equal(s.committed,true);assert.ok(s.claimUpdate);
});

test('a different uppercase revision is still rejected as stale approval',async()=>{
  const {s,saved}=recoveryFixture();saved.baseRevisionId=ids.previous.toUpperCase();s.run.StateJson=stableJson(saved);
  await assert.rejects(claimCompositionRun({songId:ids.song,id:ids.run,resume:true},fakeSql(s)),e=>e.code==='plan_review_required');assert.equal(s.claimUpdate,undefined);assert.equal(s.rolledBack,true);
});

test('manual review mode commits with the claimed lease and rejects a stale selection before writing',async()=>{
  for(const stale of [false,true]){
    const {s,saved}=recoveryFixture();
    saved.units=[{occurrenceId:'a'},{occurrenceId:'b'}];saved.compositionSha256='a'.repeat(64);saved.unitRecoveryDecisions=[{id:ids.proposal,status:'kept',source:{replacesExistingUnit:true}}];
    s.run.StateJson=stableJson(saved);
    const input={songId:ids.song,id:ids.run,resume:true,manualRecoveryOnly:true,recoveryStateSha256:stale?'0'.repeat(64):sha256Hex(stableJson(saved))};
    if(stale){await assert.rejects(claimCompositionRun(input,fakeSql(s)),e=>e.code==='stale_composition_recovery');assert.equal(s.claimUpdate,undefined);assert.equal(s.rolledBack,true);}
    else{const result=await claimCompositionRun(input,fakeSql(s));assert.equal(result.status,'running');assert.equal(result.state.manualRecoveryMode.decisionId,ids.proposal);assert.equal(result.state.manualRecoveryMode.mode,'manual_only');assert.deepEqual(JSON.parse(fakeSqlStoredState(s.claimUpdate.stateGzip)),result.state);assert.equal(s.committed,true);}
  }
});

test('recovery history cannot remove or rewrite an earlier kept decision',async()=>{
  for(const mutation of ['remove','reason','status']){
    const {s,saved}=recoveryFixture();saved.unitRecoveryDecisions=[{id:ids.proposal,status:'kept',reason:'Exact reviewed correction',reviewedAt:'2026-09-30T01:00:00Z'}];s.run.StateJson=stableJson(saved);const fake=fakeSql(s);
    await assert.rejects(updateCompositionRunRecovery({songId:ids.song,id:ids.run,expectedStateSha256:sha256Hex(stableJson(saved)),transform:r=>({...r.state,unitRecoveryDecisions:mutation==='remove'?[]:[{...r.state.unitRecoveryDecisions[0],...(mutation==='reason'?{reason:'Rewritten'}:{status:'pending'})}]})},fake),e=>e.code==='invalid_composition_recovery');assert.equal(s.recoveryUpdate,undefined);
  }
});
test('Keep and Dismiss change only pending status and decision timestamp',async()=>{
  for(const status of ['kept','dismissed']){
    const {s,saved}=recoveryFixture();saved.unitRecoveryDecisions=[{id:ids.proposal,status:'pending',reason:'Exact reviewed correction',correctedUnitSha256:'a'.repeat(64)}];s.run.StateJson=stableJson(saved);const fake=fakeSql(s);
    const result=await updateCompositionRunRecovery({songId:ids.song,id:ids.run,expectedStateSha256:sha256Hex(stableJson(saved)),transform:r=>({...r.state,unitRecoveryDecisions:[{...r.state.unitRecoveryDecisions[0],status,reviewedAt:'2026-09-30T01:00:00Z'}]})},fake);assert.equal(result.state.unitRecoveryDecisions[0].status,status);assert.equal(result.state.unitRecoveryDecisions[0].reason,saved.unitRecoveryDecisions[0].reason);
  }
});

test('new composition publication rejects missing or unsupported Plan-to-score proof',async()=>{
  for(const report of [null,{status:'pass',providerAttemptId:ids.attempt}]){
    const s=publicationState(),stored=JSON.parse(s.run.StateJson);stored.requiresPlanConformance=true;stored.planConformance=report;s.run.StateJson=stableJson(stored);
    const fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
    await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql}),e=>e.code==='composition_plan_conformance_required');
    assert.equal(s.publicationUpdate,undefined);
  }
});

function reviewedPublicationState(){
  const s=publicationState(),doc=s.currentDocument;
  const units=['a','b'].map(occurrenceId=>({schemaVersion:1,runId:ids.run,planRevisionId:ids.revision,planSha256:s.planSha256,occurrenceId,voices:[{id:`${occurrenceId}:kit`,partId:'drums',name:'Drums',kind:'percussion'}],events:[{id:`${occurrenceId}:entry`,partId:'drums',voiceId:`${occurrenceId}:kit`,startBeat:beat(0),durationBeats:beat(8),kind:'percussion',hitName:'tom'}],harmony:[],motifs:[],grooveMap:[],...(occurrenceId==='a'?{transition:{toOccurrenceId:'b',eventIds:['a:entry','b:entry']}}:{ending:{intent:'Stop together',eventIds:['b:entry']}})}));
  const composition=assembleCompositionV3({planDocument:doc,planRevisionId:ids.revision,planSha256:s.planSha256,runId:ids.run,planReviewId:ids.review,referenceSetSha256:s.referenceSha,units});
  const reviewRequest=buildCompositionPlanConformanceRequest({planDocument:doc,composition});
  const output={status:'pass',requirementAssessments:reviewRequest.requirements.map(r=>({requirementId:r.requirementId,status:'pass',eventIds:composition.events.filter(event=>r.occurrenceIds.includes(event.occurrenceId)).map(e=>e.id),reason:'These exact written percussion events meet this Plan commitment.'})),issues:[]};
  const evidence={responseId:'test-response',completedAt:new Date().toISOString(),requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,httpStatus:200,status:'completed',requestSha256:reviewRequest.providerRequestSha256,instructions:reviewRequest.instructions,input:reviewRequest.input,responseFormat:{type:'json_schema',name:'phase_a_music',schema:reviewRequest.schema,strict:true},output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(output)}]}]};
  const report=validateCompositionPlanConformanceResponse({request:reviewRequest,planDocument:doc,composition,value:output,evidence});
  const compositionSha256=sha256Hex(stableJson(composition));
  const state=JSON.parse(s.run.StateJson);Object.assign(state,{requiresPlanConformance:true,composition,compositionSha256,units,references:[],palette:{testPalette:'fixed'},
    attempts:[{id:ids.attempt,stage:`plan_conformance:${compositionSha256}`,status:'completed'}],
    planConformance:{...report,providerAttemptId:ids.attempt}});
  s.run.StateJson=stableJson(state);s.compositionSha256=state.compositionSha256;s.reviewCompletion={Stage:`plan_conformance:${state.compositionSha256}`,PayloadJson:stableJson({output,evidence})};return s;
}
function conformanceEvidence(request,value,responseId){
  return {responseId,completedAt:'2026-09-30T03:00:01.000Z',requestedModel:'gpt-6-luna',model:'gpt-6-luna-2026-09-22',
    resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,
    httpStatus:200,status:'completed',requestSha256:request.providerRequestSha256,instructions:request.instructions,input:request.input,
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true},
    output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]};
}
function reviewCurrentReceiptState({clearMode=false}={}){
  const s=reviewedPublicationState(),state=JSON.parse(s.run.StateJson);
  const selectionRun={id:ids.run,songId:ids.song,reviewId:ids.review,status:'review_required',state};
  const selected=selectCompositionCurrentReview({run:selectionRun,expectedStateSha256:sha256Hex(stableJson(state)),reason:'Review the exact saved score against the current approved Plan.',selectedAt:'2026-09-30T03:00:00.000Z'});
  const doc=state.planDocument,composition=state.composition;
  const reviewRequest=buildCompositionPlanConformanceRequest({planDocument:doc,composition,promptEncodingVersion:5});
  const output={status:'pass',requirementAssessments:reviewRequest.requirements.map(r=>({requirementId:r.requirementId,status:'pass',
    eventIds:composition.events.filter(event=>r.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
    reason:'These exact written percussion events meet this Plan commitment.'})),issues:[]};
  const evidence=conformanceEvidence(reviewRequest,output,'test-v5-response');
  const report=validateCompositionPlanConformanceResponse({request:reviewRequest,planDocument:doc,composition,value:output,evidence});
  selected.attempts=[...selected.attempts,{id:ids.proposal,stage:compositionCurrentReviewStage(selected.compositionSha256),status:'completed'}];
  selected.planConformance={...report,providerAttemptId:ids.proposal};
  if(clearMode)delete selected.reviewCurrentMode;
  s.run.StateJson=stableJson(selected);s.compositionSha256=selected.compositionSha256;
  s.reviewCompletion={Stage:compositionCurrentReviewStage(selected.compositionSha256),PayloadJson:stableJson({output,evidence})};
  return s;
}
function reviewCurrentCitationRepairReceiptState(){
  const s=reviewedPublicationState(),state=JSON.parse(s.run.StateJson);
  const selected=selectCompositionCurrentReview({run:{id:ids.run,songId:ids.song,reviewId:ids.review,status:'review_required',state},
    expectedStateSha256:sha256Hex(stableJson(state)),reason:'Review the exact saved score against the current approved Plan.',selectedAt:'2026-09-30T03:00:00.000Z'});
  const doc=state.planDocument,composition=state.composition;
  const request=buildCompositionPlanConformanceRequest({planDocument:doc,composition,promptEncodingVersion:5});
  const sourceValue={status:'pass',requirementAssessments:request.requirements.map((requirement,index)=>({
    requirementId:requirement.requirementId,status:'pass',eventIds:index===0?[]:composition.events.filter(event=>requirement.occurrenceIds.includes(event.occurrenceId)).map(event=>event.id),
    reason:'These exact written percussion events meet this Plan commitment.'})),issues:[]};
  const sourceEvidence=conformanceEvidence(request,sourceValue,'test-v5-source-response');
  const sanitization=sanitizeCompositionPlanConformanceCitations({request,planDocument:doc,composition,value:sourceValue,evidence:sourceEvidence});
  assert.equal(sanitization.changed,false);
  const repairRequest=buildCompositionPlanConformanceCitationRepairRequest({request,planDocument:doc,composition,value:sourceValue,evidence:sourceEvidence});
  const repairValue={planSha256:repairRequest.input.planSha256,compositionSha256:repairRequest.input.compositionSha256,
    sourceRequestSha256:repairRequest.input.sourceRequestSha256,sourceEvidenceSha256:repairRequest.input.sourceEvidenceSha256,
    sourceOutputTextSha256:repairRequest.input.sourceOutputTextSha256,sourceAssessmentSha256:repairRequest.input.sourceAssessmentSha256,
    additions:repairRequest.missingPassingCoverage.map(item=>({requirementId:item.requirementId,addEventIds:item.candidateEventIds}))};
  const repairEvidence=conformanceEvidence(repairRequest,repairValue,'test-v5-repair-response');
  const report=buildCompositionPlanConformanceCitationRepairReport({request,planDocument:doc,composition,sourceValue,sourceEvidence,
    repairRequest,repairValue,repairEvidence});
  const scoreSha=selected.compositionSha256,sourceStage=compositionCurrentReviewStage(scoreSha),repairStage=`plan_conformance_review_v5_citation_repair:${scoreSha}`;
  selected.attempts=[...selected.attempts,{id:ids.proposal,stage:sourceStage,status:'completed'},
    {id:ids.previous,stage:repairStage,status:'completed'}];
  selected.planConformance={...report,providerAttemptId:ids.proposal,citationRepairAttemptId:ids.previous};
  s.run.StateJson=stableJson(selected);s.compositionSha256=scoreSha;
  s.reviewCompletions=[
    {AttemptId:ids.proposal,Stage:sourceStage,PayloadJson:stableJson({output:sourceValue,evidence:sourceEvidence})},
    {AttemptId:ids.previous,Stage:repairStage,PayloadJson:stableJson({output:repairValue,evidence:repairEvidence})}
  ];
  return s;
}
test('current-score review claim is pinned and preserves all old unknown attempts unchanged',async()=>{
  const s=reviewedPublicationState(),saved=JSON.parse(s.run.StateJson);
  saved.attempts.push({id:ids.proposal,stage:'occurrence:a',status:'outcome_unknown'});
  saved.attempts.push({id:ids.previous,stage:'occurrence:b',status:'started'});
  s.run.Status='review_required';s.run.StateJson=stableJson(saved);
  const result=await claimCompositionRun({songId:ids.song,id:ids.run,resume:true,reviewCurrentOnly:true,
    recoveryStateSha256:sha256Hex(stableJson(saved)),reviewReason:'Review this exact saved score.',baseRevisionId:ids.revision,reviewId:ids.review},fakeSql(s));
  assert.equal(result.status,'running');
  assert.deepEqual(result.state.attempts,saved.attempts);
  assert.deepEqual(result.state.units,saved.units);
  assert.deepEqual(result.state.composition,saved.composition);
  assert.equal(result.state.reviewCurrentMode.mode,'review_current');
  assert.equal(result.state.reviewCurrentMode.sourceCompositionSha256,saved.compositionSha256);
  assert.deepEqual(result.state.reviewCurrentDecisions,[result.state.reviewCurrentMode]);
  const persisted=JSON.parse(fakeSqlStoredState(s.claimUpdate.stateGzip));
  assert.deepEqual(persisted.attempts,saved.attempts);
  assert.ok(persisted.attempts.some(attempt=>attempt.status==='started'));
  assert.ok(persisted.attempts.some(attempt=>attempt.status==='outcome_unknown'));
  assert.equal(s.committed,true);
});
test('current-score review claim rejects stale state, mismatched request pins, and mixed recovery modes before writing',async()=>{
  const cases=[
    {name:'state',change:()=>({recoveryStateSha256:'0'.repeat(64)})},
    {name:'base',change:()=>({baseRevisionId:ids.previous})},
    {name:'review',change:()=>({reviewId:ids.previous})},
    {name:'manual true',change:()=>({manualRecoveryOnly:true})},
    {name:'manual false',change:()=>({manualRecoveryOnly:false})}
  ];
  for(const scenario of cases){
    const s=reviewedPublicationState(),saved=JSON.parse(s.run.StateJson);s.run.Status='review_required';s.run.StateJson=stableJson(saved);
    const input={songId:ids.song,id:ids.run,resume:true,reviewCurrentOnly:true,recoveryStateSha256:sha256Hex(stableJson(saved)),
      reviewReason:'Review this exact saved score.',baseRevisionId:ids.revision,reviewId:ids.review,...scenario.change()};
    await assert.rejects(claimCompositionRun(input,fakeSql(s)),error=>error.code===({state:'stale_composition_recovery',base:'stale_composition_recovery',review:'stale_composition_recovery','manual true':'invalid_composition_current_review','manual false':'invalid_composition_current_review'}[scenario.name]));
    assert.equal(s.claimUpdate,undefined);assert.equal(s.rolledBack,true);
  }
});
test('current-score review still requires the current SQL Plan approval',async()=>{
  const s=reviewedPublicationState(),saved=JSON.parse(s.run.StateJson);s.run.Status='review_required';s.run.StateJson=stableJson(saved);s.currentRevisionId=ids.previous;
  await assert.rejects(claimCompositionRun({songId:ids.song,id:ids.run,resume:true,reviewCurrentOnly:true,
    recoveryStateSha256:sha256Hex(stableJson(saved)),reviewReason:'Review this exact saved score.',baseRevisionId:ids.revision,reviewId:ids.review},fakeSql(s)),error=>error.code==='plan_review_required');
  assert.equal(s.claimUpdate,undefined);assert.equal(s.rolledBack,true);
});
test('V5 review receipt is authenticated against its immutable current-score selection',async()=>{
  for(const clearMode of [false,true]){
    const s=reviewCurrentReceiptState({clearMode}),fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
    const result=await completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,
      proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql});
    assert.equal(result.status,'completed');assert.equal(s.publicationUpdate.proposal,ids.proposal);
  }
});
test('V5 citation repair uses its review-specific stage and rejects a historical repair-stage alias',async()=>{
  for(const wrongStage of [false,true]){
    const s=reviewCurrentCitationRepairReceiptState();
    if(wrongStage)s.reviewCompletions[1].Stage=`plan_conformance_citation_repair:${s.compositionSha256}`;
    const fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool),publish=()=>completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,
      reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,
      compositionSha256:s.compositionSha256},{Sql:fake.Sql});
    if(wrongStage){await assert.rejects(publish(),error=>error.code==='composition_plan_conformance_required');assert.equal(s.publicationUpdate,undefined);}
    else{const result=await publish();assert.equal(result.status,'completed');assert.equal(s.publicationUpdate.proposal,ids.proposal);}
  }
});
test('V5 publication rejects a changed immutable review-current decision pin',async()=>{
  const s=reviewCurrentReceiptState(),state=JSON.parse(s.run.StateJson);
  state.reviewCurrentDecisions[0].sourceCompositionSha256='0'.repeat(64);
  s.run.StateJson=stableJson(state);
  const fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
  await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,
    proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql}),
    error=>error.code==='composition_plan_conformance_required');
  assert.equal(s.publicationUpdate,undefined);
});
test('active current-score review rejects a historical normal-stage receipt for the same score',async()=>{
  const s=reviewCurrentReceiptState(),state=JSON.parse(s.run.StateJson);
  state.attempts.find(attempt=>attempt.id===ids.proposal).stage=`plan_conformance:${state.compositionSha256}`;
  s.run.StateJson=stableJson(state);s.reviewCompletion.Stage=`plan_conformance:${state.compositionSha256}`;
  const fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
  await assert.rejects(completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,
    proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql}),
    error=>error.code==='composition_plan_conformance_required');
  assert.equal(s.publicationUpdate,undefined);
});
test('SQL publication verifies a genuine current review receipt and rejects a changed saved assessment',async()=>{
  for(const tamper of [false,true]){
    const s=reviewedPublicationState();if(tamper){const state=JSON.parse(s.run.StateJson);state.planConformance.assessment.requirementAssessments[0].reason='Rewritten saved assessment';s.run.StateJson=stableJson(state);}
    const fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool),publish=()=>completeCompositionRunWithProposalInTransaction(tx,{songId:ids.song,runId:ids.run,reviewId:ids.review,leaseToken:ids.lease,proposalId:ids.proposal,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256},{Sql:fake.Sql});
    if(tamper){await assert.rejects(publish(),error=>error.code==='composition_plan_conformance_required');assert.equal(s.publicationUpdate,undefined);}
    else{const result=await publish();assert.equal(result.status,'completed');assert.equal(s.publicationUpdate.proposal,ids.proposal);}
  }
});

test('Apply independently rejects a changed conformance receipt after proposal publication',async()=>{
  for(const tamper of [false,true]){
    const s=reviewedPublicationState();s.run.Status='completed';
    if(tamper){const state=JSON.parse(s.run.StateJson);state.planConformance.evidenceSha256='0'.repeat(64);s.run.StateJson=stableJson(state);}
    const state=JSON.parse(s.run.StateJson),fake=fakeSql(s),tx=new fake.Sql.Transaction(fake.pool);
    const operation={runId:ids.run,reviewId:ids.review,planSha256:s.planSha256,referenceSetSha256:s.referenceSha,compositionSha256:s.compositionSha256,composition:state.composition};
    if(tamper)await assert.rejects(attestReviewedCompositionInTransaction(tx,ids.song,operation,{Sql:fake.Sql}),error=>error.code==='composition_plan_conformance_required');
    else await attestReviewedCompositionInTransaction(tx,ids.song,operation,{Sql:fake.Sql});
  }
});
