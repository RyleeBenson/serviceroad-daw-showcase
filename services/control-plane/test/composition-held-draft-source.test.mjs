import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {buildHeldCompositionDraftSeed,buildHeldCompositionDraftSqlAttestation,validateHeldCompositionDraftSeed} from '../src/composition-held-draft-source.mjs';
import {assembleCompositionV3,validateCompositionUnitV3} from '../src/composition-v3.mjs';
import {referenceSetHash} from '../src/musical-plan.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';

const beat=n=>({n,d:1}),clone=value=>structuredClone(value),hash=value=>sha256Hex(stableJson(value)),uuid=()=>randomUUID();

function refreshSqlProof(sourceRun,unitOriginProofSha256){
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId:sourceRun.id,sourceRunStateSha256:hash(sourceRun.state),
    compositionSha256:sourceRun.state.compositionSha256,unitsSha256:hash(sourceRun.state.units),planSha256:sourceRun.state.planSha256,
    referenceSetSha256:sourceRun.state.referenceSetSha256};
  sourceRun.sqlAttestedHeldDraft=buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256});
  return sourceRun;
}

function uppercaseSavedEnvelope(fx){
  const state=fx.sourceRun.state;
  const sourceRunId=fx.sourceRun.id.toUpperCase(),sourceReviewId=fx.sourceRun.reviewId.toUpperCase(),sourceRevisionId=state.baseRevisionId.toUpperCase();
  fx.sourceRun.id=sourceRunId;fx.sourceRun.reviewId=sourceReviewId;
  state.baseRevisionId=sourceRevisionId;
  for(const unit of state.units){unit.runId=sourceRunId;unit.planRevisionId=sourceRevisionId;}
  const composition=assembleCompositionV3({planDocument:state.planDocument,planRevisionId:sourceRevisionId,planSha256:state.planSha256,
    runId:sourceRunId,planReviewId:sourceReviewId,referenceSetSha256:state.referenceSetSha256,units:state.units,title:state.composition.title,
    reviewState:state.composition.reviewState});
  state.composition=composition;state.compositionSha256=hash(composition);state.planConformance.compositionSha256=state.compositionSha256;
  const unitOriginProofSha256=hash(state.units.map(unit=>({occurrenceId:unit.occurrenceId,sourceUnitSha256:hash(unit),source:'provider_receipt_or_reviewed_recovery'})));
  refreshSqlProof(fx.sourceRun,unitOriginProofSha256);
  fx.args.sourceStateSha256=hash(state);fx.args.sourceCompositionSha256=state.compositionSha256;
  fx.args.planDocument=clone(fx.sourcePlan);fx.args.planRevisionId=sourceRevisionId;fx.args.planSha256=state.planSha256;
  fx.args.planReviewId=sourceReviewId;
}

function fixture(){
  const songId=uuid(),sourceRunId=uuid(),sourceReviewId=uuid(),sourceRevisionId=uuid(),targetRevisionId=uuid(),targetReviewId=uuid();
  const sourcePlan={schemaVersion:1,title:'Song',notes:'Keep the original Song notes.',sectionDefinitions:[],sectionInstances:[],musicalPlan:{
    schemaVersion:1,style:'Rock',brief:'A short held draft.',vocalTreatment:'Instrumental.',durationSeconds:2,
    parts:[{id:'guitar',name:'Guitar',role:'Play a direct riff.',kind:'pitched',required:true}],
    occurrences:[
      {id:'intro',name:'Intro',startBeat:beat(0),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Establish C.',transitionIntent:'Carry into the ending.'},
      {id:'ending',name:'Ending',startBeat:beat(2),durationBeats:beat(2),requiredPartIds:['guitar'],recurringIdeaIds:[],harmonicIntent:'Resolve to C.',transitionIntent:'Finish clearly.'}
    ],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],
    ending:{occurrenceId:'ending',intent:'End on a held C.'},openChoices:[]
  }};
  const sourcePlanSha256=hash(sourcePlan),references=[],sourceReferenceSetSha256=referenceSetHash(references);
  const rawUnits=[
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,occurrenceId:'intro',
      voices:[{id:'intro:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'intro:entry',partId:'guitar',voiceId:'intro:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],
      transition:{fromOccurrenceId:'intro',toOccurrenceId:'ending',intent:'Carry into the ending.',eventIds:['intro:entry','ending:entry']}},
    {schemaVersion:1,runId:sourceRunId,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,occurrenceId:'ending',
      voices:[{id:'ending:guitar',partId:'guitar',name:'Guitar',kind:'pitched'}],
      events:[{id:'ending:entry',partId:'guitar',voiceId:'ending:guitar',startBeat:beat(0),durationBeats:beat(2),kind:'note',midi:64}],harmony:[],motifs:[],grooveMap:[],
      ending:{occurrenceId:'ending',intent:'End on a held C.',eventIds:['ending:entry']}}
  ];
  const units=rawUnits.map(unit=>validateCompositionUnitV3(unit,{planDocument:sourcePlan,planRevisionId:sourceRevisionId,
    planSha256:sourcePlanSha256,runId:sourceRunId,occurrenceId:unit.occurrenceId}));
  const composition=assembleCompositionV3({planDocument:sourcePlan,planRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,runId:sourceRunId,
    planReviewId:sourceReviewId,referenceSetSha256:sourceReferenceSetSha256,units,title:'Song',reviewState:'review_required'});
  const state={schemaVersion:1,requiresPlanConformance:true,baseRevisionId:sourceRevisionId,planSha256:sourcePlanSha256,planDocument:clone(sourcePlan),
    referenceSetSha256:sourceReferenceSetSha256,references,palette:{motifs:[],harmonicVocabulary:['C major'],partVocabulary:[],developmentStrategy:'Keep it direct.'},
    units:clone(units),attempts:[],composition,compositionSha256:hash(composition),planConformance:{contractVersion:1,status:'review_required',
      planSha256:sourcePlanSha256,compositionSha256:hash(composition),evidenceSha256:'e'.repeat(64),providerAttemptId:uuid(),requirements:[{requirementId:'x'}],
      assessment:{status:'review_required',issues:['The ending needs attention.']},failedOccurrenceIds:['ending']},unitRecoveryDecisions:[],unitRecoveryAttachments:[]};
  const sourceRun={id:sourceRunId,songId,reviewId:sourceReviewId,proposalId:null,status:'review_required',state};
  sourceRun.sqlAttestedScore={schemaVersion:1,sourceRunId,sourceRunStateSha256:hash(state),compositionSha256:state.compositionSha256,
    unitsSha256:hash(state.units),planSha256:state.planSha256,referenceSetSha256:state.referenceSetSha256};
  const unitOriginProofSha256=hash(units.map(unit=>({occurrenceId:unit.occurrenceId,sourceUnitSha256:hash(unit),source:'provider_receipt_or_reviewed_recovery'})));
  sourceRun.sqlAttestedHeldDraft=buildHeldCompositionDraftSqlAttestation({sourceRun,unitOriginProofSha256});
  const targetPlan=clone(sourcePlan);targetPlan.musicalPlan.style='Rock, resolved riff';targetPlan.musicalPlan.brief='Retain the riff and clarify its ending.';
  targetPlan.musicalPlan.parts[0].role='Play the riff directly and close together.';
  targetPlan.musicalPlan.occurrences[1].harmonicIntent='Resolve on a held C chord.';
  targetPlan.musicalPlan.ending.intent='End together on a held C chord.';
  const args={sourceRun,sourceStateSha256:hash(state),sourceCompositionSha256:hash(composition),newRunId:uuid(),planDocument:targetPlan,
    planRevisionId:targetRevisionId,planSha256:hash(targetPlan),planReviewId:targetReviewId,referenceSetSha256:sourceReferenceSetSha256,references};
  return {args,sourceRun,sourcePlan,targetPlan,units,composition,state};
}

test('held-draft seed rebinds only the approved Plan envelope and preserves the complete score',()=>{
  const fx=fixture(),seed=buildHeldCompositionDraftSeed(fx.args);
  assert.equal(seed.units.length,2);assert.equal(seed.composition.reviewState,'review_required');
  assert.equal(seed.composition.events[0].midi,60);assert.equal(seed.composition.events[1].midi,64);
  assert.equal(seed.units[0].transition.intent,fx.targetPlan.musicalPlan.occurrences[0].transitionIntent);
  assert.equal(seed.units[1].ending.intent,fx.targetPlan.musicalPlan.ending.intent);
  assert.ok(seed.units.every(unit=>unit.runId===fx.args.newRunId&&unit.planRevisionId===fx.args.planRevisionId));
  assert.ok(seed.seedSource.sourceUnitRefs.every(item=>item.sourceUnitOrigin==='held_complete_draft'&&item.sourceAttemptId===null));
  const rebuilt=validateHeldCompositionDraftSeed({sourceRun:fx.sourceRun,seedSource:seed.seedSource,units:seed.units,palette:seed.palette,
    composition:seed.composition,compositionSha256:seed.compositionSha256,planDocument:fx.targetPlan,references:[]});
  assert.deepEqual(rebuilt,seed);
});

test('uppercase source UUID envelope preserves exact saved score spellings and accepts the same approved review',()=>{
  const fx=fixture();uppercaseSavedEnvelope(fx);
  const beforeState=clone(fx.sourceRun.state),beforeStateSha256=hash(beforeState),beforeComposition=clone(beforeState.composition);
  const seed=buildHeldCompositionDraftSeed(fx.args);
  assert.equal(seed.seedSource.sourceRunStateSha256,beforeStateSha256);
  assert.equal(seed.seedSource.sourceCompositionSha256,hash(beforeComposition));
  assert.equal(seed.seedSource.sourceReviewId,fx.sourceRun.reviewId.toLowerCase());
  assert.equal(seed.seedSource.sourceBaseRevisionId,fx.sourceRun.state.baseRevisionId.toLowerCase());
  assert.deepEqual(fx.sourceRun.state,beforeState,'verification must not normalize or rewrite the immutable source snapshot');
  const rebuilt=validateHeldCompositionDraftSeed({sourceRun:fx.sourceRun,seedSource:seed.seedSource,units:seed.units,palette:seed.palette,
    composition:seed.composition,compositionSha256:seed.compositionSha256,planDocument:fx.sourcePlan,references:[]});
  assert.deepEqual(rebuilt,seed);
  assert.equal(seed.composition.sourcePlanRevisionId,fx.args.planRevisionId.toLowerCase());
  assert.equal(seed.composition.provenance.runId,fx.args.newRunId.toLowerCase());
  assert.equal(seed.composition.provenance.planReviewId,fx.args.planReviewId.toLowerCase());
});

test('held-draft source requires exact state and score hashes plus a current negative conformance receipt',()=>{
  const fx=fixture();
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceStateSha256:'0'.repeat(64)}),/run state changed/);
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceCompositionSha256:'0'.repeat(64)}),/score changed/);
  const stale=clone(fx.sourceRun);stale.state.planConformance.compositionSha256='0'.repeat(64);
  assert.throws(()=>refreshSqlProof(stale,fx.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256),/SQL-authenticated held correction lineage/);
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceRun:stale,sourceStateSha256:hash(stale.state)}),/SQL-authenticated held correction lineage/);
});

test('partial, pending, noncanonical, or incorrectly assembled held drafts are refused',()=>{
  const fx=fixture();
  const partial=clone(fx.sourceRun);partial.state.units.pop();
  refreshSqlProof(partial,fx.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256);
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceRun:partial,sourceStateSha256:hash(partial.state)}),/one complete canonical section/);
  const pending=clone(fx.sourceRun);pending.state.unitRecoveryDecisions=[{id:uuid(),status:'pending'}];
  refreshSqlProof(pending,fx.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256);
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceRun:pending,sourceStateSha256:hash(pending.state)}),/pending section corrections/);
  const mismatched=clone(fx.sourceRun);mismatched.state.composition.events[0].midi=61;mismatched.state.compositionSha256=hash(mismatched.state.composition);
  mismatched.state.planConformance.compositionSha256=mismatched.state.compositionSha256;
  refreshSqlProof(mismatched,fx.sourceRun.sqlAttestedHeldDraft.unitOriginProofSha256);
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,sourceRun:mismatched,sourceStateSha256:hash(mismatched.state),sourceCompositionSha256:hash(mismatched.state.composition)}),/do not rebuild/);
});

test('target Plan may clarify prose but cannot change form, maps, lyrics, source use, or refs',()=>{
  const fx=fixture();const changed=clone(fx.targetPlan);changed.musicalPlan.tempoMap[0].bpm=100;changed.musicalPlan.durationSeconds=2.4;
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,planDocument:changed,planSha256:hash(changed)}),/changes the held draft’s form/);
  const changedRefs=clone(fx.args.references);changedRefs.push({id:uuid(),contentHash:'f'.repeat(64)});
  assert.throws(()=>buildHeldCompositionDraftSeed({...fx.args,references:changedRefs,referenceSetSha256:referenceSetHash(changedRefs)}),/exact source reference/);
});

test('persisted held seed is recomputed from SQL source and rejects modified units or seed proof',()=>{
  const fx=fixture(),seed=buildHeldCompositionDraftSeed(fx.args);
  const badUnits=clone(seed.units);badUnits[1].events[0].midi=65;
  assert.throws(()=>validateHeldCompositionDraftSeed({sourceRun:fx.sourceRun,seedSource:seed.seedSource,units:badUnits,palette:seed.palette,
    composition:seed.composition,compositionSha256:seed.compositionSha256,planDocument:fx.targetPlan,references:[]}));
  const badProof=clone(seed.seedSource);badProof.sourceCompositionSha256='0'.repeat(64);
  assert.throws(()=>validateHeldCompositionDraftSeed({sourceRun:fx.sourceRun,seedSource:badProof,units:seed.units,palette:seed.palette,
    composition:seed.composition,compositionSha256:seed.compositionSha256,planDocument:fx.targetPlan,references:[]}));
});
