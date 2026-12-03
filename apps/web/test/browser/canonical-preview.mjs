// Isolated real component/browser verification; synthetic admission/results, pure native preflight.
// No control-plane server, database, provider, source upload, or cloud-backed dev services.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createServer as httpServer} from 'node:http';
import {createServer} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {compileCanonicalPreview} from '../../../../services/control-plane/src/canonical-preview.mjs';
const require=createRequire(import.meta.url),web=fileURLToPath(new URL('../../',import.meta.url)),root=path.join(web,'test/browser/canonical-preview-fixture');
const output=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'.browser-test-output');await mkdir(output,{recursive:true});
const source=JSON.parse(await readFile(path.join(root,'source.json'),'utf8'));
const evidence={evidenceType:'Real SSR/hydrated canonical Svelte component, production client and pure native preflight. Mock durable jobs/takes and feedback; no SQL/Blob/provider execution or musical/audio acceptance.',completed:false,cases:[],requests:[],blocked:[],pageErrors:[]};
let browser,page,origin,mode='normal',sets=[],hideIndex=0,releaseDelayed;
const makeSet=(input,key)=>{
 const preparation=compileCanonicalPreview({source,input:Object.fromEntries(Object.entries(input).filter(([k])=>k!=='preparationSha256'))});
 assert.equal(preparation.status,'prepared_with_losses');assert.equal(input.preparationSha256,preparation.reportSha256);
 const id=`set-${sets.length+1}`,asset={id:'audio',sha256:'a'.repeat(64),contentType:'audio/wav',byteCount:44,contentUrl:'/v1/assets/fixture-audio/content',sampleRateHz:48000,durationMs:2000,channels:1};
 return {id,songId:source.songId,idempotencyKey:key,sourcePlanRevisionId:source.currentRevision.id,scopeKind:'canonical_occurrence_v1',scope:{version:1,kind:'canonical_occurrence_v1',intent:input.intent,...preparation.receipt.selection,preparationSha256:preparation.reportSha256},preparationEvidence:{receipt:preparation.receipt,losses:preparation.losses,validation:preparation.validation,reportSha256:preparation.reportSha256,productionReady:false},status:'partial_outcome_unknown',createdAt:new Date().toISOString(),decision:null,candidates:preparation.candidates.map((candidate,index)=>({...candidate,id:`${id}:${candidate.slot}`,previewSetId:id,status:['succeeded','failed','outcome_unknown'][index],takes:index===0?[{id:'take-a',generationId:candidate.generationId,name:'Synthetic saved A',audio:asset,score:null,receipt:asset}]:[],audio:index===0?asset:null,failure:index===1?{code:'synthetic_failure',message:'Saved sibling B failed'}:index===2?{code:'outcome_unknown',message:'Renderer result is unknown; no automatic retry'}:null}))};
};
const mock=async route=>{
 const request=route.request(),url=new URL(request.url());if(url.origin!==origin){evidence.blocked.push(url.href);return route.abort();}
 if(!url.pathname.startsWith('/control/'))return route.continue();
 const method=request.method(),body=request.postDataJSON();evidence.requests.push({method,path:url.pathname,body});
 const send=(value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
 if(url.pathname.endsWith('/preflight')){const preparation=compileCanonicalPreview({source,input:body});if(mode==='delayed-preflight')await new Promise(resolve=>releaseDelayed=resolve);return send({preparation,execution:{providerContacted:false,jobsCreated:0,rendererConfigured:true,dispatchEnabled:true,productionReady:false}});}
 if(url.pathname.endsWith('/canonical-preview-sets')){
  if(method==='GET'){if(hideIndex>0){hideIndex--;return send({previewSets:[]});}return send({previewSets:sets});}
  if(mode==='rejected')return send({error:{code:'provider_dispatch_disabled',message:'Provider dispatch disabled'}},503);
  const key=request.headers()['idempotency-key'],existing=sets.find(set=>set.idempotencyKey===key),set=existing||makeSet(body,key);if(!existing)sets.push(set);
  if(mode==='lost'){hideIndex=1;return route.abort('failed');}
  if(mode==='delayed-create')await new Promise(resolve=>releaseDelayed=resolve);
  return send({previewSet:set,reused:!!existing});
 }
 const id=url.pathname.split('/preview-sets/')[1]?.split('/')[0],set=sets.find(item=>item.id===id);
 if(set){if(method==='PUT'){set.decision={...body};if(mode==='lost-feedback')return route.abort('failed');}return send({previewSet:set});}
 return send({error:{message:'Unexpected synthetic endpoint'}},500);
};
const vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
const server=httpServer(async(req,res)=>{
 if(req.url==='/'||req.url?.startsWith('/?'))try{const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');const html=await vite.transformIndexHtml('/',(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture).body));res.setHeader('content-type','text/html');res.end(html);}catch(error){res.statusCode=500;res.end(String(error));}
 else vite.middlewares(req,res,()=>{res.statusCode=404;res.end('Unknown isolated fixture path');});
});
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
 const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');
 assert.match(render(Fixture).body,/Generated A\/B\/C audition/);await vite.transformRequest('/Fixture.svelte');await vite.transformRequest('/main.js');await vite.transformRequest('/@fs/'+path.join(web,'src/lib/workspace/CanonicalGeneratedPreview.svelte'));evidence.compilationPassed=true;
 if(process.env.SERVICE_ROAD_BROWSER_VALIDATE_ONLY==='1'){evidence.executionSkipped='SSR and client compilation only; Chromium assertions were not run.';console.log('PASS canonical fixture SSR/client compilation only; NOT a browser pass.');}
 else {
 const {chromium}=require(process.env.SERVICE_ROAD_PLAYWRIGHT_MODULE||'playwright');browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
 const context=await browser.newContext({viewport:{width:1200,height:1000},serviceWorkers:'block'});await context.route('**/*',mock);page=await context.newPage();page.on('pageerror',error=>evidence.pageErrors.push(String(error)));page.setDefaultTimeout(10000);
 const button=name=>page.getByRole('button',{name,exact:true});
 const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__canonicalHydrated);await button('Refresh saved auditions').waitFor();};
 const select=async()=>{await page.getByLabel('Melody voice',{exact:true}).selectOption('verse-a:voice:vocal');await page.getByLabel('Purpose',{exact:true}).selectOption('vocal');await page.getByLabel('Harmony',{exact:true}).selectOption('none');await page.getByLabel('I acknowledge this saved harmony selection or deliberate omission.').check();};
 const prepare=async()=>{await select();await button('Check native preparation').click();await page.getByRole('heading',{name:'Prepared with conversion losses'}).waitFor();};
 const generate=async()=>{await page.getByLabel('I reviewed the selection and losses and want three new generated interpretations.').check();await button('Generate A/B/C audio').click();};
 const countPosts=()=>evidence.requests.filter(r=>r.method==='POST'&&r.path.endsWith('/canonical-preview-sets')).length;
 const reset=async()=>{sets=[];hideIndex=0;await page.evaluate(()=>localStorage.clear());await open();};
 const waitDelayed=async()=>{const start=Date.now();while(!releaseDelayed){assert.ok(Date.now()-start<5000);await new Promise(resolve=>setTimeout(resolve,10));}};
 const settle=async()=>{releaseDelayed();releaseDelayed=null;await page.waitForTimeout(120);};
 await open();assert.equal(await button('Check native preparation').isDisabled(),true);await prepare();assert.equal(countPosts(),0);assert.equal(await button('Generate A/B/C audio').isDisabled(),true);
 await page.getByLabel('Style direction',{exact:true}).fill('A changed direction');assert.equal(await button('Generate A/B/C audio').count(),0);await button('Check native preparation').click();await page.getByRole('heading',{name:'Prepared with conversion losses'}).waitFor();
 await generate();await page.getByRole('heading',{name:'A · Melody A'}).waitFor();assert.equal(countPosts(),1);assert.equal(await page.getByRole('button',{name:'Use this Take in Arrange',exact:true}).count(),1);
 await page.getByLabel('Closest generated direction').selectOption('set-1:A');await page.getByLabel('What worked or needs to change?').fill('Keep the contour; B failed and C is unknown.');mode='lost-feedback';await button('Save listening feedback').click();await page.getByText('Recovered your exact saved listening feedback without sending it again.',{exact:true}).waitFor();assert.equal(sets[0].decision.closestCandidateId,'set-1:A');assert.equal(evidence.requests.filter(r=>r.method==='PUT').length,1);
 await button('Use this Take in Arrange').click();assert.equal(await page.getByTestId('handoffs').textContent(),'Manual Take handoffs: 1');await page.screenshot({path:path.join(output,'canonical-preview-partial.png'),fullPage:true});evidence.cases.push('Explicit selection and loss acknowledgement → native preflight → synthetic A/B/C → partial/unknown evidence → lost-feedback read recovery → manual saved-Take handoff');
 mode='normal';await reset();await select();await page.getByLabel('Harmony',{exact:true}).selectOption('canonical');await page.getByLabel('I acknowledge this saved harmony selection or deliberate omission.').check();await button('Check native preparation').click();await page.getByRole('heading',{name:'Generation blocked by native preparation'}).waitFor();assert.equal(await button('Generate A/B/C audio').count(),0);evidence.cases.push('Unsupported native harmony is blocked without clipping, substitute, or generation');
 mode='lost';await reset();await prepare();const before=countPosts();await generate();await page.locator('section[aria-label="Pending generated preview recovery"]').waitFor();assert.equal(countPosts(),before+1);await page.reload();await page.getByText('Recovered the exact saved A/B/C request. No duplicate generation was submitted.',{exact:true}).waitFor();assert.equal(countPosts(),before+1);assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('canonical-preview:pending')).length),0);evidence.cases.push('Lost admission acknowledgement persists through reload and reconciles exact key/hash via GET without another POST');
 mode='rejected';await reset();await prepare();await generate();await page.getByText(/Generation was rejected before new jobs were saved/).waitFor();assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('canonical-preview:pending')).length),0);assert.equal(await page.getByLabel('Melody voice',{exact:true}).isDisabled(),false);evidence.cases.push('Known zero-admission rejection releases only pending local request for correction');
 mode='delayed-preflight';await reset();await select();await button('Check native preparation').click();await waitDelayed();await button('Advance saved revision').click();await settle();assert.equal(await button('Generate A/B/C audio').count(),0);evidence.cases.push('Late preflight response discarded after revision change');
 mode='normal';await reset();await prepare();mode='delayed-create';await generate();await waitDelayed();await button('Navigate to another Song').click();await settle();assert.equal(await page.getByTestId('identity').textContent(),'another-song');assert.equal(await page.getByRole('heading',{name:'A · Melody A'}).count(),0);assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('canonical-preview:pending')).length),1);mode='normal';await open();await page.getByText('Recovered the exact saved A/B/C request. No duplicate generation was submitted.',{exact:true}).waitFor();evidence.cases.push('Late admission never overwrites another Song; original Song recovers saved request on reopen');
 await button('Close panel').click();await button('Open panel').click();await page.getByRole('heading',{name:'A · Melody A'}).waitFor();evidence.cases.push('Close/reopen retrieves durable audition without generation or score mutation');
 assert.deepEqual(evidence.pageErrors,[]);assert.deepEqual(evidence.blocked,[]);evidence.completed=true;console.log(`PASS canonical generated audition: ${evidence.cases.length} real Chromium synthetic scenarios`);
}
}catch(error){evidence.failure=String(error);if(page)await page.screenshot({path:path.join(output,'canonical-preview-failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{const shutdown=setTimeout(()=>{console.error('Offline fixture shutdown exceeded five seconds; stopping this test process.');process.exit(evidence.failure?1:0);},5000);shutdown.unref();await writeFile(path.join(output,'canonical-preview-evidence.json'),JSON.stringify(evidence,null,2));releaseDelayed?.();await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await vite.close();clearTimeout(shutdown);}
// The isolated Vite SSR module runner can retain dependency handles after close.
// All evidence and owned servers are settled above; end this dedicated test process.
process.exit(0);
