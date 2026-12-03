// Actual OfflineAudioContext versus FFmpeg. Synthetic fixture, no user music or network.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {chromium} from 'playwright';
import path from 'node:path';
import {compileArrangementRender} from '../../../../services/control-plane/src/arrangement-renderer.mjs';
import {stableUuid} from '../../../../services/control-plane/src/domain.mjs';
const shared=await readFile(new URL('../../../../services/control-plane/src/arrangement-mix.mjs',import.meta.url),'utf8');
const graph=await readFile(new URL('../../src/lib/workspace/arrangement-balance.js',import.meta.url),'utf8');
const envelope=await readFile(new URL('../../src/lib/workspace/arrangement-envelope.js',import.meta.url),'utf8');
const moduleText=shared.replace('export function','function')+'\n'+graph.replace(/^import[^\n]+\n/,'')+'\n'+envelope;
const cases=[],frames=513,rate=48000;
const browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
try{
 const page=await browser.newPage();
 for(const channels of [1,2])for(const [rangeStart,rangeEnd,fadeInFrames=200,fadeOutFrames=150] of [[0,100],[67,190],[370,480],[0,513],[0,513,200,313],[150,260,200,313],[0,200,200,313],[100,200,0,513],[100,200,513,0]]){
  const clipPan=.2,trackPan=-.1;
  const gainDb=-2.731415,gain=Math.pow(10,gainDb/20),input=Array.from({length:channels},(_,c)=>Array.from({length:frames},(_,f)=>(c?-.13:.21)*Math.sin(f*.13)));
  const actual=await page.evaluate(async({moduleText,input,frames,rate,clipPan,trackPan,gain,rangeStart,rangeEnd,fadeInFrames,fadeOutFrames})=>{
   const {createArrangementBalance,scheduleArrangementEnvelope}=await import('data:text/javascript;base64,'+btoa(moduleText));
   const context=new OfflineAudioContext(2,rangeEnd-rangeStart,rate),buffer=context.createBuffer(input.length,frames,rate);
   input.forEach((values,c)=>buffer.copyToChannel(Float32Array.from(values),c));
   const source=context.createBufferSource();source.buffer=buffer;
   const level=context.createGain();
   scheduleArrangementEnvelope(level,{timelineStartFrame:0,fadeInFrames,fadeOutFrames},{baseGain:gain,effectiveStart:rangeStart,clipDuration:frames,when:0,sampleRateHz:rate,rangeEndFrame:rangeEnd});
   const balance=createArrangementBalance(context,input.length,clipPan,trackPan,0);
   source.connect(level);level.connect(balance.input);balance.output.connect(context.destination);source.start(0,rangeStart/rate,(rangeEnd-rangeStart)/rate);
   const output=await context.startRendering();return [Array.from(output.getChannelData(0)),Array.from(output.getChannelData(1))];
  },{moduleText,input,frames,rate,clipPan,trackPan,gain,rangeStart,rangeEnd,fadeInFrames,fadeOutFrames});
  const bytes=Buffer.alloc(frames*channels*4);for(let f=0;f<frames;f++)for(let c=0;c<channels;c++)bytes.writeFloatLE(input[c][f],4*(f*channels+c));
  const id=name=>stableUuid('balance-browser:'+name),trackId=id('track');
  const compiled=compileArrangementRender({schemaVersion:1,id:id('arrangement'),renderSampleRateHz:rate,
   grid:{sourceCompositionRevisionId:null,ticksPerQuarter:960,tempoMap:[],meterMap:[],alignmentState:'planned'},
   tracks:[{id:trackId,name:'Synthetic',kind:'native_track',role:null,muted:false,solo:false,gainDb:0,pan:trackPan,locks:[]}],
   clips:[{id:id('clip'),trackId,source:{assetId:id('asset'),sha256:'a'.repeat(64),sampleRateHz:rate,startSample:0,endSample:frames},timelineStartFrame:0,playbackRate:1,muted:false,gainDb,pan:clipPan,fadeInFrames,fadeOutFrames,locks:[]}]});
  const ff=spawnSync('ffmpeg',['-v','error','-f','f32le','-ar',String(rate),'-ac',String(channels),'-i','pipe:0','-filter_complex',compiled.filterGraph.replace('[master]',`[whole];[whole]atrim=start_sample=${rangeStart}:end_sample=${rangeEnd},asetpts=PTS-STARTPTS[master]`),'-map','[master]','-f','f32le','-acodec','pcm_f32le','pipe:1'],{input:bytes});
  assert.equal(ff.status,0,ff.stderr.toString());assert.equal(ff.stdout.length,(rangeEnd-rangeStart)*8);
  let maximumError=0;for(let f=0;f<rangeEnd-rangeStart;f++)for(let c=0;c<2;c++)maximumError=Math.max(maximumError,Math.abs(actual[c][f]-ff.stdout.readFloatLE(f*8+c*4)));
  assert.ok(maximumError<1e-6,`${channels} channels, pan ${clipPan}+${trackPan}: ${maximumError}`);
  cases.push({channels,clipPan,trackPan,gainDb,gain,rangeStart,rangeEnd,fadeInFrames,fadeOutFrames,frames,rate,filterGraph:compiled.filterGraph,maximumError,tolerance:1e-6});
 }
 const output=process.env.SERVICE_ROAD_BROWSER_OUTPUT||new URL('../../.browser-test-output/',import.meta.url).pathname;
 await mkdir(output,{recursive:true});await writeFile(path.join(output,'arrangement-envelope-evidence.json'),JSON.stringify({evidenceType:'Actual Chromium OfflineAudioContext selected-range fade envelopes, balance and gain versus actual compiled FFmpeg arrangement graph; synthetic mono/stereo at matching sample rates; excludes resampling, real-time loop scheduling and quantized export',passed:true,cases},null,2));
 console.log(`PASS actual Chromium/FFmpeg fade ranges: ${cases.length} mono/stereo cases, maximum absolute sample error <1e-6`);
}finally{await browser.close();}
