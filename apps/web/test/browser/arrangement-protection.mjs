// Actual component hydration against wholly synthetic loopback API/state.
// No live API/worker, SQL/Blob, source upload, provider, or musical acceptance.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createServer as httpServer} from 'node:http';
import {createServer} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {ids,capability,plan,receipt} from '../fixtures/arrangement-recording-protection.mjs';
import {createSyntheticArrangementPlanStore} from './arrangement-protection-fixture/saved-plan-store.mjs';
const require=createRequire(import.meta.url),web=fileURLToPath(new URL('../../',import.meta.url)),root=path.join(web,'test/browser/arrangement-protection-fixture');
/** Commit a change-based number field through ordinary keyboard focus movement.
 * Playwright fill emits input, while these production controls commit on change.
 * Waiting on a disabled Save/Protect control before blurring would deadlock.
 * @param {import('playwright').Locator} field
 * @param {string} value
 */
async function fillCommittedNumber(field, value) {
 await field.fill(value);
 await field.press('Tab');
}
/** Wait for the saved revision to reach the component before the next edit.
 * The mock server updates `saved` before the response arrives; that alone does
 * not establish that the editor has reconciled its base revision.
 * @param {import('playwright').Page} page
 */
async function saveArrangementAndWait(page) {
 const response=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/plan/revisions'));
 await page.getByRole('button',{name:'Save arrangement to Plan',exact:true}).click();
 const savedResponse=await response;assert.equal(savedResponse.status(),201);
 const {plan}=await savedResponse.json();
 await page.getByText(`Plan revision ${plan.currentRevision.revisionNumber}`,{exact:true}).waitFor();
 await page.getByText('Arrangement saved as a new immutable Song Plan revision.',{exact:true}).waitFor();
}
/** Advance the shared synthetic server and wait for the client to adopt it. */
async function advanceSavedPlanAndWait(page) {
 const response=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/plan/revisions'));
 await page.getByRole('button',{name:'Advance saved Plan',exact:true}).click();
 const savedResponse=await response;assert.equal(savedResponse.status(),201);
 const {plan}=await savedResponse.json();
 await page.getByTestId('revision-id').filter({hasText:plan.currentRevision.id}).waitFor();
 await page.getByText(`Plan revision ${plan.currentRevision.revisionNumber}`,{exact:true}).waitFor();
 return plan;
}
const output=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'.browser-test-output');await mkdir(output,{recursive:true});
const evidence={evidenceType:'Real Arrangement component and production HTTP client, synthetic API/Plan/storage/proof. Backend exact PCM assembly separately tested with actual FFmpeg.',completed:false,cases:[],requests:[],blocked:[],pageErrors:[],mockErrors:[]};
const planStore=createSyntheticArrangementPlanStore(plan());
let saved=planStore.read(),renders=[],origin,mode='normal',browser,page,releaseDelayed;
const renderJobs=new Map();let renderSequence=0;
const send=(route,value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
const mock=async route=>{
 const req=route.request(),url=new URL(req.url());if(url.origin!==origin){evidence.blocked.push(url.href);return route.abort();}if(!url.pathname.startsWith('/control/'))return route.continue();
 const body=req.postDataJSON();evidence.requests.push({method:req.method(),path:url.pathname,body});
 if(url.pathname.endsWith('/arrangement/capabilities'))return send(route,{recordingProtection:capability});
 if(url.pathname.endsWith('/arrangement/renders'))return send(route,{renders:url.pathname.includes(`/songs/${ids.song}/`)?renders:[]});
 const renderMatch=url.pathname.match(/\/songs\/([^/]+)\/arrangement\/render-jobs(?:\/([^/]+)(?:\/(cancel|recover))?)?$/);
 if(renderMatch){
  const owner=renderMatch[1],attemptId=renderMatch[2],action=renderMatch[3],key=req.headers()['idempotency-key'];
  if(req.method()==='GET'){
   if(url.searchParams.has('key')){const job=[...renderJobs.values()].find(j=>j.songId===owner&&j.requestKey===url.searchParams.get('key'));return job?send(route,{job}):send(route,{error:{message:'Render request not found'}},404);}
   if(!attemptId)return send(route,{jobs:[...renderJobs.values()].filter(j=>j.songId===owner),cursor:null,partial:false});
   const job=renderJobs.get(attemptId);if(!job||job.songId!==owner)return send(route,{error:{message:'Render request not found'}},404);
   if(mode==='delayed'&&job.status==='queued'){await new Promise(resolve=>releaseDelayed=resolve);job.status='completed';job.workflow={status:'settled'};renders=[job.render,...renders];}
   return send(route,{job});
  }
  if(attemptId){const job=renderJobs.get(attemptId);if(action==='cancel'){job.status='cancelled';job.workflow={status:'cancelled'};job.cancelRequested=true;}return send(route,{job});}
  assert.equal(body.planRevisionId,saved.currentRevision.id,'a new render must target the current saved fixture revision');
  if(mode==='unsupported')return send(route,{error:{code:'arrangement_recording_format_unsupported',message:'Exact master PCM protection currently requires stereo signed-16-bit PCM at the arrangement sample rate.'}},409);
  const result=receipt(body.planRevisionId);if(!saved.currentRevision.document.arrangement.clips.some(c=>c.recordingProtection))delete result.recordingProtection;
  const job={attemptId:`00000000-0000-4000-8000-${String(++renderSequence+500).padStart(12,'0')}`,songId:owner,baseRevisionId:body.planRevisionId,requestKey:key,status:['queued','delayed'].includes(mode)?'queued':'completed',workflow:{status:['queued','delayed'].includes(mode)?'queued':'settled'},render:result};
  renderJobs.set(job.attemptId,job);if(job.status==='completed')renders=[result,...renders.filter(r=>r.planRevisionId!==result.planRevisionId)];
  if(mode==='lost')return route.abort('failed');return send(route,{job},202);
 }
 if(url.pathname.endsWith('/plan/revisions')){
  saved=planStore.append(body);return send(route,{plan:saved},201);
 }
 if(url.pathname.endsWith('/plan'))return send(route,{plan:saved});
 if(url.pathname.endsWith('/audio-workbench'))return send(route,{assets:[],regions:[]});
 if(url.pathname.endsWith('/preview-sets'))return send(route,{previewSets:[]});
 if(url.pathname.endsWith('/performances'))return send(route,{performances:[]});
 if(url.pathname.endsWith('/stem-separations'))return send(route,{jobs:[]});
 if(url.pathname.endsWith('/stem-separation/capability'))return send(route,{available:false,state:'unavailable',execution:'local',automaticDownloads:false,estimated:true,stemNames:[],limits:{},model:{}});
 throw new Error(`Unexpected synthetic endpoint: ${req.method()} ${url.pathname}`);
};
const vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
const server=httpServer(async(req,res)=>{
 if(req.url==='/')try{const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');const html=await vite.transformIndexHtml('/',(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture).body));res.setHeader('content-type','text/html');res.end(html);}catch(error){res.statusCode=500;res.end(String(error));}
 else vite.middlewares(req,res,()=>{res.statusCode=404;res.end('Unknown fixture path');});
});
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
 const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');assert.match(render(Fixture).body,/Optional exact recording protection/);
 await vite.transformRequest('/Fixture.svelte');await vite.transformRequest('/main.js');await vite.transformRequest('/@fs/'+path.join(web,'src/lib/workspace/ArrangementPanel.svelte'));await vite.transformRequest('/@fs/'+path.join(web,'src/lib/workspace/ArrangementRecordingProof.svelte'));evidence.compilationPassed=true;
 if(process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY==='1'){evidence.executionSkipped='SSR/client fixture compilation only. No Chromium assertions were run.';console.log('PASS arrangement protection SSR/client compilation only; NOT a browser pass.');}
 else{
  const {chromium}=require(process.env.SERVICE_ROAD_PLAYWRIGHT_MODULE||'playwright');browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
  const context=await browser.newContext({viewport:{width:1240,height:1100},serviceWorkers:'block'});await context.route('**/*',route=>mock(route).catch(error=>{evidence.mockErrors.push(String(error));return send(route,{error:{message:String(error)}},500);}));page=await context.newPage();page.on('pageerror',error=>evidence.pageErrors.push(String(error)));page.setDefaultTimeout(10000);
  const button=name=>page.getByRole('button',{name,exact:true}),control=()=>page.getByLabel('Protect this recording exactly in the final WAV',{exact:true});
  const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__arrangementProtectionHydrated);await control().waitFor();};
  const posts=()=>evidence.requests.filter(r=>r.method==='POST'&&r.path.endsWith('/arrangement/render-jobs')).length;
  await open();await control().check();await saveArrangementAndWait(page);await page.getByText('Protection saved; unchanged samples are confirmed only by a successful export proof.',{exact:true}).waitFor();assert.equal(saved.currentRevision.document.arrangement.clips[0].recordingProtection,'exact_master_pcm');
  await button('Close panel').click();await button('Open panel').click();assert.equal(await control().isChecked(),true);assert.equal(await page.getByLabel('Source start sample',{exact:true}).isDisabled(),true);evidence.cases.push('Opt-in → real Plan callback → synthetic persisted revision → close/reopen with protected controls');
  mode='lost';const before=posts();await button('Render & save WAV').click();await page.getByText(/WAV rendered and saved from Plan revision/).waitFor();await page.getByText('Exact recording verified in this export',{exact:true}).waitFor();assert.equal(posts(),before+1);await button('Refresh saved WAV receipts').click();assert.equal(posts(),before+1);await page.screenshot({path:path.join(output,'arrangement-protection-recovered.png'),fullPage:true});evidence.cases.push('Lost render admission acknowledgment → exact-key GET discovery → revision-bound PCM proof, no repeated POST');
  const protectedRevision=structuredClone(saved.currentRevision);await advanceSavedPlanAndWait(page);assert.equal(saved.currentRevision.parentRevisionId,protectedRevision.id);assert.deepEqual(planStore.readRevision(protectedRevision.id),protectedRevision);mode='queued';await button('Render & save WAV').click();await page.getByText(/Waiting for the CPU renderer/).waitFor();
  await button('Close panel').click();await page.waitForTimeout(100);const observedAfterClose=evidence.requests.filter(r=>r.method==='GET'&&r.path.includes('/arrangement/render-jobs')).length;await page.waitForTimeout(1800);assert.equal(evidence.requests.filter(r=>r.method==='GET'&&r.path.includes('/arrangement/render-jobs')).length,observedAfterClose,'unmounted observation polling stops without cancelling durable work');
  await button('Open panel').click();await page.getByText(/Waiting for the CPU renderer/).waitFor();await button('Cancel render').click();await page.getByText(/Cancellation saved/).waitFor();evidence.cases.push('Queued request survives close/reopen; observation GETs stop on destroy, fresh component discovers it and durable Cancel is explicit');
  await control().uncheck();assert.equal(await page.getByLabel('Source start sample',{exact:true}).isDisabled(),true);await saveArrangementAndWait(page);await fillCommittedNumber(page.getByLabel('Source start sample',{exact:true}),'174');await saveArrangementAndWait(page);assert.equal(saved.currentRevision.document.arrangement.clips[0].source.startSample,174);evidence.cases.push('Unlock remains staged until separate Plan save, then exact source editing becomes available');
  await fillCommittedNumber(page.getByLabel('Gain dB',{exact:true}).first(),'-3');assert.equal(await control().isDisabled(),true);await page.getByText(/set clip and track gain\/pan to zero/).waitFor();await fillCommittedNumber(page.getByLabel('Gain dB',{exact:true}).first(),'0');await control().check();await saveArrangementAndWait(page);mode='unsupported';await button('Render & save WAV').click();await page.getByText(/Exact master PCM protection currently requires/).waitFor();evidence.cases.push('Processing conflicts are explained; unsupported source-format rejection retains original and saved protection without false proof');
  await advanceSavedPlanAndWait(page);mode='delayed';await button('Render & save WAV').click();const deadline=Date.now()+5000;while(!releaseDelayed){assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,10));}await button('Change Song').click();releaseDelayed();releaseDelayed=null;await page.waitForTimeout(100);assert.equal(await page.getByTestId('identity').textContent(),ids.other);assert.equal(await page.getByText(/WAV rendered and saved from Plan revision/).count(),0);evidence.cases.push('Late render completion cannot overwrite another Song');
  assert.deepEqual(evidence.pageErrors,[]);assert.deepEqual(evidence.blocked,[]);assert.deepEqual(evidence.mockErrors,[]);evidence.completed=true;console.log(`PASS arrangement protection: ${evidence.cases.length} browser scenarios`);
 }
}catch(error){evidence.failure=String(error);if(page)await page.screenshot({path:path.join(output,'arrangement-protection-failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{const deadline=setTimeout(()=>process.exit(evidence.failure||evidence.mockErrors.length?1:0),5000);deadline.unref();evidence.savedPlanHistory=planStore.history();await writeFile(path.join(output,'arrangement-protection-evidence.json'),JSON.stringify(evidence,null,2));releaseDelayed?.();await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await vite.close();clearTimeout(deadline);}
process.exit(0);
