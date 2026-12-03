import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCoproducerAndDrain as dispatchCoproducerRoute } from './helpers/coproducer-worker-fixture.mjs';
import { planSectionsFromDraft } from '../src/conversation-plan.mjs';
import { validateConversationProposalIntegrity } from '../src/conversation-proposal-integrity.mjs';
import { validateStoredCompositionProposal } from '../src/composition-proposal-integrity.mjs';
import { stableJson } from '../src/domain.mjs';
import { connectedSongFixture } from './fixtures/connected-song-fixture.mjs';

const songId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const revisionId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const messageId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const proposalId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
function harness({corrupt=false,stale=false}={}) {
 const {document,song,availableIdeas}=connectedSongFixture({includeKeptPassage:true});
 const sections=planSectionsFromDraft(document.conversationDraft);
 document.sectionDefinitions=sections.definitions;document.sectionInstances=sections.instances;
 const original=stableJson(document);const counts={provider:0,saved:0,drafted:0};const notices=[];
 let saved;
 const repository={
  getSong:async()=>({id:songId}),
  beginCoproducerRequest:async()=>({thread:{id:messageId},message:{id:messageId},source:{song:{id:songId},plan:{currentRevision:{id:revisionId,document}},conversationIdeas:availableIdeas}}),
  saveCoproducerProposal:async({compiled,baseRevisionId})=>{counts.saved++;if(stale)return {stale:true,currentRevision:{id:messageId}};saved={id:proposalId,status:'proposed',baseRevisionId,...compiled};return {thread:{id:messageId},message:{id:messageId},proposal:saved};},
  applyCoproducerProposal:async({workingDraft,baseRevisionId})=>{counts.drafted++;assert.equal(workingDraft,true);assert.equal(baseRevisionId,revisionId);validateConversationProposalIntegrity({...saved,baseRevisionId});validateStoredCompositionProposal(saved);return {proposal:{...saved,status:'applied',saveDisposition:'working_draft'},plan:{currentRevision:{id:messageId,document:saved.afterDocument}},message:{content:'Draft saved; unaccepted'}};},
  recordCoproducerNotice:async(input)=>{notices.push(input);return {message:{id:messageId}};}
 };
 const request={method:'POST',pathname:`/v1/songs/${songId}/coproducer/proposals`,body:{baseRevisionId:revisionId,mode:'conversation',message:'Develop the whole song into a connected draft.'}};
 const propose=async()=>{counts.provider++;const raw=structuredClone(song);if(corrupt)raw.ideaUses[0].contentSha256='b'.repeat(64);return {structuredProposal:{summary:'Connected musical draft',rationale:'Develop the actual hook through the song.',assumptions:[],questions:[],warnings:[],keep:[],noChange:[],operations:[{type:'develop_connected_song',song:raw}]},providerUsage:{reported:{responseId:'resp_offline'}},providerDeployment:'serviceroad-coproducer-luna'};};
 return {document,original,counts,notices,request,repository,propose};
}
test('one connected proposal autosaves as unaccepted draft and preserves kept music and the exact outline',async()=>{
 const h=harness();const result=await dispatchCoproducerRoute(h.request,h.repository,{propose:h.propose});
 assert.equal(result.status,200);assert.equal(result.body.draftSaved,true);assert.equal(result.body.proposal.saveDisposition,'working_draft');assert.deepEqual(h.counts,{provider:1,saved:1,drafted:1});
 const after=result.body.plan.currentRevision.document;
 assert.equal(after.conversationDraft.connectedSong.userAccepted,false);assert.equal(after.conversationDraft.connectedSong.reviewState,'draft');assert.equal(after.conversationDraft.connectedSong.sections.length,4);
 assert.equal(after.composition.schemaVersion,2);assert.equal(after.composition.score.events.length,after.conversationDraft.connectedSong.score.events.length);assert.equal(after.composition.rendererExport.status,'blocked');assert.equal(after.composition.rendererExport.abc,null);
 const {connectedSong,...draft}=after.conversationDraft;assert.deepEqual(draft,h.document.conversationDraft);assert.deepEqual(after.sectionDefinitions,h.document.sectionDefinitions);assert.deepEqual(after.sectionInstances,h.document.sectionInstances);assert.equal(stableJson(h.document),h.original);assert.ok(h.notices.some(n=>n.context?.coproducerProposalAdmission));assert.ok(h.notices.some(n=>n.context?.coproducerProposalOutcome?.status==='succeeded'));
});
test('an invalid musical source reference retains the paid candidate without save, Apply or retry',async()=>{
 const h=harness({corrupt:true});await assert.rejects(dispatchCoproducerRoute(h.request,h.repository,{propose:h.propose}),e=>e.terminalStatus==='failed'&&e.code==='coproducer_invalid_proposal');
 assert.deepEqual(h.counts,{provider:1,saved:0,drafted:0});assert.equal(h.notices.filter(n=>n.context?.failure).length,1);assert.equal(h.notices.find(n=>n.context?.failure).context.failure.structuredProposal.operations[0].song.ideaUses[0].contentSha256,'b'.repeat(64));assert.equal(stableJson(h.document),h.original);
});
test('a revision that changes during composition prevents draft persistence without another model call',async()=>{
 const h=harness({stale:true});await assert.rejects(dispatchCoproducerRoute(h.request,h.repository,{propose:h.propose}),e=>e.terminalStatus==='failed'&&e.code==='stale_plan_revision');assert.deepEqual(h.counts,{provider:1,saved:1,drafted:0});assert.equal(stableJson(h.document),h.original);
});
