import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { savedReinterpretationDrafts, selectedReinterpretationDraft, reinterpretationGenerationView, reinterpretationGenerationRequest, recoveredReinterpretationEdit } from '../src/lib/workspace/reinterpretation-drafts.ts';
import { musicalStepStatus, audioStepRelationships, savedAudioPlanSteps } from '../src/lib/workspace/audio-plan-presentation.ts';
import { editReinterpretationDraft, executeSongConversation } from '../src/lib/control-api.ts';

const hash = 'a'.repeat(64);
const draft = (id = 'draft-a') => ({version:'source-derived-canonical-alternative-v1',state:'alternative',id,title:'New direction',materialSha256:hash,
  sourcePlanDocument:{musicalPlan:{title:'Alternative plan',style:'Warm and spacious'}},composition:{schemaVersion:3,title:'Alternative notes',events:[{id:'new-note'}]}});
const document = () => ({schemaVersion:2,notes:'Original',composition:{schemaVersion:3,title:'Active score'},musicalPlan:{title:'Active plan'},
  arrangement:{clips:[{id:'accepted-recording'}]},compositionDraftMaterial:{schemaVersion:2,entries:[{id:'partial'}],alternatives:[draft()]}});

test('saved alternatives share the Song without changing its active score or accepted recordings',()=>{
  const source=document(),before=structuredClone(source),selection={draftId:'draft-a',materialSha256:hash};
  assert.equal(savedReinterpretationDrafts(source).length,1);
  const view=reinterpretationGenerationView(source,selection);
  assert.equal(view.composition.title,'Alternative notes');assert.equal(view.musicalPlan.title,'Alternative plan');
  assert.equal(view.arrangement,undefined);view.composition.title='Local change';
  assert.deepEqual(source,before);
});

test('only an exact explicit saved alternative selection can reach generation',()=>{
  const source=document();
  assert.equal(selectedReinterpretationDraft(source,null),null);
  assert.throws(()=>reinterpretationGenerationView(source,{draftId:'draft-a',materialSha256:'b'.repeat(64)}),/changed/);
  assert.throws(()=>reinterpretationGenerationRequest(source,'revision',{draftId:'missing',materialSha256:hash},''),/changed/);
  const request=reinterpretationGenerationRequest(source,'revision',{draftId:'draft-a',materialSha256:hash},'More space');
  assert.deepEqual(request.alternativeSelection,{draftId:'draft-a',materialSha256:hash});assert.equal(request.baseRevisionId,'revision');assert.equal(request.audioIntent,'audition');assert.equal(request.message,'More space');
  assert.equal(request.composition,undefined);assert.equal(request.document,undefined);
  assert.equal(Object.hasOwn(request,'alternativeAuditionMode'),false,'ordinary saved requests keep their original shape');
});

test('all-parts audition is separate, explicit and carried unchanged through request recovery',async()=>{
  const source=document(),before=structuredClone(source),selection={draftId:'draft-a',materialSha256:hash};
  const request=reinterpretationGenerationRequest(source,'revision',selection,'Same warm direction','complete_score_experiment');
  assert.equal(request.alternativeAuditionMode,'complete_score_experiment');assert.equal(request.audioIntent,'audition');
  assert.deepEqual(request.alternativeSelection,selection);assert.deepEqual(source,before);
  assert.throws(()=>reinterpretationGenerationRequest(source,'revision',selection,'','unknown_mode'),/supported audition mode/);
  const persisted=JSON.parse(JSON.stringify({version:1,songId:'song',idempotencyKey:'retained-full-score-key',input:request}));
  const prior=globalThis.fetch,requests=[];
  globalThis.fetch=async(url,init)=>{requests.push({url,init});return Response.json({reused:true});};
  try {
    await executeSongConversation(persisted.songId,persisted.input,persisted.idempotencyKey);
    await executeSongConversation(persisted.songId,persisted.input,persisted.idempotencyKey);
    assert.equal(requests[0].init.body,requests[1].init.body);
    assert.equal(requests[0].init.headers['Idempotency-Key'],'retained-full-score-key');
    assert.equal(JSON.parse(requests[0].init.body).alternativeAuditionMode,'complete_score_experiment');
  } finally {globalThis.fetch=prior;}
});

test('legacy partial material stays supported and duplicate draft identities fail closed',()=>{
  assert.deepEqual(savedReinterpretationDrafts({compositionDraftMaterial:{schemaVersion:1,entries:[{id:'partial'}]}}),[]);
  const source=document();source.compositionDraftMaterial.alternatives.push(draft());
  assert.equal(selectedReinterpretationDraft(source,{draftId:'draft-a',materialSha256:hash}),null);
  source.compositionDraftMaterial.alternatives=[{...draft(),materialSha256:'bad'}];assert.deepEqual(savedReinterpretationDrafts(source),[]);
});

test('source reinterpretation status and relationships name notation-conditioned generation honestly',()=>{
  const step={id:'new',operationKind:'reinterpret_recording',status:'running',source:{kind:'step_output',stepId:'earlier'}};
  for(const [stage,label] of [['preparing_source','Interpreting the selected recording'],['writing_reinterpretation','Writing a new musical direction'],['saving_reinterpretation','Saving the editable alternative'],['generating_reinterpretation','Generating the new recording']])
    assert.equal(musicalStepStatus({...step,reinterpretationDevelopment:{stage}}),label);
  const relationship=audioStepRelationships(step,[{id:'earlier',label:'Saved guitar'}]).join(' ');
  assert.match(relationship,/Saved guitar/);assert.match(relationship,/does not receive the original waveform/);assert.match(relationship,/original recording and current arrangement remain saved/);
  assert.doesNotMatch(relationship,/Plays the sound|sampled performance/);
});

test('reopened V4 Plan retains the saved alternative and source step relationship',()=>{
  const result={draftId:'draft-a',materialSha256:hash,bindingSha256:'b'.repeat(64)};
  const saved={schemaVersion:1,plan:{schemaVersion:4,steps:[{id:'new',label:'New direction',purpose:'Develop',outputKind:'part',source:{kind:'step_output',stepId:'earlier'},operation:{kind:'reinterpret_recording'}}]},stepStates:[{stepId:'new',status:'draft_saved',reinterpretationResult:result,output:null,acceptance:null}]};
  const steps=savedAudioPlanSteps(saved);assert.deepEqual(steps[0].reinterpretationResult,result);assert.equal(steps[0].operationKind,'reinterpret_recording');assert.equal(steps[0].source.stepId,'earlier');assert.equal(steps[0].accepted,false);
});

test('edit and generation clients preserve draft identity, revision, and original recovery key',async()=>{
  const prior=globalThis.fetch,requests=[];
  globalThis.fetch=async(url,init)=>{requests.push({url,init});return Response.json({plan:{},alternative:{draftId:'next',materialSha256:hash}});};
  try {
    const input={baseRevisionId:'revision',materialSha256:hash,baseCompositionSha256:'c'.repeat(64),composition:draft().composition};
    await editReinterpretationDraft('song','draft-a',input);
    assert.equal(requests[0].url,'/control/v1/songs/song/plan/alternatives/draft-a/edits');assert.deepEqual(JSON.parse(requests[0].init.body),input);
    const generation=reinterpretationGenerationRequest(document(),'revision',{draftId:'draft-a',materialSha256:hash},'');
    await executeSongConversation('song',generation,'saved-request-key');
    assert.equal(requests[1].init.headers['Idempotency-Key'],'saved-request-key');assert.deepEqual(JSON.parse(requests[1].init.body).alternativeSelection,generation.alternativeSelection);
  } finally {globalThis.fetch=prior;}
});

test('normal Song workspace exposes saved alternative editor and durable generation recovery',async()=>{
  const root=new URL('../src/lib/workspace/',import.meta.url);
  const component=await readFile(new URL('ReinterpretationDrafts.svelte',root),'utf8');
  assert.match(component,/<RationalComposition/);assert.match(component,/Generate this alternative/);assert.match(component,/Check saved edit/);
  assert.doesNotMatch(component,/appendSongPlanRevision|createSong\(|window\.confirm/);
  const reviewed=await readFile(new URL('ReviewedPlan.svelte',root),'utf8');assert.match(reviewed,/<ReinterpretationDrafts/);assert.match(reviewed,/hasUnsavedChanges=alternativeDirty/);
  const workspace=await readFile(new URL('SongWorkspace.svelte',root),'utf8');const handler=workspace.slice(workspace.indexOf('async function generateSavedAlternative'),workspace.indexOf('async function submitConversation'));
  assert.ok(handler.indexOf('localStorage.setItem')<handler.indexOf('await executeSongConversation'));
  assert.match(handler,/acceptSongConversationResult/);assert.match(handler,/selectedReinterpretationDraft/);assert.doesNotMatch(handler,/createSong\(/);
});


test('edit recovery requires exact predecessor, root and submitted-score receipt, never equal notes alone',()=>{
  const source=document(),pending={baseRevisionId:'revision',selection:{draftId:'draft-a',materialSha256:hash},baseCompositionSha256:'c'.repeat(64),compositionSha256:'d'.repeat(64)};
  const successor={...draft('draft-b'),version:'source-derived-canonical-alternative-edit-v1',editSource:{draftId:'draft-a',materialSha256:hash,baseCompositionSha256:pending.baseCompositionSha256,submittedCompositionSha256:pending.compositionSha256,baseRevisionId:'revision'}};
  source.compositionDraftMaterial.alternatives.push(successor);
  assert.equal(recoveredReinterpretationEdit(source,pending).id,'draft-b');
  for(const field of ['draftId','materialSha256','baseCompositionSha256','submittedCompositionSha256','baseRevisionId']){
    const wrong=structuredClone(source);wrong.compositionDraftMaterial.alternatives[1].editSource[field]='unrelated';
    assert.equal(recoveredReinterpretationEdit(wrong,pending),null,field);
  }
  source.compositionDraftMaterial.alternatives.push({...structuredClone(successor),id:'another-successor'});
  assert.equal(recoveredReinterpretationEdit(source,pending),null,'ambiguous receipt cannot choose one');
});


test('Audio Plan guidance is per saved step and keeps melody/chord inputs distinct from texture direction',async()=>{
  const source=await readFile(new URL('../src/lib/workspace/SongAudioActions.svelte',import.meta.url),'utf8');
  assert.match(source,/action.kind === 'audio_plan'.*action.steps/s);assert.match(source,/step.scoreCoverage/);
  assert.match(source,/Parts left for the generator to arrange/);assert.match(source,/written note and hit patterns are not directly performed/);
});
