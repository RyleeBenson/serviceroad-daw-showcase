import test from 'node:test';import assert from 'node:assert/strict';
import {productionSourceAssetClaims,assertProductionSourceAssetRows,assertProductionSourceAssetsInTransaction} from '../src/production-source-assets.mjs';
import {audioPerceptionFixture} from './fixtures/audio-perception-fixtures.mjs';
const fixture=audioPerceptionFixture('hum',{flat:true});fixture.snapshot.byteCount=fixture.bytes.length;
const claims=productionSourceAssetClaims([fixture.snapshot]);
const row={ReferenceId:fixture.sourceReferenceId.toUpperCase(),AssetId:fixture.snapshot.assetId.toUpperCase(),IsLinked:true,AssetSha256:fixture.snapshot.sha256.toUpperCase(),ContentType:'audio/wav',ByteCount:fixture.bytes.length,DecodedSampleRateHz:16000,DecodedSampleCount:16000};
test('actual original SQL identity supports uppercase GUIDs without following mutable region edits',()=>{assert.equal(assertProductionSourceAssetRows(claims,[row]),true);assert.equal(claims[0].startSample,1600);assert.equal(claims[0].endSample,14400);});
test('original unlink/hash/rate/decoded-range or byte-count changes block admission',()=>{for(const mutation of [{IsLinked:false},{AssetSha256:'a'.repeat(64)},{ByteCount:1},{DecodedSampleRateHz:48000},{DecodedSampleCount:1000},{DecodedSampleCount:null},{AssetId:null}])assert.throws(()=>assertProductionSourceAssetRows(claims,[{...row,...mutation}]),/original|source|crop/);});
test('final source proof uses existing transaction locks and exact original metadata, never mutable AudioRegions',async()=>{
 let query,values;class Request{constructor(tx){assert.equal(tx,'existing-transaction');this.values={};}input(key,type,value){this.values[key]=value;return this;}async query(sql){query=sql;values=this.values;return{recordset:[row]};}}
 await assertProductionSourceAssetsInTransaction({tx:'existing-transaction',Sql:{Request,UniqueIdentifier:'uuid',NVarChar:()=>'',MAX:-1},songId:fixture.songId,references:[fixture.snapshot]});
 assert.match(query,/Assets a WITH\(UPDLOCK,HOLDLOCK\)/);assert.match(query,/SongAudioAssets/);assert.doesNotMatch(query,/AudioRegions/);assert.equal(values.song,fixture.songId);assert.equal(JSON.parse(values.sources)[0].assetId,fixture.snapshot.assetId);
});
