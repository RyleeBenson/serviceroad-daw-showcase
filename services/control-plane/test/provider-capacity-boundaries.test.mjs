import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectLunaRequestCapacity, publicLunaRequestCapacity, observeLunaRequestUsage, LUNA_REQUEST_ENVELOPE_MAX_BYTES } from '../src/model-request-budget.mjs';
import { buildPhaseARequest, phaseACompleteRequestBudget } from '../src/phase-a-request-budget.mjs';
import { readLunaResponseText, LUNA_RESPONSE_JSON_MAX_BYTES, lunaResponseFailureObservation } from '../src/provider-response-budget.mjs';
const make = () => buildPhaseARequest({instructions:'Keep the supplied music',input:{text:'é🎸'},schema:null,stream:false,maxOutputTokens:64000},'serviceroad-coproducer-luna');
test('complete wire identity includes instructions and Unicode without inventing token counts',()=>{
 const r=make(), wire=JSON.stringify(r), m=inspectLunaRequestCapacity(r,{requestBodyText:wire});
 assert.equal(m.requestEnvelopeBytes,Buffer.byteLength(wire)); assert.equal(m.input.tokens,null);
 assert.equal(m.localResourceEligible,true);assert.equal(m.input.targetEnforced,false);
 assert.equal(m.input.automaticTruncationRequested,false);
 assert.throws(()=>inspectLunaRequestCapacity(r,{requestBodyText:wire+' '}));
 assert.notEqual(inspectLunaRequestCapacity({...r,instructions:r.instructions+'!'}).wireRequestSha256,m.wireRequestSha256);
 assert.equal(publicLunaRequestCapacity(m).inputTokenCountVerified,false);
 assert.equal('instructions' in publicLunaRequestCapacity(m),false);
});
test('model mismatch and invalid output fail local policy without confusing quota with context',()=>{
 const r=make();for(const n of [0,-1,128001,1.5,null])assert.equal(inspectLunaRequestCapacity({...r,max_output_tokens:n}).localResourceEligible,false);
 const verification={model:'other',version:'2026-09-22'};
 assert.equal(inspectLunaRequestCapacity(r,{deploymentVerification:verification}).failureReason,'model_capacity_unverified');
 assert.equal(phaseACompleteRequestBudget(r,{deploymentVerification:verification}).eligible,false);
 const m=inspectLunaRequestCapacity(r,{deploymentVerification:{model:'gpt-6-luna',version:'2026-09-22',rateLimits:[{key:'token',count:1000,renewalPeriod:60}]}});
 assert.equal(m.localResourceEligible,true);assert.equal(m.quota.actualRequestFitsObservedQuota,null);assert.equal(m.quota.requestedOutputExceedsObservedMinuteLimit,true);
 assert.equal(observeLunaRequestUsage(m,{input_tokens:900001}).inputTargetExceeded,true);
});
test('byte resource ceiling does not truncate request or become token count',()=>{
 const r=make(); r.instructions='x'.repeat(LUNA_REQUEST_ENVELOPE_MAX_BYTES);
 const m=inspectLunaRequestCapacity(r);assert.equal(m.failureReason,'request_envelope_resource_limit_exceeded');assert.equal(r.instructions.length,LUNA_REQUEST_ENVELOPE_MAX_BYTES);assert.equal(m.input.tokens,null);
});
function response(chunks,{interrupt=false}={}){let i=0;const state={cancelled:false,released:false};return {state,body:{getReader(){return {async read(){if(i<chunks.length)return {value:chunks[i++],done:false};if(interrupt)throw Error('lost');return {done:true};},async cancel(){state.cancelled=true;},releaseLock(){state.released=true;}};}}};}
test('response reader preserves multibyte characters across chunks and releases lock',async()=>{
 const b=Buffer.from('é🎸'),r=response([b.subarray(0,2),b.subarray(2,4),b.subarray(4)]);assert.equal(await readLunaResponseText(r),'é🎸');assert.equal(r.state.released,true);assert.equal(r.state.cancelled,false);
});
test('interrupted and invalid UTF8 responses remain incomplete with bounded diagnostics',async()=>{
 const r=response([Buffer.from('partial')],{interrupt:true});
 await assert.rejects(readLunaResponseText(r),e=>e.code==='provider_response_interrupted'&&e.privateProviderResponseRead.complete===false&&e.privateProviderResponseRead.partialText==='partial');assert.equal(r.state.cancelled,true);
 await assert.rejects(readLunaResponseText(response([Uint8Array.of(0xff)])),e=>e.code==='provider_response_invalid_utf8');
 const o=lunaResponseFailureObservation('{bad');assert.equal(o.complete,false);assert.equal(o.transportBodyComplete,true);
});
test('oversized response cancels reading without treating prefix as complete result',async()=>{
 const r=response([new Uint8Array(LUNA_RESPONSE_JSON_MAX_BYTES+1)]);
 await assert.rejects(readLunaResponseText(r),e=>e.code==='provider_response_resource_limit'&&e.privateProviderResponseRead.partialTruncated&&e.privateProviderResponseRead.partialText.length===8*1024*1024);assert.equal(r.state.cancelled,true);
});
