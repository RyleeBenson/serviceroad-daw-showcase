import test from 'node:test';
import assert from 'node:assert/strict';
import { stableUuid as id,sha256Hex,stableJson } from '../src/domain.mjs';
import { reinterpretationFixture } from './audio-plan-reinterpretation-material.test.mjs';
import { prepareAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-material.mjs';
import { compileReinterpretationRecording,assertReinterpretationGeneration,assertReinterpretationPerformanceDirection } from '../src/conversation-reinterpretation-recording.mjs';
import { compileAudioPlanReinterpretationPublication,publishAudioPlanReinterpretationMaterial } from '../src/audio-plan-reinterpretation-publication.mjs';
import { bindAudioPlanOutput,validatePlanAudioSteps } from '../src/plan-audio-steps.mjs';
import { validateAudioPlan,audioPlanProposalSchema,audioPlanProposalSchemaV3 } from '../src/audio-plan-contract.mjs';
import { validateCoproducerRequest } from '../src/coproducer.mjs';
const hash=x=>sha256Hex(stableJson(x)),clone=x=>structuredClone(x);
async function fixture(){
 const f=reinterpretationFixture(),prepared=await prepareAudioPlanReinterpretationMaterial(f);
 const selection={draftId:prepared.material.alternativeDraftId,materialSha256:prepared.material.alternativeMaterialSha256};
 const input={action:f.parentAction,admission:f.admission,plan:f.revision.document.audioPlan.plan,expectedRevision:f.revision,
  previousTransition:{actionId:f.parentAction.id,authoritySha256:f.admission.authority.authoritySha256,publishedRevisionId:f.revision.id,publishedDocumentSha256:hash(f.revision.document)},stepId:f.stepId,prepared};
 const published=compileAudioPlanReinterpretationPublication(input),revision={id:id('alternative-published'),document:published.document};
 const raw=revision.document.audioPlan.plan.steps[0].operation,song={id:f.parentAction.songId,projectId:id('project')};
 const request={...f.request,baseRevisionId:revision.id,requestKey:'derivative-child-request'};
 return {...f,prepared,selection,input,published,revision,raw,song,request};
}
test('V4 admits source-derived alternatives while V3 and source-less reinterpretations reject',()=>{
 const f=reinterpretationFixture(),plan=f.revision.document.audioPlan.plan;
 assert.deepEqual(audioPlanProposalSchema.properties.schemaVersion.enum,[4]);assert.deepEqual(audioPlanProposalSchemaV3.properties.schemaVersion.enum,[3]);
 assert.deepEqual(validateAudioPlan(plan),plan);
 const old=clone(plan);old.schemaVersion=3;assert.throws(()=>validateAudioPlan(old));
 for(const source of [{kind:'none',assetId:null,regionId:null,stepId:null},{kind:'step_output',assetId:null,regionId:null,stepId:'missing'}]){const p=clone(plan);p.steps[0].source=source;assert.throws(()=>validateAudioPlan(p));}
});
test('source-derived generation uses actual authored ABC and full direction, keeps current score/recording untouched',async()=>{
 const f=await fixture(),before=stableJson(f.revision.document);
 const child=compileReinterpretationRecording({...f,requestMessageId:id('child')});
 assertReinterpretationGeneration(child);assert.equal(stableJson(f.revision.document),before);
 assert.equal(child.kind,'generate_score_recording');assert.equal(child.input.type,'generation');
 assert.equal(child.reinterpretation.waveformConsumed,false);assert.equal(child.reinterpretation.sourceConsumedBy,'transcription');
 assert.equal(child.input.body.request.options.abc.length>0,true);assert.equal(sha256Hex(child.input.body.request.options.abc),child.reinterpretation.generationAbcSha256);
 assert.equal(child.input.body.request.options.style.includes(f.raw.style),true);
 assert.equal(child.sourceDocumentSha256,hash(f.revision.document));assert.notEqual(child.compiledDocumentSha256,child.sourceDocumentSha256);
 assert.equal(child.scoreCoverage.exactPerformanceEnforced,false);assert.equal(child.scoreCoverage.nativeParts.length,1);
 assert.equal(child.reinterpretation.source.endSample,384000);assert.equal(child.reinterpretation.materialSha256,f.selection.materialSha256);
});
test('later sonic direction changes actual style and request hash with explicit precedence while score/source stay pinned',async()=>{
 const f=await fixture(),first=compileReinterpretationRecording({...f,requestMessageId:id('first')});
 const request={...f.request,alternativeSelection:f.selection,message:'Polished and expansive instead of the earlier raw garage sound.'};
 const next=compileReinterpretationRecording({...f,request,requestMessageId:id('next')});
 assert.match(next.input.body.request.options.style,/takes precedence/);assert.match(next.input.body.request.options.style,/Polished and expansive/);
 assert.notEqual(next.input.requestSha256,first.input.requestSha256);assert.equal(next.reinterpretation.generationAbcSha256,first.reinterpretation.generationAbcSha256);
 assert.equal(next.reinterpretation.materialSha256,first.reinterpretation.materialSha256);assert.equal(hash(next.reinterpretation.source),hash(first.reinterpretation.source));
 for(const message of ['Change the melody','Set the tempo to 120 BPM','Add a chorus','Rewrite the lyrics','Shorten the ending'])assert.throws(()=>assertReinterpretationPerformanceDirection(message),{code:'reinterpretation_edit_required'});
});
test('selected alternative audition validates exact selection and never commandeers ordinary conversation',async()=>{
 const f=await fixture(),request={...f.request,mode:'conversation',executeAudio:true,audioIntent:'audition',context:{kind:'song',id:f.song.id},alternativeSelection:f.selection};
 delete request.requestKey;assert.deepEqual(validateCoproducerRequest(request).alternativeSelection,f.selection);
 assert.throws(()=>validateCoproducerRequest({...request,audioIntent:undefined}));
 assert.throws(()=>validateCoproducerRequest({...request,alternativeSelection:{...f.selection,materialSha256:'wrong'}}));
 assert.throws(()=>compileReinterpretationRecording({...f,requestMessageId:id('wrong'),selection:{...f.selection,materialSha256:'a'.repeat(64)}}));
 assert.throws(()=>compileReinterpretationRecording({...f,song:{...f.song,id:id('other-song')},requestMessageId:id('wrong')}));
});
test('combined publication retains exact alternative and rejects forged binding or changed original',async()=>{
 const f=await fixture();assert.equal(f.published.reinterpretationResult.draftId,f.selection.draftId);
 assert.equal(hash(f.published.document.composition),hash(f.input.expectedRevision.document.composition));assert.equal(hash(f.published.document.arrangement),hash(f.input.expectedRevision.document.arrangement));
 for(const mutate of [x=>x.prepared.binding.sourceTranscription.currentAbcSha256='b'.repeat(64),x=>x.prepared.material.document.arrangement.clips[0].gainDb=-3,x=>x.previousTransition.publishedRevisionId=id('other')]){const changed=clone(f.input);mutate(changed);assert.throws(()=>compileAudioPlanReinterpretationPublication(changed));}
 let writes=0,receipt=null;
 const deps={getSongPlanPublication:async()=>receipt,appendSongPlanRevision:async(request,{publication})=>{writes++;receipt={publishedRevision:{id:id('published'),document:request.document},currentRevision:{id:id('published'),document:request.document},publication:{...publication,status:'saved'}};return receipt;}};
 const first=await publishAudioPlanReinterpretationMaterial(f.input,deps),second=await publishAudioPlanReinterpretationMaterial(f.input,deps);
 assert.equal(writes,1);assert.equal(first.publishedRevisionId,second.publishedRevisionId);
});
test('saved output keeps the exact source and draft binding; wrong alternative cannot finish parent step',async()=>{
 const f=await fixture(),child=compileReinterpretationRecording({...f,requestMessageId:id('child')});
 const output=bindAudioPlanOutput({childActionId:child.id,assetId:id('new-audio'),sha256:'a'.repeat(64),sampleRateHz:48000,decodedSampleCount:384000,channels:2,byteCount:1536044,takeIds:[id('take')],reinterpretation:child.reinterpretation});
 const state=clone(f.published.document.audioPlan);state.stepStates[0]={...state.stepStates[0],status:'draft_saved',output};assert.doesNotThrow(()=>validatePlanAudioSteps(state));
 const bad=clone(state);bad.stepStates[0].output.reinterpretation.draftId=id('wrong');assert.throws(()=>validatePlanAudioSteps(bad));
 for(const key of ['sourceTranscriptionSha256','generationAbcSha256','materialSha256']){const changed=clone(child);changed.reinterpretation[key]='c'.repeat(64);assert.throws(()=>assertReinterpretationGeneration(changed));}
});
