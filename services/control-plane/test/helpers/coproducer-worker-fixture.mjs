// Offline adapter: exercise real admission, journal, worker and public status.
// Only persistence transport/provider are substituted; no synchronous route is restored.
import assert from 'node:assert/strict';
import {dispatchCoproducerRoute} from '../../src/coproducer-api.mjs';
import {createCoproducerProposalStore} from '../../src/coproducer-proposal-store.mjs';
import {advanceCoproducerProposal} from '../../src/coproducer-proposal-worker.mjs';
import {sha256Hex} from '../../src/domain.mjs';
export function coproducerWorkerFixture(repository,propose,{loadCatalog}={}){
 const entries=new Map(),records=[];let generation=0,proposal=null,plan=null,thread=null,providerCalls=0;
 const copy=structuredClone;
 const store=createCoproducerProposalStore({
  async readVersioned(song,id){return copy(entries.get(`${song}/${id}`)??null);},
  async compareAndSwap(song,id,etag,value){const key=`${song}/${id}`,old=entries.get(key);if((old?.etag??null)!==etag)return false;entries.set(key,{etag:String(++generation),value:copy(value)});return true;}
 });
 const repo={...repository,
  isCoproducerProposalCurrent:repository.isCoproducerProposalCurrent??(async()=>true),
  listConversationAudioRecords:async()=>copy(records),
  getCoproducerHistory:async()=>({thread,proposals:proposal?[copy(proposal)]:[]}),
  getSongPlan:async()=>copy(plan),
  async recordCoproducerNotice(input){records.push(copy(input));const result=await repository.recordCoproducerNotice?.(input);return result??{message:{id:input.messageId}};},
  async saveCoproducerProposal(input){const result=await repository.saveCoproducerProposal(input);if(result?.proposal){proposal=copy(result.proposal);thread=result.thread;records.push({...copy(result.message),proposalId:proposal.id,context:{...copy(result.message?.context),requestMessageId:input.userMessageId}});}return result;},
  async applyCoproducerProposal(input){const result=await repository.applyCoproducerProposal(input);if(result?.plan){plan=copy(result.plan);proposal={...copy(result.proposal),appliedRevisionId:plan.currentRevision.id};return {...result,proposal:copy(proposal)};}return result;}
 };
 const provider=async input=>{
  providerCalls++;
  const requestBodyText=JSON.stringify({model:'offline-fixture',input:input.request});
  const requestBodySha256=sha256Hex(requestBodyText);
  await input.retainProviderRequest({requestBodyText,requestBodySha256,requestCapacity:{fixtureOnly:true}});
  await input.beforeDispatch({requestBodySha256});
  const result=await propose(input);
  const completion=result.structuredProposal?result:{structuredProposal:result,providerUsage:null,providerDeployment:'offline-fixture'};
  await input.retainProviderResponse({rawText:JSON.stringify(completion),complete:true,httpStatus:200,fixtureOnly:true});
  await input.retainProviderCompletion(completion);
  return completion;
 };
 const options={coproducerProposalStore:store,propose:provider,...(loadCatalog?{loadCatalog}:{})};
 const dispatch=request=>dispatchCoproducerRoute(request,repo,options);
 async function drain(admitted){
  assert.equal(admitted.status,202);assert.equal(admitted.body.proposal,null);
  const {songId,id:requestMessageId}=admitted.body.proposalRequest;
  const result=await advanceCoproducerProposal({songId,requestMessageId},{...options,repository:repo});
  const retained=await store.find(songId,requestMessageId);
  assert.equal(retained.phase,result.status);
  if(retained.error)throw Object.assign(new Error(retained.error.message),retained.error,{terminalStatus:result.status});
  assert.equal(result.status,'succeeded');assert.ok(retained.attempts.generic.requestBodySha256);assert.ok(retained.attempts.generic.wireSha256);assert.ok(retained.attempts.generic.completionSha256);
  const calls=providerCalls;assert.equal((await advanceCoproducerProposal({songId,requestMessageId},{...options,repository:repo})).status,'succeeded');assert.equal(providerCalls,calls,'completed worker cannot reinvoke provider');
  const observed=await dispatch({method:'GET',pathname:`/v1/songs/${songId}/coproducer/proposal-requests/${requestMessageId}`});
  assert.equal(observed.status,200);assert.equal(observed.body.proposalRequest.status,'succeeded');
  return {...observed,body:observed.body.result};
 }
 return {dispatch,drain,store,get providerCalls(){return providerCalls;}};
}
export async function dispatchCoproducerAndDrain(request,repository,{propose,loadCatalog}={}){
 if(!request.pathname.endsWith('/proposals'))return dispatchCoproducerRoute(request,repository);
 const fixture=coproducerWorkerFixture(repository,propose,{loadCatalog}),admitted=await fixture.dispatch(request);
 assert.equal(fixture.providerCalls,0,'POST only admits; actual worker owns provider invocation');
 return fixture.drain(admitted);
}
