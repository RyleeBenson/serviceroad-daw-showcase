import test from 'node:test';
import assert from 'node:assert/strict';
import catalog from './fixtures/phase-a-catalog-v1.mjs';
import { buildPhaseAReviewRequest, reviewPhaseACompositionWithLuna, validatePhaseASavedCompositionReview } from '../scripts/qualify-phase-a-catalog.mjs';
import { sha256Hex, stableJson } from '../src/domain.mjs';

const clone=value=>structuredClone(value);
const caseDefinition=catalog.cases.find(item=>item.caseId==='style-pop-1');

function fixture(){
  const runId='review-repair-run',planDocument={schemaVersion:2,title:'Review repair fixture',musicalPlan:{schemaVersion:1,brief:'Fixture plan.'}};
  const composition={
    schemaVersion:3,title:'Review repair fixture',sourcePlanRevisionId:'review-revision',sourceIntegrity:{},
    durationBeats:{n:4,d:1},durationSeconds:2,parts:[],occurrences:[],voices:[],events:[],harmony:[],
    motifPlacements:[],transitions:[],lyrics:[],ending:{},tempoMap:[],meterMap:[],grooveMap:[],
    provenance:{runId,planReviewId:'review-plan-review',approvedPlanDocument:planDocument}
  };
  const digest=sha256Hex(stableJson(composition));
  const run={id:runId,status:'completed',proposalId:'review-repair-proposal',reviewId:'review-plan-review',state:{composition,compositionSha256:digest,units:[]}};
  const objectiveReport={schemaVersion:1,evidenceType:'generated-composition',objectiveStatus:'objective_passed',compositionSha256:digest,checks:[{id:'all-objective-checks',status:'passed'}]};
  const request=buildPhaseAReviewRequest({testCase:caseDefinition,composition,objectiveReport});
  return{testCase:caseDefinition,run,objectiveReport,request,digest};
}

function providerPayload(request,stream=request.stream??false){
  return {
    model:'serviceroad-coproducer-luna',
    instructions:`${request.instructions}\nReturn one JSON object only.`,
    input:[{type:'message',role:'user',content:[{type:'input_text',text:`Return JSON for this musical task.\n${stableJson(request.input)}`}]}],
    reasoning:{effort:'max'},max_output_tokens:128000,store:false,stream,
    text:{format:{type:'json_schema',name:'phase_a_music',schema:request.schema,strict:true}}
  };
}

function providerEvidence(request,value,{correlationId='review-test-correlation',requestShaOverride=null,responseStream=request.stream??false}={}){
  const payload=providerPayload(request,responseStream);
  return {
    correlationId,requestSha256:requestShaOverride??sha256Hex(stableJson(payload)),responseStream,
    requestedModel:'gpt-6-luna',deployment:'serviceroad-coproducer-luna',reasoningEffort:'max',
    responseFormat:payload.text.format,maxOutputTokens:128000,
    input:clone(request.input),instructions:request.instructions,
    startedAt:'2026-09-29T18:00:00.000Z',dispatchedAt:'2026-09-29T18:00:01.000Z',completedAt:'2026-09-29T18:00:02.000Z',
    httpStatus:200,status:'completed',model:'serviceroad-coproducer-luna',resolvedModel:'gpt-6-luna',
    resolvedModelVersion:'2026-09-22',deploymentVerifiedAt:'2026-09-29T18:00:00.500Z',
    output:[{id:'message-test',type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify(value)}]}]
  };
}

function invalidIndexReview(){
  return {
    overall:'meets',
    criteriaAssessments:[
      {criterionIndex:1,verdict:'pass',evidence:['event:lift-1'],reasoning:'Subdivision and articulation change create lift.'},
      {criterionIndex:2,verdict:'pass',evidence:['event:hook-1'],reasoning:'A concise hook returns in each chorus.'},
      {criterionIndex:2,verdict:'partial',evidence:['event:verse-1'],reasoning:'The verse and chorus serve distinct functions.'}
    ],
    musicalFindings:['The compact hook returns.','The bridge thins the texture.'],
    limitations:['No audio was heard.']
  };
}

test('mapping cannot dispatch before its exact source receipt and attempt intent are durably checkpointed',async()=>{
  const f=fixture(),value=invalidIndexReview(),evidence=providerEvidence(f.request,value);
  let calls=0,prepared=false;
  const mapping={assignments:[{assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}]};
  await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:evidence,beforeCriterionIndexRepair:async pins=>{
    assert.equal(calls,0);
    assert.deepEqual(pins.sourceReviewEvidence,evidence);
    assert.equal(pins.sourceReviewRequestSha256,evidence.requestSha256);
    assert.equal(pins.runId,f.run.id);
    assert.equal(pins.compositionSha256,f.digest);
    prepared=true;
  }},{invoke:async request=>{assert.equal(prepared,true);calls++;return {value:mapping,evidence:providerEvidence(request,mapping)};}});
  assert.equal(calls,1);
  calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:evidence,beforeCriterionIndexRepair:async()=>{throw new Error('checkpoint unavailable');}},{invoke:async()=>{calls++;throw new Error('must not dispatch');}}),/checkpoint unavailable/);
  assert.equal(calls,0);
});

function expectedAssignmentsRequest({testCase,run,digest,objectiveReport,originalEvidence,originalValue}){
  const originalOutputText=originalEvidence.output[0].content[0].text;
  return {
    instructions:[
      'You are repairing only the criterion-index assignment in a completed independent review.',
      'Do not reassess, edit, omit, summarize, rewrite, or reorder any review content.',
      'Map each original assessmentPosition to the one exact distinguishing criterion best supported by its unchanged evidence and reasoning.',
      'Return exactly one assignment for every position. Both assessmentPosition and criterionIndex must each be a permutation of the supplied complete integer index set.',
      'The original review value and all run/composition/hash pins are frozen. Return JSON only.'
    ].join('\n'),
    input:{
      caseId:testCase.caseId,runId:run.id,proposalId:run.proposalId,compositionSha256:digest,
      objectiveReportSha256:sha256Hex(stableJson(objectiveReport)),sourceReviewRequestSha256:originalEvidence.requestSha256,
      sourceReviewValueSha256:sha256Hex(stableJson(originalValue)),sourceReviewOutputTextSha256:sha256Hex(originalOutputText),
      distinguishingCriteria:clone(testCase.distinguishingCriteria),assessmentPositions:[0,1,2],criterionIndices:[0,1,2],
      originalReviewValue:clone(originalValue)
    }
  };
}

test('retained Luna review gets one pinned mapping-only repair and preserves all non-index content',async()=>{
  const f=fixture(),originalValue=invalidIndexReview(),originalBefore=clone(originalValue);
  const retained=providerEvidence(f.request,originalValue,{correlationId:'retained-review-correlation'});
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},
    {assessmentPosition:1,criterionIndex:0},
    {assessmentPosition:2,criterionIndex:1}
  ]};
  const requests=[];
  const result=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>{
    requests.push(request);return{value:mappingValue,evidence:providerEvidence(request,mappingValue,{correlationId:'repair-review-correlation'})};
  }});

  assert.equal(requests.length,1);
  const repairRequest=requests[0];
  const expected=expectedAssignmentsRequest({...f,originalEvidence:retained,originalValue});
  assert.deepEqual(repairRequest.input,expected.input);
  assert.equal(repairRequest.instructions,expected.instructions);
  assert.equal(repairRequest.stream,true);
  assert.deepEqual(repairRequest.schema.properties.assignments.items.required,['assessmentPosition','criterionIndex']);
  assert.deepEqual(result.evidence,retained);
  assert.deepEqual(result.review.criteriaAssessments.map(item=>item.criterionIndex),[2,0,1]);
  assert.deepEqual(result.review.criteriaAssessments.map(({criterionIndex,...item})=>item),originalValue.criteriaAssessments.map(({criterionIndex,...item})=>item));
  assert.equal(result.review.overall,originalValue.overall);
  assert.deepEqual(result.review.musicalFindings,originalValue.musicalFindings);
  assert.deepEqual(result.review.limitations,originalValue.limitations);
  assert.deepEqual(originalValue,originalBefore);
  assert.equal(result.repairProof.originalReviewRequestSha256,retained.requestSha256);
  assert.equal(result.repairProof.originalReviewValueSha256,sha256Hex(stableJson(originalValue)));
  assert.equal(result.repairProof.originalReviewOutputTextSha256,sha256Hex(retained.output[0].content[0].text));
  assert.equal(result.repairProof.correctedReviewValueSha256,sha256Hex(stableJson({
    ...originalValue,criteriaAssessments:result.review.criteriaAssessments
  })));
  assert.equal(result.repairProof.providerEvidence.correlationId,'repair-review-correlation');
  assert.equal(await validatePhaseASavedCompositionReview({assessment:result,...f}),true);
});

test('saved repaired assessment validator rejects changed review value or repair mapping',async()=>{
  const f=fixture(),originalValue=invalidIndexReview(),retained=providerEvidence(f.request,originalValue);
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  const assessment=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>({
    value:mappingValue,evidence:providerEvidence(request,mappingValue)
  })});
  const alteredReview=clone(assessment);alteredReview.review.criteriaAssessments[0].reasoning+=' changed';
  await assert.rejects(validatePhaseASavedCompositionReview({assessment:alteredReview,...f}),/value differs/);
  const alteredMapping=clone(assessment);alteredMapping.repairProof.assignments[0].criterionIndex=0;
  await assert.rejects(validatePhaseASavedCompositionReview({assessment:alteredMapping,...f}),/mapping assignments|provider response|exact permutations/);
});

test('retained response with stale case or objective pins is rejected before a provider call',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  retained.input.caseId='style-jazz-1';
  let calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async()=>{calls++;throw new Error('must not call provider');}}),/stale or does not match/);
  assert.equal(calls,0);
});

test('retained review requires matching request hash and GPT-6 Luna Max proof before repair',async t=>{
  const staleVariants=[
    {name:'request hash mismatch',change:evidence=>{evidence.requestSha256='0'.repeat(64);},message:/request hash/},
    {name:'unverified model',change:evidence=>{evidence.resolvedModel='gpt-5.6-sol';},message:/does not prove GPT-6 Luna/}
  ];
  for(const variant of staleVariants){
    await t.test(variant.name,async()=>{
      const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());variant.change(retained);
      let calls=0;
      await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async()=>{calls++;throw new Error('must not call provider');}}),variant.message);
      assert.equal(calls,0);
    });
  }
});

test('fresh provider parsed value must equal its retained output_text before any mapping request',async()=>{
  const f=fixture(),rawValue=invalidIndexReview(),alteredValue=clone(rawValue);alteredValue.criteriaAssessments[0].reasoning='Changed after the provider response.';
  let calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna(f,{invoke:async request=>{
    calls++;return{value:alteredValue,evidence:providerEvidence(request,rawValue)};
  }}),/parsed value does not match/);
  assert.equal(calls,1);
});

test('valid saved review is reused only with its exact completed output receipt',async()=>{
  const f=fixture(),value=invalidIndexReview();
  value.criteriaAssessments.forEach((assessment,index)=>{assessment.criterionIndex=index;});
  let calls=0;
  const assessment=await reviewPhaseACompositionWithLuna(f,{invoke:async request=>{
    calls++;return{value,evidence:providerEvidence(request,value)};
  }});
  assert.equal(calls,1);
  assert.equal(assessment.repairProof,undefined);
  assert.equal(await validatePhaseASavedCompositionReview({assessment,...f}),true);
});

test('historical retained review without responseStream reuses its original stream:false hash',async()=>{
  const f=fixture(),value=invalidIndexReview();
  value.criteriaAssessments.forEach((assessment,index)=>{assessment.criterionIndex=index;});
  const historical=providerEvidence(f.request,value,{responseStream:false});
  delete historical.responseStream;
  let calls=0;
  const assessment=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:historical},{invoke:async()=>{
    calls++;
    throw new Error('historical receipt should be read-only reused');
  }});
  assert.equal(calls,0);
  assert.equal(assessment.evidence.responseStream,undefined);
  assert.equal(assessment.evidence.requestSha256,historical.requestSha256);
  assert.equal(await validatePhaseASavedCompositionReview({assessment,...f}),true);
});

test('fresh full review rejects a response receipt with the wrong stream mode',async()=>{
  const f=fixture(),value=invalidIndexReview();
  value.criteriaAssessments.forEach((assessment,index)=>{assessment.criterionIndex=index;});
  let calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna(f,{invoke:async request=>{
    calls++;
    return{value,evidence:providerEvidence(request,value,{responseStream:false})};
  }}),/Fresh review evidence response stream mode does not match/);
  assert.equal(calls,1);
});

test('mapping duplicates or omissions fail after one repair call without a second mapping attempt',async t=>{
  const invalidMappings=[
    {name:'duplicate criterion index',assignments:[
      {assessmentPosition:0,criterionIndex:0},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:2}
    ]},
    {name:'missing assessment position',assignments:[
      {assessmentPosition:0,criterionIndex:0},{assessmentPosition:1,criterionIndex:1}
    ]}
  ];
  for(const invalid of invalidMappings){
    await t.test(invalid.name,async()=>{
      const f=fixture(),originalValue=invalidIndexReview(),retained=providerEvidence(f.request,originalValue);
      let calls=0;
      await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>{
        calls++;
        return{value:{assignments:invalid.assignments},evidence:providerEvidence(request,{assignments:invalid.assignments})};
      }}),/exact permutations|one bounded assignment/);
      assert.equal(calls,1);
    });
  }
});

test('mapping response with stale request evidence is rejected without a second repair call',async()=>{
  const f=fixture(),originalValue=invalidIndexReview(),retained=providerEvidence(f.request,originalValue);
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  let calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>{
    calls++;return{value:mappingValue,evidence:providerEvidence(request,mappingValue,{requestShaOverride:'f'.repeat(64)})};
  }}),/request hash does not match the current pinned request/);
  assert.equal(calls,1);
});

test('mapping response must have completed matching request and output evidence before use',async t=>{
  const invalidMappingReview=invalidIndexReview();
  const validMapping={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  const otherValidMapping={assignments:[
    {assessmentPosition:0,criterionIndex:0},{assessmentPosition:1,criterionIndex:2},{assessmentPosition:2,criterionIndex:1}
  ]};
  const cases=[
    {name:'response status is not completed',mutate:evidence=>{evidence.status='incomplete';},returnValue:validMapping,expected:/not a completed full-budget/},
    {name:'fresh mapping response reports the wrong stream mode',responseStream:false,mutate:()=>{},returnValue:validMapping,expected:/response stream mode does not match/},
    {name:'mapping input does not match its request',mutate:evidence=>{evidence.input.runId='stale-run';},returnValue:validMapping,expected:/request inputs do not match/},
    {name:'mapping output_text is absent',mutate:evidence=>{evidence.output=[];},returnValue:validMapping,expected:/no completed output_text/},
    {name:'parsed mapping differs from output_text',mutate:()=>{},returnValue:otherValidMapping,outputValue:validMapping,expected:/parsed value does not match/}
  ];
  for(const item of cases){
    await t.test(item.name,async()=>{
      const f=fixture(),retained=providerEvidence(f.request,invalidMappingReview);let calls=0;
      await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>{
        calls++;
        const outputValue=item.outputValue??item.returnValue;
        const evidence=providerEvidence(request,outputValue,{responseStream:item.responseStream??request.stream});item.mutate(evidence);
        return{value:item.returnValue,evidence};
      }}),item.expected);
      assert.equal(calls,1);
    });
  }
});

test('a previously attempted retained mapping is not retried after restart',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  let calls=0;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,retainedReviewRepairAttempted:true},{invoke:async()=>{calls++;throw new Error('must not retry');}}),error=>{
    assert.match(error.message,/already attempted/);
    assert.equal(error.details?.phaseAReviewRepairAttempted,true);
    assert.deepEqual(error.details?.phaseAReviewEvidence,retained);
    return true;
  });
  assert.equal(calls,0);
});

test('failed mapping attempt retains matching provider transport evidence for restart safety',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  let calls=0,repairEvidence=null;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained},{invoke:async request=>{
    calls++;
    const requestSha256=sha256Hex(stableJson(providerPayload(request)));
    repairEvidence={requestSha256,outcome:'unknown',requestedModel:'gpt-6-luna',reasoningEffort:'max'};
    const error=new Error('network ended during the mapping request');error.details={evidence:repairEvidence};throw error;
  }}),error=>{
    assert.equal(error.details?.phaseAReviewRepairAttempted,true);
    assert.deepEqual(error.details?.phaseAReviewEvidence,retained);
    assert.deepEqual(error.details?.phaseAReviewRepairEvidence,repairEvidence);
    return true;
  });
  assert.equal(calls,1);
});

test('a checkpointed mapping response resumes after restart without another provider call',async()=>{
  const f=fixture(),originalValue=invalidIndexReview(),retained=providerEvidence(f.request,originalValue);
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  let calls=0,checkpoint=null;
  const first=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,afterCriterionIndexRepair:async record=>{
    checkpoint=clone(record);
  }},{invoke:async request=>{
    calls++;
    return{value:mappingValue,evidence:providerEvidence(request,mappingValue,{correlationId:'durable-mapping-receipt'})};
  }});
  assert.equal(calls,1);
  assert.equal(checkpoint.sourceReviewRequestSha256,retained.requestSha256);
  assert.equal(checkpoint.mappingRequestSha256,checkpoint.response.evidence.requestSha256);
  assert.deepEqual(checkpoint.response.value,mappingValue);
  const resumed=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,retainedReviewRepairAttempted:true,retainedReviewRepairResponse:checkpoint},{invoke:async()=>{
    calls++;
    throw new Error('saved mapping response must be reused');
  }});
  assert.equal(calls,1);
  assert.deepEqual(resumed.review,first.review);
  assert.deepEqual(resumed.repairProof,first.repairProof);
  assert.equal(await validatePhaseASavedCompositionReview({assessment:resumed,...f}),true);
});

test('saved mapping response without responseStream reconstructs its historical stream:false hash',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  let calls=0,saved=null;
  await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,afterCriterionIndexRepair:async record=>{saved=clone(record);}},{invoke:async request=>{
    calls++;
    return{value:mappingValue,evidence:providerEvidence(request,mappingValue)};
  }});
  const oldMappingRequest={
    instructions:saved.response.evidence.instructions,
    input:saved.response.evidence.input,
    schema:saved.response.evidence.responseFormat.schema,
    stream:false
  };
  const historicalMapping=providerEvidence(oldMappingRequest,mappingValue,{responseStream:false});
  delete historicalMapping.responseStream;
  saved.mappingRequestSha256=historicalMapping.requestSha256;
  saved.response.evidence=historicalMapping;
  const resumed=await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,retainedReviewRepairAttempted:true,retainedReviewRepairResponse:saved},{invoke:async()=>{
    calls++;
    throw new Error('historical mapping receipt should be reused');
  }});
  assert.equal(calls,1);
  assert.equal(resumed.repairProof.providerEvidence.responseStream,undefined);
  assert.equal(await validatePhaseASavedCompositionReview({assessment:resumed,...f}),true);
});

test('a corrupt checkpointed mapping response is rejected without a provider call',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  let calls=0,saved=null;
  await reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,afterCriterionIndexRepair:async record=>{saved=clone(record);}},{invoke:async request=>{
    calls++;
    return{value:mappingValue,evidence:providerEvidence(request,mappingValue)};
  }});
  assert.equal(calls,1);
  saved.response.value={assignments:[{assessmentPosition:0,criterionIndex:0}]};
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,retainedReviewRepairAttempted:true,retainedReviewRepairResponse:saved},{invoke:async()=>{
    calls++;
    throw new Error('corrupt checkpoint must not dispatch');
  }}),/parsed value does not match its retained provider output_text/);
  assert.equal(calls,1);
});

test('the mapping receipt checkpoint is awaited before response validation',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  const duplicateMapping={assignments:[
    {assessmentPosition:0,criterionIndex:0},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:2}
  ]};
  let calls=0,checkpointFinished=false,checkpoint=null;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,afterCriterionIndexRepair:async record=>{
    checkpoint=clone(record);
    await Promise.resolve();
    checkpointFinished=true;
  }},{invoke:async request=>{
    calls++;
    return{value:duplicateMapping,evidence:providerEvidence(request,duplicateMapping)};
  }}),error=>{
    assert.equal(checkpointFinished,true);
    assert.equal(error.details?.phaseAReviewRepairAttempted,true);
    assert.deepEqual(error.details?.phaseAReviewRepairEvidence,checkpoint.response.evidence);
    return true;
  });
  assert.equal(calls,1);
  assert.equal(checkpoint.sourceReviewRequestSha256,retained.requestSha256);
  assert.deepEqual(checkpoint.response.value,duplicateMapping);
});

test('a failed mapping receipt checkpoint preserves evidence and prevents a second mapping call',async()=>{
  const f=fixture(),retained=providerEvidence(f.request,invalidIndexReview());
  const mappingValue={assignments:[
    {assessmentPosition:0,criterionIndex:2},{assessmentPosition:1,criterionIndex:0},{assessmentPosition:2,criterionIndex:1}
  ]};
  let calls=0,repairEvidence=null;
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,afterCriterionIndexRepair:async()=>{
    throw new Error('mapping receipt checkpoint unavailable');
  }},{invoke:async request=>{
    calls++;
    const responseEvidence=providerEvidence(request,mappingValue);
    repairEvidence=responseEvidence;
    return{value:mappingValue,evidence:responseEvidence};
  }}),error=>{
    assert.match(error.message,/mapping receipt checkpoint unavailable/);
    assert.equal(error.details?.phaseAReviewRepairAttempted,true);
    assert.deepEqual(error.details?.phaseAReviewEvidence,retained);
    assert.deepEqual(error.details?.phaseAReviewRepairEvidence,repairEvidence);
    return true;
  });
  await assert.rejects(reviewPhaseACompositionWithLuna({...f,retainedReviewEvidence:retained,retainedReviewRepairAttempted:true},{invoke:async()=>{
    calls++;
    throw new Error('failed checkpoint must not dispatch again');
  }}),/already attempted.*response is unavailable/);
  assert.equal(calls,1);
});
