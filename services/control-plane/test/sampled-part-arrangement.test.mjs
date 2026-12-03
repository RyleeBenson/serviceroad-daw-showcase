import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSongPlanAssetsInTransaction} from '../src/song-plan-repository.mjs';
import {stableUuid} from '../src/domain.mjs';
const id=name=>stableUuid('sampled-arrangement:'+name);
function fixture(valid=true){
 const source={assetId:id('audio'),sha256:'a'.repeat(64),sampleRateHz:48000,startSample:0,endSample:48000,performanceJobId:id('performance')};
 const document={sectionDefinitions:[],arrangement:{tracks:[{id:id('track'),kind:'native_track'}],clips:[{trackId:id('track'),source}],grid:{sourceCompositionRevisionId:null}}};
 class Request{
  input(){return this;}
  async query(statement){
   assert.match(statement,/dbo\.SongPartPerformances/);assert.match(statement,/job\.SongId=@song/);assert.match(statement,/job\.Status='completed'/);assert.match(statement,/job\.PartPerformanceId=c\.performanceJobId/);
   return {recordset:[{sourceAssetId:source.assetId,sourceSha256:source.sha256,sourceSampleRateHz:48000,startSample:0,endSample:48000,performanceJobId:source.performanceJobId,AssetId:source.assetId,AssetSha256:source.sha256,ContentType:'audio/wav',IsLinked:true,DecodedSampleRateHz:48000,DecodedSampleCount:48000,TakeReferenceValid:true,AudioRegionReferenceValid:true,FlipCandidateReferenceValid:true,PreviewCandidateReferenceValid:true,PerformanceReferenceValid:valid}]};
  }
 }
 return {document,Request};
}
test('completed same-Song part source is admitted with exact frame evidence',async()=>{
 const f=fixture();assert.equal(await validateSongPlanAssetsInTransaction({tx:{},songId:id('song'),document:f.document,RequestClass:f.Request}),null);
});
test('foreign or mismatched performance identity fails source admission',async()=>{
 const f=fixture(false);const result=await validateSongPlanAssetsInTransaction({tx:{},songId:id('song'),document:f.document,RequestClass:f.Request});assert.equal(result.reason,'performance_reference_mismatch');
});
