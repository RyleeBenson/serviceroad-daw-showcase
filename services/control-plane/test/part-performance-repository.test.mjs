import test from 'node:test';
import assert from 'node:assert/strict';
import {enqueuePartPerformance} from '../src/part-performance-repository.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const songId='11111111-1111-4111-8111-111111111111',revisionId='22222222-2222-4222-8222-222222222222';
function fixture(){
 const document={schemaVersion:2,notes:'immutable test revision'};
 const sourceRoot={songId,revisionId,songEndFrame:48000,documentSha256:sha256Hex(stableJson(document))};
 const job={sourceRoot,schedule:{partId:'guitar',outputFrames:48000,commandsSha256:'a'.repeat(64)}};
 const manifest={sourceRoot,endingPolicy:'exact_length_truncate_v1',partId:'guitar',commandsSha256:job.schedule.commandsSha256,artifactKey:'b'.repeat(64),jobSha256:sha256Hex(stableJson(job))};
 const state={row:null,document,stale:false,inserts:0,rollbacks:0};let tail=Promise.resolve();
 class Transaction{
  async begin(level){assert.equal(level,'serializable');const previous=tail;tail=new Promise(resolve=>{this.release=resolve;});await previous;}
  async commit(){this.release();}
  async rollback(){state.rollbacks++;this.release();}
 }
 class Request{
  constructor(){this.values={};}
  input(name,type,value){this.values[name]=value;return this;}
  async query(sql){
   const v=this.values;
   if(sql.includes('SELECT * FROM dbo.SongPartPerformances')){assert.match(sql,/UPDLOCK,HOLDLOCK/);return {recordset:state.row?[state.row]:[]};}
   if(sql.includes('SELECT p.PlanId,pr.DocumentJson')){assert.match(sql,/p.CurrentRevisionId=@revision/);return {recordset:state.stale?[]:[{PlanId:songId,DocumentJson:JSON.stringify(state.document)}]};}
   if(sql.startsWith('INSERT dbo.SongPartPerformances')){state.inserts++;state.row={PartPerformanceId:v.id,SongId:v.song,PlanId:v.plan,PlanRevisionId:v.revision,PartId:v.part,RequestSha256:v.requestHash,PublicRequestSha256:v.publicHash,ArtifactKey:v.artifactKey,ManifestJson:v.manifest,JobJson:v.job,Status:'queued'};return {recordset:[state.row]};}
   throw Error('Unexpected SQL');
  }
 }
 const Sql={Transaction,Request,ISOLATION_LEVEL:{SERIALIZABLE:'serializable'},UniqueIdentifier:'uuid',NVarChar:()=>'',Binary:()=>'',MAX:'max'};
 return {state,args:{prepared:{job,manifest},idempotencyKey:'audition-001',database:fn=>fn({}),Sql}};
}
test('concurrent identical admission inserts one durable job',async()=>{
 const {state,args}=fixture();const results=await Promise.all([enqueuePartPerformance(args),enqueuePartPerformance(args)]);
 assert.equal(state.inserts,1);assert.equal(results.filter(r=>r.reused).length,1);assert.equal(results[0].job.id,results[1].job.id);
 assert.equal(results[0].job.status,'queued');assert.equal(results[0].job.JobJson,undefined);
});
test('idempotency conflicts and preparation-to-enqueue revision races reject',async()=>{
 let {state,args}=fixture();await enqueuePartPerformance(args);args.prepared.manifest.partId='bass';args.prepared.job.schedule.partId='bass';args.prepared.manifest.jobSha256=sha256Hex(stableJson(args.prepared.job));
 await assert.rejects(enqueuePartPerformance(args),e=>e.code==='idempotency_conflict');assert.equal(state.inserts,1);
 ({state,args}=fixture());state.stale=true;await assert.rejects(enqueuePartPerformance(args),e=>e.code==='stale_plan_revision');assert.equal(state.inserts,0);assert.equal(state.rollbacks,1);
 ({state,args}=fixture());state.document.notes='changed';await assert.rejects(enqueuePartPerformance(args),e=>e.code==='stale_plan_revision');
});
test('inconsistent prepared manifest is rejected before any database access',async()=>{
 const {args}=fixture();args.prepared.job.schedule.partId='bass';args.database=()=>{throw Error('must not connect');};
 await assert.rejects(enqueuePartPerformance(args),e=>e.code==='performance_manifest_mismatch');
});

test('completed recording listing exposes verified audio metadata without private manifests', async()=>{
 const {partPerformanceRow}=await import('../src/part-performance-repository.mjs');
 const row={PartPerformanceId:'job',SongId:songId,PlanRevisionId:revisionId,PartId:'guitar',Status:'completed',ArtifactKey:Buffer.alloc(32,1),AudioAssetId:'asset',AudioSha256:Buffer.alloc(32,2),AudioContentType:'audio/wav',AudioByteCount:'384044',SampleRateHz:48000,SampleCount:'48000',ManifestJson:JSON.stringify({private:'private fixture data must not be published'})};
 const record=partPerformanceRow(row);assert.deepEqual(record.audio,{id:'asset',sha256:'02'.repeat(32),contentType:'audio/wav',byteCount:384044,sampleRateHz:48000,sampleCount:48000});
 assert.equal(JSON.stringify(record).includes('private fixture data'),false);
 assert.throws(()=>partPerformanceRow({...row,ManifestJson:'private'}),SyntaxError);
 assert.equal('ManifestJson' in record,false);assert.equal(partPerformanceRow({...row,Status:'running'}).audio,null);
});

test('recording catalog query includes current arrangement references beyond bounded recent history',async()=>{
 const {listPartPerformances}=await import('../src/part-performance-repository.mjs');let query;
 const records=await listPartPerformances(songId,{database:async run=>run({request:()=>({input(){return this;},async query(text){query=text;return {recordset:[{PartPerformanceId:'old-applied',SongId:songId,Status:'completed',ArtifactKey:Buffer.alloc(32)}]};}})})});
 assert.match(query,/TOP \(100\)/);assert.match(query,/OPENJSON\(pr.DocumentJson,'\$\.arrangement.clips'\)/);assert.match(query,/pr.PlanRevisionId=sp.CurrentRevisionId/);assert.match(query,/WHERE p.SongId=@song AND/);assert.match(query,/OR p.PartPerformanceId IN \(SELECT PartPerformanceId FROM Referenced\)/);assert.equal(records[0].id,'old-applied');
});

 test('changed exact-length extent rejects before database access',async()=>{
  const {args}=fixture();args.prepared.job.schedule.outputFrames=48001;args.prepared.manifest.jobSha256=sha256Hex(stableJson(args.prepared.job));
  args.database=()=>assert.fail('No database access for changed extent');
  await assert.rejects(enqueuePartPerformance(args),e=>e.code==='performance_audio_extent_changed');
 });
