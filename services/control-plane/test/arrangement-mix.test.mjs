import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {arrangementBalance} from '../src/arrangement-mix.mjs';
import {compileArrangementRender} from '../src/arrangement-renderer.mjs';
import {stableUuid} from '../src/domain.mjs';
const frames=257;
function filter(channels,pan,expression,complex=false){
 const input=Buffer.alloc(frames*channels*4);
 for(let f=0;f<frames;f++)for(let c=0;c<channels;c++)input.writeFloatLE((c?-.13:.21)*Math.sin(f*.13),4*(f*channels+c));
 const run=spawnSync('ffmpeg',['-v','error','-f','f32le','-ar','48000','-ac',String(channels),'-i','pipe:0',...(complex?['-filter_complex',expression,'-map','[master]']:['-af',`aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,${expression}`]),'-f','f32le','-acodec','pcm_f32le','pipe:1'],{input});
 assert.equal(run.status,0,run.stderr.toString());return {input,output:run.stdout};
}
test('shared balance preserves historical export behavior for mono and stereo',()=>{
 for(const channels of [1,2])for(const pan of [-1,-.7,0,.0000015,.123456789,.35,1]){
  const {left,right}=arrangementBalance(pan),id=name=>stableUuid('balance-compatibility:'+name),trackId=id('track');
  const compiled=compileArrangementRender({schemaVersion:1,id:id('arrangement'),renderSampleRateHz:48000,grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},tracks:[{id:trackId,name:'Synthetic',kind:'native_track',role:null,muted:false,solo:false,gainDb:0,pan:0,locks:[]}],clips:[{id:id('clip'),trackId,source:{assetId:id('asset'),sha256:'a'.repeat(64),sampleRateHz:48000,startSample:0,endSample:frames},timelineStartFrame:0,playbackRate:1,muted:false,gainDb:0,pan,fadeInFrames:0,fadeOutFrames:0,locks:[]}]});
  const current=filter(channels,pan,compiled.filterGraph,true),historical=filter(channels,pan,`stereotools=balance_out=${Number(pan.toFixed(6))}`);
  assert.equal(current.output.length,frames*8);
  for(let f=0;f<frames;f++)for(let c=0;c<2;c++){
   const actual=current.output.readFloatLE(f*8+c*4),old=historical.output.readFloatLE(f*8+c*4);
   const input=current.input.readFloatLE((f*channels+(channels===1?0:c))*4);
   const expected=input*(channels===1?Math.SQRT1_2:1)*(c?right:left);
   assert.ok(Math.abs(actual-old)<1e-7,`historical ${channels}/${pan}/${f}/${c}`);
   assert.ok(Math.abs(actual-expected)<1e-7,`coefficient ${channels}/${pan}/${f}/${c}`);
  }
 }
});
test('combined balance clamps and invalid values reject',()=>{
 assert.deepEqual(arrangementBalance(.8,.6),{pan:1,left:0,right:1});assert.deepEqual(arrangementBalance(-.8,-.6),{pan:-1,left:1,right:0});
 assert.throws(()=>arrangementBalance(NaN));
});
