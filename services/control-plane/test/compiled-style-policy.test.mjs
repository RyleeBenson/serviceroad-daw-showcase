import test from 'node:test';
import assert from 'node:assert/strict';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {validateGenerationInput,sha256Hex,stableJson} from '../src/domain.mjs';
import {compileSongCommit,validateCommitEnvelope} from '../src/commit.mjs';
import {dispatchCommitRoute} from '../src/commit-api.mjs';
import {FULL_SCORE_STYLE_POLICY,NATIVE_SONG_STYLE_POLICY,RAW_STYLE_POLICY,compiledStylePolicy,stylePolicyLimit} from '../src/request-style-policy.mjs';
import {assessRendererCapabilities} from '../src/renderer-snapshot.mjs';
const id='295f266f-9921-4dd6-a294-9d5d49b65fd5';
const runtime={rendererUrl:'https://renderer.example.invalid',rendererRevision:'receipt0924',rendererImageDigest:`sha256:${'a'.repeat(64)}`,rendererModelId:'yue2-q4'};
const raw=style=>({projectId:id,songId:id,request:{lyrics:'[instrumental]',seed:1234,options:{style,cot:'full',guidance_scale:1,num_inference_steps:8,semantic_min_tokens:200,semantic_max_tokens:4800}}});
function fixture(repetitions=250){
 const data=rationalFixture();data.planRevisionId=id;
 data.planDocument.musicalPlan.occurrences[0].harmonicIntent='Preserve complete instructions. '+ 'Dark open fifth color. '.repeat(repetitions);
 data.planSha256=sha256Hex(stableJson(data.planDocument));for(const u of data.units){u.planSha256=data.planSha256;u.planRevisionId=id;}
 const composition=assembleCompositionV3(data);const plan={songPlanId:id,currentRevision:{id,revisionNumber:6,createdAt:'2026-10-03T00:00:00Z',document:{...data.planDocument,composition}}};
 const body={planRevisionId:id,commitId:id,clientGenerationId:id,idempotencyKey:'compiled-style-regression',createdAt:'2026-10-03T00:00:00Z',settings:{seed:1234,cot:'full',guidance_scale:1,num_inference_steps:8,semantic_min_tokens:200,semantic_max_tokens:4800,unresolvedAsInstrumental:false,useCompositionProjection:true,compositionProjectionMode:'selected_parts',compositionProjectionPartIds:['vocal']}};
 const compile=(settings={})=>compileSongCommit({song:{id,projectId:id},plan,envelope:validateCommitEnvelope({...body,settings:{...body.settings,...settings}}),renderer:{configured:true,modelId:runtime.rendererModelId,backend:'cuda',revision:runtime.rendererRevision,imageDigest:runtime.rendererImageDigest}});
 return {data,plan,body,compile};
}
test('raw generation retains its 1000-unit bound and cannot select a larger policy in the body',()=>{
 assert.equal(validateGenerationInput(raw('a'.repeat(1000)),'policy-raw').request.options.style.length,1000);
 assert.throws(()=>validateGenerationInput({...raw('a'.repeat(1001)),stylePolicy:FULL_SCORE_STYLE_POLICY},'policy-raw'),/1 to 1000/);
 assert.throws(()=>validateGenerationInput(raw('x'),'policy-raw',{stylePolicy:'unbounded'}),/Unknown internal/);
 assert.equal(compiledStylePolicy({mode:'complete_score_experimental',status:'ready',includedInRendererRequest:true}),RAW_STYLE_POLICY);
});
test('only the internal full-score policy admits up to 16000 exact UTF-16 units, without truncating',()=>{
 const text='🎸'.repeat(8000);const accepted=validateGenerationInput(raw(text),'policy-full',{stylePolicy:FULL_SCORE_STYLE_POLICY});assert.equal(accepted.request.options.style,text);
 assert.throws(()=>validateGenerationInput(raw(text+'x'),'policy-full',{stylePolicy:FULL_SCORE_STYLE_POLICY}),/1 to 16000/);
 assert.equal(stylePolicyLimit(),1000);assert.equal(stylePolicyLimit(FULL_SCORE_STYLE_POLICY),16000);
 const report=assessRendererCapabilities(accepted.request,{stylePolicy:FULL_SCORE_STYLE_POLICY});assert.equal(report.textBudget.style.maxUtf16CodeUnits,16000);assert.equal(report.applicationLimits.compiledStyleMaxUtf16CodeUnits,16000);assert.equal(report.textBudget.style.policy,FULL_SCORE_STYLE_POLICY);
});
test('complete canonical instructions above 1000 units survive compiler, request hashes and reports unchanged',()=>{
 const {data,plan,compile}=fixture(),before=stableJson(plan),r=compile();assert.equal(r.readiness.ready,true,JSON.stringify(r.readiness.items));assert.ok(r.request.options.style.length>1000&&r.request.options.style.length<16000);assert.ok(r.request.options.style.includes(data.planDocument.musicalPlan.occurrences[0].harmonicIntent));assert.equal(stableJson(plan),before);
 assert.equal(r.requestStylePolicy,NATIVE_SONG_STYLE_POLICY);assert.equal(r.manifest.requestStylePolicy,NATIVE_SONG_STYLE_POLICY);assert.equal(r.manifest.compilerVersion,10);assert.equal(r.manifest.rendererCapabilities.textBudget.style.maxUtf16CodeUnits,16000);assert.deepEqual(r.rendererRequest.request,r.request);assert.ok(r.requestHash);assert.equal(r.manifestSha256,compile().manifestSha256);
 assert.throws(()=>validateGenerationInput({projectId:id,songId:id,request:r.request},'still-raw'),/1 to 1000/);
});
test('overlong instructions and estimated full-score context overflow remain blocking; no words or score events are dropped',()=>{
 const r=fixture(900).compile();assert.equal(r.readiness.ready,false);assert.ok(r.readiness.items.some(i=>i.classification==='BLOCKING'&&i.label==='Compiled style length'));assert.ok(r.request.options.style.length>16000);
 const ctx=fixture().compile({semantic_max_tokens:32768});assert.equal(ctx.readiness.ready,false);assert.ok(ctx.readiness.items.some(i=>i.classification==='BLOCKING'&&i.label==='Estimated context reservation'));
 const incompatible=fixture().compile({compositionProjectionMode:'complete_score_experimental',compositionProjectionPartIds:['guitar','drums','vocal']});assert.equal(incompatible.requestStylePolicy,RAW_STYLE_POLICY);assert.equal(incompatible.readiness.ready,false);
});
test('actual Commit route revalidates with its freshly compiled internal policy and admits only one immutable request',async()=>{
 const {plan,body}=fixture();let saved,admissions=0;
 const repository={getSong:async()=>({id,projectId:id}),getSongPlan:async()=>plan,findSongCommitByIdempotencyKey:async()=>saved?.commit??null,
 createSongCommit:async request=>{admissions++;assert.ok(request.input.request.options.style.length>1000);assert.equal(request.input.request.options.style,request.manifest.compiledRequest.options.style);assert.equal(request.manifest.requestStylePolicy,NATIVE_SONG_STYLE_POLICY);saved={commit:{id,songId:id,generationId:id,manifest:request.manifest,manifestSha256:request.manifestSha256},generation:{id,status:'queued'},job:{status:'queued'}};return {reused:false};},getSongCommit:async()=>saved};
 const invoke=(pathname,b)=>dispatchCommitRoute({method:'POST',pathname,body:b,idempotencyKey:body.idempotencyKey},repository,async()=>{},runtime);
 const p=await invoke(`/v1/songs/${id}/commits/preflight`,body);assert.equal(p.body.preflight.readiness.ready,true);const submission={...body,manifestSha256:p.body.preflight.manifestSha256};assert.equal((await invoke(`/v1/songs/${id}/commits`,submission)).status,202);assert.equal((await invoke(`/v1/songs/${id}/commits`,submission)).body.reused,true);assert.equal(admissions,1);
});
