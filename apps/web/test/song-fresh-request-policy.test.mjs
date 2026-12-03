// Focused production-policy and actual submit-handler tests. All external
// boundaries are synthetic; no provider, persistence, build or browser is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {hasObservedAuthoringTerminal,blocksFreshSongAudioRequest,blocksSiblingSongAudioContinuation} from '../src/lib/workspace/song-fresh-request-policy.ts';
import {continuationOutstanding} from '../src/lib/workspace/audio-plan-continuation-observation.ts';

const songId='22222222-2222-4222-8222-222222222222';
const actionId='11111111-1111-4111-8111-111111111111';
const revisionId='33333333-3333-4333-8333-333333333333';
const freshKey='44444444-4444-4444-8444-444444444444';
const sha='a'.repeat(64);
const action=()=>({id:actionId,songId,kind:'audio_plan',status:'outcome_unknown',canContinue:false,
  activeStepId:'write_song',error:{code:'composer_incomplete',message:'Historical incomplete response'},
  idempotencyKey:'unchanged-old-key',baseRevisionId:revisionId,
  steps:[{id:'write_song',status:'running'}],
  terminalObservation:{version:'song-authoring-terminal-observation-v1',kind:'composer_output_limit_terminal',
    songId,actionId,activeStepId:'write_song',attemptId:'unit:lurch_riff',responseId:'response-terminal',
    requestSha256:sha,recordSha256:sha,evidenceSha256:sha,outstandingExecution:false,observationOnly:true}});
const workspace=await readFile(new URL('../src/lib/workspace/SongWorkspace.svelte',import.meta.url),'utf8');
const expression=name=>{
  const found=workspace.match(new RegExp(`\\$:\\s+${name} = ([\\s\\S]*?);`));
  assert.ok(found,`Production declaration ${name} exists`);return `${name} = ${found[1]};`;
};
const policySource=['songAudioLocalEdits','songAudioInFlight','songAudioBlocksFreshRequest','humanRequestReady','humanCanAudition','humanCanPropose','freshRequestNotice','canKeepSongAudio','canResumeSongAudio','canKeepAudioPlan','canRecoverSongAudio'].map(expression).join('\n');
const brief='Synthetic exact user brief. '.padEnd(459,'x');
function context(overrides={}) {
  const selected=action();
  return {sourceSelectionStatus:'ready',durableProposalInFlight:false,coproducerMessage:brief,
    outlineRecoveryUncertain:false,outlineRecoveryRefreshing:false,coproducerAction:'',planSaving:false,audioCreateWorking:false,
    songAudioBusy:false,songAudioReadPending:false,songAudioError:'',reviewedPlanDirty:false,reviewedPlanWorking:false,
    humanArrangementDirty:false,legacyArrangementDirty:false,coproducerUnsavedPlanEdits:false,durableState:'ready',
    openedSong:{id:songId},planStatus:'ready',coproducerHistoryState:'ready',planError:'',
    durablePlan:{currentRevision:{id:revisionId,document:{}}},requestMode:'create',alternativeEditTarget:null,
    alternativeEditState:null,scoreFocused:false,conversationScope:'song',coproducerContextChosenByUser:false,rationalSelection:null,
    songAudioLoading:false,invalidProposalRevisionInFlight:false,songAudioUncertain:false,pendingSongAudio:null,
    serverPendingSongAudioKeys:[],songAudioActions:[selected],songAudioAction:selected,songAudioLocalEdits:false,audioCreateDisabled:false,
    blocksFreshSongAudioRequest,blocksSiblingSongAudioContinuation,continuationOutstanding,sameAudioId:(a,b)=>!!a&&!!b&&a.toLowerCase()===b.toLowerCase(),...overrides};
}
function gates(overrides={}) { const state=vm.createContext(context(overrides));vm.runInContext(policySource,state);return state; }

test('exact server observation permits only a separate fresh Simple request without changing history',()=>{
  const saved=action(),before=JSON.stringify(saved);
  assert.equal(hasObservedAuthoringTerminal(saved,songId),true);
  assert.equal(blocksFreshSongAudioRequest(saved,songId),false);
  const state=gates({songAudioActions:[saved],songAudioAction:saved});
  assert.equal(state.songAudioInFlight,true);assert.equal(state.songAudioBlocksFreshRequest,false);
  assert.equal(state.humanCanPropose,true);assert.equal(state.humanCanAudition,false);
  for(const key of ['canKeepSongAudio','canKeepAudioPlan','canResumeSongAudio','canRecoverSongAudio'])assert.equal(state[key],false,key);
  assert.match(state.freshRequestNotice,/separate request, not a retry/);
  assert.equal(JSON.stringify(saved),before);
});

test('a different terminal authoring action cannot strand an exactly resumable selected Plan',()=>{
  const sibling=action(), selected={...action(),id:freshKey,status:'blocked',canContinue:true,
    steps:[{id:'save_retained_native_audio',status:'running'}],activeStepId:'save_retained_native_audio',
    keepBaseRevisionId:revisionId,error:{code:'InvalidRange'},
    nativeResultRecovery:{kind:'source_development_retained_result'}};
  delete selected.terminalObservation;
  const before=JSON.stringify([selected,sibling]);
  const state=gates({songAudioActions:[sibling,selected],songAudioAction:selected});
  assert.equal(blocksSiblingSongAudioContinuation(sibling,songId),false);
  assert.equal(state.canResumeSongAudio,true);
  assert.equal(state.songAudioInFlight,true,'global Keep/fresh-flight policy is not rewritten');
  assert.equal(gates({songAudioActions:[sibling,selected],songAudioAction:sibling}).canResumeSongAudio,false,'terminal sibling itself never gains Continue');
  assert.equal(JSON.stringify([selected,sibling]),before);
  const blocked=[{songAudioLoading:true},{songAudioError:'524'},{songAudioReadPending:true},{songAudioUncertain:true},
    {planStatus:'loading'},{planError:'stale read'},{songAudioBusy:true},{coproducerAction:'creating'},{planSaving:true},
    {reviewedPlanDirty:true},{reviewedPlanWorking:true},{audioCreateWorking:true},{invalidProposalRevisionInFlight:true},
    {outlineRecoveryUncertain:true},{outlineRecoveryRefreshing:true},
    {durablePlan:{currentRevision:{id:actionId,document:{}}}},
    {songAudioAction:{...selected,canContinue:false}},{songAudioAction:{...selected,audioPlanContinuation:{status:'pending'}}}];
  for(const change of blocked)assert.equal(gates({songAudioActions:[sibling,selected],songAudioAction:selected,...change}).canResumeSongAudio,false,JSON.stringify(change));
});

test('sibling Continue checks full terminal evidence and every genuinely outstanding execution',()=>{
  const selected={...action(),id:freshKey,status:'blocked',canContinue:true,keepBaseRevisionId:revisionId};
  const changes=[a=>delete a.terminalObservation,a=>a.songId=revisionId,a=>a.canContinue=true,
    ...['version','kind','songId','actionId','activeStepId','attemptId','responseId','requestSha256','recordSha256','evidenceSha256','outstandingExecution','observationOnly'].map(field=>a=>delete a.terminalObservation[field]),
    a=>a.terminalObservation.recordSha256='bad',a=>a.terminalObservation.outstandingExecution=true,
    a=>a.audioPlanContinuation={status:'pending'},a=>a.continuationReadback={status:'unconfirmed'},
    a=>a.steps.push({id:'other',status:'running'}),a=>a.children=[{status:'queued'}],
    a=>a.childExecution={observation:'unavailable'},a=>a.sourceSoundReview={preview:{status:'running'}},
    a=>a.transcriptionObservation={status:'completed',observationPending:true}];
  for(const change of changes){const sibling=action();change(sibling);assert.equal(blocksSiblingSongAudioContinuation(sibling,songId),true);assert.equal(gates({songAudioActions:[selected,sibling],songAudioAction:selected}).canResumeSongAudio,false);}
  for(const status of ['prepared','queued','running']){const sibling={...action(),status};assert.equal(blocksSiblingSongAudioContinuation(sibling,songId),true);}
  const terminalWithLiveChild={...action(),status:'blocked',steps:[{id:'other',status:'running'}]};
  assert.equal(blocksSiblingSongAudioContinuation(terminalWithLiveChild,songId),true,'terminal parent label does not hide a live child');
});

test('all absent, malformed, wrong-identity and non-observation evidence fails closed',()=>{
  const changes=[a=>delete a.terminalObservation,a=>a.canContinue=undefined,a=>a.canContinue=true,
    a=>a.error.code='composer_stream_failed',a=>a.kind='delegated_composition',
    a=>a.songId=freshKey,a=>a.activeStepId='other_step',
    ...['version','kind','songId','actionId','activeStepId','attemptId','responseId','requestSha256','recordSha256','evidenceSha256','outstandingExecution','observationOnly'].map(field=>a=>delete a.terminalObservation[field]),
    a=>a.terminalObservation.songId=freshKey,a=>a.terminalObservation.actionId=freshKey,
    a=>a.terminalObservation.activeStepId='other_step',a=>a.terminalObservation.version='unknown',
    a=>a.terminalObservation.kind='unverified',a=>a.terminalObservation.outstandingExecution=true,
    a=>a.terminalObservation.observationOnly=false,a=>a.terminalObservation.evidenceSha256='not-a-hash',
    a=>a.terminalObservation.responseId=' ',a=>a.terminalObservation.attemptId=' ambiguous '];
  for(const change of changes){const saved=action();change(saved);assert.equal(hasObservedAuthoringTerminal(saved,songId),false,JSON.stringify(saved));assert.equal(blocksFreshSongAudioRequest(saved,songId),true);}
});

test('unknown transport, active generation and local/server continuation are never exempted',()=>{
  const changes=[
    a=>a.continuationReadback={status:'unconfirmed'},a=>a.audioPlanContinuation={status:'pending'},a=>a.audioPlanContinuation={status:'unconfirmed'},
    a=>a.childExecution={observation:'unavailable'},a=>a.childExecution={observation:'not_found'},
    a=>a.childExecution={observation:'available',generationStatus:'running'},
    a=>a.childExecution={observation:'available',generationStatus:'completed',jobId:'job',jobStatus:'outcome_unknown'},
    a=>a.childExecution={observation:'available',generationStatus:'completed',jobId:'job',jobStatus:null},
    a=>a.sourceSoundRecovery={candidate:{status:'prepared'}},a=>a.sourceSoundReview={preview:{status:'running'}},
    a=>a.sourceSoundReview={previews:[{status:'outcome_unknown'}]},
    a=>a.transcriptionObservation={status:'outcome_unknown'},a=>a.transcriptionObservation={status:'completed',observationPending:true},
    a=>a.transcriptionObservation={status:'completed',execution:{observationPending:true}},
    a=>a.transcriptionObservation={status:'completed',execution:{status:'running'}},
    a=>a.steps.push({id:'other_step',status:'running'}),a=>a.children=[{status:'outcome_unknown'}]
  ];
  for(const change of changes){const saved=action();change(saved);assert.equal(blocksFreshSongAudioRequest(saved,songId),true,JSON.stringify(saved));assert.equal(gates({songAudioActions:[saved]}).humanCanPropose,false);}
  for(const status of ['prepared','queued','running']){const saved={...action(),status};assert.equal(blocksFreshSongAudioRequest(saved,songId),true);}
});

test('every other unresolved request, admission and read blocks the independent request',()=>{
  for(const status of ['prepared','queued','running','outcome_unknown']){
    const other={...action(),id:freshKey,status};delete other.terminalObservation;
    assert.equal(gates({songAudioActions:[action(),other]}).humanCanPropose,false,status);
  }
  for(const overrides of [{songAudioUncertain:true},{pendingSongAudio:{idempotencyKey:'pending'}},{serverPendingSongAudioKeys:['pending']},
    {invalidProposalRevisionInFlight:true},{songAudioLoading:true},{songAudioReadPending:true},{songAudioError:'read failed'}])assert.equal(gates(overrides).humanCanPropose,false,JSON.stringify(overrides));
});

test('terminal-labelled sibling never hides an active child, source preview, transcription or step',()=>{
  const children=[{childExecution:{observation:'available',generationStatus:'running'}},
    {sourceSoundReview:{preview:{status:'running'}}},{sourceSoundRecovery:{candidate:{status:'outcome_unknown'}}},
    {transcriptionObservation:{status:'running'}},{steps:[{id:'live_step',status:'running'}]},
    {children:[{status:'outcome_unknown'}]}];
  for(const status of ['blocked','succeeded','failed','cancelled','kept'])for(const child of children){
    const sibling={...action(),id:freshKey,status,steps:[],...child};delete sibling.terminalObservation;
    assert.equal(blocksFreshSongAudioRequest(sibling,songId),true,JSON.stringify(sibling));
    assert.equal(gates({songAudioActions:[action(),sibling]}).humanCanPropose,false);
  }
});

test('backend-generated projection fixture connects to the production frontend gate',async()=>{
  // Generated by inspectAudioPlanTerminalObservation from its synthetic backend
  // test fixture, not a handwritten permission or a live acceptance receipt.
  const fixture=JSON.parse(await readFile(new URL('./fixtures/authoring-terminal-projection.json',import.meta.url),'utf8'));
  const before=JSON.stringify(fixture);
  assert.equal(hasObservedAuthoringTerminal(fixture.action,fixture.songId),true);
  assert.equal(blocksFreshSongAudioRequest(fixture.action,fixture.songId),false);
  assert.equal(gates({songAudioActions:[fixture.action],songAudioAction:fixture.action}).humanCanPropose,true);
  assert.equal(JSON.stringify(fixture),before);
  fixture.action.audioPlanContinuation={status:'unconfirmed'};
  assert.equal(blocksFreshSongAudioRequest(fixture.action,fixture.songId),true);
});

test('fresh create always checks all history even when no parent has an in-flight label',()=>{
  const selected={...action(),status:'blocked',steps:[{id:'write_song',status:'blocked'}]};delete selected.terminalObservation;
  for(const detail of [{steps:[{id:'other_step',status:'running'}]},
    {childExecution:{observation:'available',generationStatus:'running'}},
    {sourceSoundReview:{preview:{status:'running'}}},{transcriptionObservation:{status:'running'}}]){
    const sibling={...selected,id:freshKey,...detail};
    const state=gates({songAudioActions:[selected,sibling],songAudioAction:selected});
    assert.equal(state.songAudioInFlight,false,'overall terminal labels do not imply no child work');
    assert.equal(state.songAudioBlocksFreshRequest,true);
    assert.equal(state.humanCanPropose,false,'separate create must not bypass the all-history guard');
    assert.equal(gates({songAudioActions:[selected,sibling],songAudioAction:selected,requestMode:'plan'}).humanCanPropose,true,'nonfresh Plan behavior unchanged');
    assert.equal(gates({songAudioActions:[selected,sibling],songAudioAction:selected,alternativeEditTarget:{selection:{}}}).humanCanPropose,true,'alternative-edit behavior unchanged');
  }
  const ready=gates({songAudioActions:[selected],songAudioAction:selected});
  assert.equal(ready.songAudioInFlight,false);assert.equal(ready.songAudioBlocksFreshRequest,false);assert.equal(ready.humanCanPropose,true);
  const refreshing=gates({songAudioActions:[selected],songAudioAction:selected,songAudioLoading:true});
  assert.equal(refreshing.songAudioInFlight,false);assert.equal(refreshing.humanCanPropose,false,'same-Song refresh cannot reuse stale all-history inventory');
  assert.equal(gates({songAudioActions:[selected],songAudioAction:selected,songAudioLoading:true,requestMode:'plan'}).humanCanPropose,true,'Plan behavior is unchanged');
  assert.equal(gates({songAudioActions:[selected],songAudioAction:selected,songAudioLoading:true,alternativeEditTarget:{selection:{}}}).humanCanPropose,true,'alternative-edit behavior is unchanged');
});

test('ordinary source, dirty, busy, loading and scope controls remain enforced',()=>{
  const blocked={sourceSelectionStatus:['invalid','checking'],durableProposalInFlight:[true],coproducerMessage:['','   '],
    outlineRecoveryUncertain:[true],outlineRecoveryRefreshing:[true],coproducerAction:['creating'],planSaving:[true],audioCreateWorking:[true],songAudioBusy:[true],
    reviewedPlanDirty:[true],reviewedPlanWorking:[true],humanArrangementDirty:[true],legacyArrangementDirty:[true],coproducerUnsavedPlanEdits:[true],
    durableState:['loading-song','loading-projects','loading-songs'],planStatus:['loading','error'],coproducerHistoryState:['loading','error'],planError:['read failed'],
    alternativeEditState:[{error:'invalid alternative'}],alternativeEditTarget:[{selection:{}}],requestMode:['plan']};
  for(const [key,values] of Object.entries(blocked))for(const value of values)assert.equal(gates({[key]:value}).humanCanPropose,false,`${key}=${JSON.stringify(value)}`);
  assert.equal(gates({scoreFocused:true,conversationScope:'selected-section',rationalSelection:{revisionId,allowedChanges:[]}}).humanCanPropose,false);
});

test('ordinary completed work and normal Plan/audition eligibility are unchanged',()=>{
  for(const status of ['blocked','succeeded','failed','cancelled','kept']){
    const saved={...action(),status};delete saved.terminalObservation;
    const state=gates({songAudioActions:[saved],requestMode:'plan'});
    assert.equal(state.songAudioInFlight,false);assert.equal(state.humanCanAudition,true);assert.equal(state.humanCanPropose,true);assert.equal(state.freshRequestNotice,'');
  }
  assert.match(workspace,/songAudioInFlight = invalidProposalRevisionInFlight \|\| songAudioUncertain \|\| songAudioActions\.some\(item => continuationOutstanding\(item\) \|\| \['prepared','queued','running','outcome_unknown'\]\.includes\(item.status\)\);/);
  assert.ok(workspace.includes("notice={alternativeEditState?.error || [coproducerNotice, freshRequestNotice].filter(Boolean).join(' ')}"));
});

test('actual production submit preserves the exact brief/sources and dispatches once only after an explicit call',async()=>{
  const start=workspace.indexOf('  async function submitConversation(audition = false) {');
  const end=workspace.indexOf('  async function submitCoproducerMessage()',start);
  assert.ok(start>=0&&end>start);
  const handler=stripTypeScriptTypes(workspace.slice(start,end));
  let releaseCatalog;
  const catalog=new Promise(resolve=>{releaseCatalog=resolve;});
  const sent=[],stored=[],reconciled=[],refreshes=[];
  const sources=[{id:'guitar',kind:'audio_asset',role:'musical_material',startSample:0,endSample:24262656},
    {id:'mouth',kind:'audio_asset',role:'musical_material',startSample:0,endSample:12000000}];
  const saved=action(),before=JSON.stringify(saved);
  const state=gates({songAudioActions:[saved],songAudioAction:saved});
  Object.assign(state,{structuredClone,crypto:{randomUUID:()=>freshKey},appliedSourceSelections:sources,
    humanCompositionSelectionExplicit:false,coproducerContext:{kind:'song',id:songId},coproducerHistory:{messages:[]},
    conversationLyrics:'',conversationReferences:'',conversationStyle:'',newSongName:'',newSongCreationKey:'',coproducerNotice:'',
    conversationContextSnapshot:()=>({kind:'song',id:songId}),sourceSelectionsRequest:values=>structuredClone(values),
    getAudioWorkbenchCatalog:()=>catalog,sourceSelectionIsCurrent:()=>true,
    localStorage:{setItem:(key,value)=>stored.push([key,value])},songAudioStorageKey:id=>`request:${id}`,
    executeSongConversation:async(...args)=>{sent.push(args);return {};},
    acceptSongConversationResult:async(...args)=>{reconciled.push(args);},refreshSongAudio:owner=>{refreshes.push(owner);},
    clearRejectedSongAudio:()=>assert.fail('No rejection expected'),loadDurablePlan:()=>assert.fail('No failed read expected'),
    loadCoproducerHistory:()=>assert.fail('No failed history expected'),coproducerFailureText:error=>String(error)});
  vm.runInContext(handler,state);
  assert.equal(sent.length,0);assert.equal(stored.length,0);
  const first=state.submitConversation();assert.equal(state.coproducerAction,'creating');
  const duplicate=state.submitConversation();await duplicate;assert.equal(sent.length,0);
  releaseCatalog({});await first;
  assert.equal(sent.length,1);assert.equal(stored.length,1);assert.equal(reconciled.length,1);assert.equal(refreshes.length,1);
  assert.equal(sent[0][0],songId);assert.equal(sent[0][2],freshKey);assert.notEqual(sent[0][2],saved.idempotencyKey);
  const input=sent[0][1];assert.equal(input.message,brief);assert.equal(input.message.length,459);assert.equal(input.baseRevisionId,revisionId);
  assert.equal(JSON.stringify(input.sourceSelections),JSON.stringify(sources));assert.equal(input.executionPolicy,'delegated');
  assert.equal('terminalObservation' in input,false);assert.equal(JSON.stringify(saved),before);
  assert.equal(state.coproducerAction,'');assert.equal(state.songAudioUncertain,true);
  vm.runInContext(policySource,state);assert.equal(state.humanCanPropose,false,'pending readback blocks another request');
});
