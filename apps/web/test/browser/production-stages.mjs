// Real hydrated UI and local durable/pure stage engine. SQL publication is a
// synthetic in-memory contract; no external storage, paid inference or audio.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer as createHttpServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createServer} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import {chromium} from 'playwright';
import {productionFixture,operation,ids} from '../../../../services/control-plane/test/fixtures/production-fixture.mjs';
import {productionHash} from '../../../../services/control-plane/src/production-decision.mjs';
import {stableUuid} from '../../../../services/control-plane/src/domain.mjs';
import {createProductionStageStore} from '../../../../services/control-plane/src/production-stage-store.mjs';
import {createProductionStages} from '../../../../services/control-plane/src/production-stage-core.mjs';
import {createProductionStageExecutors,finalizeProductionStages} from '../../../../services/control-plane/src/production-stage-adapters.mjs';
import {dispatchProductionStageRoute} from '../../../../services/control-plane/src/production-stage-api.mjs';
import {compileRationalCompositionEdit} from '../../../../services/control-plane/src/rational-composition-proposal.mjs';
import {validateSongPlanDocument} from '../../../../services/control-plane/src/song-plan.mjs';
import {readProductionStageComponentFixture} from './production-stages-fixture/component-reads.mjs';

const web=fileURLToPath(new URL('../../',import.meta.url)),root=path.join(web,'test/browser/production-stages-fixture');
const out=process.env.SERVICE_ROAD_BROWSER_OUTPUT||path.join(web,'test/browser-output/production-stages');await mkdir(out,{recursive:true});
const spool=await mkdtemp(path.join(tmpdir(),'production-stages-browser-'));
const requests=[],cases=[],pageErrors=[],unexpectedRequests=[];let sequence=0,source,initialPlan,currentPlan,stages,mode='normal',hold=null,held=false,browser,page,origin='',status='started',failure=null;
let publicationCount=0,executionCount=0,readbackUnavailable=false,parentMode=false;
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const reply=(res,value,statusCode=200)=>{res.writeHead(statusCode,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
function initialize(next='normal'){
 mode=next;hold=deferred();held=false;publicationCount=0;executionCount=0;readbackUnavailable=false;parentMode=false;
 const f=productionFixture();
 if(next!=='unsupported')f.decision.operations=[operation('edit_composition',{id:'score:pitch',compositionTargets:['verse-a:entry'],requiredCapabilities:['canonical_composition'],parameters:{schemaVersion:2,baseRevisionId:ids.base,planHash:f.decision.binding.planHash,compositionHash:f.decision.binding.compositionHash,commands:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:49}]}]}})];
 f.source.document.production=f.decision;source=f.source;
 initialPlan={songId:ids.song,currentRevision:{id:ids.base,revisionNumber:1,parentRevisionId:null,document:structuredClone(source.document)}};currentPlan=structuredClone(initialPlan);
 const publications=new Map(),executors=createProductionStageExecutors();
 for(const [kind,adapter]of executors)executors.set(kind,{...adapter,execute:async context=>{executionCount++;if(next==='delayed-run'){held=true;await hold.promise;}return adapter.execute(context);}});
 const store=createProductionStageStore({production:false,rootDirectory:path.join(spool,String(++sequence))});let failSaved=next==='publication-state-lost';
 stages=createProductionStages({store:{...store,compareAndSwap:async(...args)=>{if(failSaved&&args[3].phase==='saved'){failSaved=false;throw new Error('Synthetic saved-state update failed after SQL commit.');}return store.compareAndSwap(...args);}},executors,finalize:finalizeProductionStages,
  readPublication:async({publication})=>{
   if(readbackUnavailable)throw Object.assign(new Error('Synthetic exact publication readback is unavailable. Confirm this same saved draft again.'),{status:503});
   const retained=publications.get(publication.publicationId);
   // SQL returns today's root separately from the immutable published revision.
   return retained?structuredClone({...currentPlan,publishedRevision:retained.publishedRevision,publication:retained.publication,reused:true}):null;
  },
  assertInTransaction:async()=>true,
  append:async(input,{publication,beforeWrite})=>{
   const prior=publications.get(publication.publicationId);if(prior)return prior;
   if(currentPlan.currentRevision.id!==input.baseRevisionId)return {stale:true};
   await beforeWrite({currentPlan,document:input.document});
   publicationCount++;
   const publishedRevision={id:stableUuid(`stage-browser-published:${sequence}:${publication.publicationId}`),revisionNumber:2,parentRevisionId:ids.base,document:input.document};
   currentPlan={songId:ids.song,currentRevision:publishedRevision};
   const result={...currentPlan,publishedRevision,publication:{...publication,status:'saved'},reused:false};publications.set(publication.publicationId,structuredClone(result));return structuredClone(result);
  }
 });
}
initialize();
let vite;
const server=createHttpServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://fixture');
  if(url.pathname.startsWith('/control/')){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const text=Buffer.concat(chunks).toString(),body=text?JSON.parse(text):undefined;
   const call={method:req.method,path:url.pathname,body,key:req.headers['idempotency-key']};requests.push(call);
   const componentRead=readProductionStageComponentFixture({method:req.method,pathname:url.pathname,songId:ids.song});
   if(componentRead)return reply(res,componentRead);
   if(!url.pathname.includes('/production-stages')){unexpectedRequests.push(call);return reply(res,{error:{message:'Unmapped fixture route'}},404);}
   if(mode==='missing-create'&&req.method==='POST'&&url.pathname.endsWith('/production-stages')){mode='normal';return reply(res,{error:{message:'Synthetic request was not admitted.'}},503);}
   const result=await dispatchProductionStageRoute({method:req.method,pathname:url.pathname.replace(/^\/control/,''),body,query:Object.fromEntries(url.searchParams),idempotencyKey:call.key},{stages,song:async songId=>({id:songId}),plan:async()=>currentPlan,references:async()=>[]});
   if(!result){unexpectedRequests.push(call);return reply(res,{error:{message:'Route unavailable'}},404);}
   if(mode==='lost-create'&&req.method==='POST'&&url.pathname.endsWith('/production-stages')){res.writeHead(201,{'content-type':'application/json'});return res.end('{"candidate":');}
   if(mode==='lost-keep'&&url.pathname.endsWith('/keep')){mode='normal';res.writeHead(201,{'content-type':'application/json'});return res.end('{"candidate":');}
   if(mode==='delayed-keep'&&url.pathname.endsWith('/keep')){held=true;await hold.promise;}
   if(mode==='bad-keep-receipt'&&url.pathname.endsWith('/keep'))result.body.plan.publishedRevision.id=stableUuid('wrong-published-stage-revision');
   if(mode==='changed-confirmation'&&url.pathname.endsWith('/keep')){result.body.plan.publishedRevision.id=stableUuid('replaced-publication');result.body.candidate.publication.revisionId=result.body.plan.publishedRevision.id;}
   return reply(res,result.body,result.status);
  }
  if(url.pathname==='/'){
   const {default:Fixture}=await vite.ssrLoadModule('/Fixture.svelte'),{render}=await vite.ssrLoadModule('svelte/server');
   const props=JSON.stringify(initialPlan).replaceAll('<','\\u003c');
   const html=(await readFile(path.join(root,'index.html'),'utf8')).replace('<!--SSR-->',render(Fixture,{props:{initialPlan,parentMode}}).body).replace('<!--PROPS-->',`<script>window.__stageFixturePlan=${props};window.__stageFixtureParent=${parentMode}</script>`);
   res.setHeader('content-type','text/html');return res.end(await vite.transformIndexHtml('/',html));
  }
  vite.middlewares(req,res,()=>{res.statusCode=404;res.end();});
 }catch(error){reply(res,{error:{message:String(error.message??error),code:error.code}},error.status??500);}
});
// Share this fixture's ephemeral HTTP server for Vite's browser transport;
// independent agents' browser fixtures must never compete for port 24678.
vite=await createServer({configFile:false,root,envFile:false,plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},optimizeDeps:{noDiscovery:true,include:[]},server:{watch:null,hmr:{server},middlewareMode:true,fs:{allow:[web]}},appType:'custom'});
try{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});origin=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,executablePath:process.env.SERVICE_ROAD_CHROMIUM||undefined});
 const context=await browser.newContext({viewport:{width:1100,height:950},serviceWorkers:'block'});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 page=await context.newPage();page.on('pageerror',error=>pageErrors.push(String(error)));
 const button=name=>page.getByRole('button',{name,exact:true}),waitFor=async(predicate,label)=>{const until=Date.now()+6000;while(!predicate()){if(Date.now()>until)throw new Error(`Timed out: ${label}`);await new Promise(resolve=>setTimeout(resolve,10));}};
 const open=async()=>{await page.goto(origin);await page.waitForFunction(()=>window.__productionStagesHydrated);await page.getByText('Review a complete edit draft',{exact:true}).click();};
 const reset=async(next='normal')=>{hold.resolve();initialize(next);await page.evaluate(()=>localStorage.clear());await open();};
 const count=(suffix,method='POST')=>requests.filter(call=>call.method===method&&call.path.endsWith(suffix)).length;
 const prepare=async()=>{await button('Prepare edit draft').click();await button('Build complete draft').waitFor();};
 const build=async()=>{await prepare();await button('Build complete draft').click();await button('Keep all draft edits').waitFor();};
 const loseKeep=async()=>{
  await reset('lost-keep');await build();await button('Keep all draft edits').click();await page.getByRole('alert').waitFor();
  const pointer=await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)),ids.song),retained=await stages.get(ids.song,pointer.id);
  assert.equal(retained.phase,'saved');assert.equal(publicationCount,1);assert.equal(executionCount,1);
  assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
  return {id:pointer.id,revisionId:retained.publication.revisionId};
 };
 const checkSaved=async()=>{await button('Check saved draft').click();await button('Confirm saved draft').waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');};
 await open();
 let before=count('/production-stages');await button('Prepare edit draft').evaluate(element=>{element.click();element.click();});await button('Build complete draft').waitFor();assert.equal(count('/production-stages'),before+1);
 const pointer=await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)),ids.song),sent=requests.findLast(call=>call.method==='POST'&&call.path.endsWith('/production-stages'));
 assert.equal(pointer.id,stableUuid(`production-stage:v1:${ids.song}:${sent.key}`));assert.equal(pointer.productionDecisionHash,productionHash(source.document.production));
 await button('Build complete draft').click();await button('Keep all draft edits').waitFor();assert.equal((await stages.get(ids.song,pointer.id)).candidate.document.composition.events.find(event=>event.id==='verse-a:entry').midi,49);
 await button('Keep all draft edits').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();
 cases.push('Duplicate hydrated clicks submit one stable key; real stage engine edits the selected pitch and Keep adopts only exact synthetic SQL publication readback.');

 const committed=await loseKeep();await checkSaved();let keepCount=count('/keep');await button('Confirm saved draft').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();
 assert.equal(await page.getByTestId('revision-id').textContent(),committed.revisionId);assert.equal(count('/keep'),keepCount+1);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 assert.equal(requests.findLast(call=>call.path.endsWith('/keep')).path,`/control/v1/songs/${ids.song}/production-stages/${committed.id}/keep`);
 cases.push('SQL publication and saved candidate survive a lost HTTP Keep acknowledgement; GET exposes explicit confirmation, and the same candidate readback adopts once without a new publication or execution.');

 const withoutPointer=await loseKeep();before=count('/production-stages');await page.evaluate(()=>localStorage.clear());await open();await button('Find saved drafts').click();await button('Open saved draft · saved').click();await button('Confirm saved draft').waitFor();
 assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(await page.evaluate(song=>localStorage.getItem(`production-stage:${song}`),ids.song),null);
 await button('Confirm saved draft').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(await page.getByTestId('revision-id').textContent(),withoutPointer.revisionId);assert.equal(count('/production-stages'),before);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 cases.push('After browser pointer loss and reload, server history opens the saved candidate read-only; explicit confirmation recovers its exact publication without another draft.');

 const archivedCandidate=await loseKeep(),publishedBeforeEdit=structuredClone(currentPlan.currentRevision);
 const edited=compileRationalCompositionEdit({document:publishedBeforeEdit.document,baseRevisionId:publishedBeforeEdit.id,
  selection:{occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch']},
  operation:{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch'],changes:[{eventId:'verse-a:entry',midi:50}]}});
 const archivedDocument=validateSongPlanDocument(edited.afterDocument),archivedRevisionId=stableUuid('stage-browser-archived-parent-root');
 assert.equal(archivedDocument.production,undefined);assert.equal(archivedDocument.productionArchive.sourceRevisionId,archivedCandidate.revisionId);
 assert.equal(archivedDocument.productionArchive.productionHash,productionHash(publishedBeforeEdit.document.production));
 assert.equal(archivedDocument.productionArchive.applicationHash,productionHash(publishedBeforeEdit.document.production.application));
 currentPlan={...currentPlan,undoTarget:publishedBeforeEdit,currentRevision:{...publishedBeforeEdit,id:archivedRevisionId,parentRevisionId:publishedBeforeEdit.id,revisionNumber:3,document:archivedDocument}};
 const archivedRootHash=productionHash(currentPlan.currentRevision.document);initialPlan=structuredClone(currentPlan);parentMode=true;
 const parentRequestStart=requests.length,parentKeepCount=count('/keep');before=count('/production-stages');await page.evaluate(()=>localStorage.clear());
 const parentRenderRead=page.waitForResponse(response=>response.url()===`${origin}/control/v1/songs/${ids.song}/arrangement/render-jobs`&&response.request().method()==='GET');
 await open();const parentRenderResponse=await parentRenderRead;assert.equal(parentRenderResponse.status(),200);assert.deepEqual(await parentRenderResponse.json(),{jobs:[],cursor:null,partial:false});await parentRenderResponse.finished();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await page.getByRole('region',{name:'Saved arrangement render requests'}).count(),0,'empty synthetic render history has no false failure alert');
 assert.equal(await page.getByTestId('surface').textContent(),'ProductionChoices parent');assert.equal(await page.getByRole('heading',{name:'Your producer',exact:true}).count(),1);
 assert.equal(await button('Prepare edit draft').isDisabled(),true);assert.equal(await page.getByTestId('revision-id').textContent(),archivedRevisionId);assert.equal(await page.getByTestId('entry-pitch').textContent(),'50');
 await button('Find saved drafts').click();await button('Open saved draft · saved').click();await button('Confirm saved draft').waitFor();
 assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(count('/keep'),parentKeepCount);
 assert.equal(await page.evaluate(()=>localStorage.length),0);await button('Confirm saved draft').click();await page.getByText('This saved draft is confirmed. The current Song version is already loaded.',{exact:true}).waitFor();
 assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(await page.getByTestId('revision-id').textContent(),archivedRevisionId);assert.equal(await page.getByTestId('entry-pitch').textContent(),'50');
 assert.equal(productionHash(currentPlan.currentRevision.document),archivedRootHash);assert.equal((await stages.get(ids.song,archivedCandidate.id)).publication.revisionId,publishedBeforeEdit.id);
 assert.equal(count('/production-stages'),before);assert.equal(count('/keep'),parentKeepCount+1);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 assert.deepEqual(requests.slice(parentRequestStart).filter(call=>call.method==='POST').map(call=>call.path),[`/control/v1/songs/${ids.song}/production-stages/${archivedCandidate.id}/keep`]);
 cases.push('Actual ProductionChoices parent retains saved-draft discovery after a real pure ordinary edit archives and removes production; storage loss and reload require explicit exact publication confirmation, with no new draft, execution, publication, adoption or current-root rollback.');

 const beforeServerEdit=await loseKeep();await checkSaved();const newerServerId=stableUuid('stage-browser-later-server-edit');
 currentPlan={...currentPlan,currentRevision:{...structuredClone(currentPlan.currentRevision),id:newerServerId,parentRevisionId:beforeServerEdit.revisionId,revisionNumber:3}};
 currentPlan.currentRevision.document.composition.events.find(event=>event.id==='verse-a:entry').midi=50;
 await button('Confirm saved draft').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(await page.getByTestId('revision-id').textContent(),newerServerId);assert.equal(currentPlan.currentRevision.document.composition.events.find(event=>event.id==='verse-a:entry').midi,50);assert.equal((await stages.get(ids.song,beforeServerEdit.id)).publication.revisionId,beforeServerEdit.revisionId);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 cases.push('Saved-draft confirmation retains the original published identity while loading the newer server root, preserving its later score edit.');

 await loseKeep();await checkSaved();mode='delayed-keep';await button('Confirm saved draft').click();await waitFor(()=>held,'saved publication confirmation');await button('Advance Song revision').click();hold.resolve();await page.getByText('The kept draft is retained in history. Your newer Song version has not been replaced.').waitFor();
 assert.equal(await page.getByTestId('revision-id').textContent(),'99999999-9999-4999-8999-999999999999');assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(publicationCount,1);assert.equal(executionCount,1);
 cases.push('A saved-candidate confirmation arriving after a newer local revision cannot replace the local root or trigger an adoption callback.');

 const unavailable=await loseKeep();await checkSaved();readbackUnavailable=true;await button('Confirm saved draft').click();await page.getByRole('alert').filter({hasText:'Synthetic exact publication readback is unavailable'}).waitFor();
 assert.equal(await button('Confirm saved draft').isEnabled(),true);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');await assert.rejects(stages.get(ids.song,unavailable.id),/exact publication readback is unavailable/);readbackUnavailable=false;assert.equal((await stages.get(ids.song,unavailable.id)).phase,'saved');
 await button('Confirm saved draft').click();await page.getByTestId('saved-count').filter({hasText:'Saved callbacks: 1'}).waitFor();assert.equal(await page.getByTestId('revision-id').textContent(),unavailable.revisionId);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 cases.push('Unavailable exact readback leaves the saved candidate confirmable; later successful readback recovers the same revision without repeated execution or publication.');

 const unchanged=await loseKeep();await checkSaved();mode='changed-confirmation';await button('Confirm saved draft').click();await page.getByRole('alert').filter({hasText:'Confirmation returned a different saved revision'}).waitFor();
 assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');assert.equal(await button('Confirm saved draft').isEnabled(),true);mode='normal';await button('Advance Song revision').click();assert.equal(await button('Confirm saved draft').isEnabled(),true);await button('Confirm saved draft').click();await page.getByText('The kept draft is retained in history. Your newer Song version has not been replaced.').waitFor();
 assert.equal(await page.getByTestId('revision-id').textContent(),'99999999-9999-4999-8999-999999999999');assert.equal((await stages.get(ids.song,unchanged.id)).publication.revisionId,unchanged.revisionId);assert.equal(publicationCount,1);assert.equal(executionCount,1);
 cases.push('Confirmation cannot replace an already known published revision even if its two response IDs agree; retry remains available after a newer local edit without adopting the older root.');

 await reset('lost-create');before=count('/production-stages');await button('Prepare edit draft').click();await page.getByRole('alert').waitFor();const lost=await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)),ids.song);
 await page.reload();await page.waitForFunction(()=>window.__productionStagesHydrated);await page.getByText('Review a complete edit draft',{exact:true}).click();await button('Build complete draft').waitFor();assert.equal(count('/production-stages'),before+1);assert.equal((await stages.get(ids.song,lost.id)).phase,'pending');
 cases.push('Lost create acknowledgment and reload use GET of the original stable identity, without another creation or execution.');

 await reset('missing-create');await button('Prepare edit draft').click();await page.getByRole('alert').waitFor();const missing=await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)),ids.song);await button('Check saved draft').click();await button('Recover draft creation').waitFor();await button('Recover draft creation').click();await button('Build complete draft').waitFor();assert.equal(requests.findLast(call=>call.method==='POST'&&call.path.endsWith('/production-stages')).key,missing.key);
 cases.push('Only explicit recovery after confirmed404 repeats creation, preserving the original key and exact revision/decision.');

 await reset();await prepare();const original=await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)),ids.song);
 const historical=await stages.create({source,requestKey:'browser-history-terminal'});await stages.cancel(ids.song,historical.candidate.id);
 await button('Find saved drafts').click();await button('Open saved draft · cancelled').click();await page.getByText('Your original draft is still retained separately from this history selection.').waitFor();assert.equal(await button('Prepare edit draft').isDisabled(),true);assert.equal(await button('Keep all draft edits').count(),0);assert.equal(await page.evaluate(song=>JSON.parse(localStorage.getItem(`production-stage:${song}`)).id,ids.song),original.id);
 before=count('/production-stages');await button('Check original draft').click();await button('Build complete draft').waitFor();assert.equal(count('/production-stages'),before);
 cases.push('Opening a terminal historical candidate is read-only and cannot replace or bypass the original pending identity.');

 await reset('delayed-run');await prepare();await button('Build complete draft').click();await waitFor(()=>held,'running pure executor');assert.equal(await button('Cancel draft').isEnabled(),true);await button('Cancel draft').click();await page.getByText('Draft cancellation is saved. Original music remains unchanged.').waitFor();hold.resolve();await page.waitForTimeout(100);assert.equal(await button('Keep all draft edits').count(),0);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('Cancellation during a delayed real stage invalidates its fence; late output stays quarantined and cannot restore Keep or adopt a root.');

 await reset('delayed-keep');await build();await button('Keep all draft edits').click();await waitFor(()=>held,'committed Keep response');await button('Advance Song revision').click();hold.resolve();await page.getByText('The kept draft is retained in history. Your newer Song version has not been replaced.').waitFor();assert.equal(await page.getByTestId('revision-id').textContent(),'99999999-9999-4999-8999-999999999999');assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('Committed Keep arriving after a newer local revision remains saved history and does not replace the newer root.');

 await reset('publication-state-lost');await build();await button('Keep all draft edits').click();await page.getByRole('alert').waitFor();await button('Check saved draft').click();await button('Confirm saved draft').waitFor();await button('Advance Song revision').click();assert.equal(await button('Confirm saved draft').isEnabled(),true);await button('Confirm saved draft').click();await page.getByText('The kept draft is retained in history. Your newer Song version has not been replaced.').waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('SQL-committed/state-write-failed Keep is recovered by the same publication tuple even after a later local revision, without root replacement.');

 await reset('delayed-keep');await build();await button('Keep all draft edits').click();await waitFor(()=>held,'Keep before navigation');await button('Switch Song').click();hold.resolve();await page.waitForTimeout(100);assert.equal(await page.getByTestId('song-id').textContent(),'11111111-2222-4333-8444-555555555555');assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('Song navigation fences a late Keep callback and does not attach an old candidate to the new Song.');

 await reset('delayed-run');await prepare();await button('Build complete draft').click();await waitFor(()=>held,'running stage before component close');await button('Close stage workspace').click();await page.getByTestId('working').filter({hasText:'Working: false'}).waitFor();hold.resolve();await page.waitForTimeout(100);await button('Reopen stage workspace').click();await page.getByText('Review a complete edit draft',{exact:true}).click();await button('Keep all draft edits').waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('Closing an active stage panel releases its parent busy state; reopening reads the original retained result without execution or adoption.');

 await reset('bad-keep-receipt');await build();await button('Keep all draft edits').click();await page.getByRole('alert').filter({hasText:'Keeping the draft is not confirmed'}).waitFor();assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 cases.push('A mismatched published revision cannot satisfy Keep confirmation or trigger root adoption.');

 await reset('unsupported');await button('Prepare edit draft').click();await page.getByText('This operation has no admitted no-cost staged executor.',{exact:true}).waitFor();assert.equal(await button('Build complete draft').count(),0);assert.equal(await button('Keep all draft edits').count(),0);assert.equal(await page.getByTestId('saved-count').textContent(),'Saved callbacks: 0');
 await page.setViewportSize({width:390,height:850});await page.screenshot({path:path.join(out,'stage-blocked-mobile.png'),fullPage:true});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
 cases.push('An actual unsupported generation graph remains blocked in the real service and hydrated mobile view; no mocked success or audio claim.');
 assert.deepEqual(pageErrors,[]);assert.deepEqual(unexpectedRequests,[]);status='passed';console.log(`PASS ${cases.length} hydrated staged-production browser scenarios; local pure execution and synthetic SQL only.`);
}catch(error){status='failed';failure=String(error);throw error;}finally{
 await writeFile(path.join(out,'production-stages-verification.json'),JSON.stringify({scope:'Real hydrated UI, local durable stage engine/pure compiler, synthetic source and SQL publication',status,failure,browserExecuted:Boolean(browser),liveProviderInvoked:false,audioGenerated:false,musicalQualification:false,cases,pageErrors,unexpectedRequests,requests},null,2));
 hold?.resolve();await browser?.close();await vite.close();server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));await rm(spool,{recursive:true,force:true});
}
