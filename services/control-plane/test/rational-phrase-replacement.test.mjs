import test from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex,stableJson} from '../src/domain.mjs';
import {assembleCompositionV3} from '../src/composition-v3.mjs';
import {rationalFixture} from './fixtures/rational-commit-fixture.mjs';
import {compileRationalPhraseReplacement,rationalCompositionContext,rationalPhraseContext,compileRationalCompositionBatch,validateStoredRationalEdit,normalizeRationalSelection,rationalEditResponseSchema} from '../src/rational-composition-proposal.mjs';
const revision='00000000-0000-4000-8000-000000000001',beat=(n,d=1)=>({n,d});
function fixture(){const input=rationalFixture();return {...input.planDocument,composition:assembleCompositionV3(input)};}
const selection={occurrenceId:'verse-a',partId:'guitar',voiceId:'verse-a:voice:guitar',startBeat:beat(1),endBeat:beat(4)};
function command(document=fixture(),target=selection){const context=rationalCompositionContext(document,target);return {type:'replace_rational_phrase',...target,eventIds:context.phrase.eventIds,basePhraseSha256:context.phrase.basePhraseSha256,baseCompositionSha256:context.baseCompositionSha256,events:[{kind:'note',startBeat:beat(1),durationBeats:beat(1),midi:60,velocity:80},{kind:'chord',startBeat:beat(2),durationBeats:beat(1),pitchesMidi:[60,64,67]},{kind:'rest',startBeat:beat(3),durationBeats:beat(1)}]};}
const compile=(document=fixture(),operation=command(document),target=selection)=>compileRationalPhraseReplacement({document,operation,selection:target,baseRevisionId:revision});
test('atomic phrase inserts note/chord/rest with deterministic IDs and complete lineage, replayable at Apply',()=>{
 const document=fixture(),original=structuredClone(document),operation=command(document),result=compile(document,operation);
 assert.deepEqual(document,original);assert.deepEqual(result,compile(document,operation));
 assert.equal(result.candidateEventIds.length,3);assert.deepEqual(result.deletedEventIds,['verse-a:last']);
 assert.equal(result.lineage.length,result.afterDocument.composition.events.length);
 assert(result.lineage.filter(row=>result.candidateEventIds.includes(row.eventId)).every(row=>row.sourceEventIds[0]==='verse-a:last'));
 assert.deepEqual(result.afterDocument.musicalPlan,document.musicalPlan);assert.deepEqual(result.afterDocument.composition.lyrics,document.composition.lyrics);
 for(const event of document.composition.events.filter(event=>event.id!=='verse-a:last'))assert.deepEqual(result.afterDocument.composition.events.find(after=>after.id===event.id),event);
 assert(result.afterDocument.composition.transitions[0].eventIds.includes(result.candidateEventIds[2]));
 assert(validateStoredRationalEdit({beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision}));
 result.afterDocument.composition.events.find(event=>result.candidateEventIds.includes(event.id)).midi=77;
 assert.throws(()=>validateStoredRationalEdit({beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:revision}));
});
test('atomic phrase deletes sound into a rest and preserves exact ending reference',()=>{
 const document=fixture(),target={...selection,occurrenceId:'refrain-b',voiceId:'refrain-b:voice:guitar',startBeat:beat(4),endBeat:beat(7)};
 const operation=command(document,target);operation.events=[{kind:'rest',startBeat:beat(4),durationBeats:beat(1)},{kind:'note',startBeat:beat(5),durationBeats:beat(2),midi:48}];
 const result=compile(document,operation,target);
 assert.equal(result.candidateEventIds.length,2);assert.deepEqual(result.afterDocument.composition.ending.eventIds,[result.candidateEventIds[1]]);
 assert.equal(result.afterDocument.composition.motifPlacements[1].eventIds[0],result.candidateEventIds[0]);
});
test('full tuplet replacement preserves motif intent and lyric placements without inventing articulations',()=>{
 const document=fixture(),target={...selection,startBeat:beat(0),endBeat:beat(1)},operation=command(document,target);
 operation.events=[{kind:'note',startBeat:beat(0),durationBeats:beat(1,2),midi:48},{kind:'note',startBeat:beat(1,2),durationBeats:beat(1,2),midi:55}];
 const result=compile(document,operation,target);assert.equal(result.candidateEventIds.length,2);
 assert.deepEqual(result.afterDocument.composition.motifPlacements[0].eventIds,result.candidateEventIds);
 assert.deepEqual(result.afterDocument.composition.lyrics,document.composition.lyrics);
 assert(result.afterDocument.composition.events.filter(event=>result.candidateEventIds.includes(event.id)).every(event=>event.motifId==='low-cell'));
});
test('fixed range rejects partial events, gaps, overlaps, range expansion and wrong voice',()=>{
 for(const mutate of [op=>op.startBeat=beat(0),op=>op.endBeat=beat(5),op=>op.voiceId='verse-a:voice:vocal',op=>op.events[0].startBeat=beat(0),op=>op.events[0].durationBeats=beat(2),op=>op.events.pop(),op=>op.events[1].startBeat=beat(5,2),op=>op.events[0].durationBeats=beat(0)]){const document=fixture(),op=command(document);mutate(op);assert.throws(()=>compile(document,op));}
 assert.throws(()=>rationalPhraseContext(fixture(),{...selection,startBeat:beat(2)}),/whole existing events/);
});
test('hash/identity preimages fail closed, including extra or duplicated removed IDs',()=>{
 for(const mutate of [op=>delete op.baseCompositionSha256,op=>op.basePhraseSha256='0'.repeat(64),op=>op.baseCompositionSha256='0'.repeat(64),op=>op.eventIds=[],op=>op.eventIds.push('verse-a:last'),op=>op.eventIds.push('verse-a:entry'),op=>op.events[0].id='client-id',op=>op.events[0].articulation='staccato']){const document=fixture(),op=command(document);mutate(op);assert.throws(()=>compile(document,op));}
});
test('hard and soft locks require separate saved unlock and cannot be bypassed by broad axes',()=>{
 for(const state of ['hard_lock','soft_lock']){const document=fixture(),op=command(document);document.compositionConstraints=[{occurrenceId:'verse-a',partId:'guitar',state,allowedChanges:state==='hard_lock'?[]:['pitch','timing','dynamics']}];assert.throws(()=>compile(document,op),/lock/);}
});
test('no-op replacements and unsupported note/chord/rest fields fail',()=>{
 const document=fixture(),noop=command(document);noop.events=[{kind:'rest',startBeat:beat(1),durationBeats:beat(3)}];assert.throws(()=>compile(document,noop),/does not change/);
 for(const mutate of [op=>op.events[0].midi=128,op=>op.events[1].pitchesMidi=[60,60],op=>op.events[2].velocity=10,op=>op.events[0].kind='percussion',op=>op.events[0].pitchesMidi=[60,64],op=>op.events[0].durationBeats={n:1,d:0}]){const op=command(document);mutate(op);assert.throws(()=>compile(document,op));}
});
test('batch is exactly one phrase operation and exposes candidate selection lineage',()=>{
 const document=fixture(),op=command(document),result=compileRationalCompositionBatch({document,commands:[op],baseRevisionId:revision});assert.equal(result.commands.length,1);assert.equal(result.candidateEventIds.length,3);
 assert.throws(()=>compileRationalCompositionBatch({document,commands:[op,op],baseRevisionId:revision}),/atomic/);
});
test('phrase selection and response schema remain opt-in and provide exact hashes',()=>{
 const normalized=normalizeRationalSelection({...selection,alternatives:true});assert.equal(normalized.alternatives,true);
 assert.throws(()=>normalizeRationalSelection({...selection,endBeat:undefined}));
 assert.equal(rationalEditResponseSchema(selection).properties.operations.items.properties.type.enum[0],'replace_rational_phrase');
 assert.equal(rationalEditResponseSchema().properties.operations.items.properties.type.enum[0],'edit_rational_composition');
});

test('exact-source range protection refuses rewriting original material',()=>{
 const input=rationalFixture();input.planDocument.musicalPlan.referenceUses=[{referenceId:'source',role:'Exact melody',exact:true,placements:[{occurrenceId:'verse-a',partId:'guitar',startBeat:beat(1),sourceStartBeat:beat(0),sourceEndBeat:beat(3)}]}];input.planSha256=sha256Hex(stableJson(input.planDocument));for(const unit of input.units)unit.planSha256=input.planSha256;
 const document={...input.planDocument,composition:assembleCompositionV3(input)},op=command(document);assert.throws(()=>compile(document,op),/exact source placement/);
});
test('partial tuplet replacement fails without modifying the original score',()=>{
 const document=fixture(),original=structuredClone(document),target={...selection,startBeat:beat(1,3),endBeat:beat(2,3)},op=command(document,target);op.events=[{kind:'note',startBeat:beat(1,3),durationBeats:beat(1,3),midi:61}];assert.throws(()=>compile(document,op,target),/tuplet/);assert.deepEqual(document,original);
});
test('motif boundary crossing is rejected rather than silently erasing motif attribution',()=>{
 const document=fixture(),target={...selection,startBeat:beat(0)},op=command(document,target);op.events=[{kind:'note',startBeat:beat(0),durationBeats:beat(4),midi:60}];assert.throws(()=>compile(document,op,target),/motif placement/);
});
test('bounded randomized partitions always preserve frame of reference and untouched music',()=>{
 for(let split=2;split<=24;split++){
  const document=fixture(),op=command(document),duration=beat(3,split);
  op.events=Array.from({length:split},(_,index)=>({kind:index%3===0?'rest':'note',startBeat:beat(split+index*3,split),durationBeats:duration,...(index%3===0?{}:{midi:40+index})}));
  const result=compile(document,op);assert.equal(result.candidateEventIds.length,split);assert.deepEqual(result.afterDocument.composition.lyrics,document.composition.lyrics);assert.equal(result.lineage.length,result.afterDocument.composition.events.length);
 }
});

test('equivalent fractional spellings cannot disguise a no-op and equivalent new payloads derive identical IDs',()=>{
 const document=fixture(),op=command(document);op.events=[{kind:'rest',startBeat:beat(2,2),durationBeats:beat(6,2)}];assert.throws(()=>compile(document,op),/does not change/);
 const first=command(document),second=structuredClone(first);second.events[0].startBeat=beat(2,2);second.events[1].durationBeats=beat(3,3);assert.deepEqual(compile(document,first).candidateEventIds,compile(document,second).candidateEventIds);
});
test('provider contract and saved proposal integrity route an explicit phrase through normal Song review',async()=>{
 const {compileCoproducerProposal,validateCoproducerRequest,invokeFoundryCoproducer}=await import('../src/coproducer.mjs');
 const {resolveCoproducerContext}=await import('../src/coproducer-repository.mjs');
 const {validateStoredCompositionProposal}=await import('../src/composition-proposal-integrity.mjs');
 const input=rationalFixture();delete input.planDocument.title;Object.assign(input.planDocument,{schemaVersion:1,sectionDefinitions:[],sectionInstances:[],notes:''});Object.assign(input.planDocument.musicalPlan,{schemaVersion:1,vocalTreatment:'Supplied vocal line',referenceUses:[],protectedMaterial:[]});input.planDocument.musicalPlan.occurrences[1].transitionIntent='Stop';input.planSha256=sha256Hex(stableJson(input.planDocument));for(const unit of input.units)unit.planSha256=input.planSha256;
 const document={...input.planDocument,schemaVersion:2,composition:assembleCompositionV3(input)},songId='00000000-0000-4000-8000-000000000002';
 const request=validateCoproducerRequest({baseRevisionId:revision,message:'Replace this rest with a note and chord.',mode:'conversation',context:{kind:'song',id:songId,rationalSelection:selection}});
 const context=await resolveCoproducerContext(null,{songId,baseRevisionId:revision,context:request.context,document});
 assert.equal(context.rationalContext.phrase.basePhraseSha256,command(document).basePhraseSha256);
 const response={summary:'New phrase',rationale:'A bounded replacement.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[command(document)]};
 const compiled=compileCoproducerProposal({document,response,context,baseRevisionId:revision,idSeed:songId,requestMode:'conversation'});assert(validateStoredCompositionProposal({...compiled,baseRevisionId:revision}));
 let sent;
 await invokeFoundryCoproducer({request,source:{song:{id:songId},context,plan:{currentRevision:{id:revision,document}}}},{endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',credential:{getToken:async()=>({token:'synthetic-test-token'})},verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),acquireSlot:async()=>async()=>{},fetchImpl:async(_url,options)=>{sent=JSON.parse(options.body);return new Response(JSON.stringify({id:'synthetic-response',model:'gpt-6-luna',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(response)}]}]}),{status:200});}});
 const wireOperations=sent.text.format.schema.properties.operations.anyOf;assert.equal(wireOperations.length,2);assert.ok(wireOperations.some(branch=>branch.type==='null'));assert.deepEqual(wireOperations.find(branch=>branch.type==='object').properties.type.enum,['replace_rational_phrase']);assert.match(sent.instructions,/basePhraseSha256/);
 const escaped={...response,operations:[{type:'edit_rational_composition',occurrenceId:'verse-a',partId:'guitar',changes:[{eventId:'verse-a:entry',midi:40}]}]};assert.throws(()=>compileCoproducerProposal({document,response:escaped,context,baseRevisionId:revision,idSeed:songId,requestMode:'conversation'}),/atomic phrase/);
});

test('independent: phrase honors explicitly pitch-only selection',()=>{
 const document=fixture(),op=command(document);
 assert.throws(()=>compile(document,op,{...selection,allowedChanges:['pitch']}));
});
test('independent: SQL UUID casing preserves deterministic phrase replay',()=>{
 const document=fixture(),op=command(document),rev='abcdefab-abcd-4abc-8abc-abcdefabcdef';
 const result=compileRationalPhraseReplacement({document,operation:op,selection,baseRevisionId:rev});
 assert(validateStoredRationalEdit({beforeDocument:document,afterDocument:result.afterDocument,operations:[result.operation],baseRevisionId:rev.toUpperCase()}));
});
