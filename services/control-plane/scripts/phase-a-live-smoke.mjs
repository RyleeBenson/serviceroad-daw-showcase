import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {createProject,createSong,getSong} from '../src/repository.mjs';
import {createSongPlan,appendSongPlanRevision,getSongPlan} from '../src/song-plan-repository.mjs';
import * as repo from '../src/phase-a-repository.mjs';
import {executeCompositionRun} from '../src/phase-a-composer.mjs';
import {applyCoproducerProposal} from '../src/coproducer-repository.mjs';
import {planContentHash} from '../src/musical-plan.mjs';
const beat=n=>({n,d:1});
export async function runLiveSmoke(){
  const project=await createProject({name:'Phase A engineering qualification',externalKey:'service-road-phase-a-engineering-v1',description:'Isolated test decisions only'});
  const song=await createSong({projectId:project.id,name:'Phase A durable workflow test',externalKey:'phase-a-durable-workflow-v1',description:'Engineering fixture, not owner musical approval'});
  let saved=await getSongPlan(song.id);if(!saved)saved=await createSongPlan(song.id);
  const musicalPlan={schemaVersion:1,brief:'An eight-second isolated durability test with two hand-drum sections.',style:'Percussion test fixture',durationSeconds:8,parts:[{id:'drums',name:'Hand drums',role:'Complete rhythm with an intentional closing hit',kind:'percussion',required:true}],occurrences:[{id:'opening',name:'Opening',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched percussion',recurringIdeaIds:[],transitionIntent:'Connect the pulse'},{id:'ending',name:'Ending',startBeat:beat(8),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched percussion',recurringIdeaIds:[],transitionIntent:'Close together'}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],vocalTreatment:'Intentionally instrumental',lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'ending',intent:'Final unison hand-drum hit'},openChoices:[]};
  // This is a deterministic durability fixture, explicitly excluded from generated genre passes.
  if(saved.currentRevision.document.composition)throw new Error('This smoke fixture was already completed. Inspect saved proof; do not regenerate it.');
  if(!saved.currentRevision.document.musicalPlan)saved=await appendSongPlanRevision({songId:song.id,baseRevisionId:saved.currentRevision.id,document:{...saved.currentRevision.document,musicalPlan},origin:'user_edit',summary:'Engineering plan for durability checks'});
  const id=song.id.toLowerCase(),base=saved.currentRevision.id.toLowerCase(),hash=planContentHash(saved.currentRevision.document);
  const retained=(await repo.listCompositionRuns(id))[0];
  let valid,created;
  if(retained){valid={id:retained.reviewId};created={run:retained,reused:true};}
  else {
  await assert.rejects(repo.createCompositionRun({songId:id,baseRevisionId:base,reviewId:'539251ff-3c5c-4984-b207-0901542fbfe9',idempotencyKey:'missing-review-test'}),e=>e.code==='plan_review_required');
  await assert.rejects(repo.approveMusicalPlan({songId:id,baseRevisionId:base,contentHash:'0'.repeat(64),engineeringDecision:true}),e=>e.code==='stale_plan_review');
  const review=await repo.approveMusicalPlan({songId:id,baseRevisionId:base,contentHash:hash,engineeringDecision:true});
  await repo.saveMusicReference({songId:id,snapshot:{schemaVersion:1,songId:id,kind:'notes',text:'Engineering test: reference-set changes invalidate approval.',sha256:'engineering-only',intendedRole:'general',reviewState:'confirmed',origin:'supplied',provenance:{source:'engineering_fixture'}}});
  await assert.rejects(repo.createCompositionRun({songId:id,baseRevisionId:base,reviewId:review.id,idempotencyKey:'changed-ref-test'}),e=>e.code==='plan_review_required');
  valid=await repo.approveMusicalPlan({songId:id,baseRevisionId:base,contentHash:hash,engineeringDecision:true});
  created=await repo.createCompositionRun({songId:id,baseRevisionId:base,reviewId:valid.id,idempotencyKey:'durability-composition-v1'});
  assert.equal((await repo.createCompositionRun({songId:id,baseRevisionId:base,reviewId:valid.id,idempotencyKey:'durability-composition-v1'})).reused,true);
  }
  const run=await repo.claimCompositionRun({songId:id,id:created.run.id,resume:created.reused,acknowledgeUnknownOutcome:true});
  assert.ok(run,'Inspect completed fixture instead of composing it again');
  const result=await executeCompositionRun(run,{invoke:async({input})=>{
    if(!input.occurrenceId)return {value:{motifs:[],harmonicVocabulary:[],partVocabulary:[{partId:'drums',description:'Fixture pulses'}],developmentStrategy:'Deterministic integration fixture'},evidence:{source:'deterministic_contract_fixture',modelCalls:0}};
    const occurrenceId=input.occurrenceId;
    return {value:{schemaVersion:1,runId:run.id,planRevisionId:base,planSha256:hash,occurrenceId,voices:[{id:`${occurrenceId}:voice`,partId:'drums',name:'Hand drum',kind:'percussion'}],events:Array.from({length:8},(_,i)=>({id:i===0?`${occurrenceId}:entry`:`${occurrenceId}:hit-${i}`,partId:'drums',voiceId:`${occurrenceId}:voice`,startBeat:beat(i),durationBeats:beat(1),kind:'percussion',hitName:'hand drum',hitMidi:60})),harmony:[],motifs:[],grooveMap:[],...(occurrenceId==='opening'?{transition:{toOccurrenceId:'ending',eventIds:['opening:hit-7','ending:entry']}}:{ending:{intent:musicalPlan.ending.intent,eventIds:['ending:hit-7']}})},evidence:{source:'deterministic_contract_fixture',modelCalls:0}};
  }});
  assert.ok(result.proposal,JSON.stringify(result.failure));
  assert.equal((await repo.getCompositionRun(id,run.id)).status,'completed');
  const applied=await applyCoproducerProposal({proposalId:result.proposal.id,baseRevisionId:base});assert.ok(applied.plan,'Complete proposal must apply atomically');
  const reopened=await getSongPlan(id);assert.deepEqual(reopened.currentRevision.document.composition,applied.plan.currentRevision.document.composition);
  const undo=await appendSongPlanRevision({songId:id,baseRevisionId:reopened.currentRevision.id,document:saved.currentRevision.document,origin:'restore',restoreFromRevisionId:base,summary:'Engineering Undo test'});assert.ok(undo.currentRevision);assert.equal(undo.currentRevision.document.composition,undefined);
  const restored=await appendSongPlanRevision({songId:id,baseRevisionId:undo.currentRevision.id,document:reopened.currentRevision.document,origin:'restore',restoreFromRevisionId:reopened.currentRevision.id,summary:'Restore completed engineering composition'});assert.equal(restored.currentRevision.document.composition.schemaVersion,3);
  const proof={kind:'deterministic_contract_fixture',generatedGenrePass:false,songId:id,runId:run.id,reviewId:valid.id,proposalId:result.proposal.id,revisionId:restored.currentRevision.id,checks:['missing approval rejected','stale hash rejected','reference change invalidates approval','duplicate submission reused','whole proposal applied','exact reopen','Undo','restore'],completedAt:new Date().toISOString()};
  await mkdir('work/phase-a',{recursive:true});await writeFile('work/phase-a/live-smoke-proof.json',JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));return proof;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await runLiveSmoke();
