import test from 'node:test';
import assert from 'node:assert/strict';
import { compileConversationOutline } from '../src/conversation-plan.mjs';
import { invokeFoundryCoproducer } from '../src/coproducer.mjs';
import {coproducerWorkerFixture} from './helpers/coproducer-worker-fixture.mjs';
import {outlineSourceBinding} from '../src/coproducer-outline-recovery.mjs';
import { blankSongPlan } from '../src/song-plan.mjs';

const songId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const planId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const revisionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const threadId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const messageId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const token = 'OFFLINE_FIXTURE_TOKEN_MUST_NEVER_BE_STORED';

function initialDraftDocument() {
  return compileConversationOutline({
    document: blankSongPlan(),
    idSeed: messageId,
    outline: {
      style: 'Slow heavy instrumental',
      tempoBpm: 82,
      feltPulse: 'Half time',
      pinnedRequirements: [],
      unresolvedChoices: ['Hook melody and key'],
      sectionIdentities: [{
        key: 'hook', id: null, name: 'Heavy Hook', role: 'Opening hook',
        lyricsState: 'intentionally_instrumental', recurringIdeas: ['Low guitar motif']
      }],
      sequence: [{
        key: 'hook-opening', id: null, sectionKey: 'hook', order: 1,
        approximateBars: { min: 8, max: 12 }, treatment: 'Establish the hook.'
      }]
    }
  }).afterDocument;
}

test('invalid passage candidate is retained privately with bounded validation evidence and is never applied or retried', async () => {
  const document = initialDraftDocument();
  const sequenceId = document.conversationDraft.sequence[0].id;
  const candidate = {
    summary: 'OFFLINE_INVALID_PASSAGE_CANDIDATE_SENTINEL',
    rationale: 'A short symbolic sketch for the existing outline.',
    assumptions: [], questions: [], warnings: [], keep: [], noChange: [],
    operations: [{
      type: 'create_passage',
      sequenceId,
      passage: {
        title: 'Low guitar opening', key: 'Am', tempoBpm: 82,
        meter: { numerator: 4, denominator: 4 }, barCount: 2,
        tracks: [{
          id: 'low_guitar', name: 'Low guitar', role: 'Root pulse',
          events: [{ barOffset: 0, start16th: 0, duration16ths: 4, kind: 'note', midi: 128 }]
        }],
        harmony: [
          { barOffset: 0, start16th: 0, duration16ths: 16, symbol: 'Am', voicingMidi: [45, 52, 57] },
          { barOffset: 1, start16th: 0, duration16ths: 16, symbol: 'F', voicingMidi: [41, 53, 57] }
        ]
      }
    }]
  };
  const source = {
    song: { id: songId, name: 'Offline passage fixture' },
    context: null,
    plan: { id: planId, currentRevision: { id: revisionId, revisionNumber: 2, document } },
    conversationMaterials: document.conversationDraft.materials
  };
  const originalDocument = structuredClone(document);
  const userMessage = 'Sketch the first passage.';
  const savedNotices = [];
  let providerCalls = 0;
  let fetchCalls = 0;
  let sentAuthorization = null;
  let saveCalls = 0;
  let applyCalls = 0;
  const repository = {
    async getSong() { return { id: songId }; },
    async beginCoproducerRequest() {
      return {
        thread: { id: threadId, songId },
        message: { id: messageId, threadId, role: 'user', kind: 'request', content: userMessage, context: null },
        source
      };
    },
    async recordCoproducerNotice(input) {
      savedNotices.push(input);
      return { message: { id: 'notice-id', kind: 'notice' } };
    },
    async saveCoproducerProposal() { saveCalls += 1; throw new Error('invalid proposal must not be saved'); },
    async applyCoproducerProposal() { applyCalls += 1; throw new Error('invalid proposal must not be applied'); }
  };

  const fixture=coproducerWorkerFixture(repository, async input=>{
    providerCalls++;
    const {retainProviderRequest,beforeDispatch,retainProviderResponse,retainProviderCompletion,...providerInput}=input;
    return invokeFoundryCoproducer(providerInput,{endpoint:'https://<ai-resource>.services.ai.azure.com/openai/v1',deployment:'serviceroad-coproducer-luna',credential:{getToken:async()=>({token})},verifyDeployment:async()=>({model:'gpt-6-luna',version:'2026-09-22',checkedAt:Date.now()}),acquireSlot:async()=>async()=>{},fetchImpl:async(_url,options)=>{fetchCalls++;sentAuthorization=options.headers.authorization;return new Response(JSON.stringify({status:'completed',id:'resp_offline_validation_1',model:'serviceroad-coproducer-luna',output_text:JSON.stringify(candidate),usage:{input_tokens:12,output_tokens:34,total_tokens:46}}),{status:200,headers:{'content-type':'application/json','apim-request-id':'offline-provider-request-1'}});}});
  });
  const admitted=await fixture.dispatch({
      method: 'POST',
      pathname: `/v1/songs/${songId}/coproducer/proposals`,
      body: { baseRevisionId: revisionId, mode: 'conversation', message: userMessage }
    });
  assert.equal(admitted.status,202);assert.equal(providerCalls,0);assert.equal(fetchCalls,0);
  const requestMessageId=admitted.body.proposalRequest.id;
  // drain invokes the actual worker; inspect its retained terminal failure and public GET independently.
  await assert.rejects(fixture.drain(admitted));
  const retained=await fixture.store.find(songId,requestMessageId);
  const observed=await fixture.dispatch({method:'GET',pathname:`/v1/songs/${songId}/coproducer/proposal-requests/${requestMessageId}`});
  assert.equal(observed.status,200);assert.equal(observed.body.proposalRequest.terminal,true);
  assert.equal(observed.body.proposalRequest.status,'failed');
  await assert.rejects(fixture.drain(admitted));assert.equal(providerCalls,1,'terminal failure never repeats provider');
  const caught=retained.error;
  assert.equal(caught.code, 'coproducer_invalid_proposal');
  assert.equal(caught.details.messageId, messageId);
  assert.equal(caught.details.baseRevisionId, undefined);
  assert.equal(caught.details.correlationId.length, 36);
  assert.equal(caught.details.providerRequestId, 'offline-provider-request-1');
  assert.equal(caught.details.attemptCount, 1);
  assert.equal(caught.details.validationEvidenceRetained, true);
  assert.deepEqual(Object.keys(caught.details).sort(), [
    'attemptCount', 'correlationId', 'messageId', 'providerRequestId', 'validationEvidenceRetained'
  ]);

  assert.equal(providerCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(sentAuthorization, `Bearer ${token}`);
  assert.equal(saveCalls, 0);
  assert.equal(applyCalls, 0);
  assert.deepEqual(document, originalDocument);
  assert.ok(savedNotices.length>=2);

  const notice = savedNotices.find(item=>item.context?.failure?.stage==='proposal_validation');
  assert.ok(notice,'original private invalid-proposal evidence is retained');
  assert.equal(notice.songId, songId);
  assert.equal(notice.threadId, threadId);
  assert.equal(notice.context.failure.stage, 'proposal_validation');
  assert.deepEqual(Object.keys(notice.context.failure).sort(), [
    'baseRevisionId', 'messageId', 'providerDeployment', 'providerUsage', 'sourceBinding', 'stage', 'structuredProposal', 'validationError'
  ]);
  assert.equal(notice.context.failure.messageId, messageId);
  assert.equal(notice.context.failure.baseRevisionId, revisionId);
  assert.deepEqual(notice.context.failure.sourceBinding,outlineSourceBinding({document:originalDocument,context:source.context,materials:source.conversationMaterials}));
  assert.equal(notice.context.failure.providerDeployment, 'serviceroad-coproducer-luna');
  assert.deepEqual(notice.context.failure.structuredProposal, candidate);
  assert.equal(notice.context.failure.providerUsage.diagnostics.providerRequestId, 'offline-provider-request-1');
  assert.equal(notice.context.failure.validationError.code, 'invalid_conversation_passage');
  assert.match(notice.context.failure.validationError.message, /midi: must be an integer/);
  assert.ok(notice.context.failure.validationError.message.length <= 2000);

  const publicError = JSON.stringify(observed.body);
  assert.equal(observed.body.proposalRequest.error.code,'coproducer_invalid_proposal');
  const privateEvidence = JSON.stringify(notice.context);
  assert.match(privateEvidence, /OFFLINE_INVALID_PASSAGE_CANDIDATE_SENTINEL/);
  assert.doesNotMatch(publicError, /OFFLINE_INVALID_PASSAGE_CANDIDATE_SENTINEL|invalid_conversation_passage|midi: must be an integer/);
  assert.doesNotMatch(privateEvidence, new RegExp(token));
  assert.doesNotMatch(publicError, new RegExp(token));
  assert.ok(Buffer.byteLength(privateEvidence, 'utf8') < 128 * 1024);
});
