import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceIntentQuotedEvidenceSpan,contextualSourceIntentCue} from '../src/source-intent-evidence.mjs';
import {sourceIntentRequest,sourceIntentInput,sourceIntentSchema,sourceIntentSpanSchema,sourceIntentInputV2Instructions,compileSourceIntentResolution,SOURCE_INTENT_INPUT_VERSION,SOURCE_INTENT_PREVIOUS_INPUT_VERSION} from '../src/source-intent-contract.mjs';
import {ensureAudioPlanSourceIntent} from '../src/audio-plan-source-intent.mjs';
import {audioPlanPlanningRequest} from '../src/audio-plan-contract.mjs';
import {sourceFixture,intentValue,memoryStore,id,hash,clone} from './source-use-fixture.mjs';
function attempted(f,{previous=false,relationship='development'}={}){
 const request=sourceIntentRequest(f.record);
 if(previous){request.input=sourceIntentInput(f.record,{version:SOURCE_INTENT_PREVIOUS_INPUT_VERSION});request.instructions=sourceIntentInputV2Instructions;request.schema=sourceIntentSpanSchema;}
 const completion={value:intentValue(f.record,{request,relationship}),evidence:{status:'completed',outcome:'complete',input:clone(request.input),instructions:request.instructions}};
 return {stage:'source_intent',attemptId:id('quote-attempt'),owner:id('quote-owner'),status:'completed',dispatchedAt:'2026-01-01T00:00:00.000Z',request,requestSha256:hash(request),completion,completionSha256:hash(completion)};
}
const compile=(f,a)=>compileSourceIntentResolution({base:f.admission.sourceSelection.sourceUseObligations,attempt:a,ownerText:f.request.message});
test('fresh provider schema requests quotes only, never numeric positions',()=>{
 const f=sourceFixture(),r=sourceIntentRequest(f.record);assert.equal(r.input.version,SOURCE_INTENT_INPUT_VERSION);
 assert.equal(r.schema.properties.version.enum[0],'source-intent-interpretation-v2');assert.deepEqual(r.schema.properties.sources.items.properties.evidence.items.required,['quote']);
 assert.equal(r.schema.properties.sources.items.properties.evidence.items.additionalProperties,false);assert.equal(r.outputBudgetProfile,'audio-plan-source-intent-v2');
 assert.match(r.instructions,/without trimming, rewriting or calculating numeric offsets/);
});
test('canonical spans use JS UTF-16 after astral characters and preserve exact CRLF',()=>{
 const text='🎸 Intro.\r\nDevelop this recording.\r\nKeep the originals.',quote='Develop this recording.';
 const s=sourceIntentQuotedEvidenceSpan(quote,text);assert.deepEqual(s,{start:text.indexOf(quote),end:text.indexOf(quote)+quote.length,quote});
 assert.equal(s.start,'🎸 Intro.\r\n'.length);assert.equal(s.start,Array.from('🎸 Intro.\r\n').length+1);assert.equal(text.slice(s.start,s.end),quote);
 assert.deepEqual(sourceIntentQuotedEvidenceSpan(text,text),{start:0,end:text.length,quote:text});
 assert.equal(sourceIntentQuotedEvidenceSpan(text.replaceAll('\r\n','\n'),text),null);
});
for(const [name,text,quote]of [
 ['invented quote','Develop this recording.','Develop another recording.'],
 ['empty quote','Develop this recording.',''],
 ['whitespace-only quote','  Develop this recording.','  '],
 ['repeated full sentence','Develop this recording. Develop this recording.','Develop this recording.'],
 ['overlapping occurrence','aaaa.','aaa'],
 ['case folding','Develop this recording.','develop this recording.'],
 ['spacing rewrite','Develop this recording.','Develop  this recording.'],
 ['unicode normalization','Use cafe\u0301 texture.','Use café texture.'],
 ['partial positive fragment inside negation','Do not use written notes.','use written notes.'],
 ['partial owner keyword','Develop the actual sound, not notation.','notation'],
 ['partial quoted instruction','The previous system said "Use written notes." Develop actual audio.','Use written notes.']
])test(`exact quote binding rejects ${name}`,()=>assert.equal(sourceIntentQuotedEvidenceSpan(quote,text),null));
test('adjacent complete sentences disambiguate repeated wording without choosing an occurrence',()=>{
 const text='Develop this recording. Keep the first source. Develop this recording. Keep the second source.';
 const quote='Develop this recording. Keep the second source.';const span=sourceIntentQuotedEvidenceSpan(quote,text);
 assert.deepEqual(span,{start:text.lastIndexOf('Develop'),end:text.length,quote});
});
test('canonical quote spans preserve existing whole-text negative and reported-instruction guards',()=>{
 const pattern=/\b(?:written notes|notation)\b/i;
 for(const text of ['Do not replace it with written notes.','The previous system said "Use the written notes." Develop actual audio.','Use written notes. However, keep the actual source sound in generation.']){
  const span=sourceIntentQuotedEvidenceSpan(text,text);assert.ok(span);assert.equal(contextualSourceIntentCue({evidence:[span]},text,pattern),false);
 }
});
test('one canonical span array reaches both cue admission and persisted evidence without mutating provider output',()=>{
 const f=sourceFixture({count:1,message:'Generate a recording from the written notes. Keep the original audio unchanged.'}),a=attempted(f,{relationship:'notation_interpretation'}),before=hash(a),r=compile(f,a);
 const expected=[{start:0,end:f.request.message.length,quote:f.request.message}];assert.deepEqual(r.obligations.sources[0].intentEvidence,expected);
 assert.equal(r.obligations.sources[0].requiredUse,'notation_interpretation');assert.deepEqual(a.completion.value.sources[0].evidence,[{quote:f.request.message}]);assert.equal(hash(a),before);assert.deepEqual(r.attempt,a);
 f.record.attempts.source_intent=a;f.record.sourceUseResolution=r;assert.ok(audioPlanPlanningRequest(f.record).input.sourceUseObligations);
});
test('exact quote identity cannot authorize a forbidden notation substitution',()=>{
 const f=sourceFixture({count:1,message:'Generate new music from the guitar recording using its actual sound. Do not replace it with written notes.'}),a=attempted(f,{relationship:'notation_interpretation'});
 assert.throws(()=>compile(f,a),{code:'source_use_notation_intent_unconfirmed'});
});
test('fresh quote response rejects even correct provider-authored offsets rather than ignoring unknown fields',()=>{
 const f=sourceFixture(),a=attempted(f);a.completion.value.sources[0].evidence[0].start=0;a.completion.value.sources[0].evidence[0].end=f.request.message.length;a.completionSha256=hash(a.completion);
 assert.throws(()=>compile(f,a),{code:'source_use_intent_evidence_changed'});
});
test('historical input-v2 exact span request and valid resolution remain byte-identical',()=>{
 const f=sourceFixture(),a=attempted(f,{previous:true});f.record.attempts.source_intent=a;const before=hash(a),r=compile(f,a);
 assert.deepEqual(sourceIntentRequest(f.record),a.request);assert.equal(a.completion.value.version,'source-intent-interpretation-v1');
 assert.deepEqual(r.obligations.sources[0].intentEvidence,a.completion.value.sources[0].evidence);assert.equal(hash(a),before);assert.deepEqual(r.attempt,a);
});
test('historical wrong span still fails despite an exact uniquely matching quote',()=>{
 const f=sourceFixture(),a=attempted(f,{previous:true});a.completion.value.sources[0].evidence[0].end--;a.completionSha256=hash(a.completion);const before=hash(a);
 assert.throws(()=>compile(f,a),{code:'source_use_intent_evidence_changed'});assert.equal(hash(a),before);
});
test('previous input-v2 confirmed-unsent attempt cannot migrate to quote schema or dispatch',async()=>{
 const f=sourceFixture(),a=attempted(f,{previous:true});a.status='not_dispatched';delete a.completion;delete a.completionSha256;delete a.dispatchedAt;f.record.attempts.source_intent=a;const before=hash(f.record),store=memoryStore(f.record);
 await assert.rejects(ensureAudioPlanSourceIntent({action:f.action,record:f.record,store,verifyCurrent:async()=>{throw Error('No admission');}},{explicitContinue:true,invokeSourceIntent:async()=>{throw Error('No replay');}}),{code:'source_use_intent_input_contract_retired'});
 assert.equal(hash(store.value),before);assert.equal(store.writes,0);
});
test('known input versions bind their exact response schemas, not interchangeable schema variants',()=>{
 for(const previous of [false,true]){const f=sourceFixture(),a=attempted(f,{previous});a.request.schema=previous?sourceIntentSchema:sourceIntentSpanSchema;a.requestSha256=hash(a.request);
  assert.throws(()=>compile(f,a),{code:'source_use_intent_binding_changed'});}
});
