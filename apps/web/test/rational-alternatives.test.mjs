import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {compile} from 'svelte/compiler';
import {materializeRationalAlternative,applyAlternativeWithRecovery} from '../src/lib/rational-alternatives.ts';
import {rationalFixture} from '../../../services/control-plane/test/fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../../../services/control-plane/src/composition-v3.mjs';
import {compileRationalAlternatives,chooseRationalAlternative} from '../../../services/control-plane/src/rational-composition-alternatives.mjs';
import {sha256Hex,stableJson} from '../../../services/control-plane/src/domain.mjs';
import {applyCoproducerProposal} from '../src/lib/control-api.ts';
function proposal(){
 const input=rationalFixture(),document={...input.planDocument,composition:assembleCompositionV3(input)},baseRevisionId='00000000-0000-4000-8000-000000000001';
 const selection={occurrenceId:'verse-a',partId:'guitar',allowedChanges:['pitch']};
 const result=compileRationalAlternatives({document,baseRevisionId,selection,operation:{type:'rational_composition_alternatives',occurrenceId:selection.occurrenceId,partId:selection.partId,variants:['A','B','C'].map((slot,index)=>({slot,label:`Option ${slot}`,changes:[{eventId:'verse-a:entry',midi:49+index}]}))}});
 return {id:'proposal',baseRevisionId,beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],status:'proposed',summary:'Three variations'};
}
test('browser materialization exactly matches each server-validated sibling and preserves its source',async()=>{
 const p=proposal(),before=structuredClone(p.beforeDocument);
 for(const slot of ['A','B','C']){const score=await materializeRationalAlternative(p,slot),chosen=chooseRationalAlternative({...p,slot});assert.deepEqual(score,chosen.composition);assert.equal(sha256Hex(stableJson(score)),p.operations[0].variants.find(v=>v.slot===slot).compositionSha256);}
 assert.deepEqual(p.beforeDocument,before);
 p.operations[0].variants[1].changes[0].midi=80;await assert.rejects(materializeRationalAlternative(p,'B'),/fingerprint/);
});
test('the client sends the explicit chosen slot without sending a replacement score',async()=>{
 const previous=globalThis.fetch;let request;
 globalThis.fetch=async(_url,options)=>{request=JSON.parse(options.body);return {ok:true,json:async()=>({proposal:{},plan:{},message:{}})};};
 try{await applyCoproducerProposal('proposal','revision','B');assert.deepEqual(request,{baseRevisionId:'revision',alternativeSlot:'B'});}finally{globalThis.fetch=previous;}
});
test('alternative UI requires an explicit choice, guards stale async work and retains history comparison',async()=>{
 const source=await readFile(new URL('../src/lib/workspace/RationalAlternativeReview.svelte',import.meta.url),'utf8');compile(source,{generate:false});
 assert.match(source,/selectedSlot:'A'\|'B'\|'C'\|null=null/);assert.match(source,/request!==generation\|\|proposal.id!==id/);assert.match(source,/\|\|!selectedSlot\|\|!!error/);assert.match(source,/onDestroy\(\(\)=>\{disposed=true;generation\+\+;/);
 const parent=await readFile(new URL('../src/lib/workspace/ReviewedPlan.svelte',import.meta.url),'utf8');compile(parent,{generate:false});assert.match(parent,/Saved musical alternatives/);assert.match(parent,/applyCoproducerProposal\(proposal.id,revisionId,slot\)/);assert.match(parent,/proposal=\{archivedAlternative\} acceptedSlot=/);
});

test('lost Apply acknowledgment is reconciled from the exact saved choice with no duplicate mutation',async()=>{
 const p=proposal(),slot='B',composition=await materializeRationalAlternative(p,slot),variant=p.operations[0].variants.find(v=>v.slot===slot);let calls=0;
 const plan={currentRevision:{id:'saved-revision',document:{composition}}};
 const history={proposals:[{...p,status:'applied',appliedRevisionId:'saved-revision'}],messages:[{proposalId:p.id,context:{alternativeDecision:{slot,sourcePlanRevisionId:p.baseRevisionId,sourceCompositionSha256:p.operations[0].baseCompositionSha256,chosenCompositionSha256:variant.compositionSha256}}}]};
 const options={proposal:p,slot,apply:async()=>{calls++;throw new Error('Response lost');},readPlan:async()=>({plan}),readHistory:async()=>history};
 const result=await applyAlternativeWithRecovery(options);assert.equal(result.recovered,true);assert.equal(result.plan,plan);assert.equal(calls,1);
 history.messages[0].context.alternativeDecision.slot='A';await assert.rejects(applyAlternativeWithRecovery(options),/Response lost/);assert.equal(calls,2,'one deliberate attempt per helper call; neither is retried');
});

test('selected sibling exposes the exact original-to-candidate event diff',async()=>{const source=await readFile(new URL('../src/lib/workspace/RationalAlternativeReview.svelte',import.meta.url),'utf8');assert.match(source,/Selected alternative changes/);assert.match(source,/changeDetails\(change\)/);assert.match(source,/→/);});

test('phrase comparison uses hash-verified server-derived note/rest/chord candidates',async()=>{
 const {rationalCompositionContext}=await import('../../../services/control-plane/src/rational-composition-proposal.mjs');
 const p=proposal(),document=p.beforeDocument,selection={occurrenceId:'verse-a',partId:'vocal',voiceId:'verse-a:voice:vocal',startBeat:{n:0,d:1},endBeat:{n:4,d:1},alternatives:true};
 const context=rationalCompositionContext(document,selection);
 const result=compileRationalAlternatives({document,baseRevisionId:p.baseRevisionId,selection,operation:{type:'rational_composition_alternatives',occurrenceId:selection.occurrenceId,partId:selection.partId,...context.phrase,baseCompositionSha256:context.baseCompositionSha256,variants:['A','B','C'].map((slot,index)=>({slot,label:`Phrase ${slot}`,events:[{kind:'note',midi:70+index,startBeat:{n:0,d:1},durationBeats:{n:2,d:1}},{kind:'rest',startBeat:{n:2,d:1},durationBeats:{n:2,d:1}}]}))}});
 p.operations=[result.operation];p.afterDocument=result.afterDocument;
 for(const slot of ['A','B','C'])assert.deepEqual(await materializeRationalAlternative(p,slot),chooseRationalAlternative({...p,slot}).composition);
 p.operations[0].variants[1].composition.events[0].velocity=14;
 await assert.rejects(materializeRationalAlternative(p,'B'),/fingerprint/);
});
