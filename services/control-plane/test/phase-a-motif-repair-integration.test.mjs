import test from 'node:test';
import assert from 'node:assert/strict';
import {executeCompositionRun as executeCompositionRunWithConformance} from '../src/phase-a-composer.mjs';
import {authenticateHeldDraftUnitOriginsInTransaction} from '../src/phase-a-repository.mjs';
import {compileAuthoredCompositionUnit} from '../src/composition-authoring-engine.mjs';
import {validateCompositionUnitV3} from '../src/composition-v3.mjs';
import {sha256Hex,stableJson} from '../src/domain.mjs';
const hash=value=>sha256Hex(stableJson(value)),beat=n=>({n,d:1});
function fixture(){
  const id=crypto.randomUUID(),baseRevisionId=crypto.randomUUID();
  const planDocument={schemaVersion:2,musicalPlan:{schemaVersion:1,durationSeconds:4,vocalTreatment:'Instrumental.',style:'percussion',brief:'A signal returns and stops.',parts:[{id:'drums',name:'Drums',role:'Pulse',kind:'percussion',required:true}],occurrences:['a','b'].map((id,i)=>({id,name:id,startBeat:beat(i*4),durationBeats:beat(4),requiredPartIds:['drums'],recurringIdeaIds:['signal'],harmonicIntent:'',transitionIntent:i===0?'Carry the signal forward.':''})),tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[{id:'signal',description:'Three beats then silence.'}],lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'b',intent:'Stop together.'},openChoices:[]}};
  const planSha256=hash(planDocument);
  const units=['a','b'].map(occurrenceId=>validateCompositionUnitV3({schemaVersion:1,runId:id,planRevisionId:baseRevisionId,planSha256,occurrenceId,voices:[{id:`${occurrenceId}:kit`,partId:'drums',name:'Kit',kind:'percussion'}],events:[{id:`${occurrenceId}:entry`,partId:'drums',voiceId:`${occurrenceId}:kit`,startBeat:beat(0),durationBeats:beat(3),kind:'percussion',hitName:'tom',motifId:'signal'},{id:`${occurrenceId}:rest`,partId:'drums',voiceId:`${occurrenceId}:kit`,startBeat:beat(3),durationBeats:beat(1),kind:'rest'}],harmony:[],motifs:[{motifId:'signal',startBeat:beat(0),durationBeats:beat(3),relation:'introduce',eventIds:[`${occurrenceId}:entry`]}],grooveMap:[],...(occurrenceId==='a'?{transition:{toOccurrenceId:'b',eventIds:['a:rest','b:entry']}}:{ending:{intent:'Stop together.',eventIds:['b:rest']}})},{planDocument,planRevisionId:baseRevisionId,planSha256,runId:id,occurrenceId}));
  return{id,songId:crypto.randomUUID(),reviewId:crypto.randomUUID(),leaseToken:crypto.randomUUID(),state:{baseRevisionId,planSha256,referenceSetSha256:hash([]),planDocument,references:[],palette:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Return.'},units,attempts:[],failure:null}};
}
function harness(invoke){
  const snapshots=[],events=[],saved=[];
  return{snapshots,events,saved,options:{invoke:async request=>{const result=await invoke(request);return {...result,evidence:{...result.evidence,input:request.input,instructions:request.instructions,httpStatus:200,resolvedModel:'gpt-6-luna',requestSha256:hash(request),output:[{content:[{type:'output_text',text:JSON.stringify(result.value)}]}]}};},repo:{checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;},recordCompositionProviderAttempt:async()=>({id:crypto.randomUUID()})},evidenceStore:{readEvent:async({attemptId,eventType})=>events.find(e=>e.attemptId===attemptId&&e.eventType===eventType)||null,append:async input=>events.push(structuredClone(input)),recover:async({attemptId})=>{if(events.some(e=>e.attemptId===attemptId&&e.eventType==='validation_failed'))return null;return events.find(e=>e.attemptId===attemptId&&e.eventType==='completed')?.payload||null;},readCompleted:async({attemptId})=>events.find(e=>e.attemptId===attemptId&&e.eventType==='completed')?.payload||null},begin:async()=>({thread:{id:'thread'},message:{id:'message'}}),save:async input=>{saved.push(structuredClone(input));return{proposal:{id:'proposal'}};}}};
}
const evidence={status:'completed',outcome:'known',requestedModel:'gpt-6-luna',reasoningEffort:'max'};
const correction=input=>({originalUnitsSha256:input.originalUnitsSha256,corrections:[{occurrenceId:'b',motifId:'signal',startBeat:beat(0),fromRelation:'introduce',toRelation:'repeat',reason:'The same signal already appeared in section a.'}]});
test('completed sections recover through one metadata repair without changing any authored events',async()=>{
  const run=fixture(),original=structuredClone(run.state.units),calls=[];
  const h=harness(async request=>{calls.push(request);return{value:correction(request.input),evidence};});
  const result=await executeCompositionRun(run,h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(result.proposal.id,'proposal');assert.equal(calls.length,1);assert.equal(calls[0].input.planReviewId,run.reviewId);
  const final=h.snapshots.at(-1).state;
  assert.deepEqual(final.units.map(u=>u.events),original.map(u=>u.events));
  assert.deepEqual(final.motifHistoryRepair.originalUnits,original);
  assert.equal(final.units[1].motifs[0].relation,'repeat');
  assert.equal(final.motifHistoryRepair.originalUnitsSha256,hash(original));
  assert.equal(final.motifHistoryRepair.correctedUnitsSha256,hash(final.units));
  assert.equal(final.attempts[0].stage,'motif_history_repair');assert.equal(h.saved.length,1);
});
test('invalid metadata repair retains every section and cannot retry or publish on restart',async()=>{
  const run=fixture(),original=structuredClone(run.state.units);let calls=0;
  const h=harness(async request=>{calls++;return{value:{...correction(request.input),events:[]},evidence};});
  const result=await executeCompositionRun(run,h.options);assert(result.failure);assert.equal(calls,1);assert.equal(h.saved.length,0);
  const state=h.snapshots.at(-1).state;assert.deepEqual(state.units,original);
  const resumed=await executeCompositionRun({...run,leaseToken:crypto.randomUUID(),state},h.options);
  assert.equal(resumed.failure.code,'composition_attempt_budget_exhausted');assert.equal(calls,1);assert.equal(h.saved.length,0);
});
const freshCorrection=input=>({originalUnitsSha256:input.originalUnitsSha256,planDocumentSha256:input.planDocumentSha256,
  decision:'supported',explanation:'The exact earlier signal supports a repeat.',additions:[],corrections:[{
    motifId:'signal',startBeat:beat(0),fromRelation:'introduce',toRelation:'repeat',reason:'The same signal occurs in section a.',
    sourcePlacement:(({occurrenceId,motifId,startBeat,placementSha256})=>({occurrenceId,motifId,startBeat,placementSha256}))(input.sourcePlacements.find(item=>item.occurrenceId==='a'))}]});
for(const version of [1,2,3])test(`fresh V${version} sections repair chronology with one metadata successor and unchanged notes`,async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units=run.state.units.slice(0,1);const prefix=structuredClone(run.state.units);let calls=0;
  // A saved not-dispatched attempt selects the legacy wire contract without spending a call.
  if(version<3)run.state.attempts.push({id:crypto.randomUUID(),stage:'occurrence:b',attempt:0,status:'not_dispatched',...(version===2?{authoringContractVersion:2}:{})});
  const h=harness(async request=>{calls++;if(request.input.repairKind==='motif_receipts_v1')return{value:freshCorrection(request.input),evidence};
    assert.equal(request.input.occurrenceId,'b');return{value:version===3?{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}}:candidate,evidence};});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(result.proposal.id,'proposal');assert.equal(calls,2);
  const final=h.snapshots.at(-1).state;assert.equal(final.units.length,2);assert.equal(final.motifHistoryRepair,undefined);
  assert.equal(final.units[1].motifs[0].relation,'repeat');assert.deepEqual(final.units[1].events,candidate.events);assert.deepEqual(final.units.slice(0,1),prefix);
  const source=final.attempts.find(a=>a.stage==='occurrence:b'&&a.validationFailed);assert.equal(source.status,'failed');
  assert.equal(final.attempts.at(-1).attempt,0);assert.equal(final.motifReceiptCorrections.length,1);
  assert.equal(final.motifReceiptCorrections[0].sourceAttemptId,source.id);
});
test('unsupported fresh metadata preserves authored response and cannot retry or publish',async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units=run.state.units.slice(0,1);let calls=0;
  const h=harness(async request=>{calls++;return{value:request.input.repairKind?{originalUnitsSha256:request.input.originalUnitsSha256,planDocumentSha256:request.input.planDocumentSha256,decision:'unsupported',explanation:'Written evidence insufficient.',additions:[],corrections:[]}:{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure.code,'composition_motif_metadata_unsupported');assert.equal(calls,2);assert.equal(h.saved.length,0);
  const state=h.snapshots.at(-1).state;assert.equal(state.units.length,1);assert.deepEqual(h.events.find(e=>e.eventType==='completed').payload.output.events,candidate.events);
  const resumed=await executeCompositionRun({...run,leaseToken:crypto.randomUUID(),state},h.options);assert(resumed.failure);assert.equal(calls,2);assert.equal(h.saved.length,0);
});
test('valid new V3 sections attach with authored notes and motif chronology intact',async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);candidate.motifs[0].relation='repeat';run.state.units=run.state.units.slice(0,1);let calls=0;
  const original=structuredClone(run.state.units);
  const h=harness(async request=>{calls++;assert.equal(request.input.occurrenceId,'b');return{value:{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(result.proposal.id,'proposal');assert.equal(calls,1);
  const final=h.snapshots.at(-1).state;assert.deepEqual(final.units[0],original[0]);assert.deepEqual(final.units[1].events,candidate.events);
  assert.equal(final.units[1].motifs[0].relation,'repeat');assert.equal(h.saved.length,1);
});
test('retained boundary links are compiled from exact authored bounds without a provider call',async()=>{
  const run=fixture();run.state.units[1].motifs[0].relation='repeat';
  run.state.units[0].transition.eventIds=['a:entry','b:entry'];run.state.units[1].ending.eventIds=['b:entry'];
  const original=structuredClone(run.state.units);let calls=0;
  const h=harness(async()=>{calls++;throw new Error('Existing music must not be regenerated.');});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(calls,0);
  const final=h.snapshots.at(-1).state;
  assert.deepEqual(final.units.map(u=>u.events),original.map(u=>u.events));
  assert.deepEqual(final.units[0].transition.eventIds,['a:entry','b:entry','a:rest']);
  assert.deepEqual(final.units[1].ending.eventIds,['b:entry','b:rest']);
  assert.deepEqual(final.boundaryReceiptCompilations[0].originalUnits,original);
});
test('orphan motif tags recover through add-only receipts and retain all original notes and receipts',async()=>{
  const run=fixture();run.state.units[1].motifs=[];const original=structuredClone(run.state.units);let calls=0;
  const h=harness(async request=>{calls++;assert(request.input.unrepresentedGroups);return{value:{originalUnitsSha256:request.input.originalUnitsSha256,planDocumentSha256:request.input.planDocumentSha256,additions:[{occurrenceId:'b',motifId:'signal',startBeat:beat(0),durationBeats:beat(3),relation:'repeat',eventIds:['b:entry'],reason:'This authored signal repeats section a.'}]},evidence};});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(calls,1);
  const final=h.snapshots.at(-1).state;assert.deepEqual(final.units.map(u=>u.events),original.map(u=>u.events));
  assert.deepEqual(final.units[0].motifs,original[0].motifs);assert.deepEqual(final.motifCoverageRepair.originalUnits,original);
  assert.equal(final.units[1].motifs[0].relation,'repeat');assert.equal(final.attempts[0].stage,'motif_coverage_repair');
});
test('saved relation corrections reconcile across exact added coverage and boundary links without another history call',async()=>{
  const run=fixture(),second=run.state.units[1];
  second.events[0].durationBeats=beat(1);second.motifs[0].durationBeats=beat(1);
  second.events.splice(1,0,{...second.events[0],id:'b:extra',startBeat:beat(1),durationBeats:beat(2)});
  run.state.units[0].transition.eventIds=['a:entry','b:entry'];
  const source=structuredClone(run.state.units),rawResponse=correction({originalUnitsSha256:hash(source)});
  run.state.attempts=[{id:crypto.randomUUID(),stage:'motif_history_repair',attempt:0,status:'failed',validationFailed:true,output:structuredClone(rawResponse),outputSha256:hash(rawResponse),evidence}];
  let calls=0;
  const h=harness(async request=>{calls++;assert(request.input.unrepresentedGroups);return{value:{originalUnitsSha256:request.input.originalUnitsSha256,planDocumentSha256:request.input.planDocumentSha256,additions:[{occurrenceId:'b',motifId:'signal',startBeat:beat(1),durationBeats:beat(2),relation:'repeat',eventIds:['b:extra'],reason:'The authored second signal follows the first.'}]},evidence};});
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(calls,1);
  const final=h.snapshots.at(-1).state;assert.deepEqual(final.units.map(u=>u.events),source.map(u=>u.events));
  assert.equal(final.motifHistoryRepair.rebaseProof.sourceUnitsSha256,hash(source));
  assert.equal(final.motifHistoryRepair.rebaseProof.rawResponseSha256,hash(rawResponse));
  assert.equal(final.units[1].motifs[0].relation,'repeat');assert.equal(final.units[1].motifs.length,2);
  assert.equal(final.attempts.filter(a=>a.stage==='motif_history_repair').length,1);
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});

for(const mutation of ['missing','extra','identity','enum','order'])test(`malformed V3 ${mutation} cannot dispatch metadata correction`,async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units.splice(1);
  const wire={...candidate,motifs:[],requiredMotifPlacements:{signal:structuredClone(candidate.motifs[0])}};
  if(mutation==='missing')delete wire.requiredMotifPlacements.signal;
  if(mutation==='extra')wire.requiredMotifPlacements.other=wire.requiredMotifPlacements.signal;
  if(mutation==='identity')wire.requiredMotifPlacements.signal.motifId='other';
  if(mutation==='enum')wire.requiredMotifPlacements.signal.relation='invent';
  if(mutation==='order')wire.motifs=[candidate.motifs[0]];
  let calls=0;const h=harness(async request=>{calls++;assert.equal(request.input.repairKind,undefined);return{value:wire,evidence};});
  const result=await executeCompositionRun(run,h.options);assert(result.failure);assert.equal(calls,1);assert.equal(h.saved.length,0);
});
for(const field of ['runId','grooveMap','ending'])test(`chronology plus invalid ${field} cannot become a metadata candidate`,async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units.splice(1);
  if(field==='runId')candidate.runId=crypto.randomUUID();
  if(field==='grooveMap')candidate.grooveMap=[{startBeat:beat(-1),subdivisionBeats:beat(1),longShortRatio:beat(2)}];
  if(field==='ending')candidate.ending.intent='Changed approved ending';
  const h=harness(async request=>{assert.equal(request.input.repairKind,undefined);return{value:{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};});
  assert((await executeCompositionRun(run,h.options)).failure);assert.equal(h.saved.length,0);
});

async function successfulFresh(){
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units.splice(1);let calls=0;
  const h=harness(async request=>{calls++;return{value:request.input.repairKind?freshCorrection(request.input):{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};});
  assert.equal((await executeCompositionRun(run,h.options)).failure,undefined);
  return{run,candidate,h,calls:()=>calls};
}
for(const point of ['original_completion','correction_completion','before_attachment'])test(`crash at ${point} reuses completed receipts without redispatch`,async()=>{
  const {run,h,calls}=await successfulFresh();
  let state;
  if(point==='original_completion'){
    state=structuredClone(h.snapshots.find(s=>s.state.attempts.length===1&&s.state.attempts[0].status==='started').state);
    const sourceId=state.attempts[0].id;
    h.events.splice(0,h.events.length,...h.events.filter(e=>e.attemptId===sourceId&&e.eventType!=='validation_failed'));
  }else state=structuredClone(h.snapshots.findLast(s=>s.state.units.length===1&&s.state.attempts.length===2).state);
  const before=calls();
  const result=await executeCompositionRun({...run,state,leaseToken:crypto.randomUUID()},h.options);
  assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(calls()-before,point==='original_completion'?1:0);
  assert.equal(h.snapshots.at(-1).state.motifReceiptCorrections.length,1);
});
for(const fault of ['missing_start','missing_completion','unknown_correction','tampered_request','tampered_reference','tampered_prefix','tampered_notes','tampered_hash'])test(`${fault} correction replay fails closed with zero new calls`,async()=>{
  const {run,h,calls}=await successfulFresh();
  const state=structuredClone(h.snapshots.findLast(s=>s.state.units.length===1&&s.state.attempts.length===2).state);
  const source=state.attempts[0],correction=state.attempts[1];
  if(fault==='missing_start')h.events.splice(h.events.findIndex(e=>e.attemptId===source.id&&e.eventType==='started'),1);
  if(fault==='missing_completion'){
    h.events.splice(0,h.events.length,...h.events.filter(e=>e.attemptId!==source.id||e.eventType==='started'));delete source.output;
  }
  if(fault==='unknown_correction'){
    h.events.splice(0,h.events.length,...h.events.filter(e=>e.attemptId!==correction.id||e.eventType==='started'));correction.status='outcome_unknown';
  }
  if(fault==='tampered_request')h.events.find(e=>e.attemptId===correction.id&&e.eventType==='started').payload.input.motifRepairBinding.planReviewId=crypto.randomUUID();
  if(fault==='tampered_reference')state.referenceSetSha256='f'.repeat(64);
  if(fault==='tampered_prefix')state.units[0].events[0].velocity=50;
  if(fault==='tampered_notes'){
    const receipt=h.events.find(e=>e.attemptId===correction.id&&e.eventType==='completed');receipt.payload.output.events=[];
  }
  if(fault==='tampered_hash')h.events.find(e=>e.attemptId===correction.id&&e.eventType==='completed').payload.output.originalUnitsSha256='0'.repeat(64);
  const before=calls(),saves=h.saved.length;
  const result=await executeCompositionRun({...run,state,leaseToken:crypto.randomUUID()},h.options);
  assert(result.failure);assert.equal(calls(),before);assert.equal(h.saved.length,saves);
});
test('lease loss before metadata dispatch issues no successor call',async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units.splice(1);let calls=0;
  const h=harness(async()=>{calls++;return{value:{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};});
  h.options.repo.checkpointCompositionRun=async input=>{h.snapshots.push(structuredClone(input));return !input.state.attempts.some(a=>a.stage.includes(':motif_receipts:'));};
  const result=await executeCompositionRun(run,h.options);assert(result.failure);assert.equal(calls,1);assert.equal(h.saved.length,0);
});

test('compile:false and strict compiler retain V3 chronology rejection',()=>{
  const run=fixture(),unit=run.state.units[1],wire={...unit,motifs:[],requiredMotifPlacements:{signal:unit.motifs[0]}};
  const options={planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,runId:run.id,occurrenceId:'b',priorUnits:run.state.units.slice(0,1),contractVersion:3};
  for(const extra of [{},{compile:false,allowMotifRelationRepair:true}])assert.throws(()=>compileAuthoredCompositionUnit(wire,{...options,...extra}),error=>error.message.startsWith('compositionUnit.requiredMotifPlacements:')&&!error.compositionMotifCandidate);
});

async function originFixture({twoSections=false}={}){
  const {run,h}=await (twoSections?successfulTwoFresh():successfulFresh());run.state=structuredClone(h.snapshots.at(-1).state);
  const rows=h.events.map(e=>({AttemptEventId:crypto.randomUUID(),AttemptId:e.attemptId,Stage:run.state.attempts.find(a=>a.id===e.attemptId).stage,
    AttemptNumber:run.state.attempts.find(a=>a.id===e.attemptId).attempt,EventType:e.eventType,PayloadJson:stableJson(e.payload)}));
  // Fixture SQL identities match the injected ledger rather than the mock
  // repository's random return IDs. No external database is involved.
  for(const attempt of run.state.attempts)attempt.evidenceRef.providerAttemptEventIds=rows.filter(r=>r.AttemptId===attempt.id).map(r=>r.AttemptEventId);
  for(const [stage,output] of [['shared_palette',run.state.palette],...(!twoSections?[['occurrence:a',run.state.units[0]]]:[])]){
    const attempt={id:crypto.randomUUID(),stage,attempt:0,status:'completed',outputSha256:hash(output)};run.state.attempts.push(attempt);
    const input={fixture:stage},instructions='Retained fixture generation';
    const ev={...evidence,input,instructions,httpStatus:200,resolvedModel:'gpt-6-luna',requestSha256:hash({input,instructions}),output:[{content:[{type:'output_text',text:JSON.stringify(output)}]}]};
    for(const [EventType,payload] of [['started',{input,instructions}],['completed',{output,evidence:ev}]])rows.push({AttemptEventId:crypto.randomUUID(),AttemptId:attempt.id,Stage:stage,AttemptNumber:0,EventType,PayloadJson:stableJson(payload)});
  }
  const Sql={UniqueIdentifier:'uuid',MAX:-1,NVarChar:()=>'',Request:class{input(){return this;}async query(){return{recordset:rows};}}};
  return{run,rows,Sql};
}
test('SQL authenticated origin replays the exact failed source and completed metadata successor',async()=>{
  const {run,Sql}=await originFixture();const proof=await authenticateHeldDraftUnitOriginsInTransaction({},run.songId,run,run.state.units,Sql);assert.match(proof,/^[a-f0-9]{64}$/);
});
for(const fault of ['missing_source','missing_correction','tampered_tombstone','tampered_completion','forged_unit_and_audit','duplicate_attachment','duplicate_successor','missing_attachment'])test(`SQL origin rejects ${fault} without self-hashed fallback`,async()=>{
  const {run,rows,Sql}=await originFixture(),audit=run.state.motifReceiptCorrections[0];
  if(fault==='missing_source')rows.splice(rows.findIndex(r=>r.AttemptId===audit.sourceAttemptId&&r.EventType==='completed'),1);
  if(fault==='missing_correction')rows.splice(rows.findIndex(r=>r.AttemptId===audit.correctionAttemptId&&r.EventType==='completed'),1);
  if(fault==='tampered_tombstone'){
    const row=rows.find(r=>r.AttemptId===audit.sourceAttemptId&&r.EventType==='validation_failed'),payload=JSON.parse(row.PayloadJson);payload.output.events[0].velocity=12;row.PayloadJson=stableJson(payload);
  }
  if(fault==='tampered_completion'){
    const row=rows.find(r=>r.AttemptId===audit.correctionAttemptId&&r.EventType==='completed'),payload=JSON.parse(row.PayloadJson);payload.output.explanation='Changed response';row.PayloadJson=stableJson(payload);
    run.state.attempts.find(a=>a.id===audit.correctionAttemptId).outputSha256=hash(payload.output);audit.correctionCompletionSha256=hash(payload);audit.responseSha256=hash(payload.output);
  }
  if(fault==='forged_unit_and_audit'){
    run.state.units[1].events[0].velocity=12;audit.validatedUnitSha256=hash(run.state.units[1]);audit.correctedUnitSha256=hash(run.state.units[1]);audit.correctedUnitsSha256=hash(run.state.units);
  }
  if(fault==='duplicate_attachment')run.state.motifReceiptCorrections.push(structuredClone(audit));
  if(fault==='duplicate_successor')run.state.attempts.push({...run.state.attempts.find(a=>a.id===audit.correctionAttemptId),id:crypto.randomUUID()});
  if(fault==='missing_attachment')run.state.motifReceiptCorrections=[];
  await assert.rejects(()=>authenticateHeldDraftUnitOriginsInTransaction({},run.songId,run,run.state.units,Sql));
});

async function successfulTwoFresh(){
  const run=fixture(),candidates=structuredClone(run.state.units);candidates[0].motifs[0].relation='repeat';run.state.units=[];let calls=0;
  const h=harness(async request=>{
    calls++;
    if(request.input.repairKind){
      if(request.input.targetOccurrenceId==='b')return{value:freshCorrection(request.input),evidence};
      return{value:{originalUnitsSha256:request.input.originalUnitsSha256,planDocumentSha256:request.input.planDocumentSha256,decision:'supported',explanation:'The first actual signal introduces it.',additions:[],corrections:[{motifId:'signal',startBeat:beat(0),fromRelation:'repeat',toRelation:'introduce',sourcePlacement:null,reason:'No earlier placement exists.'}]},evidence};
    }
    const candidate=candidates.find(u=>u.occurrenceId===request.input.occurrenceId);
    return{value:{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence};
  });
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined,JSON.stringify(result.failure));assert.equal(calls,4);
  const state=h.snapshots.at(-1).state;assert.deepEqual(state.units.map(u=>u.events),candidates.map(u=>u.events));
  assert.deepEqual(state.motifReceiptCorrections.map(a=>a.targetOccurrenceId),['a','b']);assert.equal(new Set(state.motifReceiptCorrections.map(a=>a.correctionAttemptId)).size,2);
  return {run,h};
}
test('two missing sections each own one metadata successor and retain their written events',successfulTwoFresh);
test('chronology plus violated exact source lock never exposes a repair candidate',()=>{
  const run=fixture(),unit=run.state.units[1],plan=run.state.planDocument.musicalPlan;
  const reference={id:'source',contentHash:'a'.repeat(64),reviewState:'confirmed',kind:'midi',symbolic:{events:[{kind:'percussion',hitName:'snare',velocity:96,startBeat:beat(0),durationBeats:beat(3)}]}};
  plan.referenceUses=[{referenceId:'source',role:'Exact source',exact:true,placements:[{occurrenceId:'b',partId:'drums',sourceStartBeat:beat(0),sourceEndBeat:beat(3),startBeat:beat(4)}]}];
  run.state.planSha256=hash(run.state.planDocument);unit.planSha256=run.state.planSha256;run.state.units[0].planSha256=run.state.planSha256;
  assert.throws(()=>compileAuthoredCompositionUnit({...unit,motifs:[],requiredMotifPlacements:{signal:unit.motifs[0]}},{planDocument:run.state.planDocument,planRevisionId:run.state.baseRevisionId,planSha256:run.state.planSha256,runId:run.id,occurrenceId:'b',priorUnits:run.state.units.slice(0,1),references:[reference],contractVersion:3,allowMotifRelationRepair:true}),error=>error.code==='composition_source_changed'&&!error.compositionMotifCandidate);
});

test('SQL origin replays original corrected prefix after a later kept manual edit to the first section',async()=>{
  const {run,Sql}=await originFixture({twoSections:true}),baselineUnit=structuredClone(run.state.units[0]);
  run.state.units[0].events[0].velocity=55;
  const decision={id:crypto.randomUUID(),status:'kept',source:{occurrenceId:'a',mode:'provider_attempt',attemptId:run.state.motifReceiptCorrections[0].sourceAttemptId},baselineUnit,correctedUnit:structuredClone(run.state.units[0])};
  // This unit-origin layer receives manual decisions already authenticated by
  // its enclosing SQL transaction; prove it preserves the original prefix.
  run.state.unitRecoveryDecisions=[decision];run.state.unitRecoveryAttachments=[{decisionId:decision.id}];
  assert.match(await authenticateHeldDraftUnitOriginsInTransaction({},run.songId,run,run.state.units,Sql),/^[a-f0-9]{64}$/);
});

test('fresh correction retains original boundary-compilation audit and failed source identity',async()=>{
  const run=fixture(),candidate=structuredClone(run.state.units[1]);run.state.units.splice(1);candidate.ending.eventIds=['b:entry'];
  const h=harness(async request=>({value:request.input.repairKind?freshCorrection(request.input):{...candidate,motifs:[],requiredMotifPlacements:{signal:candidate.motifs[0]}},evidence}));
  const result=await executeCompositionRun(run,h.options);assert.equal(result.failure,undefined);
  const state=h.snapshots.at(-1).state,audit=state.boundaryReceiptCompilations.find(a=>a.occurrenceId==='b');assert(audit);
  assert.equal(audit.providerAttemptId,state.motifReceiptCorrections[0].sourceAttemptId);assert.deepEqual(state.units[1].events,candidate.events);
  assert.deepEqual(state.units[1].ending.eventIds,['b:entry','b:rest']);
});
