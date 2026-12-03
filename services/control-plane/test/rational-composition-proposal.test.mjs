import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {compileCoproducerProposal,validateCoproducerRequest} from '../src/coproducer.mjs';
import {resolveCoproducerContext} from '../src/coproducer-repository.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {compileRationalCompositionEdit,rationalCompositionContext,validateStoredRationalEdit,normalizeRationalSelection} from '../src/rational-composition-proposal.mjs';
const revision='00000000-0000-4000-8000-000000000001';
function fixture(prepare=()=>{}){
 const input=rationalFixture();delete input.planDocument.title;
 Object.assign(input.planDocument,{schemaVersion:1,sectionDefinitions:[],sectionInstances:[],notes:''});
 Object.assign(input.planDocument.musicalPlan,{schemaVersion:1,vocalTreatment:'Supplied vocal line',referenceUses:[],protectedMaterial:[]});
 input.planDocument.musicalPlan.occurrences[1].transitionIntent='Stop';prepare(input.planDocument);
 input.planSha256=sha256Hex(stableJson(input.planDocument));for(const unit of input.units)unit.planSha256=input.planSha256;
 return {...input.planDocument,schemaVersion:2,composition:assembleCompositionV3(input)};
}
const selection={occurrenceId:'verse-a',partId:'guitar'};
const operation=()=>({type:'edit_rational_composition',...selection,changes:[{eventId:'verse-a:entry',midi:49}]});
const compile=(document,op=operation(),target=selection)=>compileRationalCompositionEdit({document,operation:op,selection:target,baseRevisionId:revision});
test('rational score selection provides exact events and whole-song context',()=>{
 const document=fixture(),context=rationalCompositionContext(document,selection);
 assert.equal(context.form.length,2);assert.equal(context.events.length,4);assert.equal(context.baseCompositionSha256.length,64);
 assert(context.events.every(e=>e.partId==='guitar'&&e.occurrenceId==='verse-a'));
 assert.throws(()=>normalizeRationalSelection({...selection,extra:true}));
});
test('bounded musical proposal preserves all other parts, occurrences and Plan decisions, then replays at Apply',()=>{
 const beforeDocument=fixture(),original=structuredClone(beforeDocument),result=compile(beforeDocument);
 assert.deepEqual(beforeDocument,original);
 const changed=result.afterDocument.composition.events.find(e=>e.id==='verse-a:entry');assert.equal(changed.midi,49);
 for(const event of original.composition.events)if(event.id!==changed.id)assert.deepEqual(result.afterDocument.composition.events.find(e=>e.id===event.id),event);
 assert.deepEqual(result.afterDocument.musicalPlan,original.musicalPlan);
 assert.equal(result.afterDocument.composition.reviewState,'review_required');
 assert.equal(validateStoredRationalEdit({beforeDocument,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision}),true);
 result.afterDocument.composition.events.find(e=>e.id==='verse-a:vocal-note').midi=70;
 assert.throws(()=>validateStoredRationalEdit({beforeDocument,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision}));
});
test('rejects another part, occurrence, unknown properties, duplicate changes and stale hashes',()=>{
 for(const mutate of [op=>op.partId='vocal',op=>op.occurrenceId='refrain-b',op=>op.changes[0].eventId='verse-a:vocal-note',op=>op.changes[0].kind='rest',op=>op.changes.push(op.changes[0]),op=>op.baseCompositionSha256='0'.repeat(64),op=>op.changes[0].midi=128]){
 const op=operation();mutate(op);assert.throws(()=>compile(fixture(),op));
 }
});
test('rational duration and coverage invariants reject invalid proposed timing',()=>{
 const op=operation();op.changes=[{eventId:'verse-a:entry',startBeat:{n:99,d:1}}];assert.throws(()=>compile(fixture(),op));
 const noOp=operation();noOp.changes[0].midi=48;assert.throws(()=>compile(fixture(),noOp));
});
test('exact reference placements are protected even inside the selected part',()=>{
 const document=fixture(document=>{document.musicalPlan.referenceUses=[{referenceId:'source',role:'Exact melody',exact:true,placements:[{occurrenceId:'verse-a',partId:'guitar',startBeat:{n:0,d:1},sourceStartBeat:{n:0,d:1},sourceEndBeat:{n:1,d:1}}]}];});
 assert.throws(()=>compile(document),/exact source placement/);
});

test('normal proposal compilation and persisted Apply integrity support the rational selection',async()=>{
 const document=fixture(),songId='00000000-0000-4000-8000-000000000002';
 const request=validateCoproducerRequest({baseRevisionId:revision,message:'Lower the first melody note',mode:'conversation',context:{kind:'song',id:songId,rationalSelection:selection}});
 const context=await resolveCoproducerContext(null,{songId,baseRevisionId:revision,context:request.context,document});
 assert.equal(context.rationalContext.events.length,4);
 const response={summary:'Lower selected melody',rationale:'One note in the selected part changes.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[operation()]};
 const compiled=compileCoproducerProposal({document,response,context,baseRevisionId:revision,idSeed:songId,requestMode:'conversation'});
 assert.equal(compiled.afterDocument.composition.events.find(e=>e.id==='verse-a:entry').midi,49);
 assert.equal(validateStoredRationalEdit({...compiled,baseRevisionId:revision}),true);
});
test('a scoped rational request cannot escape through an older conversation operation',()=>{
 const response={summary:'Change form',rationale:'Replacement',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[{type:'set_outline',draft:{}}]};
 assert.throws(()=>compileCoproducerProposal({document:fixture(),response,context:{rationalSelection:selection},baseRevisionId:revision,requestMode:'conversation'}));
});
test('changed Plan decisions invalidate the prior score selection instead of editing against stale intent',()=>{
 const document=fixture();document.musicalPlan.occurrences[0].harmonicIntent='A different harmony';
 assert.throws(()=>compile(document),/current Plan differs/);
});
test('allowed variation axes are enforced at creation and retained through Apply replay',()=>{
 const document=fixture(),target={...selection,allowedChanges:['pitch']},result=compile(document,operation(),target);
 assert.deepEqual(result.operation.allowedChanges,['pitch']);
 assert.equal(validateStoredRationalEdit({beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision}),true);
 const timing=operation();timing.changes[0].velocity=90;assert.throws(()=>compile(document,timing,target),/variation axes/);
 const forged=operation();forged.allowedChanges=['pitch','dynamics'];assert.throws(()=>compile(document,forged,target),/allowed musical axes/);
});
test('provider receives the rational edit contract and selected score rather than legacy song drafting',async()=>{
 const {invokeFoundryCoproducer}=await import('../src/coproducer.mjs');
 const document=fixture(),songId='00000000-0000-4000-8000-000000000002';let sent;
 const context=await resolveCoproducerContext(null,{songId,baseRevisionId:revision,context:{kind:'song',id:songId,rationalSelection:selection},document});
 const response={summary:'Pitch suggestion',rationale:'Change the first pitch.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[operation()]};
 const result=await invokeFoundryCoproducer({request:{message:'Make the first note lower.',mode:'conversation',context:{kind:'song',id:songId,rationalSelection:selection}},source:{song:{id:songId},context,plan:{currentRevision:{id:revision,document}}}}, {
 endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna', verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}), acquireSlot:async()=>async()=>{},credential:{getToken:async()=>({token:'synthetic-test-token'})},fetchImpl:async(_url,options)=>{
  sent=JSON.parse(options.body);return new Response(JSON.stringify({id:'synthetic-response',model:'gpt-6-luna',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(response)}]}]}),{status:200,headers:{'content-type':'application/json'}});
 }});
 assert.match(sent.instructions,/allowedChanges/);
 const {plannerResponseSchema}=await import('../src/coproducer-planner-contract.mjs');
 const {rationalEditResponseSchema}=await import('../src/rational-composition-proposal.mjs');
 assert.deepEqual(sent.text.format.schema,plannerResponseSchema(rationalEditResponseSchema(context.rationalSelection)));
 assert.ok(JSON.stringify(sent.text.format.schema).includes('edit_rational_composition'));
 const input=JSON.parse(sent.input[0].content[0].text);assert.equal(input.context.rationalContext.events.length,4);
 assert.equal(input.plan.currentRevision.document,undefined);assert.equal(input.canDevelopConnectedSong,undefined);
 assert.equal(result.structuredProposal.operations[0].type,'edit_rational_composition');
});
test('hard and soft musical locks constrain proposals before provider work and at the revision boundary',async()=>{
 const {assertCompositionConstraints,validateCompositionConstraints}=await import('../src/composition-constraints.mjs');
 const before=fixture(),edited=compile(before).afterDocument;
 before.compositionConstraints=[{...selection,state:'hard_lock',allowedChanges:[]}];
 assert.equal(validateCompositionConstraints(before).length,1);
 assert.throws(()=>compile(before),/hard-locked/);
 const unlockedAndEdited={...edited,compositionConstraints:[]};
 assert.throws(()=>assertCompositionConstraints(before,unlockedAndEdited),/Hard-locked/);
 const unlockOnly={...structuredClone(before),compositionConstraints:[]};assert.equal(assertCompositionConstraints(before,unlockOnly),true);
 before.compositionConstraints[0]={...selection,state:'soft_lock',allowedChanges:['pitch']};
 assert.equal(assertCompositionConstraints(before,edited),true);
 assert.throws(()=>compile(before,operation()),/soft lock/);
 assert.equal(compile(before,operation(),{...selection,allowedChanges:['pitch']}).operation.changes[0].midi,49);
 const dynamics=structuredClone(edited);dynamics.composition.events.find(e=>e.id==='verse-a:entry').velocity=90;
 assert.throws(()=>assertCompositionConstraints(before,dynamics),/Soft-locked/);
});
test('musical protection survives Plan serialization and rejects malformed or dangling rules',async()=>{
 const {validateSongPlanDocument}=await import('../src/song-plan.mjs');
 const document=fixture();document.compositionConstraints=[{...selection,state:'hard_lock',allowedChanges:[]}];
 assert.deepEqual(validateSongPlanDocument(document).compositionConstraints,document.compositionConstraints);
 for(const mutate of [d=>d.compositionConstraints[0].partId='missing',d=>d.compositionConstraints[0].state='locked',d=>d.compositionConstraints[0].allowedChanges=['pitch'],d=>d.compositionConstraints.push(d.compositionConstraints[0])]){
 const invalid=structuredClone(document);mutate(invalid);assert.throws(()=>validateSongPlanDocument(invalid));
 }
});
test('held whole-song score can be read and auditioned without claiming approval or contacting providers',async()=>{
 const {dispatchPhaseARoute}=await import('../src/phase-a-api.mjs');
 const songId='00000000-0000-4000-8000-000000000002',runId='00000000-0000-4000-8000-000000000003';
 const composition=fixture().composition,scoreHash=sha256Hex(stableJson(composition));
 const run={id:runId,status:'review_required',state:{baseRevisionId:revision,composition,compositionSha256:scoreHash,attempts:[{privateDiagnostic:'not returned'}]}};
 const request={method:'GET',pathname:`/v1/songs/${songId}/composition-runs/${runId}/score`};
 const options={song:async()=>({id:songId}),repo:{getCompositionRun:async(s,r)=>{assert.equal(s,songId);assert.equal(r,runId);return run;},listCompositionProviderAttempts:async()=>{throw new Error('No diagnostics needed');}},invoke:async()=>{throw new Error('Must not call provider');}};
 const result=await dispatchPhaseARoute(request,options);
 assert.equal(result.status,200);assert.equal(result.body.status,'review_required');assert.equal(result.body.compositionSha256,scoreHash);assert.equal(result.body.composition.events.length,composition.events.length);
 assert.equal(result.body.providerAttempts,undefined);assert.equal(result.body.run,undefined);
 run.state.compositionSha256='a'.repeat(64);await assert.rejects(dispatchPhaseARoute(request,options),/retained identity/);
 delete run.state.composition;await assert.rejects(dispatchPhaseARoute(request,options),/no complete retained score/);
});
test('pitch edits do not reorder simultaneous unselected events or disguise a no-op as an edit',()=>{
 const document=fixture();
 const simultaneous=document.composition.events.filter(e=>e.startBeat.n===0).reverse();
 document.composition.events=[...simultaneous,...document.composition.events.filter(e=>e.startBeat.n!==0)];
 const result=compile(document);assert.deepEqual(result.afterDocument.composition.events.map(e=>e.id),document.composition.events.map(e=>e.id));
 const noop=operation();noop.changes[0].midi=48;assert.throws(()=>compile(document,noop),/does not change/);
});
test('part preservation also protects its audible tempo and meter context',async()=>{
 const {assertCompositionConstraints}=await import('../src/composition-constraints.mjs');
 const before=fixture();before.compositionConstraints=[{...selection,state:'hard_lock',allowedChanges:[]}];
 for(const mutate of [score=>score.tempoMap[0].bpm=60,score=>score.meterMap[0].numerator=3]){
 const after=structuredClone(before);mutate(after.composition);assert.throws(()=>assertCompositionConstraints(before,after),/Hard-locked/);
 }
 const later=structuredClone(before);later.composition.tempoMap[1].bpm=88;
 assert.equal(assertCompositionConstraints(before,later),true,'an unrelated later tempo change does not alter this occurrence');
});
