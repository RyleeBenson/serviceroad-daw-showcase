// Real SSR/hydrated Chromium component regression. All transcription results are synthetic.
// Never starts control-plane services, reads credentials, or invokes a live inference engine.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createServer as createHttpServer} from 'node:http';
import {createServer} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
const require=createRequire(import.meta.url),web=fileURLToPath(new URL('../../',import.meta.url));
const root=path.join(web,'test/browser/audio-transcription-fixture');
const output=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'.browser-test-output');
await mkdir(output,{recursive:true});
const requests=[],blocked=[],pageErrors=[],cases=[];
const evidence={evidenceType:'Real Chromium SSR hydration of production AudioTranscription.svelte and production API client; isolated fixture parent; synthetic API only. Not full app, SQL, provider, musical accuracy, or live engine qualification.',completed:false,cases,requests,blocked,pageErrors};
evidence.sourceSha256={};
for(const name of ['src/lib/workspace/AudioTranscription.svelte','src/lib/audio-transcription-api.ts'])evidence.sourceSha256[name]=createHash('sha256').update(await readFile(path.join(web,name))).digest('hex');
let browser,page,origin,mode='normal',attempt=null,reference=null,releaseDelayed;
const rawAbc='X:1\nM:4/4\nL:1/4\nK:C\nC D E F|';
const correctedAbc='X:1\nM:4/4\nL:1/4\nK:C\nC E G c|';
const result={rawAbc,uncertainty:{warnings:['polyphonic_material_may_be_incomplete'],coverage:'selected region only',confidence:null}};
const source=()=>({id:'BB765142-41F6-42B6-8276-A2608F63011F',songId:'AB765142-41F6-42B6-8276-A2608F63011F',kind:'audio',intendedRole:'motif',contentHash:'a'.repeat(64),assetId:'original-a',sampleRateHz:48000,startSample:48000,endSample:144000,reviewState:'needs_review'});
const makeAttempt=body=>({status:'completed',identity:{songId:'ab765142-41f6-42b6-8276-a2608f63011f',requestId:body.requestId,refId:body.referenceId.toLowerCase(),referenceSha256:body.contentHash,baseRevisionId:body.baseRevisionId,sourceSha256:'c'.repeat(64)},result});
const mockRoute=async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){blocked.push(url.href);return route.abort();}
    if(!url.pathname.startsWith('/control/'))return route.continue();
    const body=request.postDataJSON(),method=request.method();requests.push({method,path:url.pathname,body});
    const send=(value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
    const resource=url.pathname.split('/audio-transcriptions')[1];
    if(resource===undefined)return send({error:{message:'Unexpected endpoint'}},500);
    if(method==='GET'&&!resource)return send({attempts:attempt?[attempt]:[],cursor:null,capabilities:{configured:true,dispatchEnabled:mode!=='unavailable'}});
    if(method==='POST'&&!resource){
      assert.deepEqual({referenceId:body.referenceId,contentHash:body.contentHash,baseRevisionId:body.baseRevisionId},{referenceId:'BB765142-41F6-42B6-8276-A2608F63011F',contentHash:'a'.repeat(64),baseRevisionId:'fixture-revision-1'});
      attempt=makeAttempt(body);
      if(mode==='notation-failed')attempt={...attempt,result:{...result,rawAbc:null,outcome:{inference:'complete',notation:'failed',usable:false,originalAbcAvailable:false},uncertainty:{warnings:[{code:'notation_failed',message:'Original model evidence is retained.'}],coverage:'unknown',confidence:null}}};
      if(mode==='derived')attempt={...attempt,result:{...result,outcome:{inference:'complete',notation:'derived',usable:true,originalAbcAvailable:false},uncertainty:{warnings:[{code:'right_censored',message:'The boundary note has an unverified tail beyond the selected audio.'}],coverage:'unknown',confidence:null}}};
      if(mode==='lost'){attempt={...attempt,status:'outcome_unknown',result:undefined,hasRawResponse:true};return route.abort('failed');}
      if(mode==='delayed')await new Promise(resolve=>releaseDelayed=resolve);
      return send({attempt});
    }
    if(method==='GET')return attempt?send({attempt}):send({error:{code:'not_found',message:'No saved attempt'}},404);
    if(resource.endsWith('/recover')){attempt={...attempt,status:'completed',result,recovered:true};return send({attempt});}
    if(resource.endsWith('/attach'))reference={...source(),id:'attached-reference',contentHash:'d'.repeat(64),provenance:{transcriptionRequestId:attempt.identity.requestId},transcription:{rawAbc,currentAbc:rawAbc,rawAbcSha256:'e'.repeat(64),currentAbcSha256:'e'.repeat(64),selectionHash:'f'.repeat(64),status:'pending_review',importStatus:'imported',uncertainty:result.uncertainty,parserWarnings:['timing_quantized'],claims:{humanMusicalReviewRecorded:false,perfectTranscription:false}}};
    else if(resource.endsWith('/correct')){assert.equal(body.correctedAbc,correctedAbc);if(mode==='failed-correction')return send({error:{code:'offline_save_failed',message:'Synthetic correction save failed; your draft is still here.'}},503);if(mode==='delayed-correction')await new Promise(resolve=>releaseDelayed=resolve);reference={...reference,contentHash:'1'.repeat(64),transcription:{...reference.transcription,currentAbc:body.correctedAbc,currentAbcSha256:'2'.repeat(64),status:'corrected'}};}
    else if(resource.endsWith('/confirm')){assert.equal(body.rawAbcSha256,'e'.repeat(64));assert.equal(body.selectionHash,'f'.repeat(64));reference={...reference,contentHash:'3'.repeat(64),reviewState:'confirmed',transcription:{...reference.transcription,status:'confirmed',claims:{humanMusicalReviewRecorded:true,perfectTranscription:false}}};}
    else return send({error:{message:'Unexpected mutation'}},500);
    return send({reference,plan:{currentRevision:{id:`saved-revision-${requests.length}`}}});
};
const vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},server:{middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
const server=createHttpServer(async(req,res)=>{
  if(req.url?.startsWith('/control/')){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const bytes=Buffer.concat(chunks);
    return mockRoute({request:()=>({url:()=>origin+req.url,method:()=>req.method,postDataJSON:()=>bytes.length?JSON.parse(bytes.toString()):null}),fulfill:({status=200,contentType,body})=>{res.writeHead(status,{'content-type':contentType});res.end(body);},abort:()=>res.destroy(),continue:()=>{res.statusCode=404;res.end();}}).catch(error=>{res.statusCode=500;res.end(JSON.stringify({error:{message:String(error)}}));});
  }
  if(req.url==='/'||req.url?.startsWith('/?'))try{
    const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte');
    const {render}=await vite.ssrLoadModule('svelte/server');
    const html=await vite.transformIndexHtml('/',(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture).body));
    res.setHeader('content-type','text/html');res.end(html);
  }catch(error){res.statusCode=500;res.end(String(error));}
  else vite.middlewares(req,res,()=>{res.statusCode=404;res.end('Unknown offline fixture path');});
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
  // Compile both server and client variants even when this executor cannot start Chromium.
  const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte');
  const {render}=await vite.ssrLoadModule('svelte/server');
  assert.match(render(Fixture).body,/Audio transcription and ABC/);
  await vite.transformRequest('/Fixture.svelte');
  await vite.transformRequest('/main.js');
  await vite.transformRequest('/@fs/'+path.join(web,'src/lib/workspace/AudioTranscription.svelte'));
  await vite.transformRequest('/@fs/'+path.join(web,'src/lib/audio-transcription-api.ts'));
  evidence.compilationPassed=true;
  if(process.env.SERVICE_ROAD_BROWSER_SERVE_ONLY==='1'){
    evidence.executionSkipped='Serve-only fixture; scripted Chromium assertions were not run.';
    console.log(`OFFLINE_TRANSCRIPTION_FIXTURE_ORIGIN=${origin} PID=${process.pid}`);
    await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
  }else if(process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY==='1'){
    evidence.executionSkipped='Compile-only validation requested; Chromium assertions were not run.';
    console.log('PASS transcription fixture SSR/client compilation only; NOT a browser pass.');
  }else{
  const {chromium}=require(process.env.SERVICE_ROAD_PLAYWRIGHT_MODULE||'playwright');
  browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
  const context=await browser.newContext({viewport:{width:1200,height:1000},serviceWorkers:'block'});
  await context.route('**/*',mockRoute);
  page=await context.newPage();page.on('pageerror',error=>pageErrors.push(String(error)));
  const button=name=>page.getByRole('button',{name,exact:true});
  const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__transcriptionHydrated);await button('Audio transcription and ABC').click();await button('Check saved attempts').waitFor();};
  const enabled=async name=>{await page.waitForFunction(name=>[...document.querySelectorAll('button')].some(b=>b.textContent===name&&!b.disabled),name);};
  const settleDelayed=async(suffix='/audio-transcriptions')=>{const response=page.waitForResponse(r=>r.url().endsWith(suffix)&&r.request().method()==='POST');releaseDelayed();releaseDelayed=null;await (await response).finished();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));};
  const waitDelayed=async()=>{const started=Date.now();while(!releaseDelayed){assert.ok(Date.now()-started<5000,'delayed API request was not observed');await new Promise(resolve=>setTimeout(resolve,10));}};
  const capture=async name=>page.screenshot({path:path.join(output,`audio-transcription-${name}.png`),fullPage:true});
  await open();await enabled('Transcribe selected recording');await button('Transcribe selected recording').click();await button('Save transcription for review').waitFor();
  assert.ok(await page.getByText('polyphonic material may be incomplete',{exact:true}).isVisible());assert.ok(await page.getByText('Confidence has not been calibrated.',{exact:true}).isVisible());
  assert.equal(await button('Save transcription for review').isDisabled(),false,'uppercase SQL UUIDs match the lowercase retained attempt');
  await capture('returned');await button('Save transcription for review').click();await page.getByText('Review or correct ABC notation',{exact:true}).click();
  assert.equal(await page.getByLabel('Audio transcription ABC').inputValue(),rawAbc);assert.equal(await button('Use reviewed transcription in this Song').isDisabled(),true);
  await page.getByLabel('Audio transcription ABC').fill(correctedAbc);assert.equal(await page.getByRole('checkbox').isDisabled(),true);
  await page.getByTestId('navigation-state').filter({hasText:'unsaved correction'}).waitFor();
  await button('Audio transcription and ABC').click();assert.equal(await page.getByTestId('navigation-state').textContent(),'unsaved correction');
  await button('Audio transcription and ABC').click();await page.getByText('Review or correct ABC notation',{exact:true}).click();await button('Discard unsaved correction').click();
  assert.equal(await page.getByLabel('Audio transcription ABC').inputValue(),rawAbc);assert.equal(await page.getByTestId('navigation-state').textContent(),'clean');
  await page.getByLabel('Audio transcription ABC').fill(correctedAbc);
  mode='failed-correction';await button('Save corrected notation').click();await page.getByText('Synthetic correction save failed; your draft is still here.',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('navigation-state').textContent(),'unsaved correction');assert.equal(reference.transcription.currentAbc,rawAbc);
  mode='delayed-correction';await button('Save corrected notation').click();await waitDelayed();
  assert.equal(await page.getByTestId('navigation-state').textContent(),'working');assert.equal(await button('Save corrected notation').isDisabled(),true);
  await settleDelayed('/correct');await enabled('Check saved attempts');assert.equal(await page.getByLabel('Audio transcription ABC').inputValue(),correctedAbc);assert.equal(await page.getByTestId('navigation-state').textContent(),'clean');mode='normal';
  await page.getByRole('checkbox').check();await button('Use reviewed transcription in this Song').click();await page.getByText('Reviewed transcription is available to the Song’s musical planning.',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('saves').textContent(),'Saved callbacks: 3');assert.equal(reference.transcription.rawAbc,rawAbc);assert.equal(reference.transcription.claims.perfectTranscription,false);
  await capture('confirmed');cases.push('uppercase SQL Song/reference UUIDs match lowercase attempt → selected source → returned result and uncertainty → attach → unsaved ABC state survives close; explicit discard preserves saved notation → failed correction retains draft → in-flight correction binds working state → corrected ABC → explicit musical review; original ABC retained');
  mode='lost';attempt=null;reference=null;await page.evaluate(()=>localStorage.clear());await open();await enabled('Transcribe selected recording');const startCount=()=>requests.filter(r=>r.method==='POST'&&r.path.endsWith('/audio-transcriptions')).length;const before=startCount();
  await button('Transcribe selected recording').click();await page.getByRole('alert').waitFor();assert.equal(await button('Transcribe selected recording').isDisabled(),true);
  await page.reload();await page.waitForFunction(()=>window.__transcriptionHydrated);await button('Audio transcription and ABC').click();await button('Recover saved response').waitFor();await button('Recover saved response').click();await button('Save transcription for review').waitFor();assert.equal(startCount(),before+1);
  assert.equal(await page.evaluate(()=>localStorage.getItem('service-road:audio-transcription:AB765142-41F6-42B6-8276-A2608F63011F:BB765142-41F6-42B6-8276-A2608F63011F')),null);await capture('recovered');cases.push('lost start response survives reload; saved raw response recovers without repeated inference');
  mode='notation-failed';attempt=null;reference=null;await page.evaluate(()=>localStorage.clear());await open();await enabled('Transcribe selected recording');const failedBefore=startCount();await button('Transcribe selected recording').click();
  await page.getByText('This request finished without usable ABC notation. Its original evidence is saved. Conversion recovery should use that evidence rather than repeat inference.',{exact:true}).waitFor();
  assert.equal(await button('Save transcription for review').count(),0);assert.equal(await button('Recover saved response').count(),0);assert.equal(await page.evaluate(()=>localStorage.getItem('service-road:audio-transcription:AB765142-41F6-42B6-8276-A2608F63011F:BB765142-41F6-42B6-8276-A2608F63011F')),null);
  await page.reload();await page.waitForFunction(()=>window.__transcriptionHydrated);await button('Audio transcription and ABC').click();await button('Open saved result').click();await page.getByText('Original model evidence is retained.',{exact:true}).waitFor();assert.equal(startCount(),failedBefore+1);assert.equal(await button('Save transcription for review').count(),0);cases.push('known notation failure stays saved across reload without an empty-score attach or repeated inference');
  mode='derived';attempt=null;reference=null;await page.evaluate(()=>localStorage.clear());await open();await enabled('Transcribe selected recording');await button('Transcribe selected recording').click();await button('Save transcription for review').waitFor();
  await page.getByText('This notation was derived from saved model predictions after checking their pitches and timing. Review the reported boundary and timing differences against the original recording.',{exact:true}).waitFor();
  assert.equal(await page.getByText('The boundary note has an unverified tail beyond the selected audio.',{exact:true}).isVisible(),true);assert.equal(await page.getByTestId('saves').textContent(),'Saved callbacks: 0');cases.push('derived notation exposes its source-boundary loss before any explicit review/save');
  mode='delayed';attempt=null;await page.evaluate(()=>localStorage.clear());await open();await enabled('Transcribe selected recording');await button('Transcribe selected recording').click();
  await waitDelayed();
  await button('Navigate to another Song').click();await settleDelayed();
  assert.match(await page.getByTestId('identity').textContent(),/fixture-song-b/);assert.equal(await button('Save transcription for review').count(),0);assert.equal(await page.getByTestId('saves').textContent(),'Saved callbacks: 0');cases.push('late source result discarded after Song navigation');
  mode='delayed';attempt=null;await page.evaluate(()=>localStorage.clear());await open();await enabled('Transcribe selected recording');await button('Transcribe selected recording').click();await waitDelayed();await button('Advance saved revision').click();await settleDelayed();assert.equal(await button('Save transcription for review').count(),0);cases.push('late result discarded after base revision changes');
  mode='unavailable';attempt=null;await page.evaluate(()=>localStorage.clear());await open();await page.getByText('Transcription execution is not available on this server yet. Saved results and corrections can still be reviewed.',{exact:true}).waitFor();assert.equal(await button('Transcribe selected recording').count(),0);cases.push('unconfigured execution honestly disabled');
  assert.deepEqual(pageErrors,[]);assert.deepEqual(blocked,[]);evidence.completed=true;console.log(`PASS real hydrated transcription component: ${cases.length} offline browser scenarios`);
  }
}catch(error){evidence.failure=String(error);if(page)await page.screenshot({path:path.join(output,'audio-transcription-failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await writeFile(path.join(output,'audio-transcription-evidence.json'),JSON.stringify(evidence,null,2));releaseDelayed?.();await browser?.close();await vite.close();await new Promise(resolve=>server.close(resolve));}
