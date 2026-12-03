import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAudioPlan, audioPlanProposalSchemaV2 as audioPlanProposalSchema, audioPlanProposalSchemaV1, audioPlanPlanningInstructionsV1, assertAudioPlanResponseVersion, buildAudioPlanChildRequest } from '../src/audio-plan-contract.mjs';
import { deriveGeneratedSourceContract, compileGeneratedSourceRequest, validateGeneratedSourcePlanStyles, generatedSourceStyleBudgetInstructions } from '../src/generated-source-contract.mjs';
import { createPlanAudioState, validatePlanAudioSteps } from '../src/plan-audio-steps.mjs';
import { stableUuid, stableJson, sha256Hex, validateGenerationInput, rendererRequest } from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
const none=()=>({kind:'none',assetId:null,regionId:null,stepId:null});
const source=()=>({kind:'step_output',assetId:null,regionId:null,stepId:'source'});
const raw=()=>({kind:'generate_recording',label:'Guitar',plan:['Generate the requested guitar phrase.'],requestedRole:'guitar',style:'Warm expressive guitar phrase',tempoBpm:90,durationSeconds:8,sourceAssetId:null,sourceRegionId:null,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:0,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null});
function plan(purpose='musical_candidate',version=2){return {schemaVersion:version,title:'Guitar',summary:'Create requested music and use its retained sound.',steps:[
 {id:'source',label:'Guitar',purpose:'First requested recording',outputKind:'part',dependsOn:[],source:none(),operation:raw(),pauseAfter:false,...(version===2?{generationPurpose:purpose}:{})},
 {id:'performance',label:'Sampled part',purpose:'A selected sampled performance',outputKind:'part',dependsOn:['source'],source:none(),pauseAfter:false,...(version===2?{generationPurpose:null}:{}),operation:{kind:'perform_composed_part',label:'Sampled part',plan:['Play a new part using the saved sound if suitable.'],requestedRole:'guitar',style:'Warm guitar',partKind:'pitched',scope:'current_passage',occurrenceId:null,partId:null,targetMusicalStepId:null,partSourceStepId:null,durationSeconds:8,tempoBpm:90,meter:null,soundSource:source(),musicalContextSources:[],sampleIntent:{kind:'pitched',supportedMidiNotes:[40,43,47],maxTransposeSemitones:12}}}
]};}
function admission(){const body={version:'audio-plan-owner-request-v1',kind:'owner_request_audio_plan',songId:stableUuid('song'),actionId:stableUuid('action'),baseRevisionId:stableUuid('revision'),requestMessageId:stableUuid('message'),threadId:stableUuid('thread'),baseDocumentSha256:hash({}),requestSha256:hash({message:'Make a guitar phrase'}),requestContentSha256:hash({}),sourceContextSha256:hash({}),referenceSetSha256:hash([]),executionPolicy:'delegated',requestText:'Make a guitar phrase',requestKey:'purpose-test-request'};return {authority:{...body,authoritySha256:hash(body)},executionPolicy:'delegated',sourceDocument:{}};}
test('fresh schema carries explicit purpose while exact historical schema remains version 1',()=>{assert.deepEqual(audioPlanProposalSchema.properties.schemaVersion.enum,[2]);assert.deepEqual(audioPlanProposalSchemaV1.properties.schemaVersion.enum,[1]);assert(!audioPlanProposalSchemaV1.properties.steps.items.properties.generationPurpose);});
test('ordinary musical candidate remains unchanged with or without sampled consumer',()=>{const p=validateAudioPlan(plan());const before=stableJson(p);assert.equal(deriveGeneratedSourceContract({plan:p,step:p.steps[0]}),null);assert.deepEqual(validateGeneratedSourcePlanStyles(p),{});p.steps.pop();assert.equal(deriveGeneratedSourceContract({plan:p,step:p.steps[0]}),null);assert.equal(stableJson(validateAudioPlan(plan())),before);});
test('deliberately selected capture retains score, root, quiet-window and budgets',()=>{const p=validateAudioPlan(plan('instrument_source'));const contract=deriveGeneratedSourceContract({plan:p,step:p.steps[0]});const request=compileGeneratedSourceRequest({contract,style:p.steps[0].operation.style});assert(request.abc);assert.equal(request.cot,'full');assert.equal(request.semantic_min_tokens,0);assert.match(request.style,/Capture one stable/);assert.match(request.style,/remain silent/);assert(validateGeneratedSourcePlanStyles(p).source.fits);});
test('legacy plan shape, validation and capture derivation remain stable',()=>{const p=plan(null,1),before=stableJson(p);assert.equal(stableJson(validateAudioPlan(p)),before);const first=deriveGeneratedSourceContract({plan:p,step:p.steps[0]});assert.equal(stableJson(first),stableJson(deriveGeneratedSourceContract({plan:JSON.parse(before),step:JSON.parse(before).steps[0]})));assert(first.captureScore);assert(!Object.hasOwn(p.steps[0],'generationPurpose'));});
test('fresh missing/invalid purpose and response down-version are rejected, historical response accepted',()=>{const p=plan();delete p.steps[0].generationPurpose;assert.throws(()=>validateAudioPlan(p));assert.throws(()=>validateAudioPlan(plan('unrelated')));assert.throws(()=>assertAudioPlanResponseVersion(plan(null,1),{schema:audioPlanProposalSchema}));assert.doesNotThrow(()=>assertAudioPlanResponseVersion(plan(null,1),{schema:audioPlanProposalSchemaV1}));assert.doesNotThrow(()=>assertAudioPlanResponseVersion(plan(),{schema:audioPlanProposalSchema}));});
test('whole Plan saved-state serialization retains purpose and request wire identity',()=>{for(const purpose of ['musical_candidate','instrument_source']){const p=validateAudioPlan(plan(purpose)),a=admission();const state=createPlanAudioState({action:{id:a.authority.actionId,songId:a.authority.songId},admission:a,plan:p});assert.deepEqual(validatePlanAudioSteps(JSON.parse(JSON.stringify(state))),state);const contract=deriveGeneratedSourceContract({plan:state.plan,step:state.plan.steps[0]});const sourceRequest=contract?compileGeneratedSourceRequest({contract,style:raw().style}):null;const options={style:sourceRequest?.style??raw().style,cot:sourceRequest?.cot??'off',guidance_scale:1.5,num_inference_steps:32,semantic_min_tokens:sourceRequest?.semantic_min_tokens??175,semantic_max_tokens:sourceRequest?.semantic_max_tokens??200,...(sourceRequest?.abc?{abc:sourceRequest.abc}:{})};const normalized=validateGenerationInput({projectId:stableUuid('project'),songId:a.authority.songId,clientGenerationId:stableUuid(purpose),request:{lyrics:'[Instrumental]',seed:123,options}},'purpose-test-generation');const wire=rendererRequest(stableUuid(purpose),normalized.request);assert.equal(wire.request.options.style,options.style);assert.equal(wire.request.options.abc,options.abc);assert.equal(Boolean(wire.submitted_abc_sha256),purpose==='instrument_source');assert.equal(rendererRequest(stableUuid(purpose),JSON.parse(JSON.stringify(normalized.request))).submitted_request_sha256,wire.submitted_request_sha256);}});

test('actual generation compiler preserves a musical candidate despite a sampled consumer',async()=>{
 // Only unused database-backed branches are replaced by throw-on-call fixtures.
 // The actual compiler, authority, purpose derivation, normalization, scope and
 // request hashing modules run unchanged. This is not worker/live qualification.
 const compile=await loadAudioCompiler();
 const run=(purpose,consumer)=>{
  const p=plan(purpose);if(!consumer)p.steps.pop();const a=admission();
  const state=createPlanAudioState({action:{id:a.authority.actionId,songId:a.authority.songId},admission:a,plan:p});
  const revision={id:a.authority.baseRevisionId,document:{audioPlan:state}};
  const action=compile({raw:p.steps[0].operation,song:{id:a.authority.songId,projectId:stableUuid('project')},revision,
   request:{message:a.authority.requestText,requestKey:'child-request'},requestMessageId:stableUuid('child'),audioContext:{sources:[],regions:[],keptRecordings:[]},
   audioPlanStepContext:{plan:p,planId:state.planId,stepId:'source',planSha256:state.planSha256,authoritySha256:a.authority.authoritySha256,
    operationSha256:hash(p.steps[0].operation),originalRequest:{message:a.authority.requestText}}});
  assert.equal(action.kind,'generate_recording');return action;
 };
 const ordinary=run('musical_candidate',false),dependent=run('musical_candidate',true);
 assert.deepEqual(dependent.input.body.request,ordinary.input.body.request);
 assert.equal(dependent.input.body.request.options.cot,'off');
 assert.equal(dependent.input.body.request.options.semantic_min_tokens,175);
 assert.equal(dependent.input.body.request.options.num_inference_steps,32);
 assert(!Object.hasOwn(dependent.input.body.request.options,'abc'));
 assert.doesNotMatch(dependent.input.body.request.options.style,/Capture one|remain silent/);
 const capture=run('instrument_source',true);
 assert.equal(capture.input.body.request.options.cot,'full');assert(capture.input.body.request.options.abc);
 assert.match(capture.input.body.request.options.style,/Capture one stable/);
});

// Golden values independently calculated using original f12acde source retained
// in the audit, not regenerated by the changed implementation under test.
test('historical v1 source contract and style instructions retain original byte hashes',()=>{
 const p=plan(null,1),contract=deriveGeneratedSourceContract({plan:p,step:p.steps[0]});
 assert.equal(hash(p),'7b4ee0cf07011aca2df3ea4481c6ce1896ad362545df3285fc0407722d071630');
 assert.equal(hash(contract),'6beeebc5e9465071abf325d31faccad8a1a194d5817b11acfd3a594d79f934ce');
 assert.equal(hash(compileGeneratedSourceRequest({contract,style:p.steps[0].operation.style})),'b5d90651634f2010b9cf195e615fcce2cfd60c4ff7b0372b8eefcc008c5ef532');
 assert.equal(sha256Hex(generatedSourceStyleBudgetInstructions),'208becec379027086e0592470561bdc3fd9904007715e6296d47416d248a40d5');
 assert.equal(hash(audioPlanProposalSchemaV1),'db3755801d1302412fe561b7cfe5480f30736c6c7ffb7fea11059b6ee9d768d1');
 assert.equal(sha256Hex(audioPlanPlanningInstructionsV1),'842324f1c6b9a64f2f5cee0bd4b65bf2e028c5f4e647e930158d8baea446629e');
});

async function loadAudioCompiler(){
 const {registerHooks}=await import('node:module');
 const unused='(){throw new Error("Unrelated service-backed branch invoked in generation fixture")}';
 const fixtures={
  './contextual-part-realization.mjs':`export function compileContextualPartAction${unused}`,
  './contextual-passage-replacement.mjs':`export function compileContextualPassageReplacement${unused}`,
  './conversation-arrangement-commands.mjs':`export const conversationMixEditSchema={};export function compileConversationArrangementAction${unused}`,
  './recorded-passage-replacement.mjs':'export const recordedPassageSchema={};'
 };
 const hooks=registerHooks({resolve(specifier,context,next){return fixtures[specifier]?{url:'data:text/javascript,'+encodeURIComponent(fixtures[specifier]),shortCircuit:true}:next(specifier,context);}});
 let compile;
 try{({compileConversationAudioAction:compile}=await import('../src/conversation-audio-contract.mjs'));}finally{hooks.deregister();}
 return compile;
}

test('saved-score Plan schema and actual child scope reach the existing score compiler',async()=>{
 const compile=await loadAudioCompiler();
 const {nativeSongFixture}=await import('./fixtures/native-song-commit-fixture.mjs');
 const {assembleCompositionV3}=await import('../src/composition-v3.mjs');
 const f=nativeSongFixture(),composition=assembleCompositionV3(f);
 const document={composition,musicalPlan:f.planDocument.musicalPlan,sectionDefinitions:[],sectionInstances:[]};
 const op={...raw(),kind:'generate_score_recording',durationSeconds:null,tempoBpm:null};
 const p={schemaVersion:2,title:'Saved guitar audition',summary:'Hear the saved verse guitar.',steps:[{id:'score',label:'Verse guitar',purpose:'Audition saved notes',outputKind:'part',dependsOn:[],source:none(),operation:op,pauseAfter:false,generationPurpose:null}]};
 assert(audioPlanProposalSchema.properties.steps.items.properties.operation.anyOf.some(branch=>branch.properties.kind.enum.includes('generate_score_recording')));
 assert(!audioPlanProposalSchemaV1.properties.steps.items.properties.operation.anyOf.some(branch=>branch.properties.kind.enum.includes('generate_score_recording')));
 const checked=validateAudioPlan(p);assert.deepEqual(checked,p);
 const original={message:'Audition the guitar in the selected verse',planOccurrenceId:'verse-a',context:{kind:'song',id:stableUuid('song')},requestKey:'original-score-request'};
 const child=buildAudioPlanChildRequest({step:checked.steps[0],request:original,source:null,songId:stableUuid('song'),baseRevisionId:stableUuid('current-revision'),childId:stableUuid('score-child')});
 assert.equal(child.planOccurrenceId,'verse-a');assert.deepEqual(child.context,original.context);assert.equal(child.baseRevisionId,stableUuid('current-revision'));
 const execute=(doc=document,request=child,rawOp=op)=>compile({raw:rawOp,song:{id:stableUuid('song'),projectId:stableUuid('project')},revision:{id:child.baseRevisionId,document:doc},request,requestMessageId:stableUuid('score-child'),audioContext:{selectedContext:request.context,sources:[],regions:[],keptRecordings:[]},scoreRealizationContext:null});
 const result=execute();assert.equal(result.kind,'generate_score_recording',result.blocker);
 assert.equal(result.planScope.occurrenceId,'verse-a');assert.equal(result.scoreCoverage.occurrenceId,'verse-a');
 assert.deepEqual(result.input.scoreRealizationCoverage.selectedPartIds,['guitar']);
 assert.equal(result.input.scoreRealizationCoverage.authority,null);
 assert.equal(result.scoreCoverage.fullScorePerformed,false);assert.equal(result.scoreCoverage.waveformConsumed,false);
 assert.equal(result.input.body.request.options.cot,'full');assert(result.input.body.request.options.abc);
 assert.deepEqual(result.input.scoreRealizationSnapshot.timeline.occurrences.map(item=>item.id),['verse-a']);
 const unsupportedWhole=execute(document,child,{...op,requestedRole:'whole song'});assert.equal(unsupportedWhole.kind,'blocked');assert.match(unsupportedWhole.blocker,/whole score exceeds/);
 const single=nativeSongFixture();single.planDocument.musicalPlan.parts=single.planDocument.musicalPlan.parts.filter(part=>part.id==='guitar');
 for(const occurrence of single.planDocument.musicalPlan.occurrences)occurrence.requiredPartIds=['guitar'];
 single.planSha256=hash(single.planDocument);for(const unit of single.units){unit.planSha256=single.planSha256;unit.voices=unit.voices.filter(voice=>voice.partId==='guitar');unit.events=unit.events.filter(event=>event.partId==='guitar');if(unit.ending)unit.ending.eventIds=unit.ending.eventIds.filter(id=>unit.events.some(event=>event.id===id));}
 const singleDocument={...document,composition:assembleCompositionV3(single),musicalPlan:single.planDocument.musicalPlan};
 const supportedWhole=execute(singleDocument,child,{...op,requestedRole:'whole song'});assert.equal(supportedWhole.kind,'generate_score_recording',supportedWhole.blocker);assert.equal(supportedWhole.input.scoreRealizationCoverage.mode,'complete_native_melodies');assert.equal(supportedWhole.input.scoreRealizationCoverage.authority,null);
 const forged=structuredClone(p);forged.steps[0].operation.targetAbc='made-up notes';assert.throws(()=>validateAudioPlan(forged));
 const missing=execute({...document,composition:undefined});assert.equal(missing.kind,'blocked');
 const selectedAudio={...original,context:{kind:'audio_asset',id:stableUuid('recording')}};
 const audioChild=buildAudioPlanChildRequest({step:checked.steps[0],request:selectedAudio,source:null,songId:stableUuid('song'),baseRevisionId:child.baseRevisionId,childId:stableUuid('audio-child')});
 assert.deepEqual(audioChild.context,selectedAudio.context);
 const substituted=execute(document,audioChild);assert.equal(substituted.kind,'blocked');assert.match(substituted.blocker,/selection is a recording/);
 const protectedDoc={...document,performance:{partBindings:[{partId:'guitar'}]}};const protectedResult=execute(protectedDoc);assert.equal(protectedResult.kind,'blocked');assert.match(protectedResult.blocker,/pinned instrument performer/);
 const exact=execute(document,{...child,message:'Play exactly these notes'});assert.equal(exact.kind,'blocked');
 const staleOccurrence=()=>execute(document,{...child,planOccurrenceId:'missing-occurrence'});assert.throws(staleOccurrence,/selected section/);
 const bridge=request=>buildAudioPlanChildRequest({step:checked.steps[0],request,source:null,songId:stableUuid('song'),baseRevisionId:child.baseRevisionId,childId:stableUuid('scope-child')});
 for(const selection of [{rationalSelection:{eventIds:['verse-a:entry']}},{compositionSelection:{firstBar:1,barCount:1}}])assert.throws(()=>bridge({...child,context:{...child.context,...selection}}),/not widened/);
 assert.throws(()=>bridge({...child,context:{kind:'section_instance',id:'chorus'}}),/whole-Song interpretation was not substituted/);
 assert.throws(()=>bridge({...child,context:{kind:'section_definition',id:'verse-definition'}}),/not widened/);
 assert.equal(bridge({...child,context:{kind:'section_instance',id:'verse-a'}}).planOccurrenceId,'verse-a');
});

test('current planner versions 5 and 6 reach ordinary generation instead of an unknown-version stop',()=>{
  for(const version of [5,6]){
    const p={...plan('musical_candidate',2),schemaVersion:version};
    assert.equal(deriveGeneratedSourceContract({plan:p,step:p.steps[0]}),null,`v${version} musical candidate is ordinary generation`);
    const missing={...p,steps:p.steps.map((s,i)=>i===0?{...s,generationPurpose:undefined}:s)};
    assert.throws(()=>deriveGeneratedSourceContract({plan:missing,step:missing.steps[0]}),/generation purpose is missing/);
  }
  assert.throws(()=>deriveGeneratedSourceContract({plan:{...plan(),schemaVersion:0},step:plan().steps[0]}),/Unknown generated-source Plan version/);
});
