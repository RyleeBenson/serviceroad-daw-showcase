import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveContinuationPlacement } from '../src/continuation-placement.mjs';
import { arrangementClipDurationFrames } from '../src/arrangement.mjs';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
const id = stableUuid;
function fixture() {
  const songId=id('continuation-song'),source={songId,assetId:id('source'),sha256:'a'.repeat(64),startSample:441,endSample:44542,sampleRateHz:44100,sampleCount:88200,takeId:id('take'),regionId:id('region')};
  const clip={id:id('clip'),trackId:id('track'),source:{assetId:source.assetId,sha256:source.sha256,startSample:source.startSample,endSample:source.endSample,sampleRateHz:source.sampleRateHz,takeId:source.takeId,audioRegionId:source.regionId},timelineStartFrame:48001,playbackRate:1,muted:false,gainDb:0,pan:0,fadeInFrames:0,fadeOutFrames:0,locks:['source']};
  const track={id:clip.trackId,name:'Original',kind:'native_track',role:'guitar',muted:false,solo:false,gainDb:0,pan:0,locks:[]};
  return {songId,source,revision:{id:id('revision'),document:{arrangement:{schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,tracks:[track],clips:[clip]}}}};
}
test('continuation binds the exact original clip endpoint and leaves its bytes and document unchanged',()=>{
  const input=fixture(),before=stableJson(input),result=resolveContinuationPlacement(input),clip=input.revision.document.arrangement.clips[0];
  assert.equal(result.status,'ready');assert.equal(result.timelineStartFrame,clip.timelineStartFrame+arrangementClipDurationFrames(clip,48000));
  assert.equal(result.renderSampleRateHz,48000);assert.equal(result.source.sampleRateHz,44100);assert.equal(result.source.regionId,input.source.regionId);
  assert.equal(result.generatedPrefixPlacement,false);assert.equal(result.existingRecordingChanged,false);assert.equal(result.acousticSeamVerified,false);
  assert.equal(stableJson(input),before);const {placementSha256,...body}=result;assert.equal(placementSha256,sha256Hex(stableJson(body)));
});
test('canonical endpoint conversion uses absolute source endpoints, not rounded source duration',()=>{
  const input=fixture(),s=input.source,c=input.revision.document.arrangement.clips[0];s.startSample=1;s.endSample=7;c.source.startSample=1;c.source.endSample=7;
  const result=resolveContinuationPlacement(input);assert.equal(result.sourceDurationFrames,7);assert.equal(Math.round(6*48000/44100),7);
  // Search one exact partition where independent duration rounding differs.
  for(let start=1;start<100;start++){s.startSample=start;s.endSample=start+3;c.source.startSample=start;c.source.endSample=start+3;const expected=arrangementClipDurationFrames(c,48000);if(expected!==Math.round(3*48000/44100)){assert.equal(resolveContinuationPlacement(input).sourceDurationFrames,expected);return;}}
  assert.fail('Fixture must exercise endpoint-rounding difference');
});
test('non-unit playback rate never receives an invented continuation clock',()=>{const input=fixture();input.revision.document.arrangement.clips[0].playbackRate=2;assert.throws(()=>resolveContinuationPlacement(input),error=>error.code==='continuation_anchor_changed');});
test('duplicate placements remain ambiguous until one exact clip is selected',()=>{
  const input=fixture(),clips=input.revision.document.arrangement.clips;clips.push({...structuredClone(clips[0]),id:id('clip-second'),timelineStartFrame:96000});
  const unresolved=resolveContinuationPlacement(input);assert.equal(unresolved.status,'ambiguous');assert.equal(unresolved.candidateClipIds.length,2);
  const result=resolveContinuationPlacement({...input,selectedClipId:clips[1].id});assert.equal(result.status,'ready');assert.equal(result.clipId,clips[1].id);
});
test('an unplaced source returns a required explicit Plan placement without creating one',()=>{
  const input=fixture();delete input.revision.document.arrangement;const before=stableJson(input),result=resolveContinuationPlacement(input);
  assert.equal(result.status,'anchor_required');assert.equal(result.requiredOperation,'arrange_recording');assert.equal(result.command,'place');assert.equal(stableJson(input),before);
});
test('same-Song, exact range, selected region and Take bindings cannot be substituted',()=>{
  for(const mutate of [x=>x.source.songId=id('other-song'),x=>x.revision.songId=id('other-song')]){const input=fixture();mutate(input);assert.throws(()=>resolveContinuationPlacement(input),error=>error.code==='continuation_source_song_changed');}
  for(const mutate of [x=>x.source.endSample--,x=>x.source.sha256='b'.repeat(64),x=>x.source.takeId=id('other-take')]){
    const input=fixture();mutate(input);assert.equal(resolveContinuationPlacement(input).status,'anchor_required');
    assert.throws(()=>resolveContinuationPlacement({...input,selectedClipId:id('clip')}),error=>error.code==='continuation_anchor_changed');
  }
});
test('changed source placement yields a different exact proof and keeps muted status honest',()=>{
  const input=fixture(),before=resolveContinuationPlacement(input);input.revision.document.arrangement.clips[0].timelineStartFrame++;
  assert.notEqual(resolveContinuationPlacement(input).placementSha256,before.placementSha256);input.revision.document.arrangement.tracks[0].muted=true;
  assert.equal(resolveContinuationPlacement(input).sourceAudible,false);
});

test('verified region aliases preserve the exact existing clip instead of duplicating its PCM selection',()=>{const input=fixture(),before=stableJson(input.revision.document);input.source.regionId=id('registered-clip-alias');const result=resolveContinuationPlacement(input);assert.equal(result.status,'ready');assert.equal(result.clipId,id('clip'));assert.equal(result.source.regionId,input.source.regionId);assert.equal(stableJson(input.revision.document),before);});
