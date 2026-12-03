// Sanitized equivalent of the live outer-quote failure. Actual receipts remain private.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isExactProductionOwnerQuote,createProductionBinding,productionHash} from '../src/production-decision.mjs';
import {dispatchProductionAndDrain as dispatchProductionRoute} from './helpers/production-worker-fixture.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {createOwnerInputEvidence} from '../src/owner-input-evidence.mjs';
import {productionFixture,ids} from './fixtures/production-fixture.mjs';
import {stableUuid,stableJson} from '../src/domain.mjs';

const owner={brief:'Use only this recording. Preserve the original audio. Keep the café texture. Leave  two spaces. Keep\nthis line.',style:'A spacious instrumental; no vocals.'};
test('one outer ASCII quote pair is syntax while its nonempty contents must match exact owner bytes',()=>{
 for(const quote of ['Use only this recording.','"Use only this recording."','"A spacious instrumental; no vocals."','"Leave  two spaces."','"Keep\nthis line."'])assert.equal(isExactProductionOwnerQuote(quote,owner),true,quote);
 for(const quote of ['', ' ', '""','" "','"\n"','"Use another recording."','"Use Only this recording."','"Leave two spaces."','"Keep this line."','"Keep the café texture."','"Use only this recording.','Use only this recording."','""Use only this recording.""',' "Use only this recording."','"Use only this recording." ','" Use only this recording."',null,{},5])assert.equal(isExactProductionOwnerQuote(quote,owner),false,JSON.stringify(quote));
 assert.equal(isExactProductionOwnerQuote('"\ud83c"',{brief:'🎸'}),false,'a partial surrogate is not an exact UTF-8 source span');
 assert.equal(isExactProductionOwnerQuote('""',{brief:'The owner typed "" literally.'}),false,'an empty quoted span cannot establish a requirement');
 assert.equal(isExactProductionOwnerQuote('" "',{brief:'The owner typed " " literally.'}),false,'whitespace-only quotes cannot establish a requirement');
});
async function retained(t,{quoted=true,cancelled=false,stale=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'producer-owner-quote-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const f=productionFixture(),base=ids.base,attemptId=stableUuid('quote-recovery-attempt');
 const store=createCompositionEvidenceStore({namespace:'production-provider-evidence',rootDirectory:path.join(root,'response'),production:false,historicalReader:null});
 const ownerEvidence=createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:path.join(root,'owner'),production:false,historicalReader:null})});await ownerEvidence.attest(ids.song,f.source.document.musicalPlan.ownerInput);
 const {binding:old,schemaVersion,...value}=structuredClone(f.decision);delete value.intent.ownerBriefReference;
 const exact=f.source.document.musicalPlan.ownerInput.brief;
 value.intent.hardRequirements=[{id:'owner_direction',capability:'score_guidance',description:quoted?`"${exact}"`:'"Invented owner direction."'}];
 const binding=createProductionBinding(f.source),identity={songId:ids.song,baseRevisionId:base,binding,sourceBinding:binding,ownerInput:f.source.document.musicalPlan.ownerInput,inputHash:productionHash({fixture:'same admitted input'})};
 const raw={value,providerEvidence:{rawResponseText:JSON.stringify(value),fixture:true}};
 const scope={runId:ids.song,attemptId};
 await store.append({...scope,eventType:'started',payload:identity});await store.append({...scope,eventType:'raw_response',payload:raw});
 await store.append({...scope,eventType:'validation_failed',payload:{code:'invalid_production_decision',message:'production.intent.hardRequirements: each description must quote exact owner direction; proposed tempo, form and instruments cannot become owner requirements.'}});
 if(cancelled)await store.append({...scope,eventType:'admission',payload:{action:'cancel'}});
 let saves=0,current={songId:ids.song,currentRevision:{id:stale?ids.saved:base,document:f.source.document}};
 const deps={song:async()=>({id:ids.song}),plan:async()=>structuredClone(current),references:async()=>[],store,ownerEvidence,runtimeConfig:{composerDispatchEnabled:false},invoke:async()=>assert.fail('Recovery cannot invoke a provider'),append:async input=>{saves++;current={songId:ids.song,currentRevision:{id:ids.saved,document:input.document}};return current;}};
 const recover=()=>dispatchProductionRoute({method:'POST',pathname:`/v1/songs/${ids.song}/production-decisions/${attemptId}/recover`},deps);
 return {recover,store,scope,raw,identity,exact,f,deps,get saves(){return saves;}};
}
test('same-attempt recovery admits exact quoted requirements without rewriting retained evidence or repeating inference',async t=>{
 const h=await retained(t),before=stableJson(await h.store.readEvent({...h.scope,eventType:'raw_response'}));
 const result=await h.recover();assert.equal(result.status,200);assert.equal(result.body.attemptId,h.scope.attemptId);assert.equal(h.saves,1);
 assert.equal(result.body.decision.intent.hardRequirements[0].description,`"${h.exact}"`,'saved description is also unchanged');
 assert.equal(stableJson(await h.store.readEvent({...h.scope,eventType:'raw_response'})),before);
 assert.deepEqual((await h.store.readEvent({...h.scope,eventType:'started'})).payload,h.identity);
 assert.ok(await h.store.readEvent({...h.scope,eventType:'validation_failed'}),'original rejection remains retained');
 assert.equal((await h.recover()).body.reused,true);assert.equal(h.saves,1);
});
test('quoted invented requirements, cancellation and stale revisions remain blocked during recovery',async t=>{
 const bad=await retained(t,{quoted:false});await assert.rejects(bad.recover(),e=>e.code==='invalid_production_decision');assert.equal(bad.saves,0);
 const cancelled=await retained(t,{cancelled:true});assert.equal((await cancelled.recover()).body.status,'cancelled');assert.equal(cancelled.saves,0);
 const stale=await retained(t,{stale:true});await assert.rejects(stale.recover(),e=>e.code==='stale_plan_revision');assert.equal(stale.saves,0);
});

test('legacy completed-before-Song-append recovery preserves its original immutable completion envelope',async t=>{
 const h=await retained(t),{validateProductionCandidateForAdmission}=await import('../src/production-api.mjs');
 const {decision}=validateProductionCandidateForAdmission({candidate:h.raw.value,source:h.f.source,ownerInput:h.identity.ownerInput});
 const original={decision,decisionHash:productionHash(decision)};await h.store.append({...h.scope,eventType:'completed',payload:original});await h.store.append({...h.scope,eventType:'admission',payload:{action:'apply'}});
 const before=stableJson(await h.store.readEvent({...h.scope,eventType:'completed'}));
 const result=await h.recover();assert.equal(result.status,200);assert.equal(h.saves,1);assert.equal(stableJson(await h.store.readEvent({...h.scope,eventType:'completed'})),before);assert.ok(await h.store.readEvent({...h.scope,eventType:'candidate_validation'}));
});
