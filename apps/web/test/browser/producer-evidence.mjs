// Actual browser integration of the production components using synthetic silence and mocked HTTP only.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { chromium } from 'playwright';
import { songId, otherSongId, assetId, baseRevisionId, originalSha256, syntheticSourceBytes, producedPlan } from './producer-evidence-fixture/data.mjs';
const web=fileURLToPath(new URL('../../',import.meta.url)),root=path.join(web,'test/browser/producer-evidence-fixture');
const out=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'test/browser-output/producer-evidence');await mkdir(out,{recursive:true});
let browser,page,origin='',mode='complete',record=null,releaseDelayed,assetCorrupt=false;
const discoveredAttemptId='aaaaaaaa-1111-4111-8111-111111111111';
const requests=[],cases=[],screenshots=[],pageErrors=[];let status='started',compilationPassed=false,browserExecuted=false,failure=null;
const respond=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
const vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{watch:null,hmr:false,middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
const server=createHttpServer(async(req,res)=>{
 try {
  const url=new URL(req.url,'http://fixture');
  if(url.pathname.startsWith('/control/')){
    if(req.method==='GET'&&url.pathname.endsWith('/arrangement/render-jobs'))return respond(res,{jobs:[],cursor:null,partial:false});
    if(req.method==='GET'&&url.pathname.endsWith('/production-decisions/history'))return respond(res,{attempts:mode==='history-active'?[record]:[],cursor:null,partial:false,activeAttemptId:mode==='history-active'?discoveredAttemptId:null});
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const bodyText=Buffer.concat(chunks).toString();requests.push({method:req.method,path:url.pathname,key:req.headers['idempotency-key'],body:bodyText});
    if(url.pathname===`/control/v1/assets/${assetId}/content`){const bytes=syntheticSourceBytes();if(assetCorrupt)bytes[60]=1;res.writeHead(200,{'content-type':'audio/wav','content-length':bytes.length});return res.end(bytes);}
    const match=url.pathname.match(/^\/control\/v1\/songs\/([^/]+)\/production-decisions(?:\/([^/]+))?(?:\/(cancel|recover))?$/);
    if(!match)return respond(res,{error:{message:'Unmocked route'}},404);
    if(req.method==='POST'&&!match[2]){
      assert.equal(match[1],songId);assert.equal(JSON.parse(bodyText).baseRevisionId,baseRevisionId);assert.ok(req.headers['idempotency-key']);record=mode==='admission-delayed'?{status:'admission_pending',workflow:{status:'admission_pending'},provider:{status:'not_dispatched'},publication:{status:'not_started'}}:{status:'response_saved'};
      if(mode==='delayed'||mode==='admission-delayed')await new Promise(resolve=>{releaseDelayed=resolve;});
      if(mode==='lost'){res.writeHead(202,{'content-type':'application/json'});return res.end('{"status":');}
      return respond(res,['complete','delayed','admission-delayed'].includes(mode)?{status:'completed',plan:producedPlan}:{status:'response_saved'});
    }
    if(!record)return respond(res,{error:{message:'No saved request'}},404);
    if(match[3]==='cancel'){
      if(mode==='cancel-unavailable')return respond(res,{status:'completed',cancellationUnavailable:true});record.status='cancelled';return respond(res,{status:'cancelled'});
    }
    if(match[3]==='recover')return respond(res,record.status==='cancelled'?{status:'cancelled'}:{status:'completed',plan:producedPlan});
    return respond(res,record);
  }
  if(url.pathname==='/'){
    const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');
    const html=await vite.transformIndexHtml('/',(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture).body));res.setHeader('content-type','text/html');return res.end(html);
  }
  vite.middlewares(req,res,()=>{res.statusCode=404;res.end();});
 }catch(error){respond(res,{error:{message:String(error)}},500);}
});
try {
 const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');assert.match(render(Fixture).body,/Source evidence/);await vite.transformRequest('/Fixture.svelte');await vite.transformRequest('/main.js');compilationPassed=true;
 if(process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY==='1'){status='compile-only';console.log('PASS producer evidence SSR/client compilation; Chromium scenarios NOT run.');}
 else {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});origin=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});browserExecuted=true;
  const context=await browser.newContext({viewport:{width:1280,height:1100},acceptDownloads:true,serviceWorkers:'block'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page=await context.newPage();page.on('pageerror',error=>pageErrors.push(String(error)));
  const button=name=>page.getByRole('button',{name,exact:true});
  const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__producerEvidenceHydrated);};
  const startCount=()=>requests.filter(item=>item.method==='POST'&&item.path.endsWith('/production-decisions')).length;
  const capture=async name=>{const file=`producer-evidence-${name}.png`;await page.screenshot({path:path.join(out,file),fullPage:true});screenshots.push(file);};
  const awaitDelayed=async()=>{const deadline=Date.now()+5000;while(!releaseDelayed){if(Date.now()>deadline)throw new Error('Timed out waiting for synthetic request admission.');await new Promise(resolve=>setTimeout(resolve,5));}};
  const reset=async(next='complete')=>{mode=next;record=next==='history-active'?{attemptId:discoveredAttemptId,baseRevisionId,createdAt:'2026-10-07T21:00:00Z',status:'queued',workflow:{status:'queued'},provider:{status:'not_dispatched'},publication:{status:'not_started'}}:null;assetCorrupt=false;await page.evaluate(()=>localStorage.clear());await open();};
  await open();await page.getByText('Correct the guidance below before confirming it. The original model evidence stays saved.',{exact:true}).waitFor();await page.getByText('Source identity and exact selection',{exact:true}).click();await page.getByText(`Original SHA-256: ${originalSha256}`,{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Selected original source window').getAttribute('src'),`/control/v1/assets/${assetId}/content#t=0.1,0.9`);
  await page.getByLabel('Selected original source window').evaluate(audio=>audio.play());await page.waitForFunction(()=>document.querySelector('audio').currentTime>0);await page.getByLabel('Selected original source window').evaluate(audio=>audio.pause());
  const downloaded=page.waitForEvent('download');await button('Download verified original WAV').click();const download=await downloaded;assert.equal(download.suggestedFilename(),`original-${assetId}.wav`);assert.equal(createHash('sha256').update(await readFile(await download.path())).digest('hex'),originalSha256);
  await capture('source-guidance');await page.setViewportSize({width:390,height:1000});await capture('source-mobile');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));await page.setViewportSize({width:1280,height:1100});
  cases.push('Actual HTML audio transport, source window/hash, uncertainty and correction guidance; original download SHA equality; desktop/mobile capture. Synthetic silence does not prove music quality.');
  assetCorrupt=true;await button('Download verified original WAV').click();await page.getByRole('alert').filter({hasText:'SHA-256 does not match'}).waitFor();assetCorrupt=false;
  cases.push('Corrupt original download bytes fail hash validation in the actual component.');
  const count=startCount();await button('Ask the producer').evaluate(element=>{element.click();element.click();});await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(startCount(),count+1);await page.getByText(/Direct waveform groove transformation is unavailable/).waitFor();await page.getByText(/No audio was rendered/).waitFor();await capture('capability-gap');cases.push('Repeated click sends one revision-bound request; saved choices show the unsupported waveform operation without claiming generation.');
  await reset('lost');const lostBefore=startCount();await button('Ask the producer').click();await page.getByText(/Recover it without repeating/).waitFor();const pending=await page.evaluate(id=>JSON.parse(localStorage.getItem(`production-request:${id}`)),songId);await page.reload();await page.waitForFunction(()=>window.__producerEvidenceHydrated);await button('Check progress').click();await page.getByText(/Recover it without repeating/).waitFor();await button('Open saved suggestion').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(startCount(),lostBefore+1);assert.ok(requests.some(item=>item.path.endsWith(`/${pending.attemptId}/recover`)));cases.push('Lost acknowledgement survives browser reload and recovers the original retained request without another prepare.');
  const discoveredBefore=startCount();await reset('history-active');await page.getByText(/Your request is saved in the queue/).waitFor();assert.equal(await page.evaluate(id=>JSON.parse(localStorage.getItem(`production-request:${id}`)).key,songId),null);await page.evaluate(()=>localStorage.clear());await page.reload();await page.waitForFunction(()=>window.__producerEvidenceHydrated);await button('Check progress').waitFor();assert.equal(startCount(),discoveredBefore);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');cases.push('Server history rediscovers queued work after browser storage loss and reload without inference or selecting/applying a historical suggestion.');
  await reset('admission-delayed');const admissionBefore=startCount();await button('Ask the producer').click();await awaitDelayed();
  const admissionIdentity=await page.evaluate(id=>JSON.parse(localStorage.getItem(`production-request:${id}`)),songId);
  await page.getByText('Saving your request',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(id=>JSON.parse(localStorage.getItem(`production-request:${id}`)),songId),admissionIdentity);
  assert.equal(startCount(),admissionBefore+1);assert.equal(await button('Ask the producer').count(),0);assert.equal(await button('Retry this request').count(),0);assert.equal(await button('Continue saving this request').isDisabled(),true);
  assert.ok(requests.some(item=>item.method==='GET'&&item.path.endsWith(`/${admissionIdentity.attemptId}`)));
  releaseDelayed();releaseDelayed=null;await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(await page.evaluate(id=>localStorage.getItem(`production-request:${id}`),songId),null);assert.equal(startCount(),admissionBefore+1);
  cases.push('A real three-second browser poll during held queue admission preserves the original identity and open POST; its later successful acknowledgement is adopted once.');
  await reset('delayed');await button('Ask the producer').click();await awaitDelayed();await button('Stop this request').click();await page.getByText(/Cancellation saved/).waitFor();releaseDelayed();releaseDelayed=null;await page.waitForTimeout(100);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');cases.push('Cancellation rejects the late complete plan and does not invoke saved callbacks.');
  await reset('delayed');await button('Ask the producer').click();await awaitDelayed();await page.waitForFunction(()=>document.querySelector('button')&&[...document.querySelectorAll('button')].some(item=>item.textContent==='Stop this request'));await button('Switch Song').click();releaseDelayed();releaseDelayed=null;await page.waitForTimeout(100);assert.equal(await page.getByTestId('current-song').textContent(),otherSongId);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');await button('Switch Song').click();await button('Check progress').waitFor();cases.push('Song navigation discards the late callback and restores only the original Song’s pending identity.');
  await reset('cancel-unavailable');await button('Ask the producer').click();await button('Check progress').waitFor();await button('Stop this request').click();await page.getByText(/already being saved/).waitFor();assert.ok(await page.evaluate(id=>localStorage.getItem(`production-request:${id}`),songId));cases.push('Irreversible save admission refusal stays pending and presents the existing Song Undo path.');
  assert.deepEqual(pageErrors,[]);status='passed';console.log(`PASS ${cases.length} producer evidence offline browser scenarios; no live inference or musical qualification.`);
 }
}catch(error){status='failed';failure=String(error);throw error;}finally{
 await writeFile(path.join(out,'producer-evidence-verification.json'),JSON.stringify({scope:'Actual production components; synthetic source silence; mocked HTTP; no live inference or private audio',status,compilationPassed,browserExecuted,failure,liveProviderInvoked:false,musicalQualification:false,originalSha256,screenshots,cases,pageErrors,requests},null,2));releaseDelayed?.();await browser?.close();await vite.close();server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
}
