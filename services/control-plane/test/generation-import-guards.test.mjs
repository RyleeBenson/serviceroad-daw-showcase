import test from 'node:test';
import assert from 'node:assert/strict';
import {assertGenerationImportSources} from '../src/generation-import-guards.mjs';
import {songPlanDocumentHash} from '../src/song-plan-publication.mjs';
const song='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',revision='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',asset='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const document={schemaVersion:1,source:'test-only-document'},sha='d'.repeat(64);
const input=()=>({songId:song,expectedSongPlan:{revisionId:revision,documentSha256:songPlanDocumentHash(document)},expectedSourceAssets:[{assetId:asset,sha256:sha,decodeSampleRateHz:48000,sampleCount:96001}]});
function fixture({root={CurrentRevisionId:revision,DocumentJson:JSON.stringify(document)},source={Sha256:Buffer.from(sha,'hex'),DecodeSampleRateHz:48000,SampleCount:96001}}={}){
 const calls=[],tx={testTransaction:true};
 class Request{constructor(value){assert.equal(value,tx);this.inputs={};}input(key,_type,value){this.inputs[key]=value;return this;}async query(sql){calls.push({sql,inputs:this.inputs});assert.match(sql,/UPDLOCK,HOLDLOCK/);return {recordset:sql.includes('dbo.SongPlans')?(root?[root]:[]):source?[source]:[]};}}
 return {tx,calls,Sql:{Request,UniqueIdentifier:'uuid'}};
}
test('pinned import validates current root and exact same-Song decoded source while holding transaction locks',async()=>{
 const h=fixture();await assertGenerationImportSources(h.tx,input(),h.Sql);assert.equal(h.calls.length,2);assert.equal(h.calls[0].inputs.song,song);assert.equal(h.calls[1].inputs.asset,asset);assert.match(h.calls[1].sql,/s.SongId=@song/);assert.match(h.calls[1].sql,/dbo.SongAssets/);
});
test('root change, missing root, corruption and same-revision content drift reject before source acceptance',async()=>{
 for(const root of [null,{CurrentRevisionId:asset,DocumentJson:JSON.stringify(document)},{CurrentRevisionId:revision,DocumentJson:'bad-json'},{CurrentRevisionId:revision,DocumentJson:JSON.stringify({...document,source:'changed'})}]){
  const h=fixture({root});await assert.rejects(assertGenerationImportSources(h.tx,input(),h.Sql),error=>error.code==='generation_import_source_changed');assert.equal(h.calls.length,1);
 }
});
test('foreign source, hash, sample-rate and frame-count drift reject publication',async()=>{
 for(const source of [null,{Sha256:Buffer.alloc(32),DecodeSampleRateHz:48000,SampleCount:96001},{Sha256:Buffer.from(sha,'hex'),DecodeSampleRateHz:44100,SampleCount:96001},{Sha256:Buffer.from(sha,'hex'),DecodeSampleRateHz:48000,SampleCount:96000}]){
  const h=fixture({source});await assert.rejects(assertGenerationImportSources(h.tx,input(),h.Sql),error=>error.code==='generation_import_source_changed');
 }
});
test('duplicate or unbounded source bindings fail without a database query; legacy imports remain unchanged',async()=>{
 const h=fixture();const bad=input();bad.expectedSourceAssets.push({...bad.expectedSourceAssets[0]});await assert.rejects(assertGenerationImportSources(h.tx,bad,h.Sql),error=>error.code==='invalid_generation_import_binding');assert.equal(h.calls.length,0);
 await assertGenerationImportSources(h.tx,{songId:song},h.Sql);assert.equal(h.calls.length,0);
});
