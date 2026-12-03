import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {appendSongPlanRevision} from '../src/song-plan-repository.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {createSongProtection} from '../src/song-protections.mjs';
import {stableUuid,stableJson,sha256Hex} from '../src/domain.mjs';

const id=name=>stableUuid(`protection-mutation:${name}`),songId=id('song'),planId=id('plan');
function fixture({legacy=false}={}){
 const data=rationalFixture();data.planDocument.musicalPlan.referenceUses=[];data.planSha256=sha256Hex(stableJson(data.planDocument));for(const unit of data.units)unit.planSha256=data.planSha256;
 const document={schemaVersion:2,notes:'Groove lock mutation fixture',sectionDefinitions:[],sectionInstances:[],composition:assembleCompositionV3(data)};
 if(legacy)document.compositionConstraints=[{occurrenceId:'verse-a',partId:'guitar',state:'hard_lock',allowedChanges:[],timingBasis:'rendered_time'}];
 else document.protections={schemaVersion:1,entries:[createSongProtection(document,{id:id('lock'),class:'effective_timing',scope:{occurrenceId:'verse-a',partId:'guitar'},sampleRateHz:48000})]};
 return document;
}

// Actual public route, document validator, append transaction, preservation
// guard and revision CAS. SQL statements execute against a synthetic boundary;
// this is not live SQL/HTTP/browser evidence.
function database(document){
 const state={revisionId:id('initial'),document:structuredClone(document),version:1,writes:[],rollbacks:0,failInsert:false};
 const history=new Map([[state.revisionId,{document:structuredClone(document),version:1}]]);
 function row(){return {PlanId:planId,SongId:songId,PlanRevisionId:state.revisionId,VersionNumber:state.version,SchemaVersion:state.document.schemaVersion,DocumentJson:stableJson(state.document),Origin:'user_edit'};}
 class Transaction{
  async begin(level){assert.equal(level,'serializable');this.snapshot=structuredClone(state);}
  async commit(){}
  async rollback(){const count=state.rollbacks+1;Object.assign(state,this.snapshot);state.rollbacks=count;}
 }
 class Request{
  constructor(tx){this.tx=tx;this.params={};}
  input(key,type,value){this.params[key]=value;return this;}
  async query(sql){
   const statement=sql.replace(/\s+/g,' ').trim(),p=this.params;
   if(statement.startsWith('SELECT p.PlanId,p.SongId'))return {recordset:[row()]};
   if(statement.startsWith('SELECT PlanRevisionId,DocumentJson FROM dbo.PlanRevisions')){const prior=history.get(p.revision);return {recordset:prior&&prior.version<p.beforeVersion?[{PlanRevisionId:p.revision,DocumentJson:stableJson(prior.document)}]:[]};}
   if(statement.startsWith('INSERT dbo.PlanRevisions')){
    if(state.failInsert)throw new Error('Synthetic insert failure');
    state.writes.push({id:p.revision,document:JSON.parse(p.document),version:p.version});return {recordset:[]};
   }
   if(statement.startsWith('UPDATE dbo.SongPlans SET CurrentRevisionId')){
    const saved=state.writes.find(entry=>entry.id===p.revision);state.document=saved.document;state.revisionId=saved.id;state.version=saved.version;history.set(saved.id,{document:structuredClone(saved.document),version:saved.version});return {recordset:[]};
   }
   throw Error(`Unexpected synthetic SQL: ${statement}`);
  }
 }
 const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'uuid',Int:'int',SmallInt:'smallint',MAX:-1,NVarChar:()=>'',DateTime2:()=>''};
 const repository={getSong:async()=>({id:songId}),appendSongPlanRevision:input=>appendSongPlanRevision(input,{database:fn=>fn({}),Sql})};
 const post=(next,{baseRevisionId=state.revisionId,origin='user_edit',restoreFromRevisionId}={})=>dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${songId}/plan/revisions`,body:{baseRevisionId,document:next,origin,...(restoreFromRevisionId?{restoreFromRevisionId}:{})}},repository);
 return {state,post};
}

for(const legacy of [true,false])test(`actual mutation route rejects groove-only edit and unlock-plus-edit (${legacy?'legacy rendered lock':'versioned effective protection'})`,async()=>{
 const initial=fixture({legacy}),db=database(initial),changed=structuredClone(initial);changed.composition.grooveMap[0].longShortRatio={n:3,d:1};
 const expected=legacy?'composition_locked':'invalid_song_protection';
 await assert.rejects(db.post(changed),error=>error.code===expected);
 if(legacy)changed.compositionConstraints=[];else changed.protections.entries=[];
 await assert.rejects(db.post(changed),error=>error.code===(legacy?'composition_locked':'song_protection_conflict'));
 assert.deepEqual(db.state.document,initial);assert.equal(db.state.writes.length,0);
 const unlocked=structuredClone(initial);if(legacy)unlocked.compositionConstraints=[];else unlocked.protections.entries=[];
 const unlock=await db.post(unlocked);assert.equal(unlock.status,201);
 const accepted=await db.post(changed);assert.equal(accepted.status,201);assert.equal(db.state.writes.length,2);
 assert.deepEqual(db.state.document.composition.grooveMap[0].longShortRatio,{n:3,d:1});
 const stale=structuredClone(changed);stale.notes='Late result';
 await assert.rejects(db.post(stale,{baseRevisionId:id('initial')}),error=>error.code==='stale_plan_revision');assert.equal(db.state.writes.length,2);
 const restored=await db.post(initial,{origin:'restore',restoreFromRevisionId:id('initial')});assert.equal(restored.status,201);assert.deepEqual(db.state.document,initial);
});

test('failed save after explicit unlock preserves prior revision and retry creates one revision',async()=>{
 const initial=fixture(),db=database(initial),unlocked=structuredClone(initial);unlocked.protections.entries=[];
 db.state.failInsert=true;await assert.rejects(db.post(unlocked),/Synthetic insert failure/);
 assert.deepEqual(db.state.document,initial);assert.equal(db.state.writes.length,0);assert.equal(db.state.rollbacks,1);
 db.state.failInsert=false;assert.equal((await db.post(unlocked)).status,201);assert.equal(db.state.writes.length,1);
});
