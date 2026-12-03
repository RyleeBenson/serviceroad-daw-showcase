import test from 'node:test';
import assert from 'node:assert/strict';
import {assertAudioPerceptionAdmission,replaceMusicReferenceAndRebindPlan} from '../src/phase-a-repository.mjs';
import {stableUuid,stableJson,sha256Hex} from '../src/domain.mjs';
const hash=x=>sha256Hex(stableJson(x));
function fixture(){
 const songId=stableUuid('native-admission-song'),baseRevisionId=stableUuid('native-admission-base'),referenceId=stableUuid('native-admission-ref'),assetId=stableUuid('native-admission-asset'),document={schemaVersion:1,notes:'Owner protected direction'};
 const ref={kind:'audio',songId,assetId,sha256:'a'.repeat(64),byteCount:64044,startSample:0,endSample:16000,sampleRateHz:16000};
 const state={revision:baseRevisionId,document,refs:[{ReferenceId:referenceId.toUpperCase(),ContentHash:hash(ref),SnapshotJson:stableJson(ref)}],assets:[{ReferenceId:referenceId,AssetId:assetId,IsLinked:1,AssetSha256:ref.sha256,ByteCount:ref.byteCount,ContentType:'audio/wav',DecodedSampleRateHz:16000,DecodedSampleCount:16000}],queries:[],commits:0,rollbacks:0};
 class Transaction{async begin(level){assert.equal(level,'SERIALIZABLE');}async commit(){state.commits++;}async rollback(){state.rollbacks++;}}
 class Request{input(){return this;}async query(sql){state.queries.push(sql);if(sql.startsWith('SELECT p.PlanId'))return {recordset:[{PlanId:songId,SongId:songId,CurrentRevisionId:state.revision.toUpperCase(),DocumentJson:stableJson(state.document),VersionNumber:1,SchemaVersion:1}]};if(sql.startsWith('SELECT r.ReferenceId'))return {recordset:state.refs};if(sql.includes('SELECT ids.ReferenceId'))return {recordset:state.assets};if(sql.startsWith('INSERT dbo.MusicReferenceSnapshots'))return {recordset:[]};throw new Error('Unexpected query');}}
 return {state,args:{songId,baseRevisionId,referenceId,contentHash:hash(ref),planDocumentHash:hash(document),referenceIdentities:[{id:referenceId,contentHash:hash(ref)}]},options:{database:async fn=>fn({}),Sql:{Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'},UniqueIdentifier:'uuid',NVarChar:()=>'',VarChar:()=>'',DateTime2:()=>'',MAX:0}}};
}
test('native final admission uses one existing serializable transaction and exact source bounds',async()=>{const f=fixture();const result=await assertAudioPerceptionAdmission(f.args,f.options);assert.equal(result.baseRevisionId,f.args.baseRevisionId);assert.equal(f.state.commits,1);assert.equal(f.state.queries.length,3);assert.ok(f.state.queries.every(query=>query.includes('UPDLOCK,HOLDLOCK')));});
test('stale revision/protection/reference/source ownership/hash/frame mismatches rollback before inference',async()=>{for(const mutate of [s=>s.revision=stableUuid('new-revision'),s=>s.document.notes='changed protection',s=>s.refs[0].ContentHash='b'.repeat(64),s=>s.refs=[],s=>s.assets[0].IsLinked=0,s=>s.assets[0].AssetSha256='b'.repeat(64),s=>s.assets[0].DecodedSampleCount=15999]){const f=fixture();mutate(f.state);await assert.rejects(assertAudioPerceptionAdmission(f.args,f.options));assert.equal(f.state.commits,0);assert.equal(f.state.rollbacks,1);}});

test('native attachment rechecks whole original binding inside the same replacement transaction',async()=>{
 for(const change of ['none','protection','references']){
  const f=fixture(),expectedPerceptionBindingHash=hash({revisionId:f.args.baseRevisionId,document:f.state.document,references:f.args.referenceIdentities});
  if(change==='protection')f.state.document.notes='new protection';
  if(change==='references')f.state.refs.push({...f.state.refs[0],ReferenceId:stableUuid('additional-reference')});
  const pending=replaceMusicReferenceAndRebindPlan({songId:f.args.songId,baseRevisionId:f.args.baseRevisionId,snapshot:JSON.parse(f.state.refs[0].SnapshotJson),supersedesReferenceId:f.args.referenceId,expectedReferenceContentHash:f.args.contentHash,expectedPerceptionBindingHash},f.options);
  if(change==='none'){const result=await pending;assert.equal(result.stale,false);assert.equal(f.state.commits,1);}
  else{await assert.rejects(pending,e=>e.code==='perception_inputs_changed');assert.equal(f.state.commits,0);assert.equal(f.state.queries.some(q=>q.startsWith('INSERT')),false);}
 }
});
