import test from 'node:test';
import assert from 'node:assert/strict';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {selectCompositionCurrentReview,validateCompositionCurrentReviewSelection,compositionCurrentReviewStage,resolveCompositionPlanConformanceStages} from '../src/composition-review-current.mjs';
import {referenceSetHash,planContentHash} from '../src/musical-plan.mjs';
import {sha256Hex,stableJson,stableUuid} from '../src/domain.mjs';

const ids={
  run:'a5899e64-3932-4c1b-b64f-4a3d988f93ee',review:'539251ff-3c5c-4984-b207-0901542fbfe9',
  revision:'fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5',attempt:'5e8a13a9-cb08-4f54-86a4-36a4d77b0a82',
  proposal:'92770cf6-9c0c-4f3f-a684-3fc97c9712a0'
};
const beat=n=>({n,d:1});
const clone=value=>structuredClone(value);
const hash=value=>sha256Hex(stableJson(value));

function fixture({runId=ids.run,reviewId=ids.review,revisionId=ids.revision,compositionTitle='Saved piano ending'}={}){
  const planDocument={
    schemaVersion:2,title:'Saved piano ending',notes:'',sectionDefinitions:[],sectionInstances:[],
    musicalPlan:{
      schemaVersion:1,brief:'A one bar piano ending.',style:'Piano',vocalTreatment:'Instrumental.',durationSeconds:.5,
      parts:[{id:'keys',name:'Piano',role:'Hold the final C chord.',kind:'pitched',required:true}],
      occurrences:[{id:'ending',name:'Ending',startBeat:beat(0),durationBeats:beat(1),requiredPartIds:['keys'],harmonicIntent:'Hold C major through the cutoff.',recurringIdeaIds:[],transitionIntent:'End the piece cleanly.'}],
      tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:1,denominator:4}],
      motifs:[],lyrics:[],referenceUses:[],protectedMaterial:[],
      ending:{occurrenceId:'ending',intent:'Hold a C chord through the cutoff.'},openChoices:[]
    }
  };
  const planSha256=planContentHash(planDocument),references=[],referenceSha=referenceSetHash(references);
  const units=[{
    schemaVersion:1,runId,planRevisionId:revisionId,planSha256,occurrenceId:'ending',
    voices:[{id:'ending:keys',partId:'keys',name:'Piano',kind:'pitched'}],
    events:[{id:'ending:entry',partId:'keys',voiceId:'ending:keys',startBeat:beat(0),durationBeats:beat(1),kind:'chord',pitchesMidi:[60,64,67]}],
    harmony:[],motifs:[],grooveMap:[],ending:{intent:planDocument.musicalPlan.ending.intent,eventIds:['ending:entry']}
  }];
  const palette={motifs:[],harmonicVocabulary:['C major'],partVocabulary:[{partId:'keys',description:'Piano'}],developmentStrategy:'Use the written cadence.'};
  const composition=assembleCompositionV3({planDocument,planRevisionId:revisionId,planSha256,runId,planReviewId:reviewId,referenceSetSha256:referenceSha,units,title:compositionTitle});
  const state={schemaVersion:1,baseRevisionId:revisionId,planSha256,referenceSetSha256:referenceSha,planDocument,compositionTitle,references,palette,units,
    composition,compositionSha256:hash(composition),attempts:[],failure:null};
  return{run:{id:runId,songId:'e7e94142-1c1c-497e-96b5-103afc1c440d',reviewId,status:'review_required',proposalId:null,state},state,units,palette,planDocument,composition};
}

function select(run,overrides={}){
  return selectCompositionCurrentReview({run,expectedStateSha256:hash(run.state),reason:'Review the saved complete arrangement as it is.',selectedAt:'2026-09-30T12:00:00.000Z',...overrides});
}

test('selects an exact complete saved score without changing any musical content',()=>{
  const data=fixture(),before=clone(data.state),state=select(data.run);
  assert.equal(state.reviewCurrentMode.mode,'review_current');
  assert.equal(state.reviewCurrentMode.sourceStateSha256,hash(before));
  assert.equal(state.reviewCurrentMode.sourceCompositionSha256,before.compositionSha256);
  assert.deepEqual(state.reviewCurrentMode.unitSha256s,[hash(before.units[0])]);
  assert.equal(state.reviewCurrentMode.paletteSha256,hash(before.palette));
  assert.equal(state.reviewCurrentMode.stage,compositionCurrentReviewStage(before.compositionSha256));
  assert.deepEqual(state.reviewCurrentDecisions,[state.reviewCurrentMode]);
  for(const field of ['planDocument','baseRevisionId','planSha256','referenceSetSha256','references','palette','units','composition','compositionSha256','planConformance'])
    assert.deepEqual(state[field],before[field]);
  const active=validateCompositionCurrentReviewSelection({run:{...data.run,state}});
  assert.deepEqual(active,state.reviewCurrentMode);
});

test('review reason accepts the API limit and rejects longer selection history',()=>{
  const data=fixture(),reason='R'.repeat(2000),state=select(data.run,{reason});
  assert.equal(state.reviewCurrentMode.reason,reason);
  assert.doesNotThrow(()=>validateCompositionCurrentReviewSelection({run:{...data.run,state}}));
  assert.throws(()=>select(data.run,{reason:`${reason}R`}),{code:'invalid_composition_current_review'});
});

test('selection requires an exact stale-state pin, unpublished eligible run, and a complete saved arrangement',()=>{
  const data=fixture();
  assert.throws(()=>selectCompositionCurrentReview({run:data.run,expectedStateSha256:'0'.repeat(64),reason:'review',selectedAt:'2026-09-30T12:00:00.000Z'}),{code:'stale_composition_recovery'});
  for(const run of [
    {...clone(data.run),status:'running'},
    {...clone(data.run),status:'completed'},
    {...clone(data.run),proposalId:ids.proposal}
  ])assert.throws(()=>select(run),{code:'composition_current_review_unavailable'});
  const incomplete=clone(data.run);incomplete.state.units=[];incomplete.state.compositionSha256=hash(incomplete.state.composition);
  assert.throws(()=>select(incomplete),{code:'composition_current_review_incomplete'});
  const noPalette=clone(data.run);noPalette.state.palette=null;
  assert.throws(()=>select(noPalette),{code:'composition_current_review_incomplete'});
  const badPin=clone(data.run);badPin.state.planSha256='0'.repeat(64);
  assert.throws(()=>select(badPin),{code:'composition_current_review_stale'});
  const cancelled=clone(data.run);cancelled.status='cancelled';
  assert.doesNotThrow(()=>select(cancelled));
});

test('pending or kept-unattached corrections block current-score review',()=>{
  const data=fixture();
  for(const correction of [
    {unitRecoveryDecisions:[{id:'pending-1',status:'pending'}]},
    {unitRecoveryDecisions:[{id:'kept-1',status:'kept'}]},
    {unitRecoveryDecisions:[{id:'kept-1',status:'kept'}],unitRecoveryAttachments:[{decisionId:'kept-1'},{decisionId:'kept-1'}]},
    {unitRecoveryDecisions:[{id:'unknown-1',status:'attaching'}]},
    {unitRecoveryDecisions:[{id:'dismissed-1',status:'dismissed'}],unitRecoveryAttachments:[{decisionId:'dismissed-1'}]}
  ]){
    const run=clone(data.run);Object.assign(run.state,correction);
    assert.throws(()=>select(run),{code:'composition_current_review_corrections_pending'});
  }
  const attached=clone(data.run);attached.state.unitRecoveryDecisions=[{id:'kept-1',status:'kept'}];attached.state.unitRecoveryAttachments=[{decisionId:'kept-1'}];
  assert.doesNotThrow(()=>select(attached));
});

test('active selection tolerates attempt/report/status progress but rejects musical or pin changes',()=>{
  const data=fixture(),state=select(data.run),run={...data.run,state,status:'running'};
  state.attempts.push({id:ids.attempt,stage:'plan_conformance_review_v5:'.concat(state.compositionSha256),status:'completed'});
  state.planConformance={status:'review_required',compositionSha256:state.compositionSha256,issues:['The saved Plan needs review.']};
  run.status='completed';run.proposalId=ids.proposal;
  assert.doesNotThrow(()=>validateCompositionCurrentReviewSelection({run}));
  const changedUnits=clone(run);changedUnits.state.units[0].events[0].pitchesMidi=[61,65,68];
  assert.throws(()=>validateCompositionCurrentReviewSelection({run:changedUnits}),{code:'composition_current_review_stale'});
  const changedPlan=clone(run);changedPlan.state.baseRevisionId='88d34579-a68a-4b09-bffd-6fa4bfb1e6b3';
  assert.throws(()=>validateCompositionCurrentReviewSelection({run:changedPlan}),{code:'composition_current_review_stale'});
  const changedAudit=clone(run);changedAudit.state.reviewCurrentMode.reason='different';
  assert.throws(()=>validateCompositionCurrentReviewSelection({run:changedAudit}),{code:'composition_current_review_history_invalid'});
});

test('selection preserves saved UUID spelling while matching valid UUID identities case-insensitively',()=>{
  const data=fixture();
  data.run.id=ids.run.toUpperCase();
  data.run.reviewId=ids.review.toUpperCase();
  data.run.state.baseRevisionId=ids.revision.toUpperCase();
  const originalComposition=stableJson(data.run.state.composition);
  const state=select(data.run);
  assert.equal(state.reviewCurrentMode.runId,ids.run.toUpperCase());
  assert.equal(state.reviewCurrentMode.reviewId,ids.review.toUpperCase());
  assert.equal(state.reviewCurrentMode.baseRevisionId,ids.revision.toUpperCase());
  assert.equal(stableJson(state.composition),originalComposition);
  assert.doesNotThrow(()=>validateCompositionCurrentReviewSelection({run:{...data.run,state}}));
  state.attempts=[{id:ids.proposal,stage:compositionCurrentReviewStage(state.compositionSha256),status:'completed'}];
  assert.doesNotThrow(()=>resolveCompositionPlanConformanceStages({run:{...data.run,state},compositionSha256:state.compositionSha256,providerAttemptId:ids.proposal.toUpperCase()}));
});

test('normal and V5 conformance receipts resolve only from one exact completed attempt',()=>{
  const data=fixture(),normalStage=`plan_conformance:${data.state.compositionSha256}`;
  const normalRun=clone(data.run);normalRun.state.attempts=[{id:ids.attempt,stage:normalStage,status:'completed'}];
  assert.deepEqual(resolveCompositionPlanConformanceStages({run:normalRun,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.attempt}),
    {sourceStage:normalStage,repairStage:`plan_conformance_citation_repair:${data.state.compositionSha256}`});
  const selected=select(data.run),v5Stage=compositionCurrentReviewStage(data.state.compositionSha256);
  const v5Run={...data.run,state:selected};v5Run.state.attempts=[{id:ids.proposal,stage:v5Stage,status:'completed'}];
  assert.deepEqual(resolveCompositionPlanConformanceStages({run:v5Run,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.proposal}),
    {sourceStage:v5Stage,repairStage:`plan_conformance_review_v5_citation_repair:${data.state.compositionSha256}`});
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:v5Run,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.attempt}),{code:'composition_conformance_receipt_invalid'});
  const duplicate=clone(v5Run);duplicate.state.attempts.push(clone(duplicate.state.attempts[0]));
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:duplicate,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.proposal}),{code:'composition_conformance_receipt_invalid'});
  const wrongScore=clone(v5Run);wrongScore.state.attempts[0].stage=`plan_conformance_review_v5:${'f'.repeat(64)}`;
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:wrongScore,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.proposal}),{code:'composition_conformance_receipt_invalid'});
  const corrupt=clone(v5Run);corrupt.state.reviewCurrentDecisions[0].referenceSetSha256='0'.repeat(64);
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:corrupt,compositionSha256:data.state.compositionSha256,providerAttemptId:ids.proposal}),{code:'composition_current_review_history_invalid'});
});

test('historical V5 receipt resolution survives a cleared mode and later current-score replacement',()=>{
  const data=fixture(),selected=select(data.run),oldScore=selected.compositionSha256,v5Stage=compositionCurrentReviewStage(oldScore);
  const run={...data.run,state:selected};
  run.state.attempts=[{id:ids.attempt,stage:v5Stage,status:'completed'}];
  const replacement=clone(run.state.units[0]);replacement.events[0].pitchesMidi=[62,65,69];
  run.state.units=[replacement];
  run.state.composition=assembleCompositionV3({planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,
    planSha256:run.state.planSha256,runId:run.id,planReviewId:run.reviewId,referenceSetSha256:run.state.referenceSetSha256,
    units:run.state.units,title:run.state.compositionTitle});
  run.state.compositionSha256=hash(run.state.composition);
  delete run.state.reviewCurrentMode;
  assert.deepEqual(resolveCompositionPlanConformanceStages({run,compositionSha256:oldScore,providerAttemptId:ids.attempt}),
    {sourceStage:v5Stage,repairStage:`plan_conformance_review_v5_citation_repair:${oldScore}`});
});

test('V5 resolution rejects missing or ambiguous historical selections and preserves exact normal-stage routing',()=>{
  const data=fixture(),selected=select(data.run),score=selected.compositionSha256,stage=compositionCurrentReviewStage(score);
  const run={...data.run,state:selected};run.state.attempts=[{id:ids.attempt,stage,status:'completed'}];
  const withoutSelection=clone(run);withoutSelection.state.reviewCurrentDecisions=[];
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:withoutSelection,compositionSha256:score,providerAttemptId:ids.attempt}),{code:'composition_conformance_receipt_invalid'});
  const ambiguous=clone(run),duplicate=clone(ambiguous.state.reviewCurrentDecisions[0]);
  duplicate.selectedAt='2026-09-30T12:01:00.000Z';
  duplicate.decisionId=stableUuid(stableJson(Object.fromEntries(Object.entries(duplicate).filter(([key])=>!['decisionId','auditSha256'].includes(key)))));
  const core={...duplicate};delete core.auditSha256;
  duplicate.auditSha256=hash(core);ambiguous.state.reviewCurrentDecisions.push(duplicate);
  assert.throws(()=>resolveCompositionPlanConformanceStages({run:ambiguous,compositionSha256:score,providerAttemptId:ids.attempt}),{code:'composition_conformance_receipt_invalid'});
  const activeNormal={...data.run,state:select(data.run)};activeNormal.state.attempts=[{id:ids.attempt,stage:`plan_conformance:${score}`,status:'completed'}];
  assert.deepEqual(resolveCompositionPlanConformanceStages({run:activeNormal,compositionSha256:score,providerAttemptId:ids.attempt}),
    {sourceStage:`plan_conformance:${score}`,repairStage:`plan_conformance_citation_repair:${score}`});
});
