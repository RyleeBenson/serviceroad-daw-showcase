import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchPhaseARoute} from '../src/phase-a-api.mjs';
import {selectCompositionCitationRepairRecovery} from '../src/composition-citation-repair-recovery.mjs';
import {citationRecoveryFixture} from './helpers/citation-repair-recovery-fixture.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value));
const clone=value=>structuredClone(value);
const encoded=value=>JSON.stringify(value).slice(1,-1);
function fixture(){
  const f=citationRecoveryFixture();
  f.run.state=selectCompositionCitationRepairRecovery({run:f.run,...f.selection});
  f.run.leaseToken='CURRENT-LEASE-MUST-NOT-LEAVE-SERVER';
  f.run.leaseExpiresAt='2026-10-08T09:00:00.000Z';
  const providerAttempts=[{id:crypto.randomUUID(),runId:f.run.id,attemptId:f.selection.failedRepairAttemptId,stage:f.run.state.attempts[1].stage,eventType:'failed',payload:f.failedReceipt.payload,payloadSha256:f.failedReceipt.payloadSha256}];
  const options={song:async()=>({id:f.run.songId}),repo:{getCompositionRun:async()=>f.run,listCompositionRuns:async()=>[f.run],cancelCompositionRun:async()=>f.run,listCompositionProviderAttempts:async()=>providerAttempts},compositionEvidence:{}};
  return {...f,options,providerAttempts,path:`/v1/songs/${f.run.songId}/composition-runs/${f.run.id}`};
}
function assertPrivate(f,result){
  const run=result.body.run??result.body.runs?.find(run=>run.id===f.run.id),json=JSON.stringify(result.body);
  for(const value of [f.run.leaseToken,f.failedReceipt.payload.evidence.stream.partialText,f.failedStartedReceipt.payload.leaseToken,f.failedReceipt.payload.evidence.instructions,f.sourceReceipt.payload.evidence.instructions])
    assert.ok(!json.includes(encoded(value)),`private provider or lease material must not enter the response`);
  for(const key of ['citationRepairRecoveryDecisions','sourceReceipt','failedStartedReceipt','failedReceipt','sourceRequest','repairRequest','originalConformanceInput','evidenceSummary','evidenceRef','providerError','partialText'])
    assert.ok(!json.includes(`"${key}":`),`${key} is server-side evidence`);
  if(run){
    assert.equal(run.leaseToken,undefined);
    assert.equal(run.stateSha256,hash(f.run.state),'identity is the complete canonical state, before projection');
    assert.equal(run.state.citationRepairRecoveryMode.id,f.run.state.citationRepairRecoveryMode.id);
    assert.equal(run.state.citationRepairRecoveryMode.recoveryAttemptId,f.run.state.citationRepairRecoveryMode.recoveryAttemptId);
    assert.equal(run.leaseExpiresAt,f.run.leaseExpiresAt,'lease expiry remains available for progress UI');
    assert.deepEqual(run.state.planDocument.musicalPlan,f.run.state.planDocument.musicalPlan);
    assert.deepEqual(run.state.units,f.run.state.units.map(unit=>({occurrenceId:unit.occurrenceId})));
  }
}
for(const action of ['detail','list','cancel'])test(`selected citation ${action} response exposes only public progress`,async()=>{
  const f=fixture(),before=stableJson(f.run),beforeAttempts=stableJson(f.providerAttempts);
  const request=action==='list'?{method:'GET',pathname:f.path.slice(0,f.path.lastIndexOf('/'))}:{method:action==='cancel'?'POST':'GET',pathname:f.path+(action==='cancel'?'/cancel':'')};
  const result=await dispatchPhaseARoute(request,f.options);
  assertPrivate(f,result);
  assert.equal(stableJson(f.run),before,'projection must not mutate canonical receipt evidence');
  assert.equal(stableJson(f.providerAttempts),beforeAttempts);
  if(result.body.providerAttempts){assert.equal(result.body.providerAttempts[0].payload,undefined);assert.equal(result.body.providerAttempts[0].eventType,'failed');}
});
for(const action of ['restore-correction-proof','restore-selection-proof','resume','review','create-reused','recover-saved-section-response','retry-unknown-section'])test(`selected citation ${action} response uses the same projection`,async()=>{
  // Repository admission is deliberately stubbed here: these tests cover every
  // transport return shape, not permission to perform another action after selection.
  const f=fixture(),attemptId=crypto.randomUUID(),decisionId=crypto.randomUUID();
  f.options.start=async()=>{};
  Object.assign(f.options.repo,{
    restoreCompositionRunCorrectionProof:async()=>f.run,restoreCompositionRunManualSelectionProof:async()=>f.run,
    claimCompositionRun:async()=>f.run,createCompositionRun:async()=>({run:f.run,reused:true}),
    recordCompositionUnknownStreamDecision:async()=>({stateSha256:hash(f.run.state),decision:{id:decisionId,decisionSha256:'a'.repeat(64),attemptId,stage:'occurrence:ending',occurrenceId:'ending'}})
  });
  f.run.state.unknownStreamAttachments=[{retryAttemptId:attemptId,sourceAttemptId:f.selection.sourceAttemptId,stage:'occurrence:ending',occurrenceId:'ending',attachmentSha256:'b'.repeat(64)}];
  f.options.compositionEvidence.readEvent=async()=>({fixture:true});
  const before=stableJson(f.run),body={baseRevisionId:f.run.state.baseRevisionId,reviewId:f.run.reviewId};
  if(action.startsWith('restore-'))Object.assign(body,{decisionId,expectedStateSha256:hash(f.run.state),sourceState:clone(f.run.state)});
  if(action==='review')Object.assign(body,{expectedStateSha256:hash(f.run.state),reason:'Review retained score.'});
  if(action==='create-reused')body.idempotencyKey='existing-submission-key';
  if(action==='recover-saved-section-response'||action==='retry-unknown-section')Object.assign(body,{attemptId,expectedStateSha256:hash(f.run.state),...(action==='retry-unknown-section'?{acknowledgeUnknownOutcome:true,reason:'Retry once.'}:{})});
  const result=await dispatchPhaseARoute({method:'POST',pathname:action==='create-reused'?f.path.slice(0,f.path.lastIndexOf('/')):`${f.path}/${action}`,body},f.options);
  assertPrivate(f,result);assert.equal(stableJson(f.run),before);
});
test('selected progress removes nested history, attempt evidence and unexpected top-level provider data',async()=>{
  const f=fixture(),privateData={sourceReceipt:f.sourceReceipt,failedReceipt:f.failedReceipt,leaseToken:f.run.leaseToken};
  f.run.privateProviderData=privateData;
  f.run.state.continuationRecoverySourceFrames=[{sourceState:{history:[privateData],citationRepairRecoveryMode:clone(f.run.state.citationRepairRecoveryMode)}}];
  f.run.state.semanticRepairHistory=[privateData];
  f.run.state.manualRecoveryMode={mode:'manual_only',decisionId:crypto.randomUUID(),history:privateData};
  f.run.state.unitRecoveryDecisions=[{id:crypto.randomUUID(),status:'pending',source:{mode:'validation_failed',occurrenceId:'ending',attemptId:crypto.randomUUID(),history:privateData},reason:'Correct the note.'}];
  f.run.state.attempts[0].evidence=f.sourceReceipt.payload.evidence;
  f.run.state.attempts[0].error={code:'saved_error',message:'Saved error.',privateData};
  f.run.state.failure={code:'saved_failure',message:'Saved failure.',privateData};
  const before=stableJson(f.run);
  for(const pathname of [f.path,f.path.slice(0,f.path.lastIndexOf('/'))]){
    const result=await dispatchPhaseARoute({method:'GET',pathname},f.options);
    assertPrivate(f,result);assert.ok(!JSON.stringify(result).includes('privateData'));assert.ok(!JSON.stringify(result).includes('privateProviderData'));
  }
  assert.equal(stableJson(f.run),before);
});
test('mixed list and nonselected legacy detail preserve existing recovery evidence',async()=>{
  const f=fixture(),legacy=clone(f.run);legacy.id=crypto.randomUUID();legacy.leaseToken='legacy-fixture-lease';delete legacy.state.citationRepairRecoveryMode;delete legacy.state.citationRepairRecoveryDecisions;
  legacy.state.attempts[0].evidence={ownerDiagnostic:'legacy evidence'};
  f.options.repo.listCompositionRuns=async()=>[legacy,f.run];
  const list=await dispatchPhaseARoute({method:'GET',pathname:f.path.slice(0,f.path.lastIndexOf('/'))},f.options);
  assertPrivate(f,list);assert.equal(list.body.runs[0].state.citationRepairRecoveryMode,undefined);
  f.options.repo.getCompositionRun=async()=>legacy;
  const detail=await dispatchPhaseARoute({method:'GET',pathname:f.path},f.options);
  assert.deepEqual(detail.body.run,legacy);assert.deepEqual(detail.body.providerAttempts,f.providerAttempts);
});
test('saved-score response preserves complete editable music and canonical selected-state hash',async()=>{
  const f=fixture(),result=await dispatchPhaseARoute({method:'GET',pathname:`${f.path}/score`},f.options);
  assertPrivate(f,result);assert.deepEqual(result.body.composition,f.run.state.composition);assert.equal(result.body.stateSha256,hash(f.run.state));
});

function correctionFixture(){
  const f=fixture(),unit=clone(f.run.state.units[0]),attemptId=crypto.randomUUID();
  const receipt={output:clone(unit),evidence:{status:'completed',httpStatus:200,requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(unit)}]}]}};
  f.run.state.units=[];
  f.run.state.attempts.push({id:attemptId,stage:'occurrence:ending',attempt:0,status:'failed',validationFailed:true,output:clone(unit),outputSha256:hash(unit)});
  f.options.compositionEvidence.readCompleted=async({attemptId:id})=>id===attemptId?receipt:null;
  f.options.repo.updateCompositionRunRecovery=async({expectedStateSha256,transform})=>{
    assert.equal(expectedStateSha256,hash(f.run.state));
    f.run.state=await transform(clone(f.run));return f.run;
  };
  return {...f,unit,attemptId};
}
for(const action of ['keep-correction','dismiss-correction'])test(`selected citation correction GET, proposal and ${action} retain editable results without private recovery history`,async()=>{
  const f=correctionFixture();
  const candidateResponse=await dispatchPhaseARoute({method:'GET',pathname:`${f.path}/correction`},f.options);
  const candidate=candidateResponse.body.candidate;
  assertPrivate(f,candidateResponse);
  const correctedUnit=clone(f.unit);correctedUnit.events[0].midi=62;
  const proposalResponse=await dispatchPhaseARoute({method:'POST',pathname:`${f.path}/correction`,body:{attemptId:f.attemptId,candidateSha256:candidate.candidateSha256,expectedStateSha256:candidate.runStateSha256,correctedUnit,reason:'Change the held pitch.'}},f.options);
  assertPrivate(f,proposalResponse);
  assert.equal(proposalResponse.body.runStateSha256,hash(f.run.state));
  assert.equal(proposalResponse.body.proposal.correctedUnit.events[0].midi,62);
  const pending=await dispatchPhaseARoute({method:'GET',pathname:`${f.path}/correction`},f.options);
  assertPrivate(f,pending);assert.equal(pending.body.proposal.id,proposalResponse.body.proposal.id);
  const proposal=proposalResponse.body.proposal;
  const result=await dispatchPhaseARoute({method:'POST',pathname:`${f.path}/${action}`,body:{proposalId:proposal.id,proposalSha256:proposal.proposalSha256,expectedStateSha256:hash(f.run.state)}},f.options);
  assertPrivate(f,result);assert.equal(result.body.runStateSha256,hash(f.run.state));
  assert.equal(result.body.run.state.unitRecoveryDecisions[0].status,action==='keep-correction'?'kept':'dismissed');
});
