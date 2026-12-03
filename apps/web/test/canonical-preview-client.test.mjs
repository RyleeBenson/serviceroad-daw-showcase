import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from 'svelte/compiler';
import {rationalFixture} from '../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../../../services/control-plane/src/composition-v3.mjs';
import {sha256Hex,stableJson} from '../../../services/control-plane/src/domain.mjs';
import {buildCanonicalPreviewInput,canonicalPreviewSelection,readPendingCanonicalPreview,canonicalPreviewStorageKey,findRecoveredCanonicalPreview,canHandoffCanonicalTake,isCanonicalPreviewActive} from '../src/lib/canonical-preview.ts';
import {prepareCanonicalPreview,createCanonicalPreviewSet,listCanonicalPreviewSets,getCanonicalPreviewSet} from '../src/lib/control-api.ts';
const revision='00000000-0000-4000-8000-000000000001',song='00000000-0000-4000-8000-000000000002',proposalId='00000000-0000-4000-8000-000000000003';
function fixture(){
 const source=rationalFixture(),composition=assembleCompositionV3(source);
 const proposal={id:proposalId,baseRevisionId:revision,status:'proposed',beforeDocument:{...source.planDocument,composition},operations:[{type:'rational_composition_alternatives',occurrenceId:'verse-a',partId:'guitar'}]};
 const voice=composition.voices.find(v=>v.occurrenceId==='verse-a'&&v.partId==='guitar');
 const form={voiceId:voice.id,startBeat:'0',endBeat:'4',harmonyMode:'none',harmonyAcknowledged:true,purpose:'instrumental',settings:{style:'An explicit musical question',cot:'full',guidance_scale:1.5,num_inference_steps:50,semantic_min_tokens:0,semantic_max_tokens:1024},seeds:{A:1,B:2,C:3}};
 return {proposal,form,composition};
}
test('canonical input binds complete score hash and exact range/event IDs without client score/lyrics/ABC',async()=>{
 const {proposal,form,composition}=fixture(); const before=structuredClone(proposal);
 const input=await buildCanonicalPreviewInput(proposal,revision,form);
 assert.equal(input.compositionSha256,sha256Hex(stableJson(composition)));
 assert.deepEqual(input.melody.eventIds,canonicalPreviewSelection(proposal,form).melody.eventIds);
 assert.ok(input.melody.eventIds.length);assert.equal(input.harmony.acknowledged,true);
 assert.equal('abc' in input.settings,false);assert.equal('lyrics' in input,false);assert.equal('composition' in input,false);assert.deepEqual(proposal,before);
 const selected=canonicalPreviewSelection(proposal,{...form,startBeat:'1/2',endBeat:'3/2'});assert.deepEqual(selected.range,{startBeat:{n:1,d:2},endBeat:{n:3,d:2}});
});
test('explicit voice, purpose, harmony acknowledgement and current revision are required',async()=>{
 const {proposal,form}=fixture();
 for(const patch of [{voiceId:''},{purpose:''},{harmonyMode:''},{harmonyAcknowledged:false},{startBeat:'8',endBeat:'8'},{endBeat:'800'}])await assert.rejects(buildCanonicalPreviewInput(proposal,revision,{...form,...patch}));
 await assert.rejects(buildCanonicalPreviewInput(proposal,'other-revision',form),/current saved Song revision/);
 await assert.rejects(buildCanonicalPreviewInput({...proposal,status:'applied'},revision,form),/current saved Song revision/);
});
test('recovery accepts only same Song/proposal, exact key and preparation evidence; persists across reopen',async()=>{
 const {proposal,form}=fixture(),input={...await buildCanonicalPreviewInput(proposal,revision,form),preparationSha256:'a'.repeat(64)};
 const pending={version:1,songId:song,key:'exact-request-key',input},storage=new Map([[canonicalPreviewStorageKey(song,proposalId),JSON.stringify(pending)]]);
 assert.deepEqual(readPendingCanonicalPreview({getItem:key=>storage.get(key)},song,proposalId),pending);
 const set={id:'set',songId:song,scopeKind:'canonical_occurrence_v1',idempotencyKey:pending.key,scope:{proposalId,preparationSha256:input.preparationSha256}};
 assert.equal(findRecoveredCanonicalPreview([set],pending),set);
 for(const patch of [{songId:'other'},{idempotencyKey:'other'},{scopeKind:'section_v1'},{scope:{...set.scope,proposalId:'other'}},{scope:{...set.scope,preparationSha256:'b'.repeat(64)}}])assert.equal(findRecoveredCanonicalPreview([{...set,...patch}],pending),null);
 assert.throws(()=>readPendingCanonicalPreview({getItem:()=>'{bad'},song,proposalId));
 assert.throws(()=>readPendingCanonicalPreview({getItem:()=>JSON.stringify({...pending,input:{...input,preparationSha256:''}})},song,proposalId),/invalid/);
});
test('canonical API requests separate durable endpoint and retained exact idempotency key',async()=>{
 const prior=globalThis.fetch,requests=[];globalThis.fetch=async(url,init)=>{requests.push({url,init});return {ok:true,json:async()=>({})};};
 try{const {proposal,form}=fixture(),input=await buildCanonicalPreviewInput(proposal,revision,form);await prepareCanonicalPreview(song,input);await createCanonicalPreviewSet(song,{...input,preparationSha256:'a'.repeat(64)},'same-key');await listCanonicalPreviewSets(song);await getCanonicalPreviewSet('set');
 assert.match(requests[0].url,/preview-sets\/preflight$/);assert.match(requests[1].url,/canonical-preview-sets$/);assert.equal(requests[1].init.headers['Idempotency-Key'],'same-key');assert.equal(JSON.parse(requests[1].init.body).preparationSha256,'a'.repeat(64));assert.equal(requests[2].init.method,undefined);assert.equal(requests[3].url,'/control/v1/preview-sets/set');
 }finally{globalThis.fetch=prior;}
});
test('Take handoff is same-Song successful candidate only; partial siblings remain usable',()=>{
 const take={id:'take',generationId:'gen'},candidate={id:'candidate',generationId:'gen',status:'succeeded',takes:[take]},set={songId:song,scopeKind:'canonical_occurrence_v1',candidates:[candidate,{status:'running'}]};
 assert.equal(canHandoffCanonicalTake(song,set,candidate,take),true);assert.equal(isCanonicalPreviewActive(set),true);
 for(const bad of [{...candidate,status:'failed'},{...candidate,generationId:'other'},{...candidate,id:'other'}])assert.equal(canHandoffCanonicalTake(song,set,bad,take),false);
 assert.equal(canHandoffCanonicalTake('other',set,candidate,take),false);assert.equal(isCanonicalPreviewActive({...set,candidates:[candidate,{status:'failed'}]}),false);
});
test('component guards stale reads/preflights, stores before POST, separates score Apply and manual Take handoff',async()=>{
 const path='../src/lib/workspace/',source=await readFile(new URL(path+'CanonicalGeneratedPreview.svelte',import.meta.url),'utf8');compile(source,{generate:false});
 assert.match(source,/signature !== submittedSignature/);assert.match(source,/owner !== epoch \|\| sequence !== readSequence/);assert.ok(source.indexOf('localStorage.setItem(')<source.indexOf('await createCanonicalPreviewSet('));assert.match(source,/await loadSets\(\); if \(disposed/);assert.match(source,/watchPollingVisibility\(schedulePolling, stopPolling\)/);assert.match(source,/Pausing or closing this panel does not cancel saved jobs/);
 assert.doesNotMatch(source,/applyPreviewSet\(|applyCoproducerProposal\(|appendSongPlanRevision\(/);
 for(const file of ['RationalAlternativeReview.svelte','ReviewedPlan.svelte','SongWorkspace.svelte']){const parent=await readFile(new URL(path+file,import.meta.url),'utf8');compile(parent,{generate:false});assert.match(parent,/onUseCandidateTake/);}
});
