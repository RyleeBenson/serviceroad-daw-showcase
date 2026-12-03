import test from 'node:test';
import assert from 'node:assert/strict';
import { audioPlanProposalSchema, audioPlanProposalSchemaV1, audioPlanProposalSchemaV2, audioPlanProposalSchemaV3, legacyAudioPlanProposalSchema,
  audioPlanPlanningInstructions, audioPlanPlanningInstructionsV1, audioPlanPlanningInstructionsV2, audioPlanPlanningInstructionsV3, legacyAudioPlanPlanningInstructions,
  audioPlanPlanningRequest, correctedAudioPlanPlanningContract, assertAudioPlanResponseVersion, validateAudioPlan, buildAudioPlanChildRequest } from '../src/audio-plan-contract.mjs';
import { deriveGeneratedSourceContract, generatedSourceStyleBudgetInstructionsV2 } from '../src/generated-source-contract.mjs';
import { createPlanAudioState, validatePlanAudioSteps } from '../src/plan-audio-steps.mjs';
import { stableUuid, sha256Hex, stableJson } from '../src/domain.mjs';
const id=stableUuid,hash=value=>sha256Hex(typeof value==='string'?value:stableJson(value));
const assetId=id('continuation-source'),regionId=id('continuation-region');
const raw=()=>({kind:'continue_recording',label:'Extend this recording',plan:['Generate new music after the retained recording.'],requestedRole:'continuation',style:'Develop the selected musical direction',tempoBpm:null,durationSeconds:8,sourceAssetId:assetId,sourceRegionId:regionId,targetTempoBpm:null,pitchSemitones:null,timelineStartSeconds:null,contextReferenceId:null,targetAbc:null,lyrics:null,passageReplacement:null,mixEdits:[],instrumental:true,blocker:null});
const source=()=>({kind:'saved_audio',assetId,regionId,stepId:null});
const step=()=>({id:'extend',label:'Extension',purpose:'Develop the selected recording forward',outputKind:'part',dependsOn:[],source:source(),operation:raw(),pauseAfter:false,generationPurpose:null});
const plan=()=>({schemaVersion:3,title:'Extend recording',summary:'Preserve the original and generate new music after it.',steps:[step()]});
function fixture(){
 const request={message:'Continue this recording',mode:'conversation',executeAudio:true,context:{kind:'audio_region',id:regionId},requestKey:'continue-source-request'},sourceDocument={};
 const body={version:'audio-plan-owner-request-v1',kind:'owner_request_audio_plan',songId:id('song'),actionId:id('action'),baseRevisionId:id('revision'),requestMessageId:id('message'),threadId:id('thread'),baseDocumentSha256:hash(sourceDocument),requestSha256:hash(request),requestContentSha256:hash({}),sourceContextSha256:hash({}),referenceSetSha256:hash([]),executionPolicy:'delegated',requestText:request.message,requestKey:request.requestKey};
 const authority={...body,authoritySha256:hash(body)},admission={authority,executionPolicy:'delegated',sourceDocument,references:[],sourceSelection:{context:request.context},requestedMaterial:{message:request.message,materials:null}};
 const audioContext={songId:body.songId,sources:[{id:assetId,sha256:'a'.repeat(64),sampleRateHz:48000,sampleCount:480000}],regions:[{id:regionId,sourceAssetId:assetId,startSample:0,endSample:480000,sampleRateHz:48000}],keptRecordings:[],references:[]};
 const immutable={admission,request,audioContext,baseRevision:{id:body.baseRevisionId,document:sourceDocument}};
 return {admission,audioContext,record:{immutable,immutableSha256:hash(immutable),attempts:{}}};
}
test('all historical provider schema and instruction bytes retain independently captured hashes',()=>{
 for(const [value,expected] of [
  [legacyAudioPlanProposalSchema,'876af8e45c3a138e8e3727a7d5d7c8bcc16846ba122168a49eb9d43049dbc37d'],
  [audioPlanProposalSchemaV1,'db3755801d1302412fe561b7cfe5480f30736c6c7ffb7fea11059b6ee9d768d1'],
  [audioPlanProposalSchemaV2,'8e2d84ca1d46d06528697a1a117d9553e8f22b4feeac63a3293d1f129361deb3'],
  [legacyAudioPlanPlanningInstructions,'a0097a1b82eb139148e90d7521badab89cfc1397103cd30179f98f6a11aec8ff'],
  [audioPlanPlanningInstructionsV1,'842324f1c6b9a64f2f5cee0bd4b65bf2e028c5f4e647e930158d8baea446629e'],
  [audioPlanPlanningInstructionsV2,'46094ae1f716e801284680c8adeb9a5129096371a3fca76be6e47df4bb8aa2d6']])assert.equal(hash(value),expected);
});
test('only new version 3 admits the additive forward-continuation branch',()=>{
 const kinds=schema=>schema.properties.steps.items.properties.operation.anyOf.flatMap(branch=>branch.properties.kind.enum);
 assert.deepEqual(audioPlanProposalSchemaV3.properties.schemaVersion.enum,[3]);assert(kinds(audioPlanProposalSchemaV3).includes('continue_recording'));assert(kinds(audioPlanProposalSchema).includes('continue_recording'));
 for(const schema of [legacyAudioPlanProposalSchema,audioPlanProposalSchemaV1,audioPlanProposalSchemaV2])assert(!kinds(schema).includes('continue_recording'));
 const f=fixture(),p=plan();assert.deepEqual(validateAudioPlan(p,{admission:f.admission,audioContext:f.audioContext}),p);
 for(const version of [1,2]){const prior=structuredClone(p);prior.schemaVersion=version;if(version===1)delete prior.steps[0].generationPurpose;assert.throws(()=>validateAudioPlan(prior),/Unsupported audio Plan operation/);}
});
test('continuation retains a real saved source and rejects forged notes, transforms and arbitrary placement',()=>{
 for(const [field,value] of [['targetAbc','invented ABC'],['targetTempoBpm',120],['pitchSemitones',0],['timelineStartSeconds',0],['durationSeconds',null],['durationSeconds',0],['durationSeconds',-1],['durationSeconds',Infinity],['contextReferenceId','not-an-id']]){
  const p=plan();p.steps[0].operation[field]=value;assert.throws(()=>validateAudioPlan(p),field);
 }
 const p=plan();p.steps[0].source={kind:'none',assetId:null,regionId:null,stepId:null};p.steps[0].operation.sourceAssetId=null;p.steps[0].operation.sourceRegionId=null;assert.throws(()=>validateAudioPlan(p),/real saved audio/);
 const q=plan();q.steps[0].generationPurpose='instrument_source';assert.throws(()=>validateAudioPlan(q),/Only a generation step/);
});
test('extension duration is positive new duration without inheriting text-only 300-second cap',()=>{
 for(const seconds of [.04,301,900]){const p=plan();p.steps[0].operation.durationSeconds=seconds;assert.equal(validateAudioPlan(p).steps[0].operation.durationSeconds,seconds);}
 const p=plan();p.steps[0].operation={...raw(),kind:'generate_recording',durationSeconds:301,sourceAssetId:null,sourceRegionId:null,timelineStartSeconds:0};p.steps[0].source={kind:'none',assetId:null,regionId:null,stepId:null};p.steps[0].generationPurpose='musical_candidate';assert.throws(()=>validateAudioPlan(p),/numeric audio direction/);
});
test('deferred predecessor continuation resolves only real saved outputs and retains original owner scope',()=>{
 const p=plan(),first={...step(),id:'source',source:{kind:'none',assetId:null,regionId:null,stepId:null},operation:{...raw(),kind:'generate_recording',sourceAssetId:null,sourceRegionId:null,timelineStartSeconds:0},generationPurpose:'musical_candidate'};
 p.steps.unshift(first);p.steps[1].dependsOn=['source'];p.steps[1].source={kind:'step_output',assetId:null,regionId:null,stepId:'source'};p.steps[1].operation.sourceAssetId=null;p.steps[1].operation.sourceRegionId=null;
 assert.deepEqual(validateAudioPlan(p),p);assert.equal(deriveGeneratedSourceContract({plan:p,step:first}),null);
 const child=buildAudioPlanChildRequest({step:p.steps[1],request:fixture().record.immutable.request,source:{assetId,regionId},songId:id('song'),baseRevisionId:id('latest'),childId:id('child')});
 assert.deepEqual(child.context,{kind:'audio_region',id:regionId});assert.equal(child.message,'Continue this recording');assert.equal(child.baseRevisionId,id('latest'));
 p.steps[1].operation.targetAbc='fabricated predecessor';assert.throws(()=>validateAudioPlan(p),/fabricated asset, transcription, reference or notes/);
});
test('saved canonical Plan state round-trips continuation without a new acceptance gate',()=>{
 const f=fixture(),p=plan(),state=createPlanAudioState({action:{id:f.admission.authority.actionId,songId:f.admission.authority.songId},admission:f.admission,plan:p});
 assert.deepEqual(validatePlanAudioSteps(JSON.parse(JSON.stringify(state))),state);assert.equal(state.stepStates[0].acceptance,null);
 const paused=plan();paused.steps[0].pauseAfter=true;assert.throws(()=>validateAudioPlan(paused,{admission:f.admission}),/cannot invent a manual audition gate/);
});
test('fresh planning requests are V6 while retained V1, V2 and V3 requests remain exact in every attempt state',()=>{
 const {record}=fixture(),fresh=audioPlanPlanningRequest(record);assert.deepEqual(fresh.responseSchema.properties.schemaVersion.enum,[6]);assert.match(fresh.instructions,/schemaVersion 6/);assert.match(audioPlanPlanningInstructions,/NEW extension duration/);
 for(const [schema,instructions] of [[audioPlanProposalSchemaV1,audioPlanPlanningInstructionsV1],[audioPlanProposalSchemaV2,`${audioPlanPlanningInstructionsV2} ${generatedSourceStyleBudgetInstructionsV2}`],[audioPlanProposalSchemaV3,`${audioPlanPlanningInstructionsV3} ${generatedSourceStyleBudgetInstructionsV2}`]])for(const status of ['completed','armed','dispatched','outcome_unknown']){
  const retained={instructions,schema,input:fresh.input,outputBudgetProfile:'audio-plan-planning-v2'},copy=structuredClone(record);copy.attempts.planning={status,request:retained,requestSha256:hash(retained)};
  const result=audioPlanPlanningRequest(copy);assert.deepEqual(result.responseSchema,schema);assert.equal(result.instructions,instructions);assert.deepEqual(result.input,retained.input);
 }
 assert.throws(()=>assertAudioPlanResponseVersion({...plan(),schemaVersion:2},{schema:audioPlanProposalSchema}),/version differs/);
});
test('the pre-existing explicit V1 correction remains the exact V2 contract, never an implicit continuation upgrade',()=>{
 const result=correctedAudioPlanPlanningContract({schema:audioPlanProposalSchemaV1,instructions:audioPlanPlanningInstructionsV1});
 assert.deepEqual(result,{schema:audioPlanProposalSchemaV2,instructions:audioPlanPlanningInstructionsV2});
 assert.equal(correctedAudioPlanPlanningContract({schema:audioPlanProposalSchemaV2,instructions:audioPlanPlanningInstructionsV2}),null);
});
