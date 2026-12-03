// Real request validation and repository persistence with an isolated SQL fake.
// No provider, database, queue, browser, or live inference calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCoproducerRequest} from '../src/coproducer.mjs';
import {beginCoproducerRequest} from '../src/coproducer-repository.mjs';
import {blankSongPlan} from '../src/song-plan.mjs';
import {stableUuid as id,stableJson,sha256Hex} from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
const songId=id('full-score-admission-song'),revisionId=id('full-score-admission-revision');
const request=()=>({baseRevisionId:revisionId,message:'Generate this saved alternative with a warm sound.',context:{kind:'song',id:songId},mode:'conversation',executeAudio:true,audioIntent:'audition',alternativeSelection:{draftId:id('full-score-admission-draft'),materialSha256:'a'.repeat(64)}});

test('complete-score experiment requires exact opt-in and explicit selected-draft audition',()=>{
  const native=request(),experimental={...native,alternativeAuditionMode:'complete_score_experiment'};
  assert.equal(Object.hasOwn(validateCoproducerRequest(native),'alternativeAuditionMode'),false);
  assert.deepEqual(validateCoproducerRequest(experimental),experimental);
  assert.notEqual(hash(validateCoproducerRequest(native)),hash(validateCoproducerRequest(experimental)));
  for(const override of [
    {alternativeSelection:undefined},{alternativeSelection:{...native.alternativeSelection,materialSha256:'wrong'}},
    {audioIntent:undefined},{executeAudio:false},{mode:undefined},{planOccurrenceId:'idea'},{context:undefined},
    {context:{kind:'audio_asset',id:id('source')}},{context:{...native.context,rationalSelection:{}}},
    {context:{...native.context,compositionSelection:{}}},
    ...[null,'native','full_score',true,{}].map(alternativeAuditionMode=>({alternativeAuditionMode}))
  ]) assert.throws(()=>validateCoproducerRequest({...experimental,...override}),{code:'invalid_coproducer_request'});
});

function isolatedRepository(){
  const messages=[],queries=[];
  const row={SongId:songId,PlanId:id('admission-plan'),CurrentRevisionId:revisionId,VersionNumber:1,SchemaVersion:2,DocumentJson:JSON.stringify(blankSongPlan()),SongName:'Offline test'};
  class Transaction{async begin(){}async commit(){}async rollback(){}}
  class Request{
    parameters={};input(name,_type,value){this.parameters[name]=value;return this;}
    async query(query){
      queries.push(query);const p=this.parameters;
      if(query.includes('FROM dbo.SongPlans p'))return {recordset:[row]};
      if(query.includes("JSON_VALUE(ContextJson,'$.requestKey')=@key"))return {recordset:messages.filter(message=>JSON.parse(message.ContextJson).requestKey===p.key)};
      if(query.startsWith('INSERT dbo.CoproducerMessages')){messages.push({MessageId:p.id,ThreadId:p.thread,Role:p.role,Kind:p.kind,Content:p.content,ContextJson:p.context,CreatedAt:p.created});return {recordset:[]};}
      if(query.includes('FROM dbo.CoproducerThreads'))return {recordset:[{ThreadId:id('admission-thread'),SongId:songId}]};
      if(query.startsWith('UPDATE dbo.CoproducerThreads')||query.includes('SELECT TOP (12)')||query.includes('SELECT TOP (24)'))return {recordset:[]};
      assert.fail(`Unexpected SQL boundary: ${query}`);
    }
  }
  const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'test'},UniqueIdentifier:'uuid',NVarChar:()=>'',VarChar:()=>'',DateTime2:()=>'',MAX:'max'};
  return {options:{database:async callback=>callback({}),Sql},messages,queries};
}

test('repository retains opt-in with the exact request hash and replays rather than rewriting older requests',async()=>{
  const fixture=isolatedRepository(),native=validateCoproducerRequest(request()),experimental={...native,alternativeAuditionMode:'complete_score_experiment'};
  const persist=async(input,key)=>beginCoproducerRequest({songId,...input,proposalExecutionVersion:1,requestKey:key,requestSha256:hash(input)},fixture.options);
  const first=await persist(experimental,'saved-experiment-key');
  assert.equal(first.message.context.alternativeAuditionMode,'complete_score_experiment');
  assert.equal(first.message.context.audioIntent,'audition');assert.deepEqual(first.message.context.alternativeSelection,experimental.alternativeSelection);
  assert.equal(first.message.context.requestSha256,hash(experimental));
  const replay=await persist(experimental,'saved-experiment-key');assert.equal(replay.reused,true);assert.equal(replay.message.id,first.message.id);assert.equal(fixture.messages.length,1);
  await assert.rejects(persist(native,'saved-experiment-key'),{code:'conversation_idempotency_conflict'});
  const old=await persist(native,'saved-native-key');assert.equal(Object.hasOwn(old.message.context,'alternativeAuditionMode'),false);
  await assert.rejects(persist(experimental,'saved-native-key'),{code:'conversation_idempotency_conflict'});
  const nativeReplay=await persist(native,'saved-native-key');assert.equal(nativeReplay.message.id,old.message.id);assert.equal(Object.hasOwn(nativeReplay.message.context,'alternativeAuditionMode'),false);
  assert.equal(fixture.messages.length,2);
});
