import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const beat=n=>({n,d:1});
const id=()=>randomUUID();

function unit(occurrenceId,extra={}){
  return {occurrenceId,voices:[{id:`${occurrenceId}:voice`,partId:'keys',name:'Keys',kind:'pitched'}],events:[{id:`${occurrenceId}:entry`,partId:'keys',voiceId:`${occurrenceId}:voice`,startBeat:beat(0),durationBeats:beat(1),kind:'note',midi:60}],harmony:[],motifs:[],grooveMap:[],...extra};
}

function runFixture(attempts=[]){
  return {id:id(),songId:id(),reviewId:id(),leaseToken:'lease-1',state:{
    baseRevisionId:id(),planSha256:'plan-sha256',referenceSetSha256:'refs-sha256',
    planDocument:{musicalPlan:{parts:[{id:'keys',kind:'pitched'}],motifs:[],referenceUses:[],occurrences:[
      {id:'opening',startBeat:beat(0),durationBeats:beat(1),transitionIntent:'Carry the phrase'},
      {id:'ending',startBeat:beat(1),durationBeats:beat(1),transitionIntent:''}
    ],ending:{intent:'End together'}}},references:[],palette:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Keep the two phrases connected.'},
    units:[unit('opening')],attempts:structuredClone(attempts),failure:null
  }};
}

function memoryEvidenceStore(){
  const entries=new Map();
  const key=({runId,attemptId,eventType})=>`${runId}:${attemptId}:${eventType}`;
  const store={
    entries,
    async append(event){
      const index=key(event),serialized=stableJson(event.payload),existing=entries.get(index);
      if(existing&&existing.serialized!==serialized)throw new Error(`Conflicting immutable test receipt for ${event.eventType}.`);
      entries.set(index,{serialized,payload:structuredClone(event.payload)});
    },
    async recover(identity){
      if(entries.has(key({...identity,eventType:'validation_failed'})))return null;
      return store.readCompleted(identity);
    },
    async readCompleted(identity){
      const event=entries.get(key({...identity,eventType:'completed'}));
      return event?structuredClone(event.payload):null;
    }
  };
  return store;
}

function optionsFor({evidenceStore=memoryEvidenceStore(),invoke,repo={},validateUnit=value=>value}={}){
  const checkpoints=[],saved=[];
  return {checkpoints,saved,evidenceStore,options:{
    evidenceStore,
    invoke,
    validateUnit,
    assemble:({units})=>({schemaVersion:3,events:[],units:structuredClone(units)}),
    repo:{
      checkpointCompositionRun:async input=>{checkpoints.push(structuredClone(input));return true;},
      recordCompositionProviderAttempt:async input=>({id:`event-${input.attemptNumber}-${input.eventType}`}),
      ...repo
    },
    begin:async()=>({thread:{id:'thread'},message:{id:'message'}}),
    save:async input=>{saved.push(input);return{proposal:{id:'proposal'}};}
  }};
}

const completedEvidence={status:'completed',outcome:'completed',providerRequestId:'receipt-1'};

test('a crashed invalid completion receipt becomes one persisted targeted repair input',async()=>{
  // New provider attempts use the V3 wire contract even when this suite injects its musical validator.
  // Keep wire-only motif slots in provider receipts; the real compiler removes them from canonical units.
  const run=runFixture(),store=memoryEvidenceStore(),invalid={...unit('ending',{marker:'retained-invalid-candidate'}),requiredMotifPlacements:{}},valid=unit('ending',{marker:'repaired-candidate'});
  const durableSnapshots=[];let providerCalls=0,validationFailureCheckpoints=0;
  const first=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;return{value:invalid,evidence:completedEvidence};},validateUnit:value=>{
    if(value.marker!=='repaired-candidate')throw new Error(`Reject ${value.marker||'unmarked'} candidate.`);
    return value;
  },repo:{
    checkpointCompositionRun:async input=>{
      const rejected=input.state.attempts.some(attempt=>attempt.stage==='occurrence:ending'&&attempt.validationFailed);
      if(rejected){validationFailureCheckpoints++;throw new Error('Simulated process loss before the invalid result checkpoint.');}
      durableSnapshots.push(structuredClone(input));return true;
    }
  }});
  let crashError,crashOutcome;
  try{crashOutcome=await executeCompositionRun(run,first.options);}catch(error){crashError=error;}
  assert.match(crashError?.message||JSON.stringify(crashOutcome?.failure||{}),/process loss/);
  assert.equal(providerCalls,1);
  const persisted=structuredClone(durableSnapshots.find(snapshot=>snapshot.state.attempts.some(attempt=>attempt.stage==='occurrence:ending')).state);
  const initial=persisted.attempts.find(attempt=>attempt.stage==='occurrence:ending');
  assert.equal(initial.status,'started');
  assert.equal(initial.output,undefined,'the run checkpoint predates the provider response');
  assert.deepEqual(await store.recover({runId:run.id,attemptId:initial.id}),null,'the failed validation receipt is hidden from ordinary successful recovery');
  assert.deepEqual(await store.readCompleted({runId:run.id,attemptId:initial.id}),{output:invalid,evidence:completedEvidence});

  // A deliberate resume acknowledges the interrupted started attempt. The
  // authenticated completion receipt then supplies the exact repair candidate.
  initial.status='acknowledged_interruption';
  const resumed={...run,leaseToken:'lease-2',state:persisted};
  let repairInput, actualProviderInput;
  const recorded=[];
  const second=optionsFor({evidenceStore:store,invoke:async request=>{
    providerCalls++;
    if(providerCalls===2){actualProviderInput=structuredClone(request.input);repairInput=request.input.repair;return{value:{...valid,requiredMotifPlacements:{}},evidence:{...completedEvidence,providerRequestId:'receipt-2'}};}
    throw new Error('The persisted targeted repair is the only second request allowed.');
  },validateUnit:value=>{
    if(value.marker!=='repaired-candidate')throw new Error(`Reject ${value.marker||'unmarked'} candidate.`);
    return value;
  },repo:{recordCompositionProviderAttempt:async input=>{recorded.push(structuredClone(input));return{id:`event-${input.attemptNumber}-${input.eventType}`};}}});
  const result=await executeCompositionRun(resumed,second.options);
  assert.equal(result.proposal.id,'proposal');
  assert.equal(providerCalls,2,'the restart performs exactly one targeted repair after the completed response is recovered');
  assert.equal(repairInput.error,'Reject retained-invalid-candidate candidate.');
  assert.deepEqual(repairInput.previousOutput,invalid);
  assert.deepEqual(recorded.find(event=>event.eventType==='started'&&event.attemptNumber===1).payload.input,actualProviderInput,'the durable start pins the exact repair input sent to the provider');
  const final=second.checkpoints.at(-1).state;
  const attempts=final.attempts.filter(attempt=>attempt.stage==='occurrence:ending');
  assert.deepEqual(attempts.map(attempt=>attempt.attempt),[0,1]);
  assert.equal(attempts[0].validationFailed,true);
  assert.equal(attempts[0].recoveredFromLocalReceipt,true);
  assert.equal(attempts[1].status,'completed');
  assert.deepEqual(final.units.at(-1),valid);
  assert.equal(validationFailureCheckpoints,2,'the simulated loss happened at the invalid-result and terminal recovery checkpoints');
});

test('two persisted failed validation attempts exhaust the stage budget without another provider request',async()=>{
  const first=unit('ending',{marker:'older-invalid'}),latest=unit('ending',{marker:'latest-invalid'});
  const attempts=[first,latest].map((output,index)=>({id:id(),stage:'occurrence:ending',attempt:index,status:'failed',validationFailed:true,output,evidence:completedEvidence,error:{code:'invalid_unit',message:`Prior validation ${index} failed.`}}));
  const run=runFixture(attempts),store=memoryEvidenceStore();
  for(const attempt of attempts){
    await store.append({runId:run.id,attemptId:attempt.id,eventType:'completed',payload:{output:attempt.output,evidence:completedEvidence}});
    await store.append({runId:run.id,attemptId:attempt.id,eventType:'validation_failed',payload:{output:attempt.output,error:attempt.error,evidence:completedEvidence}});
  }
  let providerCalls=0;
  const setup=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;return{value:unit('ending'),evidence:completedEvidence};},validateUnit:value=>{
    throw new Error(`Reject ${value.marker} candidate.`);
  }});
  const result=await executeCompositionRun(run,setup.options);
  assert.equal(result.failure.code,'composition_attempt_budget_exhausted');
  assert.equal(providerCalls,0,'history from prior process executions consumes the same two-attempt limit');
  assert.equal(setup.saved.length,0);
  assert.equal(setup.checkpoints.at(-1).state.failure.code,'composition_attempt_budget_exhausted');
});

test('a valid retained completion is revalidated and reused without provider calls',async()=>{
  const run=runFixture(),valid=unit('ending',{marker:'already-complete'}),store=memoryEvidenceStore();
  const attempt={id:id(),stage:'occurrence:ending',attempt:0,status:'started'};
  run.state.attempts=[attempt];
  await store.append({runId:run.id,attemptId:attempt.id,eventType:'completed',payload:{output:valid,evidence:completedEvidence}});
  let providerCalls=0,validationCalls=0;
  const setup=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;throw new Error('The completed receipt must be reused.');},validateUnit:value=>{validationCalls++;return value;}});
  const result=await executeCompositionRun(run,setup.options);
  assert.equal(result.proposal.id,'proposal');
  assert.equal(providerCalls,0);
  assert.equal(validationCalls,1);
  const recovered=setup.checkpoints.at(-1).state.attempts.find(item=>item.id===attempt.id);
  assert.equal(recovered.recoveredFromLocalReceipt,true);
  assert.deepEqual(setup.checkpoints.at(-1).state.units.at(-1),valid);
});

test('unknown attempts require explicit acknowledgment before a single deliberate retry',async()=>{
  const unknown={id:id(),stage:'occurrence:ending',attempt:0,status:'outcome_unknown',error:{code:'outcome_unknown',message:'Transport outcome is unknown.'}};
  const run=runFixture([unknown]),store=memoryEvidenceStore();
  let providerCalls=0;
  const setup=optionsFor({evidenceStore:store,invoke:async()=>{providerCalls++;return{value:unit('ending',{marker:'after-ack'}),evidence:completedEvidence};}});
  const blocked=await executeCompositionRun(run,setup.options);
  assert.equal(blocked.failure.code,'composition_outcome_unknown');
  assert.equal(providerCalls,0,'an unknown prior dispatch is never resent automatically');

  const resumed=runFixture([{...unknown,status:'acknowledged_interruption'}]);
  resumed.id=run.id;
  resumed.state.attempts[0].id=unknown.id;
  const result=await executeCompositionRun({...resumed,leaseToken:'lease-acknowledged'},setup.options);
  assert.equal(result.proposal.id,'proposal');
  assert.equal(providerCalls,1,'acknowledgment permits one remaining bounded attempt');
  assert.deepEqual(setup.checkpoints.at(-1).state.attempts.filter(attempt=>attempt.stage==='occurrence:ending').map(attempt=>attempt.attempt),[0,1]);
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});

test('pre-dispatch admission failures remain saved and do not consume the musical repair allowance',async()=>{
  const run=runFixture(),store=memoryEvidenceStore();
  run.state.attempts=[0,1].map(index=>({id:id(),stage:'occurrence:ending',attempt:0,status:'not_dispatched',evidenceSummary:{outcome:'not_dispatched'},error:{code:'composer_admission_interrupted',message:'No dispatch.'}}));
  let calls=0;const setup=optionsFor({evidenceStore:store,invoke:async()=>{calls++;return{value:unit('ending'),evidence:completedEvidence};},validateUnit:value=>value});
  const result=await executeCompositionRun(run,setup.options);assert.equal(result.failure,undefined,JSON.stringify(result));assert.equal(calls,1);
  const attempts=setup.checkpoints.at(-1).state.attempts;assert.equal(attempts.length,3);assert.equal(attempts[2].attempt,0);assert.equal(attempts[0].status,'not_dispatched');
});
