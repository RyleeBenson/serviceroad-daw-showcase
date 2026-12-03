// Hydrated UI, pure protection baseline compiler and actual revision writer.
// SQL transport is synthetic. No live SQL/Blob, paid work or audio qualification.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createServer as createHttpServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createServer} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {chromium} from 'playwright';
import {productionFixture} from '../../../../services/control-plane/test/fixtures/production-fixture.mjs';
import {createSongPlanTransactionTransport} from '../../../../services/control-plane/test/fixtures/song-plan-transaction-transport.mjs';
import {dispatchSongProtectionRoute} from '../../../../services/control-plane/src/song-protection-api.mjs';
import {appendSongPlanRevision,getSongPlanPublication} from '../../../../services/control-plane/src/song-plan-repository.mjs';
import {createSongProtection} from '../../../../services/control-plane/src/song-protections.mjs';
const web=fileURLToPath(new URL('../../',import.meta.url)),root=path.join(web,'test/browser/song-protections-fixture'),out=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'test/browser-output/song-protections');await mkdir(out,{recursive:true});
const cases=[],requests=[],pageErrors=[];let source,transport,mode='normal',held=false,release=null,browser,page,vite,origin='',status='started',failure=null;
function initialize(next='normal'){
 source=productionFixture().source;transport=createSongPlanTransactionTransport(source);mode=next;held=false;release=null;
}
initialize();
const reply=(res,body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
const server=createHttpServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://fixture');
  if(url.pathname.startsWith('/control/')){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const text=Buffer.concat(chunks).toString(),body=text?JSON.parse(text):undefined;
   requests.push({method:req.method,path:url.pathname,body});
   const deps=transport.dependencies;
   if(req.method==='GET'&&url.pathname===`/control/v1/songs/${source.songId}/plan`)return reply(res,{plan:transport.readPlan()});
   const result=await dispatchSongProtectionRoute({method:req.method,pathname:url.pathname.replace(/^\/control/,''),body},{song:async id=>id===source.songId?{id}:null,plan:async()=>transport.readPlan(),publication:input=>getSongPlanPublication(input,deps),append:(input,options)=>appendSongPlanRevision(input,{...deps,...options})});
   if(!result)return reply(res,{error:{message:'Unmapped fixture route'}},404);
   if(req.method==='POST'&&mode==='lost'){mode='normal';res.writeHead(201,{'content-type':'application/json'});return res.end('{"applied":');}
   if(req.method==='POST'&&mode==='delayed'){held=true;await new Promise(done=>{release=done;});}
   if(req.method==='POST'&&mode==='bad-receipt'){mode='normal';result.body.plan.publication.candidateManifestHash='a'.repeat(64);}
   return reply(res,result.body,result.status);
  }
  if(url.pathname==='/'){
   const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server'),initialPlan=transport.readPlan(),props=JSON.stringify(initialPlan).replaceAll('<','\\u003c');
   const html=(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture,{props:{initialPlan}}).body).replace('<!--PROPS-->',`<script>window.__protectionPlan=${props}</script>`);res.setHeader('content-type','text/html');return res.end(await vite.transformIndexHtml('/',html));
  }
  vite.middlewares(req,res,()=>{res.statusCode=404;res.end();});
 }catch(error){reply(res,{error:{code:error.code,message:String(error.message)}},error.status??500);}
});
vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{watch:null,hmr:{server},middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
try{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});origin=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});const context=await browser.newContext({viewport:{width:1100,height:900},serviceWorkers:'block'});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());page=await context.newPage();page.on('pageerror',error=>pageErrors.push(String(error)));
 const button=name=>page.getByRole('button',{name,exact:true}),count=()=>requests.filter(item=>item.method==='POST').length;
 const waitFor=async(predicate,label)=>{const until=Date.now()+6000;while(!predicate()){if(Date.now()>until)throw new Error(`Timed out: ${label}`);await new Promise(done=>setTimeout(done,10));}};
 const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__protectionsHydrated);await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Save protection')?.disabled);};
 const reset=async(next='normal')=>{release?.();initialize(next);await open();};
 await open();const before=count();await button('Save protection').evaluate(element=>{element.click();element.click();});await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();await page.getByRole('button',{name:/Unlock Written music/}).waitFor();assert.equal(count(),before+1);
 const entry=transport.readPlan().currentRevision.document.protections.entries[0];assert.deepEqual(entry,createSongProtection(source.document,{id:entry.id,class:'symbolic',scope:entry.scope}));assert.equal(transport.pool.state.revisions.length,2);
 cases.push('Duplicate clicks save one server-computed symbolic baseline through the actual revision/publication writer.');
 await page.getByRole('button',{name:/Unlock Written music/}).click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 2'}).waitFor();assert.equal(transport.pool.state.revisions.length,3);assert.deepEqual(transport.readPlan().currentRevision.document.composition,source.document.composition);
 cases.push('Explicit unlock writes a separate unchanged-music revision.');
 await page.getByLabel('Protection promise').selectOption('effective_timing');await page.getByLabel('Protection sample rate').selectOption('44100');await button('Save protection').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 3'}).waitFor();assert.equal(transport.readPlan().currentRevision.document.protections.entries[0].sampleRateHz,44100);
 await page.reload();await page.waitForFunction(()=>window.__protectionsHydrated);await page.getByRole('button',{name:/Unlock Effective timing/}).waitFor();assert.equal(transport.pool.state.revisions.length,4);
 await page.getByText('Other protection limits',{exact:true}).click();await page.getByText('Dry recording: unavailable.',{exact:true}).waitFor();await page.getByText('Processed track: unavailable.',{exact:true}).waitFor();
 cases.push('Timing at a selected rate survives reopening; unsupported recording and mix promises remain visibly unavailable.');
 await page.setViewportSize({width:390,height:850});await page.screenshot({path:path.join(out,'protection-controls-mobile.png'),fullPage:true});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.setViewportSize({width:1100,height:900});
 await reset('lost');await button('Save protection').click();await button('Recover protection save').waitFor();const lost=requests.findLast(item=>item.method==='POST').body;assert.equal(transport.pool.state.revisions.length,2);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');await button('Recover protection save').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.deepEqual(requests.findLast(item=>item.method==='POST').body,lost);assert.equal(transport.pool.state.revisions.length,2);
 cases.push('Lost save acknowledgment recovers the same edit identity without a duplicate revision.');
 await reset('bad-receipt');await button('Save protection').click();await button('Recover protection save').waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');await button('Recover protection save').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(transport.pool.state.revisions.length,2);
 cases.push('A mismatched publication command hash cannot adopt a root; exact same-edit recovery remains available.');
 for(const action of ['Advance local Song','Switch Song','Close protection panel']){
  await reset('delayed');await button('Save protection').click();await waitFor(()=>held,'committed delayed response');await button(action).click();release();await page.waitForTimeout(150);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(transport.pool.state.revisions.length,2);
  if(action==='Close protection panel')assert.equal(await page.getByTestId('working').textContent(),'Working: false');
 }
 cases.push('Late saves after a newer local root, Song navigation or component close cannot invoke stale adoption; closing releases busy state.');
 assert.deepEqual(pageErrors,[]);status='passed';console.log(`PASS ${cases.length} hydrated protection scenarios; real revision writer and synthetic SQL only.`);
}catch(error){status='failed';failure=String(error);throw error;}finally{
 release?.();await writeFile(path.join(out,'song-protections-verification.json'),JSON.stringify({status,failure,scope:'Hydrated UI + actual protection compiler/revision writer; synthetic SQL',liveProviderInvoked:false,liveStorageQualified:false,musicalQualification:false,cases,pageErrors,requests},null,2));await browser?.close();await vite.close();server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
}
