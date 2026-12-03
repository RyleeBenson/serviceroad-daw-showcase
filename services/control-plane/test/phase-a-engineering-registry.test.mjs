import test from 'node:test';
import assert from 'node:assert/strict';
import { isEngineeringSong, registerEngineeringSong } from '../src/phase-a-repository.mjs';

const songId='30c5a566-be76-4a41-9e8a-f87f806e02b6';

function fakeSql(state){
  class Connection {
    async query(statement,inputs={}){
      const normalized=statement.replace(/\s+/g,' ').trim();
      state.statements.push({statement:normalized,inputs});
      if(normalized.startsWith('SELECT SongId FROM dbo.Songs'))return {recordset:state.songExists?[{SongId:inputs.song}]:[]};
      if(normalized.startsWith('SELECT SongId,RegistrationReason,CreatedAt FROM dbo.PhaseAEngineeringSongs'))return {recordset:state.registration?[state.registration]:[]};
      if(normalized.startsWith('INSERT dbo.PhaseAEngineeringSongs')){
        state.insertCount+=1;
        state.registration={SongId:inputs.song,RegistrationReason:inputs.reason,CreatedAt:inputs.now};
        return {recordset:[state.registration]};
      }
      if(normalized.startsWith('SELECT TOP(1) SongId FROM dbo.PhaseAEngineeringSongs'))return {recordset:state.registration?[{SongId:state.registration.SongId}]:[]};
      throw new Error(`Unexpected SQL in engineering registry test: ${normalized}`);
    }
  }
  class Transaction extends Connection {
    constructor(pool){super();this.pool=pool;}
    async begin(level){state.beginLevel=level;}
    async commit(){state.committed=true;}
    async rollback(){state.rolledBack=true;}
  }
  class Request {
    constructor(connection){this.connection=connection;this.values={};}
    input(name,_type,value){this.values[name]=value;return this;}
    query(statement){return this.connection.query(statement,this.values);}
  }
  const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'},UniqueIdentifier:'uuid',NVarChar:n=>`nvarchar(${n})`,DateTime2:n=>`datetime2(${n})`};
  const pool=new Connection();
  const database=operation=>operation(pool,Sql);
  return {Sql,database};
}

const createState=(overrides={})=>({songExists:true,registration:null,insertCount:0,statements:[],...overrides});

test('engineering fixture registration is idempotent and retains its original reason',async()=>{
  const state=createState(),fake=fakeSql(state),options={database:fake.database,Sql:fake.Sql};
  const first=await registerEngineeringSong({songId,reason:'  Explicit isolated test fixture.  '},options);
  const second=await registerEngineeringSong({songId,reason:'A later reason cannot rewrite the immutable registration.'},options);
  assert.equal(first.songId,songId);
  assert.equal(first.reason,'Explicit isolated test fixture.');
  assert.equal(first.reused,false);
  assert.equal(second.reason,first.reason);
  assert.equal(second.createdAt,first.createdAt);
  assert.equal(second.reused,true);
  assert.equal(state.insertCount,1);
  assert.equal(state.beginLevel,'SERIALIZABLE');
  assert.equal(state.committed,true);
  assert.equal(await isEngineeringSong(songId,options),true);
});

test('unknown Songs cannot be registered and unregistered Songs are ordinary',async()=>{
  const state=createState({songExists:false}),fake=fakeSql(state),options={database:fake.database,Sql:fake.Sql};
  await assert.rejects(registerEngineeringSong({songId,reason:'Explicit fixture.'},options),error=>error.status===404&&error.code==='not_found');
  assert.equal(state.insertCount,0);
  assert.equal(state.rolledBack,true);
  assert.equal(await isEngineeringSong(songId,options),false);
});

test('only explicit rolled-back SQL deadlocks receive bounded transaction retries',async()=>{
  for(const number of [1205,50000]){
    const state=createState(),fake=fakeSql(state);let calls=0;
    const database=async callback=>{calls++;if(calls===1){const error=Error('SQL transaction failed');error.number=number;throw error;}return fake.database(callback);};
    if(number===1205){await registerEngineeringSong({songId,reason:'Deadlock recovery fixture.'},{database,Sql:fake.Sql});assert.equal(calls,2);assert.equal(state.insertCount,1);}
    else{await assert.rejects(registerEngineeringSong({songId,reason:'Other failure fixture.'},{database,Sql:fake.Sql}));assert.equal(calls,1);assert.equal(state.insertCount,0);}
  }
});
