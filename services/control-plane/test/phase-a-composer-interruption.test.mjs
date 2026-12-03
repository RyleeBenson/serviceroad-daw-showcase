import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildCompositionInterruptionDecision } from '../src/composition-interruption-recovery.mjs';
import { executeCompositionRun } from '../src/phase-a-composer.mjs';
import { planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const id=()=>randomUUID();
const hash=value=>sha256Hex(stableJson(value));
const beat=n=>({n,d:1});

function makeReceipt({runId,attemptId,eventType,payload}){
  return {schemaVersion:1,runId,attemptId,eventType,payload,payloadSha256:hash(payload)};
}

function fixture(){
  const runId=id(),songId=id(),reviewId=id(),planRevisionId=id(),attemptId=id();
  const planDocument={
    schemaVersion:1,
    musicalPlan:{
      style:'Test',brief:'Two short percussion sections.',parts:[{id:'drums',name:'Drums',role:'Pulse',kind:'percussion',required:true}],
      occurrences:[
        {id:'opening',name:'Opening',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['drums'],transitionIntent:'Carry the pulse.'},
        {id:'ending',name:'Ending',startBeat:beat(4),durationBeats:beat(4),requiredPartIds:['drums'],transitionIntent:''}
      ],
      tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
      motifs:[],lyrics:[],referenceUses:[],ending:{occurrenceId:'ending',intent:'Stop together.'},openChoices:[]
    }
  };
  const planSha256=planContentHash(planDocument),references=[];
  const failedError={code:'composer_stream_interrupted',message:'The previous response ended before completion.'};
  const attempt={
    id:attemptId,stage:'occurrence:ending',attempt:0,status:'failed',error:failedError,evidence:null,output:null,
    evidenceRef:{runId,attemptId,store:'composition-provider-evidence',localEvents:[],providerAttemptEventIds:['started-event','failed-event']}
  };
  const startedPayload={
    input:{runId,planRevisionId,planSha256,occurrenceId:'ending'},
    instructions:'Compose the approved ending section.',leaseToken:'original-lease'
  };
  const failedPayload={error:failedError,evidence:null,output:null};
  const startedReceipt=makeReceipt({runId,attemptId,eventType:'started',payload:startedPayload});
  const failedReceipt=makeReceipt({runId,attemptId,eventType:'failed',payload:failedPayload});
  attempt.evidenceRef.localEvents=[
    {eventType:'started',payloadSha256:startedReceipt.payloadSha256},
    {eventType:'failed',payloadSha256:failedReceipt.payloadSha256}
  ];
  const state={
    schemaVersion:1,baseRevisionId:planRevisionId,planSha256,referenceSetSha256:referenceSetHash(references),
    planDocument,references,palette:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Keep the pulse direct.'},
    units:[{occurrenceId:'opening',voices:[],events:[],harmony:[],motifs:[],grooveMap:[]}],
    attempts:[attempt],failure:{stage:'occurrence:ending'}
  };
  const run={id:runId,songId,reviewId,status:'review_required',state};
  const events=new Map([[`${attemptId}:started`,startedReceipt],[`${attemptId}:failed`,failedReceipt]]);
  const evidenceStore={
    async readEvent({attemptId:eventAttemptId,eventType}){
      const receipt=events.get(`${eventAttemptId}:${eventType}`);
      return receipt?structuredClone(receipt):null;
    },
    async recover(){return null;},
    async append({runId:eventRunId,attemptId:eventAttemptId,eventType,payload}){
      const key=`${eventAttemptId}:${eventType}`,receipt=makeReceipt({runId:eventRunId,attemptId:eventAttemptId,eventType,payload});
      const previous=events.get(key);
      if(previous&&stableJson(previous)!==stableJson(receipt))throw new Error('Conflicting immutable test receipt.');
      events.set(key,receipt);
    },
    async readCompleted(){return null;}
  };
  return {run,attempt,startedReceipt,failedReceipt,evidenceStore};
}

function optionsFor(fx,{invoke,checkpoints=[]}={}){
  return {
    checkpoints,
    options:{
      evidenceStore:fx.evidenceStore,
      invoke,
      validateUnit:value=>value,
      assemble:({units})=>({schemaVersion:3,units:structuredClone(units),events:[]}),
      repo:{
        async checkpointCompositionRun(input){checkpoints.push(structuredClone(input));return true;},
        async recordCompositionProviderAttempt(){return null;}
      },
      async begin(){throw new Error('The interrupted retry should not reach proposal creation.');},
      async save(){throw new Error('The interrupted retry should not publish a proposal.');}
    }
  };
}

async function persistAndClaim(fx){
  const decision=buildCompositionInterruptionDecision({
    run:fx.run,attemptId:fx.attempt.id,startedReceipt:fx.startedReceipt,failedReceipt:fx.failedReceipt,
    reason:'Review the interrupted section and permit one deliberate retry.'
  });
  fx.run.state.interruptionDecisions=[decision];
  fx.run.status='running';
  fx.run.leaseToken='claimed-lease';
  return decision;
}

test('a persisted stopped-run decision authorizes one claimed retry and is attached before dispatch',async()=>{
  const fx=fixture();
  const decision=await persistAndClaim(fx);
  const originalAttempt=structuredClone(fx.attempt);
  const checkpoints=[];let providerCalls=0;
  const setup=optionsFor(fx,{checkpoints,invoke:async({beforeDispatch})=>{
    const saved=checkpoints.at(-1)?.state;
    assert.equal(saved.interruptionAttachments.length,1,'authorization is checkpointed before provider dispatch');
    const attachment=saved.interruptionAttachments[0];
    assert.equal(attachment.decisionId,decision.id);
    assert.equal(attachment.decisionSha256,decision.decisionSha256);
    assert.equal(attachment.sourceAttemptId,fx.attempt.id);
    const retry=saved.attempts.find(attempt=>attempt.id===attachment.retryAttemptId);
    assert.equal(retry.stage,'occurrence:ending');
    assert.equal(retry.attempt,1);
    await beforeDispatch();
    providerCalls+=1;
    throw Object.assign(new Error('The deliberate retry failed after dispatch.'),{code:'test_retry_failed'});
  }});
  const first=await executeCompositionRun(fx.run,setup.options);
  assert.equal(first.failure.code,'test_retry_failed',JSON.stringify(first.failure));
  assert.equal(providerCalls,1);
  const persisted=checkpoints.at(-1).state;
  const attachment=persisted.interruptionAttachments[0];
  const {attachmentSha256,...attachmentCore}=attachment;
  assert.equal(attachmentSha256,hash(attachmentCore));
  assert.equal(persisted.attempts.filter(attempt=>attempt.stage==='occurrence:ending').length,2);
  assert.deepEqual(persisted.attempts[0],originalAttempt,'the original output-free failed attempt remains unchanged');

  // A second claimed execution sees a consumed decision and the exhausted
  // two-dispatch stage budget. It cannot reuse the decision for a third call.
  const resumed={...fx.run,status:'running',leaseToken:'next-lease',state:persisted};
  const secondSetup=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('A third provider call is forbidden.');}});
  const second=await executeCompositionRun(resumed,secondSetup.options);
  assert(second.failure?.code==='composition_attempt_failed'||second.failure?.code==='composition_attempt_budget_exhausted');
  assert.equal(providerCalls,1);
  assert.equal(secondSetup.checkpoints.at(-1).state.interruptionAttachments.length,1,'resume does not duplicate the one-use attachment');
});

test('a failed output-free attempt without a persisted decision cannot trigger a provider retry',async()=>{
  const fx=fixture();
  fx.run.status='running';fx.run.leaseToken='claimed-lease';
  let providerCalls=0;
  const setup=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('No decision was persisted.');}});
  const result=await executeCompositionRun(fx.run,setup.options);
  assert.equal(result.failure.code,'composition_attempt_failed',JSON.stringify(result.failure));
  assert.equal(providerCalls,0);
  assert.equal(setup.checkpoints.at(-1).state.interruptionAttachments,undefined);
});

test('a changed local interruption receipt rejects before checkpoint or provider work',async()=>{
  const fx=fixture();
  await persistAndClaim(fx);
  const originalState=structuredClone(fx.run.state);
  const originalReadEvent=fx.evidenceStore.readEvent;
  fx.evidenceStore.readEvent=async request=>{
    const receipt=await originalReadEvent(request);
    if(request.eventType==='failed')receipt.payloadSha256='0'.repeat(64);
    return receipt;
  };
  let providerCalls=0;const setup=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('Receipt validation should stop dispatch.');}});
  const result=await executeCompositionRun(fx.run,setup.options);
  assert.match(result.failure.message,/integrity|failed receipt|payload hash/i);
  assert.equal(providerCalls,0);
  assert.deepEqual(setup.checkpoints.at(-1).state,{...originalState,failure:setup.checkpoints.at(-1).state.failure},
    'only the failure field is added when the exact claimed snapshot is released');
  assert.equal(setup.checkpoints.at(-1).status,'review_required');
  assert.deepEqual(setup.checkpoints.at(-1).state.attempts,originalState.attempts);
});

test('a lost lease-bound failure checkpoint returns cancelled without overwriting newer state',async()=>{
  const fx=fixture();
  await persistAndClaim(fx);
  const originalState=structuredClone(fx.run.state);
  const durableRun={id:fx.run.id,leaseToken:'newer-lease',status:'running',
    state:{...structuredClone(originalState),failure:{code:'newer_worker_state'}}};
  const newerDurableState=structuredClone(durableRun.state);
  const originalReadEvent=fx.evidenceStore.readEvent;
  fx.evidenceStore.readEvent=async request=>{
    const receipt=await originalReadEvent(request);
    if(request.eventType==='failed')receipt.payloadSha256='0'.repeat(64);
    return receipt;
  };
  let offeredCheckpoint=null,providerCalls=0;
  const setup=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('CAS loss must stop dispatch.');}});
  setup.options.repo.checkpointCompositionRun=async input=>{
    offeredCheckpoint=structuredClone(input);
    if(input.id!==durableRun.id||input.leaseToken!==durableRun.leaseToken)return false;
    durableRun.state=structuredClone(input.state);durableRun.status=input.status;return true;
  };
  const result=await executeCompositionRun(fx.run,setup.options);
  assert.equal(result.failure.code,'composition_cancelled');
  assert.match(result.failure.message,/lease changed|newer run state/i);
  assert.equal(providerCalls,0);
  assert(offeredCheckpoint,'auth failure attempted a lease-bound release checkpoint');
  assert.equal(offeredCheckpoint.status,'review_required');
  assert.deepEqual(offeredCheckpoint.state.attempts,originalState.attempts);
  assert.deepEqual(fx.run.state,originalState,'the claimed snapshot itself was never mutated');
  assert.deepEqual(durableRun.state,newerDurableState,
    'the fake newer durable snapshot remains intact when its CAS rejects the stale checkpoint');
  assert.equal(durableRun.leaseToken,'newer-lease');
  assert.equal(durableRun.status,'running');
});

test('a stale run snapshot rejects the persisted decision before any state checkpoint',async()=>{
  const fx=fixture();
  await persistAndClaim(fx);
  fx.run.state.units[0].events.push({id:'unreviewed-change'});
  let providerCalls=0;const setup=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('Stale state should stop dispatch.');}});
  const result=await executeCompositionRun(fx.run,setup.options);
  assert.match(result.failure.message,/run changed after the interruption decision was reviewed/i);
  assert.equal(providerCalls,0);
  assert.equal(setup.checkpoints.length,1);
  assert.equal(setup.checkpoints[0].status,'review_required');
  assert.deepEqual(setup.checkpoints[0].state.units,fx.run.state.units);
  assert.deepEqual(setup.checkpoints[0].state.attempts,fx.run.state.attempts);
});

test('a consumed attachment rejects a tampered decision body even when its stored digest is unchanged',async()=>{
  const fx=fixture();
  const decision=await persistAndClaim(fx);
  const checkpoints=[];let providerCalls=0;
  const first=optionsFor(fx,{checkpoints,invoke:async({beforeDispatch})=>{await beforeDispatch();providerCalls+=1;throw Object.assign(new Error('Retry failed.'),{code:'retry_failed'});}});
  await executeCompositionRun(fx.run,first.options);
  const consumed=structuredClone(checkpoints.at(-1).state);
  assert.equal(consumed.interruptionAttachments[0].decisionSha256,decision.decisionSha256);
  consumed.interruptionDecisions[0].reason='tampered after the retry was attached';
  const resumed={...fx.run,status:'running',leaseToken:'next-lease',state:consumed};
  const second=optionsFor(fx,{invoke:async()=>{providerCalls+=1;throw new Error('Consumed authorization must not be reused.');}});
  const result=await executeCompositionRun(resumed,second.options);
  assert.match(result.failure.message,/immutable integrity check/i);
  assert.equal(providerCalls,1);
  assert.equal(second.checkpoints.at(-1).status,'review_required');
  assert.equal(second.checkpoints.at(-1).state.interruptionAttachments.length,1);
});

test('section request carries only the exact Plan requirements for its occurrence, including the incoming transition',async()=>{
  const runId=id(),songId=id(),reviewId=id(),planRevisionId=id();
  const planDocument={schemaVersion:2,title:'Requirement capture',musicalPlan:{
    schemaVersion:1,style:'Instrumental duo',brief:'A held motif crosses into the final chord.',durationSeconds:4,
    parts:[{id:'keys',name:'Piano',role:'Keep the low ostinato steady under the melody.',kind:'pitched',required:true}],
    occurrences:[
      {id:'opening',name:'Opening',startBeat:beat(0),durationBeats:beat(4),requiredPartIds:['keys'],harmonicIntent:'C and G remain open under the phrase.',recurringIdeaIds:['theme'],transitionIntent:'Carry the held theme note into the final chord.'},
      {id:'ending',name:'Ending',startBeat:beat(4),durationBeats:beat(4),requiredPartIds:['keys'],harmonicIntent:'Resolve the theme to C and G.',recurringIdeaIds:['theme'],transitionIntent:''}
    ],
    tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],
    motifs:[{id:'theme',description:'A two-note rising C-to-G figure, held at the boundary and resolved in the final chord.'}],
    lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'ending',intent:'End on a held C-G chord.'},openChoices:[]
  }};
  const planSha256=planContentHash(planDocument),references=[];
  const state={baseRevisionId:planRevisionId,planSha256,referenceSetSha256:referenceSetHash(references),planDocument,references,
    palette:{motifs:[{id:'theme',description:'A two-note rising figure.'}],harmonicVocabulary:['open fifth'],partVocabulary:[{partId:'keys',description:'Piano'}],developmentStrategy:'Keep the theme recognizable.'},
    units:[],attempts:[],failure:null};
  const run={id:runId,songId,reviewId,leaseToken:'lease',state};
  const captured=[],snapshots=[],receipts=new Map();
  const eventStore={
    async append({attemptId,eventType,payload}){if(eventType==='completed')receipts.set(attemptId,structuredClone(payload));},
    async recover({attemptId}){return receipts.get(attemptId)||null;},
    async readCompleted({attemptId}){return receipts.get(attemptId)||null;}
  };
  const unitFor=(occurrenceId,events,motifs,extra={})=>({schemaVersion:1,runId,planRevisionId,planSha256,occurrenceId,
    voices:[{id:`${occurrenceId}:keys`,partId:'keys',name:'Piano',kind:'pitched'}],events,harmony:[],motifs,grooveMap:[],...extra});
  const opening=unitFor('opening',[
    {id:'opening:entry',partId:'keys',voiceId:'opening:keys',startBeat:beat(0),durationBeats:beat(4),kind:'note',midi:60,motifId:'theme'}
  ],[{motifId:'theme',startBeat:beat(0),durationBeats:beat(4),relation:'introduce',eventIds:['opening:entry']}],{
    transition:{toOccurrenceId:'ending',intent:'Carry the held theme note into the final chord.',eventIds:['opening:entry','ending:entry']}
  });
  const ending=unitFor('ending',[
    {id:'ending:entry',partId:'keys',voiceId:'ending:keys',startBeat:beat(0),durationBeats:beat(4),kind:'chord',pitchesMidi:[48,55],motifId:'theme'}
  ],[{motifId:'theme',startBeat:beat(0),durationBeats:beat(4),relation:'return',eventIds:['ending:entry']}],{
    ending:{intent:'End on a held C-G chord.',eventIds:['ending:entry']}
  });
  let providerCalls=0;
  const result=await executeCompositionRun(run,{
    evidenceStore:eventStore,
    repo:{
      async checkpointCompositionRun(input){snapshots.push(structuredClone(input));return true;},
      async recordCompositionProviderAttempt(){return{id:id()};}
    },
    invoke:async({beforeDispatch,...request})=>{
      await beforeDispatch();providerCalls+=1;captured.push(structuredClone(request));
      const canonical=request.input.occurrenceId==='opening'?opening:ending;return{value:{...canonical,motifs:[],requiredMotifPlacements:{theme:canonical.motifs[0]}},evidence:{status:'completed',outcome:'completed',requestedModel:'gpt-6-luna',resolvedModel:'gpt-6-luna',reasoningEffort:'max',httpStatus:200,output:[]}};
    },
    begin:async()=>({thread:{id:id()},message:{id:id()}}),
    save:async()=>({proposal:{id:id()}}),
    reviewPlanConformance:async({request})=>({contractVersion:1,status:'pass',planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})
  });
  assert.equal(result.failure,undefined,JSON.stringify(result));
  assert.equal(providerCalls,2);
  const request=captured.find(item=>item.input.occurrenceId==='ending');
  assert(request);
  assert.equal(stableJson(request.input.plan),stableJson(planDocument.musicalPlan),'the full approved Plan remains available');
  assert(request.input.occurrenceRequirements.some(item=>item.kind==='occurrence_harmony'&&item.occurrenceId==='ending'));
  assert(request.input.occurrenceRequirements.some(item=>item.kind==='occurrence_transition'&&item.fromOccurrenceId==='opening'&&item.toOccurrenceId==='ending'));
  assert.equal(request.input.incomingTransitionRequirement.fromOccurrenceId,'opening');
  assert.equal(request.input.incomingTransitionRequirement.toOccurrenceId,'ending');
  assert.equal(request.input.incomingTransitionRequirement.intent,'Carry the held theme note into the final chord.');
  assert.equal(request.input.requiredPartRoles.length,1);
  assert.equal(request.input.requiredPartRoles[0].partId,'keys');
  assert.equal(request.input.requiredPartRoles[0].intent,'Keep the low ostinato steady under the melody.');
  assert.equal(request.input.motifRequirements.length,1);
  assert.match(request.input.motifRequirements[0].intent,/C-to-G figure/);
  assert.equal(Object.hasOwn(request.input,'genreKeywordRules'),false);
  assert.equal(Object.hasOwn(request.input,'genreKeywords'),false);
  assert.match(request.instructions,/check exact entry\/cutoff, bass pattern, register, harmony, duration, tacet and final boundary against your events/i);
  assert.match(request.instructions,/Plan occurrences use global quarter-note positions.*Unit events, harmony, groove and motif placements use offsets from this occurrence start/i);
});
