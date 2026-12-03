import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readCompositionProviderEvidence, readCompositionProviderEvidenceEvents } from '../src/phase-a-repository.mjs';
import { stableJson, sha256Hex } from '../src/domain.mjs';
import { encodeSqlJsonWireText } from '../src/sql-json-wire.mjs';
import { normalizeCompositionUnitRationals } from '../src/composition-patterns.mjs';
import { createCompositionEvidenceStore } from '../src/composition-evidence-store.mjs';
import { blobEvidenceFixture } from './helpers/blob-evidence-fixture.mjs';

const ids={
  run:'a5899e64-3932-4c1b-b64f-4a3d988f93ee',
  song:'e7e94142-1c1c-497e-96b5-103afc1c440d',
  attempt:'5e8a13a9-cb08-4f54-86a4-36a4d77b0a82',
  started:'11111111-1111-4111-8111-111111111111',
  completed:'22222222-2222-4222-8222-222222222222',
  validation_failed:'33333333-3333-4333-8333-333333333333',
  failed:'44444444-4444-4444-8444-444444444444',
  outcome_unknown:'55555555-5555-4555-8555-555555555555',
  acknowledged_interruption:'66666666-6666-4666-8666-666666666666'
};
const query={runId:ids.run,attemptId:ids.attempt,eventType:'completed'};
const started={input:{runId:ids.run,notes:[60,64,67]},instructions:'Keep the original phrase 🎵'};
const completed={output:{notes:[60,64,67],label:'原曲'},evidence:{status:'completed',input:started.input,instructions:started.instructions}};
const digest=payload=>sha256Hex(stableJson(payload));
const receipt=(eventType,payload)=>({schemaVersion:1,runId:ids.run,attemptId:ids.attempt,eventType,payload,payloadSha256:digest(payload)});

function event(eventType,payload){
  return {AttemptEventId:ids[eventType],SongId:ids.song,RunId:ids.run,AttemptId:ids.attempt,
    Stage:'occurrence:verse',AttemptNumber:0,EventType:eventType,PayloadJson:stableJson(payload)};
}
function fixture(){
  return {
    owners:[{RunId:ids.run,SongId:ids.song}],
    state:{attempts:[{id:ids.attempt,stage:'occurrence:verse',attempt:0,status:'completed',evidenceRef:{
      store:'composition-provider-evidence',runId:ids.run,attemptId:ids.attempt,
      localEvents:[{eventType:'started',payloadSha256:digest(started)},{eventType:'completed',payloadSha256:digest(completed)}],
      providerAttemptEventIds:[ids.started,ids.completed]
    }}]},
    events:[event('started',started),event('completed',completed)],statements:[],committed:false,rolledBack:false
  };
}
function fakeSql(data){
  class Transaction{
    async begin(level){data.isolation=level;}
    async commit(){data.committed=true;}
    async rollback(){data.rolledBack=true;}
  }
  class Request{
    constructor(tx){assert.ok(tx instanceof Transaction);this.inputs={};}
    input(name,_type,value){this.inputs[name]=value;return this;}
    async query(sql){
      data.statements.push({sql,inputs:this.inputs});
      assert.match(sql,/^SELECT TOP\(/);
      assert.match(sql,/WITH\(HOLDLOCK\)/);
      assert.doesNotMatch(sql,/UPDLOCK|SELECT \*|INSERT|UPDATE|DELETE/);
      if(sql.includes('FROM dbo.CompositionRuns '))return {recordset:data.owners.map(owner=>({
        StateJsonGzip:data.stateBytes??encodeSqlJsonWireText(data.stateText??stableJson(data.state)),...owner
      }))};
      if(sql.includes('FROM dbo.CompositionRunProviderAttemptEvents '))return {recordset:data.events.map(row=>{
        const {PayloadJson,...metadata}=row;
        return {PayloadJsonGzip:PayloadJson.length*2<=this.inputs.maxPayloadBytes?encodeSqlJsonWireText(PayloadJson):null,...metadata};
      })};
      throw new Error(`Unexpected SQL: ${sql}`);
    }
  }
  const Sql={Transaction,Request,UniqueIdentifier:'uuid',Int:'int',ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'}};
  return {Sql,database:fn=>fn({})};
}
const read=(data,input=query)=>readCompositionProviderEvidence(input,fakeSql(data));
const readEvents=data=>readCompositionProviderEvidenceEvents(query,fakeSql(data));
const invalid=error=>error.status===409&&error.code==='composition_provider_evidence_invalid';

test('authenticates exact historical SQL payload and returns only the portable receipt envelope',async()=>{
  const data=fixture();
  assert.deepEqual(await read(data),receipt('completed',completed));
  assert.equal(data.committed,true);
  assert.equal(data.rolledBack,false);
  assert.equal(data.isolation,'SERIALIZABLE');
  assert.equal(data.statements.length,2);
  const [owner,events]=data.statements;
  assert.match(owner.sql,/SELECT TOP\(2\) RunId,SongId,CASE WHEN DATALENGTH\(StateJson\)<=@maxStateBytes THEN COMPRESS\(StateJson\) ELSE NULL END AS StateJsonGzip/);
  assert.deepEqual(owner.inputs,{run:ids.run,maxStateBytes:512*1024*1024});
  assert.match(events.sql,/SELECT TOP\(7\)/);
  assert.match(events.sql,/CASE WHEN DATALENGTH\(PayloadJson\)<=@maxPayloadBytes THEN COMPRESS\(PayloadJson\) ELSE NULL END AS PayloadJsonGzip/);
  assert.match(events.sql,/WHERE RunId=@run AND AttemptId=@attempt ORDER BY EventOrdinal/);
  assert.deepEqual(events.inputs,{run:ids.run,attempt:ids.attempt,maxPayloadBytes:64*1024*1024});
  assert.doesNotMatch(owner.sql,/,StateJson(?:,|\s)/);
  assert.doesNotMatch(events.sql,/,PayloadJson(?:,|\s)/);
});

test('UUID case is normalized without weakening exact UUID version and variant validation',async t=>{
  const data=fixture();
  for(const owner of data.owners)for(const key of ['RunId','SongId'])owner[key]=owner[key].toUpperCase();
  for(const row of data.events)for(const key of ['RunId','SongId','AttemptId','AttemptEventId'])row[key]=row[key].toUpperCase();
  const attempt=data.state.attempts[0];attempt.id=attempt.id.toUpperCase();
  attempt.evidenceRef.runId=ids.run.toUpperCase();attempt.evidenceRef.attemptId=ids.attempt.toUpperCase();
  attempt.evidenceRef.providerAttemptEventIds=attempt.evidenceRef.providerAttemptEventIds.map(id=>id.toUpperCase());
  assert.deepEqual(await read(data,{...query,runId:ids.run.toUpperCase(),attemptId:ids.attempt.toUpperCase()}),receipt('completed',completed));
  for(const value of [undefined,null,42,'',` ${ids.run}`,`${ids.run}\n`,ids.run.replace('-4c1b-','-0c1b-'),ids.run.replace('-4c1b-','-9c1b-'),ids.run.replace('-b64f-','-764f-'),'00000000-0000-0000-0000-000000000000','../../run']){
    await t.test(String(value),async()=>{
      for(const key of ['runId','attemptId']){
        let calls=0;
        await assert.rejects(readCompositionProviderEvidence({...query,[key]:value},{database:async()=>{calls++;}}),error=>error.status===400&&error.code==='invalid_request');
        assert.equal(calls,0);
      }
    });
  }
});

test('unsupported event types fail before opening SQL',async()=>{
  let calls=0;
  await assert.rejects(readCompositionProviderEvidence({...query,eventType:'arbitrary'},{database:async()=>{calls++;}}),error=>error.status===400&&error.code==='invalid_composition_attempt');
  assert.equal(calls,0);
});

test('missing run, missing SQL attempt and missing requested event have explicit absent results',async()=>{
  const noRun=fixture();noRun.owners=[];
  assert.equal(await read(noRun),null);assert.equal(noRun.statements.length,1);
  const noEvents=fixture();noEvents.events=[];
  assert.deepEqual(await readEvents(noEvents),[]);
  assert.equal(await read(noEvents),null);
  const missing=fixture();missing.events.pop();missing.state.attempts[0].evidenceRef.providerAttemptEventIds=[ids.started];
  // A local write may precede a failed SQL write. Its hash cannot invent a row.
  assert.equal(await read(missing),null);
  assert.deepEqual(await readEvents(missing),[receipt('started',started)]);
});

test('immutable SQL completion authenticates across a failed checkpoint with no completion hash or ID',async()=>{
  for(const proof of ['none','empty','started-only']){
    const data=fixture(),attempt=data.state.attempts[0];
    attempt.status='started';
    if(proof==='none')delete attempt.evidenceRef;
    if(proof==='empty'){attempt.evidenceRef.localEvents=[];attempt.evidenceRef.providerAttemptEventIds=[];}
    if(proof==='started-only'){
      attempt.evidenceRef.localEvents=[{eventType:'started',payloadSha256:digest(started)}];
      attempt.evidenceRef.providerAttemptEventIds=[ids.started];
    }
    assert.deepEqual(await read(data),receipt('completed',completed),proof);
  }
});

test('raw retained provider output, evidence and compacted output hash corroborate completion before and after unit normalization',async()=>{
  const data=fixture(),rawOutput={occurrenceId:'verse',events:[{id:'verse:entry',startBeat:{n:2,d:4},durationBeats:{n:4,d:4}}]};
  const payload={output:rawOutput,evidence:completed.evidence},attempt=data.state.attempts[0];
  data.events=[event('completed',payload)];delete attempt.evidenceRef;
  attempt.output=structuredClone(rawOutput);attempt.evidence=structuredClone(payload.evidence);attempt.outputSha256=digest(rawOutput);
  data.state.units=[normalizeCompositionUnitRationals(attempt.output)];
  assert.notDeepEqual(data.state.units[0],rawOutput);
  assert.deepEqual(attempt.output,rawOutput,'normalizing the musical unit preserves raw attempt output');
  assert.deepEqual(await read(data),receipt('completed',payload));
  delete attempt.output;delete attempt.evidence;
  assert.deepEqual(await read(data),receipt('completed',payload),'compacted output hash still authenticates raw response');
});

test('mismatched retained output hashes and raw completion fields fail closed even without local event proofs',async t=>{
  const cases={
    'null output hash':attempt=>attempt.outputSha256=null,
    'nonstring output hash':attempt=>attempt.outputSha256=64,
    'malformed output hash':attempt=>attempt.outputSha256='wrong',
    'uppercase output hash':attempt=>attempt.outputSha256=digest(completed.output).toUpperCase(),
    'mismatched output hash':attempt=>attempt.outputSha256='a'.repeat(64),
    'mismatched raw output':attempt=>attempt.output={notes:[61]},
    'null raw output':attempt=>attempt.output=null,
    'mismatched raw evidence':attempt=>attempt.evidence={status:'different'},
    'null raw evidence':attempt=>attempt.evidence=null
  };
  for(const [name,change] of Object.entries(cases))await t.test(name,async()=>{
    const data=fixture(),attempt=data.state.attempts[0];delete attempt.evidenceRef;change(attempt);
    await assert.rejects(read(data),invalid);
  });
  for(const field of ['output','evidence'])await t.test(`SQL completion missing retained ${field}`,async()=>{
    const data=fixture(),attempt=data.state.attempts[0],payload={...completed};
    delete attempt.evidenceRef;attempt[field]=completed[field];delete payload[field];data.events=[event('completed',payload)];
    await assert.rejects(read(data),invalid);
  });
  const data=fixture(),attempt=data.state.attempts[0];delete attempt.evidenceRef;
  attempt.outputSha256=digest(completed.output);data.events=[event('completed',{evidence:completed.evidence})];
  await assert.rejects(read(data),invalid,'missing output must not throw an unclassified hashing error');
});

test('retained raw fields compare canonical content rather than property insertion order',async()=>{
  const data=fixture(),attempt=data.state.attempts[0];
  attempt.output={label:completed.output.label,notes:completed.output.notes};
  attempt.evidence={instructions:completed.evidence.instructions,input:completed.evidence.input,status:'completed'};
  attempt.outputSha256=digest(attempt.output);
  assert.deepEqual(await read(data),receipt('completed',completed));
});

test('historical tombstones remain present alongside completion in the same authenticated snapshot',async()=>{
  const data=fixture(),payload={error:{code:'invalid_unit',message:'Retain for review'},evidence:completed.evidence,output:completed.output};
  data.events.push(event('validation_failed',payload));
  data.state.attempts[0].status='failed';data.state.attempts[0].validationFailed=true;
  data.state.attempts[0].evidenceRef.localEvents.push({eventType:'validation_failed',payloadSha256:digest(payload)});
  data.state.attempts[0].evidenceRef.providerAttemptEventIds.push(ids.validation_failed);
  assert.deepEqual(await readEvents(data),[receipt('started',started),receipt('completed',completed),receipt('validation_failed',payload)]);
  assert.deepEqual(await read(data,{...query,eventType:'validation_failed'}),receipt('validation_failed',payload));
  assert.deepEqual(await read(data),receipt('completed',completed),'historical read does not erase or approve rejected output');
  for(const eventType of ['failed','outcome_unknown']){
    data.events=[event(eventType,payload)];delete data.state.attempts[0].evidenceRef;
    assert.deepEqual(await read(data,{...query,eventType}),receipt(eventType,payload));
  }
});

test('SQL-only acknowledgements are authenticated but excluded from provider receipt hydration',async()=>{
  const data=fixture(),payload={decision:'reviewed'};
  data.events.push(event('acknowledged_interruption',payload));
  data.state.attempts[0].evidenceRef.providerAttemptEventIds.push(ids.acknowledged_interruption);
  assert.deepEqual(await readEvents(data),[receipt('started',started),receipt('completed',completed)]);
  await assert.rejects(read(data,{...query,eventType:'acknowledged_interruption'}),error=>error.code==='invalid_composition_attempt');
  data.events[2].RunId=ids.song;
  await assert.rejects(readEvents(data),invalid);
});

test('a known retained rejection cannot hydrate completion without its original SQL tombstone',async()=>{
  for(const source of ['attempt flag','local tombstone hash']){
    const data=fixture(),attempt=data.state.attempts[0];
    if(source==='attempt flag')attempt.validationFailed=true;
    else attempt.evidenceRef.localEvents.push({eventType:'validation_failed',payloadSha256:digest({error:'rejected'})});
    await assert.rejects(readEvents(data),invalid,source);
    await assert.rejects(read(data),invalid,source);
  }
});

test('fails closed for missing, ambiguous or mismatched retained owner and attempt identities',async t=>{
  const cases={
    'duplicate run':data=>data.owners.push({...data.owners[0]}),
    'wrong run':data=>data.owners[0].RunId=ids.song,
    'invalid Song UUID':data=>data.owners[0].SongId='00000000-0000-0000-0000-000000000000',
    'absent attempts':data=>delete data.state.attempts,
    'nonarray attempts':data=>data.state.attempts={},
    'missing attempt':data=>data.state.attempts=[],
    'wrong attempt':data=>data.state.attempts[0].id=ids.song,
    'duplicate attempt':data=>data.state.attempts.push({...data.state.attempts[0]}),
    'duplicate case-insensitive attempt':data=>data.state.attempts.push({...data.state.attempts[0],id:ids.attempt.toUpperCase()}),
    'wrong stage':data=>data.state.attempts[0].stage='occurrence:other',
    'empty stage':data=>data.state.attempts[0].stage=' ',
    'oversized stage':data=>data.state.attempts[0].stage='s'.repeat(201),
    'wrong attempt number':data=>data.state.attempts[0].attempt=1,
    'missing attempt number':data=>delete data.state.attempts[0].attempt,
    'coerced attempt number':data=>data.state.attempts[0].attempt='0',
    'negative attempt number':data=>data.state.attempts[0].attempt=-1,
    'fractional attempt number':data=>data.state.attempts[0].attempt=0.5
  };
  for(const [name,change] of Object.entries(cases))await t.test(name,async()=>{
    const data=fixture();change(data);
    await assert.rejects(read(data),invalid);assert.equal(data.rolledBack,true);assert.equal(data.committed,false);
  });
});

test('fails closed for wrong or ambiguous SQL event ownership, types and IDs',async t=>{
  const cases={
    'different Song':data=>data.events[1].SongId=ids.run,
    'different run':data=>data.events[1].RunId=ids.song,
    'different attempt':data=>data.events[1].AttemptId=ids.song,
    'different stage':data=>data.events[1].Stage='occurrence:other',
    'different attempt number':data=>data.events[1].AttemptNumber=1,
    'coerced attempt number':data=>data.events[1].AttemptNumber='0',
    'bad event ID':data=>data.events[1].AttemptEventId=ids.completed.replace('-4222-','-9222-'),
    'bad Song ID':data=>data.events[1].SongId='broken',
    'bad run ID':data=>data.events[1].RunId='broken',
    'bad attempt ID':data=>data.events[1].AttemptId='broken',
    'unknown event type':data=>data.events[1].EventType='deleted',
    'duplicate event type':data=>data.events.push({...data.events[1],AttemptEventId:ids.failed}),
    'duplicate event ID':data=>data.events[1].AttemptEventId=ids.started,
    'more rows than event types':data=>data.events=Array(7).fill(data.events[0]),
    'corrupt sibling tombstone':data=>data.events.push({...event('validation_failed',{}),AttemptId:ids.song})
  };
  for(const [name,change] of Object.entries(cases))await t.test(name,async()=>{
    const data=fixture();change(data);await assert.rejects(read(data),invalid);
  });
});

test('verifies every available retained payload hash and SQL event reference without accepting ambiguous proofs',async t=>{
  const cases={
    'null proof':proof=>null,
    'array proof':proof=>[],
    'wrong store':proof=>({...proof,store:'other'}),
    'wrong run':proof=>({...proof,runId:ids.song}),
    'wrong attempt':proof=>({...proof,attemptId:ids.song}),
    'missing run':proof=>({...proof,runId:undefined}),
    'malformed hashes':proof=>({...proof,localEvents:{}}),
    'null hash entry':proof=>({...proof,localEvents:[null]}),
    'unknown hash event':proof=>({...proof,localEvents:[{eventType:'deleted',payloadSha256:digest(completed)}]}),
    'invalid hash':proof=>({...proof,localEvents:[{eventType:'completed',payloadSha256:'wrong'}]}),
    'wrong completion hash':proof=>({...proof,localEvents:[{eventType:'completed',payloadSha256:'a'.repeat(64)}]}),
    'wrong sibling start hash':proof=>({...proof,localEvents:[{eventType:'started',payloadSha256:'a'.repeat(64)}]}),
    'duplicate matching hash':proof=>({...proof,localEvents:[proof.localEvents[0],proof.localEvents[0]]}),
    'too many hashes':proof=>({...proof,localEvents:Array(7).fill(proof.localEvents[0])}),
    'malformed event IDs':proof=>({...proof,providerAttemptEventIds:{}}),
    'missing referenced SQL event':proof=>({...proof,providerAttemptEventIds:[ids.failed]}),
    'invalid referenced UUID':proof=>({...proof,providerAttemptEventIds:['wrong']}),
    'duplicate referenced UUID':proof=>({...proof,providerAttemptEventIds:[ids.started,ids.started.toUpperCase()]}),
    'too many referenced UUIDs':proof=>({...proof,providerAttemptEventIds:Array(7).fill(ids.started)})
  };
  for(const [name,change] of Object.entries(cases))await t.test(name,async()=>{
    const data=fixture(),attempt=data.state.attempts[0];attempt.evidenceRef=change(attempt.evidenceRef);
    await assert.rejects(read(data),invalid);
  });
});

test('uses bounded gzip decoding for state and payloads and requires canonical JSON objects',async t=>{
  const corrupt=[Buffer.from('not gzip'),Buffer.alloc(0),gzipSync(Buffer.from([123])),gzipSync(Buffer.from([0,0xd8]))];
  for(const [index,bytes] of corrupt.entries())await t.test(`invalid compressed wire ${index}`,async()=>{
    const state=fixture();state.stateBytes=bytes;await assert.rejects(read(state),invalid);
    const payload=fixture();payload.events[1].PayloadJsonGzip=bytes;await assert.rejects(read(payload),invalid);
  });
  for(const text of ['{','null','[]','true','"payload"'])await t.test(`invalid JSON object ${text}`,async()=>{
    const state=fixture();state.stateText=text;await assert.rejects(read(state),invalid);
    const payload=fixture();payload.events[1].PayloadJson=text;await assert.rejects(read(payload),invalid);
  });
  for(const text of ['{"z":1,"a":2}','{ "a": 2 }','{"a":1,"a":2}'])await t.test(`noncanonical payload ${text}`,async()=>{
    const data=fixture();data.events[1].PayloadJson=text;delete data.state.attempts[0].evidenceRef;
    await assert.rejects(read(data),invalid);
  });
  const data=fixture();data.owners[0].StateJsonGzip=null;data.owners[0].StateJson=stableJson(data.state);
  await assert.rejects(read(data),invalid,'does not fall back to unbounded raw SQL state');
});

test('large compressed receipts round-trip losslessly with original Unicode and canonical hash',async()=>{
  const data=fixture(),payload={output:{label:'音楽🎵'.repeat(160000)},evidence:{status:'completed'}};
  data.events=[event('completed',payload)];delete data.state.attempts[0].evidenceRef;
  assert.deepEqual(await read(data),receipt('completed',payload));
});

test('64 MiB event cap rejects an oversized SQL payload before transfer and independently bounds decompression',async()=>{
  const data=fixture(),tooLarge=' '.repeat(32*1024*1024+1);
  data.events[1].PayloadJson=tooLarge;
  await assert.rejects(read(data),invalid,'SQL CASE returns NULL instead of transferring an oversized compressed payload');
  assert.equal(data.statements[1].inputs.maxPayloadBytes,64*1024*1024);
  const bomb=fixture();
  bomb.events[1].PayloadJsonGzip=gzipSync(Buffer.alloc(64*1024*1024+2,0x20));
  await assert.rejects(read(bomb),invalid,'wire decoder independently enforces the event cap');
});

test('SQL run state keeps its existing bound above the smaller event payload ceiling',async()=>{
  const data=fixture();data.state.largeRetainedField=' '.repeat(32*1024*1024);
  assert.deepEqual(await read(data),receipt('completed',completed));
});

test('SQL errors propagate rather than silently becoming an absent historical receipt',async()=>{
  const failure=new Error('SQL is unavailable');
  await assert.rejects(readCompositionProviderEvidence(query,{database:async()=>{throw failure;}}),error=>error===failure);
});

test('real SQL reader hydrates Blob tombstones first and clean completion survives a cold store with SQL unavailable',async()=>{
  const rejected=fixture(),tombstone={output:completed.output,evidence:completed.evidence,error:{code:'invalid_unit',message:'Review this response'}};
  rejected.events.push(event('validation_failed',tombstone));
  rejected.state.attempts[0].validationFailed=true;
  rejected.state.attempts[0].evidenceRef.localEvents.push({eventType:'validation_failed',payloadSha256:digest(tombstone)});
  rejected.state.attempts[0].evidenceRef.providerAttemptEventIds.push(ids.validation_failed);
  const rejectedBlob=blobEvidenceFixture(),rejectedSql=fakeSql(rejected);
  const rejectedStore=createCompositionEvidenceStore({production:true,blobStore:rejectedBlob.blobStore,
    historicalReader:request=>readCompositionProviderEvidenceEvents(request,rejectedSql)});
  assert.equal(await rejectedStore.recover(query),null);
  assert.match(rejectedBlob.calls.put[0].name,/\/validation_failed\.json$/);
  assert.deepEqual(rejectedBlob.calls.put.map(call=>call.name.split('/').at(-1)),['validation_failed.json','started.json','completed.json']);
  assert.deepEqual(await rejectedStore.readCompleted(query),completed,'historical completion remains available for explicit revalidation');
  assert.equal(rejected.statements.length,2,'one authenticated SQL bundle supplies the complete hydration');

  const clean=fixture(),cleanBlob=blobEvidenceFixture(),cleanSql=fakeSql(clean);
  const originalStore=createCompositionEvidenceStore({production:true,blobStore:cleanBlob.blobStore,
    historicalReader:request=>readCompositionProviderEvidenceEvents(request,cleanSql)});
  assert.deepEqual(await originalStore.readCompleted(query),completed);
  assert.equal(clean.statements.length,2);
  assert.deepEqual(cleanBlob.calls.put.map(call=>call.name.split('/').at(-1)),['started.json','completed.json']);
  let unavailableSqlCalls=0;
  const coldStore=createCompositionEvidenceStore({production:true,blobStore:cleanBlob.blobStore,
    historicalReader:request=>readCompositionProviderEvidenceEvents(request,{database:async()=>{unavailableSqlCalls++;throw new Error('SQL unavailable');}})});
  assert.deepEqual(await coldStore.recover(query),completed);
  assert.deepEqual(await coldStore.readCompleted(query),completed);
  assert.equal(unavailableSqlCalls,0,'hydrated Blob receipts remain sufficient after restart during a SQL outage');
  assert.equal(cleanBlob.calls.put.length,2,'cold recovery performs no new receipt writes');
});
