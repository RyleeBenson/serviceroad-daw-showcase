import { readFileSync } from 'node:fs';
import { compositionLegacyUnitResponseSchema } from '../src/composition-legacy-response-schema.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assembleCompositionV3, validateCompositionUnitV3 } from '../src/composition-v3.mjs';
import { buildCompositionPlanConformanceRequest, SEMANTIC_PROMPT_V3_DECODING_INSTRUCTIONS } from '../src/composition-plan-conformance.mjs';
import { decodeApprovedPlanPrompt, encodeApprovedPlanPrompt } from '../src/approved-plan-prompt-encoding.mjs';
import { compositionUnitResponseSchema } from '../src/composition-response-schema.mjs';
import { buildCompositionContinuationSeed } from '../src/composition-continuation-source.mjs';
import {
  buildCompositionContinuationRecoveryCandidate,
  buildCompositionContinuationRecoveryProposal,
  buildCompositionContinuationRecoveryAttachment
} from '../src/composition-continuation-recovery.mjs';
import {
  buildCompositionSemanticRepairRequest,
  validateCompositionSemanticRepairHistory,
  validateCompositionSemanticRepairResponse
} from '../src/composition-semantic-repair.mjs';
import {
  buildCompositionUnitRecoveryCandidate,
  buildCompositionUnitRecoveryProposal
} from '../src/composition-unit-recovery.mjs';
import { referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat = (n,d=1) => ({ n, d });
const clone = value => structuredClone(value);
const hash = value => sha256Hex(stableJson(value));
const uuid = () => randomUUID();

function planDocument() {
  return { schemaVersion:1,title:'Semantic repair test',notes:'Preserve the two-section arrangement.',sectionDefinitions:[],sectionInstances:[],musicalPlan:{
    schemaVersion:1,style:'Instrumental rock',brief:'Open with C and resolve the ending to C.',vocalTreatment:'Instrumental.',durationSeconds:2,
    parts:[{id:'guitar',name:'Guitar',role:'Play a clear two-note phrase.',kind:'pitched',required:true}],
    occurrences:[
      {id:'intro',name:'Intro',startBeat:beat(0),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Establish C.',transitionIntent:'Carry the phrase into the ending.'},
      {id:'ending',name:'Ending',startBeat:beat(2),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Resolve to C.',transitionIntent:'Finish the arrangement.'}
    ],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],
    ending:{occurrenceId:'ending',intent:'End on a held C.'},openChoices:[]
  }};
}

function makeUnits({runId,revisionId,plan,planSha256,endingMidi=64}={}) {
  const raw=[
    {schemaVersion:1,runId,planRevisionId:revisionId,planSha256,occurrenceId:'intro',
      voices:[{id:'intro:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'intro:entry',partId:'guitar',voiceId:'intro:guitar',startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60},
        {id:'intro:end',partId:'guitar',voiceId:'intro:guitar',startBeat:beat(1),durationBeats:beat(1),kind:'note',midi:62}],harmony:[],motifs:[],grooveMap:[],
      transition:{fromOccurrenceId:'intro',toOccurrenceId:'ending',intent:plan.musicalPlan.occurrences[0].transitionIntent,eventIds:['intro:end','ending:entry']}},
    {schemaVersion:1,runId,planRevisionId:revisionId,planSha256,occurrenceId:'ending',
      voices:[{id:'ending:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'ending:entry',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:endingMidi}],harmony:[],motifs:[],grooveMap:[],
      ending:{occurrenceId:'ending',intent:plan.musicalPlan.ending.intent,eventIds:['ending:entry']}}
  ];
  return raw.map(unit=>validateCompositionUnitV3(unit,{planDocument:plan,planRevisionId:revisionId,planSha256,runId,occurrenceId:unit.occurrenceId}));
}

function negativeReport(run,composition) {
  const request=buildCompositionPlanConformanceRequest({planDocument:run.state.planDocument,composition});
  const assessment={status:'review_required',requirementAssessments:request.requirements.map(item=>({
    requirementId:item.requirementId,status:'uncertain',eventIds:[],reason:'The exact Plan commitment needs a clearer written realization.'
  })),issues:['The full score needs one or more approved musical commitments corrected.']};
  return {contractVersion:1,status:'review_required',planSha256:run.state.planSha256,compositionSha256:hash(composition),
    evidenceSha256:'a'.repeat(64),requirements:request.requirements,assessment,
    failedOccurrenceIds:run.state.planDocument.musicalPlan.occurrences.map(item=>item.id),providerAttemptId:uuid()};
}

function directFixture({endingMidi=64,attemptCount=1}={}) {
  const id=uuid(),songId=uuid(),reviewId=uuid(),revisionId=uuid(),plan=planDocument(),planSha256=hash(plan),references=[],referenceSha=referenceSetHash(references);
  const units=makeUnits({runId:id,revisionId,plan,planSha256,endingMidi});
  const composition=assembleCompositionV3({planDocument:plan,planRevisionId:revisionId,planSha256,runId:id,planReviewId:reviewId,
    referenceSetSha256:referenceSha,units,title:'Semantic repair test',reviewState:'review_required'});
  const state={schemaVersion:1,requiresPlanConformance:true,baseRevisionId:revisionId,planSha256,referenceSetSha256:referenceSha,
    planDocument:plan,references,compositionTitle:composition.title,palette:{motifs:[],harmonicVocabulary:['C'],partVocabulary:[],developmentStrategy:'Keep it direct.'},
    units,attempts:[],composition,compositionSha256:hash(composition),failure:null};
  state.attempts=units.flatMap(unit=>Array.from({length:unit.occurrenceId==='ending'?attemptCount:1},(_,index)=>({
    id:uuid(),stage:`occurrence:${unit.occurrenceId}`,attempt:index,status:'completed',outputSha256:hash(unit)
  })));
  const run={id,songId,reviewId,status:'review_required',state};
  state.planConformance=negativeReport(run,composition);
  return run;
}

function continuationFixture({sourceEndingAttempts=1}={}) {
  const songId=uuid(),sourceRunId=uuid(),sourceReviewId=uuid(),sourceRevisionId=uuid(),sourceProposalId=uuid();
  const runId=uuid(),reviewId=uuid(),revisionId=uuid();
  const sourcePlan=planDocument(),sourcePlanSha=hash(sourcePlan),references=[],refsSha=referenceSetHash(references);
  const sourceUnits=makeUnits({runId:sourceRunId,revisionId:sourceRevisionId,plan:sourcePlan,planSha256:sourcePlanSha});
  const sourceComposition=assembleCompositionV3({planDocument:sourcePlan,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha,runId:sourceRunId,
    planReviewId:sourceReviewId,referenceSetSha256:refsSha,units:sourceUnits,title:'Imported score'});
  const attempts=sourceUnits.flatMap(unit=>Array.from({length:unit.occurrenceId==='ending'?sourceEndingAttempts:1},(_,index)=>({
    id:uuid(),stage:`occurrence:${unit.occurrenceId}`,attempt:index,status:'completed',outputSha256:hash(unit)
  })));
  const sourceRun={id:sourceRunId,songId,reviewId:sourceReviewId,proposalId:sourceProposalId,status:'completed',state:{
    baseRevisionId:sourceRevisionId,planSha256:sourcePlanSha,planDocument:clone(sourcePlan),references,referenceSetSha256:refsSha,
    palette:{motifs:[],harmonicVocabulary:['C'],partVocabulary:[],developmentStrategy:'Keep it direct.'},units:clone(sourceUnits),attempts,
    composition:sourceComposition,compositionSha256:hash(sourceComposition),requiresPlanConformance:false
  }};
  const sourceProposal={id:sourceProposalId,songId,baseRevisionId:sourceRevisionId,status:'stale',appliedRevisionId:null,
    operations:[{type:'compose_reviewed_plan',runId:sourceRunId,reviewId:sourceReviewId,planSha256:sourcePlanSha,referenceSetSha256:refsSha,
      composition:clone(sourceComposition),compositionSha256:hash(sourceComposition)}],beforeDocument:clone(sourcePlan),
    afterDocument:{...clone(sourcePlan),schemaVersion:2,composition:clone(sourceComposition)}};
  const targetPlan=clone(sourcePlan);targetPlan.musicalPlan.style='Post-metal';targetPlan.musicalPlan.brief='Keep the opening and correct the ending to C.';
  targetPlan.musicalPlan.parts[0].role='Keep the guitar phrase clear.';targetPlan.musicalPlan.occurrences[1].harmonicIntent='Resolve to a clear C.';
  targetPlan.musicalPlan.ending.intent='End on a held C chord.';
  const planSha=hash(targetPlan);
  const seed=buildCompositionContinuationSeed({sourceRun,sourceProposal,newRunId:runId,planDocument:targetPlan,planRevisionId:revisionId,
    planSha256:planSha,planReviewId:reviewId,referenceSetSha256:refsSha,references});
  const composition=assembleCompositionV3({planDocument:targetPlan,planRevisionId:revisionId,planSha256:planSha,runId,planReviewId:reviewId,
    referenceSetSha256:refsSha,units:seed.units,title:sourceComposition.title,reviewState:'review_required'});
  const run={id:runId,songId,reviewId,status:'review_required',state:{schemaVersion:1,requiresPlanConformance:true,
    baseRevisionId:revisionId,planSha256:planSha,referenceSetSha256:refsSha,planDocument:targetPlan,references,compositionTitle:composition.title,
    seedSource:seed.seedSource,seededUnits:clone(seed.units),seededPalette:clone(seed.palette),palette:clone(seed.palette),units:clone(seed.units),attempts:[],
    composition,compositionSha256:hash(composition),failure:null}};
  run.state.planConformance=negativeReport(run,composition);
  return {run,sourceRuns:[{sourceRun,sourceProposal,sourceAppliedPlan:null}],sourceRun,sourceProposal};
}

function evidenceFor(repairRequest,unit) {
  const text=JSON.stringify(unit);
  return {httpStatus:200,status:'completed',responseId:uuid(),completedAt:new Date().toISOString(),requestedModel:'gpt-6-luna',
    model:'gpt-6-luna-2026-09-22',resolvedModel:'gpt-6-luna-2026-09-22',deployment:'serviceroad-coproducer-luna',
    reasoningEffort:'max',maxOutputTokens:128000,responseStream:true,requestSha256:repairRequest.providerRequestSha256,
    input:clone(repairRequest.input),instructions:repairRequest.instructions,
    responseFormat:{type:'json_schema',name:'phase_a_music',schema:clone(repairRequest.schema),strict:true},
    output:[{type:'message',status:'completed',content:[{type:'output_text',text}]}]};
}

function addProviderAttempt(run,repairRequest,unit,evidence,{status='completed',validationFailed=false}={}) {
  const attempt={id:uuid(),stage:repairRequest.stage,attempt:0,status,outputSha256:hash(unit),
    evidenceSummary:{requestSha256:repairRequest.providerRequestSha256,providerOutputSha256:hash(evidence.output)},
    ...(validationFailed?{validationFailed:true}:{})};
  run.state.attempts.push(attempt);
  return attempt;
}

function proposeRepair(run,sourceRuns=[]) {
  const request=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending',sourceRuns});
  assert.ok(request);assert.equal(request.stage,`semantic_repair:${run.state.compositionSha256}:ending`);
  run.state.semanticRepairIntents=[clone(request.intent)];
  return request;
}

function providerPayloadForIntent(intent) {
  return {model:'serviceroad-coproducer-luna',instructions:`${intent.instructions}\nReturn one JSON object only.`,
    input:[{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(intent.input)}`}]}],
    reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream:true,
    text:{format:{type:'json_schema',name:'phase_a_music',schema:intent.schema,strict:true}}};
}

function repinIntent(intent) {
  intent.requestSha256=hash(providerPayloadForIntent(intent));
  delete intent.intentSha256;
  intent.intentSha256=hash(intent);
  return intent;
}

function asHistoricalPromptV2(intent, planDocument) {
  const input=clone(intent.input);
  delete input.unitCanonicalization;
  const planEncoding=encodeApprovedPlanPrompt({planDocument,score:input.wholeScore,
    eventEncoding:input.wholeScoreEncoding,encodingVersion:1});
  input.approvedPlan=planEncoding.approvedPlan;
  if(planEncoding.approvedPlanEncoding.replacements.length) {
    input.approvedPlanEncoding=planEncoding.approvedPlanEncoding;
  } else delete input.approvedPlanEncoding;
  input.promptEncodingVersion=2;
  intent.instructions=intent.instructions.replace(`\n${SEMANTIC_PROMPT_V3_DECODING_INSTRUCTIONS}`,'');
  intent.input=input;
  return repinIntent(intent);
}

test('request is pinned to one exact failed score with the full event proof, target, neighbors, locks, and relevant assessment',()=>{
  const run=directFixture(),request=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(request);assert.equal(request.dispatchAllowed,true);assert.equal(request.recoveryOnly,false);
  assert.equal(request.input.sourceCompositionSha256,run.state.compositionSha256);
  assert.equal(request.input.sourcePlanConformanceSha256,hash(run.state.planConformance));
  assert.deepEqual(request.intent.baselineUnits,run.state.units);
  assert.equal(request.input.target.occurrenceId,'ending');
  assert.equal(request.input.target.previousUnit.occurrenceId,'intro');
  assert.equal(request.input.target.previousOccurrence.id,'intro');
  assert.equal(request.input.failedRequirements.length,run.state.planConformance.requirements.filter(item=>item.occurrenceIds.includes('ending')).length);
  assert.equal(request.input.wholeScoreEncoding.eventCount,run.state.composition.events.length);
  assert.equal(request.input.promptEncodingVersion,3,'new semantic repair requests use prompt v3');
  assert.deepEqual(request.input.unitCanonicalization,{interiorRestsVersion:1},'new requests seal the supported normalization contract');
  assert.ok(request.input.wholeScore.eventTable||request.input.wholeScore.events,'the score representation retains all events');
  assert.deepEqual(request.input.exactSourceLocks.referenceUses,run.state.planDocument.musicalPlan.referenceUses);
  assert.ok(request.instructions.includes('one section'));
  assert.ok(request.instructions.includes('Do not add per-event lyric'));
  assert.ok(request.instructions.includes('exact_event_table_v1'));
  assert.ok(request.instructions.includes('score_event_records_v2'));
  assert.ok(request.instructions.includes('wholeScore.eventTable'));
  assert.ok(request.instructions.includes('This reconstructed Plan score is historical context only'));
});

test('a persisted legacy v1 semantic intent still rebuilds and reuses its original full-unit request',()=>{
  const run=directFixture(),prepared=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'}),intent=clone(prepared.intent);
  const input=clone(intent.input);
  delete input.promptEncodingVersion;
  delete input.unitCanonicalization;
  intent.instructions=intent.instructions.replace(`\n${SEMANTIC_PROMPT_V3_DECODING_INSTRUCTIONS}`,'');
  input.target.baselineUnit=clone(run.state.units[1]);
  input.target.previousUnit=clone(run.state.units[0]);
  input.target.nextUnit=null;
  intent.input=input;
  intent.schema=compositionUnitResponseSchema({runId:run.id,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,occurrenceId:'ending',plan:run.state.planDocument.musicalPlan,includeVelocity:false});
  const payload={model:'serviceroad-coproducer-luna',instructions:`${intent.instructions}\nReturn one JSON object only.`,
    input:[{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(input)}`}]}],
    reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream:true,
    text:{format:{type:'json_schema',name:'phase_a_music',schema:intent.schema,strict:true}}};
  intent.requestSha256=hash(payload);
  delete intent.intentSha256;
  intent.intentSha256=hash(intent);
  run.state.semanticRepairIntents=[intent];
  const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(recovered);
  assert.equal(recovered.recoveryOnly,false);
  assert.equal(recovered.input.promptEncodingVersion,undefined);
  assert.deepEqual(recovered.input,input,'the legacy v1 input is reconstructed exactly');
  assert.equal(recovered.providerRequestSha256,intent.requestSha256,'the legacy v1 request SHA is preserved');
  assert.equal(recovered.intent.instructions.includes('exact_event_table_v1'),false,'legacy v1 instructions remain unchanged');
  assert.deepEqual(recovered.input.target.baselineUnit,run.state.units[1]);
  assert.deepEqual(recovered.input.target.previousUnit,run.state.units[0]);
  const changed=clone(run.state.units[1]);changed.events[0].midi=65;
  const validated=validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit:changed,evidence:evidenceFor(recovered,changed)});
  assert.equal(validated.audit.providerRequestSha256,intent.requestSha256,
    'response validation rebuilds the historical v1 context before accepting the receipt');
});

test('a persisted v2 semantic intent without the velocity field reuses its exact historical request',()=>{
  const run=directFixture(),prepared=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'}),intent=clone(prepared.intent);
  asHistoricalPromptV2(intent,run.state.planDocument);
  const legacySchema=compositionUnitResponseSchema({runId:run.id,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,occurrenceId:'ending',plan:run.state.planDocument.musicalPlan,includeVelocity:false});
  assert.ok(prepared.schema.properties.events.items.anyOf.some(branch=>Object.hasOwn(branch.properties,'velocity')),
    'new semantic intents use the current velocity-aware schema');
  intent.schema=legacySchema;
  repinIntent(intent);
  run.state.semanticRepairIntents=[intent];

  const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(recovered);
  assert.equal(recovered.recoveryOnly,false);
  assert.deepEqual(recovered.schema,legacySchema);
  assert.equal(recovered.providerRequestSha256,intent.requestSha256);
  assert.equal(recovered.input.promptEncodingVersion,2);
  assert.equal(recovered.intent.instructions.includes('exact_event_table_v1'),false,'historical v2 instructions remain unchanged');
  assert.deepEqual(recovered.input,intent.input,'the original v2 request input is reconstructed byte for byte');
  assert.equal(recovered.providerRequestSha256,intent.requestSha256,'the original provider request hash is retained');
  const changed=clone(run.state.units[1]);changed.events[0].midi=65;
  const validated=validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit:changed,evidence:evidenceFor(recovered,changed)});
  assert.equal(validated.audit.providerRequestSha256,intent.requestSha256,
    'response validation independently rebuilds the historical v2 request');

  const forged=clone(intent);
  forged.schema.properties.events.items.anyOf[0].properties.unapprovedField={type:'string'};
  repinIntent(forged);
  const forgedRun=clone(run);forgedRun.state.semanticRepairIntents=[forged];
  assert.throws(()=>buildCompositionSemanticRepairRequest({run:forgedRun,occurrenceId:'ending'}),
    /neither the exact supported legacy nor current contract/,
    'an intent hash cannot authorize an arbitrary stored schema');
});

test('new v3 semantic intent reversibly compacts an existing composition embedded in the approved Plan',()=>{
  const run=directFixture(),planDocument=clone(run.state.planDocument);
  planDocument.composition=clone(run.state.composition);
  const planSha256=hash(planDocument);
  run.state.planDocument=planDocument;
  run.state.planSha256=planSha256;
  run.state.units=run.state.units.map(unit=>validateCompositionUnitV3({...unit,planSha256},{planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256,runId:run.id,occurrenceId:unit.occurrenceId}));
  run.state.composition=assembleCompositionV3({planDocument,planRevisionId:run.state.baseRevisionId,planSha256,runId:run.id,
    planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,units:run.state.units,title:run.state.compositionTitle,
    reviewState:'review_required'});
  run.state.compositionSha256=hash(run.state.composition);
  run.state.planConformance=negativeReport(run,run.state.composition);
  run.state.planConformance.promptEncodingVersion=3;

  const request=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(request);
  assert.equal(request.intent.input.promptEncodingVersion,3);
  assert.equal(request.intent.input.approvedPlanEncoding.schemaVersion,2);
  assert.ok(request.intent.input.approvedPlanEncoding.replacements.some(item=>item.path.join('/')==='composition/events'));
  assert.ok(request.intent.input.approvedPlan.composition.events.$serviceRoadApprovedPlanScoreRef);
  assert.ok(request.intent.instructions.includes('Resolve approvedPlanEncoding'));
  assert.ok(request.intent.instructions.includes('exact_event_table_v1'));
  assert.ok(request.intent.instructions.includes('score_event_records_v2'));
  assert.ok(request.intent.instructions.includes('Preserve order and duplicates'));
  assert.ok(request.intent.instructions.includes('wholeScore.eventTable'));
  assert.equal(request.intent.instructions.includes('composition.eventTable'),false);
  const decoded=decodeApprovedPlanPrompt({approvedPlan:request.intent.input.approvedPlan,
    approvedPlanEncoding:request.intent.input.approvedPlanEncoding,score:request.intent.input.wholeScore,
    eventEncoding:request.intent.input.wholeScoreEncoding});
  assert.deepEqual(decoded,planDocument);

  const mismatched=clone(request.intent);
  mismatched.input.promptEncodingVersion=2;
  repinIntent(mismatched);
  const mismatchedRun=clone(run);mismatchedRun.state.semanticRepairIntents=[mismatched];
  assert.throws(()=>buildCompositionSemanticRepairRequest({run:mismatchedRun,occurrenceId:'ending'}),
    /prompt and approved Plan encodings use incompatible versions/);

  const legacy=asHistoricalPromptV2(clone(request.intent),planDocument);
  assert.equal(legacy.input.promptEncodingVersion,2);
  assert.equal(legacy.input.approvedPlanEncoding.schemaVersion,1);
  run.state.semanticRepairIntents=[legacy];
  const recoveredLegacy=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(recoveredLegacy);
  assert.deepEqual(recoveredLegacy.input,legacy.input,'the old v2 unit codec and v1 Plan codec remain unchanged');
  assert.equal(recoveredLegacy.providerRequestSha256,legacy.requestSha256);

  run.state.semanticRepairIntents=[clone(request.intent)];
  const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(recovered);
  assert.deepEqual(recovered.input,request.input);
  const changed=clone(run.state.units[1]);changed.events[0].midi=65;
  const validated=validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit:changed,evidence:evidenceFor(recovered,changed)});
  assert.equal(validated.audit.providerRequestSha256,request.providerRequestSha256,
    'response validation rebuilds the v3 unit and Plan encodings before accepting the receipt');
});

test('automatic repair consumes only the remaining one-of-two dispatch budget; not_dispatched does not count',()=>{
  const exhausted=directFixture({attemptCount:2});
  assert.equal(buildCompositionSemanticRepairRequest({run:exhausted,occurrenceId:'ending'}),null);
  const manual=directFixture();manual.state.unitRecoveryDecisions=[{status:'kept',source:{occurrenceId:'ending'}}];
  assert.equal(buildCompositionSemanticRepairRequest({run:manual,occurrenceId:'ending'}),null);
  const eligible=directFixture();eligible.state.attempts.push({id:uuid(),stage:'occurrence:ending',attempt:1,status:'not_dispatched'});
  const request=buildCompositionSemanticRepairRequest({run:eligible,occurrenceId:'ending'});
  assert.ok(request);assert.equal(request.intent.dispatchCountBefore,1);
  eligible.state.semanticRepairIntents=[clone(request.intent)];
  eligible.state.attempts.push({id:uuid(),stage:request.stage,attempt:0,status:'started'});
  const recovery=buildCompositionSemanticRepairRequest({run:eligible,occurrenceId:'ending'});
  assert.ok(recovery);assert.equal(recovery.dispatchAllowed,false);assert.equal(recovery.recoveryOnly,true);
  assert.equal(recovery.providerRequestSha256,request.providerRequestSha256);
});

test('authenticated imported source lineage counts prior calls and rejects tampered source proof',()=>{
  const one=continuationFixture({sourceEndingAttempts:1});
  const request=buildCompositionSemanticRepairRequest({run:one.run,occurrenceId:'ending',sourceRuns:one.sourceRuns});
  assert.ok(request);assert.equal(request.intent.dispatchCountBefore,1);
  const two=continuationFixture({sourceEndingAttempts:2});
  assert.equal(buildCompositionSemanticRepairRequest({run:two.run,occurrenceId:'ending',sourceRuns:two.sourceRuns}),null);
  const forged=continuationFixture({sourceEndingAttempts:1});
  forged.sourceRuns[0].sourceRun.state.compositionSha256='0'.repeat(64);
  assert.throws(()=>buildCompositionSemanticRepairRequest({run:forged.run,occurrenceId:'ending',sourceRuns:forged.sourceRuns}),
    error=>error.code==='composition_semantic_repair_source_invalid');
});

test('response is authenticated, independently normalized, merged only at target, and whole-score source locks stay valid',()=>{
  const run=directFixture(),request=proposeRepair(run),baselineNeighbor=clone(run.state.units[0]);
  const raw=clone(run.state.units[1]);raw.events[0].midi=60;
  const result=validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence:evidenceFor(request,raw)});
  assert.equal(result.correctedUnit.events[0].midi,60);
  assert.deepEqual(result.correctedUnits[0],baselineNeighbor);
  assert.equal(result.compositionSha256,hash(result.composition));
  assert.deepEqual(result.composition.provenance.approvedPlanDocument,run.state.planDocument);
  run.state.semanticRepairs=[clone(result.audit)];
  run.state.units=clone(result.correctedUnits);run.state.composition=clone(result.composition);run.state.compositionSha256=result.compositionSha256;
  const history=validateCompositionSemanticRepairHistory({run});
  assert.deepEqual(history.units,result.correctedUnits);
  assert.equal(history.compositionSha256,result.compositionSha256);
});

test('new semantic repair intents add only exact interior rests and replay the provider-linked canonicalization audit',()=>{
  const run=directFixture(),request=proposeRepair(run);
  const raw=clone(run.state.units[1]);
  raw.events=[
    {...raw.events[0],durationBeats:beat(1),midi:60},
    {id:'ending:phrase-end',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(3,2),durationBeats:beat(1,2),kind:'note',midi:62}
  ];
  const evidence=evidenceFor(request,raw),attempt=addProviderAttempt(run,request,raw,evidence),before=clone(raw);
  const result=validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence});

  assert.deepEqual(raw,before,'the provider-owned unit is never mutated');
  assert.equal(result.correctedUnit.events.length,3);
  assert.deepEqual(result.correctedUnit.events.slice(0,2).map(({occurrenceId,...event})=>event),
    raw.events.map(({occurrenceId,...event})=>event));
  assert.deepEqual(result.correctedUnit.events[2],{
    id:result.correctedUnit.events[2].id,partId:'guitar',voiceId:'ending:guitar',occurrenceId:'ending',
    startBeat:beat(1),durationBeats:beat(1,2),kind:'rest'
  });
  const canonicalization=result.audit.unitCanonicalization;
  assert.deepEqual(canonicalization.insertedRests,[{
    id:result.correctedUnit.events[2].id,partId:'guitar',voiceId:'ending:guitar',
    startBeat:beat(1),durationBeats:beat(1,2)
  }]);
  assert.equal(canonicalization.version,1);
  assert.equal(canonicalization.providerAttemptId,attempt.id);
  assert.equal(canonicalization.providerRequestSha256,request.providerRequestSha256);
  assert.equal(canonicalization.providerOutputSha256,hash(evidence.output));
  assert.equal(canonicalization.providerEvidenceSha256,hash(evidence));
  assert.equal(canonicalization.outputTextSha256,sha256Hex(evidence.output[0].content[0].text));
  assert.equal(canonicalization.providerParsedUnitSha256,hash(raw));
  assert.deepEqual(canonicalization.providerParsedUnit,raw);

  run.state.semanticRepairs=[clone(result.audit)];
  run.state.units=clone(result.correctedUnits);run.state.composition=clone(result.composition);run.state.compositionSha256=result.compositionSha256;
  const replay=validateCompositionSemanticRepairHistory({run});
  assert.deepEqual(replay.units,result.correctedUnits);
  assert.equal(replay.compositionSha256,result.compositionSha256);
});

test('semantic repair history rejects changed rest decisions or provider data and never reinterprets validation_failed attempts',()=>{
  const run=directFixture(),request=proposeRepair(run),raw=clone(run.state.units[1]);
  raw.events=[{...raw.events[0],durationBeats:beat(1)},
    {id:'ending:phrase-end',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(3,2),durationBeats:beat(1,2),kind:'note',midi:62}];
  const evidence=evidenceFor(request,raw);
  addProviderAttempt(run,request,raw,evidence);
  const result=validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence});
  const seed={...clone(run),state:{...clone(run.state),semanticRepairs:[clone(result.audit)],units:clone(result.correctedUnits),
    composition:clone(result.composition),compositionSha256:result.compositionSha256}};

  const changedRest=clone(seed);changedRest.state.semanticRepairs[0].unitCanonicalization.insertedRests[0].startBeat=beat(5,4);
  changedRest.state.semanticRepairs[0].auditSha256=hash(Object.fromEntries(Object.entries(changedRest.state.semanticRepairs[0]).filter(([key])=>key!=='auditSha256')));
  assert.throws(()=>validateCompositionSemanticRepairHistory({run:changedRest}),error=>error.code==='composition_semantic_repair_history_invalid');

  const changedProviderUnit=clone(seed);changedProviderUnit.state.semanticRepairs[0].unitCanonicalization.providerParsedUnit.events[0].midi=63;
  changedProviderUnit.state.semanticRepairs[0].auditSha256=hash(Object.fromEntries(Object.entries(changedProviderUnit.state.semanticRepairs[0]).filter(([key])=>key!=='auditSha256')));
  assert.throws(()=>validateCompositionSemanticRepairHistory({run:changedProviderUnit}),error=>error.code==='composition_semantic_repair_history_invalid');

  const rejected=directFixture(),rejectedRequest=proposeRepair(rejected),rejectedRaw=clone(rejected.state.units[1]);
  rejectedRaw.events[0].midi=62;
  const rejectedEvidence=evidenceFor(rejectedRequest,rejectedRaw);
  addProviderAttempt(rejected,rejectedRequest,rejectedRaw,rejectedEvidence,{status:'failed',validationFailed:true});
  assert.throws(()=>validateCompositionSemanticRepairResponse({run:rejected,repairRequest:rejectedRequest,unit:rejectedRaw,evidence:rejectedEvidence}),
    error=>error.code==='composition_semantic_repair_evidence_invalid');
});

test('a historical v3 intent without the marker keeps its original behavior, and unknown marker versions reject',()=>{
  const run=directFixture(),prepared=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  const legacy=clone(prepared.intent);
  delete legacy.input.unitCanonicalization;
  repinIntent(legacy);
  run.state.semanticRepairIntents=[legacy];
  const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(recovered);
  assert.equal(recovered.input.promptEncodingVersion,3);
  assert.equal(Object.hasOwn(recovered.input,'unitCanonicalization'),false);
  assert.deepEqual(recovered.input,legacy.input,'the historical v3 request is rebuilt without new canonicalization fields');

  const raw=clone(run.state.units[1]);
  raw.events=[{...raw.events[0],durationBeats:beat(1)},
    {id:'ending:phrase-end',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(3,2),durationBeats:beat(1,2),kind:'note',midi:62}];
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit:raw,evidence:evidenceFor(recovered,raw)}),
    error=>error.code==='composition_semantic_repair_invalid_unit');

  const unsupported=clone(legacy);
  unsupported.input.unitCanonicalization={interiorRestsVersion:2};
  repinIntent(unsupported);
  run.state.semanticRepairIntents=[unsupported];
  assert.throws(()=>buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'}),
    error=>error.code==='composition_semantic_repair_history_invalid');
});

test('invalid source evidence, no-op units, invalid units, and changed neighboring music fail closed',()=>{
  const run=directFixture(),request=proposeRepair(run),raw=clone(run.state.units[1]);raw.events[0].midi=60;
  const badEvidence=evidenceFor(request,raw);badEvidence.input.sourceCompositionSha256='f'.repeat(64);
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence:badEvidence}),
    error=>error.code==='composition_semantic_repair_evidence_invalid');
  const exact=clone(run.state.units[1]);
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:exact,evidence:evidenceFor(request,exact)}),
    error=>error.code==='composition_semantic_repair_unchanged');
  const malformed=clone(raw);malformed.events[0].midi=999;
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:malformed,evidence:evidenceFor(request,malformed)}),
    error=>error.code==='composition_semantic_repair_invalid_unit');
  const alteredNeighbor=clone(run.state.units[0]);alteredNeighbor.events[0].midi=65;
  const current=clone(run.state.units);current[0]=alteredNeighbor;
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence:evidenceFor(request,raw),currentUnits:current}),
    error=>error.code==='composition_semantic_repair_stale');
});

test('an authenticated non-object JSON completion is a local invalid unit, while mismatched output evidence is rejected globally',()=>{
  const run=directFixture(),request=proposeRepair(run);
  const malformed=[];
  const authentic=evidenceFor(request,malformed);
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:malformed,evidence:authentic}),
    error=>error.code==='composition_semantic_repair_invalid_unit');

  const forged=evidenceFor(request,malformed);
  forged.output[0].content[0].text=JSON.stringify({not: 'the parsed provider response'});
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:malformed,evidence:forged}),
    error=>error.code==='composition_semantic_repair_evidence_invalid');
});

test('a repair cannot alter an exact reviewed MIDI range even when the altered unit is structurally valid',()=>{
  const run=directFixture();
  const referenceId=uuid();
  const reference={id:referenceId,contentHash:'b'.repeat(64),kind:'midi',reviewState:'confirmed',
    imported:{events:[{id:'source:c',kind:'note',startQuarterNotes:beat(0),durationQuarterNotes:beat(1),midi:60,velocity:96}]}};
  run.state.references=[reference];
  run.state.referenceSetSha256=referenceSetHash(run.state.references);
  const plan=run.state.planDocument;
  plan.musicalPlan.referenceUses=[{referenceId,role:'Preserve the exact first note.',exact:true,placements:[{
    occurrenceId:'intro',partId:'guitar',sourceStartBeat:beat(0),sourceEndBeat:beat(1),startBeat:beat(0)
  }]}];
  run.state.planSha256=hash(plan);
  run.state.units=makeUnits({runId:run.id,revisionId:run.state.baseRevisionId,plan,planSha256:run.state.planSha256,endingMidi:64});
  run.state.attempts=run.state.units.flatMap(unit=>[{id:uuid(),stage:`occurrence:${unit.occurrenceId}`,attempt:0,status:'completed',outputSha256:hash(unit)}]);
  run.state.composition=assembleCompositionV3({planDocument:plan,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,
    runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,units:run.state.units,title:'Semantic repair test',reviewState:'review_required'});
  run.state.compositionSha256=hash(run.state.composition);
  run.state.planConformance=negativeReport(run,run.state.composition);
  const request=buildCompositionSemanticRepairRequest({run,occurrenceId:'intro'});
  assert.ok(request);run.state.semanticRepairIntents=[clone(request.intent)];
  const changed=clone(run.state.units[0]);changed.events[0].midi=61;
  assert.throws(()=>validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:changed,evidence:evidenceFor(request,changed)}),
    error=>error.code==='composition_semantic_repair_invalid_unit');
});

test('completed repair history rejects a changed saved unit or audit body',()=>{
  const run=directFixture(),request=proposeRepair(run),raw=clone(run.state.units[1]);raw.events[0].midi=60;
  const result=validateCompositionSemanticRepairResponse({run,repairRequest:request,unit:raw,evidence:evidenceFor(request,raw)});
  run.state.semanticRepairs=[clone(result.audit)];run.state.units=clone(result.correctedUnits);run.state.composition=clone(result.composition);run.state.compositionSha256=result.compositionSha256;
  const changed=clone(run);changed.state.semanticRepairs[0].correctedUnit.events[0].midi=62;
  assert.throws(()=>validateCompositionSemanticRepairHistory({run:changed}),error=>error.code==='composition_semantic_repair_history_invalid');
  const altered=clone(run);altered.state.units[0].events[0].midi=67;
  assert.throws(()=>validateCompositionSemanticRepairHistory({run:altered}),error=>error.code==='composition_semantic_repair_history_invalid');
});

test('a kept manual correction from the completed semantic-repair receipt replays after automatic repair on restart',()=>{
  const run=directFixture();
  const repairRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.ok(repairRequest);
  run.state.semanticRepairIntents=[clone(repairRequest.intent)];
  const autoOutput=clone(run.state.units[1]);
  autoOutput.events[0].midi=62;
  const evidence=evidenceFor(repairRequest,autoOutput);
  const autoAttempt={id:uuid(),stage:repairRequest.stage,attempt:0,status:'completed',
    outputSha256:hash(autoOutput),evidenceSummary:{providerOutputSha256:hash(evidence.output)}};
  run.state.attempts.push(autoAttempt);
  const autoChecked=validateCompositionSemanticRepairResponse({run,repairRequest,unit:autoOutput,evidence});
  run.state.units=clone(autoChecked.correctedUnits);
  run.state.semanticRepairs=[clone(autoChecked.audit)];
  run.state.composition=clone(autoChecked.composition);
  run.state.compositionSha256=autoChecked.compositionSha256;
  run.state.planConformance=negativeReport(run,run.state.composition);

  const receipt={output:clone(autoOutput),evidence:clone(evidence)};
  assert.equal(autoAttempt.output,undefined,'successful provider output is compacted from the run state after its immutable receipt is saved');
  const candidate=buildCompositionUnitRecoveryCandidate({run,attemptId:autoAttempt.id,occurrenceId:'ending',receipt});
  assert.equal(candidate.source.mode,'semantic_conformance');
  assert.equal(candidate.source.providerSourceKind,'semantic_repair');
  assert.equal(candidate.source.semanticRepairIntentSha256,repairRequest.intent.intentSha256);
  assert.equal(candidate.source.semanticRepairAuditSha256,autoChecked.audit.auditSha256);
  assert.deepEqual(candidate.baselineUnit,run.state.units[1]);
  const manualUnit=clone(candidate.baselineUnit);
  manualUnit.events[0].midi=60;
  const decision=buildCompositionUnitRecoveryProposal({run,candidate,receipt,correctedUnit:manualUnit,
    reason:'Restore the held C ending after reviewing the automatic correction.'});
  decision.status='kept';
  run.state.unitRecoveryDecisions=[decision];
  run.state.units[1]=clone(decision.correctedUnit);
  run.state.unitRecoveryAttachments=[{
    decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId:'ending',targetUnitIndex:1,
    replacesExistingUnit:true,beforeUnitSha256:decision.source.beforeUnitSha256,
    sourceAttemptId:autoAttempt.id,parsedOutputSha256:decision.source.parsedOutputSha256,
    sourceAuditSha256:decision.source.sourceAuditSha256,correctedUnitSha256:decision.correctedUnitSha256,
    attachedAt:'2026-09-30T04:00:00.000Z'
  }];
  run.state.composition=assembleCompositionV3({planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,
    units:run.state.units,title:run.state.compositionTitle,reviewState:'review_required'});
  run.state.compositionSha256=hash(run.state.composition);
  // The latest saved negative review is intentionally still the pre-attachment report;
  // a resumed worker must replay the Keep before it asks Luna to review the changed full score.
  run.status='running';run.leaseToken='resume-lease';
  const manualRecoveryReceipts=[{attemptId:autoAttempt.id,receipt}];
  const replayed=validateCompositionSemanticRepairHistory({run,manualRecoveryReceipts});
  assert.deepEqual(replayed.units,run.state.units);
  assert.equal(replayed.compositionSha256,run.state.compositionSha256);
  assert.equal(run.state.attempts.filter(item=>item.stage===repairRequest.stage).length,1,
    'replaying a kept manual correction does not create another provider attempt');
  const restarted=clone(run);restarted.leaseToken='replacement-resume-lease';
  const afterRestart=validateCompositionSemanticRepairHistory({run:restarted,manualRecoveryReceipts});
  assert.deepEqual(afterRestart.units,run.state.units);
  assert.equal(afterRestart.compositionSha256,run.state.compositionSha256);
});

test('manual-after-auto replay rejects a changed retained receipt or attached correction hash',()=>{
  const run=directFixture();
  const repairRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  run.state.semanticRepairIntents=[clone(repairRequest.intent)];
  const autoOutput=clone(run.state.units[1]);autoOutput.events[0].midi=62;
  const evidence=evidenceFor(repairRequest,autoOutput);
  const attempt={id:uuid(),stage:repairRequest.stage,status:'completed',output:clone(autoOutput),outputSha256:hash(autoOutput),
    evidenceSummary:{providerOutputSha256:hash(evidence.output)}};
  run.state.attempts.push(attempt);
  const checked=validateCompositionSemanticRepairResponse({run,repairRequest,unit:autoOutput,evidence});
  run.state.units=clone(checked.correctedUnits);run.state.semanticRepairs=[clone(checked.audit)];
  run.state.composition=clone(checked.composition);run.state.compositionSha256=checked.compositionSha256;
  run.state.planConformance=negativeReport(run,run.state.composition);
  const receipt={output:clone(autoOutput),evidence:clone(evidence)};
  const candidate=buildCompositionUnitRecoveryCandidate({run,attemptId:attempt.id,occurrenceId:'ending',receipt});
  const manual=clone(candidate.baselineUnit);manual.events[0].midi=60;
  const decision=buildCompositionUnitRecoveryProposal({run,candidate,receipt,correctedUnit:manual,reason:'Review the repaired ending.'});
  decision.status='kept';run.state.unitRecoveryDecisions=[decision];run.state.units[1]=clone(decision.correctedUnit);
  run.state.unitRecoveryAttachments=[{decisionId:decision.id,proposalSha256:decision.proposalSha256,occurrenceId:'ending',
    targetUnitIndex:1,replacesExistingUnit:true,beforeUnitSha256:decision.source.beforeUnitSha256,sourceAttemptId:attempt.id,
    parsedOutputSha256:decision.source.parsedOutputSha256,sourceAuditSha256:decision.source.sourceAuditSha256,
    correctedUnitSha256:decision.correctedUnitSha256,attachedAt:'2026-09-30T04:00:00.000Z'}];
  run.state.composition=assembleCompositionV3({planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,
    units:run.state.units,title:run.state.compositionTitle,reviewState:'review_required'});
  run.state.compositionSha256=hash(run.state.composition);
  const receiptMap=[{attemptId:attempt.id,receipt}];
  const forgedReceipt=clone(receiptMap);forgedReceipt[0].receipt.output.events[0].midi=64;
  assert.throws(()=>validateCompositionSemanticRepairHistory({run,manualRecoveryReceipts:forgedReceipt}),
    error=>error.code==='composition_semantic_repair_history_invalid');
  const tampered=clone(run);tampered.state.unitRecoveryAttachments[0].correctedUnitSha256='f'.repeat(64);
  assert.throws(()=>validateCompositionSemanticRepairHistory({run:tampered,manualRecoveryReceipts:receiptMap}),
    error=>error.code==='composition_semantic_repair_history_invalid');
});

test('semantic history authenticates a pre-repair continuation Keep from its imported source bundle',()=>{
  const fixture=continuationFixture(),{run,sourceRun,sourceProposal}=fixture;
  const sourceBundle={sourceRun,sourceProposal,sourceAppliedPlan:null};
  const candidate=buildCompositionContinuationRecoveryCandidate({run,...sourceBundle,occurrenceId:'ending'});
  const continuationUnit=clone(candidate.baselineUnit);continuationUnit.events[0].midi=65;
  const decision=buildCompositionContinuationRecoveryProposal({run,candidate,...sourceBundle,correctedUnit:continuationUnit,
    reason:'Keep a deliberate imported ending correction.'});
  decision.status='kept';
  run.state.unitRecoveryDecisions=[decision];
  run.state.units[1]=clone(decision.correctedUnit);
  run.state.unitRecoveryAttachments=[buildCompositionContinuationRecoveryAttachment({decision,attachedAt:'2026-09-30T04:30:00.000Z'})];
  run.state.composition=assembleCompositionV3({planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,
    units:run.state.units,title:run.state.compositionTitle,reviewState:'review_required'});
  run.state.compositionSha256=hash(run.state.composition);
  run.state.planConformance=negativeReport(run,run.state.composition);

  const repairRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'intro',sourceRuns:[sourceBundle]});
  assert.ok(repairRequest);
  run.state.semanticRepairIntents=[clone(repairRequest.intent)];
  const raw=clone(run.state.units[0]);raw.events[0].midi=61;
  const evidence=evidenceFor(repairRequest,raw);
  const attempt={id:uuid(),stage:repairRequest.stage,status:'completed',output:clone(raw),outputSha256:hash(raw),
    evidenceSummary:{providerOutputSha256:hash(evidence.output)}};
  run.state.attempts.push(attempt);
  const checked=validateCompositionSemanticRepairResponse({run,repairRequest,unit:raw,evidence,sourceRuns:[sourceBundle]});
  run.state.units=clone(checked.correctedUnits);run.state.semanticRepairs=[clone(checked.audit)];
  run.state.composition=clone(checked.composition);run.state.compositionSha256=checked.compositionSha256;
  run.state.planConformance=negativeReport(run,run.state.composition);
  const history=validateCompositionSemanticRepairHistory({run,sourceRuns:[sourceBundle],continuationSources:[{
    decisionId:decision.id,...sourceBundle
  }]});
  assert.deepEqual(history.units,run.state.units);
  assert.equal(history.compositionSha256,run.state.compositionSha256);
});

test('semantic repair preserves nullable imported-unit origins through recursive source replay',()=>{
  const fixture=continuationFixture(),rootBundle=fixture.sourceRuns[0],sourceRun=fixture.run;
  sourceRun.status='completed';
  sourceRun.proposalId=uuid();
  sourceRun.state.requiresPlanConformance=false;
  sourceRun.continuationSourceLineage=[rootBundle];
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId:sourceRun.id,sourceRunStateSha256:hash(sourceRun.state),
    compositionSha256:sourceRun.state.compositionSha256,unitsSha256:hash(sourceRun.state.units),planSha256:sourceRun.state.planSha256,
    referenceSetSha256:sourceRun.state.referenceSetSha256};
  const sourceProposal={id:sourceRun.proposalId,songId:sourceRun.songId,baseRevisionId:sourceRun.state.baseRevisionId,status:'stale',
    operations:[{type:'compose_reviewed_plan',runId:sourceRun.id,reviewId:sourceRun.reviewId,planSha256:sourceRun.state.planSha256,
      referenceSetSha256:sourceRun.state.referenceSetSha256,composition:clone(sourceRun.state.composition),
      compositionSha256:sourceRun.state.compositionSha256}],beforeDocument:clone(sourceRun.state.planDocument),
    afterDocument:{...clone(sourceRun.state.planDocument),schemaVersion:2,composition:clone(sourceRun.state.composition)}};
  const childBundle={sourceRun,sourceProposal,sourceAppliedPlan:null};
  const runId=uuid(),reviewId=uuid(),revisionId=uuid(),planDocument=clone(sourceRun.state.planDocument),planSha256=hash(planDocument);
  const seed=buildCompositionContinuationSeed({sourceRun,sourceProposal,newRunId:runId,planDocument,planRevisionId:revisionId,
    planSha256,planReviewId:reviewId,referenceSetSha256:sourceRun.state.referenceSetSha256,references:sourceRun.state.references});
  const composition=assembleCompositionV3({planDocument,planRevisionId:revisionId,planSha256,runId,planReviewId:reviewId,
    referenceSetSha256:sourceRun.state.referenceSetSha256,units:seed.units,title:sourceRun.state.compositionTitle,reviewState:'review_required'});
  const run={id:runId,songId:sourceRun.songId,reviewId,status:'review_required',state:{schemaVersion:1,requiresPlanConformance:true,
    baseRevisionId:revisionId,planSha256,referenceSetSha256:sourceRun.state.referenceSetSha256,planDocument,references:sourceRun.state.references,
    compositionTitle:composition.title,seedSource:seed.seedSource,seededUnits:clone(seed.units),seededPalette:clone(seed.palette),
    palette:clone(seed.palette),units:clone(seed.units),attempts:[],composition,compositionSha256:hash(composition),failure:null}};
  run.state.planConformance=negativeReport(run,composition);
  const sourceRuns=[childBundle,rootBundle];
  const repairRequest=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending',sourceRuns});
  assert.ok(repairRequest);
  const refs=repairRequest.intent.sourceRunProofs[0].sourceAttemptRefs;
  assert.ok(refs.every(item=>item.sourceAttemptId===null),JSON.stringify(refs));
  assert.ok(refs.every(item=>item.sourceUnitOrigin==='saved_continuation_unit'));
  run.state.semanticRepairIntents=[clone(repairRequest.intent)];
  const raw=clone(run.state.units[1]);raw.events[0].midi=60;
  const evidence=evidenceFor(repairRequest,raw);
  run.state.attempts.push({id:uuid(),stage:repairRequest.stage,status:'completed',output:clone(raw),outputSha256:hash(raw),
    evidenceSummary:{providerOutputSha256:hash(evidence.output)}});
  const checked=validateCompositionSemanticRepairResponse({run,repairRequest,unit:raw,evidence,sourceRuns});
  run.state.units=clone(checked.correctedUnits);run.state.semanticRepairs=[clone(checked.audit)];
  run.state.composition=clone(checked.composition);run.state.compositionSha256=checked.compositionSha256;
  run.state.planConformance=negativeReport(run,checked.composition);
  const history=validateCompositionSemanticRepairHistory({run,sourceRuns});
  assert.deepEqual(history.units,run.state.units);

  const changedSource=clone(sourceRuns);
  changedSource[0].sourceRun.continuationSourceLineage=[];
  assert.throws(()=>validateCompositionSemanticRepairHistory({run,sourceRuns:changedSource}),
    error=>error.code==='composition_semantic_repair_source_invalid');
});


test('frozen pre-pitch request resumes, validates its saved response, and replays completed history unchanged',()=>{
  const fixture=JSON.parse(readFileSync(new URL('./fixtures/composition-pre-pitch-semantic-repair.json',import.meta.url),'utf8'));
  const {run,unit,evidence,audit}=fixture;
  const intent=clone(run.state.semanticRepairIntents[0]);
  const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
  assert.equal(recovered.recoveryOnly,true);
  assert.equal(recovered.dispatchAllowed,false);
  assert.deepEqual(recovered.schema,intent.schema);
  assert.equal(recovered.providerRequestSha256,intent.requestSha256);
  const checked=validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit,evidence});
  assert.deepEqual(checked.audit,audit);
  run.state.units=checked.correctedUnits;
  run.state.composition=checked.composition;
  run.state.compositionSha256=checked.compositionSha256;
  run.state.semanticRepairs=[audit];
  assert.deepEqual(validateCompositionSemanticRepairHistory({run}).audits,[audit]);
});

for(const historical of [false,true]) for(const includeVelocity of [false,true]) {
  test(`retained schema compatibility: historical=${historical}, velocity=${includeVelocity}`,()=>{
    const run=directFixture(),prepared=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
    const intent=asHistoricalPromptV2(clone(prepared.intent),run.state.planDocument);
    intent.schema=(historical?compositionLegacyUnitResponseSchema:compositionUnitResponseSchema)({
      runId:run.id,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,
      occurrenceId:'ending',plan:run.state.planDocument.musicalPlan,includeVelocity});
    repinIntent(intent);
    run.state.semanticRepairIntents=[clone(intent)];
    const recovered=buildCompositionSemanticRepairRequest({run,occurrenceId:'ending'});
    assert.deepEqual(recovered.schema,intent.schema);
    assert.equal(recovered.providerRequestSha256,intent.requestSha256);
    const changed=clone(run.state.units[1]);changed.events[0].midi=65;
    const checked=validateCompositionSemanticRepairResponse({run,repairRequest:recovered,unit:changed,evidence:evidenceFor(recovered,changed)});
    assert.equal(checked.audit.providerRequestSha256,intent.requestSha256);
    // Re-sealing an altered schema does not grant it authority.
    for(const mutate of [
      schema=>{schema.properties.events.items.anyOf[0].properties.unapprovedField={type:'string'};},
      schema=>{schema.properties.harmony.items.properties.bassMidi={type:'integer'};},
      schema=>{schema.properties.events.items.anyOf[0].properties.midi={type:'number'};}
    ]) {
      const forged=clone(intent);mutate(forged.schema);repinIntent(forged);
      const forgedRun=clone(run);forgedRun.state.semanticRepairIntents=[forged];
      assert.throws(()=>buildCompositionSemanticRepairRequest({run:forgedRun,occurrenceId:'ending'}),/neither the exact supported legacy nor current contract/);
    }
  });
}
