import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { HttpError, sha256Hex, stableJson, stableUuid } from '../src/domain.mjs';
import { phaseAAudioPlanRequestBudget } from '../src/phase-a-request-budget.mjs';
import { readPhaseAResponseStream } from '../src/phase-a-response-stream.mjs';
import { parseMusicReferenceAbc } from '../src/music-reference-abc.mjs';
import { inspectAudioPlanAuthoringRateLimitRecovery, assertAudioPlanAuthoringRateLimitRecovery,
  authorizedAudioPlanAuthoringSuccessor, adoptAudioPlanAuthoringRateLimitRecovery,
  AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND, audioPlanAuthoringFailureDisplay } from '../src/audio-plan-authoring-rate-limit-recovery.mjs';
import { projectRetainedAudioPlanPlanningRequest } from '../src/audio-plan-authoring-reference-context.mjs';

const hash=value=>sha256Hex(stableJson(value));
async function fixture(){
  const stepId='source_song',songId='song-1',planId='plan-1',abc='X:1\nM:4/4\nL:1/8\nK:C\n'+'CDEF GABc|'.repeat(600);
  const parsed=parseMusicReferenceAbc(Buffer.from(abc));
  const reference={id:'ref-1',contentHash:'a'.repeat(64),createdAt:'2026-10-23T12:00:00.000Z',
    schemaVersion:1,songId,kind:'audio',reviewState:'needs_review',
    assetId:'asset-1',sha256:'b'.repeat(64),contentType:'audio/wav',byteCount:100000,
    startSample:0,endSample:48000,sampleRateHz:48000,sampleCount:48000,audioRegionId:'region-1',
    intendedRole:'musical_source',observations:'',
    sourceAsset:{assetId:'asset-1',sha256:'b'.repeat(64)},
    imported:structuredClone(parsed),symbolic:structuredClone(parsed),
    transcription:{kind:'audio_transcription',status:'needs_review',importStatus:'parsed',
      currentAbc:abc,currentAbcSha256:sha256Hex(abc),rawAbc:abc,rawAbcSha256:sha256Hex(abc),
      parserVersion:parsed.parserVersion}};
  const request={instructions:'Write this derivative.',schema:{type:'object',properties:{musicalPlan:{type:'object'}}},
    outputBudgetProfile:'audio-plan-authoring-v2',input:{authoringContractVersion:4,brief:'Write a song',
      references:[reference],musicalContext:{sourceTranscription:{referenceId:'ref-1',referenceContentHash:reference.contentHash,
        currentAbc:abc,abc,reviewed:false}}}};
  const priorStage=`reinterpret:${stepId}:authority12345678:planning`,responseId='resp_rate_limited_1';
  const events=[
    {type:'response.created',sequence_number:0,response:{id:responseId,status:'in_progress',error:null,incomplete_details:null,output:[]}},
    {type:'error',sequence_number:1,error:{code:'rate_limit_exceeded',message:'Token rate limit.',type:'rate_limit_error',param:null}},
    {type:'response.failed',sequence_number:2,response:{id:responseId,status:'failed',error:{code:'rate_limit_exceeded',message:'Token rate limit.'},incomplete_details:null,output:[]}}
  ];
  const raw=events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const wire=phaseAAudioPlanRequestBudget(request);
  const evidence={dispatchedAt:'2026-10-23T12:00:00.000Z',completedAt:'2026-10-23T12:00:01.000Z',
    httpStatus:200,responseStream:true,
    instructions:request.instructions,input:structuredClone(request.input),
    responseFormat:{type:'json_schema',strict:true,schema:structuredClone(request.schema)},
    deployment:'serviceroad-coproducer-luna',requestSha256:wire.requestSha256,maxOutputTokens:wire.maxOutputTokens};
  const terminal=await readPhaseAResponseStream(new Response(raw,{status:200}),{evidence});
  evidence.responseId=terminal.id;evidence.output=terminal.output;evidence.usage=terminal.usage??null;
  const rawSha=createHash('sha256').update(raw).digest('hex');
  assert.equal(evidence.stream.sha256,rawSha);
  assert.equal(evidence.stream.partialSha256,rawSha);
  assert.deepEqual(evidence.stream.errorEvents,[{sequenceNumber:1,responseId,providerError:events[1].error}]);
  const failure={code:'composer_incomplete',message:'The composer did not finish this unit.',evidence};
  const attempt={stage:priorStage,attemptId:stableUuid(`audio-plan-musical-stage:v1:${planId}:${stepId}:${priorStage}:${hash(request)}`),
    status:'failed',request,requestSha256:hash(request),dispatchedAt:evidence.dispatchedAt,failure,failureSha256:hash(failure)};
  const step={id:stepId,operation:{kind:'reinterpret_recording'}},plan={steps:[step]};
  const revision={id:'revision-1',document:{audioPlan:{planId}}};
  const music={version:'audio-plan-musical-work-v1',planId,stepId,stage:'writing_reinterpretation',
    sourcePreparation:{status:'ready'},sourceContext:{transcription:{referenceId:'ref-1'}},
    admissionReferences:[reference],attempts:{[priorStage]:attempt}};
  const record={id:planId,songId,actionSha256:'d'.repeat(64),plan,planSha256:hash(plan),
    activeStepId:stepId,phase:'generating_step',steps:{[stepId]:{status:'running',music}},
    checkpoint:{plan:{currentRevision:revision}},error:{status:'blocked',canContinue:false,code:'composer_incomplete',message:'Failed'}};
  return {record,attempt,request,raw,priorStage,stepId};
}

async function projectedFixture(code='composer_incomplete'){
  const base=await fixture();
  const request=projectRetainedAudioPlanPlanningRequest(base.request);
  const attempt=base.record.steps[base.stepId].music.attempts[base.priorStage];
  attempt.request=request;attempt.requestSha256=hash(request);
  attempt.attemptId=stableUuid(`audio-plan-musical-stage:v1:${base.record.id}:${base.stepId}:${base.priorStage}:${attempt.requestSha256}`);
  attempt.failure.code=code;
  attempt.failure.evidence.input=structuredClone(request.input);
  attempt.failure.evidence.requestSha256=phaseAAudioPlanRequestBudget(request).requestSha256;
  attempt.failureSha256=hash(attempt.failure);
  base.record.error.code=code;
  return {...base,request,attempt};
}

test('Audio Plan parent labels only complete terminal rate limit; partial and unrelated failures remain unchanged',async()=>{
  const {attempt}=await projectedFixture();
  const original={code:'composer_incomplete',message:'The composer did not finish this unit.',details:{evidence:attempt.failure.evidence}};
  assert.deepEqual(audioPlanAuthoringFailureDisplay(original),{
    code:'composer_rate_limited',message:'The composer deployment rejected this request at its token rate limit.'});
  const partial=structuredClone(original);
  partial.details.evidence.stream.partialText=partial.details.evidence.stream.partialText.slice(0,-2);
  assert.deepEqual(audioPlanAuthoringFailureDisplay(partial),{code:original.code,message:original.message});
  const nonRate={...original,code:'composer_transport_failed',message:'Transport outcome unknown.'};
  assert.deepEqual(audioPlanAuthoringFailureDisplay(nonRate),{code:nonRate.code,message:nonRate.message});
  assert.deepEqual(audioPlanAuthoringFailureDisplay({code:'audio_plan_outcome_unknown',message:'Unknown.'}),
    {code:'audio_plan_outcome_unknown',message:'Unknown.'});
});

test('complete rate-limit terminal permits one identical projected successor with a different stage and keeps the original hold',async()=>{
  const {record,attempt,request,priorStage,stepId}=await projectedFixture();
  attempt.financialReservation={owner:'original',maximumNanoUsd:334200000};
  const original=structuredClone(attempt),proof=inspectAudioPlanAuthoringRateLimitRecovery(record);
  assert.ok(proof);
  assert.equal(proof.kind,AUTHORING_RATE_LIMIT_EXACT_RECOVERY_KIND);
  assert.equal(proof.priorRequestSha256,hash(request));
  assert.equal(proof.successorRequestSha256,proof.priorRequestSha256);
  assert.notEqual(proof.successorStage,priorStage);
  const wire=phaseAAudioPlanRequestBudget(request);
  assert.equal(wire.requestSha256,phaseAAudioPlanRequestBudget(attempt.request).requestSha256);
  const entry={proof,priorError:structuredClone(record.error),authorization:'explicit_continue'};
  record.authoringRateLimitRecoveries=[{...entry,sha256:hash(entry)}];record.error=null;
  assert.equal(assertAudioPlanAuthoringRateLimitRecovery(record,record.authoringRateLimitRecoveries[0]),proof);
  assert.equal(authorizedAudioPlanAuthoringSuccessor(record,stepId,proof.successorStage,request),true);
  assert.deepEqual(record.steps[stepId].music.attempts[priorStage],original);
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(record),null);
});

test('projected recovery rejects changed or malformed exact source bindings',async()=>{
  const {record,priorStage}=await projectedFixture('composer_rate_limited');
  assert.ok(inspectAudioPlanAuthoringRateLimitRecovery(record));
  for(const change of [
    request=>{request.input.musicalContext.sourceTranscription.referenceId='wrong-reference';},
    request=>{request.input.musicalContext.sourceTranscription.notationReference.referenceContentHash='b'.repeat(64);},
    request=>{request.input.references[0].transcription.currentAbc='X:1\\nK:D\\nD|';}
  ]){
    const changed=structuredClone(record),attempt=changed.steps[changed.activeStepId].music.attempts[priorStage];
    change(attempt.request);attempt.requestSha256=hash(attempt.request);
    attempt.failure.evidence.input=structuredClone(attempt.request.input);
    attempt.failure.evidence.requestSha256=phaseAAudioPlanRequestBudget(attempt.request).requestSha256;
    attempt.failureSha256=hash(attempt.failure);
    assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(changed),null);
  }
});

test('complete rate-limit terminal permits one distinct projected successor and retains the failed attempt',async()=>{
  const {record,attempt,request,priorStage,stepId}=await fixture();
  const proof=inspectAudioPlanAuthoringRateLimitRecovery(record);
  assert.ok(proof);
  assert.equal(proof.priorStage,priorStage);
  assert.notEqual(proof.successorStage,priorStage);
  assert.equal(proof.priorAttemptSha256,hash(attempt));
  const projected=projectRetainedAudioPlanPlanningRequest(request);
  assert.equal(proof.successorRequestSha256,hash(projected));
  const entry={proof,priorError:structuredClone(record.error),authorization:'explicit_continue'};
  record.authoringRateLimitRecoveries=[{...entry,sha256:hash(entry)}];
  record.error=null;
  assert.equal(assertAudioPlanAuthoringRateLimitRecovery(record,record.authoringRateLimitRecoveries[0]),proof);
  assert.equal(authorizedAudioPlanAuthoringSuccessor(record,stepId,proof.successorStage,projected),true);
  assert.equal(authorizedAudioPlanAuthoringSuccessor(record,stepId,proof.successorStage,request),false);
  assert.deepEqual(record.steps[stepId].music.attempts[priorStage],attempt);
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(record),null);
});

test('partial, changed, ambiguous and post-successor evidence cannot mint authority',async()=>{
  const {record,attempt,raw,priorStage}=await fixture();
  const broken=structuredClone(record);
  broken.steps[broken.activeStepId].music.attempts[priorStage].failure.evidence.stream.partialText=raw.slice(0,-2);
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(broken),null);
  const altered=structuredClone(record);
  altered.steps[altered.activeStepId].music.attempts[priorStage].request.input.brief='Different owner request';
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(altered),null);
  const ambiguous=structuredClone(record);
  ambiguous.steps[ambiguous.activeStepId].music.attempts['reinterpret:source_song:other:planning']=structuredClone(attempt);
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(ambiguous),null);
  const proof=inspectAudioPlanAuthoringRateLimitRecovery(record);
  const entry={proof,priorError:structuredClone(record.error),authorization:'explicit_continue'};
  record.authoringRateLimitRecoveries=[{...entry,sha256:hash(entry)}];
  assert.equal(inspectAudioPlanAuthoringRateLimitRecovery(record),null);
});

test('explicit Continue saves a CAS-fenced one-use successor without touching original hold or failure',async()=>{
  const {record,priorStage,stepId,request}=await fixture();
  record.steps[stepId].music.attempts[priorStage].financialReservation={owner:'original',maximumNanoUsd:1000};
  const oldAttempt=structuredClone(record.steps[stepId].music.attempts[priorStage]);
  const revision=record.checkpoint.plan.currentRevision;
  let writes=0,authorityReads=0,revisionReads=0;
  const store={update:async(_action,change)=>{
    const next=structuredClone(record);
    change(next);
    for(const entry of next.authoringRateLimitRecoveries??[])assertAudioPlanAuthoringRateLimitRecovery(next,entry);
    Object.assign(record,next);writes++;
    return structuredClone(next);
  }};
  const input={action:{id:record.id},record,store,explicitContinue:true,
    verifyAuthority:async()=>{authorityReads++;},
    verifyCurrent:async()=>{revisionReads++;return revision;}};
  const denied=await adoptAudioPlanAuthoringRateLimitRecovery({...input,explicitContinue:false});
  assert.equal(denied,record);
  assert.equal(writes,0);
  const admitted=await adoptAudioPlanAuthoringRateLimitRecovery(input);
  assert.equal(writes,1);
  assert.equal(authorityReads,1);
  assert.equal(revisionReads,1);
  assert.equal(admitted.error,null);
  assert.deepEqual(admitted.steps[stepId].music.attempts[priorStage],oldAttempt);
  const proof=admitted.authoringRateLimitRecoveries[0].proof;
  assert.equal(authorizedAudioPlanAuthoringSuccessor(admitted,stepId,proof.successorStage,
    projectRetainedAudioPlanPlanningRequest(request)),true);
  assert.equal(await adoptAudioPlanAuthoringRateLimitRecovery({...input,record:admitted}),admitted);
  assert.equal(writes,1);
  const stale=(await fixture()).record;
  stale.checkpoint.plan.currentRevision.id='newer-revision';
  const staleStore={update:async()=>{throw new Error('No CAS write allowed');}};
  assert.equal(await adoptAudioPlanAuthoringRateLimitRecovery({...input,record:stale,store:staleStore,
    verifyCurrent:async()=>({id:'newer-revision',document:{changed:true}})}),stale);
});

test('explicit Continue dispatches only the new stage through ordinary financial admission',async()=>{
  const {record,priorStage,stepId,request}=await fixture();
  const oldAttempt=structuredClone(record.steps[stepId].music.attempts[priorStage]);
  const action={id:record.id,songId:record.songId};
  let writes=0,admissions=0,invocations=0,settlements=0;
  const store={read:async()=>({value:structuredClone(record)}),update:async(_action,change)=>{
    const next=structuredClone(record);change(next);Object.assign(record,next);writes++;return structuredClone(next);
  }};
  const revision=record.checkpoint.plan.currentRevision;
  const admitted=await adoptAudioPlanAuthoringRateLimitRecovery({action,record,store,explicitContinue:true,
    verifyAuthority:async()=>{},verifyCurrent:async()=>revision});
  const proof=admitted.authoringRateLimitRecoveries[0].proof;
  const projected=projectRetainedAudioPlanPlanningRequest(request);
  const code=readFileSync(new URL('../src/audio-plan-musical-stage.mjs',import.meta.url),'utf8');
  const imports=new Map([...code.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)]
    .map(match=>[match[2],match[1].split(',').map(name=>name.trim())]));
  const context=vm.createContext({structuredClone,Buffer,Date});
  const module=new vm.SourceTextModule(code,{context,identifier:'audio-plan-musical-stage.mjs'});
  await module.link(async specifier=>new vm.SyntheticModule(imports.get(specifier),function(){
    for(const name of imports.get(specifier)){
      const value=name==='prepareAggregateComposerStage'?async()=>{
        admissions++;return {receipt:{owner:'successor',maximumNanoUsd:2000},beforeDispatch:async()=>{},settle:async()=>{settlements++;}};
      }:name==='settleAggregateComposerCompletion'?async()=>{settlements++;}:
      name==='authorizedAudioPlanAuthoringSuccessor'?authorizedAudioPlanAuthoringSuccessor:
      name==='needsPredecessorListening'?()=>false:
      name==='assertComposerDispatchEnabled'?()=>{}:
      name==='randomUUID'?()=>`owner-${invocations}`:
      name==='HttpError'?HttpError:
      name==='sha256Hex'?sha256Hex:name==='stableJson'?stableJson:name==='stableUuid'?stableUuid:
      ()=>{throw new Error(`Unexpected ${specifier}:${name}`);};
      this.setExport(name,value);
    }
  },{context,identifier:specifier}));
  await module.evaluate();
  const run=module.namespace.runAudioPlanMusicalStage;
  const input={action,stepId,stage:proof.successorStage,request:projected,store,verifyCurrent:async()=>revision,
    invoke:async({beforeDispatch})=>{invocations++;await beforeDispatch({});return {value:{musicalPlan:{}},evidence:{status:'completed'}};}};
  await assert.rejects(run({...input,stage:priorStage}),error=>error.code==='audio_plan_music_stage_changed');
  assert.equal(admissions,0);
  const successor=await run(input);
  assert.equal(successor.status,'completed');
  assert.equal(successor.stage,proof.successorStage);
  assert.equal(admissions,1);
  assert.equal(invocations,1);
  assert.equal(settlements,1);
  assert.deepEqual(record.steps[stepId].music.attempts[priorStage],oldAttempt);
  await run(input);
  assert.equal(admissions,1);
  assert.equal(invocations,1);
  assert.equal(settlements,2);
  assert.ok(writes>=4);
});
