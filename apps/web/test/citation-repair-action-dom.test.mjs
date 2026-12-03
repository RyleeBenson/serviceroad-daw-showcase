// Production Svelte components and API client; entirely synthetic DOM and HTTP.
// No browser, cloud state, provider, full review, renderer, or deployment is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {Window} from 'happy-dom';
import {build} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';

const songId='11111111-1111-4111-8111-111111111111',baseRevisionId='revision',reviewId='review';
const candidate=(suffix='a')=>({baseRevisionId,reviewId,expectedStateSha256:suffix.repeat(64),sourceAttemptId:`source-${suffix}`,failedRepairAttemptId:`failed-${suffix}`});
const music={schemaVersion:1,brief:'Saved brief',style:'Test',durationSeconds:4,parts:[],occurrences:[{id:'verse',name:'Verse'}],tempoMap:[],meterMap:[],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],openChoices:[],ending:{occurrenceId:'verse',intent:'End'}};
const run=(id='run-a',hash='a',stage='plan_conformance_review_v5_citation_repair:')=>({id,stateSha256:hash.repeat(64),status:'review_required',proposalId:null,state:{units:[{occurrenceId:'verse'}],attempts:[{id:'attempt',stage:`${stage}${'d'.repeat(64)}`,status:'failed'}],compositionSha256:'d'.repeat(64),failure:{message:'Saved citation request failed.',code:'composer_stream_failed'},planDocument:{musicalPlan:music}}});
const eligible=(suffix='a')=>({status:'eligible',candidate:candidate(suffix),reason:null});
const reconcilable=(suffix='a')=>({status:'reconcilable',candidate:{...candidate(suffix),decisionId:`decision-${suffix}`,recoveryAttemptId:`recovery-${suffix}`,decisionSha256:'c'.repeat(64)},reason:{code:'composition_citation_completion_saved',message:'A completed citation result is saved. Recover it without making another provider request.'}});
const used=()=>({status:'used',candidate:null,reason:{code:'citation_recovery_used',message:'This run already selected its one citation recovery.'}});
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};
await test('citation-only action guards the actual UI request lifecycle',async t=>{
  const web=fileURLToPath(new URL('../',import.meta.url)),root=path.join(web,'test/citation-repair-fixture'),output=await mkdtemp(path.join(tmpdir(),'citation-repair-dom-'));
  await build({configFile:false,envFile:false,root,logLevel:'error',plugins:[svelte({configFile:false})],resolve:{alias:{$lib:path.join(web,'src/lib')}},build:{outDir:output,emptyOutDir:true,lib:{entry:path.join(root,'dom-entry.ts'),formats:['es'],fileName:()=> 'fixture.mjs'},minify:false}});
  const win=new Window({url:'http://localhost/'});
  for(const key of ['window','document','navigator','Node','Text','Comment','DocumentFragment','Element','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLTextAreaElement','Event','CustomEvent','MouseEvent','MutationObserver','getComputedStyle'])Object.defineProperty(globalThis,key,{value:key==='window'?win:key==='getComputedStyle'?win.getComputedStyle.bind(win):win[key],configurable:true,writable:true});
  globalThis.requestAnimationFrame=win.requestAnimationFrame.bind(win);globalThis.cancelAnimationFrame=win.cancelAnimationFrame.bind(win);Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
  const {attachFixture,detachFixture}=await import(pathToFileURL(path.join(output,'fixture.mjs')));
  let component,handler,requests=[];
  const text=()=>document.body.textContent;
  const button=name=>[...document.querySelectorAll('button')].find(value=>value.textContent.trim()===name);
  const value=name=>document.querySelector(`[data-testid="${name}"]`)?.textContent;
  const wait=async(predicate,label)=>{const end=Date.now()+5000;while(!predicate()){if(Date.now()>end)throw Error(`Timed out: ${label}\n${text()}`);await new Promise(done=>setTimeout(done,5));}};
  const pause=()=>new Promise(done=>setTimeout(done,15));
  const click=async name=>{await wait(()=>button(name)&&!button(name).disabled,name);button(name).click();await pause();};
  const ready=()=>wait(()=>button('Finish review details')&&!button('Finish review details').disabled,'eligible action');
  const savedReady=()=>wait(()=>button('Restore saved review details')&&!button('Restore saved review details').disabled,'saved-result action');
  const posts=()=>requests.filter(item=>item.method==='POST');
  const gets=()=>requests.filter(item=>item.method==='GET'&&item.url.endsWith('/repair-citations'));
  const unmount=async()=>{if(component)await detachFixture(component);component=null;document.body.innerHTML='';};
  globalThis.fetch=async(url,options={})=>{const item={url:String(url),method:options.method||'GET',options};requests.push(item);assert.match(item.url,/^\/control\/v1\/songs\//);return handler(item);};
  const reset=async(fn=()=>Response.json(eligible()),props={})=>{await unmount();requests=[];handler=fn;document.body.innerHTML='<main id="target"></main>';component=attachFixture(document.querySelector('#target'),{initialRun:run(),nextRun:run('run-b','b'),initialSongId:songId,baseRevisionId,reviewId,...props});};
  try{
    await t.test('initial load is read-only; exact one-shot POST is explicit and double-click guarded',async()=>{
      let status=eligible();const gate=deferred();await reset(async item=>{if(item.method==='GET')return Response.json(status);await gate.promise;status=used();return Response.json({run:run(),stateSha256:'a'.repeat(64)},{status:202});});
      await ready();assert.equal(posts().length,0);assert.match(text(),/music and musical feedback stay unchanged/);
      const action=button('Finish review details');action.click();action.click();await wait(()=>posts().length===1,'one POST');assert.equal(value('working'),'true');assert.equal(action.disabled,true);action.click();assert.equal(posts().length,1);
      const body=JSON.parse(posts()[0].options.body);assert.deepEqual({...body,reason:undefined},{...candidate(),reason:undefined});assert.equal(Object.keys(body).length,6);
      gate.resolve();await wait(()=>text().includes('already selected'),'used status');assert.equal(value('updates'),'1');assert.equal(value('refreshes'),'1');assert.equal(posts().length,1);assert.ok(!button('Finish review details') || button('Finish review details').disabled);
    });
    await t.test('unsupported failure shape exposes exact missing metadata and disables action',async()=>{
      await reset(()=>Response.json({status:'unavailable',candidate:null,reason:{code:'missing_receipt',message:'The failed stream does not retain the required receipt fields.',missingFields:['stream.sha256','providerRequestId']}}));
      await wait(()=>text().includes('stream.sha256, providerRequestId'),'missing metadata');assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
    });
    await t.test('GET failure is shown and only a fresh successful GET enables the action',async()=>{
      let fail=true;await reset(()=>{if(fail)throw Error('Saved citation status is offline.');return Response.json(eligible());});
      await wait(()=>text().includes('Saved citation status is offline.'),'status error');assert.ok(!button('Finish review details') || button('Finish review details').disabled);fail=false;await click('Check progress');await ready();assert.equal(posts().length,0);
    });
    await t.test('candidate for a different displayed state fails closed',async()=>{
      await reset(()=>Response.json(eligible('b')));await wait(()=>text().includes('The saved review or run changed.'),'stale status');assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
    });
    await t.test('late GET from previous run cannot enable or replace current-run candidate',async()=>{
      const old=deferred();await reset(async item=>{if(item.url.includes('/run-a/')){await old.promise;return Response.json(eligible());}return Response.json(eligible('b'));});
      await wait(()=>gets().length===1,'first run GET');await click('Switch run');await ready();old.resolve();await pause();assert.equal(gets().length,2);
      handler=item=>item.method==='POST'?Response.json({error:{message:'Stop synthetic selection.'}},{status:409}):Response.json(used());
      await click('Finish review details');assert.match(posts()[0].url,/\/run-b\/repair-citations$/);assert.equal(JSON.parse(posts()[0].options.body).sourceAttemptId,'source-b');
    });
    await t.test('A-to-B-to-A navigation rejects the first A eligibility response',async()=>{
      const old=deferred();let reads=0;await reset(async()=>{reads++;if(reads===1){await old.promise;return Response.json(eligible());}return Response.json(used());});
      await wait(()=>gets().length===1,'old A GET');await click('Switch Song');await click('Switch Song');await wait(()=>gets().length===3,'new A GET');old.resolve();await pause();assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.match(text(),/already selected/);
    });
    await t.test('unchanged polling object does not repeat eligibility SQL reads',async()=>{
      await reset();await ready();await click('Replace identical run');await pause();assert.equal(gets().length,1);assert.equal(posts().length,0);
    });
    await t.test('unrelated pending action disables the mutation',async()=>{
      await reset();await ready();await click('Toggle blocking action');assert.ok(!button('Finish review details') || button('Finish review details').disabled);button('Finish review details').click();assert.equal(posts().length,0);
    });
    await t.test('closing during POST ignores obsolete success and never repeats it',async()=>{
      const gate=deferred();await reset(async item=>{if(item.method==='POST'){await gate.promise;return Response.json({run:run()},{status:202});}return Response.json(eligible());});
      await ready();await click('Finish review details');await click('Close action');gate.resolve();await pause();assert.equal(value('working'),'false');assert.equal(value('updates'),'0');assert.equal(value('refreshes'),'0');assert.equal(posts().length,1);
    });
    await t.test('server error checks saved status and cannot offer a second used attempt',async()=>{
      let selected=false;await reset(item=>{if(item.method==='POST'){selected=true;return Response.json({error:{code:'checkpoint_error',message:'Selection saved; completion acknowledgment failed.'}},{status:500});}return Response.json(selected?used():eligible());});
      await ready();await click('Finish review details');await wait(()=>text().includes('already selected'),'used after server error');assert.match(text(),/completion acknowledgment failed/);assert.equal(posts().length,1);assert.ok(!button('Finish review details') || button('Finish review details').disabled);
    });
    await t.test('409 refreshes eligibility with no automatic POST; a later explicit click uses fresh candidate',async()=>{
      let conflict=false;await reset(item=>{if(item.method==='POST'){conflict=true;return Response.json({error:{code:'stale_state',message:'The saved receipt selection changed.'}},{status:409});}return Response.json(conflict?{...eligible(),candidate:{...candidate(),sourceAttemptId:'fresh-source'}}:eligible());});
      await ready();await click('Finish review details');await ready();assert.match(text(),/Nothing was automatically retried/);assert.equal(posts().length,1);assert.equal(gets().length,2);
      await click('Finish review details');await ready();assert.equal(posts().length,2);assert.equal(JSON.parse(posts()[1].options.body).sourceAttemptId,'fresh-source');
    });
    await t.test('reloaded completed receipt is read-only until explicit zero-call recovery; duplicate clicks are guarded',async()=>{
      let status=reconcilable();const gate=deferred();
      await reset(async item=>{if(item.method==='GET')return Response.json(status);await gate.promise;status=used();return Response.json({run:run(),stateSha256:'a'.repeat(64)});},{inferenceEnabled:false});
      await savedReady();assert.equal(posts().length,0);assert.match(text(),/without a new composer request/);assert.equal(button('Finish review details'),undefined);
      const action=button('Restore saved review details');action.click();action.click();await wait(()=>posts().length===1,'one reconciliation');
      assert.match(posts()[0].url,/\/reconcile-citations$/);assert.deepEqual(JSON.parse(posts()[0].options.body),reconcilable().candidate);
      assert.equal(value('working'),'true');assert.equal(action.disabled,true);assert.equal(button('Check progress').disabled,true);
      gate.resolve();await wait(()=>text().includes('already selected'),'attached status');assert.equal(value('updates'),'1');assert.equal(value('refreshes'),'1');assert.equal(posts().length,1);
      assert.match(text(),/The review details are saved\. The musical feedback is unchanged/);assert.doesNotMatch(text(),/result recovered/);assert.equal(button('Restore saved review details'),undefined);assert.ok(!button('Finish review details') || button('Finish review details').disabled);
    });
    await t.test('202 admission checks saved progress without claiming the result is attached',async()=>{
      let admitted=false;await reset(item=>{
        if(item.method==='POST'){admitted=true;return Response.json({run:{...run(),status:'running'},stateSha256:'a'.repeat(64)},{status:202});}
        return Response.json(admitted?{status:'unavailable',candidate:null,reason:{code:'reconciliation_running',message:'Saved citation recovery is still running.'}}:reconcilable());
      });
      await savedReady();await click('Restore saved review details');await wait(()=>text().includes('Saved citation recovery is still running.'),'saved admission status');
      assert.match(text(),/Checking progress/);assert.doesNotMatch(text(),/result recovered/);assert.equal(button('Restore saved review details'),undefined);assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,1);
    });
    await t.test('paused inference blocks a new repair while saved-result recovery remains separately guarded',async()=>{
      await reset(()=>Response.json(eligible()),{inferenceEnabled:false});await wait(()=>text().includes('This review check cannot start right now.'),'dispatch hold');
      assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
      await reset(()=>Response.json(reconcilable()),{inferenceEnabled:false});await savedReady();await click('Toggle blocking action');
      assert.equal(button('Restore saved review details').disabled,true);button('Restore saved review details').click();assert.equal(posts().length,0);
      await click('Toggle blocking action');await savedReady();assert.equal(posts().length,0);
    });
    await t.test('lost repair acknowledgment exposes completed saved result without dispatching or reconciling automatically',async()=>{
      let selected=false;await reset(item=>{if(item.method==='POST'){selected=true;throw Error('Repair acknowledgment was lost.');}return Response.json(selected?reconcilable():eligible());});
      await ready();await click('Finish review details');await savedReady();assert.equal(posts().length,1);assert.match(posts()[0].url,/\/repair-citations$/);
      assert.match(text(),/Repair acknowledgment was lost/);assert.equal(button('Finish review details'),undefined);assert.equal(gets().length,2);
    });
    await t.test('lost recovery acknowledgment checks attachment status and cannot repeat an attached result',async()=>{
      let attached=false;await reset(item=>{if(item.method==='POST'){attached=true;throw Error('Recovery acknowledgment was lost.');}return Response.json(attached?used():reconcilable());});
      await savedReady();await click('Restore saved review details');await wait(()=>text().includes('already selected'),'attachment checked');
      assert.equal(posts().length,1);assert.equal(gets().length,2);assert.equal(button('Restore saved review details'),undefined);assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(value('refreshes'),'1');
    });
    await t.test('unattached recovery conflict rereads fresh pins but requires another explicit click',async()=>{
      let conflict=false;await reset(item=>{if(item.method==='POST'){conflict=true;return Response.json({error:{message:'The saved decision changed.'}},{status:409});}return Response.json(conflict?{...reconcilable(),candidate:{...reconcilable().candidate,decisionId:'fresh-decision',decisionSha256:'d'.repeat(64)}}:reconcilable());});
      await savedReady();await click('Restore saved review details');await savedReady();assert.equal(posts().length,1);assert.match(text(),/Nothing was automatically retried/);
      await click('Restore saved review details');await savedReady();assert.equal(posts().length,2);assert.equal(JSON.parse(posts()[1].options.body).decisionId,'fresh-decision');
    });
    await t.test('spent decision without genuine completion is unavailable and offers no retry',async()=>{
      await reset(()=>Response.json({status:'unavailable',candidate:null,reason:{code:'citation_completion_missing',message:'No authenticated completed citation receipt is available.'}}));
      await wait(()=>text().includes('No authenticated completed citation receipt'),'missing completed receipt');assert.equal(button('Restore saved review details'),undefined);assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
    });
    await t.test('stale state and changed approval invalidate saved-result recovery',async()=>{
      await reset(()=>Response.json(reconcilable('b')));await wait(()=>text().includes('The saved review or run changed.'),'stale receipt');assert.equal(button('Restore saved review details'),undefined);assert.equal(posts().length,0);
      await reset(()=>Response.json(reconcilable()));await savedReady();await click('Switch approval');await wait(()=>text().includes('The saved review or run changed.'),'stale approval');assert.equal(button('Restore saved review details'),undefined);assert.equal(posts().length,0);
    });
    await t.test('late completed-receipt read cannot replace the new run candidate',async()=>{
      const old=deferred();await reset(async item=>{if(item.url.includes('/run-a/')){await old.promise;return Response.json(reconcilable());}return Response.json(reconcilable('b'));});
      await wait(()=>gets().length===1,'first receipt GET');await click('Switch run');await savedReady();old.resolve();await pause();
      handler=item=>item.method==='POST'?Response.json({error:{message:'Stop synthetic reconciliation.'}},{status:409}):Response.json(used());
      await click('Restore saved review details');assert.equal(posts().length,1);assert.match(posts()[0].url,/\/run-b\/reconcile-citations$/);assert.equal(JSON.parse(posts()[0].options.body).recoveryAttemptId,'recovery-b');
    });
    await t.test('closing or navigating during reconciliation ignores obsolete success',async()=>{
      for(const navigation of ['Close action','Switch run']){
        const gate=deferred();await reset(async item=>{if(item.method==='POST'){await gate.promise;return Response.json({run:run()});}return Response.json(item.url.includes('/run-b/')?used():reconcilable());});
        await savedReady();await click('Restore saved review details');await click(navigation);gate.resolve();await pause();
        assert.equal(value('working'),'false');assert.equal(value('updates'),'0');assert.equal(value('refreshes'),'0');assert.equal(posts().length,1);
      }
    });
    await t.test('the real workspace permits zero-call saved recovery with composer dispatch held',async()=>{
      let status=reconcilable(),latest=run('run-a','a','plan_conformance_review_v5_citation_repair_v2:');
      const wholePlan={songId,currentRevision:{id:baseRevisionId,revisionNumber:1,document:{schemaVersion:2,notes:'Saved root'}}};
      const api=item=>{
        if(item.method==='POST'){
          assert.match(item.url,/\/reconcile-citations$/);assert.deepEqual(JSON.parse(item.options.body),reconcilable().candidate);
          latest={...latest,status:'running'};status={status:'unavailable',candidate:null,reason:{code:'reconciliation_running',message:'Saved citation recovery is still running.'}};
          return Response.json({run:latest,stateSha256:latest.stateSha256},{status:202});
        }
        if(item.url.endsWith('/references'))return Response.json({references:[]});
        if(item.url.endsWith('/plan-review'))return Response.json({baseRevisionId,review:{id:reviewId}});
        if(item.url.endsWith('/composition-runs'))return Response.json({runs:[latest],capabilities:{reviewSavedArrangement:true,composerInferenceEnabled:false}});
        if(item.url.endsWith('/coproducer/history'))return Response.json({proposals:[],messages:[]});
        if(item.url.endsWith('/repair-citations'))return Response.json(status);
        throw Error(`Unexpected route ${item.url}`);
      };
      await reset(api,{wholePlan});await savedReady();assert.match(text(),/Composer inference is paused/);assert.equal(posts().length,0);
      for(const label of ['Continue from saved sections','Review this saved arrangement','Retry this section once','Continue with automatic correction','Finish review details'])assert.equal(button(label),undefined);
      await click('Restore saved review details');await wait(()=>text().includes('Saved citation recovery is still running.'),'workspace recovery progress');
      assert.equal(button('Restore saved review details'),undefined);assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.doesNotMatch(text(),/result recovered/);
      latest={...latest,status:'review_required'};status=used();await click('Check progress');await wait(()=>text().includes('already selected'),'workspace attachment');assert.equal(posts().length,1);
      status=eligible();await reset(api,{wholePlan});await wait(()=>text().includes('This review check cannot start right now.'),'workspace repair hold');assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
    });
    await t.test('an earlier-score citation failure cannot enable current-score citation recovery',async()=>{
      const latest=run();latest.state.attempts[0].stage=`plan_conformance_review_v5_citation_repair:${'a'.repeat(64)}`;
      assert.equal(latest.state.compositionSha256,'d'.repeat(64));
      const wholePlan={songId,currentRevision:{id:baseRevisionId,revisionNumber:1,document:{schemaVersion:2,notes:'Saved root'}}};
      const api=item=>{
        assert.equal(item.method,'GET','An old-score failure cannot authorize mutation');
        if(item.url.endsWith('/references'))return Response.json({references:[]});
        if(item.url.endsWith('/plan-review'))return Response.json({baseRevisionId,review:{id:reviewId}});
        if(item.url.endsWith('/composition-runs'))return Response.json({runs:[latest],capabilities:{reviewSavedArrangement:true}});
        if(item.url.endsWith('/coproducer/history'))return Response.json({proposals:[],messages:[]});
        throw Error(`Unexpected route ${item.url}`);
      };
      await reset(api,{wholePlan});await wait(()=>button('Continue from saved sections'),'current-score generic recovery');
      assert.equal(button('Finish review details'),undefined);assert.equal(button('Restore saved review details'),undefined);
      assert.equal(gets().length,0);assert.equal(posts().length,0);assert.match(text(),/Needs your input/);
    });
    await t.test('the real workspace hides generic review/resume for failed V2 while unrelated review controls remain',async()=>{
      let latest=run('run-a','a','plan_conformance_review_v5_citation_repair_v2:');
      const wholePlan={songId,currentRevision:{id:baseRevisionId,revisionNumber:1,document:{schemaVersion:2,notes:'Saved root'}}};
      const api=item=>{
        assert.equal(item.method,'GET','Workspace must not automatically start any operation');
        if(item.url.endsWith('/references'))return Response.json({references:[]});
        if(item.url.endsWith('/plan-review'))return Response.json({baseRevisionId,review:{id:reviewId}});
        if(item.url.endsWith('/composition-runs'))return Response.json({runs:[latest],capabilities:{reviewSavedArrangement:true}});
        if(item.url.endsWith('/coproducer/history'))return Response.json({proposals:[],messages:[]});
        if(item.url.endsWith('/repair-citations'))return Response.json(used());
        throw Error(`Unexpected route ${item.url}`);
      };
      await reset(api,{wholePlan});await wait(()=>text().includes('already selected'),'workspace citation state');
      for(const label of ['Continue from saved sections','Review this saved arrangement','Retry this section once','Continue with automatic correction'])assert.equal(button(label),undefined);
      assert.ok(!button('Finish review details') || button('Finish review details').disabled);assert.equal(posts().length,0);
      latest=run('legacy','a','plan_conformance_review:');await reset(api,{wholePlan});await wait(()=>button('Continue from saved sections'),'legacy resume');assert.ok(button('Review this saved arrangement'));assert.equal(button('Finish review details'),undefined);assert.equal(gets().length,0);
    });
  }finally{await unmount();await win.happyDOM.close();await rm(output,{recursive:true,force:true});}
});
