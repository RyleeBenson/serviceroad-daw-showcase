import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createOwnerInputEvidence,readOwnerInputVerification} from '../src/owner-input-evidence.mjs';
import {createCompositionEvidenceStore} from '../src/composition-evidence-store.mjs';
import {canonicalProductionDocument} from '../src/production-owner-input.mjs';
import {bindPlanningOwnerInput} from '../src/musical-plan-owner-input.mjs';
import {dispatchSongPlanRoute} from '../src/song-plan-api.mjs';
import {productionFixture,ids} from './fixtures/production-fixture.mjs';
async function setup(t){const root=await mkdtemp(path.join(tmpdir(),'owner-issuance-test-'));t.after(()=>rm(root,{recursive:true,force:true}));const create=()=>createOwnerInputEvidence({store:createCompositionEvidenceStore({namespace:'owner-input-evidence',rootDirectory:root,production:false,historicalReader:null})});return {create,evidence:create()};}
test('a self-consistent historical owner metadata hash is not issuance proof',async t=>{
 const {evidence}=await setup(t),document=productionFixture().source.document;let reads=0;
 await assert.rejects(canonicalProductionDocument({songId:ids.song,revisionId:ids.base,document},async()=>{reads++;return null;},evidence.isAttested),e=>e.code==='production_owner_direction_required');assert.equal(reads,1);
 assert.equal(await evidence.isAttested(ids.song,document.musicalPlan.ownerInput),false);
});
test('server-issued evidence survives restart and is bound to exact Song and text',async t=>{
 const {evidence,create}=await setup(t),document=productionFixture().source.document;
 await evidence.attest(ids.song,document.musicalPlan.ownerInput);await evidence.attest(ids.song,document.musicalPlan.ownerInput);
 const reopened=create();assert.equal(await reopened.isAttested(ids.song,document.musicalPlan.ownerInput),true);
 const result=await canonicalProductionDocument({songId:ids.song,revisionId:ids.base,document},()=>assert.fail('verified issuance needs no legacy lookup'),reopened.isAttested);assert.equal(result.restored,false);
 const forged=bindPlanningOwnerInput(document.musicalPlan,{brief:'Invented model demand',style:'Invented style',songId:ids.song,baseRevisionId:ids.base,requestMessageId:document.musicalPlan.ownerInput.provenance.requestMessageId});
 assert.equal(await reopened.isAttested(ids.song,forged.ownerInput),false);assert.equal(await reopened.isAttested(ids.otherSong,document.musicalPlan.ownerInput),false);await assert.rejects(reopened.attest(ids.otherSong,document.musicalPlan.ownerInput));
});
test('an explicit edit cannot inherit unattested historical owner fields and issues only submitted changes',async t=>{
 const {evidence}=await setup(t),document=productionFixture().source.document,current={id:ids.base,document};let appended;
 const candidate=structuredClone(document);candidate.musicalPlan.brief='My actual edited direction';
 const repo={getSong:async()=>({id:ids.song}),getSongPlan:async()=>({currentRevision:current}),appendSongPlanRevision:async input=>{appended=input;return {currentRevision:{id:ids.saved,document:input.document}};}};
 await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${ids.song}/plan/revisions`,body:{baseRevisionId:ids.base,document:candidate,origin:'user_edit'}},repo,{ownerEvidence:evidence});
 const record=appended.document.musicalPlan.ownerInput;assert.equal(record.brief,'My actual edited direction');assert.equal(record.style,null);assert.equal(await evidence.isAttested(ids.song,record),true);
 const reopened=await canonicalProductionDocument({songId:ids.song,revisionId:ids.saved,document:appended.document},()=>assert.fail('new exact edit is attested'),evidence.isAttested);assert.equal(reopened.ownerInput.brief,record.brief);
});
test('issuance-store errors fail closed instead of treating unavailable proof as absent',async()=>{
 const document=productionFixture().source.document;let legacyReads=0;
 await assert.rejects(canonicalProductionDocument({songId:ids.song,revisionId:ids.base,document},async()=>{legacyReads++;return null;},async()=>{throw new Error('proof store unavailable');}),/proof store unavailable/);assert.equal(legacyReads,0);
});

test('malformed historical claims can be replaced by explicit owner edits without inheriting their authority',async t=>{
 const {evidence}=await setup(t),document=productionFixture().source.document;document.musicalPlan.ownerInput={brief:'malformed model metadata'};let saved;
 const next=structuredClone(document);next.musicalPlan.brief='My new actual direction';next.musicalPlan.style='My new actual style';
 const repo={getSong:async()=>({id:ids.song}),getSongPlan:async()=>({currentRevision:{id:ids.base,document}}),appendSongPlanRevision:async input=>{saved=input.document;return {currentRevision:{id:ids.saved,document:saved}};}};
 await dispatchSongPlanRoute({method:'POST',pathname:`/v1/songs/${ids.song}/plan/revisions`,body:{baseRevisionId:ids.base,document:next,origin:'user_edit'}},repo,{ownerEvidence:evidence});
 assert.equal(await evidence.isAttested(ids.song,saved.musicalPlan.ownerInput),true);assert.equal(saved.musicalPlan.ownerInput.brief,next.musicalPlan.brief);assert.equal(saved.musicalPlan.ownerInput.style,next.musicalPlan.style);
});

test('read-only verification is bound to exact revision/hash and unavailable proof keeps display unverified',async t=>{
 const {evidence}=await setup(t),document=productionFixture().source.document,revision={id:ids.base.toUpperCase(),document};
 await evidence.attest(ids.song,document.musicalPlan.ownerInput);
 const verified=await readOwnerInputVerification(ids.song,revision,evidence);assert.deepEqual(verified,{planRevisionId:ids.base,ownerInputHash:document.musicalPlan.ownerInput.contentHash,verified:true});
 const unavailable=await readOwnerInputVerification(ids.song,revision,{isAttested:async()=>{throw new Error('unavailable');}});assert.equal(unavailable.verified,false);assert.equal(unavailable.unavailable,true);
 let writes=0;const route=await dispatchSongPlanRoute({method:'GET',pathname:`/v1/songs/${ids.song}/plan`},{getSong:async()=>({id:ids.song}),getSongPlan:async()=>({songId:ids.song,currentRevision:revision}),appendSongPlanRevision:async()=>{writes++;}}, {ownerEvidence:evidence});
 assert.deepEqual(route.body.plan.ownerInputVerification,verified);assert.equal(writes,0);assert.equal(document.ownerInputVerification,undefined);
});
