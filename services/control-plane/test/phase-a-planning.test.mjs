import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMusicalPlan, planContentHash, referenceSetHash } from '../src/musical-plan.mjs';
import { dispatchPhaseARoute } from '../src/phase-a-api.mjs';
import { executeCompositionRun as executeCompositionRunWithConformance } from '../src/phase-a-composer.mjs';
import { invokePhaseALuna } from '../src/phase-a-provider.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { sha256Hex,stableJson } from '../src/domain.mjs';
const songId='e7e94142-1c1c-497e-96b5-103afc1c440d',revisionId='fa0e43b7-9011-4cc9-bdab-d9f4ba1f40b5',runId='88d34579-a68a-4b09-bffd-6fa4bfb1e6b3',reviewId='539251ff-3c5c-4984-b207-0901542fbfe9';
const beat=n=>({n,d:1});
const noPlanningReceipts={append:async()=>{},recover:async()=>null};
function plan(){return {schemaVersion:1,brief:'A complete percussion composition',style:'Open personal hybrid',durationSeconds:8,parts:[{id:'drums',name:'Hand drums',role:'Interlocking pulse',kind:'percussion',required:true}],occurrences:[{id:'a',name:'Opening',startBeat:beat(0),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched rhythmic dialogue',recurringIdeaIds:[],transitionIntent:'Carry the pulse'},{id:'b',name:'Ending',startBeat:beat(8),durationBeats:beat(8),requiredPartIds:['drums'],harmonicIntent:'Unpitched rhythmic dialogue',recurringIdeaIds:[],transitionIntent:'Stop together'}],tempoMap:[{atBeat:beat(0),bpm:120}],meterMap:[{atBeat:beat(0),numerator:4,denominator:4}],motifs:[],vocalTreatment:'Instrumental',lyrics:[],referenceUses:[],protectedMaterial:[],ending:{occurrenceId:'b',intent:'Coordinated final hit'},openChoices:[]};}
function document(){return {schemaVersion:1,sectionDefinitions:[],sectionInstances:[],notes:'',musicalPlan:plan()};}
test('open styles and percussion-only plans are complete without forced guitar, drums schema roles, or return form',()=>{assert.deepEqual(validateMusicalPlan(plan(),{references:[],forApproval:true}),plan());});
test('approval rejects unresolved choices, timeline gaps, missing parts, inconsistent duration and absent ending',()=>{
  for(const mutate of [p=>p.openChoices.push('Choose ending'),p=>p.occurrences[1].startBeat=beat(9),p=>p.occurrences.forEach(o=>o.requiredPartIds=[]),p=>p.durationSeconds=60,p=>p.ending.occurrenceId='a']){const p=plan();mutate(p);assert.throws(()=>validateMusicalPlan(p,{references:[],forApproval:true}));}
});
test('reference and plan fingerprints are stable and change for reviewed source changes',()=>{
  const d=document();assert.equal(planContentHash(d),planContentHash(JSON.parse(JSON.stringify(d))));const changed=structuredClone(d);changed.musicalPlan.ending.intent='Fade';assert.notEqual(planContentHash(d),planContentHash(changed));
  assert.equal(referenceSetHash([{id:'b',contentHash:'2'},{id:'a',contentHash:'1'}]),referenceSetHash([{id:'a',contentHash:'1'},{id:'b',contentHash:'2'}]));assert.notEqual(referenceSetHash([{id:'a',contentHash:'1'}]),referenceSetHash([{id:'a',contentHash:'2'}]));
});
test('lyrics preserve exact text and hash; audio guidance cannot masquerade as exact notes',()=>{
  const p=plan(),text=' Keep\nALL  spaces. ';p.parts.push({id:'vocal',name:'Voice',role:'Lyrics',kind:'vocal',required:false});p.lyrics=[{referenceId:'lyric',sha256:sha256Hex(text),text,origin:'supplied',placements:[{occurrenceId:'a',partId:'vocal',startBeat:beat(0),endBeat:beat(4),textStart:0,textEnd:text.length}]}];const references=[{id:'lyric',kind:'lyrics',sha256:sha256Hex(text),text,origin:'supplied',reviewState:'confirmed'}];assert.equal(validateMusicalPlan(p,{references}).lyrics[0].text,text);p.lyrics[0].text=text.trim();assert.throws(()=>validateMusicalPlan(p,{references}));
  const audio=plan();audio.referenceUses=[{referenceId:'audio',role:'Exact melody',exact:true}];assert.throws(()=>validateMusicalPlan(audio,{references:[{id:'audio',kind:'audio',reviewState:'confirmed'}],forApproval:true}));
});
test('reference intake refuses requested lyric drafts submitted as source and preserves supplied text',async()=>{
  let saved;const options={song:async()=>({id:songId}),repo:{saveMusicReference:async({snapshot})=>{saved=snapshot;return {...snapshot,id:'ref'};}}};
  const pathname=`/v1/songs/${songId}/references`;await assert.rejects(dispatchPhaseARoute({method:'POST',pathname,body:{kind:'lyrics',text:'invented',origin:'requested_draft'}},options));
  const text=' Exact\r\nlyrics  ';await dispatchPhaseARoute({method:'POST',pathname,body:{kind:'lyrics',text}},options);assert.equal(saved.text,text);assert.equal(saved.sha256,sha256Hex(text));
});
test('creation passes the exact approval identity and duplicate submission key to the durable repository',async()=>{
  let request;const repo={createCompositionRun:async input=>{request=input;return {run:{id:runId},reused:true};}};
  const result=await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/composition-runs`,body:{baseRevisionId:revisionId,reviewId,idempotencyKey:'same-submission'}},{song:async()=>({id:songId}),repo,start:()=>{assert.fail('Duplicate submission must not start again');}});
  assert.equal(result.status,200);assert.equal(request.reviewId,reviewId);assert.equal(request.baseRevisionId,revisionId);
});
function run(){const d=document();return {id:runId,songId,reviewId,leaseToken:'token',state:{baseRevisionId:revisionId,planSha256:planContentHash(d),referenceSetSha256:referenceSetHash([]),planDocument:d,references:[],palette:null,units:[],attempts:[],failure:null}};}
function composerOptions(overrides={}){const snapshots=[];return {snapshots,evidenceStore:{append:async()=>{},recover:async()=>null},repo:{checkpointCompositionRun:async input=>{snapshots.push(structuredClone(input));return true;}},invoke:async({input})=>({value:input.occurrenceId?{occurrenceId:input.occurrenceId,requiredMotifPlacements:{},motifs:[]}:{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'Build the rhythmic dialogue'},evidence:{model:'gpt-6-luna'}}),validateUnit:v=>v,assemble:({units})=>({schemaVersion:3,events:[],units}),begin:async()=>({thread:{id:'thread'},message:{id:'message'}}),save:async()=>({proposal:{id:'proposal'}}),...overrides};}
test('whole composition persists every stage and publishes one complete proposal',async()=>{const o=composerOptions(),r=run();const result=await executeCompositionRun(r,o);assert.equal(result.proposal.id,'proposal');assert.equal(o.snapshots.at(-1).status,'completed');assert.equal(o.snapshots.at(-1).state.units.length,2);assert.equal(r.state.units.length,0);});
test('malformed units receive one targeted repair and never partially apply',async()=>{let unitCalls=0,saves=0;const o=composerOptions({invoke:async({input})=>({value:input.occurrenceId?(unitCalls++,{bad:true,requiredMotifPlacements:{},motifs:[]}):{motifs:[],harmonicVocabulary:[],partVocabulary:[],developmentStrategy:'x'},evidence:{model:'gpt-6-luna'}}),validateUnit:()=>{throw new Error('Missing required part');},save:async()=>{saves++;}});const result=await executeCompositionRun(run(),o);assert.equal(unitCalls,2);assert.equal(saves,0);assert.match(result.failure.message,/Missing required part/);assert.equal(o.snapshots.at(-1).status,'review_required');});
test('resume reuses completed sections and palette; provider uncertainty is retained without automatic retry',async()=>{const r=run();r.state.palette={saved:true};r.state.units=[{occurrenceId:'a'}];let calls=0;const o=composerOptions({invoke:async()=>{calls++;const e=new Error('Interrupted request');e.details={evidence:{outcome:'unknown'}};throw e;}});await executeCompositionRun(r,o);assert.equal(calls,1);assert.equal(o.snapshots.at(-1).state.units.length,1);assert.equal(o.snapshots.at(-1).state.attempts[0].status,'outcome_unknown');});
test('cancellation during a unit never publishes a proposal',async()=>{let saved=0,calls=0;const o=composerOptions({repo:{checkpointCompositionRun:async()=>++calls<3},save:async()=>{saved++;}});await executeCompositionRun(run(),o);assert.equal(saved,0);});
test('reviewed composition receipt rejects changed plan, output, and partial document mutation',()=>{const before=document(),composition={schemaVersion:3,events:[]},op={type:'compose_reviewed_plan',runId,reviewId,planSha256:planContentHash(before),composition,compositionSha256:sha256Hex(stableJson(composition))};const after={...structuredClone(before),schemaVersion:2,composition};assert.equal(validateStoredCompositionProposal({beforeDocument:before,afterDocument:after,operations:[op],baseRevisionId:revisionId}),true);after.notes='tampered';assert.throws(()=>validateStoredCompositionProposal({beforeDocument:before,afterDocument:after,operations:[op],baseRevisionId:revisionId}));});
test('provider always requests Luna max and retains incomplete provider evidence',async()=>{
  let sent;const options={verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),acquireSlot:async()=>async()=>{},endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',credential:{getToken:async()=>({token:'test'})},fetchImpl:async(url,init)=>{sent=JSON.parse(init.body);return new Response(`data: ${JSON.stringify({type:'response.incomplete',sequence_number:0,response:{id:'r',model:'gpt-6-luna-2026-09-22',status:'incomplete',usage:{output_tokens:9},output:[]}})}\n\n`,{status:200,headers:{'content-type':'text/event-stream'}});}};
  await assert.rejects(invokePhaseALuna({instructions:'test',input:{}},options),e=>e.details.evidence.status==='incomplete');assert.equal(sent.reasoning.effort,'max');assert.equal(sent.model,'serviceroad-coproducer-luna');assert.equal(sent.store,false);assert.equal(sent.stream,true);
});

test('deliberate recovery reuses a locally saved completed provider receipt without another provider call',async()=>{const r=run();r.state.palette={saved:true};r.state.units=[{occurrenceId:'a'}];r.state.attempts=[{id:'saved-attempt',stage:'occurrence:b',status:'acknowledged_interruption'}];let calls=0;const o=composerOptions({evidenceStore:{append:async()=>{},recover:async()=>({output:{occurrenceId:'b'},evidence:{model:'gpt-6-luna'}})},invoke:async()=>{calls++;throw new Error('Must reuse the completed provider output');}});const result=await executeCompositionRun(r,o);assert.equal(calls,0);assert.equal(result.proposal.id,'proposal');assert.equal(o.snapshots.at(-1).state.attempts[0].recoveredFromLocalReceipt,true);});

test('unreadable musical files retain their original asset and import error without claiming exact notes',async()=>{
  let saved;const assetId='fe31dd49-b23c-419b-9ec0-cdd4ac22e4f9';
  const options={song:async()=>({id:songId}),asset:async()=>({id:assetId,sha256:sha256Hex('unsupported'),contentType:'text/x-abc',byteCount:11,provenance:{source:'test'}}),linked:async()=>true,readSource:async()=>Buffer.from('unsupported'),repo:{saveMusicReference:async({snapshot})=>{saved=snapshot;return{...snapshot,id:'ref'};}}};
  const result=await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/references`,body:{kind:'abc',assetId}},options);
  assert.equal(result.status,201);assert.equal(saved.assetId,assetId);assert.equal(saved.sha256,sha256Hex('unsupported'));assert(saved.importFailure.message);assert.equal(saved.reviewState,'needs_review');assert.equal(saved.symbolic,undefined);
});

test('audio intake pins exact original bounds independently of later region edits',async()=>{
  const assetId='fe31dd49-b23c-419b-9ec0-cdd4ac22e4f9',regionId='a4cdb155-f3b2-4efa-9ff0-edfd5f4b9390';
  const region={id:regionId,sourceAssetId:assetId,startSample:48000,endSample:144000};let saved;
  const options={song:async()=>({id:songId}),asset:async()=>({id:assetId,sha256:'a'.repeat(64),contentType:'audio/wav',byteCount:400000,provenance:{source:'test'}}),linked:async()=>true,workbench:async()=>({regions:[region],assets:[{asset:{id:assetId},sampleCount:240000,decodeSampleRateHz:48000}]}),repo:{saveMusicReference:async({snapshot})=>{saved=structuredClone(snapshot);return{...snapshot,id:'ref'};}}};
  await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/references`,body:{kind:'audio',assetId,audioRegionId:regionId}},options);
  region.startSample=96000;region.endSample=192000;
  assert.equal(saved.startSample,48000);assert.equal(saved.endSample,144000);assert.equal(saved.sampleRateHz,48000);assert.equal(saved.assetId,assetId);assert.equal(saved.sha256,'a'.repeat(64));
});

test('explicit recovery revalidates preserved output after a contract fix without regenerating the unit',async()=>{const r=run();r.state.palette={saved:true};r.state.units=[{occurrenceId:'a'}];r.state.attempts=[{id:'old-attempt',stage:'occurrence:b',status:'failed',validationFailed:true,output:{occurrenceId:'b'}}];let calls=0;const o=composerOptions({invoke:async()=>{calls++;throw new Error('Saved output should be revalidated first');}});const result=await executeCompositionRun(r,o);assert.equal(calls,0);assert.equal(result.proposal.id,'proposal');assert.equal(o.snapshots.at(-1).state.attempts[0].revalidatedRetainedOutput,true);});

test('registered engineering Songs receive test decisions while a similar external key does not classify real Songs',async()=>{
  for(const registered of [true,false]) {let saved;await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/plan-review`,body:{baseRevisionId:revisionId,contentHash:'a'.repeat(64)}},{song:async()=>({id:songId,externalKey:'phase-a-personal-song',engineeringFixture:registered}),repo:{approveMusicalPlan:async input=>{saved=input;return{id:'review'};}}});assert.equal(saved.engineeringDecision,registered);}
});

test('planning associates its saved request with durable candidate and terminal outcomes',async()=>{
  for(const malformed of [false,true]) {
    const notices=[];let started;
    const candidate=plan();if(malformed)candidate.occurrences[1].startBeat=beat(9);
    const options={planningEvidenceStore:noPlanningReceipts,song:async()=>({id:songId}),plan:async()=>({currentRevision:{id:revisionId,document:document()}}),repo:{listMusicReferences:async()=>[]},beginPlan:async input=>{started=input;return{thread:{id:'thread'},message:{id:'request-id'}};},invoke:async()=>({value:{musicalPlan:candidate},evidence:{status:'completed'}}),notice:async input=>{notices.push(input);},append:async input=>({currentRevision:{id:'saved-revision',document:input.document}})};
    const action=dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/musical-plan`,body:{baseRevisionId:revisionId,brief:'Compose my complete test song',style:'Open style'}},options);
    if(malformed)await assert.rejects(action);else assert.equal((await action).status,201);
    assert.equal(started.mode,'phase_a_planning');
    assert.equal(notices[0].context.planningStatus,'candidate_received');
    assert.equal(notices.at(-1).context.planningStatus,malformed?'failed':'completed');
    assert(notices.every(n=>n.context.requestMessageId==='request-id'));
    if(malformed)assert.match(notices.at(-1).context.failure.message,/gaps or overlaps/);
  }
});

test('a supplementary planning notice failure cannot turn a saved Plan into a failed request',async()=>{
  const notices=[];let appended=0;
  const result=await dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/musical-plan`,body:{baseRevisionId:revisionId,brief:'Complete my instrumental test',style:'Open style'}},{planningEvidenceStore:noPlanningReceipts,song:async()=>({id:songId}),plan:async()=>({currentRevision:{id:revisionId,document:document()}}),repo:{listMusicReferences:async()=>[]},beginPlan:async()=>({thread:{id:'thread'},message:{id:'request-id'}}),invoke:async()=>({value:{musicalPlan:plan()},evidence:{status:'completed'}}),append:async input=>{appended++;return{currentRevision:{id:'saved-revision',document:input.document}};},notice:async input=>{notices.push(input);if(input.context.planningStatus==='completed')throw new Error('Notice insert interrupted');}});
  assert.equal(result.status,201);assert.equal(appended,1);assert.equal(result.body.plan.currentRevision.id,'saved-revision');assert.match(result.body.noticeWarning,/plan is saved/);assert(!notices.some(n=>n.context.planningStatus==='failed'));
});

test('progress polling omits diagnostic payloads while full run reads retain exact recovery material',async()=>{
  const saved=run();saved.state.units=[{occurrenceId:'a',events:[{midi:60}]}];saved.state.attempts=[{id:'attempt',stage:'occurrence:a',status:'completed',output:{large:'retained output'},evidence:{rawResponse:'retained provider record'}}];
  const options={song:async()=>({id:songId}),repo:{listCompositionRuns:async()=>[saved],getCompositionRun:async()=>saved,listCompositionProviderAttempts:async()=>[{eventType:'completed',payload:{full:'saved evidence'}}]}};
  const list=await dispatchPhaseARoute({method:'GET',pathname:`/v1/songs/${songId}/composition-runs`},options);
  assert.deepEqual(list.body.runs[0].state.units,[{occurrenceId:'a'}]);assert.equal(list.body.runs[0].state.attempts[0].stage,'occurrence:a');assert.equal(list.body.runs[0].state.attempts[0].evidence,undefined);assert.equal(list.body.runs[0].state.attempts[0].output,undefined);
  const read=await dispatchPhaseARoute({method:'GET',pathname:`/v1/songs/${songId}/composition-runs/${runId}`},options);assert.deepEqual(read.body.run,saved);assert.equal(read.body.providerAttempts[0].payload.full,'saved evidence');assert.deepEqual(saved.state.units[0].events,[{midi:60}]);
});

function planningRecoveryFixture({candidate=true,references=[]}={}) {
  const requestId='4d95c949-b53c-4bcd-a1ae-ec17ec0502e8', calls={provider:0,begin:[],append:[],notices:[],savedReferences:[]};
  const request={id:requestId,content:'The exact saved brief',context:{basePlanRevisionId:revisionId,planningInput:{style:'The exact saved style',writeOriginalLyrics:false,referenceIdentities:references.map(r=>({id:r.id,contentHash:r.contentHash})),referenceSetSha256:referenceSetHash(references)}}};
  const response={musicalPlan:plan(),draftLyrics:null};
  const recovery={request,candidateNotice:candidate?{context:{plannerResponse:response,providerEvidence:{status:'completed',id:'retained-response'}}}:null};
  const options={planningEvidenceStore:noPlanningReceipts,song:async()=>({id:songId}),plan:async()=>({currentRevision:{id:revisionId,document:document()}}),repo:{listMusicReferences:async()=>references,saveMusicReference:async({snapshot})=>{calls.savedReferences.push(snapshot);return{...snapshot,id:'new-reference'};}},planningRecovery:async()=>recovery,beginPlan:async input=>{calls.begin.push(input);return{thread:{id:'thread'},message:{id:'new-request'}};},invoke:async input=>{calls.provider++;calls.providerInput=input;return{value:response,evidence:{status:'completed'}};},notice:async input=>{calls.notices.push(input);},append:async input=>{calls.append.push(input);return{currentRevision:{id:'saved-revision',document:input.document}};}};
  const action=overrides=>dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/musical-plan`,body:{baseRevisionId:revisionId,recoverRequestId:requestId,acknowledgeUnfinishedPlanning:true,brief:'Must not replace saved brief',style:'Must not replace saved style',writeOriginalLyrics:true,...overrides}},options);
  return{calls,request,response,recovery,options,action};
}
test('planning recovery requires acknowledgment and reuses an exact retained candidate without a provider call',async()=>{
  const f=planningRecoveryFixture();await assert.rejects(f.action({acknowledgeUnfinishedPlanning:false}),e=>e.code==='planning_recovery_review_required');assert.equal(f.calls.begin.length,0);
  assert.equal((await f.action()).status,201);assert.equal(f.calls.provider,0);assert.equal(f.calls.begin[0].message,f.request.content);assert.equal(f.calls.begin[0].planningInput.style,'The exact saved style');assert.equal(f.calls.begin[0].planningInput.writeOriginalLyrics,false);assert.equal(f.calls.append[0].planningRequestId,'new-request');assert.deepEqual(f.calls.notices[0].context.plannerResponse,f.response);
});
test('planning recovery without a saved candidate deliberately retries only the exact saved inputs',async()=>{
  const f=planningRecoveryFixture({candidate:false});assert.equal((await f.action()).status,201);assert.equal(f.calls.provider,1);assert.equal(f.calls.providerInput.input.brief,f.request.content);assert.equal(f.calls.providerInput.input.style,f.request.context.planningInput.style);assert.equal(f.calls.providerInput.input.writeOriginalLyrics,false);
});
test('planning recovery rejects changed references and a changed base before starting another request',async()=>{
  for(const changed of ['references','base','inputs']) {const f=planningRecoveryFixture();if(changed==='references')f.request.context.planningInput.referenceSetSha256=referenceSetHash([{id:'changed',contentHash:'changed'}]);if(changed==='base')f.request.context.basePlanRevisionId=runId;if(changed==='inputs')delete f.request.context.planningInput;
    await assert.rejects(f.action(),e=>e.code===({references:'planning_references_changed',base:'stale_plan_revision',inputs:'planning_inputs_need_review'}[changed]));assert.equal(f.calls.provider,0);assert.equal(f.calls.begin.length,0);
  }
});
test('planning recovery reuses its exact requested lyric draft and preserves the full candidate response',async()=>{
  const text=' Keep\r\nALL  spaces. ',owner='4d95c949-b53c-4bcd-a1ae-ec17ec0502e8';
  const reference={id:'existing-lyrics',contentHash:'c'.repeat(64),kind:'lyrics',origin:'requested_draft',text,sha256:sha256Hex(text),reviewState:'needs_review',provenance:{planningRequestId:owner}};
  const f=planningRecoveryFixture({references:[reference]});f.request.context.planningInput.writeOriginalLyrics=true;f.request.context.planningInput.referenceSetSha256=referenceSetHash([]);
  f.response.draftLyrics=text;f.response.musicalPlan.parts.push({id:'vocal',name:'Voice',role:'Exact draft lyrics',kind:'vocal',required:false});f.response.musicalPlan.lyrics=[{referenceId:'new_lyrics',sha256:sha256Hex(text),text,origin:'requested_draft',placements:[{occurrenceId:'a',partId:'vocal',startBeat:beat(0),endBeat:beat(4),textFragment:text,textOccurrence:0}]}];
  assert.equal((await f.action()).status,201);assert.equal(f.calls.provider,0);assert.equal(f.calls.savedReferences.length,0);assert.equal(f.calls.append[0].document.musicalPlan.lyrics[0].referenceId,reference.id);assert.equal(f.calls.append[0].document.musicalPlan.lyrics[0].text,text);assert.equal(f.calls.notices[0].context.plannerResponse.draftLyrics,text);assert.equal(f.response.musicalPlan.lyrics[0].referenceId,'new_lyrics');
});

test('a completed planning response survives a SQL candidate-notice failure and is recovered without another provider call',async()=>{
  const f=planningRecoveryFixture({candidate:false});let retained=null,failNotice=true;
  f.options.planningEvidenceStore={append:async input=>{retained={plannerResponse:structuredClone(input.plannerResponse),providerEvidence:structuredClone(input.providerEvidence)};},recover:async()=>retained};
  f.options.beginPlan=async input=>{f.calls.begin.push(input);return{thread:{id:'thread'},message:{id:f.request.id}};};
  f.options.notice=async input=>{if(failNotice&&input.context.planningStatus==='candidate_received'){failNotice=false;throw new Error('SQL candidate insert interrupted');}f.calls.notices.push(input);};
  await assert.rejects(dispatchPhaseARoute({method:'POST',pathname:`/v1/songs/${songId}/musical-plan`,body:{baseRevisionId:revisionId,brief:f.request.content,style:f.request.context.planningInput.style}},f.options),/SQL candidate insert interrupted/);
  assert.equal(f.calls.provider,1);assert.equal(f.calls.append.length,0);assert.deepEqual(retained.plannerResponse,f.response);
  assert.equal((await f.action()).status,201);assert.equal(f.calls.provider,1);assert.equal(f.calls.append.length,1);assert.deepEqual(f.calls.notices[0].context.plannerResponse,f.response);
});

test('a local receipt failure still saves the complete SQL candidate for recovery without another provider call',async()=>{
  const f=planningRecoveryFixture({candidate:false});let rejectAppend=true;
  f.options.planningEvidenceStore={append:async()=>{throw new Error('Local disk unavailable');},recover:async()=>null};
  f.options.notice=async input=>{f.calls.notices.push(input);if(input.context.planningStatus==='candidate_received')f.recovery.candidateNotice={context:input.context};};
  f.options.append=async input=>{if(rejectAppend){rejectAppend=false;throw new Error('Revision insert interrupted');}f.calls.append.push(input);return{currentRevision:{id:'saved-revision',document:input.document}};};
  await assert.rejects(f.action(),/Revision insert interrupted/);assert.equal(f.calls.provider,1);assert.deepEqual(f.recovery.candidateNotice.context.plannerResponse,f.response);
  assert.equal((await f.action()).status,201);assert.equal(f.calls.provider,1);assert.equal(f.calls.append.length,1);
});
test('failure of both planning stores returns the exact completed candidate and provider evidence without retry',async()=>{
  const f=planningRecoveryFixture({candidate:false});f.options.planningEvidenceStore={append:async()=>{throw new Error('Local disk unavailable');},recover:async()=>null};f.options.notice=async()=>{throw new Error('SQL unavailable');};
  await assert.rejects(f.action(),e=>e.code==='planning_candidate_persistence_failed'&&assert.deepEqual(e.details.plannerResponse,f.response)===undefined&&e.details.providerEvidence.status==='completed');assert.equal(f.calls.provider,1);assert.equal(f.calls.append.length,0);
});

// This suite isolates its named kernel behavior; production conformance is exercised separately.
const executeCompositionRun=(run,options={})=>executeCompositionRunWithConformance(run,{...options,reviewPlanConformance:async({request})=>({contractVersion:1,status:"pass",planSha256:request.planSha256,compositionSha256:request.compositionSha256,assessment:{issues:[]},failedOccurrenceIds:[]})});

test('explicitly deferred lyric decisions remain unresolved while the musical plan can be approved',()=>{
 const p=plan();p.parts.push({id:'voice',name:'Voice',role:'Reserved melodic vocal line; words unwritten',kind:'vocal',required:false});
 p.openChoices=['Write the chorus words'];p.deferredLyrics=[{choice:p.openChoices[0],occurrenceIds:['b']}];
 const result=validateMusicalPlan(p,{references:[],forApproval:true});
 assert.deepEqual(result.openChoices,['Write the chorus words']);assert.deepEqual(result.lyrics,[]);assert.deepEqual(result.deferredLyrics,p.deferredLyrics);
 const unresolved=structuredClone(p);unresolved.openChoices.push('Choose the ending');assert.throws(()=>validateMusicalPlan(unresolved,{forApproval:true}),/Resolve the open musical choices/);
 for(const mutate of [x=>x.deferredLyrics[0].choice='Other words',x=>x.deferredLyrics[0].occurrenceIds=['missing'],x=>x.deferredLyrics[0].occurrenceIds=[],x=>x.parts=x.parts.filter(part=>part.kind!=='vocal'),x=>x.deferredLyrics.push(x.deferredLyrics[0])]){
  const invalid=structuredClone(p);mutate(invalid);assert.throws(()=>validateMusicalPlan(invalid,{forApproval:true}));
 }
});
