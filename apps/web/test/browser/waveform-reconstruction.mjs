// Offline UI integration only. No live API, Azure, SQL, Blob or inference is used.
// Explicit synthetic transport mode is safe for CI. Private G06 mode requires both exact audio paths.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { chromium } from 'playwright';
import { loadWaveformFixture, sha256 as hash } from './waveform-reconstruction-fixture/audio-fixture.mjs';
const web=fileURLToPath(new URL('../../',import.meta.url));
const root=path.join(web,'test/browser/waveform-reconstruction-fixture');
const out=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'test/browser-output/waveform');await mkdir(out,{recursive:true});
const fixture=await loadWaveformFixture({args:process.argv.slice(2)});
const {original,reconstruction,style,originalInfo,outputInfo}=fixture;
const asset={id:'original-full',sha256:originalInfo.sha256,byteCount:originalInfo.byteCount,contentType:'audio/wav',contentUrl:'/v1/assets/original-full/content',durationMs:originalInfo.durationMs,sampleRateHz:originalInfo.sampleRateHz,channels:originalInfo.channels};
const source={songId:'fixture-song',asset,fileName:fixture.sourceFilename,role:'source',decodeSampleRateHz:originalInfo.sampleRateHz,sampleCount:originalInfo.sampleCount,waveformLevels:originalInfo.waveformLevels};
const output={assetId:'reconstruction-full',takeId:'take-reconstruction',receiptAssetId:'receipt-full',sha256:outputInfo.sha256,byteCount:outputInfo.byteCount,contentType:'audio/wav',contentUrl:'/v1/assets/reconstruction-full/content',receiptContentUrl:'/v1/assets/receipt-full/content',sampleRateHz:outputInfo.sampleRateHz,channels:outputInfo.channels,sampleCount:outputInfo.sampleCount,durationMs:outputInfo.durationMs};
let catalog=[],jobs=[],requests=[],mode='completed',enabled=true,origin='',browser,page,releaseDelayed;
const cases=[],pageErrors=[],screenshots=[];
let compilationPassed=false,browserExecuted=false,status='started',failure=null;
const caps=()=>({engine:'yue2-waveform-v1',enabled,maxSourceSeconds:60,modes:{reconstruction:{supported:true},style_variation:{supported:false},continuation:{supported:false}}});
const respond=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
// A socket reset before response headers lets Chromium transparently retry a POST.
// Send an unreadable acknowledgement instead, after the mock's chosen persistence
// boundary, so these scenarios deterministically exercise application reconciliation.
const loseAcknowledgement=res=>{res.writeHead(202,{'content-type':'application/json'});res.end('{"job":');};
// Fixed test inputs never need HMR/watchers. Disabling watch also makes compile-only cleanup deterministic.
const vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{watch:null,hmr:false,middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
const server=createHttpServer(async(req,res)=>{
 try {
  if(req.url.startsWith('/control/')) {
    const url=new URL(req.url,'http://local'),route=url.pathname;
    const chunks=[];for await(const c of req)chunks.push(c);const bytes=Buffer.concat(chunks);
    requests.push({method:req.method,path:route,key:req.headers['idempotency-key'],bytes:bytes.length});
    if(route==='/control/v1/waveform-capabilities')return respond(res,caps());
    if(route==='/control/v1/audio-transform-capability')return respond(res,{available:false,diagnostic:'Transform processing is disabled in this waveform fixture.'});
    if(route.includes('/assets/')) {
      if(route.endsWith('/receipt-full/content'))return respond(res,{source:{assetId:asset.id,sha256:asset.sha256,region:{startSample:0,endSample:1474496,sampleRateHz:48000}},output});
      const audio=route.includes('/original-full/')?original:reconstruction;
      res.writeHead(200,{'content-type':'audio/wav','content-length':audio.length});return res.end(audio);
    }
    const match=route.match(/^\/control\/v1\/songs\/([^/]+)\/(.+)$/);if(!match)return respond(res,{error:{message:'Unmocked route'}},404);
    const [,song,resource]=match;
    if(resource==='audio-workbench')return respond(res,{assets:song==='fixture-song'?catalog:[],regions:[]});
    if(resource==='plan')return respond(res,{plan:null});
    if(resource==='recordings'&&req.method==='GET')return respond(res,{recordings:[],cursor:null});
    if(resource==='audio-transforms'&&req.method==='GET')return respond(res,{jobs:[]});
    if(resource==='audio-sources'&&req.method==='POST') {assert.equal(hash(bytes),asset.sha256);catalog=[source];return respond(res,{asset:source,deduplicated:false},201);}
    if(resource==='waveform-jobs'&&req.method==='GET')return respond(res,{jobs:jobs.filter(j=>j.songId===song&&(!url.searchParams.has('idempotencyKey')||j.idempotencyKey===url.searchParams.get('idempotencyKey')))});
    if(resource==='waveform-jobs'&&req.method==='POST') {
      const body=JSON.parse(bytes);assert.equal(body.sourceAssetId,asset.id);assert.equal(body.sourceSha256,asset.sha256);assert.equal(body.mode,'reconstruction');assert.equal(body.lyrics,'[instrumental]');assert.equal(body.seed,831006);assert.equal(body.narSteps,32);assert.equal(body.style,style);
      const key=req.headers['idempotency-key'];assert.ok(key);
      const existing=jobs.find(j=>j.idempotencyKey===key);if(existing)return respond(res,{job:existing},202);
      const job={id:'job-'+(jobs.length+1),songId:song,idempotencyKey:key,source:{assetId:body.sourceAssetId,sha256:body.sourceSha256,region:body.sourceRegion},mode:'reconstruction',status:mode==='running'||mode==='cancel-lost'?'running':'completed',stage:mode==='running'||mode==='cancel-lost'?'flow':'persist',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),output:mode==='running'||mode==='cancel-lost'?null:output};
      if(mode!=='lost-before-save')jobs.push(job);
      if(mode==='delayed')await new Promise(resolve=>releaseDelayed=resolve);
      if(mode==='lost'||mode==='lost-before-save')return loseAcknowledgement(res);
      return respond(res,{job},202);
    }
    const job=jobs.find(j=>resource===`waveform-jobs/${j.id}`||resource===`waveform-jobs/${j.id}/cancel`);
    if(job&&resource.endsWith('/cancel')){job.cancelRequested=true;if(mode==='cancel-lost')return loseAcknowledgement(res);job.status='cancelled';return respond(res,{job});}
    if(job)return respond(res,{job});
    return respond(res,{error:{message:'Unmocked route'}},404);
  }
  if(req.url==='/'||req.url.startsWith('/?')) {
    const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte');const {render}=await vite.ssrLoadModule('svelte/server');
    const html=await vite.transformIndexHtml('/',(await readFile(path.join(root,'index.html'),'utf8')).replace('__WAVEFORM_FIXTURE_MODE__',fixture.mode).replace('<!--SSR-->',render(Fixture,{props:{fixtureMode:fixture.mode}}).body));res.setHeader('content-type','text/html');return res.end(html);
  }
  vite.middlewares(req,res,()=>{res.statusCode=404;res.end();});
 }catch(e){res.statusCode=500;res.end(String(e));console.error(e);}
});
try {
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
 const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'); const {render}=await vite.ssrLoadModule('svelte/server'); assert.match(render(Fixture,{props:{fixtureMode:fixture.mode}}).body,/Original audio/); await vite.transformRequest('/Fixture.svelte'); await vite.transformRequest('/main.js');compilationPassed=true;
 if(process.env.SERVICE_ROAD_BROWSER_SERVE_ONLY==='1'){catalog=[source];console.log('OFFLINE_WAVEFORM_FIXTURE_ORIGIN='+origin);await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});status='serve-only';}
 else if(process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY==='1'){status='compile-only';console.log(`PASS ${fixture.mode} fixture SSR/client compilation; Chromium scenarios NOT run.`);}
 else {
 browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
 browserExecuted=true;
 const context=await browser.newContext({viewport:{width:1280,height:1100},serviceWorkers:'block',acceptDownloads:true});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 page=await context.newPage();page.on('pageerror',e=>pageErrors.push(String(e)));
 const button=name=>page.getByRole('button',{name,exact:true});
 const settle=async()=>page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Check saved reconstructions'&&!b.disabled));
 const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__waveformHydrated);};
 const selectWhole=async()=>{await button('Select whole recording').click();await page.getByLabel('Reconstruction sound description').fill(style);await settle();};
 const startCount=()=>requests.filter(r=>r.method==='POST'&&r.path.endsWith('/waveform-jobs')).length;
 const capture=async name=>{const file=`waveform-${fixture.mode}-${name}.png`;await page.screenshot({path:path.join(out,file),fullPage:true});screenshots.push(file);};
 await open();await page.getByLabel('Choose audio source files').setInputFiles({name:fixture.sourceFilename,mimeType:'audio/wav',buffer:original});await button('Select whole recording').waitFor();await selectWhole();
 await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Reconstruct selected audio'&&!b.disabled));
 assert.equal(await button('Variation · unavailable').isDisabled(),true);assert.equal(await button('Continuation · unavailable').isDisabled(),true);
 assert.equal(await page.getByLabel('Start sample',{exact:true}).inputValue(),'0');assert.equal(await page.getByLabel('End sample',{exact:true}).inputValue(),String(originalInfo.sampleCount));
 await page.getByTestId('fixture-scope').filter({hasText:fixture.synthetic?'Synthetic transport fixture':'Private G06 fixture'}).waitFor();
 await button('Audition region').click();await page.waitForFunction(()=>{const a=document.querySelector('audio');return a&&!a.paused&&a.currentTime>0;});await page.locator('audio').evaluateAll(xs=>xs.forEach(a=>a.pause()));
 await capture('selected-original');await button('Reconstruct selected audio').click();await button('Download verified reconstruction').waitFor();
 assert.equal(startCount(),1);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 1');
 const outputAudio=page.getByLabel('Source-derived reconstruction preview');assert.match(await outputAudio.getAttribute('src'),/reconstruction-full/);assert.ok(await page.getByText(/Listen to decide whether you want to keep it/).isVisible());
 await outputAudio.evaluate(a=>a.play());await page.waitForFunction(()=>document.querySelector('audio[aria-label="Source-derived reconstruction preview"]').currentTime>0);await outputAudio.evaluate(a=>a.pause());
 const downloaded=page.waitForEvent('download');await button('Download verified reconstruction').click();const download=await downloaded;assert.equal(download.suggestedFilename(),`${fixture.sourceFilename.replace(/\.wav$/, '')}-0-${originalInfo.sampleCount}-reconstruction-${asset.sha256.slice(0,12)}.wav`);assert.equal(hash(await readFile(await download.path())),output.sha256);
 await capture('saved-reconstruction');await page.setViewportSize({width:390,height:1000});await capture('mobile-saved');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));await page.setViewportSize({width:1280,height:1100});
 cases.push(`${fixture.synthetic?'Synthetic transport marker':'Exact private G06'} bytes upload; exact 30.718667-second frame grid; HTML audio transport playback; source SHA/sample range retained; unsupported modes disabled; verified WAV download; desktop/mobile screenshots. No live inference or music-quality assessment.`);
 await page.getByLabel('End sample',{exact:true}).fill('752640');await page.getByLabel('End sample',{exact:true}).blur();assert.equal(await button('Download verified reconstruction').count(),0);assert.equal(await page.getByLabel('Source-derived reconstruction preview').count(),0);cases.push('Changing the selected range hides the previous reconstruction instead of attaching it to the wrong range');
 jobs=[];mode='lost';await page.evaluate(()=>localStorage.clear());await open();await selectWhole();const beforeLost=startCount();await button('Reconstruct selected audio').click();await page.getByRole('alert').waitFor();assert.equal(await button('Reconstruct selected audio').isDisabled(),true);
 await page.reload();await page.waitForFunction(()=>window.__waveformHydrated);await selectWhole();await button('Download verified reconstruction').waitFor();assert.equal(startCount(),beforeLost+1);cases.push('Lost POST response reconciles saved run on reload without repeated inference');
 jobs=[];mode='lost-before-save';await page.evaluate(()=>localStorage.clear());await open();await selectWhole();await button('Reconstruct selected audio').click();await page.getByRole('alert').waitFor();const key=requests.filter(r=>r.method==='POST'&&r.path.endsWith('/waveform-jobs')).at(-1).key;
 await button('Check saved reconstructions').click();await button('Retry the same reconstruction request').waitFor();mode='completed';await button('Retry the same reconstruction request').click();await button('Download verified reconstruction').waitFor();assert.equal(requests.filter(r=>r.method==='POST'&&r.path.endsWith('/waveform-jobs')).at(-1).key,key);cases.push('Unpersisted uncertain request retries only by explicit click with exact same frozen identity');
 jobs=[];mode='delayed';await page.evaluate(()=>localStorage.clear());await open();await selectWhole();await button('Reconstruct selected audio').click();const delayedUntil=Date.now()+5000;while(!releaseDelayed){assert.ok(Date.now()<delayedUntil,'Delayed POST was not observed');await new Promise(r=>setTimeout(r,10));}await button('Switch Song').click();releaseDelayed();releaseDelayed=null;await page.getByText('No source recording or estimated stem is saved with this Song yet. Record an idea or add an audio file to begin.').waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(await button('Download verified reconstruction').count(),0);cases.push('Late job response after Song navigation cannot alter the new Song or trigger its save callback');
 jobs=[];mode='cancel-lost';await page.evaluate(()=>localStorage.clear());await open();await selectWhole();await button('Reconstruct selected audio').click();await button('Request reconstruction cancellation').waitFor();await button('Request reconstruction cancellation').click();await page.getByRole('alert').waitFor();assert.equal(await button('Request reconstruction cancellation').isDisabled(),true);await button('Check saved reconstructions').click();await page.getByText('Cancellation is awaiting a stopped or finished state. Check saved reconstructions.').waitFor();assert.equal(jobs[0].status,'running');await capture('cancel-pending');jobs[0].status='cancelled';await button('Check saved reconstructions').click();await page.getByRole('heading',{name:'cancelled',exact:true}).waitFor();cases.push('Ambiguous cancellation is never called stopped; queued/running state blocks a second request until terminal read');
 jobs=[];enabled=false;await page.evaluate(()=>localStorage.clear());await open();await selectWhole();assert.equal(await button('Reconstruct selected audio').isDisabled(),true);await page.getByText(/Waveform reconstruction is not enabled/).waitFor();await capture('engine-unavailable');assert.deepEqual(pageErrors,[]);
 cases.push('Unavailable backend fails closed and leaves original audio controls usable; no page errors');
 status='passed';console.log(`PASS ${cases.length} ${fixture.mode} offline browser scenarios; no live engine or musical-quality evidence.`);
 }
} catch(error) {status='failed';failure=String(error);if(page)await page.screenshot({path:path.join(out,`waveform-${fixture.mode}-failure.png`),fullPage:true}).catch(()=>{});throw error;} finally {
 await writeFile(path.join(out,`waveform-${fixture.mode}-verification.json`),JSON.stringify({scope:fixture.evidenceScope,fixtureMode:fixture.mode,syntheticTransportOnly:fixture.synthetic,privateAudioLoaded:!fixture.synthetic,liveEngineInvoked:false,musicalQualityEvidence:false,status,compilationPassed,browserExecuted,failure,sourceFilename:fixture.sourceFilename,original:{sha256:asset.sha256,byteCount:asset.byteCount,sampleCount:originalInfo.sampleCount,sampleRateHz:originalInfo.sampleRateHz,channels:originalInfo.channels,durationMs:originalInfo.durationMs},output:{sha256:output.sha256,byteCount:output.byteCount,sampleCount:output.sampleCount,sampleRateHz:output.sampleRateHz,channels:output.channels,durationMs:output.durationMs},screenshots,cases,pageErrors,requests},null,2));
 releaseDelayed?.();await browser?.close();await vite.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
